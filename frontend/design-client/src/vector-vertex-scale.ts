import { rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { editablePointNetwork } from './editable-network'
import type { Editor } from './engine'
import { allParents, apply, bounds, multiply, translate, worldMatrix, type ParentMap } from './geometry'
import { unionBounds } from './commands/affine'
import { interfacePreference } from './interface-preference'
import { kernelBounds } from './kernel/picking'
import { isEffectivelyLocked } from './layer-lock'
import { node as createNode, type Bounds, type DesignDocument, type DesignNode, type Matrix, type Network, type Point } from './model'
import { unbindBindingsPatch } from './node-binding-unbind'
import { unbindNodeProperties } from './node-bindings'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { clamp } from './shared/format-helpers'
import { safeInverseMatrix } from './canvas-sketch-pen-resume'
import { isVectorEditableNode } from './vector-editing-depth'
import { pointNetworkPatch } from './vector-point-corners'
import { selectedVectorVertexEntries, vertexIdsForNode } from './vector-vertex-key'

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
  const entries = selectedVectorVertexEntries(editingVertices, editingVertex)
  if (!entries.length || !selection.length) return null
  const parentMap = parents ?? allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parentMap)
  // Atomic lock & protected-page rejection: never silently skip locked or
  // protected layers and partially scale unlocked siblings in a mixed selection (#7393).
  if (selection.some(id => doc.nodes[id] && (
    isEffectivelyLocked(doc, id, parentMap) ||
    protectedNodeReason(doc, id, protectedScope) !== null
  ))) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let vertexCount = 0
  const layerIds: string[] = []
  const verticesByNode = new Map<string, Set<string>>()

  for (const id of selection) {
    const node = doc.nodes[id]
    if (!node || node.children.length || node.instanceOrigin || !isVectorEditableNode(node)) continue
    const targetIds = vertexIdsForNode(entries, id)
    if (!targetIds.length) continue
    let network: Network
    try {
      network = editablePointNetwork(node, sketch)
    } catch (error) {
      void error
      continue
    }
    const matrix = worldMatrix(doc, id, parentMap)
    if (!matrix.every(Number.isFinite)) continue
    const targetSet = new Set(targetIds)
    const matched = new Set<string>()
    for (const vertex of network.vertices) {
      if (!targetSet.has(vertex.id)) continue
      matched.add(vertex.id)
      const world = apply(matrix, vertex)
      if (!Number.isFinite(world.x) || !Number.isFinite(world.y)) continue
      if (world.x < minX) minX = world.x
      if (world.y < minY) minY = world.y
      if (world.x > maxX) maxX = world.x
      if (world.y > maxY) maxY = world.y
      vertexCount++
    }
    if (matched.size > 0) {
      layerIds.push(id)
      verticesByNode.set(id, matched)
    }
  }

  if (vertexCount === 0 || !Number.isFinite(minX) || !Number.isFinite(minY)) return null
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
  if (!Number.isFinite(factor) || factor < 0.01 || factor > 1e4) {
    throw new Error('缩放倍率应在 0.01 到 10000 之间')
  }
  if (!Number.isFinite(localPivot.x) || !Number.isFinite(localPivot.y)) {
    throw new Error('缩放锚点无效')
  }
  const scalePoint = (point: Point): Point => ({
    x: clamp(localPivot.x + (point.x - localPivot.x) * factor, -1e7, 1e7),
    y: clamp(localPivot.y + (point.y - localPivot.y) * factor, -1e7, 1e7),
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
    x: clamp(point.x - offsetX, -1e7, 1e7),
    y: clamp(point.y - offsetY, -1e7, 1e7),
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

function normalizeScaledNetwork(
  target: DesignNode,
  scaled: Network,
): { network: Network; transform: Matrix; width: number; height: number } | null {
  if (!scaled.vertices.length) return null
  let box = bounds(scaled.vertices)
  if (scaled.edges.some(edge => edge.c1 || edge.c2)) {
    const probe = createNode('vector')
    probe.network = scaled
    const curves = kernelBounds(probe)
    if (curves) box = unionBounds([box, curves])
  }
  if (!Number.isFinite(box.x) || !Number.isFinite(box.y) || !Number.isFinite(box.width) || !Number.isFinite(box.height)) {
    return null
  }
  if (box.width > 1e7 || box.height > 1e7) {
    throw new Error('缩放后矢量尺寸超出文档允许范围')
  }
  const normalized = shiftNetworkToOrigin(scaled, box.x, box.y)
  const nextTransform = multiply(target.transform, translate(box.x, box.y))
  if (!nextTransform.every(Number.isFinite)) return null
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
  if (!Number.isFinite(factor) || factor < 0.01 || factor > 1e4) {
    throw new Error('缩放倍率应在 0.01 到 10000 之间')
  }
  if (!Number.isFinite(worldPivot.x) || !Number.isFinite(worldPivot.y)) {
    throw new Error('缩放锚点无效')
  }
  const parentMap = parents ?? allParents(doc)
  const frame = selectedVectorScaleFrame(doc, selection, editingVertices, editingVertex, sketch, parentMap)
  if (!frame) return {}
  const patches: Record<string, Partial<DesignNode>> = {}
  for (const [nodeId, vertexSet] of frame.verticesByNode) {
    const node = doc.nodes[nodeId]
    if (!node) continue
    const inv = safeInverseMatrix(worldMatrix(doc, nodeId, parentMap))
    if (!inv) continue
    const localPivot = apply(inv, worldPivot)
    let sourceNetwork: Network
    try {
      sourceNetwork = node.network ?? editablePointNetwork(node, sketch)
    } catch (error) {
      void error
      continue
    }
    const scaled = scaleNetworkVertices(sourceNetwork, vertexSet, factor, localPivot)
    const normalized = normalizeScaledNetwork(node, scaled)
    if (!normalized) continue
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
  if (editor.selectionSplitsLocked()) return false
  const { doc, selection, editingVertices, editingVertex } = editor.state
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (selection.some(id => doc.nodes[id] && (
    isEffectivelyLocked(doc, id, parents) ||
    protectedNodeReason(doc, id, protectedScope) !== null
  ))) return false
  const frame = selectedVectorScaleFrame(doc, selection, editingVertices, editingVertex, sketch, parents)
  if (!frame) return false
  const pivot = typeof anchorOrPivot === 'number' ? vectorScaleAnchorPoint(frame, anchorOrPivot) : anchorOrPivot
  try {
    if (factor === 1) return true
    const patches = scaleSelectedVectorVerticesPatches(
      doc,
      selection,
      editingVertices,
      editingVertex,
      factor,
      pivot,
      sketch,
      parents,
    )
    const ids = Object.keys(patches)
    if (!ids.length) return false
    const result = editor.change('等比缩放矢量顶点', draft => {
      for (const id of ids) {
        const previous = doc.nodes[id]
        const target = draft.nodes[id]
        const patch = patches[id]
        if (!previous || !target || !patch) continue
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
