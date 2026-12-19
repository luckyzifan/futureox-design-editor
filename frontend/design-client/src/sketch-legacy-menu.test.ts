import { parseDocumentJson } from './document-compact-json'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand, resolveDesktopEditorCommand, type EditorCommand } from './editor-commands'
import { Editor } from './engine'
import { export_sketch_json, forma_decode_json, forma_encode_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset() })

function sample(kind: 'group' | 'frame') {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Smart Layout')
  const layer = node(kind, 10, 20, 120, 60), a = node('rectangle', 5, 5, 20, 20), b = node('rectangle', 45, 5, 20, 20)
  layer.children = [a.id, b.id]
  doc.nodes = Object.fromEntries([layer, a, b].map(n => [n.id, n]))
  doc.pages[0].children = [layer.id]
  const editor = new Editor(doc)
  editor.select([layer.id])
  editors.push(editor)
  return { editor, layer, a, b }
}

function exportedLayer(doc: DesignDocument) {
  const files = unzipSync(export_sketch_json(JSON.stringify(doc)))
  const page = Object.keys(files).find(key => key.startsWith('pages/') && key.endsWith('.json'))!
  return JSON.parse(strFromU8(files[page])).layers[0]
}

async function run(editor: Editor, id: EditorCommand) {
  expect(resolveDesktopEditorCommand(id)).toBe(id)
  await dispatchEditorCommand(editor, id)
}

test.each(['group', 'frame'] as const)('Sketch legacy menu round trips all directional anchors for a %s without reordering children', async kind => {
  const { editor, layer, a, b } = sample(kind)
  for (const [direction, axis, anchor] of [
    ['ttb', 1, 0], ['v-center', 1, 1], ['btt', 1, 2], ['ltr', 0, 0], ['h-center', 0, 1], ['rtl', 0, 2],
  ] as const) {
    const before = editor.authoredDocument
    await run(editor, `sketch-smart-${direction}`)
    const after = editor.authoredDocument
    const saved = parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(after))))
    expect(exportedLayer(saved).groupLayout).toMatchObject({ _class: 'MSImmutableInferredGroupLayout', axis, layoutAnchor: anchor })
    expect(saved.nodes[layer.id].children).toEqual([a.id, b.id])
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.redo()
    expect(editor.authoredDocument).toEqual(after)
  }
  await run(editor, 'sketch-smart-none')
  expect(exportedLayer(editor.authoredDocument).groupLayout?._class).not.toBe('MSImmutableInferredGroupLayout')
})

test('native template action toggles a frame without wrapping its children and persists in a Sketch file', async () => {
  const { editor, layer, a, b } = sample('frame')
  const before = editor.authoredDocument
  await run(editor, 'sketch-toggle-template')
  expect(editor.state.selection).toEqual([layer.id])
  expect(editor.state.doc.nodes[layer.id].children).toEqual([a.id, b.id])
  expect(exportedLayer(editor.authoredDocument).isTemplate).toBe(true)
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  editor.redo()
  await run(editor, 'sketch-toggle-template')
  expect(exportedLayer(editor.authoredDocument).isTemplate).toBe(false)
  editor.select([a.id])
  const plain = editor.authoredDocument
  await run(editor, 'sketch-toggle-template')
  expect(editor.authoredDocument).toBe(plain)
})
