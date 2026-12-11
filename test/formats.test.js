// The built-in image readers: every PNG colour type and bit depth, Adam7,
// GIF interlacing and transparency, JPEG variants (in scan.test.js).
import assert from "node:assert/strict";
import { test } from "node:test";
import { scanWith } from "targa-qr";
import { decodeGif } from "../src/gif.js";
import { decodePng } from "../src/png.js";
import { fixture, png, rng } from "./helpers.js";

const LINK = "https://example.com/join?ref=4417";
const PATIENT = { timeBudget: 10_000 };

test("PNG and GIF variants all read", async () => {
  for (const [name, kind] of [
    ["palette.png", "rgb"],
    ["palette-transparent.png", "rgba"],
    ["one-bit.png", "gray"],
    ["grey-alpha.png", "rgba"],
    ["grey-16.png", "gray"],
    ["colour-interlaced.gif", "rgba"],
    ["grey-interlaced.gif", "rgba"],
  ]) {
    const bytes = fixture(`formats/${name}`);
    const raster = name.endsWith(".gif") ? decodeGif(bytes) : await decodePng(bytes);
    assert.equal(raster.kind, kind, name);
    const report = await scanWith(bytes, PATIENT);
    assert.deepEqual(
      report.codes.map((c) => c.text),
      [LINK],
      name,
    );
  }
});

test("an interlaced PNG gives the same pixels as a plain one", async () => {
  const r = rng(3);
  for (const [w, h, channels] of [
    [1, 1, 1],
    [3, 2, 3],
    [17, 9, 4],
    [64, 33, 1],
    [5, 70, 3],
  ]) {
    const px = Uint8Array.from({ length: w * h * channels }, () => r.below(256));
    const plain = await decodePng(png(w, h, px, channels));
    const interlaced = await decodePng(png(w, h, px, channels, true));
    assert.deepEqual(interlaced, plain, `${w}x${h}x${channels}`);
    assert.deepEqual(plain.data, px);
  }
});

test("PNG problems are errors, never hangs", async () => {
  const good = png(4, 4, new Uint8Array(16).fill(200));
  assert.equal((await decodePng(good)).kind, "gray");
  const broken = Uint8Array.from(good);
  broken[good.length - 20] ^= 0xff;
  await assert.rejects(decodePng(broken), /checksum/);
  await assert.rejects(decodePng(good.subarray(0, 40)), /cut short|no image data/);
  // Image data that unpacks to far more than the header announces is cut at that size.
  const big = png(2000, 2000, new Uint8Array(4_000_000));
  const lying = Uint8Array.from(big);
  const view = new DataView(lying.buffer);
  view.setUint32(16, 10);
  view.setUint32(20, 10);
  const { crc32 } = await import("./helpers.js");
  view.setUint32(29, crc32(lying.subarray(12, 29)));
  const raster = await decodePng(lying);
  assert.equal(raster.data.length, 100);
});
