import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, type Kind } from '../../model'
import { openPlugin, pluginBundleFromZip } from './index'

const paints = ['rectangle', 'ellipse', 'frame', 'section', 'polygon', 'star', 'line', 'vector', 'text'] as const
const noPaintMixin = ['group', 'slice'] as const
const cases = [...paints.map(kind => [kind, true] as const), ...noPaintMixin.map(kind => [kind, false] as const)]
const manifest = strToU8(JSON.stringify({
  name: 'Fill membership regression',
  id: 'test-fill-membership',
  api: '1.0.0',
  main: 'code.js',
  editorType: ['figma'],
}))

async function launch(kind: Kind, source: string) {
  const document = blank('Fill membership')
  const layer = node(kind, 0, 0, 12, 12)
  document.nodes[layer.id] = layer
  document.pages[0].children.push(layer.id)
  const editor = new Editor(document)
  editor.select([layer.id])
  const bundle = await pluginBundleFromZip(zipSync({ 'manifest.json': manifest, 'code.js': strToU8(source) }))
  const reports: unknown[] = []
  try {
    const before = editor.authoredDocument
    const plugin = await openPlugin(editor, bundle, { onNotify: value => reports.push(JSON.parse(value)) })
    plugin.close()
    return { reports, unchanged: editor.authoredDocument === before, canUndo: editor.canUndo }
  } finally { editor.dispose() }
}

it.each(cases)('exposes fills on %s only when its Figma node type supports fills', async (kind, supported) => {
  const outcome = await launch(kind, `
    const shape = figma.currentPage.selection[0]
    figma.notify(JSON.stringify({
      supported: 'fills' in shape,
      readable: Array.isArray(shape.fills),
      pageFills: 'fills' in figma.currentPage,
      imaginary: 'unrecognizedFillsOption' in shape,
    }))
    figma.closePlugin()
  `)
  expect(outcome).toMatchObject({ reports: [{ supported, readable: true, pageFills: false, imaginary: false }], unchanged: true, canUndo: false })
})

it('does not advertise fills on an already removed node', async () => {
  const outcome = await launch('rectangle', `
    const shape = figma.currentPage.selection[0]
    const before = 'fills' in shape
    shape.remove()
    figma.notify(JSON.stringify({ before, after: 'fills' in shape }))
    figma.closePlugin()
  `)
  expect(outcome.reports).toEqual([{ before: true, after: false }])
})
