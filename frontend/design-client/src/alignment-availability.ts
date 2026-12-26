import type { Editor } from './engine'
import { SelectionCommandError, selectionCommandAdmission } from './commands/selection-command'
import { commitPendingEdits } from './pending-edits'
import { arrangePatches } from './align-engine'
import { editablePointNetwork } from './editable-network'
import { apply, inverse, worldMatrix } from './geometry'
import { interactivePath } from './selection-hierarchy'
import { sketchDistributionPrompt } from './sketch-distribution'
import { defaultSizing, type Matrix, type Network, type Point, type Vertex } from './model'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { interfacePreference } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { isVectorEditableNode } from './vector-editing-depth'
import { pointNetworkPatch } from './vector-point-corners'
import { selectedVectorVertexEntries, vectorVertexKey, vertexIdsForNode } from './vector-vertex-key'

export const alignmentCommands = {
  'align-left': { axis: 'x', mode: 'start', label: ['左对齐', 'Align Left'] },
  'align-horizontal-center': { axis: 'x', mode: 'center', label: ['水平居中', 'Align Horizontal Center'] },
  'align-right': { axis: 'x', mode: 'end', label: ['右对齐', 'Align Right'] },
  'align-top': { axis: 'y', mode: 'start', label: ['顶部对齐', 'Align Top'] },
  'align-vertical-center': { axis: 'y', mode: 'center', label: ['垂直居中', 'Align Vertical Center'] },
  'align-bottom': { axis: 'y', mode: 'end', label: ['底部对齐', 'Align Bottom'] },
  'distribute-horizontal': { axis: 'x', mode: 'distribute', label: ['水平分布', 'Distribute Horizontally'] },
  'distribute-vertical': { axis: 'y', mode: 'distribute', label: ['垂直分布', 'Distribute Vertically'] },
} as const
export const sketchFrameAlignments = {
  'align-left-in-frame': 'align-left',
  'align-horizontal-center-in-frame': 'align-horizontal-center',
  'align-right-in-frame': 'align-right',
  'align-top-in-frame': 'align-top',
  'align-vertical-center-in-frame': 'align-vertical-center',
  'align-bottom-in-frame': 'align-bottom',
} as const
export type SketchFrameAlignmentCommand = keyof typeof sketchFrameAlignments
export const sketchFrameAlignmentIds = Object.keys(sketchFrameAlignments) as SketchFrameAlignmentCommand[]
export function isSketchFrameAlignment(command: string): command is SketchFrameAlignmentCommand {
  return Object.hasOwn(sketchFrameAlignments, command)
}

export type AlignmentCommand = keyof typeof alignmentCommands
export const alignmentCommandIds = Object.keys(alignmentCommands) as AlignmentCommand[]
export function isAlignmentCommand(command: string): command is AlignmentCommand {
  return Object.hasOwn(alignmentCommands, command)
}

type VectorAnchorTarget = {
  nodeId: string
  ids: string[]
  network: Network
  inverse: Matrix
}
type VectorAnchorSelection = { ids: string[]; targets: VectorAnchorTarget[]; count: number }

function selectionEditBlocked(editor: Editor): boolean {
  const { doc, page, selection, busy } = editor.state
  if (busy || editor.interactionActive || editor.readOnly) return true
  if (isProtectedPage(doc, page)) return true
  if (!selection.length) return false
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  return selection.some(id => protectedNodeReason(doc, id, scope) !== null)
}

function vectorAnchorSelection(editor: Editor): VectorAnchorSelection | undefined {
  const { doc, selection, tool, editingVertex, editingVertices } = editor.state
  if (selectionEditBlocked(editor) || tool !== 'vector' || !selection.length || editor.selectionSplitsLocked()) return
  const requested = [...new Set(selectedVectorVertexEntries(editingVertices, editingVertex))]
  if (!requested.length) return
  const top = new Set(editor.topSelection())
  const parents = editor.parentMap(doc)
  const targets: VectorAnchorTarget[] = []
  const ids: string[] = []
  let count = 0
  for (const nodeId of selection) {
    const node = doc.nodes[nodeId]
    if (!node || !top.has(nodeId) || !isVectorEditableNode(node) || node.children.length) continue
    let network: Network
    try { network = editablePointNetwork(node, false) } catch (error) { void error; continue }
    const nodeRequested = new Set(vertexIdsForNode(requested, nodeId))
    const present = network.vertices.map(vertex => vertex.id).filter(id => nodeRequested.has(id))
    if (!present.length) continue
    let matrix: Matrix
    let inv: Matrix
    try {
      matrix = worldMatrix(doc, nodeId, parents)
      inv = inverse(matrix)
    } catch (error) { void error; continue }
    if (!matrix.every(Number.isFinite) || !inv.every(Number.isFinite)) continue
    targets.push({ nodeId, ids: present, network, inverse: inv })
    for (const id of present) {
      const key = selection.length > 1 ? vectorVertexKey(nodeId, id) : id
      if (!ids.includes(key)) ids.push(key)
      count++
    }
  }
  return { ids, targets, count }
}

function alignVectorAnchors(editor: Editor, selection: VectorAnchorSelection, axis: 'x' | 'y', mode: 'start' | 'center' | 'end' | 'distribute'): boolean {
  if (mode === 'distribute' ? selection.count < 3 : selection.count < 2) return false
  const entries = selection.targets.map(target => ({
    nodeId: target.nodeId,
    network: structuredClone(target.network),
    inverse: target.inverse,
    ids: new Set(target.ids),
  }))
  const anchors: { network: Network; inverse: Matrix; vertex: Vertex; world: Point }[] = []
  const parents = editor.parentMap()
  for (const entry of entries) {
    const matrix = worldMatrix(editor.state.doc, entry.nodeId, parents)
    for (const vertex of entry.network.vertices) {
      if (!entry.ids.has(vertex.id)) continue
      anchors.push({ network: entry.network, inverse: entry.inverse, vertex, world: apply(matrix, vertex) })
    }
  }
  if (mode === 'distribute' ? anchors.length < 3 : anchors.length < 2) return false
  const targets = new Map<Vertex, number>()
  if (mode === 'distribute') {
    const ordered = [...anchors].sort((a, b) =>
      a.world[axis] - b.world[axis] || a.vertex.id.localeCompare(b.vertex.id) ||
      (a.world.x - b.world.x) || (a.world.y - b.world.y))
    const first = ordered[0].world[axis], last = ordered[ordered.length - 1].world[axis]
    const step = (last - first) / (ordered.length - 1)
    for (let index = 1; index < ordered.length - 1; index++) {
      targets.set(ordered[index].vertex, first + step * index)
    }
  } else {
    const values = anchors.map(anchor => anchor.world[axis])
    const min = Math.min(...values), max = Math.max(...values)
    const target = mode === 'start' ? min : mode === 'end' ? max : (min + max) / 2
    for (const anchor of anchors) targets.set(anchor.vertex, target)
  }
  let changed = false
  for (const anchor of anchors) {
    const target = targets.get(anchor.vertex)
    if (target === undefined) continue
    const targetWorld = { ...anchor.world, [axis]: target }
    const local = apply(anchor.inverse, targetWorld)
    const dx = local.x - anchor.vertex.x, dy = local.y - anchor.vertex.y
    if (Math.abs(dx) <= 1e-9 && Math.abs(dy) <= 1e-9) continue
    anchor.vertex.x = local.x
    anchor.vertex.y = local.y
    changed = true
    for (const edge of anchor.network.edges) {
      if (edge.from === anchor.vertex.id && edge.c1) { edge.c1.x += dx; edge.c1.y += dy }
      if (edge.to === anchor.vertex.id && edge.c2) { edge.c2.x += dx; edge.c2.y += dy }
    }
  }
  if (!changed) return false
  const label = mode === 'distribute' ? '分布矢量锚点' : '对齐矢量锚点'
  if (entries.length === 1) return editor.updatePointNetwork(entries[0].nodeId, entries[0].network, selection.ids, label)
  const result = editor.change(label, draft => {
    for (const entry of entries) {
      const target = draft.nodes[entry.nodeId]
      if (!target) continue
      if (target.kind !== 'vector' || target.vectorGeometry) Object.assign(target, pointNetworkPatch(target, entry.network))
      else target.network = entry.network
    }
  }, undefined, entries.map(entry => entry.nodeId))
  return result.status === 'committed'
}

function sketchStackItem(editor: Editor) {
  if (interfacePreference.getSnapshot().uiMode !== 'sketch' || selectionEditBlocked(editor)) return
  const { doc, selection } = editor.state
  if (selection.length !== 1) return
  const child = doc.nodes[selection[0]]
  if (!child) return
  const parents = editor.parentMap(doc)
  if (child.instanceOrigin || isEffectivelyLocked(doc, child.id, parents)) return
  const parent = doc.nodes[parents.get(child.id) ?? '']
  if (!parent?.layout || (parent.layout.mode !== 'horizontal' && parent.layout.mode !== 'vertical')) return
  if (child.sizing?.absolute || child.kind === 'slice') return
  return { child, parent }
}

/** The toolbar and Inspector expose the same existing parent/selection alignment contract. */
export function alignmentAvailability(editor: Editor) {
  if (selectionEditBlocked(editor)) return { align: false, distribute: false }
  const { doc, selection } = editor.state, parents = editor.parentMap()
  const anchors = vectorAnchorSelection(editor)
  if (anchors) return {
    align: anchors.count >= 2,
    distribute: anchors.count >= 3,
  }
  const stack = sketchStackItem(editor)
  return {
    align: !!stack || selectionCommandAdmission(doc, selection, 'align', parents).ok,
    distribute: selectionCommandAdmission(doc, selection, 'distribute', parents).ok,
  }
}
export function alignSelection(editor: Editor, axis: 'x' | 'y', mode: 'start' | 'center' | 'end' | 'distribute', toTopLevelFrame = false) {
  editor.setLiveArrangement(null)
  if (selectionEditBlocked(editor)) return
  if (!commitPendingEdits(editor)) return
  const anchors = vectorAnchorSelection(editor)
  if (anchors) {
    if (!toTopLevelFrame) alignVectorAnchors(editor, anchors, axis, mode)
    return
  }
  if (!toTopLevelFrame && mode !== 'distribute') {
    const stack = sketchStackItem(editor)
    if (stack) {
      const crossAxis = stack.parent.layout?.mode === 'horizontal' ? 'y' : 'x'
      if (axis === crossAxis) {
        editor.updateProperties([stack.child.id], target => {
          target.sizing = { ...defaultSizing(), ...target.sizing, alignSelf: mode }
        }, '修改层叠对齐')
      }
      return
    }
  }
  if (!toTopLevelFrame && !alignmentAvailability(editor)[mode === 'distribute' ? 'distribute' : 'align']) return
  editor.align(axis, mode, toTopLevelFrame, mode === 'distribute' ? sketchDistributionPrompt(editor) : undefined)
}

export function canTidySelection(editor: Editor) {
  if (selectionEditBlocked(editor)) return false
  const { doc, page, selection } = editor.state
  const parents = editor.parentMap(doc)
  return selectionCommandAdmission(doc, selection, 'tidy', parents).ok && selection.every(id => !doc.nodes[id]?.instanceOrigin &&
    interactivePath(doc, page, id, false, parents).length > 0)
}

function tidyPatches(editor: Editor) {
  const { doc, page, selection } = editor.state
  return canTidySelection(editor) ? arrangePatches(doc, page, selection, 'tidy') : null
}

export function previewTidy(editor: Editor) {
  if (selectionEditBlocked(editor)) {
    editor.setLiveArrangement(null)
    return
  }
  showArrangementPreview(editor, tidyPatches(editor))
}

function showArrangementPreview(editor: Editor, patches: NonNullable<Editor['liveArrangement']>['patches'] | null) {
  const { doc, page, selection, alignmentReference } = editor.state
  editor.setLiveArrangement(patches && Object.keys(patches).length ? {
    document: doc, page, selection, reference: alignmentReference, session: editor.sessionGeneration, patches,
  } : null)
}

export function previewAlignment(editor: Editor, axis: 'x' | 'y', mode: 'start' | 'center' | 'end' | 'distribute', toTopLevelFrame = false) {
  if (selectionEditBlocked(editor)) {
    editor.setLiveArrangement(null)
    return
  }
  if (vectorAnchorSelection(editor)) {
    editor.setLiveArrangement(null)
    return
  }
  if (!toTopLevelFrame && mode !== 'distribute' && sketchStackItem(editor)) {
    editor.setLiveArrangement(null)
    return
  }
  if (!toTopLevelFrame && !alignmentAvailability(editor)[mode === 'distribute' ? 'distribute' : 'align']) {
    editor.setLiveArrangement(null)
    return
  }
  try {
    const plan = editor.selectionAlignmentPlan(axis, mode, toTopLevelFrame)
    showArrangementPreview(editor, Object.fromEntries(plan.patches.map(({ id, transform }) => [id, { transform }])))
  } catch (error) {
    if (!(error instanceof SelectionCommandError)) throw error
    editor.setLiveArrangement(null)
  }
}

export function tidySelection(editor: Editor) {
  editor.setLiveArrangement(null)
  if (selectionEditBlocked(editor)) return
  if (!commitPendingEdits(editor)) return
  const patches = tidyPatches(editor)
  if (patches) editor.change('整理图层', draft => {
    for (const [id, patch] of Object.entries(patches)) {
      const target = draft.nodes[id]
      if (!target) continue
      if (target.repeat) target.repeat = repeatAfterLocalTransform(target.transform, patch.transform, target.repeat)
      target.transform = patch.transform
    }
  })
}
