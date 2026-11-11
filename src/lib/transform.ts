// Pure geometry for moving, resizing, rotating and re-aiming annotations. Works in viewport pixels
// (top-left origin) and writes back to PDF user space, so it is independent of zoom and page rotation.
import type { PageViewport } from "pdfjs-dist";
import { rectFromViewport, toBox, toPdf, toView, translate } from "./annot";
import type { Annot, AnnotSpec, Rect } from "./types";

export type HandleId = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
export type DragMode = "move" | "rotate" | "from" | "to" | `resize:${HandleId}`;

export const HANDLES: HandleId[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
export const HANDLE_DIR: Record<HandleId, [number, number]> = {
  n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0], nw: [-1, -1],
};
export const MIN_SIZE = 12;
export const ROTATE_GAP = 26;

type Pt = [number, number];
type Spec = AnnotSpec;
const strip = (a: Annot): Spec => { const { id: _id, ...spec } = a; return spec as Spec; };
const deg = (r: number) => (r * 180) / Math.PI;

/** Annotations drawn from an axis-aligned rectangle (they get resize handles). */
export type BoxAnnot = Extract<Annot, { rect: Rect }>;
export const isBox = (a: Annot): a is BoxAnnot => a.kind === "shape" || a.kind === "freeText" || a.kind === "image";
export const isText = (a: Annot) => a.kind === "freeText" || (a.kind === "image" && !!a.text);
export const rotationOf = (a: Annot) => (a.kind === "shape" ? a.rotation ?? 0 : 0);
/** Shapes and lines can be turned. Text and signatures keep their orientation. */
export const canRotate = (a: Annot) => a.kind === "shape" || a.kind === "line";

export function normDeg(d: number): number {
  let r = ((d % 360) + 360) % 360;
  if (r > 180) r -= 360;
  return Math.round(r * 100) / 100;
}

function rotateAbout(p: Pt, c: Pt, rad: number): Pt {
  const s = Math.sin(rad), k = Math.cos(rad);
  const dx = p[0] - c[0], dy = p[1] - c[1];
  return [c[0] + dx * k - dy * s, c[1] + dx * s + dy * k];
}

/** The annotation as it looks while the pointer is at `cur`, having gone down at `start` (viewport pixels). */
export function applyDrag(a: Annot, mode: DragMode, start: Pt, cur: Pt, vp: PageViewport, snap = true): Spec {
  const dx = cur[0] - start[0], dy = cur[1] - start[1];

  if (mode === "move") {
    const p0 = toPdf(vp, 0, 0), p1 = toPdf(vp, dx, dy);
    return translate(strip(a), p1[0] - p0[0], p1[1] - p0[1]);
  }

  if (a.kind === "line" && (mode === "from" || mode === "to")) {
    const q = toPdf(vp, cur[0], cur[1]);
    return mode === "from" ? { ...strip(a), from: q } as Spec : { ...strip(a), to: q } as Spec;
  }

  if (mode === "rotate" && a.kind === "line") {
    const p = toView(vp, a.from[0], a.from[1]), q = toView(vp, a.to[0], a.to[1]);
    const c: Pt = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const turn = Math.atan2(cur[1] - c[1], cur[0] - c[0]) - Math.atan2(start[1] - c[1], start[0] - c[0]);
    const from = rotateAbout(p, c, turn), to = rotateAbout(q, c, turn);
    return { ...strip(a), from: toPdf(vp, from[0], from[1]), to: toPdf(vp, to[0], to[1]) } as Spec;
  }

  if (mode === "rotate" && a.kind === "shape") {
    const b = toBox(vp, a.rect);
    const c: Pt = [b.x + b.w / 2, b.y + b.h / 2];
    const turn = deg(Math.atan2(cur[1] - c[1], cur[0] - c[0]) - Math.atan2(start[1] - c[1], start[0] - c[0]));
    let r = normDeg((a.rotation ?? 0) + turn);
    if (snap) { const near = Math.round(r / 15) * 15; if (Math.abs(r - near) < 3) r = normDeg(near); }
    return { ...strip(a), rotation: r } as Spec;
  }

  if (mode.startsWith("resize:") && isBox(a)) {
    const [sx, sy] = HANDLE_DIR[mode.slice(7) as HandleId];
    const b = toBox(vp, a.rect);
    const rad = (rotationOf(a) * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    // The pointer's movement along the shape's own axes.
    const lx = dx * c + dy * s, ly = -dx * s + dy * c;
    let w = sx ? Math.max(MIN_SIZE, b.w + sx * lx) : b.w;
    let h = sy ? Math.max(MIN_SIZE, b.h + sy * ly) : b.h;
    if (a.kind === "image") {
      // Signatures keep their proportions; the corner that moved more decides the scale.
      const kw = w / b.w, kh = h / b.h;
      const k = Math.abs(kw - 1) >= Math.abs(kh - 1) ? kw : kh;
      w = Math.max(MIN_SIZE, b.w * k);
      h = (w * b.h) / b.w;
    }
    // The opposite edge or corner stays where it is, so the centre moves by half the change, along the shape's axes.
    const lcx = (sx * (w - b.w)) / 2, lcy = (sy * (h - b.h)) / 2;
    const cx = b.x + b.w / 2 + lcx * c - lcy * s;
    const cy = b.y + b.h / 2 + lcx * s + lcy * c;
    return { ...strip(a), rect: rectFromViewport(vp, cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2) } as Spec;
  }

  return strip(a);
}

export interface Frame {
  /** Unrotated box in viewport pixels, and the rotation to draw it with. */
  box: { x: number; y: number; w: number; h: number };
  rot: number;
  /** Axis-aligned bounds of everything, rotation included. */
  bounds: { x: number; y: number; w: number; h: number };
}

/** Viewport-space frame for an annotation, or null when it has nothing to frame. */
export function frameOf(a: Annot | Spec, vp: PageViewport): Frame | null {
  const wrap = (box: Frame["box"], rot: number): Frame => {
    const c: Pt = [box.x + box.w / 2, box.y + box.h / 2];
    const corners = ([[box.x, box.y], [box.x + box.w, box.y], [box.x + box.w, box.y + box.h], [box.x, box.y + box.h]] as Pt[]).map((p) => rotateAbout(p, c, (rot * Math.PI) / 180));
    const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { box, rot, bounds: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y } };
  };
  switch (a.kind) {
    case "shape": return wrap(toBox(vp, a.rect), a.rotation ?? 0);
    case "freeText": case "image": return wrap(toBox(vp, a.rect), 0);
    case "note": { const [x, y] = toView(vp, a.x, a.y); return wrap({ x, y, w: 20, h: 20 }, 0); }
    case "markup": {
      const bs = a.rects.map((q) => toBox(vp, q));
      const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
      return wrap({ x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y }, 0);
    }
    case "ink": {
      const pts = a.strokes.flat().map(([x, y]) => toView(vp, x, y));
      if (!pts.length) return null;
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      return wrap({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }, 0);
    }
    case "line": {
      const p = toView(vp, a.from[0], a.from[1]), q = toView(vp, a.to[0], a.to[1]);
      return wrap({ x: Math.min(p[0], q[0]), y: Math.min(p[1], q[1]), w: Math.abs(p[0] - q[0]), h: Math.abs(p[1] - q[1]) }, 0);
    }
  }
}

/** Turn a shape or line by a fixed angle (the 90° buttons). */
export function turnBy(a: Annot, degrees: number, vp: PageViewport): Spec | null {
  if (a.kind === "shape") return { ...strip(a), rotation: normDeg((a.rotation ?? 0) + degrees) } as AnnotSpec;
  if (a.kind === "line") {
    const p = toView(vp, a.from[0], a.from[1]), q = toView(vp, a.to[0], a.to[1]);
    const c: Pt = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const rad = (degrees * Math.PI) / 180;
    const f = rotateAbout(p, c, rad), t = rotateAbout(q, c, rad);
    return { ...strip(a), from: toPdf(vp, f[0], f[1]), to: toPdf(vp, t[0], t[1]) } as AnnotSpec;
  }
  return null;
}

/** Swap the ends of a line or arrow, which reverses an arrow's direction. */
export function flipLine(a: Annot): Spec | null {
  return a.kind === "line" ? ({ ...strip(a), from: a.to, to: a.from } as AnnotSpec) : null;
}
