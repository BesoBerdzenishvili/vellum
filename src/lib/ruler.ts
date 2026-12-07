// Page slider maths, kept apart from the component so it is tested without a browser.

/** How close (px) a press must be to the marker to grab it. */
export const MARKER_GRAB = 12;

export function pageAtFraction(f: number, numPages: number): number {
  const c = Math.min(1, Math.max(0, f));
  return Math.min(numPages, Math.max(1, Math.floor(c * numPages) + 1));
}

/** Where a click on the track takes you: one page toward it, or all the way when jump-to-click is on. */
export function clickTarget(current: number, clicked: number, numPages: number, jump: boolean): number {
  if (jump) return clicked;
  if (clicked === current) return current;
  return Math.min(numPages, Math.max(1, current + (clicked > current ? 1 : -1)));
}
