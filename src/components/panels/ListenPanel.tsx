import { useEffect, useState } from "react";
import * as R from "../../lib/audio";
import { useReader } from "../../lib/audio";
import { confirmDelete } from "../../lib/guard";
import { useApp } from "../../store/app";
import { useBook } from "../../store/book";
import { Icon } from "../Icon";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(0.1, n / 1e6).toFixed(1)} MB`);

export function ListenPanel() {
  const r = useReader();
  const doc = useApp((s) => s.doc);
  const book = useApp((s) => s.book);
  const sections = useBook((s) => s.sections);
  const section = useBook((s) => s.section);
  /** The open file is readable: a PDF, or an ebook that has finished opening. */
  const ready = !!doc || (!!book && sections > 0);
  const docKey = doc?.key ?? book?.key;
  /** Reading works on pages of the opened file, so use the one behind the page you are looking at. */
  const page = useApp((s) => s.pages[s.currentPage - 1]?.source ?? s.currentPage);
  const selection = useApp((s) => s.selection);
  const settings = useApp((s) => s.settings);
  const setRightTab = useApp((s) => s.setRightTab);
  const notify = useApp((s) => s.notify);
  const [from, setFrom] = useState(1);
  const ttsId = settings?.active.tts ?? null;
  const run = (p: Promise<unknown>) => p.catch((e) => notify(e instanceof Error ? e.message : String(e), "error"));

  useEffect(() => { if (ttsId) void R.loadVoices(); }, [ttsId]);
  useEffect(() => { void R.refreshCache(); }, []);
  useEffect(() => { if (ttsId && ready) void R.refreshCoverage(); }, [ttsId, docKey, ready]);
  useEffect(() => setFrom(page), [page]);

  const playing = r.status === "playing";
  const current = r.chunks[r.index];
  const pct = r.coverage && r.coverage.total ? Math.round((r.coverage.cached / r.coverage.total) * 100) : 0;

  if (!ttsId) {
    return (
      <div className="panel-pad">
        <div className="panel-title">Listen</div>
        <div className="callout">
          <strong>Choose a voice model to read aloud.</strong>
          <p>Link a folder with Piper voices (a .onnx file and its .onnx.json) and Vellum reads with them directly, with nothing else to install. Any speech server that speaks the OpenAI audio API (for example Kokoro) works too.</p>
          <button className="btn primary sm" onClick={() => setRightTab("models")}>Open models</button>
        </div>
      </div>
    );
  }

  return (
    <div className="panel-pad listen">
      <div className="panel-title">Listen</div>

      <div className="player">
        <div className="player-now">
          {current ? <><span className="num">{book && !doc ? "ch." : "p."} {current.page}</span> {current.text}</> : <span className="muted">Pick where to start below.</span>}
        </div>
        <div className="player-ctl">
          <button className="icon-btn" title="Previous sentence" disabled={!r.chunks.length} onClick={R.prev}><Icon name="prev" /></button>
          <button className="icon-btn big" title={playing ? "Pause" : "Play"} disabled={!r.chunks.length} aria-busy={r.status === "loading"} onClick={R.toggle}><Icon name={playing ? "pause" : "play"} size={22} /></button>
          <button className="icon-btn" title="Next sentence" disabled={!r.chunks.length} onClick={R.next}><Icon name="next" /></button>
          <button className="icon-btn" title="Stop" disabled={r.status === "idle"} onClick={R.stop}><Icon name="stop" /></button>
          <span className="num progress">{r.chunks.length ? `${r.index + 1} / ${r.chunks.length}` : ""}</span>
        </div>
        <div className="speeds" role="radiogroup" aria-label="Speed">
          {SPEEDS.map((s) => <button key={s} role="radio" aria-checked={r.speed === s} className={r.speed === s ? "on" : ""} onClick={() => R.setSpeed(s)}>{s}×</button>)}
        </div>
        {r.error && <div className="err">{r.error}</div>}
      </div>

      <label className="field">Voice
        <select value={r.voice ?? ""} onChange={(e) => void R.setVoice(e.target.value)}>
          {r.voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
        </select>
      </label>

      <div className="stack">
        <div className="label">Read</div>
        {book && !doc ? (
          <>
            <button className="btn" disabled={!ready} onClick={() => run(R.readPages(section + 1, section + 1))}>This chapter</button>
            <button className="btn" disabled={!selection} onClick={() => run(R.readText(selection, section + 1))}>Selected text</button>
            <button className="btn" disabled={!ready} onClick={() => run(R.readPages(section + 1))}>From this chapter on</button>
            <button className="btn" disabled={!ready} onClick={() => run(R.readPages(1))}>Whole book</button>
          </>
        ) : (
          <>
            <button className="btn" disabled={!doc} onClick={() => run(R.readPages(page, page))}>This page ({page})</button>
            <button className="btn" disabled={!selection} onClick={() => run(R.readText(selection, page))}>Selected text</button>
            <div className="row">
              <button className="btn grow" disabled={!doc} onClick={() => run(R.readPages(from))}>From page</button>
              <input className="num-in" type="number" min={1} max={doc?.numPages ?? 1} value={from} aria-label="Start page" onChange={(e) => setFrom(Math.max(1, Number(e.target.value) || 1))} />
            </div>
            <button className="btn" disabled={!doc} onClick={() => run(R.readPages(1))}>Whole document</button>
          </>
        )}
        <label className="check"><input type="checkbox" checked={r.follow} onChange={(e) => R.setFollow(e.target.checked)} /> Scroll along while reading</label>
      </div>

      <div className="stack">
        <div className="label">Saved audio</div>
        <p className="muted small">Audio is made once and stored on this computer. After that it plays instantly, at any speed.</p>
        {ready && r.coverage && (
          <>
            <div className="meter" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${pct}%` }} /></div>
            <div className="muted small num">{r.coverage.cached} of {r.coverage.total} sentences ready ({pct}%)</div>
          </>
        )}
        {r.render ? (
          <>
            <div className="meter" role="progressbar"><i style={{ width: `${(r.render.done / Math.max(1, r.render.total)) * 100}%` }} /></div>
            <div className="muted small num">Making audio: {r.render.done} of {r.render.total}</div>
            <button className="btn" onClick={() => run(R.cancelRender())}>Stop</button>
          </>
        ) : (
          <button className="btn" disabled={!ready || pct === 100} onClick={() => run(R.prerender())}>{pct === 100 ? `Whole ${book && !doc ? "book" : "document"} is ready` : `Make audio for the whole ${book && !doc ? "book" : "document"}`}</button>
        )}
        <div className="row">
          <button className="btn-text" disabled={!ready} onClick={() => void confirmDelete("the saved audio for this document", { verb: "Clear", detail: "It is made again the next time you listen." }).then((ok) => ok && run(R.clearCache(true)))}>Clear this document</button>
          <button className="btn-text danger" onClick={() => void confirmDelete("the saved audio for every document", { verb: "Clear", detail: "It is made again the next time you listen." }).then((ok) => ok && run(R.clearCache(false)))}>
            Clear all{r.cache ? ` (${mb(r.cache.totalBytes)})` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}
