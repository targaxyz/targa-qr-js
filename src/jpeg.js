// A JPEG reader: baseline and progressive Huffman-coded JPEG with 8-bit
// samples, one to four components, any sampling factors and restart markers.
// Lossless, arithmetic-coded and 12-bit JPEG are refused. A file cut short is
// read as far as it goes; what is missing is filled from zero bits.
//
// Returns { width, height, kind: "gray" | "rgb", data: Uint8Array }.

const ZIGZAG = new Int32Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42,
  49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

// The scale factors of the AAN inverse DCT, per row and column.
const AAN = (() => {
  const s = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379];
  const table = new Float32Array(64);
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) table[r * 8 + c] = (s[r] * s[c]) / 8;
  return table;
})();

const be16 = (b, i) => (b[i] << 8) | b[i + 1];

const LOOKAHEAD = 9;

function buildHuffman(counts, symbols) {
  // Canonical codes; a 9-bit table for short codes, max codes per length for the rest.
  const fast = new Int32Array(1 << LOOKAHEAD).fill(-1);
  const maxCode = new Int32Array(18).fill(-1);
  const offsets = new Int32Array(17);
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    offsets[length] = k - code;
    for (let i = 0; i < counts[length - 1]; i++) {
      if (length <= LOOKAHEAD) {
        const shift = LOOKAHEAD - length;
        for (let j = 0; j < 1 << shift; j++) fast[(code << shift) | j] = (length << 8) | symbols[k];
      }
      code++;
      k++;
    }
    maxCode[length] = counts[length - 1] ? code - 1 : -1;
    code <<= 1;
  }
  maxCode[17] = 0x7fffffff;
  return { fast, maxCode, offsets, symbols };
}

class Bits {
  constructor(data, pos) {
    this.data = data;
    this.pos = pos;
    this.buffer = 0;
    this.count = 0;
    this.marker = false;
  }

  fill() {
    const data = this.data;
    while (this.count <= 24) {
      let byte = 0;
      if (!this.marker && this.pos < data.length) {
        byte = data[this.pos];
        if (byte === 0xff) {
          const next = data[this.pos + 1];
          if (next === 0) this.pos += 2;
          else {
            this.marker = true;
            byte = 0;
          }
        } else {
          this.pos++;
        }
      }
      this.buffer = ((this.buffer << 8) | byte) >>> 0;
      this.count += 8;
    }
  }

  peek(n) {
    if (this.count < n) this.fill();
    return (this.buffer >>> (this.count - n)) & ((1 << n) - 1);
  }

  skip(n) {
    this.count -= n;
    this.buffer = this.count === 0 ? 0 : (this.buffer & ((1 << this.count) - 1)) >>> 0;
  }

  bits(n) {
    if (n === 0) return 0;
    const v = this.peek(n);
    this.skip(n);
    return v;
  }

  bit() {
    return this.bits(1);
  }

  // The value of a coefficient of s bits, sign-extended.
  receive(s) {
    if (s === 0) return 0;
    const v = this.bits(s);
    return v < 1 << (s - 1) ? v - (1 << s) + 1 : v;
  }

  decode(table) {
    const look = this.peek(LOOKAHEAD);
    const hit = table.fast[look];
    if (hit >= 0) {
      this.skip(hit >> 8);
      return hit & 0xff;
    }
    let code = this.bits(LOOKAHEAD);
    for (let length = LOOKAHEAD + 1; length <= 16; length++) {
      code = (code << 1) | this.bit();
      if (code <= table.maxCode[length]) return table.symbols[table.offsets[length] + code];
    }
    throw new Error("the JPEG has a bad Huffman code");
  }

  // Drops the bits left before a restart marker and steps over it.
  restart() {
    this.buffer = 0;
    this.count = 0;
    const data = this.data;
    let pos = this.pos;
    while (pos + 1 < data.length && !(data[pos] === 0xff && data[pos + 1] >= 0xd0 && data[pos + 1] <= 0xd7)) {
      if (data[pos] === 0xff && data[pos + 1] !== 0 && data[pos + 1] !== 0xff) break;
      pos++;
    }
    if (pos + 1 < data.length && data[pos] === 0xff && data[pos + 1] >= 0xd0 && data[pos + 1] <= 0xd7) pos += 2;
    this.pos = pos;
    this.marker = false;
  }
}

export function decodeJpeg(bytes) {
  const quant = [];
  const dc = [];
  const ac = [];
  let frame = null;
  let restartInterval = 0;
  let adobe = -1;
  let jfif = false;
  let scans = 0;
  let at = 2;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("not a JPEG file");
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) {
      at++;
      continue;
    }
    const marker = bytes[at + 1];
    if (marker === undefined) break;
    if (marker === 0xff || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += marker === 0xff ? 1 : 2;
      continue;
    }
    if (marker === 0xd9) break;
    if (at + 4 > bytes.length) break;
    const length = be16(bytes, at + 2);
    const start = at + 4;
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) throw new Error("a JPEG segment is cut short");
    if (marker === 0xdb) {
      for (let i = start; i < end; ) {
        const precision = bytes[i] >> 4;
        const id = bytes[i] & 15;
        i++;
        const table = new Uint16Array(64);
        for (let k = 0; k < 64; k++) {
          if (precision) {
            table[ZIGZAG[k]] = be16(bytes, i);
            i += 2;
          } else {
            table[ZIGZAG[k]] = bytes[i++];
          }
        }
        if (id > 3) throw new Error("the JPEG has a bad quantization table");
        quant[id] = table;
      }
    } else if (marker === 0xc4) {
      for (let i = start; i < end; ) {
        const kind = bytes[i] >> 4;
        const id = bytes[i] & 15;
        const counts = bytes.subarray(i + 1, i + 17);
        let total = 0;
        for (let k = 0; k < 16; k++) total += counts[k];
        if (i + 17 + total > end || id > 3 || total > 256) throw new Error("the JPEG has a bad Huffman table");
        const table = buildHuffman(counts, bytes.slice(i + 17, i + 17 + total));
        (kind === 0 ? dc : ac)[id] = table;
        i += 17 + total;
      }
    } else if (marker === 0xdd) {
      restartInterval = be16(bytes, start);
    } else if (marker === 0xe0) {
      jfif = bytes[start] === 0x4a && bytes[start + 1] === 0x46;
    } else if (marker === 0xee) {
      if (length >= 14 && bytes[start] === 0x41 && bytes[start + 1] === 0x64) adobe = bytes[start + 11];
    } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc) {
      if (frame) throw new Error("the JPEG has more than one frame");
      if (marker !== 0xc0 && marker !== 0xc1 && marker !== 0xc2) {
        throw new Error("lossless, hierarchical and arithmetic-coded JPEG files are not supported");
      }
      frame = readFrame(bytes, start, marker === 0xc2);
    } else if (marker === 0xda) {
      if (!frame) throw new Error("the JPEG has a scan before its frame header");
      at = readScan(bytes, start, end, frame, quant, dc, ac, restartInterval);
      scans++;
      continue;
    }
    at = end;
  }
  if (!frame) throw new Error("the JPEG has no frame header");
  if (scans === 0) throw new Error("the JPEG has no image data");
  return output(frame, quant, adobe, jfif);
}

function readFrame(bytes, start, progressive) {
  const precision = bytes[start];
  if (precision !== 8) throw new Error("only 8-bit JPEG files are supported");
  const height = be16(bytes, start + 1);
  const width = be16(bytes, start + 3);
  const count = bytes[start + 5];
  if (width === 0 || height === 0) throw new Error("the JPEG has no pixels");
  if (count !== 1 && count !== 3 && count !== 4) throw new Error("the JPEG has an unsupported number of components");
  const components = [];
  let maxH = 1;
  let maxV = 1;
  for (let i = 0; i < count; i++) {
    const at = start + 6 + i * 3;
    const h = bytes[at + 1] >> 4;
    const v = bytes[at + 1] & 15;
    if (h < 1 || h > 4 || v < 1 || v > 4) throw new Error("the JPEG has bad sampling factors");
    components.push({ id: bytes[at], h, v, quant: bytes[at + 2] & 3 });
    maxH = Math.max(maxH, h);
    maxV = Math.max(maxV, v);
  }
  const mcusPerLine = Math.ceil(width / (8 * maxH));
  const mcusPerColumn = Math.ceil(height / (8 * maxV));
  for (const c of components) {
    c.blocksPerLine = Math.ceil(Math.ceil((width * c.h) / maxH) / 8);
    c.blocksPerColumn = Math.ceil(Math.ceil((height * c.v) / maxV) / 8);
    c.stride = mcusPerLine * c.h;
    c.rows = mcusPerColumn * c.v;
    c.blocks = new Int16Array(c.stride * c.rows * 64);
    c.pred = 0;
  }
  return { width, height, progressive, components, maxH, maxV, mcusPerLine, mcusPerColumn };
}

function readScan(bytes, start, end, frame, quant, dcTables, acTables, restartInterval) {
  const count = bytes[start];
  const scan = [];
  for (let i = 0; i < count; i++) {
    const id = bytes[start + 1 + i * 2];
    const tables = bytes[start + 2 + i * 2];
    const component = frame.components.find((c) => c.id === id);
    if (!component) throw new Error("the JPEG scan names an unknown component");
    component.dc = dcTables[tables >> 4];
    component.ac = acTables[tables & 15];
    scan.push(component);
  }
  const at = start + 1 + count * 2;
  const ss = bytes[at];
  const se = bytes[at + 1];
  const ah = bytes[at + 2] >> 4;
  const al = bytes[at + 2] & 15;
  if (count === 0 || ss > 63 || se > 63 || se < ss) throw new Error("the JPEG scan header is invalid");

  let decodeBlock;
  if (!frame.progressive) decodeBlock = baseline;
  else if (ss === 0) decodeBlock = ah === 0 ? dcFirst : dcRefine;
  else decodeBlock = ah === 0 ? acFirst : acRefine;
  const needsDc = decodeBlock === baseline || decodeBlock === dcFirst;
  const needsAc = decodeBlock === baseline || ss > 0;
  for (const c of scan) {
    if ((needsDc && !c.dc) || (needsAc && !c.ac)) throw new Error("the JPEG scan uses a missing Huffman table");
    c.pred = 0;
  }

  const bits = new Bits(bytes, end);
  const state = { eobrun: 0, ss, se, al };
  const single = scan.length === 1;
  const total = single ? scan[0].blocksPerLine * scan[0].blocksPerColumn : frame.mcusPerLine * frame.mcusPerColumn;
  try {
    for (let n = 0; n < total; n++) {
      if (restartInterval && n > 0 && n % restartInterval === 0) {
        bits.restart();
        for (const c of scan) c.pred = 0;
        state.eobrun = 0;
      }
      if (single) {
        const c = scan[0];
        const row = Math.floor(n / c.blocksPerLine);
        const col = n % c.blocksPerLine;
        decodeBlock(bits, c, (row * c.stride + col) * 64, state);
      } else {
        const mcuRow = Math.floor(n / frame.mcusPerLine);
        const mcuCol = n % frame.mcusPerLine;
        for (const c of scan) {
          for (let v = 0; v < c.v; v++) {
            for (let h = 0; h < c.h; h++) {
              const row = mcuRow * c.v + v;
              const col = mcuCol * c.h + h;
              decodeBlock(bits, c, (row * c.stride + col) * 64, state);
            }
          }
        }
      }
    }
  } catch (error) {
    // A corrupt scan keeps what was read before it.
    if (!(error instanceof Error) || !/Huffman/.test(error.message)) throw error;
  }
  // The next marker after the scan's data.
  let pos = Math.min(bits.pos, bytes.length);
  while (pos + 1 < bytes.length) {
    if (bytes[pos] === 0xff) {
      const next = bytes[pos + 1];
      if (next !== 0 && !(next >= 0xd0 && next <= 0xd7) && next !== 0xff) return pos;
    }
    pos++;
  }
  return bytes.length;
}

function baseline(bits, c, offset, state) {
  const blocks = c.blocks;
  const t = bits.decode(c.dc);
  c.pred += bits.receive(t);
  blocks[offset] = c.pred;
  for (let k = 1; k < 64; ) {
    const rs = bits.decode(c.ac);
    const s = rs & 15;
    const r = rs >> 4;
    if (s === 0) {
      if (r < 15) break;
      k += 16;
      continue;
    }
    k += r;
    if (k > 63) break;
    blocks[offset + ZIGZAG[k]] = bits.receive(s);
    k++;
  }
  void state;
}

function dcFirst(bits, c, offset, state) {
  const t = bits.decode(c.dc);
  c.pred += bits.receive(t) * (1 << state.al);
  c.blocks[offset] = c.pred;
}

function dcRefine(bits, c, offset, state) {
  if (bits.bit()) c.blocks[offset] |= 1 << state.al;
}

function acFirst(bits, c, offset, state) {
  if (state.eobrun > 0) {
    state.eobrun--;
    return;
  }
  const blocks = c.blocks;
  for (let k = state.ss; k <= state.se; ) {
    const rs = bits.decode(c.ac);
    const s = rs & 15;
    const r = rs >> 4;
    if (s === 0) {
      if (r < 15) {
        state.eobrun = (1 << r) - 1 + bits.bits(r);
        break;
      }
      k += 16;
      continue;
    }
    k += r;
    if (k > 63) break;
    blocks[offset + ZIGZAG[k]] = bits.receive(s) * (1 << state.al);
    k++;
  }
}

function acRefine(bits, c, offset, state) {
  const blocks = c.blocks;
  const p1 = 1 << state.al;
  const m1 = -1 << state.al;
  let k = state.ss;
  const se = state.se;
  const refine = (z) => {
    const v = blocks[z];
    if (v !== 0 && bits.bit() && (v & p1) === 0) blocks[z] = v >= 0 ? v + p1 : v + m1;
  };
  if (state.eobrun === 0) {
    for (; k <= se; k++) {
      const rs = bits.decode(c.ac);
      let s = rs & 15;
      let r = rs >> 4;
      if (s) {
        s = bits.bit() ? p1 : m1;
      } else if (r !== 15) {
        state.eobrun = 1 << r;
        if (r) state.eobrun += bits.bits(r);
        break;
      }
      while (k <= se) {
        const z = offset + ZIGZAG[k];
        if (blocks[z] !== 0) {
          refine(z);
        } else {
          if (r === 0) break;
          r--;
        }
        k++;
      }
      if (s && k <= se) blocks[offset + ZIGZAG[k]] = s;
    }
  }
  if (state.eobrun > 0) {
    for (; k <= se; k++) refine(offset + ZIGZAG[k]);
    state.eobrun--;
  }
}

// Dequantizes and inverse-transforms every block of a component into a plane
// of stride * 8 by rows * 8 samples.
function plane(c, table) {
  const width = c.stride * 8;
  const out = new Uint8Array(width * c.rows * 8);
  const q = new Float32Array(64);
  for (let i = 0; i < 64; i++) q[i] = (table ? table[i] : 1) * AAN[i];
  const work = new Float32Array(64);
  const blocks = c.blocks;
  for (let row = 0; row < c.rows; row++) {
    for (let col = 0; col < c.stride; col++) {
      const offset = (row * c.stride + col) * 64;
      idct(blocks, offset, q, work);
      let o = row * 8 * width + col * 8;
      for (let y = 0; y < 8; y++, o += width) {
        for (let x = 0; x < 8; x++) {
          const v = (work[y * 8 + x] + 128.5) | 0;
          out[o + x] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
      }
    }
  }
  return { out, width };
}

// The AAN float inverse DCT (libjpeg's jidctflt), columns then rows.
function idct(blocks, offset, q, work) {
  for (let col = 0; col < 8; col++) {
    const i = offset + col;
    if (
      blocks[i + 8] === 0 &&
      blocks[i + 16] === 0 &&
      blocks[i + 24] === 0 &&
      blocks[i + 32] === 0 &&
      blocks[i + 40] === 0 &&
      blocks[i + 48] === 0 &&
      blocks[i + 56] === 0
    ) {
      const dcValue = blocks[i] * q[col];
      for (let r = 0; r < 8; r++) work[r * 8 + col] = dcValue;
      continue;
    }
    let tmp0 = blocks[i] * q[col];
    let tmp1 = blocks[i + 16] * q[16 + col];
    let tmp2 = blocks[i + 32] * q[32 + col];
    let tmp3 = blocks[i + 48] * q[48 + col];
    let tmp10 = tmp0 + tmp2;
    let tmp11 = tmp0 - tmp2;
    let tmp13 = tmp1 + tmp3;
    let tmp12 = (tmp1 - tmp3) * 1.414213562 - tmp13;
    tmp0 = tmp10 + tmp13;
    tmp3 = tmp10 - tmp13;
    tmp1 = tmp11 + tmp12;
    tmp2 = tmp11 - tmp12;
    let tmp4 = blocks[i + 8] * q[8 + col];
    let tmp5 = blocks[i + 24] * q[24 + col];
    let tmp6 = blocks[i + 40] * q[40 + col];
    let tmp7 = blocks[i + 56] * q[56 + col];
    const z13 = tmp6 + tmp5;
    const z10 = tmp6 - tmp5;
    const z11 = tmp4 + tmp7;
    const z12 = tmp4 - tmp7;
    tmp7 = z11 + z13;
    tmp11 = (z11 - z13) * 1.414213562;
    const z5 = (z10 + z12) * 1.847759065;
    tmp10 = z12 * 1.082392200 - z5;
    tmp12 = z10 * -2.613125930 + z5;
    tmp6 = tmp12 - tmp7;
    tmp5 = tmp11 - tmp6;
    tmp4 = tmp10 + tmp5;
    work[col] = tmp0 + tmp7;
    work[56 + col] = tmp0 - tmp7;
    work[8 + col] = tmp1 + tmp6;
    work[48 + col] = tmp1 - tmp6;
    work[16 + col] = tmp2 + tmp5;
    work[40 + col] = tmp2 - tmp5;
    work[32 + col] = tmp3 + tmp4;
    work[24 + col] = tmp3 - tmp4;
  }
  for (let row = 0; row < 64; row += 8) {
    let tmp10 = work[row] + work[row + 4];
    let tmp11 = work[row] - work[row + 4];
    let tmp13 = work[row + 2] + work[row + 6];
    let tmp12 = (work[row + 2] - work[row + 6]) * 1.414213562 - tmp13;
    const tmp0 = tmp10 + tmp13;
    const tmp3 = tmp10 - tmp13;
    const tmp1 = tmp11 + tmp12;
    const tmp2 = tmp11 - tmp12;
    const z13 = work[row + 5] + work[row + 3];
    const z10 = work[row + 5] - work[row + 3];
    const z11 = work[row + 1] + work[row + 7];
    const z12 = work[row + 1] - work[row + 7];
    const tmp7 = z11 + z13;
    tmp11 = (z11 - z13) * 1.414213562;
    const z5 = (z10 + z12) * 1.847759065;
    tmp10 = z12 * 1.082392200 - z5;
    tmp12 = z10 * -2.613125930 + z5;
    const tmp6 = tmp12 - tmp7;
    const tmp5 = tmp11 - tmp6;
    const tmp4 = tmp10 + tmp5;
    work[row] = tmp0 + tmp7;
    work[row + 7] = tmp0 - tmp7;
    work[row + 1] = tmp1 + tmp6;
    work[row + 6] = tmp1 - tmp6;
    work[row + 2] = tmp2 + tmp5;
    work[row + 5] = tmp2 - tmp5;
    work[row + 4] = tmp3 + tmp4;
    work[row + 3] = tmp3 - tmp4;
  }
}

function output(frame, quant, adobe, jfif) {
  const { width, height, components, maxH, maxV } = frame;
  const planes = components.map((c) => plane(c, quant[c.quant]));
  const n = width * height;
  // Which sample of each plane each output column reads.
  const columns = components.map((c) => {
    const xs = new Int32Array(width);
    for (let x = 0; x < width; x++) xs[x] = Math.floor((x * c.h) / maxH);
    return xs;
  });
  const rowStart = (k, y) => Math.floor((y * components[k].v) / maxV) * planes[k].width;
  if (components.length === 1) {
    const data = new Uint8Array(n);
    const src = planes[0].out;
    const xs = columns[0];
    for (let y = 0, i = 0; y < height; y++) {
      const base = rowStart(0, y);
      for (let x = 0; x < width; x++) data[i++] = src[base + xs[x]];
    }
    return { width, height, kind: "gray", data };
  }
  // Three components are YCbCr unless an Adobe marker says RGB (or the
  // component ids spell R, G, B with no JFIF marker); four are CMYK or YCCK,
  // stored inverted as Adobe writes them.
  const rgbIds = components.length === 3 && components[0].id === 0x52 && components[1].id === 0x47 && components[2].id === 0x42;
  const transform = components.length === 3 ? adobe !== 0 && !(rgbIds && !jfif && adobe < 0) : adobe === 2;
  const four = components.length === 4;
  const data = new Uint8Array(n * 3);
  const [p0, p1, p2] = [planes[0].out, planes[1].out, planes[2].out];
  const p3 = four ? planes[3].out : null;
  const [x0, x1, x2] = columns;
  const x3 = four ? columns[3] : null;
  // Fixed-point YCbCr to RGB, 16 fractional bits.
  const crR = new Int32Array(256);
  const cbB = new Int32Array(256);
  const crG = new Int32Array(256);
  const cbG = new Int32Array(256);
  for (let v = 0; v < 256; v++) {
    const d = v - 128;
    crR[v] = Math.round(1.402 * 65536 * d);
    cbB[v] = Math.round(1.772 * 65536 * d);
    crG[v] = Math.round(-0.714136 * 65536 * d);
    cbG[v] = Math.round(-0.344136 * 65536 * d);
  }
  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  for (let y = 0, i = 0; y < height; y++) {
    const r0 = rowStart(0, y);
    const r1 = rowStart(1, y);
    const r2 = rowStart(2, y);
    const r3 = four ? rowStart(3, y) : 0;
    for (let x = 0; x < width; x++, i += 3) {
      let a = p0[r0 + x0[x]];
      let b = p1[r1 + x1[x]];
      let c = p2[r2 + x2[x]];
      if (transform) {
        const Y = (a << 16) + 32768;
        const cb = b;
        a = clamp((Y + crR[c]) >> 16);
        b = clamp((Y + cbG[cb] + crG[c]) >> 16);
        c = clamp((Y + cbB[cb]) >> 16);
      }
      if (four) {
        const k = p3[r3 + x3[x]];
        a = Math.round((a * k) / 255);
        b = Math.round((b * k) / 255);
        c = Math.round((c * k) / 255);
      }
      data[i] = a;
      data[i + 1] = b;
      data[i + 2] = c;
    }
  }
  return { width, height, kind: "rgb", data };
}
