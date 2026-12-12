import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { multiply, translate } from './geometry'
import { changeCurveModes, deleteAndHealVertex } from './pen-geometry'
import { splitEdge } from './vector'
import { lockedSelectionIds } from './canvas-menu-model'
import { uid, type DesignDocument, type DesignNode, type Edge, type Network, type Point } from './model'

/** Commands in Figma's Vector menu that operate on the selected path. The
 * application menu sends these by name; the canvas keeps one undoable edit. */
export type FigmaVectorOperationKind = 'simplify' | 'offset'

export type FigmaVectorOperationTarget = {
  document: DesignDocument
  revision: number
  session: number
  page: string
  selection: readonly string[]
  id: string
  kind: FigmaVectorOperationKind
  defaultValue: number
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

type Chain = { vertices: Network['vertices']; edges: Edge[] }

/** Walk one direction from a degree-2 split anchor, collecting an open chain.
 * Both returned chains share the split vertex but no edge. */
function splitChains(network: Network, split: string): { left: Chain; right: Chain } | null {
  const vertices = new Map(network.vertices.map(vertex => [vertex.id, vertex]))
  if (!vertices.has(split)) return null
  const incident = network.edges.filter(edge => edge.from === split || edge.to === split)
  if (incident.length !== 2) return null
  const walk = (start: Edge): Chain => {
    const chainVertices = [vertices.get(split)!]
    const chainEdges: Edge[] = []
    let anchor = split
    let edge: Edge | undefined = start
    const seen = new Set<string>()
    while (edge && !seen.has(edge.id)) {
      seen.add(edge.id)
      chainEdges.push(edge)
      const next: string = edge.from === anchor ? edge.to : edge.from
      const vertex = vertices.get(next)
      if (!vertex) break
      chainVertices.push(vertex)
      const nextEdges: Edge[] = network.edges.filter(item => item.id !== edge!.id && (item.from === next || item.to === next))
      if (nextEdges.length !== 1) break
      anchor = next
      edge = nextEdges[0]
    }
    return { vertices: chainVertices, edges: chainEdges }
  }
  return { left: walk(incident[0]), right: walk(incident[1]) }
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

function shiftNetwork(chain: Chain, dx: number, dy: number): Network {
  return {
    vertices: chain.vertices.map(vertex => ({ ...vertex, x: vertex.x - dx, y: vertex.y - dy })),
    edges: chain.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: { x: edge.c1.x - dx, y: edge.c1.y - dy } } : {}),
      ...(edge.c2 ? { c2: { x: edge.c2.x - dx, y: edge.c2.y - dy } } : {}),
    })),
    fillRule: 'nonzero',
  }
}

function chainCurveModes(source: Network, chain: Chain): Network['curveModes'] {
  if (!source.curveModes) return undefined
  const ids = new Set(chain.vertices.map(vertex => vertex.id))
  const entries = Object.entries(source.curveModes).filter(([id]) => ids.has(id))
  return entries.length ? Object.fromEntries(entries) : undefined
}

/** Split Vector: divide one open path at the selected anchor (or the middle of
 * its first segment) into two sibling vector layers, keeping each side's
 * geometry, style and local transforms. */
export function canSplitVector(editor: Editor): boolean {
  const node = vectorNode(editor)
  if (!node?.network) return false
  if (node.network.vertices.length < 3) return false
  const degrees = degree(node.network)
  const endpoints = node.network.vertices.filter(vertex => degrees.get(vertex.id) === 1)
  if (endpoints.length !== 2) return false
  return node.network.vertices.some(vertex => (degrees.get(vertex.id) ?? 0) === 2)
}

export function splitVectorSelection(editor: Editor): boolean {
  const node = vectorNode(editor)
  if (!node?.network || !canSplitVector(editor)) return false
  const { doc, page, selection } = editor.state
  const chosen = selectedVertices(editor).find(id => (degree(node.network!).get(id) ?? 0) === 2)
  const working = structuredClone(node.network)
  let split = chosen
  if (!split) {
    const edge = working.edges[0]
    if (!edge) return false
    split = splitEdge(working, edge.id, 0.5)
  }
  const chains = splitChains(working, split)
  if (!chains || chains.left.edges.length === 0 || chains.right.edges.length === 0) return false
  const leftBounds = networkBounds({ ...chains.left, fillRule: 'nonzero' })
  const rightBounds = networkBounds({ ...chains.right, fillRule: 'nonzero' })
  const leftNetwork = { ...shiftNetwork(chains.left, leftBounds.x, leftBounds.y), curveModes: chainCurveModes(working, chains.left) }
  const rightNetwork = { ...shiftNetwork(chains.right, rightBounds.x, rightBounds.y), curveModes: chainCurveModes(working, chains.right) }
  if (!leftNetwork.curveModes) delete leftNetwork.curveModes
  if (!rightNetwork.curveModes) delete rightNetwork.curveModes
  const clone: DesignNode = structuredClone(node)
  clone.id = uid()
  clone.name = node.name
  clone.children = []
  clone.network = rightNetwork
  clone.width = rightBounds.width
  clone.height = rightBounds.height
  clone.transform = multiply(node.transform, translate(rightBounds.x, rightBounds.y))
  const parents = editor.parentMap(doc)
  const parentId = parents.get(node.id)
  const siblings = (parentId ? doc.nodes[parentId]?.children : undefined) ??
    doc.pages.find(item => item.id === page)?.children
  if (!siblings) return false
  const result = editor.change('拆分矢量', draft => {
    const retained = draft.nodes[node.id]
    retained.network = leftNetwork
    retained.width = leftBounds.width
    retained.height = leftBounds.height
    retained.transform = multiply(retained.transform, translate(leftBounds.x, leftBounds.y))
    draft.nodes[clone.id] = clone
    const list = (parentId ? draft.nodes[parentId]?.children : undefined) ??
      draft.pages.find(item => item.id === page)?.children
    const at = list?.indexOf(retained.id) ?? -1
    if (list && at >= 0) list.splice(at + 1, 0, clone.id)
  }, [node.id, clone.id])
  if (result.status !== 'committed') return false
  editor.set({ editingVertex: null, editingVertices: [] })
  if (selection.length === 1) editor.select([node.id, clone.id])
  return true
}

const containers = new Set(['frame', 'section', 'group', 'slice', 'text'])

/** Simplify/Offset are parameter commands: open the sheet, preview nothing in
 * the document, and commit one change only when the sheet is applied. */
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
    defaultValue: kind === 'simplify' ? 10 : 10,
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
  return Number.isFinite(raw) && Math.abs(raw) <= (target.kind === 'simplify' ? 100 : 10000)
}

function simplifyNetwork(network: Network, tolerance: number) {
  if (network.filledFaces?.length) return false
  const limit = Math.max(0, Math.min(100, tolerance))
  if (limit <= 0) return false
  let changed = false, guard = 0
  while (guard++ < network.vertices.length * 2) {
    const degrees = degree(network)
    const point = new Map(network.vertices.map(vertex => [vertex.id, vertex]))
    let removed = false
    for (const vertex of [...network.vertices]) {
      if ((degrees.get(vertex.id) ?? 0) !== 2) continue
      const incident = network.edges.filter(edge => edge.from === vertex.id || edge.to === vertex.id)
      if (incident.length !== 2 || incident.some(edge => edge.c1 || edge.c2)) continue
      const [first, second] = incident
      const a = first.from === vertex.id ? first.to : first.from
      const b = second.from === vertex.id ? second.to : second.from
      if (a === b || a === vertex.id || b === vertex.id) continue
      const pa = point.get(a), pb = point.get(b)
      if (!pa || !pb) continue
      const dx = pb.x - pa.x, dy = pb.y - pa.y
      const length = Math.hypot(dx, dy)
      if (length <= 1e-9) continue
      const distance = Math.abs(dy * (vertex.x - pa.x) - dx * (vertex.y - pa.y)) / length
      if (distance > limit) continue
      const outgoing = first.from === vertex.id ? first : second.from === vertex.id ? second : undefined
      if (!outgoing) continue
      const incoming = outgoing === first ? second : first
      const from = incoming.from === vertex.id ? incoming.to : incoming.from
      const to = outgoing.from === vertex.id ? outgoing.to : outgoing.from
      network.edges = network.edges.filter(edge => edge !== first && edge !== second)
      network.edges.push({ id: first.id, from, to })
      network.vertices = network.vertices.filter(item => item !== vertex)
      if (network.curveModes) delete network.curveModes[vertex.id]
      removed = changed = true
      break
    }
    if (!removed) break
  }
  if (network.curveModes && !Object.keys(network.curveModes).length) delete network.curveModes
  return changed
}

export function applyFigmaVectorOperation(editor: Editor, target: FigmaVectorOperationTarget, raw: number) {
  if (!figmaVectorOperationIsCurrent(editor, target) || !validFigmaVectorValue(target, raw)) return
  if (target.kind === 'simplify') {
    if (raw <= 0) return
    return editor.change('简化矢量', draft => {
      const node = draft.nodes[target.id]
      if (node?.network) simplifyNetwork(node.network, raw)
    }, [target.id])
  }
  return editor.change('偏移矢量', draft => {
    const node = draft.nodes[target.id]
    if (!node) return
    if (raw === 0) delete node.pathOffset
    else node.pathOffset = raw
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
