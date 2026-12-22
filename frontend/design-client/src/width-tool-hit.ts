import { editableNetwork } from './editable-network'
import { edgePoints, strokeWalks, vertexIndex } from './geometry'
import type { DesignNode, Point, Stroke, WidthPoint } from './model'
import { profileTopology, syncProfileSeamAt } from './stroke-profile'
import type { StrokeHandle } from './kernel/picking'

export interface WidthStrokePick {
  strokeIndex: number
  pointIndex: number
  handle: StrokeHandle
  side: 'left' | 'right'
  strokes: Stroke[]
}

function interpolateWidthAt(profile: readonly WidthPoint[], position: number): { left: number; right: number } {
  if (!profile.length) return { left: 1, right: 1 }
  if (position <= profile[0].position) return { left: profile[0].left, right: profile[0].right }
  const last = profile[profile.length - 1]
  if (position >= last.position) return { left: last.left, right: last.right }
  for (let i = 0; i < profile.length - 1; i++) {
    const a = profile[i], b = profile[i + 1]
    if (position >= a.position && position <= b.position) {
      const span = Math.max(1e-9, b.position - a.position)
      const t = (position - a.position) / span
      return {
        left: a.left + (b.left - a.left) * t,
        right: a.right + (b.right - a.right) * t,
      }
    }
  }
  return { left: 1, right: 1 }
}

/** Hit-test/project a local point onto a stroked layer and ensure a widthProfile
 * control point exists at the clicked arc-length position so Figma Draw's Width
 * tool (Shift+W) works directly on ordinary uniform strokes. */
export function prepareCanvasWidthStrokePick(
  target: DesignNode,
  local: Point,
  preferredStroke: number,
  tolerance: number,
): WidthStrokePick | null {
  if (target.kind === 'text' || target.kind === 'slice' || target.locked) return null
  const topology = profileTopology(target)
  if (topology.branched) return null
  const preferred = target.strokes[preferredStroke]
  const strokeIndex = preferred && preferred.visible && preferred.width > 0
    ? preferredStroke
    : target.strokes.findIndex(s => s.visible && s.width > 0)
  if (strokeIndex < 0) return null

  let network
  try {
    network = editableNetwork(target)
  } catch {
    return null
  }
  const index = vertexIndex(network)
  const walks = strokeWalks(network)
  if (!walks.length) return null

  let bestDist = Infinity
  let bestPoint: Point = local
  let bestNormal: Point = { x: 0, y: -1 }
  let bestT = 0.5
  let bestContour = 0
  let bestSigned = 1

  walks.forEach((walk, contourIndex) => {
    const pts = walk.edges.flatMap((h, i) => edgePoints(network, h.edge, h.reverse, 0.5, index).slice(i ? 1 : 0))
    if (pts.length < 2) return
    const cum: number[] = [0]
    for (let i = 1; i < pts.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
    }
    const total = cum[cum.length - 1]
    if (total <= 1e-6) return
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1]
      const dx = b.x - a.x, dy = b.y - a.y
      const lenSq = dx * dx + dy * dy
      if (lenSq <= 1e-12) continue
      const u = Math.max(0, Math.min(1, ((local.x - a.x) * dx + (local.y - a.y) * dy) / lenSq))
      const px = a.x + dx * u, py = a.y + dy * u
      const dist = Math.hypot(local.x - px, local.y - py)
      if (dist < bestDist) {
        bestDist = dist
        bestPoint = { x: px, y: py }
        const len = Math.sqrt(lenSq)
        const nx = -dy / len, ny = dx / len
        bestNormal = { x: nx, y: ny }
        bestSigned = (local.x - px) * nx + (local.y - py) * ny
        bestT = Math.max(0, Math.min(1, (cum[i] + len * u) / total))
        bestContour = contourIndex
      }
    }
  })

  const st = target.strokes[strokeIndex]
  const maxDist = Math.max(tolerance, st.width * 0.75 + 6)
  if (!Number.isFinite(bestDist) || bestDist > maxDist) return null

  const strokes = structuredClone(target.strokes)
  const edited = strokes[strokeIndex]
  const profile: WidthPoint[] = edited.widthProfile?.length
    ? edited.widthProfile.map(pt => ({ ...pt }))
    : [{ position: 0, left: 1, right: 1 }, { position: 1, left: 1, right: 1 }]

  const snapEps = 0.02
  let pointIndex = profile.findIndex(pt => Math.abs(pt.position - bestT) <= snapEps)
  if (pointIndex < 0) {
    const pos = Number(Math.max(0.001, Math.min(0.999, bestT)).toFixed(4))
    const interp = interpolateWidthAt(profile, pos)
    const inserted: WidthPoint = { position: pos, left: interp.left, right: interp.right }
    profile.push(inserted)
    profile.sort((a, b) => a.position - b.position)
    pointIndex = profile.indexOf(inserted)
  }
  if (topology.closed) syncProfileSeamAt(profile, pointIndex)
  edited.widthProfile = profile

  return {
    strokeIndex,
    pointIndex,
    handle: { index: pointIndex, contour: bestContour, point: bestPoint, normal: bestNormal },
    side: bestSigned >= 0 ? 'left' : 'right',
    strokes,
  }
}
