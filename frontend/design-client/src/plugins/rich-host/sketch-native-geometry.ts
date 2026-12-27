import type { AutomationExtension } from '../../automation'
import { isOwnedSlotRoot } from '../../automation/edit-guards'
import { AutomationError } from '../../automation/types'
import { pruneAnimations } from '../../animation'
import { releaseSlotRoot } from '../../component-slots'
import { pruneDevMeasures } from '../../dev-measures'
import { allParents, apply, around, bounds, clampConnectorPoint, multiply, worldMatrix, type ParentMap } from '../../geometry'
import { editableNetwork } from '../../editable-network'
import { uid, type DesignDocument, type DesignNode, type Matrix, type Network, type Point } from '../../model'
import { cleanupDeletedNodeMetadata, cleanupDeletedPatternSources } from '../../pattern-source-cleanup'
import { createProtectedNodeScope, protectedNodeReason, type ProtectedNodeScope } from '../../protected-node'
import { prunePrototypeReferences } from '../../prototype'
import { applyTextOutlines, planTextOutlines } from '../../sketch-flatten-bitmap'
import { readSketchNodeBinding, setSketchNodeBinding } from '../../sketch-node-bindings'
import { sketchFrameAdjustsContent, setSketchFrameAdjustsContent } from '../../sketch-frame-resize'
import { pruneDeletedSliceIncludedLayerIds } from '../../slice-ref-maintenance'
import { PluginApiError } from './errors'
import { finite, shortText } from './value-guards'

const PATH_KINDS = new Set(['rectangle', 'ellipse', 'polygon', 'star', 'line', 'vector'])
const CONTAINER_KINDS = new Set(['frame', 'group', 'section'])
const MAX_COORDINATE = 1e7
const MIN_VECTOR_SIZE = 0.000001

type AutomationOp = { method: string; params?: Record<string, unknown> }

type NativeGeometryContext = {
  sketchCompatibility: boolean
  requireDesignWrite: () => void
  syncQueued: () => void
  stagedDocument: () => DesignDocument
  batch: (operations: AutomationOp[]) => unknown
}

function getNode(doc: DesignDocument, id: unknown): DesignNode {
  const key = shortText(id, 'id', 80)
  const node = doc.nodes[key]
  if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
  return node
}

function getResizeFrame(doc: DesignDocument, id: unknown): DesignNode {
  const node = getNode(doc, id)
  if (node.kind !== 'frame' || node.graphic || node.instance || node.instanceOrigin) {
    throw new PluginApiError('invalid_kind', 'Adjust content on resize requires an authored Sketch frame')
  }
  return node
}

function matrixIsFinite(matrix: readonly number[]): boolean {
  return matrix.length === 6 && matrix.every(value => typeof value === 'number' && Number.isFinite(value))
}

function assertPoint(point: Point): Point {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      Math.abs(point.x) > MAX_COORDINATE || Math.abs(point.y) > MAX_COORDINATE) {
    throw new PluginApiError('geometry_unavailable', 'Sketch flattened geometry is outside the supported coordinate bounds')
  }
  return point
}

/** Sketch rotation is clockwise-positive: x' = x cos + y sin, y' = -x sin + y cos. */
function sketchRotation(degrees: number): Matrix {
  const radians = degrees * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return [cos, -sin, sin, cos, 0, 0]
}

function basisIdentity(matrix: Matrix): boolean {
  const eps = 1e-6
  return Math.abs(matrix[0] - 1) <= eps && Math.abs(matrix[1]) <= eps &&
    Math.abs(matrix[2]) <= eps && Math.abs(matrix[3] - 1) <= eps
}

function frameOrigin(node: DesignNode): Point {
  const center = apply(node.transform, { x: node.width / 2, y: node.height / 2 })
  return { x: center.x - node.width / 2, y: center.y - node.height / 2 }
}

function nodeParent(doc: DesignDocument, id: string): { parentId: string; list: string[]; index: number } {
  const parentId = allParents(doc).get(id)
  if (!parentId) throw new PluginApiError('invalid_structure', 'Layer has no parent')
  const page = doc.pages.find(candidate => candidate.id === parentId)
  const list = page ? page.children : doc.nodes[parentId]?.children
  if (!list) throw new PluginApiError('invalid_structure', 'Layer parent has no children')
  const index = list.indexOf(id)
  if (index < 0) throw new PluginApiError('invalid_structure', 'Layer is not a child of its parent')
  return { parentId, list, index }
}

function scalePoint(point: Point, sx: number, sy: number): Point {
  return assertPoint({ x: point.x * sx, y: point.y * sy })
}

function scaleNetwork(network: Network, sx: number, sy: number): Network {
  return {
    ...network,
    vertices: network.vertices.map(vertex => {
      const scaled = scalePoint(vertex, sx, sy)
      return { ...vertex, x: scaled.x, y: scaled.y }
    }),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: scalePoint(edge.c1, sx, sy) } : {}),
      ...(edge.c2 ? { c2: scalePoint(edge.c2, sx, sy) } : {}),
    })),
    ...(network.filledFaces ? { filledFaces: network.filledFaces.map(face => face.slice()) } : {}),
    ...(network.curveModes ? { curveModes: { ...network.curveModes } } : {}),
  }
}

function transformNetwork(network: Network, matrix: Matrix): Network {
  const mapPoint = (point: Point): Point => assertPoint(apply(matrix, point))
  return {
    ...network,
    vertices: network.vertices.map(vertex => {
      const mapped = mapPoint(vertex)
      return { ...vertex, x: mapped.x, y: mapped.y }
    }),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: mapPoint(edge.c1) } : {}),
      ...(edge.c2 ? { c2: mapPoint(edge.c2) } : {}),
    })),
    ...(network.filledFaces ? { filledFaces: network.filledFaces.map(face => face.slice()) } : {}),
    ...(network.curveModes ? { curveModes: { ...network.curveModes } } : {}),
  }
}

function rebaseNetwork(network: Network, dx: number, dy: number): Network {
  const shift = (point: Point): Point => assertPoint({ x: point.x - dx, y: point.y - dy })
  const vertices = network.vertices.map(vertex => {
    const moved = shift(vertex)
    return { ...vertex, x: moved.x, y: moved.y }
  })
  const vertexIds = new Map<string, string>()
  for (const vertex of network.vertices) vertexIds.set(vertex.id, uid())
  const edgeIds = new Map<string, string>()
  for (const edge of network.edges) edgeIds.set(edge.id, uid())
  const remapVertex = (id: string) => {
    const mapped = vertexIds.get(id)
    if (!mapped) throw new PluginApiError('geometry_unavailable', 'Flattened path references an unknown vertex')
    return mapped
  }
  const remapEdge = (id: string) => {
    const mapped = edgeIds.get(id)
    if (!mapped) throw new PluginApiError('geometry_unavailable', 'Flattened path references an unknown edge')
    return mapped
  }
  return {
    ...network,
    vertices: vertices.map(vertex => ({ ...vertex, id: remapVertex(vertex.id) })),
    edges: network.edges.map(edge => {
      const movedC1 = edge.c1 ? shift(edge.c1) : undefined
      const movedC2 = edge.c2 ? shift(edge.c2) : undefined
      return {
        ...edge,
        id: remapEdge(edge.id),
        from: remapVertex(edge.from),
        to: remapVertex(edge.to),
        ...(movedC1 ? { c1: movedC1 } : {}),
        ...(movedC2 ? { c2: movedC2 } : {}),
      }
    }),
    ...(network.filledFaces ? {
      filledFaces: network.filledFaces.map(face => face.map(remapEdge)),
    } : {}),
    ...(network.curveModes ? {
      curveModes: Object.fromEntries(Object.entries(network.curveModes).map(([id, mode]) => [remapVertex(id), mode])),
    } : {}),
  }
}

function networkPoints(network: Network): Point[] {
  return [
    ...network.vertices,
    ...network.edges.flatMap(edge => [edge.c1, edge.c2].filter((point): point is Point => point !== undefined)),
  ]
}

function assertUnlocked(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc)): void {
  for (let cursor: string | undefined = id; cursor; cursor = parents.get(cursor)) {
    const layer = doc.nodes[cursor]
    if (!layer) break
    if (layer.locked) throw new PluginApiError('locked_node', 'Layer or an ancestor is locked')
  }
}

function assertEditableLayer(
  doc: DesignDocument,
  id: string,
  scope: ProtectedNodeScope = createProtectedNodeScope(doc),
): void {
  const reason = protectedNodeReason(doc, id, scope)
  if (reason === 'library') {
    throw new PluginApiError('protected_page', 'Cannot modify a read-only external library layer')
  }
  if (reason === 'page') {
    throw new PluginApiError('protected_page', 'Cannot modify a layer on a protected or read-only page')
  }
  if (reason === 'cycle') {
    throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
  }
  if (doc.nodes[id]?.instanceOrigin) {
    throw new PluginApiError('instance_structure', 'Detach the instance before modifying its internal layers')
  }
  let prev = id
  let allowedSlotOwner: string | undefined
  for (let cursor = scope.parents.get(id); cursor; cursor = scope.parents.get(cursor)) {
    const ancestor = doc.nodes[cursor]
    if (!ancestor) break
    if (ancestor.instanceOrigin) {
      if (isOwnedSlotRoot(doc, prev, scope.parents)) {
        allowedSlotOwner = ancestor.instanceOrigin.owner
      } else if (allowedSlotOwner !== ancestor.instanceOrigin.owner) {
        throw new PluginApiError('instance_structure', 'Detach the instance before modifying its internal layers')
      }
    } else {
      allowedSlotOwner = undefined
    }
    prev = cursor
  }
}

function assertEditableContainerParent(doc: DesignDocument, parentId: string): void {
  const parentNode = doc.nodes[parentId]
  if (parentNode && (parentNode.instance || parentNode.instanceOrigin)) {
    throw new PluginApiError('instance_structure', 'Detach the instance before editing its child structure')
  }
}

function cleanupDeletedNativeGeometryNodes(
  beforeDoc: DesignDocument,
  doc: DesignDocument,
  removed: ReadonlySet<string>,
  parents: ParentMap,
): void {
  if (!removed.size) return
  for (const candidate of Object.values(doc.nodes)) {
    const conn = candidate.connector
    if (!conn) continue
    for (const side of ['from', 'to'] as const) {
      const ep = conn[side]
      if (!ep.nodeId || !removed.has(ep.nodeId)) continue
      const old = beforeDoc.nodes[ep.nodeId]
      if (old && ep.anchor) {
        const pt = clampConnectorPoint(apply(worldMatrix(beforeDoc, ep.nodeId, parents), {
          x: old.width * ep.anchor.x,
          y: old.height * ep.anchor.y,
        }))
        if (pt) ep.point = pt
      }
      delete ep.nodeId
      delete ep.anchor
    }
  }
  if (doc.reviews?.length) {
    doc.reviews = doc.reviews.filter(
      review => !(review.kind === 'annotation' && review.nodeId && removed.has(review.nodeId)),
    )
    for (const review of doc.reviews) {
      if (!review.nodeId || !removed.has(review.nodeId)) continue
      if (beforeDoc.nodes[review.nodeId]) {
        review.position = apply(worldMatrix(beforeDoc, review.nodeId, parents), review.position)
      }
      delete review.nodeId
    }
  }
  pruneAnimations(doc)
  cleanupDeletedPatternSources(doc, removed)
  cleanupDeletedNodeMetadata(doc, removed)
  pruneDevMeasures(doc)
  prunePrototypeReferences(beforeDoc, doc)
  pruneDeletedSliceIncludedLayerIds(doc, removed, beforeDoc)
}

function assertResizeChildEditable(
  doc: DesignDocument,
  childId: string,
  scope: ProtectedNodeScope,
  depth: number,
): void {
  if (depth > 64) throw new PluginApiError('plugin_limit', 'Sketch group resize exceeds the supported nesting depth')
  const child = doc.nodes[childId]
  if (!child) throw new PluginApiError('not_found', 'Group child does not exist')
  assertEditableLayer(doc, childId, scope)
  assertUnlocked(doc, childId, scope.parents)
  const unprojectableContainer = child.component || child.instance || child.instanceOrigin
  const isContainer = !unprojectableContainer && (CONTAINER_KINDS.has(child.kind) || child.children.length > 0)
  if (isContainer) {
    if (!basisIdentity(child.transform)) {
      throw new PluginApiError('unsupported_api', 'Sketch group resize cannot scale a rotated or sheared nested container')
    }
    for (const grandchildId of child.children) assertResizeChildEditable(doc, grandchildId, scope, depth + 1)
    return
  }
  if (child.kind === 'vector') {
    if (!child.network || child.vectorGeometry || child.cornerStyle || child.cornerStyles) {
      throw new PluginApiError('unsupported_api', 'Sketch group resize supports flattened network vectors only')
    }
    if (!basisIdentity(child.transform)) {
      throw new PluginApiError('unsupported_api', 'Sketch group resize cannot scale a rotated or sheared vector path')
    }
  }
}

function assertPathLayer(doc: DesignDocument, source: DesignNode): void {
  if (!PATH_KINDS.has(source.kind)) {
    throw new PluginApiError('unsupported_api', `Sketch flattenedLayer only supports local path shapes, got ${source.kind}`)
  }
  if (source.kind === 'rectangle' && readSketchNodeBinding(doc, source, 'sketchSourceBitmap') === 'true') {
    throw new PluginApiError('unsupported_api', 'Sketch bitmap layers have no path geometry to flatten')
  }
  if (source.children.length || source.booleanOperation) {
    throw new PluginApiError('unsupported_api', 'Sketch boolean or compound path flattening is not supported in Futureox Design')
  }
  if (source.vectorBrush || source.textPath || source.pathOffset !== undefined || source.connector) {
    throw new PluginApiError('unsupported_api', 'Sketch brush, text-path, offset or connector path flattening is not supported in Futureox Design')
  }
}

function flattenPathNetwork(doc: DesignDocument, source: DesignNode): Network {
  assertPathLayer(doc, source)
  if (source.kind === 'vector' && source.network && !source.vectorGeometry && !source.cornerStyle && !source.cornerStyles) {
    return source.network
  }
  try {
    return editableNetwork(source)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('内核') || message.includes('kernel')) {
      throw new PluginApiError('geometry_unavailable', 'Sketch geometry flattening requires the local vector kernel for rounded, arc or retained geometry')
    }
    throw new PluginApiError('unsupported_api', `Sketch geometry flattening is not supported for this layer: ${message}`)
  }
}

function scaleLeafLocal(node: DesignNode, sx: number, sy: number): void {
  if (node.kind === 'vector') {
    if (!node.network || node.vectorGeometry || node.cornerStyle || node.cornerStyles) {
      throw new PluginApiError('unsupported_api', 'Sketch frame resize supports flattened network vectors only')
    }
    if (!basisIdentity(node.transform)) {
      throw new PluginApiError('unsupported_api', 'Sketch frame resize cannot scale a rotated or sheared vector path')
    }
    node.network = scaleNetwork(node.network, sx, sy)
    return
  }
  if (node.kind === 'line') {
    node.width = Math.max(MIN_VECTOR_SIZE, node.width * sx)
    node.height = Math.max(MIN_VECTOR_SIZE, node.height * sy)
    return
  }
  if (node.kind === 'rectangle' || node.kind === 'ellipse' || node.kind === 'polygon' || node.kind === 'star') {
    node.width = Math.max(0.01, node.width * sx)
    node.height = Math.max(0.01, node.height * sy)
    return
  }
  throw new PluginApiError('unsupported_api', `Sketch frame resize is not supported for ${node.kind} layers`)
}

function scaleChildInGroup(doc: DesignDocument, childId: string, sx: number, sy: number, depth: number): void {
  if (depth > 64) throw new PluginApiError('plugin_limit', 'Sketch group resize exceeds the supported nesting depth')
  const child = doc.nodes[childId]
  if (!child) throw new PluginApiError('not_found', 'Group child does not exist')
  const unprojectableContainer = child.component || child.instance || child.instanceOrigin
  const isContainer = !unprojectableContainer && (CONTAINER_KINDS.has(child.kind) || child.children.length > 0)
  if (isContainer) {
    if (!basisIdentity(child.transform)) {
      throw new PluginApiError('unsupported_api', 'Sketch group resize cannot scale a rotated or sheared nested container')
    }
    for (const grandchildId of child.children) scaleChildInGroup(doc, grandchildId, sx, sy, depth + 1)
    const next = [...child.transform] as Matrix
    next[4] *= sx
    next[5] *= sy
    if (!matrixIsFinite(next)) throw new PluginApiError('geometry_unavailable', 'Resized group transform is not finite')
    child.transform = next
    child.width = Math.max(MIN_VECTOR_SIZE, child.width * sx)
    child.height = Math.max(MIN_VECTOR_SIZE, child.height * sy)
    return
  }
  if (child.kind === 'vector' && child.network && !child.vectorGeometry && !child.cornerStyle && !child.cornerStyles) {
    if (!basisIdentity(child.transform)) {
      throw new PluginApiError('unsupported_api', 'Sketch group resize cannot scale a rotated or sheared vector path')
    }
    child.network = scaleNetwork(child.network, sx, sy)
    const next = [...child.transform] as Matrix
    next[4] *= sx
    next[5] *= sy
    if (!matrixIsFinite(next)) throw new PluginApiError('geometry_unavailable', 'Resized vector transform is not finite')
    child.transform = next
    child.width = Math.max(MIN_VECTOR_SIZE, child.width * sx)
    child.height = Math.max(MIN_VECTOR_SIZE, child.height * sy)
    return
  }
  if (child.kind === 'vector') {
    throw new PluginApiError('unsupported_api', 'Sketch group resize supports flattened network vectors only')
  }
  // Unprojectable bitmap/symbol/text leaves keep their own rotation and are
  // scaled along the group's parent axes around the group origin.
  const matrix = child.transform
  const oldWidth = child.width
  const oldHeight = child.height
  const center = apply(matrix, { x: oldWidth / 2, y: oldHeight / 2 })
  const width = Math.max(0.01, oldWidth * sx)
  const height = Math.max(0.01, oldHeight * sy)
  const centerX = center.x * sx
  const centerY = center.y * sy
  const next: Matrix = [
    matrix[0], matrix[1], matrix[2], matrix[3],
    centerX - (matrix[0] * width / 2 + matrix[2] * height / 2),
    centerY - (matrix[1] * width / 2 + matrix[3] * height / 2),
  ]
  if (!matrixIsFinite(next)) throw new PluginApiError('geometry_unavailable', 'Resized layer transform is not finite')
  child.transform = next
  child.width = width
  child.height = height
}

function rotateAroundCenter(node: DesignNode, degrees: number): void {
  const current = node.transform
  if (!matrixIsFinite(current)) throw new PluginApiError('geometry_unavailable', 'Layer transform is not finite')
  const currentDegrees = Math.atan2(-current[1], current[0]) * 180 / Math.PI
  const delta = degrees - currentDegrees
  if (!Number.isFinite(delta)) throw new PluginApiError('invalid_value', 'Sketch rotation delta is not finite')
  const center = apply(current, { x: node.width / 2, y: node.height / 2 })
  const next = multiply(around(center, sketchRotation(delta)), current)
  if (!matrixIsFinite(next)) throw new PluginApiError('geometry_unavailable', 'Rotated layer transform is not finite')
  node.transform = next
}

function moveTransformsToChildren(doc: DesignDocument, node: DesignNode, scope: ProtectedNodeScope): void {
  if (!node.children.length) return
  if (node.instance || node.instanceOrigin) {
    throw new PluginApiError('instance_structure', 'Detach the instance before modifying its internal layers')
  }
  const matrix = node.transform
  if (!matrixIsFinite(matrix)) throw new PluginApiError('geometry_unavailable', 'Group transform is not finite')
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) {
    throw new PluginApiError('geometry_unavailable', 'Group transform is singular')
  }
  const localCenter = { x: node.width / 2, y: node.height / 2 }
  const parentCenter = apply(matrix, localCenter)
  const nextParentTransform: Matrix = [1, 0, 0, 1, parentCenter.x - localCenter.x, parentCenter.y - localCenter.y]
  if (!matrixIsFinite(nextParentTransform) ||
      Math.abs(nextParentTransform[4]) > MAX_COORDINATE || Math.abs(nextParentTransform[5]) > MAX_COORDINATE) {
    throw new PluginApiError('geometry_unavailable', 'Group transform is outside the supported coordinate bounds')
  }
  const linear: Matrix = [matrix[0], matrix[1], matrix[2], matrix[3], 0, 0]
  const transfer = around(localCenter, linear)
  const updates: Array<{ child: DesignNode; transform: Matrix }> = []
  for (const childId of node.children) {
    const child = doc.nodes[childId]
    if (!child) throw new PluginApiError('not_found', 'Group child does not exist')
    assertEditableLayer(doc, childId, scope)
    assertUnlocked(doc, childId, scope.parents)
    const next = multiply(transfer, child.transform)
    const childDet = next[0] * next[3] - next[1] * next[2]
    if (!matrixIsFinite(next) || !Number.isFinite(childDet) || Math.abs(childDet) < 1e-9 ||
        next.some(value => Math.abs(value) > MAX_COORDINATE)) {
      throw new PluginApiError('geometry_unavailable', 'Child transform is not finite')
    }
    updates.push({ child, transform: next })
  }
  for (const update of updates) update.child.transform = update.transform
  node.transform = nextParentTransform
}

function flattenGeometryNode(doc: DesignDocument, node: DesignNode): void {
  const network = flattenPathNetwork(doc, node)
  const transformed = transformNetwork(network, node.transform)
  const points = networkPoints(transformed)
  if (!points.length) throw new PluginApiError('geometry_unavailable', 'Flattened path has no geometry')
  const box = bounds(points)
  if (!Number.isFinite(box.x) || !Number.isFinite(box.y) || !Number.isFinite(box.width) || !Number.isFinite(box.height)) {
    throw new PluginApiError('geometry_unavailable', 'Flattened path bounds are not finite')
  }
  node.kind = 'vector'
  node.network = rebaseNetwork(transformed, box.x, box.y)
  node.width = Math.max(0.01, box.width)
  node.height = Math.max(0.01, box.height)
  node.transform = [1, 0, 0, 1, box.x, box.y]
  node.radii = [0, 0, 0, 0]
  node.smoothing = 0
  node.children = []
  delete node.arc
  delete node.cornerRadius
  delete node.cornerStyle
  delete node.cornerStyles
  delete node.vectorGeometry
  delete node.vectorBrush
  delete node.dynamicStroke
  delete node.pathOffset
  delete node.textPath
  delete node.booleanOperation
  delete node.connector
  delete node.constraints
  delete node.sizing
  delete node.autoCorners
}

function cloneForFlatten(
  doc: DesignDocument,
  source: DesignNode,
  context: { createdIds: string[] },
  scope: ProtectedNodeScope,
): string {
  if (source.children.length) throw new PluginApiError('unsupported_api', 'flattenedLayer expects a leaf path layer')
  if (source.kind === 'text') throw new PluginApiError('unsupported_api', 'Convert Sketch text layers to outlines before flattening')
  assertEditableLayer(doc, source.id, scope)
  assertPathLayer(doc, source)
  assertUnlocked(doc, source.id, scope.parents)
  const { parentId, list, index } = nodeParent(doc, source.id)
  assertEditableContainerParent(doc, parentId)
  const copy = structuredClone(source)
  copy.id = crypto.randomUUID()
  copy.children = []
  doc.nodes[copy.id] = copy
  list.splice(index + 1, 0, copy.id)
  context.createdIds.push(copy.id)
  return copy.id
}

function applyAction(doc: DesignDocument, params: Record<string, unknown>, context: { createdIds: string[] }): unknown {
  const action = String(params.action || '')
  const scope = createProtectedNodeScope(doc)
  if (action === 'setResizesContent') {
    const node = getResizeFrame(doc, params.id)
    assertEditableLayer(doc, node.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    if (typeof params.value !== 'boolean') throw new PluginApiError('invalid_value', 'resizesContent must be boolean')
    setSketchFrameAdjustsContent(doc, node, params.value)
    return null
  }
  if (action === 'setRotation') {
    const node = getNode(doc, params.id)
    assertEditableLayer(doc, node.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    const degrees = finite(params.degrees, 'rotation', -1e6, 1e6)
    rotateAroundCenter(node, degrees)
    return null
  }
  if (action === 'moveTransformsToChildren') {
    const node = getNode(doc, params.id)
    assertEditableLayer(doc, node.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    moveTransformsToChildren(doc, node, scope)
    return null
  }
  if (action === 'setFrameOrigin') {
    const node = getNode(doc, params.id)
    assertEditableLayer(doc, node.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    const origin = frameOrigin(node)
    const dx = params.x === undefined ? 0 : finite(params.x, 'x', -MAX_COORDINATE, MAX_COORDINATE) - origin.x
    const dy = params.y === undefined ? 0 : finite(params.y, 'y', -MAX_COORDINATE, MAX_COORDINATE) - origin.y
    const next = [...node.transform] as Matrix
    next[4] += dx
    next[5] += dy
    if (!matrixIsFinite(next)) throw new PluginApiError('geometry_unavailable', 'Moved layer transform is not finite')
    node.transform = next
    return null
  }
  if (action === 'resizeFrame') {
    const node = getNode(doc, params.id)
    assertEditableLayer(doc, node.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    const width = params.width === undefined ? node.width : finite(params.width, 'width', MIN_VECTOR_SIZE, MAX_COORDINATE)
    const height = params.height === undefined ? node.height : finite(params.height, 'height', MIN_VECTOR_SIZE, MAX_COORDINATE)
    if (!(node.width > 0) || !(node.height > 0)) throw new PluginApiError('invalid_value', 'Sketch frame size must be positive')
    if (width === node.width && height === node.height) return null
    const sx = width / node.width
    const sy = height / node.height
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) {
      throw new PluginApiError('invalid_value', 'Sketch frame resize factors are invalid')
    }
    const isContainer = CONTAINER_KINDS.has(node.kind) || node.children.length > 0
    if (isContainer) {
      if (node.instance || node.instanceOrigin) {
        throw new PluginApiError('instance_structure', 'Detach the instance before modifying its internal layers')
      }
      if (!basisIdentity(node.transform)) {
        throw new PluginApiError('unsupported_api', 'Sketch frame resize requires a non-rotated group')
      }
      for (const childId of node.children) assertResizeChildEditable(doc, childId, scope, 0)
      for (const childId of node.children) scaleChildInGroup(doc, childId, sx, sy, 0)
    } else {
      scaleLeafLocal(node, sx, sy)
    }
    node.width = width
    node.height = height
    return null
  }
  if (action === 'cloneForFlatten') {
    const source = getNode(doc, params.id)
    return { id: cloneForFlatten(doc, source, context, scope) }
  }
  if (action === 'flattenGeometry') {
    const node = getNode(doc, params.id)
    assertEditableLayer(doc, node.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    flattenGeometryNode(doc, node)
    return { id: node.id }
  }
  if (action === 'moveAfter') {
    const node = getNode(doc, params.id)
    const anchor = getNode(doc, params.anchorId)
    assertEditableLayer(doc, node.id, scope)
    assertEditableLayer(doc, anchor.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    if (node.id === anchor.id) return null
    const parents = scope.parents
    const nodeParentId = parents.get(node.id)
    const anchorParentId = parents.get(anchor.id)
    if (!nodeParentId || nodeParentId !== anchorParentId) {
      throw new PluginApiError('unsupported_api', 'insertLayer_afterLayer requires both layers in the same parent')
    }
    assertEditableContainerParent(doc, nodeParentId)
    const page = doc.pages.find(candidate => candidate.id === nodeParentId)
    const list = page ? page.children : doc.nodes[nodeParentId]?.children
    if (!list) throw new PluginApiError('invalid_structure', 'Layer parent has no children')
    const at = list.indexOf(node.id)
    if (at < 0) throw new PluginApiError('invalid_structure', 'Layer is not attached to its parent')
    list.splice(at, 1)
    const anchorAt = list.indexOf(anchor.id)
    if (anchorAt < 0) throw new PluginApiError('invalid_structure', 'Anchor layer is not attached to its parent')
    list.splice(anchorAt + 1, 0, node.id)
    return null
  }
  if (action === 'replaceInPlace') {
    const originalId = shortText(params.originalId, 'originalId', 80)
    const replacementId = shortText(params.replacementId, 'replacementId', 80)
    const original = getNode(doc, originalId)
    assertEditableLayer(doc, original.id, scope)
    assertUnlocked(doc, original.id, scope.parents)
    if (originalId === replacementId) return { id: originalId }
    const replacement = getNode(doc, replacementId)
    assertEditableLayer(doc, replacement.id, scope)
    assertUnlocked(doc, replacement.id, scope.parents)
    if (original.children.length || replacement.children.length) {
      throw new PluginApiError('unsupported_api', 'flattened layer replacement only supports leaf paths')
    }
    const parents = scope.parents
    const parentId = parents.get(originalId)
    if (!parentId || parentId !== parents.get(replacementId)) {
      throw new PluginApiError('unsupported_api', 'flattened layer replacement requires both layers in the same parent')
    }
    if (!isOwnedSlotRoot(doc, replacementId, parents)) assertEditableContainerParent(doc, parentId)
    const beforeDoc = structuredClone(doc)
    releaseSlotRoot(doc, replacementId)
    const { list, index } = nodeParent(doc, replacementId)
    list.splice(index, 1)
    delete doc.nodes[replacementId]
    const next = structuredClone(replacement)
    next.id = originalId
    doc.nodes[originalId] = next
    cleanupDeletedNativeGeometryNodes(beforeDoc, doc, new Set([replacementId]), parents)
    return { id: originalId }
  }
  if (action === 'removeLayer') {
    const node = getNode(doc, params.id)
    assertEditableLayer(doc, node.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    if (node.children.length) throw new PluginApiError('unsupported_api', 'removeLayer replacement only supports leaf paths')
    const { parentId, list, index } = nodeParent(doc, node.id)
    if (!isOwnedSlotRoot(doc, node.id, scope.parents)) assertEditableContainerParent(doc, parentId)
    const beforeDoc = structuredClone(doc)
    releaseSlotRoot(doc, node.id)
    list.splice(index, 1)
    delete doc.nodes[node.id]
    cleanupDeletedNativeGeometryNodes(beforeDoc, doc, new Set([node.id]), scope.parents)
    return null
  }
  if (action === 'convertTextToOutlines') {
    const node = getNode(doc, params.id)
    assertEditableLayer(doc, node.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    if (node.kind !== 'text') throw new PluginApiError('invalid_kind', 'layersByConvertingToOutlines requires a text layer')
    if (!node.text.trim().length) return { ids: [] }
    let plans: ReturnType<typeof planTextOutlines>
    try {
      plans = planTextOutlines(doc, [node])
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new PluginApiError('geometry_unavailable', `Sketch text outline conversion is unavailable: ${message}`)
    }
    if (!plans.size) return { ids: [] }
    applyTextOutlines(doc, plans)
    return { ids: doc.nodes[node.id] ? [node.id] : [] }
  }
  if (action === 'markBitmap') {
    const node = getNode(doc, params.id)
    assertEditableLayer(doc, node.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    if (node.kind !== 'rectangle') throw new PluginApiError('invalid_kind', 'Sketch bitmap layers require a rectangle-backed image')
    setSketchNodeBinding(doc, node, 'sketchSourceBitmap', 'true')
    return null
  }
  throw new PluginApiError('unsupported_api', `Unknown Sketch native geometry action "${action}"`)
}

export const sketchNativeGeometryExtension: AutomationExtension = {
  name: 'plugin.sketch.nativeGeometry',
  description: 'Apply bounded local geometry, flatten, outline, clone/replace and frame transforms for Sketch plugin compatibility.',
  mutates: true,
  inputSchema: { type: 'object', additionalProperties: true },
  execute(document, params, context) {
    try {
      return applyAction(document, params, context)
    } catch (error) {
      if (error instanceof PluginApiError) throw new AutomationError(error.code, error.message)
      throw error
    }
  },
}

export function handleSketchNativeGeometryHostOp(
  op: string,
  body: Record<string, unknown>,
  ctx: NativeGeometryContext,
): { handled: boolean; value?: unknown } {
  if (op !== 'sketchNativeGeometry') return { handled: false }
  if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  const action = String(body.action || '')
  if (action === 'resizesContent') {
    ctx.syncQueued()
    const doc = ctx.stagedDocument()
    return { handled: true, value: sketchFrameAdjustsContent(doc, getResizeFrame(doc, body.id)) }
  }
  if (action === 'shouldConstrainProportions' || action === 'setShouldConstrainProportions') {
    ctx.syncQueued()
    const node = getNode(ctx.stagedDocument(), body.id)
    if (action === 'shouldConstrainProportions') return { handled: true, value: !!node.constrainProportions }
    ctx.requireDesignWrite()
    if (typeof body.value !== 'boolean') throw new PluginApiError('invalid_value', 'constrainProportions requires a boolean')
    if (!!node.constrainProportions !== body.value)
      ctx.batch([{ method: 'node.update', params: { ids: [node.id], patch: { constrainProportions: body.value } } }])
    return { handled: true, value: null }
  }
  if (action === 'rotation') {
    const id = shortText(body.id, 'id', 80)
    ctx.syncQueued()
    const node = ctx.stagedDocument().nodes[id]
    if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
    const degrees = Math.atan2(-node.transform[1], node.transform[0]) * 180 / Math.PI
    return { handled: true, value: Object.is(degrees, -0) ? 0 : degrees }
  }
  ctx.requireDesignWrite()
  ctx.syncQueued()
  if (action === 'setResizesContent') {
    const doc = ctx.stagedDocument()
    const node = getResizeFrame(doc, body.id)
    const scope = createProtectedNodeScope(doc)
    assertEditableLayer(doc, node.id, scope)
    assertUnlocked(doc, node.id, scope.parents)
    if (typeof body.value !== 'boolean') throw new PluginApiError('invalid_value', 'resizesContent must be boolean')
    if (sketchFrameAdjustsContent(doc, node) === body.value) return { handled: true, value: null }
  }
  const applied = ctx.batch([{ method: sketchNativeGeometryExtension.name, params: body }]) as
    { operations?: Array<{ result?: unknown }> } | null
  const result = applied?.operations?.[0]?.result
  return { handled: true, value: result === undefined ? null : result }
}

/** Guest-side bounded adapters for the specific native layer operations used by
 * Isometry 2.0.0. No other NSClassFromString name is resolved and no generic
 * Objective-C dispatch is exposed. */
export const SKETCH_NATIVE_GEOMETRY_SHIM = String.raw`
  const __SKETCH_FLATTENER_CLASS_NAME = 'SketchControllers.MSLayerFlattener'
  function __sketchNativeGeometryCall(action, payload) {
    return host('sketchNativeGeometry', Object.assign({ action: action }, payload || {}))
  }
  function __sketchNativeNodeId(value) {
    if (!value) return ''
    if (value.__nativeNode && typeof value.__nativeNode.id === 'string') return value.__nativeNode.id
    if (value._figmaNode && typeof value._figmaNode.id === 'string') return value._figmaNode.id
    if (typeof value.id === 'function') {
      const id = value.id()
      return typeof id === 'string' ? id : ''
    }
    if (typeof value.id === 'string') return value.id
    return ''
  }
  function __makeSketchLayerFlattener() {
    return Object.freeze({
      __sketchFlattener: true,
      flattenLayer_inScene_options: function (layer, scene, options) {
        if (options !== 2) {
          throw new Error('unsupported_api: SketchControllers.MSLayerFlattener only supports geometry-only flatten options (2) in Futureox Design')
        }
        if (!layer || typeof layer !== 'object') {
          throw new Error('invalid_value: flattenLayer_inScene_options requires a flattened layer')
        }
        const id = __sketchNativeNodeId(layer)
        if (!id) throw new Error('invalid_value: flattenLayer_inScene_options requires a local flattened layer')
        __sketchNativeGeometryCall('flattenGeometry', { id: id })
      },
    })
  }
  const __sketchFlattenerClassToken = Object.freeze({
    __sketchClass: __SKETCH_FLATTENER_CLASS_NAME,
    toString: function () { return __SKETCH_FLATTENER_CLASS_NAME },
    alloc: function () { return { init: function () { return __makeSketchLayerFlattener() } } },
    new: function () { return __makeSketchLayerFlattener() },
  })
  function __resolveSketchNativeClass(name) {
    return name === __SKETCH_FLATTENER_CLASS_NAME ? __sketchFlattenerClassToken : null
  }
  function __sketchFrameState(node) {
    const w = Number(node.width) || 0
    const h = Number(node.height) || 0
    let m = [1, 0, 0, 1, Number(node.x) || 0, Number(node.y) || 0]
    const rt = node.relativeTransform
    if (Array.isArray(rt) && Array.isArray(rt[0]) && Array.isArray(rt[1])) {
      const a = Number(rt[0][0]), c = Number(rt[0][1]), tx = Number(rt[0][2])
      const b = Number(rt[1][0]), d = Number(rt[1][1]), ty = Number(rt[1][2])
      if ([a, b, c, d, tx, ty].every(Number.isFinite)) m = [a, b, c, d, tx, ty]
    }
    const cx = m[0] * w / 2 + m[2] * h / 2 + m[4]
    const cy = m[1] * w / 2 + m[3] * h / 2 + m[5]
    return { x: cx - w / 2, y: cy - h / 2, width: w, height: h, matrix: m }
  }
  function __makeSketchNativeFrame(node) {
    if (!node || !node.id) throw new Error('invalid_value: Native frame requires a live layer')
    if (node.type === 'PAGE') return makeLegacyPageFrame()
    const writeOrigin = function (x, y) {
      const patch = { id: node.id }
      if (x !== undefined) {
        const value = Number(x)
        if (!Number.isFinite(value)) throw new Error('invalid_value: Native frame x must be finite')
        patch.x = value
      }
      if (y !== undefined) {
        const value = Number(y)
        if (!Number.isFinite(value)) throw new Error('invalid_value: Native frame y must be finite')
        patch.y = value
      }
      __sketchNativeGeometryCall('setFrameOrigin', patch)
    }
    const writeSize = function (width, height) {
      const patch = { id: node.id }
      if (width !== undefined) {
        const value = Number(width)
        if (!Number.isFinite(value) || value <= 0) throw new Error('invalid_value: Native frame width must be positive and finite')
        patch.width = value
      }
      if (height !== undefined) {
        const value = Number(height)
        if (!Number.isFinite(value) || value <= 0) throw new Error('invalid_value: Native frame height must be positive and finite')
        patch.height = value
      }
      __sketchNativeGeometryCall('resizeFrame', patch)
    }
    const methods = {
      x: function () { return __sketchFrameState(node).x },
      y: function () { return __sketchFrameState(node).y },
      width: function () { return __sketchFrameState(node).width },
      height: function () { return __sketchFrameState(node).height },
      setX: function (value) { writeOrigin(value, undefined); return proxy },
      setY: function (value) { writeOrigin(undefined, value); return proxy },
      setWidth: function (value) { writeSize(value, undefined); return proxy },
      setHeight: function (value) { writeSize(undefined, value); return proxy },
      minX: function () { const f = __sketchFrameState(node); return f.x },
      midX: function () { const f = __sketchFrameState(node); return f.x + f.width / 2 },
      maxX: function () { const f = __sketchFrameState(node); return f.x + f.width },
      minY: function () { const f = __sketchFrameState(node); return f.y },
      midY: function () { const f = __sketchFrameState(node); return f.y + f.height / 2 },
      maxY: function () { const f = __sketchFrameState(node); return f.y + f.height },
      setMinX: function (value) { writeOrigin(value, undefined); return proxy },
      setMidX: function (value) { const f = __sketchFrameState(node); writeOrigin(Number(value) - f.width / 2, undefined); return proxy },
      setMaxX: function (value) { const f = __sketchFrameState(node); writeOrigin(Number(value) - f.width, undefined); return proxy },
      setMinY: function (value) { writeOrigin(undefined, value); return proxy },
      setMidY: function (value) { const f = __sketchFrameState(node); writeOrigin(undefined, Number(value) - f.height / 2); return proxy },
      setMaxY: function (value) { const f = __sketchFrameState(node); writeOrigin(undefined, Number(value) - f.height); return proxy },
      origin: function () { const f = __sketchFrameState(node); return { x: f.x, y: f.y } },
      size: function () { const f = __sketchFrameState(node); return { width: f.width, height: f.height } },
      setRectByIgnoringProportions: function (rect) {
        if (!rect) return proxy
        const x = typeof rect.x === 'function' ? rect.x() : Number(rect.x !== undefined ? rect.x : rect.origin && rect.origin.x || 0)
        const y = typeof rect.y === 'function' ? rect.y() : Number(rect.y !== undefined ? rect.y : rect.origin && rect.origin.y || 0)
        const w = typeof rect.width === 'function' ? rect.width() : Number(rect.width !== undefined ? rect.width : rect.size && rect.size.width)
        const h = typeof rect.height === 'function' ? rect.height() : Number(rect.height !== undefined ? rect.height : rect.size && rect.size.height)
        if (Number.isFinite(w) && Number.isFinite(h)) writeSize(w, h)
        if (Number.isFinite(x) || Number.isFinite(y)) writeOrigin(Number.isFinite(x) ? x : undefined, Number.isFinite(y) ? y : undefined)
        return proxy
      },
      setConstrainProportions: function (value) {
        if (value) constrainedProportions.add(node)
        else constrainedProportions.delete(node)
        return proxy
      },
      shouldConstrainProportions: function () { return constrainedProportions.has(node) },
    }
    const writeGetters = {
      x: function () { return __sketchFrameState(node).x },
      y: function () { return __sketchFrameState(node).y },
      width: function () { return __sketchFrameState(node).width },
      height: function () { return __sketchFrameState(node).height },
    }
    const proxy = new Proxy({}, {
      get: function (_target, prop) {
        if (prop in methods) return methods[prop]
        if (prop === 'constrainProportions') return constrainedProportions.has(node)
        if (prop === 'x' || prop === 'y' || prop === 'width' || prop === 'height') return writeGetters[prop]
        return undefined
      },
      set: function (_target, prop, value) {
        if (prop === 'constrainProportions') {
          if (value) constrainedProportions.add(node)
          else constrainedProportions.delete(node)
          return true
        }
        if (prop === 'x') { writeOrigin(value, undefined); return true }
        if (prop === 'y') { writeOrigin(undefined, value); return true }
        if (prop === 'width') { writeSize(value, undefined); return true }
        if (prop === 'height') { writeSize(undefined, value); return true }
        if (prop === 'minX' || prop === 'midX' || prop === 'maxX' || prop === 'minY' || prop === 'midY' || prop === 'maxY') {
          const setter = 'set' + String(prop)[0].toUpperCase() + String(prop).slice(1)
          if (typeof methods[setter] === 'function') methods[setter](value)
          return true
        }
        return true
      },
    })
    return proxy
  }
  function __sketchIsPathLeafNode(node) {
    if (!node) return false
    if (node.sketchSourceBitmap === true) return false
    const type = String(node.type || '')
    return type === 'RECTANGLE' || type === 'ELLIPSE' || type === 'VECTOR' ||
      type === 'POLYGON' || type === 'STAR' || type === 'LINE'
  }
  const __sketchSyntheticPathCache = new Map()
  const __sketchFlattenReplacements = new Map()
  function __makeSketchSyntheticPathLayer(node) {
    const key = node.id
    if (__sketchSyntheticPathCache.has(key)) return __sketchSyntheticPathCache.get(key)
    const holder = {
      __syntheticPath: true,
      _figmaNode: node,
      __nativeNode: node,
      id: function () { return node.id },
      objectID: function () { return node.id },
      class: function () { return globalThis.MSShapePathLayer || 'MSShapePathLayer' },
      className: function () { return 'MSShapePathLayer' },
      isMemberOfClass: function (cls) {
        const target = typeof cls === 'string' ? cls : cls && cls.__sketchClass
        return target === 'MSShapePathLayer'
      },
      respondsToSelector: function (selector) { return String(selector) === 'flattenedLayer' },
      flattenedLayer: function () {
        const result = __sketchNativeGeometryCall('cloneForFlatten', { id: node.id })
        if (!result || typeof result.id !== 'string') throw new Error('plugin_failed: flattenedLayer did not create a local layer copy')
        __sketchFlattenReplacements.set(node.id, result.id)
        return legacyLayer(figma.getNodeById(result.id))
      },
      parentGroup: function () {
        const parent = node.parent
        if (!parent || parent.type === 'DOCUMENT') return null
        return legacyLayer(parent)
      },
      frame: function () { return __makeSketchNativeFrame(node) },
      select_byExtendingSelection: function (select, extend) { selectLegacyNode(node, Boolean(select), Boolean(extend)) },
      removeFromParent: function () {},
    }
    __sketchSyntheticPathCache.set(key, holder)
    return holder
  }
  function __sketchContainedLayers(node) {
    if (Array.isArray(node.children) && node.children.length > 0) {
      return legacyList(node.children.map(legacyLayer))
    }
    const type = String(node.type || '')
    if (type === 'FRAME' || type === 'GROUP' || type === 'SECTION' || type === 'COMPONENT' ||
        type === 'COMPONENT_SET' || type === 'INSTANCE' || type === 'BOOLEAN_OPERATION') {
      return legacyList([])
    }
    if (__sketchIsPathLeafNode(node)) return legacyList([__makeSketchSyntheticPathLayer(node)])
    return legacyList([])
  }
  function __augmentSketchNativeLayer(target, node, includeFrame) {
    const put = function (name, fn) {
      if (typeof target[name] !== 'function') target[name] = fn
    }
    if (includeFrame) {
      if (!Object.prototype.hasOwnProperty.call(target, '_figmaNode')) {
        Object.defineProperty(target, '_figmaNode', { value: node, enumerable: false, configurable: true })
      }
      put('frame', function () { return __makeSketchNativeFrame(node) })
    }
    put('class', function () { return legacyClassToken(node) })
    // Native layer anchor methods in newer Sketch versions use the same
    // parent-space frame semantics as their earlier frame() counterparts.
    for (const name of ['midX', 'maxX', 'midY', 'maxY']) {
      put(name, function () { return target.frame()[name]() })
      const setter = 'set' + name.charAt(0).toUpperCase() + name.slice(1)
      put(setter, function (value) {
        const offset = Number(value)
        if (!Number.isFinite(offset) || Math.abs(offset) > 1e7) throw new Error('invalid_value: Native frame anchor must be finite and bounded')
        target.frame()[setter](offset); return target
      })
    }
    put('shouldConstrainProportions', function () { return !!__sketchNativeGeometryCall('shouldConstrainProportions', { id: node.id }) })
    put('setShouldConstrainProportions', function (value) {
      if (typeof value !== 'boolean') throw new Error('invalid_value: constrainProportions requires a boolean')
      __sketchNativeGeometryCall('setShouldConstrainProportions', { id: node.id, value: value })
      return target
    })
    put('rotation', function () { return __sketchNativeGeometryCall('rotation', { id: node.id }) })
    if (sketchTypeOf(node) === 'Artboard') {
      put('resizesContent', function () { return __sketchNativeGeometryCall('resizesContent', { id: node.id }) })
      put('setResizesContent', function (value) {
        if (typeof value !== 'boolean') throw new Error('invalid_value: resizesContent must be boolean')
        __sketchNativeGeometryCall('setResizesContent', { id: node.id, value: value })
        return target
      })
    }

    put('setRotation', function (degrees) {
      const value = Number(degrees)
      if (!Number.isFinite(value) || Math.abs(value) > 1e6) throw new Error('invalid_value: Native layer rotation must be finite')
      __sketchNativeGeometryCall('setRotation', { id: node.id, degrees: value })
      return target
    })
    put('moveTransformsToChildren', function () {
      __sketchNativeGeometryCall('moveTransformsToChildren', { id: node.id })
      return target
    })
    put('containedLayers', function () { return __sketchContainedLayers(node) })
    put('parentGroup', function () {
      if (typeof detachedLegacyNodes !== 'undefined' && detachedLegacyNodes.has(node.id)) return null
      const parent = node.parent
      if (!parent || parent.type === 'DOCUMENT') return null
      return legacyLayer(parent)
    })
    put('ungroup', function () {
      host('ungroup', { id: node.id })
      return target
    })
    put('insertLayer_afterLayer', function (layer, afterLayer) {
      const id = __sketchNativeNodeId(layer)
      const anchorId = __sketchNativeNodeId(afterLayer)
      if (!id || !anchorId) throw new Error('invalid_value: insertLayer_afterLayer requires local layers')
      __sketchNativeGeometryCall('moveAfter', { id: id, anchorId: anchorId })
      return target
    })
    put('removeLayer', function (layer) {
      const id = __sketchNativeNodeId(layer)
      if (!id) throw new Error('invalid_value: removeLayer requires a local layer')
      const replacementId = __sketchFlattenReplacements.get(id)
      if (replacementId) {
        __sketchFlattenReplacements.delete(id)
        __sketchNativeGeometryCall('replaceInPlace', { originalId: id, replacementId: replacementId })
      } else {
        __sketchNativeGeometryCall('removeLayer', { id: id })
      }
      return target
    })
    put('respondsToSelector', function (selector) {
      return String(selector) === 'flattenedLayer' && __sketchIsPathLeafNode(node)
    })
    put('flattenedLayer', function () {
      if (!__sketchIsPathLeafNode(node)) {
        throw new Error('unsupported_api: flattenedLayer is only available on local path geometry')
      }
      const result = __sketchNativeGeometryCall('cloneForFlatten', { id: node.id })
      if (!result || typeof result.id !== 'string') throw new Error('plugin_failed: flattenedLayer did not create a local layer copy')
      __sketchFlattenReplacements.set(node.id, result.id)
      return legacyLayer(figma.getNodeById(result.id))
    })
    put('layersByConvertingToOutlines', function () {
      if (String(node.type || '') !== 'TEXT' && legacyClassName(node) !== 'MSTextLayer') {
        throw new Error('invalid_kind: layersByConvertingToOutlines requires a text layer')
      }
      const result = __sketchNativeGeometryCall('convertTextToOutlines', { id: node.id })
      const ids = result && Array.isArray(result.ids) ? result.ids : []
      return legacyList(ids.map(function (id) { return legacyLayer(figma.getNodeById(id)) }))
    })
    put('select_byExtendingSelection', function (select, extend) {
      selectLegacyNode(node, Boolean(select), Boolean(extend))
    })
    put('select_byExpandingSelection', function (select, expand) {
      selectLegacyNode(node, Boolean(select), Boolean(expand))
    })
    return target
  }
  let __sketchUndoDepth = 0
  const __sketchUndoManager = Object.freeze({
    beginUndoGrouping: function () {
      if (__sketchUndoDepth !== 0) throw new Error('invalid_value: Nested Sketch undo grouping is not supported in Futureox Design')
      __sketchUndoDepth = 1
    },
    setActionName: function (name) {
      if (__sketchUndoDepth !== 1) throw new Error('invalid_value: Sketch undo action name requires an open undo group')
      if (typeof name !== 'string' && !(name && typeof name.__sketchText === 'string')) {
        throw new Error('invalid_value: Sketch undo action name must be text')
      }
    },
    endUndoGrouping: function () {
      if (__sketchUndoDepth !== 1) throw new Error('invalid_value: No matching Sketch undo group to end')
      __sketchUndoDepth = 0
    },
    groupingLevel: function () { return __sketchUndoDepth },
  })
  function __sketchDocumentUndoManager() { return __sketchUndoManager }
`
