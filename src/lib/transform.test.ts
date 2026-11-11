import type { PageViewport } from "pdfjs-dist";
import { describe, expect, it } from "vitest";
import { mergeLines, recolor, resizeText } from "./annot";
import { applyDrag, flipLine, frameOf, turnBy } from "./transform";
import type { Annot } from "./types";

// A 600 x 800 pt page at 150%, no rotation: view = (x * 1.5, (800 - y) * 1.5).
const S = 1.5;
const vp = {
  scale: S,
  convertToViewportPoint: (x: number, y: number) => [x * S, (800 - y) * S],
  convertToPdfPoint: (x: number, y: number) => [x / S, 800 - y / S],
} as unknown as PageViewport;

const box: Annot = { id: "a", kind: "shape", page: 1, shape: "rect", rect: [100, 600, 200, 700], color: [0, 0, 0], width: 2 };
const line: Annot = { id: "l", kind: "line", page: 1, from: [100, 100], to: [200, 100], color: [0, 0, 0], width: 2, arrow: true };
const rect = (a: unknown) => (a as { rect: number[] }).rect;

describe("resize", () => {
  it("keeps the opposite edge fixed", () => {
    expect(rect(applyDrag(box, "resize:e", [0, 0], [30, 0], vp))).toEqual([100, 600, 220, 700]);
    const nw = rect(applyDrag(box, "resize:nw", [0, 0], [-15, -15], vp));
    expect(nw.map((n) => Math.round(n))).toEqual([90, 600, 200, 710]);
  });
  it("never shrinks below the minimum", () => {
    const r = rect(applyDrag(box, "resize:e", [0, 0], [-1000, 0], vp));
    expect((r[2] - r[0]) * S).toBeCloseTo(12);
  });
  it("follows the shape's own axes when it is rotated", () => {
    const r = rect(applyDrag({ ...box, rotation: 90 } as Annot, "resize:s", [0, 0], [-30, 0], vp));
    expect(r[3] - r[1]).toBeCloseTo(120);
  });
  it("keeps a signature's proportions", () => {
    const img: Annot = { id: "i", kind: "image", page: 1, rect: [100, 600, 260, 640], data: "x" };
    const r = rect(applyDrag(img, "resize:se", [0, 0], [60, 5], vp));
    expect((r[2] - r[0]) / (r[3] - r[1])).toBeCloseTo(4);
  });
});

describe("rotate and flip", () => {
  const c = [150 * S, 150 * S];
  it("turns a shape clockwise with the pointer", () => {
    const r = applyDrag(box, "rotate", [c[0], c[1] - 50], [c[0] + 50, c[1]], vp, false) as { rotation: number };
    expect(r.rotation).toBeCloseTo(90);
  });
  it("snaps near multiples of 15 degrees", () => {
    const r = applyDrag(box, "rotate", [c[0], c[1] - 50], [c[0] + 50, c[1] - 1], vp) as { rotation: number };
    expect(r.rotation).toBe(90);
  });
  it("reverses a line and turns it by 90 degrees", () => {
    const f = flipLine(line) as { from: number[]; to: number[] };
    expect([f.from[0], f.to[0]]).toEqual([200, 100]);
    const t = turnBy(line, 90, vp) as { from: number[]; to: number[] };
    expect([t.to[0], t.to[1]]).toEqual([150, 50]);
  });
  it("frames the rotated bounds", () => {
    const f = frameOf({ ...box, rect: [100, 600, 200, 640], rotation: 90 } as Annot, vp)!;
    expect(f.bounds.w).toBeCloseTo(40 * S);
    expect(f.bounds.h).toBeCloseTo(100 * S);
  });
});

describe("text styling", () => {
  const text: Annot = { id: "t", kind: "freeText", page: 1, rect: [100, 700, 300, 740], text: "Hello", fontSize: 12, color: [0, 0, 0] };
  it("recolours and resizes text boxes, but not highlights or plain signatures", () => {
    expect(recolor(text, [1, 0, 0])).toMatchObject({ kind: "freeText", color: [1, 0, 0] });
    expect(resizeText(text, 24)).toMatchObject({ kind: "freeText", fontSize: 24 });
    expect(recolor({ id: "h", kind: "markup", page: 1, style: "highlight", rects: [[0, 0, 1, 1]], color: [1, 1, 0] }, [1, 0, 0])).toBeNull();
    expect(recolor({ id: "s", kind: "image", page: 1, rect: [0, 0, 1, 1], data: "x", label: "Signature" }, [1, 0, 0])).toBeNull();
  });
});

describe("mergeLines", () => {
  it("joins the boxes of one line and keeps lines apart", () => {
    const out = mergeLines([
      { left: 10, right: 50, top: 100, bottom: 112 },
      { left: 55, right: 90, top: 101, bottom: 113 },
      { left: 10, right: 80, top: 120, bottom: 132 },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ left: 10, right: 90, top: 100, bottom: 113 });
  });
});
