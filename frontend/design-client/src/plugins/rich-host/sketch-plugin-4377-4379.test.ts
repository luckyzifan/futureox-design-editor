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
        expect(run.logs).toEqual([])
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
      styles: { localText: { name: 'Local Text', kind: 'text', value: {} }, localLayer: { name: 'Local Layer', kind: 'paint', value: [] } },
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

it.each([false, true])('#5530 local SharedStyle.getLibrary returns null; external styles still refuse (%s)', async external => {
  const doc = blank('Local shared style library')
  doc.schemaVersion = 4
  doc.designSystem = {
    collections: {}, variables: {}, activeModes: {}, libraries: {},
    styles: {
      localText: { name: 'Local Text', kind: 'text', value: {} },
      [external ? 'foreign/style' : 'localLayer']: { name: 'Layer style', kind: 'paint', value: [] },
    },
  }
  const editor = makeEditor(doc)
  const before = encodeDocumentBinary(editor.authoredDocument)
  const bundle = buildSketchPluginBundle(
    { name: 'Shared style library probe', identifier: 'local.style.library', commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }] },
    new Map([['command.js', `
      function onRun() {
        const sketch = require('sketch')
        const doc = sketch.getSelectedDocument()
        const styles = doc.sharedTextStyles.concat(doc.sharedLayerStyles)
        if (styles.length !== 2 || !styles.every(style => style.getLibrary() === null)) throw new Error('Local Library contract failed')
        sketch.UI.message('local only')
      }
    `]]),
  )
  if (external) {
    await expect(openPlugin(editor, bundle)).rejects.toThrow('external libraries')
  } else {
    const run = await openPlugin(editor, bundle)
    try { expect(run.notifications).toEqual(['local only']) } finally { run.close() }
  }
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

function selectedLayersDocument(count: 1 | 2) {
  const doc = blank('Layers as Tile Pattern 4394')
  const layers = [
    node('rectangle', 10, 20, 30, 40),
    node('ellipse', 60, 20, 25, 35),
  ]
  layers[0].name = 'Tile A'
  layers[1].name = 'Tile B'
  const selected = layers.slice(0, count)
  for (const layer of selected) doc.nodes[layer.id] = layer
  doc.pages[0].children = selected.map(layer => layer.id)
  return { doc, ids: selected.map(layer => layer.id) }
}

function sessionReaderBundle() {
  return buildSketchPluginBundle(
    {
      name: 'Sketch Session Reader',
      identifier: 'qa.sketch.session.reader',
      commands: [{ identifier: 'read', name: 'Read', script: 'read.js', handler: 'onRead' }],
    },
    new Map([['read.js', `
      const Settings = require('sketch/settings')
      function onRead() {
        console.log(JSON.stringify({
          tileLayerIds: Settings.sessionVariable('tileLayerIds') ?? null,
          documentId: Settings.sessionVariable('documentId') ?? null,
        }))
      }
    `]]),
  )
}

describe('Sketch plugin compatibility regression (#4394)', () => {
  it.each([['folder', 1], ['folder', 2], ['zip', 1], ['zip', 2]] as const)(
    '#4394 records selected layers and prompts for the target shape (%s, %i selected)',
    async (packaging, count) => {
      const bundle = await installFixture('sketch/layers-as-tile-pattern/plugin.sketchplugin', packaging)
      const { doc, ids } = selectedLayersDocument(count)
      const editor = makeEditor(doc)
      editor.select(ids)
      const before = encodeDocumentBinary(editor.authoredDocument)
      const version = editor.state.version
      const scope = `qa:4394:fill:${packaging}:${count}`
      const run = await openPlugin(editor, bundle, {
        command: 'fill-shape-with-layers',
        storageScope: scope,
      })
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('')
        expect(run.notifications).toEqual([
          'Layers as Tile Pattern: Now select the shape you want to fill with the layers with.',
        ])
        expect(run.logs).toEqual([])
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        expect(editor.state.version).toBe(version)
        expect(editor.canUndo).toBe(false)
        expect(editor.canRedo).toBe(false)
        expect(editor.state.selection).toEqual(ids)
      } finally {
        run.close()
      }

      const reader = await openPlugin(editor, sessionReaderBundle(), { command: 'read', storageScope: scope })
      try {
        expect(reader.closed).toBe(true)
        expect(JSON.parse(reader.logs[0])).toEqual({
          tileLayerIds: ids,
          documentId: editor.authoredDocument.id,
        })
      } finally {
        reader.close()
      }
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    },
  )

  it.each(['folder', 'zip'] as const)(
    '#4394 keeps empty-selection Fill Shape with Selected Layers prompt unchanged (%s)',
    async packaging => {
      const bundle = await installFixture('sketch/layers-as-tile-pattern/plugin.sketchplugin', packaging)
      const { doc } = selectedLayersDocument(2)
      const editor = makeEditor(doc)
      const before = encodeDocumentBinary(editor.authoredDocument)
      const version = editor.state.version
      const scope = `qa:4394:empty:${packaging}`
      const run = await openPlugin(editor, bundle, {
        command: 'fill-shape-with-layers',
        storageScope: scope,
      })
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('')
        expect(run.notifications).toEqual([
          'Error: Select one or more layers you want to use as a tile pattern.',
        ])
        expect(run.logs).toEqual([])
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        expect(editor.state.version).toBe(version)
        expect(editor.canUndo).toBe(false)
        expect(editor.canRedo).toBe(false)
        expect(editor.state.selection).toEqual([])
      } finally {
        run.close()
      }

      const reader = await openPlugin(editor, sessionReaderBundle(), { command: 'read', storageScope: scope })
      try {
        expect(JSON.parse(reader.logs[0])).toEqual({ tileLayerIds: null, documentId: null })
      } finally {
        reader.close()
      }
    },
  )

  it('#4394 keeps session variables in local plugin/document memory without persistent storage writes', async () => {
    const bundle = buildSketchPluginBundle(
      {
        name: 'Sketch Session Variables',
        identifier: 'qa.sketch.session.vars',
        commands: [
          { identifier: 'write', name: 'Write', script: 'vars.js', handler: 'onWrite' },
          { identifier: 'read', name: 'Read', script: 'vars.js', handler: 'onRead' },
          { identifier: 'clear', name: 'Clear', script: 'vars.js', handler: 'onClear' },
        ],
      },
      new Map([['vars.js', `
        const Settings = require('sketch/settings')
        function onWrite() {
          Settings.setSessionVariable('label', 'tile')
          Settings.setSessionVariable('count', 0)
          Settings.setSessionVariable('enabled', false)
          Settings.setSessionVariable('empty', '')
          Settings.setSessionVariable('nested', { ids: ['a', 'b'], flags: [true, null, 2.5] })
        }
        function onRead() {
          console.log(JSON.stringify({
            label: Settings.sessionVariable('label') ?? null,
            count: Settings.sessionVariable('count') ?? null,
            enabled: Settings.sessionVariable('enabled') ?? null,
            empty: Settings.sessionVariable('empty') ?? null,
            nested: Settings.sessionVariable('nested') ?? null,
            alias: Settings.getSessionVariable('nested') ?? null,
            missing: Settings.sessionVariable('missing') === undefined,
            aliasMissing: Settings.getSessionVariable('missing') === undefined,
            labelNull: Settings.sessionVariable('label') === null,
            nestedMissing: Settings.sessionVariable('nested') === undefined,
          }))
        }
        function onClear() {
          Settings.setSessionVariable('label', null)
          Settings.setSessionVariable('nested', undefined)
        }
      `]]),
    )
    const first = makeEditor(blank('Session variables 1'))
    const second = makeEditor(blank('Session variables 2'))
    const before = encodeDocumentBinary(first.authoredDocument)
    const version = first.state.version
    const writes: string[] = []
    const storage = {
      get: (_key: string) => null,
      set: (key: string, _value: string) => { writes.push(`set:${key}`) },
      remove: (key: string) => { writes.push(`remove:${key}`) },
    }
    const scope = 'qa:4394:session-vars'
    const write = await openPlugin(first, bundle, { command: 'write', storageScope: scope, storage })
    write.close()
    expect(write.closed).toBe(true)
    expect(writes).toEqual([])

    const expected = {
      label: 'tile', count: 0, enabled: false, empty: '',
      nested: { ids: ['a', 'b'], flags: [true, null, 2.5] },
      alias: { ids: ['a', 'b'], flags: [true, null, 2.5] },
      missing: true, aliasMissing: true, labelNull: false, nestedMissing: false,
    }
    const read = await openPlugin(first, bundle, { command: 'read', storageScope: scope, storage })
    expect(JSON.parse(read.logs[0])).toEqual(expected)
    read.close()

    const empty = {
      label: null, count: null, enabled: null, empty: null, nested: null, alias: null,
      missing: true, aliasMissing: true, labelNull: false, nestedMissing: true,
    }
    const otherDocument = await openPlugin(second, bundle, { command: 'read', storageScope: scope, storage })
    expect(JSON.parse(otherDocument.logs[0])).toEqual(empty)
    otherDocument.close()
    const otherPlugin = await openPlugin(first, bundle, { command: 'read', storageScope: 'qa:4394:other-plugin', storage })
    expect(JSON.parse(otherPlugin.logs[0])).toEqual(empty)
    otherPlugin.close()

    const clear = await openPlugin(first, bundle, { command: 'clear', storageScope: scope, storage })
    clear.close()
    const afterClear = await openPlugin(first, bundle, { command: 'read', storageScope: scope, storage })
    expect(JSON.parse(afterClear.logs[0])).toMatchObject({
      label: null, labelNull: true, nested: null, nestedMissing: true, alias: null, count: 0, enabled: false, empty: '',
    })
    afterClear.close()

    expect(writes).toEqual([])
    expect(encodeDocumentBinary(first.authoredDocument)).toEqual(before)
    expect(first.state.version).toBe(version)
    expect(first.canUndo).toBe(false)
    expect(first.canRedo).toBe(false)
  })

  it('#4394 bounds session variable keys, values and counts fail-closed and atomically', async () => {
    const bundle = buildSketchPluginBundle(
      {
        name: 'Sketch Session Variable Limits',
        identifier: 'qa.sketch.session.limits',
        commands: [{ identifier: 'run', name: 'Run', script: 'limits.js', handler: 'onRun' }],
      },
      new Map([['limits.js', `
        const Settings = require('sketch/settings')
        function onRun() {
          Settings.setSessionVariable('keep', 'before')
          const results = []
          function attempt(label, fn) {
            try { fn(); results.push(label + ':ok') }
            catch (error) { results.push(label + ':' + String(error.message).split(':')[0]) }
          }
          attempt('long-key', function () { Settings.setSessionVariable('k'.repeat(201), 1) })
          attempt('proto', function () { Settings.setSessionVariable('__proto__', 1) })
          attempt('large-value', function () { Settings.setSessionVariable('keep', 'x'.repeat(65537)) })
          results.push('keep:' + Settings.sessionVariable('keep'))
          for (let i = 0; i < 63; i++) Settings.setSessionVariable('k' + i, i)
          attempt('key-65', function () { Settings.setSessionVariable('overflow', true) })
          results.push('k62:' + Settings.sessionVariable('k62'))
          console.log(JSON.stringify(results))
        }
      `]]),
    )
    const editor = makeEditor(blank('Session variable limits'))
    const before = encodeDocumentBinary(editor.authoredDocument)
    const version = editor.state.version
    const run = await openPlugin(editor, bundle, { command: 'run', storageScope: 'qa:4394:session-limits' })
    try {
      expect(JSON.parse(run.logs[0])).toEqual([
        'long-key:invalid_value',
        'proto:invalid_value',
        'large-value:plugin_limit',
        'keep:before',
        'key-65:plugin_limit',
        'k62:62',
      ])
    } finally {
      run.close()
    }
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)
  })
})
