import { useEffect, useRef } from "react";
import { answer, useConfirm } from "../store/confirm";

/** The app's own question box. Esc answers with the cancel choice; focus starts on the safe button. */
export function ConfirmDialog() {
  const req = useConfirm((s) => s.req);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!req) return;
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLButtonElement>(`[data-id="${req.initialId}"]`)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); answer(req.cancelId); }
      if (e.key === "Tab" && box.current) { // keep focus inside the dialog
        const btns = [...box.current.querySelectorAll<HTMLButtonElement>("button")];
        const i = btns.indexOf(document.activeElement as HTMLButtonElement);
        const next = btns[(i + (e.shiftKey ? -1 : 1) + btns.length) % btns.length];
        e.preventDefault(); next?.focus();
      }
      e.stopPropagation(); // no shortcut (Delete, tool keys, Ctrl+Z…) acts on the page behind the question
    };
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("keydown", onKey, true); before?.focus?.(); };
  }, [req]);

  if (!req) return null;
  return (
    <div className="scrim" onPointerDown={(e) => { if (e.target === e.currentTarget) answer(req.cancelId); }}>
      <div ref={box} className="dialog confirm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-body">
        <h2 id="confirm-title">{req.title}</h2>
        {req.body && <p id="confirm-body" className="muted">{req.body}</p>}
        <div className="dialog-actions confirm-actions">
          {req.actions.map((a) => (
            <button key={a.id} data-id={a.id} className={`btn${a.kind === "primary" ? " primary" : ""}${a.kind === "danger" ? " danger" : ""}`} onClick={() => answer(a.id)}>{a.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}
