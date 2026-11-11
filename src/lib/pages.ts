// The page list the reader shows. Reordering, rotating, copying and deleting pages edit this list, not the file:
// the viewer, the thumbnails and the undo history all read it, and Save writes it into the PDF.
// Annotations and contents links are numbered by position in this list ("page 3" is the third page you see).

export interface VPage {
  /** Stable while the page exists, so marks can follow it when pages move. */
  id: string;
  /** 1-based page in the opened file. */
  source: number;
  /** Extra clockwise rotation in degrees (0, 90, 180, 270). */
  rotate: number;
}

let counter = 0;
export const newPageId = () => `v${Date.now().toString(36)}${(counter++).toString(36)}`;

export const identityPages = (n: number): VPage[] => Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, source: i + 1, rotate: 0 }));

/** True when the list differs from the file as opened. */
export const pagesEdited = (pages: VPage[], sourceCount: number): boolean =>
  pages.length !== sourceCount || pages.some((p, i) => p.source !== i + 1 || p.rotate !== 0);

/** The first position (1-based) that shows a page of the opened file, or null when it was deleted. */
export function firstVirtual(pages: VPage[], source: number): number | null {
  const i = pages.findIndex((p) => p.source === source);
  return i < 0 ? null : i + 1;
}

/** The page of the opened file behind a position (1-based), or null when out of range. */
export const sourceOf = (pages: VPage[], virtual: number): number | null => pages[virtual - 1]?.source ?? null;

/** Where the page at `virtual` in `before` is in `after`, or null when it is gone. */
export function followPage(before: VPage[], after: VPage[], virtual: number): number | null {
  const id = before[virtual - 1]?.id;
  if (!id) return null;
  const i = after.findIndex((p) => p.id === id);
  return i < 0 ? null : i + 1;
}

/**
 * Moves things numbered by page along with their pages. Items on a deleted page are dropped.
 * `copies` maps the id of a new page to the id of the page it was copied from: its items are copied onto it.
 */
export function remapItems<T extends { page: number }>(
  before: VPage[], after: VPage[], items: T[], copies: Record<string, string> = {}, fresh: (item: T) => T = (x) => ({ ...x }),
): T[] {
  const out: T[] = [];
  for (const it of items) {
    const to = followPage(before, after, it.page);
    if (to !== null) out.push({ ...it, page: to });
  }
  for (const [newId, fromId] of Object.entries(copies)) {
    const dest = after.findIndex((p) => p.id === newId) + 1;
    const src = before.findIndex((p) => p.id === fromId) + 1;
    if (!dest || !src) continue;
    for (const it of items) if (it.page === src) out.push({ ...fresh(it), page: dest });
  }
  return out;
}

/** The list sent to Rust: one entry per page you see. */
export const toOps = (pages: VPage[]) => pages.map((p) => ({ source: p.source, rotate: p.rotate }));

// ---- edits (all return a new list; the store applies them) ----
export const rotatePageAt = (pages: VPage[], i: number, by = 90): VPage[] =>
  pages.map((p, k) => (k === i ? { ...p, rotate: (((p.rotate + by) % 360) + 360) % 360 } : p));

export function movePageTo(pages: VPage[], from: number, to: number): VPage[] {
  if (from === to || from < 0 || to < 0 || from >= pages.length || to >= pages.length) return pages;
  const next = [...pages];
  const [p] = next.splice(from, 1);
  next.splice(to, 0, p);
  return next;
}

export function duplicatePageAt(pages: VPage[], i: number): { pages: VPage[]; copies: Record<string, string> } {
  const copy: VPage = { ...pages[i], id: newPageId() };
  const next = [...pages];
  next.splice(i + 1, 0, copy);
  return { pages: next, copies: { [copy.id]: pages[i].id } };
}

export const deletePageAt = (pages: VPage[], i: number): VPage[] => (pages.length < 2 ? pages : pages.filter((_, k) => k !== i));

/** Size of a page at scale 1 once the extra rotation is applied. */
export const rotatedSize = (size: [number, number], rotate: number): [number, number] => (rotate % 180 === 0 ? size : [size[1], size[0]]);
