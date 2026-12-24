import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, type Network } from './model'
import { apply } from './geometry'
import { interfacePreference } from './interface-preference'
import { canvasContextItems, nativeEditorMenuAvailability } from './canvas-menu-model'
import { splitVectorPaths } from './vector-split-paths'
import {
  applyFigmaVectorOperation,
  bindFigmaVectorDialog,
  canSplitVector,
  deleteAndHealSelection,
  figmaVectorOperationTarget,
  previewFigmaVectorOperation,
  smoothJoinSelection,
  splitVectorSelection,
} from './figma-vector-menu'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { shortcutLabel } from './shortcut-profiles'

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

test('Join Selection closes the selected open ends without changing their handles or selection', async () => {
  const { editor, vector } = openPathEditor(chainNetwork(true))
  try {
    editor.set({ editingVertex: 'd', editingVertices: ['a', 'd'] })
    const before = editor.authoredDocument
    await dispatchEditorCommand(editor, 'join-paths')
    const closed = editor.authoredDocument
    const edges = closed.nodes[vector.id].network!.edges
    expect(edges.slice(0, 3)).toEqual(before.nodes[vector.id].network!.edges)
    expect(edges[3]).toEqual({ id: expect.any(String), from: 'd', to: 'a' })
    expect(editor.state.selection).toEqual([vector.id])
    expect(editor.state.editingVertex).toBe('d')
    expect(editor.state.editingVertices).toEqual(['a', 'd'])
    expect(editor.state.tool).toBe('vector')
    await dispatchEditorCommand(editor, 'join-paths')
    expect(editor.authoredDocument).toBe(closed)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.editingVertex).toBe('d')
    expect(editor.state.editingVertices).toEqual(['a', 'd'])
    editor.redo()
    expect(editor.authoredDocument).toEqual(closed)
    expect(editor.state.editingVertices).toEqual(['a', 'd'])
  } finally { editor.dispose() }
})

test('Join Selection preserves geometry and history when a selected point is an interior anchor', async () => {
  const { editor } = openPathEditor()
  try {
    editor.set({ editingVertex: 'b', editingVertices: ['a', 'b'] })
    const before = editor.authoredDocument
    await dispatchEditorCommand(editor, 'join-paths')
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.editingVertices).toEqual(['a', 'b'])
  } finally { editor.dispose() }
})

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

test('Smooth Join Selection continues authored curves when joining two open endpoints', () => {
  const { editor, vector } = openPathEditor(chainNetwork(true))
  try {
    editor.set({ editingVertex: null, editingVertices: ['a', 'd'] })
    const before = editor.authoredDocument
    expect(smoothJoinSelection(editor)).toBe(true)
    const network = editor.authoredDocument.nodes[vector.id].network!
    expect(network.edges).toHaveLength(4)
    const bridge = network.edges.find(edge => edge.from === 'a' && edge.to === 'd')!
    expect(bridge.c1).toBeDefined()
    expect(bridge.c2).toBeDefined()
    expect(network.curveModes?.a).toBe('asymmetric')
    expect(network.curveModes?.d).toBe('mirrored')
    // The authored curve keeps its exact handle while the bridge aligns with it.
    expect(network.edges.find(edge => edge.id === 'e1')?.c1).toEqual({ x: 18, y: 10 })
    expect(network.edges.find(edge => edge.id === 'e1')?.c2).toEqual({ x: 34, y: 20 })
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  } finally { editor.dispose() }
})

test('#6138 Smooth Join keeps short adjacent curve handles while adding a long smooth bridge', () => {
  const network: Network = {
    vertices: [
      { id: 'left', x: -100, y: 0 }, { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 300, y: 0 }, { id: 'right', x: 400, y: 0 },
    ],
    edges: [
      { id: 'e1', from: 'left', to: 'a', c1: { x: -110, y: 0 }, c2: { x: -10, y: 0 } },
      { id: 'e2', from: 'b', to: 'right', c1: { x: 310, y: 10 }, c2: { x: 410, y: 10 } },
    ],
    fillRule: 'nonzero',
  }
  const { editor, vector } = openPathEditor(network)
  try {
    editor.set({ editingVertex: 'a', editingVertices: ['a', 'b'] })
    const before = editor.authoredDocument
    expect(smoothJoinSelection(editor)).toBe(true)
    const after = editor.authoredDocument.nodes[vector.id].network!
    expect(after.edges.slice(0, 2)).toEqual(network.edges)
    const bridge = after.edges[2]
    expect(bridge).toMatchObject({ from: 'a', to: 'b' })
    expect(bridge.c1?.x).toBeCloseTo(100, 9)
    expect(bridge.c1?.y).toBeCloseTo(0, 9)
    expect(bridge.c2?.x).toBeCloseTo(300 - 100 / Math.SQRT2, 9)
    expect(bridge.c2?.y).toBeCloseTo(-100 / Math.SQRT2, 9)
    expect(after.curveModes?.a).toBe('asymmetric')
    expect(after.curveModes?.b).toBe('asymmetric')
    // Existing handle lengths stay 10px/14.14px instead of being inflated to 100px.
    expect(Math.hypot(after.edges[0].c2!.x, after.edges[0].c2!.y)).toBeCloseTo(10, 9)
    expect(Math.hypot(after.edges[1].c1!.x - 300, after.edges[1].c1!.y)).toBeCloseTo(Math.hypot(10, 10), 9)
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

test('Figma Shift+Command+J closes a straight path and restores the endpoints on undo', async () => {
  const triangle = chainNetwork()
  triangle.vertices.length = 3
  triangle.edges.length = 2
  const { editor, vector } = openPathEditor(triangle)
  const context = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true } as const
  const shortcut = {
    key: 'J', code: 'KeyJ', shiftKey: true, ctrlKey: false, metaKey: true, altKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {},
  }
  try {
    editor.set({ editingVertex: 'a', editingVertices: ['a', 'c'] })
    const before = editor.authoredDocument
    expect(await dispatchEditorShortcut(editor, shortcut, context)).toBe(true)
    const network = editor.authoredDocument.nodes[vector.id].network!
    expect(network.edges.slice(0, 2)).toEqual(triangle.edges)
    expect(network.edges[2]).toEqual({ id: expect.any(String), from: 'a', to: 'c' })
    expect(editor.state.tool).toBe('vector')
    expect(editor.state.editingVertices).toEqual([])
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.state.tool).toBe('vector')
    expect(editor.state.editingVertices).toEqual(['a', 'c'])
    expect(editor.state.editingVertex).toBe('a')
    editor.redo()
    expect(editor.authoredDocument.nodes[vector.id].network).toEqual(network)
    expect(editor.state.tool).toBe('vector')
    expect(editor.state.editingVertices).toEqual([])
    editor.undo()
    editor.set({ tool: 'select' })
    expect(await dispatchEditorShortcut(editor, shortcut, context)).toBe(false)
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
    expect(network.edges[2]).toEqual({ id: expect.any(String), from: 'c', to: 'a' })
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

test('Delete and Heal Selection reconnects the path and restores point selections through undo and redo', () => {
  const { editor, vector } = openPathEditor()
  try {
    const before = editor.authoredDocument
    expect(deleteAndHealSelection(editor)).toBe(true)
    const network = editor.authoredDocument.nodes[vector.id].network!
    expect(network.vertices.map(vertex => vertex.id)).toEqual(['a', 'c', 'd'])
    expect(network.edges.some(edge => edge.from === 'a' && edge.to === 'c')).toBe(true)
    expect(editor.state.editingVertex).toBe('c')
    expect(editor.state.editingVertices).toEqual(['c'])
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.state.tool).toBe('vector')
    expect(editor.state.editingVertices).toEqual(['b'])
    expect(editor.state.editingVertex).toBe('b')
    editor.redo()
    expect(editor.authoredDocument.nodes[vector.id].network).toEqual(network)
    expect(editor.state.tool).toBe('vector')
    expect(editor.state.editingVertices).toEqual(['c'])
  } finally { editor.dispose() }
})

test('Figma Shift+Backspace heals the selected point on a closed path', async () => {
  const triangle = chainNetwork()
  triangle.vertices.length = 3
  triangle.edges.length = 2
  triangle.edges.push({ id: 'e3', from: 'c', to: 'a' })
  const { editor, vector } = openPathEditor(triangle)
  try {
    const input = {
      key: 'Backspace', code: 'Backspace', shiftKey: true, ctrlKey: false, metaKey: false, altKey: false,
      repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {},
    }
    expect(shortcutLabel('delete-and-heal', { profile: 'figma-like', platform: 'windows' })).toBe('Shift+Delete')
    expect(shortcutLabel('delete-and-heal', { profile: 'sketch-like', platform: 'mac' })).toBeUndefined()
    await dispatchEditorShortcut(editor, input, { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true })
    expect(editor.authoredDocument.nodes[vector.id].network?.vertices.map(v => v.id)).toEqual(['a', 'c'])
    expect(editor.state.editingVertex).toBe('c')
    editor.undo()
    expect(editor.authoredDocument.nodes[vector.id].network).toEqual(triangle)
    expect(editor.state.tool).toBe('vector')
    expect(editor.state.editingVertex).toBe('b')

    editor.set({ tool: 'select' })
    await dispatchEditorShortcut(editor, input, { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true })
    expect(editor.authoredDocument.nodes[vector.id].network).toEqual(triangle)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

test('Split Vector leaves a simple path intact even with an interior node selected', () => {
  const { editor } = openPathEditor()
  try {
    const before = editor.authoredDocument
    expect(canSplitVector(editor)).toBe(false)
    expect(nativeEditorMenuAvailability(editor, 'figma', true)['split-vector']).toBe(false)
    expect(splitVectorSelection(editor)).toBe(false)
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

test('Draw Split Vector separates a three-way junction and preserves every world-space edge', () => {
  const network = chainNetwork(true)
  network.edges[2] = { id: 'e3', from: 'b', to: 'd' }
  const { editor, vector } = openPathEditor(network)
  try {
    editor.set({ tool: 'select' })
    const before = editor.authoredDocument
    const context = { profile: 'figma-like', platform: 'mac', figmaDraw: true } as const
    expect(canvasContextItems(editor, context).find(item => item.command === 'split-vector')?.disabled).toBe(false)
    expect(nativeEditorMenuAvailability(editor, 'figma', true)['split-vector']).toBe(true)
    expect(splitVectorSelection(editor)).toBe(true)
    const after = editor.authoredDocument
    const nodes = after.pages[0].children.map(id => after.nodes[id])
    expect(nodes).toHaveLength(3)
    expect(editor.state.selection).toEqual(nodes.map(layer => layer.id))
    expect(nodes.map(layer => layer.network!.edges[0].id).sort()).toEqual(['e1','e2','e3'])
    for (const layer of nodes) {
      expect(layer.network!.edges).toHaveLength(1)
      for (const vertex of layer.network!.vertices) {
        const original = network.vertices.find(item => item.id === vertex.id)!
        expect(apply(layer.transform, vertex)).toEqual(apply(vector.transform, original))
      }
      const edge = layer.network!.edges[0], original = network.edges.find(item => item.id === edge.id)!
      if (original.c1) expect(apply(layer.transform, edge.c1!)).toEqual(apply(vector.transform, original.c1))
      if (original.c2) expect(apply(layer.transform, edge.c2!)).toEqual(apply(vector.transform, original.c2))
    }
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.state.selection).toEqual([vector.id])
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

test('Split Vector carries closed faces with their boundaries and rejects a divided face', () => {
  const network = chainNetwork()
  network.edges[2] = { id: 'e3', from: 'c', to: 'a' }
  network.edges.push({ id: 'e4', from: 'b', to: 'd' })
  network.filledFaces = [['e1', 'e2', 'e3']]
  network.fillRule = 'evenodd'
  const shape = node('vector')
  shape.network = network
  const paths = splitVectorPaths(shape)
  expect(paths).toHaveLength(2)
  expect(paths?.flatMap(path => path.filledFaces!)).toEqual(network.filledFaces)
  expect(paths?.every(path => path.fillRule === 'evenodd')).toBe(true)
  network.edges.push({ id: 'e5', from: 'a', to: 'd' })
  expect(splitVectorPaths(shape)).toBeNull()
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
    expect(simplify.defaultValue).toBe(3)
    expect(previewFigmaVectorOperation(simplify, 3, 'round')?.network?.vertices).toHaveLength(4)
    expect(editor.authoredDocument).toBe(simplifyBefore)
    applyFigmaVectorOperation(editor, simplify, 3)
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
    expect(offset.defaultValue).toBe(5)
    const round = previewFigmaVectorOperation(offset, 12, 'round')!
    const square = previewFigmaVectorOperation(offset, 12, 'square')!
    expect(round.vectorGeometry!.fill.length).toBeGreaterThan(square.vectorGeometry!.fill.length)
    expect(editor.authoredDocument).toBe(beforeOffset)
    for (const join of ['round', 'square'] as const) {
      const target = figmaVectorOperationTarget(editor, 'offset')!
      const candidate = previewFigmaVectorOperation(target, 12, join)!
      applyFigmaVectorOperation(editor, target, 12, join)
      expect(editor.authoredDocument.nodes[plain.id]).toMatchObject({
        kind: 'vector', width: 104, height: 84, transform: [1, 0, 0, 1, 188, 28],
        vectorGeometry: candidate.vectorGeometry,
      })
      editor.undo()
      expect(editor.authoredDocument).toEqual(beforeOffset)
    }
  } finally { editor.dispose() }
})
test('#2619/#2658 Simplify reduces curved anchors while preserving smooth cubic handles, and accepts 0 as unchanged', () => {
  const { editor, vector } = openPathEditor(chainNetwork(true))
  try {
    const target = figmaVectorOperationTarget(editor, 'simplify')!
    const before = editor.authoredDocument
    const zero = applyFigmaVectorOperation(editor, target, 0)
    expect(zero?.status).toBe('unchanged')
    expect(editor.authoredDocument).toBe(before)
    applyFigmaVectorOperation(editor, target, 10)
    const network = editor.authoredDocument.nodes[vector.id].network!
    expect(network.edges).toHaveLength(2)
    expect(network.edges.some(edge => edge.c1 || edge.c2)).toBe(true)
    expect(network.vertices).toHaveLength(3)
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

test('editor menu has a complete rename and copy state before and after a layout switch', () => {
  const { editor } = openPathEditor()
  try {
    for (const mode of ['figma', 'sketch'] as const) {
      expect(nativeEditorMenuAvailability(editor, mode, true)).toMatchObject({ rename: true, 'copy-as-png': true })
      expect(nativeEditorMenuAvailability(editor, mode, false)).toMatchObject({ rename: false, 'copy-as-png': false })
    }
    editor.clearSelection()
    expect(nativeEditorMenuAvailability(editor, 'sketch', true)).toMatchObject({ rename: false, 'copy-as-png': false })
  } finally { editor.dispose() }
})
