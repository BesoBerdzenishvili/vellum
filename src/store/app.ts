import { create } from "zustand";
import { api } from "../lib/api";
import { basename, isEbookPath, setFullscreen } from "../lib/bridge";
import { dropRecent, getPosition, pathKey, pushRecent, recentFiles, savePosition, storedJumpToClick, storeJumpToClick } from "../lib/recents";
import { recolor, resizeText } from "../lib/annot";
import { usePenPalette } from "./palette";
import { destToPage, openPdf, type PDFDocumentProxy } from "../lib/pdf";
import { PdfError, reportPdfError } from "../lib/pdfErrors";
import { failure, loadPage, sourceOf as pdfSourceOf } from "../lib/pdfLoad";
import { fromPdfOutline, outlineSig, type OutlineNode, type TocLink } from "../lib/outline";
import {
  deletePageAt, duplicatePageAt, firstVirtual, followPage, identityPages, movePageTo, pagesEdited, remapItems, rotatePageAt, sourceOf, toOps, type VPage,
} from "../lib/pages";
import type { Annot, AnnotSpec, FormValue, Mode, ModelsListing, Redaction, Rgb, RuntimeStatus, Settings, Tool } from "../lib/types";

/** Everything undo and redo move between: marks, the page list, the outline and the contents links. */
export interface Snap { annots: Annot[]; pages: VPage[]; outline: OutlineNode[]; links: TocLink[] }

export type LeftTab = "pages" | "outline" | "find";
export type RightTab = "ask" | "listen" | "tools" | "models";
export type FitMode = "width" | "page" | "custom";

export interface DocState {
  /** The file on disk. Save As changes it. */
  path: string;
  name: string;
  key: string;
  proxy: PDFDocumentProxy;
  numPages: number;
  size: number;
  /** A private copy the viewer reads and Save writes from, made at the first Save (see `adoptBase`). */
  base?: string | null;
}

/** An ebook that is open. Its bytes are read once; the reader draws them. */
export interface BookState { path: string; name: string; key: string; size: number; file: File }

/** One open document in the tab strip. */
export interface TabInfo { id: string; kind: "pdf" | "book"; path: string; name: string; /** The document's cache id (audio and search index are stored under it). */ key?: string }

/** What was on disk and in the list of changes at the last save (or when the file opened). Anything different is unsaved. */
export interface SavedMarks { annots: Annot[]; pages: VPage[]; links: TocLink[]; forms: string; outline: string }

/** Names the assistant can use when it asks for a colour. */
const NAMED_COLORS: Record<string, Rgb> = {
  yellow: [1, 0.86, 0.2], green: [0.45, 0.85, 0.45], blue: [0.4, 0.7, 1], pink: [1, 0.55, 0.75],
  orange: [1, 0.62, 0.2], ink: [0.08, 0.09, 0.11], red: [0.85, 0.17, 0.15],
};

export function colorByName(n?: string): Rgb {
  return NAMED_COLORS[n ?? ""] ?? NAMED_COLORS.yellow;
}

export type PointerTool = "select" | "hand";
function storedPointer(): PointerTool {
  try { return localStorage.getItem("vellum.pointerTool") === "hand" ? "hand" : "select"; } catch { return "select"; }
}

interface Toast {
  id: number;
  text: string;
  kind: "info" | "error" | "ok";
  /** A file the toast can open. */
  openPath?: string;
}

interface AppStore {
  doc: DocState | null;
  /** An ebook, when the active tab is one. `doc` is null then. */
  book: BookState | null;
  tabs: TabInfo[];
  activeTab: string | null;
  recent: string[];
  /** Page slider: a click jumps to that spot. Off by default: a click moves one page toward it. */
  jumpToClick: boolean;
  setJumpToClick: (v: boolean) => void;
  saved: SavedMarks;
  loading: boolean;
  /** Why the last open failed, with the file to try again. Only set while no document is open. */
  openError: { path: string; message: string } | null;
  /** Part of the open file could not be read. The viewer offers Try again. */
  docIssue: string | null;
  retryDocIssue: () => Promise<void>;
  /** Page sizes at scale 1 with rotation applied: [width, height]. */
  pageSizes: [number, number][];
  scale: number;
  fit: FitMode;
  currentPage: number;
  /** Asks the viewer to scroll: to a page, or to an exact `top` when coming back to a tab. Each request has its own nonce and is handled once. `restore` keeps the spot while page sizes are still arriving. */
  goto: { page: number; nonce: number; top?: number; restore?: boolean } | null;

  tool: Tool;
  /** The tool the first toolbar button stands for: select and move, or the hand. Remembered between sessions. */
  pointerTool: PointerTool;
  color: Rgb;
  strokeWidth: number;
  /** Font size in points for new text boxes. */
  fontSize: number;
  annots: Annot[];
  /** The pages the reader shows, in order. Edited here; Save writes them into the PDF. */
  pages: VPage[];
  /** Bookmarks. Entries point at pages of the opened file. */
  outline: OutlineNode[];
  /** `outlineSig` of the outline as opened, to know when it changed. */
  outlineBase: string;
  /** Clickable areas on a printed contents page. */
  links: TocLink[];
  past: Snap[];
  future: Snap[];
  selectedId: string | null;
  redactions: Redaction[];
  formValues: Record<string, string | boolean>;
  selection: string;
  signature: string | null;

  theme: "light" | "dark";
  invertPages: boolean;
  showLeft: boolean;
  showRight: boolean;
  leftTab: LeftTab;
  rightTab: RightTab;

  mode: Mode;
  settings: Settings | null;
  models: ModelsListing | null;
  runtime: RuntimeStatus | null;
  version: string;
  /** The window fills the screen. */
  fullscreen: boolean;
  toggleFullscreen: (on?: boolean) => Promise<void>;

  toasts: Toast[];

  // actions
  /** Opens a file in a new tab (or shows its tab if it is already open). Other open documents stay as they are. */
  open: (path: string, opts?: { force?: boolean }) => Promise<void>;
  /** Close the active tab without asking. Callers that may lose work use `closeTab`. */
  close: () => void;
  /** Close a tab. Asks first when it has unsaved changes. Returns false if you cancelled. */
  closeTab: (id: string) => Promise<boolean>;
  switchTab: (id: string) => void;
  /** Make the viewer read the session copy of the file, so Save can replace the file on disk. */
  adoptBase: () => Promise<string>;
  /** After Save or Save As: what is on disk now is what you see. */
  markSaved: (path?: string) => void;
  setBook: (patch: Partial<BookState>) => void;
  setScale: (s: number, fit?: FitMode) => void;
  setPage: (p: number) => void;
  /** Go to a position in the page list. */
  gotoPage: (p: number, opts?: { restore?: boolean }) => void;
  /** Go to a page of the opened file (the first place it appears in the page list). */
  gotoSource: (p: number) => void;
  /** Edit the page list as one undo step. `copies` maps a new page's id to the page it was copied from. */
  editPages: (next: VPage[], copies?: Record<string, string>) => void;
  rotatePage: (i: number) => void;
  movePage: (from: number, to: number) => void;
  duplicatePage: (i: number) => void;
  deletePage: (i: number) => void;
  resetPages: () => void;
  setOutline: (tree: OutlineNode[]) => void;
  setLinks: (links: TocLink[]) => void;
  setTool: (t: Tool) => void;
  setPointerTool: (t: PointerTool) => void;
  setColor: (c: Rgb) => void;
  setStrokeWidth: (w: number) => void;
  setFontSize: (pt: number) => void;
  /** Swap an annotation for a different spec, keeping its id (one undo step). */
  replaceAnnot: (id: string, spec: AnnotSpec) => void;
  addAnnot: (a: AnnotSpec) => string;
  updateAnnot: (id: string, patch: Partial<Annot>) => void;
  removeAnnot: (id: string) => void;
  clearAnnots: () => void;
  undo: () => void;
  redo: () => void;
  select: (id: string | null) => void;
  addRedactions: (r: Omit<Redaction, "id">[]) => void;
  removeRedaction: (id: string) => void;
  clearRedactions: () => void;
  setForm: (name: string, value: string | boolean) => void;
  setSelection: (t: string) => void;
  setSignature: (dataUrl: string | null) => void;
  setTheme: (t: "light" | "dark") => void;
  setInvert: (v: boolean) => void;
  toggleLeft: () => void;
  toggleRight: () => void;
  setLeftTab: (t: LeftTab) => void;
  setRightTab: (t: RightTab) => void;
  setMode: (m: Mode) => void;
  refreshSettings: () => Promise<void>;
  refreshModels: () => Promise<void>;
  notify: (text: string, kind?: Toast["kind"], openPath?: string) => void;
  dismissToast: (id: number) => void;
}

let uid = 0;
let toastId = 0;
const nextId = () => `a${Date.now().toString(36)}${(uid++).toString(36)}`;

function storedTheme(): "light" | "dark" {
  try {
    const t = localStorage.getItem("vellum.theme");
    if (t === "light" || t === "dark") return t;
  } catch { /* storage unavailable */ }
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function store<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}
function persist(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

const snapOf = (s: { annots: Annot[]; pages: VPage[]; outline: OutlineNode[]; links: TocLink[] }): Snap => ({ annots: s.annots, pages: s.pages, outline: s.outline, links: s.links });
/** The history entries to store before a change: what things were, and nothing to redo. */
const record = (s: { annots: Annot[]; pages: VPage[]; outline: OutlineNode[]; links: TocLink[]; past: Snap[] }) => ({ past: [...s.past, snapOf(s)], future: [] as Snap[] });

/** Contents links follow their pages, and the pages they point at. Links on a deleted page, or to one, are dropped. */
function remapLinks(before: VPage[], after: VPage[], links: TocLink[], copies: Record<string, string>): TocLink[] {
  const moved = remapItems(before, after, links, copies, (l) => ({ ...l, id: nextId() }));
  const out: TocLink[] = [];
  for (const l of moved) {
    // `moved` is numbered by new page, but its target still counts positions in the old list.
    const to = followPage(before, after, l.target);
    if (to !== null) out.push({ ...l, target: to });
  }
  return out;
}

/** Inactive tabs keep their whole state here and get it back, undo history included, when you return. */
interface PdfSnap {
  doc: DocState; pageSizes: [number, number][]; scale: number; fit: FitMode; currentPage: number; top: number;
  annots: Annot[]; pages: VPage[]; outline: OutlineNode[]; outlineBase: string; links: TocLink[]; past: Snap[]; future: Snap[];
  redactions: Redaction[]; formValues: Record<string, string | boolean>; docIssue: string | null; saved: SavedMarks;
}
type Parked = { kind: "pdf"; snap: PdfSnap } | { kind: "book"; book: BookState };
const parked = new Map<string, Parked>();
/** The viewer's scroll offset, kept outside the store: it changes every frame and nothing renders from it. */
export const viewState = { top: 0 };
let tabSeq = 0;
let gotoSeq = 0;
let posTimer = 0;

const formsSig = (f: Record<string, string | boolean>) => JSON.stringify(Object.entries(f).sort(([a], [b]) => (a < b ? -1 : 1)));
/** The same pages in the same order and turn (ids do not matter: Reset hands out the same pages in a new list). */
const samePages = (a: VPage[], b: VPage[]) => a === b || (a.length === b.length && a.every((p, i) => p.source === b[i].source && p.rotate === b[i].rotate));

/** Same marks, compared cheaply: identical lists are equal at once; otherwise only items that are not the same object are compared by content. */
const sameList = <T,>(a: T[], b: T[]) => a === b || (a.length === b.length && a.every((x, i) => x === b[i] || JSON.stringify(x) === JSON.stringify(b[i])));

interface DirtyView { annots: Annot[]; pages: VPage[]; links: TocLink[]; formValues: Record<string, string | boolean>; outline: OutlineNode[]; saved: SavedMarks }
const dirtyOf = (s: DirtyView): boolean =>
  !sameList(s.annots, s.saved.annots) || !samePages(s.pages, s.saved.pages) || !sameList(s.links, s.saved.links) || formsSig(s.formValues) !== s.saved.forms || outlineSig(s.outline) !== s.saved.outline;

/** Unsaved work in the active document, as a selector (the title bar shows a dot for it). */
export const isDirtyState = (s: DirtyView & { doc: unknown }): boolean => !!s.doc && dirtyOf(s);

/** Is this tab holding unsaved work? Works for the active tab and parked ones. */
export function tabDirty(id: string): boolean {
  const st = useApp.getState();
  if (st.activeTab === id) return !!st.doc && dirtyOf(st);
  const p = parked.get(id);
  return p?.kind === "pdf" && dirtyOf(p.snap);
}

/** Remember where you are in the active document, for the next time you open it. */
export function rememberPosition() {
  const s = useApp.getState();
  if (s.doc) savePosition(s.doc.path, { page: s.currentPage });
}

const NONE_ANNOTS: Annot[] = [];
const NONE_PAGES: VPage[] = [];
const NONE_LINKS: TocLink[] = [];
const NO_DOC = {
  doc: null, book: null, docIssue: null, pageSizes: [] as [number, number][], annots: NONE_ANNOTS, pages: NONE_PAGES, outline: [] as OutlineNode[], outlineBase: "[]",
  links: NONE_LINKS, past: [] as Snap[], future: [] as Snap[], redactions: [] as Redaction[], formValues: {} as Record<string, string | boolean>, selection: "", selectedId: null,
  saved: { annots: NONE_ANNOTS, pages: NONE_PAGES, links: NONE_LINKS, forms: "[]", outline: "[]" } as SavedMarks, goto: null,
};

export const useApp = create<AppStore>((set, get) => ({
  doc: null,
  book: null,
  tabs: [],
  activeTab: null,
  recent: recentFiles(),
  jumpToClick: storedJumpToClick(),
  saved: NO_DOC.saved,
  loading: false,
  openError: null,
  docIssue: null,
  pageSizes: [],
  scale: 1,
  fit: "width",
  currentPage: 1,
  goto: null,

  tool: storedPointer(),
  pointerTool: storedPointer(),
  color: usePenPalette.getState().colors[0],
  strokeWidth: 2,
  fontSize: 12,
  annots: [],
  pages: [],
  outline: [],
  outlineBase: "[]",
  links: [],
  past: [],
  future: [],
  selectedId: null,
  redactions: [],
  formValues: {},
  selection: "",
  signature: null,

  theme: storedTheme(),
  invertPages: store("vellum.invert", false),
  showLeft: true,
  showRight: true,
  leftTab: "pages",
  rightTab: "ask",

  mode: store<Mode>("vellum.mode", "hybrid"),
  settings: null,
  models: null,
  runtime: null,
  version: "",
  fullscreen: false,

  toasts: [],

  async open(path) {
    const known = get().tabs.find((t) => pathKey(t.path) === pathKey(path));
    if (known) { get().switchTab(known.id); return; }
    set({ loading: true, openError: null });
    try {
      if (isEbookPath(path)) await openBookFile(path);
      else await openPdfFile(path);
      set({ recent: pushRecent(path) });
    } catch (e) {
      const message = e instanceof PdfError ? e.message : e instanceof Error ? e.message : String(e);
      if (e instanceof PdfError) reportPdfError(e);
      set({ recent: dropRecent(path) });
      if (get().activeTab) get().notify(`Could not open ${basename(path)}: ${message}`, "error");
      else set({ openError: { path, message: `Could not open ${basename(path)}. ${message}` } });
    } finally {
      set({ loading: false });
    }
  },

  async retryDocIssue() {
    const d = get().doc;
    const ok = await pdfSourceOf(d?.proxy)?.retry();
    if (ok) set({ docIssue: null });
  },

  close() {
    const id = get().activeTab;
    if (id) removeTab(id);
  },

  async closeTab(id) {
    if (!get().tabs.some((t) => t.id === id)) return true;
    if (get().activeTab !== id) get().switchTab(id); // so the question is about the document you see
    if (tabDirty(id)) {
      const { guardUnsaved } = await import("../lib/guard");
      if (!(await guardUnsaved("closeDoc"))) return false;
    }
    removeTab(id);
    return true;
  },

  switchTab(id) {
    if (get().activeTab === id || !parked.has(id)) return;
    parkActive();
    activate(id);
  },

  async adoptBase() {
    const d = get().doc;
    if (!d) throw new Error("No document is open.");
    if (d.base) return d.base;
    const base = await api.sessionBase(d.path);
    try {
      const { doc: proxy } = await openPdf(base);
      watchSource(proxy);
      const old = d.proxy;
      set((s) => (s.doc?.key === d.key && s.doc.path === d.path ? { doc: { ...s.doc, proxy, base } } : s));
      void old.loadingTask.destroy();
    } catch (e) {
      api.sessionDrop(base).catch(() => {});
      throw e;
    }
    return base;
  },

  markSaved(path) {
    set((s) => {
      const saved: SavedMarks = { annots: s.annots, pages: s.pages, links: s.links, forms: formsSig(s.formValues), outline: outlineSig(s.outline) };
      if (!s.doc || !path || path === s.doc.path) return { saved };
      const name = basename(path);
      return {
        saved,
        doc: { ...s.doc, path, name },
        tabs: s.tabs.map((t) => (t.id === s.activeTab ? { ...t, path, name } : t)),
        recent: pushRecent(path),
      };
    });
  },

  setBook: (patch) => set((s) => (s.book ? { book: { ...s.book, ...patch } } : s)),
  setJumpToClick(jumpToClick) { storeJumpToClick(jumpToClick); set({ jumpToClick }); },

  async toggleFullscreen(on) {
    const want = on ?? !get().fullscreen;
    try { set({ fullscreen: await setFullscreen(want) }); }
    catch (e) { get().notify(`Could not ${want ? "enter" : "leave"} full screen. ${e instanceof Error ? e.message : String(e)}`, "error"); }
  },
  setScale: (scale, fit = "custom") => set({ scale: Math.min(6, Math.max(0.1, scale)), fit }),
  setPage(currentPage) {
    set({ currentPage });
    window.clearTimeout(posTimer);
    posTimer = window.setTimeout(rememberPosition, 800); // so a crash still reopens near where you were
  },
  gotoPage: (page, opts) => set({ goto: { page, nonce: ++gotoSeq, restore: opts?.restore }, currentPage: page }),
  gotoSource(source) {
    const v = firstVirtual(get().pages, source);
    if (v === null) { get().notify(`Page ${source} is not in this document any more. You deleted it.`, "info"); return; }
    get().gotoPage(v);
  },
  setTool: (tool) => set({ tool, selectedId: null }),
  setPointerTool(pointerTool) {
    try { localStorage.setItem("vellum.pointerTool", pointerTool); } catch { /* ignore */ }
    set({ pointerTool, tool: pointerTool, selectedId: null });
  },
  // Colour, line width and text size also apply to the selected annotation.
  setColor(color) {
    usePenPalette.getState().use(color);
    const c = usePenPalette.getState().colors[0];
    set({ color: c });
    const { selectedId, annots, replaceAnnot } = get();
    const a = selectedId ? annots.find((x) => x.id === selectedId) : undefined;
    const next = a ? recolor(a, c) : null;
    if (a && next) replaceAnnot(a.id, next);
  },
  setStrokeWidth(strokeWidth) {
    set({ strokeWidth });
    const { selectedId, annots, updateAnnot } = get();
    const a = selectedId ? annots.find((x) => x.id === selectedId) : undefined;
    if (a && (a.kind === "shape" || a.kind === "line" || a.kind === "ink")) updateAnnot(a.id, { width: strokeWidth } as Partial<Annot>);
  },
  setFontSize(fontSize) {
    set({ fontSize });
    const { selectedId, annots, replaceAnnot } = get();
    const a = selectedId ? annots.find((x) => x.id === selectedId) : undefined;
    const next = a ? resizeText(a, fontSize) : null;
    if (a && next) replaceAnnot(a.id, next);
  },

  addAnnot(spec) {
    const id = nextId();
    set((s) => ({ annots: [...s.annots, { ...spec, id }], ...record(s) }));
    return id;
  },
  updateAnnot(id, patch) {
    set((s) => ({ annots: s.annots.map((a) => (a.id === id ? ({ ...a, ...patch } as Annot) : a)), ...record(s) }));
  },
  replaceAnnot(id, spec) {
    set((s) => ({ annots: s.annots.map((a) => (a.id === id ? ({ ...spec, id } as Annot) : a)), ...record(s) }));
  },
  removeAnnot(id) {
    set((s) => ({ annots: s.annots.filter((a) => a.id !== id), ...record(s), selectedId: s.selectedId === id ? null : s.selectedId }));
  },
  clearAnnots: () => set((s) => ({ annots: [], ...record(s) })),

  editPages(next, copies = {}) {
    const s = get();
    if (next === s.pages) return;
    const copyAnnot = (a: Annot): Annot => ({ ...a, id: nextId() });
    const annots = remapItems(s.pages, next, s.annots, copies, copyAnnot);
    const links = remapLinks(s.pages, next, s.links, copies);
    set({ pages: next, annots, links, ...record(s), selectedId: null });
    // Keep the reader on the same page if it is still there.
    const cur = followPage(s.pages, next, s.currentPage);
    const at = cur ?? Math.min(s.currentPage, next.length);
    if (at !== s.currentPage) set({ currentPage: at });
  },
  rotatePage(i) { get().editPages(rotatePageAt(get().pages, i)); },
  movePage(from, to) { get().editPages(movePageTo(get().pages, from, to)); },
  duplicatePage(i) { const r = duplicatePageAt(get().pages, i); get().editPages(r.pages, r.copies); },
  deletePage(i) { get().editPages(deletePageAt(get().pages, i)); },
  resetPages() {
    const s = get();
    if (!s.doc || !pagesEdited(s.pages, s.doc.numPages)) return;
    // Back to the opened order. Marks on pages that were deleted cannot come back, so Reset is one undo step like any other.
    const next = identityPages(s.doc.numPages).map((p) => ({ ...p, id: s.pages.find((q) => q.source === p.source)?.id ?? p.id }));
    get().editPages(next);
  },
  setOutline(outline) { set((s) => ({ outline, ...record(s) })); },
  setLinks(links) { set((s) => ({ links, ...record(s) })); },

  undo() {
    const { past, future } = get();
    if (!past.length) return;
    const s = get();
    const back = past[past.length - 1];
    set({ ...back, past: past.slice(0, -1), future: [snapOf(s), ...future], selectedId: null, currentPage: Math.min(s.currentPage, back.pages.length) });
  },
  redo() {
    const { future, past } = get();
    if (!future.length) return;
    const s = get();
    set({ ...future[0], future: future.slice(1), past: [...past, snapOf(s)], currentPage: Math.min(s.currentPage, future[0].pages.length) });
  },
  select: (selectedId) => set({ selectedId }),

  addRedactions: (rs) => set((s) => ({ redactions: [...s.redactions, ...rs.map((r) => ({ ...r, id: nextId() }))] })),
  removeRedaction: (id) => set((s) => ({ redactions: s.redactions.filter((r) => r.id !== id) })),
  clearRedactions: () => set({ redactions: [] }),

  setForm: (name, value) => set((s) => ({ formValues: { ...s.formValues, [name]: value } })),
  setSelection: (selection) => set({ selection }),
  setSignature: (signature) => set({ signature }),

  setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("vellum.theme", theme); } catch { /* ignore */ }
    set({ theme });
  },
  setInvert(v) {
    document.documentElement.dataset.invert = String(v);
    persist("vellum.invert", v);
    set({ invertPages: v });
  },
  toggleLeft: () => set((s) => ({ showLeft: !s.showLeft })),
  toggleRight: () => set((s) => ({ showRight: !s.showRight })),
  setLeftTab: (leftTab) => set({ leftTab, showLeft: true }),
  setRightTab: (rightTab) => set({ rightTab, showRight: true }),
  setMode(mode) {
    persist("vellum.mode", mode);
    set({ mode });
  },

  async refreshSettings() {
    try {
      const [settings, runtime, version] = await Promise.all([api.getSettings(), api.runtimeStatus(), api.version()]);
      set({ settings, runtime, version });
    } catch (e) {
      get().notify(e instanceof Error ? e.message : String(e), "error");
    }
  },
  async refreshModels() {
    try {
      set({ models: await api.listModels() });
    } catch (e) {
      get().notify(e instanceof Error ? e.message : String(e), "error");
    }
  },

  notify(text, kind = "info", openPath) {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, kind, openPath }] }));
    setTimeout(() => get().dismissToast(id), kind === "error" ? 9000 : 5000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));


// ------------------------------------------------------------------ tabs

/** Watch the file's byte source: a read that fails shows the "try again" bar, a recovery hides it. */
function watchSource(proxy: PDFDocumentProxy) {
  const source = pdfSourceOf(proxy);
  source?.onFailure((e) => { if (useApp.getState().doc?.proxy === proxy) useApp.setState({ docIssue: e.title }); });
  source?.onRecovered(() => { if (useApp.getState().doc?.proxy === proxy) useApp.setState({ docIssue: null }); });
}

/** Put the active document away, with everything about it, so another can take the window. */
function parkActive() {
  const s = useApp.getState();
  const id = s.activeTab;
  if (!id) return;
  if (s.doc) {
    rememberPosition();
    parked.set(id, { kind: "pdf", snap: {
      doc: s.doc, pageSizes: s.pageSizes, scale: s.scale, fit: s.fit, currentPage: s.currentPage, top: viewState.top,
      annots: s.annots, pages: s.pages, outline: s.outline, outlineBase: s.outlineBase, links: s.links, past: s.past, future: s.future,
      redactions: s.redactions, formValues: s.formValues, docIssue: s.docIssue, saved: s.saved,
    } });
  } else if (s.book) parked.set(id, { kind: "book", book: s.book });
  useApp.setState({ ...NO_DOC, activeTab: null });
}

/** Bring a parked tab back exactly as it was. */
function activate(id: string) {
  const p = parked.get(id);
  if (!p) return;
  parked.delete(id);
  if (p.kind === "book") { useApp.setState({ ...NO_DOC, book: p.book, activeTab: id }); return; }
  const { snap } = p;
  useApp.setState({ ...NO_DOC, ...snap, activeTab: id, goto: { page: snap.currentPage, top: snap.top, nonce: ++gotoSeq } });
}

function removeTab(id: string) {
  const s = useApp.getState();
  const i = s.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  if (s.activeTab === id) {
    const d = s.doc;
    rememberPosition();
    if (d) { void d.proxy.loadingTask.destroy(); api.ragDrop(d.key).catch(() => {}); if (d.base) api.sessionDrop(d.base).catch(() => {}); }
    const tabs = s.tabs.filter((t) => t.id !== id);
    useApp.setState({ ...NO_DOC, tabs, activeTab: null });
    const next = tabs[Math.min(i, tabs.length - 1)];
    if (next) activate(next.id);
    return;
  }
  const p = parked.get(id);
  if (p?.kind === "pdf") {
    const d = p.snap.doc;
    void d.proxy.loadingTask.destroy(); api.ragDrop(d.key).catch(() => {}); if (d.base) api.sessionDrop(d.base).catch(() => {});
  }
  parked.delete(id);
  useApp.setState({ tabs: s.tabs.filter((t) => t.id !== id) });
}

async function openPdfFile(path: string) {
  const { doc: proxy, size } = await openPdf(path);
  let key: string;
  try { key = await api.pdfFingerprint(path); } catch (e) { void proxy.loadingTask.destroy(); throw e; }
  parkActive();
  const id = `t${++tabSeq}`;
  const name = basename(path);
  const pages = identityPages(proxy.numPages);
  // Unsaved is judged by identity with these arrays, so a fresh document must start from the very arrays the state holds.
  const saved: SavedMarks = { annots: NO_DOC.annots, pages, links: NO_DOC.links, forms: "[]", outline: "[]" };
  useApp.setState((s) => ({
    ...NO_DOC,
    doc: { path, name, key, proxy, numPages: proxy.numPages, size, base: null },
    tabs: [...s.tabs, { id, kind: "pdf", path, name, key }], activeTab: id,
    currentPage: 1, pages, saved, fit: "width",
  }));
  watchSource(proxy);
  const source = pdfSourceOf(proxy);
  const here = () => useApp.getState().doc?.proxy === proxy || [...parked.values()].some((p) => p.kind === "pdf" && p.snap.doc.proxy === proxy);
  const patch = (fn: (s: ReturnType<typeof useApp.getState>) => Partial<ReturnType<typeof useApp.getState>>) => {
    // The work below finishes later; the document may be in the foreground or parked by then.
    const st = useApp.getState();
    if (st.doc?.proxy === proxy) { useApp.setState(fn(st)); return; }
    for (const p of parked.values()) if (p.kind === "pdf" && p.snap.doc.proxy === proxy) Object.assign(p.snap, fn(st));
  };
  // The file's own bookmarks become the outline you can edit.
  proxy.getOutline().then(async (o) => {
    const tree = await fromPdfOutline(o as never, (d) => destToPage(proxy, d));
    if (!here()) return;
    const sig = outlineSig(tree);
    patch((s) => ({ outline: tree, outlineBase: sig, saved: { ...s.saved, outline: sig } }));
  }).catch((e) => {
    // Bookmarks are optional: the document stays usable without them, but the failure is recorded.
    failure("load", { docId: source?.docId, operation: "read bookmarks" }, e, proxy);
  });
  // Page sizes in the background; the viewer lays out with the first page's size until they arrive.
  // A page that fails keeps the size of the page before it, so one bad page does not stop the rest.
  (async () => {
    const sizes: [number, number][] = [];
    for (let i = 1; i <= proxy.numPages; i++) {
      if (!here()) return;
      try {
        const p = await loadPage(proxy, i).promise;
        const v = p.getViewport({ scale: 1 });
        sizes.push([v.width, v.height]);
      } catch (e) {
        failure("page", { docId: source?.docId, page: i, operation: "read page size" }, e, proxy);
        sizes.push(sizes[sizes.length - 1] ?? [612, 792]);
      }
      if (i % 40 === 0 || i === proxy.numPages) patch(() => ({ pageSizes: [...sizes] }));
    }
  })();
  // Reopen where you stopped.
  const back = getPosition(path)?.page;
  useApp.getState().gotoPage(back && back > 0 && back <= proxy.numPages ? back : 1, { restore: true });
}

async function openBookFile(path: string) {
  const { size } = await api.pdfStat(path);
  const bytes = await api.pdfReadRange(path, 0, size);
  const file = new File([bytes], basename(path));
  const key = await api.pdfFingerprint(path);
  parkActive();
  const id = `t${++tabSeq}`;
  const name = basename(path);
  useApp.setState((s) => ({ ...NO_DOC, book: { path, name, key, size, file }, tabs: [...s.tabs, { id, kind: "book", path, name, key }], activeTab: id }));
}

/** Everything the window must hold back for: true when any open document has unsaved work. */
export function anyDirty(): boolean {
  return useApp.getState().tabs.some((t) => tabDirty(t.id));
}

/** Everything Save writes: marks, form values, and (only when they changed) the page list, outline and contents links. */
export function pendingPayload(): {
  annots: AnnotSpec[]; forms: FormValue[];
  ops: { source: number; rotate: number }[] | null;
  outline: { title: string; page: number | null; children: unknown[] }[] | null;
  links: { page: number; rect: [number, number, number, number]; target: number }[];
} {
  const s = useApp.getState();
  const edited = !!s.doc && pagesEdited(s.pages, s.doc.numPages);
  const outlineChanged = outlineSig(s.outline) !== s.outlineBase;
  // Entries point at pages of the opened file; the saved file has the pages you see, so map them across.
  const toOutline = (tree: OutlineNode[]): { title: string; page: number | null; children: unknown[] }[] =>
    tree.map((n) => ({ title: n.title, page: n.page === null ? null : firstVirtual(s.pages, n.page), children: toOutline(n.children) }));
  return {
    annots: s.annots.map(({ id: _id, ...rest }) => rest as AnnotSpec),
    forms: Object.entries(s.formValues).map(([name, value]) => ({ name, value })),
    ops: edited ? toOps(s.pages) : null,
    outline: outlineChanged || (edited && s.outline.length) ? toOutline(s.outline) : null,
    links: s.links.map(({ page, rect, target }) => ({ page, rect, target })),
  };
}

/** What is unsaved, in words, for the "Save changes?" question. */
export function dirtySummary(): string[] {
  const s = useApp.getState();
  const out: string[] = [];
  if (!sameList(s.annots, s.saved.annots)) out.push("changes to marks and notes");
  if (formsSig(s.formValues) !== s.saved.forms) out.push("form changes");
  if (!samePages(s.pages, s.saved.pages)) out.push("page changes");
  if (outlineSig(s.outline) !== s.saved.outline) out.push("outline changes");
  if (!sameList(s.links, s.saved.links)) out.push("contents link changes");
  return out;
}

/** Does the document you see differ from what is saved? Undoing back to the saved state makes it clean again. */
export function isDirty(): boolean {
  const s = useApp.getState();
  return !!s.doc && dirtyOf(s);
}

/** Marks that are not in the saved file yet. */
export function unsavedMarks(s: Pick<AppStore, "annots" | "saved">): number {
  return s.annots.filter((a) => !s.saved.annots.includes(a)).length;
}

/** The page of the opened file behind the page you are looking at. */
export function currentSourcePage(): number {
  const s = useApp.getState();
  return sourceOf(s.pages, s.currentPage) ?? s.currentPage;
}
