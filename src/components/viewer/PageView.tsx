import { memo, useEffect, useRef, useState } from "react";
import { viewportRect } from "../../lib/annot";
import { openExternal } from "../../lib/bridge";
import { destToPage, pdfjs, type PDFDocumentProxy, type PDFPageProxy } from "../../lib/pdf";
import { useApp } from "../../store/app";
import { OverlayLayer } from "./OverlayLayer";
import { FormLayer } from "./FormLayer";

interface Props {
  doc: PDFDocumentProxy;
  /** Position in the page list: what marks, the ruler and the status bar count. */
  pageNumber: number;
  /** The page of the opened file drawn here. */
  source: number;
  /** Extra clockwise rotation you gave this page. */
  turn: number;
  scale: number;
  /** Page size at scale 1 (rotation applied). */
  size: [number, number];
  /** Render pixels only while near the viewport. */
  active: boolean;
}

interface PageLink { rect: [number, number, number, number]; dest?: unknown; url?: string; /** A position in the page list: set for contents links you added and have not saved yet. */ target?: number }
interface PdfAnnotation { subtype: string; rect: [number, number, number, number]; dest?: unknown; url?: string; unsafeUrl?: string }

/** pdf.js's text layer sizes every span from these variables. Its stylesheet only defines them inside `.pdfViewer .page`,
 *  which Vellum does not use, so without them every span falls back to the inherited font size and the selection no
 *  longer lines up with the glyphs. */
const TEXT_VARS = (scale: number): React.CSSProperties => ({
  ["--scale-factor" as string]: scale,
  ["--user-unit" as string]: 1,
  ["--total-scale-factor" as string]: scale,
  ["--scale-round-x" as string]: "1px",
  ["--scale-round-y" as string]: "1px",
});

export const PageView = memo(function PageView({ doc, pageNumber, source, turn, scale, size, active }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [rendered, setRendered] = useState(false);
  const [links, setLinks] = useState<PageLink[]>([]);
  const [overLink, setOverLink] = useState(false);
  const down = useRef<[number, number] | null>(null);
  const w = Math.floor(size[0] * scale);
  const h = Math.floor(size[1] * scale);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    doc.getPage(source).then((p) => alive && setPage(p)).catch(() => {});
    return () => { alive = false; };
  }, [doc, source, active]);

  /** The view of the page: its own rotation plus the turn you gave it. */
  const view = (p: PDFPageProxy) => p.getViewport({ scale, rotation: (((p.rotate + turn) % 360) + 360) % 360 });

  useEffect(() => {
    const canvas = canvasRef.current;
    const textDiv = textRef.current;
    if (!active || !page || !canvas || !textDiv) return;
    const viewport = view(page);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const ctx = canvas.getContext("2d", { alpha: false })!;
    const task = page.render({ canvas, canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined, annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS });
    let cancelled = false;
    let textLayer: InstanceType<typeof pdfjs.TextLayer> | null = null;
    task.promise
      .then(async () => {
        if (cancelled) return;
        setRendered(true);
        textDiv.replaceChildren();
        const content = await page.getTextContent();
        if (cancelled) return;
        textLayer = new pdfjs.TextLayer({ textContentSource: content, container: textDiv, viewport });
        await textLayer.render();
      })
      .catch((e: unknown) => {
        if ((e as { name?: string })?.name !== "RenderingCancelledException") console.error(e);
      });
    return () => {
      cancelled = true;
      task.cancel();
      textLayer?.cancel();
    };
  }, [page, scale, turn, active]);

  // Links on the page. They are hit-tested on click instead of being drawn as elements,
  // so they never sit between the pointer and the text you want to select.
  useEffect(() => {
    if (!page) { setLinks([]); return; }
    let alive = true;
    page.getAnnotations({ intent: "display" }).then((list: PdfAnnotation[]) => {
      if (!alive) return;
      setLinks(list.filter((a) => a.subtype === "Link" && a.rect && (a.dest || a.url || a.unsafeUrl)).map((a) => ({ rect: a.rect, dest: a.dest, url: a.url ?? a.unsafeUrl })));
    }).catch(() => {});
    return () => { alive = false; };
  }, [page]);

  const added = useApp((s) => s.links);
  const linkAt = (e: React.MouseEvent): PageLink | null => {
    if (!page) return null;
    const all: PageLink[] = [...links, ...added.filter((l) => l.page === pageNumber).map((l) => ({ rect: l.rect, target: l.target }))];
    if (!all.length) return null;
    const tool = useApp.getState().tool;
    if (tool !== "select" && tool !== "hand") return null;
    const box = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - box.left, y = e.clientY - box.top;
    const vp = view(page);
    return all.find((l) => {
      const [x1, y1, x2, y2] = viewportRect(vp, l.rect);
      return x >= Math.min(x1, x2) && x <= Math.max(x1, x2) && y >= Math.min(y1, y2) && y <= Math.max(y1, y2);
    }) ?? null;
  };
  const onMove = (e: React.MouseEvent) => { const over = !!linkAt(e); if (over !== overLink) setOverLink(over); };
  const onClick = async (e: React.MouseEvent) => {
    const d = down.current;
    if (d && Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 4) return; // a drag, not a click
    if (window.getSelection()?.toString()) return; // the user just selected text
    const link = linkAt(e);
    if (!link) return;
    try {
      if (link.target) { useApp.getState().gotoPage(link.target); return; }
      if (link.url) { await openExternal(link.url); return; }
      const target = await destToPage(doc, link.dest);
      if (target) useApp.getState().gotoSource(target);
    } catch (err) {
      useApp.getState().notify(err instanceof Error ? err.message : String(err), "error");
    }
  };

  // Free pixels and DOM of pages that scrolled far away.
  useEffect(() => {
    if (active) return;
    const canvas = canvasRef.current;
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    textRef.current?.replaceChildren();
    setRendered(false);
    setPage((p) => { p?.cleanup(); return null; });
  }, [active]);

  const viewport = page ? view(page) : null;

  return (
    <div className={`page${overLink ? " link-hover" : ""}`} data-page={pageNumber} style={{ width: w, height: h }}
      onPointerDown={(e) => { down.current = [e.clientX, e.clientY]; }} onMouseMove={onMove} onClick={onClick}>
      <canvas ref={canvasRef} className="page-canvas" />
      <div ref={textRef} className="textLayer" style={TEXT_VARS(scale)} />
      {viewport && rendered && (
        <>
          <FormLayer page={page!} viewport={viewport} />
          <OverlayLayer pageNumber={pageNumber} source={source} viewport={viewport} />
        </>
      )}
      {!rendered && active && <div className="page-loading" aria-hidden="true" />}
      <i className="reg tl" /><i className="reg tr" /><i className="reg bl" /><i className="reg br" />
    </div>
  );
});
