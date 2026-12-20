import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument = blank('Sketch plugin 4377/4379')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function roundtrip(doc: DesignDocument): DesignDocument {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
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

function tilePatternDocument() {
  const doc = blank('Layers as Tile Pattern 4377')
  const master = node('frame', 200, 10, 10, 8)
  master.name = 'Patterns/Sample'
  master.component = { variants: {}, properties: {} }
  const symbolChild = node('rectangle', 0, 0, 10, 8)
  symbolChild.name = 'Rect'
  master.children = [symbolChild.id]
  const ellipse = node('ellipse', 40, 30, 23, 17)
  ellipse.name = 'Oval'
  doc.nodes[master.id] = master
  doc.nodes[symbolChild.id] = symbolChild
  doc.nodes[ellipse.id] = ellipse
  doc.pages[0].children = [master.id, ellipse.id]
  return { doc, master, ellipse }
}

describe('Sketch plugin compatibility regressions (#4377, #4379)', () => {
  it.each(['folder', 'zip'] as const)(
    '#4377 runs official Layers as Tile Pattern v1.0.3 Fill Selected Shapes with Symbol (%s)',
    async packaging => {
      const bundle = await installFixture('sketch/layers-as-tile-pattern/plugin.sketchplugin', packaging)
      expect(bundle.manifest.id).toBe('com.sketch.layers-as-tile-pattern')
      expect(bundle.manifest.commands.map(command => command.command)).toEqual(['fill-shape-with-layers', 'fill-shapes-with-symbol'])

      const { doc, master, ellipse } = tilePatternDocument()
      const editor = makeEditor(doc)
      editor.select([ellipse.id])
      const before = encodeDocumentBinary(editor.authoredDocument)
      const prompts: Array<{ message: string; type?: string; possibleValues?: string[] }> = []

      const run = await openPlugin(editor, bundle, {
        command: 'fill-shapes-with-symbol',
        onPromptInput: async request => {
          prompts.push(request)
          return { cancelled: false, value: 'Patterns/Sample' }
        },
      })
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('')
        expect(prompts).toEqual([{
          message: 'Select the symbol you want to use as a tile pattern',
          type: 'selection',
          possibleValues: ['Patterns/Sample'],
        }])

        const after = roundtrip(editor.authoredDocument)
        const mask = after.nodes[ellipse.id]!
        expect(mask.kind).toBe('ellipse')
        expect(mask.name).toBe('Mask')
        expect(mask.mask).toBe(true)
        expect(mask.maskType).toBe('shape')
        expect(mask.fills.every(fill => fill.visible === false)).toBe(true)
        expect(mask.transform).toEqual([1, 0, 0, 1, 0, 0])
        expect(mask.width).toBe(23)
        expect(mask.height).toBe(17)

        expect(after.pages[0].children).toHaveLength(2)
        expect(after.pages[0].children).toContain(master.id)
        expect(after.pages[0].children).not.toContain(ellipse.id)
        const workLayers = after.pages[0].children.map(id => after.nodes[id]!)
        const group = workLayers.find(layer => layer.kind === 'frame' && layer.children.includes(ellipse.id))!
        expect(group).toBeDefined()
        expect(after.pages[0].children).toEqual([master.id, group.id])
        expect(group.name).toBe('Oval')
        expect(group.width).toBe(30)
        expect(group.height).toBe(24)
        expect(group.transform).toEqual([1, 0, 0, 1, 40, 30])
        expect(group.children).toHaveLength(10)
        expect(group.children[0]).toBe(ellipse.id)

        const tiles = group.children.slice(1).map(id => after.nodes[id]!)
        expect(tiles).toHaveLength(9)
        expect(tiles.every(tile => tile.name === 'Tile')).toBe(true)
        expect(tiles.every(tile => tile.kind === 'frame' && tile.instance?.componentId === master.id)).toBe(true)
        expect(tiles.every(tile => tile.width === 10 && tile.height === 8)).toBe(true)
        expect(tiles.map(tile => [tile.transform[4], tile.transform[5]]).sort((a, b) => a[1] - b[1] || a[0] - b[0])).toEqual([
          [0, 0], [10, 0], [20, 0],
          [0, 8], [10, 8], [20, 8],
          [0, 16], [10, 16], [20, 16],
        ])

        editor.undo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        expect(editor.canUndo).toBe(false)
        editor.redo()
        const redone = editor.authoredDocument
        expect(redone.nodes[ellipse.id].name).toBe('Mask')
        expect(redone.nodes[group.id].children).toHaveLength(10)
      } finally {
        run.close()
      }
    },
  )

  it.each(['folder', 'zip'] as const)(
    '#4377 keeps no-selection, non-shape selection and cancelled picker runs unchanged (%s)',
    async packaging => {
      const bundle = await installFixture('sketch/layers-as-tile-pattern/plugin.sketchplugin', packaging)

      for (const scenario of ['no-selection', 'non-shape', 'cancelled'] as const) {
        const { doc, master, ellipse } = tilePatternDocument()
        const editor = makeEditor(doc)
        const before = encodeDocumentBinary(editor.authoredDocument)
        const version = editor.state.version
        let prompts = 0
        if (scenario === 'non-shape') editor.select([master.id])
        if (scenario === 'cancelled') editor.select([ellipse.id])
        const run = await openPlugin(editor, bundle, {
          command: 'fill-shapes-with-symbol',
          onPromptInput: async () => {
            prompts += 1
            return { cancelled: true }
          },
        })
        try {
          expect(run.closed).toBe(true)
          expect(run.closeMessage).toBe('')
          if (scenario === 'cancelled') {
            expect(prompts).toBe(1)
            expect(run.notifications).toEqual([])
          } else {
            expect(prompts).toBe(0)
            expect(run.notifications).toEqual(['Error: Select one or more shapes you want to fill with a symbol.'])
          }
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
          expect(editor.state.version).toBe(version)
          expect(editor.canUndo).toBe(false)
          expect(editor.canRedo).toBe(false)
        } finally {
          run.close()
        }
      }
    },
  )

  it('#4377 rolls back partial edits and reports a thrown picker callback failure atomically', async () => {
    const doc = blank('Picker callback failure 4377')
    const shape = node('rectangle', 10, 20, 30, 40)
    shape.name = 'Original'
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const editor = makeEditor(doc)
    editor.select([shape.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const version = editor.state.version
    const bundle = buildSketchPluginBundle(
      { name: 'Picker callback failure', identifier: 'qa.sketch.picker.failure', commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }] },
      new Map([['command.js', `
        const sketch = require('sketch')
        const UI = require('sketch/ui')
        function onRun() {
          const doc = sketch.getSelectedDocument()
          const layer = doc.selectedPage.layers[0]
          UI.getInputFromUser('Pick a value', { type: UI.INPUT_TYPE.selection, possibleValues: ['A'] }, function (error) {
            if (error) return
            new sketch.Group({ name: 'Temporary', parent: layer.parent })
            layer.name = 'Changed'
            throw new Error('picker callback failed')
          })
        }
      `]]),
    )
    await expect(openPlugin(editor, bundle, {
      onPromptInput: async () => ({ cancelled: false, value: 'A' }),
    })).rejects.toMatchObject({ code: 'plugin_error', message: expect.stringContaining('picker callback failed') })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)
    expect(editor.canRedo).toBe(false)
  })

  it.each(['folder', 'zip'] as const)(
    '#4379 runs official Library Replacer v1.0.3 on an empty local document without edits (%s)',
    async packaging => {
      const bundle = await installFixture('sketch/library-replacer/plugin.sketchplugin', packaging)
      expect(bundle.manifest.id).toBe('com.sketchapp.library-replacer')
      const editor = makeEditor(blank('Library Replacer 4379'))
      const before = encodeDocumentBinary(editor.authoredDocument)
      const version = editor.state.version
      let prompts = 0
      const run = await openPlugin(editor, bundle, {
        onPromptInput: async () => {
          prompts += 1
          return { cancelled: true }
        },
      })
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('')
        expect(run.notifications).toEqual(['Library Replacer: No instances of shared Symbols and Styles to replace.'])
        expect(run.logs).toEqual(['[Sketch Alert] Library Replacer: No instances of shared Symbols and Styles to replace.'])
        expect(prompts).toBe(0)
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        expect(editor.state.version).toBe(version)
        expect(editor.canUndo).toBe(false)
        expect(editor.canRedo).toBe(false)
      } finally {
        run.close()
      }
    },
  )

  it('#4379 keeps a local-symbol document unchanged with shared style arrays present', async () => {
    const { doc } = tilePatternDocument()
    doc.schemaVersion = 4
    doc.designSystem = {
      collections: {}, variables: {}, activeModes: {}, libraries: {},
      styles: { localText: { name: 'Local Text', kind: 'text', value: {} } },
    }
    const editor = makeEditor(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    const version = editor.state.version
    for (const packaging of ['folder', 'zip'] as const) {
      const bundle = await installFixture('sketch/library-replacer/plugin.sketchplugin', packaging)
      const run = await openPlugin(editor, bundle)
      try {
        expect(run.closed).toBe(true)
        expect(run.notifications).toEqual(['Library Replacer: No instances of shared Symbols and Styles to replace.'])
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        expect(editor.state.version).toBe(version)
        expect(editor.canUndo).toBe(false)
      } finally {
        run.close()
      }
    }
  })
})
