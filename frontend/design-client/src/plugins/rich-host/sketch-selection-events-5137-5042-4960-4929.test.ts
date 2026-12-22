import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument = blank('Sketch selection events')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function walk(directory: string, base: string, out: string[] = []) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) walk(path, base, out)
    else if (statSync(path).isFile()) out.push(relative(base, path).replaceAll('\\', '/'))
  }
  return out.sort()
}

function fixtureFolder(relativeDir: string): PluginFile[] {
  const directory = join(fixtureRoot, relativeDir)
  return walk(directory, directory).map(name => {
    const path = join(directory, name)
    const bytes = readFileSync(path)
    return {
      name, webkitRelativePath: name, size: bytes.byteLength,
      text: async () => readFileSync(path, 'utf8'),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    }
  })
}

function fixtureZip(relativeDir: string): Uint8Array {
  const directory = join(fixtureRoot, relativeDir)
  return zipSync(Object.fromEntries(walk(directory, directory).map(name => [name, new Uint8Array(readFileSync(join(directory, name)))])))
}

async function installFixture(relativeDir: string, packaging: 'folder' | 'zip') {
  return packaging === 'folder'
    ? pluginBundleFromFiles(fixtureFolder(relativeDir))
    : pluginBundleFromZip(fixtureZip(relativeDir))
}

describe('Sketch local selection action lifecycle (#5137, #5042, #4960, #4929)', () => {

  it('#5137 runs the official Selection Changed fixture through explicit selection events without source changes', async () => {
    const bundle = await pluginBundleFromFiles(fixtureFolder('sketch/selection-changed/plugin.sketchplugin'))
    const doc = blank('Official Selection Changed')
    const a = node('rectangle', 0, 0, 20, 20)
    const b = node('ellipse', 30, 0, 20, 20)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = makeEditor(doc)
    const notifications: string[] = []
    const before = encodeDocumentBinary(editor.authoredDocument)
    editor.select([a.id])
    const run = await openPlugin(editor, bundle, {
      sketchSelection: {
        documentId: editor.authoredDocument.id,
        generation: editor.sessionGeneration,
        pageId: editor.state.page,
        oldIds: [b.id],
      },
      onNotify: message => notifications.push(message),
    })
    run.close()
    expect(notifications).toEqual(['1 layer selected'])
    expect(editor.state.message).toBe('1 layer selected')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })
  it('#5137 explicitly runs an action-only SelectionChanged.finish listener with readonly object IDs scoped to the current document', async () => {
    const bundle = buildSketchPluginBundle({
      name: 'Selection action probe',
      identifier: 'qa.sketch.selection.action',
      version: '1.0.0',
      commands: [{
        identifier: 'watch', name: 'Watch', script: 'watch.js',
        handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged' } },
      }],
    }, new Map([['watch.js', `
      function onSelectionChanged(context) {
        var layers = function (list) {
          return list.map(function (layer) {
            var descriptor = Object.getOwnPropertyDescriptor(layer, 'objectID')
            return [layer.id, layer.objectID(), descriptor ? descriptor.writable : null]
          })
        }
        figma.ui.postMessage({
          document: context.actionContext.document.documentData().objectID(),
          old: layers(context.actionContext.oldSelection),
          next: layers(context.actionContext.newSelection),
          oldCount: context.actionContext.oldSelection.count(),
          nextCount: context.actionContext.newSelection.count(),
          oldLength: context.actionContext.oldSelection.length,
          nextLength: context.actionContext.newSelection.length,
        })
      }
    `]]))
    expect(bundle.manifest.commands).toEqual([])
    expect(bundle.sketchSelectionActionOnly).toBe(true)
    expect(bundle.sketchSelectionFinished).toEqual([])

    const doc = blank('Selection action current document')
    const a = node('rectangle', 0, 0, 20, 20)
    const b = node('ellipse', 40, 0, 20, 20)
    const c = node('star', 80, 0, 20, 20)
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [a.id, b.id, c.id]
    const editor = makeEditor(doc)
    const other = makeEditor(blank('Other document for selection scope'))
    const foreign = node('rectangle', 5, 5, 5, 5)
    other.change('seed foreign layer', draft => { draft.nodes[foreign.id] = foreign; draft.pages[0].children.push(foreign.id) })

    const before = encodeDocumentBinary(editor.authoredDocument)
    expect(editor.canUndo).toBe(false)
    await expect(openPlugin(editor, bundle)).rejects.toMatchObject({
      code: 'unsupported_api', message: expect.stringContaining('SelectionChanged'),
    })
    await expect(openPlugin(editor, bundle, { command: 'SelectionChanged.finish' })).rejects.toMatchObject({
      code: 'unsupported_api', message: expect.stringContaining('SelectionChanged'),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)

    const steps: Array<{ select: string[]; oldIds: string[]; old: Array<Array<string | boolean>>; next: Array<Array<string | boolean>> }> = [
      { select: [], oldIds: [a.id], old: [[a.id, a.id, false]], next: [] },
      { select: [b.id], oldIds: [], old: [], next: [[b.id, b.id, false]] },
      { select: [b.id, c.id], oldIds: [b.id], old: [[b.id, b.id, false]], next: [[b.id, b.id, false], [c.id, c.id, false]] },
      { select: [a.id, c.id], oldIds: [foreign.id, a.id], old: [[a.id, a.id, false]], next: [[a.id, a.id, false], [c.id, c.id, false]] },
    ]
    for (const step of steps) {
      editor.select(step.select)
      const snapshot = encodeDocumentBinary(editor.authoredDocument)
      const observed: unknown[] = []
      const run = await openPlugin(editor, bundle, {
        sketchSelection: {
          documentId: editor.authoredDocument.id,
          generation: editor.sessionGeneration,
          pageId: editor.state.page,
          oldIds: step.oldIds,
        },
        onPostMessage: message => observed.push(message),
      })
      run.close()
      expect(observed).toEqual([{
        document: editor.authoredDocument.id,
        old: step.old,
        next: step.next,
        oldCount: step.old.length,
        nextCount: step.next.length,
        oldLength: step.old.length,
        nextLength: step.next.length,
      }])
      expect(editor.state.selection).toEqual(step.select)
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(snapshot)
      expect(editor.canUndo).toBe(false)
    }

    await expect(openPlugin(editor, bundle, {
      sketchSelection: {
        documentId: other.authoredDocument.id, generation: editor.sessionGeneration,
        pageId: editor.state.page, oldIds: [],
      },
    })).rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('No local Sketch selection action') })
    await expect(openPlugin(editor, bundle, {
      sketchSelection: {
        documentId: editor.authoredDocument.id, generation: editor.sessionGeneration + 1,
        pageId: editor.state.page, oldIds: [],
      },
    })).rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('No local Sketch selection action') })
    await expect(openPlugin(editor, bundle, {
      sketchSelection: {
        documentId: editor.authoredDocument.id, generation: editor.sessionGeneration,
        pageId: editor.state.page, oldIds: Array.from({ length: 81 }, (_, index) => `old-${index}`),
      },
    })).rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('No local Sketch selection action') })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  })

  it('#5042 records repeated and multi-selection history with objectID(), restores selection and suppresses self-restoration events', async () => {
    const bundle = buildSketchPluginBundle({
      name: 'Reselect probe',
      identifier: 'qa.sketch.reselect.probe',
      version: '2.1.0',
      commands: [
        {
          script: 'selectionChanged.js',
          handlers: { actions: { 'SelectionChanged.finish': 'selectionChanged' } },
        },
        { identifier: 'restorePreviousSelection', name: 'Reselect Previous', script: 'restore.js', handler: 'restorePreviousSelection' },
        { identifier: 'readHistory', name: 'Read History', script: 'read.js', handler: 'readHistory' },
      ],
    }, new Map([
      ['selectionChanged.js', `
        const Settings = require('sketch/settings')
        exports.selectionChanged = function (context) {
          if (!Settings.sessionVariable('hasReselected')) {
            const selections = Settings.sessionVariable('selections') || []
            const previousSelection = context.actionContext.oldSelection
            if (previousSelection.length > 0) {
              const previousSelectionIds = []
              for (let i = 0; i < previousSelection.length; i++) previousSelectionIds.push(previousSelection[i].objectID())
              selections.push(previousSelectionIds)
              if (selections.length > 10) selections.shift()
              Settings.setSessionVariable('selections', selections)
            }
          } else {
            Settings.setSessionVariable('hasReselected', false)
          }
        }
      `],
      ['restore.js', `
        const sketch = require('sketch')
        const Settings = require('sketch/settings')
        exports.restorePreviousSelection = function () {
          const document = sketch.getSelectedDocument()
          const selectedLayers = document.selectedLayers
          const selections = Settings.sessionVariable('selections') || []
          const lastSelection = selections.pop()
          if (lastSelection) {
            selectedLayers.clear()
            for (let i = 0; i < lastSelection.length; i++) {
              const layer = document.getLayerWithID(lastSelection[i])
              layer.selected = true
            }
          }
          Settings.setSessionVariable('selections', selections)
          Settings.setSessionVariable('hasReselected', true)
        }
      `],
      ['read.js', `
        const Settings = require('sketch/settings')
        exports.readHistory = function () {
          figma.closePlugin(JSON.stringify(Settings.sessionVariable('selections') || []))
        }
      `],
    ]))
    expect(bundle.manifest.commands.map(command => command.command)).toEqual(['restorePreviousSelection', 'readHistory'])

    const doc = blank('Reselect history document')
    const a = node('rectangle', 0, 0, 20, 20)
    const b = node('ellipse', 30, 0, 20, 20)
    const c = node('star', 60, 0, 20, 20)
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [a.id, b.id, c.id]
    const editor = makeEditor(doc)
    const scope = 'qa:5042:reselect'
    const initial = encodeDocumentBinary(editor.authoredDocument)
    const emit = async (oldIds: string[]) => {
      const snapshot = encodeDocumentBinary(editor.authoredDocument)
      const run = await openPlugin(editor, bundle, {
        sketchSelection: {
          documentId: editor.authoredDocument.id,
          generation: editor.sessionGeneration,
          pageId: editor.state.page,
          oldIds,
        },
        storageScope: scope,
      })
      run.close()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(snapshot)
      expect(editor.canUndo).toBe(false)
    }
    const history = async () => {
      const run = await openPlugin(editor, bundle, { command: 'readHistory', storageScope: scope })
      const value = JSON.parse(run.closeMessage || '[]') as string[][]
      run.close()
      return value
    }

    editor.select([a.id])
    await emit([])
    editor.select([b.id, c.id])
    await emit([a.id])
    editor.select([b.id])
    await emit([b.id, c.id])
    expect(await history()).toEqual([[a.id], [b.id, c.id]])

    const restore1 = await openPlugin(editor, bundle, { command: 'restorePreviousSelection', storageScope: scope })
    restore1.close()
    expect(editor.state.selection).toEqual([b.id, c.id])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
    expect(editor.canUndo).toBe(false)
    await emit([b.id])
    expect(await history()).toEqual([[a.id]])

    const restore2 = await openPlugin(editor, bundle, { command: 'restorePreviousSelection', storageScope: scope })
    restore2.close()
    expect(editor.state.selection).toEqual([a.id])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
    expect(editor.canUndo).toBe(false)
    await emit([b.id, c.id])
    expect(await history()).toEqual([])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
  })

  it.each(['folder', 'zip'] as const)(
    '#4960 runs the mixed tile plugin selection callback explicitly instead of falling back to its first menu command (%s)',
    async packaging => {
      const bundle = await installFixture('sketch/layers-as-tile-pattern/plugin.sketchplugin', packaging)
      expect(bundle.sketchSelectionActionOnly).toBeUndefined()
      expect(bundle.sketchSelectionFinished).toEqual(['fill-shape-with-layers'])

      const doc = blank('Tile mixed selection document')
      const tile = node('rectangle', 10, 20, 10, 8)
      tile.name = 'Tile layer'
      const target = node('ellipse', 55, 25, 23, 17)
      target.name = 'Target shape'
      target.fills = [paint('#336699')]
      doc.nodes = { [tile.id]: tile, [target.id]: target }
      doc.pages[0].children = [tile.id, target.id]
      const editor = makeEditor(doc)
      editor.select([tile.id])
      const before = encodeDocumentBinary(editor.authoredDocument)
      const scope = `qa:4960:tile:${packaging}`
      const notified: string[] = []
      await expect(openPlugin(editor, bundle, {
        command: 'SelectionChanged.finish',
        storageScope: scope,
        onNotify: message => notified.push(message),
      })).rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('SelectionChanged') })
      expect(notified).toEqual([])
      expect(editor.state.selection).toEqual([tile.id])
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)

      const begin = await openPlugin(editor, bundle, { command: 'fill-shape-with-layers', storageScope: scope })
      try {
        expect(begin.notifications).toEqual([
          'Layers as Tile Pattern: Now select the shape you want to fill with the layers with.',
        ])
      } finally { begin.close() }
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)

      editor.select([target.id])
      const run = await openPlugin(editor, bundle, {
        sketchSelection: {
          documentId: editor.authoredDocument.id,
          generation: editor.sessionGeneration,
          pageId: editor.state.page,
          oldIds: [tile.id],
        },
        storageScope: scope,
      })
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('')
        expect(run.notifications.some(message => message.includes('Created pattern symbol'))).toBe(true)
      } finally { run.close() }

      const after = editor.authoredDocument
      expect(after.nodes[target.id]?.mask).toBe(true)
      expect(after.nodes[target.id]?.name).toBe('Mask')
      const group = Object.values(after.nodes).find(layer =>
        layer.kind === 'frame' && Array.isArray(layer.children) && layer.children[0] === target.id)
      expect(group?.children).toHaveLength(10)
      const tiles = (group?.children ?? []).slice(1).map(id => after.nodes[id])
      expect(tiles).toHaveLength(9)
      expect(tiles.every(layer => layer?.kind === 'frame' && layer.instance?.componentId)).toBe(true)
      expect(editor.canUndo).toBe(true)
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
      editor.redo()
      const redone = decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument
      expect(redone.nodes[target.id]?.mask).toBe(true)
    },
  )

  it('explicitly rejects an unmatched Sketch action instead of falling back to the first command', async () => {
    const bundle = buildSketchPluginBundle({
      name: 'Unmatched action guard', identifier: 'qa.sketch.unmatched',
      commands: [
        { identifier: 'first', name: 'First', script: 'first.js', handler: 'onRun' },
        { identifier: 'second', name: 'Second', script: 'second.js', handler: 'onRun' },
      ],
    }, new Map([
      ['first.js', 'function onRun() { figma.notify("first ran") }'],
      ['second.js', 'function onRun() { figma.notify("second ran") }'],
    ]))
    const editor = makeEditor()
    const before = encodeDocumentBinary(editor.authoredDocument)
    const notified: string[] = []
    await expect(openPlugin(editor, bundle, { command: 'UnknownAction', onNotify: message => notified.push(message) }))
      .rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('UnknownAction') })
    expect(notified).toEqual([])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })

  it('#4929 exposes Page.selectedLayers semantics and reaches the Artboard Multi-Scale prompt', async () => {
    const document = blank('Page selection and artboard plugin')
    const artboard = node('frame', 0, 0, 120, 80)
    artboard.name = 'Base Artboard'
    const secondArtboard = node('frame', 160, 0, 60, 40)
    secondArtboard.name = 'Other Artboard'
    document.pages[0].children = [artboard.id]
    document.pages.push({ ...document.pages[0], id: 'page-two', name: 'Other page', children: [secondArtboard.id] })
    document.nodes = { [artboard.id]: artboard, [secondArtboard.id]: secondArtboard }
    const editor = makeEditor(document)
    editor.select([artboard.id])

    const pageBundle = buildSketchPluginBundle({
      name: 'Page selection probe', identifier: 'qa.sketch.page.selection',
      commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
    }, new Map([['main.js', `
      const sketch = require('sketch')
      function onRun() {
        const doc = sketch.getSelectedDocument()
        const current = doc.selectedPage
        const other = doc.pages.find(page => page.id !== current.id)
        if (current.selectedLayers.layers[0].id !== doc.selectedLayers.layers[0].id ||
            current.selectedLayers.length !== 1 || other.selectedLayers.length !== 0 || !other.selectedLayers.isEmpty) {
          throw new Error('Page selection is not isolated')
        }
        let rejectedMessage = ''
        try { other.selectedLayers.layers = [other.layers[0]] } catch (error) {
          rejectedMessage = String(error.message || error)
        }
        if (!/invalid_selection|current page|on page/.test(rejectedMessage)) {
          throw new Error('Non-current page selection write was not rejected: ' + rejectedMessage)
        }
        current.selectedLayers.clear()
        if (!doc.selectedLayers.isEmpty || current.selectedLayers.length !== 0) {
          throw new Error('Selection.clear did not clear the active page selection')
        }
      }
    `]]))
    const pageRun = await openPlugin(editor, pageBundle, { command: 'run' })
    pageRun.close()
    expect(editor.state.selection).toEqual([])
    expect(editor.authoredDocument.nodes[secondArtboard.id]).toBeDefined()

    editor.select([artboard.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const prompts: Array<{ message: string; type?: string }> = []
    const artboardBundle = buildSketchPluginBundle({
      name: 'Artboard Multi-Scale', identifier: 'net.weibeld.sketch.plugin.artboard-multi-scale',
      commands: [{ name: 'Artboard Multi-Scale', identifier: 'main', script: 'script.js', handler: 'main' }],
    }, new Map([['script.js', `
      const sketch = require("sketch")
      function main(context) {
        const selection = sketch.getSelectedDocument().selectedPage.selectedLayers
        if (selection.length != 1 || selection.layers[0].type !== sketch.Types.Artboard) {
          sketch.UI.alert("Invalid selection", "Please select an Artboard for starting.")
          throw new Error("Invalid selection")
        }
        sketch.UI.getInputFromUser("Target dimensions", {
          description: "Please enter a space-separated list of target dimensions.",
        }, function (err, value) { if (!err) throw new Error("Prompt should have been cancelled") })
      }
    `]]))
    const artboardRun = await openPlugin(editor, artboardBundle, {
      command: 'main',
      onPromptInput: async request => {
        prompts.push({ message: request.message, ...(request.type ? { type: request.type } : {}) })
        return { cancelled: true }
      },
    })
    artboardRun.close()
    expect(prompts).toEqual([{ message: 'Target dimensions', type: 'string' }])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })
})
