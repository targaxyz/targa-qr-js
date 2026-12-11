// A GIF reader for the first frame, drawn on the logical screen. Transparent
// pixels and the screen outside the frame stay transparent (alpha 0), as the
// Rust image crate gives them.
//
// Returns { width, height, kind: "rgba", data: Uint8Array }.

const le16 = (b, i) => b[i] | (b[i + 1] << 8);

export function decodeGif(bytes) {
  if (bytes.length < 13) throw new Error("the GIF header is cut short");
  const width = le16(bytes, 6);
  const height = le16(bytes, 8);
  const flags = bytes[10];
  let at = 13;
  let globalColours = null;
  if (flags & 0x80) {
    const size = 3 << ((flags & 7) + 1);
    if (at + size > bytes.length) throw new Error("the GIF colour table is cut short");
    globalColours = bytes.subarray(at, at + size);
    at += size;
  }
  let transparent = -1;
  while (at < bytes.length) {
    const block = bytes[at++];
    if (block === 0x21) {
      // An extension: a graphic control one says which index is transparent.
      const label = bytes[at++];
      if (label === 0xf9 && bytes[at] >= 4 && at + 5 <= bytes.length) {
        transparent = bytes[at + 1] & 1 ? bytes[at + 4] : -1;
      }
      at = skipBlocks(bytes, at);
    } else if (block === 0x2c) {
      return frame(bytes, at, width, height, globalColours, transparent);
    } else if (block === 0x3b) {
      break;
    } else {
      throw new Error("the GIF has an unknown block");
    }
  }
  throw new Error("the GIF has no image");
}

function skipBlocks(bytes, at) {
  while (at < bytes.length) {
    const size = bytes[at++];
    if (size === 0) return at;
    at += size;
  }
  throw new Error("the GIF is cut short");
}

function frame(bytes, at, width, height, globalColours, transparent) {
  if (at + 9 > bytes.length) throw new Error("the GIF image descriptor is cut short");
  const left = le16(bytes, at);
  const top = le16(bytes, at + 2);
  const fw = le16(bytes, at + 4);
  const fh = le16(bytes, at + 6);
  const flags = bytes[at + 8];
  at += 9;
  let colours = globalColours;
  if (flags & 0x80) {
    const size = 3 << ((flags & 7) + 1);
    if (at + size > bytes.length) throw new Error("the GIF colour table is cut short");
    colours = bytes.subarray(at, at + size);
    at += size;
  }
  if (!colours) throw new Error("the GIF has no colour table");
  const interlaced = (flags & 0x40) !== 0;
  if (at >= bytes.length) throw new Error("the GIF image data is cut short");
  const minimum = bytes[at++];
  if (minimum < 1 || minimum > 11) throw new Error("the GIF code size is invalid");

  // The image data, out of its sub-blocks.
  let total = 0;
  const parts = [];
  for (;;) {
    if (at >= bytes.length) throw new Error("the GIF image data is cut short");
    const size = bytes[at++];
    if (size === 0) break;
    if (at + size > bytes.length) throw new Error("the GIF image data is cut short");
    parts.push(bytes.subarray(at, at + size));
    total += size;
    at += size;
  }
  const data = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    data.set(part, offset);
    offset += part.length;
  }
  const indices = lzw(data, minimum, fw * fh);

  const out = new Uint8Array(width * height * 4);
  const entries = Math.floor(colours.length / 3);
  const rows = interlaced ? interlaceOrder(fh) : null;
  for (let i = 0; i < fw * fh; i++) {
    const fy = rows ? rows[Math.floor(i / fw)] : Math.floor(i / fw);
    const x = left + (i % fw);
    const y = top + fy;
    if (x >= width || y >= height) continue;
    const index = indices[i];
    if (index === transparent || index >= entries) continue;
    const k = (y * width + x) * 4;
    out[k] = colours[index * 3];
    out[k + 1] = colours[index * 3 + 1];
    out[k + 2] = colours[index * 3 + 2];
    out[k + 3] = 255;
  }
  return { width, height, kind: "rgba", data: out };
}

// Which frame row each stored row is, for an interlaced frame.
function interlaceOrder(h) {
  const order = [];
  for (const [start, step] of [
    [0, 8],
    [4, 8],
    [2, 4],
    [1, 2],
  ]) {
    for (let y = start; y < h; y += step) order.push(y);
  }
  return order;
}

// Variable-length LZW, at most `count` indices out; what is missing stays 0.
function lzw(data, minimum, count) {
  const out = new Uint8Array(count);
  const clear = 1 << minimum;
  const end = clear + 1;
  const prefix = new Int16Array(4096);
  const suffix = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  const stack = new Uint8Array(4097);
  for (let i = 0; i < clear; i++) {
    suffix[i] = i;
    first[i] = i;
    prefix[i] = -1;
  }
  let size = minimum + 1;
  let next = end + 1;
  let previous = -1;
  let written = 0;
  let bits = 0;
  let held = 0;
  let pos = 0;
  while (written < count) {
    while (held < size) {
      if (pos >= data.length) return out;
      bits |= data[pos++] << held;
      held += 8;
    }
    const code = bits & ((1 << size) - 1);
    bits >>>= size;
    held -= size;
    if (code === clear) {
      size = minimum + 1;
      next = end + 1;
      previous = -1;
      continue;
    }
    if (code === end) break;
    let current = code;
    let top = 0;
    if (previous < 0) {
      if (code >= clear) break;
      out[written++] = code;
      previous = code;
      continue;
    }
    if (code > next || (code === next && next >= 4096)) break;
    if (code === next) {
      stack[top++] = first[previous];
      current = previous;
    }
    while (current >= clear) {
      stack[top++] = suffix[current];
      current = prefix[current];
      if (top > 4096) return out;
    }
    stack[top++] = current;
    if (next < 4096) {
      prefix[next] = previous;
      suffix[next] = current;
      first[next] = first[previous];
      next++;
      if (next === 1 << size && size < 12) size++;
    }
    while (top > 0 && written < count) out[written++] = stack[--top];
    previous = code;
  }
  return out;
}
