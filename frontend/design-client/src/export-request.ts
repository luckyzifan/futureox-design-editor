import type { Editor } from './engine'

export type ExportPanelRequest = 'selection-presets' | 'page'
type Listener = (scope: ExportPanelRequest) => void
const listeners = new WeakMap<Editor, Listener>()

export function bindExportSelectedRequest(editor: Editor, listener: Listener) {
  listeners.set(editor, listener)
  return () => {
    if (listeners.get(editor) === listener) listeners.delete(editor)
  }
}

export function requestExportSelected(editor: Editor, scope: ExportPanelRequest = 'selection-presets') {
  listeners.get(editor)?.(scope)
}
