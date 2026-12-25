import type { Editor } from './engine'

export type SketchWorkspaceAction =
  | 'toggle-agents'
  | 'start-agent-session'
  | 'insert-text-style'
  | 'insert-layer-style'
  | 'insert-frame-template'
  | 'insert-graphic-template'
  | 'new-from-template'
  | 'replace-template'
  | 'show-in-assets'
  | 'start-mcp-server'
  | 'stop-mcp-server'
  | 'add-library'
  | 'manage-libraries'
  | 'sketch-focus-layers'
  | 'sketch-collapse-layers'
  | 'sketch-reveal-layer'
  | 'sketch-find-layer'
  | 'preview-prototype'
  | 'document-settings'
  | 'show-canvas'
  | 'show-assets'

const listeners = new WeakMap<Editor, (action: SketchWorkspaceAction) => void>()

export function bindSketchWorkspaceActions(editor: Editor, handler: (action: SketchWorkspaceAction) => void) {
  listeners.set(editor, handler)
  return () => {
    if (listeners.get(editor) === handler) listeners.delete(editor)
  }
}

export function requestSketchWorkspaceAction(editor: Editor, action: SketchWorkspaceAction): boolean {
  const handler = listeners.get(editor)
  if (!handler) return false
  handler(action)
  return true
}
