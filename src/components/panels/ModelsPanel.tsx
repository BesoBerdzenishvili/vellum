import { useEffect, useState } from "react";
import { api, EVENTS } from "../../lib/api";
import { on, pickFolder, pickModelFile } from "../../lib/bridge";
import type { ModelEntry, ModelKind, RuntimePaths } from "../../lib/types";
import { confirmDelete } from "../../lib/guard";
import { useApp } from "../../store/app";
import { useJobs } from "../../store/jobs";
import { Icon } from "../Icon";

const gb = (n: number | null) => (n ? (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`) : "");
const KIND_LABEL: Record<ModelKind, string> = { llm: "Language model", tts: "Voice", embedding: "Embedding (optional)" };

export function ModelsPanel() {
  const settings = useApp((s) => s.settings);
  const models = useApp((s) => s.models);
  const refresh = useApp((s) => s.refreshModels);
  const refreshSettings = useApp((s) => s.refreshSettings);
  const notify = useApp((s) => s.notify);
  const [loading, setLoading] = useState(false);

  const load = async () => { setLoading(true); await refresh(); setLoading(false); };
  useEffect(() => { void load(); }, [settings?.sources.length]);

  const guard = async (fn: () => Promise<unknown>) => {
    try { await fn(); await refreshSettings(); await load(); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  if (!settings) return <div className="panel-pad"><p className="muted">Loading…</p></div>;

  const set = (patch: Partial<typeof settings.active>) => guard(() => api.setActiveModels({ ...settings.active, ...patch }));
  const by = (k: ModelKind) => (models?.models ?? []).filter((m) => m.kind === k);

  return (
    <div className="panel-pad models">
      <div className="panel-title">Models</div>
      <p className="muted small">Everything runs on this computer. Connect an app that is already running, link a folder of models, or copy a model into Vellum.</p>

      {(["llm", "tts", "embedding"] as ModelKind[]).map((k) => (
        <Picker key={k} kind={k} list={by(k)} value={k === "llm" ? settings.active.llm : k === "tts" ? settings.active.tts : settings.active.embedding}
          onChange={(id) => set(k === "llm" ? { llm: id } : k === "tts" ? { tts: id, voice: null } : { embedding: id })} />
      ))}

      <div className="stack">
        <div className="label">Sources {loading && <span className="muted small">checking…</span>}</div>
        {settings.sources.length === 0 && <p className="muted small">No sources yet.</p>}
        {settings.sources.map((s) => {
          const err = models?.errors.find((e) => e.sourceId === s.id);
          const where = "baseUrl" in s.spec ? s.spec.baseUrl : s.spec.path;
          return (
            <div key={s.id} className={`source${err ? " bad" : ""}`}>
              <div className="grow">
                <div>{s.label}</div>
                <div className="muted small mono">{where}</div>
                {err && <div className="err small">{err.message}</div>}
              </div>
              <button className="icon-btn" title="Remove source" aria-label={`Remove ${s.label}`} onClick={() => void confirmDelete(`the source "${s.label}"`, { verb: "Remove", detail: "Its models stop showing up in Vellum. Files already on disk are left alone." }).then(async (ok) => { if (ok) await guard(() => api.removeSource(s.id)); })}><Icon name="trash" size={15} /></button>
            </div>
          );
        })}
        <AddServer guard={guard} />
        <div className="row wrap">
          <button className="btn" onClick={() => guard(async () => { const p = await pickFolder(); if (p) await api.linkFolder(p); })}><Icon name="link" size={14} /> Link a folder</button>
          <button className="btn" onClick={() => guard(async () => { const p = await pickModelFile(); if (p) await importWithProgress(p); })}><Icon name="download" size={14} /> Copy a model in</button>
        </div>
        <p className="muted small">A linked folder is used where it is: nothing is copied. Copying keeps a model inside Vellum even if the original moves.</p>
      </div>

      <Runtimes paths={settings.runtime} ctx={settings.llamaContextSize} guard={guard} />
    </div>
  );
}

async function importWithProgress(path: string) {
  const job = useJobs.getState().start("Copying model", 100);
  const un = await on<{ percent: number; file: string }>(EVENTS.modelProgress, (p) => useJobs.getState().progress(job.id, Math.round(p.percent), `Copying ${p.file}`));
  try { await api.importModel(path); } finally { un(); useJobs.getState().finish(job.id); }
}

function Picker({ kind, list, value, onChange }: { kind: ModelKind; list: ModelEntry[]; value: string | null; onChange: (id: string | null) => void }) {
  const groups = new Map<string, ModelEntry[]>();
  for (const m of list) groups.set(m.sourceLabel, [...(groups.get(m.sourceLabel) ?? []), m]);
  return (
    <label className="field">{KIND_LABEL[kind]}
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{list.length ? "None selected" : "None found"}</option>
        {[...groups].map(([label, ms]) => (
          <optgroup key={label} label={label}>
            {ms.map((m) => <option key={m.id} value={m.id}>{m.name}{m.vision ? " (sees images)" : ""}{m.sizeBytes ? ` · ${gb(m.sizeBytes)}` : ""}</option>)}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

function AddServer({ guard }: { guard: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [kind, setKind] = useState<"ollama" | "lmstudio" | "openai">("ollama");
  const defaults = { ollama: "http://localhost:11434", lmstudio: "http://localhost:1234", openai: "http://localhost:8080" } as const;
  const [url, setUrl] = useState<string>(defaults.ollama);
  const [key, setKey] = useState("");
  const [openForm, setOpenForm] = useState(false);
  if (!openForm) return <button className="btn" onClick={() => setOpenForm(true)}><Icon name="cpu" size={14} /> Connect Ollama or LM Studio</button>;
  const label = kind === "ollama" ? "Ollama" : kind === "lmstudio" ? "LM Studio" : "Local server";
  return (
    <div className="form-box">
      <div className="seg" role="radiogroup" aria-label="Server type">
        {([["ollama", "Ollama"], ["lmstudio", "LM Studio"], ["openai", "Other"]] as const).map(([k, l]) => (
          <button key={k} role="radio" aria-checked={kind === k} className={kind === k ? "on" : ""} onClick={() => { setKind(k); setUrl(defaults[k]); }}>{l}</button>
        ))}
      </div>
      <label className="field">Address<input value={url} onChange={(e) => setUrl(e.target.value)} /></label>
      {kind === "openai" && <label className="field">API key (optional)<input type="password" value={key} onChange={(e) => setKey(e.target.value)} /></label>}
      <div className="row">
        <button className="btn primary" onClick={() => guard(async () => { await api.addServer(kind, label, url.trim(), key || undefined); setOpenForm(false); })}>Connect</button>
        <button className="btn-text" onClick={() => setOpenForm(false)}>Cancel</button>
      </div>
    </div>
  );
}

function Runtimes({ paths, ctx, guard }: { paths: RuntimePaths; ctx: number; guard: (fn: () => Promise<unknown>) => Promise<void> }) {
  const runtime = useApp((s) => s.runtime);
  const [draft, setDraft] = useState<RuntimePaths>(paths);
  const [context, setContext] = useState(ctx);
  useEffect(() => setDraft(paths), [paths]);
  const rows: { key: keyof RuntimePaths; label: string; hint: string }[] = [
    { key: "llamaServer", label: "llama-server", hint: "runs GGUF models from folders" },
    { key: "tesseract", label: "Tesseract", hint: "reads scanned pages" },
    { key: "ghostscript", label: "Ghostscript", hint: "font and image compression, PDF/A" },
    { key: "qpdf", label: "qpdf", hint: "web-ready files" },
  ];
  return (
    <details className="stack runtimes">
      <summary className="label">Runtimes</summary>
      <p className="muted small">Vellum finds these on your PATH. Set a full path only if one is missing.</p>
      {rows.map((r) => (
        <label key={r.key} className="field">
          <span>{r.label} <span className={runtime?.[r.key] ? "ok small" : "muted small"}>{runtime?.[r.key] ? "found" : "not found"}</span> <span className="muted small">· {r.hint}</span></span>
          <input value={draft[r.key] ?? ""} placeholder={runtime?.[r.key] ?? "C:\\Tools\\" + r.label + ".exe"} onChange={(e) => setDraft({ ...draft, [r.key]: e.target.value.trim() || null })} />
        </label>
      ))}
      <label className="field">Context size for local models (tokens)
        <input type="number" min={2048} step={1024} value={context} onChange={(e) => setContext(Number(e.target.value) || 8192)} />
      </label>
      <button className="btn" onClick={() => guard(() => api.setRuntimePaths(draft, context))}>Save runtimes</button>
    </details>
  );
}
