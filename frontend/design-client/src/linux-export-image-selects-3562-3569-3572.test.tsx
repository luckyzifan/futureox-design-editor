// @vitest-environment jsdom
// Regression coverage for Linux export-image listboxes (#3562-#3569, #3572):
// format, PNG rendering reference, color space, color depth, and SVG text mode,
// coordinate precision and compression use the in-app AppSelect listbox inside
// the export dialog in both Figma and Sketch layouts instead of OS-native
// <select> popups, keep option order/labels/copy, and still change the export.
//
// jsdom/DOM contracts plus real SVG encoding only: no Linux Electron visual run.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { gunzipSync } from 'fflate'
import { afterEach, expect, test, vi } from 'vitest'
import * as exportApi from './export'
import { ExportPanel } from './ExportPanel'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function mountEditor(shapeKind: 'rectangle' | 'text' = 'rectangle') {
  const doc = blank('Export selects')
  const shape = shapeKind === 'text'
    ? node('text', 0, 0, 100.12345, 80.12345)
    : node('rectangle', 0, 0, 60, 40)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
}

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

const dialog = () => host!.querySelector<HTMLElement>('[role="dialog"]')!

function trigger(label: string) {
  const button = dialog().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(button, `${label} trigger`).not.toBeNull()
  expect(button!.getAttribute('role')).toBe('combobox')
  expect(dialog().querySelector(`select[aria-label="${label}"]`), `${label} native select`).toBeNull()
  return button!
}

function labelOf(controlLabel: string) {
  return trigger(controlLabel).querySelector('.app-select-label')?.textContent ?? ''
}

async function openMenu(controlLabel: string) {
  await act(async () => { trigger(controlLabel).click() })
  const menu = dialog().querySelector<HTMLElement>(`[role="listbox"][aria-label="${controlLabel}"]`)
  expect(menu, `${controlLabel} listbox`).not.toBeNull()
  expect(menu!.className).toContain('app-select-menu')
  expect(menu!.closest('[role="dialog"]')).toBe(dialog())
  return menu!
}

function options(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
}

async function choose(controlLabel: string, value: string) {
  const menu = await openMenu(controlLabel)
  const option = menu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option, `${controlLabel}=${value} option`).not.toBeNull()
  await act(async () => { option!.click() })
  expect(dialog().querySelector(`[role="listbox"][aria-label="${controlLabel}"]`)).toBeNull()
}

test('#3562-#3565 format, rendering reference, color space and color depth are app listboxes in both layouts and drive the export request', async () => {
  // Exercise menu order on a host reporting AVIF capability; jsdom cannot encode it.
  vi.spyOn(exportApi, 'supportsAvifEncode').mockReturnValue(true)
  mountEditor()
  let objects = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:export-${++objects}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const rasterSpy = vi.spyOn(exportApi, 'exportRasterBatch').mockImplementation(async () => ([{
    name: 'Export selects@1x.png',
    blob: new Blob(['png']),
    width: 60,
    height: 40,
    scale: 1,
    backend: 'cpu',
  }]))

  for (const uiMode of ['sketch', 'figma'] as const) {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    root!.render(<ExportPanel key={uiMode} editor={editor!} onClose={() => {}} />)
    await flush()
    rasterSpy.mockClear()

    // The selection-target PNG dialog has no native select for these controls.
    expect(dialog().querySelectorAll('select')).toHaveLength(0)

    const formatMenu = await openMenu('导出图像格式')
    expect(options(formatMenu).map(option => option.dataset.value)).toEqual([
      'png', 'jpeg', 'webp', 'avif', 'svg', 'pdf-vector', 'pdf', 'tiff', 'heic', 'fig', 'sketch', 'fd',
    ])
    expect(options(formatMenu).map(option => option.textContent)).toEqual([
      'PNG', 'JPEG', 'WebP（无损 / 有损）', 'AVIF', 'SVG / SVGZ（矢量）', 'PDF（矢量）',
      'PDF（精确位图）', 'TIFF', 'HEIC', 'Figma（原生 .fig）', 'Sketch（可编辑）', 'Futureox Design（无损 .fd）',
    ])
    expect(options(formatMenu)[0].getAttribute('aria-selected')).toBe('true')
    expect(options(formatMenu).find(option => option.dataset.value === 'sketch')?.disabled).toBe(false)
    await act(async () => { options(formatMenu)[0].click() })
    expect(labelOf('导出图像格式')).toBe('PNG')

    const referenceMenu = await openMenu('PNG 渲染参考')
    expect(options(referenceMenu).map(option => option.dataset.value)).toEqual(['document', 'browser'])
    expect(options(referenceMenu).map(option => option.textContent)).toEqual(['跟随文档', 'Figma 浏览器导出'])
    expect(options(referenceMenu)[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => { options(referenceMenu)[1].click() })
    expect(labelOf('PNG 渲染参考')).toBe('Figma 浏览器导出')
    // Color depth only applies to the document rendering reference.
    expect(dialog().querySelector('button[aria-label="导出色深"]')).toBeNull()
    await choose('PNG 渲染参考', 'document')
    expect(labelOf('PNG 渲染参考')).toBe('跟随文档')

    const gamutMenu = await openMenu('导出色彩空间')
    expect(options(gamutMenu).map(option => option.dataset.value)).toEqual(['srgb', 'display-p3'])
    expect(options(gamutMenu).map(option => option.textContent)).toEqual(['sRGB', 'Display P3'])
    expect(options(gamutMenu)[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => { options(gamutMenu)[1].click() })
    expect(labelOf('导出色彩空间')).toBe('Display P3')

    const depthMenu = await openMenu('导出色深')
    expect(options(depthMenu).map(option => option.dataset.value)).toEqual(['8', '16'])
    expect(options(depthMenu).map(option => option.textContent)).toEqual(['8-bit', '16-bit'])
    expect(options(depthMenu)[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => { options(depthMenu)[1].click() })
    expect(labelOf('导出色深')).toBe('16-bit')

    // Font 1: browser rendering reference suppresses depth, P3 gamut is forwarded.
    await choose('PNG 渲染参考', 'browser')
    await act(async () => {
      [...dialog().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '生成 PNG')!.click()
    })
    await vi.waitFor(() => expect(rasterSpy).toHaveBeenCalledTimes(1))
    let args = rasterSpy.mock.calls.at(-1)!
    expect(args[4]).toEqual({ space: 'display-p3', toneMap: 'clip' })
    expect(args[6]).toBe('png')
    expect(args[8]).toBe('browser')
    expect(args[9]).toBeUndefined()

    // Font 2: document reference forwards the chosen 16-bit depth instead.
    await choose('PNG 渲染参考', 'document')
    expect(labelOf('导出色深')).toBe('16-bit')
    await act(async () => {
      [...dialog().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '生成 PNG')!.click()
    })
    await vi.waitFor(() => expect(rasterSpy).toHaveBeenCalledTimes(2))
    args = rasterSpy.mock.calls.at(-1)!
    expect(args[4]).toEqual({ space: 'display-p3', toneMap: 'clip' })
    expect(args[8]).toBeUndefined()
    expect(args[9]).toBe(16)
  }
})

test('#3566-#3569 #3572 SVG text mode, coordinate precision and compression are app listboxes in both layouts and change the exported SVG', async () => {
  mountEditor('text')
  let blobs: Blob[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    blobs.push(blob as Blob)
    return `blob:svg-${blobs.length}`
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})

  for (const uiMode of ['sketch', 'figma'] as const) {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    blobs = []
    await act(async () => root!.render(<ExportPanel key={uiMode} editor={editor!} onClose={() => {}} />))
    await flush()
    expect(dialog().querySelectorAll('select')).toHaveLength(0)

    await choose('导出图像格式', 'svg')
    expect(labelOf('导出图像格式')).toBe('SVG / SVGZ（矢量）')
    // SVG options fieldset in selection mode still has no native selects.
    const svgFieldset = [...dialog().querySelectorAll('fieldset')]
      .find(fieldset => fieldset.querySelector('legend')?.textContent === 'SVG 矢量选项')!
    expect(svgFieldset).toBeTruthy()
    expect(svgFieldset.querySelectorAll('select')).toHaveLength(0)

    const textModeMenu = await openMenu('SVG 文字模式')
    expect(options(textModeMenu).map(option => option.dataset.value)).toEqual(['outlines', 'editable'])
    expect(options(textModeMenu).map(option => option.textContent)).toEqual([
      '轮廓（保持外观）', '可编辑文字（需要对应字体）',
    ])
    expect(options(textModeMenu)[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => { options(textModeMenu)[1].click() })
    expect(labelOf('SVG 文字模式')).toBe('可编辑文字（需要对应字体）')

    const precisionMenu = await openMenu('SVG 坐标精度')
    expect(options(precisionMenu).map(option => option.dataset.value)).toEqual(['', '0', '1', '2', '3', '4', '5', '6', '7', '8'])
    expect(options(precisionMenu).map(option => option.textContent)).toEqual([
      '保留原始精度',
      '0 位小数（有损）', '1 位小数（有损）', '2 位小数（有损）', '3 位小数（有损）',
      '4 位小数（有损）', '5 位小数（有损）', '6 位小数（有损）', '7 位小数（有损）', '8 位小数（有损）',
    ])
    expect(options(precisionMenu)[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => { precisionMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="2"]')!.click() })
    expect(labelOf('SVG 坐标精度')).toBe('2 位小数（有损）')

    const compressionMenu = await openMenu('SVG 压缩')
    expect(options(compressionMenu).map(option => option.dataset.value)).toEqual(['none', 'gzip'])
    expect(options(compressionMenu).map(option => option.textContent)).toEqual([
      '无（.svg）', '无损 gzip（.svgz）',
    ])
    expect(options(compressionMenu)[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => { options(compressionMenu)[1].click() })
    expect(labelOf('SVG 压缩')).toBe('无损 gzip（.svgz）')

    await act(async () => {
      [...dialog().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '生成 SVG')!.click()
    })
    await act(async () => { await vi.waitFor(() => expect(blobs).toHaveLength(1)) })
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(reader.error)
      reader.readAsArrayBuffer(blobs[0])
    })
    const content = new TextDecoder().decode(gunzipSync(new Uint8Array(bytes)))
    expect(content).toContain('<text ')
    expect(content).toContain('data-editable-text="1"')
    expect(content).toContain('width="100.12"')
    expect(dialog().querySelector<HTMLAnchorElement>('.export-assets a')?.download).toMatch(/\.svgz$/)
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain('无损 gzip 压缩')
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain('有损舍入')
  }
})

test('#3727 page export format is an in-app AppSelect listbox in both layouts and allows Sketch without a selection', async () => {
  // Exercise menu order on a host reporting AVIF capability; jsdom cannot encode it.
  vi.spyOn(exportApi, 'supportsAvifEncode').mockReturnValue(true)
  mountEditor()
  editor!.select([])

  for (const uiMode of ['figma', 'sketch'] as const) {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    await act(async () => root!.render(<ExportPanel key={`page-${uiMode}`} editor={editor!} onClose={() => {}} />))
    await flush()

    // The page target has no native <select> for the format control.
    expect(dialog().querySelectorAll('select')).toHaveLength(0)
    expect(dialog().querySelector('select[aria-label="导出图像格式"]')).toBeNull()
    expect(dialog().querySelector<HTMLInputElement>('input[name="export-target"]:checked')?.closest('label')?.textContent).toContain('整页')
    expect(dialog().querySelector('input[aria-label="页面留白"]')).not.toBeNull()
    expect(labelOf('导出图像格式')).toBe('PNG')

    const formatMenu = await openMenu('导出图像格式')
    expect(formatMenu.className).toContain('app-select-menu')
    expect(formatMenu.closest('[role="dialog"]')).toBe(dialog())
    expect(options(formatMenu).map(option => option.dataset.value)).toEqual([
      'png', 'jpeg', 'webp', 'avif', 'svg', 'pdf-vector', 'pdf', 'tiff', 'heic', 'fig', 'sketch', 'fd',
    ])
    expect(options(formatMenu).map(option => option.textContent)).toEqual([
      'PNG', 'JPEG', 'WebP（无损 / 有损）', 'AVIF', 'SVG / SVGZ（矢量）', 'PDF（矢量）',
      'PDF（精确位图）', 'TIFF', 'HEIC', 'Figma（原生 .fig）', 'Sketch（可编辑）', 'Futureox Design（无损 .fd）',
    ])
    expect(options(formatMenu)[0].getAttribute('aria-selected')).toBe('true')
    expect(options(formatMenu).find(option => option.dataset.value === 'sketch')?.disabled).toBe(false)
    await act(async () => { options(formatMenu).find(option => option.dataset.value === 'jpeg')!.click() })
    expect(dialog().querySelector('[role="listbox"][aria-label="导出图像格式"]')).toBeNull()
    expect(labelOf('导出图像格式')).toBe('JPEG')
  }
})

test('#5942 vector PDF keeps the color space listbox and forwards explicit sRGB/Display P3', async () => {
  mountEditor()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:vector-pdf')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const vectorSpy = vi.spyOn(exportApi, 'exportPdfVector').mockResolvedValue({
    name: 'Export selects.pdf',
    blob: new Blob(['%PDF-1.7']),
    width: 60,
    height: 40,
    scale: 1,
    vector: true,
  })
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  await act(async () => { root!.render(<ExportPanel editor={editor!} onClose={() => {}} />) })
  await flush()
  await choose('导出图像格式', 'pdf-vector')
  expect(labelOf('导出色彩空间')).toBe('sRGB')
  await choose('导出色彩空间', 'display-p3')
  expect(labelOf('导出色彩空间')).toBe('Display P3')
  const generate = async () => {
    await act(async () => {
      [...dialog().querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.textContent === '生成 PDF（矢量）')!.click()
    })
  }
  await generate()
  await vi.waitFor(() => expect(vectorSpy).toHaveBeenCalledTimes(1))
  expect(vectorSpy.mock.calls[0][4]).toEqual({ space: 'display-p3', toneMap: 'clip' })

  await choose('导出色彩空间', 'srgb')
  await generate()
  await vi.waitFor(() => expect(vectorSpy).toHaveBeenCalledTimes(2))
  expect(vectorSpy.mock.calls[1][4]).toEqual({ space: 'srgb', toneMap: 'clip' })
})

test('English export-image listbox labels and option order stay intact', async () => {
  // Exercise menu order on a host reporting AVIF capability; jsdom cannot encode it.
  vi.spyOn(exportApi, 'supportsAvifEncode').mockReturnValue(true)
  mountEditor()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  await act(async () => root!.render(<ExportPanel editor={editor!} onClose={() => {}} />))
  await flush()
  expect(labelOf('Export image format')).toBe('PNG')
  expect(labelOf('PNG rendering reference')).toBe('Document setting')
  expect(labelOf('Export color space')).toBe('sRGB')
  expect(labelOf('Export color depth')).toBe('8-bit')

  const formatMenu = await openMenu('Export image format')
  expect(options(formatMenu).map(option => option.textContent)).toEqual([
    'PNG', 'JPEG', 'WebP (lossless / lossy)', 'AVIF', 'SVG / SVGZ (vector)', 'PDF (vector)',
    'PDF (exact bitmap)', 'TIFF', 'HEIC', 'Figma (native .fig)', 'Sketch (editable)', 'Futureox Design (lossless .fd)',
  ])
  await act(async () => { options(formatMenu)[4].click() })

  expect(labelOf('SVG text mode')).toBe('Outlines (keep appearance)')
  expect(labelOf('SVG coordinate precision')).toBe('Keep original precision')
  expect(labelOf('SVG compression')).toBe('None (.svg)')
  const precisionMenu = await openMenu('SVG coordinate precision')
  expect(options(precisionMenu).map(option => option.textContent)).toEqual([
    'Keep original precision',
    '0 decimal places (lossy)', '1 decimal places (lossy)', '2 decimal places (lossy)', '3 decimal places (lossy)',
    '4 decimal places (lossy)', '5 decimal places (lossy)', '6 decimal places (lossy)', '7 decimal places (lossy)',
    '8 decimal places (lossy)',
  ])
  await act(async () => { options(precisionMenu)[0].click() })
  const compressionMenu = await openMenu('SVG compression')
  expect(options(compressionMenu).map(option => option.textContent)).toEqual(['None (.svg)', 'Lossless gzip (.svgz)'])
  await act(async () => { options(compressionMenu)[0].click() })
  const textModeMenu = await openMenu('SVG text mode')
  expect(options(textModeMenu).map(option => option.textContent)).toEqual([
    'Outlines (keep appearance)', 'Editable text (needs the font)',
  ])
  await act(async () => { options(textModeMenu)[0].click() })
})

test('Both layouts hide AVIF in image export when host encoding is unavailable',async()=>{
  vi.spyOn(exportApi,'supportsAvifEncode').mockReturnValue(false)
  mountEditor()
  for(const uiMode of ['figma','sketch'] as const){
    interfacePreference.set({locale:'zh-CN',uiMode})
    await act(async()=>root!.render(<ExportPanel key={uiMode} editor={editor!} onClose={()=>{}}/>))
    await flush()
    const menu=await openMenu('导出图像格式')
    expect(options(menu).map(option=>option.dataset.value)).toEqual([
      'png','jpeg','webp','svg','pdf-vector','pdf','tiff','heic','fig','sketch','fd',
    ])
    await act(async()=>options(menu)[0].click())
  }
})
