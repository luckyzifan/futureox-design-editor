import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

it('reads the Sketch symbol master across pages and rejects an undefined instance name', async () => {
  const doc = blank('Sketch symbol master reference')
  const symbols = { ...blank().pages[0], name: 'Symbols' }
  const master = node('frame', 0, 0, 80, 30)
  master.name = 'Source symbol'
  master.component = { variants: {}, properties: {} }
  const instance = node('frame', 20, 20, 80, 30)
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  const rectangle = node('rectangle', 110, 20, 20, 20)
  for (const n of [master, instance, rectangle]) doc.nodes[n.id] = n
  doc.pages[0].children.push(instance.id, rectangle.id)
  symbols.children.push(master.id)
  doc.pages.push(symbols)
  const ed = new Editor(doc)
  try {
    ed.select([instance.id, rectangle.id])
    const before = encodeDocumentBinary(ed.authoredDocument)
    const bundle = buildSketchPluginBundle({
      name: 'Sketch master regression',
      identifier: 'local.qa.sketch.master.reference',
      commands: [{ identifier: 'run', name: 'Run', script: 'probe.js', handler: 'onRun' }],
    }, new Map([['probe.js', `
      const sketch = require('sketch/dom')
      function onRun() {
        const nodes = sketch.Document.getSelectedDocument().selectedLayers.layers
        const inst = nodes.find(layer => layer.type === 'SymbolInstance')
        const rect = nodes.find(layer => layer.type === 'ShapePath')
        let rejected = false
        try { inst.name = undefined } catch (error) { rejected = /must be defined/.test(error.message) }
        console.log(JSON.stringify({id:inst.master?.id,name:inst.master?.name,type:inst.master?.type,rectHasNoMaster:!rect.master,rejected}))
      }
    `]]))
    const run = await openPlugin(ed, bundle, { command: 'run' })
    try {
      expect(JSON.parse(run.logs[0])).toEqual({
        id: master.id, name: 'Source symbol', type: 'SymbolMaster', rectHasNoMaster: true, rejected: true,
      })
    } finally { run.close() }
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
    expect(ed.canUndo).toBe(false)
  } finally { ed.dispose() }
})
