import { useEffect, useState } from "react";
import { api, type IndexCacheStats } from "../../lib/api";
import { basename, pickPdfs } from "../../lib/bridge";
import type { ExportFormat } from "../../lib/export";
import { applyRedactions, exportDocument, markRedactions, runOcr } from "../../lib/flows";
import { PRESETS, type PiiPreset } from "../../lib/pii";
import type { DiffReport, SanitizeReport, ToolResult } from "../../lib/types";
import { confirmDelete } from "../../lib/guard";
import { useApp } from "../../store/app";
import { Icon, type IconName } from "../Icon";

type Run = (label: string, fn: () => Promise<ToolResult | void>) => Promise<void>;

function Section({ title, icon, children, open: initial = false }: { title: string; icon: IconName; children: React.ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <section className={`tool-sec${open ? " open" : ""}`}>
      <button className="tool-sec-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={icon} size={16} /><span>{title}</span><span className="chev" aria-hidden="true" />
      </button>
      {open && <div className="tool-sec-body">{children}</div>}
    </section>
  );
}

export function ToolsPanel() {
  const doc = useApp((s) => s.doc);
  const runtime = useApp((s) => s.runtime);
  const notify = useApp((s) => s.notify);
  const open = useApp((s) => s.open);
  const [busy, setBusy] = useState<string | null>(null);
  const [last, setLast] = useState<ToolResult | null>(null);

  const run: Run = async (label, fn) => {
    setBusy(label);
    try {
      const r = await fn();
      if (r) { setLast(r); notify(r.message, "ok", r.outputPath); }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), "error");
    } finally { setBusy(null); }
  };
  const tool = (name: string, args: Record<string, unknown> = {}) => () => api.runTool(name, args, doc?.path);
  const disabled = !doc || busy !== null;

  return (
    <div className="tools-panel">
      <div className="panel-head"><div className="panel-title">Tools</div>{busy && <span className="muted small">{busy}…</span>}</div>

      <Section title="Remove hidden data" icon="shield" open>
        <Sanitize disabled={disabled} run={run} />
      </Section>
      <Section title="Redact" icon="redact"><Redact disabled={disabled} run={run} /></Section>
      <Section title="Scans and OCR" icon="scan"><Scan disabled={disabled} run={run} available={!!runtime?.tesseract} /></Section>
      <Section title="Make smaller" icon="zap"><Optimize disabled={disabled} run={run} tool={tool} gs={!!runtime?.ghostscript} qpdf={!!runtime?.qpdf} /></Section>
      <Section title="Pages, merge and split" icon="split"><Pages disabled={disabled} run={run} tool={tool} /></Section>
      <Section title="Compare two versions" icon="compare"><Compare disabled={disabled} run={run} /></Section>
      <Section title="Export text" icon="export"><Export disabled={disabled} run={run} /></Section>
      <Section title="Search index cache" icon="trash"><IndexCache /></Section>

      {last?.outputPaths && last.outputPaths.length > 1 && (
        <div className="result-list">
          <div className="label">Created files</div>
          {last.outputPaths.map((p) => <button key={p} className="btn-text" onClick={() => void open(p)}>{basename(p)}</button>)}
        </div>
      )}
    </div>
  );
}

function Sanitize({ disabled, run }: { disabled: boolean; run: Run }) {
  const keys = [["metadata", "Author, title and dates"], ["comments", "Comments and markup"], ["attachments", "Attached and embedded files"], ["javascript", "JavaScript and actions"], ["hiddenLayers", "Hidden layers"], ["formValues", "Filled-in form values"], ["thumbnails", "Page thumbnails"]] as const;
  const [on, setOn] = useState<Record<string, boolean>>(Object.fromEntries(keys.map(([k]) => [k, true])));
  const [report, setReport] = useState<SanitizeReport | null>(null);
  const docPath = useApp((s) => s.doc?.path);
  return (
    <>
      <p className="muted small">Writes a new file. Your original is not changed.</p>
      {keys.map(([k, label]) => <label key={k} className="check"><input type="checkbox" checked={on[k]} onChange={(e) => setOn({ ...on, [k]: e.target.checked })} /> {label}</label>)}
      <button className="btn primary" disabled={disabled} onClick={() => run("Removing hidden data", async () => {
        const r = await api.runTool("sanitize_document", { options: on }, docPath);
        setReport((r.details as SanitizeReport) ?? null);
        return r;
      })}>Remove hidden data</button>
      {report && (
        <div className="report">
          {report.removed.length === 0 ? <p className="muted small">Nothing to remove.</p> : (
            <ul>{report.removed.map((x) => <li key={x.category}><span className="num">{x.count}</span> {x.category}</li>)}</ul>
          )}
          {report.warnings.map((w) => <p key={w} className="warn small">{w}</p>)}
        </div>
      )}
    </>
  );
}

const PRESET_LABELS: Record<PiiPreset, string> = { email: "Email addresses", phone: "Phone numbers", ssn: "US Social Security numbers", creditCard: "Card numbers", iban: "IBAN account numbers", ipAddress: "IP addresses", date: "Dates" };

function Redact({ disabled, run }: { disabled: boolean; run: Run }) {
  const [presets, setPresets] = useState<PiiPreset[]>([]);
  const [phrases, setPhrases] = useState("");
  const [pattern, setPattern] = useState("");
  const marks = useApp((s) => s.redactions);
  const clear = useApp((s) => s.clearRedactions);
  const setTool = useApp((s) => s.setTool);
  const toggle = (p: PiiPreset) => setPresets((l) => (l.includes(p) ? l.filter((x) => x !== p) : [...l, p]));
  const pages = new Set(marks.map((m) => m.page)).size;

  return (
    <>
      <p className="muted small">Find sensitive text, check the marks, then burn them in. Affected pages become images, so the hidden text is gone for good.</p>
      {(Object.keys(PRESETS) as PiiPreset[]).map((p) => <label key={p} className="check"><input type="checkbox" checked={presets.includes(p)} onChange={() => toggle(p)} /> {PRESET_LABELS[p]}</label>)}
      <label className="field">Words or phrases, one per line
        <textarea rows={3} value={phrases} onChange={(e) => setPhrases(e.target.value)} />
      </label>
      <label className="field">Pattern (regular expression)
        <input value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="e.g. INV-\d{6}" />
      </label>
      <button className="btn" disabled={disabled} onClick={() => run("Finding sensitive text", async () => {
        const r = await markRedactions({ presets, phrases: phrases.split("\n").map((x) => x.trim()).filter(Boolean), patterns: pattern.trim() ? [pattern.trim()] : [] });
        useApp.getState().notify(`Marked ${r.marked} match${r.marked === 1 ? "" : "es"} on ${r.pages.length} page${r.pages.length === 1 ? "" : "s"}.`, "ok");
      })}>Find and mark</button>
      <button className="btn" disabled={disabled} onClick={() => setTool("redact")}>Mark an area by hand</button>
      {marks.length > 0 && (
        <div className="report">
          <p><span className="num">{marks.length}</span> marked on <span className="num">{pages}</span> page{pages === 1 ? "" : "s"}</p>
          <div className="row">
            <button className="btn danger grow" disabled={disabled} onClick={() => run("Redacting", async () => { await applyRedactions(); })}>Burn in redactions</button>
            <button className="btn-text" onClick={() => void confirmDelete(`all ${marks.length} redaction mark${marks.length === 1 ? "" : "s"}`, { verb: "Clear" }).then((ok) => ok && clear())}>Clear marks</button>
          </div>
        </div>
      )}
    </>
  );
}

function Scan({ disabled, run, available }: { disabled: boolean; run: Run; available: boolean }) {
  const [language, setLanguage] = useState("eng");
  const [clean, setClean] = useState(true);
  const [deskew, setDeskew] = useState(true);
  return (
    <>
      <p className="muted small">Straightens pages, whitens the background and adds a text layer you can search and copy.</p>
      {!available && <p className="warn small">Tesseract is not installed or not linked. Set its path under Models, Runtimes.</p>}
      <label className="check"><input type="checkbox" checked={clean} onChange={(e) => setClean(e.target.checked)} /> Clean the background</label>
      <label className="check"><input type="checkbox" checked={deskew} onChange={(e) => setDeskew(e.target.checked)} /> Straighten tilted pages</label>
      <label className="field">Language code
        <input value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="eng, deu, kat, eng+fra" />
      </label>
      <button className="btn primary" disabled={disabled || !available} onClick={() => run("Cleaning scans", async () => { await runOcr({ language: language.trim() || "eng", clean, deskew }); })}>Clean and read pages</button>
    </>
  );
}

function Optimize({ disabled, run, tool, gs, qpdf }: { disabled: boolean; run: Run; tool: (n: string, a?: Record<string, unknown>) => () => Promise<ToolResult>; gs: boolean; qpdf: boolean }) {
  const [level, setLevel] = useState<"low" | "medium" | "high">("medium");
  const [engine, setEngine] = useState<"builtin" | "ghostscript">("builtin");
  return (
    <>
      <div className="seg" role="radiogroup" aria-label="Strength">
        {(["low", "medium", "high"] as const).map((l) => <button key={l} role="radio" aria-checked={level === l} className={level === l ? "on" : ""} onClick={() => setLevel(l)}>{l === "low" ? "Gentle" : l === "medium" ? "Balanced" : "Smallest"}</button>)}
      </div>
      <label className="check"><input type="checkbox" disabled={!gs} checked={engine === "ghostscript"} onChange={(e) => setEngine(e.target.checked ? "ghostscript" : "builtin")} /> Also compress fonts and all images {!gs && <span className="muted">(needs Ghostscript)</span>}</label>
      <button className="btn primary" disabled={disabled} onClick={() => run("Optimising", tool("optimize_document", { level, engine }))}>Make smaller</button>
      <button className="btn" disabled={disabled || !qpdf} onClick={() => run("Preparing for web", tool("linearize_document"))}>Prepare for web viewing {!qpdf && <span className="muted">(needs qpdf)</span>}</button>
      <button className="btn" disabled={disabled || !gs} onClick={() => run("Converting", tool("convert_to_pdfa"))}>Convert to PDF/A {!gs && <span className="muted">(needs Ghostscript)</span>}</button>
    </>
  );
}

function Pages({ disabled, run, tool }: { disabled: boolean; run: Run; tool: (n: string, a?: Record<string, unknown>) => () => Promise<ToolResult> }) {
  const [pages, setPages] = useState("");
  const [every, setEvery] = useState(10);
  const [ranges, setRanges] = useState("");
  const [degrees, setDegrees] = useState(90);
  const doc = useApp((s) => s.doc);
  const merge = async () => {
    const picked = await pickPdfs(true);
    if (!picked.length) return;
    const paths = doc ? [doc.path, ...picked] : picked;
    return api.runTool("merge_documents", { paths });
  };
  return (
    <>
      <div className="label">Merge</div>
      <button className="btn" disabled={busyless(disabled)} onClick={() => run("Merging", async () => (await merge()) ?? undefined)}>Add PDFs after this one…</button>

      <div className="label">Pick pages</div>
      <label className="field">Pages
        <input value={pages} onChange={(e) => setPages(e.target.value)} placeholder="1-3, 5, 8-" />
      </label>
      <div className="row wrap">
        <button className="btn" disabled={disabled || !pages.trim()} onClick={() => run("Extracting", tool("extract_pages", { pages }))}>Extract</button>
        <button className="btn" disabled={disabled || !pages.trim()} onClick={() => run("Deleting pages", tool("delete_pages", { pages }))}>Delete</button>
        <select className="select-sm" aria-label="Degrees" value={degrees} onChange={(e) => setDegrees(Number(e.target.value))}>
          <option value={90}>90°</option><option value={180}>180°</option><option value={270}>270°</option>
        </select>
        <button className="btn" disabled={disabled || !pages.trim()} onClick={() => run("Rotating", tool("rotate_pages", { pages, degrees }))}>Rotate</button>
      </div>

      <div className="label">Split</div>
      <div className="row">
        <label className="grow">Every <input className="num-in" type="number" min={1} value={every} onChange={(e) => setEvery(Math.max(1, Number(e.target.value) || 1))} /> pages</label>
        <button className="btn" disabled={disabled} onClick={() => run("Splitting", tool("split_document", { every }))}>Split</button>
      </div>
      <label className="field">Or by ranges
        <input value={ranges} onChange={(e) => setRanges(e.target.value)} placeholder="1-3, 4-9, 10-" />
      </label>
      <button className="btn" disabled={disabled || !ranges.trim()} onClick={() => run("Splitting", tool("split_document", { ranges: ranges.split(",").map((r) => r.trim()).filter(Boolean) }))}>Split by ranges</button>
    </>
  );
}
const busyless = (d: boolean) => d;

function Compare({ disabled, run }: { disabled: boolean; run: Run }) {
  const [report, setReport] = useState<DiffReport | null>(null);
  const [other, setOther] = useState<string | null>(null);
  const docPath = useApp((s) => s.doc?.path);
  const gotoPage = useApp((s) => s.gotoSource);
  const choose = async () => { const [p] = await pickPdfs(false); if (p) setOther(p); };
  return (
    <>
      <p className="muted small">Compare this document with another version, page by page and word by word.</p>
      <button className="btn" disabled={disabled} onClick={() => void choose()}>{other ? basename(other) : "Choose the other PDF…"}</button>
      <button className="btn primary" disabled={disabled || !other} onClick={() => run("Comparing", async () => {
        const r = await api.runTool("compare_documents", { pathB: other }, docPath);
        setReport((r.details as DiffReport) ?? null);
        return r;
      })}>Compare</button>
      {report && <DiffView report={report} onPage={gotoPage} />}
    </>
  );
}

function DiffView({ report, onPage }: { report: DiffReport; onPage: (p: number) => void }) {
  if (report.identical) return <p className="report">The two documents have the same text.</p>;
  return (
    <div className="diff">
      <p className="num">{report.pagesChanged} changed · {report.pagesAdded} added · {report.pagesRemoved} removed · +{report.wordsInserted} −{report.wordsDeleted} words</p>
      {report.pages.slice(0, 60).map((p, i) => (
        <details key={i} className={`diff-page ${p.status}`}>
          <summary>
            {p.status === "added" ? `Only in the other file, page ${p.pageB}` : p.status === "removed" ? `Only in this file, page ${p.pageA}` : `Page ${p.pageA} ↔ ${p.pageB}`}
            {p.pageA && <span role="link" tabIndex={0} className="jump" onClick={(e) => { e.preventDefault(); onPage(p.pageA!); }} onKeyDown={(e) => e.key === "Enter" && onPage(p.pageA!)}>Go</span>}
          </summary>
          <p className="diff-text">{p.segments.map((s, j) => <span key={j} className={s.kind}>{s.text} </span>)}</p>
        </details>
      ))}
    </div>
  );
}

const sizeText = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`);

/** The assistant's saved search indexes (Tauri's cache folder). Vellum already removes ones unused for 30 days and
 *  keeps the folder under 1.5 GB; this clears them by hand. They are built again the next time a file is read. */
function IndexCache() {
  const notify = useApp((s) => s.notify);
  const [stats, setStats] = useState<IndexCacheStats | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => api.indexCacheStats().then(setStats).catch(() => setStats(null));
  useEffect(() => { void refresh(); }, []);
  const clear = async () => {
    const ok = await confirmDelete("the saved search indexes", { verb: "Clear", detail: "The assistant reads your files again the next time it needs them." });
    if (!ok) return;
    setBusy(true);
    try {
      const freed = await api.indexCacheClear();
      notify(`Cleared the search index cache (${sizeText(freed)} freed).`, "ok");
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), "error");
    } finally { setBusy(false); void refresh(); }
  };
  return (
    <>
      <p className="muted small">The assistant saves what it read from your files so it need not read them again. Indexes unused for 30 days are removed automatically, and the oldest go first if the cache passes 1.5 GB.</p>
      <div className="muted small num">{stats ? (stats.documents ? `${stats.documents} saved ${stats.documents === 1 ? "index" : "indexes"}, ${sizeText(stats.totalBytes)}` : "Nothing saved") : "Size unknown"}</div>
      <button className="btn" disabled={busy || !stats?.documents} onClick={() => void clear()}>Clear cache</button>
    </>
  );
}

function Export({ disabled, run }: { disabled: boolean; run: Run }) {
  const [format, setFormat] = useState<ExportFormat>("markdown");
  return (
    <>
      <p className="muted small">Pulls out the text with headings, paragraphs and lists, so it reads cleanly in other apps.</p>
      <div className="seg" role="radiogroup" aria-label="Format">
        {(["markdown", "txt", "html", "json"] as ExportFormat[]).map((f) => <button key={f} role="radio" aria-checked={format === f} className={format === f ? "on" : ""} onClick={() => setFormat(f)}>{f === "markdown" ? "Markdown" : f === "txt" ? "Text" : f.toUpperCase()}</button>)}
      </div>
      <button className="btn primary" disabled={disabled} onClick={() => run("Exporting", async () => { await exportDocument(format, true); })}>Export…</button>
    </>
  );
}
