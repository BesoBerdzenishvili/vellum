import { beforeEach, describe, expect, it } from "vitest";
import { node } from "../lib/outline";
import { identityPages } from "../lib/pages";

// The store reads browser globals when it loads.
const mem = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) },
  matchMedia: () => ({ matches: false }),
  document: { documentElement: { dataset: {} } },
});
const { useApp, pendingPayload, isDirty } = await import("./app");

const mark = (page: number) => ({ kind: "shape" as const, page, shape: "rect" as const, rect: [0, 0, 10, 10] as [number, number, number, number], color: [0, 0, 0] as [number, number, number], width: 1 });

beforeEach(() => {
  const pages = identityPages(4), annots: never[] = [], links: never[] = [];
  useApp.setState({
    doc: { path: "x.pdf", name: "x.pdf", key: "k", proxy: {} as never, numPages: 4, size: 1 },
    pages, annots, outline: [], outlineBase: "[]", links, past: [], future: [], currentPage: 1, selectedId: null,
    formValues: {}, saved: { annots, pages, links, forms: "[]", outline: "[]" },
  });
});

describe("page edits in the store", () => {
  it("are not dirty until something changes, and send nothing extra", () => {
    expect(isDirty()).toBe(false);
    expect(pendingPayload()).toMatchObject({ ops: null, outline: null, links: [] });
  });

  it("move marks with their pages and undo brings both back", () => {
    const a = useApp.getState().addAnnot(mark(1));
    useApp.getState().addAnnot(mark(3));
    useApp.getState().movePage(0, 2); // 2,3,1,4
    expect(useApp.getState().pages.map((p) => p.source)).toEqual([2, 3, 1, 4]);
    expect(useApp.getState().annots.map((x) => x.page).sort()).toEqual([2, 3]); // the marks that were on 1 and 3
    expect(useApp.getState().annots.find((x) => x.id === a)!.page).toBe(3);
    expect(isDirty()).toBe(true);
    expect(pendingPayload().ops).toEqual([{ source: 2, rotate: 0 }, { source: 3, rotate: 0 }, { source: 1, rotate: 0 }, { source: 4, rotate: 0 }]);

    useApp.getState().undo();
    expect(useApp.getState().pages.map((p) => p.source)).toEqual([1, 2, 3, 4]);
    expect(useApp.getState().annots.map((x) => x.page).sort()).toEqual([1, 3]);
    useApp.getState().redo();
    expect(useApp.getState().pages.map((p) => p.source)).toEqual([2, 3, 1, 4]);
  });

  it("delete drops marks on that page; copy carries them", () => {
    useApp.getState().addAnnot(mark(2));
    useApp.getState().duplicatePage(1);
    expect(useApp.getState().annots.map((x) => x.page).sort()).toEqual([2, 3]);
    expect(new Set(useApp.getState().annots.map((x) => x.id)).size).toBe(2); // the copy is its own mark
    useApp.getState().deletePage(1);
    expect(useApp.getState().annots.map((x) => x.page)).toEqual([2]);
  });

  it("rotate is one undo step and reset is too", () => {
    useApp.getState().rotatePage(0);
    expect(useApp.getState().pages[0].rotate).toBe(90);
    useApp.getState().movePage(0, 3);
    useApp.getState().resetPages();
    expect(useApp.getState().pages.map((p) => `${p.source}:${p.rotate}`)).toEqual(["1:0", "2:0", "3:0", "4:0"]);
    expect(isDirty()).toBe(false);
    useApp.getState().undo();
    expect(useApp.getState().pages.map((p) => p.source)).toEqual([2, 3, 4, 1]);
  });

  it("keeps the reader on the same page when pages move", () => {
    useApp.setState({ currentPage: 3 });
    useApp.getState().movePage(0, 3); // 2,3,4,1: old page 3 is now 2nd
    expect(useApp.getState().currentPage).toBe(2);
  });
});

describe("outline and links in the store", () => {
  it("are part of undo, and only sent when changed", () => {
    useApp.getState().setOutline([node("One", 1), node("Three", 3)]);
    expect(isDirty()).toBe(true);
    expect(pendingPayload().outline).toHaveLength(2);
    useApp.getState().undo();
    expect(useApp.getState().outline).toEqual([]);
    expect(pendingPayload().outline).toBeNull();
  });

  it("entries follow the pages they point at when the page list changes", () => {
    useApp.getState().setOutline([node("One", 1), node("Three", 3), node("Four", 4)]);
    useApp.getState().movePage(2, 0); // 3,1,2,4
    useApp.getState().deletePage(3); // 3,1,2 (page 4 is gone)
    const out = pendingPayload().outline!;
    expect(out.map((o) => [o.title, o.page])).toEqual([["One", 2], ["Three", 1], ["Four", null]]);
  });

  it("links follow both their own page and their target", () => {
    useApp.getState().setLinks([{ id: "l1", page: 2, rect: [0, 0, 5, 5], target: 4 }]);
    useApp.getState().movePage(3, 0); // 4,1,2,3
    expect(useApp.getState().links[0]).toMatchObject({ page: 3, target: 1 });
    useApp.getState().deletePage(0); // the target page is deleted
    expect(useApp.getState().links).toHaveLength(0);
  });
});
