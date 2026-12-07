// The only module that talks to Tauri. In a plain browser (npm run dev without the desktop shell)
// it falls back to a small in-memory preview so the UI can be developed and screenshot-tested.
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function message(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri) {
    const { previewCall } = await import("./preview");
    return previewCall<T>(cmd, args);
  }
  try {
    return await tauriInvoke<T>(cmd, args);
  } catch (e) {
    throw new Error(message(e));
  }
}

export async function on<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn> {
  if (!isTauri) {
    const { previewOn } = await import("./preview");
    return previewOn(event, handler as (p: unknown) => void);
  }
  return tauriListen<T>(event, (e) => handler(e.payload));
}

/**
 * Runs `allowClose` when you try to close the window; the window closes only if it answers true.
 * In a plain browser there is no window to hold back, so App uses the browser's own leave-page warning there.
 */
export async function onWindowClose(allowClose: () => Promise<boolean>): Promise<() => void> {
  if (!isTauri) return () => {};
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  return win.onCloseRequested(async (event) => {
    event.preventDefault();
    if (await allowClose()) await win.destroy();
  });
}

export async function pickPdfs(multiple: boolean): Promise<string[]> {
  if (!isTauri) {
    const { previewPick } = await import("./preview");
    return previewPick(multiple);
  }
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple, filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

/** Everything Vellum can open: PDFs and ebooks. */
export const EBOOK_EXTENSIONS = ["epub", "mobi", "azw", "azw3", "kf8", "fb2", "fbz", "cbz"];
export const OPEN_EXTENSIONS = ["pdf", ...EBOOK_EXTENSIONS];
export const isEbookPath = (p: string) => EBOOK_EXTENSIONS.includes((p.split(".").pop() ?? "").toLowerCase()) || /\.fb2\.zip$/i.test(p);
export const isOpenablePath = (p: string) => OPEN_EXTENSIONS.includes((p.split(".").pop() ?? "").toLowerCase());

/** The Open dialog: PDFs and ebooks together, or either on its own. */
export async function pickDocuments(multiple: boolean): Promise<string[]> {
  if (!isTauri) {
    const { previewPick } = await import("./preview");
    return previewPick(multiple);
  }
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({
    multiple,
    filters: [
      { name: "PDFs and ebooks", extensions: OPEN_EXTENSIONS },
      { name: "PDF", extensions: ["pdf"] },
      { name: "Ebooks", extensions: EBOOK_EXTENSIONS },
    ],
  });
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

export async function pickFolder(): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ directory: true, multiple: false });
  return typeof r === "string" ? r : null;
}

/** Files a chat can read: PDFs, text files and pictures. */
export const CONTEXT_EXTENSIONS = ["pdf", "txt", "md", "markdown", "csv", "tsv", "json", "log", "xml", "html", "htm", "yaml", "yml", "toml", "ini", "srt", "vtt", "tex", "png", "jpg", "jpeg", "webp"];

export async function pickContextFiles(): Promise<string[]> {
  if (!isTauri) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: true, filters: [{ name: "Documents, text and pictures", extensions: CONTEXT_EXTENSIONS }] });
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

export async function pickModelFile(): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: false, filters: [{ name: "Model files", extensions: ["gguf", "onnx"] }] });
  return typeof r === "string" ? r : null;
}

export async function pickSavePath(defaultPath: string, ext: string, name: string): Promise<string | null> {
  if (!isTauri) return defaultPath;
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({ defaultPath, filters: [{ name, extensions: [ext] }] });
}

/** Files dropped onto the window. Desktop gives real paths; the browser preview gives in-memory files. */
export async function onFileDrop(handler: (paths: string[]) => void): Promise<UnlistenFn> {
  if (!isTauri) {
    const { previewDrop } = await import("./preview");
    return previewDrop(handler);
  }
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  return getCurrentWebview().onDragDropEvent((e) => {
    if (e.payload.type === "drop") handler(e.payload.paths.filter(isOpenablePath));
  });
}

export function basename(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** Open a web or mail link in the system's default app. */
export async function openExternal(url: string): Promise<void> {
  if (!isTauri) { window.open(url, "_blank", "noopener,noreferrer"); return; }
  await call<void>("open_url", { url });
}

/** Whether the window fills the screen. */
export async function isFullscreen(): Promise<boolean> {
  if (!isTauri) return !!document.fullscreenElement;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow().isFullscreen();
}

/** Fills the screen, or goes back to a normal window. Returns the new state. */
/** The window's title bar text. Best effort: the in-page title is the one people read. */
export async function setWindowTitle(title: string): Promise<void> {
  document.title = title;
  if (!isTauri) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTitle(title);
  } catch { /* no permission or no window */ }
}

export async function setFullscreen(on: boolean): Promise<boolean> {
  if (!isTauri) {
    if (on) await document.documentElement.requestFullscreen();
    else if (document.fullscreenElement) await document.exitFullscreen();
    return !!document.fullscreenElement;
  }
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  await win.setFullscreen(on);
  return win.isFullscreen();
}
