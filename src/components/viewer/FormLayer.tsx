import type { PageViewport } from "pdfjs-dist";
import { useEffect, useState } from "react";
import { viewportRect } from "../../lib/annot";
import type { PDFPageProxy } from "../../lib/pdf";
import { useApp } from "../../store/app";

interface Widget {
  fieldName: string;
  fieldType: string;
  fieldValue?: string | string[] | null;
  rect: [number, number, number, number];
  readOnly?: boolean;
  multiLine?: boolean;
  checkBox?: boolean;
  radioButton?: boolean;
  pushButton?: boolean;
  buttonValue?: string;
  options?: { exportValue: string; displayValue: string }[];
  maxLen?: number;
  subtype: string;
}

/** Interactive form fields drawn as real inputs over the page. Values are kept in the store until saved. */
export function FormLayer({ page, viewport }: { page: PDFPageProxy; viewport: PageViewport }) {
  const [fields, setFields] = useState<Widget[]>([]);
  const values = useApp((s) => s.formValues);
  const setForm = useApp((s) => s.setForm);

  useEffect(() => {
    let alive = true;
    page
      .getAnnotations({ intent: "display" })
      .then((a: Widget[]) => alive && setFields(a.filter((x) => x.subtype === "Widget" && x.fieldName && !x.pushButton && ["Tx", "Btn", "Ch"].includes(x.fieldType))))
      .catch(() => {});
    return () => { alive = false; };
  }, [page]);

  if (!fields.length) return null;
  return (
    <div className="form-layer">
      {fields.map((f, i) => {
        const [x1, y1, x2, y2] = viewportRect(viewport, f.rect);
        const style = { left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1), fontSize: Math.max(8, Math.min(Math.abs(y2 - y1) * 0.62, 16 * viewport.scale)) };
        const current = values[f.fieldName];
        const key = `${f.fieldName}-${i}`;

        if (f.fieldType === "Btn" && f.checkBox) {
          const base = typeof f.fieldValue === "string" ? f.fieldValue !== "Off" && f.fieldValue !== "" : false;
          const checked = typeof current === "boolean" ? current : base;
          return <input key={key} className="form-input check" style={style} type="checkbox" disabled={f.readOnly} checked={checked} aria-label={f.fieldName} onChange={(e) => setForm(f.fieldName, e.target.checked)} />;
        }
        if (f.fieldType === "Btn" && f.radioButton) {
          const sel = typeof current === "string" ? current : typeof f.fieldValue === "string" ? f.fieldValue : "";
          return <input key={key} className="form-input check" style={style} type="radio" name={f.fieldName} disabled={f.readOnly} checked={sel === f.buttonValue} aria-label={`${f.fieldName}: ${f.buttonValue}`} onChange={() => setForm(f.fieldName, f.buttonValue ?? "")} />;
        }
        if (f.fieldType === "Ch") {
          const val = typeof current === "string" ? current : Array.isArray(f.fieldValue) ? f.fieldValue[0] : (f.fieldValue ?? "");
          return (
            <select key={key} className="form-input" style={style} disabled={f.readOnly} value={val} aria-label={f.fieldName} onChange={(e) => setForm(f.fieldName, e.target.value)}>
              <option value="" />
              {(f.options ?? []).map((o) => <option key={o.exportValue} value={o.exportValue}>{o.displayValue}</option>)}
            </select>
          );
        }
        const val = typeof current === "string" ? current : typeof f.fieldValue === "string" ? f.fieldValue : "";
        return f.multiLine ? (
          <textarea key={key} className="form-input" style={style} disabled={f.readOnly} maxLength={f.maxLen || undefined} value={val} aria-label={f.fieldName} onChange={(e) => setForm(f.fieldName, e.target.value)} />
        ) : (
          <input key={key} className="form-input" style={style} disabled={f.readOnly} maxLength={f.maxLen || undefined} type="text" value={val} aria-label={f.fieldName} onChange={(e) => setForm(f.fieldName, e.target.value)} />
        );
      })}
    </div>
  );
}
