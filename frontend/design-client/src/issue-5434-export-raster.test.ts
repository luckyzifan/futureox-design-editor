import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, validateDocument } from './model'
import { emptySystem } from './design-system'
import { selectedDocument } from './clipboard-core'
import { selectedSketchDocument } from './sketch-selection-export'
import { createExportActions } from './app-export-actions'
import { ExportOwner } from './export-ownership'
import { installTestGlobals } from './test-dom'

vi.mock('./import-file-worker', () => ({
  exportFigInWorker: vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), omittedPresetFormats: [], fidelityNotes: [] })),
  exportFigRelaxedInWorker: vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), discardedFeatures: [], fidelityNotes: [], omittedPresetFormats: [] })),
  exportSketchBakedInWorker: vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), baked: 0, notices: [] })),
  exportSketchImageAppearanceInWorker: vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), affectedLayers: [] })),
  exportSketchReportInWorker: vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), notices: [] })),
}))

const RASTER_KEY = 'fd-raster:00000000-0000-4000-8000-000000000001'
const ONE_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0sQAAAAASUVORK5CYII='

const owners: ExportOwner[] = []
afterEach(() => {
  for (const owner of owners.splice(0)) owner.dispose()
  vi.unstubAllGlobals()
  delete (globalThis as { window?: unknown }).window
})

function rasterDocument() {
  const doc = blank('Source')
  doc.schemaVersion = 42
  doc.designSystem = { ...emptySystem(), rasterAssets: { [RASTER_KEY]: ONE_PIXEL_PNG } }
  const patternSource = node('rectangle', 0, 0, 64, 64)
  patternSource.name = 'Pattern source'
  patternSource.fills = [paint('#ff0000')]
  const imageLayer = node('rectangle', 80, 0, 64, 64)
  imageLayer.name = 'Image layer'
  imageLayer.fills = [{ ...paint('#ffffff', 'image'), image: RASTER_KEY }]
  const patternLayer = node('rectangle', 160, 0, 64, 64)
  patternLayer.name = 'Pattern layer'
  patternLayer.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: patternSource.id }]
  doc.nodes = {
    [patternSource.id]: patternSource,
    [imageLayer.id]: imageLayer,
    [patternLayer.id]: patternLayer,
  }
  doc.pages[0].children = [patternSource.id, imageLayer.id, patternLayer.id]
  return { doc, patternSource, imageLayer, patternLayer }
}

test('#5434 selection export copies referenced fd-raster assets and sanitizes selection document names', () => {
  const { doc, patternSource, imageLayer, patternLayer } = rasterDocument()
  const selected = selectedDocument(doc, [imageLayer.id, patternSource.id, patternLayer.id], 'App: Login v1')
  expect(selected.document.designSystem?.rasterAssets?.[RASTER_KEY]).toBe(ONE_PIXEL_PNG)
  expect(validateDocument(selected.document).id).toBe(selected.document.id)
  const projectedPattern = selected.document.nodes[patternLayer.id].fills[0]
  expect(projectedPattern.sourceNodeId).toBe(patternSource.id)

  const blankName = selectedSketchDocument(doc, [imageLayer.id, patternSource.id, patternLayer.id], '   ')
  expect(blankName.name).toBe('design')
  expect(blankName.designSystem?.rasterAssets?.[RASTER_KEY]).toBe(ONE_PIXEL_PNG)
  const longName = selectedSketchDocument(doc, [patternLayer.id], 'x'.repeat(260))
  expect(longName.name.length).toBeLessThanOrEqual(200)
  expect(validateDocument(longName).name).toBe(longName.name)
})

test('#5434 append import copies referenced fd-raster assets and remaps pattern paint sourceNodeId', () => {
  const { doc, patternSource, patternLayer } = rasterDocument()
  const editor = new Editor(blank())
  try {
    const roots = editor.appendDocument(doc)
    const after = editor.state.doc
    expect(after.designSystem?.rasterAssets?.[RASTER_KEY]).toBe(ONE_PIXEL_PNG)
    const nodes = Object.values(after.nodes)
    const appendedSource = nodes.find(item => item.name === 'Pattern source')
    const appendedPattern = nodes.find(item => item.name === 'Pattern layer')
    expect(appendedSource).toBeTruthy()
    expect(appendedPattern).toBeTruthy()
    expect(appendedSource!.id).not.toBe(patternSource.id)
    expect(appendedPattern!.fills[0].sourceNodeId).toBe(appendedSource!.id)
    expect(appendedPattern!.id).not.toBe(patternLayer.id)
    expect(roots).toHaveLength(1)
    expect(() => validateDocument(after)).not.toThrow()
  } finally {
    editor.dispose()
  }
})

test('#5434 menu fig/sketch exports sanitize document names before invoking the desktop host save dialog', async () => {
  const { doc } = rasterDocument()
  doc.name = 'App: Login v1'
  const editor = new Editor(doc)
  const saveExportFile = vi.fn(async (request: { defaultName: string }) => ({
    status: 'ok' as const,
    saved: true as const,
    displayName: request.defaultName,
    revealToken: 'token',
  }))
  installTestGlobals({ window: { coreDesktop: { version: 1, saveExportFile } } })
  const owner = new ExportOwner({
    createObjectURL: () => 'blob:test',
    revokeObjectURL: () => {},
  })
  owners.push(owner)
  owner.activate(editor)
  const actions = createExportActions({
    editor,
    uiMode: 'figma',
    locale: 'zh-CN',
    exports: owner,
    setMenu: () => {},
    currentLibrary: () => undefined,
    setSketchImageAppearance: () => {},
    setExportRefusalChoice: () => {},
    exportRefusalChoiceBusy: false,
    setExportRefusalChoiceBusy: () => {},
    figReview: { approve: async () => true, chooseFonts: async doc => doc, dialog: undefined },
    sketchReview: { approve: async () => ({ approved: true }) } as never,
    sketchImageAppearanceBusy: false,
    setSketchImageAppearanceBusy: () => {},
  })
  try {
    await actions.generateFigExport()
    expect(saveExportFile).toHaveBeenCalledTimes(1)
    expect(saveExportFile.mock.calls[0][0].defaultName).toBe('App_ Login v1.fig')
    await actions.generateSketchExport()
    expect(saveExportFile).toHaveBeenCalledTimes(2)
    expect(saveExportFile.mock.calls[1][0].defaultName).toBe('App_ Login v1.sketch')
  } finally {
    editor.dispose()
  }
})
