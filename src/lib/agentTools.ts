// Tools the agent runs in the webview. Rust sends `ai://ui` {callId, name, args}; we answer with ui_tool_result.
// Keep the names and argument shapes in sync with src-tauri/src/tools/mod.rs (specs()).
import { api } from "./api";
import { basename } from "./bridge";
import { readPages } from "./audio";
import { exportDocument, applyRedactions, markRedactions, runOcr } from "./flows";
import { getPageText } from "./pdf";
import { buildFinders, type PiiPreset } from "./pii";
import { buildQuery, findInDoc, matchesInPage } from "./search";
import type { ExportFormat } from "./export";
import { colorByName, useApp } from "../store/app";
import { firstVirtual } from "./pages";
import { ask } from "../store/confirm";
import { useFind } from "../store/find";

type Args = Record<string, unknown>;

function doc() {
  const d = useApp.getState().doc;
  if (!d) throw new Error("No document is open.");
  return d;
}
const str = (v: unknown, name: string) => {
  if (typeof v !== "string" || !v) throw new Error(`${name} is required.`);
  return v;
};
const pageArg = (v: unknown, max: number) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`Page must be between 1 and ${max}.`);
  return n;
};

const handlers: Record<string, (a: Args) => Promise<unknown>> = {
  async get_document_info() {
    const d = doc();
    const meta = await d.proxy.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as Record<string, unknown>;
    const first = await getPageText(d.proxy, 1);
    return { name: d.name, path: d.path, pages: d.numPages, title: info.Title ?? null, author: info.Author ?? null, hasText: first.text.trim().length > 0, hasForm: Boolean((await d.proxy.getFieldObjects().catch(() => null)) ?? false) };
  },

  async get_page_text(a) {
    const d = doc();
    const p = pageArg(a.page, d.numPages);
    const t = (await getPageText(d.proxy, p)).text.trim();
    return { page: p, text: t.length > 9000 ? `${t.slice(0, 9000)}… [truncated]` : t };
  },

  async find_text(a) {
    const d = doc();
    const finder = buildQuery(str(a.query, "query"), { regex: Boolean(a.regex), caseSensitive: Boolean(a.caseSensitive) });
    const limit = Math.min(Number(a.limit) || 50, 500);
    const matches = await findInDoc(d.proxy, [finder], { limit });
    useFind.getState().set({ query: String(a.query), regex: Boolean(a.regex), caseSensitive: Boolean(a.caseSensitive), matches, active: 0, error: null });
    useApp.getState().setLeftTab("find");
    return { count: matches.length, results: matches.slice(0, 50).map((m) => ({ page: m.page, text: m.text, snippet: m.snippet })) };
  },

  async go_to_page(a) {
    const p = pageArg(a.page, doc().numPages);
    useApp.getState().gotoSource(p);
    return { ok: true, page: p };
  },

  async highlight_matches(a) {
    const d = doc();
    const finder = buildQuery(str(a.query, "query"), { regex: Boolean(a.regex), caseSensitive: Boolean(a.caseSensitive) });
    const matches = await findInDoc(d.proxy, [finder], { limit: 500 });
    const style = (["highlight", "underline", "strikeout"].includes(String(a.style)) ? a.style : "highlight") as "highlight" | "underline" | "strikeout";
    const color = colorByName(typeof a.color === "string" ? a.color : undefined);
    const s = useApp.getState();
    for (const m of matches) {
      const at = firstVirtual(s.pages, m.page); // marks are numbered by the pages you see
      if (at) s.addAnnot({ kind: "markup", page: at, style, rects: m.rects, color });
    }
    return { count: matches.length, pages: [...new Set(matches.map((m) => m.page))], note: "Added as unsaved annotations. Use Save to write them into the file." };
  },

  async add_note(a) {
    const d = doc();
    const p = pageArg(a.page, d.numPages);
    const text = str(a.text, "text");
    const page = await d.proxy.getPage(p);
    let x = page.view[0] + 14, y = page.view[3] - 14;
    if (typeof a.nearText === "string" && a.nearText) {
      const hit = matchesInPage(await getPageText(d.proxy, p), [buildQuery(a.nearText, {})])[0];
      if (hit) { x = Math.max(page.view[0] + 4, hit.rects[0][0] - 24); y = hit.rects[0][3] + 6; }
    }
    useApp.getState().addAnnot({ kind: "note", page: p, x, y, contents: text, color: colorByName("yellow") });
    return { ok: true, page: p };
  },

  async fill_form_field(a) {
    const d = doc();
    const name = str(a.name, "name");
    let found = false;
    for (let p = 1; p <= d.numPages && !found; p++) {
      const anns = (await (await d.proxy.getPage(p)).getAnnotations({ intent: "display" })) as { fieldName?: string }[];
      found = anns.some((x) => x.fieldName === name);
    }
    if (!found) throw new Error(`There is no form field named "${name}".`);
    useApp.getState().setForm(name, a.value as string | boolean);
    return { ok: true, note: "Set in the viewer. Use Save to write it into the file." };
  },

  async mark_redactions(a) {
    const presets = (Array.isArray(a.presets) ? a.presets : []) as PiiPreset[];
    const patterns = (Array.isArray(a.patterns) ? a.patterns : []) as string[];
    const phrases = (Array.isArray(a.phrases) ? a.phrases : []) as string[];
    buildFinders({ presets, patterns, phrases }); // validate before the long scan
    const r = await markRedactions({ presets, patterns, phrases });
    useApp.getState().setRightTab("tools");
    return { ...r, note: "Marked for review only. Nothing is removed until apply_redactions runs." };
  },

  async apply_redactions() {
    const r = await applyRedactions();
    return { ok: true, outputPath: r.outputPath, pages: r.pages, message: `Redacted ${r.pages} page(s) into a new file.` };
  },

  async ocr_document(a) {
    const out = await runOcr({ language: typeof a.language === "string" ? a.language : "eng", clean: a.clean !== false, deskew: a.deskew !== false });
    return { ok: true, outputPath: out, message: "Cleaned and made searchable. Saved as a new file." };
  },

  async export_document(a) {
    const format = String(a.format) as ExportFormat;
    if (!["txt", "markdown", "html", "json"].includes(format)) throw new Error("format must be txt, markdown, html or json.");
    const out = await exportDocument(format, false);
    return { ok: true, outputPath: out, message: `Exported as ${format}.` };
  },

  /**
   * Not a tool the model can pick: Rust asks it before a file-writing tool runs while the chat can read
   * files beyond the open document (an attached folder could hold text that tries to steer the assistant).
   */
  async confirm_action(a) {
    const tool = typeof a.tool === "string" ? a.tool : "an action";
    const args = (a.args ?? {}) as Record<string, unknown>;
    const files = [args.path, args.pathA, args.pathB, ...(Array.isArray(args.paths) ? args.paths : [])].filter((v): v is string => typeof v === "string").map(basename);
    const id = await ask({
      title: `Let the assistant ${tool.replace(/_/g, " ")}?`,
      body: [files.length ? `Files: ${[...new Set(files)].join(", ")}.` : "", "It writes a new file and leaves the originals as they are. You are asked because this chat can read files beyond the open document."].filter(Boolean).join(" "),
      actions: [{ id: "cancel", label: "Don't allow" }, { id: "allow", label: "Allow", kind: "primary" }],
      cancelId: "cancel",
      initialId: "cancel",
    });
    return { allowed: id === "allow" };
  },

  async read_aloud(a) {
    const d = doc();
    const from = pageArg(a.fromPage, d.numPages);
    const to = a.toPage ? pageArg(a.toPage, d.numPages) : undefined;
    await readPages(from, to);
    useApp.getState().setRightTab("listen");
    return { ok: true, message: `Reading from page ${from}.` };
  },
};

export async function handleUiTool(name: string, args: Args): Promise<unknown> {
  const h = handlers[name];
  if (!h) throw new Error(`The viewer does not implement "${name}".`);
  return h(args);
}

/** Answer an `ai://ui` request. Always replies, so the agent never waits on a crashed handler. */
export async function answerUiRequest(req: { callId: string; name: string; args: Args }) {
  try {
    const value = await handleUiTool(req.name, req.args ?? {});
    await api.uiToolResult(req.callId, true, value);
  } catch (e) {
    await api.uiToolResult(req.callId, false, undefined, e instanceof Error ? e.message : String(e));
  }
}

/** Names of the tools implemented here (checked against the Rust registry in docs/TOOLS.md). */
export const UI_TOOL_NAMES = Object.keys(handlers);
