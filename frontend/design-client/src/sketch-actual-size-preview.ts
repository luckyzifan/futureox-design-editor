import type { Editor } from './engine'
import { commitPendingEdits } from './pending-edits'

type Preview = {
  cleanup: () => void
}

const previews = new WeakMap<Editor, Preview>()

/** Sketch holds ` (Backquote) to flash the canvas at 100% actual size and
 * restores the previous camera when the key is released. */
export function beginSketchActualSizePreview(editor: Editor, trigger?: Pick<KeyboardEvent, 'code' | 'key'>): boolean {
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
    // Match the physical key captured at keydown. Modifier keys may have
    // been released first, changing the character reported on keyup.
    const matching = trigger?.code && event.code
      ? trigger.code === event.code
      : trigger ? trigger.key.toLowerCase() === event.key.toLowerCase()
        : event.code === 'Backquote' || event.key === '`' || event.key === '§'
    if (matching) end()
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
