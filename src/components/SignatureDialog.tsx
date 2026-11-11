import { useEffect, useRef, useState } from "react";
import { confirmDelete } from "../lib/guard";
import { useApp } from "../store/app";

type Tab = "draw" | "type" | "image";

/** Create a signature to place on pages. Draw it, type it, or use an image. The result is a transparent PNG. */
export function SignatureDialog({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("draw");
  const [name, setName] = useState("");
  const [image, setImage] = useState<string | null>(null);
  const [empty, setEmpty] = useState(true);
  const pad = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const setSignature = useApp((s) => s.setSignature);
  const setTool = useApp((s) => s.setTool);
  const existing = useApp((s) => s.signature);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const ctx = () => pad.current!.getContext("2d")!;
  const pt = (e: React.PointerEvent) => {
    const r = pad.current!.getBoundingClientRect();
    return [((e.clientX - r.left) * pad.current!.width) / r.width, ((e.clientY - r.top) * pad.current!.height) / r.height] as const;
  };
  const styleCtx = () => { const c = ctx(); c.lineWidth = 4; c.lineCap = "round"; c.lineJoin = "round"; c.strokeStyle = "#14161a"; return c; };

  const trim = (src: HTMLCanvasElement): string => {
    const c = src.getContext("2d")!;
    const { data, width, height } = c.getImageData(0, 0, src.width, src.height);
    let x1 = width, y1 = height, x2 = 0, y2 = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 8) { x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y); }
    if (x2 <= x1) return src.toDataURL("image/png");
    const out = document.createElement("canvas");
    const m = 6;
    out.width = x2 - x1 + m * 2; out.height = y2 - y1 + m * 2;
    out.getContext("2d")!.drawImage(src, x1, y1, x2 - x1, y2 - y1, m, m, x2 - x1, y2 - y1);
    return out.toDataURL("image/png");
  };

  const typed = (): string => {
    const c = document.createElement("canvas");
    c.width = 900; c.height = 260;
    const x = c.getContext("2d")!;
    x.fillStyle = "#14161a";
    x.font = `italic 120px "Segoe Script", "Brush Script MT", "Snell Roundhand", "Noto Sans Georgian", cursive`;
    x.textBaseline = "middle";
    x.fillText(name, 20, 130, 860);
    return trim(c);
  };

  const use = () => {
    let data: string | null = null;
    if (tab === "draw" && !empty) data = trim(pad.current!);
    if (tab === "type" && name.trim()) data = typed();
    if (tab === "image" && image) data = image;
    if (!data) return;
    setSignature(data);
    setTool("signature");
    onClose();
  };

  const canUse = (tab === "draw" && !empty) || (tab === "type" && name.trim()) || (tab === "image" && image);

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="sig-title">
        <h2 id="sig-title">Your signature</h2>
        <div className="seg" role="tablist">
          {(["draw", "type", "image"] as Tab[]).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{t === "draw" ? "Draw" : t === "type" ? "Type" : "Use an image"}</button>
          ))}
        </div>

        {tab === "draw" && (
          <div className="sig-pad">
            <canvas
              ref={pad} width={900} height={300}
              onPointerDown={(e) => { drawing.current = true; e.currentTarget.setPointerCapture(e.pointerId); const [x, y] = pt(e); const c = styleCtx(); c.beginPath(); c.moveTo(x, y); c.lineTo(x + 0.1, y); c.stroke(); setEmpty(false); }}
              onPointerMove={(e) => { if (!drawing.current) return; const [x, y] = pt(e); const c = styleCtx(); c.lineTo(x, y); c.stroke(); }}
              onPointerUp={() => (drawing.current = false)}
            />
            <button className="btn-text" onClick={() => { ctx().clearRect(0, 0, 900, 300); setEmpty(true); }}>Clear</button>
          </div>
        )}
        {tab === "type" && (
          <div className="sig-type">
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Type your name" aria-label="Name" />
            <div className="sig-preview" style={{ fontFamily: `"Segoe Script","Brush Script MT","Snell Roundhand","Noto Sans Georgian",cursive` }}>{name || "Preview"}</div>
          </div>
        )}
        {tab === "image" && (
          <div className="sig-type">
            <input type="file" accept="image/png,image/jpeg" aria-label="Signature image" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; const r = new FileReader(); r.onload = () => setImage(String(r.result)); r.readAsDataURL(f); }} />
            {image && <img className="sig-img" src={image} alt="Signature preview" />}
            <p className="muted">A PNG with a transparent background looks best.</p>
          </div>
        )}

        <p className="muted">This places your signature as an image. It is a visual mark, not a certificate-based digital signature.</p>
        <div className="dialog-actions">
          {existing && <button className="btn-text" onClick={() => void confirmDelete("your saved signature", { verb: "Remove" }).then((ok) => { if (ok) { setSignature(null); onClose(); } })}>Remove saved signature</button>}
          <span className="grow" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!canUse} onClick={use}>Use signature</button>
        </div>
      </div>
    </div>
  );
}
