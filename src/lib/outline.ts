// Outline (bookmarks): the tree you edit, the tools that change it, and the builder that finds chapter titles in text.
// Entries point at pages of the opened file ("source" pages). Save maps them onto the page list you see.
import type { PageText } from "./pdf";
import type { Rect } from "./types";

export interface OutlineNode {
  id: string;
  title: string;
  /** 1-based page of the opened file, or null when the entry points nowhere yet. */
  page: number | null;
  children: OutlineNode[];
}

/** A clickable area on a page that jumps to another page. Pages are positions in the page list you see. */
export interface TocLink { id: string; page: number; rect: Rect; target: number }

let n = 0;
export const newNodeId = () => `o${Date.now().toString(36)}${(n++).toString(36)}`;
export const node = (title: string, page: number | null, children: OutlineNode[] = []): OutlineNode => ({ id: newNodeId(), title, page, children });

// ------------------------------------------------------------------ tree tools (all return new trees)

export function countNodes(tree: OutlineNode[]): number {
  return tree.reduce((s, x) => s + 1 + countNodes(x.children), 0);
}

export function findNode(tree: OutlineNode[], id: string): OutlineNode | null {
  for (const x of tree) {
    if (x.id === id) return x;
    const f = findNode(x.children, id);
    if (f) return f;
  }
  return null;
}

/** Where a node sits: the list holding it and its index in that list. */
function locate(tree: OutlineNode[], id: string, parent: OutlineNode | null = null): { parent: OutlineNode | null; list: OutlineNode[]; index: number } | null {
  const index = tree.findIndex((x) => x.id === id);
  if (index >= 0) return { parent, list: tree, index };
  for (const x of tree) {
    const r = locate(x.children, id, x);
    if (r) return r;
  }
  return null;
}

const clone = (tree: OutlineNode[]): OutlineNode[] => tree.map((x) => ({ ...x, children: clone(x.children) }));

export function updateNode(tree: OutlineNode[], id: string, patch: Partial<Pick<OutlineNode, "title" | "page">>): OutlineNode[] {
  const t = clone(tree);
  const f = findNode(t, id);
  if (f) Object.assign(f, patch);
  return t;
}

export function removeNode(tree: OutlineNode[], id: string): OutlineNode[] {
  const t = clone(tree);
  const loc = locate(t, id);
  if (loc) loc.list.splice(loc.index, 1);
  return t;
}

/** Add an entry at the end of `parentId`'s children, or at the end of the top level. */
export function addNode(tree: OutlineNode[], entry: OutlineNode, parentId: string | null = null): OutlineNode[] {
  const t = clone(tree);
  const list = parentId ? findNode(t, parentId)?.children : t;
  (list ?? t).push(entry);
  return t;
}

/** Add an entry right after `afterId` at the same level. */
export function addAfter(tree: OutlineNode[], afterId: string, entry: OutlineNode): OutlineNode[] {
  const t = clone(tree);
  const loc = locate(t, afterId);
  if (!loc) { t.push(entry); return t; }
  loc.list.splice(loc.index + 1, 0, entry);
  return t;
}

export type DropWhere = "before" | "after" | "inside";

/** Drag and drop: move `id` next to or into `targetId`. Refuses to move an entry into itself. */
export function moveNode(tree: OutlineNode[], id: string, targetId: string, where: DropWhere): OutlineNode[] {
  if (id === targetId) return tree;
  const t = clone(tree);
  const from = locate(t, id);
  if (!from) return tree;
  const moving = from.list[from.index];
  if (findNode(moving.children, targetId)) return tree; // into its own child
  from.list.splice(from.index, 1);
  const to = locate(t, targetId);
  if (!to) return tree;
  if (where === "inside") to.list[to.index].children.push(moving);
  else to.list.splice(to.index + (where === "after" ? 1 : 0), 0, moving);
  return t;
}

/** Make an entry a child of the entry above it. */
export function indentNode(tree: OutlineNode[], id: string): OutlineNode[] {
  const t = clone(tree);
  const loc = locate(t, id);
  if (!loc || loc.index === 0) return tree;
  const [moving] = loc.list.splice(loc.index, 1);
  loc.list[loc.index - 1].children.push(moving);
  return t;
}

/** Move an entry up one level, to just after its parent. */
export function outdentNode(tree: OutlineNode[], id: string): OutlineNode[] {
  const t = clone(tree);
  const loc = locate(t, id);
  if (!loc || !loc.parent) return tree;
  const [moving] = loc.list.splice(loc.index, 1);
  const up = locate(t, loc.parent.id)!;
  up.list.splice(up.index + 1, 0, moving);
  return t;
}

/** Move an entry up or down among its siblings. */
export function shiftNode(tree: OutlineNode[], id: string, by: -1 | 1): OutlineNode[] {
  const t = clone(tree);
  const loc = locate(t, id);
  if (!loc) return tree;
  const j = loc.index + by;
  if (j < 0 || j >= loc.list.length) return tree;
  [loc.list[loc.index], loc.list[j]] = [loc.list[j], loc.list[loc.index]];
  return t;
}

/** Flat list with depth, in reading order. */
export function flatten(tree: OutlineNode[], depth = 0): { node: OutlineNode; depth: number }[] {
  return tree.flatMap((x) => [{ node: x, depth }, ...flatten(x.children, depth + 1)]);
}

/** The entry for the section you are reading: the last one, in outline order, whose page is the latest at or before `page`.
 *  Entries without a page never count. Returns null before the first entry's page. */
export function activeEntry(rows: { node: OutlineNode }[], page: number): OutlineNode | null {
  let best: OutlineNode | null = null;
  for (const { node: n } of rows) {
    if (n.page === null || n.page > page) continue;
    if (!best || n.page >= (best.page as number)) best = n;
  }
  return best;
}

/** Build a tree from a flat list of {title, page, level} (level 1 = top). A level can only go one deeper than the entry above. */
export function treeFromLevels(items: { title: string; page: number | null; level: number }[]): OutlineNode[] {
  const root: OutlineNode[] = [];
  const stack: { level: number; node: OutlineNode }[] = [];
  for (const it of items) {
    const entry = node(it.title, it.page);
    let level = Math.max(1, it.level);
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    level = stack.length ? Math.min(level, stack[stack.length - 1].level + 1) : 1;
    (stack.length ? stack[stack.length - 1].node.children : root).push(entry);
    stack.push({ level, node: entry });
  }
  return root;
}

/** The same tree for a file's own outline, as pdf.js reports it. `toPage` turns a destination into a page number. */
export async function fromPdfOutline(items: { title: string; dest: unknown; items?: unknown[] }[] | null, toPage: (dest: unknown) => Promise<number | null>): Promise<OutlineNode[]> {
  const out: OutlineNode[] = [];
  for (const it of items ?? []) {
    const children = await fromPdfOutline((it.items as never) ?? null, toPage);
    out.push(node(it.title || "Untitled", await toPage(it.dest), children));
  }
  return out;
}

// ------------------------------------------------------------------ finding headings

export interface Line { page: number; text: string; size: number; x: number; x2: number; y: number; rect: Rect }

/** Group a page's text runs into lines. A wide gap inside a line becomes a tab, which is how contents pages put page numbers on the right. */
export function linesOf(pt: PageText): Line[] {
  const items = pt.items.filter((i) => i.str.trim().length > 0);
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: typeof items[] = [];
  for (const it of sorted) {
    const g = groups.find((grp) => Math.abs(grp[0].y - it.y) < Math.max(it.h, grp[0].h) * 0.45);
    if (g) g.push(it); else groups.push([it]);
  }
  return groups.map((g) => {
    g.sort((a, b) => a.x - b.x);
    let text = "";
    let prevEnd = 0;
    g.forEach((it, i) => {
      if (i > 0) {
        const cw = (it.w / Math.max(1, it.str.length)) || it.h * 0.5;
        const gap = it.x - prevEnd;
        text += gap > cw * 4 ? "\t" : gap > cw * 0.25 && !/\s$/.test(text) && !/^\s/.test(it.str) ? " " : "";
      }
      text += it.str;
      prevEnd = it.x + it.w;
    });
    const size = Math.max(...g.map((i) => i.h));
    const x = g[0].x, x2 = Math.max(...g.map((i) => i.x + i.w));
    const y = g[0].y;
    return { page: pt.page, text: text.replace(/[ ]{2,}/g, " ").trim(), size, x, x2, y, rect: [x, y - size * 0.22, x2, y + size * 0.88] as Rect };
  }).filter((l) => l.text.length > 0);
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const TOC_LINE = /^(.+?)(?:\s*[.·…_]{2,}\s*|\t+|\s{2,})(\d{1,4}|[ivxlcdm]{1,6})$/i;
const NUMBERED = /^(\d+(?:\.\d+){0,3})[.)]?\s+\S/;
const KEYWORD = /^(chapter|part|section|appendix|book|unit|lesson|module)\s+([0-9]+|[ivxlcdm]+|[a-z])\b/i;

/** Tab-separated words are a contents-page signal; collapse them to spaces for titles. */
const clean = (s: string) => s.replace(/\t+/g, " ").replace(/\s+/g, " ").replace(/[.·…_\s]+$/g, "").trim();

interface TocEntry { title: string; printed: number; level: number; line: Line }

/** Contents-page lines on one page: "Title ........ 12". */
function tocEntriesOn(lines: Line[]): TocEntry[] {
  const out: TocEntry[] = [];
  for (const l of lines) {
    const m = TOC_LINE.exec(l.text);
    if (!m) continue;
    const printed = /^\d+$/.test(m[2]) ? Number(m[2]) : NaN;
    const title = clean(m[1]);
    if (!Number.isFinite(printed) || title.length < 2 || title.length > 140) continue;
    out.push({ title, printed, level: 1, line: l });
  }
  return out;
}

export interface BuildResult {
  nodes: OutlineNode[];
  method: "contents" | "headings";
  /** Pages that hold a printed table of contents. */
  contentsPages: number[];
  /** Entries of the printed contents with their line boxes: the raw material for clickable links. */
  contentsLines: { page: number; rect: Rect; target: number }[];
}

export interface BuildOptions {
  /** Ignore a printed contents page and look for headings in the text. */
  headingsOnly?: boolean;
  onProgress?: (page: number) => void;
  cancelled?: () => boolean;
}

function medianBy<T>(items: T[], value: (t: T) => number, weight: (t: T) => number): number {
  const sorted = [...items].sort((a, b) => value(a) - value(b));
  const total = sorted.reduce((s, x) => s + weight(x), 0);
  let acc = 0;
  for (const x of sorted) { acc += weight(x); if (acc >= total / 2) return value(x); }
  return 0;
}

/** Find chapter titles in a document's text. Works on layout alone, so it needs no model. */
export function buildOutline(pages: PageText[], opts: BuildOptions = {}): BuildResult {
  const all = pages.map(linesOf);
  const total = pages.length;

  // --- 1. a printed table of contents
  const tocPageNums: number[] = [];
  const tocByPage = new Map<number, TocEntry[]>();
  all.forEach((lines, i) => {
    const entries = tocEntriesOn(lines);
    // Needs several entries, and most of the page's lines should look like entries.
    if (entries.length >= 4 && entries.length >= lines.length * 0.4 && i < Math.max(20, total * 0.25)) {
      tocPageNums.push(i + 1);
      tocByPage.set(i + 1, entries);
    }
  });

  if (!opts.headingsOnly && tocPageNums.length) {
    const entries = tocPageNums.flatMap((p) => tocByPage.get(p)!);
    // Level from indentation, then from numbering ("1.2" is deeper than "1").
    const xs = [...new Set(entries.map((e) => Math.round(e.line.x / 4) * 4))].sort((a, b) => a - b);
    for (const e of entries) {
      const m = NUMBERED.exec(e.title);
      const byX = xs.indexOf(Math.round(e.line.x / 4) * 4) + 1;
      const byNum = m ? m[1].split(".").length : 1;
      e.level = Math.min(4, Math.max(byX, byNum, 1));
    }
    const pageText = pages.map((p) => norm(p.text));
    const lastTocPage = tocPageNums[tocPageNums.length - 1];
    const has = (page: number, title: string) => {
      const t = pageText[page - 1];
      const key = norm(title.replace(NUMBERED, (s) => s.replace(/^\S+\s*/, "")));
      return !!t && key.length >= 3 && t.includes(key);
    };
    // Printed page numbers rarely match physical pages (cover, roman-numeral front matter): find the shift that fits best.
    let best = { off: 0, score: -1 };
    for (let off = -3; off <= Math.min(60, total); off++) {
      let score = 0;
      for (const e of entries) {
        const p = e.printed + off;
        if (p > lastTocPage && p <= total && has(p, e.title)) score++;
      }
      if (score > best.score || (score === best.score && Math.abs(off) < Math.abs(best.off))) best = { off, score };
    }
    const resolved = entries.map((e) => {
      let p = e.printed + best.off;
      if (p < 1 || p > total) return { ...e, page: null as number | null };
      if (!has(p, e.title)) { // the title is on a page next door
        for (const d of [1, -1, 2, -2]) if (p + d > lastTocPage && p + d >= 1 && p + d <= total && has(p + d, e.title)) { p += d; break; }
      }
      return { ...e, page: p as number | null };
    });
    const nodes = treeFromLevels(resolved.map((e) => ({ title: clean(e.title), page: e.page, level: e.level })));
    return {
      nodes,
      method: "contents",
      contentsPages: tocPageNums,
      contentsLines: resolved.filter((e) => e.page).map((e) => ({ page: e.line.page, rect: e.line.rect, target: e.page! })),
    };
  }

  // --- 2. headings found from the text itself
  const flat = all.flat();
  const body = medianBy(flat, (l) => l.size, (l) => l.text.length) || 10;
  const runs = new Map<string, number>(); // running headers and footers repeat on many pages
  for (const lines of all) for (const k of new Set(lines.map((l) => norm(l.text)))) runs.set(k, (runs.get(k) ?? 0) + 1);
  const repeated = (l: Line) => (runs.get(norm(l.text)) ?? 0) >= Math.max(3, total * 0.25);

  interface Cand { title: string; page: number; size: number; depth: number | null; line: Line }
  const cands: Cand[] = [];
  all.forEach((lines, i) => {
    opts.onProgress?.(i + 1);
    if (tocByPage.has(i + 1)) return;
    const sorted = [...lines].sort((a, b) => b.y - a.y);
    const pageTop = sorted[0]?.y ?? 0;
    const pageBottom = sorted[sorted.length - 1]?.y ?? 0;
    const span = Math.max(1, pageTop - pageBottom);
    sorted.forEach((l, k) => {
      const t = clean(l.text);
      if (t.length < 2 || t.length > 110 || l.text.includes("\t")) return;
      if (/[.,;:]$/.test(t) && !KEYWORD.test(t)) return; // a sentence, not a title
      if (/^\d+$/.test(t) || /^page\s+\d+/i.test(t)) return; // page numbers
      if (repeated(l)) return;
      const nearEdge = (l.y - pageBottom) / span < 0.06;
      if (nearEdge) return;
      const big = l.size >= body * 1.25;
      const kw = KEYWORD.test(t);
      const num = NUMBERED.exec(t);
      const letters = t.replace(/[^\p{L}]/gu, "");
      const caps = letters.length >= 4 && letters === letters.toUpperCase() && t.length <= 70 && l.size >= body * 0.98;
      const numbered = !!num && t.length <= 90 && /\p{Lu}/u.test(t.slice(num[0].length - 1, num[0].length)) && (l.size >= body * 1.02 || k < 4);
      if (!(big || kw || caps || numbered)) return;
      // A title in capitals at body size has no size to rank by; capitals alone usually mean a top-level title.
      const depth = kw ? 1 : num ? Math.min(4, num[1].split(".").length) : !big && caps ? 1 : null;
      cands.push({ title: t, page: i + 1, size: l.size, depth, line: l });
    });
  });

  // A title wrapped over two lines becomes one entry.
  const merged: Cand[] = [];
  for (const c of cands) {
    const prev = merged[merged.length - 1];
    if (prev && prev.page === c.page && Math.abs(prev.size - c.size) < 0.5 && prev.depth === null && c.depth === null && prev.line.y - c.line.y < c.size * 1.8 && prev.line.y > c.line.y) {
      prev.title += " " + c.title;
      continue;
    }
    merged.push({ ...c });
  }

  // Unnumbered titles get a level from their size: the largest type is the top level.
  const sizes = [...new Set(merged.filter((c) => c.depth === null).map((c) => Math.round(c.size)))].sort((a, b) => b - a);
  const items = merged.slice(0, 500).map((c) => ({
    title: c.title,
    page: c.page,
    level: c.depth ?? Math.min(3, sizes.indexOf(Math.round(c.size)) + 1 || 1),
  }));
  return { nodes: treeFromLevels(items), method: "headings", contentsPages: [], contentsLines: [] };
}

// ------------------------------------------------------------------ links in the document's own contents page

/** Links for each line of a printed contents page. `toVirtual` turns a page of the opened file into its position in the page list. */
export function linksFromContents(lines: BuildResult["contentsLines"], toVirtual: (source: number) => number | null): Omit<TocLink, "id">[] {
  const out: Omit<TocLink, "id">[] = [];
  for (const l of lines) {
    const page = toVirtual(l.page), target = toVirtual(l.target);
    if (page && target) out.push({ page, rect: l.rect, target });
  }
  return out;
}

// ------------------------------------------------------------------ optional help from a local model

export function refinePrompt(nodes: OutlineNode[]): { system: string; prompt: string } {
  const rows = flatten(nodes).slice(0, 300).map(({ node: x, depth }, i) => ({ i, title: x.title, page: x.page, level: depth + 1 }));
  return {
    system: "You tidy the table of contents of a document. Reply with JSON only.",
    prompt:
      "Below are candidate chapter and section titles found in a document, with their page and nesting level (1 is top). " +
      "Some are not real headings (running text, figure captions, table rows, page furniture). Titles may have OCR mistakes. " +
      'Return a JSON array of the entries to keep, in order: [{"i": <original i>, "title": "<fixed title>", "level": <1-4>}]. ' +
      "Do not invent entries and do not change pages.\n\n" + JSON.stringify(rows),
  };
}

/** Apply a model's reply to the candidates. Returns null when the reply cannot be used, so the caller keeps the original. */
export function applyRefinement(nodes: OutlineNode[], reply: string): OutlineNode[] | null {
  const m = /\[[\s\S]*\]/.exec(reply);
  if (!m) return null;
  let arr: unknown;
  try { arr = JSON.parse(m[0]); } catch { return null; }
  if (!Array.isArray(arr)) return null;
  const flat = flatten(nodes);
  const items: { title: string; page: number | null; level: number }[] = [];
  const seen = new Set<number>();
  for (const r of arr as { i?: unknown; title?: unknown; level?: unknown }[]) {
    if (typeof r?.i !== "number" || !flat[r.i] || seen.has(r.i)) continue;
    seen.add(r.i);
    const title = typeof r.title === "string" && r.title.trim() ? r.title.trim().slice(0, 140) : flat[r.i].node.title;
    const level = typeof r.level === "number" ? Math.min(4, Math.max(1, Math.round(r.level))) : flat[r.i].depth + 1;
    items.push({ title, page: flat[r.i].node.page, level });
  }
  // A reply that throws away most of the entries is more likely wrong than right.
  if (!items.length || items.length < flat.length * 0.3) return null;
  return treeFromLevels(items);
}

/** A signature of a tree that ignores ids, to tell whether it changed. */
export const outlineSig = (tree: OutlineNode[]): string => JSON.stringify(tree, (k, v) => (k === "id" ? undefined : v));
