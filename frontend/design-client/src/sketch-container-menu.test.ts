import { parseDocumentJson } from './document-compact-json'
import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand, resolveDesktopEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { worldMatrix } from './geometry'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, type DesignDocument } from './model'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset() })

function sample(kind: 'group' | 'frame', clip = false) {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Conversion')
  const parent = node(kind, 500, 0, 100, 90)
  parent.name = 'Named container'; parent.fills = []; parent.clip = clip
  const a = node('rectangle', 5, 5, 50, 40), b = node('rectangle', 78, 57, 20, 16)
  b.constraints = { horizontal: 'stretch', vertical: 'start', referenceWidth: 100, referenceHeight: 90 }
  doc.pages[0].children = [parent.id]; parent.children = [a.id, b.id]
  doc.nodes = Object.fromEntries([parent, a, b].map(layer => [layer.id, layer]))
  const editor = new Editor(doc)
  editor.select([parent.id]); editors.push(editor)
  return { editor, parent, a, b }
}

function box(doc: DesignDocument, id: string) {
  const n = doc.nodes[id]
  return [n.transform[4], n.transform[5], n.width, n.height]
}

test('native group → frame → graphic → group keeps IDs, pins, paint order and world positions', async () => {
  const { editor, parent, a, b } = sample('group')
  const before = editor.authoredDocument
  for (const [command, kind, graphic] of [
    ['sketch-container-frame', 'frame', false], ['sketch-container-graphic', 'frame', true], ['sketch-container-group', 'group', false],
  ] as const) {
    const prior = editor.authoredDocument
    expect(resolveDesktopEditorCommand(command)).toBe(command)
    await dispatchEditorCommand(editor, command)
    const after = editor.authoredDocument
    const layer = after.nodes[parent.id]
    expect(layer.kind).toBe(kind); expect(Boolean(layer.graphic)).toBe(graphic)
    expect(layer.name).toBe('Named container'); expect(layer.children).toEqual([a.id, b.id])
    expect(after.pages[0].children).toEqual([parent.id]); expect(editor.state.selection).toEqual([parent.id])
    expect(box(after, parent.id)).toEqual([505, 5, 93, 68])
    expect(box(after, a.id)).toEqual([0, 0, 50, 40]); expect(box(after, b.id)).toEqual([73, 52, 20, 16])
    expect(after.nodes[b.id].constraints).toMatchObject({ horizontal: 'stretch', vertical: 'start' })
    for (const child of [a, b]) expect(worldMatrix(after, child.id)).toEqual(worldMatrix(before, child.id))
    const reopened = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(after)))).document
    expect(reopened.nodes[parent.id].kind).toBe(kind)
    expect(Boolean(reopened.nodes[parent.id].graphic)).toBe(graphic)
    expect(reopened.nodes[parent.id].children).toEqual([a.id, b.id])
    editor.undo(); expect(editor.authoredDocument).toEqual(prior)
    editor.redo(); expect(editor.authoredDocument).toEqual(after)
  }
})

test('a loose frame keeps authored bounds when converted to a graphic or group', async () => {
  const { editor, parent, a, b } = sample('frame')
  for (const command of ['sketch-container-graphic', 'sketch-container-group'] as const) {
    await dispatchEditorCommand(editor, command)
    expect(editor.authoredDocument.nodes[parent.id].kind).toBe(command === 'sketch-container-graphic' ? 'frame' : 'group')
    expect(Boolean(editor.authoredDocument.nodes[parent.id].graphic)).toBe(command === 'sketch-container-graphic')
    expect(box(editor.authoredDocument, parent.id)).toEqual([500, 0, 100, 90])
    expect(box(editor.authoredDocument, a.id)).toEqual([5, 5, 50, 40])
    expect(box(editor.authoredDocument, b.id)).toEqual([78, 57, 20, 16])
  }
})

test('frame-only prototype scrolling and grid layout remain intact when a conversion cannot retain them', async () => {
  const { editor, parent } = sample('frame', true)
  editor.update([parent.id], n => { n.prototypeOverflow = 'vertical' })
  const before = editor.authoredDocument
  await dispatchEditorCommand(editor, 'sketch-container-group')
  expect(editor.authoredDocument).toBe(before)
  expect(editor.state.message).toMatch(/frame properties/i)
  editor.update([parent.id], n => { delete n.prototypeOverflow; n.layout = { ...defaultLayout(), mode: 'grid' } })
  const grid = editor.authoredDocument
  await dispatchEditorCommand(editor, 'sketch-container-graphic')
  expect(editor.authoredDocument).toBe(grid)
})
