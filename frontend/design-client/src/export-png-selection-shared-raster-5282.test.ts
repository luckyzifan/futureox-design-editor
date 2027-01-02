// Regression for #5282: exporting a selected layer at 2x from a shared-raster
// multi-page document must export only that selection, preserve the active
// page/layers/document, and recover cleanly from a stale-revision failure.
import { readFile } from 'node:fs/promises'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { encodePngDataUri } from './png-rgba'
import { blank, node, paint, stroke, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { prepareDocument } from './prepared-document'
import { freezeOwnedDocument, immutableDocument, indexPreparedRows, pagedDocument, tableIdentity } from './immutable-document'
import { pngRenderDocument } from './png-render-document'
import { initializePicking } from './kernel/picking'
import { createExportActions } from './app-export-actions'
import { ExportOwner } from './export-ownership'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { installTestGlobals } from './test-dom'

const RASTER_KEY = 'fd-raster:00000000-0000-4000-8000-000000000001'
const ONE_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0sQAAAAASUVORK5CYII='
let workers: CpuWorker[] = []

class CpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  documentUnits = 0
  terminated = false
  static failWith: string | undefined
  static hold = false
  postMessage(request: Record<string, any>) {
    if ('command' in request) return
    workers.push(this)
    if (CpuWorker.hold) return
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (CpuWorker.failWith) throw new Error(CpuWorker.failWith)
        if (request.document) {
          this.documentUnits = request.document.length
          this.engine.load_document(request.document)
        }
        const bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...request.options.exportRegion,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        }))
        this.onmessage?.({ data: { id: request.id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }
  terminate() {
    if (this.terminated) return
    this.terminated = true
    this.engine.free()
  }
}

beforeAll(async () => initializePicking({
  wasm: new Uint8Array(await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))),
  font: new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))),
}))
afterEach(() => {
  for (const worker of workers) worker.terminate()
  workers = []
  CpuWorker.failWith = undefined
  CpuWorker.hold = false
  vi.unstubAllGlobals()
})
function installEnvironment() {
  installTestGlobals({ Worker: CpuWorker, localStorage: { getItem: () => null } })
}

function sharedRasterLargeTypography() {
  const doc: DesignDocument = blank('Design system .italia - UI Kit Italia - source')
  doc.schemaVersion = 15
  const cover = node('rectangle', 4, 4, 32, 32)
  cover.name = 'Cover'
  cover.fills = [paint('#ff0000')]
  const note = node('rectangle', 392, 32, 160, 96)
  note.name = 'Note'
  note.fills = [paint('#1f6feb')]
  const sibling = node('rectangle', 0, 0, 96, 96)
  sibling.name = 'Sibling'
  sibling.fills = [paint('#ff00ff')]
  doc.nodes = { [cover.id]: cover, [note.id]: note, [sibling.id]: sibling }
  const template = doc.pages[0]
  doc.pages = [
    { ...template, id: 'cover', name: 'Cover', background: '#ffffff', children: [cover.id] },
    { ...template, id: 'typography', name: 'Typography', background: '#eeeeee', children: [note.id, sibling.id] },
  ]
  doc.designSystem = { ...emptySystem(), rasterAssets: { [RASTER_KEY]: ONE_PIXEL_PNG } }
  return { doc, note, sibling }
}

function exportActions(editor: Editor, owner: ExportOwner) {
  return createExportActions({
    editor, uiMode: 'figma', locale: 'zh-CN', exports: owner,
    setMenu: () => {}, currentLibrary: () => undefined,
    setSketchImageAppearance: () => {}, setExportRefusalChoice: () => {},
    exportRefusalChoiceBusy: false, setExportRefusalChoiceBusy: () => {},
    figReview: {} as never, sketchReview: {} as never,
    sketchImageAppearanceBusy: false, setSketchImageAppearanceBusy: () => {},
  })
}

test('#8080 PNG keeps small or unknown archives intact and shares paged nodes and render metadata', () => {
  const source = (images: unknown) => {
    const doc = blank('Archive')
    doc.designSystem = { ...emptySystem(), sketchContainers: { sketchAssetImageBytes: images, nodeMetadata: { version: 1 } } }
    return doc
  }
  const size = 16 * 1024 * 1024
  const data = 'A'.repeat(size + 4)
  for (const table of [{ 'images/a': data.slice(4) }, { unknown: data }, { 'images/a': data, 'images/b': 42 }]) {
    const doc = source(table)
    expect(freezeOwnedDocument(doc)).toBe(true)
    expect(pngRenderDocument(doc)).toBe(doc)
  }
  const doc = source({ 'images/a': data })
  expect(pngRenderDocument(doc)).toBe(doc)
  for (let i = 0; i < 512; i++) {
    const row = node('rectangle')
    doc.nodes[row.id] = row
    doc.pages[0].children.push(row.id)
  }
  expect(freezeOwnedDocument(doc)).toBe(true)
  indexPreparedRows(doc)
  expect(pagedDocument(doc)).toBe(true)
  const projected = pngRenderDocument(doc)
  expect(immutableDocument(projected)).toBe(true)
  expect(tableIdentity(projected)).toBe(tableIdentity(doc))
  expect(projected.designSystem!.sketchContainers!.nodeMetadata).toBe(doc.designSystem!.sketchContainers!.nodeMetadata)
  expect(projected.designSystem!.sketchContainers!.sketchAssetImageBytes).toBeUndefined()
  expect(doc.designSystem!.sketchContainers!.sketchAssetImageBytes).toBeDefined()
})

test('#8080 menu PNG skips large Sketch archive bytes without changing shared raster pixels or the editor', async () => {
  installEnvironment()
  const doc = blank('Archive')
  doc.schemaVersion = 38
  doc.designSystem = { ...emptySystem(), rasterAssets: {} }
  const key = 'images/duplicate.png'
  const data = 'A'.repeat(16 * 1024 * 1024 + 4)
  doc.designSystem.rasterAssets![RASTER_KEY] = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPIe20OAANbAZFPJlEKAAAAAElFTkSuQmCC'
  doc.designSystem.sketchContainers = { sketchAssetImageBytes: { [key]: data } }
  const cover = node('rectangle', 4, 4, 32, 32)
  doc.pages[0].children = [cover.id]
  doc.nodes[cover.id] = cover
  cover.fills = [{ ...paint('#ffffff', 'image'), image: RASTER_KEY }]
  const editor = new Editor(blank('Initial'))
  expect(editor.load(prepareDocument(doc))).toBe(true)
  const original = editor.state.doc
  const assets: Blob[] = []
  const owner = new ExportOwner({
    createObjectURL: blob => { assets.push(blob); return 'blob:cover' },
    revokeObjectURL: () => {},
  })
  owner.activate(editor)
  try {
    await exportActions(editor, owner).generateExport('png')
    expect(assets, editor.state.message).toHaveLength(1)
    const bytes = Buffer.from(await assets[0].arrayBuffer())
    const reference = new VectorEngine()
    try {
      reference.load_document(JSON.stringify(original))
      const expected = reference.render_region_png(JSON.stringify({
        pageId: doc.pages[0].id, bounds: { x: -36, y: -36, width: 112, height: 112 }, scale: 2,
      }))
      expect(bytes.equals(Buffer.from(expected))).toBe(true)
    } finally { reference.free() }
    expect(editor.state.doc).toBe(original)
    const archive = original.designSystem!.sketchContainers!.sketchAssetImageBytes as Record<string, string>
    expect(archive[key] === data).toBe(true)
    expect(workers[0].documentUnits).toBeGreaterThan(0)
    expect(workers[0].documentUnits).toBeLessThan(data.length)
  } finally {
    owner.dispose()
    editor.dispose()
  }
})

test('#8080 a small saving or an invalid asset key keeps the original PNG input', () => {
  const uri = 'data:image/png;base64,' + 'A'.repeat(1024 * 1024)
  for (const key of [RASTER_KEY, 'images/invalid']) {
    const doc = blank('No replacement')
    const item = node('rectangle')
    doc.designSystem = { ...emptySystem(), rasterAssets: { [key]: uri } }
    item.fills = Array.from({ length: key === RASTER_KEY ? 1 : 18 }, () => ({ ...paint('#ffffff', 'image'), image: uri }))
    doc.nodes[item.id] = item
    doc.pages[0].children = [item.id]
    expect(freezeOwnedDocument(doc)).toBe(true)
    expect(pngRenderDocument(doc)).toBe(doc)
  }
})

test('#8080 only identical inline stills share existing raster keys in the immutable PNG snapshot', () => {
  const doc = blank('Inline and referenced')
  doc.schemaVersion = 38
  const uri = 'data:image/png;base64,' + 'A'.repeat(1024 * 1024)
  const different = uri.slice(0, -4) + 'BAAA'
  const second = RASTER_KEY.slice(0, -1) + '2'
  const poster = { ...paint('#ffffff', 'image'), image: uri, video: 'data:video/mp4;base64,AA==' }
  doc.designSystem = { ...emptySystem(), rasterAssets: { [RASTER_KEY]: uri, [second]: different } }
  const untouched = node('rectangle')
  doc.nodes[untouched.id] = untouched
  const ids: string[] = []
  for (let i = 0; i < 10; i++) {
    const item = node('rectangle')
    const fill = { ...paint('#ffffff', 'image'), image: uri, opacity: 0.4 }
    item.fills = [fill, poster, { ...fill, image: different }, { ...fill, image: uri.slice(0, -4) + 'CAAA' }]
    item.strokes = [{ ...stroke(), paint: fill }]
    ids.push(item.id)
    doc.nodes[item.id] = item
  }
  doc.pages[0].children = [untouched.id, ...ids]
  expect(pngRenderDocument(doc)).toBe(doc)
  expect(freezeOwnedDocument(doc)).toBe(true)
  const snapshot = pngRenderDocument(doc)
  expect(snapshot).not.toBe(doc)
  expect(immutableDocument(snapshot)).toBe(true)
  expect(snapshot.designSystem).toBe(doc.designSystem)
  expect(snapshot.nodes[untouched.id]).toBe(untouched)
  for (const id of ids) {
    const source = doc.nodes[id], result = snapshot.nodes[id]
    expect(result.fills[0]).toEqual({ ...source.fills[0], image: RASTER_KEY })
    expect(result.fills[1]).toBe(poster)
    expect(result.fills[2].image).toBe(second)
    expect(result.fills[3]).toBe(source.fills[3])
    expect(result.strokes[0].paint.image).toBe(RASTER_KEY)
    expect(source.fills[0].image === uri && source.strokes[0].paint.image === uri).toBe(true)
  }
})

test('#8080 small style and override savings preserve the original snapshot', () => {
  const doc = blank()
  const uri = 'data:image/png;base64,' + 'A'.repeat(1024 * 1024)
  const image = { ...paint('#ffffff', 'image'), image: uri }
  const fills = Array.from({ length: 8 }, () => image)
  const item = node('frame')
  item.instance = { componentId: 'master', propertyValues: {}, overrides: { child: { fills } } }
  doc.nodes[item.id] = item
  doc.pages[0].children = [item.id]
  doc.designSystem = { ...emptySystem(), rasterAssets: { [RASTER_KEY]: uri },
    styles: { photo: { kind: 'paint', name: 'Photo', value: fills } } }
  expect(freezeOwnedDocument(doc)).toBe(true)
  expect(pngRenderDocument(doc)).toBe(doc)
})

test.each(['style', 'override', 'combined'])('#8080 share large matching %s paints without changing other fields', mode => {
  const doc = blank()
  doc.schemaVersion = 38
  const uri = 'data:image/png;base64,' + 'A'.repeat(1024 * 1024)
  const image = { ...paint('#ffffff', 'image'), image: uri, opacity: 0.7 }
  const different = { ...image, image: uri.slice(0, -4) + 'CAAA' }
  const poster = { ...image, video: 'data:video/mp4;base64,AA==' }
  const count = mode === 'combined' ? 5 : 9
  const fills = [different, ...Array.from({ length: count }, () => image), poster]
  const strokes = Array.from({ length: count }, () => ({ ...stroke(), paint: image }))
  const item = node('frame')
  const other = { name: 'Unchanged' }
  const fields = { fills, strokes, visible: true }
  const style = { kind: 'paint' as const, name: 'Photo', value: fills, strokes }
  const system = emptySystem()
  system.rasterAssets = { [RASTER_KEY]: uri }
  system.styles.solid = { kind: 'paint', name: 'Solid', value: [paint('#123456')] }
  if (mode !== 'override') system.styles.photo = style
  if (mode !== 'style') item.instance = { componentId: 'master', propertyValues: {}, overrides: { child: fields, other } }
  doc.designSystem = system
  doc.nodes[item.id] = item
  doc.pages[0].children = [item.id]
  expect(freezeOwnedDocument(doc)).toBe(true)
  const snapshot = pngRenderDocument(doc)
  expect(snapshot).not.toBe(doc)
  expect(immutableDocument(snapshot)).toBe(true)
  expect(snapshot.designSystem!.rasterAssets).toBe(system.rasterAssets)
  expect(snapshot.designSystem!.styles.solid).toBe(system.styles.solid)
  const check = (values: unknown, borders: unknown) => {
    const paints = values as typeof fills
    expect(paints[0]).toBe(different)
    expect(paints.at(-1)).toBe(poster)
    expect(paints.slice(1, -1)).toEqual(Array(count).fill({ ...image, image: RASTER_KEY }))
    expect((borders as typeof strokes).map(s => s.paint.image)).toEqual(Array(count).fill(RASTER_KEY))
  }
  if (mode !== 'override') {
    const projected = snapshot.designSystem!.styles.photo
    check(projected.value, projected.strokes)
    expect(system.styles.photo).toBe(style)
  } else expect(snapshot.designSystem).toBe(system)
  if (mode !== 'style') {
    const overrides = snapshot.nodes[item.id].instance!.overrides
    check(overrides.child.fills, overrides.child.strokes)
    expect(overrides.child.visible).toBe(true)
    expect(overrides.other).toBe(other)
    expect(item.instance!.overrides.child).toBe(fields)
  } else expect(snapshot.nodes[item.id]).toBe(item)
  expect(image.image === uri).toBe(true)
})

test.each([false, true])('#8080 paged PNG sends one raster and matches software output (styles and overrides: %s)', async nested => {
  installEnvironment()
  const pixels = new Uint8Array(256 * 256 * 4)
  let seed = 37
  for (let i = 0; i < pixels.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    pixels[i] = seed >>> 24
  }
  const uri = encodePngDataUri(256, 256, pixels)
  const doc = blank('Mixed pages')
  doc.schemaVersion = 38
  doc.designSystem = { ...emptySystem(), rasterAssets: { [RASTER_KEY]: uri } }
  doc.pages.push({ ...doc.pages[0], id: crypto.randomUUID(), name: 'Other', children: [] })
  const master = node('frame', 4, 4, 32, 32)
  master.component = { variants: {}, properties: {} }
  for (let i = 0; i < 512; i++) {
    const item = nested && i === 511 ? master : node(nested && i % 2 === 0 ? 'frame' : 'rectangle', 4, 4, 32, 32)
    if (i <= 50) item.fills = [{ ...paint('#ffffff', 'image'), image: nested || i === 50 ? RASTER_KEY : uri }]
    if (nested && i < 36) {
      const fills = [{ ...paint('#ffffff', 'image'), image: uri }]
      if (i % 2 === 0) item.instance = { componentId: master.id, propertyValues: {}, overrides: { $root: { fills } } }
      else {
        const style = 'photo' + i
        doc.designSystem.styles[style] = { name: style, kind: 'paint', value: fills }
        item.styleRefs = { fills: style }
      }
    }
    doc.pages[i === 0 || (nested && i === 1) ? 0 : 1].children.push(item.id)
    doc.nodes[item.id] = item
  }
  const editor = new Editor(blank('Initial'))
  expect(editor.load(prepareDocument(doc))).toBe(true)
  const original = editor.state.doc
  const assets: Blob[] = []
  const owner = new ExportOwner({
    createObjectURL: blob => { assets.push(blob); return 'blob:mixed' },
    revokeObjectURL: () => {},
  })
  owner.activate(editor)
  try {
    const id = doc.pages[0].children[0]
    expect(original.nodes[id].fills[0].image === uri).toBe(true)
    await exportActions(editor, owner).generateExport('png')
    expect(assets, editor.state.message).toHaveLength(1)
    const bytes = Buffer.from(await assets[0].arrayBuffer())
    const reference = new VectorEngine()
    try {
      reference.load_document(JSON.stringify(original))
      const expected = reference.render_region_png(JSON.stringify({
        pageId: doc.pages[0].id, bounds: { x: -36, y: -36, width: 112, height: 112 }, scale: 2,
      }))
      expect(bytes.equals(Buffer.from(expected))).toBe(true)
    } finally { reference.free() }
    expect(editor.state.doc).toBe(original)
    expect(original.nodes[id].fills[0].image === uri).toBe(true)
    expect(workers[0].documentUnits).toBeGreaterThan(uri.length)
    expect(workers[0].documentUnits).toBeLessThan(uri.length * 4)
  } finally {
    owner.dispose()
    editor.dispose()
  }
})

test('export PNG @2x selection keeps the active shared-raster page/layers and returns exact selection pixels', async () => {
  installEnvironment()
  const { doc, note } = sharedRasterLargeTypography()
  const editor = new Editor(doc)
  expect(editor.switchPage('typography')).toBe(true)
  editor.select([note.id])
  const beforeDoc = editor.state.doc
  const beforePage = editor.state.page
  const beforeSelection = [...editor.state.selection]
  const beforeLayers = [...beforeDoc.pages.find(page => page.id === 'typography')!.children]
  const urls: { url: string; blob: Blob }[] = []
  const owner = new ExportOwner({
    createObjectURL: blob => { const url = `blob:test-${urls.length}`; urls.push({ url, blob }); return url },
    revokeObjectURL: () => {},
  })
  owner.activate(editor)
  try {
    await exportActions(editor, owner).generateExport('png')
    const published = owner.getSnapshot()
    expect(published).not.toBeNull()
    expect(urls).toHaveLength(1)
    const blob = urls[0].blob
    const bytes = Buffer.from(await blob.arrayBuffer())
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([320, 192])
    const reference = new VectorEngine()
    try {
      reference.load_document(JSON.stringify(beforeDoc))
      const expected = reference.render_region_png(JSON.stringify({
        pageId: 'typography', bounds: { x: 392, y: 32, width: 160, height: 96 }, scale: 2, nodeIds: [note.id],
      }))
      expect(bytes.equals(Buffer.from(expected))).toBe(true)
    } finally { reference.free() }
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.state.page).toBe(beforePage)
    expect(editor.state.selection).toEqual(beforeSelection)
    expect(editor.state.version).toBe(0)
    expect(editor.canUndo).toBe(false)
    const afterLayers = editor.state.doc.pages.find(page => page.id === 'typography')!.children
    expect(afterLayers).toEqual(beforeLayers)
    expect(afterLayers).toContain(note.id)
    expect(editor.panelSnapshot().page).toBe('typography')
  } finally {
    owner.dispose()
    editor.dispose()
  }
  expect(workers.every(worker => worker.terminated)).toBe(true)
})

test('stale raster failure fails closed, preserves the shared-raster page, and allows a clean retry', async () => {
  installEnvironment()
  const { doc, note } = sharedRasterLargeTypography()
  const editor = new Editor(doc)
  expect(editor.switchPage('typography')).toBe(true)
  editor.select([note.id])
  const beforeDoc = editor.state.doc
  const owner = new ExportOwner({ createObjectURL: () => 'blob:unused', revokeObjectURL: () => {} })
  owner.activate(editor)
  const actions = exportActions(editor, owner)
  try {
    CpuWorker.failWith = 'Raster source revision 3 does not match instruction revision 4'
    await actions.generateExport('png')
    expect(owner.getSnapshot()).toBeNull()
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.state.page).toBe('typography')
    expect(editor.state.selection).toEqual([note.id])
    expect(editor.state.message).toContain('Raster source revision 3 does not match instruction revision 4')
    CpuWorker.failWith = undefined
    await actions.generateExport('png')
    expect(owner.getSnapshot()).not.toBeNull()
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.state.page).toBe('typography')
    expect(editor.state.selection).toEqual([note.id])
    expect(editor.state.version).toBe(0)
  } finally {
    owner.dispose()
    editor.dispose()
    vi.unstubAllGlobals()
  }
})
test('cancelling export aborts its worker and leaves the active shared-raster page and layers intact', async () => {
  installEnvironment()
  const { doc, note } = sharedRasterLargeTypography()
  const editor = new Editor(doc)
  expect(editor.switchPage('typography')).toBe(true)
  editor.select([note.id])
  const beforeDoc = editor.state.doc
  const beforeLayers = [...beforeDoc.pages.find(page => page.id === 'typography')!.children]
  const owner = new ExportOwner({ createObjectURL: () => 'blob:unused', revokeObjectURL: () => {} })
  owner.activate(editor)
  try {
    CpuWorker.hold = true
    const pending = exportActions(editor, owner).generateExport('png')
    await vi.waitFor(() => expect(workers).toHaveLength(1))
    owner.close()
    await pending
    expect(owner.getSnapshot()).toBeNull()
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.state.page).toBe('typography')
    expect(editor.state.selection).toEqual([note.id])
    expect(editor.state.version).toBe(0)
    expect(editor.state.doc.pages.find(page => page.id === 'typography')!.children).toEqual(beforeLayers)
    expect(editor.state.message).not.toContain('Raster source revision')
    expect(workers.every(worker => worker.terminated)).toBe(true)
  } finally {
    owner.dispose()
    editor.dispose()
    vi.unstubAllGlobals()
  }
})

