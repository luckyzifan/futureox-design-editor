import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { unzipSync, unzlibSync } from 'fflate'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { planAllAssets } from './all-assets-plan'
import { sketchCssAttributes } from './automation/export'
import { copySelectionAsset } from './clipboard-export'
import { defaultColorSettings } from './color'
import { emptySystem } from './design-system'
import { DevInspector } from './DevInspector'
import { Editor } from './engine'
import * as exportApi from './export'
import {
  exportImage,
  layerExportTarget,
  rasterExportBounds,
  sliceExportTarget,
  svgSource,
  targetBounds,
} from './export'
import {
  setLayerExportOptions,
  setSliceExportGroupContentsOnly,
  sliceRegionTarget,
} from './export-metadata'
import * as exportTranscode from './export-transcode'
import {
  VectorEngine,
  export_sketch_json,
  import_sketch_json,
  transcode_export_png,
} from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import type { KernelOptions } from './kernel/client'
import { blank, effect, node, paint, uid, type DesignDocument } from './model'
import { parseDocumentJson } from './document-compact-json'
import { installDom, installTestGlobals } from './test-dom'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
  'HTMLAnchorElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
  'FocusEvent', 'localStorage', 'SVGElement', 'DOMRect',
] as const

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
    'HTMLAnchorElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage', 'SVGElement', 'DOMRect',
  ])
})
bootstrap.window.close()

class ExportCpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor() {
    this.engine.load_font(new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))))
  }
  postMessage(request: { id: number; document?: string; options?: KernelOptions; png?: boolean; command?: string }) {
    queueMicrotask(() => {
      if (this.terminated || request.command || !request.options) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const region = request.options.exportRegion
        if (!region) throw new Error('export test worker only serves export regions')
        let bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...region,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        }))
        if (request.options.exportFormat) bytes = transcode_export_png(bytes, request.options.exportFormat, region.scale)
        const copy = bytes.slice()
        this.onmessage?.({ data: { id: request.id, buffer: copy.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }
  terminate() { this.terminated = true }
}

function decodePngRgba(bytes: Uint8Array): { width: number; height: number; data: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0
  let height = 0
  const idatParts: Uint8Array[] = []
  let offset = 8
  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false)
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    const chunk = bytes.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = view.getUint32(offset + 8, false)
      height = view.getUint32(offset + 12, false)
    } else if (type === 'IDAT') {
      idatParts.push(chunk)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  const totalLen = idatParts.reduce((sum, part) => sum + part.byteLength, 0)
  const compressed = new Uint8Array(totalLen)
  let cursor = 0
  for (const part of idatParts) {
    compressed.set(part, cursor)
    cursor += part.byteLength
  }
  const raw = unzlibSync(compressed)
  const bpp = 4
  const stride = width * bpp
  const data = new Uint8Array(width * height * bpp)
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c
    const pa = Math.abs(p - a)
    const pb = Math.abs(p - b)
    const pc = Math.abs(p - c)
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
  }
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const rowStart = y * (stride + 1) + 1
    const dstStart = y * stride
    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + x]
      const a = x >= bpp ? data[dstStart + x - bpp] : 0
      const b = y > 0 ? data[dstStart - stride + x] : 0
      const c = x >= bpp && y > 0 ? data[dstStart - stride + x - bpp] : 0
      const recon = filter === 0 ? val
        : filter === 1 ? (val + a) & 0xff
        : filter === 2 ? (val + b) & 0xff
        : filter === 3 ? (val + ((a + b) >> 1)) & 0xff
        : (val + paeth(a, b, c)) & 0xff
      data[dstStart + x] = recon
    }
  }
  return { width, height, data }
}

function pixelAt(img: { width: number; data: Uint8Array }, x: number, y: number): [number, number, number, number] {
  const i = (y * img.width + x) * 4
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]
}

let dom: ReturnType<typeof installDom>
let host: HTMLDivElement | null = null
let root: Root | null = null
const editors: Editor[] = []

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  dom = installDom([...DOM_GLOBALS])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    Worker: ExportCpuWorker,
  })
  if (typeof URL.createObjectURL !== 'function') {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: () => 'blob:test' })
  }
  if (typeof URL.revokeObjectURL !== 'function') {
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: () => {} })
  }
})

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount())
    root = null
  }
  host?.remove()
  host = null
  for (const ed of editors.splice(0)) ed.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#6670-1a: rotated frame with contentsOnly=false keeps transform and renders target pixels instead of page origin', async () => {
  const doc = blank('RotatedFrameCrop')
  doc.schemaVersion = 10
  const distractor = node('rectangle', 0, 0, 140, 100)
  distractor.fills = [paint('#00ff00')]
  const frame = node('frame', 500, 500, 100, 60)
  frame.fills = [paint('#ff0000')]
  const rad = Math.PI / 6
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  frame.transform = [cos, sin, -sin, cos, 500, 500]
  frame.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  // Overlapping sibling sitting on top of the right side of the rotated frame.
  const overlap = node('rectangle', 0, 0, 30, 60)
  overlap.fills = [paint('#0000ff')]
  overlap.transform = [cos, sin, -sin, cos, 500 + cos * 70, 500 + sin * 70]
  doc.nodes = { [distractor.id]: distractor, [frame.id]: frame, [overlap.id]: overlap }
  doc.pages[0].children = [distractor.id, frame.id, overlap.id]
  setLayerExportOptions(doc, frame, 0, { contentsOnly: false })

  const target = layerExportTarget(doc, doc.pages[0].id, frame, 0, true)
  expect(target.kind).toBe('slice')
  if (target.kind !== 'slice') throw new Error('expected slice target')
  expect(target.bounds).toEqual({ x: 0, y: 0, width: 100, height: 60 })
  expect(target.transform).toBeDefined()
  expect(target.transform![4]).toBeCloseTo(500, 6)
  expect(target.transform![5]).toBeCloseTo(500, 6)

  const asset = await exportImage(doc, doc.pages[0].id, 'png', 1, undefined, undefined, target)
  const img = decodePngRgba(new Uint8Array(await asset.blob.arrayBuffer()))
  expect(img.width).toBe(100)
  expect(img.height).toBe(60)
  // Center of frame is pure red, never the green (0,0) distractor.
  expect(pixelAt(img, 30, 30)).toEqual([255, 0, 0, 255])
  // Overlapping blue sibling is preserved because contentsOnly is false.
  expect(pixelAt(img, 85, 30)).toEqual([0, 0, 255, 255])
})

test('#6670-1b: SVG, WebP, and PDF presets honor useAbsoluteBounds and contentsOnly instead of inflating to shadow bounds', async () => {
  const doc = blank('ShadowPresets')
  doc.schemaVersion = 10
  const rect = node('rectangle', 40, 40, 100, 100)
  rect.fills = [paint('#ff0000')]
  const shadow = effect('shadow')
  shadow.radius = 12
  shadow.x = 0
  shadow.y = 0
  rect.effects = [shadow]
  rect.exportSettings = [
    { id: uid(), format: 'png', scale: 1, suffix: '', includeBoundingBox: true },
    { id: uid(), format: 'svg', scale: 1, suffix: '', includeBoundingBox: true },
    { id: uid(), format: 'webp', scale: 1, suffix: '', includeBoundingBox: true },
    { id: uid(), format: 'pdf', scale: 1, suffix: '', includeBoundingBox: true },
    { id: uid(), format: 'pdf-vector', scale: 1, suffix: '', includeBoundingBox: true },
  ]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  for (let i = 0; i < rect.exportSettings.length; i++) {
    setLayerExportOptions(doc, rect, i, { useAbsoluteBounds: true, contentsOnly: false })
    const target = layerExportTarget(doc, doc.pages[0].id, rect, i, true)
    expect(target).toEqual({ kind: 'slice', bounds: { x: 40, y: 40, width: 100, height: 100 } })
    const box = rasterExportBounds(doc, doc.pages[0].id, target, rect.exportSettings[i].format)
    expect(box).toEqual({ x: 40, y: 40, width: 100, height: 100 })
  }
  const svgTarget = layerExportTarget(doc, doc.pages[0].id, rect, 1, true)
  const svg = svgSource(doc, doc.pages[0].id, svgTarget)
  expect(svg.box).toEqual({ x: 40, y: 40, width: 100, height: 100 })
  expect(svg.source).toContain('viewBox="0 0 100 100"')
})

test('#6670-2: nodeInkBounds clips masked children so selection PNG/SVG exports match masked 50x50 ink instead of 500x500', async () => {
  const doc = blank('MaskedGroup')
  doc.schemaVersion = 10
  const group = node('group', 100, 100, 500, 500)
  const mask = node('rectangle', 0, 0, 50, 50)
  mask.mask = true
  mask.maskType = 'outline'
  mask.fills = [paint('#ffffff')]
  const big = node('rectangle', 0, 0, 500, 500)
  big.fills = [paint('#ff0000')]
  group.children = [mask.id, big.id]
  const outer = node('group', 0, 0, 500, 500)
  outer.children = [group.id]
  doc.nodes = { [outer.id]: outer, [group.id]: group, [mask.id]: mask, [big.id]: big }
  doc.pages[0].children = [outer.id]

  const selTarget = { kind: 'selection' as const, nodeIds: [group.id] }
  expect(targetBounds(doc, doc.pages[0].id, selTarget)).toEqual({ x: 100, y: 100, width: 50, height: 50 })
  expect(targetBounds(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [outer.id] }))
    .toEqual({ x: 100, y: 100, width: 50, height: 50 })

  const pngAsset = await exportImage(doc, doc.pages[0].id, 'png', 1, undefined, undefined, selTarget)
  const img = decodePngRgba(new Uint8Array(await pngAsset.blob.arrayBuffer()))
  expect(img.width).toBe(50)
  expect(img.height).toBe(50)
  expect(pixelAt(img, 25, 25)).toEqual([255, 0, 0, 255])

  const svg = svgSource(doc, doc.pages[0].id, selTarget)
  expect(svg.box).toEqual({ x: 100, y: 100, width: 50, height: 50 })
  expect(svg.source).toContain('viewBox="0 0 50 50"')
})

test('#6670-3: flipped slices (horizontal, vertical, and inside flipped group) export unmirrored canvas pixels', async () => {
  const doc = blank('FlippedSlice')
  doc.schemaVersion = 10
  const leftRed = node('rectangle', 0, 0, 50, 100)
  leftRed.fills = [paint('#ff0000')]
  const rightBlue = node('rectangle', 50, 0, 50, 100)
  rightBlue.fills = [paint('#0000ff')]
  const hFlipped = node('slice', 0, 0, 100, 100)
  hFlipped.transform = [-1, 0, 0, 1, 100, 0]
  const vFlipped = node('slice', 0, 0, 100, 100)
  vFlipped.transform = [1, 0, 0, -1, 0, 100]
  const flippedGroup = node('group', 0, 0, 100, 100)
  flippedGroup.transform = [-1, 0, 0, 1, 100, 0]
  const nestedSlice = node('slice', 0, 0, 100, 100)
  flippedGroup.children = [nestedSlice.id]
  doc.nodes = {
    [leftRed.id]: leftRed,
    [rightBlue.id]: rightBlue,
    [hFlipped.id]: hFlipped,
    [vFlipped.id]: vFlipped,
    [flippedGroup.id]: flippedGroup,
    [nestedSlice.id]: nestedSlice,
  }
  doc.pages[0].children = [leftRed.id, rightBlue.id, hFlipped.id, vFlipped.id, flippedGroup.id]

  for (const id of [hFlipped.id, vFlipped.id, nestedSlice.id]) {
    const target = sliceExportTarget(doc, id)
    expect(target).toEqual({ kind: 'slice', bounds: { x: 0, y: 0, width: 100, height: 100 } })
    const asset = await exportImage(doc, doc.pages[0].id, 'png', 1, undefined, undefined, target)
    const img = decodePngRgba(new Uint8Array(await asset.blob.arrayBuffer()))
    expect(pixelAt(img, 10, 50)).toEqual([255, 0, 0, 255])
    expect(pixelAt(img, 90, 50)).toEqual([0, 0, 255, 255])
  }
})

test('#6670-4: unchecking exportGroupContentsOnly on an imported Sketch slice exports layerOptions 0 instead of bouncing back to 1', () => {
  const doc = blank('SketchSliceRoundTrip')
  doc.schemaVersion = 10
  const group = node('group', 0, 0, 120, 80)
  const rect = node('rectangle', 0, 0, 120, 80)
  const slice = node('slice', 0, 0, 120, 80)
  slice.name = 'ExportSlice'
  group.children = [rect.id, slice.id]
  doc.nodes = { [group.id]: group, [rect.id]: rect, [slice.id]: slice }
  doc.pages[0].children = [group.id]
  setSliceExportGroupContentsOnly(doc, slice, true)

  const initialZip = new Uint8Array(export_sketch_json(JSON.stringify(doc)))
  const imported = (parseDocumentJson(import_sketch_json(initialZip)) as { document: DesignDocument }).document
  const importedSlice = Object.values(imported.nodes).find(candidate => candidate.kind === 'slice')!
  expect(importedSlice).toBeDefined()

  setSliceExportGroupContentsOnly(imported, importedSlice, false)
  const reexportedZip = new Uint8Array(export_sketch_json(JSON.stringify(imported)))
  const files = unzipSync(reexportedZip)
  const pageEntry = Object.entries(files).find(([name]) => name.startsWith('pages/') && name.endsWith('.json'))!
  const pageJson = JSON.parse(new TextDecoder().decode(pageEntry[1])) as { layers: Array<Record<string, unknown>> }
  const findSlice = (layers: Array<Record<string, unknown>>): Record<string, unknown> | undefined => {
    for (const layer of layers) {
      if (layer._class === 'slice') return layer
      if (Array.isArray(layer.layers)) {
        const nested = findSlice(layer.layers as Array<Record<string, unknown>>)
        if (nested) return nested
      }
    }
    return undefined
  }
  const exportedSlice = findSlice(pageJson.layers)!
  expect((exportedSlice.exportOptions as { layerOptions: number }).layerOptions).toBe(0)
})

test('#6671-1: DevInspector exports default presets & ad-hoc layers on Display P3 docs, guards HDR until profile chosen, and applies transcode options', async () => {
  const doc = blank('DevP3')
  doc.schemaVersion = 10
  doc.rasterProfile = 'figma'
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  const p3Rect = node('rectangle', 0, 0, 80, 60)
  p3Rect.name = 'Hero'
  p3Rect.fills = [paint('color(display-p3 1 0.1 0.1 / 1)')]
  p3Rect.exportSettings = [
    { id: uid(), format: 'png', scale: 1, suffix: '' },
    { id: uid(), format: 'png', scale: 1, suffix: '@interlaced' },
  ]
  setLayerExportOptions(doc, p3Rect, 1, { interlacePng: true })
  const adHocRect = node('rectangle', 100, 0, 60, 40)
  adHocRect.name = 'Badge'
  adHocRect.fills = [paint('color(display-p3 0.1 0.8 0.2 / 1)')]
  const hdrRect = node('rectangle', 200, 0, 60, 40)
  hdrRect.name = 'HdrGlow'
  hdrRect.fills = [paint('color(display-p3 1.8 0.2 0.2 / 1)')]
  hdrRect.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  doc.nodes = { [p3Rect.id]: p3Rect, [adHocRect.id]: adHocRect, [hdrRect.id]: hdrRect }
  doc.pages[0].children = [p3Rect.id, adHocRect.id, hdrRect.id]

  const editor = new Editor(doc)
  editors.push(editor)
  const saveExportFile = vi.fn(async (req: { defaultName: string }) => ({
    status: 'ok' as const, saved: true as const, displayName: req.defaultName, revealToken: 'tok',
  }))
  ;(window as unknown as { coreDesktop: unknown }).coreDesktop = { version: 1, saveExportFile }

  const exportSpy = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'Hero.png',
    blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
  })
  const transcodeSpy = vi.spyOn(exportTranscode, 'transcodePngBlob').mockResolvedValue({
    blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }),
    lossyApplied: false,
    usedLosslessFallback: false,
  })

  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const renderFor = async (id: string) => {
    await act(async () => {
      editor.select([id])
      root!.render(
        <DevInspector editor={editor} document={editor.state.doc} page={editor.state.page} selection={[id]} locale="zh-CN" />,
      )
    })
  }

  await renderFor(p3Rect.id)
  expect(host.querySelector('[data-testid="dev-export-color-profile"]')).not.toBeNull()
  await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="dev-export-preset-0"]')!.click() })
  await vi.waitFor(() => expect(host!.querySelector('.dev-export [role="status"]')?.textContent).toBe('已导出 Hero.png'))
  expect(exportSpy.mock.calls[0][4]).toEqual({ space: 'display-p3', toneMap: 'clip' })

  await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="dev-export-preset-1"]')!.click() })
  await vi.waitFor(() => expect(transcodeSpy).toHaveBeenCalledTimes(1))
  expect(transcodeSpy.mock.calls[0][3]).toMatchObject({ interlacePng: true, colorSpace: 'display-p3' })

  await renderFor(adHocRect.id)
  await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="dev-export-as-button"]')!.click() })
  await vi.waitFor(() => expect(host!.querySelector('.dev-export [role="status"]')?.textContent).toBe('已导出 Badge.png'))
  expect(exportSpy.mock.calls.at(-1)![4]).toEqual({ space: 'display-p3', toneMap: 'clip' })

  // HDR layer still fails closed under DOCUMENT default (never silently clipped),
  // and succeeds once the user explicitly picks Display P3 in the color profile selector.
  await renderFor(hdrRect.id)
  await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="dev-export-preset-0"]')!.click() })
  await vi.waitFor(() => expect(host!.querySelector('.dev-export [role="alert"]')?.textContent).toContain('不会静默裁成 8 位'))
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[data-testid="dev-export-color-profile"]')!.click()
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="DISPLAY_P3"]')!.click()
  })
  await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="dev-export-preset-0"]')!.click() })
  await vi.waitFor(() => expect(host!.querySelector('.dev-export [role="status"]')?.textContent).toBe('已导出 HdrGlow.png'))
  expect(exportSpy.mock.calls.at(-1)![4]).toEqual({ space: 'display-p3', toneMap: 'clip' })
})

test('#6671-2: Copy as PNG rejects a slice overlapping an HDR layer while allowing non-overlapping and clean group-only slices', async () => {
  const doc = blank('HdrSliceClipboard')
  doc.schemaVersion = 10
  doc.rasterProfile = 'figma'
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  const hdrRect = node('rectangle', 0, 0, 100, 100)
  hdrRect.fills = [paint('color(display-p3 1.8 0.2 0.2 / 1)')]
  const coveringSlice = node('slice', 0, 0, 100, 100)
  const cleanGroup = node('group', 0, 0, 100, 100)
  const cleanRect = node('rectangle', 0, 0, 100, 100)
  cleanRect.fills = [paint('#00aa00')]
  const groupOnlySlice = node('slice', 0, 0, 100, 100)
  cleanGroup.children = [cleanRect.id, groupOnlySlice.id]
  const farRect = node('rectangle', 400, 400, 80, 80)
  farRect.fills = [paint('#0000ff')]
  const farSlice = node('slice', 400, 400, 80, 80)
  doc.nodes = {
    [hdrRect.id]: hdrRect,
    [coveringSlice.id]: coveringSlice,
    [cleanGroup.id]: cleanGroup,
    [cleanRect.id]: cleanRect,
    [groupOnlySlice.id]: groupOnlySlice,
    [farRect.id]: farRect,
    [farSlice.id]: farSlice,
  }
  doc.pages[0].children = [hdrRect.id, coveringSlice.id, cleanGroup.id, farRect.id, farSlice.id]
  setSliceExportGroupContentsOnly(doc, groupOnlySlice, true)

  const write = vi.fn(async () => ({ status: 'ok' as const }))
  ;(window as unknown as { coreDesktop: unknown }).coreDesktop = { version: 1, clipboard: { write } }

  const editor = new Editor(doc)
  editors.push(editor)

  editor.select([coveringSlice.id])
  await expect(copySelectionAsset(editor, 'png')).rejects.toThrow(/保留色彩配置的 PNG 导出/)
  expect(write).not.toHaveBeenCalled()

  editor.select([farSlice.id])
  await copySelectionAsset(editor, 'png')
  expect(write).toHaveBeenCalledTimes(1)

  editor.select([groupOnlySlice.id])
  await copySelectionAsset(editor, 'png')
  expect(write).toHaveBeenCalledTimes(2)
})

test('#6671-3: ExportPanel figmaMode slice preview, multi-page subdirectory disambiguation, and per-slot CSS variable replacement', () => {
  // 1. Figma sliceRegionTarget includes page background when figmaMode=true
  const sliceDoc = blank('FigmaSlicePreview')
  const slice = node('slice', 0, 0, 100, 60)
  sliceDoc.nodes[slice.id] = slice
  sliceDoc.pages[0].children = [slice.id]
  expect(sliceRegionTarget(sliceDoc, { x: 0, y: 0, width: 100, height: 60 }, { selectedSliceId: slice.id, figmaMode: true }).includePageBackground).toBe(true)
  expect(sliceRegionTarget(sliceDoc, { x: 0, y: 0, width: 100, height: 60 }, { selectedSliceId: slice.id, figmaMode: false }).includePageBackground).toBeUndefined()

  // 2. Multi-page document batch export preserves nested directories under page folder
  const multi = blank('MultiPageDirs')
  multi.schemaVersion = 10
  const homeIcon = node('rectangle', 0, 0, 24, 24)
  homeIcon.name = 'icons/arrow'
  homeIcon.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  const settingsIcon = node('rectangle', 0, 0, 24, 24)
  settingsIcon.name = 'icons/arrow'
  settingsIcon.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  multi.nodes = { [homeIcon.id]: homeIcon, [settingsIcon.id]: settingsIcon }
  multi.pages[0].name = 'Home'
  multi.pages[0].children = [homeIcon.id]
  multi.pages.push({ id: uid(), name: 'Settings', children: [settingsIcon.id], background: '#ffffff' })
  const plan = planAllAssets(multi, { scope: 'document', pageId: multi.pages[0].id, revision: 1 })
  expect(plan.tasks.map(task => task.path)).toEqual(['Home/icons/arrow.png', 'Settings/icons/arrow.png'])

  // 3. sketchCssAttributes replaces ONLY the bound fill/stop slot, never unbound slots sharing the same hex literal
  const cssDoc = blank('BoundFillSlot')
  cssDoc.schemaVersion = 4
  const box = node('rectangle', 0, 0, 100, 60)
  box.fills = [paint('#ff0000'), paint('#ff0000')]
  box.bindings = { 'fills.0.color': 'brand-red' }
  const system = emptySystem()
  system.collections.colors = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
  system.variables['brand-red'] = {
    name: 'Brand Red',
    kind: 'color',
    collection: 'colors',
    values: { Default: '#ff0000' },
    codeSyntax: { WEB: 'var(--brand-red)' },
  }
  cssDoc.designSystem = system
  cssDoc.nodes[box.id] = box
  cssDoc.pages[0].children = [box.id]

  const { text } = sketchCssAttributes(cssDoc, cssDoc.pages[0].id, [box.id])
  // Top fill (fills.1, unbound) stays #ff0000 while bottom fill (fills.0, bound) uses var(--brand-red).
  expect(text).toContain('linear-gradient(#ff0000,#ff0000),linear-gradient(var(--brand-red),var(--brand-red))')
})
