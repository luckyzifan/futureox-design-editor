import { apply } from './geometry'
import type { Bounds, ConstraintAnchor, Constraints, Matrix } from './model'

export type FigmaConstraintGuideSegment = {
  key: string
  x1: number
  y1: number
  x2: number
  y2: number
  axis: ConstraintAnchor
}

/** Constraint guides live in the parent frame's axes. Compute them against the
 * parent's local box and transform the endpoints through its world matrix, so
 * rotated parents keep the guides aligned with and inside their own edges. */
export function sketchConstraintGuideSegments(
  parent: { width: number; height: number; matrix: Matrix },
  child: Bounds,
  constraints: Partial<Pick<Constraints, 'horizontal' | 'vertical'>> | undefined,
): FigmaConstraintGuideSegment[] {
  // Sketch pins are fixed edges: unpinned (scale) and fixed-center axes do not
  // draw edge rails.
  return figmaConstraintGuideSegments(parent, child, constraints).filter(segment =>
    segment.axis !== 'scale' && segment.axis !== 'center')
}

export function figmaConstraintGuideSegments(
  parent: { width: number; height: number; matrix: Matrix },
  child: Bounds,
  constraints: Partial<Pick<Constraints, 'horizontal' | 'vertical'>> | undefined,
): FigmaConstraintGuideSegment[] {
  const pMinX = 0, pMaxX = parent.width
  const pMinY = 0, pMaxY = parent.height
  const cMinX = child.x, cMaxX = child.x + child.width
  const cMinY = child.y, cMaxY = child.y + child.height
  const cMidX = (cMinX + cMaxX) / 2, cMidY = (cMinY + cMaxY) / 2
  const h = constraints?.horizontal ?? 'start'
  const v = constraints?.vertical ?? 'start'
  const local: FigmaConstraintGuideSegment[] = []
  if (h === 'start' || h === 'stretch' || h === 'scale')
    local.push({ key: 'h-left', x1: pMinX, y1: cMidY, x2: cMinX, y2: cMidY, axis: h })
  if (h === 'end' || h === 'stretch' || h === 'scale')
    local.push({ key: 'h-right', x1: cMaxX, y1: cMidY, x2: pMaxX, y2: cMidY, axis: h })
  if (h === 'center')
    local.push({ key: 'h-center', x1: (pMinX + pMaxX) / 2, y1: Math.min(pMinY, cMinY), x2: (pMinX + pMaxX) / 2, y2: Math.max(pMaxY, cMaxY), axis: h })
  if (v === 'start' || v === 'stretch' || v === 'scale')
    local.push({ key: 'v-top', x1: cMidX, y1: pMinY, x2: cMidX, y2: cMinY, axis: v })
  if (v === 'end' || v === 'stretch' || v === 'scale')
    local.push({ key: 'v-bottom', x1: cMidX, y1: cMaxY, x2: cMidX, y2: pMaxY, axis: v })
  if (v === 'center')
    local.push({ key: 'v-center', x1: Math.min(pMinX, cMinX), y1: (pMinY + pMaxY) / 2, x2: Math.max(pMaxX, cMaxX), y2: (pMinY + pMaxY) / 2, axis: v })
  return local.map(({ key, x1, y1, x2, y2, axis }) => {
    const start = apply(parent.matrix, { x: x1, y: y1 })
    const end = apply(parent.matrix, { x: x2, y: y2 })
    return { key, x1: start.x, y1: start.y, x2: end.x, y2: end.y, axis }
  })
}
