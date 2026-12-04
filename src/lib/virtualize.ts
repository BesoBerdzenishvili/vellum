// Which pages the viewer keeps mounted. Pure, so tests can prove no scroll position leaves a blank gap.

/** Index of the page whose top is at or above `y` (offsets has one entry per page plus the total height). */
export function pageIndexAt(offsets: number[], y: number): number {
  let lo = 0, hi = Math.max(0, offsets.length - 2);
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (offsets[mid] <= y) lo = mid; else hi = mid - 1; }
  return lo;
}

/** Pages to mount: from one screen above the viewport to two screens below it. */
export function visibleRange(offsets: number[], top: number, height: number): [number, number] {
  return [pageIndexAt(offsets, Math.max(0, top - height)), pageIndexAt(offsets, top + height * 2)];
}
