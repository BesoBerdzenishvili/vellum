import { describe, expect, it } from "vitest";
import { isPinchWheel, pinchScale, wheelZoomFactor } from "./zoom";

describe("wheel and pinch zoom", () => {
  it("treats small fractional Ctrl+wheel deltas as a pinch", () => {
    expect(isPinchWheel({ deltaY: -2.5, deltaMode: 0 })).toBe(true);
    expect(isPinchWheel({ deltaY: -100, deltaMode: 0 })).toBe(false);
    expect(isPinchWheel({ deltaY: -3, deltaMode: 1 })).toBe(false);
  });

  it("spreading fingers (negative delta) zooms in, pinching together zooms out", () => {
    expect(wheelZoomFactor({ deltaY: -2.5, deltaMode: 0 })).toBeGreaterThan(1);
    expect(wheelZoomFactor({ deltaY: 2.5, deltaMode: 0 })).toBeLessThan(1);
  });

  it("a pinch follows the fingers: many small events add up to a real zoom", () => {
    let z = 1;
    for (let i = 0; i < 20; i++) z *= wheelZoomFactor({ deltaY: -2.5, deltaMode: 0 });
    expect(z).toBeGreaterThan(1.5);
    expect(z).toBeLessThan(2.2);
  });

  it("a mouse wheel notch is still about one 20% step", () => {
    const f = wheelZoomFactor({ deltaY: -100, deltaMode: 0 });
    expect(f).toBeGreaterThan(1.15);
    expect(f).toBeLessThan(1.25);
  });

  it("touch-screen pinch scales by the change in finger distance", () => {
    expect(pinchScale(1, 100, 200)).toBe(2);
    expect(pinchScale(2, 100, 50)).toBe(1);
    expect(pinchScale(1.5, 0, 80)).toBe(1.5);
  });
});
