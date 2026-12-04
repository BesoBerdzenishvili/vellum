import { describe, expect, it } from "vitest";
import { pageIndexAt, visibleRange } from "./virtualize";

function layout(heights: number[]) {
  const offsets = [0];
  for (const h of heights) offsets.push(offsets[offsets.length - 1] + h);
  return offsets;
}

describe("page virtualization", () => {
  it("finds the page at a position", () => {
    const o = layout([100, 100, 100]);
    expect([0, 99, 100, 250, 299, 5000].map((y) => pageIndexAt(o, y))).toEqual([0, 0, 1, 2, 2, 2]);
  });

  it("never leaves a blank gap: every page touching the viewport is mounted, at every scroll position", () => {
    let seed = 3; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const heights = Array.from({ length: 300 }, () => 300 + Math.floor(rnd() * 900)); // mixed page sizes
    const o = layout(heights);
    const total = o[o.length - 1];
    for (const vh of [400, 900, 2000]) {
      for (let top = 0; top <= total - vh; top += 37) {
        const [a, b] = visibleRange(o, top, vh);
        for (let i = 0; i < heights.length; i++) {
          const intersects = o[i] < top + vh && o[i + 1] > top;
          if (intersects) expect(i >= a && i <= b, `page ${i} at top=${top}, vh=${vh}`).toBe(true);
        }
      }
    }
  });

  it("handles one page and an empty layout", () => {
    expect(visibleRange(layout([800]), 0, 600)).toEqual([0, 0]);
    expect(visibleRange([0], 0, 600)).toEqual([0, 0]);
  });
});
