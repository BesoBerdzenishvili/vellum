import { create } from "zustand";
import { api } from "../lib/api";
import { basename, setFullscreen } from "../lib/bridge";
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
  path: string;
  name: string;
  key: string;
  proxy: PDFDocumentProxy;
  numPages: number;
  size: number;
}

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
  /** Set to scroll the viewer to a page; viewer clears it. */
  goto: { page: number; nonce: number } | null;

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
  /** Opens a file in place of the current one. If you have unsaved changes it asks first; `force` skips that question (Save uses it when it reopens the file it just wrote). */
  open: (path: string, opts?: { force?: boolean }) => Promise<void>;
  close: () => void;
  setScale: (s: number, fit?: FitMode) => void;
  setPage: (p: number) => void;
  /** Go to a position in the page list. */
  gotoPage: (p: number) => void;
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

export const useApp = create<AppStore>((set, get) => ({
  doc: null,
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

  async open(path, opts) {
    // One document is open at a time, so opening another closes this one. Ask before dropping changes.
    if (!opts?.force && get().doc) {
      const { guardUnsaved } = await import("../lib/guard");
      if (!(await guardUnsaved("open"))) return;
    }
    set({ loading: true, openError: null });
    try {
      const prev = get().doc;
      const { doc: proxy, size } = await openPdf(path);
      const key = await api.pdfFingerprint(path);
      void prev?.proxy.loadingTask.destroy();
      if (prev) api.ragDrop(prev.key).catch(() => {});
      set({
        doc: { path, name: basename(path), key, proxy, numPages: proxy.numPages, size },
        pageSizes: [],
        currentPage: 1,
        annots: [], pages: identityPages(proxy.numPages), outline: [], outlineBase: "[]", links: [],
        past: [], future: [], selectedId: null, redactions: [], formValues: {}, selection: "",
        fit: "width", docIssue: null,
      });
      const source = pdfSourceOf(proxy);
      source?.onFailure((e) => { if (get().doc?.proxy === proxy) set({ docIssue: e.title }); });
      source?.onRecovered(() => { if (get().doc?.proxy === proxy) set({ docIssue: null }); });
      // The file's own bookmarks become the outline you can edit.
      proxy.getOutline().then(async (o) => {
        const tree = await fromPdfOutline(o as never, (d) => destToPage(proxy, d));
        if (get().doc?.proxy === proxy) set({ outline: tree, outlineBase: outlineSig(tree) });
      }).catch((e) => {
        // Bookmarks are optional: the document stays usable without them, but the failure is recorded.
        failure("load", { docId: source?.docId, operation: "read bookmarks" }, e, proxy);
      });
      // Page sizes in the background; the viewer lays out with the first page's size until they arrive.
      // A page that fails keeps the size of the page before it, so one bad page does not stop the rest.
      (async () => {
        const sizes: [number, number][] = [];
        for (let i = 1; i <= proxy.numPages; i++) {
          if (get().doc?.proxy !== proxy) return;
          try {
            const p = await loadPage(proxy, i).promise;
            const v = p.getViewport({ scale: 1 });
            sizes.push([v.width, v.height]);
          } catch (e) {
            failure("page", { docId: source?.docId, page: i, operation: "read page size" }, e, proxy);
            sizes.push(sizes[sizes.length - 1] ?? [612, 792]);
          }
          if (i % 40 === 0 || i === proxy.numPages) set((s) => (s.doc?.proxy === proxy ? { pageSizes: [...sizes] } : s));
        }
      })();
    } catch (e) {
      const message = e instanceof PdfError ? e.message : e instanceof Error ? e.message : String(e);
      if (e instanceof PdfError) reportPdfError(e);
      if (get().doc) get().notify(`Could not open ${basename(path)}: ${message}`, "error");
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
    const d = get().doc;
    void d?.proxy.loadingTask.destroy();
    if (d) api.ragDrop(d.key).catch(() => {});
    set({ doc: null, docIssue: null, pageSizes: [], annots: [], pages: [], outline: [], outlineBase: "[]", links: [], past: [], future: [], redactions: [], formValues: {}, selection: "" });
  },

  async toggleFullscreen(on) {
    const want = on ?? !get().fullscreen;
    try { set({ fullscreen: await setFullscreen(want) }); }
    catch (e) { get().notify(`Could not ${want ? "enter" : "leave"} full screen. ${e instanceof Error ? e.message : String(e)}`, "error"); }
  },
  setScale: (scale, fit = "custom") => set({ scale: Math.min(6, Math.max(0.1, scale)), fit }),
  setPage: (currentPage) => set({ currentPage }),
  gotoPage: (page) => set({ goto: { page, nonce: Date.now() }, currentPage: page }),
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
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const out: string[] = [];
  if (s.annots.length) out.push(plural(s.annots.length, "annotation"));
  if (Object.keys(s.formValues).length) out.push(plural(Object.keys(s.formValues).length, "form field"));
  if (s.doc && pagesEdited(s.pages, s.doc.numPages)) out.push("page changes");
  if (outlineSig(s.outline) !== s.outlineBase) out.push("outline changes");
  if (s.links.length) out.push(plural(s.links.length, "contents link"));
  return out;
}

export function isDirty(): boolean {
  const s = useApp.getState();
  return s.annots.length > 0 || Object.keys(s.formValues).length > 0 || s.links.length > 0 || (!!s.doc && pagesEdited(s.pages, s.doc.numPages)) || outlineSig(s.outline) !== s.outlineBase;
}

/** The page of the opened file behind the page you are looking at. */
export function currentSourcePage(): number {
  const s = useApp.getState();
  return sourceOf(s.pages, s.currentPage) ?? s.currentPage;
}
