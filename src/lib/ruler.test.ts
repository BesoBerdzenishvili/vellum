import { describe, expect, it } from "vitest";
import { clickTarget, pageAtFraction } from "./ruler";

describe("page slider clicks", () => {
  it("move one page toward the click by default, however far it was", () => {
    expect(clickTarget(10, 90, 100, false)).toBe(11);
    expect(clickTarget(10, 2, 100, false)).toBe(9);
    expect(clickTarget(10, 10, 100, false)).toBe(10);
  });
  it("stay inside the document", () => {
    expect(clickTarget(1, 1, 100, false)).toBe(1);
    expect(clickTarget(100, 99, 100, false)).toBe(99);
    expect(clickTarget(100, 100, 100, false)).toBe(100);
  });
  it("jump straight to the spot when jump-to-click is on", () => {
    expect(clickTarget(10, 90, 100, true)).toBe(90);
  });
  it("maps a position on the track to a page", () => {
    expect(pageAtFraction(0, 100)).toBe(1);
    expect(pageAtFraction(0.5, 100)).toBe(51);
    expect(pageAtFraction(1, 100)).toBe(100);
    expect(pageAtFraction(2, 100)).toBe(100);
  });
});
