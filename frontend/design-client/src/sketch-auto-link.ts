import { allParents, apply, bounds, boxPoints, worldMatrix } from './geometry'
import type { Bounds, DesignDocument } from './model'
import type { Interaction, PrototypeAction } from './prototype'
import { outerPrototypeFrame } from './prototype-flows'
import { interfacePreference, type SketchFrameOrder } from './interface-preference'
import { sketchOverlay } from './sketch-overlay'

/** A relative link uses its source as the anchor in the existing typed action.
 * Keep the historical FD marker. Direction is an app preference, never
 * part of the document. Sketch serializes both as "automatic". */
export const SKETCH_AUTO_LINK = 'sketch-auto-link-right'

export function isSketchAutoLink(action: PrototypeAction | undefined, source: string) {
  return action?.kind === 'navigate' && action.target === source && action.value === SKETCH_AUTO_LINK
}

export function activeSketchFrameOrder(): SketchFrameOrder {
  const preferences = interfacePreference.getSnapshot()
  return preferences.uiMode === 'sketch' ? preferences.sketchFrameOrder : 'ltr'
}

export function autoLinkLabel(locale: string, order = activeSketchFrameOrder()) {
  if (order==='rtl') return locale==='en' ? 'Auto Link to Left Frame' : '自动链接到左侧的画框'
  return locale==='en' ? 'Auto Link to Right Frame' : '自动链接到右侧的画框'
}

/** Follow the preferred horizontal order within each row and then advance
 * downwards. Sections participate without acting as screens. */
export function nextSketchFrame(doc: DesignDocument, source: string, order = activeSketchFrameOrder()): string | undefined {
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
      if (!node || !node.visible || node.instanceOrigin || node.componentSet) continue
      if (node.kind === 'section') visit(node.children)
      if (node.kind === 'frame' && !sketchOverlay(doc, node)) frames.push({ id, ...rectangle(id), row: 0 })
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
  // Flip only the horizontal ordering. A row wrap starts at the leading
  // frame of the next row. Equal positions retain their stable canvas order.
  frames.sort((a,b) => a.row-b.row || (order==='rtl' ? b.x-a.x : a.x-b.x) || a.y-b.y)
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
