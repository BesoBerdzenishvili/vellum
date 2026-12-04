// Opening a document from a byte reader and loading its pages, with every failure turned into a PdfError.
// This module takes the pdf.js library as an argument (it imports none), so tests can run it on pdf.js's Node build.
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { PdfError, isCancellation, isDestroyed, reportPdfError, toPdfError } from "./pdfErrors";
import { createRangeLoader, readExact, type ByteReader } from "./rangeLoader";

/** Where pdf.js finds its runtime files (copied to public/pdfjs by scripts/copy-pdfjs-assets.mjs).
 *  `wasmUrl` is needed for JPEG 2000, JBIG2 and ICC colour: without it pdf.js drops those images and the page
 *  looks blank, which is what scanned PDFs showed. Every URL here needs a matching folder in the copy script. */
export const PDF_ASSET_PARAMS = {
  cMapUrl: "/pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  iccUrl: "/pdfjs/iccs/",
  wasmUrl: "/pdfjs/wasm/",
} as const;

export const FIRST_CHUNK = 256 * 1024;

export interface PdfSource {
  docId: string;
  size: number;
  /** Ranges that could not be read and are still missing. */
  failures(): PdfError[];
  onFailure(fn: (e: PdfError) => void): () => void;
  onRecovered(fn: () => void): () => void;
  /** Read the missing ranges again. True when nothing is missing any more. */
  retry(): Promise<boolean>;
}

const sources = new WeakMap<object, PdfSource>();
export const sourceOf = (doc: object | null | undefined): PdfSource | undefined => (doc ? sources.get(doc) : undefined);
/** Register a source for a document. Used by openWithReader; exported for tests with fake documents. */
export const attachSource = (doc: object, src: PdfSource): void => { sources.set(doc, src); };

/** The part of pdf.js this module uses. */
export interface PdfJsLib {
  getDocument(params: Record<string, unknown>): { promise: Promise<PDFDocumentProxy>; destroy(): Promise<void> };
  PDFDataRangeTransport: new (length: number, initialData: Uint8Array) => { onDataRange(begin: number, chunk: Uint8Array): void; requestDataRange: (begin: number, end: number) => void };
}

export interface OpenParams {
  size: number;
  read: ByteReader;
  docId: string;
  /** Extra getDocument options: asset URLs in the app, test settings (small rangeChunkSize) in tests. */
  params?: Record<string, unknown>;
  firstChunk?: number;
}

export async function openWithReader(lib: PdfJsLib, o: OpenParams): Promise<{ doc: PDFDocumentProxy; source: PdfSource }> {
  const { size, read, docId } = o;
  let first: Uint8Array;
  try { first = await readExact(read, 0, Math.min(o.firstChunk ?? FIRST_CHUNK, size)); }
  catch (cause) { throw new PdfError("load", { docId, operation: "read the start of the file" }, cause); }

  const transport = new lib.PDFDataRangeTransport(size, first);
  const failureListeners = new Set<(e: PdfError) => void>();
  const recoverListeners = new Set<() => void>();
  const loader = createRangeLoader({
    size, read, docId, sink: transport,
    onFailure: (e) => failureListeners.forEach((f) => f(e)),
    onRecovered: () => recoverListeners.forEach((f) => f()),
  });
  transport.requestDataRange = (b, e) => loader.request(b, e);

  const task = lib.getDocument({ range: transport, ...(o.params ?? {}) });
  const source: PdfSource = {
    docId, size,
    failures: loader.failures,
    onFailure: (fn) => { failureListeners.add(fn); return () => { failureListeners.delete(fn); }; },
    onRecovered: (fn) => { recoverListeners.add(fn); return () => { recoverListeners.delete(fn); }; },
    retry: loader.retry,
  };

  // If a range fails before pdf.js has the document, it would wait for it forever: stop and say so.
  let stop!: (e: PdfError) => void;
  const failedEarly = new Promise<never>((_, reject) => { stop = reject; });
  const off = source.onFailure((e) => stop(e));
  try {
    const doc = await Promise.race([task.promise, failedEarly]);
    attachSource(doc, source);
    const destroy = doc.loadingTask.destroy.bind(doc.loadingTask);
    doc.loadingTask.destroy = () => { loader.abort(); return destroy(); };
    return { doc, source };
  } catch (cause) {
    loader.abort();
    void task.destroy().catch(() => { /* already failed; nothing is left to release */ });
    throw cause instanceof PdfError ? cause : new PdfError("load", { docId, operation: "open document" }, cause);
  } finally {
    off();
  }
}

export interface LoadPageOptions {
  /** How long a page may stay pending while a range failure is outstanding before it is reported. Default 750 ms. */
  graceMs?: number;
}

/** Wait for `work`, but if a range failure is outstanding and `work` is still pending after `graceMs`, give up with that
 *  range error. pdf.js waits for missing bytes forever, so without this a failed read is a page that never finishes. */
export function guardRange<T>(src: PdfSource | undefined, work: Promise<T>, o: LoadPageOptions & { onStall?: () => void } = {}): { promise: Promise<T>; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let off: (() => void) | undefined;
  let done = false;
  const cleanup = () => { done = true; clearTimeout(timer); off?.(); };
  const promise = new Promise<T>((resolve, reject) => {
    const stalled = () => {
      if (done) return;
      const f = src?.failures() ?? [];
      if (f.length) { cleanup(); o.onStall?.(); reject(f[0]); }
    };
    const arm = () => { clearTimeout(timer); timer = setTimeout(stalled, o.graceMs ?? 750); };
    if (src) { off = src.onFailure(arm); if (src.failures().length) arm(); }
    work.then((v) => { cleanup(); resolve(v); }, (e) => { cleanup(); reject(e); });
  });
  return { promise, cancel: cleanup };
}

/** `doc.getPage`, with a failed range reported instead of waited for. */
export function loadPage(doc: PDFDocumentProxy, source: number, o: LoadPageOptions = {}): { promise: Promise<PDFPageProxy>; cancel(): void } {
  const src = sourceOf(doc);
  const ctx = { docId: src?.docId, page: source, operation: "load page" };
  const g = guardRange(src, doc.getPage(source), o);
  const promise = g.promise.catch((e) => {
    if (isCancellation(e) || isDestroyed(doc)) throw e;
    throw toPdfError("page", ctx, e);
  });
  return { promise, cancel: g.cancel };
}

/** Report an error unless the work was cancelled on purpose or the document was closed. Returns the error to show, or null. */
export function failure(kind: PdfError["kind"], ctx: { docId?: string; page?: number; operation: string }, cause: unknown, doc?: PDFDocumentProxy): PdfError | null {
  if (isCancellation(cause) || isDestroyed(doc)) return null;
  const err = toPdfError(kind, ctx, cause);
  reportPdfError(err);
  return err;
}
