// Geometry helpers for annotations (PDF user space) and viewport conversion.
import type { PageViewport } from "pdfjs-dist";
import type { Annot, AnnotSpec, Rect, Rgb } from "./types";

const viewports = new Map<number, PageViewport>();
export const registerViewport = (page: number, vp: PageViewport) => viewports.set(page, vp);
export const unregisterViewport = (page: number, vp: PageViewport) => { if (viewports.get(page) === vp) viewports.delete(page); };
export const viewportOf = (page: number) => viewports.get(page);

export const css = (c: Rgb) => `rgb(${Math.round(c[0] * 255)} ${Math.round(c[1] * 255)} ${Math.round(c[2] * 255)})`;

export function normRect(r: Rect): Rect {
  return [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
}

/** PDF rect → viewport rect [x, y, w, h] with a top-left origin, ready for SVG. */
/** PDF rect → viewport rect [x1, y1, x2, y2]. pdf.js 6 dropped convertToViewportRectangle, so convert both corners. */
export function viewportRect(vp: PageViewport, r: Rect): Rect {
  const [x1, y1] = vp.convertToViewportPoint(r[0], r[1]);
  const [x2, y2] = vp.convertToViewportPoint(r[2], r[3]);
  return [x1, y1, x2, y2];
}

export function toBox(vp: PageViewport, r: Rect): { x: number; y: number; w: number; h: number } {
  const [a, b, c, d] = viewportRect(vp, r);
  return { x: Math.min(a, c), y: Math.min(b, d), w: Math.abs(c - a), h: Math.abs(d - b) };
}

export function toView(vp: PageViewport, x: number, y: number): [number, number] {
  const p = vp.convertToViewportPoint(x, y);
  return [p[0], p[1]];
}

export function toPdf(vp: PageViewport, x: number, y: number): [number, number] {
  const p = vp.convertToPdfPoint(x, y);
  return [p[0], p[1]];
}

export function rectFromViewport(vp: PageViewport, x1: number, y1: number, x2: number, y2: number): Rect {
  const a = toPdf(vp, x1, y1);
  const b = toPdf(vp, x2, y2);
  return normRect([a[0], a[1], b[0], b[1]]);
}

export function translate<T extends AnnotSpec>(a: T, dx: number, dy: number): T {
  const mv = (r: Rect): Rect => [r[0] + dx, r[1] + dy, r[2] + dx, r[3] + dy];
  switch (a.kind) {
    case "markup": return { ...a, rects: a.rects.map(mv) };
    case "note": return { ...a, x: a.x + dx, y: a.y + dy };
    case "ink": return { ...a, strokes: a.strokes.map((s) => s.map(([x, y]) => [x + dx, y + dy] as [number, number])) };
    case "shape": return { ...a, rect: mv(a.rect) };
    case "line": return { ...a, from: [a.from[0] + dx, a.from[1] + dy], to: [a.to[0] + dx, a.to[1] + dy] };
    case "freeText": return { ...a, rect: mv(a.rect) };
    case "image": return { ...a, rect: mv(a.rect) };
  }
}

export function rectOf(a: Annot): Rect | null {
  switch (a.kind) {
    case "shape": case "freeText": case "image": return a.rect;
    default: return null;
  }
}

/** Same wrapping rule as the Rust FreeText appearance, so the preview matches the saved file. */
export function wrapText(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let cur = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (cur && cur.length + 1 + word.length > maxChars) { lines.push(cur); cur = ""; }
      cur = cur ? `${cur} ${word}` : word;
    }
    lines.push(cur);
  }
  return lines;
}

/** FreeText is written with base-14 Helvetica (Latin-1). Anything else must be sent as an image. */
export const isLatin1 = (s: string) => [...s].every((c) => c.charCodeAt(0) <= 0xff);

/** Render text to a transparent PNG data URL (for scripts the PDF base fonts cannot draw, such as Georgian). */
export function textToPng(text: string, fontSizePt: number, color: Rgb, widthPt: number): { data: string; w: number; h: number } {
  const k = 3; // pixels per point
  const font = `${fontSizePt * k}px "Hanken Grotesk Variable", "Segoe UI", "Noto Sans Georgian", sans-serif`;
  const measure = document.createElement("canvas").getContext("2d")!;
  measure.font = font;
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let cur = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = cur ? `${cur} ${word}` : word;
      if (cur && measure.measureText(next).width > widthPt * k) { lines.push(cur); cur = word; } else cur = next;
    }
    lines.push(cur);
  }
  const lh = fontSizePt * k * 1.25;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(widthPt * k);
  canvas.height = Math.ceil(lines.length * lh + k * 2);
  const ctx = canvas.getContext("2d")!;
  ctx.font = font;
  ctx.fillStyle = css(color);
  ctx.textBaseline = "top";
  lines.forEach((l, i) => ctx.fillText(l, 0, i * lh + k));
  return { data: canvas.toDataURL("image/png"), w: widthPt, h: canvas.height / k };
}

export function simplify(points: [number, number][], minDist: number): [number, number][] {
  const out: [number, number][] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= minDist) out.push(p);
  }
  if (points.length && out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

/** The text for a new or edited text box, as an annotation. Base PDF fonts only draw Latin-1, so other scripts become an image. */
export function textSpec(page: number, x: number, y: number, widthPt: number, heightPt: number, text: string, fontSize: number, color: Rgb): AnnotSpec {
  if (isLatin1(text)) {
    return { kind: "freeText", page, rect: normRect([x, y, x + widthPt, y - heightPt]), text, fontSize, color };
  }
  const png = textToPng(text, fontSize, color, widthPt);
  return { kind: "image", page, rect: normRect([x, y, x + png.w, y - png.h]), data: png.data, label: text, text: { value: text, fontSize, color } };
}

/** Height in points that a text box needs for `text` at `fontSize` and `widthPt`. Matches the Rust wrapping. */
export function textHeight(text: string, fontSize: number, widthPt: number): number {
  const lines = wrapText(text, Math.max(1, Math.floor((widthPt - 4) / (fontSize * 0.5))));
  return lines.length * fontSize * 1.2 + 4;
}

/** The same annotation in another colour, or null when it has no colour to change (signatures, highlights). */
export function recolor(a: Annot, color: Rgb): AnnotSpec | null {
  const { id: _id, ...spec } = a;
  switch (spec.kind) {
    case "ink": case "shape": case "line": case "note": case "freeText": return { ...spec, color };
    case "markup": return spec.style === "highlight" ? null : { ...spec, color };
    case "image": {
      if (!spec.text) return null;
      const [x1, y1, x2, y2] = spec.rect;
      return textSpec(spec.page, Math.min(x1, x2), Math.max(y1, y2), Math.abs(x2 - x1), 0, spec.text.value, spec.text.fontSize, color);
    }
  }
}

/** The same text annotation at another font size, or null when it is not text. */
export function resizeText(a: Annot, fontSize: number): AnnotSpec | null {
  const { id: _id, ...spec } = a;
  if (spec.kind === "freeText") {
    const w = Math.abs(spec.rect[2] - spec.rect[0]);
    const top = Math.max(spec.rect[1], spec.rect[3]);
    const h = Math.max(Math.abs(spec.rect[3] - spec.rect[1]), textHeight(spec.text, fontSize, w));
    return { ...spec, fontSize, rect: normRect([Math.min(spec.rect[0], spec.rect[2]), top, Math.min(spec.rect[0], spec.rect[2]) + w, top - h]) };
  }
  if (spec.kind === "image" && spec.text) {
    const [x1, y1, x2, y2] = spec.rect;
    return textSpec(spec.page, Math.min(x1, x2), Math.max(y1, y2), Math.abs(x2 - x1), 0, spec.text.value, fontSize, spec.text.color);
  }
  return null;
}

export interface Box { left: number; top: number; right: number; bottom: number }

/** One rectangle per line of text. A selection arrives as one box per text run, with gaps at spaces and slightly
 *  different heights; joining them gives a clean band, which is what the saved highlight should look like. */
export function mergeLines(rects: Box[]): Box[] {
  const sorted = [...rects].sort((a, b) => a.top + a.bottom - (b.top + b.bottom));
  const lines: Box[] = [];
  for (const r of sorted) {
    const mid = (r.top + r.bottom) / 2;
    const line = lines.find((l) => mid > l.top && mid < l.bottom && Math.min(r.bottom, l.bottom) - Math.max(r.top, l.top) > 0.5 * Math.min(r.bottom - r.top, l.bottom - l.top));
    if (line) {
      line.left = Math.min(line.left, r.left); line.right = Math.max(line.right, r.right);
      line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom);
    } else lines.push({ ...r });
  }
  return lines.sort((a, b) => a.top - b.top || a.left - b.left);
}
