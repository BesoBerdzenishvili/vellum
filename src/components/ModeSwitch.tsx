import type { Mode } from "../lib/types";
import { useApp } from "../store/app";
import { useChat } from "../store/chat";

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "talk", label: "Talk", hint: "Answers only. The assistant never touches your files." },
  { id: "act", label: "Act", hint: "Does what you tell it, using tools, and confirms briefly." },
  { id: "hybrid", label: "Hybrid", hint: "Decides for itself whether to answer, act, or both." },
];

/** Three-position switch for how the assistant behaves. The marker slides; a signal line runs while it works. */
export function ModeSwitch() {
  const mode = useApp((s) => s.mode);
  const setMode = useApp((s) => s.setMode);
  const busy = useChat((s) => s.runId !== null);
  const i = MODES.findIndex((m) => m.id === mode);
  return (
    <div className={`mode${busy ? " busy" : ""}`} role="radiogroup" aria-label="Assistant mode" style={{ ["--i" as string]: i }}>
      <span className="mode-marker" aria-hidden="true" />
      {MODES.map((m) => (
        <button key={m.id} role="radio" aria-checked={m.id === mode} className={m.id === mode ? "on" : ""} title={m.hint} onClick={() => setMode(m.id)}>
          {m.label}
        </button>
      ))}
    </div>
  );
}

export const modeHint = (m: Mode) => MODES.find((x) => x.id === m)!.hint;
