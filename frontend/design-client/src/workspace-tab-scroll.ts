export type TabScrollSpan = { left: number; width: number }

/** Horizontal scroll offset for a tab list that reveals `target` without
 * leaving a partially clipped tab at the left edge. Tab boundaries are the
 * left edges of the laid-out tabs; the first boundary at or after the offset
 * needed to show the target wins, so a glyph is never cut from the left.
 * Returns the current offset when the target is already inside an aligned
 * window. The browser clamps the result to the real scroll range. */
export function alignedTabScrollLeft(
  scrollLeft: number,
  viewportWidth: number,
  spans: readonly TabScrollSpan[],
  target: TabScrollSpan,
): number {
  if (!Number.isFinite(scrollLeft) || !Number.isFinite(viewportWidth) || viewportWidth <= 0 || !spans.length) return scrollLeft
  const start = Math.max(0, scrollLeft)
  const end = start + viewportWidth
  const targetEnd = target.left + target.width
  const desired = target.width > viewportWidth || target.left < start
    ? Math.max(0, target.left)
    : targetEnd > end ? targetEnd - viewportWidth : start
  // `spans` follows DOM order, so their left edges increase. The target's own
  // left edge is a boundary at or after `desired`, guaranteeing the target is
  // not clipped on the left. A narrower tab then ellipsizes its label instead
  // of letting the container cut a character in half.
  const boundary = spans.find(span => Number.isFinite(span.left) && span.left >= desired - 0.5)?.left
  return Math.max(0, boundary ?? desired)
}
