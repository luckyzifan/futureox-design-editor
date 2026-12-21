import { describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle, openPlugin } from './index'

function plugin(script: string) {
  return buildSketchPluginBundle({
    identifier: 'qa.sketch.rectangle-basis',
    commands: [{ identifier: 'probe', script: 'cmd.js', handler: 'onRun' }],
  }, new Map([['cmd.js', `function onRun() { ${script} }`]]))
}

describe('Sketch rectangle coordinate spaces', () => {
  it('converts only the origin for nested rotated and scaled layers, including explicit and implicit page coordinates', async () => {
    const doc = blank('Coordinate spaces')
    const a = node('frame', 100, 40, 200, 200)
    const b = node('frame', 200, -15, 200, 200)
    const inner = node('frame', 30, 20, 60, 80)
    const child = node('rectangle', 5, 7, 11, 13)
    a.transform = [0, 1, -1, 0, 100, 40]
    b.transform = [2, 0, 0, 3, 200, -15]
    a.children = [inner.id]
    inner.children = [child.id]
    for (const layer of [a, b, inner, child]) doc.nodes[layer.id] = layer
    doc.pages[0].children = [a.id, b.id]
    const editor = new Editor(doc)
    const notices: string[] = []
    const original = encodeDocumentBinary(editor.authoredDocument)
    try {
      const h = await openPlugin(editor, plugin(`
        const s = require('sketch/dom')
        const page = s.Document.getSelectedDocument().selectedPage
        const a = page.layers[0], b = page.layers[1], inner = a.layers[0], child = inner.layers[0]
        const rect = new s.Rectangle(5, 7, 11, 13)
        function result(r) { return [r.x, r.y, r.width, r.height] }
        const world = child.frame.changeBasis({ from: inner, to: page })
        const right = rect.changeBasis({ from: inner, to: b })
        const restored = right.changeBasis({ from: b, to: inner })
        const root = rect.changeBasis({ from: a })
        const local = world.changeBasis({ to: inner })
        let invalid = 0
        for (const args of [{}, {from: {id: a.id}, to: b}]) {
          try { rect.changeBasis(args) } catch (_) { invalid++ }
        }
        require('sketch/ui').message(JSON.stringify({
          world: result(world), right: result(right), restored: result(restored), root: result(root),
          local: result(local), original: result(child.frame), invalid,
        }))
      `), { command: 'probe', onNotify: message => notices.push(message) })
      h.close()
      expect(notices.map(message => JSON.parse(message))).toEqual([{
        world: [73, 75, 11, 13], right: [-63.5, 30, 11, 13], restored: [5, 7, 11, 13],
        root: [93, 45, 11, 13], local: [5, 7, 11, 13], original: [5, 7, 11, 13], invalid: 2,
      }])
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(original)
      expect(editor.canUndo).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  it('preserves subpixel coordinates exactly when converting between fresh wrappers for the same layer', async () => {
    const doc = blank('Identity coordinates')
    const board = node('frame', 10_000_000_000, -10_000_000_000, 200, 200)
    doc.nodes[board.id] = board
    doc.pages[0].children = [board.id]
    const editor = new Editor(doc)
    const notices: string[] = []
    try {
      const h = await openPlugin(editor, plugin(`
        const s = require('sketch/dom')
        const page = s.Document.getSelectedDocument().selectedPage
        const origin = new s.Rectangle(0.1, -0.2, 3, 4)
        const result = origin.changeBasis({ from: page.layers[0], to: page.layers[0] })
        require('sketch/ui').message(JSON.stringify([result.x, result.y, result.width, result.height, result !== origin]))
      `), { command: 'probe', onNotify: message => notices.push(message) })
      h.close()
      expect(notices).toEqual([JSON.stringify([0.1, -0.2, 3, 4, true])])
    } finally {
      editor.dispose()
    }
  })

  it('accepts document selection arrays and Selection wrappers through the same validation path', async () => {
    const doc = blank('Selection compatibility')
    const a = node('rectangle'), b = node('rectangle')
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    const editor = new Editor(doc)
    editor.select([a.id])
    const original = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []
    try {
      const h = await openPlugin(editor, plugin(`
        const d = require('sketch').Document.getSelectedDocument()
        const b = d.selectedPage.layers[1]
        let rejected = false
        try { d.selectedLayers = [{}] } catch (_) { rejected = true }
        const afterRejected = d.selectedLayers.layers[0].id
        d.selectedLayers = [b, b]
        require('sketch/ui').message(JSON.stringify([rejected, afterRejected]))
      `), { command: 'probe', onNotify: message => notices.push(message) })
      h.close()
      expect(notices).toEqual([JSON.stringify([true, a.id])])
      expect(editor.state.selection).toEqual([b.id])
      const selection = await openPlugin(editor, plugin(`
        const d = require('sketch').Document.getSelectedDocument()
        d.selectedLayers = d.selectedLayers
      `), { command: 'probe' })
      selection.close()
      expect(editor.state.selection).toEqual([b.id])
      const clear = await openPlugin(editor, plugin(`
        const d = require('sketch').Document.getSelectedDocument()
        d.selectedLayers = []
      `), { command: 'probe' })
      clear.close()
      expect(editor.state.selection).toEqual([])
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(original)
    } finally {
      editor.dispose()
    }
  })
})
