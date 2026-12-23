import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { apply, worldMatrix } from '../../geometry'
import { blank, effect, node, paint, stroke, validateDocument, type DesignDocument } from '../../model'
import { readSketchNodeBinding, setSketchNodeBinding } from '../../sketch-node-bindings'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginBundle, type PluginFile } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/isometry/Isometry.sketchplugin/', import.meta.url))
const TAN_30 = Math.tan(Math.PI / 6)
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg=='
const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function walk(directory: string, base: string, out: string[] = []) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) walk(path, base, out)
    else if (statSync(path).isFile()) out.push(relative(base, path).replaceAll('\\', '/'))
  }
  return out.sort()
}
function pluginFiles(directory: string): PluginFile[] {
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
function fixtureZip(directory: string): Uint8Array {
  return zipSync(Object.fromEntries(walk(directory, directory).map(name => [
    `Isometry.sketchplugin/${name}`,
    new Uint8Array(readFileSync(join(directory, name))),
  ])))
}
async function isometryBundle(packaging: 'folder' | 'zip' = 'folder'): Promise<PluginBundle> {
  return packaging === 'folder'
    ? pluginBundleFromFiles(pluginFiles(fixtureRoot))
    : pluginBundleFromZip(fixtureZip(fixtureRoot))
}
function makeEditor(doc?: DesignDocument) {
  const editor = new Editor(doc ?? blank('Isometry'))
  editors.push(editor)
  return editor
}
function rectDoc(x = 0, y = 0, width = 100, height = 50) {
  const doc = blank('Isometry rect')
  const rect = node('rectangle', x, y, width, height)
  rect.name = 'Rect'
  rect.fills = [paint('#ff0000')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}
function roundtrip(doc: DesignDocument): DesignDocument {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
}
function renderRgba(doc: DesignDocument) {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const layer of Object.values(doc.nodes)) {
    if (layer.kind === 'group' || layer.kind === 'frame' || layer.kind === 'section') continue
    const matrix = worldMatrix(doc, layer.id)
    for (const corner of [{ x: 0, y: 0 }, { x: layer.width, y: 0 }, { x: layer.width, y: layer.height }, { x: 0, y: layer.height }]) {
      const point = apply(matrix, corner)
      box.minX = Math.min(box.minX, point.x)
      box.minY = Math.min(box.minY, point.y)
      box.maxX = Math.max(box.maxX, point.x)
      box.maxY = Math.max(box.maxY, point.y)
    }
  }
  const padding = 20
  const width = Math.min(1024, Math.max(32, Math.ceil(box.maxX - box.minX + padding * 2)))
  const height = Math.min(1024, Math.max(32, Math.ceil(box.maxY - box.minY + padding * 2)))
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return new Uint8Array(engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id, width, height,
      view: { x: padding - box.minX, y: padding - box.minY, zoom: 1 },
      transparent: true, grid: false, rasterProfile: 'figma',
    })))
  } finally { engine.free() }
}
function nonTransparent(bytes: Uint8Array) {
  let count = 0
  for (let index = 3; index < bytes.length; index += 4) if (bytes[index] !== 0) count += 1
  return count
}

const FACES = {
  top: { rotation: 45, scaleX: 1, scaleY: TAN_30, finalRotation: 0 },
  left: { rotation: -45, scaleX: TAN_30, scaleY: 1, finalRotation: 30 },
  front: { rotation: 45, scaleX: TAN_30, scaleY: 1, finalRotation: -30 },
} as const

// Sketch rotation convention: x' = x cos + y sin, y' = -x sin + y cos.
function rotatePoint(point: { x: number; y: number }, degrees: number) {
  const radians = degrees * Math.PI / 180
  const cos = Math.cos(radians), sin = Math.sin(radians)
  return { x: cos * point.x + sin * point.y, y: -sin * point.x + cos * point.y }
}
function expectedProjection(face: keyof typeof FACES, width: number, height: number) {
  const spec = FACES[face]
  return [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => {
    let point = { x, y }
    if (spec.finalRotation !== 0) point = rotatePoint(point, spec.rotation)
    else point = rotatePoint(point, spec.rotation)
    point = { x: point.x * spec.scaleX, y: point.y * spec.scaleY }
    if (spec.finalRotation !== 0) point = rotatePoint(point, spec.finalRotation)
    return point
  })
}
function normalizePoints(points: Array<{ x: number; y: number }>) {
  const minX = Math.min(...points.map(point => point.x))
  const minY = Math.min(...points.map(point => point.y))
  return points.map(point => ({
    x: Math.round((point.x - minX) * 1e5) / 1e5,
    y: Math.round((point.y - minY) * 1e5) / 1e5,
  })).sort((a, b) => a.x - b.x || a.y - b.y)
}
function expectClosePoints(actual: Array<{ x: number; y: number }>, expected: Array<{ x: number; y: number }>, tolerance = 1e-4) {
  const a = normalizePoints(actual)
  const b = normalizePoints(expected)
  expect(a).toHaveLength(b.length)
  for (let index = 0; index < a.length; index++) {
    expect(a[index].x).toBeCloseTo(b[index].x, 4)
    expect(a[index].y).toBeCloseTo(b[index].y, 4)
    expect(Math.abs(a[index].x - b[index].x)).toBeLessThanOrEqual(tolerance)
    expect(Math.abs(a[index].y - b[index].y)).toBeLessThanOrEqual(tolerance)
  }
}
function worldNetworkPoints(doc: DesignDocument, id: string) {
  const target = doc.nodes[id]
  if (!target?.network) throw new Error('Projected layer has no vector network')
  const matrix = worldMatrix(doc, id)
  return target.network.vertices.map(vertex => apply(matrix, vertex))
}

const bundle = await isometryBundle('folder')

describe('Sketch Isometry 2.0.0 compatibility (#5607)', () => {
  it('loads the verbatim built Isometry 2.0.0 entry from the pinned archive', () => {
    const bytes = readFileSync(join(fixtureRoot, 'Contents/Sketch/__plugin.js'))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('44b3e7bb63663e49cd7e635de833579752921df8d800d593204dc2e183cc5072')
    const manifest = readFileSync(join(fixtureRoot, 'Contents/Sketch/manifest.json'))
    expect(createHash('sha256').update(manifest).digest('hex')).toBe('66828f5ac8b0965b02158ec35e9755e13160bab3f782c798ad4becec34578a1a')
  })

  it('runs the unmodified built plugin bytes for Top, Left and Front projections', async () => {
    for (const face of ['top', 'left', 'front'] as const) {
      const { doc, rect } = rectDoc(10, 20, 100, 50)
      const editor = makeEditor(doc)
      editor.select([rect.id])
      const before = encodeDocumentBinary(editor.authoredDocument)
      const run = await openPlugin(editor, bundle, { command: `create-${face}` })
      try {
        expect(run.closed).toBe(true)
        expect(run.notifications).toEqual([])
      } finally { run.close() }

      const after = editor.authoredDocument
      const projected = after.nodes[rect.id]
      expect(projected).toMatchObject({ kind: 'vector', name: 'Rect' })
      expect(projected.transform.slice(0, 4)).toEqual([1, 0, 0, 1])
      expect(projected.fills).toHaveLength(1)
      expect(projected.fills[0].color).toBe('#ff0000')
      expectClosePoints(worldNetworkPoints(after, rect.id), expectedProjection(face, 100, 50))
      expect(editor.state.selection).toEqual([rect.id])

      const reopened = roundtrip(after)
      expect(reopened.nodes[rect.id]).toEqual(after.nodes[rect.id])
      const pixels = renderRgba(after)
      expect(nonTransparent(pixels)).toBeGreaterThan(1000)
      expect(Buffer.compare(Buffer.from(renderRgba(reopened)), Buffer.from(pixels))).toBe(0)

      expect(after.nodes[rect.id].transform.slice(0, 4)).toEqual([1, 0, 0, 1])
      expect(encodeDocumentBinary(after)).not.toEqual(before)
      expect(editor.undo()?.status).toBe('committed')
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
      expect(editor.redo()?.status).toBe('committed')
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(encodeDocumentBinary(after))
    }
  })

  it('keeps an empty selection an untouched notice without undo', async () => {
    const editor = makeEditor(blank('Isometry empty'))
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, bundle, { command: 'create-top' })
    try {
      expect(run.closed).toBe(true)
      expect(run.notifications).toEqual(['Please select a layer.'])
    } finally { run.close() }
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })

  it('also loads the unmodified built bundle from a ZIP archive', async () => {
    const zipped = await isometryBundle('zip')
    const { doc, rect } = rectDoc()
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const run = await openPlugin(editor, zipped, { command: 'create-front' })
    try {
      expect(run.closed).toBe(true)
      expect(run.notifications).toEqual([])
    } finally { run.close() }
    const after = editor.authoredDocument
    expect(after.nodes[rect.id].kind).toBe('vector')
    expectClosePoints(worldNetworkPoints(after, rect.id), expectedProjection('front', 100, 50))
  })

  it('preserves gradient, border and shadow styles and round-trips through FD', async () => {
    const doc = blank('Isometry styled')
    const rect = node('rectangle', 20, 30, 100, 50)
    rect.name = 'Styled'
    rect.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    rect.strokes = [{ ...stroke('#00ff00'), width: 3 }]
    rect.effects = [{ ...effect('shadow'), x: 4, y: 4, radius: 6, spread: 1 }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const run = await openPlugin(editor, bundle, { command: 'create-left' })
    try {
      expect(run.closed).toBe(true)
      expect(run.notifications).toEqual([])
    } finally { run.close() }
    const after = roundtrip(editor.authoredDocument)
    const projected = after.nodes[rect.id]
    expect(projected.kind).toBe('vector')
    expect(projected.fills).toHaveLength(1)
    expect(projected.fills[0].kind).toBe('linear')
    expect(projected.fills[0].stops.map(stop => stop.color)).toEqual(['#ff0000', '#0000ff'])
    expect(projected.strokes).toHaveLength(1)
    expect(projected.strokes[0].width).toBe(3)
    expect(projected.strokes[0].paint.color).toBe('#00ff00')
    expect(projected.effects).toHaveLength(1)
    expect(projected.effects[0]).toMatchObject({ kind: 'shadow', x: 4, y: 4, radius: 6, spread: 1 })
  })

  it('projects a nested group with an ellipse and a text layer into baked paths', async () => {
    const doc = blank('Isometry composite')
    const inner = node('group', 0, 0, 100, 50)
    const rect = node('rectangle', 0, 0, 100, 50)
    const oval = node('ellipse', 10, 10, 30, 30)
    const text = node('text', 0, 80, 80, 30)
    text.text = 'Iso'
    rect.name = 'Rect'
    oval.name = 'Oval'
    text.name = 'Label'
    inner.children = [rect.id, oval.id]
    const outer = node('group', 0, 0, 100, 110)
    outer.name = 'Outer'
    outer.children = [inner.id, text.id]
    for (const layer of [outer, inner, rect, oval, text]) doc.nodes[layer.id] = layer
    doc.pages[0].children = [outer.id]
    const editor = makeEditor(doc)
    editor.select([outer.id])
    const run = await openPlugin(editor, bundle, { command: 'create-left' })
    try {
      expect(run.closed).toBe(true)
      expect(run.notifications).toEqual([])
    } finally { run.close() }
    const after = roundtrip(editor.authoredDocument)
    expect(Object.values(after.nodes).some(layer => layer.kind === 'text')).toBe(false)
    const vectors = Object.values(after.nodes).filter(layer => layer.kind === 'vector')
    expect(vectors.length).toBeGreaterThanOrEqual(3)
    for (const layer of Object.values(after.nodes)) {
      expect(Math.abs(layer.transform[1])).toBeLessThan(1e-6)
      expect(Math.abs(layer.transform[2])).toBeLessThan(1e-6)
    }
    expect(nonTransparent(renderRgba(after))).toBeGreaterThan(500)
  })

  it('converts text layers to vector outlines and projects them', async () => {
    const doc = blank('Isometry text')
    const text = node('text', 10, 20, 80, 30)
    text.name = 'Label'
    text.text = 'Iso'
    text.fills = [paint('#123456')]
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const editor = makeEditor(doc)
    editor.select([text.id])
    const run = await openPlugin(editor, bundle, { command: 'create-left' })
    try {
      expect(run.closed).toBe(true)
      expect(run.notifications).toEqual([])
    } finally { run.close() }
    const after = roundtrip(editor.authoredDocument)
    expect(Object.values(after.nodes).some(layer => layer.kind === 'text')).toBe(false)
    expect(Object.values(after.nodes).some(layer => layer.kind === 'vector')).toBe(true)
    expect(after.nodes[text.id].kind).toBe('vector')
    expect(after.nodes[text.id].transform.slice(0, 4)).toEqual([1, 0, 0, 1])
    expect(nonTransparent(renderRgba(after))).toBeGreaterThan(100)
  })

  it('projects layers in separate containers about a shared artboard anchor', async () => {
    const doc = blank('Isometry per container')
    const groupA = node('group', 20, 20, 100, 50)
    const groupB = node('group', 220, 20, 100, 50)
    const first = node('rectangle', 0, 0, 100, 50)
    const second = node('rectangle', 0, 0, 100, 50)
    first.name = 'First'
    second.name = 'Second'
    groupA.children = [first.id]
    groupB.children = [second.id]
    for (const layer of [groupA, groupB, first, second]) doc.nodes[layer.id] = layer
    doc.pages[0].children = [groupA.id, groupB.id]
    const editor = makeEditor(doc)
    editor.select([first.id, second.id])
    const run = await openPlugin(editor, bundle, { command: 'create-top' })
    try {
      expect(run.closed).toBe(true)
      expect(run.notifications).toEqual([])
    } finally { run.close() }
    const after = roundtrip(editor.authoredDocument)
    expect(after.nodes[groupA.id].children).toEqual([first.id])
    expect(after.nodes[groupB.id].children).toEqual([second.id])
    const firstWorld = worldMatrix(after, first.id)
    const secondWorld = worldMatrix(after, second.id)
    const delta = [secondWorld[4] - firstWorld[4], secondWorld[5] - firstWorld[5]]
    const rotated = rotatePoint({ x: 200, y: 0 }, 45)
    expect(delta[0]).toBeCloseTo(rotated.x, 2)
    expect(delta[1]).toBeCloseTo(rotated.y * TAN_30, 2)
    expect(delta[0]).toBeCloseTo(141.42, 1)
    expect(delta[1]).toBeCloseTo(-81.65, 1)
  })

  it('reports unsupported image layers while projecting adjacent shapes', async () => {
    const doc = blank('Isometry image')
    const image = node('rectangle', 0, 0, 60, 60)
    image.name = 'Photo'
    image.fills = [paint('#cccccc')]
    setSketchNodeBinding(doc, image, 'sketchSourceBitmap', 'true')
    const shape = node('rectangle', 100, 0, 100, 50)
    shape.name = 'Shape'
    shape.fills = [paint('#ff0000')]
    doc.nodes[image.id] = image
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [image.id, shape.id]
    const editor = makeEditor(doc)
    editor.select([image.id, shape.id])
    const run = await openPlugin(editor, bundle, { command: 'create-front' })
    try {
      expect(run.closed).toBe(true)
      expect(run.notifications).toContain('1 layer had no path geometry and could not be projected.')
    } finally { run.close() }
    const after = roundtrip(editor.authoredDocument)
    expect(after.nodes[shape.id].kind).toBe('vector')
    expect(after.nodes[image.id].kind).toBe('rectangle')
    expect(after.nodes[image.id].fills[0].kind).toBe('solid')
  })

  it('recognizes a plugin-created Sketch.Image as a bitmap without path geometry', async () => {
    const prep = buildSketchPluginBundle({
      name: 'Create bitmap', identifier: 'qa.sketch.isometry.bitmap',
      commands: [{ identifier: 'run', name: 'Run', script: 'cmd.js', handler: 'onRun' }],
    }, new Map([['cmd.js', `
      const sketch = require('sketch')
      function onRun() {
        const page = sketch.getSelectedDocument().selectedPage
        new sketch.Image({
          parent: page, name: 'Photo', frame: { x: 20, y: 30, width: 40, height: 50 },
          image: { base64: ${JSON.stringify(TINY_PNG_BASE64)} },
        })
      }
    `]]))
    const editor = makeEditor(blank('Isometry plugin image'))
    const created = await openPlugin(editor, prep)
    created.close()
    const image = Object.values(editor.authoredDocument.nodes).find(layer => layer.name === 'Photo')
    expect(image).toBeDefined()
    expect(readSketchNodeBinding(editor.authoredDocument, image!, 'sketchSourceBitmap')).toBe('true')
    editor.select([image!.id])
    const run = await openPlugin(editor, bundle, { command: 'create-left' })
    try {
      expect(run.closed).toBe(true)
      expect(run.notifications).toContain('1 layer had no path geometry and could not be projected.')
    } finally { run.close() }
    const after = roundtrip(editor.authoredDocument)
    expect(after.nodes[image!.id].kind).toBe('rectangle')
    expect(after.nodes[image!.id].fills[0].kind).toBe('image')
    expect(readSketchNodeBinding(after, after.nodes[image!.id], 'sketchSourceBitmap')).toBe('true')
  })

  it('fails closed without mutating the document on unsupported path flattening', async () => {
    const doc = blank('Isometry unsupported path')
    doc.schemaVersion = 10
    const shape = node('vector', 0, 0, 100, 50)
    shape.name = 'OffsetPath'
    shape.pathOffset = 2
    shape.fills = [paint('#ff0000')]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const editor = makeEditor(doc)
    editor.select([shape.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    await expect(openPlugin(editor, bundle, { command: 'create-top' })).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringContaining('offset'),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.state.selection).toEqual([shape.id])
    expect(editor.canUndo).toBe(false)
  })

  it('resizes a tight enclosing artboard and leaves projected content unclipped', async () => {
    const doc = blank('Isometry artboard')
    const board = node('frame', 0, 0, 100, 50)
    board.name = 'Board'
    const rect = node('rectangle', 0, 0, 100, 50)
    rect.name = 'Inside'
    rect.fills = [paint('#ff0000')]
    board.children = [rect.id]
    doc.nodes[board.id] = board
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [board.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const run = await openPlugin(editor, bundle, { command: 'create-top' })
    try {
      expect(run.closed).toBe(true)
      expect(run.notifications.join(' ')).toContain('Artboard resized to fit the projection.')
    } finally { run.close() }
    const after = roundtrip(editor.authoredDocument)
    const resized = after.nodes[board.id]
    expect(resized.width).toBeGreaterThan(100)
    expect(resized.height).toBeGreaterThan(50)
    expect(after.nodes[rect.id].kind).toBe('vector')
    const child = after.nodes[rect.id]
    const corners = [[0, 0], [child.width, 0], [child.width, child.height], [0, child.height]]
    const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
    for (const [x, y] of corners) {
      const point = apply(child.transform, { x, y })
      bounds.minX = Math.min(bounds.minX, point.x)
      bounds.minY = Math.min(bounds.minY, point.y)
      bounds.maxX = Math.max(bounds.maxX, point.x)
      bounds.maxY = Math.max(bounds.maxY, point.y)
    }
    expect(bounds.minX).toBeGreaterThanOrEqual(-0.5)
    expect(bounds.minY).toBeGreaterThanOrEqual(-0.5)
    expect(bounds.maxX).toBeLessThanOrEqual(resized.width + 0.5)
    expect(bounds.maxY).toBeLessThanOrEqual(resized.height + 0.5)
  })

  it('keeps only the exact flatten class resolvable and rejects arbitrary Cocoa classes', async () => {
    const probe = buildSketchPluginBundle({
      name: 'Native class boundary', identifier: 'qa.sketch.isometry.boundary',
      commands: [{ identifier: 'run', name: 'Run', script: 'cmd.js', handler: 'onRun' }],
    }, new Map([['cmd.js', `
      function onRun() {
        const flattenerClass = NSClassFromString('SketchControllers.MSLayerFlattener')
        const flattener = flattenerClass.alloc().init()
        const allowed = String(flattenerClass) === 'SketchControllers.MSLayerFlattener' &&
          typeof flattener.flattenLayer_inScene_options === 'function'
        const rejected = []
        for (const name of ['NSPasteboard', 'SketchControllers.MSLayerFlattenerOther']) {
          try { NSClassFromString(name); rejected.push('accepted') }
          catch (error) { rejected.push(String(error.message).split(':')[0]) }
        }
        console.log(JSON.stringify({ allowed, rejected }))
      }
    `]]))
    const editor = makeEditor()
    const run = await openPlugin(editor, probe)
    try {
      expect(JSON.parse(run.logs[0])).toEqual({ allowed: true, rejected: ['unsupported_api', 'unsupported_api'] })
    } finally { run.close() }
    expect(editor.canUndo).toBe(false)
  })
})
