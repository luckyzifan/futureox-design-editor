// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { ExportPanel } from './ExportPanel'
import { NodeExportPanel } from './NodeExportPanel'
import { AllAssetsExport } from './AllAssetsExport'
import * as exportApi from './export'
import {
  readSliceBackgroundColor,
  readSliceExportGroupContentsOnly,
  setSliceBackgroundColor,
  setSliceExportGroupContentsOnly,
  sliceExportTarget,
} from './export-metadata'
import { normalizeMatteHex, parseHexRgb, transcodePngBlob } from './export-transcode'
import * as picking from './kernel/picking'
import { interfacePreference } from './interface-preference'

function setupDom() {
  document.body.innerHTML = '<div id="root"></div>'
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview-url')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
}

beforeEach(() => {
  delete (window as { coreDesktop?: unknown }).coreDesktop
})

afterEach(() => {
  delete (window as { coreDesktop?: unknown }).coreDesktop
  document.body.innerHTML = ''
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('ExportPanel routes desktop single/folder saves to native dialogs, shows matte/WebP/transparent controls and checkerboard preview', async () => {
  setupDom()
  const saveExportFile = vi.fn().mockResolvedValue({
    status: 'ok',
    saved: true,
    displayName: 'Banner.jpg',
    revealToken: 'tok-single-1',
  })
  const saveExportFolder = vi.fn().mockResolvedValue({
    status: 'ok',
    saved: true,
    count: 2,
    directoryName: 'Exports',
    files: ['Banner@1x.jpg', 'Banner@2x.jpg'],
    revealToken: 'tok-folder-2',
  })
  const revealExport = vi.fn().mockResolvedValue({ status: 'ok' })
  ;(window as any).coreDesktop = { version: 1, saveExportFile, saveExportFolder, revealExport }

  const doc = blank('Banner')
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = 'Hero'
  frame.fills = [paint('#336699')]
  const slice = node('slice', 10, 10, 80, 60)
  slice.name = 'Card Slice'
  frame.children = [slice.id]
  doc.nodes = { [frame.id]: frame, [slice.id]: slice }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editor.select([frame.id])

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const rasterSpy = vi.spyOn(exportApi, 'exportRasterBatch').mockResolvedValue([
    { name: 'Banner@1x.png', blob: new Blob([pngBytes], { type: 'image/png' }), backend: 'cpu', width: 200, height: 120, scale: 1 },
    { name: 'Banner@2x.png', blob: new Blob([pngBytes], { type: 'image/png' }), backend: 'cpu', width: 400, height: 240, scale: 2 },
  ])
  const transcodeSpy = vi.spyOn(picking, 'kernelTranscodeExportPngWithOptions').mockReturnValue(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))

  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => { root.render(<ExportPanel editor={editor} onClose={() => {}} />) })

    // PNG shows transparent background toggle
    const transparentCheck = document.querySelector<HTMLInputElement>('input[aria-label="透明背景"]')!
    expect(transparentCheck).toBeTruthy()
    expect(transparentCheck.checked).toBe(false)
    await act(async () => { transparentCheck.click() })
    expect(transparentCheck.checked).toBe(true)

    // Switch to JPEG: transparent toggle hidden, quality & matte controls shown
    expect(document.querySelector('select[aria-label="导出图像格式"]')).toBeNull()
    const chooseFormat = async (value: string) => {
      const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!
      await act(async () => { trigger.click() })
      await act(async () => {
        document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="导出图像格式"] [role="option"][data-value="${value}"]`)!.click()
      })
    }
    await chooseFormat('jpeg')
    expect(document.querySelector('input[aria-label="透明背景"]')).toBeNull()
    const matteInput = document.querySelector<HTMLButtonElement>('button[aria-label="JPEG 底色选择器"]')!
    const matteHexInput = document.querySelector<HTMLInputElement>('input[aria-label="JPEG 底色十六进制"]')!
    expect(matteInput).toBeTruthy()
    expect(matteHexInput).toBeTruthy()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(matteHexInput, '#102030')
      matteHexInput.dispatchEvent(new Event('input', { bubbles: true }))
      matteHexInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(matteInput.getAttribute('data-color')).toBe('#102030')

    // Trigger Desktop multi-scale native folder export
    const folderBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('导出 JPEG 到文件夹…'))!
    expect(folderBtn).toBeTruthy()
    await act(async () => { folderBtn.click() })
    await vi.waitFor(() => expect(saveExportFolder).toHaveBeenCalledTimes(1))
    expect(rasterSpy).toHaveBeenCalledTimes(1)
    expect(transcodeSpy).toHaveBeenCalledWith(expect.any(Uint8Array), 'jpeg', 1, 100, [16, 32, 48])
    expect(saveExportFolder.mock.calls[0][0].files).toHaveLength(2)
    expect(saveExportFolder.mock.calls[0][0].files[0].relativeName).toMatch(/\.jpg$/)
    // Checkerboard preview backdrop is present around exported thumbnails
    expect(document.querySelectorAll('.export-preview-checkerboard[data-checkerboard="true"]').length).toBe(2)
    // Desktop preview uses native Save button, NOT bare <a download>
    expect(document.querySelectorAll('.export-assets-grid a[download]').length).toBe(0)
    const assetNames = [...document.querySelectorAll('.export-assets-grid button .export-asset-name')]
    expect(assetNames).toHaveLength(2)
    expect(assetNames.map(node => node.textContent)).toEqual(['保存… Banner@1x.jpg', '保存… Banner@2x.jpg'])

    // Click Reveal in folder
    const revealBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '在文件夹中显示')!
    expect(revealBtn).toBeTruthy()
    await act(async () => { revealBtn.click() })
    expect(revealExport).toHaveBeenCalledWith({ token: 'tok-folder-2' })

    // Switch to WebP: lossless checkbox & lossy slider appear
    await chooseFormat('webp')
    const webpLossless = document.querySelector<HTMLInputElement>('input[aria-label="WebP 无损编码"]')!
    expect(webpLossless.checked).toBe(true)
    await act(async () => { webpLossless.click() })
    expect(document.querySelector<HTMLInputElement>('input[aria-label="WebP 质量滑块"]')).toBeTruthy()

    // Switch to custom region / slice target: canvas slice selector & group-contents-only appear
    const sliceRadio = [...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')][2]
    await act(async () => { sliceRadio.click() })
    const sliceTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="选择画布切片"]')!
    expect(sliceTrigger).toBeTruthy()
    await act(async () => { sliceTrigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="选择画布切片"] [role="option"][data-value="${slice.id}"]`)!.click()
    })
    const groupOnly = document.querySelector<HTMLInputElement>('input[aria-label="仅导出组内内容"]')!
    expect(groupOnly).toBeTruthy()
    expect(groupOnly.disabled).toBe(false)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
  }
})

test('NodeExportPanel removes static JPEG/WebP disclaimers, exposes quality/matte/slice options, and uses native save on desktop', async () => {
  setupDom()
  const saveExportFile = vi.fn().mockResolvedValue({
    status: 'ok',
    saved: true,
    displayName: 'Slice.jpg',
    revealToken: 'tok-node-1',
  })
  const revealExport = vi.fn().mockResolvedValue({ status: 'ok' })
  ;(window as any).coreDesktop = { version: 1, saveExportFile, revealExport }

  const doc = blank('SliceDoc')
  const group = node('group', 0, 0, 120, 120)
  const slice = node('slice', 10, 10, 64, 64)
  slice.name = 'Icon Slice'
  slice.exportSettings = [{ id: 's1', format: 'jpeg', scale: 1, suffix: '' }]
  group.children = [slice.id]
  doc.nodes = { [group.id]: group, [slice.id]: slice }
  doc.pages[0].children = [group.id]
  const editor = new Editor(doc)

  vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'Icon Slice.jpg',
    blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }),
    backend: 'cpu',
    width: 64,
    height: 64,
    scale: 1,
  })

  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => {
      root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[slice.id]} figmaMode />)
    })

    // Hardcoded static disclaimers are removed
    expect(document.body.textContent).not.toContain('JPEG 使用质量 100，透明区域填充为白色。')
    expect(document.body.textContent).not.toContain('WebP 使用无损编码。')

    // Quality + matte controls exist for JPEG preset in Figma mode
    expect(document.querySelector('input[aria-label="图层 JPEG 质量"]')).toBeTruthy()
    expect(document.querySelector('button[aria-label="图层 JPEG 底色"]')).toBeTruthy()
    // #4645: Sketch-only slice checkboxes stay hidden in Figma mode
    expect(document.querySelector('input[aria-label="仅导出组内内容"]')).toBeNull()

    // In Sketch mode, slice "Export group contents only" and "Background color" persist into document metadata
    await act(async () => {
      root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[slice.id]} figmaMode={false} />)
    })
    const groupOnly = document.querySelector<HTMLInputElement>('input[aria-label="仅导出组内内容"]')!
    expect(groupOnly).toBeTruthy()
    expect(groupOnly.disabled).toBe(false)
    await act(async () => { groupOnly.click() })
    expect(readSliceExportGroupContentsOnly(editor.state.doc, editor.state.doc.nodes[slice.id])).toBe(true)

    const sliceBgToggle = document.querySelector<HTMLInputElement>('input[aria-label="切片背景色"]')!
    await act(async () => { sliceBgToggle.click() })
    expect(readSliceBackgroundColor(editor.state.doc, editor.state.doc.nodes[slice.id])).toBe('#ffffff')

    const target = sliceExportTarget(editor.state.doc, slice.id)
    expect(target.exportGroupContentsOnly).toBe(true)
    expect(target.groupNodeId).toBe(group.id)
    expect(target.backgroundColor).toBe('#ffffff')

    // Single export triggers Electron native Save Dialog instead of silent download
    const exportBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '导出 Icon Slice' || b.textContent === '导出此图层…')!
    await act(async () => { exportBtn.click() })
    await vi.waitFor(() => expect(saveExportFile).toHaveBeenCalledTimes(1))
    expect(saveExportFile.mock.calls[0][0].defaultName).toBe('Icon Slice.jpg')
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
  }
})

test('AllAssetsExport supports native Save to Folder on desktop and passes JPEG/WebP options', async () => {
  setupDom()
  const saveExportFile = vi.fn().mockResolvedValue({ status: 'ok', saved: true, displayName: 'Card.jpg', revealToken: 't1' })
  const saveExportFolder = vi.fn().mockResolvedValue({
    status: 'ok',
    saved: true,
    count: 2,
    directoryName: 'Assets',
    files: ['Card.jpg', 'Card-w.webp'],
    revealToken: 't-folder',
  })
  const revealExport = vi.fn().mockResolvedValue({ status: 'ok' })
  ;(window as any).coreDesktop = { version: 1, saveExportFile, saveExportFolder, revealExport }

  const doc = blank('BatchDoc')
  const card = node('rectangle', 0, 0, 80, 40)
  card.name = 'Card'
  card.exportSettings = [
    { id: 'j1', format: 'jpeg', scale: 1, suffix: '' },
    { id: 'w1', format: 'webp', scale: 1, suffix: '-w' },
  ]
  doc.nodes = { [card.id]: card }
  doc.pages[0].children = [card.id]
  const editor = new Editor(doc)

  const seenOptions: unknown[] = []
  const encode: import('./all-assets-run').AllAssetEncoder = vi.fn(async (_doc, _task, _enc, _sig, opts?) => {
    seenOptions.push(opts)
    return { bytes: new Uint8Array([1, 2, 3, 4]), width: 80, height: 40 }
  })

  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => { root.render(<AllAssetsExport editor={editor} encode={encode} />) })
    expect(document.querySelector('[role="slider"][aria-label="批量 JPEG 质量"]')).toBeTruthy()
    expect(document.querySelector('input[type="range"]')).toBeNull()
    expect(document.querySelector('button[aria-label="批量 JPEG 底色"]')).toBeTruthy()
    expect(document.querySelector('input[aria-label="批量 WebP 无损编码"]')).toBeTruthy()

    const runBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '导出所选预设')!
    await act(async () => { runBtn.click() })
    await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(2))
    expect(seenOptions[0]).toMatchObject({ jpegQuality: 100, jpegMatteColor: '#ffffff', webpLossless: true })

    await vi.waitFor(() => {
      expect([...document.querySelectorAll('button')].find(b => b.textContent?.includes('保存到文件夹…'))).toBeTruthy()
    })
    const folderBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('保存到文件夹…'))!
    await act(async () => { folderBtn.click() })
    await vi.waitFor(() => expect(saveExportFolder).toHaveBeenCalledTimes(1))
    expect(saveExportFolder.mock.calls[0][0].files).toHaveLength(2)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
  }
})

test('#5942 AllAssetsExport invalidates completed batch links when JPEG/WebP encoding options change', async () => {
  setupDom()
  const doc = blank('Batch cache key')
  const card = node('rectangle', 0, 0, 80, 40)
  card.name = 'Card'
  card.exportSettings = [
    { id: 'j1', format: 'jpeg', scale: 1, suffix: '' },
    { id: 'w1', format: 'webp', scale: 1, suffix: '-w' },
  ]
  doc.nodes = { [card.id]: card }
  doc.pages[0].children = [card.id]
  const editor = new Editor(doc)
  const encode = vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3, 4]), width: 80, height: 40 }))
  const root = createRoot(document.getElementById('root')!)
  const setInput = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const run = async () => {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(item => item.textContent === '导出所选预设')!
    await act(async () => { button.click() })
    await vi.waitFor(() => expect([...document.querySelectorAll('a')]
      .some(anchor => anchor.textContent?.includes('下载 ZIP（2 个文件和清单）'))).toBe(true))
  }
  const zipVisible = () => [...document.querySelectorAll('a')]
    .some(anchor => anchor.textContent?.includes('下载 ZIP（2 个文件和清单）'))
  try {
    await act(async () => { root.render(<AllAssetsExport editor={editor} encode={encode} />) })
    await run()
    expect(zipVisible()).toBe(true)

    const quality = document.querySelector<HTMLElement>('[role="slider"][aria-label="批量 JPEG 质量"]')!
    await act(async () => {
      quality.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(zipVisible()).toBe(false)
    await run()

    const matte = document.querySelector<HTMLButtonElement>('button[aria-label="批量 JPEG 底色"]')!
    await act(async () => { matte.click() })
    const hex = document.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')!
    await act(async () => { setInput(hex, '#102030') })
    await act(async () => {
      hex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(zipVisible()).toBe(false)
    await run()

    const lossless = document.querySelector<HTMLInputElement>('input[aria-label="批量 WebP 无损编码"]')!
    await act(async () => { lossless.click() })
    expect(zipVisible()).toBe(false)
    await run()
    const webpQuality = document.querySelector<HTMLElement>('[role="slider"][aria-label="批量 WebP 质量"]')!
    await act(async () => {
      webpQuality.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(zipVisible()).toBe(false)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
  }
})

test('export-transcode helpers normalize matte hex, parse RGB, and fall back cleanly to lossless Rust WebP when canvas unavailable', async () => {
  expect(normalizeMatteHex('#abc')).toBe('#aabbcc')
  expect(normalizeMatteHex('invalid')).toBe('#ffffff')
  expect(parseHexRgb('#102030')).toEqual([16, 32, 48])

  const fallbackSpy = vi.spyOn(picking, 'kernelTranscodeExportPng').mockReturnValue(new Uint8Array([0x52, 0x49, 0x46, 0x46]))
  const res = await transcodePngBlob(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), 'webp', 1, {
    webpLossless: false,
    webpQuality: 75,
  })
  expect(res.usedLosslessFallback).toBe(true)
  expect(fallbackSpy).toHaveBeenCalledWith(expect.any(Uint8Array), 'webp', 1)

  // Slice metadata helpers round-trip cleanly
  const doc = blank('SliceMeta')
  const slice = node('slice', 0, 0, 40, 40)
  doc.nodes[slice.id] = slice
  doc.pages[0].children = [slice.id]
  setSliceExportGroupContentsOnly(doc, slice, true)
  setSliceBackgroundColor(doc, slice, '#00ff88')
  expect(readSliceExportGroupContentsOnly(doc, slice)).toBe(true)
  expect(readSliceBackgroundColor(doc, slice)).toBe('#00ff88')
  setSliceExportGroupContentsOnly(doc, slice, false)
  setSliceBackgroundColor(doc, slice, undefined)
  expect(readSliceExportGroupContentsOnly(doc, slice)).toBe(false)
  expect(readSliceBackgroundColor(doc, slice)).toBeUndefined()
})
