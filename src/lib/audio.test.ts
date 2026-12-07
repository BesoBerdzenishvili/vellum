import { beforeEach, describe, expect, it, vi } from "vitest";

// ---- a small stand-in for the browser's audio element: play() takes a moment and is aborted by pause(), like the real one
class FakeAudio extends EventTarget {
  private _src: string | null = null;
  paused = true;
  ended = false;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  preservesPitch = false;
  plays = 0;
  private pending: { resolve: () => void; reject: (e: unknown) => void } | null = null;
  get src() { return this._src ?? ""; }
  set src(v: string) { this._src = v; this.paused = true; this.pending?.reject(new DOMException("aborted", "AbortError")); this.pending = null; }
  getAttribute(n: string) { return n === "src" ? this._src : null; }
  removeAttribute(n: string) { if (n === "src") this._src = null; }
  load() {}
  play() {
    this.paused = false;
    this.plays++;
    return new Promise<void>((resolve, reject) => {
      this.pending = { resolve, reject };
      setTimeout(() => { if (this.pending) { this.pending = null; resolve(); this.dispatchEvent(new Event("playing")); } }, 2);
    });
  }
  pause() {
    this.paused = true;
    this.pending?.reject(new DOMException("aborted", "AbortError"));
    this.pending = null;
  }
  finish() { this.paused = true; this.ended = true; this.dispatchEvent(new Event("pause")); this.dispatchEvent(new Event("ended")); this.ended = false; }
}

const chunkCalls: string[] = [];
let release: (() => void) | null = null;
let slow = false;

vi.mock("./api", () => ({
  api: {
    ttsChunk: vi.fn(async (_k: string, text: string) => {
      chunkCalls.push(text);
      if (slow) await new Promise<void>((r) => { release = r; });
      return new ArrayBuffer(8);
    }),
    ttsSplit: vi.fn(async (t: string) => t.split("|")),
    ttsVoices: vi.fn(), ttsCoverage: vi.fn(), ttsPrerender: vi.fn(), ttsCancel: vi.fn(), ttsCacheStats: vi.fn(), ttsCacheClear: vi.fn(),
  },
}));
vi.mock("./pdf", () => ({ getPageText: vi.fn() }));
vi.mock("../store/app", () => ({
  useApp: Object.assign(() => ({}), {
    getState: () => ({ doc: { key: "doc1", numPages: 1, proxy: {} }, tabs: [{ key: "doc1" }], gotoSource: vi.fn() }),
    subscribe: vi.fn(),
  }),
  currentSourcePage: () => 1,
}));

const fake = new FakeAudio();
(globalThis as unknown as { Audio: unknown }).Audio = function () { return fake; };
URL.createObjectURL = () => `blob:${Math.random()}`;
URL.revokeObjectURL = () => {};

const R = await import("./audio");
const tick = (ms = 12) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  slow = false; release = null; chunkCalls.length = 0; fake.plays = 0;
  R.stop();
  await tick(4);
  chunkCalls.length = 0; fake.plays = 0;
});

describe("reading a queue", () => {
  it("only asks for chunks that exist, including at the end", async () => {
    await R.readText("one|two", 1);
    await tick();
    expect([...chunkCalls].sort()).toEqual(["one", "two"]);
    expect(R.useReader.getState().error).toBeNull();
    fake.finish(); await tick();
    expect(chunkCalls.filter((t) => t === "undefined")).toHaveLength(0);
    fake.finish(); await tick();
    expect(R.useReader.getState().status).toBe("idle"); // clean end after the last chunk
    expect(chunkCalls).toHaveLength(2);
  });

  it("a single chunk makes a single request", async () => {
    await R.readText("only", 1);
    await tick();
    expect(chunkCalls).toEqual(["only"]);
  });
});

describe("pause and resume", () => {
  it("a pause pressed while audio is loading keeps it silent, and Resume plays that same sentence once", async () => {
    slow = true;
    const started = R.readText("a|b", 1);
    await tick();
    R.pause();
    expect(R.useReader.getState().status).toBe("paused");
    release?.(); slow = false;
    await started; await tick(20);
    expect(fake.plays).toBe(0);
    expect(fake.paused).toBe(true);
    expect(R.useReader.getState().status).toBe("paused");
    R.resume(); await tick(20);
    expect(fake.plays).toBe(1);
    expect(R.useReader.getState().status).toBe("playing");
    expect(R.useReader.getState().index).toBe(0);
  });

  it("a pause pressed while play() is starting wins", async () => {
    const started = R.readText("a|b", 1);
    await tick(1);
    R.pause();
    await started; await tick(20);
    expect(fake.paused).toBe(true);
    expect(R.useReader.getState().status).toBe("paused");
  });

  it("Resume continues the loaded sentence without fetching it again", async () => {
    await R.readText("a|b|c", 1);
    await tick(20);
    const before = chunkCalls.length;
    R.pause();
    await tick();
    R.resume(); await tick(20);
    expect(chunkCalls.length).toBe(before);
    expect(R.useReader.getState().status).toBe("playing");
    expect(R.useReader.getState().index).toBe(0);
  });

  it("sound that starts after Pause is silenced", async () => {
    await R.readText("a|b", 1);
    await tick(20);
    R.pause();
    fake.paused = false;
    fake.dispatchEvent(new Event("playing"));
    expect(fake.paused).toBe(true);
    expect(R.useReader.getState().status).toBe("paused");
  });

  it("a sentence that ends while paused does not start the next one", async () => {
    await R.readText("a|b|c", 1);
    await tick(20);
    R.pause();
    const plays = fake.plays;
    fake.finish(); await tick(20); // the end lands just after the pause
    expect(fake.plays).toBe(plays);
    expect(R.useReader.getState().status).toBe("paused");
    expect(R.useReader.getState().index).toBe(1);
    R.resume(); await tick(20);
    expect(R.useReader.getState().status).toBe("playing");
    expect(R.useReader.getState().index).toBe(1);
  });
});

describe("moving around", () => {
  it("Next twice quickly lands on one sentence and plays it once", async () => {
    await R.readText("a|b|c|d", 1);
    await tick(20);
    fake.plays = 0;
    R.next(); R.next();
    await tick(30);
    expect(R.useReader.getState().index).toBe(2);
    expect(fake.plays).toBe(1);
    expect(R.useReader.getState().status).toBe("playing");
  });

  it("Previous never goes below the first sentence, and Stop ends everything", async () => {
    await R.readText("a|b", 1);
    await tick(20);
    R.prev(); await tick(20);
    expect(R.useReader.getState().index).toBe(0);
    R.stop();
    expect(R.useReader.getState().status).toBe("idle");
    expect(fake.paused).toBe(true);
  });

  it("a slow load from before Stop cannot start playing afterwards", async () => {
    slow = true;
    const started = R.readText("a|b", 1);
    await tick();
    R.stop();
    release?.(); slow = false;
    await started; await tick(20);
    expect(fake.plays).toBe(0);
    expect(R.useReader.getState().status).toBe("idle");
  });

  it("changing the voice while paused stays paused", async () => {
    await R.readText("a|b", 1);
    await tick(20);
    R.pause();
    await R.setVoice("other");
    await tick(20);
    expect(R.useReader.getState().status).toBe("paused");
    expect(fake.paused).toBe(true);
  });

  it("speed changes reach the element", () => {
    R.setSpeed(1.5);
    expect(fake.playbackRate).toBe(1.5);
    expect(fake.defaultPlaybackRate).toBe(1.5);
  });
});
