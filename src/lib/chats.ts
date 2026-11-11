// Pure helpers for saved chats and the files a chat can read. No UI, no store: easy to test.
import type { ChatMeta, ContextItem, ContextKind } from "./types";

export const RETENTION_OPTIONS: { days: number; label: string }[] = [
  { days: 0, label: "Keep forever" },
  { days: 7, label: "After 7 days" },
  { days: 30, label: "After 30 days" },
  { days: 90, label: "After 90 days" },
  { days: 365, label: "After 1 year" },
];

const TEXT_EXT = new Set(["txt", "md", "markdown", "csv", "tsv", "json", "log", "xml", "html", "htm", "yaml", "yml", "toml", "ini", "srt", "vtt", "tex"]);
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "webp"]);

/** What kind of context item a file would be, or null when the assistant cannot read it. */
export function kindOfPath(path: string): Exclude<ContextKind, "folder"> | null {
  const ext = path.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return "document";
  if (TEXT_EXT.has(ext)) return "file";
  if (IMAGE_EXT.has(ext)) return "image";
  return null;
}

export function newChatId(): string {
  return `c${crypto.randomUUID().replace(/-/g, "")}`;
}

/** The first line of the first question, short enough for a list. */
export function titleFrom(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "New chat";
  const flat = line.replace(/\s+/g, " ");
  return flat.length > 60 ? `${flat.slice(0, 57).trimEnd()}…` : flat;
}

export interface ChatGroup { label: string; items: ChatMeta[] }

/** Pinned first, then by how long ago the chat was last used. Empty groups are left out. */
export function groupByAge(list: ChatMeta[], now = Date.now()): ChatGroup[] {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  const t0 = startOfToday.getTime();
  const groups: ChatGroup[] = [
    { label: "Pinned", items: [] },
    { label: "Today", items: [] },
    { label: "Yesterday", items: [] },
    { label: "Previous 7 days", items: [] },
    { label: "Previous 30 days", items: [] },
    { label: "Older", items: [] },
  ];
  for (const c of [...list].sort((a, b) => b.updatedMs - a.updatedMs)) {
    const i = c.pinned ? 0 : c.updatedMs >= t0 ? 1 : c.updatedMs >= t0 - day ? 2 : c.updatedMs >= t0 - 7 * day ? 3 : c.updatedMs >= t0 - 30 * day ? 4 : 5;
    groups[i].items.push(c);
  }
  return groups.filter((g) => g.items.length > 0);
}

/** Pictures are big. Saved history keeps a note in their place. */
export function stripImages(history: unknown[]): unknown[] {
  return history.map((m) => {
    const msg = m as { content?: unknown };
    if (!Array.isArray(msg.content)) return m;
    const parts = msg.content.map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "image_url" ? { type: "text", text: "[image not kept]" } : p));
    return { ...(m as object), content: parts };
  });
}

/**
 * The newest part of a conversation that fits in `budget` characters, starting at a question so a tool
 * reply never loses the call that asked for it. The latest message is always kept.
 */
export function fitHistory(history: unknown[], budget: number): unknown[] {
  const role = (m: unknown) => (m as { role?: string }).role;
  let used = 0;
  let start = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    const n = JSON.stringify(history[i]).length;
    if (used + n > budget && start < history.length) break;
    used += n;
    start = i;
  }
  while (start < history.length && role(history[start]) !== "user") start++;
  if (start >= history.length) {
    for (let i = history.length - 1; i >= 0; i--) if (role(history[i]) === "user") return history.slice(i);
    return history;
  }
  return history.slice(start);
}

export type CiteSeg =
  | { kind: "text"; text: string }
  | { kind: "cite"; raw: string; file: string | null; page: number | null };

// [p. 12]  [p. 3-5]  [report.pdf p. 12]  [report.pdf, p. 12]  and, for files without pages, [notes.txt]
const CITE = /\[(?:([^[\]\n]{1,120}?)[\s,]+)?p\.\s*(\d+)(?:\s*[-–]\s*\d+)?\]|\[([^[\]\n]{1,120}\.(?:txt|md|markdown|csv|tsv|json|log|xml|html?|ya?ml|toml|ini|srt|vtt|tex|pdf))\]/gi;

/** Splits an answer into plain text and page or file references. */
export function splitCites(text: string): CiteSeg[] {
  const out: CiteSeg[] = [];
  let last = 0;
  for (const m of text.matchAll(CITE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ kind: "text", text: text.slice(last, at) });
    const raw = m[0].slice(1, -1);
    out.push(m[2] ? { kind: "cite", raw, file: m[1]?.trim() || null, page: Number(m[2]) } : { kind: "cite", raw, file: m[3].trim(), page: null });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

/** The attached file a citation names: exact name first, then a name that ends the same way (folder files carry their folder path). */
export function citeTarget(file: string, items: ContextItem[], folderFiles: Record<string, string> = {}): string | null {
  const f = file.toLowerCase().replace(/\\/g, "/");
  const files = items.filter((i) => i.kind !== "folder");
  const exact = files.find((i) => i.name.toLowerCase() === f);
  if (exact) return exact.path;
  const tail = files.find((i) => i.name.toLowerCase().endsWith(`/${f}`) || f.endsWith(`/${i.name.toLowerCase()}`));
  if (tail) return tail.path;
  return folderFiles[f] ?? null;
}

const same = (a: ContextItem[], b: ContextItem[]) => a.length === b.length && a.every((x, i) => x.id === b[i].id && x.path === b[i].path);
export { same as sameItems };

/** "a.pdf, notes.txt and 2 more" for a chat row. */
export function contextSummary(items: ContextItem[], max = 2): string {
  if (items.length === 0) return "";
  const names = items.slice(0, max).map((i) => (i.kind === "folder" ? `${i.name}/` : i.name));
  const more = items.length - names.length;
  return more > 0 ? `${names.join(", ")} and ${more} more` : names.join(", ");
}
