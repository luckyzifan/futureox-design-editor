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
  const frames: (Bounds & { id: string; row: number })[] = []
  const visit = (ids: string[]) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      if (!node.visible || node.instanceOrigin) continue
      if (node.kind === 'section') visit(node.children)
      if (node.kind === 'frame') frames.push({ id, ...rectangle(id), row: 0 })
    }
  }
  visit(page.children)
  // In 2026.4.1, two 260-high frames on y=0 and y=207 share a row,
  // but y=208 starts a new one. A short frame can join a tall one and
  // another member can extend the row. Track both bottom edges to test
  // for overlap of more than 20% of the shorter height in a single sweep.
  frames.sort((a, b) => a.y - b.y)
  let row = 0, bottom = -Infinity, insetBottom = -Infinity
  for (const f of frames) {
    if (f.y >= insetBottom && f.y + f.height / 5 >= bottom) {
      row++
      bottom = insetBottom = -Infinity
    }
    f.row = row
    bottom = Math.max(bottom, f.y + f.height)
    insetBottom = Math.max(insetBottom, f.y + f.height * 4 / 5)
  }
  // Equal coordinates retain canvas order. The first item in the row
  // below is its leftmost, even if the source is in another column.
  frames.sort((a, b) => a.row - b.row || a.x - b.x || a.y - b.y)
  const index = frames.findIndex(f => f.id === anchor)
  return index < 0 ? undefined : frames[index + 1]?.id
}

/** Resolve only at display/playback time, never by rewriting the document
 * during a move. For an instance use its placement, not the source page. */
export function resolveSketchAutoLinks(doc: DesignDocument, events: Interaction[], source: string, placement = source) {
  if (!events.some(event => event.actions.some(action => isSketchAutoLink(action, source)))) return events
  const target = nextSketchFrame(doc, placement)
  return events.map(event => ({ ...event, actions: event.actions.flatMap(action =>
    !isSketchAutoLink(action, source) ? [action] : target ? [{ ...action, target }] : []) }))
}
