import { describe, expect, it } from "vitest";
import { deletePageAt, duplicatePageAt, firstVirtual, identityPages, movePageTo, pagesEdited, remapItems, rotatePageAt, rotatedSize } from "./pages";

const mark = (page: number, n: string) => ({ page, n });

describe("page list", () => {
  it("starts unedited and notices any change", () => {
    const p = identityPages(3);
    expect(pagesEdited(p, 3)).toBe(false);
    expect(pagesEdited(rotatePageAt(p, 1), 3)).toBe(true);
    expect(pagesEdited(movePageTo(p, 0, 2), 3)).toBe(true);
    expect(pagesEdited(deletePageAt(p, 0), 3)).toBe(true);
  });
  it("rotation wraps and swaps the size", () => {
    let p = identityPages(1);
    for (let i = 0; i < 4; i++) p = rotatePageAt(p, 0);
    expect(p[0].rotate).toBe(0);
    expect(rotatedSize([600, 800], 90)).toEqual([800, 600]);
    expect(rotatedSize([600, 800], 180)).toEqual([600, 800]);
  });
  it("never deletes the last page", () => {
    expect(deletePageAt(identityPages(1), 0)).toHaveLength(1);
  });
  it("moves marks with their page", () => {
    const before = identityPages(3);
    const after = movePageTo(before, 0, 2); // 1,2,3 -> 2,3,1
    const out = remapItems(before, after, [mark(1, "a"), mark(2, "b"), mark(3, "c")]);
    expect(out.map((m) => [m.n, m.page]).sort()).toEqual([["a", 3], ["b", 1], ["c", 2]]);
  });
  it("drops marks on a deleted page and shifts the rest", () => {
    const before = identityPages(3);
    const after = deletePageAt(before, 1);
    const out = remapItems(before, after, [mark(1, "a"), mark(2, "b"), mark(3, "c")]);
    expect(out.map((m) => [m.n, m.page])).toEqual([["a", 1], ["c", 2]]);
  });
  it("copies marks onto a duplicated page", () => {
    const before = identityPages(2);
    const { pages, copies } = duplicatePageAt(before, 0);
    const out = remapItems(before, pages, [mark(1, "a"), mark(2, "b")], copies);
    expect(pages.map((p) => p.source)).toEqual([1, 1, 2]);
    expect(out.map((m) => [m.n, m.page]).sort()).toEqual([["a", 1], ["a", 2], ["b", 3]]);
  });
  it("finds the first position of a source page", () => {
    const p = movePageTo(identityPages(3), 2, 0); // 3,1,2
    expect(firstVirtual(p, 3)).toBe(1);
    expect(firstVirtual(p, 1)).toBe(2);
    expect(firstVirtual(deletePageAt(p, 0), 3)).toBeNull();
  });
});
