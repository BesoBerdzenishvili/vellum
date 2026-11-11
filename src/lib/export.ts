// Turn page text into clean text, Markdown, HTML or JSON. Structure is inferred from text size and spacing:
// lines much larger than the body text become headings; lines starting with a bullet or number become list items.
import type { PageText } from "./pdf";

export type Block =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] };

interface Line { text: string; size: number; y: number }

function toLines(pt: PageText): Line[] {
  const lines: Line[] = [];
  for (const it of pt.items) {
    if (!it.str) continue;
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - it.y) < Math.max(1, it.h * 0.45)) {
      last.text += it.str;
      last.size = Math.max(last.size, it.h);
    } else {
      lines.push({ text: it.str, size: it.h, y: it.y });
    }
  }
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, " ").trim() })).filter((l) => l.text);
}

function bodySize(lines: Line[]): number {
  const weight = new Map<number, number>();
  for (const l of lines) {
    const k = Math.round(l.size * 2) / 2;
    weight.set(k, (weight.get(k) ?? 0) + l.text.length);
  }
  let best = 12, bw = -1;
  for (const [k, w] of weight) if (w > bw) { best = k; bw = w; }
  return best;
}

const BULLET = /^([•◦▪●‣\-–*]|\(?\d{1,3}[.)])\s+/;

export function layoutBlocks(pt: PageText, body?: number): Block[] {
  const lines = toLines(pt);
  if (!lines.length) return [];
  const base = body ?? bodySize(lines);
  const blocks: Block[] = [];
  let para: Line[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "paragraph", text: para.map((l) => l.text).join(" ").replace(/(\w)- (\w)/g, "$1$2") });
    para = [];
  };
  let prev: Line | null = null;
  for (const l of lines) {
    const ratio = l.size / base;
    if (ratio >= 1.2 && l.text.length < 120) {
      flush();
      blocks.push({ type: "heading", level: ratio >= 1.7 ? 1 : ratio >= 1.4 ? 2 : 3, text: l.text });
    } else if (BULLET.test(l.text)) {
      flush();
      const ordered = /^\(?\d/.test(l.text);
      const item = l.text.replace(BULLET, "");
      const last = blocks[blocks.length - 1];
      if (last?.type === "list" && last.ordered === ordered) last.items.push(item);
      else blocks.push({ type: "list", ordered, items: [item] });
    } else {
      const gap = prev ? Math.abs(prev.y - l.y) : 0;
      if (prev && gap > l.size * 1.9) flush();
      para.push(l);
    }
    prev = l;
  }
  flush();
  return blocks;
}

export type ExportFormat = "txt" | "markdown" | "html" | "json";
export const EXPORT_EXT: Record<ExportFormat, string> = { txt: "txt", markdown: "md", html: "html", json: "json" };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function exportPages(pages: PageText[], format: ExportFormat, title: string): string {
  const all = pages.flatMap((p) => toLines(p));
  const body = bodySize(all);
  const laid = pages.map((p) => ({ page: p.page, blocks: layoutBlocks(p, body) }));

  if (format === "txt") return pages.map((p) => p.text.trim()).filter(Boolean).join("\n\n") + "\n";

  if (format === "json") {
    return JSON.stringify({ title, pages: pages.map((p, i) => ({ page: p.page, text: p.text.trim(), blocks: laid[i].blocks })) }, null, 2);
  }

  if (format === "markdown") {
    const out: string[] = [`<!-- ${title} -->`];
    for (const { page, blocks } of laid) {
      out.push(`\n<!-- page ${page} -->\n`);
      for (const b of blocks) {
        if (b.type === "heading") out.push(`${"#".repeat(b.level)} ${b.text}\n`);
        else if (b.type === "paragraph") out.push(`${b.text}\n`);
        else out.push(b.items.map((it, i) => (b.ordered ? `${i + 1}. ${it}` : `- ${it}`)).join("\n") + "\n");
      }
    }
    return out.join("\n");
  }

  const parts: string[] = [];
  for (const { page, blocks } of laid) {
    parts.push(`<section data-page="${page}">`);
    for (const b of blocks) {
      if (b.type === "heading") parts.push(`<h${b.level}>${esc(b.text)}</h${b.level}>`);
      else if (b.type === "paragraph") parts.push(`<p>${esc(b.text)}</p>`);
      else parts.push(`<${b.ordered ? "ol" : "ul"}>${b.items.map((i) => `<li>${esc(i)}</li>`).join("")}</${b.ordered ? "ol" : "ul"}>`);
    }
    parts.push("</section>");
  }
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>\n<style>body{font:16px/1.6 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem}section{border-top:1px solid #ccc;margin-top:2rem}</style></head>\n<body>\n${parts.join("\n")}\n</body></html>\n`;
}
