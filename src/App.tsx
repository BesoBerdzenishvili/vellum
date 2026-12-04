import { useEffect } from "react";
import { api, EVENTS } from "./lib/api";
import { isTauri, on, onFileDrop, onWindowClose } from "./lib/bridge";
import { confirmDelete, annotLabel, guardUnsaved } from "./lib/guard";
import { onRenderProgress } from "./lib/audio";
import { openDialog, saveDocument } from "./lib/flows";
import { initChatEvents } from "./store/chat";
import { useConfirm } from "./store/confirm";
import { isDirty, useApp } from "./store/app";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { EmptyState } from "./components/EmptyState";
import { LeftRail } from "./components/LeftRail";
import { RightPanel } from "./components/RightPanel";
import { StatusBar } from "./components/StatusBar";
import { Toasts } from "./components/Toasts";
import { Toolbar, TOOL_KEYS } from "./components/Toolbar";
import { Viewer } from "./components/viewer/Viewer";

export function App() {
  const doc = useApp((s) => s.doc);
  const loading = useApp((s) => s.loading);
  const showLeft = useApp((s) => s.showLeft);
  const showRight = useApp((s) => s.showRight);
  const theme = useApp((s) => s.theme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.invert = String(useApp.getState().invertPages);
    const s = useApp.getState();
    void s.refreshSettings().then(() => s.refreshModels());
    void initChatEvents();
    const offs: (() => void)[] = [];
    let dead = false;
    const keep = (p: Promise<() => void>) => p.then((u) => (dead ? u() : offs.push(u))).catch(() => {});
    keep(on(EVENTS.ttsProgress, (p: Parameters<typeof onRenderProgress>[0]) => onRenderProgress(p)));
    // Closing the window with unsaved changes asks first.
    keep(onWindowClose(() => guardUnsaved("close")));
    keep(onFileDrop((paths) => { if (paths[0]) void useApp.getState().open(paths[0]); }));
    // A PDF opened with Vellum from Explorer: at start-up it comes as a launch argument we ask for here;
    // when the app is already running, Rust sends it as an event. Either way it opens like a dropped file.
    const openFromOs = (paths: string[]) => {
      if (paths[0]) void useApp.getState().open(paths[0]);
    };
    api.takeLaunchFiles().then(openFromOs).catch(() => {});
    keep(on<string[]>(EVENTS.openFiles, openFromOs));
    return () => { dead = true; offs.forEach((u) => u()); };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useConfirm.getState().req) return; // a question is open: it owns the keyboard
      const st = useApp.getState();
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      const fail = (err: unknown) => st.notify(err instanceof Error ? err.message : String(err), "error");
      if (e.key === "F11") { e.preventDefault(); void st.toggleFullscreen(); return; }
      if (mod && e.key.toLowerCase() === "o") { e.preventDefault(); openDialog().catch(fail); return; }
      if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); if (st.doc) saveDocument(e.shiftKey).catch(fail); return; }
      if (mod && e.key.toLowerCase() === "f") { e.preventDefault(); st.setLeftTab("find"); return; }
      if (typing) return;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) st.redo(); else st.undo(); return; }
      if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); st.redo(); return; }
      if (mod && (e.key === "=" || e.key === "+")) { e.preventDefault(); st.setScale(st.scale * 1.15); return; }
      if (mod && e.key === "-") { e.preventDefault(); st.setScale(st.scale / 1.15); return; }
      if (mod) return;
      if (e.key === "Delete" || e.key === "Backspace") { 
        const a = st.annots.find((x) => x.id === st.selectedId);
        if (a) { e.preventDefault(); void confirmDelete(annotLabel(a), { undoable: true }).then((ok) => { if (ok) useApp.getState().removeAnnot(a.id); }); }
        return;
      }
      if (e.key === "Escape") {
        if (st.fullscreen) { void st.toggleFullscreen(false); return; }
        st.setTool(st.pointerTool);
        return;
      }
      const tool = TOOL_KEYS[e.key.toLowerCase()];
      if (tool && st.doc) {
        if (tool === "signature" && !st.signature) return; // opened from the toolbar, which owns the dialog
        if (tool === "select" || tool === "hand") st.setPointerTool(tool); // an explicit choice, remembered
        else st.setTool(tool);
      }
    };
    window.addEventListener("keydown", onKey);
    const onFs = () => { if (!isTauri) useApp.setState({ fullscreen: !!document.fullscreenElement }); };
    document.addEventListener("fullscreenchange", onFs);
    const beforeUnload = (e: BeforeUnloadEvent) => { if (isDirty()) { e.preventDefault(); e.returnValue = ""; } };
    // In the desktop app the window-close question above does this job. A plain browser tab gets the browser's own warning.
    if (!isTauri) window.addEventListener("beforeunload", beforeUnload);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("fullscreenchange", onFs); window.removeEventListener("beforeunload", beforeUnload); };
  }, []);

  return (
    <div className="app">
      <Toolbar />
      <div className={`work${showLeft && doc ? " with-left" : ""}${showRight ? " with-right" : ""}`}>
        {showLeft && doc && <LeftRail />}
        <main className="stage">
          {doc ? <Viewer /> : loading ? <div className="empty"><p className="muted">Opening…</p></div> : <EmptyState />}
        </main>
        {showRight && <RightPanel />}
      </div>
      <StatusBar />
      <Toasts />
      <ConfirmDialog />
    </div>
  );
}
