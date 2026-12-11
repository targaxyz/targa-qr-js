// Compiled in CI (tsc --noEmit) to check the published types.
import {
  DEFAULT_OPTIONS,
  QrError,
  STEPS,
  loadDecoder,
  payloadLabel,
  scan,
  scanImageData,
  scanLuma,
  scanWith,
  type Finding,
  type Label,
  type Options,
  type Report,
  type Step,
} from "targa-qr";

async function check(bytes: Uint8Array): Promise<void> {
  await loadDecoder({ wasmUrl: "/assets/zxing_reader.wasm" });
  const options: Options = { timeBudget: 60, maxCodes: 1, maxPixels: 4_000_000, oversize: "reject" };
  const report: Report = await scanWith(bytes, options);
  const findings: Finding[] = report.findings;
  const steps: Step[] = report.codes[0].steps;
  const [x, y, w, h] = report.codes[0].rect();
  const label: Label = report.codes[0].label();
  const blank: Report = await scanLuma(2, 2, new Uint8Array(4));
  const rgba: Report = await scanImageData({ width: 1, height: 1, data: new Uint8ClampedArray(4) }, { decodeImage: async () => ({ width: 1, height: 1, data: new Uint8Array(4) }) });
  try {
    await scan(new ArrayBuffer(8));
  } catch (error) {
    if (error instanceof QrError && error.code === "too_many_pixels") console.log(error.width, error.max);
  }
  console.log(findings, steps, x + y + w + h, label, blank.passes, rgba.timedOut, DEFAULT_OPTIONS.timeBudget, STEPS[0], payloadLabel("tel:1") === "phone");
}
export { check };
