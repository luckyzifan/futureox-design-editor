// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { exportImage, exportPdfVector, sliceExportTarget } from './export'
import { layerPresetTarget } from './export-metadata'
import { imageData, readPngDensityScale, readPngDensityScaleFromDataUrl } from './image-import'
import { placeImageAtPoint } from './image-editing'
import { importSvg } from './import-svg'
import { NodeExportPanel } from './NodeExportPanel'
import { planAllAssets } from './all-assets-plan'
import { runAllAssets } from './all-assets-run'
import { blank, node, paint, uid } from './model'
import { emptySystem } from './design-system'
import { VectorEngine, transcode_export_png } from './generated/design-kernel/design_kernel'

class CpuWasmWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  private readonly engine = new VectorEngine()
  private loaded = ''

  postMessage(request: {
    command?: string
    id: number
    document?: string
    options: {
      pageId: string
      exportRegion?: Record<string, unknown>
      rasterProfile?: string
      colorOutput?: unknown
      exportFormat?: string
    }
  }) {
    if (request.command === 'wasm-module') return
    queueMicrotask(() => {
      try {
        if (request.document && request.document !== this.loaded) {
          this.engine.load_document(request.document)
          this.loaded = request.document
        }
        const region = request.options.exportRegion
        if (!region) throw new Error('Expected exportRegion in CPU export test worker')
        let bytes = this.engine
          .render_region_png(
            JSON.stringify({
              pageId: request.options.pageId,
              ...region,
              rasterProfile: request.options.rasterProfile,
              colorOutput: request.options.colorOutput,
            }),
          )
          .slice()
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        const exportSize = { width: view.getUint32(16, false), height: view.getUint32(20, false) }
        if (request.options.exportFormat) {
          bytes = transcode_export_png(
            bytes,
            request.options.exportFormat,
            Number(region.scale ?? 1),
          ).slice()
        }
        this.onmessage?.({
          data: {
            id: request.id,
            backend: 'cpu',
            buffer: bytes.buffer,
            stats: JSON.parse(this.engine.stats()),
            exportSize,
          },
        })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }

  terminate() {
    this.engine.free()
  }
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) }
}

function pngPhysChunk(bytes: Uint8Array): { xppu: number; yppu: number; unit: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false)
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    )
    if (type === 'pHYs' && length === 9) {
      return {
        xppu: view.getUint32(offset + 8, false),
        yppu: view.getUint32(offset + 12, false),
        unit: bytes[offset + 16],
      }
    }
    if (type === 'IDAT' || type === 'IEND') break
    offset += 12 + length
  }
  return null
}

function bytesToDataUrl(bytes: Uint8Array, mime = 'image/png'): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  }
  return `data:${mime};base64,${btoa(binary)}`
}

function decodePngRgba(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const { width, height } = pngDimensions(bytes)
  const engine = new VectorEngine()
  try {
    const rgba = engine.image_rgba8(bytesToDataUrl(bytes)).slice()
    return { width, height, rgba }
  } finally {
    engine.free()
  }
}

function pixelAt(img: { width: number; rgba: Uint8Array }, x: number, y: number): [number, number, number, number] {
  const at = (y * img.width + x) * 4
  return [img.rgba[at], img.rgba[at + 1], img.rgba[at + 2], img.rgba[at + 3]]
}

function withInjectedPhys(png: Uint8Array, xppu: number, yppu: number, unit: number): Uint8Array {
  // Insert a pHYs chunk immediately after IHDR (8 sig + 4 len + 4 type + 13 data + 4 crc = 33).
  const chunk = new Uint8Array(4 + 4 + 9 + 4)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, 9, false)
  chunk.set([0x70, 0x48, 0x59, 0x73], 4)
  view.setUint32(8, xppu, false)
  view.setUint32(12, yppu, false)
  chunk[16] = unit
  // CRC-32 over type + payload.
  let crc = 0xffffffff
  for (let i = 4; i < 17; i++) {
    crc ^= chunk[i]
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  view.setUint32(17, (crc ^ 0xffffffff) >>> 0, false)
  const out = new Uint8Array(png.length + chunk.length)
  out.set(png.subarray(0, 33), 0)
  out.set(chunk, 33)
  out.set(png.subarray(33), 33 + chunk.length)
  return out
}

function mountDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://design.invalid/',
  })
  for (const key of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'Event',
    'MouseEvent',
    'FileReader',
  ]) {
    vi.stubGlobal(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = createRoot(document.getElementById('root')!)
  return { dom, root }
}

const editors: Editor[] = []
const cleanup: (() => Promise<void> | void)[] = []

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
  editors.splice(0).forEach(editor => editor.dispose())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#2750: legacy Sketch 2x SVG preset preserves preset record while exporting 24x24 intrinsic SVG', async () => {
  const { dom, root } = mountDom()
  const blobs: Blob[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    blobs.push(blob as Blob)
    return `blob:test-${blobs.length}`
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  cleanup.push(async () => {
    await act(async () => root.unmount())
    dom.window.close()
  })

  const doc = blank('camping')
  doc.schemaVersion = 10
  const board = node('frame', 0, 0, 24, 24)
  board.name = 'camping'
  board.fills = []
  board.exportSettings = [{ id: uid(), format: 'svg', scale: 2, suffix: '' }]
  const tent = node('rectangle', 4, 6, 16, 12)
  tent.fills = [paint('#2c7a4b')]
  board.children = [tent.id]
  doc.nodes = { [board.id]: board, [tent.id]: tent }
  doc.pages[0].children = [board.id]
  const editor = new Editor(doc)
  editors.push(editor)

  await act(async () => {
    root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[board.id]} />)
  })

  // Inspector retains legacy Sketch 2x preset without mutating the document.
  const scaleSelect = document.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!
  const scaleInput = document.querySelector<HTMLInputElement>('input[aria-label="导出倍率 1"]')!
  expect(scaleSelect.dataset.value).toBe('2x')
  expect(scaleSelect.disabled).toBe(false)
  expect(scaleInput.value).toBe('2x')
  expect(editor.state.doc.nodes[board.id].exportSettings?.[0]).toMatchObject({ format: 'svg', scale: 2 })

  // Exporting via layer inspector produces 24x24 intrinsic dimensions (not 48x48).
  const previewBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '预览并导出此图层')!
  await act(async () => {
    previewBtn.click()
  })
  await act(async () => {
    await vi.waitFor(() => expect(blobs).toHaveLength(1))
  })
  const svg = await blobs[0].text()
  expect(svg).toMatch(/width="24" height="24" viewBox="0 0 24 24"/)
  expect(svg).not.toContain('width="48"')
  expect(svg).not.toContain('height="48"')

  // Reopening the exported SVG preserves the 24x24 artboard dimensions.
  const reopened = importSvg(svg, 'camping.svg')
  const reopenedRootId = reopened.document.pages[0].children[0]
  const reopenedRoot = reopened.document.nodes[reopenedRootId]
  expect(reopenedRoot.width).toBe(24)
  expect(reopenedRoot.height).toBe(24)

  // All-Assets batch export of the same 2x SVG preset also outputs 24x24.
  const plan = planAllAssets(editor.state.doc, {
    scope: 'page',
    pageId: editor.state.page,
    revision: editor.state.version,
  })
  const run = await runAllAssets({
    document: editor.state.doc,
    plan,
    selectedIds: new Set(plan.tasks.map(t => t.id)),
    encoding: '',
  })
  expect(run.counts.delivered).toBe(1)
  const batchSvg = new TextDecoder().decode(run.items[0].bytes!)
  expect(batchSvg).toMatch(/width="24" height="24" viewBox="0 0 24 24"/)
})

test('#2768: Figma switching 2x PNG -> SVG -> PDF locks scale at 1x, clears @2x suffix, and exports 139x110 SVG', async () => {
  const { dom, root } = mountDom()
  const blobs: Blob[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    blobs.push(blob as Blob)
    return `blob:test-${blobs.length}`
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  cleanup.push(async () => {
    await act(async () => root.unmount())
    dom.window.close()
  })

  const doc = blank('QA')
  doc.schemaVersion = 10
  const slice = node('slice', 10, 20, 139, 110)
  slice.name = 'QA Slice'
  slice.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  const rect = node('rectangle', 20, 30, 80, 60)
  rect.fills = [paint('#e11d48')]
  doc.nodes = { [slice.id]: slice, [rect.id]: rect }
  doc.pages[0].children = [rect.id, slice.id]
  const editor = new Editor(doc)
  editors.push(editor)

  const renderPanel = async () => {
    await act(async () => {
      root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[slice.id]} figmaMode />)
    })
  }
  const changeSelect = async (label: string, value: string) => {
    const select = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)
    if (select) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
        select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
    } else {
      // In-app MenuSelect listbox (#3483): open the trigger and pick an option.
      const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
      await act(async () => { trigger.click() })
      await act(async () => {
        document.querySelector<HTMLButtonElement>(`.menu-select-menu [role="option"][data-value="${value}"]`)!.click()
      })
    }
    await renderPanel()
  }

  await renderPanel()
  // The scale preset is the in-app MenuSelect listbox (#3470): open the trigger and pick an option.
  const chooseScale = async (value: string) => {
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!
    await act(async () => { trigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`.menu-select-menu [role="option"][data-value="${value}"]`)!.click()
    })
    await renderPanel()
  }
  await chooseScale('2x')
  expect(editor.state.doc.nodes[slice.id].exportSettings?.[0]).toMatchObject({
    format: 'png',
    scale: 2,
    suffix: '@2x',
  })

  // Switch PNG 2x -> SVG: scale resets to 1x, @2x auto-suffix clears, scale controls disable.
  await changeSelect('导出格式 1', 'svg')
  expect(editor.state.doc.nodes[slice.id].exportSettings?.[0]).toMatchObject({
    format: 'svg',
    scale: 1,
    suffix: '',
  })
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!.dataset.value).toBe('1x')
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!.disabled).toBe(true)
  expect(document.querySelector<HTMLInputElement>('input[aria-label="导出倍率 1"]')!.value).toBe('1x')
  expect(document.querySelector<HTMLInputElement>('input[aria-label="导出倍率 1"]')!.disabled).toBe(true)

  const previewBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '导出 QA Slice')!
  await act(async () => {
    previewBtn.click()
  })
  await act(async () => {
    await vi.waitFor(() => expect(blobs).toHaveLength(1))
  })
  const svg = await blobs[0].text()
  expect(svg).toMatch(/width="139" height="110" viewBox="0 0 139 110"/)
  expect(svg).toContain('transform="translate(-10 -20)"')
  expect(svg).not.toContain('width="278"')
  expect(document.querySelector<HTMLAnchorElement>('.node-export-preview a')?.download).toBe('QA Slice.svg')

  // Switch SVG -> PDF: scale remains locked at 1x.
  await changeSelect('导出格式 1', 'pdf')
  expect(editor.state.doc.nodes[slice.id].exportSettings?.[0]).toMatchObject({
    format: 'pdf',
    scale: 1,
    suffix: '',
  })
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!.dataset.value).toBe('1x')
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!.disabled).toBe(true)
  expect(document.querySelector<HTMLInputElement>('input[aria-label="导出倍率 1"]')!.disabled).toBe(true)

  // Switch PDF -> PNG: scale controls unlock at 1x, and custom suffixes survive PNG 2x -> SVG.
  await changeSelect('导出格式 1', 'png')
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!.disabled).toBe(false)
  expect(document.querySelector<HTMLInputElement>('input[aria-label="导出倍率 1"]')!.disabled).toBe(false)
  editor.updateProperties([slice.id], n => {
    n.exportSettings![0].scale = 2
    n.exportSettings![0].suffix = '-custom'
  }, 'Custom suffix')
  await renderPanel()
  await changeSelect('导出格式 1', 'svg')
  expect(editor.state.doc.nodes[slice.id].exportSettings?.[0]).toMatchObject({
    format: 'svg',
    scale: 1,
    suffix: '-custom',
  })
})

test('#2769: 2x PNG export writes 5669 px/m pHYs and image import/placement round-trips 139x110 keeping 278x220 pixels', async () => {
  vi.stubGlobal('Worker', CpuWasmWorker)
  const { dom } = mountDom()
  cleanup.push(() => dom.window.close())

  // Stub browser Image.decode to read real PNG IHDR dimensions from the data URL.
  class PngDimensionImage {
    naturalWidth = 0
    naturalHeight = 0
    private _src = ''
    set src(value: string) {
      this._src = value
    }
    get src() {
      return this._src
    }
    async decode() {
      const b64 = this._src.split(',')[1]
      const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))
      const { width, height } = pngDimensions(bytes)
      this.naturalWidth = width
      this.naturalHeight = height
    }
  }
  vi.stubGlobal('Image', PngDimensionImage)

  const doc = blank('Density')
  doc.schemaVersion = 10
  const slice = node('slice', 0, 0, 139, 110)
  const rect = node('rectangle', 10, 10, 80, 60)
  rect.fills = [paint('#e11d48')]
  doc.nodes = { [slice.id]: slice, [rect.id]: rect }
  doc.pages[0].children = [rect.id, slice.id]

  const target = layerPresetTarget(doc, slice, {}, true)
  const [png1xAsset, png2xAsset, png3xAsset] = await Promise.all([
    exportImage(doc, doc.pages[0].id, 'png', 1, undefined, undefined, target),
    exportImage(doc, doc.pages[0].id, 'png', 2, undefined, undefined, target),
    exportImage(doc, doc.pages[0].id, 'png', 3, undefined, undefined, target),
  ])

  const bytes1x = new Uint8Array(await png1xAsset.blob.arrayBuffer())
  const bytes2x = new Uint8Array(await png2xAsset.blob.arrayBuffer())
  const bytes3x = new Uint8Array(await png3xAsset.blob.arrayBuffer())

  expect(pngDimensions(bytes1x)).toEqual({ width: 139, height: 110 })
  expect(pngPhysChunk(bytes1x)).toBeNull()
  expect(readPngDensityScale(bytes1x)).toBeNull()

  expect(pngDimensions(bytes2x)).toEqual({ width: 278, height: 220 })
  expect(pngPhysChunk(bytes2x)).toEqual({ xppu: 5669, yppu: 5669, unit: 1 })
  expect(readPngDensityScale(bytes2x)).toEqual({ x: 2, y: 2 })

  expect(pngDimensions(bytes3x)).toEqual({ width: 417, height: 330 })
  expect(pngPhysChunk(bytes3x)).toEqual({ xppu: 8504, yppu: 8504, unit: 1 })
  expect(readPngDensityScale(bytes3x)).toEqual({ x: 3, y: 3 })

  // Round-trip Futureox's own 2x PNG through imageData + placeImageAtPoint.
  const file2x = new dom.window.File([bytes2x], 'qa-slice@2x.png', { type: 'image/png' })
  const decoded2x = await imageData(file2x)
  expect(decoded2x.width).toBe(139)
  expect(decoded2x.height).toBe(110)
  expect(readPngDensityScaleFromDataUrl(decoded2x.data)).toEqual({ x: 2, y: 2 })

  const targetDoc = blank('Place Target')
  const editor = new Editor(targetDoc)
  editors.push(editor)
  const placed2xId = placeImageAtPoint(
    editor,
    { uri: decoded2x.data, width: decoded2x.width, height: decoded2x.height, name: 'qa-slice@2x.png' },
    { x: 200, y: 200 },
  )!
  const placed2x = editor.state.doc.nodes[placed2xId]
  expect(placed2x.width).toBe(139)
  expect(placed2x.height).toBe(110)
  // Full 278x220 bitmap bytes are preserved unmodified inside the image fill.
  const storedBytes = Uint8Array.from(atob(placed2x.fills[0].image!.split(',')[1]), ch => ch.charCodeAt(0))
  expect(pngDimensions(storedBytes)).toEqual({ width: 278, height: 220 })
  expect(storedBytes).toEqual(bytes2x)

  // 1x PNG places at 139x110.
  const decoded1x = await imageData(new dom.window.File([bytes1x], 'qa-slice.png', { type: 'image/png' }))
  expect(decoded1x.width).toBe(139)
  expect(decoded1x.height).toBe(110)

  // 3x PNG (417x330, 8504 px/m) places at 139x110.
  const decoded3x = await imageData(new dom.window.File([bytes3x], 'qa-slice@3x.png', { type: 'image/png' }))
  expect(decoded3x.width).toBe(139)
  expect(decoded3x.height).toBe(110)

  // Standard 96 DPI (3780 px/m) desktop/web 1x PNG stays 1:1 (never shrunk to 75%).
  const png96Dpi = withInjectedPhys(bytes1x, 3780, 3780, 1)
  expect(readPngDensityScale(png96Dpi)).toBeNull()
  const decoded96 = await imageData(new dom.window.File([png96Dpi], 'web-96dpi.png', { type: 'image/png' }))
  expect(decoded96.width).toBe(139)
  expect(decoded96.height).toBe(110)
})

test('#2770: Figma slice PNG export includes visible page fill and stays transparent when hidden or in Sketch mode', async () => {
  vi.stubGlobal('Worker', CpuWasmWorker)

  const makeScene = (background: string, asFigReceipt: boolean) => {
    const doc = blank('Slice BG')
    doc.schemaVersion = 10
    doc.pages[0].background = background
    if (asFigReceipt) {
      doc.designSystem = {
        ...emptySystem(),
        sketchContainers: { figDocument: { source: 'figma' } },
      }
    }
    const slice = node('slice', 0, 0, 139, 110)
    const red = node('rectangle', 20, 20, 50, 40)
    red.fills = [paint('#ff0000')]
    const blue = node('rectangle', 60, 45, 50, 40)
    blue.fills = [paint('color(srgb 0 0 1 / 0.5)')]
    doc.nodes = { [slice.id]: slice, [red.id]: red, [blue.id]: blue }
    doc.pages[0].children = [red.id, blue.id, slice.id]
    return { doc, slice }
  }

  // Visible #F2F2F2 page fill in Figma mode -> opaque corners RGBA(242,242,242,255).
  const visibleScene = makeScene('#f2f2f2', true)
  const visibleTarget = layerPresetTarget(visibleScene.doc, visibleScene.slice, {}, true)
  expect(visibleTarget).toMatchObject({ kind: 'slice', includePageBackground: true })
  const visiblePng = await exportImage(visibleScene.doc, visibleScene.doc.pages[0].id, 'png', 1, undefined, undefined, visibleTarget)
  const visibleImg = decodePngRgba(new Uint8Array(await visiblePng.blob.arrayBuffer()))
  expect({ width: visibleImg.width, height: visibleImg.height }).toEqual({ width: 139, height: 110 })
  expect(pixelAt(visibleImg, 0, 0)).toEqual([242, 242, 242, 255])
  expect(pixelAt(visibleImg, 138, 109)).toEqual([242, 242, 242, 255])
  expect(pixelAt(visibleImg, 30, 30)).toEqual([255, 0, 0, 255])
  expect(pixelAt(visibleImg, 90, 65)[3]).toBe(255)

  // Hidden page background (alpha 0, matching import-fig backgroundEnabled: false) -> transparent margins.
  const hiddenScene = makeScene('color(srgb 0.9490196 0.9490196 0.9490196 / 0)', true)
  const hiddenTarget = layerPresetTarget(hiddenScene.doc, hiddenScene.slice, {}, true)
  const hiddenPng = await exportImage(hiddenScene.doc, hiddenScene.doc.pages[0].id, 'png', 1, undefined, undefined, hiddenTarget)
  const hiddenImg = decodePngRgba(new Uint8Array(await hiddenPng.blob.arrayBuffer()))
  expect(pixelAt(hiddenImg, 0, 0)).toEqual([0, 0, 0, 0])
  expect(pixelAt(hiddenImg, 138, 109)).toEqual([0, 0, 0, 0])
  expect(pixelAt(hiddenImg, 30, 30)).toEqual([255, 0, 0, 255])
  expect(pixelAt(hiddenImg, 90, 65)[3]).toBeGreaterThan(0)
  expect(pixelAt(hiddenImg, 90, 65)[3]).toBeLessThan(255)

  // Sketch mode (non-FIG doc, figmaMode=false) preserves transparent slice margins.
  const sketchScene = makeScene('#f2f2f2', false)
  const sketchTarget = layerPresetTarget(sketchScene.doc, sketchScene.slice, {}, false)
  expect(sketchTarget).not.toHaveProperty('includePageBackground')
  const sketchPng = await exportImage(sketchScene.doc, sketchScene.doc.pages[0].id, 'png', 1, undefined, undefined, sketchTarget)
  const sketchImg = decodePngRgba(new Uint8Array(await sketchPng.blob.arrayBuffer()))
  expect(pixelAt(sketchImg, 0, 0)).toEqual([0, 0, 0, 0])
})

test('#2771: vector PDF export of a slice with 55% opacity normal layer emits /BM /Normal, never /BM /normal', async () => {
  const doc = blank('PDF Blend')
  doc.schemaVersion = 10
  const slice = node('slice', 0, 0, 139, 110)
  const solid = node('rectangle', 10, 10, 60, 50)
  solid.fills = [paint('#ff0000')]
  const translucent = node('rectangle', 40, 30, 60, 50)
  translucent.opacity = 0.55
  translucent.blend = 'normal'
  translucent.fills = [paint('#0055ff')]
  doc.nodes = { [slice.id]: slice, [solid.id]: solid, [translucent.id]: translucent }
  doc.pages[0].children = [solid.id, translucent.id, slice.id]

  const asset = await exportPdfVector(doc, doc.pages[0].id, sliceExportTarget(doc, slice.id))
  expect(asset.fallback).toBeFalsy()
  expect(asset.width).toBe(139)
  expect(asset.height).toBe(110)
  const pdfText = await asset.blob.text()
  expect(pdfText).toContain('/MediaBox [0 0 139 110]')
  expect(pdfText).toContain('/ca 0.55 /CA 0.55 /BM /Normal')
  expect(pdfText).not.toContain('/BM /normal')
})
