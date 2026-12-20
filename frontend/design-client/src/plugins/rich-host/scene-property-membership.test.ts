import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { openPlugin, parsePluginManifest } from './index'
import { encodeDocumentBinary } from '../../kernel/binfmt'

const properties = ['x', 'y', 'width', 'height', 'opacity', 'cornerRadius', 'arcData']
it('discovers the supported subset of geometry/appearance properties without reporting page or incompatible fields', async () => {
  const doc = blank('Geometry mixins')
  const slice = node('slice')
  slice.fills = []
  doc.schemaVersion = Math.max(doc.schemaVersion, 10)
  const scene = [node('rectangle'), node('ellipse'), node('group'), slice, node('text')]
  for (const layer of scene) doc.nodes[layer.id] = layer
  doc.pages[0].children = scene.map(layer => layer.id)
  const editor = new Editor(doc)
  const manifest = parsePluginManifest({ name: 'Scene membership', id: 'qa.scene.membership',
    api: '1.0.0', main: 'code.js', editorType: ['figma'] })
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, { manifest, ui: null, main: `
      let p = ${JSON.stringify(properties)}
      let rows = ${JSON.stringify(scene.map(x => x.id))}.map(id => figma.getNodeById(id))
      rows.push(figma.currentPage, figma.root)
      console.log(JSON.stringify(rows.map(n => p.filter(k => k in n))))
      figma.closePlugin()
    ` })
    try {
      expect(JSON.parse(run.logs[0]!)).toEqual([
        properties.slice(0, 6), properties, properties.slice(0, 5), properties.slice(0, 4),
        properties.slice(0, 5), [], [],
      ])
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    } finally { run.close() }
  } finally { editor.dispose() }
})
