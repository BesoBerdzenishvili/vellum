// Zoom from wheel and pinch input, kept apart from the viewer so the maths is tested without a browser.

/** A touchpad pinch reaches the page as a Ctrl + wheel event with a small, fractional `deltaY`. A mouse wheel notch is a whole
 *  number around 100 (or a line count). Ctrl + two-finger scroll sends whole numbers too, so it keeps the gentler step. */
export function isPinchWheel(e: { deltaY: number; deltaMode: number }): boolean {
  return e.deltaMode === 0 && !Number.isInteger(e.deltaY);
}

/** How much one wheel event multiplies the zoom by. A pinch follows your fingers (about 1% per unit); a wheel notch is about 20%. */
export function wheelZoomFactor(e: { deltaY: number; deltaMode: number }): number {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
  const d = Math.max(-100, Math.min(100, e.deltaY * unit));
  return Math.exp(-d * (isPinchWheel(e) ? 0.01 : 0.0018));
}

/** Zoom for a two-finger touch-screen pinch: the starting zoom times how much the fingers moved apart. */
export function pinchScale(start: number, startDistance: number, distance: number): number {
  if (startDistance <= 0 || distance <= 0) return start;
  return start * (distance / startDistance);
}
