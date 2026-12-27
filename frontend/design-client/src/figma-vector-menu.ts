import { clearPrimitiveVectorProperties, clearReplacedVectorBindings } from './vector-geometry-bindings'
import { parentRebaseMatrix, rebaseNodeAnimations, rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { isSketchHotspot } from './sketch-hotspot'
import { profileTopology, syncProfileSeamAt } from './stroke-profile'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { allParents, edgePoints, multiply, segmentDistance, strokeWalks, translate, vertexIndex } from './geometry'
import { changeCurveModes, deleteAndHealVertex } from './pen-geometry'
import { lockedSelectionIds } from './canvas-menu-model'
import { isEffectivelyLocked } from './layer-lock'
import { bakePaintsForTarget, bakeStrokesForTarget, rebasePaintGeometry } from './commands/paint-bake'
import { clearGridPlacement } from './layout-sizing'
import { isFigmaVectorOperationNode, splitVectorPaths } from './vector-split-paths'
import { kernelPrepareVectorOffset } from './kernel/picking'
import { editableNetwork, editablePointNetwork } from './editable-network'
import { pointNetworkPatch } from './vector-point-corners'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { selectedVectorVertexEntries, vertexIdsForNode } from './vector-vertex-key'
import { identity, node as createNode, uid, type DesignDocument, type DesignNode, type Edge, type Matrix, type Network, type Point } from './model'

/** Commands in Figma's Vector menu that operate on the selected path. The
 * application menu sends these by name; the canvas keeps one undoable edit. */
export type FigmaVectorOperationKind = 'simplify' | 'offset'
export type FigmaOffsetJoin = 'round' | 'square' | 'miter' | 'bevel'
const figmaOffsetJoins: readonly FigmaOffsetJoin[] = ['round', 'square', 'miter', 'bevel']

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
  const { doc, page, busy } = editor.state
  if (editor.readOnly || busy || editor.interactionActive || isProtectedPage(doc, page) || lockedSelectionIds(editor).length) return
  const ids = editor.topSelection()
  if (ids.length !== 1) return
  const node = doc.nodes[ids[0]]
  if (!node || node.kind !== 'vector' || node.instanceOrigin || node.instance || isSketchHotspot(doc, node)) return
  if (protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, editor.parentMap(doc)))) return
  return node
}

function syncClosedStrokeProfiles(target: DesignNode): void {
  if (!profileTopology(target).closed) return
  for (const stroke of target.strokes) {
    if (stroke.widthProfile?.length) syncProfileSeamAt(stroke.widthProfile, 0)
  }
}

function selectedVertices(editor: Editor, nodeId?: string): string[] {
  const state = editor.state
  const entries = selectedVectorVertexEntries(state.editingVertices, state.editingVertex)
  const ids = nodeId ? vertexIdsForNode(entries, nodeId) : entries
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
  if (!node || (!node.network && !node.vectorGeometry?.cornerSource)) return false
  const selection = selectedVertices(editor, node.id)
  if (selection.length !== 2) return false
  const [first, second] = selection
  let network: Network
  try { network = editablePointNetwork(node, false) } catch { return false }
  const degrees = degree(network)
  if (degrees.get(first) !== 1 || degrees.get(second) !== 1) return false
  const incident = (id: string) => network.edges.find(edge => edge.from === id || edge.to === id)
  const startEdge = incident(first), endEdge = incident(second)
  if (!startEdge || !endEdge || startEdge === endEdge) return false
  const a = network.vertices.find(vertex => vertex.id === first)
  const b = network.vertices.find(vertex => vertex.id === second)
  if (!a || !b) return false

  if (Math.hypot(a.x - b.x, a.y - b.y) <= 1e-6) {
    // Reject welding coincident endpoints of a 2-edge open V sharing the same
    // single neighbor, which would produce two parallel edges on the same pair.
    const startNeighbor = startEdge.from === first ? startEdge.to : startEdge.from
    const endNeighbor = endEdge.from === second ? endEdge.to : endEdge.from
    if (startNeighbor === endNeighbor) return false
    // Weld coincident open endpoints into one vertex rather than rejecting or
    // adding a degenerate zero-length bridge edge.
    const nextCurveModes = network.curveModes ? { ...network.curveModes } : undefined
    if (nextCurveModes) delete nextCurveModes[second]
    const merged: Network = {
      ...network,
      vertices: network.vertices.filter(vertex => vertex.id !== second),
      edges: network.edges.map(edge => {
        if (edge.id !== endEdge.id) return edge
        return edge.from === second ? { ...edge, from: first } : { ...edge, to: first }
      }),
      ...(nextCurveModes && Object.keys(nextCurveModes).length ? { curveModes: nextCurveModes } : { curveModes: undefined }),
    }
    if (!merged.curveModes) delete merged.curveModes
    return editor.updatePointNetwork(node.id, merged, [first], '连接所选路径', (_, target) => syncClosedStrokeProfiles(target))
  }

  // Close a directed contour from its last point back to its first point.
  const [from, to] = startEdge.from === first && endEdge.to === second ? [second, first] : [first, second]
  const joined = { ...network, edges: [...network.edges, { id: uid(), from, to }] }
  return editor.updatePointNetwork(node.id, joined, selection, '连接所选路径', (_, target) => syncClosedStrokeProfiles(target))
}

function smoothTargets(editor: Editor, network: Network, nodeId?: string): string[] {
  const chosen = selectedVertices(editor, nodeId).filter(id => network.vertices.some(vertex => vertex.id === id))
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
  // Keep the authored segments exactly as they were. The bridge follows
  // their tangent directions with independent lengths (angle-only smoothing).
  network.edges.push({ id: uid(), from: a.id, to: b.id, c1, c2 })
  network.curveModes = { ...(network.curveModes ?? {}), [a.id]: 'asymmetric', [b.id]: 'asymmetric' }
  return true
}

export function smoothJoinSelection(editor: Editor): boolean {
  const node = vectorNode(editor)
  if (!node || (!node.network && !node.vectorGeometry?.cornerSource)) return false
  let source: Network
  try { source = editablePointNetwork(node, false) } catch { return false }
  const inVectorTool = editor.state.tool === 'vector'
  const chosen = inVectorTool ? selectedVertices(editor, node.id) : []
  const network = structuredClone(source)
  if (chosen.length === 2 && joinEndpoints(network, chosen[0], chosen[1])) {
    return editor.updatePointNetwork(node.id, network, [], '平滑连接', (_, target) => syncClosedStrokeProfiles(target))
  }
  const targets = inVectorTool
    ? smoothTargets(editor, network, node.id)
    : (() => {
        const degrees = degree(network)
        return network.vertices.filter(vertex => degrees.get(vertex.id) === 2).map(vertex => vertex.id)
      })()
  if (!targets.length || !changeCurveModes(network, targets, 'mirrored')) return false
  if (inVectorTool) return editor.updatePointNetwork(node.id, network, chosen, '平滑连接')
  const before = editor.state.doc
  const patch = pointNetworkPatch(node, network)
  editor.update([node.id], draft => { Object.assign(draft, patch) }, '平滑连接')
  return editor.state.doc !== before
}

function editableVectorEntry(editor: Editor): { node: DesignNode; network: Network } | undefined {
  if (interfacePreference.getSnapshot().uiMode !== 'figma') return
  const { doc, page, busy } = editor.state
  if (editor.readOnly || busy || editor.interactionActive || isProtectedPage(doc, page) || lockedSelectionIds(editor).length) return
  const ids = editor.topSelection()
  if (ids.length !== 1) return
  const node = doc.nodes[ids[0]]
  if (!node || node.instanceOrigin || node.instance || isSketchHotspot(doc, node) || !['vector', 'rectangle', 'ellipse', 'polygon', 'star', 'line'].includes(node.kind)) return
  if (protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, editor.parentMap(doc)))) return
  if (node.kind === 'vector' && !node.network && !node.vectorGeometry?.cornerSource) return undefined
  try {
    const network = editablePointNetwork(node, false)
    return network.vertices.length ? { node, network } : undefined
  } catch {
    return undefined
  }
}

export function canDeleteAndHealSelection(editor: Editor): boolean {
  if (editor.state.tool !== 'vector') return false
  const entry = editableVectorEntry(editor)
  if (!entry) return false
  return selectedVertices(editor, entry.node.id).some(id => entry.network.vertices.some(vertex => vertex.id === id))
}

export function deleteAndHealSelection(editor: Editor): boolean {
  if (editor.state.tool !== 'vector') return false
  const entry = editableVectorEntry(editor)
  if (!entry) return false
  const { node, network: sourceNetwork } = entry
  const ids = selectedVertices(editor, node.id).filter(id => sourceNetwork.vertices.some(vertex => vertex.id === id))
  if (!ids.length) return false
  // pen-geometry works on a plain graph; an Immer draft Proxy cannot be
  // structured-cloned. Compute the healed graph first, then assign it once.
  let network = structuredClone(sourceNetwork)
  const removed = new Set(ids), reselect = new Set<string>()
  for (const id of ids) {
    if (!network.vertices.some(vertex => vertex.id === id)) continue
    const next = network.edges.find(edge => edge.from === id && !removed.has(edge.to))?.to
      ?? network.edges.find(edge => edge.to === id && !removed.has(edge.from))?.from
    if (next) reselect.add(next)
    network = deleteAndHealVertex(network, id)
  }
  if (!network.vertices.length || !network.edges.length) {
    editor.removeNodes([node.id], '删除并修复')
    if (editor.state.doc.nodes[node.id]) return false
    editor.set({ editingVertex: null, editingVertices: [] })
    return true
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
  const { doc, page, busy, editingVertex, editingVertices } = editor.state
  if (editor.readOnly || busy || isProtectedPage(doc, page)) return false
  const live = doc.nodes[node.id]
  if (!live || live.instanceOrigin || live.instance) return false
  const parents = editor.parentMap(doc)
  if (isEffectivelyLocked(doc, node.id, parents)) return false
  if (protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, parents))) return false
  const parentId = parents.get(node.id)
  const parentNode = parentId ? doc.nodes[parentId] : undefined
  const wrapMaskGroup = Boolean(node.mask) && paths.length > 1 && !parentNode?.booleanOperation
  const { network: _network, vectorGeometry: _vectorGeometry, ...properties } = node
  let firstParentTransform: Matrix = node.transform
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
    clearReplacedVectorBindings(clone, { extent: true })
    const parentTransform = multiply(node.transform, translate(bounds.x, bounds.y))
    if (index === 0) firstParentTransform = parentTransform
    if (parentId) {
      const paintTarget = { width: bounds.width, height: bounds.height, transform: parentTransform }
      clone.fills = bakePaintsForTarget(doc, parentId, parents, node, node.fills, paintTarget)
      clone.strokes = bakeStrokesForTarget(doc, parentId, parents, node, node.strokes, paintTarget)
    }
    if (paths.length > 1) {
      delete clone.repeat
      if (node.mask) {
        clone.mask = false
        delete clone.maskType
        delete clone.maskChain
      } else if (index > 0) {
        delete clone.maskChain
      }
      if (!wrapMaskGroup && clone.sizing) {
        clearGridPlacement(clone.sizing)
        if (parentNode?.layout && parentNode.layout.mode !== 'none' && !clone.sizing.absolute) {
          if (clone.sizing.width === 'fill' || clone.sizing.width === 'relative') {
            clone.sizing.width = 'fixed'
            delete clone.sizing.widthRatio
          }
          if (clone.sizing.height === 'fill' || clone.sizing.height === 'relative') {
            clone.sizing.height = 'fixed'
            delete clone.sizing.heightRatio
          }
          if (clone.sizing.alignSelf === 'stretch') clone.sizing.alignSelf = null
        }
      }
    }
    if (wrapMaskGroup) {
      delete clone.sizing
      delete clone.constraints
      clone.transform = translate(bounds.x, bounds.y)
    } else {
      clone.transform = parentTransform
    }
    return clone
  })
  const ids = pieces.map(piece => piece.id)
  const maskGroup = wrapMaskGroup ? (() => {
    const group = createNode('group', 0, 0, node.width, node.height)
    group.name = node.name
    group.transform = [...node.transform] as Matrix
    group.fills = []
    group.strokes = []
    group.effects = []
    group.blend = 'pass-through'
    group.clip = false
    group.visible = node.visible
    group.locked = node.locked
    group.mask = true
    if (node.maskType !== undefined) group.maskType = node.maskType
    if (node.maskChain !== undefined) group.maskChain = node.maskChain
    if (node.sizing) group.sizing = structuredClone(node.sizing)
    if (node.constraints) group.constraints = structuredClone(node.constraints)
    group.children = ids
    return group
  })() : undefined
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
    if (
      pieces.some(piece => piece.fills.some(fill => fill.transform != null) || piece.strokes.some(stroke => stroke.paint.transform != null)) &&
      draft.schemaVersion < 4
    ) {
      draft.schemaVersion = 4
    }
    for (const piece of pieces) draft.nodes[piece.id] = piece
    const primaryPiece = pieces[0]
    if (maskGroup) {
      draft.nodes[maskGroup.id] = maskGroup
      list.splice(at, 1, maskGroup.id)
      if (primaryPiece) {
        rebaseNodeLocalGeometryAnimations(draft, node, { ...primaryPiece, transform: firstParentTransform })
      }
      const rebase = parentRebaseMatrix(identity(), node.transform)
      if (rebase) rebaseNodeAnimations(draft, [node.id], rebase)
    } else {
      list.splice(at, 1, ...ids)
      if (primaryPiece) {
        rebaseNodeLocalGeometryAnimations(draft, node, primaryPiece)
      }
    }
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

/** Lock the geometry owner for the preview and its one authored edit. */
export function figmaVectorOperationTarget(editor: Editor, kind: FigmaVectorOperationKind): FigmaVectorOperationTarget | null {
  if (interfacePreference.getSnapshot().uiMode !== 'figma') return null
  const { doc, page, busy, selection } = editor.state
  if (editor.readOnly || busy || editor.interactionActive || !selection.length || selection.length > MAX_SELECTED_VERTICES) return null
  if (isProtectedPage(doc, page) || lockedSelectionIds(editor).length) return null
  const ids = editor.topSelection()
  if (ids.length !== 1) return null
  const node = doc.nodes[ids[0]]
  if (!isFigmaVectorOperationNode(node, doc)) return null
  if (protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, editor.parentMap(doc)))) return null
  return {
    document: doc, revision: editor.state.version, session: editor.sessionGeneration, page,
    selection: [...selection], id: node.id, kind,
    defaultValue: kind === 'simplify' ? 3 : 5,
    offsetJoins: !node.children.length && !node.booleanOperation && !node.vectorBrush &&
      !node.dynamicStroke && !node.repeat,
  }
}

export function figmaVectorOperationIsCurrent(editor: Editor, target: FigmaVectorOperationTarget) {
  const state = editor.state
  return interfacePreference.getSnapshot().uiMode === 'figma' && !editor.readOnly && !state.busy && !editor.interactionActive &&
    !isProtectedPage(state.doc, state.page) && !isProtectedPage(state.doc, target.page) &&
    state.doc === target.document && state.version === target.revision &&
    editor.sessionGeneration === target.session && state.page === target.page &&
    state.selection.length === target.selection.length &&
    state.selection.every((id, index) => id === target.selection[index]) &&
    !!state.doc.nodes[target.id] &&
    !protectedNodeReason(state.doc, target.id, createProtectedNodeScope(state.doc, editor.parentMap(state.doc)))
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

type FittedCubic = { p0: Point; c1?: Point; c2?: Point; p3: Point; startId?: string; endId?: string }

function vecSub(a: Point, b: Point): Point { return { x: a.x - b.x, y: a.y - b.y } }
function vecAdd(a: Point, b: Point): Point { return { x: a.x + b.x, y: a.y + b.y } }
function vecScale(a: Point, s: number): Point { return { x: a.x * s, y: a.y * s } }
function vecDot(a: Point, b: Point): number { return a.x * b.x + a.y * b.y }
function vecDist(a: Point, b: Point): number { return Math.hypot(a.x - b.x, a.y - b.y) }
function vecNorm(a: Point): Point {
  const l = Math.hypot(a.x, a.y)
  return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 1, y: 0 }
}

function evalCubic(p0: Point, c1: Point, c2: Point, p3: Point, t: number): Point {
  const mt = 1 - t
  const b0 = mt * mt * mt, b1 = 3 * mt * mt * t, b2 = 3 * mt * t * t, b3 = t * t * t
  return {
    x: b0 * p0.x + b1 * c1.x + b2 * c2.x + b3 * p3.x,
    y: b0 * p0.y + b1 * c1.y + b2 * c2.y + b3 * p3.y,
  }
}

function evalCubicDeriv(p0: Point, c1: Point, c2: Point, p3: Point, t: number): Point {
  const mt = 1 - t
  const d0 = 3 * mt * mt, d1 = 6 * mt * t, d2 = 3 * t * t
  return {
    x: d0 * (c1.x - p0.x) + d1 * (c2.x - c1.x) + d2 * (p3.x - c2.x),
    y: d0 * (c1.y - p0.y) + d1 * (c2.y - c1.y) + d2 * (p3.y - c2.y),
  }
}

function evalCubicDeriv2(p0: Point, c1: Point, c2: Point, p3: Point, t: number): Point {
  const mt = 1 - t
  const a0 = 6 * mt, a1 = 6 * t
  return {
    x: a0 * (c2.x - 2 * c1.x + p0.x) + a1 * (p3.x - 2 * c2.x + c1.x),
    y: a0 * (c2.y - 2 * c1.y + p0.y) + a1 * (p3.y - 2 * c2.y + c1.y),
  }
}

function chordLengthParam(pts: readonly Point[]): number[] {
  const u = new Array<number>(pts.length)
  u[0] = 0
  for (let i = 1; i < pts.length; i++) u[i] = u[i - 1] + vecDist(pts[i], pts[i - 1])
  const total = u[pts.length - 1]
  if (total > 1e-12) {
    for (let i = 1; i < pts.length; i++) u[i] /= total
  } else {
    for (let i = 1; i < pts.length; i++) u[i] = i / Math.max(1, pts.length - 1)
  }
  u[pts.length - 1] = 1
  return u
}

function generateBezier(pts: readonly Point[], u: readonly number[], tHat1: Point, tHat2: Point): [Point, Point, Point, Point] {
  const p0 = pts[0], p3 = pts[pts.length - 1]
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0
  for (let i = 0; i < pts.length; i++) {
    const t = u[i], mt = 1 - t
    const b0 = mt * mt * mt, b1 = 3 * mt * mt * t, b2 = 3 * mt * t * t, b3 = t * t * t
    const a1 = vecScale(tHat1, b1)
    const a2 = vecScale(tHat2, b2)
    c00 += vecDot(a1, a1)
    c01 += vecDot(a1, a2)
    c11 += vecDot(a2, a2)
    const tmp: Point = {
      x: pts[i].x - ((b0 + b1) * p0.x + (b2 + b3) * p3.x),
      y: pts[i].y - ((b0 + b1) * p0.y + (b2 + b3) * p3.y),
    }
    x0 += vecDot(a1, tmp)
    x1 += vecDot(a2, tmp)
  }
  const det = c00 * c11 - c01 * c01
  const detX0 = x0 * c11 - x1 * c01
  const detX1 = c00 * x1 - c01 * x0
  let alpha1 = Math.abs(det) > 1e-12 ? detX0 / det : 0
  let alpha2 = Math.abs(det) > 1e-12 ? detX1 / det : 0
  const segLen = vecDist(p0, p3)
  const eps = 1e-6 * segLen
  if (!Number.isFinite(alpha1) || !Number.isFinite(alpha2) || alpha1 < eps || alpha2 < eps) {
    const fallback = segLen / 3
    alpha1 = fallback
    alpha2 = fallback
  }
  return [p0, vecAdd(p0, vecScale(tHat1, alpha1)), vecAdd(p3, vecScale(tHat2, alpha2)), p3]
}

function maxCubicError(pts: readonly Point[], bez: readonly [Point, Point, Point, Point], u: readonly number[]) {
  let maxDist = 0, splitIndex = Math.floor(pts.length / 2)
  for (let i = 1; i < pts.length - 1; i++) {
    const q = evalCubic(bez[0], bez[1], bez[2], bez[3], u[i])
    const dist = vecDist(q, pts[i])
    if (dist >= maxDist) { maxDist = dist; splitIndex = i }
  }
  return { maxDist, splitIndex }
}

function reparameterize(pts: readonly Point[], u: readonly number[], bez: readonly [Point, Point, Point, Point]): number[] {
  const next = [...u]
  for (let i = 1; i < pts.length - 1; i++) {
    const t = u[i]
    const q = evalCubic(bez[0], bez[1], bez[2], bez[3], t)
    const d1 = evalCubicDeriv(bez[0], bez[1], bez[2], bez[3], t)
    const d2 = evalCubicDeriv2(bez[0], bez[1], bez[2], bez[3], t)
    const diff = vecSub(q, pts[i])
    const denom = vecDot(d1, d1) + vecDot(diff, d2)
    if (Math.abs(denom) > 1e-12) {
      next[i] = Math.max(0, Math.min(1, t - vecDot(diff, d1) / denom))
    }
  }
  return next
}

function isEffectivelyStraight(p0: Point, c1: Point, c2: Point, p3: Point): boolean {
  return segmentDistance(c1, p0, p3) <= 1e-2 && segmentDistance(c2, p0, p3) <= 1e-2
}

function fitCubicSpan(
  pts: readonly SimplifiedSample[],
  tHat1: Point,
  tHat2: Point,
  tolerance: number,
  depth = 0,
): FittedCubic[] {
  const n = pts.length
  if (n < 2) return []
  const startId = pts[0].id, endId = pts[n - 1].id
  if (n === 2) {
    const dist = vecDist(pts[0], pts[1]) / 3
    const c1 = vecAdd(pts[0], vecScale(tHat1, dist))
    const c2 = vecAdd(pts[1], vecScale(tHat2, dist))
    return isEffectivelyStraight(pts[0], c1, c2, pts[1])
      ? [{ p0: pts[0], p3: pts[1], startId, endId }]
      : [{ p0: pts[0], c1, c2, p3: pts[1], startId, endId }]
  }
  let u = chordLengthParam(pts)
  let bez = generateBezier(pts, u, tHat1, tHat2)
  let { maxDist, splitIndex } = maxCubicError(pts, bez, u)
  if (maxDist <= tolerance) {
    return isEffectivelyStraight(bez[0], bez[1], bez[2], bez[3])
      ? [{ p0: bez[0], p3: bez[3], startId, endId }]
      : [{ p0: bez[0], c1: bez[1], c2: bez[2], p3: bez[3], startId, endId }]
  }
  if (maxDist < tolerance * 4) {
    for (let iter = 0; iter < 4; iter++) {
      u = reparameterize(pts, u, bez)
      bez = generateBezier(pts, u, tHat1, tHat2)
      const err = maxCubicError(pts, bez, u)
      maxDist = err.maxDist; splitIndex = err.splitIndex
      if (maxDist <= tolerance) {
        return isEffectivelyStraight(bez[0], bez[1], bez[2], bez[3])
          ? [{ p0: bez[0], p3: bez[3], startId, endId }]
          : [{ p0: bez[0], c1: bez[1], c2: bez[2], p3: bez[3], startId, endId }]
      }
    }
  }
  if (depth >= 12 || n <= 3) {
    return isEffectivelyStraight(bez[0], bez[1], bez[2], bez[3])
      ? [{ p0: bez[0], p3: bez[3], startId, endId }]
      : [{ p0: bez[0], c1: bez[1], c2: bez[2], p3: bez[3], startId, endId }]
  }
  const split = splitIndex <= 0 || splitIndex >= n - 1 ? Math.floor(n / 2) : splitIndex
  const centerVec = vecSub(pts[split - 1], pts[split + 1])
  const centerLen = Math.hypot(centerVec.x, centerVec.y)
  const tHatLeftEnd = centerLen > 1e-12
    ? vecScale(centerVec, 1 / centerLen)
    : vecNorm(vecSub(pts[split - 1], pts[split]))
  const tHatRightStart = vecScale(tHatLeftEnd, -1)
  return [
    ...fitCubicSpan(pts.slice(0, split + 1), tHat1, tHatLeftEnd, tolerance, depth + 1),
    ...fitCubicSpan(pts.slice(split), tHatRightStart, tHat2, tolerance, depth + 1),
  ]
}

function edgeTangents(points: ReadonlyMap<string, Point>, edge: Edge, reverse: boolean): { start: Point; end: Point } {
  const p0 = points.get(reverse ? edge.to : edge.from)!
  const p3 = points.get(reverse ? edge.from : edge.to)!
  const c1 = reverse ? edge.c2 : edge.c1
  const c2 = reverse ? edge.c1 : edge.c2
  const outVec = c1 && vecDist(c1, p0) > 1e-9 ? vecSub(c1, p0)
    : c2 && vecDist(c2, p0) > 1e-9 ? vecSub(c2, p0) : vecSub(p3, p0)
  const inVec = c2 && vecDist(p3, c2) > 1e-9 ? vecSub(p3, c2)
    : c1 && vecDist(p3, c1) > 1e-9 ? vecSub(p3, c1) : vecSub(p3, p0)
  return { start: vecNorm(outVec), end: vecNorm(inVec) }
}

function cleanStaleCurveModes(network: Network) {
  if (!network.curveModes) return
  const curvedVertices = new Set<string>()
  for (const edge of network.edges) {
    if (edge.c1) curvedVertices.add(edge.from)
    if (edge.c2) curvedVertices.add(edge.to)
  }
  const existing = new Set(network.vertices.map(v => v.id))
  for (const id of Object.keys(network.curveModes)) {
    if (!existing.has(id) || !curvedVertices.has(id)) delete network.curveModes[id]
  }
  if (!Object.keys(network.curveModes).length) delete network.curveModes
}

function simplifyWalks(network: Network, tolerance: number): boolean {
  if ([...degree(network).values()].some(value => value > 2)) return false
  const points = vertexIndex(network)
  const edges = new Map(network.edges.map(edge => [edge.id, edge]))
  const removedVertices = new Set<string>()
  const addedVertices: Network['vertices'] = []
  const sampleTolerance = Math.min(0.25, Math.max(0.05, tolerance / 4))
  const maxSamples = 8192
  let totalSamples = 0
  let changed = false

  for (const walk of strokeWalks(network)) {
    const hasCurve = walk.edges.some(({ edge }) => edge.c1 || edge.c2)
    if (!hasCurve) {
      // Pure straight walk: Ramer–Douglas–Peucker over original vertices.
      const samples: SimplifiedSample[] = []
      for (let i = 0; i < walk.edges.length; i++) {
        const { edge, reverse } = walk.edges[i]
        const startId = reverse ? edge.to : edge.from
        const endId = reverse ? edge.from : edge.to
        const pStart = points.get(startId)!
        if (i === 0) samples.push({ x: pStart.x, y: pStart.y, id: startId })
        const pEnd = points.get(endId)!
        samples.push({ x: pEnd.x, y: pEnd.y, id: endId })
      }
      const simplified = simplifySamples(samples, tolerance)
      const vertices = walk.closed ? simplified.slice(0, -1) : simplified
      const count = walk.closed ? vertices.length : vertices.length - 1
      if (vertices.length < (walk.closed ? 3 : 2) || count >= walk.edges.length) continue
      for (const { edge } of walk.edges) {
        edges.delete(edge.id)
        removedVertices.add(edge.from)
        removedVertices.add(edge.to)
      }
      const ids = vertices.map(point => {
        if (point.id) { removedVertices.delete(point.id); return point.id }
        const id = uid()
        addedVertices.push({ id, x: point.x, y: point.y })
        return id
      })
      for (let index = 0; index < count; index++) {
        const id = walk.edges[index].edge.id
        edges.set(id, { id, from: ids[index], to: ids[(index + 1) % ids.length] })
      }
      changed = true
      continue
    }

    // Curve-preserving simplification: detect C0 corners, split into spans,
    // simplify straight spans with RDP and smooth curved spans with Schneider
    // least-squares cubic Bezier fitting.
    const edgeCount = walk.edges.length
    const tangents = walk.edges.map(({ edge, reverse }) => edgeTangents(points, edge, reverse))
    const cornerAt = new Array<boolean>(edgeCount).fill(false)
    for (let i = 0; i < edgeCount; i++) {
      if (!walk.closed && i === 0) { cornerAt[0] = true; continue }
      const prevIdx = (i + edgeCount - 1) % edgeCount
      const prevCurved = !!(walk.edges[prevIdx].edge.c1 || walk.edges[prevIdx].edge.c2)
      const nextCurved = !!(walk.edges[i].edge.c1 || walk.edges[i].edge.c2)
      const dot = vecDot(tangents[prevIdx].end, tangents[i].start)
      if (dot < 0.906 || prevCurved !== nextCurved) cornerAt[i] = true
    }

    const cornerIndices: number[] = []
    for (let i = 0; i < edgeCount; i++) if (cornerAt[i]) cornerIndices.push(i)

    const fittedSegments: FittedCubic[] = []
    let aborted = false

    const sampleRange = (startEdge: number, len: number): SimplifiedSample[] | null => {
      const out: SimplifiedSample[] = []
      for (let k = 0; k < len; k++) {
        const { edge, reverse } = walk.edges[(startEdge + k) % edgeCount]
        const edgeSamples = edgePoints(network, edge, reverse, sampleTolerance, points)
        if (edgeSamples.length < 2) return null
        totalSamples += edgeSamples.length
        if (totalSamples > maxSamples) return null
        const fromId = reverse ? edge.to : edge.from
        const toId = reverse ? edge.from : edge.to
        for (let at = out.length ? 1 : 0; at < edgeSamples.length; at++) {
          const id = at === 0 ? fromId : at === edgeSamples.length - 1 ? toId : undefined
          out.push({ ...edgeSamples[at], id })
        }
      }
      return out
    }

    if (walk.closed && cornerIndices.length === 0) {
      // Closed smooth contour (e.g., ellipse/circle): split evenly into 3 C1
      // arcs so closed loops always keep >= 3 anchors and smooth cubic handles.
      if (edgeCount <= 3) continue
      const ring = sampleRange(0, edgeCount)
      if (!ring || ring.length < 6) continue
      const closedPts = ring.slice(0, -1)
      const arcLen = chordLengthParam(ring)
      const cuts = [0]
      for (const frac of [1 / 3, 2 / 3]) {
        let idx = arcLen.findIndex(v => v >= frac)
        if (idx <= cuts[cuts.length - 1]) idx = cuts[cuts.length - 1] + 1
        if (idx < closedPts.length - 1) cuts.push(idx)
      }
      if (cuts.length < 3) continue
      const ringTangent = (index: number) => {
        const prev = closedPts[(index + closedPts.length - 1) % closedPts.length]
        const next = closedPts[(index + 1) % closedPts.length]
        return vecNorm(vecSub(next, prev))
      }
      for (let s = 0; s < cuts.length; s++) {
        const a = cuts[s]
        const b = cuts[(s + 1) % cuts.length]
        const spanPts = a < b
          ? closedPts.slice(a, b + 1)
          : [...closedPts.slice(a), ...closedPts.slice(0, b + 1)]
        const t1 = ringTangent(a)
        const t2 = vecScale(ringTangent(b), -1)
        fittedSegments.push(...fitCubicSpan(spanPts, t1, t2, tolerance))
      }
    } else {
      const spans: { start: number; len: number }[] = []
      if (walk.closed) {
        for (let c = 0; c < cornerIndices.length; c++) {
          const start = cornerIndices[c]
          const next = cornerIndices[(c + 1) % cornerIndices.length]
          const len = next > start ? next - start : edgeCount - start + next
          spans.push({ start, len })
        }
      } else {
        for (let c = 0; c < cornerIndices.length; c++) {
          const start = cornerIndices[c]
          const end = c + 1 < cornerIndices.length ? cornerIndices[c + 1] : edgeCount
          spans.push({ start, len: end - start })
        }
      }
      for (const span of spans) {
        let spanHasCurve = false
        for (let k = 0; k < span.len; k++) {
          const e = walk.edges[(span.start + k) % edgeCount].edge
          if (e.c1 || e.c2) { spanHasCurve = true; break }
        }
        if (!spanHasCurve) {
          const straightPts: SimplifiedSample[] = []
          for (let k = 0; k < span.len; k++) {
            const { edge, reverse } = walk.edges[(span.start + k) % edgeCount]
            const fromId = reverse ? edge.to : edge.from
            const toId = reverse ? edge.from : edge.to
            if (k === 0) {
              const p = points.get(fromId)!
              straightPts.push({ x: p.x, y: p.y, id: fromId })
            }
            const q = points.get(toId)!
            straightPts.push({ x: q.x, y: q.y, id: toId })
          }
          const reduced = simplifySamples(straightPts, tolerance)
          for (let i = 0; i < reduced.length - 1; i++) {
            fittedSegments.push({
              p0: reduced[i], p3: reduced[i + 1],
              startId: reduced[i].id, endId: reduced[i + 1].id,
            })
          }
        } else {
          const samples = sampleRange(span.start, span.len)
          if (!samples) { aborted = true; break }
          const t1 = tangents[span.start % edgeCount].start
          const lastIdx = (span.start + span.len - 1) % edgeCount
          const t2 = vecScale(tangents[lastIdx].end, -1)
          fittedSegments.push(...fitCubicSpan(samples, t1, t2, tolerance))
        }
      }
    }

    if (aborted) continue
    const minEdges = walk.closed ? 3 : 1
    if (fittedSegments.length < minEdges || fittedSegments.length >= edgeCount) continue

    for (const { edge } of walk.edges) {
      edges.delete(edge.id)
      removedVertices.add(edge.from)
      removedVertices.add(edge.to)
    }

    const vertexIds: string[] = []
    const getOrAdd = (point: Point, existingId?: string) => {
      if (existingId) {
        removedVertices.delete(existingId)
        return existingId
      }
      const id = uid()
      addedVertices.push({ id, x: point.x, y: point.y })
      return id
    }
    for (let i = 0; i < fittedSegments.length; i++) {
      vertexIds.push(getOrAdd(fittedSegments[i].p0, fittedSegments[i].startId))
    }
    if (!walk.closed) {
      const last = fittedSegments[fittedSegments.length - 1]
      vertexIds.push(getOrAdd(last.p3, last.endId))
    }
    for (let i = 0; i < fittedSegments.length; i++) {
      const seg = fittedSegments[i]
      const id = walk.edges[i].edge.id
      const from = vertexIds[i]
      const to = walk.closed ? vertexIds[(i + 1) % vertexIds.length] : vertexIds[i + 1]
      edges.set(id, {
        id,
        from,
        to,
        ...(seg.c1 ? { c1: seg.c1 } : {}),
        ...(seg.c2 ? { c2: seg.c2 } : {}),
      })
    }
    changed = true
  }

  if (!changed) return false
  network.vertices = [...network.vertices.filter(vertex => !removedVertices.has(vertex.id)), ...addedVertices]
  network.edges = [...edges.values()]
  cleanStaleCurveModes(network)
  return true
}

function simplifyNetwork(network: Network, tolerance: number): boolean {
  if (network.filledFaces?.length) return false
  const limit = Math.max(0, Math.min(100, tolerance))
  if (limit <= 0) return false
  if (network.edges.some(edge => edge.c1 || edge.c2)) {
    const simplified = simplifyWalks(network, limit)
    if (simplified) return true
    // Fall through to simplify degree-2 straight vertices in junction networks
    // (where simplifyWalks returns false due to degree > 2).
    if (![...degree(network).values()].some(value => value > 2)) return false
  }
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
    const hasDirectEdge = (adjacency.get(a) ?? []).some(
      edge => edge !== first && edge !== second &&
        ((edge.from === a && edge.to === b) || (edge.from === b && edge.to === a)),
    )
    if (hasDirectEdge) continue
    const pa = points.get(a), pb = points.get(b)
    if (!pa || !pb) continue
    const dx = pb.vertex.x - pa.vertex.x, dy = pb.vertex.y - pa.vertex.y
    const lenSq = dx * dx + dy * dy
    if (lenSq <= 1e-18) continue
    const t = Math.max(0, Math.min(1, ((vertex.x - pa.vertex.x) * dx + (vertex.y - pa.vertex.y) * dy) / lenSq))
    const distance = Math.hypot(vertex.x - (pa.vertex.x + t * dx), vertex.y - (pa.vertex.y + t * dy))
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
  cleanStaleCurveModes(network)
  return true
}

function clearPrimitiveShapeProperties(node: DesignNode) {
  clearPrimitiveVectorProperties(node)
}

export function previewFigmaVectorOperation(target: FigmaVectorOperationTarget, amount: number, join: FigmaOffsetJoin): DesignNode | undefined {
  if (isProtectedPage(target.document, target.page) || protectedNodeReason(target.document, target.id)) return
  const source = target.document.nodes[target.id]
  if (!isFigmaVectorOperationNode(source, target.document)) return
  if (target.kind === 'simplify') {
    if (!amount || source.vectorBrush || source.dynamicStroke || source.connector || source.board || source.textPath) return
    const network = structuredClone(editableNetwork(source))
    if (!simplifyNetwork(network, amount)) return
    const next = structuredClone(source)
    clearPrimitiveShapeProperties(next)
    clearReplacedVectorBindings(next, { extent: true })
    next.network = network
    delete next.vectorGeometry
    return next
  }
  if (!amount) return source.pathOffset === undefined ? undefined : { ...source, pathOffset: undefined }
  if (!target.offsetJoins) {
    // Retain the existing live round offset for derived layers and strokes
    // with side-specific attributes that cannot be baked as an ordinary path.
    return join === 'round' ? { ...source, pathOffset: amount } : undefined
  }
  const { bounds, geometry } = kernelPrepareVectorOffset(source, amount, join)
  const next = structuredClone(source)
  clearPrimitiveShapeProperties(next)
  delete next.network
  next.vectorGeometry = geometry
  next.width = bounds.width
  next.height = bounds.height
  clearReplacedVectorBindings(next, { extent: true })
  const targetToSource = translate(bounds.x, bounds.y)
  next.transform = multiply(source.transform, targetToSource)
  if (
    Math.abs(bounds.x) > 1e-9 ||
    Math.abs(bounds.y) > 1e-9 ||
    Math.abs(bounds.width - source.width) > 1e-9 ||
    Math.abs(bounds.height - source.height) > 1e-9
  ) {
    const sourceSize = { width: source.width, height: source.height }
    const targetSize = { width: bounds.width, height: bounds.height }
    next.fills = next.fills.map(fill => rebasePaintGeometry(fill, sourceSize, targetSize, targetToSource))
    next.strokes = next.strokes.map(stroke => ({
      ...stroke,
      paint: rebasePaintGeometry(stroke.paint, sourceSize, targetSize, targetToSource),
    }))
  }
  const changedAxes: ('width' | 'height')[] = []
  if (Math.abs(bounds.width - source.width) > 1e-6) changedAxes.push('width')
  if (Math.abs(bounds.height - source.height) > 1e-6) changedAxes.push('height')
  if (changedAxes.length && next.sizing && !next.sizing.absolute) {
    const parentId = allParents(target.document).get(source.id)
    const parentNode = parentId ? target.document.nodes[parentId] : undefined
    const parentMode = parentNode?.layout?.mode
    const inLayout = !!parentMode && parentMode !== 'none'
    for (const axis of changedAxes) {
      const mode = next.sizing[axis]
      if ((mode === 'fill' && inLayout) || mode === 'relative') {
        next.sizing[axis] = 'fixed'
        if (axis === 'width') delete next.sizing.widthRatio
        else delete next.sizing.heightRatio
      }
    }
    if (
      inLayout &&
      next.sizing.alignSelf === 'stretch' &&
      ((parentMode === 'horizontal' && changedAxes.includes('height')) ||
        (parentMode === 'vertical' && changedAxes.includes('width')) ||
        parentMode === 'grid')
    ) {
      next.sizing.alignSelf = null
    }
    if (parentMode === 'grid' && changedAxes.includes('width') && next.sizing.justifySelf === 'stretch') {
      delete next.sizing.justifySelf
    }
  }
  return next
}

export function applyFigmaVectorOperation(editor: Editor, target: FigmaVectorOperationTarget, raw: number, join: FigmaOffsetJoin = 'round') {
  if (!figmaVectorOperationIsCurrent(editor, target) || !validFigmaVectorValue(target, raw) ||
      !figmaOffsetJoins.includes(join) || (join !== 'round' && !target.offsetJoins)) return
  const source = target.document.nodes[target.id]
  const prepared = previewFigmaVectorOperation(target, raw, join)
  if (!prepared) return { status: 'unchanged' as const, revision: editor.state.version }
  const rebasesGeometry = target.kind === 'simplify' || (raw !== 0 && target.offsetJoins)
  return editor.change(target.kind === 'simplify' ? '简化矢量' : '偏移矢量', draft => {
    if (
      (prepared.fills.some(fill => fill.transform != null) || prepared.strokes.some(stroke => stroke.paint.transform != null)) &&
      draft.schemaVersion < 4
    ) {
      draft.schemaVersion = 4
    }
    if (prepared.vectorGeometry && draft.schemaVersion < 16) {
      draft.schemaVersion = 16
    }
    draft.nodes[target.id] = prepared
    if (rebasesGeometry && source) {
      rebaseNodeLocalGeometryAnimations(draft, source, prepared)
    }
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
