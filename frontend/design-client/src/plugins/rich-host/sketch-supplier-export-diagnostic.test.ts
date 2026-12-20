import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

it.each([
  ['rejects a non-enumerable accessor without reading it', "Object.defineProperty(exports, 'start', { get() { throw Error('unexpected initializer') } })", 'unsupported_api', 'Sketch data supplier Startup must be exported as a direct function'],
  ['rejects an enumerable accessor that throws', "Object.defineProperty(exports, 'start', { enumerable: true, get() { throw Error('unexpected initializer') } })", 'plugin_error', 'Sketch data supplier Startup export getter failed: unexpected initializer'],
  ['rejects an enumerable accessor that is not a function', "Object.defineProperty(exports, 'start', { enumerable: true, get() { return null } })", 'plugin_error', 'Sketch supplier action is not exported: Startup'],
  ['rejects a missing function', 'exports.start = null', 'plugin_error', 'Sketch supplier action is not exported: Startup'],
])('reports a Sketch supplier export that %s without changing the document', async (_, source, code, message) => {
  const editor = new Editor(blank('Supplier export'))
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const bundle = buildSketchPluginBundle({
      name: 'Supplier export contract', identifier:'test.sketch.supplier-export',
      suppliesData:true,
      commands:[{script:'main.js',handlers:{actions:{Startup:'start',SupplyNames:'names'}}}],
    }, new Map([['main.js', source]]))
    await expect(openPlugin(editor, bundle, {command:'SupplyNames'})).rejects.toMatchObject({code,message})
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})
