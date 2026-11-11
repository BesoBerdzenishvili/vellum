import { beforeEach, describe, expect, it } from "vitest";
import { formatColor, hslToRgb, loadColorFormat, parseHex, rgbToHex, rgbToHsl, rgbToHsv, hsvToRgb, saveColorFormat } from "./color";
import type { Rgb } from "./types";

const close = (a: Rgb, b: Rgb) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 2));

describe("color maths", () => {
  it("round-trips rgb through hsv and hsl", () => {
    for (const c of [[1, 0, 0], [0.2, 0.4, 0.9], [0.5, 0.5, 0.5], [0, 0, 0], [1, 1, 1], [0.9, 0.7, 0.1]] as Rgb[]) {
      close(hsvToRgb(rgbToHsv(c)), c);
      const { h, s, l } = rgbToHsl(c);
      close(hslToRgb(h, s, l), c);
    }
  });
  it("knows pure red in hsl", () => {
    const { h, s, l } = rgbToHsl([1, 0, 0]);
    expect([Math.round(h), Math.round(s), Math.round(l)]).toEqual([0, 100, 50]);
  });
  it("parses hex with or without #, short or long", () => {
    expect(rgbToHex(parseHex("#1AB")!)).toBe("#11aabb");
    expect(rgbToHex(parseHex("12ab34")!)).toBe("#12ab34");
    expect(parseHex("#12ab3")).toBeNull();
    expect(parseHex("zzzzzz")).toBeNull();
  });
  it("formats in each format", () => {
    expect(formatColor([1, 0, 0], "hex")).toBe("#ff0000");
    expect(formatColor([1, 0, 0], "rgb")).toBe("rgb(255, 0, 0)");
    expect(formatColor([1, 0, 0], "hsl")).toBe("hsl(0, 100%, 50%)");
  });
});

describe("remembered colour format", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
  });
  it("defaults to rgb and remembers the last choice", () => {
    expect(loadColorFormat()).toBe("rgb");
    saveColorFormat("hsl");
    expect(loadColorFormat()).toBe("hsl");
  });
  it("ignores damaged values", () => {
    store.set("vellum.colorFormat", "cmyk");
    expect(loadColorFormat()).toBe("rgb");
  });
});
