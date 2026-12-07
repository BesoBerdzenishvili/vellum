import { useCallback, useEffect, useRef, useState } from "react";
import { getBookFlow, getPosition, saveBookFlow, savePosition, type BookFlow } from "../../lib/recents";
import { useApp } from "../../store/app";
import { NO_BOOK, useBook, type TocItem } from "../../store/book";
import { Icon } from "../Icon";

/** The parts of foliate-js's `<foliate-view>` that Vellum uses. */
interface FoliateView extends HTMLElement {
  open(file: File): Promise<void>;
  init(o: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
  close(): void;
  goTo(target: string | number): Promise<void>;
  goToFraction(f: number): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  book: {
    toc?: TocItem[];
    metadata?: { title?: string | Record<string, string> };
    sections?: { linear?: string; createDocument?(): Promise<Document> }[];
  };
  renderer: HTMLElement & {
    setStyles?(css: string): void;
    goTo?(target: { index: number; anchor?: (doc: Document) => Range | Element | number | null }): Promise<void>;
  };
}

interface Relocate { index?: number; range?: Range; fraction?: number; cfi?: string; tocItem?: { href?: string }; location?: { current: number; total: number } }

const SIZE_KEY = "vellum.bookTextPct";
const readPct = () => { try { return Math.min(220, Math.max(70, Number(localStorage.getItem(SIZE_KEY)) || 100)); } catch { return 100; } };

const BLOCK = /^(address|article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tr|ul)$/i;

/** The readable text of a section, one block per line. Scripts, styles and hidden parts are left out. */
function plainText(doc: Document): string {
  let out = "";
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) { out += n.nodeValue ?? ""; return; }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const el = n as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "head" || tag === "title" || tag === "rt" || el.getAttribute("aria-hidden") === "true" || el.hasAttribute("hidden")) return;
    const block = BLOCK.test(tag);
    if (block) out += "\n";
    el.childNodes.forEach(walk);
    if (block) out += "\n";
  };
  if (doc.body) walk(doc.body);
  return out.replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Find a sentence in the page the reader shows, tolerating different line breaks and spacing. */
function findSentence(doc: Document, sentence: string, from: { at: number }): Range | null {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let norm = "";
  const map: { node: Text; offset: number }[] = [];
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const data = n.data;
    for (let i = 0; i < data.length; i++) {
      const space = /\s/.test(data[i]);
      if (space && (norm === "" || norm.endsWith(" "))) continue;
      norm += space ? " " : data[i];
      map.push({ node: n, offset: i });
    }
  }
  const key = sentence.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!key) return null;
  let at = norm.indexOf(key, Math.max(0, from.at));
  if (at < 0) at = norm.indexOf(key);
  if (at < 0) return null;
  from.at = at + key.length;
  const a = map[at];
  const b = map[at + key.length - 1];
  const r = doc.createRange();
  r.setStart(a.node, a.offset);
  r.setEnd(b.node, b.offset + 1);
  return r;
}

/** Reads an ebook (EPUB, MOBI, AZW3, FB2, comics) with foliate-js. The book keeps its own layout; Vellum sets colours and text size to match the app. */
export function EbookViewer() {
  const book = useApp((s) => s.book)!;
  const theme = useApp((s) => s.theme);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<FoliateView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [pct, setPct] = useState(readPct);
  const [flow, setFlow] = useState<BookFlow>(() => getBookFlow(book.path));
  const [fraction, setFraction] = useState(0);
  const [where, setWhere] = useState("");
  const fractionRef = useRef(0);

  /** Colours from the app's tokens, so the book matches light and dark. */
  const styles = useCallback(() => {
    const css = getComputedStyle(document.documentElement);
    const dark = document.documentElement.dataset.theme === "dark";
    const bg = css.getPropertyValue(dark ? "--canvas" : "--paper").trim() || (dark ? "#24272c" : "#fff");
    const ink = css.getPropertyValue("--ink").trim() || (dark ? "#f1f2f4" : "#14161a");
    return `html { color-scheme: ${dark ? "dark" : "light"}; font-size: ${pct}% !important; }
      body { background: ${bg} !important; color: ${ink} !important; }
      a:link, a:visited { color: ${css.getPropertyValue("--accent").trim() || "#3a45ee"} !important; }
      img, svg { max-width: 100%; }`;
  }, [pct]);

  useEffect(() => {
    let dead = false;
    let v: FoliateView | null = null;
    const saved = getPosition(book.path);
    (async () => {
      try {
        await import("foliate-js/view.js");
        if (dead || !host.current) return;
        v = document.createElement("foliate-view") as FoliateView;
        v.className = "book-view";
        host.current.append(v);
        view.current = v;
        await v.open(book.file);
        if (dead) return;
        const startFlow = getBookFlow(book.path);
        saveBookFlow(book.path, startFlow); // from now on this book keeps its own layout, whatever other books are set to
        v.renderer.setAttribute("flow", startFlow);
        v.renderer.setAttribute("max-column-count", "2");
        v.renderer.setStyles?.(styles());
        const sections = v.book.sections ?? [];
        /** Which section each frame on screen shows, so a selection or a position can be tied to its chapter. */
        const frames = new Map<Document, number>();
        const cursor = { index: -1, at: 0 };
        useBook.setState({
          toc: v.book.toc ?? [], current: null, fraction: 0, go: (href) => { void v?.goTo(href); },
          sections: sections.length, section: 0,
          // Listen reads the book's own sections (chapters); parts that are not part of the reading order are skipped.
          text: async (i) => {
            const s = sections[i];
            if (!s || s.linear === "no" || !s.createDocument) return "";
            try { return plainText(await s.createDocument()); } catch { return ""; }
          },
          // Follow the voice: bring the sentence into view, or at least its section.
          reveal: (i, sentence) => {
            if (!v) return;
            if (cursor.index !== i) { cursor.index = i; cursor.at = 0; }
            const fallback = () => { void v?.goTo(i).catch(() => {}); };
            if (!v.renderer.goTo) { fallback(); return; }
            v.renderer.goTo({ index: i, anchor: (doc) => findSentence(doc, sentence, cursor) ?? 0 }).catch(fallback);
          },
        });
        v.addEventListener("relocate", (e) => {
          const d = (e as CustomEvent<Relocate>).detail;
          const f = Number.isFinite(d.fraction) ? (d.fraction as number) : 0;
          fractionRef.current = f;
          setFraction(f);
          setWhere(d.location ? `${d.location.current + 1} of ${d.location.total}` : `${Math.round(f * 100)}%`);
          const sectionPatch = (x: Relocate) => {
            const i = typeof x.index === "number" ? x.index : frames.get(x.range?.startContainer?.ownerDocument as Document);
            return typeof i === "number" ? { section: i } : {};
          };
          useBook.setState({ current: d.tocItem?.href ?? null, fraction: f, ...sectionPatch(d) });
          if (d.cfi) savePosition(book.path, { cfi: d.cfi, fraction: f });
        });
        v.addEventListener("load", (e) => {
          // Keys pressed inside the book's own frame do not reach the window, so they are handled here too.
          const det = (e as CustomEvent<{ doc: Document; index?: number }>).detail;
          const bdoc = det.doc;
          if (typeof det.index === "number") frames.set(bdoc, det.index);
          bdoc.addEventListener("keydown", onKey);
          // Text selected inside the book is what Listen and the assistant work with.
          let t = 0;
          bdoc.addEventListener("selectionchange", () => {
            window.clearTimeout(t);
            t = window.setTimeout(() => {
              const text = bdoc.getSelection()?.toString().trim() ?? "";
              const i = frames.get(bdoc);
              if (text && typeof i === "number") useBook.setState({ section: i }); // reading the selection must start in its own chapter
              useApp.getState().setSelection(text);
            }, 200);
          });
        });
        await v.init({ lastLocation: saved?.cfi, showTextStart: !saved?.cfi });
        if (!dead) setReady(true);
      } catch (e) {
        if (!dead) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === "=" || e.key === "+")) { e.preventDefault(); setPct((p) => Math.min(220, p + 10)); return; }
      if (mod && e.key === "-") { e.preventDefault(); setPct((p) => Math.max(70, p - 10)); return; }
      if (mod || e.altKey) return;
      if (e.key === "ArrowRight" || e.key === "PageDown" || (e.key === " " && !e.shiftKey)) { e.preventDefault(); void view.current?.next(); }
      else if (e.key === "ArrowLeft" || e.key === "PageUp" || (e.key === " " && e.shiftKey)) { e.preventDefault(); void view.current?.prev(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      dead = true;
      window.removeEventListener("keydown", onKey);
      if (v) { try { v.close(); } catch { /* already gone */ } v.remove(); }
      view.current = null;
      useBook.setState({ ...NO_BOOK });
      useApp.getState().setSelection("");
    };
    // The book is opened once per file; text size and colours are applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.path]);

  useEffect(() => {
    try { localStorage.setItem(SIZE_KEY, String(pct)); } catch { /* ignore */ }
    if (ready) view.current?.renderer.setStyles?.(styles());
  }, [pct, theme, ready, styles]);

  const setFlowMode = (f: BookFlow) => {
    setFlow(f);
    saveBookFlow(book.path, f);
    view.current?.renderer.setAttribute("flow", f);
  };

  return (
    <div className="ebook">
      <div className="ebook-bar">
        <button className="icon-btn" title="Previous page (←)" disabled={!ready} onClick={() => void view.current?.prev()}><Icon name="prev" size={16} /></button>
        <button className="icon-btn" title="Next page (→)" disabled={!ready} onClick={() => void view.current?.next()}><Icon name="next" size={16} /></button>
        <input
          className="ebook-slider"
          type="range" min={0} max={1000} step={1}
          aria-label="Position in the book"
          disabled={!ready}
          value={Math.round(fraction * 1000)}
          onChange={(e) => setFraction(Number(e.target.value) / 1000)}
          onPointerUp={() => void view.current?.goToFraction(fraction)}
          onKeyUp={() => void view.current?.goToFraction(fraction)}
        />
        <span className="num muted ebook-where">{where || `${Math.round(fraction * 100)}%`}</span>
        <div className="tb-spacer" />
        <button className="icon-btn" title="Smaller text (Ctrl+−)" disabled={!ready || pct <= 70} onClick={() => setPct((p) => Math.max(70, p - 10))}><Icon name="zoomOut" size={16} /></button>
        <span className="readout" aria-live="polite">{pct}%</span>
        <button className="icon-btn" title="Larger text (Ctrl++)" disabled={!ready || pct >= 220} onClick={() => setPct((p) => Math.min(220, p + 10))}><Icon name="zoomIn" size={16} /></button>
        <div className="seg" role="group" aria-label="Layout">
          <button className={flow === "paginated" ? "on" : ""} aria-pressed={flow === "paginated"} onClick={() => setFlowMode("paginated")}>Pages</button>
          <button className={flow === "scrolled" ? "on" : ""} aria-pressed={flow === "scrolled"} onClick={() => setFlowMode("scrolled")}>Scroll</button>
        </div>
      </div>
      <div ref={host} className="ebook-host" />
      {!ready && !error && <div className="ebook-msg"><p className="muted">Opening {book.name}…</p></div>}
      {error && (
        <div className="ebook-msg" role="alert">
          <p>Could not open {book.name}.</p>
          <p className="muted small">{error}</p>
          <button className="btn" onClick={() => { const id = useApp.getState().activeTab; if (id) void useApp.getState().closeTab(id); }}>Close</button>
        </div>
      )}
    </div>
  );
}
