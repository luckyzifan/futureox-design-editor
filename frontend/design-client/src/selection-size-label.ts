import type { Bounds, Matrix, Point } from './model'
import { selectionChromeChipWidth } from './canvas-measurements'

// Display-only formatting for the on-canvas W×H chip. Two decimal places match
// the selection chip in Figma and drop float noise such as 20.6079998016.
// Authored geometry and Inspector metrics stay exact; this never writes back.
const dimensionFormat = new Intl.NumberFormat('en-US', { useGrouping: false, minimumFractionDigits: 0, maximumFractionDigits: 2 })
export function formatLogicalDimension(value: number): string {
  return Number.isFinite(value) ? dimensionFormat.format(Object.is(value, -0) ? 0 : value) : '—'
}
/** Preserve the established selection/Inspector unit contract: single geometry
 * uses local axes times world-basis axis magnitudes (never a rotated world AABB).
 * Groups measure their children in group axes; multi-selection uses its aggregate.
 * Changing ancestor-scale semantics requires a coordinated property/resize change. */
export function selectionSizeLabel(local: Pick<Bounds, 'width'|'height'> | null, aggregate: Pick<Bounds, 'width'|'height'>, basis?: Matrix): string {
  const width = local ? local.width * (basis ? Math.hypot(basis[0],basis[1]) : 1) : aggregate.width
  const height = local ? local.height * (basis ? Math.hypot(basis[2],basis[3]) : 1) : aggregate.height
  return `${formatLogicalDimension(width)} × ${formatLogicalDimension(height)}`
}

export type SelectionSizePillLayout = {
  /** World-space midpoint of the chosen bottom-facing edge. */
  anchor: Point
  /** Right-handed unit screen basis `[ux, uy, nx, ny]` (det = +1) where `u`
   * runs left-to-right along the edge and `n` points strictly outward. */
  basis: [number, number, number, number]
  /** Upright SVG rotation in degrees (`atan2(uy, ux) * 180 / PI`). */
  angle: number
  /** Outward clearance from edge midpoint to text baseline (CSS px). */
  offsetY: number
  /** Edge chosen after avoiding canvas text. Absent on the legacy default layout. */
  placement?: SelectionSizePillPlacement
}

export type SelectionSizePillPlacement = 'bottom' | 'top' | 'right' | 'left'

/** Place the Figma W × H size pill cleanly outside the most downward-facing
 * screen edge of the selection quad, tilted along that edge and always upright. */
export function selectionSizePillLayout(
  corners: readonly Point[],
  fallbackBox: Pick<Bounds, 'x' | 'y' | 'width' | 'height'>,
  offsetY = 21,
): SelectionSizePillLayout {
  const fallback: SelectionSizePillLayout = {
    anchor: { x: fallbackBox.x + fallbackBox.width / 2, y: fallbackBox.y + fallbackBox.height },
    basis: [1, 0, 0, 1],
    angle: 0,
    offsetY,
  }
  if (corners.length < 3 || corners.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return fallback
  let cx = 0, cy = 0
  for (const point of corners) { cx += point.x; cy += point.y }
  cx /= corners.length; cy /= corners.length
  let best: { mid: Point; nx: number; ny: number; index: number } | undefined
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i], b = corners[(i + 1) % corners.length]
    const ex = b.x - a.x, ey = b.y - a.y
    const len = Math.hypot(ex, ey)
    if (!(len > 1e-6)) continue
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    const tx = ex / len, ty = ey / len
    let nx = -ty, ny = tx
    const outDot = (mid.x - cx) * nx + (mid.y - cy) * ny
    if (outDot < -1e-9 || (Math.abs(outDot) <= 1e-9 && (ny < 0 || (Math.abs(ny) <= 1e-9 && nx < 0)))) {
      nx = -nx
      ny = -ny
    }
    const better = !best ||
      ny > best.ny + 1e-6 ||
      (Math.abs(ny - best.ny) <= 1e-6 && (
        mid.y > best.mid.y + 1e-6 ||
        (Math.abs(mid.y - best.mid.y) <= 1e-6 && i === 2 && best.index !== 2)
      ))
    if (better) best = { mid, nx, ny, index: i }
  }
  if (!best) return fallback
  const ux = best.ny, uy = -best.nx
  const rawAngle = (Math.atan2(uy, ux) * 180) / Math.PI
  if (Math.abs(rawAngle) < 1e-4) {
    return { anchor: best.mid, basis: [1, 0, 0, 1], angle: 0, offsetY }
  }
  return {
    anchor: best.mid,
    basis: [ux, uy, best.nx, best.ny],
    angle: rawAngle,
    offsetY,
  }
}

/** Canvas-authored text that the selection-size chip must not cover. Text is
 * drawn by the document scene, so it has world bounds just like a layer; the
 * selected subtree is excluded because its own content belongs to the
 * selection rather than to the space the pill is clearing. */
export function selectionSizePillTextBounds(
  document: { nodes: Record<string, { kind?: string; visible?: boolean } | undefined> },
  entries: readonly { id: string; bounds: Bounds; ancestors: readonly string[] }[],
  selectedIds: readonly string[],
): Bounds[] {
  if (!selectedIds.length) return []
  const selected = new Set(selectedIds)
  const result: Bounds[] = []
  for (const entry of entries) {
    if (selected.has(entry.id)) continue
    const node = document.nodes[entry.id]
    if (node?.kind !== 'text' || node.visible === false) continue
    if (entry.ancestors.some(id => selected.has(id))) continue
    const bounds = entry.bounds
    if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) ||
        !(bounds.width > 0) || !(bounds.height > 0)) continue
    result.push(bounds)
  }
  return result
}

/** Share only broad-phase results. SVG and GPU may independently display
 * different retained poses and must still test their own oriented quads. */
export function pillTextQuery(
  document: Parameters<typeof selectionSizePillTextBounds>[0],
  index: { query(bounds: Bounds): Parameters<typeof selectionSizePillTextBounds>[1] },
  ids: string[],
) {
  const recent: { box: Bounds; result: Bounds[] }[] = []
  return (box: Bounds) => {
    const hit = recent.find(({box: b}) => b.x === box.x && b.y === box.y && b.width === box.width && b.height === box.height)
    if (hit) return hit.result
    const result = selectionSizePillTextBounds(document, index.query(box), ids)
    if (recent.length === 4) recent.shift()
    recent.push({box, result})
    return result
  }
}

function pillChipQuad(layout: SelectionSizePillLayout, chipWidth: number, zoom: number): Point[] {
  const width = chipWidth / zoom
  // Both renderers apply offsetY and the 13/5 chip-height paddings as CSS
  // pixels; the quad must use the same screen-space chip at every zoom.
  const top = (layout.offsetY - 13) / zoom, bottom = (layout.offsetY + 5) / zoom
  const [ux, uy, nx, ny] = layout.basis
  return [
    [-width / 2, top], [width / 2, top], [width / 2, bottom], [-width / 2, bottom],
  ].map(([x, y]) => ({ x: layout.anchor.x + ux * x + nx * y, y: layout.anchor.y + uy * x + ny * y }))
}

function quadIntersectsBounds(quad: readonly Point[], box: Bounds): boolean {
  const left = box.x, right = box.x + box.width
  const top = box.y, bottom = box.y + box.height
  // Separating-axis test against the box's two axes and the four quad edges.
  // Scalar projections preserve the exact comparison order of the previous
  // array-based implementation while avoiding six Point allocations per box.
  const separates = (ax: number, ay: number) => {
    if (ax === 0 && ay === 0) return false
    let qMin = Infinity, qMax = -Infinity, rMin = Infinity, rMax = -Infinity
    for (let i = 0; i < 4; i++) {
      const p = quad[i], v = p.x * ax + p.y * ay
      qMin = Math.min(qMin, v)
      qMax = Math.max(qMax, v)
    }
    for (let i = 0; i < 4; i++) {
      const x = i === 0 || i === 3 ? left : right
      const y = i < 2 ? top : bottom
      const v = x * ax + y * ay
      rMin = Math.min(rMin, v)
      rMax = Math.max(rMax, v)
    }
    return qMax <= rMin || rMax <= qMin
  }
  if (separates(1, 0) || separates(0, 1)) return false
  for (let i = 0; i < 4; i++) {
    const a = quad[i], b = quad[(i + 1) % 4]
    if (separates(-(b.y - a.y), b.x - a.x)) return false
  }
  return true
}

export type SelectionSizePillTextAvoidance = {
  /** Visible canvas text bounds in the same space as the pill layout. */
  textBounds: readonly Bounds[]
  /** Canvas zoom; the chip is a fixed CSS-pixel size. */
  zoom: number
  /** The displayed W × H label, used for the chip width. */
  text: string
}

const PILL_CLEARANCE = 8
const PILL_FONT_SIZE = 10

/** Keep the established placement when its chip is clear. Otherwise try the
 * nearest upright alternatives (above, then beside the selection) in order and
 * take the first that covers no authored text. A completely crowded selection
 * keeps the default placement instead of oscillating. This is geometry-only:
 * callers must freeze it during a live gesture so the retained overlay
 * identity stays stable while a layer moves past text. */
export function avoidSelectionSizePillText(
  layout: SelectionSizePillLayout,
  selectionBox: Bounds,
  avoidance: Omit<SelectionSizePillTextAvoidance, 'textBounds'> & {
    textBounds: readonly Bounds[] | ((box: Bounds) => readonly Bounds[])
  } | undefined,
): SelectionSizePillLayout {
  if (!avoidance || (typeof avoidance.textBounds !== 'function' && !avoidance.textBounds.length) ||
      !(avoidance.zoom > 0) || !Number.isFinite(avoidance.zoom)) return layout
  const chipWidth = selectionChromeChipWidth(avoidance.text, PILL_FONT_SIZE) + 12
  const clear = (candidate: SelectionSizePillLayout) => {
    const quad = pillChipQuad(candidate, chipWidth, avoidance.zoom)
    let nearby = avoidance.textBounds
    if (typeof nearby === 'function') {
      const xs = quad.map(p => p.x), ys = quad.map(p => p.y)
      const x = Math.min(...xs), y = Math.min(...ys)
      nearby = nearby({ x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y })
    }
    for (const box of nearby) if (quadIntersectsBounds(quad, box)) return false
    return true
  }
  if (clear(layout)) return layout
  const { x, y, width, height } = selectionBox
  const centerX = x + width / 2, centerY = y + height / 2
  const sideAnchorX = (PILL_CLEARANCE + chipWidth / 2) / avoidance.zoom
  const sideAnchorY = centerY - (layout.offsetY - 4) / avoidance.zoom
  const candidates: SelectionSizePillLayout[] = [
    { anchor: { x: centerX, y }, basis: [1, 0, 0, 1], angle: 0, offsetY: -layout.offsetY, placement: 'top' },
    { anchor: { x: x + width + sideAnchorX, y: sideAnchorY }, basis: [1, 0, 0, 1], angle: 0, offsetY: layout.offsetY, placement: 'right' },
    { anchor: { x: x - sideAnchorX, y: sideAnchorY }, basis: [1, 0, 0, 1], angle: 0, offsetY: layout.offsetY, placement: 'left' },
  ]
  for (const candidate of candidates) if (clear(candidate)) return candidate
  return layout
}
