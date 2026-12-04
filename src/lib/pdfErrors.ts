// One error type for the whole PDF pipeline, so a failure says what was being done, to which page, and why.
// Nothing in the viewer may swallow an error: it is shown (PageView, the document banner) and/or reported here.

export type PdfErrorKind = "load" | "range" | "page" | "render" | "text" | "annotation";

export interface PdfErrorContext {
  /** Short id of the document (never the file path). */
  docId?: string;
  /** 1-based page of the opened file, when the error belongs to one page. */
  page?: number;
  /** What was being done, in developer words: "read bytes 1024-65536", "render page canvas". */
  operation: string;
}

const TITLES: Record<PdfErrorKind, string> = {
  load: "This file could not be opened.",
  range: "Part of this file could not be read.",
  page: "This page could not be loaded.",
  render: "This page could not be drawn.",
  text: "Text selection is not available on this page.",
  annotation: "Links and form fields are not available on this page.",
};

export class PdfError extends Error {
  readonly kind: PdfErrorKind;
  readonly docId?: string;
  readonly page?: number;
  readonly operation: string;
  /** The original error's message with file paths removed. */
  readonly detail: string;
  /** False when trying again cannot help (a bad request, not a failed read). */
  readonly retryable: boolean;

  constructor(kind: PdfErrorKind, ctx: PdfErrorContext, cause?: unknown, retryable = true) {
    const detail = scrubPaths(describe(cause));
    super(detail ? `${TITLES[kind]} ${detail}` : TITLES[kind], cause === undefined ? undefined : { cause });
    this.name = "PdfError";
    this.kind = kind;
    this.docId = ctx.docId;
    this.page = ctx.page;
    this.operation = ctx.operation;
    this.detail = detail;
    this.retryable = retryable;
  }

  /** The sentence for people: no technical detail. */
  get title(): string {
    return TITLES[this.kind];
  }

  /** Everything a developer needs, with paths removed. */
  toJSON() {
    return { kind: this.kind, docId: this.docId, page: this.page, operation: this.operation, detail: this.detail, retryable: this.retryable };
  }
}

function describe(cause: unknown): string {
  if (cause === undefined || cause === null) return "";
  if (typeof cause === "string") return cause;
  if (cause instanceof Error) return cause.message;
  try { return String(cause); } catch { return ""; }
}

/** Replace file system paths in a message with `…/name`, so logs and screens do not expose where a file lives. */
export function scrubPaths(text: string): string {
  return text
    .replace(/[A-Za-z]:[\\/][^\s"'<>|]+/g, (m) => `…/${m.split(/[\\/]/).pop()}`)
    .replace(/(?<![\w:/])\/(?:[^\s"'<>|/]+\/)+[^\s"'<>|/]+/g, (m) => `…/${m.split("/").pop()}`);
}

/** pdf.js throws these when work is cancelled on purpose (scrolled away, zoom changed, document closed). They are not failures. */
export function isCancellation(e: unknown): boolean {
  const name = (e as { name?: string } | null)?.name;
  return name === "RenderingCancelledException" || name === "AbortException" || name === "AbortError";
}

/** True when the pdf.js document was closed. Work still in flight for it fails, and that is expected. */
export function isDestroyed(doc: { loadingTask?: { destroyed?: boolean } } | null | undefined): boolean {
  return !!doc?.loadingTask?.destroyed;
}

export function toPdfError(kind: PdfErrorKind, ctx: PdfErrorContext, cause: unknown): PdfError {
  if (cause instanceof PdfError) return cause;
  return new PdfError(kind, ctx, cause);
}

// ---- diagnostics: a small in-memory log, quiet for normal users, loud in development ----

const MAX_KEPT = 50;
const kept: PdfError[] = [];
const listeners = new Set<(e: PdfError) => void>();

const isDev = (): boolean => {
  try { return !!import.meta.env?.DEV; } catch { return false; }
};

/** Record an error. In development it also goes to the console with its full context. */
export function reportPdfError(e: PdfError): void {
  kept.push(e);
  if (kept.length > MAX_KEPT) kept.shift();
  if (isDev()) console.error(`[pdf:${e.kind}] ${e.operation}`, e.toJSON(), e.cause);
  for (const fn of listeners) {
    try { fn(e); } catch { /* a faulty listener must not hide the error from the others */ }
  }
}

export const getPdfDiagnostics = (): readonly PdfError[] => kept.slice();
export const clearPdfDiagnostics = (): void => { kept.length = 0; };
export function subscribePdfErrors(fn: (e: PdfError) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Short stable id for a document, from its path, for diagnostics. Not reversible to the path in any useful way. */
export function shortDocId(path: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) { h ^= path.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}
