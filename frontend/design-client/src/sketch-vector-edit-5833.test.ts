import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand, resolveDesktopEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { apply, inverse, subtreeWorldBox, worldMatrix } from './geometry'
import { offsetBakeCreatesLayerPreferred, setOffsetBakeCreatesLayerPreferred } from './offset-path-copy-preference'
import {
  canJoinSelectionPaths, deleteSketchInteriorAnchor, sketchDeletionLeavesNoEdge,
} from './sketch-path-commands'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { editablePointNetwork } from './editable-network'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  setOffsetBakeCreatesLayerPreferred(true)
})

function sketchEditor(doc: DesignDocument): Editor {
  interfacePreference.set({ uiMode: 'sketch' })
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function openChainDocument() {
  const doc = blank('Join three open paths')
  doc.schemaVersion = 19
  const makeSegment = (name: string, x: number, y: number, toX: number, toY: number, id: string) => {
    const segment = node('vector', Math.min(x, toX), Math.min(y, toY), Math.abs(toX - x) || 1, Math.abs(toY - y) || 1)
    segment.name = name
    segment.fills = []
    segment.strokes = [stroke('#111827', 3)]
    segment.transform = [1, 0, 0, 1, Math.min(x, toX), Math.min(y, toY)]
    segment.network = {
      vertices: [
        { id: `${id}p0`, x: x - Math.min(x, toX), y: y - Math.min(y, toY) },
        { id: `${id}p1`, x: toX - Math.min(x, toX), y: toY - Math.min(y, toY) },
      ],
      edges: [{ id: `${id}e0`, from: `${id}p0`, to: `${id}p1` }],
      fillRule: 'evenodd',
    }
    return segment
  }
  const bottom = makeSegment('Bottom', 0, 0, 50, 0, 'a')
  const middle = makeSegment('Middle', 50, 0, 100, 0, 'b')
  const top = makeSegment('Top', 100, 0, 100, 80, 'c')
  doc.nodes = Object.fromEntries([bottom, middle, top].map(layer => [layer.id, layer]))
  doc.pages[0].children = [bottom.id, middle.id, top.id]
  return { doc, bottom, middle, top }
}

test('Join folds three selected open paths into one contour in a single undo step (#5833)', async () => {
  const { doc, bottom, middle, top } = openChainDocument()
  const editor = sketchEditor(doc)
  editor.select([bottom.id, middle.id, top.id])
  expect(canJoinSelectionPaths(editor)).toBe(true)
  const command = resolveDesktopEditorCommand('join-paths')
  expect(command).toBeTruthy()
  await dispatchEditorCommand(editor, command!)
  const after = editor.state.doc
  expect(after.nodes[middle.id]).toBeUndefined()
  expect(after.nodes[top.id]).toBeUndefined()
  expect(after.pages[0].children).toEqual([bottom.id])
  const merged = after.nodes[bottom.id]
  expect(merged.kind).toBe('vector')
  expect(merged.network!.vertices).toHaveLength(4)
  expect(merged.network!.edges).toHaveLength(3)
  const points = merged.network!.vertices.map(vertex => `${vertex.x},${vertex.y}`)
  expect(points).toEqual(['0,0', '50,0', '100,0', '100,80'])
  expect(editor.state.selection).toEqual([bottom.id])
  editor.undo()
  expect(editor.state.doc.pages[0].children).toEqual([bottom.id, middle.id, top.id])
  expect(editor.state.doc.nodes[middle.id].network!.vertices).toHaveLength(2)
  expect(editor.canUndo).toBe(false)
})

test('Join admits a plain Line through its exact rendered segment and keeps it as the retained path (#5833)', async () => {
  const doc = blank('Join a line')
  doc.schemaVersion = 19
  const arc = node('vector', 0, 0, 60, 40)
  arc.fills = []
  arc.strokes = [stroke('#111827', 3)]
  arc.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 50, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
    fillRule: 'evenodd',
  }
  const line = node('line', 50, 0, 50, 0)
  line.strokes = [stroke('#111827', 3)]
  doc.nodes = { [arc.id]: arc, [line.id]: line }
  doc.pages[0].children = [line.id, arc.id]
  const editor = sketchEditor(doc)
  editor.select([line.id, arc.id])
  expect(canJoinSelectionPaths(editor)).toBe(true)
  await dispatchEditorCommand(editor, 'join-paths')
  const merged = editor.state.doc.nodes[line.id]
  expect(merged).toBeDefined()
  expect(editor.state.doc.nodes[arc.id]).toBeUndefined()
  // The retained plain Line is now a full path, not a straight primitive.
  expect(merged.kind).toBe('vector')
  expect(merged.network!.vertices).toHaveLength(3)
  expect(merged.network!.edges).toHaveLength(2)
  expect(merged.network!.vertices.map(vertex => `${vertex.x},${vertex.y}`)).toEqual(['0,0', '50,0', '100,0'])
  editor.undo()
  expect(editor.state.doc.nodes[line.id].kind).toBe('line')
  expect(editor.state.doc.nodes[line.id].network).toBeUndefined()
})

test('Join still preserves the document when an open path carries a visible fill (kept failure-closed guard)', () => {
  const { doc, bottom, middle, top } = openChainDocument()
  bottom.fills = [paint('#ef4444')]
  const editor = sketchEditor(doc)
  editor.select([bottom.id, middle.id, top.id])
  const before = editor.state.doc
  expect(canJoinSelectionPaths(editor)).toBe(false)
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

function rectangleDocument(radii?: number[]) {
  const doc = blank('multi delete')
  doc.schemaVersion = 19
  const rect = node('vector', 10, 20, 100, 100)
  rect.fills = [paint('#0d99ff')]
  rect.network = {
    vertices: [
      { id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 },
      { id: 'c', x: 100, y: 100 }, { id: 'd', x: 0, y: 100 },
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' },
      { id: 'cd', from: 'c', to: 'd' }, { id: 'da', from: 'd', to: 'a' },
    ],
    fillRule: 'evenodd',
  }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = sketchEditor(doc)
  if (radii) {
    editor.change('radii', draft => {
      setSketchNodeBinding(draft, draft.nodes[rect.id], 'sketchPointCornerRadii', JSON.stringify(radii))
    })
  }
  return { editor, rect }
}

function selectPoints(editor: Editor, rect: DesignNode, ids: string[]) {
  editor.select([rect.id])
  editor.set({ tool: 'vector', editingVertex: ids[0], editingVertices: ids })
}

test('Backspace with two diagonal anchors heals the closed rectangle into one open segment, not a ghost (#5833)', () => {
  const { editor, rect } = rectangleDocument([8, 0, 8, 0])
  selectPoints(editor, rect, ['a', 'c'])
  expect(deleteSketchInteriorAnchor(editor)).toBe(true)
  const after = editor.state.doc.nodes[rect.id]
  expect(after).toBeDefined()
  expect(after.network!.vertices).toHaveLength(2)
  expect(after.network!.edges).toHaveLength(1)
  const vertices = after.network!.vertices.map(vertex => vertex.id).sort()
  expect(vertices).toEqual(['b', 'd'])
  const edge = after.network!.edges[0]
  expect([edge.from, edge.to].sort()).toEqual(['b', 'd'])
  // Point corner radii follow the surviving anchors instead of stranding four.
  expect(readSketchNodeBinding(editor.state.doc, after, 'sketchPointCornerRadii')).toBe(JSON.stringify([0, 0]))
  editor.undo()
  expect(editor.state.doc.nodes[rect.id].network!.edges).toHaveLength(4)
  expect(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[rect.id], 'sketchPointCornerRadii'))
    .toBe(JSON.stringify([8, 0, 8, 0]))
})

test('Backspace on a two-anchor gap heals across the deleted run with straight entry/exit handles preserved', () => {
  const doc = blank('open chain delete')
  doc.schemaVersion = 19
  const path = node('vector', 0, 0, 150, 50)
  path.fills = []
  path.strokes = [stroke('#111827', 3)]
  path.network = {
    vertices: [
      { id: 'a', x: 0, y: 0 }, { id: 'b', x: 50, y: 0 }, { id: 'c', x: 100, y: 50 }, { id: 'd', x: 150, y: 50 },
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b', c1: { x: 10, y: 0 }, c2: { x: 40, y: 0 } },
      { id: 'bc', from: 'b', to: 'c' },
      { id: 'cd', from: 'c', to: 'd', c1: { x: 120, y: 50 }, c2: { x: 140, y: 50 } },
    ],
    fillRule: 'evenodd',
  }
  doc.nodes[path.id] = path
  doc.pages[0].children = [path.id]
  const editor = sketchEditor(doc)
  selectPoints(editor, path, ['b', 'c'])
  expect(deleteSketchInteriorAnchor(editor)).toBe(true)
  const healed = editor.state.doc.nodes[path.id].network!
  expect(healed.vertices.map(vertex => vertex.id).sort()).toEqual(['a', 'd'])
  expect(healed.edges).toHaveLength(1)
  const bridge = healed.edges[0]
  expect([bridge.from, bridge.to]).toEqual(['a', 'd'])
  // The bridge keeps the tangents of the deleted run's boundary edges.
  expect(bridge.c1).toEqual({ x: 10, y: 0 })
  expect(bridge.c2).toEqual({ x: 140, y: 50 })
  editor.undo()
  expect(editor.state.doc.nodes[path.id].network!.edges).toHaveLength(3)
})

test('Backspace that can no longer carry an edge removes the layer instead of leaving a zero-edge ghost (#5833)', () => {
  const { editor, rect } = rectangleDocument()
  selectPoints(editor, rect, ['a', 'b', 'c'])
  expect(deleteSketchInteriorAnchor(editor)).toBe(true)
  expect(editor.state.doc.nodes[rect.id]).toBeUndefined()
  expect(editor.state.doc.pages[0].children).not.toContain(rect.id)
  expect(editor.state.editingVertices).toEqual([])
  editor.undo()
  expect(editor.state.doc.nodes[rect.id]).toBeDefined()
})

test('sketchDeletionLeavesNoEdge flags fallback deletions that would strand invisible vertices', () => {
  const { editor, rect } = rectangleDocument()
  const live = editor.state.doc.nodes[rect.id]
  expect(sketchDeletionLeavesNoEdge(live, new Set(['a', 'c']))).toBe(true)
  expect(sketchDeletionLeavesNoEdge(live, new Set(['a']))).toBe(false)
  expect(sketchDeletionLeavesNoEdge(undefined, new Set(['a']))).toBe(false)
})

test('scaleSelection scales locked descendants with the subtree instead of leaving them misaligned (#5833)', () => {
  const doc = blank('locked child scale')
  const frame = node('frame', 0, 0, 100, 100)
  const child = node('rectangle', 10, 10, 40, 40)
  child.locked = true
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([frame.id])
  expect(editor.scaleSelection(2)).toBe(true)
  const scaledFrame = editor.state.doc.nodes[frame.id]
  const scaledChild = editor.state.doc.nodes[child.id]
  expect(scaledFrame.transform[4]).toBe(-50)
  expect(scaledFrame.width).toBe(200)
  // The locked child doubles in size and follows the scaled parent space.
  expect(scaledChild.width).toBe(80)
  expect(scaledChild.transform[4]).toBe(20)
  expect(scaledChild.transform[5]).toBe(20)
  editor.undo()
  expect(editor.state.doc.nodes[child.id].width).toBe(40)
})

test('baked path offsets keep an editable contour and a deleted anchor heals without a ghost (#5833)', () => {
  const doc = blank('bake offset editable')
  doc.schemaVersion = 19
  const shape = node('rectangle', 20, 20, 100, 100)
  shape.fills = [paint('#0d99ff')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = sketchEditor(doc)
  editor.select([shape.id])
  expect(editor.bakePathOffset(shape.id, 12, false)).toBe(true)
  const baked = editor.state.doc.nodes[shape.id]
  expect(baked.kind).toBe('vector')
  expect(baked.vectorGeometry).toBeDefined()
  // The bake now carries the authored contour as an editable corner source.
  expect(baked.vectorGeometry!.cornerSource).toBeDefined()
  expect(baked.vectorGeometry!.cornerSource!.network.vertices.length).toBeGreaterThan(2)
  expect(baked.vectorGeometry!.cornerSource!.radii).toEqual(
    baked.vectorGeometry!.cornerSource!.network.vertices.map(() => 0),
  )
  // Rendering geometry is unchanged apart from the editable source.
  expect(baked.network).toBeUndefined()

  // A Backspace on the baked outline heals like any authored closed contour.
  editor.set({ tool: 'vector' })
  const network = editablePointNetwork(baked, true)
  const first = network.vertices[0].id
  editor.select([shape.id])
  editor.set({ editingVertex: first, editingVertices: [first] })
  expect(deleteSketchInteriorAnchor(editor)).toBe(true)
  const healed = editor.state.doc.nodes[shape.id]
  expect(healed.vectorGeometry?.cornerSource?.network.vertices.length ?? 0)
    .toBe(network.vertices.length - 1)
  editor.undo()
  expect(editor.state.doc.nodes[shape.id].vectorGeometry!.cornerSource!.network.vertices.length)
    .toBe(network.vertices.length)
})

test('the offset Create-new-layer preference defaults to keeping the original and is shared (#5833)', () => {
  expect(offsetBakeCreatesLayerPreferred()).toBe(true)
  setOffsetBakeCreatesLayerPreferred(false)
  expect(offsetBakeCreatesLayerPreferred()).toBe(false)

  const doc = blank('offset copy bake')
  doc.schemaVersion = 19
  const shape = node('rectangle', 20, 20, 100, 100)
  shape.fills = [paint('#0d99ff')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = sketchEditor(doc)
  editor.select([shape.id])
  expect(editor.bakePathOffset(shape.id, 8, true)).toBe(true)
  // New-layer bake keeps the original layer untouched and selects the copy.
  const original = editor.state.doc.nodes[shape.id]
  expect(original.pathOffset).toBeUndefined()
  expect(original.vectorGeometry).toBeUndefined()
  expect(editor.state.selection).not.toEqual([shape.id])
  const copy = editor.state.doc.nodes[editor.state.selection[0]]
  expect(copy.vectorGeometry).toBeDefined()
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
  editor.undo()
  expect(editor.state.doc.pages[0].children).toEqual([shape.id])
  expect(editor.state.doc.nodes[shape.id].pathOffset).toBeUndefined()
})

test('cross-artboard rotate-90 of stale Sketch groups measures the child subtree, not the stored frame (#5833)', async () => {
  const doc = blank('stale group rotate')
  const makeArtboard = (offsetX: number) => {
    const frame = node('frame', offsetX, 0, 300, 300)
    // The stored group frame (0..100) is stale: its children actually draw at
    // (offset+180..offset+260, 180..200) in world space.
    const group = node('group', 0, 0, 100, 100)
    const left = node('rectangle', 180, 180, 20, 20)
    const right = node('rectangle', 240, 180, 20, 20)
    group.children = [left.id, right.id]
    doc.nodes[frame.id] = frame
    doc.nodes[group.id] = group
    doc.nodes[left.id] = left
    doc.nodes[right.id] = right
    doc.pages[0].children.push(frame.id)
    frame.children = [group.id]
    return { frame, group, left, right }
  }
  const first = makeArtboard(0)
  const second = makeArtboard(400)
  const editor = sketchEditor(doc)
  editor.select([first.group.id, second.group.id])
  await dispatchEditorCommand(editor, 'rotate-90-right')
  // The true subtree box of each group is (offset+180..offset+260, 180..200);
  // its center owns the per-group rotation. A stale (0..100) stored frame
  // would swing the children far away. Children follow the group matrix.
  const worldCenter = (id: string) => {
    const n = editor.state.doc.nodes[id]
    const wm = worldMatrix(editor.state.doc, id)
    return apply(wm, { x: n.width / 2, y: n.height / 2 })
  }
  expect(worldCenter(first.left.id)).toEqual({ x: 220, y: 160 })
  expect(worldCenter(first.right.id)).toEqual({ x: 220, y: 220 })
  expect(worldCenter(second.left.id)).toEqual({ x: 620, y: 160 })
  expect(worldCenter(second.right.id)).toEqual({ x: 620, y: 220 })
  editor.undo()
  expect(editor.state.doc.nodes[first.left.id].transform[4]).toBe(180)
})

test('subtreeWorldBox unions plain Sketch group children instead of the stale stored frame (#5833)', () => {
  const doc = blank('subtree box')
  const group = node('group', 0, 0, 100, 100)
  const childA = node('rectangle', 180, 180, 20, 20)
  const childB = node('rectangle', 240, 180, 20, 20)
  group.children = [childA.id, childB.id]
  doc.nodes = { [group.id]: group, [childA.id]: childA, [childB.id]: childB }
  expect(subtreeWorldBox(doc, group.id)).toEqual({ x: 180, y: 180, width: 80, height: 20 })
  // Frames keep their own authored box.
  const frame = node('frame', 10, 10, 300, 300)
  doc.nodes[frame.id] = frame
  expect(subtreeWorldBox(doc, frame.id)).toEqual({ x: 10, y: 10, width: 300, height: 300 })
  // A basis matrix expresses the box in another frame's coordinates.
  const basis = inverse(worldMatrix(doc, frame.id))
  expect(subtreeWorldBox(doc, group.id, undefined, basis)).toEqual({ x: 170, y: 170, width: 80, height: 20 })
})
