import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageViewport, PDFPageProxy } from "pdfjs-dist";
import { PdfError, clearPdfDiagnostics, getPdfDiagnostics } from "./pdfErrors";
import { attachSource, loadPage, type PdfSource } from "./pdfLoad";
import { renderPage, type PageRenderArgs } from "./pageRender";

const quiet = async <T,>(fn: () => Promise<T>): Promise<T> => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };
beforeEach(clearPdfDiagnostics);

/** A source with controllable failures. */
function fakeSource() {
  const listeners = new Set<(e: PdfError) => void>();
  const failures: PdfError[] = [];
  const src: PdfSource = {
    docId: "fake", size: 1000, failures: () => failures.slice(),
    onFailure: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    onRecovered: () => () => {}, retry: async () => true,
  };
  const fail = (detail = "disk gone") => { const e = new PdfError("range", { docId: "fake", operation: "read bytes 1-2" }, new Error(detail)); failures.push(e); listeners.forEach((l) => l(e)); };
  return { src, fail };
}

function setup(over: { render?: () => { promise: Promise<unknown>; cancel(): void }; text?: () => Promise<unknown>; ctx?: boolean; source?: PdfSource; textLayer?: () => Promise<void> } = {}) {
  const canvas = { width: 0, height: 0, style: {}, getContext: () => (over.ctx === false ? null : {}) } as unknown as HTMLCanvasElement;
  const textContainer = { replaceChildren: vi.fn() } as unknown as HTMLElement;
  const page = {
    render: over.render ?? (() => ({ promise: Promise.resolve(), cancel: () => {} })),
    getTextContent: over.text ?? (async () => ({ items: [] })),
  } as unknown as PDFPageProxy;
  const events = { canvas: 0, text: [] as (PdfError | null)[] };
  const args: PageRenderArgs = {
    page, viewport: { width: 100, height: 200 } as PageViewport, canvas, textContainer, dpr: 1, docId: "fake", pageNo: 7, source: over.source, graceMs: 20,
    lib: { AnnotationMode: { ENABLE_FORMS: 2 }, TextLayer: class { render() { return over.textLayer ? over.textLayer() : Promise.resolve(); } cancel() {} } as never },
    onCanvasDone: () => { events.canvas++; },
    onTextError: (e) => events.text.push(e),
  };
  return { args, events };
}

describe("renderPage", () => {
  it("draws, then the text layer", async () => {
    const { args, events } = setup();
    await renderPage(args).done;
    expect(events.canvas).toBe(1);
    expect(events.text).toEqual([null]);
  });

  it("a canvas failure rejects with a 'render' PdfError that names the page, and is reported", async () => {
    const { args, events } = setup({ render: () => ({ promise: Promise.reject(new Error("out of memory")), cancel() {} }) });
    const err = await quiet(() => renderPage(args).done.then(() => null, (e) => e));
    expect(err).toBeInstanceOf(PdfError);
    expect(err).toMatchObject({ kind: "render", page: 7, docId: "fake", operation: "render page canvas" });
    expect(err.detail).toBe("out of memory");
    expect(events.canvas).toBe(0);
    expect(getPdfDiagnostics().map((e) => e.kind)).toEqual(["render"]);
  });

  it("a missing canvas context is a render failure, not a silent blank", async () => {
    const { args } = setup({ ctx: false });
    await quiet(() => expect(renderPage(args).done).rejects.toMatchObject({ kind: "render" }));
  });

  it("cancelling (scrolled away, zoom changed) is not an error", async () => {
    const { args, events } = setup({ render: () => ({ promise: Promise.reject({ name: "RenderingCancelledException", message: "cancelled" }), cancel() {} }) });
    await renderPage(args).done;
    expect(events.canvas).toBe(0);
    expect(getPdfDiagnostics()).toHaveLength(0);
  });

  it("a text-layer failure keeps the canvas, is reported as 'text' and does not reject", async () => {
    const { args, events } = setup({ text: () => Promise.reject(new Error("bad font")) });
    await quiet(() => renderPage(args).done);
    expect(events.canvas).toBe(1);
    expect(events.text).toHaveLength(1);
    expect(events.text[0]).toMatchObject({ kind: "text", page: 7 });
    expect(getPdfDiagnostics().map((e) => e.kind)).toEqual(["text"]);
  });

  it("a page stuck behind a failed range becomes a 'range' error and its render is cancelled", async () => {
    const { src, fail } = fakeSource();
    const cancel = vi.fn();
    const { args } = setup({ source: src, render: () => ({ promise: new Promise(() => {}), cancel }) });
    const job = renderPage(args);
    fail();
    const err = await quiet(() => job.done.then(() => null, (e) => e));
    expect(err).toMatchObject({ kind: "range" });
    expect(cancel).toHaveBeenCalled();
  });

  it("a slow page is not an error while nothing has failed", async () => {
    const { src } = fakeSource();
    let finish!: () => void;
    const { args, events } = setup({ source: src, render: () => ({ promise: new Promise<void>((r) => { finish = r; }), cancel() {} }) });
    const job = renderPage(args);
    await new Promise((r) => setTimeout(r, 60)); // longer than graceMs
    finish();
    await job.done;
    expect(events.canvas).toBe(1);
  });
});

describe("loadPage", () => {
  const docWith = (getPage: () => Promise<unknown>, destroyed = false) => ({ getPage, loadingTask: { destroyed } }) as never;

  it("resolves normally", async () => {
    const p = {};
    await expect(loadPage(docWith(async () => p), 3).promise).resolves.toBe(p);
  });

  it("wraps a failure as a 'page' error with the page number", async () => {
    const err = await quiet(() => loadPage(docWith(() => Promise.reject(new Error("Invalid page request"))), 3).promise.then(() => null, (e) => e));
    expect(err).toMatchObject({ name: "PdfError", kind: "page", page: 3, operation: "load page" });
  });

  it("a page that never arrives, while a range has failed, rejects with that range error", async () => {
    const { src, fail } = fakeSource();
    const doc = docWith(() => new Promise(() => {}));
    attachSource(doc, src);
    const load = loadPage(doc, 5, { graceMs: 20 });
    fail("cable pulled");
    const err = await quiet(() => load.promise.then(() => null, (e) => e));
    expect(err).toMatchObject({ kind: "range" });
    expect(err.detail).toContain("cable pulled");
  });

  it("a page that is merely slow keeps waiting", async () => {
    const { src } = fakeSource();
    let give!: (v: unknown) => void;
    const doc = docWith(() => new Promise((r) => { give = r; }));
    attachSource(doc, src);
    const load = loadPage(doc, 5, { graceMs: 10 });
    await new Promise((r) => setTimeout(r, 40));
    give("page");
    await expect(load.promise).resolves.toBe("page");
  });

  it("errors from a document that was closed pass through unwrapped", async () => {
    const original = new Error("Worker was destroyed");
    const err = await loadPage(docWith(() => Promise.reject(original), true), 1).promise.then(() => null, (e) => e);
    expect(err).toBe(original);
  });
});
