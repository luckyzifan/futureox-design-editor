import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank } from '../../model'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { openPlugin } from './runtime'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function editor(name = 'Chroma 4433') {
  const value = new Editor(blank(name))
  editors.push(value)
  return value
}

function walk(directory: string, base: string, out: string[] = []) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) walk(path, base, out)
    else if (statSync(path).isFile()) out.push(relative(base, path).replaceAll('\\', '/'))
  }
  return out.sort()
}

function pluginFiles(relativeDir: string): PluginFile[] {
  const directory = join(fixtureRoot, relativeDir)
  return walk(directory, directory).map(name => {
    const path = join(directory, name)
    return {
      name, webkitRelativePath: name, size: statSync(path).size,
      text: async () => readFileSync(path, 'utf8'),
      arrayBuffer: async () => {
        const bytes = readFileSync(path)
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      },
    }
  })
}

function fixtureZip(relativeDir: string): Uint8Array {
  const directory = join(fixtureRoot, relativeDir)
  return zipSync(Object.fromEntries(walk(directory, directory).map(name => [name, new Uint8Array(readFileSync(join(directory, name)))])))
}

function inlineBundle(name: string, main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name, id: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.plugin`, api: '1.0.0', main: 'code.js',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

async function seedChromaShapes(current: Editor) {
  const run = await openPlugin(current, inlineBundle('Seed Chroma shapes', `
    const solid = figma.createRectangle()
    solid.name = 'A Red'
    solid.resize(80, 40)
    solid.x = 0
    solid.y = 0
    solid.fills = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }]

    const gradient = figma.createEllipse()
    gradient.name = 'B Gradient'
    gradient.resize(80, 40)
    gradient.x = 100
    gradient.y = 0
    gradient.fills = [{
      type: 'GRADIENT_LINEAR',
      gradientStops: [
        { position: 0, color: { r: 0, g: 0, b: 1, a: 1 } },
        { position: 1, color: { r: 0, g: 1, b: 0, a: 1 } },
      ],
      gradientTransform: [[1, 0, 0], [0, 1, 0]],
    }]

    const strokeOnly = figma.createRectangle()
    strokeOnly.name = 'C Stroke'
    strokeOnly.resize(80, 40)
    strokeOnly.x = 200
    strokeOnly.y = 0
    strokeOnly.fills = []
    strokeOnly.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]

    figma.currentPage.selection = [strokeOnly, gradient, solid]
    figma.closePlugin()
  `))
  expect(run.closed).toBe(true)
  run.close()
}

const CHROMA_EMPTY_MESSAGE = 'Please select a Rectanle, Ellipse, or Polygon before running this plugin'

describe('Figma console log safety (#4433)', () => {
  it.each(['directory', 'zip'] as const)('runs the verbatim Chroma fixture from a %s and creates bound fill, gradient, and stroke styles', async packaging => {
    const current = editor()
    await seedChromaShapes(current)
    const before = encodeDocumentBinary(current.authoredDocument)
    const revision = current.state.version
    const other = editor('Untouched document')
    const otherBefore = encodeDocumentBinary(other.authoredDocument)

    const bundle = packaging === 'zip'
      ? pluginBundleFromZip(fixtureZip('community/chroma'))
      : await pluginBundleFromFiles(pluginFiles('community/chroma'))
    const run = await openPlugin(current, bundle)
    try {
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('🎉 3 styles added!')
      expect(run.logs).toEqual(['+Added: A Red', 'skipping gradients', '+Added: B Gradient', '[SceneNode]'])
    } finally { run.close() }

    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(otherBefore)
    expect(other.state.version).toBe(0)
    expect(current.state.version).toBeGreaterThan(revision)
    expect(current.state.selection).toEqual([])

    const readback = await openPlugin(current, inlineBundle('Read Chroma styles', `
      const styles = figma.getLocalPaintStyles()
      const children = figma.currentPage.children
      const solid = children.find(function (node) { return node.name === 'A Red' })
      const gradient = children.find(function (node) { return node.name === 'B Gradient' })
      const strokeOnly = children.find(function (node) { return node.name === 'C Stroke' })
      figma.closePlugin(JSON.stringify({
        names: styles.map(function (style) { return style.name }),
        descriptions: styles.map(function (style) { return style.description }),
        types: styles.map(function (style) { return style.type }),
        paintTypes: styles.map(function (style) { return style.paints.map(function (paint) { return paint.type }) }),
        solidFillStyleId: solid.fillStyleId,
        gradientFillStyleId: gradient.fillStyleId,
        strokeStyleId: strokeOnly.strokeStyleId,
        styleIds: styles.map(function (style) { return style.id }),
      }))
    `))
    const observed = JSON.parse(readback.closeMessage ?? '{}')
    readback.close()

    expect(observed.names).toEqual(['A Red', 'B Gradient', 'C Stroke'])
    expect(observed.descriptions).toEqual(['FF0000', '', ''])
    expect(observed.types).toEqual(['PAINT', 'PAINT', 'PAINT'])
    expect(observed.paintTypes).toEqual([['SOLID'], ['GRADIENT_LINEAR'], ['SOLID']])
    expect(observed.solidFillStyleId).toBe(observed.styleIds[0])
    expect(observed.gradientFillStyleId).toBe(observed.styleIds[1])
    expect(observed.strokeStyleId).toBe(observed.styleIds[2])

    const styles = Object.values(current.state.doc.designSystem?.styles ?? {})
    expect(styles.map(style => style.name)).toEqual(['A Red', 'B Gradient', 'C Stroke'])
    expect(styles.map(style => style.kind)).toEqual(['paint', 'paint', 'paint'])
    const solidNode = Object.values(current.state.doc.nodes).find(node => node.name === 'A Red')
    const gradientNode = Object.values(current.state.doc.nodes).find(node => node.name === 'B Gradient')
    const strokeNode = Object.values(current.state.doc.nodes).find(node => node.name === 'C Stroke')
    expect(solidNode?.styleRefs?.fills).toBe(observed.styleIds[0])
    expect(gradientNode?.styleRefs?.fills).toBe(observed.styleIds[1])
    expect(strokeNode?.styleRefs?.strokes).toBe(observed.styleIds[2])
    expect(strokeNode?.fills).toEqual([])
    expect(strokeNode?.strokes).toHaveLength(1)

    current.undo()
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(before)
  })

  it('closes with the empty-selection notice and leaves both the document and undo history unchanged', async () => {
    const current = editor('Chroma empty selection')
    await seedChromaShapes(current)
    current.select([])
    const before = encodeDocumentBinary(current.authoredDocument)
    const revision = current.state.version
    const authored = current.authoredDocument
    const undo = current.canUndo
    const other = editor('Other cold document')
    const otherBefore = encodeDocumentBinary(other.authoredDocument)

    const bundle = pluginBundleFromZip(fixtureZip('community/chroma'))
    const run = await openPlugin(current, bundle)
    try {
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe(CHROMA_EMPTY_MESSAGE)
      expect(run.logs).toEqual([])
    } finally { run.close() }

    expect(current.authoredDocument).toBe(authored)
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(before)
    expect(current.state.version).toBe(revision)
    expect(current.canUndo).toBe(undo)
    expect(current.state.doc.designSystem?.styles).toBeUndefined()
    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(otherBefore)
  })

  it('formats log, info, debug, warn, and error arguments without throwing and preserves ordinary conversion', async () => {
    const current = editor('Console safety')
    const run = await openPlugin(current, inlineBundle('Console safety', `
      const rect = figma.createRectangle()
      rect.name = 'Logged layer'
      const page = figma.currentPage
      const style = figma.createPaintStyle()
      style.name = 'Logged style'
      const cyclic = { label: 'cycle' }
      cyclic.self = cyclic
      const cyclicArray = []
      cyclicArray.push(cyclicArray)
      const throwing = { toString: function () { throw new Error('toString boom') } }
      const badPrimitive = { [Symbol.toPrimitive]: function () { throw new Error('primitive boom') } }
      const nullProto = Object.create(null)
      const badProxy = new Proxy({}, {
        get: function () { throw new Error('proxy boom') },
        getPrototypeOf: function () { throw new Error('proto boom') },
      })
      const hostileTag = {}
      Object.defineProperty(hostileTag, Symbol.toStringTag, { get: function () { throw new Error('tag boom') } })
      const custom = { toString: function () { return 'custom-text' } }

      console.log(rect)
      console.info(page, style)
      console.debug('mixed', 7, true, null, undefined, { a: 1 }, [1, 2], custom)
      console.warn(Symbol('tag'), Symbol(), 9007199254740993n, cyclic, cyclicArray)
      console.error(throwing, badPrimitive, nullProto, badProxy, hostileTag)
      console.log('bounded', 'x'.repeat(400))
      console.log()
      console.log('y'.repeat(400))
      console.log('huge', 'z'.repeat(1100000))
      const removed = figma.createRectangle()
      removed.remove()
      console.log('removed', removed, figma.root)
      figma.closePlugin('console-safe')
    `))
    try {
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('console-safe')
      expect(run.logs).toHaveLength(10)
      expect(run.logs[0]).toBe('[SceneNode]')
      expect(run.logs[1]).toBe('[PageNode] [Style]')
      expect(run.logs[2]).toBe('mixed 7 true   [object Object] 1,2 custom-text')
      expect(run.logs[3]).toBe('Symbol(tag) Symbol() 9007199254740993 [object Object] ')
      expect(run.logs[4]).toBe('[object Object] [object Object] [object Object] [object Object] [object Object]')
      expect(run.logs[5]).toBe('bounded ' + 'x'.repeat(232))
      expect(run.logs[6]).toBe('')
      expect(run.logs[7]).toBe('y'.repeat(240))
      expect(run.logs[8]).toBe('huge ' + 'z'.repeat(235))
      expect(run.logs[9]).toBe('removed [SceneNode] [object Object]')
      for (const line of run.logs) expect(line.length).toBeLessThanOrEqual(240)
    } finally { run.close() }
  })
})
