import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { around, multiply, rotate, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, type Network } from './model'
import { applySketchRotateCopies, rotateCopiesTarget } from './sketch-rotate-copies'
import {
  branchEdgeFromVertex,
  clearRotateCopiesPreview,
  computeRotateCopyPreviewOutlines,
  findScissorsHoverSegment,
  getRotateCopiesPreview,
  setRotateCopiesPreview,
  subscribeRotateCopiesPreview,
  updateRotateCopiesCenter,
  vectorNetworkStats,
  vertexDegree,
} from './vector-editing-depth'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function makeNetworkDoc() {
  const doc = blank('vector-depth')
  const shape = node('vector', 40, 60, 120, 100)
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

describe('vector network multi-edge branching and statistics', () => {
  test('branchEdgeFromVertex connects 3+ edges to a single vertex and preserves filledFaces', () => {
    const { shape } = makeNetworkDoc()
    const base = shape.network!
    expect(vertexDegree(base, 'v1')).toBe(2)
    expect(vectorNetworkStats(base)).toEqual({
      vertexCount: 4,
      edgeCount: 4,
      hubVertexIds: [],
      filledFaceCount: 1,
    })

    const branched = branchEdgeFromVertex(base, 'v1', { x: 160, y: 40 }, { vertexId: 'v4', edgeId: 'e4' })
    expect(branched).not.toBeNull()
    expect(vertexDegree(branched!.network, 'v1')).toBe(3)
    expect(vectorNetworkStats(branched!.network)).toEqual({
      vertexCount: 5,
      edgeCount: 5,
      hubVertexIds: ['v1'],
      filledFaceCount: 1,
    })
    expect(branched!.network.filledFaces).toEqual([['e0', 'e1', 'e2', 'e3']])

    // Branch a 4th edge from the same hub vertex
    const fourth = branchEdgeFromVertex(branched!.network, 'v1', { x: 140, y: -30 }, { vertexId: 'v5', edgeId: 'e5' })
    expect(fourth).not.toBeNull()
    expect(vertexDegree(fourth!.network, 'v1')).toBe(4)
    expect(vectorNetworkStats(fourth!.network).hubVertexIds).toEqual(['v1'])
  })

  test('branchEdgeFromVertex rejects degenerate or unknown source vertices', () => {
    const network: Network = {
      vertices: [{ id: 'a', x: 10, y: 10 }],
      edges: [],
      fillRule: 'nonzero',
    }
    expect(branchEdgeFromVertex(network, 'missing', { x: 20, y: 20 })).toBeNull()
    expect(branchEdgeFromVertex(network, 'a', { x: 10, y: 10 })).toBeNull()
    expect(branchEdgeFromVertex(network, 'a', { x: Number.NaN, y: 20 })).toBeNull()
  })
})

describe('scissors hover segment hit detection', () => {
  test('detects hovered edge segment within 8 screen pixels and ignores distant points', () => {
    const { doc, shape } = makeNetworkDoc()
    const entries = [{ id: shape.id, matrix: worldMatrix(doc, shape.id) }]

    // Top edge e0 runs in world space from (40, 60) to (140, 60)
    const hit = findScissorsHoverSegment(doc, entries, { x: 90, y: 63 }, 1, shape.id)
    expect(hit).not.toBeNull()
    expect(hit!.nodeId).toBe(shape.id)
    expect(hit!.edgeId).toBe('e0')
    expect(hit!.cutPointWorld.x).toBeCloseTo(90, 2)
    expect(hit!.cutPointWorld.y).toBeCloseTo(60, 2)
    expect(hit!.parameter).toBeCloseTo(0.5, 2)
    expect(hit!.d).toContain('M0,0')

    // Too far away (> 8px at zoom=1) returns null
    const miss = findScissorsHoverSegment(doc, entries, { x: 90, y: 80 }, 1, shape.id)
    expect(miss).toBeNull()

    // Locked or invisible layers are ignored
    shape.locked = true
    expect(findScissorsHoverSegment(doc, entries, { x: 90, y: 60 }, 1, shape.id)).toBeNull()
  })
})

describe('Sketch Rotate Copies live preview and custom pivot center', () => {
  test('computes preview polygons around custom center and commits around that exact center', () => {
    const doc = blank('rotate-preview')
    const petal = node('rectangle', 100, 40, 20, 60)
    doc.nodes = { [petal.id]: petal }
    doc.pages[0].children = [petal.id]
    const editor = new Editor(doc)
    editors.push(editor)
    interfacePreference.set({ uiMode: 'sketch' })
    editor.select([petal.id])

    const target = rotateCopiesTarget(editor)!
    expect(target).not.toBeNull()
    const customCenter = { x: 110, y: 150 }

    const outlines = computeRotateCopyPreviewOutlines(target, 5, customCenter)
    expect(outlines).toHaveLength(5)
    expect(outlines[0].angle).toBeCloseTo(60, 6)
    expect(outlines[4].angle).toBeCloseTo(300, 6)
    expect(outlines[0].polygons).toHaveLength(1)
    expect(outlines[0].polygons[0]).toHaveLength(4)

    // Preview store notifies listeners and updates center live
    let notifications = 0
    const unsub = subscribeRotateCopiesPreview(editor, () => { notifications++ })
    setRotateCopiesPreview(editor, { target, copies: 5, center: target.center })
    expect(getRotateCopiesPreview(editor)?.copies).toBe(5)
    updateRotateCopiesCenter(editor, customCenter)
    expect(getRotateCopiesPreview(editor)?.center).toEqual(customCenter)
    expect(notifications).toBe(2)

    const sourceWorld = worldMatrix(editor.state.doc, petal.id)
    const before = editor.state.doc
    const result = applySketchRotateCopies(editor, target, 5, customCenter)
    expect(result?.status).toBe('committed')
    expect(editor.state.doc.pages[0].children).toHaveLength(6)
    expect(editor.state.selection).toHaveLength(5)
    editor.state.selection.forEach((id, idx) => {
      const expected = multiply(around(customCenter, rotate(60 * (idx + 1))), sourceWorld)
      const actual = worldMatrix(editor.state.doc, id)
      actual.forEach((val, at) => expect(val).toBeCloseTo(expected[at], 6))
    })

    // Single undo step reverts cleanly
    editor.undo()
    expect(editor.state.doc).toEqual(before)

    clearRotateCopiesPreview(editor)
    expect(getRotateCopiesPreview(editor)).toBeNull()
    unsub()
  })
})
