import type { Editor, View } from './engine'

/** Bounded per-page camera recall for Sketch's Zoom Back preference (#6565). */
const SKETCH_ZOOM_BACK_LIMIT = 8
type PageStacks = { session: number; docId: string; pages: Map<string, View[]> }
const history = new WeakMap<Editor, PageStacks>()

const finite = (view: View) =>
  Number.isFinite(view.x) && Number.isFinite(view.y) && Number.isFinite(view.zoom) && view.zoom > 0

function stacksForEditor(editor: Editor, create: boolean): PageStacks | undefined {
  const existing = history.get(editor)
  if (existing && existing.session === editor.sessionGeneration && existing.docId === editor.state.doc.id) {
    return existing
  }
  if (!create) {
    if (existing) history.delete(editor)
    return undefined
  }
  const fresh: PageStacks = { session: editor.sessionGeneration, docId: editor.state.doc.id, pages: new Map() }
  history.set(editor, fresh)
  return fresh
}

export function recordSketchCanvasPosition(editor: Editor, view: View): boolean {
  if (!finite(view)) return false
  const store = stacksForEditor(editor, true)
  if (!store) return false
  const page = editor.state.page
  const entries = store.pages.get(page) ?? []
  const last = entries.at(-1)
  if (last && last.x === view.x && last.y === view.y && last.zoom === view.zoom) return false
  entries.push({ x: view.x, y: view.y, zoom: view.zoom })
  if (entries.length > SKETCH_ZOOM_BACK_LIMIT) entries.splice(0, entries.length - SKETCH_ZOOM_BACK_LIMIT)
  store.pages.set(page, entries)
  return true
}

/** Consume the latest camera recorded on this document, page and session
 * without disturbing any other page's zoom-back stack. */
export function takeSketchCanvasPosition(editor: Editor): View | undefined {
  const store = stacksForEditor(editor, false)
  const entries = store?.pages.get(editor.state.page)
  if (!entries?.length) return undefined
  while (entries.length) {
    const view = entries.pop()
    if (view && finite(view)) return view
  }
  return undefined
}
