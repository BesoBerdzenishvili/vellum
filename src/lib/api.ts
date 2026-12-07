// Typed wrappers around the Rust commands. Argument names are camelCase here; Tauri maps them to snake_case.
import { call } from "./bridge";
import type {
  ActiveModels, AnnotSpec, ChatMeta, ChatRecord, DiffReport, FormValue, ModelSource, ModelsListing, RuntimePaths, RuntimeStatus, Settings, ToolResult,
} from "./types";

export interface Voice { id: string; label: string }
export interface CacheStats { totalBytes: number; totalFiles: number; documents: number }
export interface IndexCacheStats { totalBytes: number; documents: number }
export interface Coverage { cached: number; total: number }
export interface RagStatus { chunks: number; semantic: boolean; warning: string | null }
export interface OcrPageResult { page: number; skewCorrected: number; textLayer: boolean }
/** What Save writes besides marks: the page list, the outline (`[]` removes it) and links on a contents page. */
export interface SaveExtra {
  ops?: { source: number; rotate: number }[] | null;
  outline?: { title: string; page: number | null; children: unknown[] }[] | null;
  links?: { page: number; rect: [number, number, number, number]; target: number }[];
}
export interface SourceRef { key: string; name: string }
export interface PathInfo { path: string; exists: boolean; isDir: boolean; size: number; kind: "pdf" | "text" | "image" | null }
export interface ScannedFile { path: string; name: string; size: number; kind: "pdf" | "text" | "image" }
export interface FolderScan { files: ScannedFile[]; truncated: boolean }
export interface FlattenPage { page: number; jpeg: string; view: [number, number, number, number] }

export const api = {
  version: () => call<string>("app_version"),
  /** PDFs the app was started with (double-click, "Open with", default app). Handing them over empties the list. */
  takeLaunchFiles: () => call<string[]>("take_launch_files"),

  // models
  getSettings: () => call<Settings>("get_settings"),
  listModels: () => call<ModelsListing>("list_models"),
  addServer: (kind: "ollama" | "lmstudio" | "openai", label: string, baseUrl: string, apiKey?: string) =>
    call<ModelSource>("add_server", { kind, label, baseUrl, apiKey }),
  linkFolder: (path: string, label?: string) => call<ModelSource>("link_folder", { path, label }),
  updateServer: (id: string, baseUrl: string, apiKey?: string) => call<Settings>("update_server", { id, baseUrl, apiKey }),
  removeSource: (id: string) => call<Settings>("remove_source", { id }),
  importModel: (path: string) => call<ModelSource>("import_model", { path }),
  setActiveModels: (active: ActiveModels) => call<Settings>("set_active_models", { active }),
  setRuntimePaths: (runtime: RuntimePaths, llamaContextSize?: number) => call<Settings>("set_runtime_paths", { runtime, llamaContextSize }),
  runtimeStatus: () => call<RuntimeStatus>("runtime_status"),

  // chat + retrieval
  chatSend: (args: { runId: string; mode: string; messages: unknown[]; doc: Record<string, unknown>; docKey: string | null; sources: SourceRef[]; grants: string[] }) => call<void>("chat_send", { args }),
  chatCancel: (runId: string) => call<void>("chat_cancel", { runId }),
  uiToolResult: (callId: string, ok: boolean, value?: unknown, error?: string) => call<boolean>("ui_tool_result", { callId, ok, value, error }),
  ragIndex: (docKey: string, pages: { page: number; text: string }[]) => call<RagStatus>("rag_index", { docKey, pages }),
  ragDrop: (docKey: string) => call<void>("rag_drop", { docKey }),
  /** Which of these keys already have a search index. */
  ragStatus: (keys: string[]) => call<string[]>("rag_status", { keys }),
  /** Size of the saved search indexes (Tauri's cache folder). */
  indexCacheStats: () => call<IndexCacheStats>("index_cache_stats"),
  /** Delete every saved search index. Returns the bytes freed. */
  indexCacheClear: () => call<number>("index_cache_clear"),
  ragIndexFile: (path: string) => call<{ key: string; status: RagStatus }>("rag_index_file", { path }),

  // saved chats
  chatList: () => call<ChatMeta[]>("chat_list"),
  chatLoad: (id: string) => call<ChatRecord>("chat_load", { id }),
  chatSave: (record: ChatRecord) => call<void>("chat_save", { record }),
  chatDelete: (ids: string[]) => call<number>("chat_delete", { ids }),
  chatDeleteAll: () => call<number>("chat_delete_all"),
  chatCountOlder: (days: number) => call<number>("chat_count_older", { days }),
  setChatRetention: (days: number) => call<{ settings: Settings; removed: number }>("set_chat_retention", { days }),

  // files in a chat
  pathInfo: (paths: string[]) => call<PathInfo[]>("path_info", { paths }),
  folderScan: (path: string) => call<FolderScan>("folder_scan", { path }),

  // speech
  ttsVoices: () => call<Voice[]>("tts_voices"),
  ttsSplit: (text: string) => call<string[]>("tts_split", { text }),
  ttsChunk: (docKey: string, text: string, voice?: string) => call<ArrayBuffer>("tts_chunk", { docKey, text, voice }),
  ttsCoverage: (docKey: string, chunks: string[], voice?: string) => call<Coverage>("tts_coverage", { docKey, chunks, voice }),
  ttsPrerender: (runId: string, docKey: string, chunks: string[], voice?: string) => call<void>("tts_prerender", { runId, docKey, chunks, voice }),
  ttsCancel: (runId: string) => call<void>("tts_cancel", { runId }),
  ttsCacheStats: () => call<CacheStats>("tts_cache_stats"),
  ttsCacheClear: (docKey?: string) => call<number>("tts_cache_clear", { docKey }),

  // documents
  pdfStat: (path: string) => call<{ size: number; modifiedMs: number }>("pdf_stat", { path }),
  pdfReadRange: (path: string, start: number, length: number) => call<ArrayBuffer>("pdf_read_range", { path, start, length }),
  pdfFingerprint: (path: string) => call<string>("pdf_fingerprint", { path }),
  /** A private copy of the file for this session. Save writes from it, so Undo can reach back past a save. */
  sessionBase: (path: string) => call<string>("pdf_session_base", { path }),
  sessionDrop: (path: string) => call<void>("pdf_session_drop", { path }),
  siblingPath: (path: string, suffix: string) => call<string>("sibling_path", { path, suffix }),
  saveAnnotations: (path: string, outputPath: string, annots: AnnotSpec[], forms: FormValue[], extra: SaveExtra = {}) =>
    call<{ outputPath: string; written: number }>("pdf_save_annotations", { path, outputPath, annots, forms, ops: extra.ops ?? null, outline: extra.outline ?? null, links: extra.links ?? [] }),
  organize: (path: string, outputPath: string, ops: { source: number; rotate: number }[]) => call<string>("pdf_organize", { path, outputPath, ops }),
  flattenPages: (path: string, outputPath: string, pages: FlattenPage[], stripBookmarks: boolean) =>
    call<{ outputPath: string; written: number }>("pdf_flatten_pages", { path, outputPath, pages, stripBookmarks }),
  compareTexts: (a: string[], b: string[]) => call<DiffReport>("compare_texts", { a: { pages: a }, b: { pages: b } }),
  runTool: (name: string, args: Record<string, unknown>, docPath?: string | null) => call<ToolResult>("run_tool", { name, args, docPath }),
  writeTextFile: (path: string, content: string) => call<void>("write_text_file", { path, content }),

  /** One answer from the active language model, no tools. Used for tidying up an outline. */
  aiComplete: (system: string, prompt: string) => call<string>("ai_complete", { system, prompt }),

  // scans
  ocrAvailable: () => call<boolean>("ocr_available"),
  ocrStart: () => call<string>("ocr_start"),
  ocrPage: (args: { jobId: string; page: number; image: string; dpi: number; language: string; clean: boolean; deskew: boolean }) =>
    call<OcrPageResult>("ocr_page", { args }),
  ocrFinish: (jobId: string, outputPath: string) => call<string>("ocr_finish", { jobId, outputPath }),
  ocrCancel: (jobId: string) => call<void>("ocr_cancel", { jobId }),
};

export const EVENTS = {
  aiDelta: "ai://delta",
  aiTool: "ai://tool",
  aiUi: "ai://ui",
  aiDone: "ai://done",
  ttsProgress: "tts://progress",
  modelProgress: "models://progress",
  ragProgress: "rag://progress",
  openFiles: "app://open-files",
} as const;
