// pdf.js on Node for tests: its "legacy" build, run in-process, plus a byte reader that behaves like `pdf_read_range`
// (exact slices, errors past the end, optional latency and injected failures).
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { PdfJsLib } from "../lib/pdfLoad";
import type { ByteReader } from "../lib/rangeLoader";

const require_ = createRequire(import.meta.url);
export const pdfjsRoot = dirname(require_.resolve("pdfjs-dist/package.json"));

let lib: Promise<PdfJsLib & Record<string, any>> | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
export function nodePdfjs() {
  lib ??= (async () => {
    const l = await import(/* @vite-ignore */ pathToFileURL(join(pdfjsRoot, "legacy/build/pdf.mjs")).href);
    l.GlobalWorkerOptions.workerSrc = pathToFileURL(join(pdfjsRoot, "legacy/build/pdf.worker.mjs")).href;
    return l;
  })();
  return lib;
}

/** Assets for pdf.js on Node: the same folders the app copies into public/pdfjs, read straight from the package. */
export const nodeAssetParams = (withWasm = true) => ({
  cMapUrl: join(pdfjsRoot, "cmaps") + "/", cMapPacked: true,
  standardFontDataUrl: join(pdfjsRoot, "standard_fonts") + "/",
  iccUrl: join(pdfjsRoot, "iccs") + "/",
  ...(withWasm ? { wasmUrl: join(pdfjsRoot, "wasm") + "/" } : {}),
  verbosity: 0,
});

export interface ReaderOptions {
  /** Random latency up to this many ms, so answers arrive out of order. */
  jitterMs?: number;
  /** Return an error for this call (0-based call number) and bytes otherwise. */
  fail?: (call: number, start: number, length: number) => Error | null;
}

export interface TestReader extends ByteReader {
  calls: { start: number; length: number }[];
  maxInFlight: number;
}

export function memoryReader(bytes: Uint8Array, o: ReaderOptions = {}): TestReader {
  let inFlight = 0;
  const read = (async (start: number, length: number) => {
    const n = read.calls.length;
    read.calls.push({ start, length });
    inFlight++; read.maxInFlight = Math.max(read.maxInFlight, inFlight);
    try {
      if (o.jitterMs) await new Promise((r) => setTimeout(r, Math.random() * o.jitterMs!));
      const err = o.fail?.(n, start, length);
      if (err) throw err;
      if (start + length > bytes.length) throw new Error(`Requested bytes ${start}..${start + length} but the file has ${bytes.length} bytes.`);
      return bytes.slice(start, start + length).buffer; // a copy, like bytes coming over IPC
    } finally { inFlight--; }
  }) as TestReader;
  read.calls = []; read.maxInFlight = 0;
  return read;
}
