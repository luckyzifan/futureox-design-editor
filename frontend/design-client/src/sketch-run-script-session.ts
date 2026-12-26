import type { Editor } from './engine'
let open = false
const listeners = new Set<() => void>()

export function requestSketchRunScript(editor?: Pick<Editor, 'readOnly'>) {
  if (editor?.readOnly || open) return
  open = true
  listeners.forEach(listener => listener())
}

export function closeSketchRunScript() {
  if (!open) return
  open = false
  listeners.forEach(listener => listener())
}

export function sketchRunScriptOpen() { return open }

export function subscribeSketchRunScript(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
