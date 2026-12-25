import type { DesignNode, Stroke, WidthPoint } from './model'
import { supportsIndividualStrokes } from './schema-features'

export type StrokeWeightSide = 'top' | 'right' | 'bottom' | 'left'
export const STROKE_WEIGHT_SIDES: readonly StrokeWeightSide[] = ['top', 'right', 'bottom', 'left']

export function individualStrokeWeights(n: DesignNode, s: Stroke) {
  return supportsIndividualStrokes(n) ? s.sideWeights ?? n.strokeWeights : undefined
}

// Shared starting point for the SVG and PDF admissions. Only PDF can
// clip its shading to the inner and outer curves of all three alignments.
export function rectangularGradientBorder(n: DesignNode, s: Stroke) {
  return n.kind==='rectangle' && n.width>0 && n.height>0 && !n.children.length &&
    !n.network && !n.vectorGeometry && !n.vectorBrush && !n.pathOffset && !n.booleanOperation &&
    !n.cornerStyle && !n.cornerStyles && !n.smoothing && n.radii.every(r=>r===n.radii[0]) &&
    n.strokes.filter(edge=>edge.visible).length===1 && !n.mask &&
    s.paint.visible && (s.paint.kind==='linear' || s.paint.kind==='radial') &&
    s.width>0 && s.join==='miter' && (s.miterLimit??4)>=Math.SQRT2 &&
    !n.strokeWeights && !s.sideWeights && !s.widthProfile?.length && !s.dash && !s.dashOffset &&
    (!s.startMarker || s.startMarker==='none') && (!s.endMarker || s.endMarker==='none')
}

export function profileTopology(n: DesignNode) {
  if (!n.network) {
    // Match the kernel's explicit stroke contour, not the implicitly closed fill.
    if (n.kind === 'vector' && n.vectorGeometry && !n.pathOffset && !n.booleanOperation)
      return { branched: false, closed: (n.vectorGeometry.stroke ?? n.vectorGeometry.fill).includes('close') }
    return { branched: false, closed: n.kind !== 'line' }
  }
  const degree = new Map<string, number>()
  const adjacency = new Map<string, string[]>()
  for (const e of n.network.edges)
    for (const id of [e.from, e.to]) degree.set(id, (degree.get(id) || 0) + 1)
  for (const e of n.network.edges) {
    adjacency.set(e.from, [...(adjacency.get(e.from) || []), e.to])
    adjacency.set(e.to, [...(adjacency.get(e.to) || []), e.from])
  }
  // A closed connected component can coexist with an open one.
  const seen = new Set<string>()
  let closed = false
  for (const id of degree.keys()) {
    if (seen.has(id)) continue
    const pending = [id]
    let cycle = true
    while (pending.length) {
      const at = pending.pop()!
      if (seen.has(at)) continue
      seen.add(at)
      if (degree.get(at) !== 2) cycle = false
      for (const next of adjacency.get(at) || []) if (!seen.has(next)) pending.push(next)
    }
    if (cycle) closed = true
  }
  return { branched: [...degree.values()].some((d) => d > 2), closed }
}
/** Inside/outside stroke alignment needs a closed region; lines, arrows,
 * connectors and open vector paths only support centered strokes. */
export function supportsStrokeAlignment(n: DesignNode): boolean {
  if (n.kind === 'line' || n.connector) return false
  if (n.kind === 'vector') return profileTopology(n).closed
  return true
}
export function validStroke(s: Stroke): boolean {
  if (
    !s ||
    ![undefined, 'none', 'arrow', 'triangle', 'reversed-triangle', 'circle', 'open-circle', 'diamond', 'square', 'open-square', 'bar'].includes(s.startMarker) ||
    ![undefined, 'none', 'arrow', 'triangle', 'reversed-triangle', 'circle', 'open-circle', 'diamond', 'square', 'open-square', 'bar'].includes(s.endMarker) ||
    (s.sideWeights !== undefined && (!Array.isArray(s.sideWeights) || s.sideWeights.length !== 4 ||
      !Array.from(s.sideWeights).every(w => Number.isFinite(w) && w >= 0 && w <= 10000))) ||
    (s.strokeSide !== undefined && !STROKE_WEIGHT_SIDES.includes(s.strokeSide)) ||
    !Number.isFinite(s.width) ||
    s.width < 0 ||
    s.width > 10000 ||
    !Number.isFinite(s.dashOffset ?? 0) ||
    Math.abs(s.dashOffset ?? 0) > 1e7 ||
    (s.centerDashes !== undefined && typeof s.centerDashes !== 'boolean') ||
    (s.miterLimit !== undefined && !(Number.isFinite(s.miterLimit) && s.miterLimit >= 1 && s.miterLimit <= 1000)) ||
    !['center', 'inside', 'outside'].includes(s.align) ||
    !['butt', 'round', 'square'].includes(s.cap) ||
    (s.startCap !== undefined && !['butt', 'round', 'square'].includes(s.startCap)) ||
    (s.endCap !== undefined && !['butt', 'round', 'square'].includes(s.endCap)) ||
    !['round', 'miter', 'bevel'].includes(s.join) ||
    typeof s.dash !== 'string' ||
    s.dash.length > 1000 ||
    !/^[\d .,-]*$/.test(s.dash)
  )
    return false
  if (
    s.dash.length !== 0 && s.dash
      .split(/[\s,]+/)
      .filter(Boolean)
      .some((v) => {
        const n = Number(v)
        return !Number.isFinite(n) || n < 0 || n > 1e7 || (n > 0 && n < 1e-6)
      })
  )
    return false
  const ps = s.widthProfile
  return (
    ps === undefined ||
    (Array.isArray(ps) &&
      ps.length <= 512 &&
      ps.every(
        (p, i) =>
          p &&
          Number.isFinite(p.position) &&
          p.position >= 0 &&
          p.position <= 1 &&
          Number.isFinite(p.left) &&
          p.left >= 0 &&
          p.left <= 4 &&
          Number.isFinite(p.right) &&
          p.right >= 0 &&
          p.right <= 4 &&
          (i === 0 || p.position - ps[i - 1].position >= 1e-6),
      ))
  )
}
export function validProfiles(n: DesignNode): boolean {
  if (!n.strokes.some((s) => s.widthProfile?.length)) return true
  const { branched, closed } = profileTopology(n)
  if (branched || n.kind === 'text') return false
  return (
    !closed ||
    n.strokes.every((s) => {
      const ps = s.widthProfile
      if (!ps?.length) return true
      const a = ps[0],
        b = ps[ps.length - 1]
      return (
        a.position !== 0 ||
        b.position !== 1 ||
        (Math.abs(a.left - b.left) <= 1e-9 && Math.abs(a.right - b.right) <= 1e-9)
      )
    })
  )
}
export function profilePreset(name: string, closed: boolean): WidthPoint[] | undefined {
  const p = (position: number, left: number, right = left) => ({ position, left, right })
  if (name === 'spindle') return [p(0, 0), p(0.5, 1), p(1, 0)]
  if (name === 'wave') return [p(0, 0.35), p(0.25, 1.5), p(0.5, 0.35), p(0.75, 1.5), p(1, 0.35)]
  if (name === 'one-side') return [p(0, 0, 0), p(0.5, 2, 0), p(1, 0, 0)]
  if (name === 'taper' && !closed) return [p(0, 1), p(1, 0)]
  if (name === 'grow' && !closed) return [p(0, 0), p(1, 1)]
  if (name === 'custom') return [p(0, 1), p(0.5, 1), p(1, 1)]
  return undefined
}

/** Which dropdown entry the authored profile currently represents. Editing the
 * `custom` preset must not look like a preset-choice reset. */
export function profilePresetName(points: readonly WidthPoint[] | undefined, closed: boolean): string {
  if (!points?.length) return 'uniform'
  const names = closed ? ['spindle', 'wave', 'one-side', 'custom'] : ['spindle', 'wave', 'one-side', 'taper', 'grow', 'custom']
  for (const name of names) {
    const preset = profilePreset(name, closed)
    if (preset && preset.length === points.length && preset.every((point, index) => {
      const actual = points[index]
      return Math.abs(point.position - actual.position) <= 1e-9 &&
        Math.abs(point.left - actual.left) <= 1e-9 && Math.abs(point.right - actual.right) <= 1e-9
    })) return name
  }
  return 'custom'
}

/** A closed profile's seam is one control point drawn twice at positions 0 and
 * 1. Editing either end must update the twin so validProfiles keeps it valid. */
export function syncProfileSeamAt(points: WidthPoint[], index: number): void {
  if (points.length < 2 || points[0].position !== 0 || points[points.length - 1].position !== 1) return
  if (index === 0) points[points.length - 1] = { ...points[0], position: 1 }
  else if (index === points.length - 1) points[0] = { ...points[points.length - 1], position: 0 }
}
export function maximumStrokeWidth(s: Stroke): number {
  return (
    s.width *
    (s.widthProfile?.length ? Math.max(...s.widthProfile.flatMap((p) => [p.left, p.right])) : 1)
  )
}
