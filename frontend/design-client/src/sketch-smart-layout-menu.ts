import { isProtectedPage } from './fig-document'
import { isNodeOnProtectedPage } from './protected-page-guard'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { lockedSelectionIds } from './canvas-menu-model'
import { applySketchSmartLayoutDirection, readSketchSmartLayoutDirection, readSketchSmartLayoutLimits, supportsSketchSmartLayout, type SketchSmartLayoutDirection } from './SketchSmartLayoutEditor'

const directions = {
  'sketch-smart-none': 'none', 'sketch-smart-ttb': 'ttb', 'sketch-smart-v-center': 'v-center',
  'sketch-smart-btt': 'btt', 'sketch-smart-ltr': 'ltr', 'sketch-smart-h-center': 'h-center', 'sketch-smart-rtl': 'rtl',
} as const satisfies Record<string, SketchSmartLayoutDirection>
export type SmartLayoutCommand = keyof typeof directions
export const smartLayoutCommandIds = Object.keys(directions) as SmartLayoutCommand[]
export function isSmartLayoutCommand(command: string): command is SmartLayoutCommand {
  return Object.hasOwn(directions, command)
}

function smartLayoutLayers(editor: Editor) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || isProtectedPage(editor.state.doc, editor.state.page)) return
  if (interfacePreference.getSnapshot().uiMode !== 'sketch' || lockedSelectionIds(editor).length) return
  const ids = editor.topSelection()
  if (ids.length && ids.every(id => {
    const layer = editor.state.doc.nodes[id]
    return !isNodeOnProtectedPage(editor.state.doc, id, editor.parentMap(editor.state.doc)) && supportsSketchSmartLayout(layer) && !layer.instanceOrigin && (!layer.layout || layer.layout.mode === 'none')
  })) return ids
}

function setDirection(
  editor: Editor,
  ids: string[],
  direction: SketchSmartLayoutDirection,
  limits?: { minSize?: number; maxSize?: number },
) {
  editor.update(ids, (target, doc) => {
    const currentDirection = readSketchSmartLayoutDirection(doc, target)
    const currentLimits = readSketchSmartLayoutLimits(doc, target)
    const limitsChanged = limits !== undefined && (
      (limits.minSize !== undefined && limits.minSize !== currentLimits.minSize) ||
      (limits.maxSize !== undefined && limits.maxSize !== currentLimits.maxSize)
    )
    if (currentDirection !== direction || limitsChanged) {
      applySketchSmartLayoutDirection(doc, target, direction, limits)
    }
  }, '修改智能布局')
}

export function editSmartLayout(editor: Editor, command: SmartLayoutCommand) {
  const ids = smartLayoutLayers(editor)
  if (ids) setDirection(editor, ids, directions[command])
}

export type SmartLayoutChoice = {
  initial: SketchSmartLayoutDirection
  initialMinSize?: number
  initialMaxSize?: number
  isCurrent(): boolean
  apply(direction: SketchSmartLayoutDirection, limits?: { minSize?: number; maxSize?: number }): void
}

const choosers = new WeakMap<Editor, (choice: SmartLayoutChoice) => void>()
export function bindSmartLayoutChooser(editor: Editor, open: (choice: SmartLayoutChoice) => void) {
  choosers.set(editor, open)
  return () => { if (choosers.get(editor) === open) choosers.delete(editor) }
}
export function chooseSmartLayout(editor: Editor) {
  const ids = smartLayoutLayers(editor), open = choosers.get(editor)
  if (!ids || !open) return
  const { doc, page, version, selection } = editor.state
  const session = editor.sessionGeneration
  const isCurrent = () => !editor.readOnly && editor.state.doc === doc && editor.state.version === version && editor.state.page === page &&
    editor.sessionGeneration === session && editor.state.selection.length === selection.length &&
    editor.state.selection.every((id, index) => id === selection[index]) && !editor.state.busy && !editor.interactionActive &&
    interfacePreference.getSnapshot().uiMode === 'sketch'
  const limits = readSketchSmartLayoutLimits(doc, doc.nodes[ids[0]])
  open({
    initial: readSketchSmartLayoutDirection(doc, doc.nodes[ids[0]]),
    initialMinSize: limits.minSize,
    initialMaxSize: limits.maxSize,
    isCurrent,
    apply(direction, nextLimits) { if (isCurrent()) setDirection(editor, ids, direction, nextLimits) },
  })
}
