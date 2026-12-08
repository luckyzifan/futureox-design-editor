import type { Editor } from './engine'
import { apply, around, boxPoints, edgeD, inverse, lerp, rotate, worldMatrix } from './geometry'
import { editableNetwork, editablePointNetwork, editableScissorsNetwork, applyEditableNetwork } from './editable-network'
import { vector_fill_region_json, vector_tool_json } from './generated/design-kernel/design_kernel'
import { commitPendingEdits } from './pending-edits'
import { uid, type DesignNode, type Matrix, type Network, type Point } from './model'
import { validRotateCopies, type SketchRotateCopiesTarget } from './sketch-rotate-copies'

export const VECTOR_EDITABLE_KINDS = new Set<DesignNode['kind']>([
  'vector', 'rectangle', 'line', 'ellipse', 'star', 'polygon',
])

export function isVectorEditableNode(node?: DesignNode | null): node is DesignNode {
  return !!node && !node.locked && node.visible !== false && VECTOR_EDITABLE_KINDS.has(node.kind)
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
  if (!from) return null
  if (Math.hypot(target.x - from.x, target.y - from.y) <= 1e-4) return null
  const next = structuredClone(network)
  const vertexId = options?.vertexId ?? uid()
  const edgeId = options?.edgeId ?? uid()
  next.vertices.push({ id: vertexId, x: target.x, y: target.y })
  next.edges.push({ id: edgeId, from: fromId, to: vertexId })
  return { network: next, vertexId, edgeId }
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
  if (editor.state.busy || editor.interactionActive) return false
  if (!commitPendingEdits(editor)) return false
  if (editor.state.tool !== 'vector' || editor.state.selection.length !== 1 || editor.state.selection[0] !== nodeId) return false
  const source = editor.state.doc.nodes[nodeId]
  if (!isVectorEditableNode(source)) return false
  let base: Network
  try {
    base = editablePointNetwork(source, sketch)
  } catch {
    return false
  }
  const matrix = worldMatrix(editor.state.doc, nodeId)
  if (!matrix.every(Number.isFinite)) return false
  const local = apply(inverse(matrix), worldPoint)
  const branched = branchEdgeFromVertex(base, vertexId, local)
  if (!branched) return false
  const before = editor.state.doc
  editor.update([nodeId], draft => {
    applyEditableNetwork(draft, branched.network)
  }, '添加矢量锚点')
  if (editor.state.doc === before || editor.state.doc.nodes[nodeId]?.network?.edges.length !== branched.network.edges.length) return false
  editor.set({ editingVertex: branched.vertexId, editingVertices: [branched.vertexId] })
  setVectorBranchArmed(editor, false)
  return true
}

function cubicAt(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  const s = 1 - t
  return {
    x: s * s * s * a.x + 3 * s * s * t * b.x + 3 * s * t * t * c.x + t * t * t * d.x,
    y: s * s * s * a.y + 3 * s * s * t * b.y + 3 * s * t * t * c.y + t * t * t * d.y,
  }
}

export type ScissorsHoverHit = {
  nodeId: string
  edgeId: string
  matrix: Matrix
  d: string
  cutPointWorld: Point
  parameter: number
}

/** Same nearest-edge query and 8px screen tolerance the cut click commits. */
export function findScissorsHoverSegment(
  node: DesignNode,
  matrix: Matrix,
  worldPoint: Point,
  zoom: number,
): ScissorsHoverHit | null {
  if (!isVectorEditableNode(node) || !matrix.every(Number.isFinite) || !Number.isFinite(zoom) || zoom <= 0) return null
  try {
    const local = apply(inverse(matrix), worldPoint)
    const picked = JSON.parse(vector_tool_json(JSON.stringify({
      network: editableScissorsNetwork(node),
      action: 'nearest',
      point: local,
    }))) as { network: Network; edge: string; parameter: number; distance: number }
    if (!(picked.distance <= 8 / zoom)) return null
    const network = picked.network
    const edge = network.edges.find(item => item.id === picked.edge)
    if (!edge || !Number.isFinite(picked.parameter)) return null
    const start = network.vertices.find(vertex => vertex.id === edge.from)
    const end = network.vertices.find(vertex => vertex.id === edge.to)
    if (!start || !end) return null
    const parameter = Math.min(1, Math.max(0, picked.parameter))
    const cutPointLocal = edge.c1 || edge.c2
      ? cubicAt(start, edge.c1 || start, edge.c2 || end, end, parameter)
      : lerp(start, end, parameter)
    return {
      nodeId: node.id,
      edgeId: edge.id,
      matrix,
      d: edgeD(network, edge, false, true),
      cutPointWorld: apply(matrix, cutPointLocal),
      parameter,
    }
  } catch {
    return null
  }
}

export type PaintBucketHover = {
  nodeId: string
  matrix: Matrix
  d: string
}

/** Highlight the closed face the paint bucket would toggle. The click still
 * goes through the existing region fill. */
export function findPaintBucketHoverFace(
  node: DesignNode,
  matrix: Matrix,
  worldPoint: Point,
): PaintBucketHover | null {
  if (!isVectorEditableNode(node) || !matrix.every(Number.isFinite)) return null
  if (['frame', 'section', 'group', 'text', 'slice'].includes(node.kind)) return null
  try {
    const local = apply(inverse(matrix), worldPoint)
    const current = editableNetwork(node)
    // Ask which closed face contains the pointer, independent of whether that
    // face is already filled. The click still toggles the real fill state.
    const probe = structuredClone(current)
    delete probe.filledFaces
    const next = JSON.parse(vector_fill_region_json(JSON.stringify(probe), local.x, local.y, false)) as Network
    if (!next?.edges || next.edges.length > 4096) return null
    const face = next.filledFaces?.[0]
    if (!face || face.length === 0 || face.length > 256) return null
    const edges = new Map(next.edges.map(edge => [edge.id, edge]))
    const parts: string[] = []
    for (const id of face) {
      const edge = edges.get(id)
      if (!edge) return null
      parts.push(edgeD(next, edge, false, true))
    }
    if (!parts.length) return null
    return { nodeId: node.id, matrix, d: parts.join(' ') }
  } catch {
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
  const basePolygons = target.roots.flatMap(id => {
    const node = target.document.nodes[id]
    if (!node || ![node.width, node.height].every(Number.isFinite)) return []
    const matrix = worldMatrix(target.document, id)
    if (!matrix.every(Number.isFinite)) return []
    return [boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(matrix, point))]
  })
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

type PreviewChannel = {
  state: RotateCopiesPreviewState | null
  listeners: Set<() => void>
}

const previewChannels = new WeakMap<Editor, PreviewChannel>()

function previewChannel(editor: Editor): PreviewChannel {
  let channel = previewChannels.get(editor)
  if (!channel) {
    channel = { state: null, listeners: new Set() }
    previewChannels.set(editor, channel)
  }
  return channel
}

function samePreview(a: RotateCopiesPreviewState | null, b: RotateCopiesPreviewState | null) {
  if (a === b) return true
  if (!a || !b) return false
  return a.target === b.target && a.copies === b.copies && a.center.x === b.center.x && a.center.y === b.center.y
}

function publishPreview(editor: Editor, next: RotateCopiesPreviewState | null) {
  const channel = previewChannel(editor)
  if (samePreview(channel.state, next)) return
  channel.state = next
  for (const listener of channel.listeners) listener()
}

export function getRotateCopiesPreview(editor: Editor): RotateCopiesPreviewState | null {
  return previewChannels.get(editor)?.state ?? null
}

export function setRotateCopiesPreview(editor: Editor, next: RotateCopiesPreviewState | null) {
  publishPreview(editor, next)
}

export function updateRotateCopiesCenter(editor: Editor, center: Point) {
  const channel = previewChannels.get(editor)
  if (!channel?.state || !Number.isFinite(center.x) || !Number.isFinite(center.y)) return
  publishPreview(editor, { ...channel.state, center: { x: center.x, y: center.y } })
}

export function clearRotateCopiesPreview(editor: Editor) {
  publishPreview(editor, null)
}

export function subscribeRotateCopiesPreview(editor: Editor, listener: () => void): () => void {
  const channel = previewChannel(editor)
  channel.listeners.add(listener)
  return () => { channel.listeners.delete(listener) }
}
