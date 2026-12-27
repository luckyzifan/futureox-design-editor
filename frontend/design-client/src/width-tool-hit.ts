import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { editableNetwork } from './editable-network'
import { allParents, apply, edgePoints, multiply, strokeWalks, tryInverse, vertexIndex, worldMatrix } from './geometry'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { identity, type Bounds, type DesignDocument, type DesignNode, type Matrix, type Point, type Stroke, type WidthPoint } from './model'
import type { View } from './engine'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { isSketchHotspot } from './sketch-hotspot'
import { isKnownSketchHotspotNode } from './sketch-node-bindings'
import { individualStrokeWeights, profileTopology, syncProfileSeamAt } from './stroke-profile'
import type { StrokeHandle } from './kernel/picking'

const ADJUST_STROKE_WIDTH_LABEL: Record<InterfaceLocale, string> = {
  'zh-CN': '调整描边宽度',
  en: 'Adjust stroke width',
}

export interface WidthStrokePick {
  strokeIndex: number
  pointIndex: number
  handle: StrokeHandle
  side: 'left' | 'right'
  strokes: Stroke[]
}

function pointInClosedPolyline(point: Point, pts: readonly Point[]): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y
    const xj = pts[j].x, yj = pts[j].y
    const intersects = (yi > point.y) !== (yj > point.y) &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

function isInsideClosedContours(contours: readonly (readonly Point[])[], point: Point): boolean {
  let count = 0
  for (const pts of contours) {
    if (pts.length >= 3 && pointInClosedPolyline(point, pts)) count++
  }
  return count % 2 === 1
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

function hasIndividualStrokeWeights(target: DesignNode, stroke: Stroke): boolean {
  return stroke.sideWeights !== undefined || individualStrokeWeights(target, stroke) !== undefined
}

function strokeStyleLocksWidth(doc: DesignDocument | undefined, target: DesignNode): boolean {
  if (target.styleRefs?.strokes) return true
  if (!doc || !target.styleRefs?.fills || target.sketchLayerStyleOverridden) return false
  const fillStyle = doc.designSystem?.styles[target.styleRefs.fills]
  return fillStyle?.kind === 'paint' && (fillStyle.strokes?.length ?? 0) > 0
}

function isEditableWidthStroke(target: DesignNode, s: Stroke | undefined): s is Stroke {
  return !!s && s.visible && s.width > 0 && !hasIndividualStrokeWeights(target, s)
}

export function canEditCanvasWidthStroke(doc: DesignDocument, target: DesignNode): boolean {
  if (
    target.kind === 'text' ||
    target.kind === 'slice' ||
    target.locked ||
    !target.visible ||
    target.instanceOrigin ||
    isSketchHotspot(doc, target) ||
    strokeStyleLocksWidth(doc, target)
  ) return false
  const parents = allParents(doc)
  if (
    isEffectivelyLocked(doc, target.id, parents) ||
    isEffectivelyHidden(doc, target.id, parents) ||
    protectedNodeReason(doc, target.id, createProtectedNodeScope(doc, parents)) !== null
  ) return false
  if (target.strokes.length > 0 && !target.strokes.some(s => isEditableWidthStroke(target, s))) return false
  return true
}

/** Hit-test/project a local point onto a stroked layer and ensure a widthProfile
 * control point exists at the clicked arc-length position so Figma Draw's Width
 * tool (Shift+W) works directly on ordinary uniform strokes. */
export function prepareCanvasWidthStrokePick(
  target: DesignNode,
  local: Point,
  preferredStroke: number,
  tolerance: number,
  worldMat?: Matrix,
  doc?: DesignDocument,
): WidthStrokePick | null {
  if (
    target.kind === 'text' ||
    target.kind === 'slice' ||
    target.locked ||
    !target.visible ||
    target.instanceOrigin ||
    strokeStyleLocksWidth(doc, target)
  ) return null
  if (doc) {
    const parents = allParents(doc)
    if (
      isSketchHotspot(doc, target) ||
      isEffectivelyLocked(doc, target.id, parents) ||
      isEffectivelyHidden(doc, target.id, parents) ||
      protectedNodeReason(doc, target.id, createProtectedNodeScope(doc, parents)) !== null
    ) return null
  } else if (isKnownSketchHotspotNode(target)) {
    return null
  }
  const topology = profileTopology(target)
  if (topology.branched) return null
  const preferred = target.strokes[preferredStroke]
  const strokeIndex = isEditableWidthStroke(target, preferred)
    ? preferredStroke
    : target.strokes.findIndex(s => isEditableWidthStroke(target, s))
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

  let bestMetric = Infinity
  let bestDist = Infinity
  let bestPoint: Point = local
  let bestNormal: Point = { x: 0, y: -1 }
  let bestT = 0.5
  let bestContour = 0
  let bestSigned = 1
  const closedContours: Point[][] = []

  walks.forEach((walk, contourIndex) => {
    const pts = walk.edges.flatMap((h, i) => edgePoints(network, h.edge, h.reverse, 0.5, index).slice(i ? 1 : 0))
    if (pts.length < 2) return
    if (walk.closed) closedContours.push(pts)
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
      const vx = local.x - px, vy = local.y - py
      const dist = Math.hypot(vx, vy)
      const metric = worldMat
        ? Math.hypot(worldMat[0] * vx + worldMat[2] * vy, worldMat[1] * vx + worldMat[3] * vy)
        : dist
      if (metric < bestMetric) {
        bestMetric = metric
        bestDist = dist
        bestPoint = { x: px, y: py }
        const len = Math.sqrt(lenSq)
        const nx = -dy / len, ny = dx / len
        bestNormal = { x: nx, y: ny }
        bestSigned = vx * nx + vy * ny
        bestT = Math.max(0, Math.min(1, (cum[i] + len * u) / total))
        bestContour = contourIndex
      }
    }
  })

  if (!Number.isFinite(bestDist)) return null
  const st = target.strokes[strokeIndex]
  const side: 'left' | 'right' = bestSigned >= 0 ? 'left' : 'right'
  const interp = st.widthProfile?.length ? interpolateWidthAt(st.widthProfile, bestT) : { left: 1, right: 1 }
  let strokeExtent: number
  if (!topology.closed || st.align === 'center' || !closedContours.length) {
    strokeExtent = st.width * 0.5 * interp[side]
  } else {
    const inside = isInsideClosedContours(closedContours, local)
    const onAlignedSide = st.align === 'outside' ? !inside : inside
    strokeExtent = onAlignedSide ? st.width * Math.max(interp.left, interp.right) : 0
  }
  let dirScale = 1
  if (worldMat) {
    const ux = bestDist > 1e-9 ? (local.x - bestPoint.x) / bestDist : bestNormal.x
    const uy = bestDist > 1e-9 ? (local.y - bestPoint.y) / bestDist : bestNormal.y
    dirScale = Math.max(1e-4, Math.hypot(worldMat[0] * ux + worldMat[2] * uy, worldMat[1] * ux + worldMat[3] * uy))
  }
  const excessDist = Math.max(0, bestDist - strokeExtent) * dirScale
  if (!Number.isFinite(excessDist) || excessDist > Math.max(0, tolerance)) return null

  const strokes = structuredClone(target.strokes)
  const edited = strokes[strokeIndex]
  const profile: WidthPoint[] = edited.widthProfile?.length
    ? edited.widthProfile.map(pt => ({ ...pt }))
    : [{ position: 0, left: 1, right: 1 }, { position: 1, left: 1, right: 1 }]

  const snapEps = 0.02
  let pointIndex = profile.findIndex(pt => Math.abs(pt.position - bestT) <= snapEps)
  if (pointIndex < 0) {
    const pos = Number(Math.max(0.001, Math.min(0.999, bestT)).toFixed(4))
    const nextInterp = interpolateWidthAt(profile, pos)
    const inserted: WidthPoint = { position: pos, left: nextInterp.left, right: nextInterp.right }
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
    side,
    strokes,
  }
}

/** Rebase live move preview transforms into the hovered target frame's local space. */
export function remapMovePreviewPatchesForTarget<T extends { transform?: Matrix }>(
  doc: DesignDocument,
  parents: ReadonlyMap<string, string>,
  patches: Record<string, T>,
  moveTarget: { target: string; moving: readonly string[] },
): Record<string, T> {
  const { target, moving } = moveTarget
  const targetWorld = doc.nodes[target] ? worldMatrix(doc, target, parents) : identity()
  const invTarget = tryInverse(targetWorld)
  if (!invTarget) return patches
  const live = { ...patches }
  for (const id of moving) {
    const patch = patches[id]
    if (!patch?.transform) continue
    const oldParent = parents.get(id)
    const oldParentWorld = oldParent && doc.nodes[oldParent] ? worldMatrix(doc, oldParent, parents) : identity()
    const nextTransform = multiply(invTarget, multiply(oldParentWorld, patch.transform))
    if (!nextTransform.every(Number.isFinite)) continue
    live[id] = { ...patch, transform: nextTransform }
  }
  return live
}

/** Seed a variable-width drag session when clicking directly on a stroked layer with Shift+W. */
export function startCanvasWidthToolDrag(params: {
  editor: {
    sessionGeneration: number
    readOnly?: boolean
    interactionActive?: boolean
    state: { doc: DesignDocument; page: string; selection: string[]; widthStroke: number; busy?: boolean }
    select: (ids: string[]) => void
    set: (patch: { widthStroke: number }) => void
    begin: (label: string) => void
    preview: (patches: Record<string, { strokes: Stroke[] }>) => void
  }
  p: Point
  screen: Point
  pointerId: number
  capturedView: View
  selectionBox: Bounds
  hitId: string | null
}) {
  const { editor, p, screen, pointerId, capturedView, selectionBox, hitId } = params
  if (editor.readOnly || editor.interactionActive || editor.state.busy) return null
  const s = editor.state
  if (isProtectedPage(s.doc, s.page)) return null
  const selectedTarget = s.selection.length === 1 ? s.doc.nodes[s.selection[0]] : null
  const hitTarget = hitId ? s.doc.nodes[hitId] : null
  const candidates: DesignNode[] = []
  if (hitTarget) candidates.push(hitTarget)
  if (selectedTarget && selectedTarget.id !== hitTarget?.id) candidates.push(selectedTarget)

  const worldTolerance = 14 / Math.max(0.01, capturedView.zoom)
  let candidate: DesignNode | null = null
  let mat: Matrix | null = null
  let pick: WidthStrokePick | null = null

  for (const node of candidates) {
    if (!canEditCanvasWidthStroke(s.doc, node)) continue
    if (!node.strokes.some(st => isEditableWidthStroke(node, st))) continue
    const nodeMat = worldMatrix(s.doc, node.id)
    const invMat = tryInverse(nodeMat)
    if (!invMat) continue
    const local = apply(invMat, p)
    const preferredStroke = node.id === selectedTarget?.id ? s.widthStroke : 0
    const found = prepareCanvasWidthStrokePick(node, local, preferredStroke, worldTolerance, nodeMat, s.doc)
    if (!found) continue
    candidate = node
    mat = nodeMat
    pick = found
    break
  }

  if (!candidate || !mat || !pick) return null
  if (!s.selection.includes(candidate.id) || s.selection.length !== 1) editor.select([candidate.id])
  if (pick.strokeIndex !== s.widthStroke) editor.set({ widthStroke: pick.strokeIndex })
  const seededNode = structuredClone(candidate)
  seededNode.strokes = pick.strokes
  editor.begin(ADJUST_STROKE_WIDTH_LABEL[interfacePreference.getSnapshot().locale])
  editor.preview({ [candidate.id]: { strokes: pick.strokes } })
  return {
    pointerId,
    pointerButton: 0 as const,
    session: editor.sessionGeneration,
    page: s.page,
    kind: 'width' as const,
    start: p,
    screen,
    view: capturedView,
    ids: [candidate.id],
    matrices: { [candidate.id]: mat },
    box: selectionBox,
    node: seededNode,
    originSelection: [candidate.id],
    widthHandle: pick.handle,
    widthSide: pick.side,
    widthIndex: pick.strokeIndex,
  }
}
