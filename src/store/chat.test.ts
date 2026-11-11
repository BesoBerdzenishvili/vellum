import { beforeEach, describe, expect, it } from "vitest";

// The stores read browser globals when they load. Outside the desktop shell, api calls use the in-memory preview.
const mem = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) },
  matchMedia: () => ({ matches: false }),
  document: { documentElement: { dataset: {} } },
});
const { useApp } = await import("./app");
const chat = await import("./chat");
const { useChat } = chat;

const doc = (path: string) => ({ path, name: path.split("/").pop()!, key: `k-${path}`, proxy: {} as never, numPages: 3, size: 1 });

beforeEach(async () => {
  useApp.setState({ doc: null });
  await chat.removeAllChats();
});

describe("files a chat can read", () => {
  it("an empty chat follows the open document until you remove the chip", () => {
    useApp.setState({ doc: doc("/a.pdf") });
    chat.syncOpenDocument();
    expect(useChat.getState().context.map((c) => c.path)).toEqual(["/a.pdf"]);

    useApp.setState({ doc: doc("/b.pdf") });
    chat.syncOpenDocument();
    expect(useChat.getState().context.map((c) => c.path)).toEqual(["/b.pdf"]);

    chat.removeContext("open-doc");
    chat.syncOpenDocument();
    expect(useChat.getState().context).toEqual([]);
  });

  it("keeps added files when the viewer moves to another document, and refuses what it cannot read", () => {
    chat.addFiles(["/notes.txt", "/movie.mkv", "/pic.PNG"]);
    expect(useChat.getState().context.map((c) => [c.kind, c.name])).toEqual([["file", "notes.txt"], ["image", "pic.PNG"]]);
    chat.addFiles(["/notes.txt"]);
    expect(useChat.getState().context).toHaveLength(2); // no duplicates

    useApp.setState({ doc: doc("/a.pdf") });
    chat.syncOpenDocument();
    expect(useChat.getState().context.map((c) => c.path)).toEqual(["/a.pdf", "/notes.txt", "/pic.PNG"]);
  });

  it("a chat that has begun does not follow the viewer", () => {
    useApp.setState({ doc: doc("/a.pdf") });
    chat.syncOpenDocument();
    useChat.setState({ chatId: "c1", messages: [{ id: "m1", role: "user", text: "hi" }], context: useChat.getState().context.map((c) => ({ ...c, id: "frozen" })) });
    useApp.setState({ doc: doc("/b.pdf") });
    chat.syncOpenDocument();
    expect(useChat.getState().context.map((c) => c.path)).toEqual(["/a.pdf"]);
    chat.addCurrentDocument();
    expect(useChat.getState().context.map((c) => c.path)).toEqual(["/a.pdf", "/b.pdf"]);
  });
});

describe("saved chats", () => {
  const record = () => ({
    chatId: "c1", title: "Lease questions", createdMs: 1, pinned: false, autoDocOff: true,
    messages: [{ id: "m1", role: "user" as const, text: "hi" }, { id: "m2", role: "assistant" as const, text: "hello", pending: true }],
    history: [{ role: "user", content: [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } }] }],
    context: [{ id: "i1", kind: "document" as const, path: "/a.pdf", name: "a.pdf" }],
  });

  it("an empty chat is not saved", async () => {
    useChat.setState({ ...record(), messages: [] });
    await chat.persistNow(true);
    expect(useChat.getState().chats).toEqual([]);
  });

  it("is saved, listed, and comes back with its files and without pictures", async () => {
    useChat.setState(record());
    await chat.persistNow(true);
    expect(useChat.getState().chats.map((c) => c.id)).toEqual(["c1"]);

    await chat.newChat();
    expect(useChat.getState().messages).toEqual([]);
    expect(useChat.getState().chatId).toBeNull();

    await chat.openChat("c1");
    const s = useChat.getState();
    expect(s.title).toBe("Lease questions");
    expect(s.context.map((c) => c.name)).toEqual(["a.pdf"]);
    expect(s.messages[1].pending).toBe(false); // the reply that was cut off is not "running" any more
    expect(JSON.stringify(s.history)).not.toContain("base64");
  });

  it("can be renamed, pinned and deleted", async () => {
    useChat.setState(record());
    await chat.persistNow(true);

    await chat.renameChat("c1", "  Renamed  ");
    expect(useChat.getState().chats[0].title).toBe("Renamed");
    await chat.renameChat("c1", "   ");
    expect(useChat.getState().chats[0].title).toBe("Renamed");

    await chat.togglePin("c1");
    expect(useChat.getState().chats[0].pinned).toBe(true);

    await chat.removeChats(["c1"]);
    expect(useChat.getState().chats).toEqual([]);
    expect(useChat.getState().chatId).toBeNull(); // deleting the open chat starts a fresh one
  });
});
