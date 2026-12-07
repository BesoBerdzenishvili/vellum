import { useEffect, useRef, useState } from "react";
import { buildQuery, findInDoc } from "../lib/search";
import { pagesEdited } from "../lib/pages";
import { renderToJpeg, type PDFDocumentProxy } from "../lib/pdf";
import { useApp, type LeftTab } from "../store/app";
import { useFind } from "../store/find";
import { confirmDelete } from "../lib/guard";
import { Icon } from "./Icon";
import { OutlinePanel } from "./OutlinePanel";
import { useBook, type TocItem } from "../store/book";

/** The contents of an ebook: read-only, and it follows the chapter you are in. */
function BookContents() {
  const toc = useBook((s) => s.toc);
  const current = useBook((s) => s.current);
  const go = useBook((s) => s.go);
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => { ref.current?.querySelector(".o-row.sel")?.scrollIntoView({ block: "nearest" }); }, [current]);
  const rows: { item: TocItem; depth: number }[] = [];
  const walk = (items: TocItem[], depth: number) => items.forEach((it) => { rows.push({ item: it, depth }); if (it.subitems) walk(it.subitems, depth + 1); });
  walk(toc, 0);
  if (!rows.length) return <div className="pad"><p className="muted">This book has no table of contents.</p><p className="muted small">Use the arrows, the slider or the keyboard to move through it.</p></div>;
  return (
    <ul ref={ref} className="outline" role="tree" aria-label="Contents">
      {rows.map(({ item, depth }, i) => (
        <li key={`${item.href}-${i}`} role="treeitem" aria-selected={current === item.href} aria-level={depth + 1}>
          <div className={`o-row nodrag${current === item.href ? " sel" : ""}`} style={{ paddingLeft: 6 + depth * 14 }}>
            <button className="o-title" onClick={() => go?.(item.href)}>{item.label.trim() || <em>Untitled</em>}</button>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function LeftRail() {
  const isBook = useApp((s) => !!s.book);
  if (isBook) {
    return (
      <aside className="rail" aria-label="Contents">
        <div className="tabs" role="tablist"><button role="tab" aria-selected="true" className="on">Contents</button></div>
        <div className="rail-body"><BookContents /></div>
      </aside>
    );
  }
  return <PdfRail />;
}

function PdfRail() {
  const tab = useApp((s) => s.leftTab);
  const setTab = useApp((s) => s.setLeftTab);
  const tabs: { id: LeftTab; label: string }[] = [{ id: "pages", label: "Pages" }, { id: "outline", label: "Outline" }, { id: "find", label: "Find" }];
  return (
    <aside className="rail" aria-label="Pages and search">
      <div className="tabs" role="tablist">
        {tabs.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
      <div className="rail-body">
        {tab === "pages" && <Pages />}
        {tab === "outline" && <OutlinePanel />}
        {tab === "find" && <Find />}
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------ pages + organizer

const thumbCache = new Map<string, string>();

function Thumb({ doc, n, rotate, docKey }: { doc: PDFDocumentProxy; n: number; rotate: number; docKey: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | undefined>(thumbCache.get(`${docKey}:${n}`));
  // A thumbnail slot can be reused for another document or page (same list position, different file): show that one's picture, not the old one.
  useEffect(() => { setSrc(thumbCache.get(`${docKey}:${n}`)); }, [docKey, n]);
  useEffect(() => {
    if (src || !ref.current) return;
    const io = new IntersectionObserver(async ([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      try {
        const page = await doc.getPage(n);
        const url = await renderToJpeg(page, 160 / page.getViewport({ scale: 1, rotation: 0 }).width, 0.7);
        thumbCache.set(`${docKey}:${n}`, url);
        setSrc(url);
        page.cleanup();
      } catch { /* destroyed while rendering */ }
    }, { rootMargin: "300px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [doc, n, src, docKey]);
  // Turned a quarter, the image's height becomes the visible width, so shrink it to the width of the box.
  const [ratio, setRatio] = useState(1);
  const sideways = rotate % 180 !== 0;
  return (
    <div ref={ref} className="thumb-img">
      {src
        ? <img src={src} alt="" draggable={false} onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
            style={{ transform: `rotate(${rotate}deg)`, ...(sideways ? { width: `${Math.min(100, ratio * 100)}%` } : {}) }} />
        : <span className="thumb-wait" />}
    </div>
  );
}

function Pages() {
  const doc = useApp((s) => s.doc);
  const pages = useApp((s) => s.pages);
  const current = useApp((s) => s.currentPage);
  const gotoPage = useApp((s) => s.gotoPage);
  const { rotatePage, movePage, duplicatePage, deletePage, resetPages } = useApp.getState();
  const [sel, setSel] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const dragFrom = useRef<number | null>(null);

  // The selection follows the page list: after undo it may point past the end.
  useEffect(() => { setSel((v) => (v !== null && v >= pages.length ? null : v)); }, [pages.length]);
  useEffect(() => { setSel(null); }, [doc?.key]);
  if (!doc) return null;

  const changed = pagesEdited(pages, doc.numPages);
  const go = (i: number) => { setSel(i); gotoPage(i + 1); };
  const move = (d: -1 | 1) => { if (sel === null) return; const j = sel + d; if (j < 0 || j >= pages.length) return; movePage(sel, j); setSel(j); gotoPage(j + 1); };

  return (
    <>
      <div className="org-bar">
        <button className="icon-btn" title="Rotate selected page" disabled={sel === null} onClick={() => sel !== null && rotatePage(sel)}><Icon name="rotate" size={16} /></button>
        <button className="icon-btn" title="Move earlier" disabled={sel === null || sel === 0} onClick={() => move(-1)}><Icon name="prev" size={16} /></button>
        <button className="icon-btn" title="Move later" disabled={sel === null || sel === pages.length - 1} onClick={() => move(1)}><Icon name="next" size={16} /></button>
        <button className="icon-btn" title="Copy selected page" disabled={sel === null} onClick={() => { if (sel === null) return; duplicatePage(sel); setSel(sel + 1); gotoPage(sel + 2); }}><Icon name="file" size={16} /></button>
        <button className="icon-btn" title="Delete selected page" disabled={sel === null || pages.length < 2} onClick={() => {
          if (sel === null) return;
          const at = sel;
          const marks = useApp.getState().annots.filter((a) => a.page === at + 1).length;
          void confirmDelete(`page ${at + 1}`, { detail: marks ? `The ${marks} mark${marks === 1 ? "" : "s"} on it go with it.` : undefined, undoable: true }).then((ok) => { if (ok) { deletePage(at); setSel(null); } });
        }}><Icon name="trash" size={16} /></button>
      </div>
      {changed && (
        <div className="org-apply">
          <span>{pages.length} pages, changed. Save or Save as writes them into the PDF.</span>
          <button className="btn-text" onClick={() => { resetPages(); setSel(null); }}>Reset</button>
        </div>
      )}
      <ol className="thumbs">
        {pages.map((o, i) => (
          <li key={`${doc.key}-${o.id}`}
            draggable
            onDragStart={(e) => { dragFrom.current = i; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(i + 1)); }}
            onDragEnd={() => { dragFrom.current = null; setOver(null); }}
            onDragOver={(e) => { if (dragFrom.current !== null) { e.preventDefault(); setOver(i); } }}
            onDrop={(e) => { e.preventDefault(); const from = dragFrom.current; dragFrom.current = null; setOver(null); if (from !== null && from !== i) { movePage(from, i); setSel(i); gotoPage(i + 1); } }}
            className={over === i ? "drop" : undefined}>
            <button className={`thumb${sel === i ? " sel" : ""}${current === i + 1 ? " cur" : ""}`} onClick={() => go(i)} aria-label={`Page ${i + 1}`}>
              <Thumb doc={doc.proxy} n={o.source} rotate={o.rotate} docKey={doc.key} />
              <span className="thumb-n">{changed && o.source !== i + 1 ? `${i + 1} · was ${o.source}` : i + 1}</span>
            </button>
          </li>
        ))}
      </ol>
    </>
  );
}

// ------------------------------------------------------------------ find

function Find() {
  const doc = useApp((s) => s.doc);
  const gotoPage = useApp((s) => s.gotoSource);
  const { query, regex, caseSensitive, matches, active, busy, error, progress, stopped } = useFind();
  const set = useFind((s) => s.set);
  const input = useRef<HTMLInputElement>(null);
  const run = useRef<{ cancelled: boolean; stopped: boolean }>({ cancelled: false, stopped: false });

  useEffect(() => { input.current?.focus(); }, []);
  if (!doc) return null;

  /** Stop a search that is taking too long. What was found so far stays. */
  const stop = () => {
    run.current.stopped = true;
    run.current.cancelled = true;
  };
  const search = async () => {
    run.current.cancelled = true; // a new search replaces one still running
    if (!query.trim()) { useFind.getState().reset(); return; }
    const token = { cancelled: false, stopped: false };
    run.current = token;
    set({ busy: true, error: null, matches: [], active: 0, progress: 0, stopped: false });
    try {
      const finder = buildQuery(query, { regex, caseSensitive });
      const found = await findInDoc(doc.proxy, [finder], { limit: 1000, signal: token, onProgress: (p) => { if (!token.cancelled) set({ progress: p }); } });
      if (token.cancelled && !token.stopped) return; // replaced by a newer search
      set({ matches: found, busy: false, active: 0, stopped: token.stopped });
      if (found[0]) gotoPage(found[0].page);
    } catch (e) {
      if (run.current === token) set({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  };
  const step = (d: 1 | -1) => {
    if (!matches.length) return;
    const i = (active + d + matches.length) % matches.length;
    set({ active: i });
    gotoPage(matches[i].page);
  };

  return (
    <div className="find">
      <div className="find-input">
        <input ref={input} value={query} placeholder="Find in document" aria-label="Find in document"
          onChange={(e) => set({ query: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Escape" && busy) { e.stopPropagation(); stop(); }
            if (e.key === "Enter") { if (busy) return; if (e.shiftKey) step(-1); else if (matches.length) step(1); else void search(); }
          }} />
        {busy
          ? <button className="btn sm" onClick={stop} title="Stop searching (Esc). Matches found so far are kept">Stop</button>
          : <button className="btn sm" onClick={() => void search()}>Find</button>}
      </div>
      <div className="find-opts">
        <label><input type="checkbox" checked={regex} onChange={(e) => set({ regex: e.target.checked })} /> Regular expression</label>
        <label><input type="checkbox" checked={caseSensitive} onChange={(e) => set({ caseSensitive: e.target.checked })} /> Match case</label>
      </div>
      {error && <p className="err">{error}</p>}
      {busy && <p className="muted" role="status">Searching page {Math.min(doc.numPages, progress + 1)} of {doc.numPages}…</p>}
      {!busy && stopped && <p className="muted" role="status">Stopped at page {progress} of {doc.numPages}. {matches.length ? `Showing the ${matches.length} match${matches.length === 1 ? "" : "es"} found so far.` : "No matches found so far."}</p>}
      {!busy && !stopped && query && matches.length === 0 && !error && <p className="muted">No matches.</p>}
      {matches.length > 0 && (
        <>
          <div className="find-count"><span className="num">{active + 1} / {matches.length}</span>
            <button className="icon-btn" title="Previous (Shift+Enter)" onClick={() => step(-1)}><Icon name="prev" size={14} /></button>
            <button className="icon-btn" title="Next (Enter)" onClick={() => step(1)}><Icon name="next" size={14} /></button>
          </div>
          <ul className="hits">
            {matches.slice(0, 300).map((m, i) => (
              <li key={i}><button className={i === active ? "on" : ""} onClick={() => { set({ active: i }); gotoPage(m.page); }}><span className="num">p. {m.page}</span> {m.snippet}</button></li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
