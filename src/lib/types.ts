// Shared types. Shapes that cross into Rust mirror src-tauri/src (serde camelCase).

export type Rgb = [number, number, number];
export type Rect = [number, number, number, number]; // PDF user space: x1,y1,x2,y2

export type Tool =
  | "select"
  | "hand"
  | "highlight"
  | "underline"
  | "strikeout"
  | "note"
  | "draw"
  | "rect"
  | "ellipse"
  | "line"
  | "arrow"
  | "text"
  | "signature"
  | "redact";

export type AnnotSpec =
  | { kind: "markup"; page: number; style: "highlight" | "underline" | "strikeout"; rects: Rect[]; color: Rgb; opacity?: number; contents?: string }
  | { kind: "note"; page: number; x: number; y: number; contents: string; color: Rgb }
  | { kind: "ink"; page: number; strokes: [number, number][][]; color: Rgb; width: number }
  | { kind: "shape"; page: number; shape: "rect" | "ellipse"; rect: Rect; color: Rgb; width: number; fill?: Rgb | null; /** Degrees, clockwise on the page, about the centre of `rect`. */ rotation?: number }
  | { kind: "line"; page: number; from: [number, number]; to: [number, number]; color: Rgb; width: number; arrow: boolean }
  | { kind: "freeText"; page: number; rect: Rect; text: string; fontSize: number; color: Rgb }
  /** `text` is set when the image is rendered text (scripts the PDF base fonts cannot draw), so it can be edited later. The Rust side ignores it. */
  | { kind: "image"; page: number; rect: Rect; data: string; label?: string; text?: { value: string; fontSize: number; color: Rgb } };

export type Annot = AnnotSpec & { id: string };

export interface Redaction {
  id: string;
  page: number;
  rect: Rect;
  source: "manual" | "match";
}

export type FormValue = { name: string; value: string | boolean };

export type Mode = "talk" | "act" | "hybrid";

export type ModelKind = "llm" | "tts" | "embedding";

export interface ModelEntry {
  id: string;
  sourceId: string;
  sourceLabel: string;
  name: string;
  kind: ModelKind;
  runtime: "remote" | "llamaServer" | "piper";
  format: string;
  path: string | null;
  sizeBytes: number | null;
  vision: boolean;
}

export type SourceSpec =
  | { type: "ollama"; baseUrl: string }
  | { type: "lmStudio"; baseUrl: string }
  | { type: "openAiCompatible"; baseUrl: string; apiKey?: string | null }
  | { type: "linkedFolder"; path: string }
  | { type: "imported"; path: string };

export interface ModelSource {
  id: string;
  label: string;
  spec: SourceSpec;
}

export interface ActiveModels {
  llm: string | null;
  tts: string | null;
  embedding: string | null;
  voice: string | null;
}

export interface RuntimePaths {
  llamaServer: string | null;
  qpdf: string | null;
  ghostscript: string | null;
  tesseract: string | null;
}

export interface Settings {
  sources: ModelSource[];
  active: ActiveModels;
  runtime: RuntimePaths;
  llamaContextSize: number;
  /** Saved chats not used for this many days are deleted at start-up. 0 keeps them forever. */
  chatRetentionDays: number;
}

export interface ModelsListing {
  models: ModelEntry[];
  errors: { sourceId: string; message: string }[];
}

export interface RuntimeStatus {
  qpdf: string | null;
  ghostscript: string | null;
  tesseract: string | null;
  llamaServer: string | null;
}

export interface ToolResult {
  ok: boolean;
  message: string;
  outputPath?: string;
  outputPaths?: string[];
  details?: unknown;
}

export interface DiffSegment {
  kind: "equal" | "insert" | "delete";
  text: string;
}
export interface PageDiff {
  pageA: number | null;
  pageB: number | null;
  status: "changed" | "added" | "removed";
  segments: DiffSegment[];
}
export interface DiffReport {
  pagesA: number;
  pagesB: number;
  pagesChanged: number;
  pagesAdded: number;
  pagesRemoved: number;
  wordsInserted: number;
  wordsDeleted: number;
  identical: boolean;
  pages: PageDiff[];
}

export interface SanitizeReport {
  removed: { category: string; count: number }[];
  warnings: string[];
  objectsBefore: number;
  objectsAfter: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  thinking?: string;
  tools?: ToolCallView[];
  error?: string;
  mode?: Mode;
  pending?: boolean;
}

export interface ToolCallView {
  callId: string;
  name: string;
  args: unknown;
  status: "running" | "done" | "error";
  message?: string;
  outputPath?: string;
  error?: string;
}

/** What a chat is allowed to read. These are references to the user's files, never copies. */
export type ContextKind = "document" | "file" | "image" | "folder";
export interface ContextItem {
  id: string;
  kind: ContextKind;
  path: string;
  name: string;
}

export interface ChatMeta {
  id: string;
  title: string;
  createdMs: number;
  updatedMs: number;
  pinned: boolean;
  context: ContextItem[];
  messageCount: number;
}

export interface ChatRecord {
  id: string;
  title: string;
  createdMs: number;
  updatedMs: number;
  pinned: boolean;
  context: ContextItem[];
  messages: ChatMessage[];
  /** What the model was sent, without images. */
  history: unknown[];
}
