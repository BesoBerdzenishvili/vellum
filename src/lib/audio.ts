// Reader: plays a document aloud one chunk at a time, prefetching ahead. Audio comes from Rust, which caches
// every generated chunk on disk, so a document is synthesised once and replays instantly at any speed.
import { create } from "zustand";
import { api, type CacheStats, type Voice } from "./api";
import { getPageText } from "./pdf";
import { currentSourcePage, useApp } from "../store/app";
import { useBook } from "../store/book";

/** `page` is the PDF page, or for an ebook the 1-based section (chapter). */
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

/** Bumped whenever the queue or the playback session changes. Every async step remembers the value it started with
 *  and gives up when it no longer matches, so late answers can never touch a newer queue. */
let session = 0;
/** The user pressed Pause (or paused between sentences) and has not resumed. A load that finishes later must not start sound. */
let userPaused = false;
/** Which chunk is loaded into the audio element, so Resume can carry on without fetching again. -1 when none. */
let loadedIndex = -1;
/** True while our own code swaps the audio source, so the element's own events are not mistaken for the user. */
let switching = false;
/** The document the queue was made from. Chunks are cached under it, whichever tab is in front later. */
let queueKey: string | null = null;

/** The PDF or ebook in front, as far as reading aloud is concerned. */
function activeTarget(): { key: string; kind: "pdf" | "book" } | null {
  const s = useApp.getState();
  if (s.doc) return { key: s.doc.key, kind: "pdf" };
  if (s.book) return { key: s.book.key, kind: "book" };
  return null;
}

function activeDocKey(): string {
  const t = activeTarget();
  if (!t) throw new Error("No document is open.");
  return t.key;
}

const inQueue = (i: number) => Number.isInteger(i) && i >= 0 && i < get().chunks.length;

/** Audio for chunk `i`. Only chunks that exist are ever asked for. */
function fetchUrl(i: number): Promise<string> {
  let p = urls.get(i);
  if (!p) {
    const { chunks, voice } = get();
    const c = chunks[i];
    if (!c) return Promise.reject(new Error("That part of the text is not in the queue."));
    p = api.ttsChunk(queueKey ?? activeDocKey(), c.text, voice ?? undefined).then((buf) => URL.createObjectURL(new Blob([buf], { type: "audio/wav" })));
    urls.set(i, p);
    // Forget a failed fetch so it can be tried again, but never a newer fetch for the same index.
    const mine = p;
    p.catch(() => { if (urls.get(i) === mine) urls.delete(i); });
  }
  return p;
}

/** Warm the next two chunks, if there are that many. */
function prefetch(from: number, my: number) {
  for (const k of [from + 1, from + 2]) {
    if (my !== session || !inQueue(k)) return;
    fetchUrl(k).catch(() => {});
  }
}

function dropUrls() {
  for (const p of urls.values()) p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
  urls.clear();
}

/** Status that respects the user's pause: nothing flips a paused player back to loading or playing. */
function setStatus(status: ReaderStore["status"]) {
  set({ status: userPaused && (status === "loading" || status === "playing") ? "paused" : status });
}

function unload() {
  switching = true;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  switching = false;
  loadedIndex = -1;
}

/** The queue is finished (or cannot go on): back to idle, ready for a new reading. */
function finish(error: string | null = null) {
  session++;
  userPaused = false;
  unload();
  dropUrls();
  set({ status: "idle", index: 0, error });
}

async function playIndex(i: number, my = session) {
  if (my !== session) return;
  if (i >= get().chunks.length) { finish(); return; } // the last chunk ended: finish cleanly
  if (!inQueue(i)) return;
  const chunk = get().chunks[i];
  set({ index: i, error: null });
  setStatus("loading");
  try {
    const url = await fetchUrl(i);
    if (my !== session) return;
    switching = true;
    audio.src = url;
    audio.playbackRate = get().speed;
    switching = false;
    loadedIndex = i;
    if (userPaused) { setStatus("paused"); return; } // paused while this was loading: it waits, loaded, for Resume
    await audio.play();
    if (my !== session) return;
    if (userPaused) { audio.pause(); setStatus("paused"); return; } // Pause landed while play() was starting
    setStatus("playing");
    // Follow along only in the document the text came from.
    if (get().follow && activeTarget()?.key === queueKey) {
      if (useApp.getState().doc) { if (chunk.page !== currentSourcePage()) useApp.getState().gotoSource(chunk.page); }
      else useBook.getState().reveal?.(chunk.page - 1, chunk.text);
    }
    prefetch(i, my);
    // free what we are done with
    for (const [k, p] of urls) if (k < i - 1) { p.then((u) => URL.revokeObjectURL(u)).catch(() => {}); urls.delete(k); }
  } catch (e) {
    switching = false;
    if (my !== session) return;
    // pause() during play() rejects with AbortError. That is the user's doing, not a failure.
    if (userPaused && e instanceof DOMException && e.name === "AbortError") { setStatus("paused"); return; }
    userPaused = false;
    set({ status: "idle", error: e instanceof Error ? e.message : String(e) });
  }
}

if (audio) {
  audio.addEventListener("ended", () => {
    if (get().status === "idle") return;
    void playIndex(get().index + 1);
  });
  // The element is the truth about sound. If it starts while the user has paused, stop it again; if it stops without
  // the user (a media key, a device removed), the player says paused too.
  audio.addEventListener("playing", () => {
    if (switching) return;
    if (userPaused) { audio.pause(); return; }
    if (get().status !== "idle") set({ status: "playing" });
  });
  audio.addEventListener("pause", () => {
    if (switching || audio.ended || get().status !== "playing") return;
    userPaused = true;
    set({ status: "paused" });
  });
  audio.addEventListener("error", () => {
    if (switching || !audio.getAttribute("src")) return;
    finish("The audio could not be played. Try again, or choose another voice.");
  });
}

/** The text of a page (PDF) or section (ebook), `n` counted from 1. */
async function textOf(n: number): Promise<string> {
  const s = useApp.getState();
  if (s.doc) return (await getPageText(s.doc.proxy, n)).text;
  const b = useBook.getState();
  return b.text ? b.text(n - 1) : "";
}

/** How many pages (PDF) or sections (ebook) the document in front has. */
export function unitCount(): number {
  const s = useApp.getState();
  return s.doc ? s.doc.numPages : s.book ? useBook.getState().sections : 0;
}

export async function buildChunks(fromPage: number, toPage: number): Promise<Chunk[]> {
  if (!activeTarget()) throw new Error("No document is open.");
  const out: Chunk[] = [];
  // A sentence can run over a page break. The unfinished last piece of a page is carried to the next page so it is
  // spoken as one sentence (it keeps the page where it started).
  let carry = "";
  let carryPage = 0;
  const endsSentence = (t: string) => /[.!?…。！？]["'”’)\]»」』]*$/.test(t);
  const last = Math.min(unitCount(), toPage);
  for (let p = Math.max(1, fromPage); p <= last; p++) {
    const text = (await textOf(p)).trim();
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

/** Read pages of the open PDF, or sections of the open ebook. */
export async function readPages(fromPage: number, toPage?: number) {
  if (!activeTarget()) throw new Error("No document is open.");
  await start(await buildChunks(fromPage, toPage ?? unitCount()));
}

export async function readText(text: string, page: number) {
  const parts = await api.ttsSplit(text);
  await start(parts.map((t) => ({ text: t, page })));
}

async function start(chunks: Chunk[]) {
  if (!chunks.length) throw new Error("There is no text to read here. If this is a scan, run Scan cleanup & OCR first.");
  const key = activeDocKey();
  finish();
  const my = session; // finish() bumped it: nothing from before can touch this queue
  queueKey = key;
  set({ chunks, index: 0, error: null });
  await playIndex(0, my);
}

export function pause() {
  if (get().status === "idle") return;
  userPaused = true;
  audio.pause();
  set({ status: "paused" });
}

export function resume() {
  if (get().status !== "paused") return;
  userPaused = false;
  const i = get().index;
  if (loadedIndex === i && audio.getAttribute("src")) {
    // Same sentence, same position: just continue.
    const my = session;
    setStatus("playing");
    audio.play().catch((e) => {
      if (my !== session || userPaused) return;
      set({ status: "idle", error: e instanceof Error ? e.message : String(e) });
    });
  } else {
    // Nothing loaded yet (paused while loading). A new run replaces the pending one, so two never overlap.
    void playIndex(i, ++session);
  }
}

export function toggle() { const s = get().status; if (s === "playing" || s === "loading") pause(); else if (s === "paused") resume(); }

export function stop() {
  session++;
  userPaused = false;
  unload();
  dropUrls();
  set({ status: "idle", index: 0 });
}

function jump(to: number) {
  const n = get().chunks.length;
  if (!n || get().status === "idle") return;
  userPaused = false;
  const my = ++session; // anything still loading belongs to the old position
  unload();
  void playIndex(Math.min(n - 1, Math.max(0, to)), my);
}
export function next() { jump(get().index + 1); }
export function prev() { jump(get().index - 1); }

export function setSpeed(speed: number) {
  set({ speed });
  if (audio) { audio.defaultPlaybackRate = speed; audio.playbackRate = speed; }
}
export function setFollow(follow: boolean) { set({ follow }); }

export async function setVoice(voice: string) {
  set({ voice });
  void refreshCoverage();
  const { status, index } = get();
  if (status === "idle") return;
  // Same sentence in the new voice. A paused player stays paused.
  const my = ++session;
  unload();
  dropUrls();
  await playIndex(index, my);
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
  const d = activeTarget();
  if (!d) return;
  try {
    const chunks = (await buildChunks(1, unitCount())).map((c) => c.text);
    set({ coverage: chunks.length ? await api.ttsCoverage(d.key, chunks, get().voice ?? undefined) : null });
  } catch { set({ coverage: null }); }
}

/** Generate audio for the whole document in the background so playback is instant afterwards. */
export async function prerender() {
  const d = activeTarget();
  if (!d) return;
  const chunks = (await buildChunks(1, unitCount())).map((c) => c.text);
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
  const d = activeTarget();
  await api.ttsCacheClear(thisDocument ? d?.key : undefined);
  await Promise.all([refreshCache(), refreshCoverage()]);
}

// Closing the document the queue came from ends the reading. Switching to another tab does not: you can listen while you look elsewhere.
useApp.subscribe((st) => {
  if (queueKey && get().status !== "idle" && !st.tabs.some((t) => t.key === queueKey)) stop();
});
