import { blank, defaultLayout, node, type DesignDocument, type DesignNode, type Matrix } from './model'
import { allParents, inverse, multiply, worldMatrix } from './geometry'
import type { Editor } from './engine'

/** Deterministic synthetic documents and engine-level gesture drivers for the
 * drag preview fast-path probe and equivalence tests. Identical serial ids on
 * every build so two Editor instances can be compared byte for byte. Node and
 * paint factories use random uuids, so every id is reassigned from the local
 * serial before the document is opened. */

type Maker = (kind: DesignNode['kind'], x: number, y: number, width: number, height: number) => DesignNode

function maker(from = 0) {
  let serial = 0
  const nid = () => 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(from + ++serial).padStart(12, '0')
  const mk: Maker = (kind, x, y, width, height) => {
    const n = node(kind, x, y, width, height)
    n.id = nid()
    for (const fill of n.fills) fill.id = nid()
    for (const stroke of n.strokes) { stroke.id = nid(); stroke.paint.id = nid() }
    for (const effect of n.effects) effect.id = nid()
    return n
  }
  return { nid, mk }
}

export type NestedBoards = {
  doc: DesignDocument
  boardIds: string[]
  groupIds: string[]
  markIds: string[]
  leafIds: string[]
  totalNodes: number
}

/** Ten boards of one group with a mark plus `perBoard` leaves, mirroring the
 * synthetic shape of scripts/benchmark-nested-drag.mjs. `from` offsets the
 * serial namespace so replacement documents never share ids with the first. */
export function nestedBoards(perBoard: number, options: { maskMark?: boolean; from?: number } = {}): NestedBoards {
  const { nid, mk } = maker(options.from ?? 0)
  const doc = blank('Nested drag probe')
  doc.schemaVersion = 38
  doc.id = nid()
  doc.pages[0].id = nid()
  const boardIds: string[] = [], groupIds: string[] = [], markIds: string[] = [], leafIds: string[] = []
  for (let b = 0; b < 10; b++) {
    const frame = mk('frame', b * 1500, 0, 1450, 1800)
    const group = mk('group', 40, 40, 1400, 1700)
    const mark = mk('rectangle', 100, 100, 160, 128)
    if (options.maskMark && b === 0) mark.mask = true
    frame.children.push(group.id)
    group.children.push(mark.id)
    doc.nodes[frame.id] = frame
    doc.nodes[group.id] = group
    doc.nodes[mark.id] = mark
    boardIds.push(frame.id); groupIds.push(group.id); markIds.push(mark.id)
    for (let i = 0; i < perBoard; i++) {
      const leaf = mk(i % 3 ? 'rectangle' : 'ellipse', (i % 40) * 32, 300 + Math.floor(i / 40) * 28, 25, 20)
      group.children.push(leaf.id)
      doc.nodes[leaf.id] = leaf
      leafIds.push(leaf.id)
    }
  }
  doc.pages[0].children = boardIds
  return { doc, boardIds, groupIds, markIds, leafIds, totalNodes: Object.keys(doc.nodes).length }
}

/** One board holding every leaf in a single group: same-parent multi-select
 * scenarios up to any selection size without cross-board placement queries. */
export function singleBoardLeaves(leaves: number): NestedBoards {
  const { nid, mk } = maker()
  const doc = blank('Wide drag probe')
  doc.schemaVersion = 38
  doc.id = nid()
  doc.pages[0].id = nid()
  const frame = mk('frame', 0, 0, 1600, 1200)
  const group = mk('group', 20, 20, 1560, 1160)
  frame.children.push(group.id)
  doc.nodes[frame.id] = frame
  doc.nodes[group.id] = group
  const leafIds: string[] = []
  for (let i = 0; i < leaves; i++) {
    const leaf = mk(i % 3 ? 'rectangle' : 'ellipse', (i % 60) * 24, 20 + Math.floor(i / 60) * 24, 20, 16)
    group.children.push(leaf.id)
    doc.nodes[leaf.id] = leaf
    leafIds.push(leaf.id)
  }
  doc.pages[0].children = [frame.id]
  return { doc, boardIds: [frame.id], groupIds: [group.id], markIds: [], leafIds, totalNodes: Object.keys(doc.nodes).length }
}

export type FlowBoards = {
  doc: DesignDocument
  plainBoardId: string
  layoutBoardId: string
  childIds: string[]
}

/** A plain board next to a horizontal auto-layout board; selecting a layout
 * child and dragging it out of the parent bounds opens the tx.flow lane.
 * `filler` leaves enlarge the plain board to reach a target document size
 * without changing the layout island that the drag lives in. */
export function flowBoards(children = 10, filler = 0): FlowBoards & { totalNodes: number } {
  const { nid, mk } = maker()
  const doc = blank('Flow drag probe')
  doc.schemaVersion = 38
  doc.id = nid()
  doc.pages[0].id = nid()
  const plain = mk('frame', 0, 0, 1200, 1200)
  const group = mk('group', 20, 20, 1160, 1160)
  plain.children.push(group.id)
  doc.nodes[plain.id] = plain
  doc.nodes[group.id] = group
  for (let i = 0; i < filler; i++) {
    const leaf = mk(i % 3 ? 'rectangle' : 'ellipse', (i % 40) * 26, 40 + Math.floor(i / 40) * 26, 22, 18)
    group.children.push(leaf.id)
    doc.nodes[leaf.id] = leaf
  }
  const layout = mk('frame', 1500, 0, 900, 1200)
  layout.layout = { ...defaultLayout(), mode: 'horizontal' }
  const childIds: string[] = []
  for (let i = 0; i < children; i++) {
    const child = mk('rectangle', 0, 0, 80, 60)
    layout.children.push(child.id)
    doc.nodes[child.id] = child
    childIds.push(child.id)
  }
  doc.nodes[layout.id] = layout
  doc.pages[0].children = [plain.id, layout.id]
  return { doc, plainBoardId: plain.id, layoutBoardId: layout.id, childIds, totalNodes: Object.keys(doc.nodes).length }
}

/** Absolute world-true local patches for a pointer sample, exactly the way
 * Canvas derives them once per gesture from the gesture-start document. */
export function samplePatches(doc: DesignDocument, ids: readonly string[], dx: number, dy: number): Record<string, { transform: Matrix }> {
  const parents = allParents(doc)
  const patches: Record<string, { transform: Matrix }> = {}
  for (const id of ids) {
    const parent = worldMatrix(doc, parents.get(id)!, parents)
    const world = multiply([1, 0, 0, 1, dx, dy], worldMatrix(doc, id, parents))
    patches[id] = { transform: multiply(inverse(parent), world) }
  }
  return patches
}

export type MoveSample = { patches: Record<string, { transform: Matrix }>; point: { x: number; y: number } }

/** Canvas-order engine calls for one pointer sample: placement query first,
 * then the publishing preview. Returns false when the preview declines. */
export function pointerSample(editor: Editor, ids: readonly string[], sample: MoveSample, allowOversize = false): boolean {
  const move = { ids: [...ids], point: sample.point, force: false, preserveParent: false, allowOversize }
  editor.canvasMovePreview(sample.patches as Record<string, Partial<DesignNode>>, move)
  return editor.preview(sample.patches as Record<string, Partial<DesignNode>>, move)
}

export function linearSamples(ids: readonly string[], doc: DesignDocument, samples: number, dx: number, dy: number, origin: { x: number; y: number }): MoveSample[] {
  const out: MoveSample[] = []
  for (let s = 1; s <= samples; s++)
    out.push({ patches: samplePatches(doc, ids, (dx * s) / samples, (dy * s) / samples), point: { x: origin.x + (dx * s) / samples, y: origin.y + (dy * s) / samples } })
  return out
}
