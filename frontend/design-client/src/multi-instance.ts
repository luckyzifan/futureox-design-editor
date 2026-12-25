import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { detach, resetInstance, swapInstance } from './components'
import { rememberDetachedLibraryComponents } from './design-system'

function unlockedInstanceTargets(editor: Editor, ids: readonly string[]): string[] {
  const doc = editor.state.doc
  const parents = allParents(doc)
  return ids.filter((id) => {
    const node = doc.nodes[id]
    return !!node?.instance && !node.instanceOrigin && !isEffectivelyLocked(doc, id, parents)
  })
}

/** Swap a Figma multi-selection of instances in one atomic undo step. */
export function applyMultiInstanceSwap(editor: Editor, ids: readonly string[], componentId: string): boolean {
  const doc = editor.state.doc
  const targets = unlockedInstanceTargets(editor, ids)
  if (!targets.length || !doc.nodes[componentId]?.component) return false
  const result = editor.change('替换组件实例', (draft) => {
    for (const id of targets) {
      if (draft.nodes[id]?.instance?.componentId === componentId) continue
      swapInstance(draft, id, componentId)
    }
  })
  return result?.status !== 'rejected'
}

/** Detach all selected Figma root instances in one atomic undo step. */
export function applyMultiInstanceDetach(editor: Editor, ids: readonly string[]): boolean {
  const targets = unlockedInstanceTargets(editor, ids)
  if (!targets.length) return false
  const result = editor.change('分离实例', (draft) => {
    rememberDetachedLibraryComponents(draft, targets)
    for (const id of targets) {
      const node = draft.nodes[id]
      if (node?.instance && !node.instanceOrigin) detach(draft, id)
    }
  })
  return result?.status !== 'rejected'
}

/** Reset every override on all selected Figma instances in one atomic undo step. */
export function applyMultiInstanceResetOverrides(editor: Editor, ids: readonly string[]): boolean {
  const targets = unlockedInstanceTargets(editor, ids)
  if (!targets.length) return false
  const result = editor.change('重置全部更改', (draft) => {
    for (const id of targets) resetInstance(draft, id)
  })
  return result?.status !== 'rejected'
}
