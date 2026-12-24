import { describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, defaultTextStyle, effect, node, stroke } from '../../model'
import { readSketchNodeBinding } from '../../sketch-node-bindings'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

function bundle(script: string) {
  return buildSketchPluginBundle({
    name: 'Sketch API 6102', identifier: 'qa.sketch.api.6102',
    commands: [{ name: 'Run', identifier: 'run', script: 'run.js', handler: 'onRun' }],
  }, new Map([['run.js', `const sketch = require('sketch'); function onRun() { ${script} }`]]))
}

describe('Sketch JS API correctness (#6102)', () => {
  it('writes border/shadow colors, rotation, frame origin, text style and live theme through real QuickJS', async () => {
    const doc = blank('Sketch style API')
    const rect = node('rectangle', 20, 30, 100, 50)
    rect.transform = [0.70710678, 0.70710678, -0.70710678, 0.70710678, 200, 150]
    rect.strokes = [stroke('#111111', 2)]
    rect.effects = [{ ...effect('shadow'), color: '#222222', opacity: 0.4, x: 4, y: 5, radius: 6 }]
    const text = node('text', 300, 50, 200, 40)
    text.text = 'HELLO'
    text.fontSize = 18
    text.textStyle = { ...defaultTextStyle(), align: 'start', textCase: 'original' }
    doc.nodes[rect.id] = rect
    doc.nodes[text.id] = text
    doc.pages[0].children = [rect.id, text.id]
    const editor = new Editor(doc)
    const run = await openPlugin(editor, bundle(`
      const d = sketch.getSelectedDocument()
      const r = d.getLayerWithID(${JSON.stringify(rect.id)})
      const t = d.getLayerWithID(${JSON.stringify(text.id)})
      r.style.borders[0].color = '#ff0000ff'
      r.style.borders[0].enabled = false
      r.style.shadows[0].color = '#00ff00ff'
      const xBefore = r.frame.x
      r.frame.x = xBefore
      const xAfter = r.frame.x
      r.transform.rotation = 90
      t.style.fontFamily = 'Courier'
      t.style.alignment = 'center'
      t.style.textTransform = 'uppercase'
      console.log(JSON.stringify({
        b: r.style.borders[0].color, e: r.style.borders[0].enabled,
        s: r.style.shadows[0].color, x: xAfter - xBefore,
        r: r.transform.rotation, f: t.style.fontFamily,
        a: t.style.alignment, t: t.style.textTransform,
        th: sketch.UI.getTheme(), p: typeof sketch.UI.getSelectionFromUser,
      }))
    `), { command: 'run', getTheme: () => 'dark' })
    try {
      const observed = JSON.parse(run.logs[0])
      expect(observed.b).toBe('#ff0000ff')
      expect(observed.e).toBe(false)
      expect(observed.s).toBe('#00ff00ff')
      expect(observed.x).toBeCloseTo(0, 9)
      expect(observed.r).toBeCloseTo(90, 6)
      expect(observed.f).toBe('Courier')
      expect(observed.a).toBe('center')
      expect(observed.t).toBe('uppercase')
      expect(observed.th).toBe('dark')
      expect(observed.p).toBe('function')
    } finally { run.close() }
    const next = editor.authoredDocument
    expect(next.nodes[rect.id].strokes[0]).toMatchObject({
      visible: false,
      paint: { color: '#ff0000', opacity: 1 },
    })
    expect(next.nodes[rect.id].effects[0]).toMatchObject({ color: '#00ff00', opacity: 1 })
    expect(next.nodes[rect.id].transform[0]).toBeCloseTo(0, 5)
    expect(next.nodes[rect.id].transform[1]).toBeCloseTo(-1, 5)
    expect(next.nodes[rect.id].transform[2]).toBeCloseTo(1, 5)
    expect(next.nodes[text.id].textStyle).toMatchObject({ align: 'center', textCase: 'upper' })
    expect(readSketchNodeBinding(next, next.nodes[text.id], 'sketchFontFamily')).toBe('Courier')
    expect(editor.canUndo).toBe(true)
    editor.dispose()
  })

  it('supports page duplicate/remove, layers assignment, stack and inactive-page reorder', async () => {
    const doc = blank('Sketch page API')
    const stack = node('frame', 10, 10, 200, 80)
    stack.layout = {
      mode: 'horizontal', gap: 4, lineGap: 4, padding: [0, 0, 0, 0], wrap: false, justify: 'start', align: 'start', columns: 1, fillRows: false,
    }
    const a = node('rectangle', 0, 0, 20, 20)
    const b = node('rectangle', 20, 0, 20, 20)
    stack.children = [a.id, b.id]
    const other = node('rectangle', 5, 5, 30, 30)
    const otherPage = { id: '11111111-1111-4111-8111-111111111610', name: 'Other', children: [other.id], background: '#ffffff' }
    doc.nodes[stack.id] = stack
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.nodes[other.id] = other
    doc.pages[0].children = [stack.id]
    doc.pages.push(otherPage)
    const editor = new Editor(doc)
    editor.select([])
    const run = await openPlugin(editor, bundle(`
      const d = sketch.getSelectedDocument()
      const p = d.selectedPage
      const stack = d.getLayerWithID(${JSON.stringify(stack.id)})
      const a = d.getLayerWithID(${JSON.stringify(a.id)})
      const b = d.getLayerWithID(${JSON.stringify(b.id)})
      const other = d.getLayerWithID(${JSON.stringify(other.id)})
      a.index = 1
      a.moveToFront()
      const stackOrder = stack.layers.map(layer => layer.id)
      other.index = 0
      other.moveToFront()
      const copy = p.duplicate()
      const copyId = copy.id
      const copyLayers = copy.layers.length
      copy.remove()
      p.layers = [b, stack]
      const pageOrder = d.selectedPage.layers.map(layer => layer.id)
      console.log(JSON.stringify({ stackOrder, o: other.index }))
      console.log(JSON.stringify(pageOrder))
      console.log(JSON.stringify({ c: copyId !== p.id, n: copyLayers, p: d.pages.map(page => page.name) }))
    `), { command: 'run' })
    try {
      const observed = JSON.parse(run.logs[0])
      expect(observed.stackOrder).toEqual([b.id, a.id])
      expect(observed.o).toBe(0)
      expect(JSON.parse(run.logs[1])).toEqual([b.id, stack.id])
      const copy = JSON.parse(run.logs[2])
      expect(copy.c).toBe(true)
      expect(copy.n).toBeGreaterThan(0)
      expect(copy.p).toEqual(['页面 1', 'Other'])
    } finally { run.close() }
    const next = editor.authoredDocument
    expect(next.nodes[stack.id].children).toEqual([a.id])
    expect(next.pages.find(page => page.id === '11111111-1111-4111-8111-111111111610')?.children).toEqual([other.id])
    expect(next.pages[0].children).toEqual([b.id, stack.id])
    editor.dispose()
  })

  it('keeps a sketch.Text layer from marking the script irreversible before an input prompt', async () => {
    const editor = new Editor(blank('Sketch text prompt'))
    let prompted = 0
    const run = await openPlugin(editor, bundle(`
      new sketch.Text({ text: 'Created before prompt' })
      const UI = require('sketch/ui')
      UI.getSelectionFromUser('Pick', { possibleValues: ['One', 'Two'] }, function (err, value) {
        console.log(JSON.stringify({ err: Boolean(err), value }))
      })
    `), {
      command: 'run',
      onPromptInput: async () => { prompted += 1; return { cancelled: false, value: 'Two' } },
    })
    try {
      expect(prompted).toBe(1)
      expect(JSON.parse(run.logs[0])).toEqual({ err: false, value: 'Two' })
    } finally { run.close() }
    editor.dispose()
  })
})
