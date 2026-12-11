// The measurement behind the table in the README: the Rust crate's hard
// images (twelve kinds of difficulty, twelve images each), with what the Rust
// crate read in each. The repository holds the smaller ones; set
// TARGA_QR_HARD_SET to a folder written by scripts/make-fixtures to run all 144.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scanWith } from "targa-qr";
import { fixture, index } from "./helpers.js";

const FULL = process.env.TARGA_QR_HARD_SET;

test("the hard set: as many read as in Rust, nothing read that is not there", async () => {
  const cases = index("hard").filter((c) => (FULL ? existsSync(join(FULL, "hard", c.file)) : c.committed));
  assert.ok(cases.length >= 100, `${cases.length} images`);
  const rows = new Map();
  const missed = [];
  for (const c of cases) {
    const bytes = FULL ? new Uint8Array(readFileSync(join(FULL, "hard", c.file))) : fixture(`hard/${c.file}`);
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
  for (const [family, row] of rows) {
    console.log(`${family.padEnd(16)} ${String(row.images).padStart(3)} images, JavaScript ${row.js}, Rust ${row.rust}`);
    images += row.images;
    js += row.js;
    rust += row.rust;
  }
  console.log(`all ${images}: JavaScript ${js}, Rust ${rust}; missed ${missed.join(" ")}`);
  assert.ok(js >= rust, `read ${js}, Rust ${rust}`);
});
