// Node.js (and Deno and Bun, which read the "node" export condition): the
// decoder's .wasm file is read from the installed zxing-wasm package, so
// nothing is fetched over the network. Browsers and bundlers get
// wasm-web.js instead.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

/** The bytes of zxing-wasm's reader module, or null where it cannot be found. */
export async function defaultWasmBinary() {
  try {
    const path = createRequire(import.meta.url).resolve("zxing-wasm/reader/zxing_reader.wasm");
    const bytes = await readFile(path);
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } catch {
    return null;
  }
}
