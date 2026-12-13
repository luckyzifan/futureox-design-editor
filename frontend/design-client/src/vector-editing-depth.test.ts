import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { apply, around, multiply, rotate, worldMatrix } from './geometry'
import { editableNetwork } from './editable-network'
import { interfacePreference } from './interface-preference'
import { blank, identity, node, paint, stroke } from './model'
import { applySketchRotateCopies, rotateCopiesTarget } from './sketch-rotate-copies'
import {
  branchEdgeFromVertex,
  clearRotateCopiesPreview,
  commitVectorBranch,
  computeRotateCopyPreviewOutlines,
  findPaintBucketHoverFace,
  findScissorsHoverSegment,
  getRotateCopiesPreview,
  setRotateCopiesPreview,
  updateRotateCopiesCenter,
  vectorNetworkStats,
  vertexDegree,
} from './vector-editing-depth'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function networkDoc() {
  const doc = blank('vector-depth')
  const shape = node('vector', 40, 60, 100, 100)
  shape.fills = [paint('#3b82f6')]
  shape.strokes = [stroke('#111827', 2)]
  shape.network = {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 100, y: 0 },
      { id: 'v2', x: 100, y: 100 },
      { id: 'v3', x: 0, y: 100 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' },
      { id: 'e3', from: 'v3', to: 'v0' },
    ],
    fillRule: 'nonzero',
    filledFaces: [['e0', 'e1', 'e2', 'e3']],
  }
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  return { doc, shape }
}

test('branchEdgeFromVertex adds a third edge at one vertex and keeps filled faces', () => {
  const { shape } = networkDoc()
  const base = shape.network!
  expect(vertexDegree(base, 'v1')).toBe(2)
  expect(vectorNetworkStats(base).hubVertexIds).toEqual([])
  const branched = branchEdgeFromVertex(base, 'v1', { x: 160, y: 40 }, { vertexId: 'v4', edgeId: 'e4' })
  expect(branched).not.toBeNull()
  expect(vertexDegree(branched!.network, 'v1')).toBe(3)
  expect(vectorNetworkStats(branched!.network)).toEqual({
    vertexCount: 5, edgeCount: 5, hubVertexIds: ['v1'], filledFaceCount: 1,
  })
  expect(branched!.network.filledFaces).toEqual([['e0', 'e1', 'e2', 'e3']])
  expect(branchEdgeFromVertex(base, 'missing', { x: 1, y: 1 })).toBeNull()
  expect(branchEdgeFromVertex(base, 'v1', { x: 100, y: 0 })).toBeNull()
  expect(branchEdgeFromVertex(base, 'v1', { x: Number.NaN, y: 1 })).toBeNull()
})

test('commitVectorBranch turns a rectangle corner into a 3-edge hub and undoes once', () => {
  const doc = blank('branch')
  const rect = node('rectangle', 10, 20, 100, 80)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([rect.id])
  editor.set({ tool: 'vector' })
  const draft = editableNetwork(rect, false)
  const sourceId = draft.vertices[0].id
  editor.set({ editingVertex: sourceId, editingVertices: [sourceId] })
  const before = editor.state.doc
  const world = apply(worldMatrix(editor.state.doc, rect.id), { x: draft.vertices[0].x + 36, y: draft.vertices[0].y + 18 })
  expect(commitVectorBranch(editor, rect.id, sourceId, world, false)).toBe(true)
  const next = editor.state.doc.nodes[rect.id]
  expect(next.kind).toBe('vector')
  expect(vertexDegree(next.network!, sourceId)).toBe(3)
  expect(vectorNetworkStats(next.network!).hubVertexIds).toEqual([sourceId])
  expect(editor.state.editingVertex).not.toBe(sourceId)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('scissors hover matches the 8px cut tolerance and ignores locked geometry', () => {
  const { doc, shape } = networkDoc()
  const matrix = worldMatrix(doc, shape.id)
  const hit = findScissorsHoverSegment(shape, matrix, { x: 65, y: 63 }, 1)
  expect(hit).not.toBeNull()
  expect(hit!.edgeId).toBe('e0')
  expect(hit!.cutPointWorld.x).toBeCloseTo(65, 1)
  expect(hit!.cutPointWorld.y).toBeCloseTo(60, 1)
  expect(hit!.parameter).toBeCloseTo(0.25, 2)
  expect(findScissorsHoverSegment(shape, matrix, { x: 90, y: 80 }, 1)).toBeNull()
  expect(findScissorsHoverSegment(shape, matrix, { x: 90, y: 63 }, 4)).toBeNull()
  shape.locked = true
  expect(findScissorsHoverSegment(shape, matrix, { x: 90, y: 60 }, 1)).toBeNull()
})

test('paint bucket hover outlines the closed face under the pointer', () => {
  const outline = node('rectangle', 0, 0, 100, 80)
  outline.fills = []
  outline.strokes = [stroke()]
  const inside = findPaintBucketHoverFace(outline, identity(), { x: 50, y: 40 })
  expect(inside).not.toBeNull()
  expect(inside!.nodeId).toBe(outline.id)
  expect(inside!.d.length).toBeGreaterThan(8)
  expect(findPaintBucketHoverFace(outline, identity(), { x: 400, y: 400 })).toBeNull()
  const filled = node('rectangle', 0, 0, 100, 80)
  const filledHit = findPaintBucketHoverFace(filled, identity(), { x: 40, y: 30 })
  expect(filledHit?.d.length).toBeGreaterThan(8)
  expect(findPaintBucketHoverFace(filled, identity(), { x: -20, y: -20 })).toBeNull()
})

test('rotate copies preview and commit use the dragged center in one undo step', () => {
  const doc = blank('rotate-preview')
  const petal = node('rectangle', 100, 40, 20, 60)
  doc.nodes = { [petal.id]: petal }
  doc.pages[0].children = [petal.id]
  const editor = new Editor(doc)
  editors.push(editor)
  interfacePreference.set({ uiMode: 'sketch' })
  editor.select([petal.id])
  const target = rotateCopiesTarget(editor)!
  const customCenter = { x: 110, y: 150 }
  const outlines = computeRotateCopyPreviewOutlines(target, 5, customCenter)
  expect(outlines).toHaveLength(5)
  expect(outlines[0].angle).toBeCloseTo(60, 6)
  expect(outlines[0].polygons[0]).toHaveLength(4)
  const untouched = computeRotateCopyPreviewOutlines(target, 5, target.center)
  expect(outlines[0].polygons[0][0]).not.toEqual(untouched[0].polygons[0][0])
  setRotateCopiesPreview(editor, { target, copies: 5, center: target.center })
  updateRotateCopiesCenter(editor, customCenter)
  expect(getRotateCopiesPreview(editor)?.center).toEqual(customCenter)
  const sourceWorld = worldMatrix(editor.state.doc, petal.id)
  const before = editor.state.doc
  const result = applySketchRotateCopies(editor, target, 5, customCenter)
  expect(result?.status).toBe('committed')
  expect(editor.state.doc.pages[0].children).toHaveLength(6)
  expect(editor.state.selection).toContain(petal.id)
  editor.state.selection.filter(id => id !== petal.id).forEach((id, index) => {
    const expected = multiply(around(customCenter, rotate(60 * (index + 1))), sourceWorld)
    const actual = worldMatrix(editor.state.doc, id)
    actual.forEach((value, at) => expect(value).toBeCloseTo(expected[at], 6))
  })
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  clearRotateCopiesPreview(editor)
  expect(getRotateCopiesPreview(editor)).toBeNull()
})
