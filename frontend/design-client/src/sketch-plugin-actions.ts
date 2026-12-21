import type { DesktopBridge } from './desktop'
import type { Editor } from './engine'

/** Copy selected Sketch layer ids as one line per layer. Returns whether a write happened. */
export async function copySketchLayerIds(editor: Editor, desktop?: DesktopBridge): Promise<boolean> {
  const ids = editor.state.selection.filter(id => Boolean(editor.state.doc.nodes[id]))
  if (!ids.length) return false
  const text = ids.join('\n')
  try {
    const native = desktop?.clipboard
    if (native) {
      const result = await native.write({ text })
      return result.status === 'ok'
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    return false
  }
  return false
}

/** Open/reveal the host-owned plugins folder. No path crosses the bridge. */
export async function showSketchPluginsFolder(desktop?: DesktopBridge): Promise<boolean> {
  try {
    if (!desktop?.plugins?.showFolder) return false
    const result = await desktop.plugins.showFolder()
    return result.status === 'ok'
  } catch {
    return false
  }
}
