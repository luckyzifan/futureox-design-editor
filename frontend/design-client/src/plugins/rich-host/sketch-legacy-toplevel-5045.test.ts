import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument = blank('Sketch legacy top-level #5045')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function folderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

const NAME_MY_COLOR_MANIFEST = {
  name: 'Name My Color',
  identifier: 'com.carlosflrg.name-my-color',
  version: '1.0',
  compatibleVersion: '3',
  bundleVersion: 1,
  commands: [
    { name: 'Name Fill', identifier: 'name-fill', script: 'script.js', handlers: { run: 'onRun' } },
    { name: 'Name Border', identifier: 'name-border', script: 'script-2.js', handlers: { run: 'onRun' } },
  ],
}

// Faithful top-level script structure matching Name My Color 1.0 (no exported onRun).
function nameMyColorTopLevelScript(source: 'fills' | 'borders'): string {
  return `
const sketch = require('sketch')
const document = sketch.getSelectedDocument()
const selection = document.selectedLayers

function classifyHex(hex) {
  const lower = String(hex || '').slice(0, 7).toLowerCase()
  if (lower === '#ff0000') return 'Red'
  if (lower === '#0000ff') return 'Blue'
  return 'Custom'
}

if (selection.isEmpty) {
  sketch.UI.message('Please select a layer')
} else {
  const page = document.selectedPage
  selection.forEach(function (layer) {
    const paints = layer.style.${source} || []
    const first = paints[0]
    if (!first || !first.color) return
    const hex = String(first.color).slice(0, 7).toLowerCase()
    const colorName = classifyHex(hex)
    layer.name = colorName
    new sketch.Text({
      parent: page,
      name: colorName + ' Name',
      text: colorName,
      frame: { x: layer.frame.x, y: layer.frame.y + layer.frame.height + 8, width: 80, height: 20 },
    })
    new sketch.Text({
      parent: page,
      name: colorName + ' Hex',
      text: hex,
      frame: { x: layer.frame.x, y: layer.frame.y + layer.frame.height + 30, width: 80, height: 18 },
    })
  })
}
`
}

function nameMyColorEntries(): Record<string, Uint8Array> {
  const prefix = 'Name My Color.sketchplugin/Contents/Sketch/'
  return {
    [prefix + 'manifest.json']: strToU8(JSON.stringify(NAME_MY_COLOR_MANIFEST)),
    [prefix + 'script.js']: strToU8(nameMyColorTopLevelScript('fills')),
    [prefix + 'script-2.js']: strToU8(nameMyColorTopLevelScript('borders')),
  }
}

describe('Sketch legacy top-level command compatibility (#5045)', () => {
  it.each(['zip', 'folder'] as const)('runs Name My Color 1.0 top-level commands for 0/1/2 selected layers with cold FD round-trip and undo/redo (%s)', async format => {
    const entries = nameMyColorEntries()
    const bundle = format === 'zip'
      ? pluginBundleFromZip(zipSync(entries))
      : await pluginBundleFromFiles(folderFiles(entries))

    for (const command of ['name-fill', 'name-border'] as const) {
      // 0 selected layers: completes cleanly without writing FD.
      {
        const doc = blank('Empty selection')
        const rect = node('rectangle', 10, 20, 60, 40)
        rect.fills = [paint('#ff0000')]
        doc.nodes[rect.id] = rect
        doc.pages[0].children.push(rect.id)
        const editor = makeEditor(doc)
        const beforeFd = encodeDocumentBinary(editor.authoredDocument)
        const notices: string[] = []
        const run = await openPlugin(editor, bundle, { command, onNotify: msg => notices.push(msg) })
        run.close()
        expect(notices).toEqual(['Please select a layer'])
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
        expect(editor.canUndo).toBe(false)
      }

      // 2 selected layers: names both layers and creates name + HEX labels.
      {
        const doc = blank('Two colored rectangles')
        const r1 = node('rectangle', 10, 20, 60, 40)
        const r2 = node('rectangle', 100, 20, 60, 40)
        if (command === 'name-fill') {
          r1.fills = [paint('#ff0000')]
          r2.fills = [paint('#0000ff')]
        } else {
          r1.strokes = [{ id: 's1', paint: paint('#ff0000'), width: 2, align: 'center', cap: 'butt', join: 'miter', dash: '', visible: true }]
          r2.strokes = [{ id: 's2', paint: paint('#0000ff'), width: 2, align: 'center', cap: 'butt', join: 'miter', dash: '', visible: true }]
        }
        doc.nodes[r1.id] = r1
        doc.nodes[r2.id] = r2
        doc.pages[0].children.push(r1.id, r2.id)
        const editor = makeEditor(doc)
        editor.select([r1.id, r2.id])
        const beforeFd = encodeDocumentBinary(editor.authoredDocument)

        const run = await openPlugin(editor, bundle, { command })
        run.close()

        const committedFd = encodeDocumentBinary(editor.authoredDocument)
        const reopened = validateDocument(decodeDocumentBinary(committedFd))
        expect(reopened.nodes[r1.id].name).toBe('Red')
        expect(reopened.nodes[r2.id].name).toBe('Blue')
        const texts = reopened.pages[0].children
          .map(id => reopened.nodes[id])
          .filter(item => item.kind === 'text')
          .map(item => ({ text: item.text, x: item.transform[4], y: item.transform[5] }))
        expect(texts).toEqual([
          { text: 'Red', x: 10, y: 68 },
          { text: '#ff0000', x: 10, y: 90 },
          { text: 'Blue', x: 100, y: 68 },
          { text: '#0000ff', x: 100, y: 90 },
        ])

        editor.undo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
        expect(editor.canUndo).toBe(false)
        editor.redo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(committedFd)
      }
    }
  })

  it('supports legacy context.selection top-level early exit without writing FD and rolls back atomically on throw', async () => {
    const doc = blank('Context selection and rollback')
    const rect = node('rectangle', 0, 0, 50, 50)
    rect.name = 'Original'
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const editor = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)

    // Empty selection early exit via context.selection without UI.message.
    const emptyExitBundle = buildSketchPluginBundle(
      {
        name: 'Legacy Empty Exit',
        identifier: 'test.sketch.legacy.empty',
        commands: [{ name: 'Run', identifier: 'run', script: 'script.js', handlers: { run: 'onRun' } }],
      },
      new Map([['script.js', 'var sel = context.selection; if (sel.count() === 0) { var noop = true }']]),
    )
    const run = await openPlugin(editor, emptyExitBundle)
    run.close()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)

    // Mid-execution throw rolls back all top-level mutations atomically.
    editor.select([rect.id])
    const throwingBundle = buildSketchPluginBundle(
      {
        name: 'Legacy Throw',
        identifier: 'test.sketch.legacy.throw',
        commands: [{ name: 'Run', identifier: 'run', script: 'script.js', handlers: { run: 'onRun' } }],
      },
      new Map([['script.js', `
        const sketch = require('sketch')
        const doc = sketch.getSelectedDocument()
        doc.selectedLayers.layers[0].name = 'MutatedBeforeCrash'
        new sketch.Text({ parent: doc.selectedPage, text: 'Leaked' })
        throw new Error('top-level crash')
      `]]),
    )
    await expect(openPlugin(editor, throwingBundle)).rejects.toThrow(/top-level crash/)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.authoredDocument.nodes[rect.id].name).toBe('Original')
    expect(editor.canUndo).toBe(false)
  })

  it.each([
    ['empty script', { script: 'main.js', handlers: { run: 'onRun' } }, { 'main.js': '' }, 'onRun'],
    ['pure computation with no Sketch API', { script: 'main.js', handlers: { run: 'onRun' } }, { 'main.js': 'const x = 1 + 2; console.log(x)' }, 'onRun'],
    ['require sketch only with no API calls', { script: 'main.js', handlers: { run: 'onRun' } }, { 'main.js': "const sketch = require('sketch')" }, 'onRun'],
    ['dependency side-effect only (no direct entry API)', { script: 'main.js', handlers: { run: 'onRun' } }, {
      'helper.js': "require('sketch/ui').message('from helper'); this.onRun = function () {}",
      'main.js': "require('./helper')",
    }, 'onRun'],
    ['custom handler name even with top-level Sketch API', { script: 'main.js', handlers: { run: 'customRun' } }, {
      'main.js': "const sketch = require('sketch'); sketch.UI.message('should reject'); new sketch.Text({ parent: sketch.getSelectedDocument().selectedPage, text: 'Leaked' })",
    }, 'customRun'],
    ['exports other symbol without onRun', { script: 'main.js', handlers: { run: 'onRun' } }, {
      'main.js': "const sketch = require('sketch'); sketch.UI.message('hi'); exports.other = function () {}",
    }, 'onRun'],
    ['reassigned module.exports without onRun', { script: 'main.js', handlers: { run: 'onRun' } }, {
      'main.js': "const sketch = require('sketch'); sketch.UI.message('hi'); module.exports = { foo: 1 }",
    }, 'onRun'],
    ['non-function lexical onRun', { script: 'main.js', handlers: { run: 'onRun' } }, {
      'main.js': "const sketch = require('sketch'); sketch.UI.message('hi'); var onRun = 42",
    }, 'onRun'],
    ['mutated this receiver without onRun', { script: 'main.js', handlers: { run: 'onRun' } }, {
      'main.js': "const sketch = require('sketch'); sketch.UI.message('hi'); this.extra = function () {}",
    }, 'onRun'],
  ] as const)('still fails closed and rolls back for invalid missing handler: %s', async (_label, cmd, files, handlerName) => {
    const editor = makeEditor()
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const bundle = buildSketchPluginBundle(
      {
        name: 'Negative Missing Handler',
        identifier: 'test.sketch.missing.negative',
        commands: [{ name: 'Run', identifier: 'run', ...cmd }],
      },
      new Map(Object.entries(files)),
    )
    await expect(openPlugin(editor, bundle)).rejects.toThrow(`Sketch command handler "${handlerName}" was not exported by main.js`)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
  })
})
