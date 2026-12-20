import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

it('toggles a retained Sketch fill by identity without round-tripping its authored paints (#4470)', async () => {
  const doc = blank('Sketch tile pattern')
  if (doc.schemaVersion < 38) doc.schemaVersion = 38
  const mask = node('ellipse', 24, 35, 23, 17)
  const gradient = paint('#1300ff', 'linear')
  gradient.stops = [{ offset: 0, color: '#1300ff' }, { offset: 1, color: '#ed0020' }]
  gradient.transform = [1, 0, 0, 1, 0.1, 0.2]
  gradient.colorInterpolation = 'oklab'
  mask.fills = [gradient, paint('#00ff00')]
  doc.nodes[mask.id] = mask
  doc.pages[0].children = [mask.id]
  const editor = new Editor(doc)
  const pack = buildSketchPluginBundle({
    name: 'Tile pattern host', identifier: 'test.sketch.tile',
    commands: [{ name: 'Run', identifier: 'run', script: 'command.js', handler: 'onRun' }],
  }, new Map([['command.js', `
    const sketch = require('sketch')
    function onRun() {
      const page = sketch.getSelectedDocument().selectedPage
      const [mask] = page.layers
      const first = mask.style.fills[0]
      first.enabled = false
      first.enabled = false
      const inactive = !first.enabled
      first.enabled = true
      sketch.UI.message(JSON.stringify({ inactive, activeAgain: first.enabled }))
      first.enabled = false
    }
    module.exports = { onRun }
  `]]))
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, pack, { command: 'run' })
    try {
      expect(JSON.parse(run.notifications[0])).toEqual({ inactive: true, activeAgain: true })
      const result = editor.authoredDocument
      expect(result.nodes[mask.id].fills).toEqual([{ ...gradient, visible: false }, mask.fills[1]])
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    } finally { run.close() }
  } finally { editor.dispose() }
})
