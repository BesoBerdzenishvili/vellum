// pdf.js setup. Pages are rasterised to canvas by pdf.js; bytes arrive from Rust in ranges, so large files
// open without being loaded whole.
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api } from "./api";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type { PDFDocumentProxy, PDFPageProxy };
export { pdfjs };

const FIRST_CHUNK = 256 * 1024;

export async function openPdf(path: string): Promise<{ doc: PDFDocumentProxy; size: number }> {
  const { size } = await api.pdfStat(path);
  const first = new Uint8Array(await api.pdfReadRange(path, 0, Math.min(FIRST_CHUNK, size)));
  const transport = new pdfjs.PDFDataRangeTransport(size, first);
  transport.requestDataRange = (begin: number, end: number) => {
    api
      .pdfReadRange(path, begin, end - begin)
      .then((buf) => transport.onDataRange(begin, new Uint8Array(buf)))
      .catch((e) => console.error("range read failed", e));
  };
  const task = pdfjs.getDocument({
    range: transport,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    iccUrl: "/pdfjs/iccs/",
  });
  const doc = await task.promise;
  return { doc, size };
}

export interface PageText {
  page: number;
  /** Plain text in reading order. */
  text: string;
  items: TextBox[];
}

/** One run of text with its box in PDF user space (origin bottom-left, points). */
export interface TextBox {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Character offset of this item inside PageText.text. */
  start: number;
}

const cache = new WeakMap<PDFDocumentProxy, Map<number, Promise<PageText>>>();

/** Text of a page with item boxes. Cached per document. */
export function getPageText(doc: PDFDocumentProxy, pageNumber: number): Promise<PageText> {
  let m = cache.get(doc);
  if (!m) cache.set(doc, (m = new Map()));
  let p = m.get(pageNumber);
  if (!p) {
    p = (async () => {
      const page = await doc.getPage(pageNumber);
      const tc = await page.getTextContent();
      let text = "";
      const items: TextBox[] = [];
      for (const it of tc.items) {
        if (!("str" in it)) continue;
        const t = it.transform as number[];
        items.push({ str: it.str, x: t[4], y: t[5], w: it.width, h: it.height || Math.abs(t[3]), start: text.length });
        text += it.str;
        text += it.hasEOL ? "\n" : "";
      }
      page.cleanup();
      return { page: pageNumber, text, items };
    })();
    m.set(pageNumber, p);
  }
  return p;
}

export async function getAllText(doc: PDFDocumentProxy, onProgress?: (done: number) => void): Promise<PageText[]> {
  const out: PageText[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    out.push(await getPageText(doc, i));
    onProgress?.(i);
  }
  return out;
}

/** Render a page to a JPEG data URL at the given scale, always unrotated (rotation: 0) so it lines up with `page.view`. */
export async function renderToJpeg(
  page: PDFPageProxy,
  scale: number,
  quality: number,
  paint?: (ctx: CanvasRenderingContext2D, viewport: ReturnType<PDFPageProxy["getViewport"]>) => void,
): Promise<string> {
  const viewport = page.getViewport({ scale, rotation: 0 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d", { alpha: false })!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;
  paint?.(ctx, viewport);
  const url = canvas.toDataURL("image/jpeg", quality);
  canvas.width = canvas.height = 0; // release memory now
  return url;
}

/** Resolve a PDF destination (named or explicit) to a 1-based page number, or null. */
export async function destToPage(doc: PDFDocumentProxy, dest: unknown): Promise<number | null> {
  try {
    const d = typeof dest === "string" ? await doc.getDestination(dest) : (dest as unknown[] | null);
    if (!d || !d.length) return null;
    const ref = d[0];
    const idx = typeof ref === "object" && ref !== null ? await doc.getPageIndex(ref as never) : Number(ref);
    return Number.isFinite(idx) ? idx + 1 : null;
  } catch {
    return null;
  }
}
