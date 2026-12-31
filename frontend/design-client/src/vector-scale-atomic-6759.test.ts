import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { apply } from './geometry'
import { blank, node, type DesignNode } from './model'
import { registerPendingEdit } from './pending-edits'
import { vectorVertexKey } from './vector-vertex-key'
import {
  scaleSelectedVectorVertices, scaleSelectedVectorVerticesPatches, selectedVectorScaleFrame,
} from './vector-vertex-scale'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function line(x: number, width: number) {
  const shape = node('vector', x, 0, width, 10)
  shape.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: width, y: 10 }],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    fillRule: 'nonzero',
  }
  return shape
}

function editing(layers: DesignNode[], points: string[]) {
  const doc = blank()
  const selection = layers.map(layer => layer.id)
  for (const layer of layers) doc.nodes[layer.id] = layer
  doc.pages[0].children = selection
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select(selection)
  editor.set({ tool: 'vector', editingVertices: points, editingVertex: points[0] })
  editor.set({ tool: 'scale' })
  return editor
}

function worldPoints(shape: DesignNode) {
  return shape.network?.vertices.map(vertex => apply(shape.transform, vertex))
}

function expectRejected(editor: Editor, factor: number) {
  const { doc, selection, editingVertices, editingVertex, version } = editor.state
  const preview = scaleSelectedVectorVerticesPatches(doc, selection, editingVertices, editingVertex, factor, { x: 0, y: 0 })
  expect(preview).toEqual({})
  expect(scaleSelectedVectorVertices(editor, factor, { x: 0, y: 0 })).toBe(false)
  expect(editor.state.doc).toBe(doc)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
}

test.each(['foreign layer', 'missing point', 'wrong owner', 'empty point', 'unknown legacy ID'] as const)(
  '#6759 ignores the entire K edit for a stale selection (%s)',
  reason => {
    const a = line(10, 20), b = line(70, 20)
    const stale = {
      'foreign layer': vectorVertexKey('removed', 'a'),
      'missing point': vectorVertexKey(a.id, 'removed'),
      'wrong owner': vectorVertexKey(b.id, 'only-a'),
      'empty point': vectorVertexKey(b.id, ''),
      'unknown legacy ID': 'removed',
    }[reason]
    a.network?.vertices.push({ id: 'only-a', x: 4, y: 2 })
    const keys = [vectorVertexKey(a.id, 'a'), vectorVertexKey(a.id, 'b'), stale]
    const editor = editing([a, b], keys)
    expectRejected(editor, 2)
    expect(selectedVectorScaleFrame(editor.state.doc, editor.state.selection, keys, keys[0])).toBeNull()
  },
)

test('#6759 scaling keeps duplicate vertex IDs scoped, with one undo for the whole selection', () => {
  const a = line(10, 20), b = line(70, 20)
  const keys = [vectorVertexKey(a.id, 'a'), vectorVertexKey(b.id, 'b')]
  const editor = editing([a, b], [...keys, keys[0]])
  const before = editor.state.doc
  expect(scaleSelectedVectorVertices(editor, 2)).toBe(true)
  const after = editor.state.doc
  expect(worldPoints(after.nodes[a.id])).toEqual([{ x: -30, y: -5 }, { x: 30, y: 10 }])
  expect(worldPoints(after.nodes[b.id])).toEqual([{ x: 70, y: 0 }, { x: 130, y: 15 }])
  editor.undo()
  expect(editor.state.doc.nodes).toEqual(before.nodes)
  editor.redo()
  expect(editor.state.doc.nodes).toEqual(after.nodes)
})

test('#6759 a pending point edit is kept without scaling the remaining points or adding an undo', () => {
  const shape = line(10, 20)
  const editor = editing([shape], ['a', 'b'])
  const before = editor.state.doc
  const unregister = registerPendingEdit(editor, {
    dirty: () => true,
    commit: () => {
      unregister()
      return editor.change('Replace endpoint', draft => {
        const network = draft.nodes[shape.id].network
        if (!network) throw new Error('Missing test network')
        network.vertices[1].id = 'new'
        network.edges[0].to = 'new'
      }).status === 'committed'
    },
  })
  expect(scaleSelectedVectorVertices(editor, 2, { x: 0, y: 0 })).toBe(false)
  expect(editor.state.doc.nodes[shape.id].network?.vertices[1].id).toBe('new')
  expect(worldPoints(editor.state.doc.nodes[shape.id])).toEqual(worldPoints(shape))
  editor.undo()
  expect(editor.state.doc.nodes).toEqual(before.nodes)
  expect(editor.canUndo).toBe(false)
})

test('#6759 legacy IDs can match multiple layers and a qualified selection may target just one layer', () => {
  const a = line(10, 20), b = line(70, 20)
  const editor = editing([a, b], ['a'])
  const { doc, selection } = editor.state
  expect(selectedVectorScaleFrame(doc, selection, ['a'], 'a')?.vertexCount).toBe(2)
  expect(selectedVectorScaleFrame(doc, selection, [], vectorVertexKey(b.id, 'a'))?.layerIds).toEqual([b.id])
})

test('#6759 an excessive scale must not clip the second path and commit the first', () => {
  const a = line(0, 2), b = line(0, 3000)
  const editor = editing([a, b], ['a', 'b'])
  expectRejected(editor, 5000)
})

test('#6759 handles outside the coordinate limit after normalization reject the entire edit', () => {
  const shape = line(0, 10)
  if (!shape.network) throw new Error('Missing test network')
  shape.network.edges[0].c1 = { x: 2500, y: 0 }
  shape.network.edges[0].c2 = { x: 0, y: 10 }
  expectRejected(editing([shape], ['a', 'b']), 5000)
})

test('#6759 temporary coordinates outside the limit are legal when rebasing brings them in range', () => {
  const shape = line(2000, 10)
  const editor = editing([shape], ['a', 'b'])
  expect(scaleSelectedVectorVertices(editor, 5000, { x: 1, y: 0 })).toBe(true)
  expect(worldPoints(editor.state.doc.nodes[shape.id])).toEqual([{ x: 9995001, y: 0 }, { x: 10045001, y: 50000 }])
})

test('#6759 the exact coordinate limit remains a legal scale', () => {
  const shape = line(0, 2000)
  const editor = editing([shape], ['a', 'b'])
  expect(scaleSelectedVectorVertices(editor, 5000, { x: 0, y: 0 })).toBe(true)
  expect(worldPoints(editor.state.doc.nodes[shape.id])?.[1]).toEqual({ x: 1e7, y: 50000 })
})
