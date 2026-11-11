import { useEffect, useRef, useState } from "react";
import { css } from "../lib/annot";
import { confirmDelete } from "../lib/guard";
import type { Rgb } from "../lib/types";
import { rgbToHex, sameColor } from "../store/palette";
import { ColorPicker } from "./ColorPicker";
import { Icon } from "./Icon";

/** Colour slots (latest first) and a colour picker. The picker is the way to add a slot: a colour you pick joins the
 *  slots as a new one and never changes an existing one. Used for pen colours and for the highlighter. */
export function ColorPanel({ title, colors, onUse, onRemove }: {
  title: string; colors: Rgb[]; onUse: (c: Rgb) => void; onRemove: (c: Rgb) => void;
}) {
  const current = colors[0];
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<Rgb>(current);
  const dirty = useRef(false);
  const latest = useRef({ draft, onUse });
  latest.current = { draft, onUse };

  const finish = () => {
    if (dirty.current) onUse(latest.current.draft);
    dirty.current = false;
    setPicking(false);
  };
  // Closing the panel by clicking away also keeps what you picked.
  useEffect(() => () => { if (dirty.current) latest.current.onUse(latest.current.draft); }, []);

  return (
    <div className="color-panel">
      <div className="label">{title}</div>
      <div className="slots" role="listbox" aria-label={title}>
        {colors.map((c, i) => (
          <span key={rgbToHex(c)} className="slot-wrap">
            <button role="option" aria-selected={i === 0} className={`slot${i === 0 ? " on" : ""}`} style={{ background: css(c) }} title={rgbToHex(c)} aria-label={rgbToHex(c)} onClick={() => onUse(c)} />
            {colors.length > 1 && !sameColor(c, current) && (
              <button className="slot-x" title="Remove this color" aria-label={`Remove ${rgbToHex(c)}`} onClick={() => void confirmDelete(`the color ${rgbToHex(c)}`, { verb: "Remove", detail: "Things already drawn in it keep their color." }).then((ok) => ok && onRemove(c))}><Icon name="x" size={8} /></button>
            )}
          </span>
        ))}
      </div>

      {picking ? (
        <>
          <ColorPicker value={draft} onChange={(c) => { dirty.current = !sameColor(c, current); setDraft(c); }} onCommit={finish} />
          <button className="btn sm" onClick={finish}>
            <span className="picker-chip" style={{ background: css(draft) }} /> Done
          </button>
        </>
      ) : (
        <button className="btn sm picker" title="Pick any color. It is added as a new slot." aria-expanded={false} onClick={() => { setDraft(current); dirty.current = false; setPicking(true); }}>
          <span className="picker-chip" style={{ background: css(current) }} />
          <Icon name="plus" size={14} /> Pick a new color
        </button>
      )}
      <p className="muted small">The color you pick is added as a new slot. Hover a slot and press ✕ to remove it. The latest four show in the toolbar, and slots are remembered.</p>
    </div>
  );
}
