import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, defaultTextStyle, node, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromZip } from './index'

function fixture(styleName: string) {
  const doc = blank('Shared text lookup')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.styles.body = { kind: 'text', name: styleName, value: defaultTextStyle() }
  const linked = node('text', 10, 10, 100, 24)
  linked.name = 'Linked'; linked.text = 'Text stays'; linked.styleRefs = { textStyle: 'body' }
  const unbound = node('text', 10, 50, 100, 24)
  unbound.name = 'Unbound'; unbound.text = 'Also stays'
  for (const layer of [linked, unbound]) doc.nodes[layer.id] = layer
  doc.pages[0].children = [linked.id, unbound.id]
  return { editor: new Editor(doc), linked, unbound }
}

const prefix = 'StyleReader.sketchplugin/Contents/Sketch/'
async function plugin() {
  return pluginBundleFromZip(zipSync({
    [prefix + 'manifest.json']: strToU8(JSON.stringify({
      name: 'Local style reader', identifier: 'qa.sketch.style-reader', version: '1',
      commands: [{ name: 'Rename', identifier: 'rename', script: 'main.js', handler: 'onRun' }],
    })),
    [prefix + 'main.js']: strToU8(`
      function onRun() {
        const selected = require('sketch').getSelectedDocument().selectedLayers.layers;
        for (const layer of selected) {
          const style = layer.sharedStyle;
          if (layer.sharedStyleId) {
            if (!style || layer.sharedStyleId !== style.id || !Object.isFrozen(style)) throw Error('Expected a read-only shared style');
            layer.name = style.name;
          } else if (style !== undefined) throw Error('Unexpected style for unbound text');
        }
      }`),
  }))
}

it('reads a bound text style from the current document and renames only selected linked text', async () => {
  const a = fixture('排版/正文'), b = fixture('Separate name')
  let reopened: Editor | undefined
  try {
    const before = encodeDocumentBinary(a.editor.authoredDocument)
    const other = encodeDocumentBinary(b.editor.authoredDocument)
    a.editor.select([a.linked.id, a.unbound.id])
    const run = await openPlugin(a.editor, await plugin(), { command: 'rename' })
    run.close()
    expect(a.editor.authoredDocument.nodes[a.linked.id]).toMatchObject({ name: '排版/正文', text: 'Text stays', styleRefs: { textStyle: 'body' } })
    expect(a.editor.authoredDocument.nodes[a.unbound.id].name).toBe('Unbound')
    expect(encodeDocumentBinary(b.editor.authoredDocument)).toEqual(other)
    const after = encodeDocumentBinary(a.editor.authoredDocument)
    reopened = new Editor(decodeDocumentBinary(after) as DesignDocument)
    expect(reopened.authoredDocument.nodes[a.linked.id].name).toBe('排版/正文')
    a.editor.undo()
    expect(encodeDocumentBinary(a.editor.authoredDocument)).toEqual(before)
    a.editor.redo()
    expect(encodeDocumentBinary(a.editor.authoredDocument)).toEqual(after)
  } finally {
    reopened?.dispose(); a.editor.dispose(); b.editor.dispose()
  }
})
