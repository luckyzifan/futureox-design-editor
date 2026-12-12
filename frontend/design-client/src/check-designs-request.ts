import type { Editor } from './engine'
import type { DesignDocument } from './model'

export type DesignCheckScope = { session: number; pageId: string; nodeIds: readonly string[]; opener: HTMLElement | null }
export type DesignCheckVisual = { base: DesignDocument; ids: ReadonlySet<string>; preview?: DesignDocument }

const listeners = new WeakMap<Editor, (scope: DesignCheckScope) => void>()

export function bindCheckDesignsRequest(editor: Editor, listener: (scope: DesignCheckScope) => void) {
  listeners.set(editor, listener)
  return () => { if (listeners.get(editor) === listener) listeners.delete(editor) }
}

export function requestCheckDesigns(editor: Editor, nodeIds = editor.state.selection) {
  const listener = listeners.get(editor)
  if (!listener || typeof document === 'undefined') return
  const opener = document.activeElement
  listener({
    session: editor.sessionGeneration,
    pageId: editor.state.page,
    nodeIds: [...nodeIds],
    opener: opener instanceof HTMLElement && opener !== document.body ? opener : document.querySelector('[data-testid="canvas"]'),
  })
}
