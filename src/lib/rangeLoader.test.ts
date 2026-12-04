import { describe, expect, it, vi } from "vitest";
import { PdfError, clearPdfDiagnostics } from "./pdfErrors";
import { createRangeLoader, readExact, validateRange, type RangeSink } from "./rangeLoader";

const file = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 251);
const slice = async (s: number, l: number) => file.slice(s, s + l).buffer;
const noSleep = async () => {};
const quiet = <T,>(fn: () => T): T => { const e = console.error; console.error = () => {}; try { return fn(); } finally { console.error = e; } };
const flush = () => new Promise((r) => setTimeout(r, 5));

function sinkOf() {
  const got = new Map<number, Uint8Array>();
  const sink: RangeSink = { onDataRange: (b, c) => { got.set(b, c); } };
  return { got, sink };
}

describe("validateRange / readExact", () => {
  it("clamps a rounded-up end but refuses nonsense", () => {
    expect(validateRange(4096, 8192, 5000)).toEqual({ begin: 4096, end: 5000 });
    expect(() => validateRange(5000, 5100, 5000)).toThrow();
    expect(() => validateRange(-1, 10, 5000)).toThrow();
    expect(() => validateRange(10, 10, 5000)).toThrow();
    expect(() => validateRange(1.5, 10, 5000)).toThrow();
  });
  it("rejects a short answer and a long one", async () => {
    await expect(readExact(async () => new Uint8Array(9), 0, 10)).rejects.toThrow(/got 9/);
    await expect(readExact(async () => new Uint8Array(11), 0, 10)).rejects.toThrow(/got 11/);
    expect((await readExact(slice, 10, 10)).byteLength).toBe(10);
  });
});

describe("createRangeLoader", () => {
  it("delivers the exact bytes under the begin offset that was asked for", async () => {
    const { got, sink } = sinkOf();
    const l = createRangeLoader({ size: 5000, read: slice, sink, sleep: noSleep });
    l.request(0, 100); l.request(1000, 1500); l.request(4096, 8192);
    await flush();
    expect([...got.keys()].sort((a, b) => a - b)).toEqual([0, 1000, 4096]);
    expect(got.get(1000)).toEqual(file.slice(1000, 1500));
    expect(got.get(4096)).toEqual(file.slice(4096, 5000));
  });

  it("answers many concurrent, out-of-order requests correctly and caps the reads in flight", async () => {
    const { got, sink } = sinkOf();
    let inFlight = 0, peak = 0;
    const read = async (s: number, l: number) => {
      inFlight++; peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, Math.random() * 10));
      inFlight--; return file.slice(s, s + l).buffer;
    };
    const l = createRangeLoader({ size: 5000, read, sink, concurrency: 3, sleep: noSleep });
    for (let b = 0; b < 4800; b += 100) l.request(b, b + 100);
    await new Promise((r) => setTimeout(r, 200));
    expect(got.size).toBe(48);
    for (const [b, c] of got) expect(c).toEqual(file.slice(b, b + 100));
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("retries a transient failure and then delivers", async () => {
    clearPdfDiagnostics();
    const { got, sink } = sinkOf();
    let n = 0;
    const read = async (s: number, l: number) => { if (n++ < 2) throw new Error("IPC hiccup"); return slice(s, l); };
    const onFailure = vi.fn();
    const l = createRangeLoader({ size: 5000, read, sink, sleep: noSleep, onFailure });
    l.request(100, 200);
    await flush();
    expect(got.get(100)).toEqual(file.slice(100, 200));
    expect(onFailure).not.toHaveBeenCalled();
    expect(l.failures()).toHaveLength(0);
  });

  it("reports a failure that stays, delivers nothing, and recovers on retry()", async () => {
    const { got, sink } = sinkOf();
    let broken = true;
    const read = async (s: number, l: number) => { if (broken) throw new Error("disk gone"); return slice(s, l); };
    const onFailure = vi.fn(), onRecovered = vi.fn();
    const l = createRangeLoader({ size: 5000, read, sink, sleep: noSleep, onFailure, onRecovered, retries: 1 });
    quiet(() => l.request(2000, 2100));
    await flush();
    expect(got.size).toBe(0);
    expect(onFailure).toHaveBeenCalledTimes(1);
    const err = onFailure.mock.calls[0][0] as PdfError;
    expect(err).toBeInstanceOf(PdfError);
    expect(err).toMatchObject({ kind: "range", operation: "read bytes 2000-2100" });
    expect(err.detail).toContain("disk gone");
    expect(l.failures()).toHaveLength(1);

    expect(await l.retry()).toBe(false); // still broken
    broken = false;
    expect(await l.retry()).toBe(true);
    expect(got.get(2000)).toEqual(file.slice(2000, 2100));
    expect(l.failures()).toHaveLength(0);
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  it("treats a short read as a failure, never as data", async () => {
    const { got, sink } = sinkOf();
    const onFailure = vi.fn();
    const l = createRangeLoader({ size: 5000, read: async (s, l) => slice(s, l - 1), sink, sleep: noSleep, onFailure, retries: 0 });
    quiet(() => l.request(0, 100));
    await flush();
    expect(got.size).toBe(0);
    expect((onFailure.mock.calls[0][0] as PdfError).detail).toMatch(/got 99/);
  });

  it("refuses an invalid request without reading, and does not offer a retry for it", async () => {
    const { sink } = sinkOf();
    const read = vi.fn(slice);
    const onFailure = vi.fn();
    const l = createRangeLoader({ size: 5000, read, sink, sleep: noSleep, onFailure });
    quiet(() => l.request(6000, 6100));
    await flush();
    expect(read).not.toHaveBeenCalled();
    expect((onFailure.mock.calls[0][0] as PdfError).retryable).toBe(false);
    expect(await l.retry()).toBe(false);
  });

  it("stops delivering after abort()", async () => {
    const { got, sink } = sinkOf();
    const l = createRangeLoader({ size: 5000, read: slice, sink, sleep: noSleep });
    l.request(0, 100); l.abort();
    await flush();
    expect(got.size).toBe(0);
  });
});
