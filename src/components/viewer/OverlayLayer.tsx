import type { PageViewport } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { annotLabel, confirmDelete } from "../../lib/guard";
import {
  css, rectFromViewport, registerViewport, simplify, textHeight, textSpec, toBox, toPdf, toView, unregisterViewport, wrapText,
} from "../../lib/annot";
import {
  applyDrag, canRotate, flipLine, frameOf, HANDLE_DIR, HANDLES, isBox, isText, ROTATE_GAP, turnBy, type DragMode, type HandleId,
} from "../../lib/transform";
import type { Annot, AnnotSpec, Rect, Rgb, Tool } from "../../lib/types";
import { useApp } from "../../store/app";
import { useFind } from "../../store/find";

/** The most characters of a note shown in its hover tooltip. */
const NOTE_TIP_MAX = 300;
const CAPTURE: Tool[] = ["draw", "rect", "ellipse", "line", "arrow", "redact", "text", "note", "signature"];
const FONT_PT = 12;

interface Draft { tool: Tool; a: [number, number]; b: [number, number]; pts: [number, number][] }
/** `id` is set when an existing text box is being edited. Positions are viewport pixels. */
interface Editor { kind: "note" | "text"; x: number; y: number; w: number; h: number; id?: string; value: string; fontSize: number; color: Rgb }
interface Drag { id: string; mode: DragMode; start: [number, number]; cur: [number, number]; wasSelected: boolean }

export function OverlayLayer({ pageNumber, source, viewport }: { pageNumber: number; source: number; viewport: PageViewport }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  /** The editor as a ref too, so a click outside can end it before React re-renders. */
  const edRef = useRef<Editor | null>(null);
  const annots = useApp((s) => s.annots);
  const redactions = useApp((s) => s.redactions);
  const links = useApp((s) => s.links);
  const tool = useApp((s) => s.tool);
  const color = useApp((s) => s.color);
  const strokeWidth = useApp((s) => s.strokeWidth);
  const fontSize = useApp((s) => s.fontSize);
  const selectedId = useApp((s) => s.selectedId);
  const signature = useApp((s) => s.signature);
  const { addAnnot, replaceAnnot, updateAnnot, removeAnnot, select, addRedactions, removeRedaction, setTool, notify } = useApp.getState();
  const matches = useFind((s) => s.matches);
  const active = useFind((s) => s.active);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const scale = viewport.scale;

  useEffect(() => {
    registerViewport(pageNumber, viewport);
    return () => unregisterViewport(pageNumber, viewport);
  }, [pageNumber, viewport]);

  useEffect(() => {
    if (!editor) return;
    taRef.current?.focus();
    if (editor.id) taRef.current?.select();
  }, [editor]);

  const local = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const openEditor = (ed: Editor) => { edRef.current = ed; setEditor(ed); };
  /** New text boxes and notes are one-shot: when they are done the pointer tool comes back. */
  const backToPointer = () => { const st = useApp.getState(); setTool(st.pointerTool === "hand" ? "select" : st.pointerTool); };

  // ------------------------------------------------------------ drawing
  const down = (e: React.PointerEvent<SVGRectElement>) => {
    if (e.button !== 0) return;
    // A click outside an open text box or note only ends editing. It never starts another one.
    if (edRef.current) { commit(); return; }
    const p = local(e);
    if (tool === "signature") { placeSignature(p); return; }
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft({ tool, a: p, b: p, pts: [p] });
  };
  const move = (e: React.PointerEvent<SVGRectElement>) => {
    if (!draft) return;
    const p = local(e);
    setDraft({ ...draft, b: p, pts: draft.tool === "draw" ? [...draft.pts, p] : draft.pts });
  };
  const up = () => {
    if (!draft) return;
    const { a, b } = draft;
    const dx = Math.abs(b[0] - a[0]);
    const dy = Math.abs(b[1] - a[1]);
    const pdfRect = (): Rect => rectFromViewport(viewport, a[0], a[1], b[0], b[1]);
    switch (draft.tool) {
      case "draw": {
        const pts = simplify(draft.pts, 1.5).map(([x, y]) => toPdf(viewport, x, y));
        if (pts.length) addAnnot({ kind: "ink", page: pageNumber, strokes: [pts], color, width: strokeWidth });
        break;
      }
      case "rect":
      case "ellipse":
        if (dx > 3 && dy > 3) addAnnot({ kind: "shape", page: pageNumber, shape: draft.tool, rect: pdfRect(), color, width: strokeWidth, fill: null });
        break;
      case "line":
      case "arrow":
        if (Math.hypot(dx, dy) > 4) addAnnot({ kind: "line", page: pageNumber, from: toPdf(viewport, a[0], a[1]), to: toPdf(viewport, b[0], b[1]), color, width: strokeWidth, arrow: draft.tool === "arrow" });
        break;
      case "redact":
        if (dx > 4 && dy > 4) addRedactions([{ page: pageNumber, rect: pdfRect(), source: "manual" }]);
        break;
      case "note":
        // Opened on release, not on press: pressing moves focus to the page, which would close the box at once.
        openEditor({ kind: "note", x: a[0], y: a[1], w: 220, h: 84, value: "", fontSize: FONT_PT, color });
        break;
      case "text": {
        const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
        openEditor({ kind: "text", x, y, w: dx > 40 ? dx : 220, h: dy > 20 ? dy : 56, value: "", fontSize, color });
        break;
      }
    }
    setDraft(null);
  };

  const placeSignature = (p: [number, number]) => {
    if (!signature) { notify("Create a signature first (Sign in the toolbar).", "info"); return; }
    const img = new Image();
    img.onload = () => {
      const wPt = 160;
      const hPt = (wPt * img.naturalHeight) / img.naturalWidth;
      const [cx, cy] = toPdf(viewport, p[0], p[1]);
      const id = addAnnot({ kind: "image", page: pageNumber, rect: [cx - wPt / 2, cy - hPt / 2, cx + wPt / 2, cy + hPt / 2], data: signature, label: "Signature" });
      setTool(useApp.getState().pointerTool === "hand" ? "select" : useApp.getState().pointerTool);
      select(id);
    };
    img.src = signature;
  };

  // ------------------------------------------------------------ text editor (new and existing)
  const commit = (cancelled = false) => {
    const ed = edRef.current;
    if (!ed) return;
    const text = (taRef.current?.value ?? "").trim();
    edRef.current = null;
    setEditor(null);
    const st = useApp.getState();

    if (ed.id) { // an existing text box or note
      const a = st.annots.find((x) => x.id === ed.id);
      if (!a || cancelled || text === ed.value.trim()) return;
      if (!text) { // emptying it out deletes it, so ask first
        void confirmDelete(annotLabel(a), { undoable: true }).then((ok) => { if (ok) removeAnnot(a.id); });
        return;
      }
      if (a.kind === "note") { updateAnnot(a.id, { contents: text }); return; }
      const next = rebuildText(a, text);
      if (next) replaceAnnot(a.id, next);
      return;
    }

    backToPointer();
    if (cancelled || !text) return;
    if (ed.kind === "note") {
      const [x, y] = toPdf(viewport, ed.x, ed.y);
      select(addAnnot({ kind: "note", page: pageNumber, x, y, contents: text, color: ed.color }));
      return;
    }
    const [x1, y1] = toPdf(viewport, ed.x, ed.y);
    const widthPt = ed.w / scale;
    select(addAnnot(textSpec(pageNumber, x1, y1, widthPt, Math.max(ed.h / scale, textHeight(text, ed.fontSize, widthPt)), text, ed.fontSize, ed.color)));
  };

  /** New text for an existing text box, keeping its position, width, size and colour. */
  const rebuildText = (a: Annot, text: string): AnnotSpec | null => {
    if (a.kind === "freeText") {
      const left = Math.min(a.rect[0], a.rect[2]), top = Math.max(a.rect[1], a.rect[3]), w = Math.abs(a.rect[2] - a.rect[0]);
      return textSpec(a.page, left, top, w, Math.max(Math.abs(a.rect[3] - a.rect[1]), textHeight(text, a.fontSize, w)), text, a.fontSize, a.color);
    }
    if (a.kind === "image" && a.text) {
      const left = Math.min(a.rect[0], a.rect[2]), top = Math.max(a.rect[1], a.rect[3]), w = Math.abs(a.rect[2] - a.rect[0]);
      return textSpec(a.page, left, top, w, 0, text, a.text.fontSize, a.text.color);
    }
    return null;
  };

  const beginEdit = (a: Annot) => {
    if (a.kind === "note") {
      const [x, y] = toView(viewport, a.x, a.y);
      openEditor({ kind: "note", x, y, w: 220, h: 96, id: a.id, value: a.contents, fontSize: FONT_PT, color: a.color });
      return;
    }
    const f = frameOf(a, viewport);
    if (!f) return;
    if (a.kind === "freeText") openEditor({ kind: "text", x: f.box.x, y: f.box.y, w: f.box.w, h: f.box.h, id: a.id, value: a.text, fontSize: a.fontSize, color: a.color });
    else if (a.kind === "image" && a.text) openEditor({ kind: "text", x: f.box.x, y: f.box.y, w: f.box.w, h: f.box.h, id: a.id, value: a.text.value, fontSize: a.text.fontSize, color: a.text.color });
  };

  // ------------------------------------------------------------ right-click a highlight to remove it
  const [ctx, setCtx] = useState<{ x: number; y: number; id: string; style: "highlight" | "underline" | "strikeout" } | null>(null);
  useEffect(() => {
    const host = svgRef.current?.parentElement;
    if (!host) return;
    const onMenu = (e: MouseEvent) => {
      const r = svgRef.current!.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      // The one on top (added last) wins where marks overlap.
      const hit = useApp.getState().annots.filter((a) => a.page === pageNumber && a.kind === "markup").reverse().find((a) =>
        a.kind === "markup" && a.rects.some((rc) => { const b = toBox(viewport, rc); return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h; }));
      if (!hit || hit.kind !== "markup") return; // anywhere else the normal menu stays
      e.preventDefault();
      hideTip();
      setCtx({ x: e.clientX, y: e.clientY, id: hit.id, style: hit.style });
    };
    host.addEventListener("contextmenu", onMenu);
    return () => host.removeEventListener("contextmenu", onMenu);
  }, [pageNumber, viewport]);

  // ------------------------------------------------------------ note tooltip
  const [tip, setTip] = useState<{ x: number; y: number; text: string; cut: boolean } | null>(null);
  const tipTimer = useRef<number | undefined>(undefined);
  const hideTip = () => { window.clearTimeout(tipTimer.current); setTip(null); };
  useEffect(() => () => window.clearTimeout(tipTimer.current), []);
  /** Shows what a note says after a short pause over its icon. Long notes are cut, and double-clicking opens the whole thing. */
  const showTip = (a: Annot) => {
    if (a.kind !== "note") return;
    window.clearTimeout(tipTimer.current);
    tipTimer.current = window.setTimeout(() => {
      const [x, y] = toView(viewport, a.x, a.y);
      const text = a.contents.trim();
      setTip({ x, y, text: text.length > NOTE_TIP_MAX ? text.slice(0, NOTE_TIP_MAX).trimEnd() + "…" : text, cut: text.length > NOTE_TIP_MAX });
    }, 250);
  };

  // ------------------------------------------------------------ select, move, resize, rotate
  const startDrag = (e: React.PointerEvent, a: Annot, mode: DragMode) => {
    if (tool !== "select" || e.button !== 0) return;
    e.stopPropagation();
    const was = useApp.getState().selectedId === a.id;
    select(a.id);
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const p = local(e);
    setDrag({ id: a.id, mode, start: p, cur: p, wasSelected: was });
  };
  const dragMove = (e: React.PointerEvent) => {
    if (drag) setDrag({ ...drag, cur: local(e) });
  };
  const dragEnd = () => {
    if (!drag) return;
    const d = drag;
    setDrag(null);
    const a = annots.find((x) => x.id === d.id);
    if (!a) return;
    if (Math.hypot(d.cur[0] - d.start[0], d.cur[1] - d.start[1]) < 2) {
      // A click on a text box that was already selected edits its text.
      if (d.mode === "move" && d.wasSelected && isText(a)) beginEdit(a);
      return;
    }
    replaceAnnot(a.id, applyDrag(a, d.mode, d.start, d.cur, viewport));
  };

  // ------------------------------------------------------------ rendering
  const pageAnnots = annots.filter((a) => a.page === pageNumber);
  // Redactions and search results are numbered by page of the opened file; marks and links by position in the page list.
  const pageRedactions = redactions.filter((r) => r.page === source);
  const pageMatches = matches.map((m, i) => ({ m, i })).filter(({ m }) => m.page === source);
  const pageLinks = links.filter((l) => l.page === pageNumber);
  const capture = CAPTURE.includes(tool);
  const showing = (a: Annot): Annot => (drag?.id === a.id ? ({ ...applyDrag(a, drag.mode, drag.start, drag.cur, viewport), id: a.id } as Annot) : a);
  const picked = tool === "select" ? pageAnnots.find((a) => a.id === selectedId && editor?.id !== a.id) : undefined;
  const pickedNow = picked ? showing(picked) : undefined;

  return (
    <>
      <svg ref={svgRef} className="overlay" width={viewport.width} height={viewport.height} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={() => setDrag(null)}>
        <defs>
          <pattern id={`hatch-${pageNumber}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="var(--danger-soft)" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--danger)" strokeWidth="1.2" />
          </pattern>
        </defs>

        {pageMatches.map(({ m, i }) =>
          m.rects.map((r, k) => {
            const b = toBox(viewport, r);
            return <rect key={`${i}-${k}`} x={b.x} y={b.y} width={b.w} height={b.h} className={i === active ? "find-hit active" : "find-hit"} />;
          }),
        )}

        {pageLinks.map((l) => {
          const b = toBox(viewport, l.rect);
          return <rect key={l.id} x={b.x} y={b.y} width={b.w} height={b.h} className="toc-link"><title>{`Link to page ${l.target}`}</title></rect>;
        })}

        {pageAnnots.map((a) => {
          if (editor?.id === a.id) return null; // the editor stands in for it
          return (
            <g key={a.id} className={a.id === selectedId ? "annot selected" : "annot"} style={{ pointerEvents: tool === "select" ? "auto" : "none" }}
               onPointerDown={(e) => { hideTip(); startDrag(e, a, "move"); }}
               onDoubleClick={a.kind === "note" ? () => { hideTip(); beginEdit(a); } : undefined}
               onPointerEnter={a.kind === "note" ? () => showTip(a) : undefined}
               onPointerLeave={a.kind === "note" ? hideTip : undefined}>
              <AnnotShape a={showing(a)} vp={viewport} />
            </g>
          );
        })}

        {picked && pickedNow && <SelectionFrame a={pickedNow} vp={viewport} onStart={(e, mode) => startDrag(e, picked, mode)} />}

        {pageRedactions.map((r) => {
          const b = toBox(viewport, r.rect);
          return (
            <g key={r.id} className="redaction" style={{ pointerEvents: "auto" }}>
              <rect x={b.x} y={b.y} width={b.w} height={b.h} fill={`url(#hatch-${pageNumber})`} stroke="var(--danger)" strokeDasharray="4 3" />
              <g className="redaction-x" onClick={() => void confirmDelete("this redaction mark", { verb: "Remove", detail: "You can draw it again." }).then((ok) => ok && removeRedaction(r.id))} role="button" aria-label="Remove this redaction mark">
                <rect x={b.x + b.w - 14} y={b.y - 14} width="14" height="14" fill="var(--danger)" />
                <path d={`M${b.x + b.w - 11} ${b.y - 11}l8 8M${b.x + b.w - 3} ${b.y - 11}l-8 8`} stroke="#fff" strokeWidth="1.5" />
              </g>
            </g>
          );
        })}

        {draft && <DraftShape d={draft} color={color} width={strokeWidth * scale} />}

        {capture && (
          <rect className={`capture tool-${tool}`} width={viewport.width} height={viewport.height} fill="transparent" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDraft(null)} />
        )}
      </svg>

      {pickedNow && !drag && !editor && (
        <ActionBar a={pickedNow} vp={viewport} onEdit={() => beginEdit(pickedNow)}
          onTurn={(deg) => { const n = turnBy(pickedNow, deg, viewport); if (n) replaceAnnot(pickedNow.id, n); }}
          onFlip={() => { const n = flipLine(pickedNow); if (n) replaceAnnot(pickedNow.id, n); }}
          onDelete={() => { const id = pickedNow.id; void confirmDelete(annotLabel(pickedNow), { undoable: true }).then((ok) => { if (ok) removeAnnot(id); }); }} />
      )}

      {ctx && createPortal(
        <MarkupMenu x={ctx.x} y={ctx.y} label={ctx.style === "highlight" ? "Remove highlight" : ctx.style === "underline" ? "Remove underline" : "Remove strikethrough"}
          onClose={() => setCtx(null)} onRemove={() => { removeAnnot(ctx.id); setCtx(null); }} />,
        document.body,
      )}

      {tip && !drag && !editor && (
        <div className="note-tip" role="tooltip" style={{ left: Math.max(4, Math.min(tip.x + 26, viewport.width - 270)), top: Math.max(4, Math.min(tip.y, viewport.height - 40)) }}>
          {tip.text || <em>Empty note</em>}
          {tip.cut && <span className="note-tip-more">Double-click to read all of it</span>}
        </div>
      )}

      {editor && (
        <textarea
          ref={taRef}
          className={`inline-editor${editor.kind === "text" ? " text" : ""}`}
          autoFocus
          defaultValue={editor.value}
          placeholder={editor.kind === "note" ? "Write a note" : "Type text"}
          style={{ left: editor.x, top: editor.y, width: editor.w, height: editor.h, ...(editor.kind === "text" ? { color: css(editor.color), fontSize: editor.fontSize * scale, lineHeight: 1.2, padding: `0 ${2 * scale}px` } : {}) }}
          onPointerDown={(e) => e.stopPropagation()}
          onBlur={() => commit()}
          onKeyDown={(e) => {
            if (e.key === "Escape") commit(true);
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) (e.target as HTMLTextAreaElement).blur();
          }}
        />
      )}
    </>
  );
}

/** The small menu that opens on right-click over a highlight (or underline, strikethrough). Undo brings it back. */
function MarkupMenu({ x, y, label, onClose, onRemove }: { x: number; y: number; label: string; onClose: () => void; onRemove: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos({ left: Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 4)), top: Math.max(4, Math.min(y, window.innerHeight - el.offsetHeight - 4)) });
    el.querySelector("button")?.focus();
    const down = (e: PointerEvent) => { if (!el.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } };
    const away = () => onClose();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", away);
    window.addEventListener("resize", away);
    window.addEventListener("wheel", away, { passive: true });
    window.addEventListener("contextmenu", away, true);
    return () => {
      window.removeEventListener("pointerdown", down, true); window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", away); window.removeEventListener("resize", away);
      window.removeEventListener("wheel", away); window.removeEventListener("contextmenu", away, true);
    };
  }, [x, y, onClose]);
  return (
    <div ref={ref} className="ctx-menu" role="menu" style={pos} onContextMenu={(e) => e.preventDefault()}>
      <button role="menuitem" className="danger" onClick={onRemove}>{label}</button>
    </div>
  );
}

function DraftShape({ d, color, width }: { d: Draft; color: [number, number, number]; width: number }) {
  const stroke = css(color);
  const { a, b } = d;
  switch (d.tool) {
    case "note":
      return null;
    case "draw":
      return <polyline points={d.pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;
    case "rect":
    case "redact":
    case "text":
      return <rect x={Math.min(a[0], b[0])} y={Math.min(a[1], b[1])} width={Math.abs(b[0] - a[0])} height={Math.abs(b[1] - a[1])} fill={d.tool === "redact" ? "var(--danger-soft)" : "none"} stroke={d.tool === "redact" ? "var(--danger)" : stroke} strokeWidth={d.tool === "text" ? 1 : width} strokeDasharray={d.tool === "rect" ? undefined : "4 3"} />;
    case "ellipse":
      return <ellipse cx={(a[0] + b[0]) / 2} cy={(a[1] + b[1]) / 2} rx={Math.abs(b[0] - a[0]) / 2} ry={Math.abs(b[1] - a[1]) / 2} fill="none" stroke={stroke} strokeWidth={width} />;
    default:
      return <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={stroke} strokeWidth={width} strokeLinecap="round" />;
  }
}

function AnnotShape({ a, vp }: { a: Annot; vp: PageViewport }) {
  const s = vp.scale;
  switch (a.kind) {
    case "markup":
      return (
        <>
          {a.rects.map((r, i) => {
            const b = toBox(vp, r);
            const stroke = css(a.color);
            if (a.style === "highlight") return <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} fill={stroke} style={{ mixBlendMode: "multiply" }} opacity={a.opacity ?? 0.4} />;
            const y = a.style === "underline" ? b.y + b.h : b.y + b.h / 2;
            return <line key={i} x1={b.x} x2={b.x + b.w} y1={y} y2={y} stroke={stroke} strokeWidth={1.5} />;
          })}
        </>
      );
    case "note": {
      const [x, y] = toView(vp, a.x, a.y);
      return (
        <g>
          <rect x={x} y={y} width={20} height={20} fill={css(a.color)} stroke="#14161a" strokeWidth="0.8" />
          <path d={`M${x + 4} ${y + 6}h12M${x + 4} ${y + 10}h12M${x + 4} ${y + 14}h8`} stroke="#14161a" strokeWidth="0.9" />
        </g>
      );
    }
    case "ink": {
      const pts = a.strokes.map((st) => st.map(([x, y]) => toView(vp, x, y).join(",")).join(" "));
      return (
        <>
          {pts.map((p, i) => <polyline key={i} points={p} fill="none" stroke={css(a.color)} strokeWidth={a.width * s} strokeLinecap="round" strokeLinejoin="round" />)}
          {pts.map((p, i) => <polyline key={`h${i}`} points={p} fill="none" stroke="transparent" strokeWidth={Math.max(10, a.width * s)} strokeLinecap="round" strokeLinejoin="round" pointerEvents="stroke" />)}
        </>
      );
    }
    case "shape": {
      const b = toBox(vp, a.rect);
      const sw = a.width * s;
      // Drawn inside its box, like the saved file, so the stroke does not spill outside the frame.
      const x = b.x + sw / 2, y = b.y + sw / 2, w = Math.max(1, b.w - sw), h = Math.max(1, b.h - sw);
      const fill = a.fill ? css(a.fill) : "none";
      const el = (stroke: string, width: number, f: string, extra: object = {}) => a.shape === "rect"
        ? <rect x={x} y={y} width={w} height={h} fill={f} stroke={stroke} strokeWidth={width} {...extra} />
        : <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} fill={f} stroke={stroke} strokeWidth={width} {...extra} />;
      const rot = a.rotation ?? 0;
      return (
        <g transform={rot ? `rotate(${rot} ${b.x + b.w / 2} ${b.y + b.h / 2})` : undefined}>
          {el(css(a.color), sw, fill)}
          {/* A wider invisible outline, so a thin line is easy to pick up. */}
          {el("transparent", Math.max(10, sw), "none", { pointerEvents: "stroke" })}
        </g>
      );
    }
    case "line": {
      const [x1, y1] = toView(vp, a.from[0], a.from[1]);
      const [x2, y2] = toView(vp, a.to[0], a.to[1]);
      const head = Math.max(7, a.width * 4) * s;
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const stroke = css(a.color);
      return (
        <>
          <g stroke={stroke} strokeWidth={a.width * s} strokeLinecap="round" fill="none">
            <line x1={x1} y1={y1} x2={x2} y2={y2} />
            {a.arrow && [0.45, -0.45].map((d) => <line key={d} x1={x2} y1={y2} x2={x2 - head * Math.cos(ang + d)} y2={y2 - head * Math.sin(ang + d)} />)}
          </g>
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={Math.max(10, a.width * s)} pointerEvents="stroke" />
        </>
      );
    }
    case "freeText": {
      const b = toBox(vp, a.rect);
      const lines = wrapText(a.text, Math.max(1, Math.floor((a.rect[2] - a.rect[0] - 4) / (a.fontSize * 0.5))));
      return (
        <>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} fill="transparent" />
          <text x={b.x + 2 * s} y={b.y} fill={css(a.color)} fontSize={a.fontSize * s} fontFamily="Helvetica, Arial, sans-serif" pointerEvents="none">
            {lines.map((l, i) => <tspan key={i} x={b.x + 2 * s} dy={i === 0 ? a.fontSize * s : a.fontSize * 1.2 * s}>{l}</tspan>)}
          </text>
        </>
      );
    }
    case "image": {
      const b = toBox(vp, a.rect);
      return <image href={a.data} x={b.x} y={b.y} width={b.w} height={b.h} preserveAspectRatio="none" />;
    }
  }
}

const CURSOR: Record<HandleId, string> = { n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", ne: "nesw-resize", sw: "nesw-resize", nw: "nwse-resize", se: "nwse-resize" };
const HANDLE = 8;

function SelectionFrame({ a, vp, onStart }: { a: Annot; vp: PageViewport; onStart: (e: React.PointerEvent, mode: DragMode) => void }) {
  const fr = frameOf(a, vp);
  if (!fr) return null;
  const { box, rot } = fr;
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;

  if (a.kind === "line") {
    const [x1, y1] = toView(vp, a.from[0], a.from[1]);
    const [x2, y2] = toView(vp, a.to[0], a.to[1]);
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2 - ROTATE_GAP;
    return (
      <g className="sel-frame">
        <line className="stem" x1={(x1 + x2) / 2} y1={(y1 + y2) / 2} x2={mx} y2={my} />
        <circle className="handle" cx={x1} cy={y1} r={5} style={{ cursor: "crosshair" }} onPointerDown={(e) => onStart(e, "from")}><title>Move this end</title></circle>
        <circle className="handle" cx={x2} cy={y2} r={5} style={{ cursor: "crosshair" }} onPointerDown={(e) => onStart(e, "to")}><title>Move this end</title></circle>
        <circle className="handle rotate" cx={mx} cy={my} r={5} style={{ cursor: "grab" }} onPointerDown={(e) => onStart(e, "rotate")}><title>Rotate</title></circle>
      </g>
    );
  }

  const pad = 3;
  const handles: HandleId[] = !isBox(a) ? [] : a.kind === "image" ? ["nw", "ne", "se", "sw"] : HANDLES;
  return (
    <g className="sel-frame" transform={rot ? `rotate(${rot} ${cx} ${cy})` : undefined}>
      <rect className="frame" x={box.x - pad} y={box.y - pad} width={box.w + pad * 2} height={box.h + pad * 2} />
      {handles.map((h) => {
        const [sx, sy] = HANDLE_DIR[h];
        return <rect key={h} className="handle" x={cx + sx * (box.w / 2 + pad) - HANDLE / 2} y={cy + sy * (box.h / 2 + pad) - HANDLE / 2} width={HANDLE} height={HANDLE} style={{ cursor: CURSOR[h] }} onPointerDown={(e) => onStart(e, `resize:${h}`)} />;
      })}
      {canRotate(a) && (
        <>
          <line className="stem" x1={cx} y1={box.y - pad} x2={cx} y2={box.y - pad - ROTATE_GAP} />
          <circle className="handle rotate" cx={cx} cy={box.y - pad - ROTATE_GAP} r={5} style={{ cursor: "grab" }} onPointerDown={(e) => onStart(e, "rotate")}><title>Rotate</title></circle>
        </>
      )}
    </g>
  );
}

/** Small buttons under the selected annotation. */
function ActionBar({ a, vp, onEdit, onTurn, onFlip, onDelete }: {
  a: Annot; vp: PageViewport; onEdit: () => void; onTurn: (deg: number) => void; onFlip: () => void; onDelete: () => void;
}) {
  const fr = frameOf(a, vp);
  if (!fr) return null;
  const b = fr.bounds;
  const below = b.y + b.h + 12;
  const top = below + 30 > vp.height ? Math.max(4, b.y - 40) : below;
  const left = Math.max(4, Math.min(b.x, vp.width - 150));
  return (
    <div className="annot-bar" role="toolbar" aria-label="Selected item" style={{ left, top }} onPointerDown={(e) => e.stopPropagation()}>
      {(isText(a) || a.kind === "note") && <button title={a.kind === "note" ? "Edit note (or double-click it)" : "Edit text"} onClick={onEdit}>Edit</button>}
      {a.kind === "line" && <button title={a.arrow ? "Flip the arrow's direction" : "Swap the line's ends"} aria-label="Flip direction" onClick={onFlip}>⇄ Flip</button>}
      {canRotate(a) && <button title="Rotate 90° counter-clockwise" aria-label="Rotate left" onClick={() => onTurn(-90)}>↺ 90°</button>}
      {canRotate(a) && <button title="Rotate 90° clockwise" aria-label="Rotate right" onClick={() => onTurn(90)}>↻ 90°</button>}
      <button title="Delete (Del)" className="danger" onClick={onDelete}>Delete</button>
    </div>
  );
}
