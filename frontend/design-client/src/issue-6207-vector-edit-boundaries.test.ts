import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument, type Network } from './model'
import { deleteSketchInteriorAnchor } from './sketch-path-commands'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function pentagonDocument(): { editor: Editor; layerId: string; network: Network } {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc: DesignDocument = blank('pentagon')
  doc.schemaVersion = 19
  const layer = node('vector', 0, 0, 100, 100)
  layer.network = {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 100, y: 0 },
      { id: 'v2', x: 120, y: 80 },
      { id: 'v3', x: 50, y: 120 },
      { id: 'v4', x: -20, y: 80 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1', c1: { x: 20, y: 0 } },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3', c2: { x: 60, y: 110 } },
      { id: 'e3', from: 'v3', to: 'v4' },
      { id: 'e4', from: 'v4', to: 'v0', c2: { x: -10, y: 70 } },
    ],
    fillRule: 'evenodd',
  }
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([layer.id])
  editor.set({ tool: 'vector' })
  return { editor, layerId: layer.id, network: layer.network }
}

function selectPoints(editor: Editor, layerId: string, ids: string[]) {
  editor.select([layerId])
  editor.set({ editingVertex: ids[0], editingVertices: ids })
}

test('deleting two interior vertices from a closed pentagon while keeping vertex 0 heals the contour (#6207)', () => {
  const { editor, layerId } = pentagonDocument()
  selectPoints(editor, layerId, ['v1', 'v2'])
  expect(deleteSketchInteriorAnchor(editor)).toBe(true)
  expect(editor.state.doc.pages[0].children).toEqual([layerId])
  const healed = editor.state.doc.nodes[layerId]
  expect(healed).toBeDefined()
  expect(healed.network!.vertices.map(vertex => vertex.id)).toEqual(['v0', 'v3', 'v4'])
  expect(healed.network!.edges).toHaveLength(3)
  const bridge = healed.network!.edges.find(edge => edge.from === 'v0' && edge.to === 'v3')
  expect(bridge).toBeDefined()
  // The bridge keeps the handles of the deleted run's boundary edges.
  expect(bridge!.c1).toEqual({ x: 20, y: 0 })
  expect(bridge!.c2).toEqual({ x: 60, y: 110 })
  const outgoing = new Map(healed.network!.edges.map(edge => [edge.from, edge.to]))
  let cursor = 'v0'
  for (let step = 0; step < 3; step++) cursor = outgoing.get(cursor)!
  expect(cursor).toBe('v0')
  editor.undo()
  expect(editor.state.doc.nodes[layerId].network!.vertices).toHaveLength(5)
})

test('deleting a closed pentagon run that wraps back to vertex 0 keeps the layer closed (#6207)', () => {
  const { editor, layerId } = pentagonDocument()
  selectPoints(editor, layerId, ['v3', 'v4'])
  expect(deleteSketchInteriorAnchor(editor)).toBe(true)
  expect(editor.state.doc.pages[0].children).toEqual([layerId])
  const healed = editor.state.doc.nodes[layerId]
  expect(healed.network!.vertices.map(vertex => vertex.id)).toEqual(['v0', 'v1', 'v2'])
  expect(healed.network!.edges).toHaveLength(3)
  const bridge = healed.network!.edges.find(edge => edge.from === 'v2' && edge.to === 'v0')
  expect(bridge).toBeDefined()
  expect(bridge!.c2).toEqual({ x: -10, y: 70 })
  const outgoing = new Map(healed.network!.edges.map(edge => [edge.from, edge.to]))
  let cursor = 'v0'
  for (let step = 0; step < 3; step++) cursor = outgoing.get(cursor)!
  expect(cursor).toBe('v0')
})

test('closed multi-delete still removes the layer only when fewer than two anchors remain (#6207)', () => {
  const { editor, layerId } = pentagonDocument()
  selectPoints(editor, layerId, ['v1', 'v2', 'v3', 'v4'])
  expect(deleteSketchInteriorAnchor(editor)).toBe(true)
  expect(editor.state.doc.nodes[layerId]).toBeUndefined()
  expect(editor.state.doc.pages[0].children).toEqual([])
  editor.undo()
  expect(editor.state.doc.nodes[layerId]).toBeDefined()
})
