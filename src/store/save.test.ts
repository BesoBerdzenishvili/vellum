import { beforeEach, describe, expect, it } from "vitest";
import { identityPages } from "../lib/pages";

const mem = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) },
  matchMedia: () => ({ matches: false }),
  document: { documentElement: { dataset: {} } },
});
const { useApp, isDirty, dirtySummary, unsavedMarks } = await import("./app");

const mark = (page: number) => ({ kind: "shape" as const, page, shape: "rect" as const, rect: [0, 0, 10, 10] as [number, number, number, number], color: [0, 0, 0] as [number, number, number], width: 1 });

beforeEach(() => {
  const pages = identityPages(3), annots: never[] = [], links: never[] = [];
  useApp.setState({
    doc: { path: "a.pdf", name: "a.pdf", key: "k", proxy: {} as never, numPages: 3, size: 1 },
    pages, annots, outline: [], outlineBase: "[]", links, past: [], future: [], currentPage: 2, scale: 1.4, fit: "custom",
    selectedId: null, formValues: {}, saved: { annots, pages, links, forms: "[]", outline: "[]" },
  });
});

describe("saving does not reset the session", () => {
  it("keeps Undo history, zoom and page after a save", () => {
    useApp.getState().addAnnot(mark(1));
    useApp.getState().addAnnot(mark(2));
    expect(isDirty()).toBe(true);
    expect(unsavedMarks(useApp.getState())).toBe(2);
    useApp.getState().markSaved();
    const s = useApp.getState();
    expect(isDirty()).toBe(false);
    expect(unsavedMarks(s)).toBe(0);
    expect(s.past).toHaveLength(2);
    expect(s.scale).toBe(1.4);
    expect(s.fit).toBe("custom");
    expect(s.currentPage).toBe(2);
    expect(s.annots).toHaveLength(2);
  });

  it("lets Undo take back what was saved, which makes the document unsaved again", () => {
    useApp.getState().addAnnot(mark(1));
    useApp.getState().markSaved();
    useApp.getState().undo();
    expect(useApp.getState().annots).toHaveLength(0);
    expect(isDirty()).toBe(true);
    expect(dirtySummary()).toContain("changes to marks and notes");
    useApp.getState().redo();
    expect(isDirty()).toBe(false); // back to exactly what is on disk
  });

  it("Save As moves the tab to the new file", () => {
    useApp.setState({ tabs: [{ id: "t1", kind: "pdf", path: "a.pdf", name: "a.pdf" }], activeTab: "t1" });
    useApp.getState().markSaved("C:\\docs\\b.pdf");
    const s = useApp.getState();
    expect(s.doc?.path).toBe("C:\\docs\\b.pdf");
    expect(s.doc?.name).toBe("b.pdf");
    expect(s.tabs[0].name).toBe("b.pdf");
    expect(s.recent[0]).toBe("C:\\docs\\b.pdf");
  });
});
