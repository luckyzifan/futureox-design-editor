import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument = blank('Sketch Name My Color #5306')) {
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
    { name: 'Name your fill!', identifier: 'name-fill', script: 'script.js', handlers: { run: 'onRun' } },
    { name: 'Name your border!', identifier: 'name-border', script: 'script-2.js', handlers: { run: 'onRun' } },
  ],
}

// Faithful top-level structure of Name My Color 1.0: no exported onRun, fill
// color read through layer.style, layer rename plus two styled sketch.Text
// labels, and a final Color Named notification.
function nameMyColorTopLevelScript(source: 'fills' | 'borders'): string {
  return `
const sketch = require('sketch')
const UI = require('sketch/ui')
const document = sketch.getSelectedDocument()
const selectedLayers = document.selectedLayers
const selectedCount = selectedLayers.length

if (selectedCount === 0) {
  UI.message('Please select a layer')
} else {
  selectedLayers.forEach(function (layer) {
    const paints = layer.style.${source}
    const item = paints && paints[0]
    if (!item || !item.color) throw new Error('Selected layer has no ${source === 'fills' ? 'fill' : 'border'} color')
    const colorLayer = item.color
    const colorHex = colorLayer.substring(0, colorLayer.length - 2).toLowerCase()
    const colorName = colorHex === '#ff0000' ? 'Red' : colorHex === '#0000ff' ? 'Blue' : 'Custom'
    layer.name = layer.name + colorName
    const x = layer.frame.x
    const y = layer.frame.y
    const h = layer.frame.height
    const hexLabel = new sketch.Text({
      parent: layer.parent,
      frame: layer.frame,
      text: colorHex,
      name: colorHex,
      fixedWidth: 0,
      style: {
        alignment: 0, verticalAlignment: 3, kerning: 0, lineHeight: 22, paragraphSpacing: 0,
        textColor: '#333333', fontSize: 18, fontFamily: 'Lato', fontWeight: '9', borders: [],
      },
    })
    hexLabel.frame.x = x
    hexLabel.frame.y = y + h + 31
    const nameLabel = new sketch.Text({
      parent: layer.parent,
      frame: layer.frame,
      text: colorName,
      name: colorName,
      fixedWidth: 0,
      style: {
        alignment: 0, verticalAlignment: 3, kerning: 0, lineHeight: 18, paragraphSpacing: 0,
        textColor: '#999999', fontSize: 15, fontFamily: 'Lato', fontWeight: '9', borders: [],
      },
    })
    nameLabel.frame.x = x
    nameLabel.frame.y = y + h + 11
  })
}
UI.message('Color Named')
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

function colorDoc(name = 'Cover', withFill = true): { doc: DesignDocument; rectId: string } {
  const doc = blank(name)
  const rect = node('rectangle', 637.5, 558.56, 25, 42.42)
  rect.name = '矩形'
  if (withFill) rect.fills = [paint('#ff0000')]
  else rect.fills = []
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  return { doc, rectId: rect.id }
}

describe('Name My Color selection path (#5306)', () => {
  it.each(['zip', 'folder'] as const)('completes Name your fill! for a selected red rectangle with committed labels and undo/redo (%s)', async format => {
    const entries = nameMyColorEntries()
    const bundle = format === 'zip'
      ? pluginBundleFromZip(zipSync(entries))
      : await pluginBundleFromFiles(folderFiles(entries))
    const { doc, rectId } = colorDoc()
    const editor = makeEditor(doc)
    editor.select([rectId])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []

    const run = await openPlugin(editor, bundle, { command: 'name-fill', onNotify: message => notices.push(message) })
    run.close()

    expect(notices).toContain('Color Named')
    expect(editor.authoredDocument.nodes[rectId].name).toBe('矩形Red')
    const labels = Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'text')
    expect(labels.map(item => ({ name: item.name, text: item.text })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: '#ff0000', text: '#ff0000' },
      { name: 'Red', text: 'Red' },
    ])
    for (const label of labels) {
      expect(label.transform[4]).toBeCloseTo(637.5, 6)
      expect(label.transform[5]).toBeCloseTo(label.name === 'Red' ? 611.98 : 631.98, 4)
    }

    const committedFd = encodeDocumentBinary(editor.authoredDocument)
    const reopened = validateDocument(decodeDocumentBinary(committedFd))
    expect(reopened.nodes[rectId].name).toBe('矩形Red')
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(committedFd)
  })

  it('completes without a selected layer and reports Color Named without writing the document', async () => {
    const bundle = pluginBundleFromZip(zipSync(nameMyColorEntries()))
    const { doc } = colorDoc()
    const editor = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []

    const run = await openPlugin(editor, bundle, { command: 'name-fill', onNotify: message => notices.push(message) })
    run.close()

    expect(notices).toContain('Please select a layer')
    expect(notices).toContain('Color Named')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
  })

  it('completes selected-fill processing on a large derived-layout document without freezing the host', async () => {
    const bundle = pluginBundleFromZip(zipSync(nameMyColorEntries()))
    const { doc, rectId } = colorDoc('Design system .italia - UI Kit Italia - source')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    for (let index = 0; index < 6000; index++) {
      const item = node('rectangle', index % 1000, Math.floor(index / 1000) * 10, 5, 5)
      doc.nodes[item.id] = item
      doc.pages[0].children.push(item.id)
    }
    const existingText = node('text', 0, 0, 100, 20)
    doc.nodes[existingText.id] = existingText
    doc.pages[0].children.push(existingText.id)
    const editor = makeEditor(doc)
    editor.select([rectId])
    const started = performance.now()
    const notices: string[] = []

    const run = await openPlugin(editor, bundle, { command: 'name-fill', onNotify: message => notices.push(message) })
    run.close()

    expect(notices).toContain('Color Named')
    expect(editor.authoredDocument.nodes[rectId].name).toBe('矩形Red')
    expect(Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'text')).toHaveLength(3)
    // The old per-property derived-layout path ran fifteen full layout solves
    // on this document before the plugin could notify or release the panel.
    expect(performance.now() - started).toBeLessThan(5000)
  }, 15000)

  it('fails explicitly and rolls back when the selected layer has no fill color', async () => {
    const bundle = pluginBundleFromZip(zipSync(nameMyColorEntries()))
    const { doc, rectId } = colorDoc('Broken selected fill', false)
    const editor = makeEditor(doc)
    editor.select([rectId])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)

    await expect(openPlugin(editor, bundle, { command: 'name-fill' })).rejects.toThrow(/Selected layer has no fill color/)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
  })

  it('times out a non-progressing selected-fill command and rolls back atomically', async () => {
    const bundle = buildSketchPluginBundle(
      {
        name: 'Name My Color Timeout',
        identifier: 'test.sketch.name-my-color.timeout.5306',
        commands: [{ name: 'Name your fill!', identifier: 'name-fill', script: 'script.js', handlers: { run: 'onRun' } }],
      },
      new Map([['script.js', `
        const sketch = require('sketch')
        const document = sketch.getSelectedDocument()
        document.selectedLayers.forEach(function (layer) { layer.name = 'Pending' })
        while (true) {}
      `]]),
    )
    const { doc, rectId } = colorDoc('Timeout selected fill')
    const editor = makeEditor(doc)
    editor.select([rectId])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)

    await expect(openPlugin(editor, bundle, { command: 'name-fill', limits: { runtimeMs: 150 } }))
      .rejects.toMatchObject({ code: 'plugin_limit', message: 'Plugin exceeded 150ms' })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
  })
})
