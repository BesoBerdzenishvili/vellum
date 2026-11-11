import { describe, expect, it } from "vitest";
import { answer, ask, useConfirm } from "./confirm";

const q = (title: string) => ({ title, actions: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], cancelId: "no", initialId: "no" });

describe("confirm questions", () => {
  it("resolves with the chosen action and closes", async () => {
    const p = ask(q("Delete?"));
    expect(useConfirm.getState().req?.title).toBe("Delete?");
    answer("yes");
    expect(await p).toBe("yes");
    expect(useConfirm.getState().req).toBeNull();
  });
  it("a newer question cancels an unanswered one instead of leaving it hanging", async () => {
    const first = ask(q("First"));
    const second = ask(q("Second"));
    expect(await first).toBe("no");
    expect(useConfirm.getState().req?.title).toBe("Second");
    answer("yes");
    expect(await second).toBe("yes");
  });
  it("answering with nothing open does nothing", () => {
    expect(() => answer("yes")).not.toThrow();
  });
});
