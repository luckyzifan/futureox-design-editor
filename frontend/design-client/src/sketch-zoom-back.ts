import type { Editor, View } from './engine'

/** Bounded per-editor camera recall for Sketch's Zoom Back preference. */
const SKETCH_ZOOM_BACK_LIMIT = 8
type Recorded = { view: View; docId: string; page: string; session: number }
const history = new WeakMap<Editor, Recorded[]>()

const finite = (view: View) =>
  Number.isFinite(view.x) && Number.isFinite(view.y) && Number.isFinite(view.zoom) && view.zoom > 0

export function recordSketchCanvasPosition(editor: Editor, view: View): boolean {
  if (!finite(view)) return false
  const entries = history.get(editor) ?? []
  const entry = { view: { x: view.x, y: view.y, zoom: view.zoom }, docId: editor.state.doc.id, page: editor.state.page, session: editor.sessionGeneration }
  const last = entries.at(-1)
  if (last && last.docId === entry.docId && last.page === entry.page && last.session === entry.session &&
      last.view.x === entry.view.x && last.view.y === entry.view.y && last.view.zoom === entry.view.zoom) return false
  entries.push(entry)
  if (entries.length > SKETCH_ZOOM_BACK_LIMIT) entries.splice(0, entries.length - SKETCH_ZOOM_BACK_LIMIT)
  history.set(editor, entries)
  return true
}

/** Consume the latest camera recorded on this document, page and session. */
export function takeSketchCanvasPosition(editor: Editor): View | undefined {
  const entries = history.get(editor)
  if (!entries?.length) return
  const { doc, page } = editor.state
  while (entries.length) {
    const entry = entries.pop()!
    if (entry.docId === doc.id && entry.page === page && entry.session === editor.sessionGeneration && finite(entry.view))
      return entry.view
  }
  return undefined
}
