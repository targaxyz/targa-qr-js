// The decoder, behind one function: zxing-cpp compiled to WebAssembly, through
// the reader-only build of zxing-wasm.
//
// zxing-cpp's QR reader finds the finder patterns (the three squares in a
// code's corners), groups them into candidate codes, then samples and decodes
// each candidate. A sheet covered with finder patterns yields tens of
// thousands of candidates, and the search compares every place that looks
// like a finder pattern with every pattern found so far. A call into the
// WebAssembly module cannot be interrupted, so an image with too many such
// places is not given to it at all (`looksFlooded`), as in the Rust crate.

import { prepareZXingModule, purgeZXingModule, readBarcodes } from "zxing-wasm/reader";
import { defaultWasmBinary } from "#wasm";

/**
 * The largest payload a QR code can hold is 2,953 bytes (version 40, level L).
 * Anything a decoder returns beyond a generous multiple of that is dropped.
 */
const MAX_PAYLOAD = 8 * 1024;

/**
 * zxing-cpp looks for finder patterns in every third row. A row of an
 * ordinary image has a few such places at most: a page of text or a photo of
 * 1280 pixels has around a thousand in all, a sheet of finder patterns tens of
 * thousands. Above the limit the image is not searched.
 */
const MAX_FINDER_LIKE_RUNS = 8000;

const READER_OPTIONS = Object.freeze({
  formats: ["QRCode"],
  tryHarder: true,
  // The search does its own inversion and scaling, pass by pass, so each code
  // reports the preparation that made it readable. A QR code is found at any
  // angle without turning the image.
  tryRotate: false,
  tryInvert: false,
  tryDownscale: false,
  tryDenoise: false,
  binarizer: "LocalAverage",
  isPure: false,
  returnErrors: false,
  textMode: "Plain",
  characterSet: "Unknown",
});

let ready = null;

/**
 * Loads the decoder's WebAssembly module, once; scans call it themselves.
 * Call it first to load the module from somewhere else, or ahead of the
 * first scan:
 *
 * - `{ wasmUrl }`: where to fetch zxing_reader.wasm (your own server).
 * - `{ wasmBinary }`: the module's bytes.
 * - `{ locateFile }`, or any other Emscripten module override.
 *
 * Without options Node.js reads the file from the installed zxing-wasm
 * package, and browsers fetch it where zxing-wasm does by default (the
 * jsDelivr CDN, pinned to its version).
 */
export function loadDecoder(options) {
  if (options && typeof options === "object" && Object.keys(options).length > 0) {
    const { wasmUrl, ...overrides } = options;
    if (wasmUrl !== undefined) {
      const url = String(wasmUrl);
      overrides.locateFile = (path, prefix) => (path.endsWith(".wasm") ? url : prefix + path);
    }
    ready = prepareZXingModule({ overrides, fireImmediately: true });
  } else if (!ready) {
    ready = defaultWasmBinary().then((wasmBinary) =>
      prepareZXingModule(wasmBinary ? { overrides: { wasmBinary }, fireImmediately: true } : { fireImmediately: true }),
    );
  }
  const current = ready;
  return current.then(
    () => undefined,
    (error) => {
      // A failed load is tried again on the next call.
      if (ready === current) {
        ready = null;
        purgeZXingModule();
      }
      throw error;
    },
  );
}

/**
 * Every code read in `image`, up to `wanted` of them, as
 * { payload: Uint8Array, corners: [[x, y] x 4] } in the image's coordinates.
 */
export async function decode(image, wanted) {
  const { w, h, px } = image;
  if (w < 21 || h < 21) {
    // Smaller than the smallest code at one pixel per module.
    return [];
  }
  if (w >= 40 && h >= 40 && looksFlooded(hybridBinarize(image), w, h)) return [];
  // The reader takes RGBA and turns it grey with (306 r + 601 g + 117 b + 512) >> 10,
  // which gives back exactly the grey value when r = g = b.
  const data = new Uint8Array(w * h * 4);
  for (let i = 0, j = 0; i < px.length; i++, j += 4) {
    const v = px[i];
    data[j] = v;
    data[j + 1] = v;
    data[j + 2] = v;
    data[j + 3] = 255;
  }
  let results;
  try {
    results = await readBarcodes(
      { width: w, height: h, data, colorSpace: "srgb" },
      { ...READER_OPTIONS, maxNumberOfSymbols: Math.min(Math.max(wanted, 1), 255) },
    );
  } catch (error) {
    if (isLoadError(error)) throw error;
    // The decoder failing on one prepared image is "no code" for that pass.
    return [];
  }
  const found = [];
  for (const result of results) {
    if (!result.isValid || result.format !== "QRCode") continue;
    const payload = result.bytes;
    if (!payload || payload.length === 0 || payload.length > MAX_PAYLOAD) continue;
    const p = result.position;
    const corners = [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft].map((c) => [c.x, c.y]);
    if (!corners.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))) continue;
    found.push({ payload: Uint8Array.from(payload), corners });
    if (found.length >= wanted) break;
  }
  return found;
}

function isLoadError(error) {
  return error instanceof TypeError || /wasm|fetch|WebAssembly/i.test(String(error && error.message));
}

/**
 * zxing's HybridBinarizer (zxing-cpp's "LocalAverage"): a threshold per 8 by
 * 8 block from the blocks around it. Black is 1. Needs at least 40 by 40.
 */
export function hybridBinarize(image) {
  const { w, h, px } = image;
  const subW = (w >> 3) + (w & 7 ? 1 : 0);
  const subH = (h >> 3) + (h & 7 ? 1 : 0);
  const points = new Int32Array(subW * subH);
  for (let by = 0; by < subH; by++) {
    const yo = Math.min(by << 3, h - 8);
    for (let bx = 0; bx < subW; bx++) {
      const xo = Math.min(bx << 3, w - 8);
      let sum = 0;
      let min = 255;
      let max = 0;
      for (let yy = 0; yy < 8; yy++) {
        const row = (yo + yy) * w + xo;
        for (let xx = 0; xx < 8; xx++) {
          const p = px[row + xx];
          sum += p;
          if (p < min) min = p;
          if (p > max) max = p;
        }
      }
      let average = sum >> 6;
      if (max - min <= 24) {
        average = min >> 1;
        if (by > 0 && bx > 0) {
          const neighbours = (points[(by - 1) * subW + bx] + 2 * points[by * subW + bx - 1] + points[(by - 1) * subW + bx - 1]) >> 2;
          if (min < neighbours) average = neighbours;
        }
      }
      points[by * subW + bx] = average;
    }
  }
  const bits = new Uint8Array(w * h);
  const cap = (v, high) => (v < 2 ? 2 : Math.min(v, high));
  for (let by = 0; by < subH; by++) {
    const yo = Math.min(by << 3, h - 8);
    const top = cap(by, subH - 3);
    for (let bx = 0; bx < subW; bx++) {
      const xo = Math.min(bx << 3, w - 8);
      const left = cap(bx, subW - 3);
      let sum = 0;
      for (let z = -2; z <= 2; z++) {
        const row = (top + z) * subW + left;
        sum += points[row - 2] + points[row - 1] + points[row] + points[row + 1] + points[row + 2];
      }
      const threshold = Math.floor(sum / 25);
      for (let yy = 0; yy < 8; yy++) {
        const row = (yo + yy) * w + xo;
        for (let xx = 0; xx < 8; xx++) bits[row + xx] = px[row + xx] <= threshold ? 1 : 0;
      }
    }
  }
  return bits;
}

/**
 * Counts, in the rows the finder-pattern search scans, the places it would
 * stop at: dark, light, dark, light, dark, with the middle run the widest.
 * An upper bound on the work of that search, found in one cheap sweep; true
 * when it is over MAX_FINDER_LIKE_RUNS.
 */
export function looksFlooded(bits, w, h) {
  let places = 0;
  const runs = new Int32Array(w + 2);
  for (let y = 2; y < h; y += 3) {
    // Run lengths along the row, starting with a light run (possibly empty).
    let count = 0;
    let dark = 0;
    let length = 0;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (bits[row + x] !== dark) {
        runs[count++] = length;
        dark ^= 1;
        length = 0;
      }
      length++;
    }
    runs[count++] = length;
    // Dark runs sit at the odd positions.
    for (let at = 1; at < count - 4; at += 2) {
      const middle = runs[at + 2];
      if (middle >= 3 && middle >= 2 * Math.max(runs[at], runs[at + 4]) && middle >= Math.max(runs[at + 1], runs[at + 3])) {
        places++;
      }
    }
    if (places > MAX_FINDER_LIKE_RUNS) return true;
  }
  return false;
}
