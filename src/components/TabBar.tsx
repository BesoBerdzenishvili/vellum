import { useApp, tabDirty } from "../store/app";
import { Icon } from "./Icon";

/** One tab per open document, like a browser or Acrobat. Always rendered so the layout row keeps its place; empty when nothing is open. */
export function TabBar() {
  const tabs = useApp((s) => s.tabs);
  const active = useApp((s) => s.activeTab);
  // Unsaved dots: read when the list or the active tab changes, and for the active tab whenever it is edited.
  useApp((s) => s.annots);
  useApp((s) => s.saved);
  const switchTab = useApp((s) => s.switchTab);
  const closeTab = useApp((s) => s.closeTab);
  if (!tabs.length) return <div className="tabstrip empty" />;
  return (
    <div className="tabstrip" role="tablist" aria-label="Open documents">
      {tabs.map((t) => (
        <div
          key={t.id}
          role="tab"
          aria-selected={t.id === active}
          tabIndex={t.id === active ? 0 : -1}
          className={`tab${t.id === active ? " on" : ""}`}
          title={t.path}
          onClick={() => switchTab(t.id)}
          onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void closeTab(t.id); } }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); switchTab(t.id); }
            if (e.key === "Delete") void closeTab(t.id);
          }}
        >
          <span className="tab-name">{t.name}</span>
          {tabDirty(t.id) && <span className="doc-dirty" aria-label="Unsaved changes">●</span>}
          <button className="tab-close" aria-label={`Close ${t.name}`} title="Close (Ctrl+W)" onClick={(e) => { e.stopPropagation(); void closeTab(t.id); }}>
            <Icon name="x" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
