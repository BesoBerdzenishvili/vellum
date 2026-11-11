import { useState } from "react";
import type { ContextKind } from "../../lib/types";
import { addCurrentDocument, pickAndAddFiles, pickAndAddFolder, removeContext, useChat } from "../../store/chat";
import { useApp } from "../../store/app";
import { Icon, type IconName } from "../Icon";
import { Popover } from "../Popover";

const ICON: Record<ContextKind, IconName> = { document: "file", file: "page", image: "scan", folder: "folder" };

/** What this chat can read. Chips are references to your files; removing one never touches the file. */
export function ContextBar() {
  const context = useChat((s) => s.context);
  const missing = useChat((s) => s.missing);
  const doc = useApp((s) => s.doc);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const canAddOpen = doc !== null && !context.some((c) => c.path === doc.path);
  const run = (fn: () => void | Promise<void>) => () => { setAnchor(null); void fn(); };

  return (
    <div className="ctx-bar" role="group" aria-label="Files this chat can read">
      {context.map((c) => (
        <span key={c.id} className={`chip ctx${missing[c.id] ? " missing" : ""}`} title={missing[c.id] ? `Not found: ${c.path}. It was moved or deleted.` : c.path}>
          <Icon name={ICON[c.kind]} size={12} />
          <span className="ctx-name">{c.kind === "folder" ? `${c.name}/` : c.name}</span>
          <button className="ctx-x" aria-label={`Remove ${c.name} from this chat`} onClick={() => removeContext(c.id)}><Icon name="x" size={10} /></button>
        </span>
      ))}
      <button className="chip ctx-add" aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        <Icon name="plus" size={12} /> {context.length ? "Add" : "Add files"}
      </button>
      {anchor && (
        <Popover anchor={anchor} label="Add to this chat" onClose={() => setAnchor(null)}>
          <div className="menu">
            {canAddOpen && <button className="menu-item" onClick={run(addCurrentDocument)}><Icon name="file" size={14} /> This document</button>}
            <button className="menu-item" onClick={run(pickAndAddFiles)}><Icon name="page" size={14} /> Files…</button>
            <button className="menu-item" onClick={run(pickAndAddFolder)}><Icon name="folder" size={14} /> A folder…</button>
          </div>
          <p className="muted small ctx-note">The assistant reads only what is listed here, and only reads it. It never changes these files.</p>
        </Popover>
      )}
    </div>
  );
}
