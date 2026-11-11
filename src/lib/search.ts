// Text search with page coordinates. Used by the find bar, highlight/redact-by-match, and the agent tools.
import { getPageText, type PageText, type PDFDocumentProxy } from "./pdf";
import type { Finder } from "./pii";
import type { Rect } from "./types";

export interface Match {
  page: number;
  text: string;
  snippet: string;
  rects: Rect[];
}

/**
 * Boxes (PDF user space) for the character range [start, end) of a page's text.
 * Position inside an item is proportional to character count: exact for monospace fonts, a close
 * estimate for proportional ones. Redaction pads these boxes and the user reviews them before applying.
 */
export function rectsForRange(pt: PageText, start: number, end: number, pad = 0): Rect[] {
  const rects: Rect[] = [];
  for (const it of pt.items) {
    const len = it.str.length;
    if (len === 0) continue;
    const a = Math.max(start, it.start);
    const b = Math.min(end, it.start + len);
    if (a >= b) continue;
    const x1 = it.x + (it.w * (a - it.start)) / len;
    const x2 = it.x + (it.w * (b - it.start)) / len;
    rects.push([x1 - pad, it.y - it.h * 0.22 - pad, x2 + pad, it.y + it.h * 0.88 + pad]);
  }
  return rects;
}

function snippet(text: string, start: number, end: number): string {
  const s = Math.max(0, start - 30);
  const e = Math.min(text.length, end + 30);
  return (s > 0 ? "…" : "") + text.slice(s, e).replace(/\s+/g, " ").trim() + (e < text.length ? "…" : "");
}

export function buildQuery(query: string, opts: { regex?: boolean; caseSensitive?: boolean }): Finder {
  const flags = "g" + (opts.caseSensitive ? "" : "i");
  try {
    const src = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return { regex: new RegExp(src, flags) };
  } catch {
    throw new Error(`"${query}" is not a valid regular expression.`);
  }
}

export function matchesInPage(pt: PageText, finders: Finder[], pad = 0): Match[] {
  const out: Match[] = [];
  for (const f of finders) {
    f.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = f.regex.exec(pt.text))) {
      if (m[0].length === 0) {
        f.regex.lastIndex++;
        continue;
      }
      if (f.validate && !f.validate(m[0])) continue;
      const rects = rectsForRange(pt, m.index, m.index + m[0].length, pad);
      if (rects.length) out.push({ page: pt.page, text: m[0], snippet: snippet(pt.text, m.index, m.index + m[0].length), rects });
    }
  }
  return out;
}

export async function findInDoc(
  doc: PDFDocumentProxy,
  finders: Finder[],
  opts: { limit?: number; pad?: number; onProgress?: (page: number) => void; signal?: { cancelled: boolean } } = {},
): Promise<Match[]> {
  const limit = opts.limit ?? 500;
  const out: Match[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    if (opts.signal?.cancelled) break;
    out.push(...matchesInPage(await getPageText(doc, p), finders, opts.pad ?? 0));
    opts.onProgress?.(p);
    if (out.length >= limit) return out.slice(0, limit);
  }
  return out;
}
