// Read the QR codes in avatars and posted images, so a platform can check
// what they carry.
//
// Scammers put links and contact details in QR codes because a text filter
// never sees them. This package finds the codes in an image and returns each
// payload as a finding, labelled link, email, phone, wifi, contact_card or
// text. It decodes with zxing-cpp (through zxing-wasm) and adds two things
// around it: image preparation, a bounded, ordered list of passes so that
// small, inverted, coloured, low-contrast or tightly cropped codes are read
// too; and safety limits, a time budget per call and limits on file size and
// pixel count checked before anything is decoded.
//
// The JavaScript port of the Rust crate targa-qr.

import { finding, reason } from "targa-finding";
import { label as labelOf } from "./classify.js";
import { loadDecoder } from "./decode.js";
import { QrError, ERROR_CODES } from "./error.js";
import { gray } from "./gray.js";
import { checkSize, load, toInput } from "./load.js";
import { MAX_PASS_PIXELS, now, search } from "./scan.js";

export { QrError, ERROR_CODES, MAX_PASS_PIXELS, loadDecoder };

/** The default limits and time budget, as in the Rust crate. */
export const DEFAULT_OPTIONS = Object.freeze({
  timeBudget: 250,
  maxEncodedBytes: 16 * 1024 * 1024,
  maxPixels: 25_000_000,
  maxSide: 1280,
  oversize: "downscale",
  maxCodes: 16,
});

const STEP_DETAILS = Object.freeze({
  decoded_directly: "the code was read without preparing the image",
  colour_channel: "the code was read in a single colour channel",
  contrast_stretched: "the code was read after stretching the image's contrast",
  thresholded: "the code was read after turning the image black and white",
  sharpened: "the code was read after sharpening the image",
  inverted: "the code is light on a dark background",
  upscaled: "the code was read after enlarging the image",
  downscaled: "the code was read in a smaller copy of the image",
  quiet_zone_added: "the code was read after adding a margin around the image",
  cropped_region: "the code was read in a part of the image",
});

/** Every preparation step, by its stable code, in the Rust crate's order. */
export const STEPS = Object.freeze(Object.keys(STEP_DETAILS));

/** The labels a payload can have. */
export const LABELS = Object.freeze(["link", "email", "phone", "wifi", "contact_card", "text"]);

/** One sentence for a moderator about a step. The wording may change between releases. */
export function stepDetail(step) {
  return Object.prototype.hasOwnProperty.call(STEP_DETAILS, step) ? STEP_DETAILS[step] : "";
}

/** The label a payload text gets: "link", "email", "phone", "wifi", "contact_card" or "text". */
export function payloadLabel(text) {
  return labelOf(text);
}

const UTF8 = new TextDecoder("utf-8");
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

/** One QR code read from an image, with more detail than its finding. */
export class QrCode {
  /**
   * @param {Uint8Array} payload the decoded payload, byte for byte
   * @param {[number, number][]} bounds the four corners in the original image
   * @param {string[]} steps the preparations applied before it was read
   */
  constructor(payload, bounds, steps) {
    /** The decoded payload, byte for byte. */
    this.payload = payload;
    /** The payload as text; bytes that are not UTF-8 become U+FFFD. */
    this.text = UTF8.decode(payload);
    /** The four corners of the code in the original image, as [x, y]. */
    this.bounds = bounds;
    /** The preparations applied before the code was read. */
    this.steps = steps;
  }

  /** What the payload is: "link", "email", "phone", "wifi", "contact_card" or "text". */
  label() {
    return labelOf(this.text);
  }

  /** True when the payload is not valid UTF-8, so `text` is not exactly what the code holds. */
  isLossy() {
    try {
      STRICT_UTF8.decode(this.payload);
      return false;
    } catch {
      return true;
    }
  }

  /** The box around the code in the original image: [left, top, width, height]. */
  rect() {
    const xs = this.bounds.map((p) => p[0]);
    const ys = this.bounds.map((p) => p[1]);
    const x0 = xs.length ? Math.min(...xs) : 0;
    const x1 = xs.length ? Math.max(...xs) : 0;
    const y0 = ys.length ? Math.min(...ys) : 0;
    const y1 = ys.length ? Math.max(...ys) : 0;
    return [x0, y0, x1 - x0, y1 - y0];
  }

  /**
   * The code as a finding: kind "qr_code", the label, the text as value, one
   * reason per step. Confidence "high", or "medium" with the reason
   * "lossy_text" when the payload is not valid UTF-8.
   */
  finding() {
    const reasons = this.steps.map((step) => reason(step, stepDetail(step)));
    const lossy = this.isLossy();
    if (lossy) reasons.push(reason("lossy_text", "the payload is not valid UTF-8; unreadable bytes were replaced"));
    return finding("qr_code", this.label(), this.text, { confidence: lossy ? "medium" : "high", reasons });
  }

  /** The code as the Rust crate serializes it. */
  toJSON() {
    return { payload: Array.from(this.payload), text: this.text, bounds: this.bounds, steps: this.steps };
  }
}

/** The options with the defaults filled in and checked. */
export function resolveOptions(options = {}) {
  if (options === null || typeof options !== "object") throw new TypeError("options must be an object");
  const out = { ...DEFAULT_OPTIONS };
  for (const key of ["timeBudget", "maxEncodedBytes", "maxPixels", "maxSide", "maxCodes"]) {
    const value = options[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || Number.isNaN(value) || value < 0) {
      throw new TypeError(`options.${key} must be a number of zero or more`);
    }
    out[key] = value;
  }
  if (options.oversize !== undefined) {
    if (options.oversize !== "downscale" && options.oversize !== "reject") {
      throw new TypeError('options.oversize must be "downscale" or "reject"');
    }
    out.oversize = options.oversize;
  }
  if (options.decodeImage !== undefined && options.decodeImage !== null) {
    if (typeof options.decodeImage !== "function") throw new TypeError("options.decodeImage must be a function");
    out.decodeImage = options.decodeImage;
  }
  return out;
}

async function run(input, options, start) {
  const found = await search(input, options, start, (payload, bounds, steps) => new QrCode(payload, bounds, steps));
  return {
    findings: found.codes.map((code) => code.finding()),
    codes: found.codes,
    timedOut: found.timedOut,
    passes: found.passes,
  };
}

/** Scans an image file (PNG, JPEG, GIF, WebP) with the default options. */
export function scan(bytes) {
  return scanWith(bytes, DEFAULT_OPTIONS);
}

/**
 * Scans an image file under the given limits and time budget. The budget
 * covers the whole call, reading the file included; the limits on file size
 * and pixel count are checked on the header, before the image is decoded.
 */
export async function scanWith(bytes, options = {}) {
  const resolved = resolveOptions(options);
  await loadDecoder();
  const start = now();
  const input = await load(bytes, resolved);
  return run(input, resolved, start);
}

function bytesOf(data) {
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return Uint8Array.from(data);
  throw new TypeError("the pixels must be a Uint8Array, a Uint8ClampedArray, an ArrayBuffer or an array");
}

function badDimensions(width, height, len) {
  return new QrError("bad_dimensions", { width, height, len });
}

const isSize = (v) => Number.isInteger(v) && v > 0;

/**
 * Scans an image the caller has already decoded: `luma` holds one grey byte
 * per pixel, row by row, width * height in all.
 */
export async function scanLuma(width, height, luma, options = {}) {
  const resolved = resolveOptions(options);
  const px = bytesOf(luma);
  if (!isSize(width) || !isSize(height) || width * height !== px.length) throw badDimensions(width, height, px.length);
  checkSize(width, height, resolved);
  await loadDecoder();
  const start = now();
  return run({ full: gray(width, height, Uint8Array.from(px)), channels: [] }, resolved, start);
}

/**
 * Scans RGBA pixels: a browser ImageData (from a canvas, an ImageBitmap or a
 * video frame), or any { width, height, data } with four bytes a pixel.
 * Colour and transparency are handled as for a file.
 */
export async function scanImageData(image, options = {}) {
  const resolved = resolveOptions(options);
  if (!image || typeof image !== "object") throw new TypeError("the image must be { width, height, data }");
  const { width, height } = image;
  const data = bytesOf(image.data);
  if (!isSize(width) || !isSize(height) || width * height * 4 !== data.length) throw badDimensions(width, height, data.length);
  checkSize(width, height, resolved);
  await loadDecoder();
  const start = now();
  return run(toInput({ width, height, kind: "rgba", data }, resolved), resolved, start);
}
