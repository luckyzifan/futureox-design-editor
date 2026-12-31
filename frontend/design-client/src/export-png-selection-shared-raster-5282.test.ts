// Regression for #5282: exporting a selected layer at 2x from a shared-raster
// multi-page document must export only that selection, preserve the active
// page/layers/document, and recover cleanly from a stale-revision failure.
import { readFile } from 'node:fs/promises'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { blank, node, paint, type DesignDocument } from './model'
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

