// The assistant's conversation: the open chat, the list of saved chats, and the files a chat may read.
//
// Chats are saved by Rust in the app's data folder (never inside a PDF). A chat reads only what is in its
// `context` list: documents, text files, pictures and folders the user added. Opening another PDF in the
// viewer does not change what an existing chat can read.
import { create } from "zustand";
import { api, EVENTS, type SourceRef } from "../lib/api";
import { answerUiRequest } from "../lib/agentTools";
import { basename, on, pickContextFiles, pickFolder } from "../lib/bridge";
import {
  fitHistory,
  kindOfPath,
  newChatId,
  stripImages,
  titleFrom,
} from "../lib/chats";
import { getAllText, getPageText, openPdf, renderToJpeg } from "../lib/pdf";
import type {
  ChatMessage,
  ChatMeta,
  ChatRecord,
  ContextItem,
  ToolCallView,
} from "../lib/types";
import { currentSourcePage, useApp } from "./app";

/** The chip that follows the open document while a new chat is still empty. */
const OPEN_DOC_ID = "open-doc";

interface ChatStore {
  /** null until the first message is sent: an empty chat is never saved. */
  chatId: string | null;
  title: string;
  pinned: boolean;
  createdMs: number;
  context: ContextItem[];
  /** Context items whose file could not be found, by item id. */
  missing: Record<string, boolean>;
  /** The user removed the open-document chip, so it stops coming back in this empty chat. */
  autoDocOff: boolean;
  messages: ChatMessage[];
  /** Raw OpenAI-style history sent to the model (user / assistant / tool). */
  history: unknown[];
  runId: string | null;
  /** What is being read right now, for the line under the messages. */
  status: string | null;
  attachPage: boolean;
  setAttachPage: (v: boolean) => void;
  chats: ChatMeta[];
  view: "chat" | "list";
  setView: (v: "chat" | "list") => void;
}

const EMPTY = {
  chatId: null as string | null,
  title: "",
  pinned: false,
  createdMs: 0,
  context: [] as ContextItem[],
  missing: {} as Record<string, boolean>,
  autoDocOff: false,
  messages: [] as ChatMessage[],
  history: [] as unknown[],
};

export const useChat = create<ChatStore>((set) => ({
  ...EMPTY,
  runId: null,
  status: null,
  attachPage: false,
  setAttachPage: (attachPage) => set({ attachPage }),
  chats: [],
  view: "chat",
  setView: (view) => set({ view }),
}));

const notify = (text: string, kind: "info" | "error" = "info") =>
  useApp.getState().notify(text, kind);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const itemId = () => `i${crypto.randomUUID().replace(/-/g, "")}`;

const patchLast = (fn: (m: ChatMessage) => ChatMessage) =>
  useChat.setState((s) => {
    const i = s.messages.length - 1;
    if (i < 0 || s.messages[i].role !== "assistant") return s;
    const messages = s.messages.slice();
    messages[i] = fn(messages[i]);
    return { messages };
  });

// ------------------------------------------------------------------ saving

let timer: ReturnType<typeof setTimeout> | null = null;
let saving: Promise<void> = Promise.resolve();
let saveFailureShown = false;

/** Save shortly after a change that is not a message (adding a file chip). */
export function persistSoon() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void persistNow(false), 500);
}

/** Save the open chat now. `touch` marks it as used just now, which moves it to the top of the list. */
export function persistNow(touch = false): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  saving = saving.then(() => saveOpenChat(touch));
  return saving;
}

async function saveOpenChat(touch: boolean) {
  const s = useChat.getState();
  if (!s.chatId || s.messages.length === 0) return;
  const known = s.chats.find((c) => c.id === s.chatId);
  const updatedMs = touch || !known ? Date.now() : known.updatedMs;
  const record: ChatRecord = {
    id: s.chatId,
    title: s.title || "New chat",
    createdMs: s.createdMs || updatedMs,
    updatedMs,
    pinned: s.pinned,
    context: s.context,
    messages: s.messages,
    history: stripImages(s.history),
  };
  try {
    await api.chatSave(record);
    saveFailureShown = false;
    const meta: ChatMeta = {
      id: record.id,
      title: record.title,
      createdMs: record.createdMs,
      updatedMs,
      pinned: record.pinned,
      context: record.context,
      messageCount: record.messages.length,
    };
    useChat.setState((st) => ({
      chats: [meta, ...st.chats.filter((c) => c.id !== meta.id)].sort(
        (a, b) => b.updatedMs - a.updatedMs,
      ),
    }));
  } catch (e) {
    if (!saveFailureShown)
      notify(`Could not save this chat: ${errText(e)}`, "error");
    saveFailureShown = true;
  }
}

export async function refreshChats() {
  try {
    useChat.setState({ chats: await api.chatList() });
  } catch (e) {
    console.error("chat list failed", e);
  }
}

// ------------------------------------------------------------------ the list: open, new, rename, pin, delete

function resetToEmpty() {
  useChat.setState({ ...EMPTY, attachPage: false, status: null, view: "chat" });
  syncOpenDocument();
}

export async function newChat() {
  if (useChat.getState().runId) return;
  await persistNow();
  resetToEmpty();
}

export async function openChat(id: string) {
  if (useChat.getState().runId) return;
  await persistNow();
  try {
    const r = await api.chatLoad(id);
    useChat.setState({
      chatId: r.id,
      title: r.title,
      pinned: r.pinned,
      createdMs: r.createdMs,
      context: r.context,
      missing: {},
      autoDocOff: true,
      // a reply that was still being written when the app closed is not running any more
      messages: r.messages.map((m) =>
        m.pending
          ? {
              ...m,
              pending: false,
              error:
                m.error ?? (m.text ? undefined : "This reply was interrupted."),
            }
          : m,
      ),
      history: r.history,
      attachPage: false,
      status: null,
      view: "chat",
    });
    void checkMissing();
  } catch (e) {
    notify(errText(e), "error");
    await refreshChats();
  }
}

async function patchSaved(
  id: string,
  patch: Partial<Pick<ChatRecord, "title" | "pinned">>,
) {
  const s = useChat.getState();
  if (id === s.chatId) {
    useChat.setState(patch);
    await persistNow(false);
    return;
  }
  const r = await api.chatLoad(id);
  await api.chatSave({ ...r, ...patch });
  await refreshChats();
}

export async function renameChat(id: string, title: string) {
  const t = title.trim();
  if (!t) return;
  try {
    await patchSaved(id, { title: t });
  } catch (e) {
    notify(errText(e), "error");
  }
}

export async function togglePin(id: string) {
  const pinned = !useChat.getState().chats.find((c) => c.id === id)?.pinned;
  try {
    await patchSaved(id, { pinned });
  } catch (e) {
    notify(errText(e), "error");
  }
}

export async function removeChats(ids: string[]) {
  try {
    await api.chatDelete(ids);
    const cur = useChat.getState().chatId;
    if (cur && ids.includes(cur)) resetToEmpty();
  } catch (e) {
    notify(errText(e), "error");
  }
  await refreshChats();
}

export async function removeAllChats() {
  try {
    await api.chatDeleteAll();
    resetToEmpty();
  } catch (e) {
    notify(errText(e), "error");
  }
  await refreshChats();
}

// ------------------------------------------------------------------ the files a chat may read

function addItems(items: Omit<ContextItem, "id">[]) {
  const s = useChat.getState();
  const next = s.context.slice();
  for (const it of items)
    if (!next.some((c) => c.path === it.path))
      next.push({ ...it, id: itemId() });
  if (next.length === s.context.length) return;
  useChat.setState({ context: next });
  if (s.chatId) persistSoon();
}

export function addFiles(paths: string[]) {
  const items: Omit<ContextItem, "id">[] = [];
  const skipped: string[] = [];
  for (const p of paths) {
    const kind = kindOfPath(p);
    if (kind) items.push({ kind, path: p, name: basename(p) });
    else skipped.push(basename(p));
  }
  if (skipped.length)
    notify(
      `Vellum cannot read ${skipped.join(", ")}. Add PDFs, text files or pictures.`,
    );
  addItems(items);
}

export async function pickAndAddFiles() {
  addFiles(await pickContextFiles());
}

export async function pickAndAddFolder() {
  const path = await pickFolder();
  if (path) addItems([{ kind: "folder", path, name: basename(path) }]);
}

export function addCurrentDocument() {
  const d = useApp.getState().doc;
  if (d) addItems([{ kind: "document", path: d.path, name: d.name }]);
}

export function removeContext(id: string) {
  const s = useChat.getState();
  useChat.setState({
    context: s.context.filter((c) => c.id !== id),
    autoDocOff: s.autoDocOff || id === OPEN_DOC_ID,
  });
  if (s.chatId) persistSoon();
}

/** While a new chat is empty, its first chip is the document you are looking at. Once you send, it stays put. */
export function syncOpenDocument() {
  const s = useChat.getState();
  if (s.chatId !== null || s.messages.length > 0) return;
  const d = useApp.getState().doc;
  const rest = s.context.filter((c) => c.id !== OPEN_DOC_ID);
  let next: ContextItem[] = rest;
  if (d && !s.autoDocOff && !rest.some((c) => c.path === d.path))
    next = [
      { id: OPEN_DOC_ID, kind: "document", path: d.path, name: d.name },
      ...rest,
    ];
  const unchanged =
    next.length === s.context.length &&
    next.every(
      (c, i) => c.id === s.context[i].id && c.path === s.context[i].path,
    );
  if (!unchanged) useChat.setState({ context: next });
}

export async function checkMissing() {
  const s = useChat.getState();
  if (s.context.length === 0) {
    useChat.setState({ missing: {} });
    return;
  }
  try {
    const info = await api.pathInfo(s.context.map((c) => c.path));
    const gone = new Set(info.filter((i) => !i.exists).map((i) => i.path));
    const open = useApp.getState().doc?.path;
    const missing: Record<string, boolean> = {};
    for (const c of s.context)
      if (gone.has(c.path) && c.path !== open) missing[c.id] = true;
    useChat.setState({ missing });
  } catch {
    /* the chips just will not show a warning */
  }
}

// ------------------------------------------------------------------ reading the files for search

const MAX_FOLDER_PDFS = 25;
const MAX_FOLDER_TEXT = 200;
const MAX_PAGES_PER_PDF = 400;

interface Prepared {
  sources: SourceRef[];
  grants: string[];
  /** Names shown to the model. */
  attached: string[];
  imagePaths: string[];
  notes: string[];
}

interface Job {
  key: string;
  name: string;
  path: string;
  kind: "pdf" | "text";
  isOpen: boolean;
}

const keyCache = new Map<string, string>();
async function keyOf(path: string): Promise<string> {
  const st = await api.pdfStat(path);
  const ck = `${path}|${st.size}|${st.modifiedMs}`;
  let k = keyCache.get(ck);
  if (!k) {
    k = await api.pdfFingerprint(path);
    keyCache.set(ck, k);
  }
  return k;
}

/** Files found inside attached folders, by lower-case name as the model cites them. Lets a citation open its file. */
const folderFiles: Record<string, string> = {};
export const citeFiles = () => folderFiles;

async function prepareContext(): Promise<Prepared> {
  const s = useChat.getState();
  const open = useApp.getState().doc;
  const notes: string[] = [];
  const jobs: Job[] = [];
  const imagePaths: string[] = [];
  const missing: Record<string, boolean> = {};
  const usable: ContextItem[] = [];

  let exists = new Map<string, boolean>();
  try {
    exists = new Map(
      (await api.pathInfo(s.context.map((c) => c.path))).map((i) => [
        i.path,
        i.exists,
      ]),
    );
  } catch {
    /* assume present */
  }

  for (const item of s.context) {
    const isOpen = open?.path === item.path;
    if (!isOpen && exists.get(item.path) === false) {
      missing[item.id] = true;
      notes.push(`${item.name} was moved or deleted, so it was skipped.`);
      continue;
    }
    usable.push(item);
    try {
      if (item.kind === "document") {
        jobs.push({
          key: isOpen && open ? open.key : await keyOf(item.path),
          name: item.name,
          path: item.path,
          kind: "pdf",
          isOpen,
        });
      } else if (item.kind === "file") {
        jobs.push({
          key: await keyOf(item.path),
          name: item.name,
          path: item.path,
          kind: "text",
          isOpen: false,
        });
      } else if (item.kind === "image") {
        imagePaths.push(item.path);
      } else {
        const scan = await api.folderScan(item.path);
        const texts = scan.files.filter((f) => f.kind === "text");
        const pdfs = scan.files.filter((f) => f.kind === "pdf");
        if (texts.length > MAX_FOLDER_TEXT)
          notes.push(
            `Only the first ${MAX_FOLDER_TEXT} text files in ${item.name} are searched.`,
          );
        if (pdfs.length > MAX_FOLDER_PDFS)
          notes.push(
            `Only the first ${MAX_FOLDER_PDFS} PDFs in ${item.name} are searched. Add the others one by one, or use a smaller folder.`,
          );
        if (scan.truncated)
          notes.push(
            `${item.name} has more files than Vellum lists; the rest are ignored.`,
          );
        for (const f of [
          ...texts.slice(0, MAX_FOLDER_TEXT),
          ...pdfs.slice(0, MAX_FOLDER_PDFS),
        ]) {
          const name = `${item.name}/${f.name}`;
          folderFiles[name.toLowerCase()] = f.path;
          jobs.push({
            key: await keyOf(f.path),
            name,
            path: f.path,
            kind: f.kind === "pdf" ? "pdf" : "text",
            isOpen: open?.path === f.path,
          });
        }
      }
    } catch (e) {
      notes.push(`Could not read ${item.name}: ${errText(e)}`);
    }
  }
  useChat.setState({ missing });

  // Read what has not been read yet. Files that were read before are kept in memory by Rust.
  const unique = [...new Map(jobs.map((j) => [j.key, j])).values()];
  let have = new Set<string>();
  try {
    have = new Set(await api.ragStatus(unique.map((j) => j.key)));
  } catch {
    /* index everything */
  }
  const failed = new Set<string>();
  const pending = unique.filter((j) => !have.has(j.key));
  let warned = false;
  for (const [n, job] of pending.entries()) {
    const label = `Reading ${job.name}${pending.length > 1 ? ` (${n + 1} of ${pending.length})` : ""}`;
    useChat.setState({ status: label });
    try {
      let chunks = 0;
      let warning: string | null = null;
      if (job.kind === "text") {
        const r = await api.ragIndexFile(job.path);
        chunks = r.status.chunks;
        warning = r.status.warning;
      } else if (job.isOpen && open) {
        const pages = await getAllText(open.proxy, (p) =>
          useChat.setState({
            status: `${label}: page ${p} of ${open.numPages}`,
          }),
        );
        const r = await api.ragIndex(
          job.key,
          pages.map((p) => ({ page: p.page, text: p.text })),
        );
        chunks = r.chunks;
        warning = r.warning;
      } else {
        const { doc } = await openPdf(job.path);
        try {
          const last = Math.min(doc.numPages, MAX_PAGES_PER_PDF);
          const pages: { page: number; text: string }[] = [];
          for (let p = 1; p <= last; p++) {
            pages.push({ page: p, text: (await getPageText(doc, p)).text });
            useChat.setState({ status: `${label}: page ${p} of ${last}` });
          }
          if (doc.numPages > last)
            notes.push(
              `${job.name} has ${doc.numPages} pages; only the first ${last} are searched.`,
            );
          const r = await api.ragIndex(job.key, pages);
          chunks = r.chunks;
          warning = r.warning;
        } finally {
          void doc.loadingTask.destroy();
        }
      }
      if (warning && !warned) {
        warned = true;
        notes.push(warning);
      }
      if (chunks === 0)
        notes.push(
          job.kind === "pdf"
            ? `${job.name} has no selectable text. Run Scan cleanup & OCR so the assistant can read it.`
            : `${job.name} is empty.`,
        );
    } catch (e) {
      failed.add(job.key);
      notes.push(`Could not read ${job.name}: ${errText(e)}`);
    }
  }
  useChat.setState({ status: null });

  return {
    sources: unique
      .filter((j) => !failed.has(j.key))
      .map((j) => ({ key: j.key, name: j.name })),
    grants: usable.map((c) => c.path),
    attached: usable.map((c) =>
      c.kind === "folder" ? `${c.name}/ (folder)` : c.name,
    ),
    imagePaths,
    notes,
  };
}

/** A picture, scaled down so it is not enormous, as a JPEG data URL. */
async function imageDataUrl(path: string): Promise<string> {
  const { size } = await api.pdfStat(path);
  if (size > 25 * 1024 * 1024) throw new Error("it is larger than 25 MB");
  const ext = path.split(".").pop()?.toLowerCase();
  const type =
    ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
  const bmp = await createImageBitmap(
    new Blob([await api.pdfReadRange(path, 0, size)], { type }),
  );
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bmp.width * scale));
  c.height = Math.max(1, Math.round(bmp.height * scale));
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("the picture could not be drawn");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL("image/jpeg", 0.85);
}

// ------------------------------------------------------------------ events from Rust

let wired = false;
export async function initChatEvents() {
  if (wired) return;
  wired = true;
  await on<{
    runId: string;
    kind: "text" | "thinking" | "replace";
    text: string;
  }>(EVENTS.aiDelta, (p) => {
    if (p.runId !== useChat.getState().runId) return;
    patchLast((m) =>
      p.kind === "thinking"
        ? { ...m, thinking: (m.thinking ?? "") + p.text }
        : p.kind === "replace"
          ? { ...m, text: p.text }
          : { ...m, text: m.text + p.text },
    );
  });
  await on<{
    runId: string;
    callId: string;
    name: string;
    args: unknown;
    status: ToolCallView["status"];
    result?: { message?: string; outputPath?: string };
    error?: string;
  }>(EVENTS.aiTool, (p) => {
    if (p.runId !== useChat.getState().runId) return;
    patchLast((m) => {
      const tools = (m.tools ?? []).slice();
      const view: ToolCallView = {
        callId: p.callId,
        name: p.name,
        args: p.args,
        status: p.status,
        message: p.result?.message,
        outputPath: p.result?.outputPath,
        error: p.error,
      };
      const i = tools.findIndex((t) => t.callId === p.callId);
      if (i >= 0) tools[i] = view;
      else tools.push(view);
      return { ...m, tools };
    });
  });
  await on<{
    runId: string;
    callId: string;
    name: string;
    args: Record<string, unknown>;
  }>(EVENTS.aiUi, (p) => {
    if (p.runId === useChat.getState().runId) void answerUiRequest(p);
  });
  await on<{
    runId: string;
    messages?: unknown[];
    error?: string;
    cancelled?: boolean;
  }>(EVENTS.aiDone, (p) => {
    if (p.runId !== useChat.getState().runId) return;
    patchLast((m) => ({
      ...m,
      pending: false,
      error: p.error,
      text: m.text || (p.cancelled ? "Stopped." : m.text),
    }));
    // Pictures were only needed for this turn; keep a note in their place.
    useChat.setState((s) => ({
      runId: null,
      history: stripImages(
        p.messages ? [...s.history, ...p.messages] : s.history,
      ),
    }));
    void persistNow(true);
  });
  await on<{ docKey: string; done: number; total: number }>(
    EVENTS.ragProgress,
    (p) => {
      useChat.setState({
        status: `Building the search index: ${p.done} of ${p.total}`,
      });
    },
  );
  useApp.subscribe((s, prev) => {
    if (s.doc?.path !== prev.doc?.path) syncOpenDocument();
  });
  syncOpenDocument();
  await refreshChats();
}

// ------------------------------------------------------------------ sending

let counter = 0;
const mid = () => `m${Date.now().toString(36)}${counter++}`;

export async function sendMessage(text: string) {
  const app = useApp.getState();
  const chat = useChat.getState();
  if (chat.runId || !text.trim()) return;
  const d = app.doc;
  const mode = app.mode;

  const userMsg: ChatMessage = { id: mid(), role: "user", text, mode };
  const botMsg: ChatMessage = {
    id: mid(),
    role: "assistant",
    text: "",
    pending: true,
    mode,
  };
  const runId = `run-${Date.now().toString(36)}`;
  useChat.setState((s) => ({
    messages: [...s.messages, userMsg, botMsg],
    runId,
    chatId: s.chatId ?? newChatId(),
    createdMs: s.createdMs || Date.now(),
    title: s.title || titleFrom(text),
    // from now on the chip names its document for good instead of following the viewer
    context: s.context.map((c) =>
      c.id === OPEN_DOC_ID ? { ...c, id: itemId() } : c,
    ),
  }));
  void persistNow(true);

  try {
    const prep = await prepareContext();
    if (prep.notes.length)
      notify(
        prep.notes.slice(0, 3).join(" ") +
          (prep.notes.length > 3 ? ` (and ${prep.notes.length - 3} more)` : ""),
      );

    const parts: unknown[] = [];
    if (d && useChat.getState().attachPage) {
      const page = await d.proxy.getPage(currentSourcePage());
      parts.push({
        type: "image_url",
        image_url: { url: await renderToJpeg(page, 1.5, 0.8) },
      });
    }
    if (prep.imagePaths.length) {
      const st = useApp.getState();
      const vision =
        st.models?.models.find((m) => m.id === st.settings?.active.llm)
          ?.vision ?? false;
      if (!vision) {
        notify(
          "The chosen model cannot look at pictures, so the attached pictures were left out. Pick a vision model under Models to use them.",
        );
      } else {
        for (const p of prep.imagePaths) {
          try {
            parts.push({
              type: "image_url",
              image_url: { url: await imageDataUrl(p) },
            });
          } catch (e) {
            notify(`Could not read ${basename(p)}: ${errText(e)}`);
          }
        }
      }
    }
    const content: unknown = parts.length
      ? [{ type: "text", text }, ...parts]
      : text;
    const history = [...useChat.getState().history, { role: "user", content }];
    useChat.setState({ history });
    const ctxTokens = useApp.getState().settings?.llamaContextSize ?? 8192;
    await api.chatSend({
      runId,
      mode,
      messages: fitHistory(history, Math.max(12_000, ctxTokens * 2)),
      doc: d
        ? {
            name: d.name,
            pageCount: d.numPages,
            currentPage: currentSourcePage(),
            selection: app.selection || null,
            path: d.path,
            attached: prep.attached,
          }
        : { attached: prep.attached },
      docKey: d?.key ?? null,
      sources: prep.sources,
      grants: prep.grants,
    });
  } catch (e) {
    patchLast((m) => ({ ...m, pending: false, error: errText(e) }));
    useChat.setState({ runId: null, status: null });
    void persistNow(false);
  }
}

export async function stopMessage() {
  const id = useChat.getState().runId;
  if (id) await api.chatCancel(id);
}
