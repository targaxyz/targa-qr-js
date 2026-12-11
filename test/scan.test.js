// The Rust crate's tests/scan.rs, on the same images: they were written by
// scripts/make-fixtures from the Rust test code, with what the Rust crate
// read in each.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { hasReason, toRust } from "targa-finding";
import { QrCode, QrError, scan, scanImageData, scanLuma, scanWith } from "targa-qr";
import { decodePng } from "../src/png.js";
import { fixture, index } from "./helpers.js";

const LINK = "https://example.com/join?ref=4417";
const CASES = new Map(index("scan").map((c) => [c.name, c]));
const PATIENT = { timeBudget: 10_000 };

function file(name) {
  const c = CASES.get(name);
  assert.ok(c, name);
  return fixture(`scan/${c.file}`);
}

const present = (name) => existsSync(new URL(`./fixtures/scan/${CASES.get(name).file}`, import.meta.url));

async function read(name, options = PATIENT) {
  return scanWith(file(name), options);
}

const texts = (report) => report.codes.map((c) => c.text).sort();

async function assertReads(name) {
  const report = await read(name);
  assert.deepEqual(texts(report), [LINK], name);
  return report;
}

test("every committed image reads as in Rust", async () => {
  let compared = 0;
  let sameSteps = 0;
  for (const c of CASES.values()) {
    if (!c.committed || c.file.endsWith(".webp") || c.name.startsWith("bomb")) continue;
    const report = await read(c.name);
    assert.deepEqual(texts(report), [...c.rust.texts].sort(), c.name);
    compared++;
    const steps = report.codes.map((code) => code.steps.join("+")).sort();
    if (JSON.stringify(steps) === JSON.stringify(c.rust.steps.map((s) => s.join("+")).sort())) sameSteps++;
  }
  assert.ok(compared > 80, `${compared}`);
  // The decoders differ, so a code can be read by an earlier or later pass.
  assert.ok(sameSteps >= compared * 0.85, `the same steps as Rust in ${sameSteps} of ${compared}`);
});

test("plain code in every format", async () => {
  for (const format of ["png", "jpeg", "gif"]) {
    const report = await scan(file(`plain-${format}`));
    assert.deepEqual(texts(report), [LINK], format);
    assert.deepEqual(report.codes[0].steps, ["decoded_directly"], format);
    assert.equal(report.timedOut, false, format);
  }
});

test("WebP needs a platform decoder, or decodeImage", async () => {
  const webp = file("plain-webp");
  if (typeof globalThis.createImageBitmap !== "function") {
    await assert.rejects(scan(webp), (e) => e instanceof QrError && e.code === "undecodable" && /WebP/.test(e.message));
  }
  // The header is still read first: the limits apply without a decoder.
  await assert.rejects(scanWith(webp, { maxPixels: 100 }), { code: "too_many_pixels" });
  const raster = await decodePng(file("plain-png"));
  const rgba = new Uint8Array(raster.width * raster.height * 4);
  for (let i = 0; i < raster.width * raster.height; i++) {
    rgba.set(raster.data.subarray(i * 3, i * 3 + 3), i * 4);
    rgba[i * 4 + 3] = 255;
  }
  const seen = [];
  const report = await scanWith(webp, {
    decodeImage: async (bytes, format) => {
      seen.push([bytes.length, format]);
      return { width: raster.width, height: raster.height, data: rgba };
    },
  });
  assert.deepEqual(texts(report), [LINK]);
  assert.deepEqual(seen, [[webp.length, "webp"]]);
  await assert.rejects(scanWith(webp, { decodeImage: () => ({ width: 2, height: 2, data: new Uint8Array(3) }) }), { code: "undecodable" });
  await assert.rejects(scanWith(webp, { decodeImage: () => Promise.reject(new Error("no")) }), { code: "undecodable", reason: "no" });
});

test("finding shape", async () => {
  const report = await assertReads("plain-png");
  const finding = report.findings[0];
  assert.deepEqual(Object.keys(finding), ["kind", "label", "value", "confidence", "reasons"]);
  assert.equal(finding.kind, "qr_code");
  assert.equal(finding.label, "link");
  assert.equal(finding.value, LINK);
  assert.equal(finding.confidence, "high");
  assert.deepEqual(finding.reasons, [{ code: "decoded_directly", detail: "the code was read without preparing the image" }]);
  assert.deepEqual(finding, report.codes[0].finding());
  assert.deepEqual(toRust(finding), {
    kind: "qr_code",
    label: "link",
    value: LINK,
    confidence: "high",
    reasons: [{ code: "decoded_directly", detail: "the code was read without preparing the image" }],
  });
  const code = report.codes[0];
  assert.ok(code instanceof QrCode);
  assert.deepEqual(code.payload, new TextEncoder().encode(LINK));
  assert.equal(code.label(), "link");
  assert.equal(code.isLossy(), false);
  const [x, y, w, h] = code.rect();
  assert.ok(x >= 10 && x <= 20 && y >= 10 && y <= 20, `${x},${y}`);
  assert.ok(w >= 108 && w <= 120 && h >= 108 && h <= 120, `${w}x${h}`);
  // The corners come from another decoder than Rust's: within a pixel or two.
  code.rect().forEach((v, i) => assert.ok(Math.abs(v - CASES.get("plain-png").rust.rects[0][i]) <= 2, code.rect().join()));
  assert.equal(report.passes, CASES.get("plain-png").rust.passes);
});

test("labels by payload", async () => {
  for (const c of CASES.values()) {
    if (!c.name.startsWith("label-")) continue;
    const report = await read(c.name);
    assert.equal(report.findings.length, 1, c.name);
    assert.equal(report.findings[0].label, c.label, c.name);
    assert.equal(report.findings[0].value, c.expect[0]);
  }
});

test("inverted", async () => {
  const report = await assertReads("inverted-white-on-black");
  assert.deepEqual(report.codes[0].steps, ["inverted"]);
  assert.ok(hasReason(report.findings[0], "inverted"));
  await assertReads("inverted-cream-on-navy");
});

test("low contrast", async () => {
  for (const c of CASES.values()) {
    if (!c.name.startsWith("low-contrast-")) continue;
    const report = await assertReads(c.name);
    assert.ok(report.codes[0].steps.join() !== "decoded_directly" || c.gap > 20, c.name);
  }
});

test("coloured", async () => {
  for (let i = 0; i < 6; i++) await assertReads(`coloured-${i}`);
  // Equally bright colours are grey on grey to a decoder; a channel separates them.
  const report = await read("coloured-1");
  assert.ok(hasReason(report.findings[0], "colour_channel"), report.codes[0].steps.join());
});

test("logo, rotation, shear, blur, low-quality JPEG", async () => {
  const names = [...CASES.keys()].filter((n) => /^(logo-|rotated-|sheared-|blurred-|jpeg-)/.test(n) && present(n));
  assert.ok(names.length >= 23, `${names.length}`);
  for (const name of names) await assertReads(name);
});

test("progressive JPEG, restart markers, grey, 4:4:4 and CMYK JPEG", async () => {
  const base = await scanWith(fixture("scan/jpeg-3-q10.jpg"), PATIENT);
  assert.deepEqual(texts(base), [LINK]);
  for (const kind of ["prog", "rst", "progrst", "gray", "grayprog", "pil444", "cmyk"]) {
    const report = await scanWith(fixture(`scan/jpeg-3-q10-${kind}.jpg`), PATIENT);
    assert.deepEqual(texts(report), [LINK], kind);
  }
});

test("too little quiet zone", async () => {
  await assertReads("no-margin");
  await assertReads("one-module-margin");
  const report = await assertReads("no-margin-dark-banner");
  const steps = report.codes[0].steps;
  assert.ok(steps.includes("quiet_zone_added"), steps.join());
  assert.ok(hasReason(report.findings[0], "quiet_zone_added") && hasReason(report.findings[0], "cropped_region"));
  const [px, py, pw, ph] = CASES.get("no-margin-dark-banner").pasted;
  const [x, y, w, h] = report.codes[0].rect();
  assert.ok(Math.abs(x - px) <= 12 && Math.abs(y - py) <= 12, `at ${x},${y}`);
  assert.ok(Math.abs(w - pw) <= 24 && Math.abs(h - ph) <= 24, `${w} by ${h}`);
  await assertReads("no-margin-inverted-light-page");
});

test("tiny modules", async () => {
  for (const name of ["tiny-3", "tiny-3.6", "tiny-4.2"]) await assertReads(name);
});

test("several codes in one image", async () => {
  for (const name of ["several-2", "several-3", "several-4"]) {
    if (!present(name)) continue;
    const c = CASES.get(name);
    const report = await read(name);
    assert.deepEqual(texts(report), [...c.expect].sort(), name);
    assert.equal(report.findings.length, c.expect.length);
  }
});

test("the same code twice is two codes", async () => {
  const report = await read("same-code-twice");
  assert.deepEqual(texts(report), [LINK, LINK]);
  const [left, right] = [report.codes[0].rect(), report.codes[1].rect()];
  assert.ok(Math.abs(left[0] - right[0]) > CASES.get("same-code-twice").code_w / 2);
  // One code found by many passes stays one code.
  assert.equal((await read("same-code-once")).codes.length, 1);
});

test("maxCodes stops early", async () => {
  const report = await scanWith(file("two-codes"), { maxCodes: 1, timeBudget: 10_000 });
  assert.equal(report.codes.length, 1);
  assert.equal(report.passes, 1);
  assert.equal(report.timedOut, false);
  assert.deepEqual(texts(await read("two-codes")), ["first", "second"]);
});

test("payload that is not UTF-8", async () => {
  const c = CASES.get("binary-payload");
  const report = await read("binary-payload");
  assert.equal(report.codes.length, 1);
  const code = report.codes[0];
  assert.deepEqual(Array.from(code.payload), c.payload);
  assert.ok(code.isLossy());
  assert.equal(code.text, c.text);
  const finding = report.findings[0];
  assert.equal(finding.confidence, "medium");
  assert.ok(hasReason(finding, "lossy_text"));
  assert.equal(finding.label, "text");

  const latin = (await read("latin1-payload")).codes[0];
  assert.deepEqual(Array.from(latin.payload), CASES.get("latin1-payload").payload);
  assert.equal(latin.text, "caf� at 5");
});

test("text in other scripts", async () => {
  for (let i = 0; i < 4; i++) {
    const c = CASES.get(`script-${i}`);
    const report = await read(c.name);
    assert.deepEqual(texts(report), c.expect);
    assert.equal(report.codes[0].isLossy(), false);
    assert.equal(report.findings[0].confidence, "high");
  }
});

test("every version size", async () => {
  for (const length of [1, 20, 60, 150, 400, 900]) {
    const c = CASES.get(`version-${length}`);
    assert.deepEqual(texts(await read(c.name)), c.expect, `${length} characters`);
  }
});

test("transparent PNG, animated GIF, grey and 16-bit PNG", async () => {
  for (const name of ["transparent-0", "transparent-255", "grey-png", "16-bit-png"]) await assertReads(name);
  assert.deepEqual(texts(await read("animated")), ["first frame"]);
});

test("larger than maxSide is searched smaller", async () => {
  const side = CASES.get("large-24px-modules").side;
  assert.ok(side > 800);
  const report = await scanWith(file("large-24px-modules"), { maxSide: 400, timeBudget: 10_000 });
  assert.deepEqual(texts(report), [LINK]);
  assert.deepEqual(report.codes[0].steps, ["downscaled"]);
  assert.ok(hasReason(report.findings[0], "downscaled"));
  // The corners are in the original image's pixels.
  const [x, y, w, h] = report.codes[0].rect();
  const codeSide = side - 2 * 4 * 24;
  assert.ok(Math.abs(x - 96) <= 30 && Math.abs(y - 96) <= 30, `at ${x},${y}`);
  assert.ok(Math.abs(w - codeSide) <= 60 && Math.abs(h - codeSide) <= 60, `${w} by ${h}`);
});

test("a small code in a large image is found in a window, at its place", async () => {
  // A 2-pixel-module code pasted into 3000 by 2000 grey ramps and noise.
  const code = await decodePng(file("tel"));
  const [cw, ch] = [code.width >> 1, code.height >> 1];
  const [w, h] = [3000, 2000];
  const luma = new Uint8Array(w * h);
  let seed = 7;
  for (let i = 0; i < luma.length; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    luma[i] = 90 + ((i % w) >> 5) + ((seed >>> 24) & 15);
  }
  const [px, py] = [2000, 400];
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) luma[(py + y) * w + px + x] = code.data[(2 * y * code.width + 2 * x) * 3];
  }
  const report = await scanLuma(w, h, luma, { timeBudget: 10_000 });
  assert.deepEqual(texts(report), ["tel:+15550100"]);
  const [x, y, rw, rh] = report.codes[0].rect();
  const near = (a, b) => Math.abs(a - b) <= 12;
  assert.ok(near(x, px + 8) && near(y, py + 8), `at ${x},${y}`);
  assert.ok(near(x + rw, px + cw - 8) && near(y + rh, py + ch - 8), `${rw} by ${rh}`);
});

test("scanLuma gives the same as a grey file", async () => {
  const bytes = file("luma-photo-grey");
  const grey = await decodePng(bytes);
  assert.equal(grey.kind, "gray");
  const fromLuma = await scanLuma(grey.width, grey.height, grey.data, PATIENT);
  const fromFile = await scanWith(bytes, PATIENT);
  assert.deepEqual(texts(fromLuma), [LINK]);
  assert.deepEqual(fromLuma.codes, fromFile.codes);
  assert.deepEqual(fromLuma.findings, fromFile.findings);
});

test("scanImageData reads RGBA like a file, from ImageData-like objects", async () => {
  const raster = await decodePng(file("coloured-1"));
  const rgba = new Uint8ClampedArray(raster.width * raster.height * 4);
  for (let i = 0; i < raster.width * raster.height; i++) {
    rgba.set(raster.data.subarray(i * 3, i * 3 + 3), i * 4);
    rgba[i * 4 + 3] = 255;
  }
  const image = { width: raster.width, height: raster.height, data: rgba, colorSpace: "srgb" };
  const report = await scanImageData(image, PATIENT);
  const fromFile = await read("coloured-1");
  assert.deepEqual(report.codes, fromFile.codes);
  assert.ok(hasReason(report.findings[0], "colour_channel"));
  // A white code on a transparent background.
  const transparent = await decodePng(file("transparent-255"));
  assert.equal(transparent.kind, "rgba");
  const fromPixels = await scanImageData({ width: transparent.width, height: transparent.height, data: transparent.data }, PATIENT);
  assert.deepEqual(texts(fromPixels), [LINK]);
  await assert.rejects(scanImageData({ width: 2, height: 2, data: new Uint8Array(15) }), { code: "bad_dimensions", len: 15 });
  await assert.rejects(scanImageData({ width: 0, height: 2, data: new Uint8Array(0) }), { code: "bad_dimensions" });
  await assert.rejects(scanImageData(null), TypeError);
});

test("images without a code", async () => {
  for (let i = 0; i < 6; i++) {
    const name = `no-code-${i}`;
    if (!present(name)) continue;
    const report = await read(name);
    assert.ok(report.codes.length === 0 && report.findings.length === 0, name);
    assert.ok(report.passes >= 1);
    assert.equal(report.timedOut, false);
  }
});

test("report as JSON", async () => {
  const report = await read("inverted-white-on-black");
  const json = JSON.parse(JSON.stringify(report));
  assert.equal(json.findings[0].kind, "qr_code");
  assert.equal(json.findings[0].label, "link");
  assert.equal(json.findings[0].confidence, "high");
  assert.equal(json.findings[0].reasons[0].code, "inverted");
  assert.equal(json.codes[0].steps[0], "inverted");
  assert.equal(json.codes[0].text, LINK);
  assert.deepEqual(json.codes[0].payload, Array.from(new TextEncoder().encode(LINK)));
  assert.equal(json.codes[0].bounds.length, 4);
  assert.equal(json.timedOut, false);
});
