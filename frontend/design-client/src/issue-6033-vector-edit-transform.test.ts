import { afterEach, expect, test } from 'vitest'
import { alignmentAvailability, alignSelection } from './alignment-availability'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { apply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { cancelQuadTransform, endQuadTransform, moveQuadCorner, moveQuadEdge, quadTransformSnapshot, requestQuadTransform } from './quad-transform-session'
import { movedQuadCorner, movedQuadEdge, type Quad } from './quad-transform'
import { deleteSketchInteriorAnchor } from './sketch-path-commands'
import { retractSelectedVectorHandle } from './vector-multi-edit'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function makeEditor(doc: DesignDocument, sketch = true) {
  interfacePreference.set({ uiMode: sketch ? 'sketch' : 'figma', locale: 'zh-CN' })
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function squareNetwork(id: string, size = 100) {
  return {
    fillRule: 'nonzero' as const,
    vertices: [
      { id: `${id}0`, x: 0, y: 0 }, { id: `${id}1`, x: size, y: 0 },
      { id: `${id}2`, x: size, y: size }, { id: `${id}3`, x: 0, y: size },
    ],
    edges: [
      { id: `${id}e0`, from: `${id}0`, to: `${id}1`, c1: { x: 20, y: 0 }, c2: { x: 80, y: 0 } },
      { id: `${id}e1`, from: `${id}1`, to: `${id}2` },
      { id: `${id}e2`, from: `${id}2`, to: `${id}3` },
      { id: `${id}e3`, from: `${id}3`, to: `${id}0` },
    ],
  }
}

function twoShapeDocument() {
  const doc = blank('multi vector')
  doc.schemaVersion = 19
  const a = node('vector', 100, 100, 100, 100)
  a.fills = [paint('#0d99ff')]
  a.network = squareNetwork('a')
  const b = node('vector', 300, 140, 100, 100)
  b.fills = [paint('#ef4444')]
  b.network = squareNetwork('b')
  b.transform = [1, 0, 0, 1, 500, 140]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  return { doc, a, b }
}

test('multi-shape vertex align and distribute operate in world space with handles', () => {
  const { doc, a, b } = twoShapeDocument()
  const editor = makeEditor(doc)
  editor.select([a.id, b.id])
  editor.set({ tool: 'vector', editingVertex: 'a0', editingVertices: ['a0', 'a2', 'b0'] })
  expect(alignmentAvailability(editor)).toEqual({ align: true, distribute: true })
  alignSelection(editor, 'y', 'start')
  const afterAlign = editor.state.doc
  const worldY = (nodeId: string, vertexId: string) => {
    const live = afterAlign.nodes[nodeId]
    const vertex = live.network!.vertices.find(point => point.id === vertexId)!
    return apply(worldMatrix(afterAlign, nodeId), vertex).y
  }
  expect(worldY(a.id, 'a0')).toBeCloseTo(worldY(a.id, 'a2'), 8)
  expect(worldY(a.id, 'a0')).toBeCloseTo(100, 8)
  expect(worldY(b.id, 'b0')).toBeCloseTo(100, 8)
  const edge = afterAlign.nodes[a.id].network!.edges[0]
  expect(edge.c1).toMatchObject({ x: 20, y: 0 })
  expect(edge.c2).toMatchObject({ x: 80, y: 0 })
  editor.undo()
  expect(editor.state.doc).toEqual(doc)

  editor.select([a.id, b.id])
  editor.set({ tool: 'vector', editingVertex: 'a0', editingVertices: ['a0', 'a1', 'b0'] })
  alignSelection(editor, 'x', 'distribute')
  const redistributed = editor.state.doc
  const worldX = (nodeId: string, vertexId: string) => {
    const live = redistributed.nodes[nodeId]
    const vertex = live.network!.vertices.find(point => point.id === vertexId)!
    return apply(worldMatrix(redistributed, nodeId), vertex).x
  }
  expect(worldX(a.id, 'a0')).toBeCloseTo(100, 8)
  expect(worldX(a.id, 'a1')).toBeCloseTo(300, 8)
  expect(worldX(b.id, 'b0')).toBeCloseTo(500, 8)
  const moved = redistributed.nodes[a.id].network!.edges
  expect(moved[0].c2!.x).toBeCloseTo(180, 8)
  expect(moved[0].c1!.x).toBeCloseTo(20, 8)
  editor.undo()
  expect(editor.state.doc).toEqual(doc)
})

test('group edit-selection enters vector editing for all child shapes at once', async () => {
  const { doc, a, b } = twoShapeDocument()
  const group = node('group', 100, 100, 300, 140)
  group.children = [a.id, b.id]
  doc.nodes[group.id] = group
  doc.pages[0].children = [group.id]
  const editor = makeEditor(doc)
  editor.select([group.id])
  await dispatchEditorCommand(editor, 'edit-selection')
  expect(editor.state.tool).toBe('vector')
  expect(editor.state.selection).toEqual([a.id, b.id])
  expect(editor.state.editingVertex).toBeNull()
  expect(editor.state.editingVertices).toEqual([])
})

test('multi-shape delete heals each contour and removes emptied layers in one undo step', () => {
  const { doc, a, b } = twoShapeDocument()
  const editor = makeEditor(doc)
  editor.select([a.id, b.id])
  editor.set({ tool: 'vector', editingVertex: 'a2', editingVertices: ['a2', 'b2'] })
  expect(deleteSketchInteriorAnchor(editor)).toBe(true)
  const healed = editor.state.doc
  expect(healed.nodes[a.id].network!.vertices.map(v => v.id)).not.toContain('a2')
  expect(healed.nodes[a.id].network!.vertices).toHaveLength(3)
  expect(healed.nodes[b.id].network!.vertices.map(v => v.id)).not.toContain('b2')
  expect(healed.nodes[b.id].network!.vertices).toHaveLength(3)
  editor.undo()
  expect(editor.state.doc).toEqual(doc)
})

test('retracting a selected Bézier control removes only that handle', () => {
  const { doc, a } = twoShapeDocument()
  const editor = makeEditor(doc)
  editor.select([a.id])
  editor.set({ tool: 'vector', editingVertex: 'a0', editingVertices: ['a0'], editingHandle: { nodeId: a.id, edgeId: 'ae0', control: 'c1' } })
  expect(retractSelectedVectorHandle(editor)).toBe(true)
  const network = editor.state.doc.nodes[a.id].network!
  expect(network.edges.find(edge => edge.id === 'ae0')!.c1).toBeUndefined()
  expect(network.edges.find(edge => edge.id === 'ae0')!.c2).toEqual({ x: 80, y: 0 })
  expect(network.vertices.some(vertex => vertex.id === 'a0')).toBe(true)
  expect(editor.state.editingHandle).toBeNull()
  editor.undo()
  expect(editor.state.doc).toEqual(doc)
})

test('Transform accepts multiple shapes, moves edge pairs, and Cmd-drag reaches perspective', () => {
  const doc = blank('transform')
  doc.schemaVersion = 19
  const a = node('rectangle', 100, 100, 100, 100)
  a.fills = [paint('#0d99ff')]
  const b = node('rectangle', 300, 140, 100, 100)
  b.fills = [paint('#ef4444')]
  b.transform = [1, 0, 0, 1, 500, 140]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = makeEditor(doc)
  const base: Quad = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]
  const single = movedQuadCorner(base, 0, { x: 15, y: 0 })
  expect(single).toEqual([{ x: 15, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }])
  const edged = movedQuadEdge(base, 0, { x: 50, y: -20 })
  expect(edged).toEqual([{ x: 0, y: -20 }, { x: 100, y: -20 }, { x: 100, y: 100 }, { x: 0, y: 100 }])

  editor.select([a.id, b.id])
  expect(requestQuadTransform(editor)).toBe(true)
  const snapshot = quadTransformSnapshot()
  expect(snapshot?.entries).toHaveLength(2)
  expect(snapshot?.corners[0]).toEqual({ x: 100, y: 100 })
  expect(snapshot?.corners[2]).toEqual({ x: 600, y: 240 })

  moveQuadEdge(editor, 0, { x: 300, y: 80 })
  const sheared = editor.state.doc
  expect(sheared.nodes[a.id].transform).not.toEqual(doc.nodes[a.id].transform)
  expect(sheared.nodes[b.id].transform).not.toEqual(doc.nodes[b.id].transform)
  expect(sheared.nodes[a.id].width).toBe(100)
  expect(sheared.nodes[b.id].width).toBe(100)
  finishAndCancel(editor)
  expect(editor.state.doc).toEqual(doc)

  editor.select([a.id, b.id])
  expect(requestQuadTransform(editor)).toBe(true)
  moveQuadCorner(editor, 0, { x: 120, y: 110 }, { metaKey: true })
  const perspective = editor.state.doc
  expect(perspective.nodes[a.id].kind).toBe('vector')
  expect(perspective.nodes[a.id].network).toBeDefined()
  expect(perspective.nodes[b.id].kind).toBe('vector')
  expect(perspective.nodes[b.id].network).toBeDefined()
  expect(perspective.nodes[a.id].network).not.toEqual(doc.nodes[a.id].network)
  expect(quadTransformSnapshot()?.error).toBeUndefined()
  endQuadTransform(editor)
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc).toEqual(doc)
})

function finishAndCancel(editor: Editor) {
  cancelQuadTransform(editor)
  expect(quadTransformSnapshot()).toBeNull()
}
