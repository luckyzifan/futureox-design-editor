import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { blank, node, paint, type DesignDocument, type Paint } from '../../model'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc = blank('Issue 5847')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function pluginBundle(script: string) {
  return buildSketchPluginBundle({
    name: 'Issue 5847 probe',
    identifier: 'qa.sketch.issue-5847',
    version: '1.0.0',
    commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
  }, new Map([['main.js', script]]))
}

function gradientDocument(kind: Paint['kind'], angle: number, width = 120, height = 80) {
  const doc = blank('Gradient from/to')
  const rect = node('rectangle', 0, 0, width, height)
  rect.name = 'GradRect'
  const fill = paint('#ff0000', kind)
  fill.angle = angle
  fill.stops = [
    { offset: 0, color: '#ff0000' },
    { offset: 1, color: '#0000ff' },
  ]
  rect.fills = [fill]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect, fill }
}

function pixels(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return createHash('sha256').update(engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id, width: 120, height: 80,
      view: { x: 0, y: 0, zoom: 1 }, transparent: true, rasterProfile: 'figma',
    }))).digest('hex')
  } finally { engine.free() }
}

describe('#5847 Sketch style.fills gradient from/to', () => {
  it.each([0, 45, 90, 135, 180, 270] as const)('reads and shallow-copy writes angle %s without resetting geometry', async angle => {
    const { doc, rect } = gradientDocument('linear', angle)
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const before = pixels(editor.authoredDocument)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, pluginBundle(`
      const sketch = require('sketch')
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedLayers.layers[0]
        const first = layer.style.fills[0]
        const snapshot = { from: first.gradient.from, to: first.gradient.to, type: first.gradient.gradientType }
        layer.style.fills = layer.style.fills.map(fill => ({ ...fill }))
        const after = layer.style.fills[0]
        const output = JSON.stringify({
          ...snapshot,
          afterFrom: after.gradient.from,
          afterTo: after.gradient.to,
          afterType: after.gradient.gradientType,
        })
        for (let i = 0; i < output.length; i += 180) console.log(output.slice(i, i + 180))
      }
    `))
    run.close()
    const observed = JSON.parse(run.logs.join(''))
    expect(observed.type).toBe('Linear')
    expect(observed.from.x).toBeCloseTo(observed.afterFrom.x, 9)
    expect(observed.from.y).toBeCloseTo(observed.afterFrom.y, 9)
    expect(observed.to.x).toBeCloseTo(observed.afterTo.x, 9)
    expect(observed.to.y).toBeCloseTo(observed.afterTo.y, 9)
    const afterFill = editor.authoredDocument.nodes[rect.id]!.fills[0]
    expect(afterFill.kind).toBe('linear')
    expect(afterFill.stops).toEqual([
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ])
    if (angle === 0 || angle === 90) expect(pixels(editor.authoredDocument)).toBe(before)
    expect(afterFill.angle).toBeCloseTo(angle <= 180 ? angle : angle - 360, 6)
    expect(encodeDocumentBinary(editor.authoredDocument)).not.toEqual(beforeBytes)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  }, 60000)

  it('reads vertical and horizontal from/to from real angles and writes edited from/to back', async () => {
    const vertical = gradientDocument('linear', 90)
    const editor = makeEditor(vertical.doc)
    editor.select([vertical.rect.id])
    const run = await openPlugin(editor, pluginBundle(`
      const sketch = require('sketch')
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedLayers.layers[0]
        const fill = layer.style.fills[0]
        console.log(JSON.stringify({ from: fill.gradient.from, to: fill.gradient.to }))
        fill.gradient.from = { x: 0, y: 0.5 }
        fill.gradient.to = { x: 1, y: 0.5 }
        layer.style.fills = [fill]
      }
    `))
    run.close()
    expect(JSON.parse(run.logs[0])).toEqual({
      from: { x: 0.5, y: 0 },
      to: { x: 0.5, y: 1 },
    })
    const after = pixels(editor.authoredDocument)
    const reference = gradientDocument('linear', 0)
    expect(after).toBe(pixels(reference.doc))
    const reopened = pixels(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument)
    expect(reopened).toBe(after)
  }, 60000)

  it('round-trips radial from/to and preserves it across shallow copy', async () => {
    const { doc, rect } = gradientDocument('radial', 90, 120, 80)
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const before = pixels(editor.authoredDocument)
    const run = await openPlugin(editor, pluginBundle(`
      const sketch = require('sketch')
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedLayers.layers[0]
        const first = layer.style.fills[0]
        console.log(JSON.stringify({ type: first.gradient.gradientType, from: first.gradient.from, to: first.gradient.to }))
        layer.style.fills = layer.style.fills.map(fill => ({ ...fill }))
      }
    `))
    run.close()
    const observed = JSON.parse(run.logs[0])
    expect(observed).toEqual({ type: 'Radial', from: { x: 0.5, y: 0.5 }, to: { x: 1, y: 0.5 } })
    expect(editor.authoredDocument.nodes[rect.id]!.fills[0].kind).toBe('radial')
    expect(pixels(editor.authoredDocument)).toBe(before)
  }, 60000)
})
