// Feeds pdf.js's PDFDataRangeTransport from a byte reader (Rust `pdf_read_range`).
// Rules: every request is validated, every answer must have exactly the bytes asked for, transient failures are
// retried, a failure that stays is reported and remembered (so it can be retried by hand), and the number of reads in
// flight is capped so a burst of requests cannot flood the IPC channel.
import { PdfError, reportPdfError } from "./pdfErrors";

export type ByteReader = (start: number, length: number) => Promise<ArrayBuffer | Uint8Array>;

/** The part of PDFDataRangeTransport the loader needs. */
export interface RangeSink {
  onDataRange(begin: number, chunk: Uint8Array): void;
}

export interface RangeLoaderOptions {
  size: number;
  read: ByteReader;
  sink: RangeSink;
  docId?: string;
  /** Extra attempts after the first. Default 2. */
  retries?: number;
  /** Wait before each retry, in ms. Default 150 then 500. */
  backoffMs?: number[];
  /** Reads in flight at once. Default 4. */
  concurrency?: number;
  onFailure?: (e: PdfError) => void;
  onRecovered?: () => void;
  sleep?: (ms: number) => Promise<void>;
}

export interface RangeLoader {
  /** pdf.js calls this with an end that is exclusive. */
  request(begin: number, end: number): void;
  /** Failed ranges not yet recovered. */
  failures(): PdfError[];
  /** Read every failed range again. Resolves true when none is left. */
  retry(): Promise<boolean>;
  /** Stop delivering data (the document was closed). */
  abort(): void;
}

/** Read `length` bytes at `start` or throw: a short or long answer is an error, never data. */
export async function readExact(read: ByteReader, start: number, length: number): Promise<Uint8Array> {
  const out = await read(start, length);
  const bytes = out instanceof Uint8Array ? out : new Uint8Array(out);
  if (bytes.byteLength !== length) throw new Error(`asked for ${length} bytes at ${start} and got ${bytes.byteLength}`);
  return bytes;
}

export function validateRange(begin: number, end: number, size: number): { begin: number; end: number } {
  if (!Number.isInteger(begin) || !Number.isInteger(end)) throw new Error(`range ${begin}-${end} is not whole numbers`);
  const e = Math.min(end, size); // pdf.js may round the last chunk up
  if (begin < 0 || begin >= e) throw new Error(`range ${begin}-${end} is outside the file (${size} bytes)`);
  return { begin, end: e };
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createRangeLoader(opts: RangeLoaderOptions): RangeLoader {
  const { size, read, sink, docId } = opts;
  const retries = opts.retries ?? 2;
  const backoff = opts.backoffMs ?? [150, 500];
  const limit = Math.max(1, opts.concurrency ?? 4);
  const sleep = opts.sleep ?? wait;
  const failed = new Map<number, { end: number; error: PdfError }>(); // by begin
  const queue: (() => void)[] = [];
  let active = 0;
  let aborted = false;

  const slot = () => new Promise<void>((go) => { if (active < limit) { active++; go(); } else queue.push(() => { active++; go(); }); });
  const release = () => { active--; queue.shift()?.(); };

  async function fetchRange(begin: number, end: number): Promise<Uint8Array> {
    let last: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (aborted) throw new Error("document closed");
      if (attempt > 0) await sleep(backoff[Math.min(attempt - 1, backoff.length - 1)] ?? 500);
      await slot();
      try { return await readExact(read, begin, end - begin); }
      catch (e) { last = e; }
      finally { release(); }
    }
    throw last;
  }

  async function run(begin: number, end: number): Promise<void> {
    try {
      const bytes = await fetchRange(begin, end);
      if (aborted) return;
      sink.onDataRange(begin, bytes);
      if (failed.delete(begin) && failed.size === 0) opts.onRecovered?.();
    } catch (cause) {
      if (aborted) return;
      const error = new PdfError("range", { docId, operation: `read bytes ${begin}-${end}` }, cause);
      failed.set(begin, { end, error });
      reportPdfError(error);
      opts.onFailure?.(error);
    }
  }

  return {
    request(begin, end) {
      let r: { begin: number; end: number };
      try { r = validateRange(begin, end, size); }
      catch (cause) {
        const error = new PdfError("range", { docId, operation: `request bytes ${begin}-${end}` }, cause, false);
        failed.set(begin, { end, error });
        reportPdfError(error);
        opts.onFailure?.(error);
        return;
      }
      void run(r.begin, r.end);
    },
    failures: () => [...failed.values()].map((f) => f.error),
    async retry() {
      const todo = [...failed.entries()].filter(([, f]) => f.error.retryable).map(([begin, f]) => [begin, f.end] as const);
      await Promise.all(todo.map(([b, e]) => run(b, e)));
      return failed.size === 0;
    },
    abort() { aborted = true; queue.length = 0; },
  };
}
