import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom } from './test-dom'
// @ts-expect-error desktop host module has no TypeScript declarations
import { validateExportFilename, validateFolderExportFiles } from '../../design-desktop/src/export-save.mjs'
import { ExportPanel } from './ExportPanel'
import { NodeExportPanel } from './NodeExportPanel'
import { AllAssetsExport } from './AllAssetsExport'
import { ExportLivePreview } from './ExportLivePreview'
import { Editor } from './engine'
import { blank, node, paint, uid } from './model'
import { interfacePreference } from './interface-preference'
import {
  EXPORT_PRESET_FORMATS,
  applyExportPresetToNode,
  exportPresetsPreference,
} from './export-presets'
import {
  applySketchExportPreset,
  readLayerExportOptions,
  readSketchExportAffixMode,
  setSketchExportAffixMode,
} from './export-metadata'
import { exportFileName, filename, safeAssetRelativePath, uniqueExportPath } from './export-names'
import { buildPreviewDragExportFile } from './export-drag'
import type { ExportPreset } from './export-presets'
import * as exportApi from './export'

vi.mock('./export-transcode', async importOriginal => {
  const actual = await importOriginal<typeof import('./export-transcode')>()
  return {
    ...actual,
    transcodePngBlob: vi.fn(async () => ({
      blob: new Blob(['transcoded'], { type: 'image/jpeg' }),
      usedLosslessFallback: false,
    })),
  }
})

let dom: ReturnType<typeof installDom>
let root: Root | null = null
let editor: Editor | null = null
const globals = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
  'HTMLSelectElement', 'Node', 'Event', 'KeyboardEvent', 'FileReader', 'localStorage',
]

beforeEach(() => {
  dom = installDom(globals, '<!doctype html><html><body><div id="root"></div></body></html>', 'https://design.invalid/')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  exportPresetsPreference.reset()
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  editor?.dispose()
  editor = null
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  delete (globalThis as { Worker?: unknown }).Worker
  exportPresetsPreference.reset()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

async function mount(element: React.ReactNode) {
  if (root) {
    await act(async () => root?.unmount())
    root = null
  }
  const { createRoot } = await import('react-dom/client')
  root = createRoot(document.getElementById('root')!)
  await act(async () => root?.render(element))
}

function basicEditor(name = 'doc') {
  const doc = blank(name)
  doc.schemaVersion = 10
  const rect = node('rectangle', 0, 0, 80, 60)
  rect.name = 'Card'
  rect.fills = [paint('#2563eb')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  return { editor, doc, rect }
}

test('#4439 filename sanitizer stays valid for the Electron host for dots, long names, Unicode, and collisions', () => {
  expect(EXPORT_PRESET_FORMATS).toContain('avif')
  expect(filename('Loading...state')).toBe('Loading.state')
  expect(filename('Loading...state')).not.toContain('..')
  const dotted = `${filename('Loading...state')}.png`
  expect(validateExportFilename(dotted)).toEqual({ name: dotted, ext: 'png' })

  const longStem = filename('a'.repeat(400))
  expect(longStem.length).toBeLessThanOrEqual(172)
  expect(validateExportFilename(`${longStem}@1x.png`)).toMatchObject({ ext: 'png' })
  expect(validateExportFilename(exportFileName('a'.repeat(400), 'avif', '@1x'))).toMatchObject({ ext: 'avif' })
  expect(exportFileName('a'.repeat(400), 'avif', '@1x').length).toBeLessThanOrEqual(180)
  expect(exportFileName('图标'.repeat(200), 'svgz').length).toBeLessThanOrEqual(180)
  const unicodeStem = filename(`${'a'.repeat(171)}😀tail`)
  expect(unicodeStem).not.toMatch(/[\ud800-\udbff]$/)
  expect(safeAssetRelativePath(`${unicodeStem}.png`)).toBe(true)

  const used = new Set<string>()
  const composed = exportFileName('caf\u00e9', 'png')
  const decomposed = exportFileName('cafe\u0301', 'png')
  const first = uniqueExportPath(composed, used)
  const second = uniqueExportPath(decomposed, used)
  expect(second).not.toBe(first)
  expect(validateExportFilename(first)).toMatchObject({ ext: 'png' })
  expect(validateExportFilename(second)).toMatchObject({ ext: 'png' })
  const longDuplicate = uniqueExportPath(exportFileName('x'.repeat(400), 'png'), used)
  expect(longDuplicate.length).toBeLessThanOrEqual(180)
  expect(validateExportFilename(longDuplicate)).toMatchObject({ ext: 'png' })
  expect(() => validateFolderExportFiles([{ relativeName: 'icons/Loading...state.png', bytes: Uint8Array.from([1]) }])).toThrow()
})

test('#4439 AVIF stays out of the format picker when the runtime cannot encode it', async () => {
  vi.spyOn(exportApi, 'supportsAvifEncode').mockReturnValue(false)
  const { editor: current } = basicEditor()
  await mount(<ExportPanel editor={current} onClose={() => {}} initialTarget="page" />)
  await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!.click() })
  const list = document.querySelector('[role="listbox"][aria-label="导出图像格式"]')
  expect(list).not.toBeNull()
  expect(list?.querySelector('[role="option"][data-value="avif"]')).toBeNull()
})

test('#4439 AVIF presets, transparent background, and preview drag out keep AVIF', async () => {
  // jsdom has no native AVIF encoder. Exercise this UI path with a capable host.
  vi.spyOn(exportApi, 'supportsAvifEncode').mockReturnValue(true)
  const preset = exportPresetsPreference.createPreset('AVIF preset', [
    { scale: 1, suffix: '', format: 'avif', mode: 'suffix' },
  ])
  const { editor: current, doc, rect } = basicEditor()
  await mount(<ExportPanel editor={current} onClose={() => {}} initialTarget="page" />)
  const formatButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!
  await act(async () => { formatButton().click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="导出图像格式"] [role="option"][data-value="avif"]')!.click()
  })
  expect(formatButton().querySelector('.app-select-label')?.textContent).toBe('AVIF')
  expect(document.querySelector<HTMLInputElement>('input[aria-label="透明背景"]')).toBeTruthy()

  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="快速应用导出预设"]')!.click()
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="快速应用导出预设"] [role="option"][data-value="${preset.id}"]`)!.click()
  })
  expect(formatButton().querySelector('.app-select-label')?.textContent).toBe('AVIF')
  expect(current.state.doc).toBe(doc)
  expect(current.state.version).toBe(0)

  const exportImage = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'preview.avif',
    blob: new Blob([Uint8Array.from([0, 0, 0, 28, 102, 116, 121, 112, 97, 118, 105, 102])], { type: 'image/avif' }),
    width: 80,
    height: 60,
  })
  const file = await buildPreviewDragExportFile(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [rect.id] }, {
    name: 'Card',
    format: 'avif',
    scale: 1,
  })
  expect(file.file).toMatchObject({ filename: 'Card.avif', mime: 'image/avif' })
  expect(exportImage).toHaveBeenCalledWith(doc, doc.pages[0].id, 'avif', 1, undefined, undefined, { kind: 'selection', nodeIds: [rect.id] })

  exportImage.mockClear()
  const startExportDrag = vi.fn(async (request: { files: Array<{ filename: string }> }) => ({
    status: 'ok' as const,
    fileCount: request.files.length,
    names: request.files.map(item => item.filename),
  }))
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, startExportDrag }
  ;(globalThis as { Worker?: unknown }).Worker = class {}
  class PreviewFileReader {
    result: string | null = null
    onload: (() => void) | null = null
    abort() {}
    readAsDataURL(blob: Blob) {
      void blob.arrayBuffer().then(buffer => {
        this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString('base64')}`
        this.onload?.()
      })
    }
  }
  ;(globalThis as { FileReader?: unknown }).FileReader = PreviewFileReader
  await mount(
    <ExportLivePreview
      doc={doc}
      pageId={doc.pages[0].id}
      target={{ kind: 'selection', nodeIds: [rect.id] }}
      scale={1}
      format="avif"
      label={(_zh, en) => en}
    />,
  )
  await vi.waitFor(() => expect(document.querySelector('[data-testid="export-live-preview-img"]')).toBeTruthy())
  const dragEvent = new Event('dragstart', { bubbles: true, cancelable: true })
  const transfer = { setData: vi.fn(), effectAllowed: '' }
  Object.defineProperty(dragEvent, 'dataTransfer', { value: transfer })
  await act(async () => {
    document.querySelector('[data-testid="export-live-preview-img"]')!.dispatchEvent(dragEvent)
  })
  await vi.waitFor(() => expect(startExportDrag).toHaveBeenCalledTimes(1))
  expect(startExportDrag.mock.calls[0][0].files[0].filename).toMatch(/\.avif$/)
  expect(exportImage.mock.calls.some(call => call[2] === 'avif')).toBe(true)
})

test('#4440 NodeExportPanel keeps Android subdirectories and single save uses the leaf filename', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('Android')
  doc.schemaVersion = 10
  const icon = node('rectangle', 0, 0, 48, 48)
  icon.name = 'Icons/Home'
  icon.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  doc.nodes[icon.id] = icon
  doc.pages[0].children = [icon.id]
  applySketchExportPreset(doc, icon, 'android')
  editor = new Editor(doc)
  const saveExportFile = vi.fn(async (_request: { defaultName: string }) => ({ status: 'ok' as const, saved: true as const, displayName: 'Home.png', revealToken: 'tok' }))
  const saveExportFolder = vi.fn(async (request: { files: Array<{ relativeName: string }> }) => ({
    status: 'ok' as const,
    saved: true as const,
    count: request.files.length,
    directoryName: 'assets',
    files: request.files.map(file => file.relativeName),
    revealToken: 'folder',
  }))
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, saveExportFile, saveExportFolder }
  const exportImage = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'Home.png',
    blob: new Blob([Uint8Array.from([137, 80, 78, 71])], { type: 'image/png' }),
    width: 48,
    height: 48,
  })
  await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[icon.id]} figmaMode={false} />)
  const folderButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '导出到文件夹…')!
  await act(async () => { folderButton.click() })
  await vi.waitFor(() => expect(saveExportFolder).toHaveBeenCalledTimes(1))
  const files = saveExportFolder.mock.calls[0][0].files
  expect(files.map(file => file.relativeName)).toEqual([
    'mdpi/Icons/Home.png', 'hdpi/Icons/Home.png', 'xhdpi/Icons/Home.png',
    'xxhdpi/Icons/Home.png', 'xxxhdpi/Icons/Home.png',
  ])
  expect(() => validateFolderExportFiles(files.map(file => ({ ...file, bytes: Uint8Array.from([1]) })))).not.toThrow()

  editor.updateProperties([icon.id], (target, stateDoc) => {
    target.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: 'mdpi/' }]
    setSketchExportAffixMode(stateDoc, target, 0, 'prefix')
  }, 'single')
  await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[icon.id]} figmaMode={false} />)
  const singleButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '导出此图层…')!
  exportImage.mockClear()
  await act(async () => { singleButton.click() })
  await vi.waitFor(() => expect(saveExportFile).toHaveBeenCalledTimes(1))
  expect(saveExportFile.mock.calls[0][0].defaultName).toBe('Home.png')
})

test('#4440 AllAssetsExport passes structured nested paths to folder save and leaf names to single save', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('Assets')
  doc.schemaVersion = 10
  const icon = node('rectangle', 0, 0, 48, 48)
  icon.name = 'Icons/Home'
  icon.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  doc.nodes[icon.id] = icon
  doc.pages[0].children = [icon.id]
  applySketchExportPreset(doc, icon, 'android')
  editor = new Editor(doc)
  const saveExportFile = vi.fn(async (_request: { defaultName: string }) => ({ status: 'ok' as const, saved: true as const, displayName: 'Home.png', revealToken: 'tok' }))
  const saveExportFolder = vi.fn(async (request: { files: Array<{ relativeName: string }> }) => ({
    status: 'ok' as const,
    saved: true as const,
    count: request.files.length,
    directoryName: 'assets',
    files: request.files.map(file => file.relativeName),
    revealToken: 'folder',
  }))
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, saveExportFile, saveExportFolder }
  await mount(<AllAssetsExport editor={editor} encode={async () => ({ bytes: Uint8Array.from([137, 80, 78, 71]), width: 48, height: 48 })} />)
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '导出所选预设')!.click()
  })
  await vi.waitFor(() => expect(document.body.textContent).toContain('已导出 5 个文件'))
  const saveOne = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('保存… mdpi/Icons/Home.png'))!
  await act(async () => { saveOne.click() })
  await vi.waitFor(() => expect(saveExportFile).toHaveBeenCalledTimes(1))
  expect(saveExportFile.mock.calls[0][0].defaultName).toBe('Home.png')
  const folderButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('保存到文件夹…'))!
  await act(async () => { folderButton.click() })
  await vi.waitFor(() => expect(saveExportFolder).toHaveBeenCalledTimes(1))
  const files = saveExportFolder.mock.calls[0][0].files
  expect(files.map(file => file.relativeName)).toContain('mdpi/Icons/Home.png')
  expect(() => validateFolderExportFiles(files.map(file => ({ ...file, bytes: Uint8Array.from([1]) })))).not.toThrow()
})

test('#4440 Sketch separate artboards with duplicate names dedupe before the host folder save', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('Deck')
  doc.schemaVersion = 10
  const first = node('frame', 0, 0, 100, 80)
  const second = node('frame', 140, 0, 100, 80)
  first.name = '画板'
  second.name = '画板'
  first.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  second.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  editor = new Editor(doc)
  const saveExportFile = vi.fn(async () => ({ status: 'ok' as const, saved: true as const, displayName: 'Deck-画板@1x.png', revealToken: 'tok' }))
  const saveExportFolder = vi.fn(async (request: { files: Array<{ relativeName: string }> }) => ({
    status: 'ok' as const,
    saved: true as const,
    count: request.files.length,
    directoryName: 'boards',
    files: request.files.map(file => file.relativeName),
    revealToken: 'folder',
  }))
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, saveExportFile, saveExportFolder }
  vi.spyOn(exportApi, 'exportRasterBatch').mockImplementation(async (_doc, _page, scales) =>
    scales.map(scale => ({
      name: `Deck-画板@${scale}x.png`,
      blob: new Blob([Uint8Array.from([137, 80, 78, 71])], { type: 'image/png' }),
      backend: 'cpu' as const,
      width: 100 * scale,
      height: 80 * scale,
      scale,
    })))
  await mount(<ExportPanel editor={editor} onClose={() => {}} initialTarget="page" />)
  const artboardsLabel = [...document.querySelectorAll('label')].find(label => label.textContent?.includes('分别导出勾选的画板'))!
  const checkbox = artboardsLabel.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await act(async () => { checkbox.click() })
  const exportButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('导出 PNG 到文件夹'))!
  await act(async () => { exportButton.click() })
  await vi.waitFor(() => expect(saveExportFolder).toHaveBeenCalledTimes(1))
  const files = saveExportFolder.mock.calls[0][0].files
  expect(files).toHaveLength(6)
  expect(new Set(files.map(file => file.relativeName.normalize('NFC').toLowerCase())).size).toBe(6)
  expect(() => validateFolderExportFiles(files.map(file => ({ ...file, bytes: Uint8Array.from([1]) })))).not.toThrow()
  expect(document.querySelectorAll('.export-assets figure').length).toBe(6)
})

test('#4442 applying a preset clears stale indexed sketch export metadata and row options', () => {
  const doc = blank('Preset metadata')
  doc.schemaVersion = 10
  const rect = node('rectangle', 0, 0, 80, 60)
  rect.exportSettings = Array.from({ length: 5 }, (_, index) => ({
    id: uid(), format: 'png' as const, scale: 1, suffix: `row-${index}`,
  }))
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  applySketchExportPreset(doc, rect, 'android')
  setSketchExportAffixMode(doc, rect, 0, 'prefix')
  const staleFields = [
    { index: 0, fields: { namingScheme: 1, compression: 0.35, colorProfile: 'DISPLAY_P3', progressive: true, absoluteSize: 64, visibleScaleType: 1 } },
    { index: 1, fields: { namingScheme: 1, compression: 0.4, colorProfile: 'SRGB' } },
    { index: 2, fields: { compression: 0.5, saveForWeb: true, interlaced: true } },
    { index: 3, fields: { namingScheme: 1, compression: 0.6 } },
    { index: 4, fields: { namingScheme: 1, compression: 0.7 } },
  ]
  rect.bindings = { sketchExportFormatFields: JSON.stringify(staleFields) }
  const ios: ExportPreset = {
    id: 'ios-test', name: 'iOS', items: [
      { scale: 1, suffix: '', format: 'png', mode: 'suffix' },
      { scale: 2, suffix: '@2x', format: 'png', mode: 'suffix' },
      { scale: 3, suffix: '@3x', format: 'png', mode: 'suffix' },
    ],
  }
  applyExportPresetToNode(doc, rect, ios)
  expect(rect.exportSettings).toHaveLength(3)
  expect(rect.bindings?.sketchExportFormatFields).toBeUndefined()
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, string> }> | undefined
  expect(metadata?.[rect.id]?.bindings?.sketchExportFormatFields).toBeUndefined()
  for (let index = 0; index < 5; index += 1) {
    expect(readSketchExportAffixMode(doc, rect, index)).toBe('suffix')
    expect(readLayerExportOptions(doc, rect, index)).toMatchObject({
      jpegQuality: 100,
      colorProfile: 'DOCUMENT',
      progressiveJpeg: false,
      saveForWeb: false,
      interlacePng: false,
    })
  }
})

test('#4442 ExportPanel quick apply only edits document layers in selection scope', async () => {
  const { editor: current, doc } = basicEditor()
  const web: ExportPreset = {
    id: 'web-test', name: 'Web', items: [
      { scale: 1, suffix: '', format: 'png', mode: 'suffix' },
      { scale: 2, suffix: '@2x', format: 'png', mode: 'suffix' },
      { scale: 1, suffix: '', format: 'webp', mode: 'suffix' },
      { scale: 2, suffix: '@2x', format: 'webp', mode: 'suffix' },
    ],
  }
  exportPresetsPreference.createPreset(web.name, web.items)
  const created = exportPresetsPreference.getSnapshot().find(preset => preset.name === web.name)!
  const choosePreset = async (presetId: string) => {
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="快速应用导出预设"]')!.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="快速应用导出预设"] [role="option"][data-value="${presetId}"]`)!.click()
    })
  }
  await mount(<ExportPanel editor={current} onClose={() => {}} initialTarget="page" />)
  await choosePreset(created.id)
  expect(current.state.doc).toBe(doc)
  expect(current.state.version).toBe(0)
  expect(current.canUndo).toBe(false)

  const radios = [...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')]
  await act(async () => { radios[1].click() })
  await choosePreset(created.id)
  expect(current.state.version).toBeGreaterThan(0)
  const settings = current.state.doc.nodes[Object.keys(current.state.doc.nodes)[0]].exportSettings ?? []
  expect(settings.map(setting => setting.format)).toEqual(['png', 'png', 'webp', 'webp'])
  expect(settings.map(setting => setting.scale)).toEqual([1, 2, 1, 2])

  await act(async () => root?.unmount())
  root = null
  const assetsDoc = blank('Assets scope')
  assetsDoc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 40, 40)
  shape.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  assetsDoc.nodes[shape.id] = shape
  assetsDoc.pages[0].children = [shape.id]
  editor = new Editor(assetsDoc)
  editor.select([shape.id])
  await mount(<ExportPanel editor={editor} onClose={() => {}} initialTarget="assets" />)
  await vi.waitFor(() => expect(document.querySelector('[aria-label="全部资产"]')).toBeTruthy())
  expect(document.querySelector('[data-testid="export-panel-presets-card"]')).toBeNull()
  expect(document.querySelector('button[aria-label="快速应用导出预设"]')).toBeNull()
  expect(editor.state.version).toBe(0)
  expect(editor.state.doc.nodes[shape.id].exportSettings).toEqual([{ id: shape.exportSettings?.[0]?.id ?? '', format: 'png', scale: 1, suffix: '' }])
})

test('#4442 NodeExportPanel has one JPEG quality control per Sketch row and uses per-row values for export', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('Quality')
  doc.schemaVersion = 10
  const card = node('rectangle', 0, 0, 60, 40)
  card.name = 'Card'
  card.exportSettings = [
    { id: uid(), format: 'jpeg', scale: 1, suffix: '-a' },
    { id: uid(), format: 'jpeg', scale: 1, suffix: '-b' },
  ]
  doc.nodes[card.id] = card
  doc.pages[0].children = [card.id]
  const { setLayerExportOptions } = await import('./export-metadata')
  setLayerExportOptions(doc, card, 0, { jpegQuality: 30 })
  setLayerExportOptions(doc, card, 1, { jpegQuality: 85 })
  editor = new Editor(doc)
  const exportImage = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'Card.jpg',
    blob: new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/png' }),
    width: 60,
    height: 40,
  })
  await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[card.id]} figmaMode={false} />)
  expect(document.querySelectorAll('input[aria-label^="JPG 质量"]')).toHaveLength(2)
  expect(document.querySelector('input[aria-label="图层 JPEG 质量"]')).toBeNull()
  expect((document.querySelector<HTMLInputElement>('input[aria-label="JPG 质量 1"]')!).value).toBe('30')
  expect((document.querySelector<HTMLInputElement>('input[aria-label="JPG 质量 2"]')!).value).toBe('85')
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="导出选项 1"]')!.click()
  })
  expect(document.querySelector('[aria-label="预设 JPG 质量 1"]')).toBeNull()
  const generate = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '预览并导出此图层')!
  await act(async () => { generate.click() })
  await vi.waitFor(() => expect(exportImage).toHaveBeenCalledTimes(2))
  expect(exportImage.mock.calls.map(call => (call[7] as { jpegQuality?: number } | undefined)?.jpegQuality)).toEqual([30, 85])
  expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[card.id], 0).jpegQuality).toBe(30)
  expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[card.id], 1).jpegQuality).toBe(85)
})

test('#4442 Figma NodeExportPanel exposes a single quality control that matches export', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Figma quality')
  doc.schemaVersion = 10
  const card = node('rectangle', 0, 0, 60, 40)
  card.name = 'Card'
  card.exportSettings = [{ id: uid(), format: 'jpeg', scale: 1, suffix: '' }]
  doc.nodes[card.id] = card
  doc.pages[0].children = [card.id]
  editor = new Editor(doc)
  const exportImage = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'Card.jpg',
    blob: new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/jpeg' }),
    width: 60,
    height: 40,
  })
  await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[card.id]} figmaMode />)
  const quality = document.querySelector<HTMLInputElement>('input[aria-label="图层 JPEG 质量"]')!
  expect(quality).toBeTruthy()
  expect(document.querySelector('input[aria-label="JPG 质量 1"]')).toBeNull()
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
    setter.call(quality, '25')
    quality.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  expect(quality.value).toBe('25')
  expect(document.querySelector('.node-export-quality')?.textContent).toContain('25%')
  const exportButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '导出 Card')!
  await act(async () => { exportButton.click() })
  await vi.waitFor(() => expect(exportImage).toHaveBeenCalledTimes(1))
  expect(exportImage.mock.calls[0][7]).toMatchObject({ jpegQuality: 25 })
})

test('#4810 ExportLivePreview debounces rapid document changes into one export', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const { editor: current, doc } = basicEditor('Live debounce')
  const exportSpy = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'preview.png',
    blob: new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/png' }),
    width: 80,
    height: 60,
  })
  const priorWorker = (globalThis as { Worker?: unknown }).Worker
  const priorReader = (globalThis as { FileReader?: unknown }).FileReader
  ;(globalThis as { Worker?: unknown }).Worker = class {}
  ;(globalThis as { FileReader?: unknown }).FileReader = class {
    result: string | null = null
    onload: (() => void) | null = null
    abort() {}
    readAsDataURL() { this.result = 'data:image/png;base64,AA=='; this.onload?.() }
  }
  try {
    const render = (documentVersion = doc) => (
      <ExportLivePreview doc={documentVersion} pageId={documentVersion.pages[0].id}
        target={{ kind: 'page', padding: 0 }} scale={1} format="png" label={(_zh, en) => en} />
    )
    await mount(render())
    for (let index = 0; index < 8; index++) {
      await act(async () => {
        current.change('Preview edit', draft => { draft.name = `Live ${index}` })
        root!.render(render(current.state.doc))
        await new Promise(resolve => setTimeout(resolve, 10))
      })
    }
    expect(exportSpy).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(1), { timeout: 1500 })
    await new Promise(resolve => setTimeout(resolve, 220))
    expect(exportSpy).toHaveBeenCalledTimes(1)
  } finally {
    if (priorWorker === undefined) delete (globalThis as { Worker?: unknown }).Worker
    else (globalThis as { Worker?: unknown }).Worker = priorWorker
    if (priorReader === undefined) delete (globalThis as { FileReader?: unknown }).FileReader
    else (globalThis as { FileReader?: unknown }).FileReader = priorReader
  }
})
