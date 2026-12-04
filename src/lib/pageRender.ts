// Draws one page: canvas first, then the text layer. A canvas failure rejects `done` with a PdfError (kind "render");
// a text-layer failure leaves the page readable and goes to `onTextError` (kind "text"). Cancelling is not a failure.
import type { PageViewport, PDFPageProxy } from "pdfjs-dist";
import { PdfError, isCancellation, reportPdfError } from "./pdfErrors";
import { guardRange, type PdfSource } from "./pdfLoad";

export interface PageRenderArgs {
  page: PDFPageProxy;
  viewport: PageViewport;
  canvas: HTMLCanvasElement;
  textContainer: HTMLElement;
  lib: { AnnotationMode: { ENABLE_FORMS: number }; TextLayer: new (o: { textContentSource: unknown; container: HTMLElement; viewport: PageViewport }) => { render(): Promise<unknown>; cancel(): void } };
  dpr: number;
  docId?: string;
  /** Page of the opened file. */
  pageNo: number;
  /** Where the bytes come from. With it, a page stuck behind a failed read is reported instead of waiting forever. */
  source?: PdfSource;
  graceMs?: number;
  onCanvasDone(): void;
  onTextError(e: PdfError | null): void;
}

export interface PageRender {
  cancel(): void;
  done: Promise<void>;
}

export function renderPage(a: PageRenderArgs): PageRender {
  const { page, viewport, canvas, textContainer, lib, dpr } = a;
  let cancelled = false;
  let layer: { cancel(): void } | null = null;
  let task: { promise: Promise<unknown>; cancel(): void } | null = null;

  const done = (async () => {
    try {
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("the canvas could not be created (out of graphics memory?)");
      task = page.render({ canvas, canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined, annotationMode: lib.AnnotationMode.ENABLE_FORMS } as never);
      await guardRange(a.source, task.promise, { graceMs: a.graceMs, onStall: () => task?.cancel() }).promise;
    } catch (cause) {
      if (cancelled || isCancellation(cause)) return;
      // A failed read keeps its own kind ("range", already reported by the loader) so Try again re-reads the bytes.
      if (cause instanceof PdfError) throw cause;
      const err = new PdfError("render", { docId: a.docId, page: a.pageNo, operation: "render page canvas" }, cause);
      reportPdfError(err);
      throw err;
    }
    if (cancelled) return;
    a.onCanvasDone();
    try {
      textContainer.replaceChildren();
      const content = await guardRange(a.source, page.getTextContent(), { graceMs: a.graceMs }).promise;
      if (cancelled) return;
      const l = new lib.TextLayer({ textContentSource: content, container: textContainer, viewport });
      layer = l;
      await l.render();
      a.onTextError(null);
    } catch (cause) {
      if (cancelled || isCancellation(cause)) return;
      if (cause instanceof PdfError) { a.onTextError(cause); return; }
      const err = new PdfError("text", { docId: a.docId, page: a.pageNo, operation: "render text layer" }, cause);
      reportPdfError(err);
      a.onTextError(err);
    }
  })();

  return {
    done,
    cancel() { cancelled = true; task?.cancel(); layer?.cancel(); },
  };
}
