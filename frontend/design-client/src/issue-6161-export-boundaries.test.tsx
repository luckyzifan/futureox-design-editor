// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { defaultColorSettings } from './color'
import { Editor } from './engine'
import * as exportApi from './export'
import { formatLayerExportPath } from './export-metadata'
import { exportFileName, safeAssetRelativePath, truncateExportStem, uniqueExportPath, utf8ByteLength } from './export-names'
import { encodeLossyWebpFromPng, transcodePngBlob } from './export-transcode'
import { ExportPanel } from './ExportPanel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { buildMultiSelectionExportFiles } from './multi-selection-export'
import { installTestGlobals } from './test-dom'
// @ts-expect-error desktop host module has no TypeScript declarations
import { validateExportFilename, validateExportRelativePath, validateFolderExportFiles } from '../../design-desktop/src/export-save.mjs'

const roots: Root[] = []
const editors: Editor[] = []

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:issue-6161')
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

async function mount(element: React.ReactElement) {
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

async function choose(triggerLabel: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${triggerLabel}"]`)
  expect(trigger).not.toBeNull()
  await act(async () => { trigger?.click() })
  const option = document.querySelector<HTMLButtonElement>(
    `[role="listbox"][aria-label="${triggerLabel}"] [role="option"][data-value="${value}"]`,
  )
  expect(option).not.toBeNull()
  await act(async () => { option?.click() })
}

function pngChunk(type: string, data: readonly number[]) {
  const out = new Uint8Array(12 + data.length)
  new DataView(out.buffer).setUint32(0, data.length, false)
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i)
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

test('#6161 UTF-8 byte bounds truncate CJK layer names consistently for the renderer and host', () => {
  const name = '中'.repeat(100)
  const flat = exportFileName(name, 'png', '@2x')
  expect(utf8ByteLength(flat)).toBeLessThanOrEqual(180)
  expect(flat.endsWith('@2x.png')).toBe(true)
  expect(safeAssetRelativePath(flat)).toBe(true)
  expect(validateExportFilename(flat)).toEqual({ name: flat, ext: 'png' })

  const layerPath = formatLayerExportPath(name, { format: 'png', scale: 2, suffix: '@2x' })
  expect(utf8ByteLength(layerPath)).toBeLessThanOrEqual(200)
  const leaf = layerPath.split('/').at(-1) ?? ''
  expect(utf8ByteLength(leaf)).toBeLessThanOrEqual(180)
  expect(safeAssetRelativePath(layerPath)).toBe(true)
  expect(validateExportRelativePath(layerPath).name).toBe(layerPath)
  expect(validateFolderExportFiles([{ relativeName: layerPath, bytes: Uint8Array.from([1]) }])).toHaveLength(1)

  const used = new Set<string>()
  const first = uniqueExportPath(flat, used)
  const duplicate = uniqueExportPath(flat, used)
  expect(first).toBe(flat)
  expect(duplicate).not.toBe(first)
  expect(utf8ByteLength(duplicate)).toBeLessThanOrEqual(180)
  expect(safeAssetRelativePath(duplicate)).toBe(true)
  expect(truncateExportStem(name, 10)).toBe('中'.repeat(3))
})

test('#6161 Display P3 document default sRGB export sends explicit sRGB and lossy WebP still fails closed on P3 bytes', async () => {
  const doc = blank('P3 defaults')
  doc.schemaVersion = 10
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  const shape = node('rectangle', 0, 0, 20, 20)
  shape.fills = [paint('color(display-p3 1 0 0)')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = editorFor(doc)
  editor.select([shape.id])
  installTestGlobals({ Worker: class {} })

  const imageSpy = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'preview.png',
    blob: new Blob([pngWithCicp(1, 13)], { type: 'image/png' }),
    backend: 'cpu',
    width: 20,
    height: 20,
    scale: 1,
  })
  const p3Png = pngWithCicp(12, 13)
  const rasterSpy = vi.spyOn(exportApi, 'exportRasterBatch').mockResolvedValue([{
    name: 'Shape@1x.png',
    blob: new Blob([p3Png], { type: 'image/png' }),
    backend: 'cpu',
    width: 20,
    height: 20,
    scale: 1,
  }])
  await mount(<ExportPanel editor={editor} onClose={() => {}} />)
  await vi.waitFor(() => expect(imageSpy).toHaveBeenCalled())
  expect(imageSpy.mock.calls.at(-1)?.[4]).toEqual({ space: 'srgb', toneMap: 'clip' })

  await choose('导出图像格式', 'webp')
  const lossless = document.querySelector<HTMLInputElement>('input[aria-label="WebP 无损编码"]')
  expect(lossless).not.toBeNull()
  await act(async () => { lossless?.click() })
  const generate = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === '生成 WEBP')
  expect(generate).toBeTruthy()
  await act(async () => { generate?.click() })
  await vi.waitFor(() => expect(rasterSpy).toHaveBeenCalled())
  expect(rasterSpy.mock.calls.at(-1)?.[4]).toEqual({ space: 'srgb', toneMap: 'clip' })
  await vi.waitFor(() => {
    expect(document.querySelector('.dialog-footer [role="status"]')?.textContent).toMatch(/有损 WebP.*Display P3/)
  })
})

test('#6161 transcode helpers fail closed when a caller declares sRGB but the PNG carries Display P3 cICP', async () => {
  const p3Png = pngWithCicp(12, 13)
  await expect(transcodePngBlob(new Blob([p3Png]), 'webp', 1, {
    webpLossless: false,
    webpQuality: 75,
    colorSpace: 'srgb',
  })).rejects.toThrow(/有损 WebP.*Display P3/)
  await expect(encodeLossyWebpFromPng(new Blob([p3Png]), 75, 'srgb')).rejects.toThrow(/Display P3/)
})

test('#6161 multi-selection export rejects duplicate and directory/file prefix conflicts before rasterizing', async () => {
  const doc = blank('conflicts')
  doc.schemaVersion = 10
  const first = node('rectangle', 0, 0, 10, 10)
  const second = node('rectangle', 20, 0, 10, 10)
  first.name = 'icons'
  second.name = 'icons.png/home'
  first.exportSettings = [{ id: 'first', format: 'png', scale: 1, suffix: '' }]
  second.exportSettings = [{ id: 'second', format: 'png', scale: 1, suffix: '' }]
  doc.nodes[first.id] = first
  doc.nodes[second.id] = second
  doc.pages[0].children = [first.id, second.id]
  const exportImage = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'unused.png',
    blob: new Blob(['png'], { type: 'image/png' }),
    width: 10,
    height: 10,
    scale: 1,
  })
  const pageId = doc.pages[0].id
  await expect(buildMultiSelectionExportFiles(doc, pageId, [first.id, second.id], {
    figmaMode: false,
    encoding: '',
  })).rejects.toThrow(/同名/)
  expect(exportImage).not.toHaveBeenCalled()

  first.name = 'Card'
  second.name = 'card'
  await expect(buildMultiSelectionExportFiles(doc, pageId, [first.id, second.id], {
    figmaMode: false,
    encoding: '',
  })).rejects.toThrow(/同名/)
  expect(exportImage).not.toHaveBeenCalled()
})

test('#6161 All Assets ZIP default name folds repeated dots so the host accepts it', async () => {
  const doc = blank('v1..2')
  doc.schemaVersion = 10
  const rect = node('rectangle', 0, 0, 20, 20)
  rect.name = 'Card'
  rect.exportSettings = [{ id: 'p1', format: 'png', scale: 1, suffix: '' }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = editorFor(doc)
  const encode = vi.fn(async () => ({ bytes: Uint8Array.from([137, 80, 78, 71]), width: 20, height: 20 }))
  await mount(<AllAssetsExport editor={editor} encode={encode} />)
  const run = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === '导出所选预设')
  expect(run).toBeTruthy()
  await act(async () => { run?.click() })
  await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => {
    expect([...document.querySelectorAll<HTMLAnchorElement>('a[download]')]
      .some(item => item.getAttribute('download')?.endsWith('-assets.zip'))).toBe(true)
  })
  const anchor = [...document.querySelectorAll<HTMLAnchorElement>('a[download]')]
    .find(item => item.getAttribute('download')?.endsWith('-assets.zip'))
  expect(anchor?.getAttribute('download')).toBe('v1.2-assets.zip')
  expect(() => validateExportFilename('v1.2-assets.zip')).not.toThrow()
})
