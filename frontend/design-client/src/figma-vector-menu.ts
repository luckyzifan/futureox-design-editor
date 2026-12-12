import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { edgePoints, multiply, segmentDistance, strokeWalks, translate, vertexIndex } from './geometry'
import { changeCurveModes, deleteAndHealVertex } from './pen-geometry'
import { lockedSelectionIds } from './canvas-menu-model'
import { splitVectorPaths } from './vector-split-paths'
import { kernelPrepareVectorOffset } from './kernel/picking'
import { editableNetwork } from './editable-network'
import { uid, type DesignDocument, type DesignNode, type Edge, type Network, type Point } from './model'

/** Commands in Figma's Vector menu that operate on the selected path. The
 * application menu sends these by name; the canvas keeps one undoable edit. */
export type FigmaVectorOperationKind = 'simplify' | 'offset'
export type FigmaOffsetJoin = 'round' | 'square'

export type FigmaVectorOperationTarget = {
  document: DesignDocument
  revision: number
  session: number
  page: string
  selection: readonly string[]
  id: string
  kind: FigmaVectorOperationKind
  defaultValue: number
  offsetJoins: boolean
}

const MAX_SELECTED_VERTICES = 512

function vectorNode(editor: Editor): DesignNode | undefined {
  if (interfacePreference.getSnapshot().uiMode !== 'figma') return
  const { doc, busy } = editor.state
  if (busy || editor.interactionActive || lockedSelectionIds(editor).length) return
  const ids = editor.topSelection()
  if (ids.length !== 1) return
  const node = doc.nodes[ids[0]]
  return node && node.kind === 'vector' ? node : undefined
}

function selectedVertices(editor: Editor): string[] {
  const state = editor.state
  const ids = state.editingVertices?.length ? state.editingVertices : state.editingVertex ? [state.editingVertex] : []
  return [...new Set(ids)].filter(Boolean).slice(0, MAX_SELECTED_VERTICES)
}

function degree(network: Network) {
  const map = new Map<string, number>()
  for (const edge of network.edges) {
    map.set(edge.from, (map.get(edge.from) ?? 0) + 1)
    map.set(edge.to, (map.get(edge.to) ?? 0) + 1)
  }
  return map
}

/** Join the two selected ends in one vector layer with a straight segment. */
export function joinFigmaVectorEndpoints(editor: Editor): boolean {
  if (editor.state.tool !== 'vector') return false
  const node = vectorNode(editor)
  if (!node?.network || node.vectorGeometry) return false
  const selection = selectedVertices(editor)
  if (selection.length !== 2) return false
  const [first, second] = selection
  const network = node.network
  const degrees = degree(network)
  if (degrees.get(first) !== 1 || degrees.get(second) !== 1) return false
  const incident = (id: string) => network.edges.find(edge => edge.from === id || edge.to === id)
  const startEdge = incident(first), endEdge = incident(second)
  if (!startEdge || !endEdge || startEdge === endEdge) return false
  const a = network.vertices.find(vertex => vertex.id === first)
  const b = network.vertices.find(vertex => vertex.id === second)
  if (!a || !b || (a.x === b.x && a.y === b.y)) return false

  // Close a directed contour from its last point back to its first point.
  const [from, to] = startEdge.from === first && endEdge.to === second ? [second, first] : [first, second]
  const joined = { ...network, edges: [...network.edges, { id: uid(), from, to }] }
  return editor.updatePointNetwork(node.id, joined, selection, '连接所选路径')
}

function smoothTargets(editor: Editor, node: DesignNode): string[] {
  const network = node.network
  if (!network) return []
  const chosen = selectedVertices(editor).filter(id => network.vertices.some(vertex => vertex.id === id))
  if (chosen.length) return chosen
  const degrees = degree(network)
  return network.vertices.filter(vertex => degrees.get(vertex.id) === 2).map(vertex => vertex.id)
}

/** Join straight endpoints with a straight edge. Authored curves keep their
 * tangents at the connection. */
function joinEndpoints(network: Network, first: string, second: string): boolean {
  const degrees = degree(network)
  if (first === second || (degrees.get(first) ?? 0) !== 1 || (degrees.get(second) ?? 0) !== 1) return false
  if (network.edges.some(edge => (edge.from === first && edge.to === second) || (edge.from === second && edge.to === first))) return false
  const vertex = (id: string) => network.vertices.find(item => item.id === id)!
  const incident = (id: string) => network.edges.find(edge => edge.from === id || edge.to === id)
  const a = vertex(first), b = vertex(second)
  const edgeA = incident(first)!, edgeB = incident(second)!
  if (edgeA.id === edgeB.id) return false
  const controlA = edgeA.from === first ? 'c1' : 'c2', controlB = edgeB.from === second ? 'c1' : 'c2'
  const neighborA = vertex(edgeA.from === first ? edgeA.to : edgeA.from)
  const neighborB = vertex(edgeB.from === second ? edgeB.to : edgeB.from)
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  if (length <= 1e-9) return false
  if (!edgeA.c1 && !edgeA.c2 && !edgeB.c1 && !edgeB.c2) {
    network.edges.push({ id: uid(), from: a.id, to: b.id })
    return true
  }
  const handle = (anchor: Point, neighbor: Point, existing: Point | undefined) => {
    const direction = existing
      ? { x: anchor.x - existing.x, y: anchor.y - existing.y }
      : { x: anchor.x - neighbor.x, y: anchor.y - neighbor.y }
    const magnitude = Math.hypot(direction.x, direction.y) || 1
    return { x: anchor.x + direction.x / magnitude * length / 3, y: anchor.y + direction.y / magnitude * length / 3 }
  }
  const c1 = handle(a, neighborA, edgeA[controlA])
  const c2 = handle(b, neighborB, edgeB[controlB])
  // Mirror the existing handles across their anchors so the join is smooth on
  // both sides instead of creating a cusp at the newly connected endpoints.
  edgeA[controlA] = { x: 2 * a.x - c1.x, y: 2 * a.y - c1.y }
  edgeB[controlB] = { x: 2 * b.x - c2.x, y: 2 * b.y - c2.y }
  network.edges.push({ id: uid(), from: a.id, to: b.id, c1, c2 })
  network.curveModes = { ...(network.curveModes ?? {}), [a.id]: 'mirrored', [b.id]: 'mirrored' }
  return true
}

/** Join selected endpoints or smooth interior anchors. With no selected anchor,
 * smooth the interior joins of the open path. */
export function canSmoothJoinSelection(editor: Editor): boolean {
  const node = vectorNode(editor)
  if (!node?.network) return false
  const chosen = selectedVertices(editor)
  if (chosen.length === 2) return true
  return smoothTargets(editor, node).some(id => (degree(node.network!).get(id) ?? 0) >= 2)
}

export function smoothJoinSelection(editor: Editor): boolean {
  const node = vectorNode(editor)
  if (!node?.network) return false
  const chosen = selectedVertices(editor)
  const network = structuredClone(node.network)
  if (chosen.length === 2) {
    if (!joinEndpoints(network, chosen[0], chosen[1])) return false
    return editor.updatePointNetwork(node.id, network, [], '平滑连接')
  }
  const targets = smoothTargets(editor, node)
  if (!targets.length || !changeCurveModes(network, targets, 'mirrored')) return false
  if (editor.state.tool === 'vector') return editor.updatePointNetwork(node.id, network, chosen, '平滑连接')
  const before = editor.state.doc
  editor.update([node.id], draft => { draft.network = network }, '平滑连接')
  return editor.state.doc !== before
}

export function canDeleteAndHealSelection(editor: Editor): boolean {
  if (editor.state.tool !== 'vector') return false
  const node = vectorNode(editor)
  if (!node?.network) return false
  return selectedVertices(editor).some(id => node.network!.vertices.some(vertex => vertex.id === id))
}

export function deleteAndHealSelection(editor: Editor): boolean {
  if (editor.state.tool !== 'vector') return false
  const node = vectorNode(editor)
  if (!node?.network) return false
  const ids = selectedVertices(editor).filter(id => node.network!.vertices.some(vertex => vertex.id === id))
  if (!ids.length) return false
  // pen-geometry works on a plain graph; an Immer draft Proxy cannot be
  // structured-cloned. Compute the healed graph first, then assign it once.
  let network = structuredClone(node.network)
  const removed = new Set(ids), reselect = new Set<string>()
  for (const id of ids) {
    if (!network.vertices.some(vertex => vertex.id === id)) continue
    const next = network.edges.find(edge => edge.from === id && !removed.has(edge.to))?.to
      ?? network.edges.find(edge => edge.to === id && !removed.has(edge.from))?.from
    if (next) reselect.add(next)
    network = deleteAndHealVertex(network, id)
  }
  return editor.updatePointNetwork(node.id, network, [...reselect], '删除并修复')
}

function networkBounds(network: Network) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const include = (point: Point) => {
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y)
  }
  network.vertices.forEach(include)
  network.edges.forEach(edge => { if (edge.c1) include(edge.c1); if (edge.c2) include(edge.c2) })
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return { x: 0, y: 0, width: 1, height: 1 }
  return { x: minX, y: minY, width: Math.max(0.01, maxX - minX), height: Math.max(0.01, maxY - minY) }
}

function shiftNetwork(path: Network, dx: number, dy: number): Network {
  return {
    ...path,
    vertices: path.vertices.map(vertex => ({ ...vertex, x: vertex.x - dx, y: vertex.y - dy })),
    edges: path.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: { x: edge.c1.x - dx, y: edge.c1.y - dy } } : {}),
      ...(edge.c2 ? { c2: { x: edge.c2.x - dx, y: edge.c2.y - dy } } : {}),
    })),
  }
}

export function canSplitVector(editor: Editor): boolean {
  return splitVectorPaths(vectorNode(editor)) !== null
}

export function splitVectorSelection(editor: Editor): boolean {
  const node = vectorNode(editor)
  const paths = splitVectorPaths(node)
  return !!node && !!paths && replaceVectorPaths(editor, node, paths, '拆分矢量')
}

export function replaceVectorPaths(editor: Editor, node: DesignNode, paths: Network[], label: string, keepPointEdit = false): boolean {
  const { doc, page, editingVertex, editingVertices } = editor.state
  const parents = editor.parentMap(doc)
  const parentId = parents.get(node.id)
  const { network: _network, ...properties } = node
  const pieces = paths.map((path, index) => {
    const bounds = networkBounds(path)
    const clone: DesignNode = structuredClone(properties)
    if (index) {
      clone.id = uid()
      if (clone.componentKey) clone.componentKey = uid()
    }
    clone.network = shiftNetwork(path, bounds.x, bounds.y)
    clone.width = bounds.width
    clone.height = bounds.height
    clone.transform = multiply(node.transform, translate(bounds.x, bounds.y))
    return clone
  })
  const ids = pieces.map(piece => piece.id)
  const pointEdit = keepPointEdit ? {
    layer: node.id, splitLayers: ids,
    before: { editingVertex, editingVertices: [...(editingVertices ?? [])] },
    after: { editingVertex: null, editingVertices: [] },
  } : undefined
  const result = editor.change(label, draft => {
    const list = (parentId ? draft.nodes[parentId]?.children : undefined) ??
      draft.pages.find(item => item.id === page)?.children
    const at = list?.indexOf(node.id) ?? -1
    if (!list || at < 0) throw new Error('矢量图层已不存在')
    for (const piece of pieces) draft.nodes[piece.id] = piece
    list.splice(at, 1, ...ids)
  }, ids, undefined, 'user', 'other', undefined, false, undefined, pointEdit)
  if (result.status !== 'committed') return false
  if (pointEdit) return true
  const receipt = editor.committedEditReceipt(result)
  if (receipt?.document === editor.state.doc && receipt.revision === editor.state.version &&
      receipt.session === editor.sessionGeneration && editor.state.selection.length === ids.length &&
      ids.every((id, index) => editor.state.selection[index] === id))
    editor.set({ tool: 'select', editingVertex: null, editingVertices: [] })
  return true
}

const containers = new Set(['frame', 'section', 'group', 'slice', 'text'])

/** Lock the geometry owner for the preview and its one authored edit. */
export function figmaVectorOperationTarget(editor: Editor, kind: FigmaVectorOperationKind): FigmaVectorOperationTarget | null {
  if (interfacePreference.getSnapshot().uiMode !== 'figma') return null
  const { doc, page, busy, selection } = editor.state
  if (busy || editor.interactionActive || !selection.length || selection.length > MAX_SELECTED_VERTICES) return null
  if (lockedSelectionIds(editor).length) return null
  const ids = editor.topSelection()
  if (ids.length !== 1) return null
  const node = doc.nodes[ids[0]]
  if (!node || node.instanceOrigin || node.instance || node.component || node.componentSet || node.locked) return null
  if (kind === 'simplify') {
    if (node.kind === 'text' || node.kind === 'slice' || containers.has(node.kind)) return null
  } else {
    if (containers.has(node.kind) || node.connector || node.board || node.textPath) return null
  }
  return {
    document: doc, revision: editor.state.version, session: editor.sessionGeneration, page,
    selection: [...selection], id: node.id, kind,
    defaultValue: kind === 'simplify' ? 3 : 5,
    offsetJoins: !node.children.length && !node.booleanOperation && !node.vectorBrush &&
      !node.dynamicStroke && !node.repeat && !node.strokeWeights && !node.strokes.some(stroke => stroke.sideWeights),
  }
}

export function figmaVectorOperationIsCurrent(editor: Editor, target: FigmaVectorOperationTarget) {
  const state = editor.state
  return interfacePreference.getSnapshot().uiMode === 'figma' && !state.busy && !editor.interactionActive &&
    state.doc === target.document && state.version === target.revision &&
    editor.sessionGeneration === target.session && state.page === target.page &&
    state.selection.length === target.selection.length &&
    state.selection.every((id, index) => id === target.selection[index]) &&
    !!state.doc.nodes[target.id]
}

export function validFigmaVectorValue(target: FigmaVectorOperationTarget, raw: number) {
  return Number.isFinite(raw) && (target.kind === 'simplify' ? raw >= 0 && raw <= 100 : Math.abs(raw) <= 10000)
}

type SimplifiedSample = { x: number; y: number; id?: string }

/** Ramer–Douglas–Peucker over flattened samples. Curve samples participate, so
 * pencil and pen cubics simplify to a shorter approximation instead of being
 * ignored wholesale. Endpoints are always kept. */
function simplifySamples(samples: readonly SimplifiedSample[], tolerance: number): SimplifiedSample[] {
  if (samples.length <= 2) return [...samples]
  const keep = new Uint8Array(samples.length)
  keep[0] = 1; keep[samples.length - 1] = 1
  const stack: [number, number][] = [[0, samples.length - 1]]
  while (stack.length) {
    const [start, end] = stack.pop()!
    if (end <= start + 1) continue
    let best = -1, furthest = tolerance
    for (let index = start + 1; index < end; index++) {
      const distance = segmentDistance(samples[index], samples[start], samples[end])
      if (distance > furthest) { furthest = distance; best = index }
    }
    if (best >= 0) {
      keep[best] = 1
      stack.push([start, best], [best, end])
    }
  }
  return samples.filter((_, index) => keep[index] === 1)
}

function simplifyCurvedWalks(network: Network, tolerance: number): boolean {
  if ([...degree(network).values()].some(value => value > 2)) return false
  const points = vertexIndex(network)
  const edges = new Map(network.edges.map(edge => [edge.id, edge]))
  const removedVertices = new Set<string>()
  const addedVertices: Network['vertices'] = []
  const sampleTolerance = Math.min(0.25, tolerance / 2)
  const maxSamples = 4096
  let totalSamples = 0
  let changed = false
  for (const walk of strokeWalks(network)) {
    if (!walk.edges.some(({ edge }) => edge.c1 || edge.c2)) continue
    const samples: SimplifiedSample[] = []
    for (const { edge, reverse } of walk.edges) {
      const edgeSamples = edgePoints(network, edge, reverse, sampleTolerance, points)
      if (edgeSamples.length < 2) return false
      totalSamples += edgeSamples.length
      if (totalSamples > maxSamples) return false
      for (let at = samples.length ? 1 : 0; at < edgeSamples.length; at++) {
        const id = at === 0 ? (reverse ? edge.to : edge.from)
          : at === edgeSamples.length - 1 ? (reverse ? edge.from : edge.to) : undefined
        samples.push({ ...edgeSamples[at], id })
      }
    }
    const simplified = simplifySamples(samples, tolerance - sampleTolerance)
    const vertices = walk.closed ? simplified.slice(0, -1) : simplified
    const count = walk.closed ? vertices.length : vertices.length - 1
    if (vertices.length < (walk.closed ? 3 : 2) || count > walk.edges.length) continue
    for (const { edge } of walk.edges) {
      edges.delete(edge.id)
      removedVertices.add(edge.from)
      removedVertices.add(edge.to)
    }
    const ids = vertices.map(point => {
      if (point.id) {
        removedVertices.delete(point.id)
        return point.id
      }
      const id = uid()
      addedVertices.push({ id, x: point.x, y: point.y })
      return id
    })
    for (let index = 0; index < count; index++) {
      const id = walk.edges[index].edge.id
      edges.set(id, { id, from: ids[index], to: ids[(index + 1) % ids.length] })
    }
    changed = true
  }
  if (!changed) return false
  network.vertices = [...network.vertices.filter(vertex => !removedVertices.has(vertex.id)), ...addedVertices]
  network.edges = [...edges.values()]
  for (const id of removedVertices) delete network.curveModes?.[id]
  if (network.curveModes && !Object.keys(network.curveModes).length) delete network.curveModes
  return true
}

function simplifyNetwork(network: Network, tolerance: number): boolean {
  if (network.filledFaces?.length) return false
  const limit = Math.max(0, Math.min(100, tolerance))
  if (limit <= 0) return false
  if (network.edges.some(edge => edge.c1 || edge.c2)) return simplifyCurvedWalks(network, limit)
  const points = new Map(network.vertices.map((vertex, order) => [vertex.id, { vertex, order }]))
  const edges = new Map<string, Edge>()
  const adjacency = new Map<string, Edge[]>()
  const add = (edge: Edge) => {
    edges.set(edge.id, edge)
    for (const id of [edge.from, edge.to]) {
      const incident = adjacency.get(id)
      if (incident) incident.push(edge)
      else adjacency.set(id, [edge])
    }
  }
  for (const edge of network.edges) add(edge)
  let at = 0, removed = 0
  while (at < network.vertices.length && removed < points.size * 2) {
    const vertex = network.vertices[at++]
    const incident = adjacency.get(vertex.id)
    if (incident?.length !== 2 || incident.some(edge => edge.c1 || edge.c2)) continue
    const [first, second] = incident
    const a = first.from === vertex.id ? first.to : first.from
    const b = second.from === vertex.id ? second.to : second.from
    if (a === b || a === vertex.id || b === vertex.id) continue
    const pa = points.get(a), pb = points.get(b)
    if (!pa || !pb) continue
    const dx = pb.vertex.x - pa.vertex.x, dy = pb.vertex.y - pa.vertex.y
    const length = Math.hypot(dx, dy)
    if (length <= 1e-9) continue
    const distance = Math.abs(dy * (vertex.x - pa.vertex.x) - dx * (vertex.y - pa.vertex.y)) / length
    if (distance > limit) continue
    const outgoing = first.from === vertex.id ? first : second.from === vertex.id ? second : undefined
    if (!outgoing) continue
    const incoming = outgoing === first ? second : first
    const from = incoming.from === vertex.id ? incoming.to : incoming.from
    for (const id of [a, b]) adjacency.set(id, adjacency.get(id)!.filter(edge => edge !== first && edge !== second))
    adjacency.delete(vertex.id)
    edges.delete(first.id)
    edges.delete(second.id)
    add({ id: first.id, from, to: outgoing.to })
    points.delete(vertex.id)
    if (network.curveModes) delete network.curveModes[vertex.id]
    removed++
    // Only the surviving neighbors can gain a new reason to be simplified.
    // Revisit them in the original anchor order without rescanning the rest.
    at = Math.min(at, pa.order, pb.order)
  }
  if (!removed) return false
  network.vertices = network.vertices.filter(vertex => points.has(vertex.id))
  network.edges = [...edges.values()]
  if (network.curveModes && !Object.keys(network.curveModes).length) delete network.curveModes
  return true
}

export function previewFigmaVectorOperation(target: FigmaVectorOperationTarget, amount: number, join: FigmaOffsetJoin): DesignNode | undefined {
  const source = target.document.nodes[target.id]
  if (target.kind === 'simplify') {
    if (!amount || source.vectorBrush || source.dynamicStroke) return
    const network = structuredClone(editableNetwork(source))
    if (!simplifyNetwork(network, amount)) return
    return { ...source, kind: 'vector', network, vectorGeometry: undefined, arc: undefined, cornerRadius: undefined }
  }
  if (!amount) return source.pathOffset === undefined ? undefined : { ...source, pathOffset: undefined }
  if (!target.offsetJoins) {
    // Retain the existing live round offset for derived layers and strokes
    // with side-specific attributes that cannot be baked as an ordinary path.
    return { ...source, pathOffset: amount }
  }
  const { bounds, geometry } = kernelPrepareVectorOffset(source, amount, join === 'square')
  return {
    ...source,
    kind: 'vector', network: undefined, vectorGeometry: geometry, pathOffset: undefined,
    arc: undefined, cornerRadius: undefined, radii: [0, 0, 0, 0], smoothing: 0,
    width: bounds.width, height: bounds.height,
    transform: multiply(source.transform, translate(bounds.x, bounds.y)),
  }
}

export function applyFigmaVectorOperation(editor: Editor, target: FigmaVectorOperationTarget, raw: number, join: FigmaOffsetJoin = 'round') {
  if (!figmaVectorOperationIsCurrent(editor, target) || !validFigmaVectorValue(target, raw) ||
      (join === 'square' && !target.offsetJoins)) return
  const prepared = previewFigmaVectorOperation(target, raw, join)
  if (!prepared) return { status: 'unchanged' as const, revision: editor.state.version }
  return editor.change(target.kind === 'simplify' ? '简化矢量' : '偏移矢量', draft => {
    draft.nodes[target.id] = prepared
  }, [target.id])
}

const dialogs = new WeakMap<Editor, (target: FigmaVectorOperationTarget) => void>()

export function bindFigmaVectorDialog(editor: Editor, open: (target: FigmaVectorOperationTarget) => void) {
  dialogs.set(editor, open)
  return () => { if (dialogs.get(editor) === open) dialogs.delete(editor) }
}

export function requestFigmaVectorOperation(editor: Editor, kind: FigmaVectorOperationKind) {
  const open = dialogs.get(editor), target = figmaVectorOperationTarget(editor, kind)
  if (open && target) open(target)
}
