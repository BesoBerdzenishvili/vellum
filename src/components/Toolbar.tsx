import { useCallback, useState } from "react";
import { openDialog, saveDocument } from "../lib/flows";
import { css } from "../lib/annot";
import { isText } from "../lib/transform";
import type { Tool } from "../lib/types";
import { useApp } from "../store/app";
import { rgbToHex, useHighlightPalette, usePenPalette } from "../store/palette";
import { ColorPanel } from "./ColorPanel";
import { Popover } from "./Popover";
import { Icon, type IconName } from "./Icon";
import { ModeSwitch } from "./ModeSwitch";
import { SignatureDialog } from "./SignatureDialog";

const TOOLS: { id: Tool; icon: IconName; label: string; key: string }[][] = [
  [
    { id: "highlight", icon: "highlight", label: "Highlight selected text", key: "H" },
    { id: "underline", icon: "underline", label: "Underline selected text", key: "U" },
    { id: "strikeout", icon: "strikeout", label: "Strike out selected text", key: "S" },
  ],
  [
    { id: "note", icon: "note", label: "Sticky note", key: "N" },
    { id: "text", icon: "text", label: "Text box", key: "T" },
    { id: "draw", icon: "draw", label: "Freehand drawing", key: "D" },
  ],
  [
    { id: "rect", icon: "rect", label: "Rectangle", key: "R" },
    { id: "ellipse", icon: "ellipse", label: "Ellipse", key: "E" },
    { id: "line", icon: "line", label: "Line", key: "L" },
    { id: "arrow", icon: "arrow", label: "Arrow", key: "A" },
  ],
  [
    { id: "signature", icon: "signature", label: "Place signature", key: "G" },
    { id: "redact", icon: "redact", label: "Mark area for redaction", key: "X" },
  ],
];

const POINTERS: { id: "select" | "hand"; icon: IconName; label: string; key: string }[] = [
  { id: "select", icon: "select", label: "Select and move", key: "V" },
  { id: "hand", icon: "hand", label: "Drag pages", key: "P" },
];

export const TOOL_KEYS: Record<string, Tool> = Object.fromEntries([...POINTERS, ...TOOLS.flat()].map((t) => [t.key.toLowerCase(), t.id]));

export function Toolbar() {
  const s = useApp();
  const has = !!s.doc;
  const [signing, setSigning] = useState(false);
  const [menu, setMenu] = useState<{ kind: "pointer" | "highlight" | "colors"; anchor: HTMLElement } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const pen = usePenPalette((p) => p.colors);
  const penRemove = usePenPalette((p) => p.remove);
  const hl = useHighlightPalette();
  const pointer = POINTERS.find((p) => p.id === s.pointerTool)!;
  const picked = s.annots.find((a) => a.id === s.selectedId);
  const showSize = s.tool === "text" || (!!picked && isText(picked));
  const pickedSize = picked?.kind === "freeText" ? picked.fontSize : picked?.kind === "image" && picked.text ? picked.text.fontSize : s.fontSize;
  const sizes = [...new Set([8, 10, 12, 14, 18, 24, 36, 48, pickedSize])].sort((a, b) => a - b);
  const openMenu = (kind: "pointer" | "highlight" | "colors") => (e: React.MouseEvent<HTMLElement>) => {
    e.preventDefault();
    setMenu({ kind, anchor: e.currentTarget });
  };
  const run = (p: Promise<unknown>) => p.catch((e) => s.notify(e instanceof Error ? e.message : String(e), "error"));

  return (
    <header className="toolbar">
      <div className="tb-group">
        <button className="icon-btn" title="Open (Ctrl+O)" onClick={() => run(openDialog())}><Icon name="open" /></button>
        <button className="icon-btn" title="Save (Ctrl+S)" disabled={!has} onClick={() => run(saveDocument(false))}><Icon name="save" /></button>
        <button className="btn-text" title="Save a copy (Ctrl+Shift+S)" disabled={!has} onClick={() => run(saveDocument(true))}>Save a copy</button>
        <button className="icon-btn" title="Undo (Ctrl+Z)" disabled={!s.past.length} onClick={s.undo}><Icon name="undo" /></button>
        <button className="icon-btn" title="Redo (Ctrl+Shift+Z)" disabled={!s.future.length} onClick={s.redo}><Icon name="redo" /></button>
      </div>

      <div className="tb-group tools" role="toolbar" aria-label="Annotation tools">
        <div className="tb-cluster">
          <button
            className={`icon-btn has-menu${s.tool === "select" || s.tool === "hand" ? " on" : ""}`}
            title={`${pointer.label} (${pointer.key}). Right-click for more tools`}
            aria-pressed={s.tool === pointer.id}
            aria-haspopup="menu"
            disabled={!has}
            onClick={() => s.setTool(s.pointerTool)}
            onContextMenu={openMenu("pointer")}
          >
            <Icon name={s.tool === "hand" ? "hand" : pointer.icon} />
          </button>
        </div>
        {TOOLS.map((g, gi) => (
          <div className="tb-cluster" key={gi}>
            {g.map((t) => (
              <button
                key={t.id}
                className={`icon-btn${s.tool === t.id ? " on" : ""}${t.id === "highlight" ? " has-menu" : ""}`}
                title={`${t.label} (${t.key})${t.id === "highlight" ? ". Right-click to choose colours" : ""}`}
                aria-haspopup={t.id === "highlight" ? "dialog" : undefined}
                onContextMenu={t.id === "highlight" ? openMenu("highlight") : undefined}
                aria-pressed={s.tool === t.id}
                disabled={!has}
                onClick={() => {
                  if (t.id === "signature" && !s.signature) { setSigning(true); return; }
                  s.setTool(t.id);
                }}
              >
                <Icon name={t.icon} />
                {t.id === "highlight" && <i className="hl-bar" style={{ background: css(hl.colors[0]) }} />}
              </button>
            ))}
          </div>
        ))}
        {s.signature && <button className="btn-text" disabled={!has} onClick={() => setSigning(true)}>Edit signature</button>}
      </div>

      <div className="tb-group swatches" aria-label="Colour">
        {pen.slice(0, 4).map((c, i) => (
          <button key={rgbToHex(c)} className={`swatch${i === 0 ? " on" : ""}`} style={{ background: css(c) }} title={rgbToHex(c)} aria-label={rgbToHex(c)} aria-pressed={i === 0} disabled={!has} onClick={() => s.setColor(c)} />
        ))}
        <button className="icon-btn sm" title="All colors and color picker" aria-haspopup="dialog" onClick={openMenu("colors")}><Icon name="more" size={16} /></button>
        {showSize && (
          <select className="select-sm" aria-label="Text size" value={pickedSize} disabled={!has} onChange={(e) => s.setFontSize(Number(e.target.value))}>
            {sizes.map((n) => <option key={n} value={n}>{n} pt text</option>)}
          </select>
        )}
        <select className="select-sm" aria-label="Line width" value={s.strokeWidth} disabled={!has} onChange={(e) => s.setStrokeWidth(Number(e.target.value))}>
          {[1, 2, 3, 5, 8].map((w) => <option key={w} value={w}>{w} pt</option>)}
        </select>
      </div>

      <div className="tb-spacer" />

      <div className="tb-group">
        <button className="icon-btn" title="Zoom out (-)" disabled={!has} onClick={() => s.setScale(s.scale / 1.15)}><Icon name="zoomOut" /></button>
        <span className="readout" aria-live="polite">{has ? `${Math.round(s.scale * 100)}%` : "—"}</span>
        <button className="icon-btn" title="Zoom in (+)" disabled={!has} onClick={() => s.setScale(s.scale * 1.15)}><Icon name="zoomIn" /></button>
        <button className={`icon-btn${s.fit === "width" ? " on" : ""}`} title="Fit width" disabled={!has} onClick={() => s.setScale(s.scale, "width")}><Icon name="fitWidth" /></button>
        <button className={`icon-btn${s.fit === "page" ? " on" : ""}`} title="Fit page" disabled={!has} onClick={() => s.setScale(s.scale, "page")}><Icon name="fitPage" /></button>
        <button className={`icon-btn${s.fullscreen ? " on" : ""}`} title={s.fullscreen ? "Exit full screen (F11 or Esc)" : "Full screen (F11)"} aria-pressed={s.fullscreen} onClick={() => void s.toggleFullscreen()}><Icon name={s.fullscreen ? "exitFullscreen" : "fullscreen"} /></button>
      </div>

      <ModeSwitch />

      <div className="tb-group">
        {s.theme === "dark" && (
          <button className={`icon-btn${s.invertPages ? " on" : ""}`} title="Invert page colours for night reading" aria-pressed={s.invertPages} onClick={() => s.setInvert(!s.invertPages)}>
            <Icon name="page" />
          </button>
        )}
        <button className="icon-btn" title={s.theme === "dark" ? "Switch to light" : "Switch to dark"} onClick={() => s.setTheme(s.theme === "dark" ? "light" : "dark")}>
          <Icon name={s.theme === "dark" ? "sun" : "moon"} />
        </button>
        <button className={`icon-btn${s.showLeft ? " on" : ""}`} title="Pages and find" aria-pressed={s.showLeft} onClick={s.toggleLeft}><Icon name="sidebar" /></button>
        <button className={`icon-btn${s.showRight ? " on" : ""}`} title="Assistant and tools" aria-pressed={s.showRight} onClick={s.toggleRight}><Icon name="panel" /></button>
      </div>
      {signing && <SignatureDialog onClose={() => setSigning(false)} />}
      {menu?.kind === "pointer" && (
        <Popover anchor={menu.anchor} onClose={closeMenu} label="Pointer tools">
          <div className="menu" role="menu">
            {POINTERS.map((p) => (
              <button key={p.id} role="menuitemradio" aria-checked={s.pointerTool === p.id} className={`menu-item${s.pointerTool === p.id ? " on" : ""}`} onClick={() => { s.setPointerTool(p.id); closeMenu(); }}>
                <Icon name={p.icon} size={16} /><span className="grow">{p.label}</span><span className="num muted">{p.key}</span>
              </button>
            ))}
          </div>
        </Popover>
      )}
      {menu?.kind === "highlight" && (
        <Popover anchor={menu.anchor} onClose={closeMenu} label="Highlight colours">
          <ColorPanel title="Highlight colour" colors={hl.colors} onUse={(c) => { hl.use(c); s.setTool("highlight"); }} onRemove={hl.remove} />
        </Popover>
      )}
      {menu?.kind === "colors" && (
        <Popover anchor={menu.anchor} onClose={closeMenu} label="All colours">
          <ColorPanel title="Colours" colors={pen} onUse={s.setColor} onRemove={penRemove} />
        </Popover>
      )}
    </header>
  );
}
