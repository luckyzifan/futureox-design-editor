import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, type DesignDocument } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
const create = (doc: DesignDocument) => {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

const command = (code: string) => buildSketchPluginBundle(
  { name: 'Center QA', identifier: 'qa.sketch.center', commands: [{ identifier: 'run', name: 'Run', script: 'command.js' }] },
  new Map([['command.js', `
    const sketch = require('sketch')
    function onRun() {
      const doc = sketch.getSelectedDocument()
      ${code}
    }`]]),
)
const viewport = { width: 640, height: 480 }

it.each([0.5, 2.25])('centers a transformed nested Sketch layer without changing zoom %s or authored state', async zoom => {
  const doc = blank('Nested center')
  const parent = node('frame', 0, 0, 120, 120)
  parent.transform = [0, 1, -1, 0, 110, 210]
  const target = node('rectangle', 10, 20, 40, 30)
  doc.nodes[parent.id] = parent
  doc.nodes[target.id] = target
  doc.pages[0].children = [parent.id]
  parent.children = [target.id]
  target.parent = parent.id
  const editor = create(doc)
  editor.set({ view: { x: 11, y: 22, zoom }, selection: [parent.id] })
  const before = editor.authoredDocument
  const result = await openPlugin(editor, command(`doc.centerOnLayer(doc.getLayerWithID('${target.id}'))`), { viewport })
  result.close()
  // Parent maps the child's center (30,35) to world (75,240).
  expect(editor.effectiveView()).toMatchObject({ x: 320 - 75 * zoom, y: 240 - 240 * zoom, zoom })
  expect(editor.state.selection).toEqual([parent.id])
  expect(editor.authoredDocument).toEqual(before)
})

it('ignores null and removed layer references without moving the Sketch viewport', async () => {
  const doc = blank('Stale center')
  const target = node('rectangle', 10, 20, 40, 30)
  doc.nodes[target.id] = target
  doc.pages[0].children = [target.id]
  const editor = create(doc)
  editor.set({ view: { x: 11, y: 22, zoom: 2 } })
  const result = await openPlugin(editor, command(`
    doc.centerOnLayer(null)
    const t = doc.getLayerWithID('${target.id}')
    t.remove()
    doc.centerOnLayer(t)
  `), { viewport })
  result.close()
  expect(editor.effectiveView()).toMatchObject({ x: 11, y: 22, zoom: 2 })
  expect(editor.state.doc.nodes[target.id]).toBeUndefined()
})
