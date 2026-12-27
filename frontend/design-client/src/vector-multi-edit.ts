import { rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import type { Drag } from './canvas-types'
import { safeInverseMatrix } from './canvas-sketch-pen-resume'
import { rebasePaintGeometry } from './commands/paint-bake'
import { releaseSlotRoot } from './component-slots'
import { cloneValue } from './draft'
import { editablePointNetwork } from './editable-network'
import { pruneEmptyGroups } from './empty-group-cleanup'
import type { Editor } from './engine'
import { canEnterOutlineEdit } from './figma-basic-ops'
import { selectAllVectorAnchors } from './figma-vector-edit'
import { allParents, apply, clampConnectorPoint, multiply, translate, vertexIndex, worldMatrix, type ParentMap } from './geometry'
import { pruneAnimations } from './animation'
import { pruneDevMeasures } from './dev-measures'
import { cleanupDeletedNodeMetadata, cleanupDeletedPatternSources } from './pattern-source-cleanup'
import { prunePrototypeReferences } from './prototype'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { keyboardNudgeActive } from './keyboard-nudge-gesture'
import { isEffectivelyLocked } from './layer-lock'
import type { CurveMode, DesignDocument, DesignNode, Matrix, Network, Point } from './model'
import { unbindNodeBindings } from './node-binding-unbind'
import { commitPendingEdits } from './pending-edits'
import { changeCurveModes, pruneCurveModes } from './pen-geometry'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason, type ProtectedNodeScope } from './protected-node'
import { setNodeTransformWithRepeat } from './repeat-transforms'
import { editableInstancePath } from './sketch-instance-path'
import { commitSketchEdgeInsert, deleteSketchInteriorAnchor, sketchDeletionLeavesNoEdge } from './sketch-path-commands'
import { pruneDeletedSliceIncludedLayerIds } from './slice-ref-maintenance'
import { pruneDeletedTextPathSources } from './text-path-link'
import { translateVertices } from './utility-tools'
import { isVectorEditableNode, vectorVertexDegrees } from './vector-editing-depth'
import { pointNetworkPatch } from './vector-point-corners'
import {
  formatVectorVertexSelectionKey,
  parseVectorVertexKey,
  selectedVectorVertexEntries,
  vectorVertexKey,
  vertexIdsForNode,
} from './vector-vertex-key'

export {
  formatVectorVertexSelectionKey,
  parseVectorVertexKey,
  selectedVectorVertexEntries,
  vectorVertexKey,
  vertexIdsForNode,
}

const VECTOR_EDIT_UNDO_LABELS: {
  deletePoint: Record<InterfaceLocale, string>
  nudgePoint: Record<InterfaceLocale, string>
  changeMode: Record<InterfaceLocale, string>
  retractHandle: Record<InterfaceLocale, string>
} = {
  deletePoint: { 'zh-CN': '删除矢量节点', en: 'Delete vector point' },
  nudgePoint: { 'zh-CN': '微移矢量节点', en: 'Nudge vector point' },
  changeMode: { 'zh-CN': '修改矢量锚点类型', en: 'Edit corner type' },
  retractHandle: { 'zh-CN': '收回贝塞尔手柄', en: 'Retract bezier handle' },
}

export type VectorOverlayEntry = {
  node: DesignNode & { network: Network }
  vertices?: ReturnType<typeof vertexIndex>
  degrees?: ReadonlyMap<string, number>
}

function canMutateVectorNode(
  doc: DesignDocument,
  node: DesignNode | undefined,
  parents: ParentMap,
  protectedScope: ProtectedNodeScope,
  sketch: boolean,
): node is DesignNode {
  if (!node || !isVectorEditableNode(node) || node.children.length) return false
  if (isEffectivelyLocked(doc, node.id, parents)) return false
  if (protectedNodeReason(doc, node.id, protectedScope) !== null) return false
  return canEnterOutlineEdit(node, doc) || (sketch && editableInstancePath(doc, node))
}

function cubicAxisExtrema(p0: number, p1: number, p2: number, p3: number): [number, number] {
  let min = Math.min(p0, p3)
  let max = Math.max(p0, p3)
  const a = -p0 + 3 * p1 - 3 * p2 + p3
  const b = p0 - 2 * p1 + p2
  const c = p1 - p0
  const sample = (t: number) => {
    if (!(t > 0 && t < 1)) return
    const s = 1 - t
    const value = s * s * s * p0 + 3 * s * s * t * p1 + 3 * s * t * t * p2 + t * t * t * p3
    if (value < min) min = value
    if (value > max) max = value
  }
  if (Math.abs(a) <= 1e-12) {
    if (Math.abs(b) > 1e-12) sample(-c / (2 * b))
  } else {
    const disc = b * b - a * c
    if (disc >= 0) {
      const root = Math.sqrt(disc)
      sample((-b + root) / a)
      sample((-b - root) / a)
    }
  }
  return [min, max]
}

function networkTightBounds(network: Network): { x: number; y: number; width: number; height: number } | null {
  if (!network.vertices.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const include = (x: number, y: number) => {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  const byId = new Map<string, Point>()
  for (const v of network.vertices) {
    byId.set(v.id, v)
    include(v.x, v.y)
  }
  for (const edge of network.edges) {
    if (!edge.c1 && !edge.c2) continue
    const a = byId.get(edge.from)
    const d = byId.get(edge.to)
    if (!a || !d) continue
    const c1 = edge.c1 ?? a
    const c2 = edge.c2 ?? d
    const [x0, x1] = cubicAxisExtrema(a.x, c1.x, c2.x, d.x)
    const [y0, y1] = cubicAxisExtrema(a.y, c1.y, c2.y, d.y)
    include(x0, y0)
    include(x1, y1)
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

function shiftNetworkOrigin(network: Network, dx: number, dy: number): Network {
  if (Math.abs(dx) <= 1e-9 && Math.abs(dy) <= 1e-9) return network
  return {
    ...network,
    vertices: network.vertices.map(vertex => ({ ...vertex, x: vertex.x - dx, y: vertex.y - dy })),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: { x: edge.c1.x - dx, y: edge.c1.y - dy } } : {}),
      ...(edge.c2 ? { c2: { x: edge.c2.x - dx, y: edge.c2.y - dy } } : {}),
    })),
  }
}

/** Normalize an edited point network back onto a tight local `[0, w]×[0, h]`
 * box while preserving world vertex positions, paints, cornerSource radii,
 * repeat pivots, variable bindings, and animation tracks. */
function applyNormalizedVectorNetwork(
  draft: DesignDocument,
  target: DesignNode,
  editedNetwork: Network,
  parentNode?: DesignNode,
): void {
  const before = cloneValue(target)
  const box = networkTightBounds(editedNetwork)
  if (!box) {
    if (target.network) target.network = editedNetwork
    else Object.assign(target, pointNetworkPatch(target, editedNetwork))
    return
  }
  const normalized = shiftNetworkOrigin(editedNetwork, box.x, box.y)
  const nextWidth = Math.max(0.01, box.width)
  const nextHeight = Math.max(0.01, box.height)
  const oldWidth = target.width
  const oldHeight = target.height
  const originMoved = Math.abs(box.x) > 1e-9 || Math.abs(box.y) > 1e-9
  const widthChanged = Math.abs(nextWidth - oldWidth) > 1e-9
  const heightChanged = Math.abs(nextHeight - oldHeight) > 1e-9

  if (target.network) target.network = normalized
  else Object.assign(target, pointNetworkPatch(target, normalized))

  if (originMoved) {
    const nextTransform = multiply(target.transform, translate(box.x, box.y))
    if (nextTransform.every(Number.isFinite)) {
      setNodeTransformWithRepeat(target, nextTransform)
    }
  }
  if (originMoved || widthChanged || heightChanged) {
    const targetToSource: Matrix = [1, 0, 0, 1, box.x, box.y]
    const sourceSize = { width: oldWidth, height: oldHeight }
    const targetSize = { width: nextWidth, height: nextHeight }
    target.fills = target.fills.map(fill => rebasePaintGeometry(fill, sourceSize, targetSize, targetToSource))
    target.strokes = target.strokes.map(strokeItem => ({
      ...strokeItem,
      paint: rebasePaintGeometry(strokeItem.paint, sourceSize, targetSize, targetToSource),
    }))
    if (
      draft.schemaVersion < 4 &&
      (target.fills.some(fill => fill.transform != null) ||
        target.strokes.some(strokeItem => strokeItem.paint.transform != null))
    ) {
      draft.schemaVersion = 4
    }
  }
  const changedAxes: ('width' | 'height')[] = []
  if (Math.abs(nextWidth - oldWidth) > 1e-6) changedAxes.push('width')
  if (Math.abs(nextHeight - oldHeight) > 1e-6) changedAxes.push('height')
  if (changedAxes.length) {
    unbindNodeBindings(target, changedAxes)
    if (target.sizing && !target.sizing.absolute) {
      const parentMode = parentNode?.layout?.mode
      const inLayout = !!parentMode && parentMode !== 'none'
      for (const axis of changedAxes) {
        const mode = target.sizing[axis]
        if ((mode === 'fill' && inLayout) || mode === 'relative') {
          target.sizing[axis] = 'fixed'
          if (axis === 'width') delete target.sizing.widthRatio
          else delete target.sizing.heightRatio
        }
      }
    }
  }
  target.width = nextWidth
  target.height = nextHeight
  rebaseNodeLocalGeometryAnimations(draft, before, target)
}

/** All editable selected shapes in one vector-edit session, in selection order. */
export function vectorOverlayEntries(
  doc: DesignDocument,
  selection: readonly string[],
  topIds: ReadonlySet<string>,
  sketch: boolean,
): VectorOverlayEntry[] {
  const entries: VectorOverlayEntry[] = []
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  for (const id of selection) {
    const node = doc.nodes[id]
    if (!node || !topIds.has(id) || node.children.length || !isVectorEditableNode(node)) continue
    if (protectedNodeReason(doc, id, protectedScope) !== null) continue
    if (!canEnterOutlineEdit(node, doc) && !(sketch && editableInstancePath(doc, node))) continue
    try {
      const network = editablePointNetwork(node, sketch)
      entries.push({
        node: { ...node, network },
        vertices: vertexIndex(network),
        degrees: vectorVertexDegrees(network),
      })
    } catch (error) {
      void error
      continue
    }
  }
  return entries
}

/** Shapes and all editable descendants of selected groups enter vector editing together. */
export function collectVectorEditTargets(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ParentMap,
): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  const protectedScope = createProtectedNodeScope(doc, parents)
  const visit = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    const node = doc.nodes[id]
    if (!node || !node.visible || isEffectivelyLocked(doc, id, parents)) return
    if (protectedNodeReason(doc, id, protectedScope) !== null) return
    if (isVectorEditableNode(node) && !node.children.length && canEnterOutlineEdit(node, doc)) {
      result.push(id)
      return
    }
    if (node.kind === 'group' || node.graphic) node.children.forEach(visit)
  }
  selection.forEach(visit)
  return result
}

export function isOpenVectorNetwork(network: Network): boolean {
  if (!network.edges.length) return false
  const degree = new Map<string, number>()
  for (const edge of network.edges) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1)
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1)
  }
  return network.vertices.some(vertex => (degree.get(vertex.id) ?? 0) < 2)
}

export function selectionHasOpenVectorPath(
  doc: DesignDocument,
  selection: readonly string[],
  sketch: boolean,
): boolean {
  for (const id of selection) {
    const node = doc.nodes[id]
    if (!node || !isVectorEditableNode(node)) continue
    try {
      if (isOpenVectorNetwork(editablePointNetwork(node, sketch))) return true
    } catch (error) {
      void error
    }
  }
  return false
}

export function selectAllVectorAnchorIds(
  doc: DesignDocument,
  selection: readonly string[],
  sketch: boolean,
): string[] {
  const scoped = selection.length > 1
  const ids: string[] = []
  const seen = new Set<string>()
  for (const id of selection) {
    const node = doc.nodes[id]
    if (!node || !isVectorEditableNode(node)) continue
    try {
      for (const vertex of editablePointNetwork(node, sketch).vertices) {
        const key = scoped ? vectorVertexKey(id, vertex.id) : vertex.id
        if (seen.has(key)) continue
        seen.add(key)
        ids.push(key)
      }
    } catch (error) {
      void error
    }
  }
  return ids
}

/** Step Tab / Shift+Tab across every active editable vector layer in vector
 * edit mode, wrapping cleanly from the last anchor of layer i to the first
 * anchor of layer i+1 (and backwards with Shift+Tab). */
export function stepVectorEditAnchor(
  doc: DesignDocument,
  selection: readonly string[],
  topIds: ReadonlySet<string>,
  currentVertex: string | null | undefined,
  editingVertices: readonly string[] | undefined,
  step: 1 | -1,
  sketch: boolean,
): string | null {
  const overlays = vectorOverlayEntries(doc, selection, topIds, sketch)
  const scoped = selection.length > 1
  const pointIds: string[] = []
  const seen = new Set<string>()
  for (const entry of overlays) {
    for (const vertex of entry.node.network.vertices) {
      const key = scoped ? vectorVertexKey(entry.node.id, vertex.id) : vertex.id
      if (seen.has(key)) continue
      seen.add(key)
      pointIds.push(key)
    }
  }
  if (!pointIds.length) return null
  const activeKey = currentVertex ?? editingVertices?.[0] ?? ''
  let index = pointIds.indexOf(activeKey)
  if (index < 0 && activeKey) {
    const parsed = parseVectorVertexKey(activeKey)
    if (parsed.nodeId === undefined) {
      index = pointIds.findIndex(entry => parseVectorVertexKey(entry).vertexId === parsed.vertexId)
    }
  }
  const next = index < 0
    ? (step < 0 ? pointIds.length - 1 : 0)
    : (index + step + pointIds.length) % pointIds.length
  return pointIds[next] ?? null
}

export function vectorMarqueeSelection(
  doc: DesignDocument,
  selection: readonly string[],
  area: { x: number; y: number; width: number; height: number },
  options: { sketch: boolean; toggle: boolean; origin: readonly string[]; parents?: ParentMap },
): string[] {
  const scoped = selection.length > 1
  const inside = (point: Point) =>
    point.x >= area.x && point.y >= area.y &&
    point.x <= area.x + area.width && point.y <= area.y + area.height
  const hitIds: string[] = []
  const seen = new Set<string>()
  const verticesByNode = new Map<string, Set<string>>()
  for (const id of selection) {
    const node = doc.nodes[id]
    if (!node || !isVectorEditableNode(node) || node.children.length) continue
    try {
      const network = editablePointNetwork(node, options.sketch)
      const matrix = worldMatrix(doc, id, options.parents)
      if (!matrix.every(Number.isFinite)) continue
      if (scoped && options.toggle) verticesByNode.set(id, new Set(network.vertices.map(v => v.id)))
      for (const vertex of network.vertices) {
        const key = scoped ? vectorVertexKey(id, vertex.id) : vertex.id
        if (!inside(apply(matrix, vertex)) || seen.has(key)) continue
        seen.add(key)
        hitIds.push(key)
      }
    } catch (error) {
      void error
    }
  }
  if (!options.toggle) return hitIds
  const normalizedOrigin: string[] = []
  const seenOrigin = new Set<string>()
  const pushOrigin = (key: string) => {
    if (seenOrigin.has(key)) return
    seenOrigin.add(key)
    normalizedOrigin.push(key)
  }
  for (const entry of options.origin) {
    const parsed = parseVectorVertexKey(entry)
    if (scoped) {
      if (parsed.nodeId !== undefined) pushOrigin(entry)
      else {
        for (const [nodeId, vertexSet] of verticesByNode) {
          if (vertexSet.has(parsed.vertexId)) pushOrigin(vectorVertexKey(nodeId, parsed.vertexId))
        }
      }
    } else if (parsed.nodeId === undefined || parsed.nodeId === selection[0]) {
      pushOrigin(parsed.vertexId)
    }
  }
  const origin = new Set(normalizedOrigin)
  const hits = new Set(hitIds)
  return [
    ...normalizedOrigin.filter(id => !hits.has(id)),
    ...hitIds.filter(id => !origin.has(id)),
  ]
}

export function enterVectorEditForSelection(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || editor.state.selection.length <= 1) return false
  if (!commitPendingEdits(editor)) return false
  if (editor.readOnly || editor.state.busy || editor.interactionActive || editor.state.selection.length <= 1) return false
  if (isProtectedPage(editor.state.doc, editor.state.page)) return false
  const targets = collectVectorEditTargets(editor.state.doc, editor.state.selection, editor.parentMap())
  if (targets.length <= 1) return false
  editor.select(targets)
  editor.set({ tool: 'vector', editingVertex: null, editingVertices: [], editingHandle: null })
  return true
}

export function openPathMarqueeKey(
  editor: Editor,
  event: { code?: string; key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean },
  uiMode: 'figma' | 'sketch' | undefined,
  idle: boolean,
): boolean {
  return uiMode === 'sketch' && editor.state.tool === 'vector' && !event.repeat &&
    (event.code === 'KeyX' || event.key.toLowerCase() === 'x') &&
    !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
    idle && !editor.interactionActive && !editor.state.busy &&
    selectionHasOpenVectorPath(editor.state.doc, editor.state.selection, true)
}

export function applyVectorMarqueeRelease(
  editor: Editor,
  area: { x: number; y: number; width: number; height: number },
  options: { sketch: boolean; toggle: boolean; origin: readonly string[]; passed: boolean },
) {
  if (!options.passed) {
    if (!options.toggle) editor.set({ editingVertex: null, editingVertices: [], editingHandle: null })
    return
  }
  const next = vectorMarqueeSelection(editor.state.doc, editor.state.selection, area, {
    sketch: options.sketch, toggle: options.toggle, origin: options.origin,
  })
  editor.set({ editingVertex: next[0] ?? null, editingVertices: next, editingHandle: null })
}

export function previewVectorInsertStart(editor: Editor, drag: Drag | null | undefined, nodeId: string | undefined) {
  const node = drag?.node
  if (drag?.kind !== 'insert' || !node || !drag.insertSplit || !nodeId) return
  editor.preview({ [nodeId]: pointNetworkPatch(node, drag.insertSplit) })
}

export function finishVectorInsertDrag(editor: Editor, drag: Drag): boolean {
  if (drag.kind !== 'insert' || !drag.node) return false
  const layerId = drag.node.id
  const network = drag.insertNetwork ?? drag.insertSplit
  const vertexId = drag.insertVertex
  editor.cancel()
  if (!network || !vertexId) return false
  const committed = commitSketchEdgeInsert(editor, layerId, network, vertexId)
  if (committed) editor.set({ editingHandle: null })
  return committed
}

export function resolveVectorClickSelection(
  selection: readonly string[],
  editingVertices: readonly string[] | undefined,
  editingVertex: string | null | undefined,
  nodeId: string,
  vertexId: string,
  shiftKey: boolean,
): { primary: string; vertices: string[] } {
  const key = formatVectorVertexSelectionKey(selection, nodeId, vertexId)
  const existing = selectedVectorVertexEntries(editingVertices, editingVertex)
  if (existing.includes(key)) return { primary: key, vertices: [...existing] }
  if (shiftKey) return { primary: key, vertices: [...new Set([...existing, key])] }
  return { primary: key, vertices: [key] }
}

export function setVectorStartSelection(
  editor: Editor,
  kind: Drag['kind'] | undefined,
  vertex: string | undefined,
  vertices: string[] | undefined,
  nodeId: string | undefined,
  edgeId: string | undefined,
  control: 'c1' | 'c2' | undefined,
) {
  if (vertex) {
    const primary = nodeId ? formatVectorVertexSelectionKey(editor.state.selection, nodeId, vertex) : vertex
    editor.set({ editingVertex: primary, editingVertices: vertices || [primary], editingHandle: null })
  } else if (kind === 'handle' && nodeId && edgeId && control) editor.set({ editingHandle: { nodeId, edgeId, control } })
  else if (kind !== 'handle' && editor.state.editingHandle) editor.set({ editingHandle: null })
}

function selectionHasLockedNode(editor: Editor): boolean {
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  return editor.selectionSplitsLocked() || editor.state.selection.some(id => isEffectivelyLocked(doc, id, parents))
}

export function applySketchAnchorMode(
  editor: Editor,
  vertices: readonly string[],
  mode: CurveMode | undefined,
  expectedLayer: string | undefined,
  blocked: boolean,
) {
  if (!vertices.length || blocked || editor.readOnly) return
  const { page, selection } = editor.state
  const session = editor.sessionGeneration
  if (!commitPendingEdits(editor) || editor.sessionGeneration !== session || editor.state.page !== page ||
      interfacePreference.getSnapshot().uiMode !== 'sketch' || editor.state.tool !== 'vector' ||
      editor.state.busy || editor.interactionActive) return
  if (selectionHasLockedNode(editor)) return
  const doc = editor.state.doc
  if (isProtectedPage(doc, page)) return
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  try {
    const top = new Set(editor.topSelection())
    if (expectedLayer === undefined && selection.length > 1) {
      const updates: { id: string; network: Network }[] = []
      for (const id of selection) {
        const node = doc.nodes[id]
        if (!node || !top.has(id) || !canMutateVectorNode(doc, node, parents, protectedScope, true)) continue
        const targetIds = vertexIdsForNode(vertices, id)
        if (!targetIds.length) continue
        const network = editablePointNetwork(node, true)
        if (changeCurveModes(network, targetIds, mode)) updates.push({ id, network })
      }
      if (!updates.length) return
      const label = VECTOR_EDIT_UNDO_LABELS.changeMode[interfacePreference.getSnapshot().locale]
      editor.change(label, draft => {
        for (const update of updates) {
          const target = draft.nodes[update.id]
          if (target) Object.assign(target, pointNetworkPatch(target, update.network))
        }
      })
      return
    }
    const id = expectedLayer ?? selection[0]
    if (!id || !selection.includes(id) || !top.has(id) ||
        !editor.state.selection.includes(id)) return
    const layer = doc.nodes[id]
    if (!canMutateVectorNode(doc, layer, parents, protectedScope, true)) return
    const targetIds = vertexIdsForNode(vertices, id)
    if (!targetIds.length) return
    const network = editablePointNetwork(layer, true)
    if (changeCurveModes(network, targetIds, mode))
      editor.update([id], node => Object.assign(node, pointNetworkPatch(node, network)), VECTOR_EDIT_UNDO_LABELS.changeMode[interfacePreference.getSnapshot().locale])
  } catch (error) {
    const message = String(error)
    editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
  }
}

function cleanupVectorDeletionReferences(beforeDoc: DesignDocument, draft: DesignDocument, beforeParents: ParentMap) {
  const removed = new Set<string>()
  for (const id of Object.keys(beforeDoc.nodes)) {
    if (!draft.nodes[id]) removed.add(id)
  }
  if (!removed.size) return
  for (const candidate of Object.values(draft.nodes)) {
    const conn = candidate.connector
    if (!conn) continue
    for (const side of ['from', 'to'] as const) {
      const ep = conn[side]
      if (!ep.nodeId || !removed.has(ep.nodeId)) continue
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
  if (draft.reviews?.length) {
    draft.reviews = draft.reviews.filter(
      review => !(review.kind === 'annotation' && review.nodeId && removed.has(review.nodeId)),
    )
    for (const review of draft.reviews) {
      if (!review.nodeId || !removed.has(review.nodeId)) continue
      if (beforeDoc.nodes[review.nodeId]) {
        review.position = apply(worldMatrix(beforeDoc, review.nodeId, beforeParents), review.position)
      }
      delete review.nodeId
    }
  }
  pruneAnimations(draft)
  cleanupDeletedPatternSources(draft, removed)
  pruneDeletedTextPathSources(draft, removed)
  cleanupDeletedNodeMetadata(draft, removed)
  pruneDevMeasures(draft)
  prunePrototypeReferences(beforeDoc, draft)
  pruneDeletedSliceIncludedLayerIds(draft, removed, beforeDoc)
}

function removeDeletedVerticesFromNetwork(network: Network, vertices: ReadonlySet<string>) {
  network.vertices = network.vertices.filter(p => !vertices.has(p.id))
  network.edges = network.edges.filter(e => !vertices.has(e.from) && !vertices.has(e.to))
  pruneCurveModes(network)
  if (network.filledFaces) {
    const edges = new Set(network.edges.map(edge => edge.id))
    network.filledFaces = network.filledFaces.filter(face => face.every(id => edges.has(id)))
  }
}

/** Delete selected anchors in single- or multi-layer vector edit. Respects
 * layer-scoped keys so identical vertex IDs never leak across copied layers,
 * and deletes any layer whose vertices are exhausted instead of leaving
 * zero-vertex ghost vectors (#6545). */
export function deleteSelectedVectorVertices(
  editor: Editor,
  mode: 'figma' | 'sketch',
  dispatchDelete: () => void,
): void {
  if (editor.readOnly || selectionHasLockedNode(editor)) return
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const top = editor.topSelection()
  const sketch = mode === 'sketch'
  if (!top.length || top.some(id => !canMutateVectorNode(doc, doc.nodes[id], parents, protectedScope, sketch))) return
  if (sketch && deleteSketchInteriorAnchor(editor)) return
  const entries = selectedVectorVertexEntries(editor.state.editingVertices, editor.state.editingVertex)
  if (!entries.length) return
  const toRemove: string[] = []
  const toUpdate: { id: string; vertices: Set<string> }[] = []
  for (const id of top) {
    const node = doc.nodes[id]
    if (!canMutateVectorNode(doc, node, parents, protectedScope, sketch)) continue
    const targetIds = vertexIdsForNode(entries, id)
    if (!targetIds.length) continue
    let network: Network
    try { network = editablePointNetwork(node, sketch) }
    catch (error) { void error; continue }
    const targetSet = new Set(targetIds)
    if (!network.vertices.some(vertex => targetSet.has(vertex.id))) continue
    const anchors = selectAllVectorAnchors(node, sketch)
    const removesEveryVertex =
      (!!anchors && anchors.length > 0 && anchors.every(vertex => targetSet.has(vertex))) ||
      network.vertices.every(vertex => targetSet.has(vertex.id)) ||
      (sketch && sketchDeletionLeavesNoEdge(node, targetSet))
    if (removesEveryVertex) {
      if (node.instanceOrigin) continue
      toRemove.push(id)
    } else {
      toUpdate.push({ id, vertices: targetSet })
    }
  }
  if (!toRemove.length && !toUpdate.length) {
    editor.set({ editingVertex: null, editingVertices: [], editingHandle: null })
    return
  }
  // Removing every anchor across the entire selection delegates to the standard
  // delete command so Sketch instance confirmation and delete guards apply.
  if (toRemove.length > 0 && !toUpdate.length && toRemove.length === editor.state.selection.length && !editor.selectionSplitsLocked()) {
    editor.set({ editingVertex: null, editingVertices: [], editingHandle: null })
    dispatchDelete()
    return
  }
  if (toRemove.length > 0) {
    if (editor.selectionSplitsLocked()) return
    const removedSet = new Set(toRemove)
    const remainingSelection = editor.state.selection.filter(id => !removedSet.has(id))
    const deleteLabel = VECTOR_EDIT_UNDO_LABELS.deletePoint[interfacePreference.getSnapshot().locale]
    const result = editor.change(deleteLabel, draft => {
      const draftParents = allParents(draft)
      for (const entry of toUpdate) {
        const target = draft.nodes[entry.id]
        if (!target) continue
        const network = cloneValue(target.network ?? editablePointNetwork(target, sketch))
        removeDeletedVerticesFromNetwork(network, entry.vertices)
        const parentId = draftParents.get(entry.id)
        applyNormalizedVectorNetwork(draft, target, network, parentId ? draft.nodes[parentId] : undefined)
      }
      const rawMetadata = draft.designSystem?.sketchContainers?.nodeMetadata
      const nodeMetadata = rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)
        ? (rawMetadata as Record<string, unknown>) : undefined
      const deleted = new Set<string>()
      const del = (id: string) => {
        if (deleted.has(id)) return
        deleted.add(id)
        draft.nodes[id]?.children.forEach(del)
        delete draft.nodes[id]
        if (nodeMetadata && id in nodeMetadata) delete nodeMetadata[id]
      }
      const byParent = new Map<string, { list: string[]; drop: Set<string> }>()
      for (const id of toRemove) {
        if (!draft.nodes[id] || isEffectivelyLocked(draft, id, draftParents)) continue
        releaseSlotRoot(draft, id)
        const parentId = draftParents.get(id)
        const list = draft.nodes[parentId || '']?.children || draft.pages.find(page => page.id === parentId)?.children
        if (list && parentId) {
          const group = byParent.get(parentId)
          if (group) group.drop.add(id)
          else byParent.set(parentId, { list, drop: new Set([id]) })
        }
        del(id)
      }
      for (const { list, drop } of byParent.values()) list.splice(0, list.length, ...list.filter(id => !drop.has(id)))
      pruneEmptyGroups(draft, draftParents, byParent.keys())
      cleanupVectorDeletionReferences(doc, draft, parents)
    }, remainingSelection)
    if (result.status !== 'rejected') {
      editor.set({
        ...(remainingSelection.length ? {} : { tool: 'select' as const }),
        editingVertex: null,
        editingVertices: [],
        editingHandle: null,
      })
    }
    return
  }
  const byNode = new Map(toUpdate.map(entry => [entry.id, entry.vertices]))
  const deleteLabel = VECTOR_EDIT_UNDO_LABELS.deletePoint[interfacePreference.getSnapshot().locale]
  const result = editor.update(
    toUpdate.map(entry => entry.id),
    (n, draft) => {
      const targetSet = byNode.get(n.id)
      if (!targetSet) return
      const network = cloneValue(n.network ?? editablePointNetwork(n, sketch))
      removeDeletedVerticesFromNetwork(network, targetSet)
      const parentId = parents.get(n.id)
      applyNormalizedVectorNetwork(draft, n, network, parentId ? draft.nodes[parentId] : undefined)
    },
    deleteLabel,
  )
  if (result?.status !== 'rejected') editor.set({ editingVertex: null, editingVertices: [], editingHandle: null })
}

/** Nudge only the layers and vertex IDs actually addressed by the current
 * layer-scoped selection (#6545). */
export function nudgeSelectedVectorVertices(editor: Editor, dx: number, dy: number, sketch: boolean): void {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return
  if (editor.readOnly || editor.state.busy || selectionHasLockedNode(editor)) return
  if (!keyboardNudgeActive(editor)) {
    if (editor.interactionActive || !commitPendingEdits(editor)) return
    if (editor.readOnly || editor.state.busy || editor.interactionActive || selectionHasLockedNode(editor)) return
  }
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return
  const entries = selectedVectorVertexEntries(editor.state.editingVertices, editor.state.editingVertex)
  if (!entries.length) return
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const targets = new Map<string, string[]>()
  for (const id of editor.topSelection()) {
    const node = doc.nodes[id]
    if (!canMutateVectorNode(doc, node, parents, protectedScope, sketch)) continue
    const ids = vertexIdsForNode(entries, id)
    if (ids.length) targets.set(id, ids)
  }
  if (!targets.size) return
  const nudgeLabel = VECTOR_EDIT_UNDO_LABELS.nudgePoint[interfacePreference.getSnapshot().locale]
  editor.update([...targets.keys()], (n, draft) => {
    const inv = safeInverseMatrix(worldMatrix(doc, n.id, parents))
    const ids = targets.get(n.id)
    if (!inv || !ids?.length) return
    const delta = { x: inv[0] * dx + inv[2] * dy, y: inv[1] * dx + inv[3] * dy }
    const base = n.network ?? editablePointNetwork(n, sketch)
    const moved = translateVertices(base, ids, delta)
    const parentId = parents.get(n.id)
    applyNormalizedVectorNetwork(draft, n, moved, parentId ? draft.nodes[parentId] : undefined)
  }, nudgeLabel)
}

export function retractSelectedVectorHandle(editor: Editor): boolean {
  const handle = editor.state.editingHandle
  if (!handle || editor.readOnly || editor.state.busy || editor.interactionActive || editor.state.tool !== 'vector') return false
  if (selectionHasLockedNode(editor)) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
  const layer = doc.nodes[handle.nodeId]
  if (!layer || !editor.state.selection.includes(handle.nodeId)) return false
  if (!canMutateVectorNode(doc, layer, parents, protectedScope, sketch)) return false
  let network: Network
  try {
    network = layer.network
      ? structuredClone(layer.network)
      : editablePointNetwork(layer, sketch)
  } catch (error) {
    void error
    return false
  }
  const edge = network.edges.find(edge => edge.id === handle.edgeId)
  if (!edge || !edge[handle.control]) {
    editor.set({ editingHandle: null })
    return false
  }
  const anchorId = handle.control === 'c1' ? edge.from : edge.to
  delete edge[handle.control]
  if (network.curveModes && Object.hasOwn(network.curveModes, anchorId)) {
    const modes = { ...network.curveModes }
    delete modes[anchorId]
    if (Object.keys(modes).length) network.curveModes = modes
    else delete network.curveModes
  }
  const selected = selectedVectorVertexEntries(editor.state.editingVertices, editor.state.editingVertex)
  const committed = editor.updatePointNetwork(
    handle.nodeId,
    network,
    selected,
    VECTOR_EDIT_UNDO_LABELS.retractHandle[interfacePreference.getSnapshot().locale],
  )
  if (committed) editor.set({ editingHandle: null })
  return committed
}
