// The measurement behind the table in the README: the 144 hard images of
// targa-testdata's qr/hard_set.json (twelve kinds of difficulty, twelve images
// each), the same bytes the Rust crate's generator makes, with what the Rust
// crate read in each (test/fixtures/hard.json).
//
// Where the images come from, the first that exists:
// 1. test/data/qr/ (written by targa-testdata's tools/sync.py; the images are
//    33 MB and not committed);
// 2. the folder in TARGA_QR_HARD_SET (a targa-testdata qr/ folder);
// 3. a targa-testdata checkout next to this repository;
// 4. the 114 smaller images committed in test/fixtures/hard/.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { scanWith } from "targa-qr";
import { index } from "./helpers.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const candidates = [join(here, "data/qr"), process.env.TARGA_QR_HARD_SET, join(here, "../../targa-testdata/qr")].filter(Boolean);
const full = candidates.find((dir) => existsSync(join(dir, "hard_set.json")) && existsSync(join(dir, "images")));

function source() {
  const rust = new Map(index("hard").map((c) => [c.name, c]));
  if (full) {
    const set = JSON.parse(readFileSync(join(full, "hard_set.json"), "utf8"));
    return {
      where: full,
      cases: set.cases.map((c) => ({ ...c, path: join(full, c.file), rust: rust.get(c.name).rust })),
    };
  }
  return {
    where: "test/fixtures/hard (committed subset)",
    cases: [...rust.values()].filter((c) => c.committed).map((c) => ({ ...c, path: join(here, "fixtures/hard", c.file) })),
  };
}

test("the hard set: as many read as in Rust, nothing read that is not there", async () => {
  const { where, cases } = source();
  assert.ok(cases.length >= 100, `${cases.length} images`);
  const rows = new Map();
  const missed = [];
  for (const c of cases) {
    const bytes = new Uint8Array(readFileSync(c.path));
    if (c.sha256) assert.equal(createHash("sha256").update(bytes).digest("hex"), c.sha256, c.name);
    const report = await scanWith(bytes, { timeBudget: 3000 });
    const texts = report.codes.map((code) => code.text);
    for (const text of texts) assert.ok(c.expect.includes(text), `${c.name}: read ${JSON.stringify(text)}`);
    const read = c.expect.every((e) => texts.includes(e));
    const rust = c.expect.every((e) => c.rust.texts.includes(e));
    const row = rows.get(c.family) ?? { images: 0, js: 0, rust: 0 };
    rows.set(c.family, row);
    row.images++;
    row.js += read;
    row.rust += rust;
    if (!read) missed.push(c.name);
  }
  let images = 0;
  let js = 0;
  let rust = 0;
  console.log(`images from ${where}`);
  for (const [family, row] of rows) {
    console.log(`${family.padEnd(16)} ${String(row.images).padStart(3)} images, JavaScript ${row.js}, Rust ${row.rust}`);
    images += row.images;
    js += row.js;
    rust += row.rust;
  }
  console.log(`all ${images}: JavaScript ${js}, Rust ${rust}; missed ${missed.join(" ")}`);
  assert.ok(js >= rust, `read ${js}, Rust ${rust}`);
});
