import { describe, expect, it } from "vitest";
import { citeTarget, contextSummary, fitHistory, groupByAge, kindOfPath, splitCites, stripImages, titleFrom } from "./chats";
import type { ChatMeta, ContextItem } from "./types";

const meta = (id: string, updatedMs: number, pinned = false): ChatMeta => ({ id, title: id, createdMs: updatedMs, updatedMs, pinned, context: [], messageCount: 2 });

describe("kindOfPath", () => {
  it("sorts files by what the assistant can do with them", () => {
    expect(kindOfPath("C:\\docs\\Lease.PDF")).toBe("document");
    expect(kindOfPath("/home/a/notes.md")).toBe("file");
    expect(kindOfPath("scan.JPG")).toBe("image");
    expect(kindOfPath("movie.mkv")).toBeNull();
    expect(kindOfPath("README")).toBeNull();
  });
});

describe("titleFrom", () => {
  it("uses the first non-empty line and shortens long ones", () => {
    expect(titleFrom("\n  What is the notice period?  \nSecond line")).toBe("What is the notice period?");
    expect(titleFrom("x".repeat(100))).toHaveLength(58);
    expect(titleFrom("   ")).toBe("New chat");
  });
});

describe("groupByAge", () => {
  it("groups by last use, pinned first, and drops empty groups", () => {
    const now = new Date(2026, 10, 6, 15, 0).getTime();
    const day = 86_400_000;
    const g = groupByAge([meta("old", now - 100 * day), meta("today", now - 1000), meta("pin", now - 50 * day, true), meta("yest", now - day), meta("week", now - 4 * day), meta("month", now - 20 * day)], now);
    expect(g.map((x) => x.label)).toEqual(["Pinned", "Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"]);
    expect(g.map((x) => x.items[0].id)).toEqual(["pin", "today", "yest", "week", "month", "old"]);
    expect(groupByAge([meta("a", now)], now).map((x) => x.label)).toEqual(["Today"]);
    expect(groupByAge([], now)).toEqual([]);
  });
});

describe("stripImages", () => {
  it("replaces pictures with a note and leaves everything else alone", () => {
    const h = [{ role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } }] }, { role: "assistant", content: "ok" }];
    const out = stripImages(h) as { content: unknown }[];
    expect(JSON.stringify(out[0])).not.toContain("base64");
    expect(JSON.stringify(out[0])).toContain("[image not kept]");
    expect(out[1]).toBe(h[1]);
  });
});

describe("fitHistory", () => {
  const u = (t: string) => ({ role: "user", content: t });
  const a = (t: string) => ({ role: "assistant", content: t });
  it("keeps everything that fits", () => {
    const h = [u("a"), a("b"), u("c")];
    expect(fitHistory(h, 10_000)).toEqual(h);
  });
  it("drops the oldest turns and starts at a question", () => {
    const h = [u("x".repeat(500)), a("y".repeat(500)), u("q2"), a("a2"), u("q3")];
    const out = fitHistory(h, 120) as { role: string }[];
    expect(out[0].role).toBe("user");
    expect(out.at(-1)).toBe(h[4]);
    expect(out.length).toBeLessThan(h.length);
  });
  it("never starts on a tool reply", () => {
    const h = [u("q1"), { role: "assistant", content: null, tool_calls: [{ id: "1" }] }, { role: "tool", tool_call_id: "1", content: "r".repeat(300) }, a("done"), u("q2")];
    const out = fitHistory(h, 330) as { role: string }[];
    expect(["user"]).toContain(out[0].role);
  });
  it("always keeps the latest question, even over budget", () => {
    const h = [u("a"), a("b"), u("z".repeat(1000))];
    const out = fitHistory(h, 50);
    expect(out).toEqual([h[2]]);
  });
});

describe("splitCites", () => {
  it("finds page references for the open document and for named files", () => {
    const segs = splitCites("Rent is due monthly [p. 3]. See also [lease.pdf p. 12] and [notes.txt], then [p. 4-6].");
    const cites = segs.filter((s) => s.kind === "cite");
    expect(cites).toEqual([
      { kind: "cite", raw: "p. 3", file: null, page: 3 },
      { kind: "cite", raw: "lease.pdf p. 12", file: "lease.pdf", page: 12 },
      { kind: "cite", raw: "notes.txt", file: "notes.txt", page: null },
      { kind: "cite", raw: "p. 4-6", file: null, page: 4 },
    ]);
    expect(segs.map((s) => (s.kind === "text" ? s.text : "")).join("")).toBe("Rent is due monthly . See also  and , then .");
  });
  it("accepts a comma between the file and the page, and ignores ordinary brackets", () => {
    expect(splitCites("[a b.pdf, p. 2]")[0]).toMatchObject({ file: "a b.pdf", page: 2 });
    expect(splitCites("see [1] and [note]").every((s) => s.kind === "text")).toBe(true);
    expect(splitCites("")).toEqual([]);
  });
});

describe("citeTarget", () => {
  const items: ContextItem[] = [
    { id: "1", kind: "document", path: "C:/x/Lease.pdf", name: "Lease.pdf" },
    { id: "2", kind: "folder", path: "C:/y", name: "y" },
    { id: "3", kind: "file", path: "C:/z/notes.txt", name: "notes.txt" },
  ];
  it("matches by name, ignoring case", () => {
    expect(citeTarget("lease.PDF", items)).toBe("C:/x/Lease.pdf");
    expect(citeTarget("notes.txt", items)).toBe("C:/z/notes.txt");
  });
  it("falls back to files found in a folder, and gives up on strangers", () => {
    expect(citeTarget("sub/a.pdf", items, { "sub/a.pdf": "C:/y/sub/a.pdf" })).toBe("C:/y/sub/a.pdf");
    expect(citeTarget("other.pdf", items)).toBeNull();
  });
});

describe("contextSummary", () => {
  it("lists a couple of names and counts the rest", () => {
    const i = (n: string, kind: ContextItem["kind"] = "document"): ContextItem => ({ id: n, kind, path: n, name: n });
    expect(contextSummary([])).toBe("");
    expect(contextSummary([i("a.pdf")])).toBe("a.pdf");
    expect(contextSummary([i("a.pdf"), i("docs", "folder"), i("c.txt"), i("d.txt")])).toBe("a.pdf, docs/ and 2 more");
  });
});
