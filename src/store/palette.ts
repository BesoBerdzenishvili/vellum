import { create } from "zustand";
import type { Rgb } from "../lib/types";

/** A list of colours ordered by last use (most recent first), remembered between sessions. */
export interface PaletteStore {
  colors: Rgb[];
  /** Use a colour: it moves to the front, or joins the list if it is new. */
  use: (c: Rgb) => void;
  /** Add a new colour slot (also makes it the current colour). */
  add: (c: Rgb) => void;
  remove: (c: Rgb) => void;
}

const same = (a: Rgb, b: Rgb) => a.every((v, i) => Math.abs(v - b[i]) < 0.004);
const valid = (v: unknown): v is Rgb => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && n >= 0 && n <= 1);

function load(key: string, fallback: Rgb[]): Rgb[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(raw)) {
      const ok = raw.filter(valid);
      if (ok.length) return ok;
    }
  } catch { /* storage unavailable or damaged */ }
  return fallback;
}

export function makePalette(key: string, defaults: Rgb[]) {
  const save = (colors: Rgb[]) => { try { localStorage.setItem(key, JSON.stringify(colors)); } catch { /* ignore */ } };
  const front = (list: Rgb[], c: Rgb) => [c, ...list.filter((x) => !same(x, c))];
  return create<PaletteStore>((set, get) => ({
    colors: load(key, defaults),
    use(c) { const colors = front(get().colors, c); save(colors); set({ colors }); },
    add(c) { const colors = front(get().colors, c); save(colors); set({ colors }); },
    remove(c) {
      if (get().colors.length <= 1) return;
      const colors = get().colors.filter((x) => !same(x, c));
      save(colors); set({ colors });
    },
  }));
}

export const hexToRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;
export const rgbToHex = (c: Rgb) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
export const sameColor = same;

/** Pen, shape, text and note colours. Dark ink first. */
export const usePenPalette = makePalette("vellum.palette.pen", [
  [1, 0.86, 0.2], [0.45, 0.85, 0.45], [0.4, 0.7, 1], [1, 0.55, 0.75], [1, 0.62, 0.2], [0.08, 0.09, 0.11], [0.85, 0.17, 0.15],
]);
/** Highlighter colours, separate from the pen colours. */
export const useHighlightPalette = makePalette("vellum.palette.highlight", [
  [1, 0.86, 0.2], [0.45, 0.85, 0.45], [0.4, 0.7, 1], [1, 0.55, 0.75], [1, 0.62, 0.2],
]);
