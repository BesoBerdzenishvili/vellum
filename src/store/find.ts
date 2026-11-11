import { create } from "zustand";
import type { Match } from "../lib/search";

interface FindStore {
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  matches: Match[];
  active: number;
  busy: boolean;
  /** Pages searched so far in the running or stopped search. */
  progress: number;
  /** True when the last search was stopped before it reached the end. */
  stopped: boolean;
  error: string | null;
  set: (p: Partial<Omit<FindStore, "set" | "reset">>) => void;
  reset: () => void;
}

export const useFind = create<FindStore>((set) => ({
  query: "",
  regex: false,
  caseSensitive: false,
  matches: [],
  active: 0,
  busy: false,
  progress: 0,
  stopped: false,
  error: null,
  set: (p) => set(p),
  reset: () => set({ matches: [], active: 0, busy: false, progress: 0, stopped: false, error: null }),
}));
