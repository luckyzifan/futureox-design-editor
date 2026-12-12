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
import { dispatchEditorShortcut } from './editor-shortcuts'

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

test.each(['menu', 'shortcut'])('#2486 Join Selection adds a straight endpoint bridge through %s without losing selection', async mode => {
  const input: Network = {
    vertices: [{ id: 'a', x: 0, y: 52 }, { id: 'b', x: 49, y: 0 }, { id: 'c', x: 98, y: 52 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }],
    fillRule: 'nonzero',
  }
  const { editor, vector } = openPathEditor(input)
  try {
    editor.set({ editingVertex: null, editingVertices: ['a', 'c'] })
    const before = editor.authoredDocument
    const execute = async () => {
      if (mode === 'menu') return dispatchEditorCommand(editor, 'join-paths')
      return dispatchEditorShortcut(editor, {
        key: 'j', code: 'KeyJ', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false,
        repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {},
      }, { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true })
    }
    const result = await execute()
    if (mode === 'shortcut') expect(result).toBe(true)
    const after = editor.authoredDocument
    const network = after.nodes[vector.id].network!
    expect(network.vertices).toEqual(input.vertices)
    expect(network.edges).toHaveLength(3)
    expect(network.edges.slice(0, 2)).toEqual(input.edges)
    expect(network.edges[2]).toEqual({ id: expect.any(String), from: 'a', to: 'c' })
    expect(editor.state.selection).toEqual([vector.id])
    expect(editor.state.editingVertices).toEqual(['a', 'c'])
    await execute()
    expect(editor.authoredDocument).toBe(after)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(editor.authoredDocument).toEqual(after)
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