import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { worldMatrix } from '../../geometry'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip } from './index'

const root = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/paddy/Paddy.sketchplugin/', import.meta.url))
const entries: Record<string, Uint8Array> = {}
function walk(directory: string) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) walk(path)
    else entries[relative(root, path).replaceAll('\\', '/')] = new Uint8Array(readFileSync(path))
  }
}
walk(root)
async function install(route: 'zip' | 'directory') {
  return route === 'zip' ? pluginBundleFromZip(zipSync(entries)) : pluginBundleFromFiles(Object.entries(entries).map(([name, bytes]) => ({
    name, webkitRelativePath: name, size: bytes.length,
    text: async () => strFromU8(bytes), arrayBuffer: async () => bytes.slice().buffer,
  })))
}
function fixture(spacing = false) {
  const doc = blank('Paddy 1.0.7')
  const group = node('group', 100, 100, 80, 24), label = node('text', 0, 0, 80, 24)
  group.name = 'Card'; label.name = 'Label'; label.text = 'Submit'
  const second = node('rectangle', 10, 44, 60, 20)
  for (const n of [group, label, ...(spacing ? [second] : [])]) doc.nodes[n.id] = n
  group.children = [label.id, ...(spacing ? [second.id] : [])]
  doc.pages[0].children = [group.id]
  const editor = new Editor(doc)
  editor.select([group.id])
  return { editor, group, label }
}
for (const route of ['zip', 'directory'] as const) {
  test('original Paddy cancellation leaves fresh padding and history unchanged (' + route + ')', async () => {
    const { editor } = fixture()
    try {
      const bundle = await install(route), before = encodeDocumentBinary(editor.authoredDocument)
      let prompts = 0
      const run = await openPlugin(editor, bundle, { command: 'promptToApplyPadding', onPromptInput: async request => {
        expect(request.message).toBe('Padding'); expect(request.initialValue).toBe('10 20'); prompts++
        return { cancelled: true }
      } })
      run.close()
      expect(prompts).toBe(1)
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    } finally { editor.dispose() }
  })
  test('original Paddy explicit asymmetric padding and subsequent cancellation preserve one undo (' + route + ')', async () => {
    const { editor, group, label } = fixture()
    try {
      const bundle = await install(route), before = encodeDocumentBinary(editor.authoredDocument)
      const run = await openPlugin(editor, bundle, { command: 'promptToApplyPadding', onPromptInput: async () => ({ cancelled: false, value: '4 8 12 16' }) })
      run.close()
      const after = editor.authoredDocument, ids = after.nodes[group.id].children
      expect(ids).toHaveLength(2)
      const bg = after.nodes[ids.find(id => id !== label.id)!]
      expect(bg).toMatchObject({ name: 'Background [4 8 12 16]', width: 104, height: 40 })
      expect(worldMatrix(after, bg.id).slice(4)).toEqual([84, 96])
      expect(worldMatrix(after, label.id).slice(4)).toEqual([100, 100])
      const fd = encodeDocumentBinary(after)
      expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(fd)))).toEqual(fd)
      editor.select([group.id])
      const cancel = await openPlugin(editor, bundle, { command: 'promptToApplyPadding', onPromptInput: async request => {
        expect(request.initialValue).toBe('4 8 12 16')
        return { cancelled: true }
      } })
      cancel.close()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(fd)
      editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
      editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(fd)
    } finally { editor.dispose() }
  })
  test('original Paddy spacing cancel returns without its subsequent layout work (' + route + ')', async () => {
    const { editor } = fixture(true)
    try {
      const before = encodeDocumentBinary(editor.authoredDocument), bundle = await install(route)
      let prompts = 0
      const run = await openPlugin(editor, bundle, { command: 'applySpacing', onPromptInput: async request => {
        expect(request.message).toBe('Spacing'); prompts++
        return { cancelled: true }
      } })
      run.close()
      expect(prompts).toBe(1)
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    } finally { editor.dispose() }
  })
}
