// Questions that stand between you and losing work: unsaved changes, and every kind of delete.
import { anyDirty, dirtySummary, isDirty, tabDirty, useApp } from "../store/app";
import { ask } from "../store/confirm";
import type { Annot } from "./types";

/** "Delete this note?" For things you can bring back with Undo, say so. */
export async function confirmDelete(what: string, opts: { detail?: string; undoable?: boolean; verb?: string } = {}): Promise<boolean> {
  const verb = opts.verb ?? "Delete";
  const tail = opts.undoable ? "You can bring it back with Undo (Ctrl+Z)." : "This cannot be undone.";
  const id = await ask({
    title: `${verb} ${what}?`,
    body: [opts.detail, tail].filter(Boolean).join(" "),
    actions: [{ id: "cancel", label: "Cancel" }, { id: "yes", label: verb, kind: "danger" }],
    cancelId: "cancel",
    initialId: "cancel",
  });
  return id === "yes";
}

/** How an annotation reads in a question: "this note", "this highlight". */
export function annotLabel(a: Annot): string {
  switch (a.kind) {
    case "note": return "this note";
    case "freeText": return "this text box";
    case "markup": return `this ${a.style === "strikeout" ? "strikethrough" : a.style}`;
    case "ink": return "this drawing";
    case "line": return a.arrow ? "this arrow" : "this line";
    case "shape": return a.shape === "ellipse" ? "this ellipse" : "this rectangle";
    case "image": return "this signature or image";
    default: return "this item";
  }
}

/** Before something replaces or closes the document. Returns true when it is fine to go on. */
export async function guardUnsaved(then: "open" | "close" | "closeDoc"): Promise<boolean> {
  if (!isDirty()) return true;
  const s = useApp.getState();
  const name = s.doc?.name ?? "this document";
  const id = await ask({
    title: `Save changes to ${name}?`,
    body: `You have unsaved changes: ${dirtySummary().join(", ")}. ${then === "closeDoc" ? "Closing this document discards them." : then === "open" ? "Opening another file closes this one." : "Closing the app discards them."}`,
    actions: [
      { id: "save", label: "Save", kind: "primary" },
      { id: "copy", label: "Save as…" },
      { id: "discard", label: "Don't save", kind: "danger" },
      { id: "cancel", label: "Cancel" },
    ],
    cancelId: "cancel",
    initialId: "save",
  });
  if (id === "discard") return true;
  if (id === "cancel") return false;
  try {
    const { saveDocument } = await import("./flows");
    return await saveDocument(id === "copy"); // false when you cancel the save dialog: stay where you are
  } catch (e) {
    s.notify(e instanceof Error ? e.message : String(e), "error");
    return false;
  }
}

/** Before the window closes: every open document with unsaved work gets its own question. Returns true when it is fine to quit. */
export async function guardAllUnsaved(): Promise<boolean> {
  if (!anyDirty()) return true;
  const st = useApp.getState();
  for (const t of st.tabs) {
    if (!useApp.getState().tabs.some((x) => x.id === t.id)) continue;
    if (!tabDirty(t.id)) continue;
    useApp.getState().switchTab(t.id); // so the question names the right document
    if (!(await guardUnsaved("close"))) return false;
  }
  return true;
}
