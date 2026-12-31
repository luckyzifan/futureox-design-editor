import { rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { editablePointNetwork } from './editable-network'
import type { Editor } from './engine'
import { allParents, apply, bounds, multiply, translate, worldMatrix, type ParentMap } from './geometry'
import { unionBounds } from './commands/affine'
import { interfacePreference } from './interface-preference'
import { kernelBounds } from './kernel/picking'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { canEnterOutlineEdit } from './figma-basic-ops'
import { commitPendingEdits } from './pending-edits'
import { node as createNode, validNodeTransform, type Bounds, type DesignDocument, type DesignNode, type Matrix, type Network, type Point } from './model'
import { unbindBindingsPatch } from './node-binding-unbind'
import { unbindNodeProperties } from './node-bindings'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { clamp } from './shared/format-helpers'
import { safeInverseMatrix } from './canvas-sketch-pen-resume'
import { isVectorEditableNode } from './vector-editing-depth'
import { pointNetworkPatch } from './vector-point-corners'
import { parseVectorVertexKey } from './vector-vertex-key'

const scaleMessages = {
  en: {
    scale: 'Scale vector vertices', factor: 'Scale must be between 0.01 and 10000.',
    anchor: 'Invalid scale anchor.', extent: 'The scaled vector exceeds the document size limit.',
    stale: 'The vector selection has changed. Select the points again.',
  },
  'zh-CN': {
    scale: '等比缩放矢量顶点', factor: '缩放倍率应在 0.01 到 10000 之间',
    anchor: '缩放锚点无效', extent: '缩放后矢量尺寸超出文档允许范围',
    stale: '矢量选区已变化，请重新选择锚点',
  },
}
const resolveLocale = (locale: string | undefined): 'en' | 'zh-CN' =>
  typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim()) ? 'en' : 'zh-CN'
const messages = () => scaleMessages[resolveLocale(interfacePreference.getSnapshot().locale)]

export function hasVertexScaleSelection(state: Editor['state']) {
  return !!state.vectorEditLatched && !!(state.editingVertices?.length || state.editingVertex)
}

export type VectorVertexScaleFrame = {
  box: Bounds
  basis: Matrix
  width: number
  height: number
  center: Point
  vertexCount: number
  layerIds: string[]
  verticesByNode: Map<string, Set<string>>
}

/** Collect every vertex connected by edges to the seed vertex IDs (subpath closure). */
export function subpathVertexIds(network: Network, seedIds: Iterable<string>): Set<string> {
  const adjacency = new Map<string, string[]>()
  for (const edge of network.edges) {
    const fromList = adjacency.get(edge.from)
    if (fromList) fromList.push(edge.to)
    else adjacency.set(edge.from, [edge.to])
    const toList = adjacency.get(edge.to)
    if (toList) toList.push(edge.from)
    else adjacency.set(edge.to, [edge.from])
  }
  const valid = new Set(network.vertices.map(vertex => vertex.id))
  const visited = new Set<string>()
  const queue: string[] = []
  for (const seed of seedIds) {
    if (valid.has(seed) && !visited.has(seed)) {
      visited.add(seed)
      queue.push(seed)
    }
  }
  while (queue.length > 0) {
    const current = queue.pop()
    if (!current) continue
    for (const neighbor of adjacency.get(current) ?? []) {
      if (!visited.has(neighbor) && valid.has(neighbor)) {
        visited.add(neighbor)
        queue.push(neighbor)
      }
    }
  }
  return visited
}

/** Resolve world bounding box and pivot frame for selected vector vertices/subpaths. */
export function selectedVectorScaleFrame(
  doc: DesignDocument,
  selection: readonly string[],
  editingVertices: readonly string[] | undefined,
  editingVertex: string | null | undefined,
  sketch = false,
  parents?: ParentMap,
): VectorVertexScaleFrame | null {
  const entries = editingVertices?.length ? editingVertices : editingVertex ? [editingVertex] : []
  if (!entries.length || !selection.length) return null
  const parentMap = parents ?? allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parentMap)
  // Atomic lock & protected-page rejection: never silently skip locked or
  // protected layers and partially scale unlocked siblings in a mixed selection (#7393).
  if (selection.some(id => !canEnterOutlineEdit(doc.nodes[id], doc) || (
    isEffectivelyHidden(doc, id, parentMap) || isEffectivelyLocked(doc, id, parentMap) ||
    protectedNodeReason(doc, id, protectedScope) !== null
  ))) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let vertexCount = 0
  const layerIds: string[] = []
  const verticesByNode = new Map<string, Set<string>>()

  // Resolve scoped keys once per frame. Legacy bare IDs can match several
  // layers, but each requested ID must still exist on at least one of them.
  const byOwner = new Map<string, Set<string>>()
  const legacy = new Map<string, boolean>()
  for (const entry of entries) {
    const { nodeId, vertexId } = parseVectorVertexKey(entry)
    if (!vertexId) return null
    if (nodeId === undefined) legacy.set(vertexId, false)
    else {
      const ids = byOwner.get(nodeId)
      if (ids) ids.add(vertexId)
      else byOwner.set(nodeId, new Set([vertexId]))
    }
  }
  for (const id of selection) {
    const node = doc.nodes[id]
    if (!isVectorEditableNode(node) || node.children.length) return null
    const targetIds = byOwner.get(id)
    if (!targetIds && !legacy.size) continue
    let network: Network
    try {
      network = node.network ?? editablePointNetwork(node, sketch)
    } catch (error) {
      void error
      return null
    }
    const matrix = worldMatrix(doc, id, parentMap)
    if (!matrix.every(Number.isFinite) || !safeInverseMatrix(matrix)) return null
    const matched = new Set<string>()
    for (const vertex of network.vertices) {
      if (legacy.has(vertex.id)) legacy.set(vertex.id, true)
      else if (!targetIds?.has(vertex.id)) continue
      matched.add(vertex.id)
      const world = apply(matrix, vertex)
      if (!Number.isFinite(world.x) || !Number.isFinite(world.y)) return null
      if (world.x < minX) minX = world.x
      if (world.y < minY) minY = world.y
      if (world.x > maxX) maxX = world.x
      if (world.y > maxY) maxY = world.y
      vertexCount++
    }
    if (targetIds) {
      for (const key of targetIds) if (!matched.has(key)) return null
      byOwner.delete(id)
    }
    // Only a fully selected segment scales as one curve. Measure its actual
    // extrema in world space, excluding handles on incident unselected edges.
    const edges = network.edges.filter(edge => (edge.c1 || edge.c2) && matched.has(edge.from) && matched.has(edge.to))
    if (edges.length) {
      const probe = createNode('vector')
      probe.network = { vertices: network.vertices.filter(v => matched.has(v.id)), edges, fillRule: network.fillRule }
      const box = kernelBounds(probe, matrix)
      if (!box) return null
      minX = Math.min(minX, box.x)
      minY = Math.min(minY, box.y)
      maxX = Math.max(maxX, box.x + box.width)
      maxY = Math.max(maxY, box.y + box.height)
    }
    if (matched.size > 0) {
      layerIds.push(id)
      verticesByNode.set(id, matched)
    }
  }

  if (byOwner.size || vertexCount === 0 || !Number.isFinite(minX) || !Number.isFinite(minY)) return null
  for (const found of legacy.values()) if (!found) return null
  const width = Math.max(0, maxX - minX)
  const height = Math.max(0, maxY - minY)
  const box: Bounds = { x: minX, y: minY, width, height }
  return {
    box,
    basis: [1, 0, 0, 1, 0, 0],
    width,
    height,
    center: { x: minX + width / 2, y: minY + height / 2 },
    vertexCount,
    layerIds,
    verticesByNode,
  }
}

/** True when the Scale tool (`K`) is latched inside vector edit with selected vertices. */
export function isVectorVertexScaleActive(editor: Editor, sketch = interfacePreference.getSnapshot().uiMode === 'sketch'): boolean {
  const { tool, vectorEditLatched, selection, editingVertices, editingVertex, doc } = editor.state
  if (tool !== 'scale' || !vectorEditLatched || !selection.length) return false
  return selectedVectorScaleFrame(doc, selection, editingVertices, editingVertex, sketch, editor.parentMap(doc)) !== null
}

/** Resolve a 3x3 anchor index (0..8, default 4 = centroid) on a vertex scale frame. */
export function vectorScaleAnchorPoint(frame: Pick<VectorVertexScaleFrame, 'box'>, anchor = 4): Point {
  const clamped = Number.isInteger(anchor) && anchor >= 0 && anchor <= 8 ? anchor : 4
  return {
    x: frame.box.x + (frame.box.width * (clamped % 3)) / 2,
    y: frame.box.y + (frame.box.height * Math.floor(clamped / 3)) / 2,
  }
}

/** Proportionally scale selected vertices (and their incident Bézier handles & corner
 * radii) around `localPivot`, leaving all unselected vertices and subpaths intact. */
export function scaleNetworkVertices(
  network: Network,
  vertexIds: ReadonlySet<string>,
  factor: number,
  localPivot: Point,
): Network {
  validateScale(factor, localPivot)
  // These coordinates are relative to the old origin. Clipping them before
  // rebasing can collapse distinct anchors or silently shorten a curve.
  const scalePoint = (point: Point): Point => ({
    x: localPivot.x + (point.x - localPivot.x) * factor,
    y: localPivot.y + (point.y - localPivot.y) * factor,
  })
  return {
    ...network,
    vertices: network.vertices.map(vertex => {
      if (!vertexIds.has(vertex.id)) return { ...vertex }
      const moved = scalePoint(vertex)
      return { ...vertex, x: moved.x, y: moved.y }
    }),
    edges: network.edges.map(edge => {
      const scaleFrom = vertexIds.has(edge.from)
      const scaleTo = vertexIds.has(edge.to)
      if (!scaleFrom && !scaleTo) return { ...edge }
      return {
        ...edge,
        ...(edge.c1 ? { c1: scaleFrom ? scalePoint(edge.c1) : { ...edge.c1 } } : {}),
        ...(edge.c2 ? { c2: scaleTo ? scalePoint(edge.c2) : { ...edge.c2 } } : {}),
      }
    }),
  }
}

function shiftNetworkToOrigin(network: Network, offsetX: number, offsetY: number): Network {
  if (offsetX === 0 && offsetY === 0) return network
  const shift = (point: Point): Point => ({
    x: point.x - offsetX,
    y: point.y - offsetY,
  })
  return {
    ...network,
    vertices: network.vertices.map(vertex => ({ ...vertex, ...shift(vertex) })),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: shift(edge.c1) } : {}),
      ...(edge.c2 ? { c2: shift(edge.c2) } : {}),
    })),
  }
}

function validPoint(point: Point) {
  return Math.abs(point.x) <= 1e7 && Math.abs(point.y) <= 1e7
}

function normalizeScaledNetwork(
  target: DesignNode,
  scaled: Network,
): { network: Network; transform: Matrix; width: number; height: number } | null {
  if (!scaled.vertices.length) return null
  let box = bounds(scaled.vertices)
  if (!(box.width <= 1e7 && box.height <= 1e7)) return null
  if (scaled.edges.some(edge => edge.c1 || edge.c2)) {
    const probe = createNode('vector')
    probe.network = scaled
    const curves = kernelBounds(probe)
    if (curves) box = unionBounds([box, curves])
  }
  if (!Number.isFinite(box.x) || !Number.isFinite(box.y) || !Number.isFinite(box.width) || !Number.isFinite(box.height)) {
    return null
  }
  if (box.width > 1e7 || box.height > 1e7) return null
  const nextTransform = multiply(target.transform, translate(box.x, box.y))
  if (!validNodeTransform(nextTransform)) return null
  const normalized = shiftNetworkToOrigin(scaled, box.x, box.y)
  if (!normalized.vertices.every(validPoint) ||
      normalized.edges.some(edge => (edge.c1 && !validPoint(edge.c1)) || (edge.c2 && !validPoint(edge.c2)))) return null
  return {
    network: normalized,
    transform: nextTransform,
    width: box.width > 1e-9 ? box.width : 1,
    height: box.height > 1e-9 ? box.height : 1,
  }
}

function withScaledCornerRadii(
  target: DesignNode,
  vertexSet: ReadonlySet<string>,
  factor: number,
): DesignNode {
  const cornerSource = target.vectorGeometry?.cornerSource
  if (!cornerSource || !target.vectorGeometry) return target
  const radii = cornerSource.radii.map((radius, index) => {
    const vid = cornerSource.network.vertices[index]?.id
    if (!vid || !vertexSet.has(vid) || !(radius > 0)) return radius
    if (radius >= 1e7) return radius
    return clamp(radius * factor, 0, 1e7)
  })
  return {
    ...target,
    vectorGeometry: {
      ...target.vectorGeometry,
      cornerSource: {
        ...cornerSource,
        radii,
      },
    },
  }
}

function validateScale(factor: number, pivot: Point) {
  if (!Number.isFinite(factor) || factor < 0.01 || factor > 1e4) {
    throw new Error(messages().factor)
  }
  if (!Number.isFinite(pivot.x) || !Number.isFinite(pivot.y)) {
    throw new Error(messages().anchor)
  }
}

/** Build node patches that proportionally scale only the selected vertices/subpaths. */
export function scaleSelectedVectorVerticesPatches(
  doc: DesignDocument,
  selection: readonly string[],
  editingVertices: readonly string[] | undefined,
  editingVertex: string | null | undefined,
  factor: number,
  worldPivot: Point,
  sketch = false,
  parents?: ParentMap,
): Record<string, Partial<DesignNode>> {
  validateScale(factor, worldPivot)
  const parentMap = parents ?? allParents(doc)
  const frame = selectedVectorScaleFrame(doc, selection, editingVertices, editingVertex, sketch, parentMap)
  return frame ? patchesForFrame(doc, frame, factor, worldPivot, sketch, parentMap) : {}
}

function patchesForFrame(
  doc: DesignDocument,
  frame: VectorVertexScaleFrame,
  factor: number,
  worldPivot: Point,
  sketch: boolean,
  parentMap: ParentMap,
): Record<string, Partial<DesignNode>> {
  const patches: Record<string, Partial<DesignNode>> = {}
  for (const [nodeId, vertexSet] of frame.verticesByNode) {
    const node = doc.nodes[nodeId]
    if (!node) return {}
    const inv = safeInverseMatrix(worldMatrix(doc, nodeId, parentMap))
    if (!inv) return {}
    const localPivot = apply(inv, worldPivot)
    if (!Number.isFinite(localPivot.x) || !Number.isFinite(localPivot.y)) return {}
    let sourceNetwork: Network
    try {
      sourceNetwork = node.network ?? editablePointNetwork(node, sketch)
    } catch (error) {
      void error
      return {}
    }
    const scaled = scaleNetworkVertices(sourceNetwork, vertexSet, factor, localPivot)
    const normalized = normalizeScaledNetwork(node, scaled)
    if (!normalized) return {}
    const geometryPatch = node.network
      ? { network: normalized.network }
      : pointNetworkPatch(withScaledCornerRadii(node, vertexSet, factor), normalized.network)
    const changedAxes: ('width' | 'height')[] = []
    if (Math.abs(normalized.width - node.width) > 1e-9) changedAxes.push('width')
    if (Math.abs(normalized.height - node.height) > 1e-9) changedAxes.push('height')
    const unbound = changedAxes.length ? unbindBindingsPatch(node, changedAxes) : undefined
    patches[nodeId] = {
      ...geometryPatch,
      transform: normalized.transform,
      width: normalized.width,
      height: normalized.height,
      ...(node.repeat ? { repeat: repeatAfterLocalTransform(node.transform, normalized.transform, node.repeat) } : {}),
      ...(unbound ?? {}),
    }
  }
  return patches
}

/** Commit proportional scaling of selected vector vertices/subpaths as one undoable edit. */
export function scaleSelectedVectorVertices(
  editor: Editor,
  factor: number,
  anchorOrPivot: number | Point = 4,
  sketch = interfacePreference.getSnapshot().uiMode === 'sketch',
): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const session = editor.sessionGeneration
  const before = editor.state
  if (!commitPendingEdits(editor) || session !== editor.sessionGeneration || editor.readOnly ||
      editor.state.busy || editor.interactionActive || editor.selectionSplitsLocked()) return false
  const { doc, page, selection, editingVertices, editingVertex } = editor.state
  if (doc.id !== before.doc.id || page !== before.page ||
      selection.length !== before.selection.length || selection.some((id, index) => id !== before.selection[index]) ||
      editingVertex !== before.editingVertex || editingVertices?.length !== before.editingVertices?.length ||
      editingVertices?.some((id, index) => id !== before.editingVertices?.[index])) return false
  const parents = editor.parentMap(doc)
  const frame = selectedVectorScaleFrame(doc, selection, editingVertices, editingVertex, sketch, parents)
  if (!frame) return false
  const pivot = typeof anchorOrPivot === 'number' ? vectorScaleAnchorPoint(frame, anchorOrPivot) : anchorOrPivot
  try {
    validateScale(factor, pivot)
    if (factor === 1) return true
    const patches = patchesForFrame(doc, frame, factor, pivot, sketch, parents)
    const ids = Object.keys(patches)
    if (!ids.length) throw new Error(messages().extent)
    const result = editor.change(messages().scale, draft => {
      if (editor.state.doc !== doc) throw new Error(messages().stale)
      for (const id of ids) {
        const previous = doc.nodes[id]
        const target = draft.nodes[id]
        const patch = patches[id]
        if (!previous || !target || !patch) throw new Error(messages().stale)
        Object.assign(target, patch)
        if (Object.hasOwn(target, 'bindings') && target.bindings === undefined) delete target.bindings
        const changedAxes: ('width' | 'height')[] = []
        if (Math.abs(target.width - previous.width) > 1e-9) changedAxes.push('width')
        if (Math.abs(target.height - previous.height) > 1e-9) changedAxes.push('height')
        if (changedAxes.length) unbindNodeProperties(target, changedAxes)
        rebaseNodeLocalGeometryAnimations(draft, previous, target)
      }
    })
    return result.status === 'committed'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
    return false
  }
}
