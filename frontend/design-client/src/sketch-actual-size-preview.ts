import type { Editor } from './engine'
import { commitPendingEdits } from './pending-edits'

export type ActualSizePreviewTrigger = {
  code?: string
  key?: string
}

type Preview = {
  cleanup: () => void
}

const previews = new WeakMap<Editor, Preview>()

function matchesPreviewRelease(event: KeyboardEvent, trigger?: ActualSizePreviewTrigger): boolean {
  if (trigger && (trigger.code || trigger.key)) {
    if (trigger.code && event.code) return event.code === trigger.code
    if (trigger.key) {
      if (event.key.toLowerCase() === trigger.key.toLowerCase()) return true
      if (trigger.code === 'Backquote' && (event.key === '`' || event.key === '§' || event.key === '~')) return true
    }
    return false
  }
  return event.code === 'Backquote' || event.key === '`' || event.key === '§' || event.key === '~'
}

/** Sketch holds ` (Backquote) — or a user-rebound shortcut trigger key — to
 * flash the canvas at 100% actual size and restores the previous camera when
 * that trigger key is released (or on Escape / window blur). */
export function beginSketchActualSizePreview(editor: Editor, trigger?: ActualSizePreviewTrigger): boolean {
  if (previews.has(editor)) return true
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return false
  const size = editor.viewportSize()
  const pointer = editor.pointerScreen
  const anchor = pointer && pointer.x >= 0 && pointer.x <= size.width && pointer.y >= 0 && pointer.y <= size.height
    ? pointer
    : { x: size.width / 2, y: size.height / 2 }
  if (!editor.beginTemporaryZoom(anchor)) return false
  const end = () => endSketchActualSizePreview(editor)
  const keyup = (event: KeyboardEvent) => {
    if (matchesPreviewRelease(event, trigger)) end()
  }
  const keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); end() }
  }
  window.addEventListener('keyup', keyup, true)
  window.addEventListener('keydown', keydown, true)
  window.addEventListener('blur', end)
  const preview: Preview = {
    cleanup: () => {
      window.removeEventListener('keyup', keyup, true)
      window.removeEventListener('keydown', keydown, true)
      window.removeEventListener('blur', end)
    },
  }
  previews.set(editor, preview)
  return true
}

export function endSketchActualSizePreview(editor: Editor): boolean {
  const preview = previews.get(editor)
  if (!preview) return false
  previews.delete(editor)
  preview.cleanup()
  editor.endTemporaryZoom()
  return true
}

export function sketchActualSizePreviewActive(editor: Editor): boolean {
  return previews.has(editor)
}
