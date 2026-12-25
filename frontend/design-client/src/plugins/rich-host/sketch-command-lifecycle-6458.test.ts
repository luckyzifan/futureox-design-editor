import { strToU8, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip } from './index'

const handlers = { setUp: 'setup', run: 'run', tearDown: 'teardown' }
const script = `
var trace = []
function layer() { return require('sketch').getSelectedDocument().selectedLayers.layers[0] }
async function setup() { await Promise.resolve(); trace.push('setup') }
async function run() { trace.push('run'); await Promise.resolve(); layer().name = trace.join('>') }
async function teardown() { await Promise.resolve(); trace.push('teardown'); layer().name = trace.join('>') }
function setupFailure() { layer().name = 'setup changed'; throw Error('setup failed') }
function teardownFailure() { layer().name = 'teardown changed'; throw Error('teardown failed') }
function legacy() { layer().name = 'legacy' }
`
const plain = { name: 'Legacy', identifier: 'legacy', script: 'main.js', handler: 'legacy' }
const target = { name: 'Lifecycle', identifier: 'target', script: 'main.js', handlers }
async function install(route: 'zip' | 'directory', entries: Record<string, Uint8Array>, options: { sketchCommandPage?: number } = {}) {
  return route === 'zip' ? pluginBundleFromZip(zipSync(entries), options) : pluginBundleFromFiles(Object.entries(entries).map(([name, bytes]) => ({
    name, webkitRelativePath: name, size: bytes.byteLength, text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  })), options)
}
function packageEntries(commands: unknown[]) {
  return {
    'Test.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify({ name: 'Lifecycle', identifier: 'qa.lifecycle', commands })),
    'Test.sketchplugin/Contents/Sketch/main.js': strToU8(script),
  }
}
function fixture() {
  const doc = blank('Sketch lifecycle'), rect = node('rectangle', 0, 0, 20, 20)
  rect.name = 'Original'; doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
  const editor = new Editor(doc); editor.select([rect.id])
  return { editor, rect, before: encodeDocumentBinary(editor.authoredDocument) }
}
for (const route of ['zip', 'directory'] as const) {
  for (const indexed of [false, true]) test('documented async lifecycle order and single undo ' + route + ' indexed=' + indexed, async () => {
    const commands = indexed ? [...Array.from({ length: 80 }, (_, i) => ({ ...plain, identifier: 'other-' + i })), target] : [target]
    const bundle = await install(route, packageEntries(commands), indexed ? { sketchCommandPage: 2 } : {})
    if (indexed) expect(bundle.sketchCommandIndex?.commands.find(c => c.identifier === 'target')).toMatchObject({ setUp: 'setup', handler: 'run', tearDown: 'teardown' })
    const { editor, rect, before } = fixture()
    try {
      const run = await openPlugin(editor, bundle, { command: 'target' }); run.close()
      expect(editor.authoredDocument.nodes[rect.id].name).toBe('setup>run>teardown')
      const after = encodeDocumentBinary(editor.authoredDocument)
      expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(after)))).toEqual(after)
      editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before); expect(editor.canUndo).toBe(false)
      editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
    } finally { editor.dispose() }
  })
  for (const [hook, name, error] of [['setUp', 'missing', 'was not exported'], ['setUp', 'setupFailure', 'setup failed'], ['tearDown', 'teardownFailure', 'teardown failed']] as const) {
    test('lifecycle rejects and preserves authored FD ' + hook + ' ' + name + ' ' + route, async () => {
      const bundle = await install(route, packageEntries([{ ...target, handlers: { ...handlers, [hook]: name } }]))
      const { editor, before } = fixture()
      try {
        await expect(openPlugin(editor, bundle, { command: 'target' })).rejects.toThrow(error)
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before); expect(editor.canUndo).toBe(false)
      } finally { editor.dispose() }
    })
  }
  test('legacy command does not implicitly invoke undeclared hooks ' + route, async () => {
    const bundle = await install(route, packageEntries([plain]))
    const { editor, rect } = fixture()
    try {
      const run = await openPlugin(editor, bundle, { command: 'legacy' }); run.close()
      expect(editor.authoredDocument.nodes[rect.id].name).toBe('legacy')
    } finally { editor.dispose() }
  })
  test('invalid explicit lifecycle name fails admission ' + route, async () => {
    await expect(install(route, packageEntries([{ ...target, handlers: { ...handlers, setUp: '__proto__' } }]))).rejects.toThrow('lifecycle handler is invalid')
  })
}
