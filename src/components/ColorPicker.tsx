import { useRef, useState } from "react";
import { COLOR_FORMATS, type ColorFormat, from255, hslToRgb, hsvToRgb, loadColorFormat, parseHex, rgbToHex, rgbToHsl, rgbToHsv, saveColorFormat, to255, type Hsv } from "../lib/color";
import type { Rgb } from "../lib/types";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** An inline colour picker: a square for saturation and brightness, a hue slider, and fields in HEX, RGB or HSL.
 *  The format you choose is remembered between sessions. `onChange` fires on every edit. */
export function ColorPicker({ value, onChange, onCommit }: { value: Rgb; onChange: (c: Rgb) => void; onCommit?: () => void }) {
  const [fmt, setFmt] = useState<ColorFormat>(loadColorFormat);
  // Hue is kept apart from the colour: greys and blacks have no hue, and dragging would otherwise snap it to red.
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(value));
  const area = useRef<HTMLDivElement>(null);

  const pickFormat = (f: ColorFormat) => { setFmt(f); saveColorFormat(f); };
  const setFromHsv = (n: Hsv) => { setHsv(n); onChange(hsvToRgb(n)); };
  const setFromRgb = (c: Rgb) => { const n = rgbToHsv(c); setHsv({ h: n.s === 0 || n.v === 0 ? hsv.h : n.h, s: n.s, v: n.v }); onChange(c); };

  const drag = (e: React.PointerEvent) => {
    const el = area.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setFromHsv({ h: hsv.h, s: clamp((e.clientX - r.left) / r.width, 0, 1), v: 1 - clamp((e.clientY - r.top) / r.height, 0, 1) });
  };
  const key = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    setFromHsv({ h: hsv.h, s: clamp(hsv.s + m[0], 0, 1), v: clamp(hsv.v + m[1], 0, 1) });
  };

  const rgb255 = to255(value);
  const hsl = rgbToHsl(value);
  const enter = (e: React.KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); onCommit?.(); } };

  return (
    <div className="cpicker">
      <div
        ref={area}
        className="cp-area"
        style={{ "--hue": hsv.h } as React.CSSProperties}
        tabIndex={0}
        role="slider"
        aria-label="Saturation and brightness"
        aria-valuetext={`saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`}
        aria-valuenow={Math.round(hsv.v * 100)}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag(e); }}
        onPointerMove={(e) => { if (e.buttons) drag(e); }}
        onKeyDown={key}
      >
        <span className="cp-knob" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: rgbToHex(value) }} />
      </div>
      <input className="cp-hue" type="range" min={0} max={360} value={Math.round(hsv.h)} aria-label="Hue" onChange={(e) => setFromHsv({ ...hsv, h: Number(e.target.value) })} />

      <div className="cp-tabs" role="tablist" aria-label="Color format">
        {COLOR_FORMATS.map((f) => (
          <button key={f} role="tab" aria-selected={fmt === f} className={fmt === f ? "on" : ""} onClick={() => pickFormat(f)}>{f.toUpperCase()}</button>
        ))}
      </div>

      {fmt === "hex" && (
        <label className="cp-field wide">
          <span>Hex</span>
          <HexInput value={rgbToHex(value)} onValid={(c) => setFromRgb(c)} onKeyDown={enter} />
        </label>
      )}
      {fmt === "rgb" && (
        <div className="cp-fields">
          {(["R", "G", "B"] as const).map((l, i) => (
            <NumField key={l} label={l} value={rgb255[i]} min={0} max={255} onValid={(n) => { const t = [...rgb255] as [number, number, number]; t[i] = n; setFromRgb(from255(...t)); }} onKeyDown={enter} />
          ))}
        </div>
      )}
      {fmt === "hsl" && (
        <div className="cp-fields">
          <NumField label="H" value={Math.round(hsl.h)} min={0} max={360} onValid={(n) => setFromRgb(hslToRgb(n, hsl.s, hsl.l))} onKeyDown={enter} />
          <NumField label="S" value={Math.round(hsl.s)} min={0} max={100} onValid={(n) => setFromRgb(hslToRgb(hsl.h, n, hsl.l))} onKeyDown={enter} />
          <NumField label="L" value={Math.round(hsl.l)} min={0} max={100} onValid={(n) => setFromRgb(hslToRgb(hsl.h, hsl.s, n))} onKeyDown={enter} />
        </div>
      )}
    </div>
  );
}

/** A text field that keeps what you are typing until it is a valid value. */
function useDraft(shown: string) {
  const [draft, setDraft] = useState<string | null>(null);
  return { text: draft ?? shown, setDraft, clear: () => setDraft(null) };
}

function HexInput({ value, onValid, onKeyDown }: { value: string; onValid: (c: Rgb) => void; onKeyDown: (e: React.KeyboardEvent) => void }) {
  const d = useDraft(value);
  return (
    <input
      value={d.text}
      spellCheck={false}
      maxLength={7}
      aria-label="Hex color"
      onChange={(e) => { d.setDraft(e.target.value); const c = parseHex(e.target.value); if (c) onValid(c); }}
      onBlur={d.clear}
      onKeyDown={onKeyDown}
    />
  );
}

function NumField({ label, value, min, max, onValid, onKeyDown }: { label: string; value: number; min: number; max: number; onValid: (n: number) => void; onKeyDown: (e: React.KeyboardEvent) => void }) {
  const d = useDraft(String(value));
  return (
    <label className="cp-field">
      <span>{label}</span>
      <input
        inputMode="numeric"
        value={d.text}
        aria-label={label}
        onChange={(e) => {
          d.setDraft(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== "" && Number.isFinite(n)) onValid(clamp(Math.round(n), min, max));
        }}
        onBlur={d.clear}
        onKeyDown={onKeyDown}
      />
    </label>
  );
}
