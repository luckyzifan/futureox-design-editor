import type { Editor } from './engine'
import { captureOverrides } from './components'
import { apply, inverse, worldMatrix } from './geometry'
import { kernelLayout } from './kernel/picking'
import { displayedLayerChildren, stackOrder } from './layer-order'
import { wrappedInsertion } from './layout-order'
import { sketchReservesSpace } from './sketch-container-sizing'
import { defaultSizing, type DesignDocument, type DesignNode, type Point } from './model'
import { retainedFigmaAutoLayoutTrack } from './canvas-drop'

// A gap more negative than the item width reverses the progression of
// centers. Keep the insertion indicator and both live reorder paths in sync.
export function stackInsertionIndex(centers: readonly number[], point: number) {
  const reversed = centers.length > 1 && centers[0] > centers[centers.length - 1]
  let index = 0
  for (const center of centers) if (reversed ? point <= center : point >= center) index++
  return index
}

export function stackInsertionBefore(nodes: DesignDocument['nodes'], flow: readonly string[], cursor: Point, axis: number) {
  const centers = flow.map(id => {
    const c = nodes[id], m = c.transform
    return axis ? m[5] + (m[1] * c.width + m[3] * c.height) / 2 : m[4] + (m[0] * c.width + m[2] * c.height) / 2
  })
  return flow[stackInsertionIndex(centers, axis ? cursor.y : cursor.x)]
}

export type StackDropIndicator = {
  frameId: string
  mode: 'horizontal' | 'vertical'
  axis: 'x' | 'y'
  /** Parent-local insertion line and hit band. */
  x1: number
  y1: number
  x2: number
  y2: number
  before?: string
}

type LocalBox = { x: number; y: number; width: number; height: number; cx: number; cy: number }
function localBox(node: DesignNode): LocalBox {
  const [a, b, c, d, x, y] = node.transform
  const w = node.width, h = node.height
  const xs = [x, x + a * w, x + c * h, x + a * w + c * h]
  const ys = [y, y + b * w, y + d * h, y + b * w + d * h]
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minY = Math.min(...ys), maxY = Math.max(...ys)
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 }
}

function flowChildren(doc: DesignDocument, parent: DesignNode, moving: ReadonlySet<string>) {
  const children = parent.children.filter(id => !moving.has(id) && doc.nodes[id] &&
    (doc.nodes[id].visible || sketchReservesSpace(doc, doc.nodes[id])) && !doc.nodes[id].sizing?.absolute && doc.nodes[id].kind !== 'slice')
  return displayedLayerChildren(parent, children, true)
}

/** Parent-local insertion slot for a dragged layer over a Stack. The caller
 * converts the line to screen coordinates for the overlay. */
export function stackDropPreview(editor: Editor, ids: readonly string[], point: Point): StackDropIndicator | undefined {
  if (ids.length !== 1) return undefined
  const doc = editor.state.doc, moving = new Set(ids), parents = editor.parentMap(doc), movingId = ids[0]
  const contains = (node: DesignNode, at: Point) => {
    try {
      const local = apply(inverse(worldMatrix(doc, node.id, parents)), at)
      return local.x >= -1e-7 && local.y >= -1e-7 && local.x <= node.width + 1e-7 && local.y <= node.height + 1e-7
    } catch { return false }
  }
  let parent: DesignNode | undefined
  const currentParent = doc.nodes[parents.get(movingId) ?? '']
  if (currentParent && (currentParent.layout?.mode === 'horizontal' || currentParent.layout?.mode === 'vertical') &&
      !moving.has(currentParent.id) && (contains(currentParent, point) ||
      retainedFigmaAutoLayoutTrack(doc, editor.state.page, ids, point, parents) === currentParent.id)) parent = currentParent
  if (!parent) {
    let depth = -1
    for (const entry of editor.entries()) {
      const node = doc.nodes[entry.id]
      if (!node || moving.has(node.id) || node.kind !== 'frame' || node.instanceOrigin || node.instance) continue
      if (node.layout?.mode !== 'horizontal' && node.layout?.mode !== 'vertical') continue
      if (!contains(node, point) || entry.depth < depth) continue
      parent = node
      depth = entry.depth
    }
  }
  if (!parent?.layout) return undefined
  const mode = parent.layout.mode as 'horizontal' | 'vertical'
  const axis = mode === 'vertical' ? 1 : 0
  const local = apply(inverse(worldMatrix(doc, parent.id, parents)), point)
  const flow = flowChildren(doc, parent, moving)
  const boxes = new Map(flow.map(id => [id, localBox(doc.nodes[id])]))
  const boxOf = (id: string) => boxes.get(id) ?? localBox(doc.nodes[id])
  let before: string | undefined
  let lineBoxes: LocalBox[] = []
  let slot = 0
  if (flow.length) {
    const cross = axis ? local.x : local.y
    const lines: string[][] = []
    const lineCross: number[] = []
    const crossStart = (id: string) => axis ? boxOf(id).x : boxOf(id).y
    const crossEnd = (id: string) => axis ? boxOf(id).x + boxOf(id).width : boxOf(id).y + boxOf(id).height
    for (const id of flow) {
      const start = crossStart(id)
      let found = lines.findIndex((line, index) => Math.min(...line.map(crossEnd), crossEnd(id)) -
        Math.max(...line.map(crossStart), start) > 1e-6 || Math.abs(lineCross[index] - start) <= 1e-6)
      if (found < 0) { found = lines.length; lines.push([]); lineCross.push(start) }
      lines[found].push(id)
    }
    const order = lines.map((_, index) => index).sort((a, b) => lineCross[a] - lineCross[b])
    const line = parent.layout.wrap && order.length > 1
      ? (() => {
          let nearest = order[0], distance = Infinity
          for (const index of order) {
            const start = Math.min(...lines[index].map(crossStart)), end = Math.max(...lines[index].map(crossEnd))
            const d = Math.max(start - cross, 0, cross - end)
            if (d < distance - 1e-6 || (Math.abs(d - distance) <= 1e-6 && Math.abs((start + end) / 2 - cross) < Math.abs((Math.min(...lines[nearest].map(crossStart)) + Math.max(...lines[nearest].map(crossEnd))) / 2 - cross))) {
              nearest = index; distance = d
            }
          }
          return lines[nearest]
        })()
      : flow
    lineBoxes = line.map(id => boxOf(id))
    const centers = line.map(id => axis ? boxOf(id).cy : boxOf(id).cx)
    slot = stackInsertionIndex(centers, axis ? local.y : local.x)
    before = line[slot]
  }
  let at = 0
  if (lineBoxes.length) {
    const mainStart = (box: LocalBox) => axis ? box.y : box.x
    const mainExtent = (box: LocalBox) => axis ? box.height : box.width
    if (slot <= 0) at = mainStart(lineBoxes[0])
    else if (slot >= lineBoxes.length) at = mainStart(lineBoxes[lineBoxes.length - 1]) + mainExtent(lineBoxes[lineBoxes.length - 1])
    else {
      const prev = lineBoxes[slot - 1], next = lineBoxes[slot]
      at = (mainStart(prev) + mainExtent(prev) + mainStart(next)) / 2
    }
  } else at = axis ? parent.height / 2 : parent.width / 2
  let crossStart = 0, crossEnd = mode === 'horizontal' ? parent.height : parent.width
  if (lineBoxes.length) {
    const start = (box: LocalBox) => axis ? box.x : box.y
    const end = (box: LocalBox) => axis ? box.x + box.width : box.y + box.height
    crossStart = Math.min(...lineBoxes.map(start))
    crossEnd = Math.max(...lineBoxes.map(end))
  } else {
    const [top, right, bottom, left] = parent.layout.padding
    if (mode === 'horizontal') crossStart = top, crossEnd = Math.max(top, parent.height - bottom)
    else crossStart = left, crossEnd = Math.max(left, parent.width - right)
  }
  return mode === 'horizontal'
    ? { frameId: parent.id, mode, axis: 'x', x1: at, y1: crossStart, x2: at, y2: crossEnd, before }
    : { frameId: parent.id, mode, axis: 'y', x1: crossStart, y1: at, x2: crossEnd, y2: at, before }
}

export function sameStackDrop(a: StackDropIndicator | null | undefined, b: StackDropIndicator | null | undefined) {
  if (a === b) return true
  if (!a || !b) return false
  return a.frameId === b.frameId && a.mode === b.mode && a.axis === b.axis &&
    a.x1 === b.x1 && a.y1 === b.y1 && a.x2 === b.x2 && a.y2 === b.y2 && a.before === b.before
}

/** Live reflow preview for a parked flow/duplicate layer that is temporarily
 * absolute while the pointer moves over a Stack. Returns undefined when the
 * normal previewLayoutOrder path should decide. */
export function previewParkedStackOrder(
  editor: Editor,
  id: string,
  point: Point,
  saved: DesignNode['sizing'] | undefined,
): boolean | undefined {
  const live = editor.state.doc, parents = editor.parentMap(live)
  const parentId = parents.get(id), p = parentId ? live.nodes[parentId] : undefined, n = live.nodes[id]
  if (!p?.layout || p.layout.mode === 'none' || p.layout.mode === 'grid' || !n || n.kind === 'slice') return undefined
  let cursor: Point
  try { cursor = apply(inverse(worldMatrix(live, p.id, parents)), point) } catch { return undefined }
  if (cursor.x < 0 || cursor.y < 0 || cursor.x > p.width || cursor.y > p.height) return undefined
  const axis = p.layout.mode === 'vertical' ? 1 : 0
  const reverse = stackOrder(p.layout) === 'first-on-top'
  const flow = p.children.filter(child => child !== id && live.nodes[child] &&
    (live.nodes[child].visible || sketchReservesSpace(live, live.nodes[child])) &&
    !live.nodes[child].sizing?.absolute && live.nodes[child].kind !== 'slice')
  if (reverse) flow.reverse()
  let before: string | undefined
  if (p.layout.wrap) before = wrappedInsertion(live.nodes, flow, cursor, axis)
  else before = stackInsertionBefore(live.nodes, flow, cursor, axis)
  const children = p.children.filter(child => child !== id)
  const at = before ? children.indexOf(before) + Number(!!reverse) : reverse ? 0 : children.length
  children.splice(at, 0, id)
  const restored = { ...defaultSizing(), ...(saved ?? {}), absolute: false }
  const sameOrder = children.length === p.children.length && children.every((child, index) => child === p.children[index])
  if (sameOrder && !n.sizing?.absolute && JSON.stringify(n.sizing) === JSON.stringify(restored)) return true
  const candidate: DesignDocument = { ...live, nodes: { ...live.nodes, [p.id]: { ...p, children }, [id]: { ...n, sizing: restored } } }
  captureOverrides(live, candidate)
  editor.set({ doc: kernelLayout(candidate) })
  return true
}
