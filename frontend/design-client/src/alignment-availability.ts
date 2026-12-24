import type { Editor } from './engine'
import { SelectionCommandError, selectionCommandAdmission } from './commands/selection-command'
import { commitPendingEdits } from './pending-edits'
import { arrangePatches } from './align-engine'
import { interactivePath } from './selection-hierarchy'
import { sketchDistributionPrompt } from './sketch-distribution'
import { interfacePreference } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { defaultSizing } from './model'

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

/** Sketch stack items use the top Inspector alignment controls to override
 * their cross-axis alignment through sizing.alignSelf. */
export function sketchStackAlignment(editor: Editor) {
  if (interfacePreference.getSnapshot().uiMode !== 'sketch') return undefined
  const { doc, selection } = editor.state
  if (!selection.length || editor.state.busy || editor.interactionActive) return undefined
  const ids = editor.topSelection()
  if (!ids.length) return undefined
  const parents = editor.parentMap(doc)
  const parentId = parents.get(ids[0])
  const parent = parentId ? doc.nodes[parentId] : undefined
  const mode = parent?.layout?.mode
  if (!parent || (mode !== 'horizontal' && mode !== 'vertical')) return undefined
  if (ids.some(id => {
    const node = doc.nodes[id]
    return !node || parents.get(id) !== parentId || node.sizing?.absolute || node.instanceOrigin ||
      isEffectivelyLocked(doc, id, parents)
  })) return undefined
  return { ids, parent, crossAxis: mode === 'horizontal' ? 'y' as const : 'x' as const }
}

/** The toolbar and Inspector expose the same existing parent/selection alignment contract. */
export function alignmentAvailability(editor: Editor) {
  const { doc, busy, selection } = editor.state, parents = editor.parentMap()
  const available = !busy && !editor.interactionActive
  const stack = sketchStackAlignment(editor)
  return {
    align: available && (!!stack || selectionCommandAdmission(doc, selection, 'align', parents).ok),
    distribute: available && selectionCommandAdmission(doc, selection, 'distribute', parents).ok,
  }
}
export function alignSelection(editor: Editor, axis: 'x' | 'y', mode: 'start' | 'center' | 'end' | 'distribute', toTopLevelFrame = false) {
  editor.setLiveArrangement(null)
  if (!commitPendingEdits(editor)) return
  if (!toTopLevelFrame && mode !== 'distribute') {
    const stack = sketchStackAlignment(editor)
    if (stack) {
      if (axis !== stack.crossAxis) return
      editor.updateProperties(stack.ids, node => {
        node.sizing = { ...defaultSizing(), ...node.sizing, alignSelf: mode }
      }, '修改自身对齐')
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
  if (!toTopLevelFrame && mode !== 'distribute' && sketchStackAlignment(editor)) {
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
