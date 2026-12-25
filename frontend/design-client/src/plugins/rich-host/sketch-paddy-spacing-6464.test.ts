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
import { adaptOriginalPaddySpacing } from './sketch-paddy-spacing'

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
const manifest = JSON.parse(strFromU8(entries['Contents/Sketch/manifest.json']))
const sources = new Map(Object.entries(entries).filter(([name]) => name.startsWith('Contents/Sketch/') && name.endsWith('.js')).map(([name, bytes]) => [name.slice('Contents/Sketch/'.length), strFromU8(bytes)]))
async function install(route: 'zip' | 'directory') {
  return route === 'zip' ? pluginBundleFromZip(zipSync(entries)) : pluginBundleFromFiles(Object.entries(entries).map(([name, bytes]) => ({
    name, webkitRelativePath: name, size: bytes.length,
    text: async () => strFromU8(bytes), arrayBuffer: async () => bytes.slice().buffer,
  })))
}
test('only the exact known local Paddy package is adapted without changing original sources', () => {
  const original = sources.get('main.js')!
  const adapted = adaptOriginalPaddySpacing(manifest, sources)
  expect(adapted).not.toBeNull()
  expect(adapted?.get('main.js')).toContain('function applySpacing(context) {\n  document = context.document\n')
  expect(sources.get('main.js')).toBe(original)
  expect(adaptOriginalPaddySpacing({ ...manifest, identifier: 'other' }, sources)).toBeNull()
  expect(adaptOriginalPaddySpacing({ ...manifest, version: '1.0.8' }, sources)).toBeNull()
  for (const name of sources.keys()) {
    const altered = new Map(sources); altered.set(name, altered.get(name)! + '\n// different')
    expect(adaptOriginalPaddySpacing(manifest, altered)).toBeNull()
  }
  const declared = structuredClone(manifest)
  declared.commands.find((c: { identifier?: string }) => c.identifier === 'applySpacing').handlers = { run: 'applySpacing', setUp: 'onSetUp' }
  expect(adaptOriginalPaddySpacing(declared, sources)).toBeNull()
})
for (const route of ['zip', 'directory'] as const) for (const vertical of [true, false]) {
  test('actual original Paddy applies spacing without changing author bundle ' + route + ' vertical=' + vertical, async () => {
    const d = blank('Spacing'), group = node('group', 100, 100, 100, 100)
    const a = node('rectangle', 0, 0, 80, 24), b = node('rectangle', 10, 44, 60, 20), c = node('rectangle', 15, 80, 40, 12)
    group.name = 'Card'; a.name = 'First'; b.name = 'Second'; c.name = 'Third'
    group.children = [a.id, b.id, c.id]
    for (const n of [group, a, b, c]) d.nodes[n.id] = n
    d.pages[0].children = [group.id]
    const editor = new Editor(d); editor.select([group.id])
    try {
      const before = encodeDocumentBinary(editor.authoredDocument), bundle = await install(route)
      let prompts = 0
      const run = await openPlugin(editor, bundle, { command: 'applySpacing', onPromptInput: async request => {
        expect(request.message).toBe('Spacing'); prompts++
        return { cancelled: false, value: vertical ? '7v left' : '13h top' }
      } })
      run.close()
      expect(prompts).toBe(1)
      const after = editor.authoredDocument
      const positions = [a, b, c].map(n => worldMatrix(after, n.id).slice(4))
      expect(positions).toEqual(vertical ? [[100, 100], [100, 131], [100, 158]] : [[100, 100], [193, 100], [266, 100]])
      for (const original of [a, b, c]) {
        expect(after.nodes[original.id]).toMatchObject({ width: original.width, height: original.height, name: original.name })
      }
      const fd = encodeDocumentBinary(after)
      expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(fd)))).toEqual(fd)
      editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(fd)
    } finally { editor.dispose() }
  })
}
