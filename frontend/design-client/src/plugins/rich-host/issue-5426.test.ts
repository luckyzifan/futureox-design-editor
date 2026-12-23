import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, defaultTextStyle, node, paint } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle, parseSketchManifest } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc = blank('Issue 5426')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function pluginBundle(script: string) {
  return buildSketchPluginBundle({
    name: 'Issue 5426 probe',
    identifier: 'qa.sketch.issue-5426',
    version: '1.0.0',
    commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
  }, new Map([['main.js', script]]))
}

const manifestPath = new URL(
  '../../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/paddy/Paddy.sketchplugin/Contents/Sketch/manifest.json',
  import.meta.url,
)

describe('#5426 Paddy multi-action manifest', () => {
  it('keeps only the four declared commands and registers SelectionChanged.finish without command-5', () => {
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const parsed = parseSketchManifest(raw)
    expect(parsed.commands.map(command => command.identifier)).toEqual([
      'promptToApplyPadding', 'autoApplyPadding', 'applySpacing', 'toggleAutomaticUpdating',
    ])
    expect(parsed.commands.some(command => command.identifier.startsWith('command-'))).toBe(false)
    expect(parsed.selectionFinished).toMatchObject({ script: 'main.js', handler: 'selectionChanged' })
    const bundle = buildSketchPluginBundle(raw, new Map([
      ['main.js', 'function selectionChanged() {}\nfunction promptToApplyPadding() {}\nfunction autoApplyPadding() {}\nfunction applySpacing() {}\nfunction toggleAutomaticUpdating() {}'],
    ]))
    expect(bundle.manifest.commands.map(command => command.command)).toEqual([
      'promptToApplyPadding', 'autoApplyPadding', 'applySpacing', 'toggleAutomaticUpdating',
    ])
    expect(bundle.manifest.commands.some(command => command.command === 'command-5')).toBe(false)
    expect(bundle.sketchSelectionFinished).toEqual([
      'promptToApplyPadding', 'autoApplyPadding', 'applySpacing', 'toggleAutomaticUpdating',
    ])
  })

  it('treats mixed SelectionChanged action declarations as listeners instead of synthetic commands', () => {
    const parsed = parseSketchManifest({
      name: 'Mixed actions',
      identifier: 'qa.sketch.mixed-actions',
      commands: [
        { identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' },
        {
          script: 'main.js',
          handlers: { actions: { 'SelectionChanged.finish': 'selectionChanged', 'TextChanged.finish': 'textChanged' } },
        },
      ],
    })
    expect(parsed.commands.map(command => command.identifier)).toEqual(['run'])
    expect(parsed.selectionFinished).toMatchObject({ script: 'main.js', handler: 'selectionChanged' })
    expect(JSON.stringify(parseSketchManifest({ commands: [{ script: 'x.js', handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged', 'TextChanged.finish': 'onTextChanged' } } }] })))
      .not.toContain('command-')
  })
})

describe('#5426 Sketch JS API compatibility', () => {
  it('round-trips style.fills gradients without replacing stops with black and white', async () => {
    const doc = blank('Gradient roundtrip')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.name = 'GradRect'
    const fill = paint('#ff0000', 'linear')
    fill.color = '#ff0000'
    fill.opacity = 0.9
    fill.angle = 90
    fill.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#00ccff' },
    ]
    rect.fills = [fill]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, pluginBundle(`
      const sketch = require('sketch')
      function onRun() {
        const doc = sketch.getSelectedDocument()
        const sel = doc.selectedLayers.layers[0]
        const readBefore = sel.style.fills[0]
        const snapshot = readBefore.gradient.stops.map(stop => ({ position: stop.position, color: stop.color }))
        sel.style.fills = sel.style.fills.slice()
        const after = sel.style.fills[0]
        console.log(JSON.stringify({
          before: snapshot,
          gradientType: after.gradient.gradientType,
          after: after.gradient.stops.map(stop => ({ position: stop.position, color: stop.color })),
          opacity: after.opacity,
        }))
      }
    `))
    run.close()
    const observed = JSON.parse(run.logs[0])
    expect(observed).toEqual({
      before: [{ position: 0, color: '#ff0000ff' }, { position: 1, color: '#00ccffff' }],
      gradientType: 'Linear',
      after: [{ position: 0, color: '#ff0000ff' }, { position: 1, color: '#00ccffff' }],
      opacity: 0.9,
    })
    const roundtripped = editor.authoredDocument.nodes[rect.id]!.fills[0]
    expect(roundtripped.kind).toBe('linear')
    expect(roundtripped.opacity).toBeCloseTo(0.9)
    expect(roundtripped.stops).toEqual([
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#00ccff' },
    ])
    expect(encodeDocumentBinary(editor.authoredDocument)).not.toEqual(before)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  })

  it('returns real read-only local shared layer and text styles', async () => {
    const doc = blank('Shared styles')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    const primaryFill = paint('#ff5500')
    system.styles.PrimaryFill = { kind: 'paint', name: 'PrimaryFill', value: [primaryFill] }
    system.styles.Body = {
      kind: 'text', name: 'Body',
      value: { ...defaultTextStyle(), fontId: 'Inter', fontSize: 18, color: '#123456' },
    }
    const rect = node('rectangle', 0, 0, 40, 30)
    rect.name = 'Linked'; rect.styleRefs = { fills: 'PrimaryFill' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, pluginBundle(`
      const sketch = require('sketch')
      function onRun() {
        const doc = sketch.getSelectedDocument()
        const output = JSON.stringify({
          layerStyles: doc.sharedLayerStyles.map(style => ({
            id: style.id, name: style.name, styleType: style.styleType, frozen: Object.isFrozen(style),
            fills: style.style.fills.map(fill => ({ fillType: fill.fillType, color: fill.color })),
            instances: style.getAllInstancesLayers().map(layer => layer.name),
          })),
          textStyles: doc.sharedTextStyles.map(style => ({
            id: style.id, name: style.name, styleType: style.styleType,
            fontSize: style.style.fontSize, fontFamily: style.style.fontFamily, textColor: style.style.textColor,
          })),
        })
        for (let i = 0; i < output.length; i += 200) console.log(output.slice(i, i + 200))
      }
    `))
    run.close()
    expect(JSON.parse(run.logs.join(''))).toEqual({
      layerStyles: [{
        id: 'PrimaryFill', name: 'PrimaryFill', styleType: 'Layer', frozen: true,
        fills: [{ fillType: 'Color', color: '#ff5500ff' }],
        instances: ['Linked'],
      }],
      textStyles: [{
        id: 'Body', name: 'Body', styleType: 'Text',
        fontSize: 18, fontFamily: 'Inter', textColor: '#123456',
      }],
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })

  it('supports attribute and comma-compound selectors in sketch.find()', async () => {
    const doc = blank('Find selectors')
    const grad = node('rectangle', 0, 0, 50, 50)
    grad.name = 'GradRect'
    const other = node('ellipse', 60, 0, 40, 40)
    other.name = 'Other'
    doc.nodes[grad.id] = grad
    doc.nodes[other.id] = other
    doc.pages[0].children = [grad.id, other.id]
    const editor = makeEditor(doc)
    editor.select([grad.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, pluginBundle(`
      const sketch = require('sketch')
      function onRun() {
        const doc = sketch.getSelectedDocument()
        console.log(JSON.stringify({
          selected: sketch.find('[selected=true]', doc).map(layer => layer.name),
          unselected: sketch.find('[selected=false]', doc).map(layer => layer.name),
          compound: sketch.find('ShapePath, [name="GradRect"]', doc).map(layer => layer.name),
          typeAttr: sketch.find('[type=ShapePath]', doc).map(layer => layer.name),
          anySelected: sketch.find('ShapePath[selected=true]', doc).map(layer => layer.name),
          invalid: sketch.find('[selected=', doc).length,
        }))
      }
    `))
    run.close()
    expect(JSON.parse(run.logs[0])).toEqual({
      selected: ['GradRect'],
      unselected: ['Other'],
      compound: ['GradRect', 'Other'],
      typeAttr: ['GradRect', 'Other'],
      anySelected: ['GradRect'],
      invalid: 0,
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })
})
