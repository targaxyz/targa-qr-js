# targa-qr (JavaScript)

[![Tests](https://github.com/targaxyz/targa-qr-js/actions/workflows/test.yml/badge.svg)](https://github.com/targaxyz/targa-qr-js/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Read the QR codes in avatars and posted images, so a platform can check the links and contact details they carry, in JavaScript and TypeScript.

Scammers put a link, a phone number or a messenger handle in a QR code
because a text filter never sees it. This library finds the codes in an
uploaded image and returns what each one says, labelled as a link, an e-mail
address, a phone number, Wi-Fi settings, a contact card or plain text. It is
for chat apps, dating apps, job boards, marketplaces and any other place
where people upload pictures.

It does not contain a new decoder. It decodes with
[zxing-cpp](https://github.com/zxing-cpp/zxing-cpp), compiled to WebAssembly
by [zxing-wasm](https://www.npmjs.com/package/zxing-wasm), and adds the two
things a server needs around a decoder: **image preparation**, so more
real-world codes are read, and **safety limits**, so a crafted image cannot
stall the server.

ES modules, TypeScript types included. Node.js 18+, Deno, Bun and browsers.
The JavaScript port of the Rust crate
[`targa-qr`](https://github.com/targaxyz/targa-qr-rs): the same passes in the
same order, the same limits, labels and reason codes, and the tests replay
the Rust crate's test images with what the Rust crate read in each.

## Install

```sh
npm install targa-qr
```

## Example

```js
import { readFile } from "node:fs/promises";
import { scan } from "targa-qr";

const report = await scan(await readFile("avatar.png")); // PNG, JPEG, GIF; WebP in browsers
for (const finding of report.findings) {
  // link: https://t.me/+AbCdEf  [ 'inverted' ]
  console.log(`${finding.label}: ${finding.value}`, finding.reasons.map((r) => r.code));
}
if (report.timedOut) {
  // The time budget ran out; what was found so far is in the report.
}
```

In a browser, from a file input or a canvas:

```js
import { scan, scanImageData } from "targa-qr";

const report = await scan(new Uint8Array(await file.arrayBuffer()));
const fromCanvas = await scanImageData(canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height));
```

Each result is a [`Finding`](https://www.npmjs.com/package/targa-finding),
the result type shared by the Targa tools:

| Field | Value |
|---|---|
| `kind` | `"qr_code"` |
| `label` | What the payload is: see the table below |
| `value` | The decoded payload as text |
| `span`, `field` | Not set: a code has no position in a text. Its position in the image is in `code.bounds`. Set `field` yourself (`"avatar"`, `"attachment"`) if you scan several images |
| `confidence` | `"high"`: a payload is returned only when the code's error correction checks out. `"medium"` when the payload is not valid UTF-8 and the text is therefore not exact |
| `reasons` | Which preparation was needed, as stable codes: `decoded_directly`, `inverted`, `colour_channel`, `contrast_stretched`, `thresholded`, `sharpened`, `upscaled`, `downscaled`, `quiet_zone_added`, `cropped_region`; and `lossy_text` |

| Label | Payload |
|---|---|
| `link` | `http://`, `https://` and any other `scheme://`; `bitcoin:`, `tg:`, `geo:` and similar; `www.example.com`; `t.me/abc` |
| `email` | `mailto:`, `MATMSG:`, `SMTP:`, or a bare address |
| `phone` | `tel:`, `sms:`, `smsto:`, `mms:`, `mmsto:` |
| `wifi` | `WIFI:` network settings |
| `contact_card` | vCard, `MECARD:`, `BIZCARD:` |
| `text` | Anything else, including a sentence with a link inside it |

`report.codes` holds the same codes with more detail:

```js
import { scanLuma } from "targa-qr";

// One grey byte per pixel: use this when you have decoded the image yourself.
const report = await scanLuma(width, height, luma);
const code = report.codes[0];
code.payload;          // Uint8Array, the exact bytes
code.text;             // 'tel:+15550100'
code.label();          // 'phone'
code.steps;            // [ 'decoded_directly' ]
code.rect();           // [ left, top, width, height ] in the original image
code.bounds;           // the four corners, [x, y] each
code.finding();        // the same as report.findings[0]
```

## API

All scans are async and return a `Report`:
`{ findings, codes, timedOut, passes }`.

| Function | What it does |
|---|---|
| `scan(bytes)` | Scans an image file (`Uint8Array`, `ArrayBuffer` or another typed array) with the default options. |
| `scanWith(bytes, options)` | The same under your limits and time budget. |
| `scanLuma(width, height, luma, options?)` | Scans grey pixels: one byte per pixel, row by row. |
| `scanImageData(imageData, options?)` | Scans RGBA pixels: a browser `ImageData`, or any `{ width, height, data }` with four bytes a pixel. Colour and transparency are handled as for a file. |
| `loadDecoder(options?)` | Loads the WebAssembly decoder. Scans call it themselves; call it first to choose where the `.wasm` file comes from (see below) or to load it ahead of the first scan. |
| `payloadLabel(text)` | The label a payload text gets. |
| `stepDetail(step)` | One sentence about a step, for a moderator. |
| `QrCode` | The class of `report.codes`: `payload`, `text`, `bounds`, `steps`, `label()`, `isLossy()`, `rect()`, `finding()`. |
| `QrError` | What a scan rejects with; `error.code` says why. |
| `DEFAULT_OPTIONS`, `STEPS`, `LABELS`, `ERROR_CODES`, `MAX_PASS_PIXELS` | Constants. |

### Options

`DEFAULT_OPTIONS` suits a server that scans uploads. Pass a plain object
with the fields you want to change.

| Option | Default | What it does |
|---|---|---|
| `timeBudget` | `250` (ms) | How long a call may search. The first pass always runs. |
| `maxEncodedBytes` | 16 MiB | Largest file accepted. |
| `maxPixels` | `25_000_000` | Largest image accepted, width times height. An image with 16 bits per channel counts up to double. |
| `maxSide` | `1280` | Longest side searched whole. |
| `oversize` | `"downscale"` | What to do over `maxSide`: search a smaller copy and windows, or `"reject"`. |
| `maxCodes` | `16` | Stop after this many codes. Use 1 to stop at the first. |
| `decodeImage` | none | `(bytes, format) => ImageData-like`, to decode files yourself (sharp, a canvas, WebP in Node.js). Called after the header limits pass. |

```js
// An avatar check: quick, one code is enough, and nothing large.
const report = await scanWith(bytes, { timeBudget: 60, maxCodes: 1, maxPixels: 4_000_000, oversize: "reject" });
```

### Errors

An image without a code is not an error: it gives an empty report. A scan
rejects with a `QrError` when the image was not scanned:

| `code` | Fields | When |
|---|---|---|
| `encoded_too_large` | `bytes`, `max` | The file is over `maxEncodedBytes`. |
| `too_many_pixels` | `width`, `height`, `max` | The image is over `maxPixels`, read from the header. |
| `side_too_long` | `width`, `height`, `max` | Over `maxSide` with `oversize: "reject"`. |
| `unsupported_format` | | Not a PNG, JPEG, GIF or WebP file. |
| `undecodable` | `reason` | A supported format that could not be read: truncated, corrupted, or WebP where the platform has no decoder. |
| `bad_dimensions` | `width`, `height`, `len` | `scanLuma` or `scanImageData` got a buffer that does not match the size, or a size of zero. |

The messages are the Rust crate's. Bad options and inputs of the wrong type
throw a `TypeError`.

## What it handles

A decoder called once reads a clean, dark-on-light code with a white margin.
Images people upload are often not like that, so `scan` tries an ordered list
of preparations and gives each result to the decoder:

1. the image as it is;
2. light and dark swapped, for light codes on a dark background;
3. the red, green and blue channels on their own, for coloured codes whose
   two colours are equally bright;
4. contrast stretched, for faint codes;
5. a light margin added, and the light area cut out and given a margin, for
   codes with no quiet zone;
6. black and white by one threshold (Otsu) and by a local one;
7. enlarged two to four times, for codes with modules under two pixels;
   halved; sharpened;
8. combinations of the above;
9. windows of the image, enlarged, for a small code in a large picture.

A large image is searched as a smaller copy first, then at full size and in
windows. A code read by several passes is reported once, with the steps of
the first pass that read it. Several codes in one image are all reported.

Measured on the 144 hard images of
[targa-testdata](https://github.com/targaxyz/targa-testdata) (`qr/`), twelve
in each of twelve kinds of difficulty, the same bytes the Rust crate's
generator makes (`test/hard-set.test.js`; see Development):

| Images | Count | Rust, 250 ms | Rust, 3 s | JavaScript, 250 ms | JavaScript, 3 s |
|---|---|---|---|---|---|
| Inverted (light on dark) | 12 | 12 | 12 | 12 | 12 |
| Small code in a large photo | 12 | 9 | 9 | 4 | 9 |
| Tiny modules (image shrunk) | 12 | 12 | 12 | 12 | 12 |
| Low contrast | 12 | 12 | 12 | 12 | 12 |
| Coloured | 12 | 12 | 12 | 12 | 12 |
| Logo in the centre | 12 | 12 | 12 | 12 | 12 |
| Rotated and skewed | 12 | 12 | 12 | 12 | 12 |
| Blurred | 12 | 9 | 9 | 9 | 9 |
| Low-quality JPEG | 12 | 11 | 11 | 11 | 11 |
| No quiet zone | 12 | 12 | 12 | 12 | 12 |
| Two to four codes | 12 | 12 | 12 | 12 | 12 |
| Two difficulties at once | 12 | 12 | 12 | 12 | 12 |
| **All** | **144** | **137** | **137** | **132** | **137** |

With time to spare both read the same 137 images and miss the same seven:
three codes blurred with a radius close to their module size, three small
blurred codes in large photos and one blurred two-pixel code in a JPEG of
quality 7. With the default budget the JavaScript version reads fewer of the
large photos: they are 6- and 12-megapixel JPEGs, and reading the file in
JavaScript takes 200 to 500 ms of the budget before the first pass. Raise
`timeBudget` for large photos, or decode them with the platform (a canvas,
`createImageBitmap`, sharp) and call `scanImageData`. Measured on a busy
laptop, so the 250 ms column moves by an image or two between runs.

These are generated images, built to be hard, not a sample of real uploads:
the table shows where preparation helps, not how many real codes are read.

## The WebAssembly file

The decoder is zxing-wasm's reader-only build: one `zxing_reader.wasm` of
958,792 bytes (413 kB gzipped), loaded once per process or page on the first
scan. The first scan waits for it; its time budget starts after.

- **Node.js, Deno, Bun**: the file is read from the installed `zxing-wasm`
  package (the package's `"node"` export condition). Nothing is fetched.
- **Browsers and bundlers**: zxing-wasm fetches the file from the jsDelivr
  CDN by default, pinned to its version. No server setup is needed for
  that: it is a cross-origin fetch, so a Content Security Policy must allow
  `fastly.jsdelivr.net` in `connect-src` (and WebAssembly compilation:
  `'wasm-unsafe-eval'` in `script-src`).
- **Serving it yourself**: copy
  `node_modules/zxing-wasm/dist/reader/zxing_reader.wasm` to your site and
  call `loadDecoder({ wasmUrl: "/assets/zxing_reader.wasm" })` before the
  first scan; with Vite, `import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url"`.
  Any server works: with the `application/wasm` content type the file is
  compiled while it downloads; with another type zxing-wasm logs a console
  error ("wasm streaming compile failed") and loads it the slower way, which
  still works. `loadDecoder({ wasmBinary })` takes the bytes, and any other
  Emscripten module override (`locateFile`) is passed through.

Checked in Chromium from a local server: the default CDN load, a
self-hosted file with `application/wasm`, and one served as
`application/octet-stream` all read PNG, JPEG, GIF, WebP and canvas pixels.

## Safety limits

The library is meant to run on uploads from strangers.

- **Time budget.** Every call has one (`timeBudget`, 250 ms by default). It
  is checked between passes. When it runs out the call returns what it has
  found and sets `timedOut`. A call can run past it by one pass: a call into
  the WebAssembly decoder cannot be interrupted, so the Rust crate's check
  between candidate codes inside a pass is not possible here. Instead an
  image with too many places that look like a finder pattern (the squares
  in a code's corners) is not given to the decoder at all, as in the Rust
  crate. The tests include 12 megapixels of noise and sheets of finder
  patterns; each call ended within a few tens of milliseconds of the budget.
  Each pass awaits the decoder, so a scan does not hold the event loop for
  the whole budget.
- **File size.** Files over `maxEncodedBytes` (16 MiB) are refused before
  they are looked at.
- **Pixel count.** The size is read from the file's header (PNG, JPEG, GIF
  and WebP headers are parsed here, a bounded number of bytes). Images over
  `maxPixels` (25 million) are refused before anything is decoded, which is
  what stops a decompression bomb: a few kilobytes that unpack to gigabytes.
  PNG image data is inflated only up to the size its header announces.
- **Longest side.** An image over `maxSide` (1280 pixels) is searched as a
  smaller copy, at full size where that is under 4.5 megapixels, and in
  full-size windows; or refused with `oversize: "reject"`. No prepared image
  is over 4.5 megapixels.
- **Number of codes.** At most `maxCodes` (16) are returned.
- **Formats.** PNG, JPEG and GIF are read by small readers in this package,
  the same in every runtime; WebP by the platform where it has a decoder
  (browsers). Everything else is refused.
- **Errors, not crashes.** Truncated, corrupted and random files give a
  `QrError` or a report, never another exception; the tests feed thousands.

What the limits do not cover: the budget bounds the search, not the reading
of the file. Reading a large JPEG in JavaScript takes about 40 ms a
megapixel here, before the first pass. Lower `maxPixels` if that matters, or
decode with the platform. Memory use peaks at ten to fifteen bytes per
pixel while a colour file is read (up to about 375 MB at the default pixel
limit): lower `maxPixels` to cap it.

## Limits

- It reads QR codes (versions 1 to 40) and nothing else: no Micro QR, no
  rMQR, no Data Matrix, Aztec, PDF417 or 1D barcodes, although zxing-cpp
  can read those.
- It reads; it does not judge. Whether a link or a number is allowed is your
  decision. A `text` payload can still hold a link or a handle inside a
  sentence: give it to your text checks.
- A code blurred until neighbouring modules run together is not read, nor
  one whose modules are much under one and a half pixels.
- A code with no margin is read when the image is cut at its edge or when it
  sits on a plain dark or light area. On a busy background with no margin at
  all it is often missed.
- Curved, crumpled or steeply tilted codes, and artistic codes with round or
  merged modules, are left to the decoder: no pass is aimed at them.
- Only the first frame of an animated GIF is scanned. WebP is read only
  where the platform decodes it (browsers); in Node.js pass `decodeImage`
  (sharp, for example) or decode it yourself and call `scanImageData`.
  Other formats (HEIC, AVIF, BMP, TIFF) are refused the same way. JPEG:
  baseline and progressive, 8-bit; lossless, arithmetic-coded and 12-bit
  JPEG are refused.
- `scanLuma` has no colour, so it cannot separate two colours that are
  equally bright; `scan` and `scanImageData` can.
- The text of a payload that is not UTF-8 (Latin-1, Shift-JIS, binary) is
  lossy, with the reason `lossy_text`; the exact bytes are in
  `code.payload`. Codes split with Structured Append are returned one by
  one, not joined.
- An image without a code costs the whole pass list or the budget,
  whichever ends first. If most of your images have no code and time
  matters, lower `timeBudget`: the passes run in order of how often they help.
- Corner positions are approximate after a pass that resizes the image, and
  can differ from the Rust crate's by a pixel or two.

## Alternatives

- [`zxing-wasm`](https://www.npmjs.com/package/zxing-wasm) directly: the
  decoder this library uses, with every barcode type and its own options
  (`tryInvert`, `tryDownscale`, `tryDenoise`). Choose it when your images
  are clean or you need other barcode types.
- [`jsQR`](https://www.npmjs.com/package/jsqr): a small pure-JavaScript QR
  reader, no WebAssembly. Last released in 2021; reads one code per call.
- [`@zxing/library`](https://www.npmjs.com/package/@zxing/library): the
  TypeScript port of Java ZXing, in maintenance mode.
- The `BarcodeDetector` web API: built into some browsers (Chromium on
  macOS, Android and ChromeOS), not into Firefox or Node.js.
- This library: one decoder plus the preparation passes, the limits and the
  time budget, and one result type with labels shared with the Rust and
  Python versions.

## Dependencies

- [`zxing-wasm`](https://www.npmjs.com/package/zxing-wasm) (MIT), whose
  WebAssembly is [zxing-cpp](https://github.com/zxing-cpp/zxing-cpp)
  (Apache-2.0). Only its reader build is imported. It brings
  `@types/emscripten` for its types.
- [`targa-finding`](https://www.npmjs.com/package/targa-finding) (MIT): the
  result type. No dependencies of its own.

The image readers (PNG, GIF, JPEG) and the image preparation (scaling,
thresholds, blur, channels) are written here on plain byte arrays. PNG
reading uses the platform's `DecompressionStream`.

## Development

```sh
npm install
python3 ../targa-testdata/tools/sync.py . --repo targa-qr-js   # the 144 hard images
npm test
```

The hard-set test reads the images from `test/data/qr/`, where targa-testdata's
`tools/sync.py` puts them (33 MB, so `test/data/qr/images/` is not
committed; `hard_set.json` is), else from `TARGA_QR_HARD_SET` (a
targa-testdata `qr/` folder) or a targa-testdata checkout next to this
repository, else from the 114 smaller images committed in
`test/fixtures/hard/`. What the Rust crate reads in each image is in
`test/fixtures/hard.json`.

`test/fixtures/` holds images written by `scripts/make-fixtures`, a small
Rust program that runs the Rust crate's own image generator and records what
the Rust crate reads in each (`cargo run --release -- /tmp/targa-qr-fixtures`
there, with a checkout of targa-qr-rs next to this repository, then
`node scripts/pick-fixtures.mjs /tmp/targa-qr-fixtures`). Its hard images
are byte for byte those of targa-testdata. The variants in
`test/fixtures/formats/` and the `jpeg-3-q10-*` files were made from those
with Pillow and jpegtran (progressive, restart markers, grey, CMYK).

## License

MIT, see [LICENSE](LICENSE). The decoder, zxing-cpp, is under the Apache
License 2.0; zxing-wasm under MIT.

Built and used by [Targa](https://targa.dev)
