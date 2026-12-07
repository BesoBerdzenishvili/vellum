import { useCallback, useRef, useState } from "react";
import { basename } from "../lib/bridge";
import { openDialog, saveDocument } from "../lib/flows";
import {  useApp } from "../store/app";
import { Popover } from "./Popover";

/** "C:\\Users\\me\\Books" for the line under a recent file's name. */
function folderOf(path: string): string {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i > 0 ? path.slice(0, i) : "";
}

/** The top strip: the File menu on the left and the title of the open document in the middle. */
export function MenuBar() {
  const hasPdf = useApp((s) => !!s.doc);
  const hasTab = useApp((s) => !!s.activeTab);
  const recent = useApp((s) => s.recent);
  const jump = useApp((s) => s.jumpToClick);
  const setJump = useApp((s) => s.setJumpToClick);
  const notify = useApp((s) => s.notify);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [sub, setSub] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setAnchor(null); setSub(false); }, []);
  const run = (p: Promise<unknown>) => { close(); p.catch((e) => notify(e instanceof Error ? e.message : String(e), "error")); };

  return (
    <div className="menubar">
      <div className="menubar-left" role="menubar" aria-label="Menu">
        <button
          ref={btn}
          className={`menu-top${anchor ? " on" : ""}`}
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={!!anchor}
          onClick={(e) => (anchor ? close() : setAnchor(e.currentTarget))}
        >File</button>
      </div>
      <div className="menubar-right" />
      {anchor && (
        <Popover anchor={anchor} onClose={close} label="File menu">
          <div className="menu file-menu" role="menu">
            <button className="menu-item" role="menuitem" onClick={() => run(openDialog())}>
              <span className="grow">Open…</span><span className="num muted">Ctrl+O</span>
            </button>
            <div className="menu-sub-host" onMouseEnter={() => setSub(true)} onMouseLeave={() => setSub(false)}>
              <button className="menu-item" role="menuitem" aria-haspopup="menu" aria-expanded={sub} onClick={() => setSub((v) => !v)} onFocus={() => setSub(true)}>
                <span className="grow">Recently opened</span><span className="muted" aria-hidden="true">▸</span>
              </button>
              {sub && (
                <div className="menu submenu" role="menu" aria-label="Recently opened">
                  {recent.length === 0 && <div className="menu-empty muted">No recent files yet</div>}
                  {recent.slice(0, 10).map((p) => (
                    <button key={p} className="menu-item recent" role="menuitem" title={p} onClick={() => run(useApp.getState().open(p))}>
                      <span className="recent-name">{basename(p)}</span>
                      <span className="recent-dir muted">{folderOf(p)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button className="menu-item" role="menuitem" disabled={!hasTab} onClick={() => { const id = useApp.getState().activeTab; close(); if (id) void useApp.getState().closeTab(id); }}>
              <span className="grow">Close</span><span className="num muted">Ctrl+W</span>
            </button>
            <hr className="menu-sep" />
            <button className="menu-item" role="menuitem" disabled={!hasPdf} onClick={() => run(saveDocument(false))}>
              <span className="grow">Save</span><span className="num muted">Ctrl+S</span>
            </button>
            <button className="menu-item" role="menuitem" disabled={!hasPdf} onClick={() => run(saveDocument(true))}>
              <span className="grow">Save as…</span><span className="num muted">Ctrl+Shift+S</span>
            </button>
            <hr className="menu-sep" />
            <button className="menu-item" role="menuitemcheckbox" aria-checked={jump} onClick={() => setJump(!jump)}
              title="Off: clicking the page slider moves one page toward the click. Drag the marker to travel far. On: a click goes straight to that spot.">
              <span className="grow">Jump to the clicked spot on the page slider</span>
              <span className={`switch${jump ? " on" : ""}`} aria-hidden="true"><i /></span>
            </button>
          </div>
        </Popover>
      )}
    </div>
  );
}
