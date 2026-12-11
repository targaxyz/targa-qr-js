import type { Finding } from "targa-finding";

export type { Confidence, Finding, Kind, Reason } from "targa-finding";

/** What a payload is. */
export type Label = "link" | "email" | "phone" | "wifi" | "contact_card" | "text";

/** A preparation applied to the image before a code could be read, by its stable code. */
export type Step =
  | "decoded_directly"
  | "colour_channel"
  | "contrast_stretched"
  | "thresholded"
  | "sharpened"
  | "inverted"
  | "upscaled"
  | "downscaled"
  | "quiet_zone_added"
  | "cropped_region";

/** What to do with an image whose longest side is over `maxSide`. */
export type Oversize = "downscale" | "reject";

/** The format of an image file, as found from its first bytes. */
export type ImageFormat = "png" | "jpeg" | "gif" | "webp";

/** RGBA pixels: a browser ImageData, or any object of this shape. Four bytes a pixel. */
export interface ImageDataLike {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array | ArrayBuffer | ArrayLike<number>;
}

/** The limits and the time budget of a scan. Every field is optional. */
export interface Options {
  /** How long a call may search, in milliseconds. Checked between passes; the first pass always runs. Default 250. */
  timeBudget?: number;
  /** The largest file accepted, in bytes. Default 16 MiB. */
  maxEncodedBytes?: number;
  /** The largest image accepted, in pixels, read from the header before decoding. Default 25,000,000. */
  maxPixels?: number;
  /** The longest side searched whole; values under 64 count as 64. Default 1280. */
  maxSide?: number;
  /** What happens to an image over `maxSide`. Default "downscale". */
  oversize?: Oversize;
  /** Stop after this many codes. Default 16. */
  maxCodes?: number;
  /**
   * Decodes image files yourself (with sharp, say, or for WebP outside a
   * browser). Called after the header limits pass; returns RGBA pixels.
   */
  decodeImage?: (bytes: Uint8Array, format: ImageFormat) => ImageDataLike | Promise<ImageDataLike>;
}

/** The default options. */
export declare const DEFAULT_OPTIONS: Readonly<Required<Omit<Options, "decodeImage">>>;

/** Every step, in the Rust crate's order. */
export declare const STEPS: readonly Step[];

/** Every label. */
export declare const LABELS: readonly Label[];

/** No prepared image is over this many pixels. */
export declare const MAX_PASS_PIXELS: number;

/** One QR code read from an image, with more detail than its finding. */
export declare class QrCode {
  constructor(payload: Uint8Array, bounds: [number, number][], steps: Step[]);
  /** The decoded payload, byte for byte. */
  payload: Uint8Array;
  /** The payload as text; bytes that are not UTF-8 become U+FFFD. */
  text: string;
  /** The four corners of the code in the original image, as [x, y]. Approximate after a resize. */
  bounds: [number, number][];
  /** The preparations applied before the code was read; ["decoded_directly"] when none. */
  steps: Step[];
  /** What the payload is. */
  label(): Label;
  /** True when the payload is not valid UTF-8. */
  isLossy(): boolean;
  /** The box around the code in the original image: [left, top, width, height]. */
  rect(): [number, number, number, number];
  /** The code as a finding of kind "qr_code". */
  finding(): Finding;
  /** As the Rust crate serializes it: payload as an array of bytes. */
  toJSON(): { payload: number[]; text: string; bounds: [number, number][]; steps: Step[] };
}

/** What a scan found. An image without a code gives empty lists, not an error. */
export interface Report {
  /** One finding per code, in the order the codes were found. */
  findings: Finding[];
  /** The same codes with payload bytes, position and steps. */
  codes: QrCode[];
  /** True when the time budget ran out before every pass had run. */
  timedOut: boolean;
  /** How many prepared images were given to the decoder. */
  passes: number;
}

export type ErrorCode = "encoded_too_large" | "too_many_pixels" | "side_too_long" | "unsupported_format" | "undecodable" | "bad_dimensions";

/** Every error code. */
export declare const ERROR_CODES: readonly ErrorCode[];

/** Why an image was not scanned. The fields that apply to the code are set. */
export declare class QrError extends Error {
  constructor(code: ErrorCode, fields?: Record<string, unknown>);
  name: "QrError";
  code: ErrorCode;
  /** encoded_too_large: the file's size. */
  bytes?: number;
  /** The limit that was passed. */
  max?: number;
  /** too_many_pixels, side_too_long, bad_dimensions: the size given. */
  width?: number;
  height?: number;
  /** bad_dimensions: the length of the buffer given. */
  len?: number;
  /** undecodable: what the image reader reported. */
  reason?: string;
}

/** Where the decoder's WebAssembly module comes from. */
export interface DecoderOptions {
  /** The URL of zxing_reader.wasm, for serving it yourself. */
  wasmUrl?: string | URL;
  /** The module's bytes. */
  wasmBinary?: ArrayBuffer | Uint8Array;
  /** Any other Emscripten module override, such as locateFile. */
  [override: string]: unknown;
}

/** Loads the decoder once; scans call it themselves. Pass options to load it from elsewhere. */
export declare function loadDecoder(options?: DecoderOptions): Promise<void>;

/** Scans an image file (PNG, JPEG, GIF; WebP where the platform decodes it) with the default options. */
export declare function scan(bytes: Uint8Array | ArrayBuffer | ArrayBufferView): Promise<Report>;

/** Scans an image file under the given limits and time budget. */
export declare function scanWith(bytes: Uint8Array | ArrayBuffer | ArrayBufferView, options?: Options): Promise<Report>;

/** Scans grey pixels: one byte per pixel, row by row, width * height in all. */
export declare function scanLuma(
  width: number,
  height: number,
  luma: Uint8Array | Uint8ClampedArray | ArrayBuffer | ArrayLike<number>,
  options?: Options,
): Promise<Report>;

/** Scans RGBA pixels: an ImageData or any { width, height, data }. */
export declare function scanImageData(image: ImageDataLike, options?: Options): Promise<Report>;

/** The options with the defaults filled in; throws a TypeError on a bad value. */
export declare function resolveOptions(options?: Options): Required<Omit<Options, "decodeImage">> & Pick<Options, "decodeImage">;

/** The label a payload text gets. */
export declare function payloadLabel(text: string): Label;

/** One sentence about a step for a moderator; "" for an unknown step. The wording may change. */
export declare function stepDetail(step: Step | string): string;
