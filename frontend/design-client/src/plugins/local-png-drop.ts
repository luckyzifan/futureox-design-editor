import type { Editor } from '../engine'
import { PLUGIN_LIMITS } from './rich-host/limits'
import type { PluginController } from './rich-host/runtime'
import { imageSize } from './rich-host/images'
import { PluginApiError } from './rich-host/errors'

const active = new WeakMap<Editor, { plugin: PluginController; failed: (error: unknown) => void; reading: boolean }>()

export function bindLocalPngDrop(editor: Editor, plugin: PluginController, failed: (error: unknown) => void) {
  const entry = { plugin, failed, reading: false }
  active.set(editor, entry)
  return () => { if (active.get(editor) === entry) active.delete(editor) }
}

/** Undefined means the caller can take its existing import path synchronously. */
export function offerLocalPngDrop(editor: Editor, files: readonly File[], point: { x: number; y: number }, current: () => boolean) {
  const entry = active.get(editor)
  if (!entry || entry.reading || entry.plugin.closed || !entry.plugin.watches('drop') || files.length !== 1) return
  const file = files[0]
  if (!file || file.type !== 'image/png' || file.size < 8 || file.size > PLUGIN_LIMITS.imageBytes || file.name.length > 255) return
  entry.reading = true
  const visible = () => current() && active.get(editor) === entry && !entry.plugin.closed
  return (async () => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (!visible() || bytes.length !== file.size ||
        ![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => value === bytes[index])) return false
      // A signature alone does not make a PNG an image. Reject an incomplete
      // IHDR before dispatching a local image-drop gesture to any plugin.
      const { width, height } = imageSize(bytes, 'image/png')
      if (width <= 0 || height <= 0) {
        entry.failed(new PluginApiError('invalid_value', 'Invalid PNG image: missing or invalid IHDR dimensions.'))
        return true // The error was reported; don't attempt a second import.
      }
      try {
        return await entry.plugin.dispatchPngDrop(file.name, bytes, point.x, point.y, visible)
      } catch (error) {
        entry.failed(error)
        // A guest could already have committed changes. Don't also import.
        return true
      }
    } finally {
      entry.reading = false
    }
  })()
}
