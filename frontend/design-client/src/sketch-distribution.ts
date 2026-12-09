import type { Editor } from './engine'

export type SketchDistributionChoice = 'pixels' | 'subpixels'
export type SketchDistributionRequest = {
  isCurrent: () => boolean
  /** `remember` mirrors the dialog's "Remember this choice" shortcut into the
   * host-owned Settings > Layers distribution policy. */
  apply: (choice: SketchDistributionChoice, remember?: boolean) => void
  cancel: () => void
}

const dialogs = new WeakMap<Editor, (request: SketchDistributionRequest) => void>()

export function bindSketchDistributionDialog(editor: Editor, open: (request: SketchDistributionRequest) => void) {
  dialogs.set(editor, open)
  return () => { if (dialogs.get(editor) === open) dialogs.delete(editor) }
}

export function sketchDistributionPrompt(editor: Editor) {
  return dialogs.get(editor)
}
