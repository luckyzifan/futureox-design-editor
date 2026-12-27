import { selectionLocalBounds } from './canvas-view'
import { createEditorPreviewChannel } from './editor-preview-channel'
import type { Editor } from './engine'
import { allParents, apply, around, boxPoints, cloneNetwork, cubicAt, edgeD, lerp, rotate, worldMatrix } from './geometry'
import { tryInverse } from './commands/affine'
import { canEnterOutlineEdit } from './figma-basic-ops'
import { isSketchHotspot } from './sketch-hotspot'
import { editableNetwork, editablePointNetwork, applyEditableNetwork } from './editable-network'
import { vector_fill_region_json, vector_tool_json } from './generated/design-kernel/design_kernel'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { uid, type DesignNode, type Matrix, type Network, type Point } from './model'
import { validRotateCopies, type SketchRotateCopiesTarget } from './sketch-rotate-copies'
import { splitVectorPaths } from './vector-split-paths'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'

export const VECTOR_EDITABLE_KINDS = new Set<DesignNode['kind']>([
  'vector', 'rectangle', 'line', 'ellipse', 'star', 'polygon',
])

export function isVectorEditableNode(node?: DesignNode | null): node is DesignNode {
  return !!node && !node.locked && node.visible !== false && VECTOR_EDITABLE_KINDS.has(node.kind)
}

function isDirectlyVectorHoverable(node?: DesignNode | null): node is DesignNode {
  return isVectorEditableNode(node) &&
    !node.booleanOperation &&
    !node.instance &&
    !node.instanceOrigin &&
    !node.vectorBrush &&
    !node.connector &&
    !node.dynamicStroke &&
    !node.vectorGeometry
}

export function vertexDegree(network: Network, vertexId: string): number {
  let degree = 0
  for (const edge of network.edges) {
    if (edge.from === vertexId) degree++
    if (edge.to === vertexId) degree++
  }
  return degree
}

export type VectorNetworkStats = {
  vertexCount: number
  edgeCount: number
  hubVertexIds: string[]
  filledFaceCount: number
}

export function vectorVertexDegrees(network: Network): ReadonlyMap<string, number> {
  const degrees = new Map<string, number>()
  for (const edge of network.edges) {
    degrees.set(edge.from, (degrees.get(edge.from) ?? 0) + 1)
    degrees.set(edge.to, (degrees.get(edge.to) ?? 0) + 1)
  }
  return degrees
}

export function vectorNetworkStats(network: Network): VectorNetworkStats {
  const degrees = vectorVertexDegrees(network)
  const hubVertexIds: string[] = []
  for (const vertex of network.vertices) {
    if ((degrees.get(vertex.id) ?? 0) >= 3) hubVertexIds.push(vertex.id)
  }
  return {
    vertexCount: network.vertices.length,
    edgeCount: network.edges.length,
    hubVertexIds,
    filledFaceCount: network.filledFaces?.length ?? 0,
  }
}

/** Add one edge from an existing vertex. Existing filled faces stay attached
 * to their original edges; the new spoke does not join them. */
export function branchEdgeFromVertex(
  network: Network,
  fromId: string,
  target: Point,
  options?: { vertexId?: string; edgeId?: string },
): { network: Network; vertexId: string; edgeId: string } | null {
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) return null
  const from = network.vertices.find(vertex => vertex.id === fromId)
  if (!from || !Number.isFinite(from.x) || !Number.isFinite(from.y)) return null
  const dist = Math.hypot(target.x - from.x, target.y - from.y)
  if (!Number.isFinite(dist) || dist <= 1e-4) return null
  const vertexId = options?.vertexId ?? uid()
  const edgeId = options?.edgeId ?? uid()
  if (!vertexId || !edgeId) return null
  if (network.vertices.some(vertex => vertex.id === vertexId)) return null
  if (network.edges.some(edge => edge.id === edgeId)) return null
  const next = cloneNetwork(network)
  next.vertices.push({ id: vertexId, x: target.x, y: target.y })
  next.edges.push({ id: edgeId, from: fromId, to: vertexId })
  return { network: next, vertexId, edgeId }
}

const ADD_VECTOR_ANCHOR_LABEL: Record<InterfaceLocale, string> = {
  'zh-CN': '添加矢量锚点',
  en: 'Add Vector Anchor',
}

const branchArmed = new WeakMap<Editor, boolean>()
const branchListeners = new WeakMap<Editor, Set<() => void>>()

function notifyBranch(editor: Editor) {
  const listeners = branchListeners.get(editor)
  if (!listeners) return
  for (const listener of listeners) listener()
}

export function isVectorBranchArmed(editor: Editor): boolean {
  return branchArmed.get(editor) === true
}

export function setVectorBranchArmed(editor: Editor, armed: boolean) {
  const next = armed === true
  if (isVectorBranchArmed(editor) === next) return
  if (next) branchArmed.set(editor, true)
  else branchArmed.delete(editor)
  notifyBranch(editor)
}

export function subscribeVectorBranch(editor: Editor, listener: () => void): () => void {
  let listeners = branchListeners.get(editor)
  if (!listeners) {
    listeners = new Set()
    branchListeners.set(editor, listeners)
  }
  listeners.add(listener)
  return () => { listeners!.delete(listener) }
}

/** Materialize one new spoke from the vertex the canvas is editing. One undo
 * step. Rectangles and other primitives become vectors on this edit. */
export function commitVectorBranch(
  editor: Editor,
  nodeId: string,
  vertexId: string,
  worldPoint: Point,
  sketch: boolean,
): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const initialDoc = editor.state.doc
  if (isProtectedPage(initialDoc, editor.state.page)) return false
  const initialParents = editor.parentMap(initialDoc)
  if (protectedNodeReason(initialDoc, nodeId, createProtectedNodeScope(initialDoc, initialParents)) !== null) return false
  if (!commitPendingEdits(editor)) return false
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  if (editor.state.tool !== 'vector' || editor.state.selection.length !== 1 || editor.state.selection[0] !== nodeId) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const source = doc.nodes[nodeId]
  if (!isVectorEditableNode(source) || isSketchHotspot(doc, source) || !canEnterOutlineEdit(source, doc)) return false
  const parents = editor.parentMap(doc)
  if (protectedNodeReason(doc, nodeId, createProtectedNodeScope(doc, parents)) !== null) return false
  if (isEffectivelyLocked(doc, nodeId, parents) || isEffectivelyHidden(doc, nodeId, parents)) return false
  let base: Network
  try {
    base = editablePointNetwork(source, sketch)
  } catch (error) {
    void error
    return false
  }
  const matrix = worldMatrix(doc, nodeId, parents)
  const invMatrix = tryInverse(matrix)
  if (!invMatrix) return false
  const local = apply(invMatrix, worldPoint)
  const branched = branchEdgeFromVertex(base, vertexId, local)
  if (!branched) return false
  const before = editor.state.doc
  const { locale } = interfacePreference.getSnapshot()
  editor.update([nodeId], draft => {
    applyEditableNetwork(draft, branched.network)
  }, ADD_VECTOR_ANCHOR_LABEL[locale])
  if (editor.state.doc === before || editor.state.doc.nodes[nodeId]?.network?.edges.length !== branched.network.edges.length) return false
  editor.set({ editingVertex: branched.vertexId, editingVertices: [branched.vertexId] })
  setVectorBranchArmed(editor, false)
  return true
}

export type ScissorsHoverHit = {
  nodeId: string
  edgeId: string
  matrix: Matrix
  d: string
  cutPointWorld: Point
  parameter: number
}

export type ScissorsAnchorHit = {
  nodeId: string
  vertexId: string
  cutPointWorld: Point
}

export function findScissorsAnchor(
  editor: Editor,
  worldPoint: Point,
  zoom: number,
  matrixForNode: (id: string) => Matrix | null,
): { hit: ScissorsAnchorHit; node: DesignNode; paths: Network[] } | null {
  const { doc, selection, busy } = editor.state
  if (editor.readOnly || busy || editor.interactionActive || selection.length !== 1 || !Number.isFinite(zoom) || zoom <= 0) return null
  if (isProtectedPage(doc, editor.state.page)) return null
  const node = doc.nodes[selection[0]]
  if (!isVectorEditableNode(node) || node.kind !== 'vector' || !node.network ||
      node.vectorGeometry || node.vectorBrush || node.dynamicStroke || node.connector ||
      node.booleanOperation || node.instance || node.instanceOrigin || node.maskChain || node.maskType ||
      node.fills.some(fill => fill.visible && (fill.opacity ?? 1) > 0)) return null
  const parents = editor.parentMap(doc)
  if (protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, parents)) !== null) return null
  if (isEffectivelyLocked(doc, node.id, parents) || isEffectivelyHidden(doc, node.id, parents)) return null
  const matrix = matrixForNode(node.id)
  if (!matrix?.every(Number.isFinite)) return null
  // The point editor draws 8 CSS px anchors. Probe in display space so the
  // same tolerance applies at every zoom and under nonuniform transforms.
  let distance = (4 / zoom) ** 2
  let hit: ScissorsAnchorHit | null = null
  for (const vertex of node.network.vertices) {
    const point = apply(matrix, vertex)
    const squared = (worldPoint.x - point.x) ** 2 + (worldPoint.y - point.y) ** 2
    if (!(squared <= distance) || (hit && squared === distance)) continue
    distance = squared
    hit = { nodeId: node.id, vertexId: vertex.id, cutPointWorld: point }
  }
  if (!hit) return null
  const paths = splitVectorPaths(node, hit.vertexId)
  return paths ? { hit, node, paths } : null
}

type LocalBounds = { minX: number; minY: number; maxX: number; maxY: number }
type CachedVectorProbe = {
  network: Network
  bounds: LocalBounds | null
  probeJson: string
  edgesById: Map<string, Network['edges'][number]>
  verticesById: Map<string, Network['vertices'][number]>
}

const vectorProbeCache = new WeakMap<DesignNode, CachedVectorProbe>()
const rotateCopiesBaseCache = new WeakMap<SketchRotateCopiesTarget, Point[][]>()

function computeNetworkBounds(network: Network): LocalBounds | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const v of network.vertices) {
    if (v.x < minX) minX = v.x
    if (v.y < minY) minY = v.y
    if (v.x > maxX) maxX = v.x
    if (v.y > maxY) maxY = v.y
  }
  for (const e of network.edges) {
    for (const c of [e.c1, e.c2]) {
      if (!c) continue
      if (c.x < minX) minX = c.x
      if (c.y < minY) minY = c.y
      if (c.x > maxX) maxX = c.x
      if (c.y > maxY) maxY = c.y
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null
}

function cachedVectorProbe(node: DesignNode): CachedVectorProbe {
  const hit = vectorProbeCache.get(node)
  if (hit) return hit
  const network = editableNetwork(node)
  const bounds = computeNetworkBounds(network)
  const stripped: Network = { ...network }
  delete stripped.filledFaces
  const entry: CachedVectorProbe = {
    network,
    bounds,
    probeJson: JSON.stringify(stripped),
    edgesById: new Map(network.edges.map(edge => [edge.id, edge])),
    verticesById: new Map(network.vertices.map(vertex => [vertex.id, vertex])),
  }
  vectorProbeCache.set(node, entry)
  return entry
}

/** Same nearest-edge query and 8px screen tolerance the cut click commits. */
export function findScissorsHoverSegment(
  node: DesignNode,
  matrix: Matrix,
  worldPoint: Point,
  zoom: number,
): ScissorsHoverHit | null {
  if (!isDirectlyVectorHoverable(node) || !matrix.every(Number.isFinite) || !Number.isFinite(zoom) || zoom <= 0) return null
  try {
    const invMatrix = tryInverse(matrix)
    if (!invMatrix) return null
    const local = apply(invMatrix, worldPoint)
    const cached = cachedVectorProbe(node)
    const tol = 8 / zoom
    const scaleX = Math.hypot(matrix[0], matrix[1])
    const scaleY = Math.hypot(matrix[2], matrix[3])
    if (!(scaleX > 0) || !(scaleY > 0)) return null
    if (cached.bounds) {
      // Expand local AABB using inverse linear row norms so sheared matrices
      // never falsely cull valid world-space hits within `tol`.
      const localTolX = Math.hypot(invMatrix[0], invMatrix[2]) * tol + 1
      const localTolY = Math.hypot(invMatrix[1], invMatrix[3]) * tol + 1
      if (
        local.x < cached.bounds.minX - localTolX || local.x > cached.bounds.maxX + localTolX ||
        local.y < cached.bounds.minY - localTolY || local.y > cached.bounds.maxY + localTolY
      ) {
        return null
      }
    }
    const maxScale = Math.max(scaleX, scaleY)
    const nonUniformOrSheared =
      Math.abs(scaleX - scaleY) > 1e-6 * maxScale ||
      Math.abs(matrix[0] * matrix[2] + matrix[1] * matrix[3]) > 1e-6 * scaleX * scaleY
    let queryNetwork = cached.network
    let queryPoint = local
    if (nonUniformOrSheared) {
      // Cubic Beziers are affinely invariant: probing the linear-mapped network
      // finds the true Euclidean nearest edge and parameter in world space.
      const linear: Matrix = [matrix[0], matrix[1], matrix[2], matrix[3], 0, 0]
      const mappedPoint = (pt: Point): Point => apply(linear, pt)
      queryNetwork = {
        ...cached.network,
        vertices: cached.network.vertices.map(v => ({ ...v, ...mappedPoint(v) })),
        edges: cached.network.edges.map(e => ({
          ...e,
          ...(e.c1 ? { c1: mappedPoint(e.c1) } : {}),
          ...(e.c2 ? { c2: mappedPoint(e.c2) } : {}),
        })),
      }
      queryPoint = { x: worldPoint.x - matrix[4], y: worldPoint.y - matrix[5] }
    }
    const picked = JSON.parse(vector_tool_json(JSON.stringify({
      network: queryNetwork,
      action: 'nearest',
      point: queryPoint,
    }))) as { network: Network; edge: string; parameter: number; distance: number }
    const network = cached.network
    const edge = cached.edgesById.get(picked.edge) ?? network.edges.find(item => item.id === picked.edge)
    if (!edge || !Number.isFinite(picked.parameter)) return null
    const start = cached.verticesById.get(edge.from) ?? network.vertices.find(vertex => vertex.id === edge.from)
    const end = cached.verticesById.get(edge.to) ?? network.vertices.find(vertex => vertex.id === edge.to)
    if (!start || !end) return null
    const parameter = Math.min(1, Math.max(0, picked.parameter))
    const cutPointLocal = edge.c1 || edge.c2
      ? cubicAt(start, edge.c1 || start, edge.c2 || end, end, parameter)
      : lerp(start, end, parameter)
    const cutPointWorld = apply(matrix, cutPointLocal)
    if (!(Math.hypot(cutPointWorld.x - worldPoint.x, cutPointWorld.y - worldPoint.y) <= tol)) return null
    return {
      nodeId: node.id,
      edgeId: edge.id,
      matrix,
      d: edgeD(network, edge, false, true),
      cutPointWorld,
      parameter,
    }
  } catch (error) {
    void error
    return null
  }
}

export type PaintBucketHover = {
  nodeId: string
  matrix: Matrix
  d: string
}

function closedFacePathD(network: Network, faceEdgeIds: readonly string[]): string | null {
  const edgeMap = new Map(network.edges.map(edge => [edge.id, edge]))
  const faceEdges: Network['edges'][number][] = []
  for (const id of faceEdgeIds) {
    const edge = edgeMap.get(id)
    if (!edge) return null
    faceEdges.push(edge)
  }
  if (!faceEdges.length) return null
  const vertices = new Map(network.vertices.map(vertex => [vertex.id, vertex]))
  const unused = faceEdges.slice()
  const loops: string[] = []
  while (unused.length > 0) {
    const first = unused.shift()
    if (!first) break
    let reverseFirst = false
    if (unused.length > 0 && first.from !== first.to) {
      const next = unused[0]
      const connectsFromTo = next.from === first.to || next.to === first.to
      const connectsFromStart = next.from === first.from || next.to === first.from
      if (!connectsFromTo && connectsFromStart) {
        reverseFirst = true
      } else if (!connectsFromTo && !connectsFromStart) {
        const anyTo = unused.some(edge => edge.from === first.to || edge.to === first.to)
        const anyFrom = unused.some(edge => edge.from === first.from || edge.to === first.from)
        if (!anyTo && anyFrom) reverseFirst = true
      }
    }
    const startVertex = reverseFirst ? first.to : first.from
    let cursor = reverseFirst ? first.from : first.to
    let segment = edgeD(network, first, reverseFirst, true, vertices)
    if (!segment) return null
    while (cursor !== startVertex && unused.length > 0) {
      const idx = unused.findIndex(edge => edge.from === cursor || edge.to === cursor)
      if (idx < 0) break
      const [edge] = unused.splice(idx, 1)
      const reverse = edge.to === cursor
      cursor = reverse ? edge.from : edge.to
      const part = edgeD(network, edge, reverse, false, vertices)
      if (!part) return null
      segment += part
    }
    loops.push(`${segment}Z`)
  }
  return loops.length ? loops.join(' ') : null
}

/** Highlight the closed face the paint bucket would toggle. The click still
 * goes through the existing region fill. */
export function findPaintBucketHoverFace(
  node: DesignNode,
  matrix: Matrix,
  worldPoint: Point,
  zoom = 1,
): PaintBucketHover | null {
  if (!isDirectlyVectorHoverable(node) || !matrix.every(Number.isFinite)) return null
  if (['frame', 'section', 'group', 'text', 'slice'].includes(node.kind)) return null
  try {
    const invMatrix = tryInverse(matrix)
    if (!invMatrix) return null
    const local = apply(invMatrix, worldPoint)
    const cached = cachedVectorProbe(node)
    if (cached.bounds) {
      const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
      const worldPad = 2 / safeZoom
      const padX = Math.hypot(invMatrix[0], invMatrix[2]) * worldPad
      const padY = Math.hypot(invMatrix[1], invMatrix[3]) * worldPad
      if (
        local.x < cached.bounds.minX - padX || local.x > cached.bounds.maxX + padX ||
        local.y < cached.bounds.minY - padY || local.y > cached.bounds.maxY + padY
      ) {
        return null
      }
    }
    // Ask which closed face contains the pointer, independent of whether that
    // face is already filled. The click still toggles the real fill state.
    const next = JSON.parse(vector_fill_region_json(cached.probeJson, local.x, local.y, false)) as Network
    if (!next?.edges || next.edges.length > 4096) return null
    const face = next.filledFaces?.[0]
    if (!face || face.length === 0 || face.length > 256) return null
    const d = closedFacePathD(next, face)
    if (!d) return null
    return { nodeId: node.id, matrix, d }
  } catch (error) {
    void error
    return null
  }
}

export type RotateCopyPreviewItem = {
  copyIndex: number
  angle: number
  polygons: Point[][]
  centroid: Point
}

export function computeRotateCopyPreviewOutlines(
  target: SketchRotateCopiesTarget,
  copies: number,
  center: Point,
): RotateCopyPreviewItem[] {
  if (!validRotateCopies(copies) || !Number.isFinite(center.x) || !Number.isFinite(center.y)) return []
  const step = 360 / (copies + 1)
  let basePolygons = rotateCopiesBaseCache.get(target)
  if (!basePolygons) {
    const parents = allParents(target.document)
    basePolygons = target.roots.flatMap(id => {
      const node = target.document.nodes[id]
      if (!node) return []
      const local = selectionLocalBounds(target.document, id)
      if (![local.x, local.y, local.width, local.height].every(Number.isFinite)) return []
      const matrix = worldMatrix(target.document, id, parents)
      if (!matrix.every(Number.isFinite)) return []
      return [boxPoints(local).map(point => apply(matrix, point))]
    })
    rotateCopiesBaseCache.set(target, basePolygons)
  }
  if (!basePolygons.length) return []
  const items: RotateCopyPreviewItem[] = []
  for (let index = 1; index <= copies; index++) {
    const angle = step * index
    const turn = around(center, rotate(angle))
    const polygons = basePolygons.map(poly => poly.map(point => apply(turn, point)))
    let sx = 0, sy = 0, count = 0
    for (const poly of polygons) for (const point of poly) { sx += point.x; sy += point.y; count++ }
    items.push({
      copyIndex: index,
      angle,
      polygons,
      centroid: count > 0 ? { x: sx / count, y: sy / count } : { x: center.x, y: center.y },
    })
  }
  return items
}

export type RotateCopiesPreviewState = {
  target: SketchRotateCopiesTarget
  copies: number
  center: Point
}

const rotateCopiesPreviewChannel = createEditorPreviewChannel<RotateCopiesPreviewState>((a, b) => {
  if (a === b) return true
  if (!a || !b) return false
  return a.target === b.target && a.copies === b.copies && a.center.x === b.center.x && a.center.y === b.center.y
})

export function getRotateCopiesPreview(editor: Editor): RotateCopiesPreviewState | null {
  return rotateCopiesPreviewChannel.get(editor)
}

export function setRotateCopiesPreview(editor: Editor, next: RotateCopiesPreviewState | null) {
  rotateCopiesPreviewChannel.set(editor, next)
}

export function updateRotateCopiesCenter(editor: Editor, center: Point) {
  const current = rotateCopiesPreviewChannel.get(editor)
  if (!current || !Number.isFinite(center.x) || !Number.isFinite(center.y)) return
  rotateCopiesPreviewChannel.set(editor, { ...current, center: { x: center.x, y: center.y } })
}

export function clearRotateCopiesPreview(editor: Editor) {
  rotateCopiesPreviewChannel.clear(editor)
}

export function subscribeRotateCopiesPreview(editor: Editor, listener: () => void): () => void {
  return rotateCopiesPreviewChannel.subscribe(editor, listener)
}
