import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** A small floating panel anchored to a button. Closes on outside click, Escape, or scroll of the page. */
export function Popover({ anchor, onClose, label, children }: { anchor: HTMLElement; onClose: () => void; label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const w = ref.current?.offsetWidth ?? 220;
    const h = ref.current?.offsetHeight ?? 160;
    setPos({
      left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)),
      top: Math.max(8, Math.min(r.bottom + 6, window.innerHeight - h - 8)),
    });
  }, [anchor]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.contains(t)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", onClose);
    return () => { window.removeEventListener("pointerdown", down, true); window.removeEventListener("keydown", key, true); window.removeEventListener("blur", onClose); };
  }, [anchor, onClose]);

  return <div ref={ref} className="popover" role="dialog" aria-label={label} style={pos}>{children}</div>;
}
