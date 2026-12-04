import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { mergeLines, rectFromViewport, viewportOf, type Box } from "../../lib/annot";
import { failure, sourceOf } from "../../lib/pdfLoad";
import { rotatedSize } from "../../lib/pages";
import type { Rect } from "../../lib/types";
import { useApp } from "../../store/app";
import { useHighlightPalette } from "../../store/palette";
import { pageIndexAt, visibleRange } from "../../lib/virtualize";
import { PageView } from "./PageView";
import { PageRuler } from "./PageRuler";

const GAP = 16;
const PAD = 24;
const DEFAULT_SIZE: [number, number] = [612, 792];

export function Viewer() {
  const doc = useApp((s) => s.doc)!;
  const scale = useApp((s) => s.scale);
  const fit = useApp((s) => s.fit);
  const pageSizes = useApp((s) => s.pageSizes);
  const pages = useApp((s) => s.pages);
  const goto = useApp((s) => s.goto);
  const tool = useApp((s) => s.tool);
  const setScale = useApp((s) => s.setScale);
  const setPage = useApp((s) => s.setPage);
  const docIssue = useApp((s) => s.docIssue);
  const retryDocIssue = useApp((s) => s.retryDocIssue);
  const scroller = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState<[number, number]>(DEFAULT_SIZE);
  const [box, setBox] = useState({ w: 800, h: 600 });
  const [range, setRange] = useState<[number, number]>([0, 3]);

  // Size of page 1 right away; the rest arrive in the background.
  useEffect(() => {
    let alive = true;
    doc.proxy.getPage(1).then((p) => {
      const v = p.getViewport({ scale: 1 });
      if (alive) setFirst([v.width, v.height]);
    }).catch((e) => {
      // Page 1 sets the layout size. If it fails the default size is used, and page 1 shows its own error.
      if (alive) failure("page", { docId: sourceOf(doc.proxy)?.docId, page: 1, operation: "read first page size" }, e, doc.proxy);
    });
    return () => { alive = false; };
  }, [doc.proxy]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Fit modes follow the window.
  useEffect(() => {
    if (fit === "width") setScale((box.w - PAD * 2 - 12) / first[0], "width");
    else if (fit === "page") setScale(Math.min((box.w - PAD * 2) / first[0], (box.h - PAD * 2) / first[1]), "page");
  }, [fit, box.w, box.h, first, setScale]);

  // One size per page you see: the size of its page in the file, turned if you rotated it.
  const sizes = useMemo(() => pages.map((p) => rotatedSize(pageSizes[p.source - 1] ?? first, p.rotate)), [pages, pageSizes, first]);
  const offsets = useMemo(() => {
    const o: number[] = [];
    let y = PAD;
    for (const s of sizes) { o.push(y); y += Math.floor(s[1] * scale) + GAP; }
    o.push(y + PAD - GAP);
    return o;
  }, [sizes, scale]);
  const total = offsets[offsets.length - 1];

  const indexAt = useCallback((y: number) => pageIndexAt(offsets, y), [offsets]);

  const update = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const top = el.scrollTop;
    const [a, b] = visibleRange(offsets, top, el.clientHeight);
    setRange((r) => (r[0] === a && r[1] === b ? r : [a, b]));
    setPage(indexAt(top + el.clientHeight * 0.35) + 1);
  }, [indexAt, offsets, setPage]);

  useEffect(() => {
    const el = scroller.current!;
    let raf = 0;
    const onScroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update); };
    el.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => { el.removeEventListener("scroll", onScroll); cancelAnimationFrame(raf); };
  }, [update]);

  // Keep the reading position when zoom changes.
  const prev = useRef({ scale, total });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && prev.current.scale !== scale && prev.current.total > 0) {
      el.scrollTop = ((el.scrollTop + el.clientHeight / 2) / prev.current.total) * total - el.clientHeight / 2;
    }
    prev.current = { scale, total };
    update();
  }, [scale, total, update]);

  useEffect(() => {
    if (goto && scroller.current) scroller.current.scrollTo({ top: Math.max(0, offsets[goto.page - 1] - 12) });
  }, [goto, offsets]);

  // Ctrl + wheel and a two-finger pinch on a touchpad zoom. Browsers report a pinch as a Ctrl + wheel event with
  // many small deltas, so the zoom follows the size of each delta: a pinch is smooth and a mouse wheel notch
  // (a delta of about 100) is about one 20% step. Non-passive so the browser's own page zoom does not fire.
  useEffect(() => {
    const el = scroller.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
      const d = Math.max(-100, Math.min(100, e.deltaY * unit));
      setScale(useApp.getState().scale * Math.exp(-d * 0.0018));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [setScale]);

  // Safari-style pinch (WebKit sends gesture events instead of Ctrl + wheel).
  useEffect(() => {
    const el = scroller.current!;
    let base = 1;
    const start = (e: Event) => { e.preventDefault(); base = useApp.getState().scale; };
    const change = (e: Event) => { e.preventDefault(); setScale(base * ((e as unknown as { scale: number }).scale || 1)); };
    el.addEventListener("gesturestart", start);
    el.addEventListener("gesturechange", change);
    return () => { el.removeEventListener("gesturestart", start); el.removeEventListener("gesturechange", change); };
  }, [setScale]);

  // Arrow keys, Page Up / Page Down, Home and End scroll the document wherever focus is on the page.
  // They are left alone while typing, in the side panels and menus, and on controls that use the arrows themselves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const el = scroller.current;
      if (!el || !["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(e.key)) return;
      const t = e.target as Element | null;
      if (t?.closest?.("input, textarea, select, [contenteditable='true'], [role='slider'], [role='menu'], [role='listbox'], [role='tablist'], [role='tree'], [role='dialog'], .side, .popover, .ctx-menu")) return;
      e.preventDefault();
      const line = 56, pageStep = el.clientHeight * 0.9;
      switch (e.key) {
        case "ArrowDown": el.scrollTop += line; break;
        case "ArrowUp": el.scrollTop -= line; break;
        case "PageDown": el.scrollTop += pageStep; break;
        case "PageUp": el.scrollTop -= pageStep; break;
        case "Home": el.scrollTop = 0; break;
        case "End": el.scrollTop = el.scrollHeight; break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Hand tool: drag the pages. Window listeners (not pointer capture) so clicks on links still reach the page.
  const [panning, setPanning] = useState(false);
  const startPan = (e: React.PointerEvent<HTMLDivElement>) => {
    // A press anywhere that is not an annotation, its handles or its buttons ends the selection.
    const st = useApp.getState();
    if (st.selectedId && !(e.target as Element).closest?.(".annot, .sel-frame, .annot-bar, .inline-editor")) st.select(null);
    const el = scroller.current;
    if (useApp.getState().tool !== "hand" || e.button !== 0 || !el) return;
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY, l0 = el.scrollLeft, t0 = el.scrollTop;
    setPanning(true);
    const move = (ev: PointerEvent) => { el.scrollLeft = l0 - (ev.clientX - x0); el.scrollTop = t0 - (ev.clientY - y0); };
    const end = () => { setPanning(false); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  // Text markup from the selection (highlight / underline / strikeout tools).
  const markFromSelection = useCallback(() => {
    const st = useApp.getState();
    if (!["highlight", "underline", "strikeout"].includes(st.tool)) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const raw = Array.from(sel.getRangeAt(0).getClientRects()).filter((r) => r.width > 1 && r.height > 1);
    if (!raw.length) return;
    const hs = raw.map((r) => r.height).sort((a, b) => a - b);
    const median = hs[hs.length >> 1];
    const pages = Array.from(scroller.current!.querySelectorAll<HTMLElement>(".page"));
    const byPage = new Map<number, Rect[]>();
    for (const [el, rs] of groupByPage(raw.filter((r) => r.height <= median * 2.5), pages)) { // taller boxes are containers, not text runs
      const n = Number(el.dataset.page);
      const vp = viewportOf(n);
      if (!vp) continue;
      const b = el.getBoundingClientRect();
      byPage.set(n, mergeLines(rs).map((r) => rectFromViewport(vp, r.left - b.left, r.top - b.top, r.right - b.left, r.bottom - b.top)));
    }
    const style = st.tool as "highlight" | "underline" | "strikeout";
    for (const [page, rs] of byPage) st.addAnnot({ kind: "markup", page, style, rects: rs, color: style === "highlight" ? useHighlightPalette.getState().colors[0] : st.color });
    sel.removeAllRanges();
  }, []);

  // Selection text for the assistant.
  // Interacting with the side panel (chat, voice, tools...) moves or collapses the browser's selection, but the
  // text already handed to the assistant must stay. So selection changes that originate in the side panel (or in a
  // form field) are ignored, and the last document range is repainted with the CSS Custom Highlight API so it
  // still looks selected while focus is in the chat input.
  useEffect(() => {
    let t: number | undefined;
    let kept: Range | null = null;
    const HL = "vellum-sel";
    const hl = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const HighlightCtor = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    const paint = (on: boolean) => {
      if (!hl || !HighlightCtor) return;
      if (on && kept) hl.set(HL, new HighlightCtor(kept)); else hl.delete(HL);
    };
    const inSide = (n: Node | null) => {
      const el = n && (n.nodeType === 1 ? (n as Element) : n.parentElement);
      return !!el?.closest(".side, input, textarea, select, [contenteditable='true']");
    };
    const onSel = () => {
      const sel = window.getSelection();
      const inDoc = !!sel && !sel.isCollapsed && !!scroller.current?.contains(sel.anchorNode);
      if (inDoc) {
        kept = sel!.getRangeAt(0).cloneRange();
        paint(false); // the real selection is visible again
      } else if (kept && (inSide(sel?.anchorNode ?? null) || inSide(document.activeElement))) {
        paint(true);
        return; // focus moved into the assistant: keep what was selected
      } else {
        kept = null;
        paint(false);
      }
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        useApp.getState().setSelection(inDoc ? sel!.toString() : "");
      }, 200);
    };
    document.addEventListener("selectionchange", onSel);
    return () => { document.removeEventListener("selectionchange", onSel); window.clearTimeout(t); paint(false); };
  }, []);

  const [a, b] = range;
  const rendered: number[] = [];
  for (let i = a; i <= Math.min(b, pages.length - 1); i++) rendered.push(i);

  return (
    <div className="viewer">
      {docIssue && (
        <div className="doc-issue" role="alert">
          <span>{docIssue} Some pages may stay blank until it is read again.</span>
          <button className="btn" onClick={() => void retryDocIssue()}>Try again</button>
        </div>
      )}
      <div ref={scroller} className={`scroller tool-${tool}${panning ? " panning" : ""}`} onMouseUp={markFromSelection} onPointerDown={startPan} tabIndex={0} aria-label="Document">
        <div style={{ height: total, position: "relative" }}>
          <div className="pages" style={{ position: "absolute", top: offsets[a], left: 0, right: 0 }}>
            {rendered.map((i) => (
              <div className="page-slot" key={`${doc.key}-${pages[i].id}`} style={{ marginBottom: GAP }}>
                <PageView doc={doc.proxy} pageNumber={i + 1} source={pages[i].source} turn={pages[i].rotate} scale={scale} size={sizes[i]} active />
              </div>
            ))}
          </div>
        </div>
      </div>
      <PageRuler numPages={pages.length} onJump={(p) => useApp.getState().gotoPage(p)} />
    </div>
  );
}

function groupByPage(rects: DOMRect[], pages: HTMLElement[]): Map<HTMLElement, Box[]> {
  const out = new Map<HTMLElement, Box[]>();
  for (const r of rects) {
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const el = pages.find((p) => { const b = p.getBoundingClientRect(); return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom; });
    if (!el) continue;
    const list = out.get(el) ?? [];
    list.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    out.set(el, list);
  }
  return out;
}
