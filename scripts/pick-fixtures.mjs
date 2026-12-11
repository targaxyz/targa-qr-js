// Copies fixtures written by scripts/make-fixtures into test/fixtures: the
// whole index, and the image files that keep the repository small (the
// smallest hard images up to 3.3 MB, the scan images under 300 kB).
//
//     node scripts/pick-fixtures.mjs <dir written by make-fixtures>
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const from = process.argv[2];
if (!from) throw new Error("usage: node scripts/pick-fixtures.mjs <dir>");
const to = new URL("../test/fixtures/", import.meta.url).pathname;
const clean = (result) => {
  if (!result) return result;
  const { ms, ...rest } = result;
  return rest;
};

const hard = JSON.parse(readFileSync(join(from, "hard.json"), "utf8"));
const keep = new Set();
let total = 0;
for (const c of [...hard].sort((a, b) => a.bytes - b.bytes)) {
  if (total + c.bytes > 3_300_000) break;
  total += c.bytes;
  keep.add(c.name);
}
mkdirSync(join(to, "hard"), { recursive: true });
for (const c of hard) {
  c.rust = clean(c.rust);
  c.rust_default = clean(c.rust_default);
  c.committed = keep.has(c.name);
  if (c.committed) copyFileSync(join(from, "hard", c.file), join(to, "hard", c.file));
}
writeFileSync(join(to, "hard.json"), JSON.stringify(hard, null, 1) + "\n");

const scan = JSON.parse(readFileSync(join(from, "scan.json"), "utf8"));
mkdirSync(join(to, "scan"), { recursive: true });
for (const c of scan) {
  c.rust = clean(c.rust);
  c.committed = statSync(join(from, "scan", c.file)).size < 300_000;
  if (c.committed) copyFileSync(join(from, "scan", c.file), join(to, "scan", c.file));
}
writeFileSync(join(to, "scan.json"), JSON.stringify(scan, null, 1) + "\n");
console.log(`${keep.size} hard images (${total} bytes), ${scan.filter((c) => c.committed).length} scan images`);
