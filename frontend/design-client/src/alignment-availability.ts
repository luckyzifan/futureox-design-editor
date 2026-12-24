import type { Editor } from './engine'
import { SelectionCommandError, selectionCommandAdmission } from './commands/selection-command'
import { commitPendingEdits } from './pending-edits'
import { arrangePatches } from './align-engine'
import { editablePointNetwork } from './editable-network'
import { interactivePath } from './selection-hierarchy'
import { sketchDistributionPrompt } from './sketch-distribution'
import { defaultSizing, type Network } from './model'
import { interfacePreference } from './interface-preference'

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

type VectorAnchorSelection = { nodeId: string; ids: string[]; network: Network }

function vectorAnchorSelection(editor: Editor): VectorAnchorSelection | undefined {
  const { doc, selection, tool, busy, editingVertex, editingVertices } = editor.state
  if (busy || editor.interactionActive || tool !== 'vector' || selection.length !== 1 || editor.selectionSplitsLocked()) return
  const node = doc.nodes[selection[0]]
  if (!node) return
  const requested = editingVertices?.length ? editingVertices : editingVertex ? [editingVertex] : []
  const ids = [...new Set(requested)]
  if (ids.length < 2) return
  let network: Network
  try { network = editablePointNetwork(node, false) } catch { return }
  const valid = new Set(network.vertices.map(vertex => vertex.id))
  const present = ids.filter(id => valid.has(id))
  if (present.length < 2) return
  return { nodeId: node.id, ids: present, network }
}

function alignVectorAnchors(editor: Editor, selection: VectorAnchorSelection, axis: 'x' | 'y', mode: 'start' | 'center' | 'end' | 'distribute'): boolean {
  const network = structuredClone(selection.network)
  const selected = new Set(selection.ids)
  const vertices = network.vertices.filter(vertex => selected.has(vertex.id))
  if (mode === 'distribute' ? vertices.length < 3 : vertices.length < 2) return false
  const targets = new Map<string, number>()
  if (mode === 'distribute') {
    const ordered = [...vertices].sort((a, b) => a[axis] - b[axis] || a.id.localeCompare(b.id))
    const first = ordered[0][axis], last = ordered[ordered.length - 1][axis]
    const step = (last - first) / (ordered.length - 1)
    for (let index = 1; index < ordered.length - 1; index++) {
      targets.set(ordered[index].id, first + step * index)
    }
  } else {
    const values = vertices.map(vertex => vertex[axis])
    const min = Math.min(...values), max = Math.max(...values)
    const target = mode === 'start' ? min : mode === 'end' ? max : (min + max) / 2
    for (const vertex of vertices) targets.set(vertex.id, target)
  }
  let changed = false
  for (const vertex of network.vertices) {
    const target = targets.get(vertex.id)
    if (target === undefined) continue
    const delta = target - vertex[axis]
    if (Math.abs(delta) <= 1e-9) continue
    vertex[axis] = target
    changed = true
    for (const edge of network.edges) {
      if (edge.from === vertex.id && edge.c1) edge.c1[axis] += delta
      if (edge.to === vertex.id && edge.c2) edge.c2[axis] += delta
    }
  }
  if (!changed) return false
  return editor.updatePointNetwork(selection.nodeId, network, selection.ids,
    mode === 'distribute' ? '分布矢量锚点' : '对齐矢量锚点')
}

function sketchStackItem(editor: Editor) {
  if (interfacePreference.getSnapshot().uiMode !== 'sketch' || editor.state.busy || editor.interactionActive) return
  const { doc, selection } = editor.state
  if (selection.length !== 1) return
  const child = doc.nodes[selection[0]]
  if (!child) return
  const parents = editor.parentMap(doc)
  const parent = doc.nodes[parents.get(child.id) ?? '']
  if (!parent?.layout || (parent.layout.mode !== 'horizontal' && parent.layout.mode !== 'vertical')) return
  if (child.sizing?.absolute || child.kind === 'slice') return
  return { child, parent }
}

/** The toolbar and Inspector expose the same existing parent/selection alignment contract. */
export function alignmentAvailability(editor: Editor) {
  const { doc, busy, selection } = editor.state, parents = editor.parentMap()
  const available = !busy && !editor.interactionActive
  const anchors = available ? vectorAnchorSelection(editor) : undefined
  if (anchors) return {
    align: available && anchors.ids.length >= 2,
    distribute: available && anchors.ids.length >= 3,
  }
  const stack = available ? sketchStackItem(editor) : undefined
  return {
    align: available && (!!stack || selectionCommandAdmission(doc, selection, 'align', parents).ok),
    distribute: available && selectionCommandAdmission(doc, selection, 'distribute', parents).ok,
  }
}
export function alignSelection(editor: Editor, axis: 'x' | 'y', mode: 'start' | 'center' | 'end' | 'distribute', toTopLevelFrame = false) {
  editor.setLiveArrangement(null)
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
      if (axis === crossAxis && mode !== 'distribute') {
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
  const { doc, page, selection, busy } = editor.state
  if (busy || editor.interactionActive) return false
  const parents = editor.parentMap(doc)
  return selectionCommandAdmission(doc, selection, 'tidy', parents).ok && selection.every(id => !doc.nodes[id]?.instanceOrigin &&
    interactivePath(doc, page, id, false, parents).length > 0)
}

function tidyPatches(editor: Editor) {
  const { doc, page, selection } = editor.state
  return canTidySelection(editor) ? arrangePatches(doc, page, selection, 'tidy') : null
}

export function previewTidy(editor: Editor) {
  showArrangementPreview(editor, tidyPatches(editor))
}

function showArrangementPreview(editor: Editor, patches: NonNullable<Editor['liveArrangement']>['patches'] | null) {
  const { doc, page, selection, alignmentReference } = editor.state
  editor.setLiveArrangement(patches && Object.keys(patches).length ? {
    document: doc, page, selection, reference: alignmentReference, session: editor.sessionGeneration, patches,
  } : null)
}

export function previewAlignment(editor: Editor, axis: 'x' | 'y', mode: 'start' | 'center' | 'end' | 'distribute', toTopLevelFrame = false) {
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
  if (!commitPendingEdits(editor)) return
  const patches = tidyPatches(editor)
  if (patches) editor.change('整理图层', draft => {
    for (const [id, patch] of Object.entries(patches)) draft.nodes[id].transform = patch.transform
  })
}
