// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { encodeAllAssetTask } from './all-assets-run'
import { planAllAssets } from './all-assets-plan'
import { Editor } from './engine'
import * as exportApi from './export'
import { encodePngBytesToAvifBlob, type ExportSession } from './export'
import { buildLayerDragExportFiles } from './export-drag'
import { setLayerExportOptions, sliceExportTarget, type ExportTarget } from './export-metadata'
import {
  detectPngColorSpaceTag,
  encodeLossyWebpFromPng,
  transcodePngBlob,
} from './export-transcode'
import { ExportPanel } from './ExportPanel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { installTestGlobals } from './test-dom'

const roots: Root[] = []
const editors: Editor[] = []

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:issue-4441')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount() })
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

async function mount(element: ReturnType<typeof ExportPanel> | ReturnType<typeof AllAssetsExport>) {
  const root = createRoot(document.getElementById('root')!)
  roots.push(root)
  await act(async () => { root.render(element) })
  return root
}

function editorFor(doc: ReturnType<typeof blank>) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function pngChunk(type: string, data: readonly number[]) {
  const out = new Uint8Array(12 + data.length)
  new DataView(out.buffer).setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  return out
}

function pngWithCicp(primaries: number, transfer: number) {
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const cicp = pngChunk('cICP', [primaries, transfer, 0, 1])
  const out = new Uint8Array(signature.length + cicp.length)
  out.set(signature)
  out.set(cicp, signature.length)
  return out
}

async function choose(triggerLabel: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${triggerLabel}"]`)
  expect(trigger, `${triggerLabel} trigger`).not.toBeNull()
  await act(async () => { trigger!.click() })
  const option = document.querySelector<HTMLButtonElement>(
    `[role="listbox"][aria-label="${triggerLabel}"] [role="option"][data-value="${value}"]`,
  )
  expect(option, `${triggerLabel}=${value} option`).not.toBeNull()
  await act(async () => { option!.click() })
}

test('#4441 rotated canvas slice keeps its transform in live preview and generated export', async () => {
  const doc = blank('Rotated slice')
  doc.schemaVersion = 10
  const slice = node('slice', 0, 0, 80, 40)
  slice.name = 'Rotated slice'
  slice.transform = [0, 1, -1, 0, 240, 160]
  doc.nodes[slice.id] = slice
  doc.pages[0].children = [slice.id]
  const editor = editorFor(doc)
  installTestGlobals({ Worker: class {} })
  const imageSpy = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'preview.png',
    blob: new Blob(['png'], { type: 'image/png' }),
    backend: 'cpu',
    width: 80,
    height: 40,
    scale: 1,
  })
  const rasterSpy = vi.spyOn(exportApi, 'exportRasterBatch').mockResolvedValue([{
    name: 'Rotated slice@1x.png',
    blob: new Blob(['png'], { type: 'image/png' }),
    backend: 'cpu',
    width: 80,
    height: 40,
    scale: 1,
  }])
  await mount(<ExportPanel editor={editor} onClose={() => {}} />)

  const radios = [...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')]
  await act(async () => { radios[2].click() })
  const sliceTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="选择画布切片"]')!
  expect(sliceTrigger).not.toBeNull()
  await act(async () => { sliceTrigger.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="选择画布切片"] [role="option"][data-value="${slice.id}"]`)!.click()
  })
  const sourceTarget = sliceExportTarget(editor.state.doc, slice.id)
  expect(sourceTarget).toEqual({
    kind: 'slice',
    bounds: { x: 0, y: 0, width: 80, height: 40 },
    transform: [0, 1, -1, 0, 240, 160],
  })
  const region = (label: string) =>
    document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.value
  expect(region('切片 x')).toBe('0')
  expect(region('切片 y')).toBe('0')
  expect(region('切片 width')).toBe('80')
  expect(region('切片 height')).toBe('40')

  await vi.waitFor(() => expect(imageSpy).toHaveBeenCalled())
  const previewTarget = imageSpy.mock.calls.at(-1)?.[6] as ExportTarget | undefined
  expect(previewTarget).toMatchObject({
    kind: 'slice',
    bounds: { x: 0, y: 0, width: 80, height: 40 },
    transform: [0, 1, -1, 0, 240, 160],
  })

  const generate = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === '生成 PNG')!
  expect(generate).toBeTruthy()
  await act(async () => { generate.click() })
  await vi.waitFor(() => expect(rasterSpy).toHaveBeenCalled())
  expect(rasterSpy.mock.calls.at(-1)?.[3]).toMatchObject({
    kind: 'slice',
    bounds: { x: 0, y: 0, width: 80, height: 40 },
    transform: [0, 1, -1, 0, 240, 160],
  })
})

test('#4441 AllAssetsExport offers Display P3 for unmanaged documents and forwards the encoding', async () => {
  const doc = blank('Unmanaged assets')
  doc.schemaVersion = 10
  const rect = node('rectangle', 0, 0, 20, 20)
  rect.name = 'Card'
  rect.exportSettings = [{ id: 'p3-preset', format: 'png', scale: 1, suffix: '' }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = editorFor(doc)
  const encodings: string[] = []
  const encode = vi.fn(async (
    _task: unknown,
    _document: unknown,
    _signal: AbortSignal,
    encoding: 'srgb' | 'display-p3' | '',
  ) => {
    encodings.push(encoding)
    return { bytes: new Uint8Array([137, 80, 78, 71]), width: 20, height: 20 }
  })
  await mount(<AllAssetsExport editor={editor} encode={encode} />)
  expect(document.querySelector('button[aria-label="全部资产输出编码"]')).not.toBeNull()
  await choose('全部资产输出编码', 'display-p3')
  const run = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === '导出所选预设')!
  await act(async () => { run.click() })
  await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(1))
  expect(encodings).toEqual(['display-p3'])
})

test('#4441 Display P3 lossy WebP, Save for Web and AVIF fail closed instead of clamping to sRGB', async () => {
  const p3Png = pngWithCicp(12, 13)
  const srgbPng = pngWithCicp(1, 13)
  expect(detectPngColorSpaceTag(p3Png)).toBe('display-p3')
  expect(detectPngColorSpaceTag(srgbPng)).toBe('srgb')
  expect(detectPngColorSpaceTag(new Uint8Array([1, 2, 3]))).toBeUndefined()

  await expect(encodeLossyWebpFromPng(new Blob([p3Png]), 75)).rejects.toThrow(/Display P3/)
  await expect(transcodePngBlob(new Blob([p3Png]), 'webp', 1, {
    webpLossless: false,
    webpQuality: 75,
  })).rejects.toThrow(/有损 WebP.*Display P3/)
  await expect(transcodePngBlob(new Blob([new Uint8Array([1, 2, 3])]), 'webp', 1, {
    webpLossless: false,
    webpQuality: 75,
    colorSpace: 'display-p3',
  })).rejects.toThrow(/有损 WebP.*Display P3/)
  await expect(transcodePngBlob(new Blob([p3Png]), 'webp', 1, {
    saveForWeb: true,
  })).rejects.toThrow(/保存为 Web/)
  await expect(encodePngBytesToAvifBlob(p3Png)).rejects.toThrow(/AVIF.*Display P3/)

  let avifSrgbMessage = ''
  try { await encodePngBytesToAvifBlob(srgbPng) } catch (error) {
    avifSrgbMessage = error instanceof Error ? error.message : String(error)
  }
  expect(avifSrgbMessage).not.toContain('Display P3')

  const doc = blank('P3 avif')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 20, 20)
  shape.fills = [paint('#ff0000')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  await expect(exportApi.exportImage(
    doc,
    doc.pages[0].id,
    'avif',
    1,
    { space: 'display-p3', toneMap: 'clip' },
    undefined,
    { kind: 'selection', nodeIds: [shape.id] },
  )).rejects.toThrow(/AVIF.*Display P3/)
})

test('#4441 ExportPanel lossy WebP with Display P3 reports the fail-closed error instead of claiming ICC', async () => {
  const doc = blank('P3 lossy webp')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 20, 20)
  shape.fills = [paint('#ff0000')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = editorFor(doc)
  editor.select([shape.id])
  const rasterSpy = vi.spyOn(exportApi, 'exportRasterBatch').mockResolvedValue([{
    name: 'Shape@1x.png',
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    backend: 'cpu',
    width: 20,
    height: 20,
    scale: 1,
  }])
  await mount(<ExportPanel editor={editor} onClose={() => {}} />)
  await choose('导出图像格式', 'webp')
  await choose('导出色彩空间', 'display-p3')
  const lossless = document.querySelector<HTMLInputElement>('input[aria-label="WebP 无损编码"]')!
  await act(async () => { lossless.click() })
  const generate = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === '生成 WEBP')!
  expect(generate).toBeTruthy()
  await act(async () => { generate.click() })
  await vi.waitFor(() => expect(rasterSpy).toHaveBeenCalled())
  await vi.waitFor(() => {
    expect(document.querySelector('.dialog-footer [role="status"]')?.textContent).toMatch(/有损 WebP.*Display P3/)
  })
  expect(document.body.textContent).toContain('有损 WebP 与 AVIF')
  expect(document.body.textContent).not.toContain('WebP 当前为无损 VP8L 编码，保留完整透明度与 Display P3 ICC')
})

test('#4441 unmanaged Display P3 presets forward P3 through drag-out and All Assets row encoding', async () => {
  const doc = blank('Unmanaged row P3')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 20, 20)
  shape.fills = [paint('#ff0000')]
  shape.exportSettings = [{ id: 'p3-row', format: 'png', scale: 1, suffix: '' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  setLayerExportOptions(doc, shape, 0, { colorProfile: 'DISPLAY_P3' })
  const pageId = doc.pages[0].id

  const exported = {
    name: 'row@1x.png',
    blob: {
      type: 'image/png',
      size: 3,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    } as unknown as Blob,
    backend: 'cpu' as const,
    width: 20,
    height: 20,
    scale: 1,
  }
  const imageSpy = vi.spyOn(exportApi, 'exportImage').mockResolvedValue(exported)
  const dragged = await buildLayerDragExportFiles(doc, pageId, [shape.id])
  expect(dragged.files).toHaveLength(1)
  expect(imageSpy.mock.calls.at(-1)?.[4]).toEqual({ space: 'display-p3', toneMap: 'clip' })
  imageSpy.mockRestore()

  const sessionOutputs: unknown[] = []
  const session = {
    exportImage: vi.fn(async (
      _pageId: string,
      _format: unknown,
      _scale: number,
      colorOutput: unknown,
    ) => {
      sessionOutputs.push(colorOutput)
      return exported
    }),
    exportPdfVector: vi.fn(),
    exportRasterBatch: vi.fn(),
    dispose: vi.fn(),
  } as unknown as ExportSession
  const plan = planAllAssets(doc, { scope: 'page', pageId, revision: 1 })
  expect(plan.tasks).toHaveLength(1)
  const encoded = await encodeAllAssetTask(plan.tasks[0], doc, new AbortController().signal, '', session)
  expect(encoded.bytes.byteLength).toBeGreaterThan(0)
  expect(sessionOutputs).toEqual([{ space: 'display-p3', toneMap: 'clip' }])
})
