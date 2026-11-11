import { useEffect, useRef, useState } from "react";
import { useApp } from "../../store/app";

/** A vertical ruler along the viewer's edge: one tick per page (or per bucket of pages). Click or drag to jump. */
export function PageRuler({ numPages, onJump }: { numPages: number; onJump: (page: number) => void }) {
  const current = useApp((s) => s.currentPage);
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(400);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(el.clientHeight));
    ro.observe(el);
    setH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const ticks = Math.max(1, Math.min(numPages, Math.floor(h / 7)));
  const pageAt = (clientY: number) => {
    const r = ref.current!.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientY - r.top) / r.height));
    return Math.min(numPages, Math.max(1, Math.floor(f * numPages) + 1));
  };
  const activeTick = Math.min(ticks - 1, Math.floor(((current - 1) / numPages) * ticks));

  return (
    <div
      ref={ref}
      className="ruler"
      role="slider"
      aria-label="Page"
      aria-valuemin={1}
      aria-valuemax={numPages}
      aria-valuenow={current}
      tabIndex={0}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDragging(true); onJump(pageAt(e.clientY)); }}
      onPointerMove={(e) => dragging && onJump(pageAt(e.clientY))}
      onPointerUp={() => setDragging(false)}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowRight") onJump(Math.min(numPages, current + 1));
        if (e.key === "ArrowUp" || e.key === "ArrowLeft") onJump(Math.max(1, current - 1));
      }}
    >
      {Array.from({ length: ticks }, (_, i) => (
        <i key={i} className={i === activeTick ? "tick on" : i % 5 === 0 ? "tick major" : "tick"} />
      ))}
      <span className="ruler-readout" style={{ top: `${((activeTick + 0.5) / ticks) * 100}%` }}>{current}</span>
    </div>
  );
}
