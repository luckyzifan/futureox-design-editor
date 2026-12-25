/** Editor-scoped registry for the active interactive code preview. The canvas
 * action "Copy as Design Layers" is enabled only while a preview session is
 * mounted; the session owns the current preview snapshot and atomic paste. */
import type { Editor } from './engine'
import type { CodePreviewSource, PreviewLayerSnapshot } from './code-preview-source'
import type { PastePreviewDesignLayersReport } from './preview-design-layers'

export type CodePreviewSession = {
  readonly name?: string
  readonly getSource: () => CodePreviewSource
  readonly getSnapshot: () => PreviewLayerSnapshot | Promise<PreviewLayerSnapshot>
  readonly copyAsDesignLayers: () => PastePreviewDesignLayersReport | Promise<PastePreviewDesignLayersReport>
}

const sessions = new WeakMap<Editor, { token: symbol; session: CodePreviewSession }>()

export function registerCodePreviewSession(editor: Editor, session: CodePreviewSession): () => void {
  const token = Symbol('code-preview-session')
  sessions.set(editor, { token, session })
  return () => {
    const current = sessions.get(editor)
    if (current?.token === token) sessions.delete(editor)
  }
}

export function activeCodePreviewSession(editor: Editor): CodePreviewSession | undefined {
  return sessions.get(editor)?.session
}

export function hasActiveCodePreview(editor: Editor): boolean {
  return sessions.has(editor)
}

/** Test-only reset for callers that reuse an Editor across cases. */
export function clearCodePreviewSession(editor: Editor) {
  sessions.delete(editor)
}
