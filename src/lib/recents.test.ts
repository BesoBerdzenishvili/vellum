import { beforeEach, describe, expect, it } from "vitest";

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
  } as Storage;
});

describe("recent files", () => {
  it("keeps the newest ten, once each, whatever the path spelling", async () => {
    const { pushRecent, recentFiles } = await import("./recents");
    for (let i = 1; i <= 12; i++) pushRecent(`C:\\docs\\f${i}.pdf`);
    pushRecent("c:/DOCS/f5.pdf");
    const list = recentFiles();
    expect(list).toHaveLength(10);
    expect(list[0]).toBe("c:/DOCS/f5.pdf");
    expect(list.filter((p) => p.toLowerCase().includes("f5.pdf"))).toHaveLength(1);
    expect(list).not.toContain("C:\\docs\\f1.pdf");
  });

  it("can forget a file that no longer exists", async () => {
    const { pushRecent, dropRecent } = await import("./recents");
    pushRecent("/a.pdf"); pushRecent("/b.pdf");
    expect(dropRecent("/A.pdf")).toEqual(["/b.pdf"]);
  });
});

describe("reading position", () => {
  it("is remembered per file", async () => {
    const { savePosition, getPosition } = await import("./recents");
    savePosition("C:\\x\\book.pdf", { page: 10 });
    expect(getPosition("c:/x/book.pdf")?.page).toBe(10);
    expect(getPosition("c:/x/other.pdf")).toBeNull();
  });
});

describe("ebook layout", () => {
  it("is remembered per book, so changing one does not change another", async () => {
    const { getBookFlow, saveBookFlow } = await import("./recents");
    expect(getBookFlow("/a.epub")).toBe("paginated");
    saveBookFlow("/a.epub", "paginated");
    saveBookFlow("/b.epub", "paginated");
    saveBookFlow("/a.epub", "scrolled");
    expect(getBookFlow("/a.epub")).toBe("scrolled");
    expect(getBookFlow("/b.epub")).toBe("paginated");
    saveBookFlow("/b.epub", "scrolled");
    saveBookFlow("/a.epub", "paginated");
    expect(getBookFlow("/b.epub")).toBe("scrolled");
    expect(getBookFlow("C:\\X\\A.epub")).toBe("paginated"); // never opened: starts with the layout used last
  });
});
