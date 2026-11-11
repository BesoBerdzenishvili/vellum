// Colour maths for the picker. Colours are Rgb tuples with channels in 0..1 (see types.ts).
import type { Rgb } from "./types";

export type ColorFormat = "hex" | "rgb" | "hsl";
export const COLOR_FORMATS: ColorFormat[] = ["hex", "rgb", "hsl"];

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

/** Hue 0..360, saturation and value 0..1. */
export interface Hsv { h: number; s: number; v: number }

export function rgbToHsv([r, g, b]: Rgb): Hsv {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const hh = (((h % 360) + 360) % 360) / 60;
  const c = v * s, x = c * (1 - Math.abs((hh % 2) - 1)), m = v - c;
  const [r, g, b] = hh < 1 ? [c, x, 0] : hh < 2 ? [x, c, 0] : hh < 3 ? [0, c, x] : hh < 4 ? [0, x, c] : hh < 5 ? [x, 0, c] : [c, 0, x];
  return [clamp(r + m), clamp(g + m), clamp(b + m)];
}

/** Hue 0..360, saturation and lightness as percentages 0..100. */
export function rgbToHsl(c: Rgb): { h: number; s: number; l: number } {
  const { h, s: sv, v } = rgbToHsv(c);
  const l = v * (1 - sv / 2);
  const s = l === 0 || l === 1 ? 0 : (v - l) / Math.min(l, 1 - l);
  return { h, s: s * 100, l: l * 100 };
}

export function hslToRgb(h: number, s: number, l: number): Rgb {
  const sl = clamp(s / 100), ll = clamp(l / 100);
  const v = ll + sl * Math.min(ll, 1 - ll);
  return hsvToRgb({ h, s: v === 0 ? 0 : 2 * (1 - ll / v), v });
}

export const rgbToHex = (c: Rgb) => "#" + c.map((v) => Math.round(clamp(v) * 255).toString(16).padStart(2, "0")).join("");

/** Accepts "#abc", "abc", "#aabbcc" and "aabbcc". Returns null when it is not a colour. */
export function parseHex(text: string): Rgb | null {
  let t = text.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(t)) t = t.split("").map((ch) => ch + ch).join("");
  if (!/^[0-9a-f]{6}$/i.test(t)) return null;
  return [0, 2, 4].map((i) => parseInt(t.slice(i, i + 2), 16) / 255) as Rgb;
}

export const to255 = (c: Rgb): [number, number, number] => c.map((v) => Math.round(clamp(v) * 255)) as [number, number, number];
export const from255 = (r: number, g: number, b: number): Rgb => [clamp(r / 255), clamp(g / 255), clamp(b / 255)];

/** A readable label for a colour in the chosen format, e.g. "rgb(255, 0, 0)". */
export function formatColor(c: Rgb, fmt: ColorFormat): string {
  if (fmt === "hex") return rgbToHex(c);
  if (fmt === "rgb") return `rgb(${to255(c).join(", ")})`;
  const { h, s, l } = rgbToHsl(c);
  return `hsl(${Math.round(h)}, ${Math.round(s)}%, ${Math.round(l)}%)`;
}

// ---- remembered format ----
const KEY = "vellum.colorFormat";
export function loadColorFormat(): ColorFormat {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "hex" || v === "rgb" || v === "hsl") return v;
  } catch { /* storage unavailable */ }
  return "rgb";
}
export function saveColorFormat(f: ColorFormat) {
  try { localStorage.setItem(KEY, f); } catch { /* ignore */ }
}
