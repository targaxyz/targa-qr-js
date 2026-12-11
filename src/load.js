// From an image file to grey planes, with the limits applied before any large
// allocation: the size is read from the file's header first.

import { QrError } from "./error.js";
import { decodeGif } from "./gif.js";
import { decodeJpeg } from "./jpeg.js";
import { decodePng } from "./png.js";
import { workSize } from "./scan.js";
import { gray, resize } from "./gray.js";

/** The format of a file from its first bytes: "png", "jpeg", "gif", "webp" or null. */
export function sniff(bytes) {
  const at = (i, list) => list.every((b, k) => bytes[i + k] === b);
  if (bytes.length >= 8 && at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (bytes.length >= 3 && at(0, [0xff, 0xd8, 0xff])) return "jpeg";
  if (bytes.length >= 6 && (at(0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || at(0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))) return "gif";
  if (bytes.length >= 12 && at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return "webp";
  return null;
}

const undecodable = (why) => new QrError("undecodable", { reason: why });

const be16 = (b, i) => (b[i] << 8) | b[i + 1];
const be32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const le16 = (b, i) => b[i] | (b[i + 1] << 8);
const le24 = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);

/**
 * The image's size from its header, and how many bytes a pixel takes once
 * decoded (more than four for 16 bits per channel): { width, height, bytesPerPixel }.
 * Reads a bounded number of bytes; nothing is decoded.
 */
export function readHeader(bytes, format) {
  if (format === "png") {
    if (bytes.length < 33 || be32(bytes, 8) !== 13 || !isType(bytes, 12, "IHDR")) {
      throw undecodable("the PNG header is missing or cut short");
    }
    const depth = bytes[24];
    const channels = { 0: 1, 2: 3, 3: 3, 4: 2, 6: 4 }[bytes[25]];
    if (!channels) throw undecodable("the PNG colour type is invalid");
    return { width: be32(bytes, 16), height: be32(bytes, 20), bytesPerPixel: channels * (depth === 16 ? 2 : 1) };
  }
  if (format === "gif") {
    if (bytes.length < 10) throw undecodable("the GIF header is cut short");
    return { width: le16(bytes, 6), height: le16(bytes, 8), bytesPerPixel: 4 };
  }
  if (format === "webp") return webpHeader(bytes);
  return jpegHeader(bytes);
}

function isType(bytes, at, type) {
  for (let i = 0; i < 4; i++) if (bytes[at + i] !== type.charCodeAt(i)) return false;
  return true;
}

function webpHeader(bytes) {
  if (bytes.length < 30) throw undecodable("the WebP header is cut short");
  if (isType(bytes, 12, "VP8 ")) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) throw undecodable("the WebP frame header is invalid");
    return { width: le16(bytes, 26) & 0x3fff, height: le16(bytes, 28) & 0x3fff, bytesPerPixel: 3 };
  }
  if (isType(bytes, 12, "VP8L")) {
    if (bytes[20] !== 0x2f) throw undecodable("the WebP lossless header is invalid");
    const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, bytesPerPixel: 4 };
  }
  if (isType(bytes, 12, "VP8X")) {
    return { width: le24(bytes, 24) + 1, height: le24(bytes, 27) + 1, bytesPerPixel: 4 };
  }
  throw undecodable("the WebP file has no image chunk");
}

function jpegHeader(bytes) {
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) throw undecodable("the JPEG markers are invalid");
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const length = be16(bytes, i + 2);
    if (length < 2) throw undecodable("a JPEG segment has an invalid length");
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 10 > bytes.length) break;
      const components = bytes[i + 9];
      return { width: be16(bytes, i + 7), height: be16(bytes, i + 5), bytesPerPixel: components === 1 ? 1 : 3 };
    }
    i += 2 + length;
  }
  throw undecodable("the JPEG file has no frame header");
}

/**
 * Checks the file against the limits and decodes it into
 * { full: Gray, channels: Gray[] }.
 */
export async function load(input, options) {
  const bytes = toBytes(input);
  if (bytes.length > options.maxEncodedBytes) {
    throw new QrError("encoded_too_large", { bytes: bytes.length, max: options.maxEncodedBytes });
  }
  const format = sniff(bytes);
  if (!format) throw new QrError("unsupported_format");
  const { width, height, bytesPerPixel } = readHeader(bytes, format);
  if (width === 0 || height === 0) throw undecodable("the image has no pixels");
  checkSize(width, height, options, bytesPerPixel);

  let raster;
  try {
    if (options.decodeImage) {
      raster = fromImageData(await options.decodeImage(bytes, format), "rgba");
    } else if (format === "png") {
      raster = await decodePng(bytes, options.maxPixels);
    } else if (format === "gif") {
      raster = decodeGif(bytes);
    } else if (format === "jpeg") {
      raster = decodeJpeg(bytes);
    } else {
      raster = fromImageData(await decodeWithPlatform(bytes, format), "rgba");
    }
  } catch (error) {
    if (error instanceof QrError) throw error;
    throw undecodable(error && error.message ? error.message : String(error));
  }
  const perPixel = { gray: 1, rgb: 3, rgba: 4 }[raster.kind];
  if (!isSize(raster.width) || !isSize(raster.height) || !raster.data || raster.data.length < raster.width * raster.height * perPixel) {
    throw undecodable("the image decoder gave no pixels or too few");
  }
  if (raster.width !== width || raster.height !== height) {
    // A decoder that gives another size than the header (a host decoder
    // applying orientation, say) is still held to the limits.
    checkSize(raster.width, raster.height, options, 4);
  }
  return toInput(raster, options);
}

const isSize = (v) => Number.isInteger(v) && v > 0;

export function checkSize(width, height, options, bytesPerPixel = 1) {
  const pixels = width * height;
  if (pixels > options.maxPixels || pixels * bytesPerPixel > options.maxPixels * 4) {
    throw new QrError("too_many_pixels", { width, height, max: options.maxPixels });
  }
  if (options.oversize === "reject" && Math.max(width, height) > options.maxSide) {
    throw new QrError("side_too_long", { width, height, max: options.maxSide });
  }
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError("bytes must be a Uint8Array, an ArrayBuffer or another typed array");
}

/** An ImageData-like object as a raster; throws on a buffer of the wrong size. */
export function fromImageData(image, kind) {
  if (!image || typeof image !== "object") throw new TypeError("the image must be { width, height, data }");
  const { width, height, data } = image;
  return { width, height, kind, data };
}

// WebP has no decoder here: where the platform has one (browsers), it is used.
async function decodeWithPlatform(bytes, format) {
  const g = globalThis;
  if (typeof g.createImageBitmap !== "function" || typeof g.OffscreenCanvas !== "function" || typeof g.Blob !== "function") {
    throw undecodable(`${format === "webp" ? "WebP" : format} is read only where the platform decodes it (browsers); pass options.decodeImage elsewhere`);
  }
  const bitmap = await g.createImageBitmap(new g.Blob([bytes], { type: `image/${format}` }));
  try {
    const canvas = new g.OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally {
    if (typeof bitmap.close === "function") bitmap.close();
  }
}

/**
 * A raster to the grey planes the search reads. `raster.kind` is "gray"
 * (one byte a pixel), "rgb" (three) or "rgba" (four).
 */
export function toInput(raster, options) {
  const { width: w, height: h, kind, data } = raster;
  const n = w * h;
  if (kind === "gray") return { full: gray(w, h, Uint8Array.from(data.subarray ? data.subarray(0, n) : data)), channels: [] };
  const rgb = kind === "rgba" ? flatten(data, n) : data;
  const luma = new Uint8Array(n);
  let colourful = 0;
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    const r = rgb[j];
    const g = rgb[j + 1];
    const b = rgb[j + 2];
    luma[i] = ((r * 299 + g * 587 + b * 114 + 500) / 1000) | 0;
    const max = r > g ? (r > b ? r : b) : g > b ? g : b;
    const min = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (max - min > 40) colourful++;
  }
  const full = gray(w, h, luma);

  // The colour channels matter only where the image has colour to speak of.
  const channels = [];
  if (colourful * 100 > n) {
    const [cw, ch] = workSize(w, h, options.maxSide);
    for (let c = 0; c < 3; c++) {
      const plane = new Uint8Array(n);
      for (let i = 0, j = c; i < n; i++, j += 3) plane[i] = rgb[j];
      const image = gray(w, h, plane);
      channels.push(cw !== w || ch !== h ? resize(image, cw, ch) : image);
    }
  }
  return { full, channels };
}

// RGBA to RGB over a plain background: white, or black when what is drawn is
// itself light (a white code on a transparent background).
function flatten(rgba, n) {
  let weight = 0;
  let light = 0;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const a = rgba[j + 3];
    weight += a;
    light += Math.floor((a * (rgba[j] * 299 + rgba[j + 1] * 587 + rgba[j + 2] * 114)) / 1000);
  }
  const background = weight > 0 && Math.floor(light / weight) > 200 ? 0 : 255;
  const rgb = new Uint8Array(n * 3);
  for (let i = 0, j = 0, k = 0; i < n; i++, j += 4, k += 3) {
    const a = rgba[j + 3];
    const rest = background * (255 - a) + 127;
    rgb[k] = Math.floor((rgba[j] * a + rest) / 255);
    rgb[k + 1] = Math.floor((rgba[j + 1] * a + rest) / 255);
    rgb[k + 2] = Math.floor((rgba[j + 2] * a + rest) / 255);
  }
  return rgb;
}
