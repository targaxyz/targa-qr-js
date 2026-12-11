// The safety limits, as in the Rust crate's tests/limits.rs: sizes are
// refused before anything is decoded, broken files give errors and never
// anything else, and a call ends near its time budget whatever the image holds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_OPTIONS, QrError, loadDecoder, scan, scanLuma, scanWith } from "targa-qr";
import { decodePng } from "../src/png.js";
import { finderFlood, fixture, index, noise, png, pngClaiming, rng, timed } from "./helpers.js";

const CASES = new Map(index("scan").map((c) => [c.name, c]));
const file = (name) => fixture(`scan/${CASES.get(name).file}`);

// How far past the budget a call may run. The budget is checked between
// passes, so a call overshoots by at most one pass; the rest of the margin is
// for a busy test machine.
const SLACK = 4;

async function withinBudget(what, options, call) {
  const [report, took] = await timed(call);
  const budget = options.timeBudget ?? DEFAULT_OPTIONS.timeBudget;
  assert.ok(took <= budget * SLACK, `${what}: took ${Math.round(took)} ms with a budget of ${budget} ms`);
  return report;
}

const isQrError = (code) => (e) => e instanceof QrError && e.code === code;

test("the decoder loads once, before the clock starts", async () => {
  await loadDecoder();
  await loadDecoder();
});

test("large blank and noise images end on time", async () => {
  const [w, h] = [4000, 3000];
  for (const [what, luma] of [
    ["blank white", new Uint8Array(w * h).fill(255)],
    ["blank black", new Uint8Array(w * h)],
    ["noise", noise(w, h, 7)],
  ]) {
    const report = await withinBudget(what, {}, () => scanLuma(w, h, luma));
    assert.equal(report.codes.length, 0, what);
  }
});

test("adversarial images end on time", async () => {
  const r = rng(8);
  const cells = Uint8Array.from({ length: 427 * 427 }, () => (r.below(2) ? 255 : 0));
  const randomModules = Uint8Array.from({ length: 1281 * 1281 }, (_, i) => cells[Math.floor(i / 1281 / 3) * 427 + Math.floor((i % 1281) / 3)]);
  const checkerboard = Uint8Array.from({ length: 1280 * 1280 }, (_, i) => ((Math.floor(i / 1280 / 4) + Math.floor((i % 1280) / 4)) % 2 === 0 ? 0 : 255));
  // Hundreds of real codes: every pass reads them all again.
  const one = await decodePng(file("sheet-cell"));
  const sheet = new Uint8Array(1280 * 1280).fill(255);
  for (let row = 0; row + one.height <= 1280; row += one.height) {
    for (let col = 0; col + one.width <= 1280; col += one.width) {
      for (let y = 0; y < one.height; y++) {
        for (let x = 0; x < one.width; x++) sheet[(row + y) * 1280 + col + x] = one.data[(y * one.width + x) * 3];
      }
    }
  }
  for (const [what, side, luma] of [
    ["finder patterns, 2 px", 1280, finderFlood(1280, 2)],
    ["finder patterns, 1 px", 1280, finderFlood(1280, 1)],
    ["finder patterns, large sheet", 3600, finderFlood(3600, 2)],
    ["random modules", 1281, randomModules],
    ["checkerboard", 1280, checkerboard],
    ["a sheet of codes", 1280, sheet],
  ]) {
    const report = await withinBudget(what, {}, () => scanLuma(side, side, luma));
    assert.ok(report.codes.length <= DEFAULT_OPTIONS.maxCodes, what);
  }
});

test("a tight budget is kept and reported", async () => {
  const luma = noise(1280, 960, 9);
  const tight = { timeBudget: 40 };
  const report = await withinBudget("noise, 40 ms", tight, () => scanLuma(1280, 960, luma, tight));
  assert.equal(report.timedOut, true);

  // No budget at all: one pass, and the report says it stopped early.
  const none = { timeBudget: 0 };
  const quick = await scanLuma(1280, 960, luma, none);
  assert.equal(quick.passes, 1);
  assert.equal(quick.timedOut, true);

  // What the first pass reads is still returned.
  const code = await decodePng(file("tel"));
  const grey = Uint8Array.from({ length: code.width * code.height }, (_, i) => code.data[i * 3]);
  const found = await scanLuma(code.width, code.height, grey, none);
  assert.equal(found.codes[0].text, "tel:+15550100");
  assert.equal(found.timedOut, true);
});

test("a generous budget runs every pass, the same number each time", async () => {
  const luma = noise(320, 240, 10);
  const options = { timeBudget: 30_000 };
  const report = await scanLuma(320, 240, luma, options);
  assert.equal(report.timedOut, false);
  assert.ok(report.passes > 10);
  assert.equal((await scanLuma(320, 240, luma, options)).passes, report.passes);
  assert.ok(report.passes < 80, `${report.passes} passes`);
});

test("luma dimensions are checked", async () => {
  for (const [w, h, len] of [
    [0, 0, 0],
    [0, 5, 0],
    [5, 0, 0],
    [4, 4, 15],
    [4, 4, 17],
    [4294967295, 4294967295, 1],
    [-4, -4, 16],
    [2.5, 2, 5],
    [NaN, 1, 1],
  ]) {
    await assert.rejects(scanLuma(w, h, new Uint8Array(len)), (e) => {
      assert.ok(isQrError("bad_dimensions")(e), `${w}x${h}`);
      assert.deepEqual([e.width, e.height, e.len], [w, h, len]);
      assert.equal(e.message, `${len} bytes do not make a ${w} by ${h} grey image`);
      return true;
    });
  }
  await assert.rejects(scanLuma(100, 100, new Uint8Array(10_000), { maxPixels: 9_999 }), (e) => isQrError("too_many_pixels")(e) && e.max === 9_999);
  const reject = { maxSide: 99, oversize: "reject" };
  await assert.rejects(scanLuma(100, 50, new Uint8Array(5_000), reject), (e) => {
    assert.ok(isQrError("side_too_long")(e));
    assert.deepEqual([e.width, e.height, e.max], [100, 50, 99]);
    assert.equal(e.message, "the image is 100 by 50 pixels, over the limit of 99 for a side");
    return true;
  });
  await scanLuma(99, 50, new Uint8Array(4_950), reject);
  // Odd shapes are fine, and plain arrays and ArrayBuffers too.
  for (const [w, h] of [
    [1, 1],
    [1, 500],
    [500, 1],
    [20, 20],
    [21, 21],
    [3, 3000],
  ]) {
    const report = await scanLuma(w, h, new Uint8Array(w * h).fill(7));
    assert.equal(report.codes.length, 0);
  }
  assert.equal((await scanLuma(2, 2, [0, 255, 0, 255])).codes.length, 0);
  assert.equal((await scanLuma(2, 2, new ArrayBuffer(4))).codes.length, 0);
});

test("options at their extremes, and bad options", async () => {
  const code = await decodePng(file("hello"));
  const luma = Uint8Array.from({ length: code.width * code.height }, (_, i) => code.data[i * 3]);
  const side = code.width;
  assert.equal((await scanLuma(side, side, luma, { maxSide: 0 })).codes.length, 1);
  const none = await scanLuma(side, side, luma, { maxCodes: 0 });
  assert.ok(none.codes.length === 0 && none.passes === 0);
  const huge = { maxSide: Infinity, maxPixels: Number.MAX_SAFE_INTEGER, maxEncodedBytes: Infinity, timeBudget: Infinity };
  assert.equal((await scanLuma(side, side, luma, huge)).codes.length, 1);
  for (const bad of [{ timeBudget: -1 }, { maxCodes: "1" }, { maxSide: NaN }, { oversize: "shrink" }, { decodeImage: 1 }]) {
    await assert.rejects(scanLuma(side, side, luma, bad), TypeError, JSON.stringify(bad));
  }
  await assert.rejects(scanLuma(side, side, luma, null), TypeError);
});

test("decompression bombs are refused from the header", async () => {
  const white = file("white-8x8");
  for (const [width, height] of [
    [60_000, 60_000],
    [5_001, 5_000],
    [1, 30_000_000],
    [25_000_001, 1],
    [2147483647, 2147483647],
    [4294967295, 4294967295],
  ]) {
    const [result, took] = await timed(() => scan(pngClaiming(white, width, height)).catch((e) => e));
    assert.ok(isQrError("too_many_pixels")(result), `${width}x${height}: ${result}`);
    assert.deepEqual([result.width, result.height, result.max], [width, height, 25_000_000]);
    assert.ok(took < 100, `${width}x${height}: ${took} ms`);
  }
  // Under the pixel limit the lie is found while decoding: an error.
  await assert.rejects(scan(pngClaiming(white, 4_000, 4_000)), isQrError("undecodable"));
  // No pixels at all.
  await assert.rejects(scan(pngClaiming(white, 0, 8)), (e) => isQrError("undecodable")(e) && /no pixels/.test(e.message));

  // A real bomb: 36 megapixels of white in a file of a few kilobytes.
  const bomb = file("bomb-6000");
  assert.ok(bomb.length < 200_000);
  const [result, took] = await timed(() => scan(bomb).catch((e) => e));
  assert.ok(isQrError("too_many_pixels")(result) && result.width === 6_000 && result.height === 6_000);
  assert.ok(took < 100, `${took} ms`);
  // A 16-bit RGBA image counts double.
  const deep = pngClaiming(white, 4_000, 4_000);
  deep[24] = 16;
  deep[25] = 6;
  const view = new DataView(deep.buffer);
  view.setUint32(29, (await import("./helpers.js")).crc32(deep.subarray(12, 29)));
  await assert.rejects(scan(deep), isQrError("too_many_pixels"));

  // The same for the other formats' headers.
  for (const name of ["wide-jpeg", "wide-gif", "wide-webp"]) {
    await assert.rejects(scanWith(file(name), { maxPixels: 50_000 }), (e) => isQrError("too_many_pixels")(e) && e.width === 3_000 && e.height === 20);
  }
  // Hand-made headers with the largest sizes they can hold.
  const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0x3b]);
  await assert.rejects(scan(gif), (e) => isQrError("too_many_pixels")(e) && e.width === 65535);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0xff, 0xff, 0xff, 0xff, 1, 1, 0x11, 0, 0xff, 0xd9]);
  await assert.rejects(scan(jpeg), (e) => isQrError("too_many_pixels")(e) && e.height === 65535);
  const webp = new Uint8Array(30);
  webp.set([0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
  webp.set([0xff, 0xff, 0xff, 0xff, 0xff, 0xff], 24);
  await assert.rejects(scan(webp), (e) => isQrError("too_many_pixels")(e) && e.width === 16777216);
});

test("a JPEG that claims a large size with no data ends quickly", async () => {
  // 4000 by 3000 announced, then nothing to decode.
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0x0b, 0xb8, 0x0f, 0xa0, 1, 1, 0x11, 0, 0xff, 0xd9]);
  const [result, took] = await timed(() => scan(jpeg).catch((e) => e));
  assert.ok(isQrError("undecodable")(result), String(result));
  assert.ok(took < 1000, `${took} ms`);
});

test("encoded size and side limits", async () => {
  const bytes = file("hello");
  await assert.rejects(scanWith(bytes, { maxEncodedBytes: bytes.length - 1 }), (e) => {
    assert.ok(isQrError("encoded_too_large")(e));
    assert.deepEqual([e.bytes, e.max], [bytes.length, bytes.length - 1]);
    assert.equal(e.message, `the file is ${bytes.length} bytes, over the limit of ${bytes.length - 1}`);
    return true;
  });
  await scanWith(bytes, { maxEncodedBytes: bytes.length });
  // The size limit is checked first, on anything.
  await assert.rejects(scan(new Uint8Array(16 * 1024 * 1024 + 1)), isQrError("encoded_too_large"));
  await assert.rejects(scanWith(bytes, { maxSide: 100, oversize: "reject" }), (e) => isQrError("side_too_long")(e) && e.max === 100);
  // ArrayBuffers and other typed arrays are files too; anything else is a TypeError.
  assert.equal((await scan(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))).codes.length, 1);
  await assert.rejects(scan("hello.png"), TypeError);
});

test("other formats are refused", async () => {
  const bmp = new TextEncoder().encode("BM\x46\x00\x00\x00\x00\x00\x00\x00\x36\x00\x00\x00\x28\x00\x00\x00");
  const tiff = new Uint8Array([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0]);
  for (const bytes of [new Uint8Array(0), new Uint8Array([0]), new TextEncoder().encode("hello"), new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), bmp, tiff, new TextEncoder().encode("%PDF-1.7")]) {
    await assert.rejects(scan(bytes), (e) => isQrError("unsupported_format")(e) && e.message === "not a PNG, JPEG, WebP or GIF image");
  }
});

test("broken files never throw anything but QrError", async () => {
  const r = rng(11);
  const options = { timeBudget: 20 };
  let errors = 0;
  let reports = 0;
  const attempt = async (bytes) => {
    try {
      await scanWith(bytes, options);
      reports++;
    } catch (e) {
      assert.ok(e instanceof QrError, `${e && e.stack}`);
      errors++;
    }
  };
  const start = performance.now();
  for (const format of ["png", "jpeg", "gif"]) {
    const bytes = file(`broken-base-${format}`);
    assert.equal((await scanWith(bytes, options)).codes.length, 1, format);
    const step = Math.max(Math.floor(bytes.length / 150), 1);
    for (let cut = 0; cut < bytes.length; cut += step) await attempt(bytes.subarray(0, cut));
    for (let i = 0; i < 300; i++) {
      const broken = Uint8Array.from(bytes);
      for (let k = 0, n = 1 + r.below(8); k < n; k++) broken[r.below(broken.length)] = r.below(256);
      await attempt(broken);
    }
    // The right first bytes, then noise.
    for (const length of [16, 64, 512, 4096]) {
      const fake = new Uint8Array(12 + length);
      fake.set(bytes.subarray(0, 12));
      for (let i = 12; i < fake.length; i++) fake[i] = r.below(256);
      await attempt(fake);
    }
  }
  // WebP's header alone is read here: cut or corrupt, it is an error.
  const webp = file("broken-base-webp");
  for (let cut = 0; cut < 40; cut++) await attempt(webp.subarray(0, cut));
  assert.ok(errors > 100 && reports > 100, `${errors} errors, ${reports} reports`);
  assert.ok(performance.now() - start < 120_000);
});

test("large files end on time", async () => {
  const blank = file("blank-4000x3000");
  const report = await withinBudget("blank 12 megapixel PNG", {}, () => scan(blank));
  assert.equal(report.codes.length, 0);
  const r = rng(12);
  const busy = new Uint8Array(2400 * 1800);
  for (let i = 0; i < busy.length; i++) busy[i] = r.below(256);
  const bytes = png(2400, 1800, busy);
  await withinBudget("noisy 4 megapixel PNG", {}, () => scan(bytes));
});
