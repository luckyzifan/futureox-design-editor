import type { Bounds, Matrix, Point } from '../model'
import { inverse, multiply, nearestPixel, stablePixelEdge, translate, unionBounds } from './affine'
import type { CommandProfile } from './profiles'

export type ArrangementMode = 'start' | 'center' | 'end' | 'distribute'
export interface ArrangementPlan { profile: CommandProfile; offsets: Point[]; pixelOffsets?: Point[] }

function pixelDistribution(order: readonly { r: Bounds; index: number }[], offsets: readonly Point[], axis: 'x' | 'y', overlap: boolean) {
  const first = order[0].r, last = order.at(-1)!.r, inner = order.slice(1, -1)
  const size = axis === 'x' ? 'width' : 'height'
  const separation = (r: Bounds) => overlap ? 0 : r[size]
  // Keep both anchors. Reserve room for every remaining layer from the right
  // before fitting each inner layer as close as possible to its exact position.
  const latest = new Array<number>(inner.length)
  let right = last[axis]
  for (let i = inner.length - 1; i >= 0; i--) {
    right = Math.floor(stablePixelEdge(right - separation(inner[i].r)))
    latest[i] = right
  }
  const fitted = [...offsets]
  let left = first[axis] + separation(first), priorExact = first[axis], changed = false
  for (const [i, { r, index }] of inner.entries()) {
    const exact = r[axis] + offsets[index][axis]
    // Signed gaps remain supported. When the exact command crosses layer
    // origins, keep that plan without offering an order-changing substitute.
    if (exact < priorExact - 1e-9 || exact > last[axis] + 1e-9) return undefined
    priorExact = exact
    const earliest = Math.ceil(stablePixelEdge(left))
    if (earliest > latest[i]) return undefined
    const position = Math.max(earliest, Math.min(latest[i], nearestPixel(exact)))
    if (position !== stablePixelEdge(exact)) {
      fitted[index] = { ...offsets[index], [axis]: position - r[axis] }
      changed = true
    }
    left = position + separation(r)
  }
  return changed ? fitted : undefined
}
/** Bounds are measured by the adapter against its exact snapshot/candidate.
 * The internal Core tag identifies that contract; it grants no authority and measures no geometry.
 * Offsets follow input order. Distribution accepts signed gaps and preserves both
 * original axis span boundaries when equal gaps can fit: the first ordered layer
 * stays fixed, while the last ordered layer stays fixed only when it owns the
 * maximum trailing edge and the feasible gap equals the trailing gap. Prefix
 * constraints keep every layer's start at or after the original start and its
 * end at or before the original maximum end. When those constraints conflict,
 * i.e. equal gaps cannot preserve both boundaries, the legacy trailing-gap
 * layout remains as the documented infeasible-case fallback. */
function validBounds(bounds: Bounds | undefined): bounds is Bounds {
  return !!bounds &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height) &&
    bounds.width >= 0 &&
    bounds.height >= 0
}

export function planArrangement(profile: CommandProfile, rects: readonly Bounds[], axis: 'x' | 'y', mode: ArrangementMode,
  parent?: Bounds, reference?: Bounds, fitPixels = false): ArrangementPlan | null {
  if (!rects.length || (mode === 'distribute' ? rects.length < 3 : rects.length === 1 && !parent && !reference)) return null
  if (!rects.every(validBounds)) return null
  if (parent !== undefined && !validBounds(parent)) return null
  if (reference !== undefined && !validBounds(reference)) return null
  const size = axis === 'x' ? 'width' : 'height'
  const offsets: Point[] = new Array(rects.length)
  const point = (delta: number): Point => axis === 'x' ? { x: delta, y: 0 } : { x: 0, y: delta }
  if (mode === 'distribute') {
    const order = rects.map((r, index) => ({ r, index })).sort((a, b) =>
      a.r[axis] - b.r[axis] || (a.r[axis] + a.r[size]) - (b.r[axis] + b.r[size]) || a.index - b.index)
    const first = order[0].r, last = order[order.length - 1].r
    const maxEnd = Math.max(...order.map(({ r }) => r[axis] + r[size]))
    const span = maxEnd - first[axis]
    const lastOwnsEnd = Math.abs(last[axis] + last[size] - maxEnd) <= 1e-9
    const trailingGap = (span - order.reduce((sum, { r }) => sum + r[size], 0)) / (order.length - 1)
    // Every layer i starts at first.axis + prefixBefore + i * gap and ends at
    // first.axis + prefixThrough + i * gap. The last layer's end is not
    // necessarily the maximum when signed gaps contain a wide inner layer.
    // Bound gap so starts stay at/after the first origin and every prefix end
    // stays at/before maxEnd. Upper is the tightest cap and lands one prefix
    // on maxEnd when feasible.
    let prefix = first[size], lower = -Infinity, upper = Infinity
    for (let i = 1; i < order.length; i++) {
      lower = Math.max(lower, -prefix / i)
      prefix += order[i].r[size]
      upper = Math.min(upper, (span - prefix) / i)
    }
    // If no equal gap satisfies both boundary constraints, keep the legacy
    // trailing gap rather than inventing a non-equal-gap layout.
    const gap = lower <= upper ? upper : trailingGap
    if (!Number.isFinite(gap)) return null
    // Only the layer that owns maxEnd stays pinned, and only when this gap is
    // the original trailing gap; an inner owner moves the last layer instead.
    const pinLast = lastOwnsEnd && Math.abs(gap - trailingGap) <= 1e-9
    let cursor = first[axis]
    for (let at = 0; at < order.length; at++) {
      const { r, index } = order[at]
      // Pin endpoints when they own the span boundaries; if a wider inner layer
      // defines maxEnd, place the final layer at cursor instead of leaving it behind (#4944).
      offsets[index] = point(at === 0 || (at === order.length - 1 && pinLast) ? 0 : cursor - r[axis])
      cursor += r[size] + gap
    }
    if (offsets.some(offset => !Number.isFinite(offset.x) || !Number.isFinite(offset.y))) return null
    const pixelOffsets = fitPixels && pinLast ? pixelDistribution(order, offsets, axis, gap < 0) : undefined
    if (pixelOffsets) return { profile, offsets, pixelOffsets }
  } else {
    const box = reference ?? (rects.length >= 2 ? unionBounds([...rects]) : parent)
    if (!validBounds(box)) return null
    rects.forEach((r, index) => {
      const target = mode === 'start' ? box[axis] : mode === 'end' ? box[axis] + box[size] - r[size] : box[axis] + (box[size] - r[size]) / 2
      offsets[index] = point(target - r[axis])
    })
    if (offsets.some(offset => !Number.isFinite(offset.x) || !Number.isFinite(offset.y))) return null
  }
  return { profile, offsets }
}
/** Convert a measured world-space move to the node's parent-local transform. */
export function translatedLocalTransform(parentWorld: Matrix, world: Matrix, delta: Point): Matrix {
  return multiply(inverse(parentWorld), multiply(translate(delta.x, delta.y), world))
}
