import { useEffect, useRef, useState } from "react";
import { buildOutlineFlow, linkContentsFlow } from "../lib/flows";
import {
  activeEntry, addAfter, addNode, countNodes, findNode, flatten, indentNode, moveNode, node, outdentNode, removeNode, shiftNode, updateNode, type DropWhere,
} from "../lib/outline";
import { confirmDelete } from "../lib/guard";
import { sourceOf } from "../lib/pages";
import { currentSourcePage, useApp } from "../store/app";
import { useJobs } from "../store/jobs";
import { Icon } from "./Icon";

/** The document's outline: build it from the text, then edit it by hand. Each entry points at a page.
 *  Save and Save as write it into the PDF. */
export function OutlinePanel() {
  const doc = useApp((s) => s.doc);
  const outline = useApp((s) => s.outline);
  const links = useApp((s) => s.links);
  const hasModel = useApp((s) => !!s.settings?.active.llm);
  const setOutline = useApp((s) => s.setOutline);
  const setLinks = useApp((s) => s.setLinks);
  const gotoSource = useApp((s) => s.gotoSource);
  const notify = useApp((s) => s.notify);
  const running = useJobs((s) => s.jobs.length > 0);
  const [sel, setSel] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; where: DropWhere } | null>(null);
  const [busy, setBusy] = useState<"build" | "links" | null>(null);
  const [useModel, setUseModel] = useState(true);
  const dragId = useRef<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** The page of the opened file you are reading, which moves as you scroll. */
  const here = useApp((s) => sourceOf(s.pages, s.currentPage) ?? s.currentPage);
  const activeId = activeEntry(flatten(outline), here)?.id ?? null;

  // The highlight stays on the section you are in. Scrolling moves it; clicking an entry still selects that entry,
  // and it keeps the selection while you are on that entry's page (two entries can share a page).
  useEffect(() => {
    if (!activeId || editing) return;
    setSel((cur) => {
      const curNode = cur ? findNode(outline, cur) : null;
      const act = findNode(outline, activeId);
      return curNode && act && curNode.page === act.page ? cur : activeId;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);
  useEffect(() => {
    listRef.current?.querySelector(".o-row.sel")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  // A selected entry that was removed (for example by undo) is no longer selected.
  useEffect(() => { if (sel && !findNode(outline, sel)) setSel(null); if (editing && !findNode(outline, editing)) setEditing(null); }, [outline, sel, editing]);
  if (!doc) return null;

  const fail = (e: unknown) => notify(e instanceof Error ? e.message : String(e), "error");
  const build = async (headingsOnly = false) => {
    setBusy("build");
    try {
      const r = await buildOutlineFlow({ headingsOnly, useModel: useModel && hasModel });
      notify(`Built an outline with ${r.count} entr${r.count === 1 ? "y" : "ies"} from ${r.method === "contents" ? "the printed contents page" : "the headings in the text"}${r.refined ? ", tidied by the model" : ""}. Undo brings the old one back.${r.note ? " " + r.note : ""}`, "ok");
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const link = async () => {
    setBusy("links");
    try {
      const n = await linkContentsFlow();
      notify(`Added ${n} link${n === 1 ? "" : "s"} to the contents page. Save to write them into the file.`, "ok");
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  /** Asks, then deletes an entry and anything nested under it. */
  const remove = async (id: string) => {
    const n = findNode(outline, id);
    if (!n) return;
    const below = countNodes(n.children);
    const ok = await confirmDelete(`"${n.title || "Untitled"}"`, { detail: below ? `Its ${below} sub-entr${below === 1 ? "y" : "ies"} go with it.` : undefined, undoable: true });
    if (!ok) return;
    setOutline(removeNode(useApp.getState().outline, id));
    setSel((v) => (v === id ? null : v));
  };
  const add = (child: boolean) => {
    const here = currentSourcePage();
    const entry = node("New entry", here);
    const parent = sel ? findNode(outline, sel) : null;
    setOutline(child && parent ? addNode(outline, entry, parent.id) : sel ? addAfter(outline, sel, entry) : addNode(outline, entry));
    setSel(entry.id);
    setEditing(entry.id);
  };

  const selected = sel ? findNode(outline, sel) : null;
  const rows = flatten(outline);

  const onDragOver = (e: React.DragEvent, id: string) => {
    if (!dragId.current) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    setDrop({ id, where: y < 0.28 ? "before" : y > 0.72 ? "after" : "inside" });
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const from = dragId.current, to = drop;
    dragId.current = null; setDrop(null);
    if (from && to) setOutline(moveNode(outline, from, to.id, to.where));
  };

  return (
    <div className="outline-panel" onKeyDown={(e) => {
      if (editing || !sel) return;
      if (e.key === "Delete") { e.preventDefault(); void remove(sel); }
      if (e.key === "F2") { e.preventDefault(); setEditing(sel); }
    }}>
      <div className="org-bar outline-bar">
        <button className="btn sm" disabled={!!busy || running} onClick={() => void build()} title="Find chapter titles in the text and build the outline from them">
          <Icon name="sparkle" size={14} /> {busy === "build" ? "Reading…" : "Build outline"}
        </button>
        <button className="btn sm" disabled={!!busy || running} onClick={() => void link()} title="Make each line of the printed contents page a link to its page">
          <Icon name="link" size={14} /> {busy === "links" ? "Reading…" : "Link contents page"}
        </button>
      </div>
      {hasModel && (
        <label className="outline-opt"><input type="checkbox" checked={useModel} onChange={(e) => setUseModel(e.target.checked)} /> Let the language model tidy the result</label>
      )}
      <div className="org-bar outline-tools" role="toolbar" aria-label="Edit the outline">
        <button className="icon-btn" title="Add entry for this page" onClick={() => add(false)}><Icon name="plus" size={16} /></button>
        <button className="icon-btn" title="Add a sub-entry" disabled={!selected} onClick={() => add(true)}><Icon name="folder" size={16} /></button>
        <button className="icon-btn" title="Rename or change page (F2)" disabled={!selected} onClick={() => selected && setEditing(selected.id)}><Icon name="edit" size={16} /></button>
        <button className="icon-btn" title="Point at the page you are on" disabled={!selected} onClick={() => selected && setOutline(updateNode(outline, selected.id, { page: currentSourcePage() }))}><Icon name="page" size={16} /></button>
        <button className="icon-btn" title="Move up" disabled={!selected} onClick={() => selected && setOutline(shiftNode(outline, selected.id, -1))}><Icon name="up" size={16} /></button>
        <button className="icon-btn" title="Move down" disabled={!selected} onClick={() => selected && setOutline(shiftNode(outline, selected.id, 1))}><Icon name="down" size={16} /></button>
        <button className="icon-btn" title="Make it a sub-entry of the one above" disabled={!selected} onClick={() => selected && setOutline(indentNode(outline, selected.id))}><Icon name="indent" size={16} /></button>
        <button className="icon-btn" title="Move it up one level" disabled={!selected} onClick={() => selected && setOutline(outdentNode(outline, selected.id))}><Icon name="outdent" size={16} /></button>
        <button className="icon-btn" title="Delete entry (Del)" disabled={!selected} onClick={() => { if (selected) void remove(selected.id); }}><Icon name="trash" size={16} /></button>
      </div>

      {links.length > 0 && (
        <div className="org-apply">
          <span>{links.length} contents link{links.length === 1 ? "" : "s"}, not saved yet</span>
          <button className="btn-text" onClick={() => void confirmDelete(`${links.length} contents link${links.length === 1 ? "" : "s"}`, { undoable: true, verb: "Remove" }).then((ok) => ok && setLinks([]))}>Remove</button>
        </div>
      )}

      {outline.length === 0 ? (
        <div className="pad">
          <p className="muted">This document has no outline yet.</p>
          <p className="muted small">Build one from the text, or add entries by hand. Each entry jumps to a page. For scans, run Scan cleanup &amp; OCR first so there is text to read.</p>
        </div>
      ) : (
        <ul ref={listRef} className="outline editable" role="tree" aria-label="Outline">
          {rows.map(({ node: n, depth }) => (
            <li key={n.id} role="treeitem" aria-selected={sel === n.id} aria-level={depth + 1}>
              {editing === n.id ? (
                <EntryForm title={n.title} page={n.page} max={doc.numPages} depth={depth}
                  onCancel={() => setEditing(null)}
                  onSave={(title, page) => { setOutline(updateNode(outline, n.id, { title, page })); setEditing(null); }} />
              ) : (
                <div
                  className={`o-row${sel === n.id ? " sel" : ""}${drop?.id === n.id ? ` drop-${drop.where}` : ""}`}
                  style={{ paddingLeft: 6 + depth * 14 }}
                  draggable
                  onDragStart={(e) => { dragId.current = n.id; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", n.title); }}
                  onDragEnd={() => { dragId.current = null; setDrop(null); }}
                  onDragOver={(e) => onDragOver(e, n.id)}
                  onDragLeave={() => setDrop((d) => (d?.id === n.id ? null : d))}
                  onDrop={onDrop}
                >
                  <button className="o-title" tabIndex={sel === n.id || (!sel && n === rows[0].node) ? 0 : -1}
                    onClick={() => { setSel(n.id); if (n.page) gotoSource(n.page); }}
                    onDoubleClick={() => setEditing(n.id)}>
                    {n.title || <em>Untitled</em>}
                  </button>
                  <span className="num muted o-page">{n.page ? `p. ${n.page}` : "no page"}</span>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {outline.length > 0 && <p className="muted small pad">{countNodes(outline)} entries. Drag an entry onto another to move it; drop on the middle to nest it. Save or Save as writes the outline into the PDF.</p>}
    </div>
  );
}

function EntryForm({ title, page, max, depth, onSave, onCancel }: { title: string; page: number | null; max: number; depth: number; onSave: (t: string, p: number | null) => void; onCancel: () => void }) {
  const [t, setT] = useState(title);
  const [p, setP] = useState(page ? String(page) : "");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const num = p.trim() === "" ? null : Number(p);
  const bad = num !== null && (!Number.isInteger(num) || num < 1 || num > max);
  const submit = () => { if (!bad && t.trim()) onSave(t.trim(), num); };
  return (
    <form className="o-edit" style={{ marginLeft: 6 + depth * 14 }} onSubmit={(e) => { e.preventDefault(); submit(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }}>
      <input ref={ref} value={t} aria-label="Entry title" onChange={(e) => setT(e.target.value)} />
      <label className="o-pg">p. <input className="num-in" inputMode="numeric" value={p} aria-label={`Page, 1 to ${max}`} aria-invalid={bad} onChange={(e) => setP(e.target.value)} /></label>
      <button className="icon-btn sm" type="submit" title="Save entry" disabled={bad || !t.trim()}><Icon name="check" size={14} /></button>
      <button className="icon-btn sm" type="button" title="Cancel" onClick={onCancel}><Icon name="x" size={14} /></button>
    </form>
  );
}
