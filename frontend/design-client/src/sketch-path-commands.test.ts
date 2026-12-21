import { parseDocumentJson } from './document-compact-json'
import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand, resolveDesktopEditorCommand } from './editor-commands'
import { resolveEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { apply, worldMatrix } from './geometry'
import { blank, effect, node, stroke, type DesignDocument } from './model'
import { shortcutBindings } from './shortcut-profiles'
import { canCloseSelectionPath, canJoinSelectionPaths, canReverseSelectionPath, closeablePath, reversiblePath, sketchPathAction } from './sketch-path-commands'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function sharedEndpointDocument() {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Shared endpoint join')
  doc.schemaVersion = 17
  const left = node('vector', 20, 20, 120, 90)
  left.name = 'Left'
  left.fills = []
  left.strokes = [stroke('#0000ff', 3)]
  // Sketch 2026 writes this no-op effect onto ordinary layers. It must not
  // hide the path from Join's plain-stroke admission.
  left.effects = [effect('color-controls')]
  left.network = {
    vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 60, y: 90 }, { id: 'v2', x: 120, y: 45 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }],
    fillRule: 'evenodd',
  }
  const right = node('vector', 140, 20, 120, 90)
  right.name = 'Right'
  right.fills = []
  right.strokes = [stroke('#0000ff', 3)]
  right.effects = [effect('color-controls')]
  right.network = {
    vertices: [{ id: 'v0', x: 0, y: 45 }, { id: 'v1', x: 60, y: 0 }, { id: 'v2', x: 120, y: 90 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }],
    fillRule: 'evenodd',
  }
  doc.nodes = { [left.id]: left, [right.id]: right }
  doc.pages[0].children = [left.id, right.id]
  return { doc, left, right }
}

function openPathEditor(reorderVertices = false) {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Path commands')
  const path = node('vector', 10, 20, 100, 80)
  path.network = {
    vertices: [
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 50, y: 0 },
      { id: 'c', x: 50, y: 40 },
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b', c1: { x: 10, y: 0 }, c2: { x: 40, y: 0 } },
      { id: 'bc', from: 'b', to: 'c' },
    ],
    fillRule: 'evenodd',
  }
  if (reorderVertices) path.network.vertices.reverse()
  doc.nodes[path.id] = path
  doc.pages[0].children = [path.id]
  const editor = new Editor(doc)
  editor.select([path.id])
  editors.push(editor)
  return { editor, path }
}

function openJoinEditor(change?: (doc: ReturnType<typeof blank>, top: ReturnType<typeof node>) => void) {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Join paths')
  const group = node('group', 80, 96, 240, 240)
  group.transform = [0, -1, 1, 0, 80, 96]
  const bottom = node('vector', 50, 20, 100, 80)
  const top = node('vector', 50, 60, 100, 80)
  bottom.transform = [0, 1, -1, 0, 50, 20]
  top.transform = [0, 1, -1, 0, 50, 60]
  bottom.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 40, y: 0 }],
    edges: [{ id: 'arc', from: 'a', to: 'b', c1: { x: 9.25, y: 3.5 }, c2: { x: 28.5, y: 2 } }],
    fillRule: 'evenodd',
  }
  top.network = {
    vertices: [{ id: 'a', x: 35, y: 16 }, { id: 'b', x: 0, y: 0 }],
    edges: [{ id: 'arc', from: 'a', to: 'b', c1: { x: 25, y: 16.5 }, c2: { x: 8.5, y: 5 } }],
    fillRule: 'evenodd',
  }
  group.children = [bottom.id, top.id]
  doc.pages[0].children = [group.id]
  doc.nodes = Object.fromEntries([group, bottom, top].map(layer => [layer.id, layer]))
  change?.(doc, top)
  const editor = new Editor(doc)
  editor.select([top.id, bottom.id])
  editors.push(editor)
  return { editor, group, bottom, top }
}

test('the desktop Join command retains the bottom path and merges exact cubic geometry as one undoable edit', async () => {
  const { editor, group, bottom, top } = openJoinEditor()
  const before = editor.state.doc
  const command = resolveDesktopEditorCommand('join-paths')
  expect(command).toBe('join-paths')
  expect(canJoinSelectionPaths(editor)).toBe(true)
  if (!command) return
  await dispatchEditorCommand(editor, command)
  const after = editor.state.doc
  const retained = after.nodes[bottom.id]
  expect(after.nodes[top.id]).toBeUndefined()
  expect(after.nodes[group.id].children).toEqual([bottom.id])
  expect(editor.state.selection).toEqual([bottom.id])
  expect(retained.transform).toEqual(bottom.transform)
  expect(retained.network!.vertices).toHaveLength(3)
  expect(new Set(retained.network!.vertices.map(vertex => vertex.id)).size).toBe(3)
  expect(retained.network!.edges).toHaveLength(2)
  expect(retained.network!.edges[0]).toEqual(bottom.network!.edges[0])
  const joined = retained.network!.edges[1]
  const head = retained.network!.vertices.find(point => point.id === joined.to)!
  const input = top.network!.edges[0]
  expect(joined.from).toBe('b')
  expect(joined.id).not.toBe(input.id)
  expect(['a', 'b']).not.toContain(head.id)
  const worldBefore = worldMatrix(before, top.id)
  const worldAfter = worldMatrix(after, bottom.id)
  expect(apply(worldAfter, head)).toEqual(apply(worldBefore, top.network!.vertices[0]))
  expect(apply(worldAfter, joined.c1!)).toEqual(apply(worldBefore, input.c2!))
  expect(apply(worldAfter, joined.c2!)).toEqual(apply(worldBefore, input.c1!))
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.selection).toEqual([top.id, bottom.id])
  expect(editor.canUndo).toBe(false)
  editor.redo()
  expect(editor.state.doc).toEqual(after)
  expect(editor.state.selection).toEqual([bottom.id])
})

test('Join retains native Sketch RGB precision and accepts a null control handle', async () => {
  const color = 'color(srgb 0 0.3 0.8 / 1)'
  const { editor, bottom } = openJoinEditor((doc, top) => {
    const [bottomId] = doc.nodes[doc.pages[0].children[0]].children
    doc.nodes[bottomId].strokes[0].paint.color = color
    top.strokes[0].paint.color = color
    Object.assign(top.network!.edges[0], { c2: null })
  })
  expect(canJoinSelectionPaths(editor)).toBe(true)
  await dispatchEditorCommand(editor, 'join-paths')
  const result = editor.state.doc.nodes[bottom.id]
  expect(result.strokes[0].paint.color).toBe(color)
  expect(result.width).toBeCloseTo(75)
  expect(result.network?.vertices).toHaveLength(3)
  expect(result.network?.edges).toHaveLength(2)
  expect(editor.state.selection).toEqual([bottom.id])
})

test('the desktop Join command merges two matching open paths at their shared endpoint', async () => {
  const { doc, left, right } = sharedEndpointDocument()
  const editor = new Editor(doc)
  editors.push(editor)
  const before = editor.state.doc
  editor.select([right.id, left.id])
  expect(canJoinSelectionPaths(editor)).toBe(true)
  // Join is a layer command, not a canvas gesture: it stays available while a
  // drawing tool is active, as in Sketch's Layer > Path menu.
  editor.set({ tool: 'vector' })
  expect(canJoinSelectionPaths(editor)).toBe(true)
  editor.set({ tool: 'select' })
  await dispatchEditorCommand(editor, 'join-paths')
  const after = editor.state.doc
  expect(after.nodes[right.id]).toBeUndefined()
  expect(after.pages[0].children).toEqual([left.id])
  const merged = after.nodes[left.id]
  expect(merged.name).toBe('Left')
  expect(merged.transform).toEqual(left.transform)
  expect(merged.width).toBe(240)
  expect(merged.height).toBe(90)
  expect(merged.strokes).toHaveLength(1)
  expect(merged.strokes[0]).toMatchObject({ width: 3, align: 'center', paint: { color: '#0000ff' } })
  expect(merged.network!.vertices).toHaveLength(5)
  expect(merged.network!.edges).toHaveLength(4)
  expect(new Set(merged.network!.vertices.map(vertex => vertex.id)).size).toBe(5)
  expect(new Set(merged.network!.edges.map(edge => edge.id)).size).toBe(4)
  const shared = merged.network!.vertices.filter(vertex => {
    const world = apply(merged.transform, vertex)
    return world.x === 140 && world.y === 65
  })
  expect(shared).toHaveLength(1)
  expect(editor.state.selection).toEqual([left.id])
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.selection).toEqual([right.id, left.id])
  expect(editor.canUndo).toBe(false)
})

test('open polylines imported from a .sketch join at their shared endpoint with the merged frame', async () => {
  const { doc } = sharedEndpointDocument()
  const imported = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(doc)))).document as DesignDocument
  const left = Object.values(imported.nodes).find(node => node.name === 'Left')!
  const right = Object.values(imported.nodes).find(node => node.name === 'Right')!
  const editor = new Editor(imported)
  editors.push(editor)
  const before = editor.state.doc
  editor.select([right.id, left.id])
  expect(canJoinSelectionPaths(editor)).toBe(true)
  await dispatchEditorCommand(editor, 'join-paths')
  const merged = editor.state.doc.nodes[left.id]
  expect(merged.name).toBe('Left')
  expect(merged.transform).toEqual(left.transform)
  expect(merged.width).toBe(240)
  expect(merged.height).toBe(90)
  expect(merged.strokes[0]).toMatchObject({ width: 3, align: 'center', paint: { color: '#0000ff' } })
  expect(merged.network!.vertices.every((vertex, index, all) =>
    all.findIndex(other => other.x === vertex.x && other.y === vertex.y) === index)).toBe(true)
  expect(editor.state.doc.pages[0].children).toEqual([left.id])
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test.each([
  ['a non-identity color control', (_doc, top) => {
    const controls = effect('color-controls')
    controls.colorControls!.saturation = 0.5
    top.effects = [controls]
  }],
  ['a locked operand', (_doc, top) => { top.locked = true }],
  ['separate parents', (doc, top) => {
    doc.nodes[doc.pages[0].children[0]].children.pop()
    doc.pages[0].children.push(top.id)
  }],
  ['a disconnected cycle', (_doc, top) => {
    top.network!.vertices.push({ id: 'c', x: 2, y: 4 }, { id: 'd', x: 3, y: 8 }, { id: 'e', x: 2, y: 9 })
    top.network!.edges.push({ id: 'cd', from: 'c', to: 'd' }, { id: 'de', from: 'd', to: 'e' }, { id: 'ec', from: 'e', to: 'c' })
  }],
  ['a path attachment', (doc, top) => {
    doc.schemaVersion = 4
    doc.prototype = { interactions: { [top.id]: [{ trigger: 'click', actions: [{ kind: 'back' }] }] } }
  }],
] as [string, NonNullable<Parameters<typeof openJoinEditor>[0]>][])('Join preserves the original document when given %s', async (_name, change) => {
  const { editor } = openJoinEditor(change)
  const before = editor.state.doc, selection = editor.state.selection
  expect(canJoinSelectionPaths(editor)).toBe(false)
  await dispatchEditorCommand(editor, 'join-paths')
  expect(editor.state.doc).toBe(before)
  expect(editor.state.selection).toEqual(selection)
  expect(editor.canUndo).toBe(false)
})

test('Sketch Option+Command+O is Convert to Outlines and Close Path stays a menu-only command with undo', async () => {
  const { editor, path } = openPathEditor()
  const before = editor.state.doc
  const closeEvent = { key: 'ø', code: 'KeyO', metaKey: true, altKey: true, shiftKey: false, ctrlKey: false,
    repeat: false, isComposing: false, defaultPrevented: false }
  const context = { uiMode: 'sketch', profile: 'sketch-like', platform: 'mac', desktop: true } as const
  expect(sketchPathAction(editor)).toBe('close')
  // Sketch 2026.4 reserves Option+Command+O for Convert to Outlines (#4726). Close
  // Path has no native chord there, so it stays a menu command.
  expect(shortcutBindings(context).find(binding => binding.combo === 'Mod+Alt+O')?.command).toBe('outline-stroke')
  expect(shortcutBindings(context).some(binding => binding.command === 'close-path')).toBe(false)
  expect(resolveEditorShortcut(editor, closeEvent, context)?.command).not.toBe('close-path')
  await dispatchEditorCommand(editor, 'close-path')
  expect(editor.state.doc.nodes[path.id].network?.edges).toHaveLength(3)
  expect(sketchPathAction(editor)).toBe('open')
  expect(resolveEditorShortcut(editor, closeEvent, context)?.command).not.toBe('close-path')
  editor.set({ tool: 'vector' })
  expect(resolveEditorShortcut(editor, closeEvent, context)?.command).not.toBe('close-path')
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(sketchPathAction(editor)).toBe('close')
})

test.each([false, true])('Close Path closes and Open Path reopens the directed contour with undo (reordered vertices: %s)', async reorderVertices => {
  const { editor } = openPathEditor(reorderVertices)
  const before = editor.state.doc
  expect(canCloseSelectionPath(editor)).toBe(true)
  await dispatchEditorCommand(editor, 'close-path')
  const network = editor.state.doc.nodes[editor.state.selection[0]].network!
  expect(network.edges).toHaveLength(3)
  expect(network.edges[2]).toMatchObject({ from: 'c', to: 'a' })
  expect(editor.canUndo).toBe(true)
  // Closed contour remains eligible so Close/Open Path toggles back to an open contour.
  expect(canCloseSelectionPath(editor)).toBe(true)
  await dispatchEditorCommand(editor, 'close-path')
  expect(editor.state.doc.nodes[editor.state.selection[0]].network!.edges).toHaveLength(2)
  editor.undo()
  expect(editor.state.doc.nodes[editor.state.selection[0]].network!.edges).toHaveLength(3)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)

  const closed = structuredClone(before)
  const nodeId = Object.keys(closed.nodes)[0]
  closed.nodes[nodeId].network!.edges.push({ id: 'ca', from: 'c', to: 'a' })
  expect(closeablePath(closed, [nodeId])).toBe(false)

  const branched = structuredClone(before)
  const branchId = Object.keys(branched.nodes)[0]
  branched.nodes[branchId].network!.vertices.push({ id: 'd', x: 70, y: 60 })
  branched.nodes[branchId].network!.edges.push({ id: 'bd', from: 'b', to: 'd' })
  expect(closeablePath(branched, [branchId])).toBe(false)
})

test('Reverse Order swaps edge direction and handles, restores with undo, and leaves non-vector nodes alone', async () => {
  const { editor } = openPathEditor()
  const before = editor.state.doc
  expect(canReverseSelectionPath(editor)).toBe(true)
  await dispatchEditorCommand(editor, 'reverse-order')
  const network = editor.state.doc.nodes[editor.state.selection[0]].network!
  expect(network.edges.map(edge => edge.id)).toEqual(['bc', 'ab'])
  expect(network.edges[1]).toMatchObject({
    from: 'b', to: 'a', c1: { x: 40, y: 0 }, c2: { x: 10, y: 0 },
  })
  editor.undo()
  expect(editor.state.doc).toEqual(before)

  const rectangle = node('rectangle', 0, 0, 20, 20)
  editor.change('add rectangle', draft => {
    draft.nodes[rectangle.id] = rectangle
    draft.pages[0].children.push(rectangle.id)
  })
  editor.select([rectangle.id])
  expect(reversiblePath(editor.state.doc, editor.state.selection)).toBe(false)
  const version = editor.state.version
  await dispatchEditorCommand(editor, 'reverse-order')
  expect(editor.state.version).toBe(version)
})
