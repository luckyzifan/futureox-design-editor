import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, type Network } from './model'
import { interfacePreference } from './interface-preference'
import {
  applyFigmaVectorOperation,
  bindFigmaVectorDialog,
  deleteAndHealSelection,
  figmaVectorOperationTarget,
  smoothJoinSelection,
  splitVectorSelection,
} from './figma-vector-menu'
import { dispatchEditorCommand } from './editor-commands'

const previous = interfacePreference.getSnapshot()
afterEach(() => interfacePreference.set(previous))

function chainNetwork(smooth = false): Network {
  return {
    vertices: [
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 50, y: 20 },
      { id: 'c', x: 100, y: 0 },
      { id: 'd', x: 150, y: 20 },
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'b', ...(smooth ? { c1: { x: 18, y: 10 }, c2: { x: 34, y: 20 } } : {}) },
      { id: 'e2', from: 'b', to: 'c', ...(smooth ? { c1: { x: 66, y: 20 }, c2: { x: 84, y: 10 } } : {}) },
      { id: 'e3', from: 'c', to: 'd' },
    ],
    fillRule: 'nonzero',
  }
}

function openPathEditor(network = chainNetwork()) {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Vector menu'), vector = node('vector', 40, 40, 150, 40)
  vector.network = network
  doc.nodes[vector.id] = vector
  doc.pages[0].children = [vector.id]
  const editor = new Editor(doc)
  editor.select([vector.id])
  editor.set({ tool: 'vector', editingVertex: 'b', editingVertices: ['b'] })
  return { editor, vector }
}

test('#2428 Smooth Join Selection gives the selected join mirrored handles in one undo step', () => {
  const { editor, vector } = openPathEditor()
  try {
    const before = editor.authoredDocument
    expect(smoothJoinSelection(editor)).toBe(true)
    const network = editor.authoredDocument.nodes[vector.id].network!
    expect(network.curveModes?.b).toBe('mirrored')
    expect(network.edges.find(edge => edge.id === 'e1')?.c2).toBeDefined()
    expect(network.edges.find(edge => edge.id === 'e2')?.c1).toBeDefined()
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

test('#2428 Smooth Join Selection connects two selected open endpoints with one smooth segment', () => {
  const { editor, vector } = openPathEditor()
  try {
    editor.set({ editingVertex: null, editingVertices: ['a', 'd'] })
    const before = editor.authoredDocument
    expect(smoothJoinSelection(editor)).toBe(true)
    const network = editor.authoredDocument.nodes[vector.id].network!
    expect(network.edges).toHaveLength(4)
    const bridge = network.edges.find(edge => edge.from === 'a' && edge.to === 'd')!
    expect(bridge.c1).toBeDefined()
    expect(bridge.c2).toBeDefined()
    expect(network.curveModes?.a).toBe('mirrored')
    expect(network.curveModes?.d).toBe('mirrored')
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  } finally { editor.dispose() }
})

test('#2428 Delete and Heal Selection removes the selected point, reconnects its neighbors, and undoes', () => {
  const { editor, vector } = openPathEditor()
  try {
    const before = editor.authoredDocument
    expect(deleteAndHealSelection(editor)).toBe(true)
    const network = editor.authoredDocument.nodes[vector.id].network!
    expect(network.vertices.map(vertex => vertex.id)).toEqual(['a', 'c', 'd'])
    expect(network.edges.some(edge => edge.from === 'a' && edge.to === 'c')).toBe(true)
    expect(editor.state.editingVertex).toBeNull()
    expect(editor.state.editingVertices).toEqual([])
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  } finally { editor.dispose() }
})

test('#2428 Split Vector divides an open path at the selected anchor into two undoable layers', () => {
  const { editor, vector } = openPathEditor()
  try {
    const before = editor.authoredDocument
    expect(splitVectorSelection(editor)).toBe(true)
    const after = editor.authoredDocument
    const nodes = after.pages[0].children.map(id => after.nodes[id])
    expect(nodes).toHaveLength(2)
    expect(editor.state.selection).toHaveLength(2)
    expect(nodes.reduce((count, layer) => count + (layer.network?.edges.length ?? 0), 0)).toBe(3)
    expect(nodes.every(layer => layer.network && layer.network.vertices.length >= 2)).toBe(true)
    expect(after.nodes[vector.id].network!.edges).toHaveLength(1)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

test('#2428 Simplify and Offset open a parameter target without mutation; apply is one undoable edit', async () => {
  const { editor, vector } = openPathEditor({
    vertices: [
      { id: 'a', x: 0, y: 0 }, { id: 'm', x: 50, y: 0 },
      { id: 'b', x: 100, y: 0 }, { id: 'c', x: 100, y: 50 }, { id: 'd', x: 0, y: 50 },
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'm' }, { id: 'e2', from: 'm', to: 'b' },
      { id: 'e3', from: 'b', to: 'c' }, { id: 'e4', from: 'c', to: 'd' }, { id: 'e5', from: 'd', to: 'a' },
    ],
    fillRule: 'nonzero',
  })
  try {
    const opened: unknown[] = []
    const unbind = bindFigmaVectorDialog(editor, target => opened.push(target))
    await dispatchEditorCommand(editor, 'simplify-vector')
    expect(opened).toHaveLength(1)
    expect(editor.authoredDocument).toEqual(editor.state.doc)
    const simplify = figmaVectorOperationTarget(editor, 'simplify')!
    const simplifyBefore = editor.authoredDocument
    applyFigmaVectorOperation(editor, simplify, 10)
    expect(editor.authoredDocument.nodes[vector.id].network!.vertices).toHaveLength(4)
    editor.undo()
    expect(editor.authoredDocument).toEqual(simplifyBefore)
    unbind()

    const plain = node('rectangle', 200, 40, 80, 60)
    plain.fills = [paint('#d9d9d9')]
    editor.change('添加图形', draft => {
      draft.nodes[plain.id] = plain
      draft.pages[0].children.push(plain.id)
    }, [plain.id])
    expect(figmaVectorOperationTarget(editor, 'simplify')?.id).toBe(plain.id)
    expect(figmaVectorOperationTarget(editor, 'offset')?.id).toBe(plain.id)
    const beforeOffset = editor.authoredDocument
    const offset = figmaVectorOperationTarget(editor, 'offset')!
    applyFigmaVectorOperation(editor, offset, 12)
    expect(editor.authoredDocument.nodes[plain.id].pathOffset).toBe(12)
    editor.undo()
    expect(editor.authoredDocument).toEqual(beforeOffset)
  } finally { editor.dispose() }
})
test('#2619 Simplify curves instead of skipping them, and accepts 0 as an unchanged command', () => {
  const { editor, vector } = openPathEditor(chainNetwork(true))
  try {
    const target = figmaVectorOperationTarget(editor, 'simplify')!
    const before = editor.authoredDocument
    const zero = applyFigmaVectorOperation(editor, target, 0)
    expect(zero?.status).toBe('unchanged')
    expect(editor.authoredDocument).toBe(before)
    applyFigmaVectorOperation(editor, target, 10)
    const network = editor.authoredDocument.nodes[vector.id].network!
    expect(network.edges).toHaveLength(3)
    expect(network.edges.every(edge => !edge.c1 && !edge.c2)).toBe(true)
    expect(network.vertices.length).toBeLessThanOrEqual(4)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  } finally { editor.dispose() }
})

test('#2619 Simplify keeps a closed polygon loop closed and preserves three or more anchors', () => {
  const { editor, vector } = openPathEditor({
    vertices: [
      { id: 'a', x: 0, y: 0 }, { id: 'm', x: 40, y: 0 }, { id: 'b', x: 80, y: 0 },
      { id: 'n', x: 80, y: 40 }, { id: 'c', x: 80, y: 80 }, { id: 'o', x: 0, y: 80 },
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'm' }, { id: 'e2', from: 'm', to: 'b' }, { id: 'e3', from: 'b', to: 'n' },
      { id: 'e4', from: 'n', to: 'c' }, { id: 'e5', from: 'c', to: 'o' }, { id: 'e6', from: 'o', to: 'a' },
    ],
    fillRule: 'evenodd',
  })
  try {
    const target = figmaVectorOperationTarget(editor, 'simplify')!
    applyFigmaVectorOperation(editor, target, 10)
    const network = editor.authoredDocument.nodes[vector.id].network!
    expect(network.vertices.map(vertex => vertex.id).sort()).toEqual(['a', 'b', 'c', 'o'])
    expect(network.edges).toHaveLength(4)
    const degree = new Map<string, number>()
    for (const edge of network.edges) for (const id of [edge.from, edge.to]) degree.set(id, (degree.get(id) ?? 0) + 1)
    expect([...degree.values()]).toEqual([2, 2, 2, 2])
  } finally { editor.dispose() }
})
