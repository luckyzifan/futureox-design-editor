import type { Drag } from './canvas-types'
import { editablePointNetwork } from './editable-network'
import type { Editor } from './engine'
import { apply, vertexIndex, worldMatrix, type ParentMap } from './geometry'
import { interfacePreference } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import type { CurveMode, DesignDocument, DesignNode, Network, Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { changeCurveModes } from './pen-geometry'
import { commitSketchEdgeInsert } from './sketch-path-commands'
import { isVectorEditableNode, vectorVertexDegrees } from './vector-editing-depth'
import { pointNetworkPatch } from './vector-point-corners'

export type VectorOverlayEntry = {
  node: DesignNode & { network: Network }
  vertices?: ReturnType<typeof vertexIndex>
  degrees?: ReadonlyMap<string, number>
}

/** All editable selected shapes in one vector-edit session, in selection order. */
export function vectorOverlayEntries(
  doc: DesignDocument,
  selection: readonly string[],
  topIds: ReadonlySet<string>,
  sketch: boolean,
): VectorOverlayEntry[] {
  const entries: VectorOverlayEntry[] = []
  for (const id of selection) {
    const node = doc.nodes[id]
    if (!node || !topIds.has(id) || node.children.length || !isVectorEditableNode(node)) continue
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
  const visit = (id: string) => {
    if (seen.has(id)) return
    const node = doc.nodes[id]
    if (!node || !node.visible || isEffectivelyLocked(doc, id, parents)) return
    if (isVectorEditableNode(node) && !node.children.length && !node.instanceOrigin) {
      seen.add(id)
      result.push(id)
      return
    }
    if (node.kind === 'group' || node.kind === 'graphic') node.children.forEach(visit)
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
  const ids: string[] = []
  const seen = new Set<string>()
  for (const id of selection) {
    const node = doc.nodes[id]
    if (!node || !isVectorEditableNode(node)) continue
    try {
      for (const vertex of editablePointNetwork(node, sketch).vertices) {
        if (seen.has(vertex.id)) continue
        seen.add(vertex.id)
        ids.push(vertex.id)
      }
    } catch (error) {
      void error
    }
  }
  return ids
}

export function vectorMarqueeSelection(
  doc: DesignDocument,
  selection: readonly string[],
  area: { x: number; y: number; width: number; height: number },
  options: { sketch: boolean; toggle: boolean; origin: readonly string[]; parents?: ParentMap },
): string[] {
  const inside = (point: Point) =>
    point.x >= area.x && point.y >= area.y &&
    point.x <= area.x + area.width && point.y <= area.y + area.height
  const hitIds: string[] = []
  const seen = new Set<string>()
  for (const id of selection) {
    const node = doc.nodes[id]
    if (!node || !isVectorEditableNode(node) || node.children.length) continue
    try {
      const network = editablePointNetwork(node, options.sketch)
      const matrix = worldMatrix(doc, id, options.parents)
      for (const vertex of network.vertices) {
        if (!inside(apply(matrix, vertex)) || seen.has(vertex.id)) continue
        seen.add(vertex.id)
        hitIds.push(vertex.id)
      }
    } catch (error) {
      void error
    }
  }
  if (!options.toggle) return hitIds
  const origin = new Set(options.origin)
  const hits = new Set(hitIds)
  return [
    ...options.origin.filter(id => !hits.has(id)),
    ...hitIds.filter(id => !origin.has(id)),
  ]
}

export function enterVectorEditForSelection(editor: Editor): boolean {
  if (editor.state.selection.length <= 1) return false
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

export function setVectorStartSelection(
  editor: Editor,
  kind: Drag['kind'] | undefined,
  vertex: string | undefined,
  vertices: string[] | undefined,
  nodeId: string | undefined,
  edgeId: string | undefined,
  control: 'c1' | 'c2' | undefined,
) {
  if (vertex) editor.set({ editingVertex: vertex, editingVertices: vertices || [vertex], editingHandle: null })
  else if (kind === 'handle' && nodeId && edgeId && control) editor.set({ editingHandle: { nodeId, edgeId, control } })
  else if (kind !== 'handle' && editor.state.editingHandle) editor.set({ editingHandle: null })
}

export function applySketchAnchorMode(
  editor: Editor,
  vertices: readonly string[],
  mode: CurveMode | undefined,
  expectedLayer: string | undefined,
  blocked: boolean,
) {
  if (!vertices.length || blocked) return
  const { page, selection } = editor.state
  const session = editor.sessionGeneration
  if (!commitPendingEdits(editor) || editor.sessionGeneration !== session || editor.state.page !== page ||
      interfacePreference.getSnapshot().uiMode !== 'sketch' || editor.state.tool !== 'vector' ||
      editor.state.busy || editor.interactionActive) return
  try {
    if (expectedLayer === undefined && selection.length > 1) {
      const updates: { id: string; network: Network }[] = []
      for (const id of selection) {
        const node = editor.state.doc.nodes[id]
        if (!node || !editor.topSelection().includes(id)) continue
        const network = editablePointNetwork(node, true)
        if (changeCurveModes(network, vertices, mode)) updates.push({ id, network })
      }
      if (!updates.length) return
      editor.change('修改矢量锚点类型', draft => {
        for (const update of updates) {
          const target = draft.nodes[update.id]
          if (target) Object.assign(target, pointNetworkPatch(target, update.network))
        }
      })
      return
    }
    const id = expectedLayer ?? selection[0]
    if (!id || !selection.includes(id) || !editor.topSelection().includes(id) ||
        !editor.state.selection.includes(id)) return
    const network = editablePointNetwork(editor.state.doc.nodes[id], true)
    if (changeCurveModes(network, vertices, mode))
      editor.update([id], node => Object.assign(node, pointNetworkPatch(node, network)), '修改矢量锚点类型')
  } catch (error) {
    const message = String(error)
    editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
  }
}

export function retractSelectedVectorHandle(editor: Editor): boolean {
  const handle = editor.state.editingHandle
  if (!handle || editor.state.busy || editor.interactionActive || editor.state.tool !== 'vector') return false
  const layer = editor.state.doc.nodes[handle.nodeId]
  if (!layer || !editor.state.selection.includes(handle.nodeId)) return false
  let network: Network
  try {
    network = layer.network
      ? structuredClone(layer.network)
      : editablePointNetwork(layer, interfacePreference.getSnapshot().uiMode === 'sketch')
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
  const selected = editor.state.editingVertices?.length
    ? editor.state.editingVertices
    : editor.state.editingVertex
      ? [editor.state.editingVertex]
      : []
  const committed = editor.updatePointNetwork(handle.nodeId, network, selected, '收回贝塞尔手柄')
  if (committed) editor.set({ editingHandle: null })
  return committed
}
