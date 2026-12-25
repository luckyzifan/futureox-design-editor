import type { Editor } from './engine'
import { keyboardPlacementPoint } from './keyboard-placement'

/** Insert several selected library components in one step, offset like the
 * Insert dialog so their instances remain individually reachable. */
export function insertSketchComponents(editor: Editor, ids: readonly string[]) {
  if (!ids.length || editor.state.busy || editor.interactionActive) return
  const host = typeof document === 'undefined' ? undefined : document.querySelector<HTMLElement>('[data-testid="canvas"]')
  const width = host?.clientWidth && host.clientWidth > 0 ? host.clientWidth : 800
  const height = host?.clientHeight && host.clientHeight > 0 ? host.clientHeight : 600
  let base = { x: 160, y: 140 }
  try {
    base = keyboardPlacementPoint(editor.state.view, { width, height }, editor.state.snapPixels)
  } catch (error) {
    void error
  }
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index]
    if (!editor.state.doc.nodes[id]?.component) continue
    editor.insertComponent(id, { x: base.x + index * 24, y: base.y + index * 24 })
  }
}
