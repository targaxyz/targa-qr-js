// Browsers and bundlers: zxing-wasm locates its .wasm file itself (by default
// from the jsDelivr CDN, pinned to its version). Call loadDecoder({ locateFile })
// or loadDecoder({ wasmBinary }) to serve it yourself; see the README.

/** Nothing to read here: the module is fetched where zxing-wasm says. */
export async function defaultWasmBinary() {
  return null;
}
