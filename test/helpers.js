// Shared by the tests: fixtures, generated grey images, a PNG writer.
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const FIXTURES = new URL("./fixtures/", import.meta.url);

/** The bytes of a fixture file. */
export function fixture(path) {
  return new Uint8Array(readFileSync(new URL(path, FIXTURES)));
}

/** The JSON index of a fixture set, as written by scripts/make-fixtures. */
export function index(name) {
  return JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES), "utf8"));
}

/** A small deterministic random number generator (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return {
    next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    below(n) {
      return Math.floor(this.next() * n);
    },
  };
}

export function noise(w, h, seed) {
  const r = rng(seed);
  const px = new Uint8Array(w * h);
  for (let i = 0; i < px.length; i++) px[i] = r.below(256);
  return px;
}

/** A sheet covered with finder patterns, the three squares a decoder looks for first. */
export function finderFlood(side, module) {
  const luma = new Uint8Array(side * side).fill(255);
  const cell = 9 * module;
  for (let cy = 0; cy < Math.floor(side / cell); cy++) {
    for (let cx = 0; cx < Math.floor(side / cell); cx++) {
      for (let y = 0; y < 7 * module; y++) {
        for (let x = 0; x < 7 * module; x++) {
          const mx = Math.floor(x / module);
          const my = Math.floor(y / module);
          const ring = mx === 0 || my === 0 || mx === 6 || my === 6;
          const core = mx >= 2 && mx <= 4 && my >= 2 && my <= 4;
          if (ring || core) luma[(cy * cell + module + y) * side + cx * cell + module + x] = 0;
        }
      }
    }
  }
  return luma;
}

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(bytes) {
  let c = -1;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

/** A PNG file of grey (channels 1) or RGB(A) (3 or 4) pixels, Adam7-interlaced if asked. */
export function png(w, h, px, channels = 1, interlace = false) {
  const colour = { 1: 0, 2: 4, 3: 2, 4: 6 }[channels];
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, w);
  view.setUint32(4, h);
  header[8] = 8;
  header[9] = colour;
  header[12] = interlace ? 1 : 0;
  const rows = [];
  for (const [x0, y0, dx, dy] of interlace ? ADAM7 : [[0, 0, 1, 1]]) {
    for (let y = y0; y < h; y += dy) {
      const row = [0];
      for (let x = x0; x < w; x += dx) for (let c = 0; c < channels; c++) row.push(px[(y * w + x) * channels + c]);
      if (row.length > 1) rows.push(...row);
    }
  }
  const raw = Uint8Array.from(rows);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A PNG's header rewritten to claim another size, checksum included. */
export function pngClaiming(bytes, width, height) {
  const out = Uint8Array.from(bytes);
  const view = new DataView(out.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  view.setUint32(29, crc32(out.subarray(12, 29)));
  return out;
}

export async function timed(call) {
  const start = performance.now();
  const value = await call();
  return [value, performance.now() - start];
}
