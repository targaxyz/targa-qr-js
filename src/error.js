// Why an image was not scanned. An image without a QR code is not an error:
// it gives an empty report.

const MESSAGES = {
  encoded_too_large: (e) => `the file is ${e.bytes} bytes, over the limit of ${e.max}`,
  too_many_pixels: (e) => `the image is ${e.width} by ${e.height} pixels, over the limit of ${e.max} pixels`,
  side_too_long: (e) => `the image is ${e.width} by ${e.height} pixels, over the limit of ${e.max} for a side`,
  unsupported_format: () => "not a PNG, JPEG, WebP or GIF image",
  undecodable: (e) => `the image could not be decoded: ${e.reason}`,
  bad_dimensions: (e) => `${e.len} bytes do not make a ${e.width} by ${e.height} grey image`,
};

/** Every error code, as `QrError.code` holds it. */
export const ERROR_CODES = Object.freeze(Object.keys(MESSAGES));

/**
 * The error a scan rejects with. `code` says which limit or problem it was;
 * the other fields are the numbers behind it, as in the Rust crate's `Error`.
 */
export class QrError extends Error {
  constructor(code, fields = {}) {
    const message = MESSAGES[code] ? MESSAGES[code](fields) : String(code);
    super(message);
    this.name = "QrError";
    this.code = code;
    for (const [key, value] of Object.entries(fields)) this[key] = value;
  }
}
