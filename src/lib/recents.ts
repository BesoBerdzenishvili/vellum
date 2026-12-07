// Small things Vellum remembers between runs: the files you opened lately, and where you stopped reading each one.
// Kept in the webview's local storage. Losing it only means an empty Recently opened list and files opening at the top.

const RECENT_KEY = "vellum.recent";
const POS_KEY = "vellum.positions";
export const RECENT_MAX = 10;
const POS_MAX = 200;

/** Where you stopped. PDFs use `page` (1-based, the position in the page list); ebooks use `cfi` and `fraction`. */
export interface Position { page?: number; cfi?: string; fraction?: number; at: number }

/** Windows paths are not case sensitive, so one file is one entry however it was spelled. */
export const pathKey = (p: string) => p.replace(/\\/g, "/").toLowerCase();

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

export function recentFiles(): string[] {
  const list = read<unknown>(RECENT_KEY, []);
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string").slice(0, RECENT_MAX) : [];
}

/** Newest first, no duplicates, at most 10. */
export function pushRecent(path: string): string[] {
  const next = [path, ...recentFiles().filter((p) => pathKey(p) !== pathKey(path))].slice(0, RECENT_MAX);
  write(RECENT_KEY, next);
  return next;
}

export function dropRecent(path: string): string[] {
  const next = recentFiles().filter((p) => pathKey(p) !== pathKey(path));
  write(RECENT_KEY, next);
  return next;
}

export function getPosition(path: string): Position | null {
  return read<Record<string, Position>>(POS_KEY, {})[pathKey(path)] ?? null;
}

export function savePosition(path: string, pos: Omit<Position, "at">) {
  const all = read<Record<string, Position>>(POS_KEY, {});
  all[pathKey(path)] = { ...pos, at: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > POS_MAX) for (const k of keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - POS_MAX)) delete all[k];
  write(POS_KEY, all);
}

/** Setting for the page slider: does a click jump to that spot (true) or move one page toward it (false, the default). */
const JUMP_KEY = "vellum.jumpToClick";
export const storedJumpToClick = (): boolean => read<boolean>(JUMP_KEY, false) === true;
export const storeJumpToClick = (v: boolean) => write(JUMP_KEY, v);

/** Page or scroll layout of an ebook. Each book keeps its own; a book never opened before starts with the layout used last. */
export type BookFlow = "paginated" | "scrolled";
const FLOW_KEY = "vellum.bookFlow";
const FLOWS_KEY = "vellum.bookFlows";
const FLOWS_MAX = 200;
const asFlow = (v: unknown): BookFlow | null => (v === "scrolled" || v === "paginated" ? v : null);

export function getBookFlow(path: string): BookFlow {
  const own = asFlow(read<Record<string, unknown>>(FLOWS_KEY, {})[pathKey(path)]);
  let last: BookFlow | null = null;
  try { last = asFlow(localStorage.getItem(FLOW_KEY)); } catch { /* storage unavailable */ }
  return own ?? last ?? "paginated";
}

export function saveBookFlow(path: string, flow: BookFlow) {
  const all = read<Record<string, unknown>>(FLOWS_KEY, {});
  delete all[pathKey(path)]; // re-insert so the newest entries stay at the end
  all[pathKey(path)] = flow;
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - FLOWS_MAX))) delete all[k];
  write(FLOWS_KEY, all);
  try { localStorage.setItem(FLOW_KEY, flow); } catch { /* storage unavailable */ } // the default for the next book you open
}
