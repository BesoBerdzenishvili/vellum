// Compatibility and regression tests on the real pdf.js (its Node build), going through the same loader the app uses:
// first chunk + byte ranges, with the chunk size made small so even tiny fixtures need many range requests.
// To add a PDF to the corpus, see docs/PDF-TESTING.md.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { memoryReader, nodeAssetParams, nodePdfjs, pdfjsRoot, type TestReader } from "../test/pdfjsNode";
import { buildLargePdf } from "../test/synthPdf";
import { PdfError, clearPdfDiagnostics } from "./pdfErrors";
import { PDF_ASSET_PARAMS, guardRange, loadPage, openWithReader, sourceOf, type PdfJsLib } from "./pdfLoad";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "../test/fixtures");
const manifest: { file: string; pages: number; text: string; features: string[]; painted?: boolean; links?: number; widgets?: number; outline?: number }[] =
  JSON.parse(readFileSync(join(fixtures, "manifest.json"), "utf8"));

let lib: PdfJsLib & Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeAll(async () => { lib = await nodePdfjs(); });

const SMALL = { rangeChunkSize: 1024 };
const open = (bytes: Uint8Array, read = memoryReader(bytes), extra: Record<string, unknown> = {}, firstChunk = 2048) =>
  openWithReader(lib, { size: bytes.length, read, docId: "test", firstChunk, params: { ...nodeAssetParams(), ...SMALL, ...extra } }).then((r) => ({ ...r, read }));

/** Draw a page and report how much of it is not white. */
async function paint(doc: PDFDocumentProxy, page: PDFPageProxy) {
  const vp = page.getViewport({ scale: 0.4 });
  const { canvas, context } = (doc as any).canvasFactory.create(Math.ceil(vp.width), Math.ceil(vp.height)); // eslint-disable-line @typescript-eslint/no-explicit-any
  await page.render({ canvasContext: context, canvas, viewport: vp } as never).promise;
  const d = context.getImageData(0, 0, canvas.width, canvas.height).data as Uint8ClampedArray;
  let ink = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) ink++;
  return ink / (d.length / 4);
}

describe.each(manifest)("corpus: $file ($features)", (fx) => {
  const bytes = new Uint8Array(readFileSync(join(fixtures, fx.file)));

  it("loads every page and navigates to the first and last", async () => {
    const { doc } = await open(bytes);
    expect(doc.numPages).toBe(fx.pages);
    for (let i = 1; i <= doc.numPages; i++) expect((await loadPage(doc, i).promise).pageNumber).toBe(i);
    expect((await doc.getPage(fx.pages)).pageNumber).toBe(fx.pages);
    await doc.loadingTask.destroy();
  });

  it("loads all pages at once (concurrent), with answers arriving out of order", async () => {
    const reader = memoryReader(bytes, { jitterMs: 8 });
    const { doc } = await open(bytes, reader);
    const pages = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => loadPage(doc, i + 1).promise));
    expect(pages.map((p) => p.pageNumber)).toEqual(Array.from({ length: fx.pages }, (_, i) => i + 1));
    expect(sourceOf(doc)!.failures()).toHaveLength(0);
    await doc.loadingTask.destroy();
  });

  it("renders every page, and pages that carry an image are not blank", async () => {
    const { doc } = await open(bytes);
    for (let i = 1; i <= doc.numPages; i++) {
      const ink = await paint(doc, await doc.getPage(i));
      if (fx.painted) expect(ink, `page ${i} is blank`).toBeGreaterThan(0.05);
    }
    await doc.loadingTask.destroy();
  });

  it("keeps its text selectable (text content is present)", async () => {
    const { doc } = await open(bytes);
    const tc = await (await doc.getPage(fx.pages)).getTextContent();
    expect(tc.items.map((x: any) => x.str).join(" ")).toContain(fx.text); // eslint-disable-line @typescript-eslint/no-explicit-any
    await doc.loadingTask.destroy();
  });

  if (fx.links !== undefined) it("keeps its links and form fields", async () => {
    const { doc } = await open(bytes);
    let links = 0, widgets = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      for (const a of await (await doc.getPage(i)).getAnnotations({ intent: "display" }) as any[]) { // eslint-disable-line @typescript-eslint/no-explicit-any
        if (a.subtype === "Link" && (a.url || a.unsafeUrl || a.dest)) links++;
        if (a.subtype === "Widget") widgets++;
      }
    }
    expect({ links, widgets }).toEqual({ links: fx.links, widgets: fx.widgets });
    await doc.loadingTask.destroy();
  });

  if (fx.outline !== undefined) it("keeps its bookmarks", async () => {
    const { doc } = await open(bytes);
    const out = await doc.getOutline();
    expect(out).toHaveLength(fx.outline!);
    await doc.loadingTask.destroy();
  });
});

describe("a large PDF that needs many range requests", () => {
  const big = buildLargePdf(); // ~4 MB, 40 pages, not linearized
  const params = { ...nodeAssetParams(), rangeChunkSize: 65536 };
  const openBig = (read: TestReader, extra: Record<string, unknown> = {}) => openWithReader(lib, { size: big.length, read, docId: "big", params: { ...params, ...extra } });

  it("is large enough to mean something", () => { expect(big.length).toBeGreaterThan(3_500_000); });

  it("renders every page, reading lazily and never past the end of the file", async () => {
    const reader = memoryReader(big, { jitterMs: 6 });
    const { doc } = await openBig(reader);
    expect(doc.numPages).toBe(40);
    const pages = await Promise.all(Array.from({ length: 40 }, (_, i) => loadPage(doc, i + 1).promise));
    for (const idx of [0, 1, 2, 19, 39]) expect(await paint(doc, pages[idx]), `page ${idx + 1}`).toBeGreaterThan(0.05);
    const texts = await Promise.all(pages.map((p) => p.getTextContent()));
    texts.forEach((t, i) => expect((t.items as any[]).map((x) => x.str).join("")).toContain(`Synth page ${i + 1}`)); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(reader.calls.length).toBeGreaterThan(5); // many ranges, not one whole-file read
    expect(reader.calls.some((c) => c.start > 1_000_000)).toBe(true);
    expect(reader.calls.every((c) => c.start + c.length <= big.length && c.length > 0)).toBe(true);
    expect(reader.maxInFlight).toBeLessThanOrEqual(5); // the loader's cap plus the first read
    expect(sourceOf(doc)!.failures()).toHaveLength(0);
    await doc.loadingTask.destroy();
  }, 60_000);

  it("shows the same pages when the file is loaded whole (the diagnostic from the bug report)", async () => {
    const whole = await lib.getDocument({ data: big.slice(), ...nodeAssetParams() }).promise;
    const range = (await openBig(memoryReader(big))).doc;
    for (const n of [1, 2, 3, 40]) {
      const a = (await (await whole.getPage(n)).getTextContent()).items.map((x: any) => x.str).join(""); // eslint-disable-line @typescript-eslint/no-explicit-any
      const b = (await (await range.getPage(n)).getTextContent()).items.map((x: any) => x.str).join(""); // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(b).toBe(a);
    }
    await whole.loadingTask.destroy(); await range.loadingTask.destroy();
  }, 60_000);

  it("reports a failed range as an error on the page that needs it, and recovers on retry", async () => {
    clearPdfDiagnostics();
    let broken = false;
    // bytes past 2 MB (the images of the later pages) cannot be read, as if the disk or the IPC call failed
    const reader = memoryReader(big, { fail: (_n, start) => (broken && start > 2_000_000 ? new Error("read failed (test)") : null) });
    const { doc, source } = await openBig(reader, { disableAutoFetch: true }); // load only what is asked for, as when scrolling
    broken = true;
    const page40 = await loadPage(doc, 40).promise; // the page itself is readable; its image is not
    const quiet = console.error; console.error = () => {};
    let err: unknown;
    try { await guardRange(source, page40.getOperatorList(), { graceMs: 50 }).promise; } catch (e) { err = e; } finally { console.error = quiet; }
    expect(err).toBeInstanceOf(PdfError);
    expect(err).toMatchObject({ kind: "range" });
    expect((err as PdfError).detail).toContain("read failed (test)");
    expect(source.failures().length).toBeGreaterThan(0);

    // other pages are not affected
    expect(await paint(doc, await loadPage(doc, 1).promise)).toBeGreaterThan(0.05);

    broken = false;
    expect(await source.retry()).toBe(true);
    page40.cleanup();
    expect(await paint(doc, page40)).toBeGreaterThan(0.05);
    await doc.loadingTask.destroy();
  }, 60_000);

  it("fails to open with a range error when the end of the file cannot be read", async () => {
    const quiet = console.error; console.error = () => {};
    try {
      const reader = memoryReader(big, { fail: (n) => (n > 0 ? new Error("disk unplugged (test)") : null) });
      await expect(openBig(reader)).rejects.toMatchObject({ name: "PdfError", kind: "range" });
    } finally { console.error = quiet; }
  }, 30_000);

  it("fails to open with a load error when the start of the file cannot be read", async () => {
    await expect(openBig(memoryReader(big, { fail: () => new Error("no access (test)") }))).rejects.toMatchObject({ kind: "load" });
  });

  it("fails to open with a load error for a file that is not a PDF", async () => {
    const junk = new Uint8Array(5000).fill(65);
    await expect(openWithReader(lib, { size: junk.length, read: memoryReader(junk), docId: "junk", params: nodeAssetParams() })).rejects.toMatchObject({ kind: "load" });
  });
});

describe("scanned PDFs (JPEG 2000 needs pdf.js's WASM decoder)", () => {

  // pdf.js keeps its image decoders process-wide, so each case runs in its own process.
  const ink = (mode: "wasm" | "none") => JSON.parse(execFileSync(process.execPath, [join(here, "../test/renderProbe.mjs"), join(fixtures, "scanned-jpx.pdf"), mode], { encoding: "utf8", cwd: join(here, "../..") }).trim().split("\n").pop()!).ink as number;

  it("draws the scan when wasmUrl is set", () => { expect(ink("wasm")).toBeGreaterThan(0.05); }, 30_000);

  it("draws nothing without it: this is why a missing wasmUrl looked like 'white pages'", () => { expect(ink("none")).toBeLessThan(0.01); }, 30_000);

  it("the app's asset URLs all have a folder in pdf.js and in the copy script", () => {
    const script = readFileSync(join(here, "../../scripts/copy-pdfjs-assets.mjs"), "utf8");
    const dirs = [...script.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    const urls = Object.entries(PDF_ASSET_PARAMS).filter(([, v]) => typeof v === "string") as [string, string][];
    expect(urls.map(([k]) => k)).toContain("wasmUrl");
    for (const [k, v] of urls) {
      const dir = v.replace(/^\/pdfjs\//, "").replace(/\/$/, "");
      expect(dirs, `${k} → ${dir} is not copied by scripts/copy-pdfjs-assets.mjs`).toContain(dir);
      expect(() => readFileSync(join(pdfjsRoot, dir, ".")), dir).toThrow(/EISDIR/); // exists and is a folder
    }
  });
});

describe("pdf.js version", () => {
  it("API and worker are the same version", () => {
    const read = (f: string) => readFileSync(join(pdfjsRoot, "build", f), "utf8");
    const api = /const version = "([^"]+)"/.exec(read("pdf.mjs"))?.[1];
    const worker = /const workerVersion = "([^"]+)"/.exec(read("pdf.worker.mjs"))?.[1];
    const pkg = JSON.parse(readFileSync(join(pdfjsRoot, "package.json"), "utf8")).version;
    expect(api).toBe(pkg);
    expect(worker).toBe(pkg);
  });
});
