export type SubmenuPoint = Readonly<{ x: number; y: number }>
export type SubmenuBounds = Readonly<{ left: number; right: number; top: number; bottom: number }>

function crossSign(p1: SubmenuPoint, p2: SubmenuPoint, p3: SubmenuPoint): number {
  return (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y)
}

/**
 * Standard menu-aim safe-triangle check: returns true while the pointer is
 * moving diagonally from `prevPoint` into the open submenu's near vertical edge,
 * preventing accidental submenu closure as the pointer crosses neighboring rows.
 */
export function isPointInSubmenuTriangle(
  point: SubmenuPoint,
  prevPoint: SubmenuPoint | null,
  submenuRect: SubmenuBounds | null,
  margin = 10,
): boolean {
  if (!prevPoint || !submenuRect) return false
  const width = submenuRect.right - submenuRect.left
  const height = submenuRect.bottom - submenuRect.top
  if (width <= 0 || height <= 0) return false
  const opensRight = submenuRect.left >= prevPoint.x
  const opensLeft = submenuRect.right <= prevPoint.x
  if (!opensRight && !opensLeft) return false
  const nearX = opensRight ? submenuRect.left : submenuRect.right
  // Only protect movement heading toward the open submenu's near edge.
  if (opensRight && point.x < prevPoint.x) return false
  if (opensLeft && point.x > prevPoint.x) return false
  if (point.x === prevPoint.x && point.y === prevPoint.y) return false
  const topCorner: SubmenuPoint = { x: nearX, y: submenuRect.top - margin }
  const bottomCorner: SubmenuPoint = { x: nearX, y: submenuRect.bottom + margin }
  const d1 = crossSign(point, prevPoint, topCorner)
  const d2 = crossSign(point, topCorner, bottomCorner)
  const d3 = crossSign(point, bottomCorner, prevPoint)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

export function computeSubmenuPosition(
  triggerRect: SubmenuBounds,
  submenuSize: Readonly<{ width: number; height: number }>,
  viewport: Readonly<{ width: number; height: number }>,
  margin = 8,
  gap = 4,
): { left: number; top: number; maxHeight: number; side: 'right' | 'left' } {
  const width = Math.max(submenuSize.width, 200)
  const rightLeft = triggerRect.right + gap
  const fitsRight = rightLeft + width <= viewport.width - margin
  const leftSide = Math.max(margin, triggerRect.left - width - gap)
  const side: 'right' | 'left' = fitsRight || rightLeft - margin < leftSide ? 'right' : 'left'
  const left = side === 'right'
    ? Math.max(margin, Math.min(rightLeft, viewport.width - width - margin))
    : leftSide
  const maxHeight = Math.max(120, viewport.height - margin * 2)
  const effectiveHeight = Math.min(Math.max(submenuSize.height, 40), maxHeight)
  const top = Math.max(margin, Math.min(triggerRect.top - 6, viewport.height - margin - effectiveHeight))
  return { left, top, maxHeight, side }
}
