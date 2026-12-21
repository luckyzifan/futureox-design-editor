import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { setSketchNodeBinding } from '../../sketch-node-bindings'
import { blank, node, paint, validateDocument, type DesignDocument, type Paint } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument = blank('Sketch plugin 4470')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function roundtrip(doc: DesignDocument): DesignDocument {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
}

function sketchMetadata(doc: DesignDocument, id: string) {
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, string>; styleRefs?: Record<string, string> }> | undefined
  return metadata?.[id]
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

const SOLID_ID = '11111111-1111-4111-8111-111111111111'
const GRADIENT_ID = '22222222-2222-4222-8222-222222222222'

type FillVariant = 'solid' | 'gradient'

function originalFill(variant: FillVariant): Paint {
  if (variant === 'solid') {
    const fill = paint('#336699')
    fill.id = SOLID_ID
    fill.opacity = 0.7
    fill.color = '#336699'
    // Solid paints may carry authored stop metadata; hiding the fill must not rewrite it.
    fill.stops = [
      { offset: 0, color: '#336699' },
      { offset: 0.35, color: '#81a6c9' },
      { offset: 1, color: '#102030' },
    ]
    return fill
  }
  const fill = paint('#010203', 'linear')
  fill.id = GRADIENT_ID
  fill.opacity = 0.8
  fill.color = '#010203'
  fill.angle = 37
  fill.transform = [0.6, 0.2, -0.15, 0.8, 0.12, 0.08]
  fill.stops = [
    { offset: 0, color: '#ff0000' },
    { offset: 0.42, color: '#00ff00' },
    { offset: 1, color: '#0000ff' },
  ]
  return fill
}

function tilePatternDocument(fills: Paint[]) {
  const doc = blank('Layers as Tile Pattern 4470')
  doc.schemaVersion = 5
  const master = node('frame', 200, 10, 10, 8)
  master.name = 'Patterns/Sample'
  master.component = { variants: {}, properties: {} }
  const symbolChild = node('rectangle', 0, 0, 10, 8)
  symbolChild.name = 'Rect'
  master.children = [symbolChild.id]
  const ellipse = node('ellipse', 40, 30, 23, 17)
  ellipse.name = 'Oval'
  ellipse.fills = fills
  ellipse.opacity = 0.9
  doc.nodes[master.id] = master
  doc.nodes[symbolChild.id] = symbolChild
  doc.nodes[ellipse.id] = ellipse
  doc.pages[0].children = [master.id, ellipse.id]
  setSketchNodeBinding(doc, ellipse, 'sketchSourceGradients', JSON.stringify({
    '0': { gradient: { from: '{0.5, 0}', to: '{0.5, 1}' }, paint: fills[0] },
  }))
  setSketchNodeBinding(doc, ellipse, 'sketchExtendedFill.keep', 'sentinel')
  return { doc, master, ellipse }
}

function toggleBundle(script: string) {
  return buildSketchPluginBundle(
    {
      name: 'Sketch Fill Toggle',
      identifier: 'qa.sketch.fill.toggle',
      commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }],
    },
    new Map([['command.js', script]]),
  )
}

describe('Sketch plugin compatibility regression (#4470)', () => {
  it.each([
    ['solid', 'folder'],
    ['solid', 'zip'],
    ['gradient', 'folder'],
    ['gradient', 'zip'],
  ] as const)(
    '#4470 toggling mask fill enabled in official Layers as Tile Pattern v1.0.3 preserves the existing fill (%s, %s)',
    async (variant, packaging) => {
      const bundle = await installFixture('sketch/layers-as-tile-pattern/plugin.sketchplugin', packaging)
      const original = originalFill(variant)
      const { doc, master, ellipse } = tilePatternDocument([original])
      const metadata = structuredClone(sketchMetadata(doc, ellipse.id))
      const editor = makeEditor(doc)
      editor.select([ellipse.id])

      const run = await openPlugin(editor, bundle, {
        command: 'fill-shapes-with-symbol',
        onPromptInput: async () => ({ cancelled: false, value: 'Patterns/Sample' }),
      })
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('')

        const after = roundtrip(editor.authoredDocument)
        const mask = after.nodes[ellipse.id]!
        expect(mask.name).toBe('Mask')
        expect(mask.mask).toBe(true)
        expect(mask.opacity).toBe(0.9)
        expect(mask.transform).toEqual([1, 0, 0, 1, 0, 0])
        expect(mask.fills).toEqual([{ ...original, visible: false }])
        expect(mask.fills[0].id).toBe(original.id)
        expect(sketchMetadata(after, ellipse.id)).toEqual(metadata)

        expect(after.pages[0].children).toHaveLength(2)
        expect(after.pages[0].children).toContain(master.id)
        const group = after.nodes[after.pages[0].children.find(id => id !== master.id)!]!
        expect(group.children).toHaveLength(10)
        expect(group.children[0]).toBe(ellipse.id)
        const tiles = group.children.slice(1).map(id => after.nodes[id]!)
        expect(tiles).toHaveLength(9)
        expect(tiles.every(tile => tile.kind === 'frame' && tile.instance?.componentId === master.id)).toBe(true)

        // Cold FD encode/decode keeps the original fill identity, stops, transform and bindings byte-for-byte.
        const cold = roundtrip(editor.authoredDocument)
        expect(cold.nodes[ellipse.id]!.fills).toEqual(mask.fills)
        expect(sketchMetadata(cold, ellipse.id)).toEqual(metadata)
        expect(encodeDocumentBinary(cold)).toEqual(encodeDocumentBinary(editor.authoredDocument))

        if (variant === 'solid') {
          expect(cold.nodes[ellipse.id]!.fills[0].stops).toEqual(original.stops)
        } else {
          expect(cold.nodes[ellipse.id]!.fills[0]).toMatchObject({
            id: GRADIENT_ID,
            kind: 'linear',
            color: '#010203',
            opacity: 0.8,
            angle: 37,
            transform: [0.6, 0.2, -0.15, 0.8, 0.12, 0.08],
            stops: original.stops,
          })
        }

        expect(editor.canUndo).toBe(true)
        editor.undo()
        expect(roundtrip(editor.authoredDocument).nodes[ellipse.id]!.fills).toEqual([original])
        editor.redo()
        expect(editor.authoredDocument.nodes[ellipse.id]!.fills).toEqual([{ ...original, visible: false }])
      } finally {
        run.close()
      }
    },
  )

  it('#4470 repeated enabled toggles update only visibility, stay undoable, and leave another document unchanged', async () => {
    const solid = originalFill('solid')
    const gradient = originalFill('gradient')
    const { doc, ellipse } = tilePatternDocument([solid, gradient])
    const metadata = structuredClone(sketchMetadata(doc, ellipse.id))
    const editor = makeEditor(doc)
    editor.select([ellipse.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const other = makeEditor(blank('Other document'))
    const otherShape = node('rectangle', 0, 0, 12, 12)
    otherShape.fills = [{ ...originalFill('gradient'), id: '33333333-3333-4333-8333-333333333333' }]
    other.change('seed other document', draft => {
      draft.nodes[otherShape.id] = otherShape
      draft.pages[0].children.push(otherShape.id)
    })
    const otherBefore = encodeDocumentBinary(other.authoredDocument)

    const bundle = toggleBundle(`
      const sketch = require('sketch')
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedPage.layers.find(item => item.name === 'Oval')
        const readings = []
        for (const enabled of [false, true, false, false, true, false]) {
          layer.style.fills.forEach(fill => { fill.enabled = enabled })
          readings.push(layer.style.fills.map(fill => fill.enabled))
        }
        console.log(JSON.stringify(readings))
      }
    `)
    const run = await openPlugin(editor, bundle)
    try {
      expect(run.closed).toBe(true)
      expect(JSON.parse(run.logs[0])).toEqual([
        [false, false], [true, true], [false, false], [false, false], [true, true], [false, false],
      ])
    } finally {
      run.close()
    }

    const expected = [solid, gradient].map(fill => ({ ...fill, visible: false }))
    const after = roundtrip(editor.authoredDocument)
    expect(after.nodes[ellipse.id]!.fills).toEqual(expected)
    expect(sketchMetadata(after, ellipse.id)).toEqual(metadata)
    expect(after.nodes[ellipse.id]!.opacity).toBe(0.9)
    expect(encodeDocumentBinary(after)).toEqual(encodeDocumentBinary(editor.authoredDocument))
    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(otherBefore)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo()
    expect(editor.authoredDocument.nodes[ellipse.id]!.fills).toEqual(expected)
  })

  it('#4470 toggling a gradient fill hidden and visible preserves its data against the same document outside the plugin', async () => {
    const gradient = originalFill('gradient')
    const { doc, ellipse } = tilePatternDocument([gradient])
    const editor = makeEditor(doc)
    editor.select([ellipse.id])
    const bundle = toggleBundle(`
      const sketch = require('sketch')
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedPage.layers.find(item => item.name === 'Oval')
        layer.style.fills[0].enabled = false
      }
    `)
    const hide = await openPlugin(editor, bundle)
    hide.close()
    expect(editor.authoredDocument.nodes[ellipse.id]!.fills).toEqual([{ ...gradient, visible: false }])

    const showBundle = toggleBundle(`
      const sketch = require('sketch')
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedPage.layers.find(item => item.name === 'Oval')
        layer.style.fills[0].enabled = true
      }
    `)
    const show = await openPlugin(editor, showBundle)
    show.close()
    expect(roundtrip(editor.authoredDocument).nodes[ellipse.id]!.fills).toEqual([gradient])
  })

  it('#4470 rejects a stale fill index atomically without changing the document', async () => {
    const solid = originalFill('solid')
    const { doc, ellipse } = tilePatternDocument([solid])
    const editor = makeEditor(doc)
    editor.select([ellipse.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const version = editor.state.version
    const bundle = toggleBundle(`
      const sketch = require('sketch')
      function onRun() {
        const layer = sketch.getSelectedDocument().selectedPage.layers.find(item => item.name === 'Oval')
        const entries = layer.style.fills
        layer.style.fills = []
        entries[0].enabled = false
      }
    `)
    await expect(openPlugin(editor, bundle)).rejects.toMatchObject({ code: 'invalid_value' })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)
    expect(editor.canRedo).toBe(false)
  })
})
