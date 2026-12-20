import type { Editor } from '../engine'
import { PLUGIN_LIMITS } from './rich-host/limits'
import type { PluginController } from './rich-host/runtime'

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
