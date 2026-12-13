import type { Editor } from './engine'
import type { Point } from './model'

export type ComponentDrag = {
  componentId: string
  documentId: string
  page: string
  session: number
  point: Point | null
}

let current: ComponentDrag | null = null
const listeners = new Set<() => void>()

function publish(next: ComponentDrag | null) {
  current = next
  for (const listener of listeners) listener()
}

export function subscribeComponentDrag(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function componentDragSnapshot() {
  return current
}

export function beginComponentDrag(editor: Editor, componentId: string) {
  const { doc, page } = editor.state
  if (!doc.nodes[componentId]?.component) return
  publish({
    componentId,
    documentId: doc.id,
    page,
    session: editor.sessionGeneration,
    point: null,
  })
}

export function moveComponentDrag(point: Point | null) {
  if (!current) return
  if (current.point && point && current.point.x === point.x && current.point.y === point.y) return
  if (!current.point && !point) return
  publish({ ...current, point })
}

export function endComponentDrag() {
  if (current) publish(null)
}
