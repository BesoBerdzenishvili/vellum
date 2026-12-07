import { useEffect, useRef, useState } from "react";
import { clickTarget, MARKER_GRAB, pageAtFraction } from "../../lib/ruler";
import { useApp } from "../../store/app";

/** A vertical ruler along the viewer's edge: one tick per page (or per bucket of pages).
 *  Drag the marker to travel far. A click on the track moves one page toward the click, so a stray click cannot throw you
 *  across the document. With "Jump to the clicked spot" on (File menu), a click goes straight there. */
export function PageRuler({ numPages, onJump }: { numPages: number; onJump: (page: number) => void }) {
  const current = useApp((s) => s.currentPage);
  const jumpToClick = useApp((s) => s.jumpToClick);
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
    return pageAtFraction((clientY - r.top) / r.height, numPages);
  };
  const activeTick = Math.min(ticks - 1, Math.floor(((current - 1) / numPages) * ticks));
  /** Pixel position of the marker, to tell a grab of the marker from a click on the track. */
  const markerY = ((activeTick + 0.5) / ticks) * h;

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
      onPointerDown={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const y = e.clientY - r.top;
        if (Math.abs(y - markerY) <= MARKER_GRAB) { e.currentTarget.setPointerCapture(e.pointerId); setDragging(true); return; }
        const to = clickTarget(current, pageAt(e.clientY), numPages, jumpToClick);
        if (to !== current) onJump(to);
      }}
      onPointerMove={(e) => dragging && onJump(pageAt(e.clientY))}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowRight") onJump(Math.min(numPages, current + 1));
        if (e.key === "ArrowUp" || e.key === "ArrowLeft") onJump(Math.max(1, current - 1));
      }}
    >
      {Array.from({ length: ticks }, (_, i) => (
        <i key={i} className={i === activeTick ? "tick on" : i % 5 === 0 ? "tick major" : "tick"} />
      ))}
      <span className={`ruler-readout${dragging ? " drag" : ""}`} style={{ top: `${((activeTick + 0.5) / ticks) * 100}%` }}>{current}</span>
    </div>
  );
}

