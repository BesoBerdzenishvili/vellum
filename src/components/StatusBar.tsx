import { useEffect, useState } from "react";
import { unsavedMarks, useApp } from "../store/app";
import { useBook } from "../store/book";
import { useJobs } from "../store/jobs";

/** "Page [n] of N" where n can be typed. Enter jumps there; Escape or leaving the box puts the current page back. */
function PageJump({ page, count }: { page: number; count: number }) {
  const gotoPage = useApp((s) => s.gotoPage);
  const [text, setText] = useState(String(page));
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!editing) setText(String(page)); }, [page, editing]);

  const go = (raw: string) => {
    if (raw.trim() === "") return;
    gotoPage(Math.min(count, Math.max(1, Math.round(Number(raw)))));
  };
  return (
    <span className="page-jump num">
      <span>Page</span>
      <input
        className="page-input"
        inputMode="numeric"
        aria-label={`Page number, of ${count}`}
        style={{ width: `${Math.max(2, String(count).length + 1)}ch` }}
        value={text}
        onFocus={(e) => { setEditing(true); e.currentTarget.select(); }}
        onChange={(e) => setText(e.target.value.replace(/\D/g, ""))}
        onBlur={() => { setEditing(false); setText(String(page)); }}
        onKeyDown={(e) => {
          e.stopPropagation(); // typing here must not trigger tool shortcuts
          if (e.key === "Enter") { go(text); e.currentTarget.blur(); }
          else if (e.key === "Escape") e.currentTarget.blur();
          else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); gotoPage(Math.min(count, Math.max(1, page + (e.key === "ArrowUp" ? -1 : 1)))); }
        }}
      />
      <span>of {count}</span>
    </span>
  );
}

export function StatusBar() {
  const doc = useApp((s) => s.doc);
  const book = useApp((s) => s.book);
  const bookFraction = useBook((s) => s.fraction);
  const page = useApp((s) => s.currentPage);
  const count = useApp((s) => s.pages.length);
  const annots = useApp((s) => unsavedMarks(s));
  const marks = useApp((s) => s.redactions.length);
  const version = useApp((s) => s.version);
  const jobs = useJobs((s) => s.jobs);
  const cancel = useJobs((s) => s.cancel);
  const job = jobs[0];
  return (
    <footer className="status">
      <div className="status-left">
        {job ? (
          <div className="job" role="progressbar" aria-valuenow={job.done} aria-valuemax={job.total}>
            <span>{job.label}</span>
            <div className="meter"><i style={{ width: `${(job.done / Math.max(1, job.total)) * 100}%` }} /></div>
            <span className="num">{job.done}/{job.total}</span>
            <button className="btn-text" onClick={() => cancel(job.id)}>Cancel</button>
          </div>
        ) : (
          <>
            {!doc && !book && <span className="num">No document</span>}
            {book && <span className="num">{Math.round(bookFraction * 100)}% read</span>}
            {annots > 0 && <span className="num">{annots} unsaved mark{annots === 1 ? "" : "s"}</span>}
            {marks > 0 && <span className="num warn">{marks} redaction mark{marks === 1 ? "" : "s"}</span>}
          </>
        )}
      </div>
      <div className="status-center">{doc && count > 0 && <PageJump page={page} count={count} />}</div>
      <div className="status-right"><span className="num muted">{version ? `v${version}` : ""}</span></div>
    </footer>
  );
}
