import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function frameDocument() {
  const doc = blank('Sketch Live Frame')
  const parent = node('frame', 100, 200, 400, 300)
  parent.name = 'Parent'
  const layer = node('rectangle', 10, 20, 30, 40)
  layer.name = 'Nested Shape'
  const control = node('rectangle', 50, 60, 30, 40)
  control.name = 'Standalone Assignment'
  parent.children = [layer.id, control.id]
  doc.pages[0].children = [parent.id]
  for (const item of [parent, layer, control]) doc.nodes[item.id] = item
  return { doc, parent, layer, control }
}

function sketchBundle(script: string, id: string) {
  return buildSketchPluginBundle(
    {
      name: 'Sketch Live Frame Test',
      identifier: id,
      commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }],
    },
    new Map([['command.js', script]]),
  )
}

const chains = [
  { name: 'offset then scale', order: 'offsetThenScale', expression: 'frame.offset(5, -4).scale(2, 0.5)' },
  { name: 'scale then offset', order: 'scaleThenOffset', expression: 'frame.scale(2, 0.5).offset(5, -4)' },
]

describe('Sketch plugin live Layer.frame chaining (#3923)', () => {
  it.each(chains)('$name mutates the live frame, chains to the same Rectangle, and undoes in one step', async ({ order, expression }) => {
    const { doc, parent, layer, control } = frameDocument()
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([layer.id])
    const before = editor.authoredDocument
    expect(editor.authoredDocument).toBe(before)

    const run = await openPlugin(
      editor,
      sketchBundle(`
        const sketch = require('sketch')
        function onRun() {
          const doc = sketch.getSelectedDocument()
          const layer = doc.getLayerWithID(${JSON.stringify(layer.id)})
          const frame = layer.frame
          const chained = ${expression}
          const live = [layer.frame.x, layer.frame.y, layer.frame.width, layer.frame.height]
          const standalone = new sketch.Rectangle(10, 20, 30, 40)
          const standaloneChained = standalone.offset(5, -4).scale(2, 0.5)
          const control = doc.getLayerWithID(${JSON.stringify(control.id)})
          control.frame = new sketch.Rectangle(10, 20, 30, 40).offset(5, -4).scale(2, 0.5)
          console.log(JSON.stringify({
            same: chained === frame && chained === layer.frame,
            live,
            standaloneSelf: standaloneChained === standalone,
            standalone: [standalone.x, standalone.y, standalone.width, standalone.height],
            assigned: [control.frame.x, control.frame.y, control.frame.width, control.frame.height],
            parent: [layer.parent.frame.x, layer.parent.frame.y, layer.parent.frame.width, layer.parent.frame.height],
          }))
        }
      `, `sketch.frame.chain.${order}`),
    )
    try {
      expect(JSON.parse(run.logs[0])).toEqual({
        same: true,
        live: [15, 16, 60, 20],
        standaloneSelf: true,
        standalone: [15, 16, 60, 20],
        assigned: [15, 16, 60, 20],
        parent: [100, 200, 400, 300],
      })
      const after = editor.authoredDocument
      expect(after.nodes[layer.id]).toMatchObject({ transform: [1, 0, 0, 1, 15, 16], width: 60, height: 20 })
      expect(after.nodes[control.id]).toMatchObject({ transform: [1, 0, 0, 1, 15, 16], width: 60, height: 20 })
      expect(after.nodes[parent.id]).toEqual(before.nodes[parent.id])
      expect(editor.state.selection).toEqual([layer.id])

      editor.undo()
      expect(editor.authoredDocument.nodes).toEqual(before.nodes)
      expect(editor.state.selection).toEqual([layer.id])
    } finally {
      run.close()
    }
  })
})
