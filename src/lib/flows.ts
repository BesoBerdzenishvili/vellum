// Multi-step document operations that need the live viewer (rendering, text extraction) plus Rust.
import { api } from "./api";
import { viewportRect } from "./annot";
import { basename, pickDocuments, pickSavePath } from "./bridge";
import { exportPages, EXPORT_EXT, type ExportFormat } from "./export";
import { getAllText, getPageText, renderToJpeg } from "./pdf";
import { applyRefinement, buildOutline, linksFromContents, newNodeId, refinePrompt, type BuildResult } from "./outline";
import { firstVirtual } from "./pages";
import { buildFinders, type PiiPreset } from "./pii";
import { findInDoc } from "./search";
import { isDirty, pendingPayload, useApp } from "../store/app";
import { useJobs } from "../store/jobs";
import type { Rect } from "./types";

function requireDoc() {
  const d = useApp.getState().doc;
  if (!d) throw new Error("No document is open.");
  return d;
}

/** The Open dialog. Every file you pick opens in its own tab; the ones already open are just shown. */
export async function openDialog() {
  for (const p of await pickDocuments(true)) await useApp.getState().open(p);
}

/** Write everything you changed into the PDF: marks, form values, page changes, the outline and contents links.
 *  `saveAs` asks for a file name and keeps working in that file; otherwise the open file is replaced (atomically, with no backup copy).
 *  The viewer is not reloaded, so zoom, position and Undo history stay as they are. */
export async function saveDocument(saveAs: boolean): Promise<boolean> {
  const s = useApp.getState();
  const d = requireDoc();
  if (!saveAs && !isDirty()) { s.notify("Nothing to save yet."); return false; }
  let out = d.path;
  if (saveAs) {
    const chosen = await pickSavePath(d.path, "pdf", "PDF");
    if (!chosen) return false;
    out = chosen;
  }
  // Save always writes from the session copy: the original file plus every change made this session.
  const base = await s.adoptBase();
  const { annots, forms, ops, outline, links } = pendingPayload();
  const res = await api.saveAnnotations(base, out, annots, forms, { ops, outline, links });
  const parts = [
    res.written ? `${res.written} annotation${res.written === 1 ? "" : "s"}` : "",
    forms.length ? `${forms.length} field${forms.length === 1 ? "" : "s"}` : "",
    ops ? "the page changes" : "",
    outline ? "the outline" : "",
    links.length ? `${links.length} contents link${links.length === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  useApp.getState().markSaved(out);
  s.notify(parts.length ? `Saved ${parts.join(", ")}.` : `Saved ${basename(out)}.`, "ok", saveAs ? out : undefined);
  return true;
}

/** Burn marked redactions into a new file. Affected pages become images: the original text no longer exists in the output. */
export async function applyRedactions(): Promise<{ outputPath: string; pages: number }> {
  const s = useApp.getState();
  const d = requireDoc();
  if (!s.redactions.length) throw new Error("Nothing is marked for redaction.");
  const byPage = new Map<number, Rect[]>();
  for (const r of s.redactions) byPage.set(r.page, [...(byPage.get(r.page) ?? []), r.rect]);
  const job = useJobs.getState().start("Redacting", byPage.size);
  try {
    const pages = [];
    let done = 0;
    for (const [n, rects] of byPage) {
      if (job.cancelled) throw new Error("Redaction was cancelled. No file was written.");
      const page = await d.proxy.getPage(n);
      const jpeg = await renderToJpeg(page, 2.5, 0.88, (ctx, vp) => {
        ctx.fillStyle = "#000";
        for (const r of rects) {
          const [a, b, c, e] = viewportRect(vp, r);
          ctx.fillRect(Math.min(a, c), Math.min(b, e), Math.abs(c - a), Math.abs(e - b));
        }
      });
      pages.push({ page: n, jpeg, view: page.view as [number, number, number, number] });
      useJobs.getState().progress(job.id, ++done);
    }
    const out = await api.siblingPath(d.path, "redacted");
    const res = await api.flattenPages(d.path, out, pages, true);
    s.clearRedactions();
    s.notify(`Redacted ${res.written} page${res.written === 1 ? "" : "s"} into a new file.`, "ok", res.outputPath);
    return { outputPath: res.outputPath, pages: res.written };
  } finally {
    useJobs.getState().finish(job.id);
  }
}

/** Find text and add redaction marks for it. Returns how many marks were added. */
export async function markRedactions(opts: { presets?: PiiPreset[]; patterns?: string[]; phrases?: string[] }): Promise<{ marked: number; pages: number[] }> {
  const d = requireDoc();
  const finders = buildFinders(opts);
  if (!finders.length) throw new Error("Choose at least one kind of data, pattern or phrase.");
  const job = useJobs.getState().start("Finding sensitive text", d.numPages);
  try {
    const matches = await findInDoc(d.proxy, finders, { limit: 2000, pad: 1.5, onProgress: (p) => useJobs.getState().progress(job.id, p) });
    const marks = matches.flatMap((m) => m.rects.map((rect) => ({ page: m.page, rect, source: "match" as const })));
    useApp.getState().addRedactions(marks);
    return { marked: matches.length, pages: [...new Set(matches.map((m) => m.page))] };
  } finally {
    useJobs.getState().finish(job.id);
  }
}

export interface OcrOptions { language: string; clean: boolean; deskew: boolean }

/** Clean scans and add a searchable text layer. The webview renders each page; Rust cleans, OCRs and assembles a new PDF. */
export async function runOcr(opts: OcrOptions): Promise<string> {
  const s = useApp.getState();
  const d = requireDoc();
  const jobId = await api.ocrStart();
  const job = useJobs.getState().start("Cleaning and reading pages", d.numPages);
  const DPI = 250;
  try {
    for (let n = 1; n <= d.numPages; n++) {
      if (job.cancelled) { await api.ocrCancel(jobId); throw new Error("Scan cleanup was cancelled. No file was written."); }
      const page = await d.proxy.getPage(n);
      const image = await renderToJpeg(page, DPI / 72, 0.9);
      await api.ocrPage({ jobId, page: n, image, dpi: DPI, language: opts.language, clean: opts.clean, deskew: opts.deskew });
      page.cleanup();
      useJobs.getState().progress(job.id, n);
    }
    const out = await api.siblingPath(d.path, "ocr");
    await api.ocrFinish(jobId, out);
    s.notify("Scan cleanup finished. Saved as a new file.", "ok", out);
    return out;
  } catch (e) {
    await api.ocrCancel(jobId).catch(() => {});
    throw e;
  } finally {
    useJobs.getState().finish(job.id);
  }
}

/** Export text and structure to a new file next to the PDF (or a chosen path). */
export async function exportDocument(format: ExportFormat, askPath: boolean): Promise<string | null> {
  const d = requireDoc();
  const job = useJobs.getState().start("Extracting text", d.numPages);
  let content: string;
  try {
    const pages = await getAllText(d.proxy, (p) => useJobs.getState().progress(job.id, p));
    content = exportPages(pages, format, d.name);
  } finally {
    useJobs.getState().finish(job.id);
  }
  const ext = EXPORT_EXT[format];
  let out = (await api.siblingPath(d.path, "export")).replace(/\.pdf$/i, `.${ext}`);
  if (askPath) {
    const chosen = await pickSavePath(out, ext, format.toUpperCase());
    if (!chosen) return null;
    out = chosen;
  }
  await api.writeTextFile(out, content);
  useApp.getState().notify(`Exported as ${ext.toUpperCase()}.`, "ok");
  return out;
}

// ------------------------------------------------------------------ outline

/** Read the text of every page (cancellable from the status bar). Throws when cancelled. */
async function readAllText(label: string) {
  const d = requireDoc();
  const job = useJobs.getState().start(label, d.numPages);
  try {
    const pages = [];
    for (let p = 1; p <= d.numPages; p++) {
      if (job.cancelled) throw new Error("Cancelled. Nothing was changed.");
      pages.push(await getPageText(d.proxy, p));
      useJobs.getState().progress(job.id, p);
    }
    return pages;
  } finally {
    useJobs.getState().finish(job.id);
  }
}

/** Build an outline from the text: the printed contents page when there is one, otherwise headings found in the layout.
 *  If a language model is active, it also removes false entries and fixes levels. The result replaces the outline (one undo step). */
export async function buildOutlineFlow(opts: { headingsOnly?: boolean; useModel?: boolean } = {}): Promise<{ count: number; method: BuildResult["method"]; refined: boolean; note?: string }> {
  const s = useApp.getState();
  const pages = await readAllText("Finding chapter titles");
  if (!pages.some((p) => p.text.trim())) throw new Error("These pages have no text yet. Run Scan cleanup & OCR first (Tools), then build the outline.");
  const r = buildOutline(pages, { headingsOnly: opts.headingsOnly });
  if (!r.nodes.length) throw new Error("No chapter titles found. Add entries by hand with Add entry, or try Headings only.");
  let nodes = r.nodes;
  let refined = false;
  let note: string | undefined;
  if (opts.useModel && r.method === "headings" && s.settings?.active.llm) {
    try {
      const { system, prompt } = refinePrompt(nodes);
      const out = applyRefinement(nodes, await api.aiComplete(system, prompt));
      if (out) { nodes = out; refined = true; } else note = "The model's answer could not be used, so the layout result is kept.";
    } catch (e) {
      note = `The model could not help (${e instanceof Error ? e.message : String(e)}), so the layout result is kept.`;
    }
  }
  s.setOutline(nodes);
  const count = (function n(t: typeof nodes): number { return t.reduce((a, x) => a + 1 + n(x.children), 0); })(nodes);
  return { count, method: r.method, refined, note };
}

/** Make each line of the document's printed contents page a link to its page. Replaces earlier contents links (one undo step). */
export async function linkContentsFlow(): Promise<number> {
  const s = useApp.getState();
  const pages = await readAllText("Finding the contents page");
  const r = buildOutline(pages);
  if (r.method !== "contents" || !r.contentsLines.length) throw new Error("No printed contents page found. Links need a page that lists chapter titles with page numbers.");
  const to = (src: number) => firstVirtual(useApp.getState().pages, src);
  const links = linksFromContents(r.contentsLines, to).map((l) => ({ ...l, id: newNodeId() }));
  if (!links.length) throw new Error("The contents page entries point at pages that are no longer in this document.");
  s.setLinks(links);
  return links.length;
}
