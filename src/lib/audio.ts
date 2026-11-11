// Reader: plays a document aloud one chunk at a time, prefetching ahead. Audio comes from Rust, which caches
// every generated chunk on disk, so a document is synthesised once and replays instantly at any speed.
import { create } from "zustand";
import { api, type CacheStats, type Voice } from "./api";
import { getPageText } from "./pdf";
import { currentSourcePage, useApp } from "../store/app";

export interface Chunk { text: string; page: number }

interface ReaderStore {
  status: "idle" | "loading" | "playing" | "paused";
  chunks: Chunk[];
  index: number;
  speed: number;
  voice: string | null;
  voices: Voice[];
  follow: boolean;
  error: string | null;
  coverage: { cached: number; total: number } | null;
  render: { runId: string; done: number; total: number } | null;
  cache: CacheStats | null;
}

export const useReader = create<ReaderStore>(() => ({
  status: "idle", chunks: [], index: 0, speed: 1, voice: null, voices: [], follow: true, error: null, coverage: null, render: null, cache: null,
}));

const set = useReader.setState;
const get = useReader.getState;

const audio = typeof Audio !== "undefined" ? new Audio() : (null as unknown as HTMLAudioElement);
if (audio) audio.preservesPitch = true;
const urls = new Map<number, Promise<string>>();
let session = 0; // bumped whenever the queue is replaced, so stale async work is ignored

function docKey(): string {
  const d = useApp.getState().doc;
  if (!d) throw new Error("No document is open.");
  return d.key;
}

function fetchUrl(i: number): Promise<string> {
  let p = urls.get(i);
  if (!p) {
    const { chunks, voice } = get();
    const c = chunks[i];
    p = api.ttsChunk(docKey(), c.text, voice ?? undefined).then((buf) => URL.createObjectURL(new Blob([buf], { type: "audio/wav" })));
    urls.set(i, p);
    p.catch(() => urls.delete(i));
  }
  return p;
}

function dropUrls() {
  for (const p of urls.values()) p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
  urls.clear();
}

async function playIndex(i: number, my = session) {
  const { chunks } = get();
  if (i >= chunks.length) { stop(); return; }
  set({ index: i, status: "loading", error: null });
  try {
    const url = await fetchUrl(i);
    if (my !== session) return;
    audio.src = url;
    audio.playbackRate = get().speed;
    await audio.play();
    set({ status: "playing" });
    if (get().follow) {
      const page = chunks[i].page; // a page of the opened file
      if (page !== currentSourcePage()) useApp.getState().gotoSource(page);
    }
    fetchUrl(i + 1).catch(() => {});
    fetchUrl(i + 2).catch(() => {});
    // free what we are done with
    for (const [k, p] of urls) if (k < i - 1) { p.then((u) => URL.revokeObjectURL(u)).catch(() => {}); urls.delete(k); }
  } catch (e) {
    if (my !== session) return;
    set({ status: "idle", error: e instanceof Error ? e.message : String(e) });
  }
}

if (audio) audio.addEventListener("ended", () => { void playIndex(get().index + 1); });

export async function buildChunks(fromPage: number, toPage: number): Promise<Chunk[]> {
  const d = useApp.getState().doc;
  if (!d) throw new Error("No document is open.");
  const out: Chunk[] = [];
  // A sentence can run over a page break. The unfinished last piece of a page is carried to the next page so it is
  // spoken as one sentence (it keeps the page where it started).
  let carry = "";
  let carryPage = 0;
  const endsSentence = (t: string) => /[.!?…。！？]["'”’)\]»」』]*$/.test(t);
  const last = Math.min(d.numPages, toPage);
  for (let p = Math.max(1, fromPage); p <= last; p++) {
    const text = (await getPageText(d.proxy, p)).text.trim();
    if (!text && !carry) continue;
    const parts = await api.ttsSplit(carry ? `${carry} ${text}` : text);
    const startPage = carry ? carryPage : p;
    carry = "";
    if (p < last && parts.length && !endsSentence(parts[parts.length - 1])) {
      carry = parts.pop()!;
      carryPage = parts.length ? p : startPage;
    }
    parts.forEach((t, i) => out.push({ text: t, page: i === 0 ? startPage : p }));
  }
  if (carry) out.push({ text: carry, page: carryPage });
  return out;
}

export async function readPages(fromPage: number, toPage?: number) {
  const d = useApp.getState().doc;
  if (!d) throw new Error("No document is open.");
  await start(await buildChunks(fromPage, toPage ?? d.numPages));
}

export async function readText(text: string, page: number) {
  const parts = await api.ttsSplit(text);
  await start(parts.map((t) => ({ text: t, page })));
}

async function start(chunks: Chunk[]) {
  if (!chunks.length) throw new Error("There is no text to read here. If this is a scan, run Scan cleanup & OCR first.");
  stop();
  const my = ++session;
  set({ chunks, index: 0, error: null, status: "loading" });
  await playIndex(0, my);
}

export function pause() { audio.pause(); set({ status: "paused" }); }
export function resume() { if (get().status === "paused") { void audio.play(); set({ status: "playing" }); } }
export function toggle() { const s = get().status; if (s === "playing") pause(); else if (s === "paused") resume(); }
export function stop() {
  session++;
  audio.pause();
  audio.removeAttribute("src");
  dropUrls();
  set({ status: "idle", index: 0 });
}
export function next() { if (get().chunks.length) { session++; void playIndex(Math.min(get().chunks.length - 1, get().index + 1)); } }
export function prev() { if (get().chunks.length) { session++; void playIndex(Math.max(0, get().index - 1)); } }
export function setSpeed(speed: number) { set({ speed }); if (audio) audio.playbackRate = speed; }
export function setFollow(follow: boolean) { set({ follow }); }

export async function setVoice(voice: string) {
  set({ voice });
  void refreshCoverage();
  if (get().status === "playing" || get().status === "paused") { const i = get().index; session++; dropUrls(); await playIndex(i); }
}

export async function loadVoices() {
  try {
    const voices = await api.ttsVoices();
    set({ voices, voice: get().voice ?? voices[0]?.id ?? null, error: null });
  } catch (e) {
    set({ voices: [], error: e instanceof Error ? e.message : String(e) });
  }
}

export async function refreshCache() { try { set({ cache: await api.ttsCacheStats() }); } catch { /* preview */ } }

export async function refreshCoverage() {
  const d = useApp.getState().doc;
  if (!d) return;
  try {
    const chunks = (await buildChunks(1, d.numPages)).map((c) => c.text);
    set({ coverage: await api.ttsCoverage(d.key, chunks, get().voice ?? undefined) });
  } catch { set({ coverage: null }); }
}

/** Generate audio for the whole document in the background so playback is instant afterwards. */
export async function prerender() {
  const d = useApp.getState().doc;
  if (!d) return;
  const chunks = (await buildChunks(1, d.numPages)).map((c) => c.text);
  if (!chunks.length) throw new Error("There is no text to read in this document.");
  const runId = `tts-${Date.now()}`;
  set({ render: { runId, done: 0, total: chunks.length }, error: null });
  await api.ttsPrerender(runId, d.key, chunks, get().voice ?? undefined);
}

export async function cancelRender() {
  const r = get().render;
  if (r) await api.ttsCancel(r.runId);
}

export function onRenderProgress(p: { runId: string; done: number; total: number; finished: boolean; cancelled?: boolean; error?: string | null }) {
  const r = get().render;
  if (!r || r.runId !== p.runId) return;
  if (p.finished || p.cancelled || p.error) {
    set({ render: null, error: p.error ?? null });
    void refreshCoverage();
    void refreshCache();
  } else set({ render: { ...r, done: p.done, total: p.total } });
}

export async function clearCache(thisDocument: boolean) {
  const d = useApp.getState().doc;
  await api.ttsCacheClear(thisDocument ? d?.key : undefined);
  await Promise.all([refreshCache(), refreshCoverage()]);
}
