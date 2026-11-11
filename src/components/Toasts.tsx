import { useApp } from "../store/app";

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  const open = useApp((s) => s.open);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span className="grow">{t.text}</span>
          {t.openPath && <button className="btn-text" onClick={() => { void open(t.openPath!); dismiss(t.id); }}>Open</button>}
          <button className="btn-text" aria-label="Dismiss" onClick={() => dismiss(t.id)}>Close</button>
        </div>
      ))}
    </div>
  );
}
