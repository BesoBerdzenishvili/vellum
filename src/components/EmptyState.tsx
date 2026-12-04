import { openDialog } from "../lib/flows";
import { useApp } from "../store/app";

export function EmptyState() {
  const notify = useApp((s) => s.notify);
  const openError = useApp((s) => s.openError);
  const open = useApp((s) => s.open);
  return (
    <div className="empty">
      <div className="empty-grid" aria-hidden="true" />
      <div className="empty-body">
        <h1>Vellum</h1>
        <p>Read, mark up and work on PDFs. The assistant and the voice run on this computer.</p>
        {openError && (
          <div className="page-error" role="alert" style={{ position: "static", padding: 16 }}>
            <p>{openError.message}</p>
            <button className="btn" onClick={() => void open(openError.path, { force: true })}>Try again</button>
          </div>
        )}
        <button className="btn primary lg" onClick={() => openDialog().catch((e) => notify(String(e), "error"))}>Open a PDF</button>
        <p className="muted small">Or drop a file anywhere in this window. Ctrl+O also works.</p>
      </div>
    </div>
  );
}
