import { create } from "zustand";

export interface ConfirmAction { id: string; label: string; kind?: "primary" | "danger" | "plain" }
export interface ConfirmRequest {
  title: string;
  body?: string;
  actions: ConfirmAction[];
  /** The answer when the dialog is dismissed with Esc. */
  cancelId: string;
  /** The button that has focus first. Destructive questions start on the safe choice. */
  initialId: string;
}
interface State { req: (ConfirmRequest & { resolve: (id: string) => void }) | null }

export const useConfirm = create<State>(() => ({ req: null }));

/** Ask a question in the app's own dialog. Resolves with the id of the chosen action. */
export function ask(req: ConfirmRequest): Promise<string> {
  const prev = useConfirm.getState().req;
  prev?.resolve(prev.cancelId); // a newer question replaces an unanswered one
  return new Promise((resolve) => useConfirm.setState({ req: { ...req, resolve } }));
}

export function answer(id: string) {
  const r = useConfirm.getState().req;
  if (!r) return;
  useConfirm.setState({ req: null });
  r.resolve(id);
}
