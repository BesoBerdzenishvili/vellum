import { useApp, type RightTab } from "../store/app";
import { Icon, type IconName } from "./Icon";
import { AskPanel } from "./panels/AskPanel";
import { ListenPanel } from "./panels/ListenPanel";
import { ModelsPanel } from "./panels/ModelsPanel";
import { ToolsPanel } from "./panels/ToolsPanel";

const TABS: { id: RightTab; label: string; icon: IconName }[] = [
  { id: "ask", label: "Assistant", icon: "chat" },
  { id: "listen", label: "Listen", icon: "speaker" },
  { id: "tools", label: "Tools", icon: "tools" },
  { id: "models", label: "Models", icon: "cpu" },
];

/** A press inside the side panel must not collapse the text selected in the document (it is sent to the assistant).
 *  Text fields still take focus normally; the viewer repaints the kept range for them. */
function keepDocSelection(e: React.MouseEvent) {
  const el = e.target as HTMLElement;
  if (el.closest("input, textarea, select, [contenteditable='true']")) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) e.preventDefault();
}

export function RightPanel() {
  const tab = useApp((s) => s.rightTab);
  const setTab = useApp((s) => s.setRightTab);
  return (
    <aside className="side" aria-label="Assistant and tools" onMouseDown={keepDocSelection}>
      <div className="tabs icons" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)} title={t.label}>
            <Icon name={t.icon} size={16} /><span>{t.label}</span>
          </button>
        ))}
      </div>
      <div className="side-body">
        {tab === "ask" && <AskPanel />}
        {tab === "listen" && <ListenPanel />}
        {tab === "tools" && <ToolsPanel />}
        {tab === "models" && <ModelsPanel />}
      </div>
    </aside>
  );
}
