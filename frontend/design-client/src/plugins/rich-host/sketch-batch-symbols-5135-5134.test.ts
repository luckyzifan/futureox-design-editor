import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument, type DesignDocument, type DesignNode } from '../../model'
import { PLUGIN_LIMITS, openPlugin, pluginBundleFromZip, type PluginBundle } from './index'

const editors: Editor[] = []
afterEach(() => {
  for (const ed of editors.splice(0)) ed.dispose()
})

function makeEditor(doc: DesignDocument = blank('Batch symbols regression')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function present<T>(value: T | undefined | null, label: string): T {
  if (value == null) throw new Error(`Missing ${label}`)
  return value
}

function roundtrip(doc: DesignDocument): DesignDocument {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
}

function symbolsPageFor(doc: DesignDocument, name: string) {
  const page = { ...blank('Symbols seed').pages[0], name }
  doc.pages.push(page)
  return page
}

function addNode(doc: DesignDocument, parent: { children: string[] }, item: DesignNode) {
  doc.nodes[item.id] = item
  parent.children.push(item.id)
  return item
}

function sketchBundle(script: string, options?: { command?: string; handler?: string }): PluginBundle {
  const command = options?.command ?? 'run'
  const handler = options?.handler ?? 'onRun'
  const entries: Record<string, Uint8Array> = {
    'Plugin.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify({
      name: 'Batch Create Symbols',
      identifier: 'com.example.sketch-batch-create-symbols',
      version: '3.0.0',
      commands: [{ name: 'Run', identifier: command, script: 'batch.js', handler }],
    })),
    'Plugin.sketchplugin/Contents/Sketch/batch.js': strToU8(script),
  }
  return pluginBundleFromZip(zipSync(entries))
}

const useLayerNamesScript = `
  const sketch = require('sketch')
  function createSymbols(context) {
    const selections = Array.from(context.selection)
    if (!selections.length) { sketch.UI.message('Please choose a layer or artboard.'); return }
    selections.map(selection => {
      MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage([selection], selection.name(), true)
    })
  }
  module.exports = { createSymbols }
`

describe('Sketch Batch Create Symbols #5135/#5134 host regressions', () => {

  it('#5135 preserves existing order/right edge, arbitrary rotated/negative layers, staged edits, FD roundtrip and Undo/Redo', async () => {
    const doc = blank('Batch symbols existing placement')
    const work = doc.pages[0]
    work.name = 'Page 1'
    const symbols = symbolsPageFor(doc, 'Symbols')

    const existingMaster = node('frame', 100, 20, 80, 40)
    existingMaster.name = 'Master One'
    existingMaster.component = { variants: {}, properties: {} }
    addNode(doc, symbols, existingMaster)

    const rotated = node('rectangle', 250, 0, 60, 10)
    rotated.name = 'Rotated'
    rotated.transform = [0, 1, -1, 0, 250, 0]
    addNode(doc, symbols, rotated)

    const negative = node('ellipse', -120, 0, 40, 40)
    negative.name = 'Negative'
    addNode(doc, symbols, negative)

    const mover = node('frame', 40, 0, 30, 30)
    mover.name = 'Mover'
    addNode(doc, symbols, mover)

    const alpha = node('rectangle', 10, 20, 40, 30)
    alpha.name = 'Alpha'
    addNode(doc, work, alpha)
    const beta = node('ellipse', 80, 20, 50, 50)
    beta.name = 'Beta'
    addNode(doc, work, beta)

    const ed = makeEditor(doc)
    ed.select([beta.id, alpha.id])
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)
    const script = `
      const sketch = require('sketch')
      function createSymbols(context) {
        const doc = sketch.getSelectedDocument()
        const symbols = doc.pages.find(page => page.name === 'Symbols')
        const mover = symbols.layers.find(layer => layer.name === 'Mover')
        mover.frame.x = 500
        Array.from(context.selection).map(selection => {
          MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage([selection], selection.name(), true)
        })
      }
      module.exports = { createSymbols }
    `
    const run = await openPlugin(ed, sketchBundle(script, { command: 'create-symbols', handler: 'createSymbols' }), { command: 'create-symbols' })
    try {
      expect(run.closed).toBe(true)
      const after = roundtrip(ed.authoredDocument)
      const afterSymbols = present(after.pages.find(page => page.name === 'Symbols'), 'Symbols page')
      expect(afterSymbols.children).toHaveLength(6)
      expect(afterSymbols.children.slice(0, 4)).toEqual([existingMaster.id, rotated.id, negative.id, mover.id])
      const afterMover = present(after.nodes[mover.id], 'Mover')
      expect(afterMover.transform[4]).toBe(500)

      const masterBeta = present(after.nodes[afterSymbols.children[4]], 'Beta master')
      const masterAlpha = present(after.nodes[afterSymbols.children[5]], 'Alpha master')
      expect([masterBeta.name, masterAlpha.name]).toEqual(['Beta', 'Alpha'])
      expect(Boolean(masterBeta.component)).toBe(true)
      expect(Boolean(masterAlpha.component)).toBe(true)
      // Staged Mover x=500 width=30 => 570; then each master advances by its width + 40.
      expect(masterBeta.transform.slice(4, 6)).toEqual([570, 0])
      expect(masterBeta.width).toBe(50)
      expect(masterAlpha.transform.slice(4, 6)).toEqual([660, 0])
      expect(masterAlpha.width).toBe(40)

      const topLevel = after.pages[0].children.map(id => present(after.nodes[id], `node ${id}`))
      expect(topLevel.map(item => item.name)).toEqual(['Alpha', 'Beta'])
      expect(topLevel[0].instance?.componentId).toBe(masterAlpha.id)
      expect(topLevel[0].transform.slice(4, 6)).toEqual([10, 20])
      expect(topLevel[1].instance?.componentId).toBe(masterBeta.id)
      expect(topLevel[1].transform.slice(4, 6)).toEqual([80, 20])

      const afterFd = encodeDocumentBinary(ed.authoredDocument)
      ed.undo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      expect(ed.canUndo).toBe(false)
      ed.redo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(afterFd)
    } finally {
      run.close()
    }
  })

  it('#5135 completes a 200-layer Use Layer Names batch without exceeding the unchanged host-call budget', async () => {
    const doc = blank('Batch 200 layers')
    const ids: string[] = []
    for (let index = 0; index < 200; index++) {
      const layer = node('rectangle', (index % 20) * 30, Math.floor(index / 20) * 30, 20, 20)
      layer.name = `Layer ${index}`
      layer.fills = []
      doc.nodes[layer.id] = layer
      doc.pages[0].children.push(layer.id)
      ids.push(layer.id)
    }
    const ed = makeEditor(doc)
    ed.select(ids)
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)
    const bundle = sketchBundle(useLayerNamesScript, { command: 'create-symbols', handler: 'createSymbols' })
    const run = await openPlugin(ed, bundle, { command: 'create-symbols' })
    try {
      expect(PLUGIN_LIMITS.hostCalls).toBe(20_000)
      expect(run.closed).toBe(true)
      const after = roundtrip(ed.authoredDocument)
      const symbols = present(after.pages.find(page => page.name === 'Symbols'), 'Symbols page')
      expect(symbols.children).toHaveLength(200)
      const masters = symbols.children.map(id => present(after.nodes[id], `master ${id}`))
      expect(masters.map(master => master.name)).toEqual(ids.map((_, index) => `Layer ${index}`))
      for (let index = 0; index < masters.length; index++) {
        expect(Boolean(masters[index].component)).toBe(true)
        expect(masters[index].transform.slice(4, 6)).toEqual([index * 60, 0])
        expect(masters[index].width).toBe(20)
      }
      const workNodes = after.pages[0].children.map(id => present(after.nodes[id], `work node ${id}`))
      expect(workNodes).toHaveLength(200)
      for (let index = 0; index < workNodes.length; index++) {
        expect(workNodes[index].name).toBe(`Layer ${index}`)
        expect(workNodes[index].instance?.componentId).toBe(masters[index].id)
        expect(workNodes[index].transform.slice(4, 6)).toEqual([(index % 20) * 30, Math.floor(index / 20) * 30])
      }
      const afterFd = encodeDocumentBinary(ed.authoredDocument)
      ed.undo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      expect(ed.canUndo).toBe(false)
      ed.redo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(afterFd)
    } finally {
      run.close()
    }
  }, 180_000)

  it('#5135 keeps pre-launch cancellation and mid-batch failure atomic without partial symbols', async () => {
    const doc = blank('Batch symbols cancellation')
    const first = node('rectangle', 0, 0, 20, 20)
    first.name = 'First'
    addNode(doc, doc.pages[0], first)
    const second = node('rectangle', 40, 0, 20, 20)
    second.name = 'Second'
    addNode(doc, doc.pages[0], second)

    const ed = makeEditor(doc)
    ed.select([first.id, second.id])
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)
    const bundle = sketchBundle(useLayerNamesScript, { command: 'create-symbols', handler: 'createSymbols' })

    const abort = new AbortController()
    abort.abort()
    await expect(openPlugin(ed, bundle, { command: 'create-symbols', signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    expect(ed.canUndo).toBe(false)

    const failingScript = `
      const sketch = require('sketch')
      function createSymbols(context) {
        const selections = Array.from(context.selection)
        MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage([selections[0]], 'Committed?', true)
        MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage([], 'Invalid', true)
      }
      module.exports = { createSymbols }
    `
    await expect(openPlugin(ed, sketchBundle(failingScript, { command: 'create-symbols', handler: 'createSymbols' }), { command: 'create-symbols' }))
      .rejects.toMatchObject({ code: 'invalid_value', message: expect.stringContaining('at least one layer') })
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    expect(ed.canUndo).toBe(false)
    expect(ed.canRedo).toBe(false)
  })

  it('#5134 nested author loop fails closed on component/instance layers without duplicate symbols', async () => {
    const doc = blank('Custom folders author loop')
    const work = doc.pages[0]
    work.name = 'Page 1'
    const alpha = node('rectangle', 10, 20, 40, 30)
    alpha.name = 'Alpha'
    addNode(doc, work, alpha)
    const beta = node('ellipse', 80, 20, 50, 50)
    beta.name = 'Beta'
    addNode(doc, work, beta)

    const ed = makeEditor(doc)
    ed.select([alpha.id, beta.id])
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)
    // Mirrors the publisher's createSymbolsCustomFolder traversal: it invokes
    // MSSymbolCreator for every selection inside every selection iteration.
    // Each explicit call must still create one source; the host must not
    // globally deduplicate symbols to mask this author-side N^2 loop (#5134).
    const script = `
      const sketch = require('sketch')
      function createSymbols(context) {
        const selections = Array.from(context.selection)
        selections.map(() => selections.map(selection => {
          MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage([selection], 'Folder/' + selection.name(), true)
        }))
      }
      module.exports = { createSymbols }
    `
    // The first pass replaces original layers with instances; the author's
    // nested traversal then attempts a symbol from those instance layers. The
    // host rejects that fail-closed instead of creating duplicate sources, and
    // the rejected plugin turn leaves the original document unchanged (#5134).
    const failure = await openPlugin(ed, sketchBundle(script, { command: 'create-symbols', handler: 'createSymbols' }), { command: 'create-symbols' }).then(() => null, (error: unknown) => error)
    expect(failure).toMatchObject({ code: 'invalid_operation' })
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    expect(ed.canUndo).toBe(false)
  })
})
