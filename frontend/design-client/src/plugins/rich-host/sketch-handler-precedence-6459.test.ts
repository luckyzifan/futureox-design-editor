import { strToU8, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip } from './index'

const source = `
function wrong(context) { require('sketch').getSelectedDocument().selectedLayers.layers[0].name = 'wrong' }
function requested(context) { require('sketch').getSelectedDocument().selectedLayers.layers[0].name = 'requested' }
`
const target = { name: 'Target', identifier: 'target', script: 'main.js', handler: 'wrong', handlers: { run: 'requested' } }
const other = { name: 'Legacy', identifier: 'legacy', script: 'main.js', handler: 'requested' }
for (const route of ['zip', 'directory'] as const) for (const mode of ['direct', 'legacy', 'indexed', 'page', 'selected'] as const) {
  test('Sketch explicit handlers.run precedence ' + route + ' ' + mode, async () => {
    const commands = mode === 'direct' ? [target] : mode === 'legacy' ? [other] : [
      ...Array.from({ length: 80 }, (_, index) => ({ ...other, name: 'Command ' + index, identifier: 'other-' + index })),
      target,
    ]
    const entries = {
      'Test.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify({ name: 'Handler precedence', identifier: 'qa.handler-precedence', commands })),
      'Test.sketchplugin/Contents/Sketch/main.js': strToU8(source),
    }
    const options = mode === 'page' ? { sketchCommandPage: 2 } : mode === 'selected' ? { sketchCommandSelection: ['target'] } : {}
    const bundle = route === 'zip' ? await pluginBundleFromZip(zipSync(entries), options) : await pluginBundleFromFiles(Object.entries(entries).map(([name, bytes]) => ({
      name, webkitRelativePath: name, size: bytes.byteLength, text: async () => new TextDecoder().decode(bytes),
      arrayBuffer: async () => bytes.slice().buffer,
    })), options)
    if (mode !== 'direct' && mode !== 'legacy') expect(bundle.sketchCommandIndex?.commands.find(command => command.identifier === 'target')?.handler).toBe('requested')
    const doc = blank('Handler precedence'), rect = node('rectangle', 0, 0, 20, 20)
    rect.name = 'Original'; doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
    const editor = new Editor(doc); editor.select([rect.id])
    try {
      const before = encodeDocumentBinary(editor.authoredDocument)
      const run = await openPlugin(editor, bundle, { command: mode === 'legacy' ? 'legacy' : 'target' })
      run.close()
      expect(editor.authoredDocument.nodes[rect.id].name).toBe('requested')
      const after = encodeDocumentBinary(editor.authoredDocument)
      expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(after)))).toEqual(after)
      editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
    } finally { editor.dispose() }
  })
}
