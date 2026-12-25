import { allParents, apply, bounds, boxPoints, inverse, worldMatrix } from './geometry'
import { stackOrder } from './layer-order'
import { wrappedInsertion } from './layout-order'
import { sketchReservesSpace } from './sketch-container-sizing'
import type { DesignDocument, DesignNode, Point } from './model'

export type AutoLayoutDropPreview = {
  containerId: string
  mode: 'horizontal' | 'vertical'
  orientation: 'vertical' | 'horizontal'
  axis: 0 | 1
  insertionIndex: number
  visualIndex: number
  beforeId?: string
  order: string[]
  line: { x1: number; y1: number; x2: number; y2: number }
  local: { position: number; crossStart: number; crossEnd: number }
}

function nodeBox(node: DesignNode) {
  return bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(node.transform, point)))
}

function crossOverlaps(a: ReturnType<typeof nodeBox>, b: ReturnType<typeof nodeBox>, axis: 0 | 1) {
  return axis === 0
    ? a.y < b.y + b.height && b.y < a.y + a.height
    : a.x < b.x + b.width && b.x < a.x + a.width
}

/** Resolve the pointer's auto-layout insertion gap and matching blue line.
 * The target order mirrors Editor.previewLayoutOrder so release lands on the
 * exact slot shown by the line for both page drops and internal reorders. */
export function autoLayoutDropPreview(
  doc: DesignDocument,
  id: string,
  point: Point,
  targetContainerId?: string,
): AutoLayoutDropPreview | null {
  const parents = allParents(doc)
  const parentId = targetContainerId ?? parents.get(id)
  const parent = parentId ? doc.nodes[parentId] : undefined
  const layout = parent?.layout
  const mode = layout?.mode
  if (!parent || !parentId || !layout || (mode !== 'horizontal' && mode !== 'vertical')) return null
  if (id === parentId) return null
  for (let at = parents.get(parentId); at; at = parents.get(at)) if (at === id) return null
  const dragged = doc.nodes[id]
  if (!dragged) return null
  const axis: 0 | 1 = mode === 'vertical' ? 1 : 0
  const reverse = stackOrder(layout) === 'first-on-top'
  const flow = parent.children.filter(child => {
    if (child === id) return false
    const node = doc.nodes[child]
    return !!node && (node.visible || sketchReservesSpace(doc, node)) && !node.sizing?.absolute && node.kind !== 'slice'
  })
  if (reverse) flow.reverse()
  const world = worldMatrix(doc, parentId, parents)
  const cursor = apply(inverse(world), point)
  if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return null
  let beforeId: string | undefined
  if (layout.wrap) beforeId = wrappedInsertion(doc.nodes, flow, cursor, axis)
  else beforeId = flow.find(child => {
    const node = doc.nodes[child]
    const m = node.transform
    const center = axis
      ? m[5] + (m[1] * node.width + m[3] * node.height) / 2
      : m[4] + (m[0] * node.width + m[2] * node.height) / 2
    return (axis ? cursor.y : cursor.x) < center
  })
  const storage = parent.children.filter(child => child !== id)
  const beforeIndex = beforeId ? storage.indexOf(beforeId) : -1
  if (beforeId && beforeIndex < 0) return null
  const at = beforeId ? beforeIndex + Number(!!reverse) : reverse ? 0 : storage.length
  const order = [...storage]
  order.splice(at, 0, id)
  const visualIndex = beforeId ? flow.indexOf(beforeId) : flow.length
  const visualOrder = [...flow]
  visualOrder.splice(visualIndex, 0, id)
  const inFlow = parents.get(id) === parentId && (dragged.visible || sketchReservesSpace(doc, dragged)) && !dragged.sizing?.absolute && dragged.kind !== 'slice'
  const matchesOrder = inFlow && parent.children.length === order.length && order.every((child, index) => parent.children[index] === child)
  const draggedBox = nodeBox(dragged)
  const boxOf = (childId: string) => nodeBox(doc.nodes[childId])
  const gap = layout.gap
  let position: number
  if (matchesOrder) {
    const pos = visualOrder.indexOf(id)
    const previous = pos > 0 ? boxOf(visualOrder[pos - 1]) : undefined
    if (previous && (!layout.wrap || crossOverlaps(previous, draggedBox, axis))) {
      position = axis === 0
        ? (previous.x + previous.width + draggedBox.x) / 2
        : (previous.y + previous.height + draggedBox.y) / 2
    } else {
      position = axis === 0 ? draggedBox.x - gap / 2 : draggedBox.y - gap / 2
    }
  } else {
    const previous = visualIndex > 0 ? boxOf(flow[visualIndex - 1]) : undefined
    const next = visualIndex < flow.length ? boxOf(flow[visualIndex]) : undefined
    if (previous && next) {
      if (layout.wrap && !crossOverlaps(previous, next, axis)) {
        position = axis === 0 ? next.x - gap / 2 : next.y - gap / 2
      } else {
        position = axis === 0
          ? (previous.x + previous.width + next.x) / 2
          : (previous.y + previous.height + next.y) / 2
      }
    } else if (next) {
      position = axis === 0 ? next.x - gap / 2 : next.y - gap / 2
    } else if (previous) {
      position = axis === 0 ? previous.x + previous.width + gap / 2 : previous.y + previous.height + gap / 2
    } else {
      position = axis === 0 ? layout.padding[3] : layout.padding[0]
    }
  }
  const crossStart = axis === 0 ? layout.padding[0] : layout.padding[3]
  const crossEnd = axis === 0 ? parent.height - layout.padding[2] : parent.width - layout.padding[1]
  const spanStart = crossEnd > crossStart ? crossStart : 0
  const spanEnd = crossEnd > crossStart ? crossEnd : axis === 0 ? parent.height : parent.width
  const start = apply(world, axis === 0 ? { x: position, y: spanStart } : { x: spanStart, y: position })
  const end = apply(world, axis === 0 ? { x: position, y: spanEnd } : { x: spanEnd, y: position })
  if (![start.x, start.y, end.x, end.y, position].every(Number.isFinite)) return null
  return {
    containerId: parentId,
    mode,
    orientation: axis === 0 ? 'vertical' : 'horizontal',
    axis,
    insertionIndex: at,
    visualIndex,
    ...(beforeId ? { beforeId } : {}),
    order,
    line: { x1: start.x, y1: start.y, x2: end.x, y2: end.y },
    local: { position, crossStart: spanStart, crossEnd: spanEnd },
  }
}
