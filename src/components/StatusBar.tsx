import { useApp } from "../store/app";
import { useJobs } from "../store/jobs";

export function StatusBar() {
  const doc = useApp((s) => s.doc);
  const page = useApp((s) => s.currentPage);
  const count = useApp((s) => s.pages.length);
  const annots = useApp((s) => s.annots.length);
  const marks = useApp((s) => s.redactions.length);
  const version = useApp((s) => s.version);
  const jobs = useJobs((s) => s.jobs);
  const cancel = useJobs((s) => s.cancel);
  const job = jobs[0];
  return (
    <footer className="status">
      {job ? (
        <div className="job" role="progressbar" aria-valuenow={job.done} aria-valuemax={job.total}>
          <span>{job.label}</span>
          <div className="meter"><i style={{ width: `${(job.done / Math.max(1, job.total)) * 100}%` }} /></div>
          <span className="num">{job.done}/{job.total}</span>
          <button className="btn-text" onClick={() => cancel(job.id)}>Cancel</button>
        </div>
      ) : (
        <>
          <span className="num">{doc ? `Page ${page} of ${count}` : "No document"}</span>
          {annots > 0 && <span className="num">{annots} unsaved mark{annots === 1 ? "" : "s"}</span>}
          {marks > 0 && <span className="num warn">{marks} redaction mark{marks === 1 ? "" : "s"}</span>}
        </>
      )}
      <span className="grow" />
      <span className="num muted">{version ? `v${version}` : ""}</span>
    </footer>
  );
}
