import { allParents, apply, bounds, boxPoints, worldMatrix } from './geometry'
import type { Bounds, DesignDocument } from './model'
import type { Interaction, PrototypeAction } from './prototype'
import { outerPrototypeFrame } from './prototype-flows'

/** A relative link uses its source as the anchor in the existing typed action.
 * This remains a valid reference when the next frame is deleted or moved. */
export const SKETCH_AUTO_LINK = 'sketch-auto-link-right'

export function isSketchAutoLink(action: PrototypeAction | undefined, source: string) {
  return action?.kind === 'navigate' && action.target === source && action.value === SKETCH_AUTO_LINK
}

/** Prefer the closest visible frame on the right on this row. If there is
 * none, look below. Sections participate without acting as screens. */
export function nextSketchFrame(doc: DesignDocument, source: string): string | undefined {
  const parents = allParents(doc)
  const anchor = outerPrototypeFrame(doc, source, parents)
  if (!anchor) return
  let root = anchor
  while (parents.has(root)) root = parents.get(root)!
  const page = doc.pages.find(p => p.id === root)
  if (!page) return
  const rectangle = (id: string): Bounds => {
    const frame = doc.nodes[id], matrix = worldMatrix(doc, id, parents)
    return bounds(boxPoints({ x: 0, y: 0, width: frame.width, height: frame.height }).map(point => apply(matrix, point)))
  }
  const box = rectangle(anchor)
  let next: { id: string; axis: number; gap: number; offset: number } | undefined
  const visit = (ids: string[]) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      if (!node.visible || node.instanceOrigin || id === anchor) continue
      if (node.kind === 'section') { visit(node.children); continue }
      if (node.kind !== 'frame') continue
      const other = rectangle(id)
      const horizontal = other.x > box.x && other.y < box.y + box.height && other.y + other.height > box.y
      if (!horizontal && other.y < box.y + box.height) continue
      const axis = horizontal ? 0 : 1
      const gap = horizontal ? other.x - box.x : other.y - box.y
      const offset = Math.abs(horizontal ? other.y - box.y : other.x - box.x)
      if (!next || axis < next.axis || axis === next.axis && (gap < next.gap || gap === next.gap && offset < next.offset))
        next = { id, axis, gap, offset }
    }
  }
  visit(page.children)
  return next?.id
}

/** Resolve only at display/playback time, never by rewriting the document
 * during a move. For an instance use its placement, not the source page. */
export function resolveSketchAutoLinks(doc: DesignDocument, events: Interaction[], source: string, placement = source) {
  if (!events.some(event => event.actions.some(action => isSketchAutoLink(action, source)))) return events
  const target = nextSketchFrame(doc, placement)
  return events.map(event => ({ ...event, actions: event.actions.flatMap(action =>
    !isSketchAutoLink(action, source) ? [action] : target ? [{ ...action, target }] : []) }))
}
