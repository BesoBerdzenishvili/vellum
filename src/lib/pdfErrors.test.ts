import { beforeEach, describe, expect, it } from "vitest";
import { PdfError, clearPdfDiagnostics, getPdfDiagnostics, isCancellation, isDestroyed, reportPdfError, scrubPaths, shortDocId, subscribePdfErrors, toPdfError } from "./pdfErrors";

describe("PdfError", () => {
  it("carries kind, document, page, operation and the original detail", () => {
    const e = new PdfError("page", { docId: "ab12", page: 7, operation: "load page" }, new Error("bad xref"));
    expect(e).toMatchObject({ kind: "page", docId: "ab12", page: 7, operation: "load page", detail: "bad xref", retryable: true });
    expect(e.title).toBe("This page could not be loaded.");
    expect(e.message).toContain("bad xref");
    expect((e.cause as Error).message).toBe("bad xref");
  });
  it("tells the six kinds apart", () => {
    const kinds = (["load", "range", "page", "render", "text", "annotation"] as const).map((k) => new PdfError(k, { operation: "x" }).title);
    expect(new Set(kinds).size).toBe(6);
  });
  it("removes file paths from details", () => {
    expect(scrubPaths(String.raw`cannot open C:\Users\ann\Documents\secret plan.pdf now`)).not.toMatch(/Users|Documents/);
    expect(scrubPaths("failed on /home/ann/docs/a.pdf")).toBe("failed on …/a.pdf");
    expect(new PdfError("load", { operation: "x" }, new Error(String.raw`D:\work\x.pdf missing`)).detail).toBe("…/x.pdf missing");
  });
  it("keeps an existing PdfError instead of wrapping it", () => {
    const e = new PdfError("range", { operation: "read" });
    expect(toPdfError("page", { operation: "load page" }, e)).toBe(e);
  });
});

describe("cancellation", () => {
  it("is recognised by name, and real failures are not", () => {
    expect(isCancellation({ name: "RenderingCancelledException" })).toBe(true);
    expect(isCancellation({ name: "AbortException" })).toBe(true);
    expect(isCancellation(new Error("boom"))).toBe(false);
    expect(isCancellation(null)).toBe(false);
  });
  it("knows a destroyed document", () => {
    expect(isDestroyed({ loadingTask: { destroyed: true } })).toBe(true);
    expect(isDestroyed({ loadingTask: { destroyed: false } })).toBe(false);
    expect(isDestroyed(null)).toBe(false);
  });
});

describe("diagnostics", () => {
  beforeEach(clearPdfDiagnostics);
  it("keeps recent errors and tells listeners, even if one listener throws", () => {
    const seen: string[] = [];
    const off1 = subscribePdfErrors(() => { throw new Error("listener bug"); });
    const off2 = subscribePdfErrors((e) => seen.push(e.kind));
    const quiet = console.error; console.error = () => {};
    try { reportPdfError(new PdfError("render", { page: 2, operation: "render page canvas" })); } finally { console.error = quiet; off1(); off2(); }
    expect(seen).toEqual(["render"]);
    expect(getPdfDiagnostics()).toHaveLength(1);
  });
  it("caps what it keeps", () => {
    const quiet = console.error; console.error = () => {};
    try { for (let i = 0; i < 80; i++) reportPdfError(new PdfError("page", { page: i, operation: "x" })); } finally { console.error = quiet; }
    expect(getPdfDiagnostics()).toHaveLength(50);
  });
  it("makes a stable short id that is not the path", () => {
    expect(shortDocId("C:\\a\\b.pdf")).toBe(shortDocId("C:\\a\\b.pdf"));
    expect(shortDocId("C:\\a\\b.pdf")).toMatch(/^[0-9a-f]{8}$/);
    expect(shortDocId("a")).not.toBe(shortDocId("b"));
  });
});
