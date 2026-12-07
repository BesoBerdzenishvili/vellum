// Browser-only stand-in for the Rust backend. Used when the app runs without the Tauri shell
// (plain `npm run dev`, UI tests, screenshots). Everything here is clearly labelled demo data.
// It supports opening local PDFs and browsing the UI; anything needing Rust rejects with a clear message.
import type { ModelsListing, RuntimeStatus, Settings } from "./types";

const files = new Map<string, ArrayBuffer>();
const listeners = new Map<string, Set<(p: unknown) => void>>();

const settings: Settings = {
  sources: [
    { id: "ollama", label: "Ollama", spec: { type: "ollama", baseUrl: "http://127.0.0.1:11434" } },
    { id: "lmstudio", label: "LM Studio", spec: { type: "lmStudio", baseUrl: "http://127.0.0.1:1234" } },
  ],
  active: { llm: null, tts: null, embedding: null, voice: null },
  runtime: { llamaServer: null, qpdf: null, ghostscript: null, tesseract: null },
  llamaContextSize: 8192,
  chatRetentionDays: 0,
};

// Saved chats live in memory in the browser preview.
const savedChats = new Map<string, Record<string, unknown>>();

export function previewRegister(name: string, data: ArrayBuffer): string {
  const key = `memory://${name}`;
  files.set(key, data);
  return key;
}

export function previewOn(event: string, handler: (p: unknown) => void) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(handler);
  return () => listeners.get(event)?.delete(handler);
}

export function previewEmit(event: string, payload: unknown) {
  listeners.get(event)?.forEach((h) => h(payload));
}

export function previewPick(multiple: boolean): Promise<string[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pdf,.epub,.mobi,.azw,.azw3,.fb2,.cbz";
    input.multiple = multiple;
    input.onchange = async () => {
      const out: string[] = [];
      for (const f of Array.from(input.files ?? [])) out.push(previewRegister(f.name, await f.arrayBuffer()));
      resolve(out);
    };
    input.oncancel = () => resolve([]);
    input.click();
  });
}

export function previewDrop(handler: (paths: string[]) => void) {
  const over = (e: DragEvent) => e.preventDefault();
  const drop = async (e: DragEvent) => {
    e.preventDefault();
    const out: string[] = [];
    for (const f of Array.from(e.dataTransfer?.files ?? [])) {
      if (/\.(pdf|epub|mobi|azw3?|fb2|cbz)$/i.test(f.name)) out.push(previewRegister(f.name, await f.arrayBuffer()));
    }
    if (out.length) handler(out);
  };
  window.addEventListener("dragover", over);
  window.addEventListener("drop", drop);
  return () => {
    window.removeEventListener("dragover", over);
    window.removeEventListener("drop", drop);
  };
}

const desktopOnly = (what: string) => new Error(`${what} needs the desktop app. This is the browser preview.`);

export async function previewCall<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = (v: unknown) => v as T;
  switch (cmd) {
    case "app_version":
      return r("preview");
    case "take_launch_files":
      return r([]);
    case "get_settings":
      return r(settings);
    case "list_models": {
      const l: ModelsListing = {
        models: [],
        errors: settings.sources.map((s) => ({ sourceId: s.id, message: "Not available in the browser preview." })),
      };
      return r(l);
    }
    case "runtime_status": {
      const s: RuntimeStatus = { qpdf: null, ghostscript: null, tesseract: null, llamaServer: null };
      return r(s);
    }
    case "ocr_available":
      return r(false);
    case "pdf_stat": {
      const f = files.get(args.path as string);
      if (!f) throw new Error("File not found in preview memory.");
      return r({ size: f.byteLength, modifiedMs: 0 });
    }
    case "pdf_read_range": {
      const f = files.get(args.path as string);
      if (!f) throw new Error("File not found in preview memory.");
      const start = args.start as number;
      return r(f.slice(start, start + (args.length as number)));
    }
    case "pdf_fingerprint": {
      const f = files.get(args.path as string);
      return r(`preview-${(args.path as string).length}-${f?.byteLength ?? 0}`);
    }
    case "pdf_session_base": {
      const f = files.get(args.path as string);
      if (!f) throw new Error("File not found in preview memory.");
      return r(previewRegister(`session-${Date.now()}-${(args.path as string).replace(/^memory:\/\//, "")}`, f.slice(0)));
    }
    case "pdf_session_drop":
      return r(undefined);
    case "pdf_save_annotations":
      return r({ outputPath: args.outputPath, written: (args.annots as unknown[]).length });
    case "sibling_path":
      return r((args.path as string).replace(/\.pdf$/i, `.${args.suffix}.pdf`));
    case "rag_index":
      return r({ chunks: 0, semantic: false, warning: null });
    case "rag_status":
      return r([]);
    case "chat_list":
      return r(
        [...savedChats.values()]
          .map((c) => ({ id: c.id, title: c.title, createdMs: c.createdMs, updatedMs: c.updatedMs as number, pinned: c.pinned, context: c.context, messageCount: (c.messages as unknown[]).length }))
          .sort((x, y) => y.updatedMs - x.updatedMs),
      );
    case "chat_load": {
      const c = savedChats.get(args.id as string);
      if (!c) throw new Error("This chat is no longer saved.");
      return r(c);
    }
    case "chat_save": {
      const c = args.record as Record<string, unknown>;
      savedChats.set(c.id as string, c);
      return r(undefined);
    }
    case "chat_delete": {
      let n = 0;
      for (const id of args.ids as string[]) if (savedChats.delete(id)) n++;
      return r(n);
    }
    case "chat_delete_all": {
      const n = savedChats.size;
      savedChats.clear();
      return r(n);
    }
    case "chat_count_older":
      return r(0);
    case "set_chat_retention":
      settings.chatRetentionDays = args.days as number;
      return r({ settings, removed: 0 });
    case "path_info":
      return r((args.paths as string[]).map((p) => ({ path: p, exists: files.has(p), isDir: false, size: files.get(p)?.byteLength ?? 0, kind: p.toLowerCase().endsWith(".pdf") ? "pdf" : null })));
    case "folder_scan":
      return r({ files: [], truncated: false });
    case "rag_drop":
    case "chat_cancel":
    case "tts_cancel":
    case "ocr_cancel":
      return r(undefined);
    case "tts_cache_stats":
      return r({ totalBytes: 0, totalFiles: 0, documents: 0 });
    case "tts_coverage":
      return r({ cached: 0, total: (args.chunks as string[]).length });
    case "tts_split":
      return r(((args.text as string).replace(/\s*\n\s*/g, " ").match(/.+?(?:[.!?]+["')\]]*(?=\s+[A-Z"(])|$)/g) ?? []).map((s) => s.trim()).filter(Boolean));
    default:
      throw desktopOnly(cmd.replace(/_/g, " "));
  }
}
