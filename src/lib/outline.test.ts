import { describe, expect, it } from "vitest";
import {
  activeEntry, addAfter, addNode, applyRefinement, buildOutline, countNodes, findNode, flatten, indentNode, linksFromContents, moveNode, node, outdentNode,
  removeNode, shiftNode, treeFromLevels, updateNode, type OutlineNode,
} from "./outline";
import type { PageText, TextBox } from "./pdf";

const titles = (t: OutlineNode[]): unknown[] => t.map((x) => (x.children.length ? [x.title, titles(x.children)] : x.title));

/** A page from lines of [text, size, x, y]. A "\t" splits a line into a left run and a right-aligned run. */
function page(n: number, lines: [string, number, number, number][]): PageText {
  const items: TextBox[] = [];
  let text = "";
  for (const [s, size, x, y] of lines) {
    const parts = s.split("\t");
    parts.forEach((p, i) => {
      const w = p.length * size * 0.5;
      const px = i === 0 ? x : 540 - w;
      items.push({ str: p, x: px, y, w, h: size, start: text.length });
      text += p;
    });
    text += "\n";
  }
  return { page: n, text, items };
}
const filler = (n: number, extra: [string, number, number, number][] = []) =>
  page(n, [...extra, ...Array.from({ length: 12 }, (_, i): [string, number, number, number] => [`body text line number ${i} of this page goes on and on`, 11, 72, 700 - i * 16]), [`${n}`, 10, 300, 30]]);

describe("outline tree tools", () => {
  const base = () => treeFromLevels([
    { title: "A", page: 1, level: 1 }, { title: "A.1", page: 2, level: 2 }, { title: "A.2", page: 3, level: 2 }, { title: "B", page: 4, level: 1 },
  ]);
  it("builds nesting from levels and never skips a level", () => {
    expect(titles(base())).toEqual([["A", ["A.1", "A.2"]], "B"]);
    expect(titles(treeFromLevels([{ title: "x", page: 1, level: 3 }, { title: "y", page: 2, level: 3 }]))).toEqual([["x", ["y"]]]);
  });
  it("adds, renames, repoints and removes", () => {
    let t = base();
    const a = t[0];
    t = addNode(t, node("C", 9));
    t = addAfter(t, a.id, node("A-after", 5));
    t = updateNode(t, a.id, { title: "Alpha", page: 7 });
    expect(titles(t)).toEqual([["Alpha", ["A.1", "A.2"]], "A-after", "B", "C"]);
    expect(findNode(t, a.id)?.page).toBe(7);
    t = removeNode(t, a.id);
    expect(titles(t)).toEqual(["A-after", "B", "C"]);
    expect(countNodes(base())).toBe(4);
  });
  it("indents, outdents and shifts", () => {
    let t = base();
    const b = t[1];
    t = indentNode(t, b.id);
    expect(titles(t)).toEqual([["A", ["A.1", "A.2", "B"]]]);
    t = outdentNode(t, b.id);
    expect(titles(t)).toEqual([["A", ["A.1", "A.2"]], "B"]);
    t = shiftNode(t, b.id, -1);
    expect(titles(t)).toEqual(["B", ["A", ["A.1", "A.2"]]]);
  });
  it("drag and drop: before, after, inside, and never into itself", () => {
    const t = base();
    const [a, b] = t;
    expect(titles(moveNode(t, b.id, a.id, "before"))).toEqual(["B", ["A", ["A.1", "A.2"]]]);
    expect(titles(moveNode(t, b.id, a.children[0].id, "inside"))).toEqual([["A", [["A.1", ["B"]], "A.2"]]]);
    expect(moveNode(t, a.id, a.children[0].id, "inside")).toBe(t);
    expect(flatten(moveNode(t, a.children[1].id, b.id, "after")).map((x) => x.node.title)).toEqual(["A", "A.1", "B", "A.2"]);
  });
});

describe("outline builder", () => {
  it("reads a printed contents page, maps printed numbers to real pages, and returns link boxes", () => {
    const pages = [
      page(1, [["A Sample Report", 30, 72, 600]]),
      page(2, [
        ["Table of Contents", 20, 72, 700],
        ["Chapter 1: Introduction\t3", 12, 72, 650],
        ["1.1 Background\t3", 12, 96, 630],
        ["Chapter 2: Methods\t5", 12, 72, 610],
        ["2.1 Data\t5", 12, 96, 590],
        ["Chapter 3: Results\t6", 12, 72, 570],
      ]),
      filler(3, [["Chapter 1: Introduction", 22, 72, 740], ["1.1 Background", 14, 72, 500]]),
      filler(4),
      filler(5, [["Chapter 2: Methods", 22, 72, 740], ["2.1 Data", 14, 72, 500]]),
      filler(6, [["Chapter 3: Results", 22, 72, 740]]),
    ];
    const r = buildOutline(pages);
    expect(r.method).toBe("contents");
    expect(r.contentsPages).toEqual([2]);
    expect(titles(r.nodes)).toEqual([["Chapter 1: Introduction", ["1.1 Background"]], ["Chapter 2: Methods", ["2.1 Data"]], "Chapter 3: Results"]);
    expect(flatten(r.nodes).map((x) => x.node.page)).toEqual([3, 3, 5, 5, 6]);
    expect(r.contentsLines).toHaveLength(5);
    expect(r.contentsLines[0]).toMatchObject({ page: 2, target: 3 });
    // links follow the page list: page 3 moved to the front
    const links = linksFromContents(r.contentsLines, (s) => (s === 3 ? 1 : s === 2 ? 2 : s + 1));
    expect(links[0]).toMatchObject({ page: 2, target: 1 });
  });

  it("finds a printed-number offset when the book has front matter", () => {
    const entries = ["Intro\t1", "Middle\t2", "End\t3", "Appendix\t4"].map((s, i): [string, number, number, number] => [s, 12, 72, 650 - i * 20]);
    const pages = [page(1, [["Cover", 30, 72, 600]]), page(2, entries), filler(3, [["Intro", 22, 72, 740]]), filler(4, [["Middle", 22, 72, 740]]), filler(5, [["End", 22, 72, 740]]), filler(6, [["Appendix", 22, 72, 740]])];
    const r = buildOutline(pages);
    expect(flatten(r.nodes).map((x) => [x.node.title, x.node.page])).toEqual([["Intro", 3], ["Middle", 4], ["End", 5], ["Appendix", 6]]);
  });

  it("finds headings by size and numbering when there is no contents page", () => {
    const pages = [
      filler(1, [["Overview", 20, 72, 740]]),
      filler(2),
      filler(3, [["2. Methods", 20, 72, 740], ["2.1 Data", 14, 72, 500]]),
      filler(4, [["CONCLUSION", 11, 72, 740]]),
    ];
    const r = buildOutline(pages);
    expect(r.method).toBe("headings");
    const t = flatten(r.nodes).map((x) => [x.node.title, x.node.page, x.depth]);
    expect(t).toContainEqual(["Overview", 1, 0]);
    expect(t).toContainEqual(["2. Methods", 3, 0]);
    expect(t).toContainEqual(["2.1 Data", 3, 1]);
    expect(t).toContainEqual(["CONCLUSION", 4, 0]);
    expect(t.some((x) => String(x[0]).startsWith("body text"))).toBe(false);
  });

  it("works on scans where every line has the same size, using numbering and keywords", () => {
    const flatPage = (n: number, h?: string) => page(n, [...(h ? [[h, 11, 72, 740] as [string, number, number, number]] : []), ...Array.from({ length: 12 }, (_, i): [string, number, number, number] => [`ordinary sentence ${i} that ends here.`, 11, 72, 700 - i * 16])]);
    const r = buildOutline([flatPage(1, "Chapter 1 The Beginning"), flatPage(2), flatPage(3, "1.1 First steps"), flatPage(4, "Chapter 2 The Middle")]);
    expect(flatten(r.nodes).map((x) => [x.node.title, x.node.page, x.depth])).toEqual([["Chapter 1 The Beginning", 1, 0], ["1.1 First steps", 3, 1], ["Chapter 2 The Middle", 4, 0]]);
  });

  it("ignores running headers that repeat on many pages", () => {
    const pages = Array.from({ length: 6 }, (_, i) => filler(i + 1, [["ACME ANNUAL REPORT", 14, 72, 770]]));
    expect(buildOutline(pages).nodes).toHaveLength(0);
  });
});

describe("model refinement", () => {
  const nodes = treeFromLevels([{ title: "Chapter 1", page: 1, level: 1 }, { title: "Figure 3 shows", page: 2, level: 2 }, { title: "Chaptr 2", page: 3, level: 1 }]);
  it("drops, renames and re-levels from a reply, even when the model adds prose", () => {
    const out = applyRefinement(nodes, 'Sure! [{"i":0,"title":"Chapter 1","level":1},{"i":2,"title":"Chapter 2","level":1}]');
    expect(titles(out!)).toEqual(["Chapter 1", "Chapter 2"]);
    expect(flatten(out!).map((x) => x.node.page)).toEqual([1, 3]);
  });
  it("keeps the original on unusable replies", () => {
    expect(applyRefinement(nodes, "no json here")).toBeNull();
    expect(applyRefinement(nodes, "[]")).toBeNull();
    expect(applyRefinement(nodes, '[{"i":99,"title":"x","level":1}]')).toBeNull();
  });
});

describe("the section you are in", () => {
  const tree = treeFromLevels([
    { title: "One", page: 1, level: 1 },
    { title: "One A", page: 3, level: 2 },
    { title: "Two", page: 8, level: 1 },
    { title: "Two A", page: 8, level: 2 },
    { title: "No page", page: null, level: 1 },
  ]);
  const rows = flatten(tree);
  it("follows the page", () => {
    expect(activeEntry(rows, 1)?.title).toBe("One");
    expect(activeEntry(rows, 5)?.title).toBe("One A");
    expect(activeEntry(rows, 9)?.title).toBe("Two A");
  });
  it("has no entry before the first one", () => {
    expect(activeEntry(flatten([node("Late", 4)]), 2)).toBeNull();
  });
});
