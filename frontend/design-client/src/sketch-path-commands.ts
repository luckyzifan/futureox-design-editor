import { pruneAnimations } from './animation'
import { pruneDevMeasures } from './dev-measures'
import { clearPrimitiveVectorProperties, clearReplacedVectorBindings } from './vector-geometry-bindings'
import { profileTopology, syncProfileSeamAt } from './stroke-profile'
import { commitPendingEdits } from './pending-edits'
import { editablePointNetwork } from './editable-network'
import { pruneEmptyGroups } from './empty-group-cleanup'
import { deleteAndHealVertex, pruneCurveModes } from './pen-geometry'
import { splitEdge } from './vector'
import type { Editor } from './engine'
import { parsePickerColor } from './color-field'
import { apply, clampConnectorPoint, cloneNetwork, inverse, multiply, toNetwork, translate, worldMatrix } from './geometry'
import { kernelBounds } from './kernel/picking'
import { isProtectedPage } from './fig-document'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { uid, type DesignDocument, type DesignNode, type Edge, type Effect, type Network, type Paint, type Point, type Stroke, type Vertex } from './model'
import { cleanupDeletedNodeMetadata, cleanupDeletedPatternSources } from './pattern-source-cleanup'
import { prunePrototypeReferences, type Interaction, type PrototypeAction } from './prototype'
import { interactivePath } from './selection-hierarchy'
import { isSketchHotspot } from './sketch-hotspot'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { pruneDeletedSliceIncludedLayerIds } from './slice-ref-maintenance'
import { pointNetworkPatch } from './vector-point-corners'
import {
  formatVectorVertexSelectionKey,
  selectedVectorVertexEntries,
  vectorVertexKey,
  vertexIdsForNode,
} from './vector-vertex-key'

/** Open endpoints are vertices with degree one. A network with exactly two
 * endpoints is one open path; more endpoints means multiple open subpaths and
 * the single-path Close Path command must not guess which ends to join. */
function openEndpoints(network: Network) {
  const degree = new Map<string, number>()
  for (const edge of network.edges) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1)
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1)
  }
  return network.vertices.filter(vertex => (degree.get(vertex.id) ?? 0) === 1)
}

function pathNode(doc: DesignDocument, selection: readonly string[]): DesignNode | undefined {
  if (selection.length !== 1) return undefined
  const node = doc.nodes[selection[0]]
  if (!node || node.instanceOrigin || isSketchHotspot(doc, node)) return undefined
  return node
}

const OPENABLE_PRIMITIVE_KINDS = new Set<DesignNode['kind']>(['rectangle', 'ellipse', 'polygon', 'star'])

/** Path commands operate on the authored point contour whether it lives in
 * `node.network` or as the editable cornerSource of vectorGeometry. */
function contourNetwork(node: DesignNode | undefined, sketch = true): Network | undefined {
  if (!node) return
  if (node.kind === 'line') return node.network
  if (node.kind !== 'vector' || (!node.network && !node.vectorGeometry)) return
  try { return editablePointNetwork(node, sketch) } catch { return undefined }
}

/** Closed contours eligible for Sketch `Layer > Path > Open Path`, including
 * basic closed primitives (`rectangle`, `ellipse`, `polygon`, `star`). */
function openableContourNetwork(node: DesignNode | undefined): Network | undefined {
  if (!node) return
  if (node.kind === 'vector') return contourNetwork(node, true)
  if (!OPENABLE_PRIMITIVE_KINDS.has(node.kind) || node.children.length ||
      node.booleanOperation || node.component || node.componentSet ||
      node.instance || node.instanceOrigin || node.vectorBrush || node.dynamicStroke) return
  try { return editablePointNetwork(node, true) } catch { return undefined }
}

type OrderedContour = { closed: boolean; vertices: Vertex[]; edges: Edge[] }

/** Walk a single cycle or open chain into directed traversal order, keeping
 * cubic handles attached to the edges they belong to. */
export function orderedPathContour(network: Network): OrderedContour | undefined {
  const count = network.vertices.length
  if (count < 2) return
  const vertexById = new Map(network.vertices.map(vertex => [vertex.id, vertex]))
  if (vertexById.size !== count) return
  const incident = new Map<string, Edge[]>()
  for (const vertex of network.vertices) incident.set(vertex.id, [])
  for (const edge of network.edges) {
    if (edge.from === edge.to || !vertexById.has(edge.from) || !vertexById.has(edge.to)) return
    if (network.vertices.some(vertex => (vertex.id === edge.from || vertex.id === edge.to) &&
      (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y)))) return
    for (const point of [edge.c1, edge.c2]) if (point && (!Number.isFinite(point.x) || !Number.isFinite(point.y))) return
    incident.get(edge.from)!.push(edge)
    incident.get(edge.to)!.push(edge)
  }
  const degree = (id: string) => incident.get(id)!.length
  const closed = count >= 2 && network.edges.length === count &&
    network.vertices.every(vertex => degree(vertex.id) === 2)
  const endpoints = network.vertices.filter(vertex => degree(vertex.id) === 1)
  const open = network.edges.length === count - 1 && endpoints.length === 2 &&
    network.vertices.every(vertex => degree(vertex.id) === 1 || degree(vertex.id) === 2)
  if (!closed && !open) return
  const start = closed ? network.vertices[0] : endpoints[0]
  const vertices: Vertex[] = [{ ...start }]
  const edges: Edge[] = []
  const usedEdges = new Set<string>()
  const seenVertices = new Set([start.id])
  let current = start
  for (let step = 0; step < network.edges.length; step++) {
    const available = incident.get(current.id)!.filter(edge => !usedEdges.has(edge.id))
    if (!available.length || (!closed && available.length !== 1) ||
        (closed && step > 0 && available.length !== 1)) return
    const edge = available[0]
    usedEdges.add(edge.id)
    const forward = edge.from === current.id
    const oriented: Edge = forward ? { ...edge } : {
      ...edge, from: edge.to, to: edge.from, c1: edge.c2, c2: edge.c1,
    }
    edges.push(oriented)
    const nextId = oriented.to
    if (closed && step === network.edges.length - 1) {
      if (nextId !== start.id) return
      break
    }
    const next = vertexById.get(nextId)
    if (!next || seenVertices.has(nextId)) return
    seenVertices.add(nextId)
    vertices.push({ ...next })
    current = next
  }
  if (usedEdges.size !== network.edges.length || vertices.length !== count) return
  return { closed, vertices, edges }
}

function contourFromOrdered(
  ordered: OrderedContour,
  vertices: readonly Vertex[],
  edges: readonly Edge[],
  source: Network,
): Network {
  const remaining = new Set(edges.map(edge => edge.id))
  const filledFaces = source.filledFaces
    ?.filter(face => face.every(id => remaining.has(id)))
    .map(face => [...face])
  const ids = new Set(vertices.map(vertex => vertex.id))
  const curveModes = source.curveModes
    ? Object.fromEntries(Object.entries(source.curveModes).filter(([id]) => ids.has(id)))
    : undefined
  return {
    vertices: vertices.map(vertex => ({ ...vertex })),
    edges: edges.map(edge => ({ ...edge, ...(edge.c1 ? { c1: { ...edge.c1 } } : {}), ...(edge.c2 ? { c2: { ...edge.c2 } } : {}) })),
    fillRule: source.fillRule,
    ...(filledFaces?.length ? { filledFaces: filledFaces.map(face => [...face]) } : {}),
    ...(curveModes && Object.keys(curveModes).length ? { curveModes } : {}),
  }
}

function openOrderedContour(ordered: OrderedContour, removeIndex: number, source: Network): Network | undefined {
  if (!ordered.closed || removeIndex < 0 || removeIndex >= ordered.edges.length) return
  const count = ordered.vertices.length
  if (count < 2) return
  const start = (removeIndex + 1) % count
  const vertices = Array.from({ length: count }, (_, at) => ordered.vertices[(start + at) % count])
  const edges: Edge[] = []
  for (let step = 1; step < count; step++) edges.push(ordered.edges[(removeIndex + step) % count])
  if (edges.length !== count - 1) return
  return contourFromOrdered(ordered, vertices, edges, source)
}

export function closeablePath(doc: DesignDocument, selection: readonly string[]): boolean {
  const node = pathNode(doc, selection)
  if (!node || node.kind !== 'vector') return false
  const network = contourNetwork(node)
  if (!network?.edges.length) return false
  const endpoints = openEndpoints(network)
  if (endpoints.length !== 2) return false
  const [a, b] = endpoints
  return !network.edges.some(edge =>
    (edge.from === a.id && edge.to === b.id) || (edge.from === b.id && edge.to === a.id))
}

export function openablePath(doc: DesignDocument, selection: readonly string[]): boolean {
  const node = pathNode(doc, selection)
  const network = openableContourNetwork(node)
  if (!network) return false
  const { vertices, edges } = network
  if (edges.length < 2 || vertices.length !== edges.length) return false
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.from === edge.to) return false
    const fromList = adjacency.get(edge.from) ?? []
    fromList.push(edge.to)
    adjacency.set(edge.from, fromList)
    const toList = adjacency.get(edge.to) ?? []
    toList.push(edge.from)
    adjacency.set(edge.to, toList)
  }
  if (vertices.some(vertex => (adjacency.get(vertex.id)?.length ?? 0) !== 2)) return false
  const visited = new Set<string>()
  const stack = [vertices[0].id]
  while (stack.length) {
    const id = stack.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    for (const neighbor of adjacency.get(id) ?? []) {
      if (!visited.has(neighbor)) stack.push(neighbor)
    }
  }
  return visited.size === vertices.length
}

export function reversiblePath(doc: DesignDocument, selection: readonly string[]): boolean {
  const node = pathNode(doc, selection)
  if (!node) return false
  if (node.kind === 'line' && !node.network) {
    return node.strokes.some(stroke => (stroke.startMarker && stroke.startMarker !== 'none') ||
      (stroke.endMarker && stroke.endMarker !== 'none'))
  }
  return (node.kind === 'vector' || node.kind === 'line') && !!contourNetwork(node)?.edges.length
}

function owningPageId(doc: DesignDocument, nodeId: string, parents: ReadonlyMap<string, string>): string | undefined {
  let at: string | undefined = nodeId
  const seen = new Set<string>()
  while (at && !seen.has(at)) {
    seen.add(at)
    if (doc.pages.some(page => page.id === at)) return at
    at = parents.get(at)
  }
  return doc.pages.find(page => page.children.includes(nodeId))?.id
}

function isProtectedPathTarget(
  doc: DesignDocument,
  pageId: string,
  nodeId?: string,
  parents?: ReadonlyMap<string, string>,
): boolean {
  if (isProtectedPage(doc, pageId)) return true
  if (!nodeId || !parents) return false
  const ownerPage = owningPageId(doc, nodeId, parents)
  return !!ownerPage && isProtectedPage(doc, ownerPage)
}

function isUserAuthoredSlotAncestryValid(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  let current = nodeId
  let parentId = parents.get(current)
  const seen = new Set<string>([current])
  while (parentId && doc.nodes[parentId]) {
    if (seen.has(parentId)) return false
    seen.add(parentId)
    const ancestor = doc.nodes[parentId]
    if (ancestor.instanceOrigin) {
      const slotOwnerId = ancestor.instanceOrigin.owner
      const slotOwner = doc.nodes[slotOwnerId]
      const spec = slotOwner?.instance
      const compSlots = spec ? doc.nodes[spec.componentId]?.component?.slots : undefined
      const inSlot = !!(spec?.slotContents && compSlots && Object.entries(spec.slotContents).some(
        ([slotId, roots]) => compSlots[slotId]?.targetKey === ancestor.instanceOrigin?.key && roots.includes(current),
      ))
      if (!inSlot) return false
      current = slotOwnerId
      parentId = parents.get(current)
      continue
    }
    if (ancestor.instance) return false
    current = parentId
    parentId = parents.get(current)
  }
  return true
}

export function canOpenSelectionPath(editor: Editor): boolean {
  if (editor.readOnly) return false
  const { doc, page } = editor.state
  const ids = editor.topSelection()
  if (isProtectedPathTarget(doc, page, ids[0], editor.parentMap(doc))) return false
  return openablePath(doc, ids)
}

export function canCloseSelectionPath(editor: Editor): boolean {
  if (editor.readOnly) return false
  const { doc, page } = editor.state
  const ids = editor.topSelection()
  if (isProtectedPathTarget(doc, page, ids[0], editor.parentMap(doc))) return false
  return closeablePath(doc, ids) || openablePath(doc, ids)
}

export type SketchPathAction = 'none' | 'close' | 'open'
const pathActions = new WeakMap<Network, SketchPathAction>()

export function sketchPathAction(editor: Editor): SketchPathAction {
  if (editor.readOnly) return 'none'
  const { doc, page, selection } = editor.state
  const target = pathNode(doc, selection)
  const network = target?.kind === 'vector' ? contourNetwork(target) : openableContourNetwork(target)
  if (!network || !target) return 'none'
  const parents = editor.parentMap(doc)
  if (isProtectedPathTarget(doc, page, target.id, parents)) return 'none'
  if (isEffectivelyLocked(doc, target.id, parents) || isEffectivelyHidden(doc, target.id, parents)) return 'none'
  if (target.network) {
    const cached = pathActions.get(network)
    if (cached) return cached
  }
  const action = closeablePath(doc, selection) ? 'close' : openablePath(doc, selection) ? 'open' : 'none'
  if (target.network) pathActions.set(network, action)
  return action
}

export function canReverseSelectionPath(editor: Editor): boolean {
  if (editor.readOnly) return false
  const { doc, page } = editor.state
  const ids = editor.topSelection()
  if (isProtectedPathTarget(doc, page, ids[0], editor.parentMap(doc))) return false
  return reversiblePath(doc, ids)
}

function reversibleSiblingRoots(editor: Editor): string[] | undefined {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  const { doc, page, selection } = editor.state
  const parents = editor.parentMap(doc)
  if (isProtectedPathTarget(doc, page, selection[0], parents)) return
  for (const selected of selection) {
    let at: string | undefined = selected
    while (at && doc.nodes[at]) {
      if (doc.nodes[at].locked) return
      at = parents.get(at)
    }
  }
  const ids = editor.topSelection()
  if (ids.length < 2) return
  if (ids.some(id => isProtectedPathTarget(doc, page, id, parents))) return
  const parentId = parents.get(ids[0])
  if (!parentId || ids.some(id => parents.get(id) !== parentId)) return
  const parent = doc.nodes[parentId]
  if (parent && (parent.locked || parent.booleanOperation || parent.instance || parent.instanceOrigin)) return
  if (ids.some(id => doc.nodes[id]?.instanceOrigin)) return
  const siblings = parent?.children ?? doc.pages.find(item => item.id === page)?.children
  if (!siblings || ids.some(id => !siblings.includes(id))) return
  return ids
}

export function canReverseSelectionOrder(editor: Editor): boolean {
  return canReverseSelectionPath(editor) || !!reversibleSiblingRoots(editor)
}

/** Sketch Path > Open Path: remove the closing segment of a single closed contour. */
export function openSelectionPath(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, page } = editor.state
  const ids = editor.topSelection()
  const node = ids.length === 1 ? doc.nodes[ids[0]] : undefined
  if (!node || !openablePath(doc, ids)) return false
  const parents = editor.parentMap(doc)
  if (isProtectedPathTarget(doc, page, node.id, parents) || isEffectivelyLocked(doc, node.id, parents)) return false
  const source = openableContourNetwork(node)
  const ordered = source && orderedPathContour(source)
  if (!source || !ordered?.closed || !ordered.edges.length) return false
  const next = openOrderedContour(ordered, ordered.edges.length - 1, source)
  if (!next) return false
  const before = editor.state.doc
  const oldRadii = readPointCornerRadiiForNode(before, node)
  editor.update(ids, (n, draft) => {
    Object.assign(n, n.network ? { network: next } : pointNetworkPatch(n, next))
    if (n.kind === 'vector') {
      clearReplacedVectorBindings(n, { primitive: true })
      if (n.strokeWeights !== undefined) delete n.strokeWeights
      if (n.radii.some(radius => radius !== 0)) n.radii = [0, 0, 0, 0]
      for (const stroke of n.strokes) {
        if (stroke.sideWeights !== undefined) delete stroke.sideWeights
        if (stroke.strokeSide !== undefined) delete stroke.strokeSide
      }
    }
    setSketchNodeBinding(draft, n, 'sketchOpenPath', 'true')
    if (oldRadii !== undefined) {
      const radiusById = new Map(source.vertices.map((vertex, index) => [vertex.id, oldRadii[index] ?? 0]))
      const mapped = next.vertices.map(vertex => radiusById.get(vertex.id) ?? 0)
      setSketchNodeBinding(draft, n, 'sketchPointCornerRadii', JSON.stringify(mapped))
    }
  }, '开放路径')
  return editor.state.doc !== before
}

const SCISSORS_KINDS = new Set<DesignNode['kind']>(['vector', 'rectangle', 'ellipse', 'polygon', 'star', 'line'])

export function canRemoveSketchScissorsSegment(editor: Editor, node?: DesignNode): boolean {
  if (editor.readOnly || !node || !SCISSORS_KINDS.has(node.kind) || !node.visible || node.locked ||
      node.children.length || node.component || node.componentSet || node.instance || node.instanceOrigin ||
      node.vectorBrush || node.dynamicStroke || node.booleanOperation || node.connector ||
      node.mask || node.maskChain || node.repeat || isSketchHotspot(editor.state.doc, node)) return false
  const { doc, page, selection } = editor.state
  if (selection.length !== 1 || selection[0] !== node.id) return false
  const parents = editor.parentMap(doc)
  if (isProtectedPathTarget(doc, page, node.id, parents)) return false
  if (!interactivePath(doc, page, node.id, false, parents).length) return false
  if (!isUserAuthoredSlotAncestryValid(doc, node.id, parents)) return false
  let source: Network
  try { source = editablePointNetwork(node, true) } catch { return false }
  const ordered = orderedPathContour(source)
  if (!ordered) return false
  return ordered.edges.length >= 2
}

const AUTOMATIC_SCISSORS_NAMES = new Set([
  'Rectangle', 'Oval', 'Ellipse', 'Triangle', 'Polygon', 'Star', 'Line', 'Shape', 'Vector', 'Path',
  '矩形', '椭圆', '圆形', '三角形', '多边形', '星形', '直线', '形状', '矢量', '路径',
])

function isAutomaticScissorsName(doc: DesignDocument, node: DesignNode): boolean {
  const raw = readSketchNodeBinding(doc, node, 'sketchLayerFlags')
  if (raw !== undefined) {
    try {
      const flags = JSON.parse(raw) as Record<string, unknown>
      if (flags && typeof flags === 'object' && flags.nameIsFixed === true) return false
    } catch { /* ignore malformed metadata */ }
  }
  return AUTOMATIC_SCISSORS_NAMES.has(node.name) ||
    /^(?:Rectangle|Oval|Ellipse|Triangle|Polygon|Star|Line|Shape|Vector|Path)\s+\d+$/i.test(node.name)
}

function readPointCornerRadii(doc: DesignDocument, node: DesignNode): number[] | undefined {
  const raw = readSketchNodeBinding(doc, node, 'sketchPointCornerRadii')
  if (raw === undefined) return undefined
  try {
    const values: unknown = JSON.parse(raw)
    if (Array.isArray(values) && values.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
      return values
    }
  } catch { /* ignore malformed metadata */ }
  return undefined
}

function readPointCornerRadiiForNode(doc: DesignDocument, node: DesignNode): number[] | undefined {
  const stored = readPointCornerRadii(doc, node)
  if (stored !== undefined) return [...stored]
  const source = node.vectorGeometry?.cornerSource
  if (!source) return undefined
  const scale = Math.min(...source.scale)
  return source.radii.map(radius => radius * scale)
}

/** Open the contour at an existing edge, keeping the surviving native
 * point order so Sketch can export the result as an editable open path. */
export function removeSketchScissorsSegment(editor: Editor, node: DesignNode, edgeId: string, name: string): boolean {
  const { doc, busy } = editor.state
  if (busy || editor.interactionActive || doc.nodes[node.id] !== node || !canRemoveSketchScissorsSegment(editor, node)) return false
  let source: Network
  try { source = editablePointNetwork(node, true) } catch { return false }
  const ordered = orderedPathContour(source)
  if (!ordered) return false
  const index = ordered.edges.findIndex(edge => edge.id === edgeId)
  if (index < 0) return false
  let vertices: Vertex[]
  let edges: Edge[]
  if (ordered.closed) {
    const count = ordered.vertices.length
    const start = (index + 1) % count
    vertices = Array.from({ length: count }, (_, at) => ordered.vertices[(start + at) % count])
    edges = []
    for (let step = 1; step < count; step++) edges.push(ordered.edges[(index + step) % count])
  } else {
    edges = ordered.edges.filter((_, at) => at !== index)
    if (!edges.length) return false
    const used = new Set(edges.flatMap(edge => [edge.from, edge.to]))
    vertices = ordered.vertices.filter(vertex => used.has(vertex.id))
  }
  const network = contourFromOrdered(ordered, vertices, edges, source)
  const oldRadii = readPointCornerRadiiForNode(doc, node)
  let radii: string | undefined
  if (oldRadii !== undefined) {
    const radiusById = new Map(source.vertices.map((vertex, at) => [vertex.id, oldRadii[at] ?? 0]))
    radii = JSON.stringify(network.vertices.map(vertex => radiusById.get(vertex.id) ?? 0))
  }
  const shouldRename = isAutomaticScissorsName(doc, node)
  return editor.change('剪除路径段', draft => {
    const target = draft.nodes[node.id]
    if (shouldRename) target.name = name
    if (target.kind !== 'vector') {
      clearPrimitiveVectorProperties(target)
    }
    delete target.vectorGeometry
    target.network = network
    setSketchNodeBinding(draft, target, 'sketchOpenPath', 'true')
    deleteSketchNodeBinding(draft, target, 'sketchSourceRoundedPath')
    if (radii !== undefined) setSketchNodeBinding(draft, target, 'sketchPointCornerRadii', radii)
  }, [node.id]).status === 'committed'
}

/** Sketch Path > Close/Open Path: join the two open ends with one straight edge,
 * or reopen a single closed contour when already closed. */
export function closeSelectionPath(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, page } = editor.state
  const ids = editor.topSelection()
  if (isProtectedPathTarget(doc, page, ids[0], editor.parentMap(doc))) return false
  if (!closeablePath(doc, ids)) {
    return openablePath(doc, ids) ? openSelectionPath(editor) : false
  }
  const node = editor.state.doc.nodes[ids[0]]
  const network = contourNetwork(node)
  if (!network) return false
  const [a, b] = openEndpoints(network)
  // Continue a directed contour from its last vertex back to its first.
  const incoming = (id: string) => network.edges.some(edge => edge.to === id)
  const [from, to] = !incoming(a.id) && incoming(b.id) ? [b, a] : [a, b]
  const next: Network = {
    ...network,
    edges: [...network.edges.map(edge => ({ ...edge })), { id: uid(), from: from.id, to: to.id }],
  }
  const before = editor.state.doc
  editor.update(ids, (n, draft) => {
    Object.assign(n, n.network ? { network: next } : pointNetworkPatch(n, next))
    if (n.kind === 'vector') clearReplacedVectorBindings(n, { primitive: true })
    if (profileTopology(n).closed) {
      for (const stroke of n.strokes) {
        if (stroke.widthProfile?.length) syncProfileSeamAt(stroke.widthProfile, 0)
      }
    }
    deleteSketchNodeBinding(draft, n, 'sketchOpenPath')
  }, '闭合路径')
  return editor.state.doc !== before
}

/** Sketch Path/Arrange > Reverse Order: swap each edge direction on a single
 * vector path (keeping vertices and point corner radii aligned to traversal
 * order), or reverse the sibling layer order of 2+ selected siblings. */
export function reversePathDirection(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, page } = editor.state
  const ids = editor.topSelection()
  if (isProtectedPathTarget(doc, page, ids[0], editor.parentMap(doc))) return false
  const line = ids.length === 1 ? doc.nodes[ids[0]] : undefined
  if (line?.kind === 'line' && !line.network && !line.instanceOrigin && !isSketchHotspot(editor.state.doc, line)) {
    const before = editor.state.doc
    editor.update(ids, n => {
      for (const stroke of n.strokes) {
        const start = stroke.startMarker, end = stroke.endMarker
        if (end && end !== 'none') stroke.startMarker = end
        else delete stroke.startMarker
        if (start && start !== 'none') stroke.endMarker = start
        else delete stroke.endMarker
      }
    }, '反转路径方向')
    return editor.state.doc !== before
  }
  if (reversiblePath(editor.state.doc, ids)) {
    const before = editor.state.doc
    editor.update(ids, (n, draft) => {
      const source = n.network ?? (n.vectorGeometry ? contourNetwork(n) : undefined)
      if (!source?.edges.length) return
      const oldVertices = source.vertices
      const oldIndex = new Map(oldVertices.map((vertex, index) => [vertex.id, index]))
      const count = oldVertices.length
      const sequentialClosed = count >= 2 && source.edges.length === count &&
        source.edges.every((edge, index) =>
          edge.from === oldVertices[index].id && edge.to === oldVertices[(index + 1) % count].id)
      const vertices = (sequentialClosed
        ? [oldVertices[0], ...oldVertices.slice(1).reverse()]
        : [...oldVertices].reverse()).map(vertex => ({ ...vertex }))
      const next: Network = {
        ...source,
        edges: reverseEdges(source.edges),
        vertices,
        ...(source.curveModes ? { curveModes: { ...source.curveModes } } : {}),
      }
      Object.assign(n, n.network ? { network: next } : pointNetworkPatch(n, next))
      const radii = readPointCornerRadiiForNode(before, before.nodes[n.id])
      if (radii !== undefined) {
        const mapped = vertices.map(vertex => radii[oldIndex.get(vertex.id) ?? -1] ?? 0)
        setSketchNodeBinding(draft, n, 'sketchPointCornerRadii', JSON.stringify(mapped))
      }
    }, '反转路径方向')
    return editor.state.doc !== before
  }
  return false
}

/** Sketch Path > Reverse Order: reverse a path direction, or reverse the
 * stacking order of same-parent layers when no single path is selected. */
export function reverseSelectionPath(editor: Editor): boolean {
  if (editor.readOnly) return false
  if (reversePathDirection(editor)) return true
  if (editor.state.busy || editor.interactionActive) return false
  const roots = reversibleSiblingRoots(editor)
  if (!roots) return false
  const { doc, page } = editor.state
  const parentId = editor.parentMap(doc).get(roots[0])!
  const result = editor.change('倒序排列图层', draft => {
    const siblings = draft.nodes[parentId]?.children ?? draft.pages.find(item => item.id === page)?.children
    if (!siblings) return
    const chosen = new Set(roots)
    const slots: number[] = []
    const ordered: string[] = []
    siblings.forEach((id, index) => {
      if (chosen.has(id)) {
        slots.push(index)
        ordered.push(id)
      }
    })
    ordered.reverse()
    slots.forEach((slot, index) => { siblings[slot] = ordered[index] })
  })
  return result.status === 'committed'
}

function reverseEdges(edges: readonly Edge[]) {
  return [...edges].reverse().map(edge => ({ ...edge, from: edge.to, to: edge.from, c1: edge.c2, c2: edge.c1 }))
}

function directedChain(network: Network) {
  if (!network.edges.length || network.filledFaces?.length || network.vertices.length !== network.edges.length + 1)
    return
  const outgoing = new Map(network.edges.map(edge => [edge.from, edge]))
  const incoming = new Set(network.edges.map(edge => edge.to))
  if (outgoing.size !== network.edges.length || incoming.size !== network.edges.length) return
  const starts = network.vertices.filter(vertex => !incoming.has(vertex.id))
  if (starts.length !== 1) return
  const start = starts[0], edges: Edge[] = []
  let id = start.id
  while (outgoing.has(id) && edges.length < network.edges.length) {
    const edge = outgoing.get(id)!
    edges.push(edge)
    id = edge.to
  }
  const end = network.vertices.find(vertex => vertex.id === id)
  if (end && edges.length === network.edges.length && !outgoing.has(id)) return { start, end, edges }
}

/** A simple directed open path may be resumed from either end. Work in
 * forward drawing order and restore the original direction on commit. */
export function sketchResumePath(node: DesignNode | undefined, endpoint: string) {
  if (node?.kind !== 'vector' || !node.network || node.vectorGeometry) return
  const chain = directedChain(node.network)
  if (!chain || (endpoint !== chain.start.id && endpoint !== chain.end.id)) return
  const reverse = endpoint === chain.start.id
  const network = cloneNetwork(node.network)
  if (reverse) reverseResumedPath(network)
  return { network, last: endpoint, first: reverse ? chain.end.id : chain.start.id, resumeReversed: reverse }
}

export function reverseResumedPath(network: Network): void {
  network.vertices.reverse()
  network.edges = reverseEdges(network.edges)
}

/** Point radii are indexed by authored vertex order, not by array offset
 * across a prepend. Map the original ids and seed any new point at zero. */
export function retainResumedPointRadii(doc: DesignDocument, node: DesignNode, original: DesignNode, network: Network): void {
  const radii = readPointCornerRadiiForNode(doc, original)
  if (!radii || !original.network) return
  const old = new Map(original.network.vertices.map((vertex, index) => [vertex.id, radii[index] ?? 0]))
  setSketchNodeBinding(doc, node, 'sketchPointCornerRadii', JSON.stringify(network.vertices.map(vertex => old.get(vertex.id) ?? 0)))
}

function directedLoop(network: Network) {
  if (network.vertices.length < 3 || network.edges.length !== network.vertices.length || network.filledFaces?.length)
    return
  const outgoing = new Map(network.edges.map(edge => [edge.from, edge]))
  const incoming = new Set(network.edges.map(edge => edge.to))
  if (outgoing.size !== network.edges.length || incoming.size !== network.edges.length) return
  const start = network.vertices[0], edges: Edge[] = []
  let id = start.id
  const visited = new Set<string>()
  while (outgoing.has(id) && !visited.has(id)) {
    visited.add(id)
    const edge = outgoing.get(id)!
    edges.push(edge)
    id = edge.to
  }
  if (edges.length === network.edges.length && id === start.id) return { edges }
}

/** True when deleting these anchors would leave surviving vertices but no
 * edge at all: committing the generic vertex filter there strands an
 * invisible zero-edge ghost vector, so the caller must remove the layer. */
export function sketchDeletionLeavesNoEdge(node: DesignNode | undefined, vertexIds: ReadonlySet<string>): boolean {
  if (!node) return false
  let network: Network
  if (node.network) network = node.network
  else {
    try { network = editablePointNetwork(node, true) }
    catch { return false }
  }
  return network.vertices.some(vertex => !vertexIds.has(vertex.id)) &&
    !network.edges.some(edge => !vertexIds.has(edge.from) && !vertexIds.has(edge.to))
}

/** Delete a set of anchors from one ordered chain/loop and reconnect every
 * surviving neighbour across the deleted runs, keeping the tangents at the
 * run boundaries. A closed contour stays closed while three or more points
 * remain, two survivors become one open segment, and a deletion that can no
 * longer carry an edge returns undefined so the layer must go (#5833). */
function deleteContourVertices(
  source: Network, orderedEdges: readonly Edge[], closed: boolean, deleted: ReadonlySet<string>,
): { network: Network; survivors: string[]; openedPath?: boolean } | undefined {
  const remaining = source.vertices.filter(vertex => !deleted.has(vertex.id))
  const survivors = remaining.map(vertex => vertex.id)
  if (remaining.length < 2) return
  const walkOrder = closed
    ? orderedEdges.map(edge => edge.from)
    : [orderedEdges[0].from, ...orderedEdges.map(edge => edge.to)]
  const position = new Map(walkOrder.map((id, index) => [id, index]))
  if (walkOrder.length !== source.vertices.length || position.size !== walkOrder.length) return
  const surviving = orderedEdges.filter(edge => !deleted.has(edge.from) && !deleted.has(edge.to))
    .map(edge => ({ ...edge, ...(edge.c1 ? { c1: { ...edge.c1 } } : {}), ...(edge.c2 ? { c2: { ...edge.c2 } } : {}) }))
  if (closed && remaining.length === 2) {
    // A closed contour reduced to two anchors is one open segment; a second
    // bridge would only stack an antiparallel duplicate on the same pair.
    const edges = surviving.length ? surviving : [
      { id: uid(), from: remaining[0].id, to: remaining[1].id },
    ]
    return { network: healedContour(source, remaining, edges), survivors, openedPath: true }
  }
  const edges = [...surviving]
  const walk = [...remaining].sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0))
  for (let at = 0; at < walk.length; at++) {
    if (!closed && at === walk.length - 1) break
    const current = walk[at], next = walk[(at + 1) % walk.length]
    const currentAt = position.get(current.id), nextAt = position.get(next.id)
    if (currentAt === undefined || nextAt === undefined) return
    const ahead = (nextAt - currentAt + walkOrder.length) % walkOrder.length
    if (ahead <= 1) continue
    const entry = orderedEdges[currentAt]
    const exit = orderedEdges[(nextAt - 1 + orderedEdges.length) % orderedEdges.length]
    if (!entry || !exit) return
    edges.push({
      id: uid(), from: current.id, to: next.id,
      ...(entry.c1 ? { c1: { ...entry.c1 } } : {}), ...(exit.c2 ? { c2: { ...exit.c2 } } : {}),
    })
  }
  if (!edges.length || edges.length !== remaining.length - (closed ? 0 : 1)) return
  return { network: healedContour(source, remaining, edges), survivors }
}

function healedContour(source: Network, remaining: readonly Vertex[], edges: readonly Edge[]): Network {
  const network: Network = {
    vertices: remaining.map(vertex => ({ ...vertex })),
    edges: edges.map(edge => ({ ...edge, ...(edge.c1 ? { c1: { ...edge.c1 } } : {}), ...(edge.c2 ? { c2: { ...edge.c2 } } : {}) })),
    fillRule: source.fillRule,
    ...(source.curveModes ? { curveModes: { ...source.curveModes } } : {}),
  }
  pruneCurveModes(network)
  return network
}

function cleanupDeletedPathNodes(
  beforeDoc: DesignDocument,
  draft: DesignDocument,
  beforeParents: ReadonlyMap<string, string>,
  removedIds: ReadonlySet<string>,
) {
  if (!removedIds.size) return
  for (const node of Object.values(draft.nodes)) {
    const sourceId = readSketchNodeBinding(draft, node, 'sketchTextPathSource')
    if (sourceId && removedIds.has(sourceId)) {
      deleteSketchNodeBinding(draft, node, 'sketchTextPathSource')
    }
    const conn = node.connector
    if (conn) {
      for (const side of ['from', 'to'] as const) {
        const ep = conn[side]
        if (!ep.nodeId || !removedIds.has(ep.nodeId)) continue
        const old = beforeDoc.nodes[ep.nodeId]
        if (old && ep.anchor) {
          const pt = clampConnectorPoint(apply(worldMatrix(beforeDoc, ep.nodeId, beforeParents), {
            x: old.width * ep.anchor.x,
            y: old.height * ep.anchor.y,
          }))
          if (pt) ep.point = pt
        }
        delete ep.nodeId
        delete ep.anchor
      }
    }
  }
  const rawMetadata = draft.designSystem?.sketchContainers?.nodeMetadata
  if (rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)) {
    const nodeMetadata = rawMetadata as Record<string, unknown>
    for (const [id, entry] of Object.entries(nodeMetadata)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const bindings = (entry as { bindings?: Record<string, unknown> }).bindings
      if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) continue
      const sourceId = bindings.sketchTextPathSource
      if (typeof sourceId === 'string' && removedIds.has(sourceId)) {
        delete bindings.sketchTextPathSource
        if (!Object.keys(bindings).length) delete (entry as { bindings?: unknown }).bindings
        if (!Object.keys(entry).length) delete nodeMetadata[id]
      }
    }
  }
  if (draft.reviews?.length) {
    draft.reviews = draft.reviews.filter(
      review => !(review.kind === 'annotation' && review.nodeId && removedIds.has(review.nodeId)),
    )
    for (const review of draft.reviews) {
      if (!review.nodeId || !removedIds.has(review.nodeId)) continue
      if (beforeDoc.nodes[review.nodeId]) {
        review.position = apply(worldMatrix(beforeDoc, review.nodeId, beforeParents), review.position)
      }
      delete review.nodeId
    }
  }
  pruneAnimations(draft)
  cleanupDeletedPatternSources(draft, removedIds)
  cleanupDeletedNodeMetadata(draft, removedIds)
  pruneDevMeasures(draft)
  prunePrototypeReferences(beforeDoc, draft)
  pruneDeletedSliceIncludedLayerIds(draft, removedIds, beforeDoc)
}

/** Backspace reconnects a single interior anchor in an open Sketch path, or
 * heals any anchor in a closed Sketch path/primitive so closed shapes stay
 * closed (e.g. 4-point rectangle -> 3-point closed triangle). With several
 * selected anchors the contour heals across every deleted run, and a deletion
 * that can no longer carry an edge removes the layer instead of committing an
 * invisible zero-edge ghost vector (#5833). */
export function deleteSketchInteriorAnchor(editor: Editor): boolean {
  if (editor.readOnly) return false
  const { doc, page, selection, editingVertex, editingVertices } = editor.state
  if (selection.length > 1) return deleteSketchInteriorAnchors(editor)
  if (selection.length !== 1) return false
  const deleting = vertexIdsForNode(selectedVectorVertexEntries(editingVertices, editingVertex), selection[0])
  const vertex = deleting[0]
  if (!vertex) return false
  const layer = doc.nodes[selection[0]]
  const parents = editor.parentMap(doc)
  if (!layer || layer.instanceOrigin || isSketchHotspot(doc, layer) ||
      isProtectedPathTarget(doc, page, layer.id, parents) ||
      isEffectivelyLocked(doc, layer.id, parents) ||
      (layer.vectorGeometry && !layer.vectorGeometry.cornerSource)) return false
  const editableKind = layer.kind === 'vector' ||
    ['rectangle', 'ellipse', 'polygon', 'star', 'line'].includes(layer.kind)
  if (!editableKind) return false
  let sourceNetwork: Network
  if (layer.network) sourceNetwork = layer.network
  else {
    try { sourceNetwork = editablePointNetwork(layer, true) }
    catch { return false }
  }
  const chain = directedChain(sourceNetwork)
  const loop = chain ? undefined : directedLoop(sourceNetwork)
  if (!chain && !loop) return false
  const orderedEdges = chain ? chain.edges : loop!.edges
  const outgoing = orderedEdges.findIndex(edge => edge.from === vertex)
  const multi = deleting.length > 1
  if (!multi && (chain ? outgoing <= 0 : outgoing < 0)) return false
  if (multi && !deleting.every(id => sourceNetwork.vertices.some(point => point.id === id))) return false

  // The eligible point owns Backspace even if a live edit blocks the commit.
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return true
  if (editor.state.doc.nodes[layer.id] !== layer || editor.state.editingVertex !== editingVertex ||
      editor.state.editingVertices !== editingVertices) return true
  const existingRadii = readPointCornerRadiiForNode(doc, layer)
  if (multi) {
    const deleted = new Set(deleting)
    const healed = deleteContourVertices(sourceNetwork, orderedEdges, !!loop, deleted)
    const deletedIndices = new Set(sourceNetwork.vertices.flatMap((point, index) => deleted.has(point.id) ? [index] : []))
    const nextRadii = existingRadii !== undefined
      ? existingRadii.filter((_, index) => !deletedIndices.has(index))
      : undefined
    if (!healed) {
      // No surviving pairing can carry an edge any more. Remove the layer in
      // one undoable step instead of leaving an invisible ghost vector.
      const beforeDoc = editor.state.doc
      const beforeParents = editor.parentMap(beforeDoc)
      const result = editor.change('删除图层', draft => {
        const removedIds = new Set<string>()
        const deleteSubtree = (id: string) => {
          if (removedIds.has(id)) return
          removedIds.add(id)
          const target = draft.nodes[id]
          if (target) {
            for (const childId of target.children) deleteSubtree(childId)
            delete draft.nodes[id]
          }
        }
        const parentId = beforeParents.get(layer.id)
        const siblings = parentId && draft.nodes[parentId]
          ? draft.nodes[parentId].children
          : draft.pages.find(p => p.id === (parentId ?? page))?.children
        if (siblings) {
          const idx = siblings.indexOf(layer.id)
          if (idx >= 0) siblings.splice(idx, 1)
        }
        deleteSubtree(layer.id)
        cleanupDeletedPathNodes(beforeDoc, draft, beforeParents, removedIds)
        if (parentId) pruneEmptyGroups(draft, beforeParents, [parentId])
      }, [])
      if (result.status !== 'committed') return false
      editor.set({ tool: 'select', editingVertex: null, editingVertices: [], editingHandle: null })
      return true
    }
    return editor.updatePointNetwork(layer.id, healed.network, healed.survivors, '删除矢量节点',
      healed.openedPath || nextRadii !== undefined
        ? (draft, target) => {
          if (healed.openedPath) setSketchNodeBinding(draft, target, 'sketchOpenPath', 'true')
          if (nextRadii !== undefined) setSketchNodeBinding(draft, target, 'sketchPointCornerRadii', JSON.stringify(nextRadii))
        }
        : undefined)
  }
  const deletedIndex = sourceNetwork.vertices.findIndex(v => v.id === vertex)
  let healed: Network
  let openedClosedTriangle = false
  if (loop && loop.edges.length === 3) {
    // Removing one point from a 3-point closed triangle leaves a 2-point segment
    // connected by its single surviving edge (avoiding duplicate antiparallel edges).
    openedClosedTriangle = true
    healed = {
      ...structuredClone(sourceNetwork),
      vertices: sourceNetwork.vertices.filter(v => v.id !== vertex).map(v => ({ ...v })),
      edges: loop.edges.filter(edge => edge.from !== vertex && edge.to !== vertex).map(e => ({ ...e })),
    }
    pruneCurveModes(healed)
  } else {
    healed = deleteAndHealVertex({ ...sourceNetwork, edges: orderedEdges }, vertex)
    // The shared editor appends the bridge. Keep its position in the ordered
    // contour so the original path direction and surviving handles are retained.
    const bridge = healed.edges.pop()!
    const insertAt = chain ? outgoing - 1 : Math.min((outgoing - 1 + orderedEdges.length) % orderedEdges.length, healed.edges.length)
    healed.edges.splice(insertAt, 0, bridge)
  }
  const nextRadii = existingRadii !== undefined && deletedIndex >= 0
    ? existingRadii.filter((_, index) => index !== deletedIndex)
    : undefined
  return editor.updatePointNetwork(layer.id, healed, [orderedEdges[outgoing].to], '删除矢量节点',
    openedClosedTriangle || nextRadii !== undefined
      ? (draft, target) => {
        if (openedClosedTriangle) setSketchNodeBinding(draft, target, 'sketchOpenPath', 'true')
        if (nextRadii !== undefined) setSketchNodeBinding(draft, target, 'sketchPointCornerRadii', JSON.stringify(nextRadii))
      }
      : undefined)
}

type SketchLayerDeletionPlan =
  | { remove: true }
  | { network: Network; selected: string[]; nextRadii?: number[]; openedPath?: boolean }

function planSketchLayerDeletion(
  doc: DesignDocument,
  layer: DesignNode,
  source: Network,
  orderedEdges: readonly Edge[],
  closed: boolean,
  deleting: readonly string[],
): SketchLayerDeletionPlan | null {
  const known = new Set(source.vertices.map(vertex => vertex.id))
  if (!deleting.length || deleting.some(id => !known.has(id))) return null
  const existingRadii = readPointCornerRadiiForNode(doc, layer)
  if (deleting.length === 1) {
    const vertex = deleting[0]
    const outgoing = orderedEdges.findIndex(edge => edge.from === vertex)
    if (closed ? outgoing < 0 : outgoing <= 0) return null
    const deletedIndex = source.vertices.findIndex(point => point.id === vertex)
    let healed: Network
    let openedPath = false
    if (closed && orderedEdges.length === 3) {
      openedPath = true
      healed = {
        ...structuredClone(source),
        vertices: source.vertices.filter(point => point.id !== vertex).map(point => ({ ...point })),
        edges: orderedEdges.filter(edge => edge.from !== vertex && edge.to !== vertex).map(edge => ({ ...edge })),
      }
      pruneCurveModes(healed)
    } else {
      healed = deleteAndHealVertex({ ...source, edges: orderedEdges.map(edge => ({ ...edge })) }, vertex)
      const bridge = healed.edges.pop()
      if (!bridge) return null
      const insertAt = closed
        ? Math.min((outgoing - 1 + orderedEdges.length) % orderedEdges.length, healed.edges.length)
        : outgoing - 1
      healed.edges.splice(insertAt, 0, bridge)
    }
    const nextRadii = existingRadii !== undefined && deletedIndex >= 0
      ? existingRadii.filter((_, index) => index !== deletedIndex)
      : undefined
    return {
      network: healed,
      selected: [orderedEdges[outgoing].to],
      ...(nextRadii !== undefined ? { nextRadii } : {}),
      ...(openedPath ? { openedPath: true } : {}),
    }
  }
  const deleted = new Set(deleting)
  const healed = deleteContourVertices(source, orderedEdges, closed, deleted)
  if (!healed) return { remove: true }
  const deletedIndices = new Set(source.vertices.flatMap((point, index) => deleted.has(point.id) ? [index] : []))
  const nextRadii = existingRadii !== undefined
    ? existingRadii.filter((_, index) => !deletedIndices.has(index))
    : undefined
  return {
    network: healed.network,
    selected: healed.survivors,
    ...(nextRadii !== undefined ? { nextRadii } : {}),
    ...(healed.openedPath ? { openedPath: true } : {}),
  }
}

function deleteSketchInteriorAnchors(editor: Editor): boolean {
  if (editor.readOnly) return false
  const { selection, editingVertex, editingVertices, busy } = editor.state
  const requested = selectedVectorVertexEntries(editingVertices, editingVertex)
  if (!requested.length || busy || editor.interactionActive || !commitPendingEdits(editor)) return false
  const live = editor.state.doc
  const liveParents = editor.parentMap(live)
  if (isProtectedPage(live, editor.state.page) || selection.some(id => isProtectedPathTarget(live, editor.state.page, id, liveParents))) return false
  const top = new Set(editor.topSelection())
  const plans: { layerId: string; plan: SketchLayerDeletionPlan; single: boolean }[] = []
  let unhandledTargets = false
  for (const layerId of selection) {
    if (!top.has(layerId)) continue
    const layer = live.nodes[layerId]
    if (!layer || layer.instanceOrigin || isSketchHotspot(live, layer) ||
        isEffectivelyLocked(live, layerId, liveParents) ||
        (layer.vectorGeometry && !layer.vectorGeometry.cornerSource)) continue
    const editableKind = layer.kind === 'vector' ||
      ['rectangle', 'ellipse', 'polygon', 'star', 'line'].includes(layer.kind)
    if (!editableKind) continue
    let source: Network
    if (layer.network) source = layer.network
    else {
      try { source = editablePointNetwork(layer, true) } catch (error) { void error; continue }
    }
    const layerRequested = vertexIdsForNode(requested, layerId)
    const deleting = [...new Set(layerRequested.filter(id => source.vertices.some(vertex => vertex.id === id)))]
    if (!deleting.length) continue
    const chain = directedChain(source)
    const loop = chain ? undefined : directedLoop(source)
    if (!chain && !loop) { unhandledTargets = true; continue }
    const orderedEdges = chain ? chain.edges : loop ? loop.edges : []
    const plan = planSketchLayerDeletion(live, layer, source, orderedEdges, !!loop, deleting)
    if (plan) plans.push({ layerId, plan, single: deleting.length === 1 })
    else unhandledTargets = true
  }
  if (!plans.length || unhandledTargets) return false
  const removed = plans.filter(entry => 'remove' in entry.plan).map(entry => entry.layerId)
  const updated = plans.filter((entry): entry is { layerId: string; plan: Extract<SketchLayerDeletionPlan, { network: Network }>; single: boolean } =>
    !('remove' in entry.plan))
  const parents = editor.parentMap(live)
  const remainingSelection = selection.filter(id => !removed.includes(id))
  const nextEditing = remainingSelection.length > 1
    ? [...new Set(updated.flatMap(entry => entry.plan.selected.map(vertexId => vectorVertexKey(entry.layerId, vertexId))))]
    : [...new Set(updated.flatMap(entry => entry.plan.selected))]
  const pointEdit = {
    layer: remainingSelection[0] ?? selection[0] ?? '',
    before: { editingVertex, editingVertices: [...(editingVertices ?? [])] },
    after: { editingVertex: nextEditing[0] ?? null, editingVertices: [...nextEditing] },
  }
  const result = editor.change('删除矢量节点', draft => {
    for (const entry of updated) {
      const target = draft.nodes[entry.layerId]
      if (!target) continue
      if (target.kind !== 'vector' || target.vectorGeometry) {
        Object.assign(target, pointNetworkPatch(target, entry.plan.network))
        if (target.kind === 'vector') {
          clearReplacedVectorBindings(target, { primitive: true })
          if (target.strokeWeights !== undefined) delete target.strokeWeights
          for (const stroke of target.strokes) {
            if (stroke.sideWeights !== undefined) delete stroke.sideWeights
            if (stroke.strokeSide !== undefined) delete stroke.strokeSide
          }
        }
      } else target.network = entry.plan.network
      if (entry.plan.openedPath) setSketchNodeBinding(draft, target, 'sketchOpenPath', 'true')
      if (entry.plan.nextRadii !== undefined) {
        setSketchNodeBinding(draft, target, 'sketchPointCornerRadii', JSON.stringify(entry.plan.nextRadii))
      }
    }
    const pageId = editor.state.page
    const affectedParents = new Set<string>()
    const removedIds = new Set<string>()
    const deleteSubtree = (id: string) => {
      if (removedIds.has(id)) return
      removedIds.add(id)
      const target = draft.nodes[id]
      if (target) {
        for (const childId of target.children) deleteSubtree(childId)
        delete draft.nodes[id]
      }
    }
    for (const layerId of removed) {
      const parentId = parents.get(layerId)
      const siblings = parentId && draft.nodes[parentId]
        ? draft.nodes[parentId].children
        : draft.pages.find(page => page.id === (parentId ?? pageId))?.children
      if (siblings && siblings.includes(layerId)) {
        const index = siblings.indexOf(layerId)
        siblings.splice(index, 1)
      }
      if (parentId) affectedParents.add(parentId)
      deleteSubtree(layerId)
    }
    if (removedIds.size) {
      cleanupDeletedPathNodes(live, draft, parents, removedIds)
    }
    if (affectedParents.size) pruneEmptyGroups(draft, parents, affectedParents)
  }, remainingSelection, removed.length ? undefined : (remainingSelection.length ? remainingSelection : selection), 'user', undefined, undefined, false, undefined, pointEdit)
  if (result.status !== 'committed') return false
  if (!remainingSelection.length) {
    editor.set({ tool: 'select', editingVertex: null, editingVertices: [], editingHandle: null })
  }
  return true
}

/** Commit an interactive edge insertion and keep Sketch point corner radii aligned. */
export function commitSketchEdgeInsert(
  editor: Editor,
  layerId: string,
  network: Network,
  vertexId: string,
  label = '插入矢量节点',
): boolean {
  if (editor.readOnly) return false
  const { doc, page } = editor.state
  const layer = doc.nodes[layerId]
  const parents = editor.parentMap(doc)
  if (!layer || layer.instanceOrigin || isSketchHotspot(doc, layer) ||
      isProtectedPathTarget(doc, page, layerId, parents) ||
      isEffectivelyLocked(doc, layerId, parents)) return false
  let source: Network
  try { source = editablePointNetwork(layer, true) } catch (error) { void error; return false }
  const radii = readPointCornerRadiiForNode(editor.state.doc, layer)
  let nextRadii: number[] | undefined
  if (radii !== undefined) {
    const byId = new Map(source.vertices.map((vertex, index) => [vertex.id, radii[index] ?? 0]))
    nextRadii = network.vertices.map(vertex => vertex.id === vertexId ? 0 : byId.get(vertex.id) ?? 0)
  }
  return editor.updatePointNetwork(
    layerId,
    network,
    [formatVectorVertexSelectionKey(editor.state.selection, layerId, vertexId)],
    label,
    nextRadii !== undefined
      ? (draft, target) => setSketchNodeBinding(draft, target, 'sketchPointCornerRadii', JSON.stringify(nextRadii))
      : undefined)
}

/** Split the hit segment at its midpoint while retaining the authored
 * traversal order, point corner radii, and the selected fill regions. */
export function insertSketchSegmentMidpoint(editor: Editor, layer: DesignNode, edgeId: string): boolean {
  const parents = editor.parentMap(editor.state.doc)
  if (editor.readOnly || !SCISSORS_KINDS.has(layer.kind) || layer.children.length || layer.instance || layer.instanceOrigin ||
      layer.component || layer.componentSet || layer.booleanOperation || layer.vectorBrush ||
      layer.dynamicStroke || isSketchHotspot(editor.state.doc, layer) || editor.state.busy || editor.interactionActive ||
      isProtectedPathTarget(editor.state.doc, editor.state.page, layer.id, parents) ||
      isEffectivelyLocked(editor.state.doc, layer.id, parents) ||
      !commitPendingEdits(editor) || editor.state.doc.nodes[layer.id] !== layer) return false
  let source: Network
  try { source = editablePointNetwork(layer, true) } catch { return false }
  const edgeIndex = source.edges.findIndex(edge => edge.id === edgeId)
  if (edgeIndex < 0) return false
  const existingRadii = readPointCornerRadiiForNode(editor.state.doc, layer)
  const network = structuredClone(source)
  const midpoint = splitEdge(network, edgeId)
  const vertexIndex = network.vertices.findIndex(vertex => vertex.id === midpoint)
  if (vertexIndex < 0) return false
  let nextRadii: number[] | undefined
  if (existingRadii !== undefined) {
    nextRadii = [...existingRadii]
    while (nextRadii.length < source.vertices.length) nextRadii.push(0)
    nextRadii.splice(vertexIndex, 0, 0)
  }
  return editor.updatePointNetwork(
    layer.id,
    network,
    [formatVectorVertexSelectionKey(editor.state.selection, layer.id, midpoint)],
    '插入路径中点',
    nextRadii !== undefined
      ? (draft, target) => setSketchNodeBinding(draft, target, 'sketchPointCornerRadii', JSON.stringify(nextRadii))
      : undefined)
}

function identityColorControls(effect: Effect) {
  const controls = effect.colorControls
  return effect.kind === 'color-controls' && controls !== undefined &&
    controls.brightness === 0 && controls.contrast === 1 && controls.saturation === 1 && controls.hue === 0 &&
    effect.radius === 0 && effect.opacity === 1 && (effect.blend ?? 'normal') === 'normal'
}

/** Sketch writes an enabled identity Color Controls effect on ordinary layers.
 * It is a serialization artifact, not authored appearance, so it must not make
 * an otherwise plain stroke ineligible for Join. Every other effect still
 * blocks, because merging would drop the non-retained layer's appearance. */
function plainPathEffects(effects: readonly Effect[]) {
  return effects.every(identityColorControls)
}

/** The authored contour a Join operand contributes: the layer's network, or
 * for a plain Line the exact segment its frame renders (#5833). */
function joinOperandNetwork(layer: DesignNode): Network | undefined {
  if (layer.network) return layer.network
  if (layer.kind !== 'line') return undefined
  try {
    const network = toNetwork(layer)
    return network.edges.length === 1 ? network : undefined
  } catch { return undefined }
}

function plainPathStroke(layer: DesignNode) {
  // A plain Line joins through its exact rendered segment, and `sizing` is
  // inert here: Join already rejects every parent with an active auto-layout,
  // and nothing outside one consumes the field (#5833).
  if ((layer.kind !== 'vector' && layer.kind !== 'line') || !layer.visible || layer.opacity !== 1 || layer.blend !== 'normal' ||
      layer.children.length || layer.fills.some(fill => fill.visible) || !plainPathEffects(layer.effects) || layer.mask || layer.maskChain || layer.clip ||
      layer.component || layer.instance || layer.instanceOrigin || layer.connector || layer.repeat || layer.spatial ||
      layer.vectorGeometry || layer.vectorBrush || layer.dynamicStroke || (layer.pathOffset ?? 0) !== 0 ||
      (layer.cornerRadius ?? 0) !== 0 || layer.radii.some(radius => radius !== 0) || layer.smoothing !== 0 ||
      Object.keys(layer.bindings ?? {}).some(key => !key.startsWith('sketch')) || Object.keys(layer.styleRefs ?? {}).length ||
      Object.keys(layer.variableModes ?? {}).length)
    return
  const [stroke] = layer.strokes
  if (layer.strokes.length !== 1 || !stroke.visible || stroke.width <= 0 || stroke.align !== 'center' ||
      stroke.dash.trim() || stroke.widthProfile?.length ||
      (stroke.startMarker && stroke.startMarker !== 'none') || (stroke.endMarker && stroke.endMarker !== 'none') ||
      stroke.paint.kind !== 'solid' || !stroke.paint.visible || stroke.paint.blend !== 'normal')
    return
  // Native Sketch paints can carry full-precision RGB in an explicit color space.
  if (!/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(stroke.paint.color)) {
    const color = parsePickerColor(stroke.paint.color)
    if (!color?.editable) return
  }
  return stroke
}

const NODE_TARGET_PROTOTYPE_ACTIONS = new Set<PrototypeAction['kind']>([
  'navigate',
  'swap-with',
  'overlay',
  'swap-overlay',
  'change-to',
  'set-visibility',
  'scroll-to',
  'media',
])

function hasPathAttachments(doc: DesignDocument, ids: readonly string[]) {
  const selected = new Set(ids)
  const hasId = (id?: unknown) => typeof id === 'string' && selected.has(id)
  const hasTarget = (actions?: readonly PrototypeAction[]): boolean => !!actions?.some(action =>
    (NODE_TARGET_PROTOTYPE_ACTIONS.has(action.kind) && hasId(action.target)) ||
    hasTarget(action.thenActions) || hasTarget(action.elseActions))
  const hasInteractionTarget = (events?: readonly Interaction[]): boolean => !!events?.some(event =>
    hasTarget(event.actions) || hasTarget(event.endActions))
  const paintReferencesSelected = (paint: unknown): boolean =>
    !!paint && typeof paint === 'object' && hasId((paint as Paint).sourceNodeId)
  const paintsReferenceSelected = (paints: unknown): boolean =>
    Array.isArray(paints) ? paints.some(paintReferencesSelected) : paintReferencesSelected(paints)
  const strokesReferenceSelected = (strokes: unknown): boolean =>
    Array.isArray(strokes) && strokes.some(stroke =>
      !!stroke && typeof stroke === 'object' && paintReferencesSelected((stroke as Stroke).paint))
  return ids.some(id => doc.designSystem?.fontSources?.[id] != null) ||
    doc.reviews?.some(review => hasId(review.nodeId)) ||
    doc.animations?.some(clip => clip.tracks.some(track =>
      hasId(track.nodeId) ||
      track.keyframes.some(kf => paintsReferenceSelected(kf.value.fills) || strokesReferenceSelected(kf.value.strokes)) ||
      track.authoredKeyframes?.some(kf => paintsReferenceSelected(kf.value.fills) || strokesReferenceSelected(kf.value.strokes)) ||
      track.properties?.fills?.some(kf => paintsReferenceSelected(kf.value)) ||
      track.properties?.strokes?.some(kf => strokesReferenceSelected(kf.value)))) ||
    hasId(doc.prototype?.startNode) ||
    doc.prototype?.flows?.some(flow => hasId(flow.startNode)) ||
    Object.entries(doc.prototype?.interactions ?? {}).some(([id, events]) =>
      hasId(id) || hasInteractionTarget(events)) ||
    Object.values(doc.designSystem?.styles ?? {}).some(style =>
      style.kind === 'paint' && (paintsReferenceSelected(style.value) || strokesReferenceSelected(style.strokes))) ||
    Object.values(doc.nodes).some(node =>
      hasId(node.connector?.from.nodeId) ||
      hasId(node.connector?.to.nodeId) ||
      hasId(node.bindings?.sketchTextPathSource) ||
      paintsReferenceSelected(node.fills) ||
      strokesReferenceSelected(node.strokes) ||
      Object.values(node.instance?.overrides ?? {}).some(fields =>
        !!fields && typeof fields === 'object' && (
          paintsReferenceSelected(fields.fills) ||
          strokesReferenceSelected(fields.strokes) ||
          (Array.isArray(fields.prototypeInteractions) && hasInteractionTarget(fields.prototypeInteractions as Interaction[]))
        )))
}

function closePoint(a: Point, b: Point, epsilon = 1e-6) {
  return Math.hypot(a.x - b.x, a.y - b.y) <= epsilon
}

/** One mergeable open path operand: its scaled authored network and directed
 * chain, plus the fixed transform that maps it into the retained layer's
 * local coordinates. */
type JoinOperand = {
  layer: DesignNode
  network: Network
  chain: { start: Vertex; end: Vertex; edges: Edge[] }
  shift: (point: Point) => Point
}

type JoinMatch = { fromId: string; toId: string; coincident: boolean }

/** Running merged contour in the retained layer's local coordinates. */
type JoinChain = {
  vertices: Map<string, { id: string; x: number; y: number }>
  edges: Edge[]
  vertexIds: Set<string>
  edgeIds: Set<string>
  curveModes: NonNullable<Network['curveModes']>
  startId: string
  endId: string
  closed: boolean
}

function planJoin(editor: Editor) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || editor.state.selection.length < 2)
    return
  const ids = editor.topSelection()
  if (ids.length < 2 || ids.length !== editor.state.selection.length ||
      new Set(ids).size !== ids.length) return
  const { doc, page } = editor.state, parents = editor.parentMap()
  if (isProtectedPage(doc, page)) return
  const parentId = parents.get(ids[0])
  if (!parentId || ids.some(id => parents.get(id) !== parentId)) return
  const parent = doc.nodes[parentId]
  if (parent?.layout && parent.layout.mode !== 'none') return
  let owner: string | undefined = parentId
  while (owner && doc.nodes[owner]) {
    const layer = doc.nodes[owner]
    if (!layer.visible || layer.component || layer.componentSet || layer.instance || layer.instanceOrigin ||
        layer.repeat || layer.spatial || layer.booleanOperation)
      return
    owner = parents.get(owner)
  }
  if (owner !== page) return
  const siblings = parent?.children ?? doc.pages.find(item => item.id === page)?.children
  if (!siblings) return
  // Fold bottom-to-top in sibling order; the retained layer is the bottom-most.
  const order = ids.map(id => siblings.indexOf(id)).sort((a, b) => a - b)
  if (order.some(index => index < 0) || new Set(order).size !== order.length) return
  const layers: DesignNode[] = []
  for (const index of order) {
    const layer = doc.nodes[siblings[index]]
    if (!layer || !plainPathStroke(layer)) return
    layers.push(layer)
  }
  const retained = layers[0]
  if (layers.slice(1).some(layer => layer.exportSettings?.length)) return
  const det = retained.transform[0] * retained.transform[3] - retained.transform[1] * retained.transform[2]
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) return
  const scaleNetwork = (network: Network, sx: number, sy: number): Network => sx === 1 && sy === 1 ? network : {
    ...network,
    vertices: network.vertices.map(v => ({ ...v, x: v.x * sx, y: v.y * sy })),
    edges: network.edges.map(e => ({
      ...e,
      ...(e.c1 ? { c1: { x: e.c1.x * sx, y: e.c1.y * sy } } : {}),
      ...(e.c2 ? { c2: { x: e.c2.x * sx, y: e.c2.y * sy } } : {}),
    })),
  }
  const operands: JoinOperand[] = []
  for (const layer of layers) {
    const source = joinOperandNetwork(layer)
    if (!source) return
    const normalized = layer.bindings?.sketchNormalizedCoordinates === 'true'
    const network = scaleNetwork(source, normalized ? layer.width : 1, normalized ? layer.height : 1)
    const chain = directedChain(network)
    if (!chain) return
    const toBottom = multiply(inverse(retained.transform), layer.transform)
    if (!toBottom.every(Number.isFinite)) return
    operands.push({ layer, network, chain, shift: (point: Point) => apply(toBottom, point) })
  }
  const state: JoinChain = {
    vertices: new Map(operands[0].network.vertices.map(vertex => [vertex.id, vertex])),
    edges: [...operands[0].chain.edges],
    vertexIds: new Set(operands[0].network.vertices.map(vertex => vertex.id)),
    edgeIds: new Set(operands[0].chain.edges.map(edge => edge.id)),
    curveModes: { ...operands[0].network.curveModes },
    startId: operands[0].chain.start.id,
    endId: operands[0].chain.end.id,
    closed: false,
  }
  const folded: { operand: JoinOperand; remapped: Map<string, string> }[] = []
  if (hasPathAttachments(doc, ids)) return
  for (const operand of operands.slice(1)) {
    const { layer, network, chain, shift } = operand
    const lowerStart = state.vertices.get(state.startId), lowerEnd = state.vertices.get(state.endId)
    if (!lowerStart || !lowerEnd) return
    // Coincident endpoints win over a bridged nearest pair, and the first
    // compatible candidate in sibling order owns the shared end: two open
    // paths into one endpoint cannot become one simple path, so Join stays
    // unavailable instead of guessing (#5833). Every candidate is matched
    // through its own fixed shift into the retained layer's coordinates.
    const matchesFor = (candidate: JoinOperand) =>
      [candidate.chain.start, candidate.chain.end].flatMap(to => {
        const shifted = candidate.shift(to)
        const matches: { fromId: string; toId: string }[] = []
        if (closePoint(lowerStart, shifted, 1e-4)) matches.push({ fromId: state.startId, toId: to.id })
        if (closePoint(lowerEnd, shifted, 1e-4)) matches.push({ fromId: state.endId, toId: to.id })
        return matches
      })
    const eager = operands.slice(folded.length + 1).map(candidate => ({ candidate, matches: matchesFor(candidate) }))
      .filter(entry => entry.matches.length > 0)
    if (eager.length >= 2 && eager[0].matches.some(match =>
        eager[1].matches.some(other => other.fromId === match.fromId))) return
    let closedMatch: { atEndId: string; atStartId: string } | undefined
    let match: JoinMatch | undefined
    const coincidentMatches = matchesFor(operand)
    if (coincidentMatches.length === 2) {
      const [m0, m1] = coincidentMatches
      if (m0.fromId === m1.fromId || m0.toId === m1.toId) return
      const atEndId = m0.fromId === state.endId ? m0.toId : m1.toId
      const atStartId = m0.fromId === state.startId ? m0.toId : m1.toId
      closedMatch = { atEndId, atStartId }
      match = { fromId: state.endId, toId: atEndId, coincident: true }
    } else if (coincidentMatches.length > 2) {
      return
    } else {
      match = coincidentMatches[0] &&
        { fromId: coincidentMatches[0].fromId, toId: coincidentMatches[0].toId, coincident: true }
    }
    if (!match) {
      let bestDistance = Infinity
      for (const from of [lowerStart, lowerEnd]) {
        const worldFrom = apply(retained.transform, from)
        for (const to of [chain.start, chain.end]) {
          const worldTo = apply(layer.transform, to)
          const dist = Math.hypot(worldFrom.x - worldTo.x, worldFrom.y - worldTo.y)
          if (dist < bestDistance) {
            bestDistance = dist
            match = { fromId: from.id, toId: to.id, coincident: false }
          }
        }
      }
    }
    if (!match) return
    // Imported kernel JSON writes absent cubic handles as null, not undefined.
    const handles = chain.edges.flatMap(edge => [edge.c1, edge.c2].filter((point): point is Point => point != null))
    const points = [...network.vertices, ...handles]
    // Compare both control handles and anchors in the common parent space.
    if (points.some(point => !closePoint(apply(retained.transform, shift(point)), apply(layer.transform, point), 1e-4)))
      return
    if (state.vertices.size + network.vertices.length > 10000) return
    const remapped = new Map<string, string>()
    if (closedMatch) {
      remapped.set(closedMatch.atEndId, state.endId)
      remapped.set(closedMatch.atStartId, state.startId)
    } else if (match.coincident) {
      remapped.set(match.toId, match.fromId)
    }
    for (const vertex of network.vertices) {
      if (remapped.has(vertex.id)) continue
      const id = unusedId(vertex.id, state.vertexIds)
      remapped.set(vertex.id, id)
      state.vertices.set(id, { id, ...shift(vertex) })
      const mode = network.curveModes?.[vertex.id]
      if (mode) state.curveModes[id] = mode
    }
    const append = closedMatch ? true : match.fromId === state.endId
    const reverse = append ? match.toId === chain.end.id : match.toId === chain.start.id
    const mapped: Edge[] = []
    for (const edge of reverse ? reverseEdges(chain.edges) : chain.edges) {
      const from = remapped.get(edge.from), to = remapped.get(edge.to)
      if (!from || !to) return
      mapped.push({
        id: unusedId(edge.id, state.edgeIds), from, to,
        ...(edge.c1 ? { c1: shift(edge.c1) } : {}), ...(edge.c2 ? { c2: shift(edge.c2) } : {}),
      })
    }
    const matchedId = remapped.get(match.toId)
    if (!matchedId) return
    const bridge = closedMatch || match.coincident ? [] : [{
      id: unusedId(uid(), state.edgeIds),
      from: append ? state.endId : matchedId,
      to: append ? matchedId : state.startId,
    }]
    state.edges = append ? [...state.edges, ...bridge, ...mapped] : [...mapped, ...bridge, ...state.edges]
    if (closedMatch) {
      state.closed = true
    } else if (append) {
      const other = match.toId === chain.end.id ? chain.start.id : chain.end.id
      const nextEnd = remapped.get(other)
      if (!nextEnd) return
      state.endId = nextEnd
    } else {
      const other = match.toId === chain.start.id ? chain.end.id : chain.start.id
      const nextStart = remapped.get(other)
      if (!nextStart) return
      state.startId = nextStart
    }
    if (state.closed && operand !== operands.at(-1)) return
    folded.push({ operand, remapped })
  }
  // Build vertices strictly along the directed edge chain so subsequent
  // Close Path / Scissors / Midpoint operations see an ordered contour.
  const orderedVertices: { id: string; x: number; y: number }[] = []
  for (const edge of state.edges) {
    const vertex = state.vertices.get(edge.from)
    if (!vertex) return
    orderedVertices.push(vertex)
  }
  if (!state.closed) {
    const tail = state.vertices.get(state.edges[state.edges.length - 1].to)
    if (!tail) return
    orderedVertices.push(tail)
  }
  return {
    parentId, page, retained,
    dropped: operands.slice(1).map(operand => operand.layer.id),
    orderedVertices, edges: state.edges, curveModes: state.curveModes, closed: state.closed,
    operands: [{ operand: operands[0], remapped: new Map<string, string>() }, ...folded],
  }
}

export function canJoinSelectionPaths(editor: Editor): boolean {
  return !!planJoin(editor)
}

function unusedId(id: string, used: Set<string>) {
  while (used.has(id)) id = uid()
  used.add(id)
  return id
}

export function joinSelectionPaths(editor: Editor): boolean {
  const plan = planJoin(editor)
  if (!plan) return false
  const { retained, dropped, orderedVertices, edges, curveModes, closed, parentId, page } = plan
  const network: Network = {
    vertices: orderedVertices.map(vertex => ({ ...vertex })),
    edges: edges.map(edge => ({ ...edge, ...(edge.c1 ? { c1: { ...edge.c1 } } : {}), ...(edge.c2 ? { c2: { ...edge.c2 } } : {}) })),
    fillRule: retained.network?.fillRule ?? 'evenodd',
    ...(Object.keys(curveModes).length ? { curveModes: { ...curveModes } } : {}),
  }
  // Remap point corner radii if any operand carried them.
  const radiusById = new Map<string, number>()
  let carriedRadii = false
  for (const { operand, remapped } of plan.operands) {
    const radii = readPointCornerRadii(editor.state.doc, operand.layer)
    if (!radii) continue
    carriedRadii = true
    operand.network.vertices.forEach((vertex, index) => {
      const targetId = remapped.get(vertex.id) ?? vertex.id
      if (!radiusById.has(targetId)) radiusById.set(targetId, radii[index] ?? 0)
    })
  }
  const joinedRadii = carriedRadii
    ? orderedVertices.map(vertex => radiusById.get(vertex.id) ?? 0)
    : undefined
  // The authored frame must include both sides of the new path. Measure the
  // actual curve in the retained layer's basis and keep its world pose.
  const bindings = { ...retained.bindings }
  delete bindings.sketchNormalizedCoordinates
  if (closed) delete bindings.sketchOpenPath
  const box = kernelBounds({ ...retained, network, bindings })
  if (!box) return false
  const local = (point: Point) => ({ x: point.x - box.x, y: point.y - box.y })
  const fitted: Network = {
    ...network,
    vertices: network.vertices.map(vertex => ({ ...vertex, ...local(vertex) })),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: local(edge.c1) } : {}),
      ...(edge.c2 ? { c2: local(edge.c2) } : {}),
    })),
  }
  const beforeDoc = editor.state.doc
  const beforeParents = editor.parentMap(beforeDoc)
  const result = editor.change('连接路径', doc => {
    const siblings = doc.nodes[parentId]?.children ?? doc.pages.find(item => item.id === page)!.children
    const kept = doc.nodes[retained.id]
    if (kept.kind !== 'vector') {
      // A joined plain Line is a full path now, not a straight primitive.
      kept.kind = 'vector'
      kept.radii = [0, 0, 0, 0]
      kept.smoothing = 0
      delete kept.arc
      delete kept.cornerRadius
      delete kept.cornerStyle
      delete kept.cornerStyles
      delete kept.autoCorners
    }
    kept.network = fitted
    kept.width = Math.max(0.01, box.width)
    kept.height = Math.max(0.01, box.height)
    kept.transform = multiply(retained.transform, translate(box.x, box.y))
    if (Object.keys(bindings).length) kept.bindings = bindings
    else delete kept.bindings
    if (closed) {
      deleteSketchNodeBinding(doc, kept, 'sketchOpenPath')
      if (profileTopology(kept).closed) {
        for (const stroke of kept.strokes) {
          if (stroke.widthProfile?.length) syncProfileSeamAt(stroke.widthProfile, 0)
        }
      }
    }
    if (joinedRadii !== undefined) setSketchNodeBinding(doc, kept, 'sketchPointCornerRadii', JSON.stringify(joinedRadii))
    const droppedIds = new Set<string>()
    for (const id of dropped) {
      droppedIds.add(id)
      const at = siblings.indexOf(id)
      if (at >= 0) siblings.splice(at, 1)
      delete doc.nodes[id]
    }
    cleanupDeletedPathNodes(beforeDoc, doc, beforeParents, droppedIds)
  }, [retained.id])
  return result.status === 'committed'
}
