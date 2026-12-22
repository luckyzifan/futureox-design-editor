import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, uid } from '../../model'
import { openPlugin, pluginBundleFromZip } from './index'

it('Sketch Page.selectedLayers reflects the active page and uses the existing selection bridge', async () => {
  const document = blank('Page selection test')
  const a = node('frame', 0, 0, 60, 40)
  const b = node('frame', 0, 0, 70, 50)
  a.name = 'Active artboard'
  b.name = 'Other artboard'
  document.pages[0].children = [a.id]
  document.pages.push({ ...document.pages[0], id: uid(), name: 'Other page', children: [b.id] })
  document.nodes = { [a.id]: a, [b.id]: b }
  const editor = new Editor(document)
  try {
    editor.select([a.id])
    const packageRoot = 'test.sketchplugin/Contents/Sketch/'
    const bundle = await pluginBundleFromZip(zipSync({
      [packageRoot + 'manifest.json']: strToU8(JSON.stringify({
        name: 'Page selection test',
        identifier: 'local.sketch.page-selection',
        commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
      })),
      [packageRoot + 'main.js']: strToU8(`function onRun() {
        const sketch = require('sketch')
        const doc = sketch.getSelectedDocument()
        const first = doc.selectedPage
        const second = doc.pages.find(page => page.id !== first.id)
        if (first.selectedLayers.length !== 1 ||
            first.selectedLayers.layers[0].name !== 'Active artboard' ||
            doc.selectedLayers.layers[0].id !== first.selectedLayers.layers[0].id ||
            !second.selectedLayers.isEmpty) {
          throw new Error('Page selection is not isolated')
        }
        doc.selectedPage = second
        second.selectedLayers.layers = [second.layers[0]]
        if (doc.selectedLayers.layers[0].name !== 'Other artboard' ||
            second.selectedLayers.length !== 1 ||
            first.selectedLayers.length !== 0) {
          throw new Error('Active page view and document selection diverged')
        }
      }`),
    }))
    const controller = await openPlugin(editor, bundle, { command: 'run' })
    controller.close()
    expect(editor.state.page).toBe(document.pages[1].id)
    expect(editor.state.selection).toEqual([b.id])
    expect(Object.keys(editor.authoredDocument.nodes).sort()).toEqual([a.id, b.id].sort())
  } finally {
    editor.dispose()
  }
})
