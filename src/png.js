// A PNG reader: every colour type and bit depth, interlaced or not, with
// checksums checked. The image data is inflated with the platform's
// DecompressionStream, and never past the size the header announces, so a
// file that unpacks to more than that stops there.
//
// Returns { width, height, kind: "gray" | "rgb" | "rgba", data: Uint8Array }.

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(bytes, start, end) {
  let crc = -1;
  for (let i = start; i < end; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

const be32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

// Adam7: x start, y start, x step, y step.
const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

export async function decodePng(bytes) {
  let at = 8;
  let header = null;
  let palette = null;
  let transparency = null;
  const parts = [];
  let size = 0;
  let ended = false;
  while (at + 12 <= bytes.length) {
    const length = be32(bytes, at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const start = at + 8;
    const end = start + length;
    if (length > 0x7fffffff || end + 4 > bytes.length) throw new Error(`the PNG ${type} chunk is cut short`);
    if (crc32(bytes, at + 4, end) !== be32(bytes, end)) throw new Error(`the PNG ${type} chunk fails its checksum`);
    if (type === "IHDR") {
      if (length !== 13) throw new Error("the PNG header is invalid");
      header = {
        width: be32(bytes, start),
        height: be32(bytes, start + 4),
        depth: bytes[start + 8],
        colour: bytes[start + 9],
        interlace: bytes[start + 12],
      };
      if (!CHANNELS[header.colour] || !DEPTHS[header.colour].includes(header.depth)) {
        throw new Error("the PNG colour type or bit depth is invalid");
      }
      if (bytes[start + 10] !== 0 || bytes[start + 11] !== 0 || header.interlace > 1) {
        throw new Error("the PNG compression, filter or interlace method is invalid");
      }
    } else if (!header) {
      throw new Error("the PNG header is not the first chunk");
    } else if (type === "PLTE") {
      palette = bytes.subarray(start, end);
    } else if (type === "tRNS") {
      transparency = bytes.subarray(start, end);
    } else if (type === "IDAT") {
      parts.push(bytes.subarray(start, end));
      size += length;
    } else if (type === "IEND") {
      ended = true;
      break;
    }
    at = end + 4;
  }
  if (!header) throw new Error("the PNG has no header");
  if (parts.length === 0) throw new Error("the PNG has no image data");
  if (header.colour === 3 && !palette) throw new Error("the PNG has no palette");
  void ended;

  const { width, height, depth, colour, interlace } = header;
  const channels = CHANNELS[colour];
  const bitsPerPixel = channels * depth;
  const passes = interlace ? PASSES : [[0, 0, 1, 1]];
  let expected = 0;
  const shapes = passes.map(([x0, y0, dx, dy]) => {
    const w = x0 >= width ? 0 : Math.ceil((width - x0) / dx);
    const h = y0 >= height ? 0 : Math.ceil((height - y0) / dy);
    const stride = Math.ceil((w * bitsPerPixel) / 8);
    if (w > 0 && h > 0) expected += h * (stride + 1);
    return { x0, y0, dx, dy, w, h, stride };
  });

  const compressed = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    compressed.set(part, offset);
    offset += part.length;
  }
  const raw = await inflate(compressed, expected);

  // Unfiltered samples, one row at a time, put in place at 8 bits a sample.
  const n = width * height;
  const samples = new Uint8Array(n * channels);
  const deep = depth === 16 ? new Uint16Array(n * channels) : null;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  let pos = 0;
  for (const shape of shapes) {
    if (shape.w === 0 || shape.h === 0) continue;
    let previous = new Uint8Array(shape.stride);
    let row = new Uint8Array(shape.stride);
    for (let y = 0; y < shape.h; y++) {
      const filter = raw[pos];
      row.set(raw.subarray(pos + 1, pos + 1 + shape.stride));
      pos += shape.stride + 1;
      unfilter(filter, row, previous, bpp);
      const outY = shape.y0 + y * shape.dy;
      for (let x = 0; x < shape.w; x++) {
        const outX = shape.x0 + x * shape.dx;
        const base = (outY * width + outX) * channels;
        if (depth === 8) {
          for (let c = 0; c < channels; c++) samples[base + c] = row[x * channels + c];
        } else if (depth === 16) {
          for (let c = 0; c < channels; c++) {
            const v = (row[(x * channels + c) * 2] << 8) | row[(x * channels + c) * 2 + 1];
            deep[base + c] = v;
            samples[base + c] = Math.round(v / 257);
          }
        } else {
          // 1, 2 or 4 bits, one channel: grey or a palette index.
          const bit = x * depth;
          const v = (row[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
          samples[base] = colour === 3 ? v : Math.floor((v * 255) / ((1 << depth) - 1));
        }
      }
      const swap = previous;
      previous = row;
      row = swap;
    }
  }
  return toRaster(width, height, colour, depth, samples, deep, palette, transparency);
}

function unfilter(filter, row, previous, bpp) {
  const n = row.length;
  if (filter === 0) return;
  if (filter === 1) {
    for (let i = bpp; i < n; i++) row[i] = (row[i] + row[i - bpp]) & 0xff;
  } else if (filter === 2) {
    for (let i = 0; i < n; i++) row[i] = (row[i] + previous[i]) & 0xff;
  } else if (filter === 3) {
    for (let i = 0; i < n; i++) {
      const left = i >= bpp ? row[i - bpp] : 0;
      row[i] = (row[i] + ((left + previous[i]) >> 1)) & 0xff;
    }
  } else if (filter === 4) {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = previous[i];
      const c = i >= bpp ? previous[i - bpp] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      row[i] = (row[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
    }
  } else {
    throw new Error(`the PNG has an unknown row filter (${filter})`);
  }
}

function toRaster(width, height, colour, depth, samples, deep, palette, transparency) {
  const n = width * height;
  if (colour === 3) {
    const alpha = transparency && transparency.length > 0;
    const out = new Uint8Array(n * (alpha ? 4 : 3));
    const entries = Math.floor(palette.length / 3);
    for (let i = 0; i < n; i++) {
      const index = samples[i];
      const k = alpha ? i * 4 : i * 3;
      if (index < entries) {
        out[k] = palette[index * 3];
        out[k + 1] = palette[index * 3 + 1];
        out[k + 2] = palette[index * 3 + 2];
      }
      if (alpha) out[k + 3] = index < transparency.length ? transparency[index] : 255;
    }
    return { width, height, kind: alpha ? "rgba" : "rgb", data: out };
  }
  // A colour key in tRNS: pixels of exactly that value are transparent.
  const key = transparency && (colour === 0 ? transparency.length >= 2 : colour === 2 && transparency.length >= 6) ? transparency : null;
  const keyValue = (c) => {
    const v = ((key[c * 2] << 8) | key[c * 2 + 1]) & (depth === 16 ? 0xffff : (1 << depth) - 1);
    return depth < 8 ? Math.floor((v * 255) / ((1 << depth) - 1)) : v;
  };
  const matches = (i, channels) => {
    for (let c = 0; c < channels; c++) {
      const v = deep ? deep[i * channels + c] : samples[i * channels + c];
      if (v !== keyValue(c)) return false;
    }
    return true;
  };
  if (colour === 0) {
    if (!key) return { width, height, kind: "gray", data: samples };
    const out = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = samples[i];
      out[i * 4 + 3] = matches(i, 1) ? 0 : 255;
    }
    return { width, height, kind: "rgba", data: out };
  }
  if (colour === 2) {
    if (!key) return { width, height, kind: "rgb", data: samples };
    const out = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      out.set(samples.subarray(i * 3, i * 3 + 3), i * 4);
      out[i * 4 + 3] = matches(i, 3) ? 0 : 255;
    }
    return { width, height, kind: "rgba", data: out };
  }
  if (colour === 4) {
    const out = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = samples[i * 2];
      out[i * 4 + 3] = samples[i * 2 + 1];
    }
    return { width, height, kind: "rgba", data: out };
  }
  return { width, height, kind: "rgba", data: samples };
}

/**
 * Inflates zlib data into exactly `expected` bytes: an error when there is
 * less, and what comes after is not read.
 */
async function inflate(data, expected) {
  if (typeof DecompressionStream !== "function") throw new Error("this platform has no DecompressionStream to read PNG files");
  const stream = new DecompressionStream("deflate");
  const writer = stream.writable.getWriter();
  const written = writer
    .write(data)
    .then(() => writer.close())
    .catch(() => {});
  const reader = stream.readable.getReader();
  const out = new Uint8Array(expected);
  let filled = 0;
  let failure = null;
  try {
    while (filled < expected) {
      const { value, done } = await reader.read();
      if (done) break;
      const take = Math.min(value.length, expected - filled);
      out.set(take === value.length ? value : value.subarray(0, take), filled);
      filled += take;
    }
  } catch (error) {
    failure = error;
  }
  if (filled >= expected || failure) reader.cancel().catch(() => {});
  await written;
  if (filled < expected) {
    throw new Error(failure ? `the PNG image data is corrupt (${failure.message || failure})` : "the PNG image data is cut short");
  }
  return out;
}
