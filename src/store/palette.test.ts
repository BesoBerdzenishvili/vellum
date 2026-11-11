import { describe, expect, it } from "vitest";
import { hexToRgb, makePalette, rgbToHex } from "./palette";

describe("palette", () => {
  const A: [number, number, number] = [1, 0, 0], B: [number, number, number] = [0, 1, 0], C: [number, number, number] = [0, 0, 1];
  it("moves the used colour to the front", () => {
    const p = makePalette("t1", [A, B, C]);
    p.getState().use(C);
    expect(p.getState().colors).toEqual([C, A, B]);
  });
  it("adds new colours at the front without duplicates", () => {
    const p = makePalette("t2", [A, B]);
    p.getState().add([0.5, 0.5, 0.5]);
    p.getState().add([0.5, 0.5, 0.5]);
    expect(p.getState().colors).toHaveLength(3);
  });
  it("never removes the last colour", () => {
    const p = makePalette("t3", [A, B]);
    p.getState().remove(A); p.getState().remove(B);
    expect(p.getState().colors).toEqual([B]);
  });
  it("round-trips hex", () => { expect(rgbToHex(hexToRgb("#12ab34"))).toBe("#12ab34"); });
});
