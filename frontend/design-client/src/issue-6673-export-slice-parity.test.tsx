import { readFileSync } from 'node:fs'
import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { unzipSync, unzlibSync } from 'fflate'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { parseDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { exportImage, layerExportTarget, sliceExportTarget } from './export'
import {
  pdfVectorIssues,
  readLayerExportOptions,
  readSliceIncludedLayerIds,
  readSliceLayerMode,
  setLayerExportOptions,
  setSliceLayerMode,
} from './export-metadata'
import { parseExportScaleInput } from './export-panel-scale'
import { ExportPanel } from './ExportPanel'
import {
  VectorEngine,
  export_sketch_json,
  import_sketch_json,
  transcode_export_png,
} from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import type { KernelOptions } from './kernel/client'
import { initializePicking } from './kernel/picking'
import { blank, effect, node, paint, stroke, uid, type DesignDocument } from './model'
import { NodeExportPanel } from './NodeExportPanel'
import { PendingEditContext } from './pending-edit-context'
import { installDom, installTestGlobals } from './test-dom'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
  'HTMLAnchorElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
  'FocusEvent', 'localStorage', 'SVGElement', 'DOMRect',
] as const

const bootstrap = await vi.hoisted(async () => {
  const { installDom: bootDom } = await import('./test-dom')
  return bootDom([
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
        if (request.options.exportFormat) {
          bytes = transcode_export_png(bytes, request.options.exportFormat, region.scale)
        }
        const copy = bytes.slice()
        this.onmessage?.({ data: { id: request.id, buffer: copy.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }
  terminate() { this.terminated = true }
}

function decodePngRgba(bytes: Uint8Array): { width: number; height: number; interlace: number; chunks: string[]; data: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0
  let height = 0
  let interlace = 0
  const chunks: string[] = []
  const idatParts: Uint8Array[] = []
  let offset = 8
  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false)
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    chunks.push(type)
    const chunk = bytes.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = view.getUint32(offset + 8, false)
      height = view.getUint32(offset + 12, false)
      interlace = bytes[offset + 20]
    } else if (type === 'IDAT') {
      idatParts.push(chunk)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  if (interlace !== 0) {
    return { width, height, interlace, chunks, data: new Uint8Array(0) }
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
  return { width, height, interlace, chunks, data }
}

function pixelAt(img: { width: number; data: Uint8Array }, x: number, y: number): [number, number, number, number] {
  const i = (y * img.width + x) * 4
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]
}

function hasJpegMarker(bytes: Uint8Array, markerByte: number): boolean {
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === markerByte) return true
  }
  return false
}

let dom: ReturnType<typeof installDom>
let root: Root | null = null
const editors: Editor[] = []
const createdBlobs: Array<{ url: string; blob: Blob }> = []

beforeEach(async () => {
  await initializePicking()
  dom = installDom(DOM_GLOBALS, '<!doctype html><html><body><div id="root"></div></body></html>', 'https://design.invalid/')
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    Worker: ExportCpuWorker,
    requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1 },
    cancelAnimationFrame: () => {},
  })
  createdBlobs.length = 0
  let blobIndex = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
    const url = `blob:issue-6673-${blobIndex++}`
    if (blob instanceof Blob) createdBlobs.push({ url, blob })
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
})

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount())
    root = null
  }
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

async function chooseAppSelect(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!trigger) throw new Error(`Missing AppSelect trigger: ${label}`)
  await act(async () => { trigger.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)
  if (!option) throw new Error(`Missing AppSelect option ${value} for ${label}`)
  await act(async () => { option.click() })
}

function setReactInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

function LiveNodeExportPanel({ editor, nodeId, figmaMode }: { editor: Editor; nodeId: string; figmaMode: boolean }) {
  const [, setTick] = useState(0)
  useEffect(() => editor.subscribe(() => setTick(t => t + 1)), [editor])
  const current = editor.state.doc.nodes[nodeId]
  if (!current) return null
  return (
    <PendingEditContext.Provider value={editor}>
      <NodeExportPanel editor={editor} node={current} figmaMode={figmaMode} />
    </PendingEditContext.Provider>
  )
}

test('#6673-III.1: NodeExportPanel enables Ignore overlapping layers & Include bounding box for non-text SVG/PDF presets and runtime honors both', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blank('SvgPdfRegion')
  doc.schemaVersion = 10
  const targetRect = node('rectangle', 20, 30, 100, 60)
  targetRect.name = 'TargetCard'
  targetRect.fills = [paint('#cc2222')]
  const outStroke = stroke('#111111', 20)
  outStroke.align = 'outside'
  targetRect.strokes = [outStroke]
  targetRect.exportSettings = [
    { id: uid(), format: 'svg', scale: 1, suffix: '' },
    { id: uid(), format: 'pdf', scale: 1, suffix: '' },
  ]
  const overlapBadge = node('rectangle', 50, 40, 40, 30)
  overlapBadge.name = 'OverlapBadge'
  overlapBadge.fills = [paint('#2244dd')]
  doc.nodes = { [targetRect.id]: targetRect, [overlapBadge.id]: overlapBadge }
  doc.pages[0].children = [targetRect.id, overlapBadge.id]

  const editor = new Editor(doc)
  editors.push(editor)
  root = createRoot(document.getElementById('root') as HTMLElement)

  await act(async () => {
    root?.render(<LiveNodeExportPanel editor={editor} nodeId={targetRect.id} figmaMode />)
  })

  // Open SVG preset options (row 0) and verify BOTH checkboxes appear on a non-text rectangle.
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="Export options 1"]')?.click()
  })
  const svgPopover = document.querySelector<HTMLElement>('[aria-label="Export options panel 1"]')
  expect(svgPopover).not.toBeNull()
  expect(svgPopover?.textContent).toContain('Ignore overlapping layers')
  expect(svgPopover?.textContent).toContain('Include bounding box')

  // Toggle SVG: uncheck Ignore overlapping layers (contentsOnly=false) and check Include bounding box (useAbsoluteBounds=true).
  const svgCheckboxes = [...(svgPopover?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])]
  expect(svgCheckboxes[0].checked).toBe(true) // Ignore overlapping layers
  expect(svgCheckboxes[1].checked).toBe(false) // Include bounding box
  await act(async () => { svgCheckboxes[0].click() })
  await act(async () => { svgCheckboxes[1].click() })

  expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[targetRect.id], 0)).toMatchObject({
    contentsOnly: false,
    useAbsoluteBounds: true,
  })

  // Open PDF preset options (row 1) and verify BOTH checkboxes appear for PDF too.
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="Export options 2"]')?.click()
  })
  const pdfPopover = document.querySelector<HTMLElement>('[aria-label="Export options panel 2"]')
  expect(pdfPopover).not.toBeNull()
  expect(pdfPopover?.textContent).toContain('Ignore overlapping layers')
  expect(pdfPopover?.textContent).toContain('Include bounding box')
  const pdfCheckboxes = [...(pdfPopover?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])]
  await act(async () => { pdfCheckboxes[0].click() })
  await act(async () => { pdfCheckboxes[1].click() })
  expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[targetRect.id], 1)).toMatchObject({
    contentsOnly: false,
    useAbsoluteBounds: true,
  })

  // Runtime SVG verification:
  // 1) Default (contentsOnly=true, useAbsoluteBounds=false) isolates targetRect with outside stroke ink (140x100) and excludes overlapBadge.
  const isolatedDoc = structuredClone(doc)
  const isolatedSvgTarget = layerExportTarget(isolatedDoc, doc.pages[0].id, isolatedDoc.nodes[targetRect.id], 0, true)
  const isolatedSvg = await exportImage(isolatedDoc, doc.pages[0].id, 'svg', 1, undefined, undefined, isolatedSvgTarget)
  const isolatedSvgText = await isolatedSvg.blob.text()
  expect(isolatedSvgText).toContain('width="140"')
  expect(isolatedSvgText).toContain('height="100"')
  expect(isolatedSvgText).not.toContain('#2244dd')

  // 2) useAbsoluteBounds=true, contentsOnly=true keeps exact bounding box (100x60) and excludes overlapBadge.
  const bboxDoc = structuredClone(doc)
  setLayerExportOptions(bboxDoc, bboxDoc.nodes[targetRect.id], 0, { contentsOnly: true, useAbsoluteBounds: true })
  const bboxSvgTarget = layerExportTarget(bboxDoc, doc.pages[0].id, bboxDoc.nodes[targetRect.id], 0, true)
  expect(bboxSvgTarget).toEqual({ kind: 'selection', nodeIds: [targetRect.id], bounds: { x: 20, y: 30, width: 100, height: 60 } })
  const bboxSvg = await exportImage(bboxDoc, doc.pages[0].id, 'svg', 1, undefined, undefined, bboxSvgTarget)
  const bboxSvgText = await bboxSvg.blob.text()
  expect(bboxSvgText).toContain('width="100"')
  expect(bboxSvgText).toContain('height="60"')
  expect(bboxSvgText).not.toContain('#2244dd')

  // 3) contentsOnly=false, useAbsoluteBounds=true includes overlapBadge inside the 100x60 bounding box for BOTH SVG and PDF!
  const overlapSvgTarget = layerExportTarget(editor.state.doc, doc.pages[0].id, editor.state.doc.nodes[targetRect.id], 0, true)
  expect(overlapSvgTarget).toEqual({ kind: 'slice', bounds: { x: 20, y: 30, width: 100, height: 60 } })
  const overlapSvg = await exportImage(editor.state.doc, doc.pages[0].id, 'svg', 1, undefined, undefined, overlapSvgTarget)
  const overlapSvgText = await overlapSvg.blob.text()
  expect(overlapSvgText).toContain('width="100"')
  expect(overlapSvgText).toContain('height="60"')
  expect(overlapSvgText).toContain('#2244dd')

  const overlapPdfTarget = layerExportTarget(editor.state.doc, doc.pages[0].id, editor.state.doc.nodes[targetRect.id], 1, true)
  expect(overlapPdfTarget).toEqual({ kind: 'slice', bounds: { x: 20, y: 30, width: 100, height: 60 } })
  const overlapPdf = await exportImage(editor.state.doc, doc.pages[0].id, 'pdf-vector', 1, undefined, undefined, overlapPdfTarget)
  const isolatedPdf = await exportImage(bboxDoc, doc.pages[0].id, 'pdf-vector', 1, undefined, undefined, bboxSvgTarget)
  const overlapPdfBytes = new Uint8Array(await overlapPdf.blob.arrayBuffer())
  const isolatedPdfBytes = new Uint8Array(await isolatedPdf.blob.arrayBuffer())
  expect(new TextDecoder().decode(overlapPdfBytes.subarray(0, 5))).toBe('%PDF-')
  expect(overlapPdf.width).toBe(100)
  expect(overlapPdf.height).toBe(60)
  expect(overlapPdfBytes).not.toEqual(isolatedPdfBytes)
})

test('#6673-III.3: Sketch Export All Artboards supports JPEG, WebP, SVG, PDF (vector), and PDF (exact bitmap)', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('ArtboardFormats')
  doc.schemaVersion = 10
  const boardA = node('frame', 0, 0, 80, 60)
  boardA.name = 'ScreenA'
  boardA.fills = [paint('#ee3333')]
  const boardB = node('frame', 120, 0, 90, 50)
  boardB.name = 'ScreenB'
  boardB.fills = [paint('#33aa55')]
  doc.nodes = { [boardA.id]: boardA, [boardB.id]: boardB }
  doc.pages[0].children = [boardA.id, boardB.id]

  const editor = new Editor(doc)
  editors.push(editor)
  root = createRoot(document.getElementById('root') as HTMLElement)
  await act(async () => { root?.render(<ExportPanel editor={editor} initialTarget="page" onClose={() => {}} />) })

  // Uncheck 2x and 3x so each artboard generates 1 file for crisp assertions.
  const pillCheckbox = (label: string) => [...document.querySelectorAll<HTMLElement>('.dialog-pill-check')]
    .find(el => el.textContent?.trim() === label)?.querySelector<HTMLInputElement>('input')
  await act(async () => { pillCheckbox('2x')?.click() })
  await act(async () => { pillCheckbox('3x')?.click() })

  // Enable "分别导出勾选的画板"
  const artboardToggle = [...document.querySelectorAll<HTMLLabelElement>('.export-artboard-grid label.check-row')]
    .find(el => el.textContent?.includes('分别导出勾选的画板'))?.querySelector<HTMLInputElement>('input')
  expect(artboardToggle).not.toBeNull()
  await act(async () => { artboardToggle?.click() })

  const formats = [
    { value: 'jpeg', buttonText: '生成 JPEG', ext: '.jpg', checkBytes: (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8 },
    { value: 'webp', buttonText: '生成 WEBP', ext: '.webp', checkBytes: (b: Uint8Array) => new TextDecoder().decode(b.subarray(0, 4)) === 'RIFF' },
    { value: 'svg', buttonText: '生成 SVG', ext: '.svg', checkBytes: (b: Uint8Array) => new TextDecoder().decode(b).includes('<svg') },
    { value: 'pdf-vector', buttonText: '生成 PDF（矢量）', ext: '.pdf', checkBytes: (b: Uint8Array) => new TextDecoder().decode(b.subarray(0, 5)) === '%PDF-' },
    { value: 'pdf', buttonText: '生成 PDF', ext: '.pdf', checkBytes: (b: Uint8Array) => new TextDecoder().decode(b.subarray(0, 5)) === '%PDF-' },
  ] as const

  for (const spec of formats) {
    createdBlobs.length = 0
    await chooseAppSelect('导出图像格式', spec.value)
    // Artboard checklist must remain visible for every supported format, including SVG and vector PDF!
    expect(document.querySelector('.export-artboard-grid')).not.toBeNull()
    const generateBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === spec.buttonText)
    expect(generateBtn, `Missing generate button for ${spec.value}`).toBeDefined()
    await act(async () => { generateBtn?.click() })
    await vi.waitFor(() => {
      const links = document.querySelectorAll<HTMLAnchorElement>('.export-assets a')
      expect(links.length, `${spec.value}: status=${document.querySelector('[role="status"]')?.textContent ?? ''}`).toBe(2)
    })
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.export-assets a')]
    expect(links.every(a => a.download.endsWith(spec.ext))).toBe(true)
    expect(links.some(a => a.download.includes('ScreenA'))).toBe(true)
    expect(links.some(a => a.download.includes('ScreenB'))).toBe(true)
    expect(createdBlobs).toHaveLength(2)
    for (const item of createdBlobs) {
      const bytes = new Uint8Array(await item.blob.arrayBuffer())
      expect(spec.checkBytes(bytes), `Invalid bytes for ${spec.value}`).toBe(true)
    }
  }
})

test('#6673-III.4: ExportPanel aligns svgIncludeId, svgSimplifyStroke, saveForWeb, interlacePng, progressiveJpeg, and 100w/100h scale constraints', async () => {
  // Unit-check scale constraint parser first.
  expect(parseExportScaleInput('100w', 8192)).toEqual({ ok: true, size: { unit: 'w', value: 100 } })
  expect(parseExportScaleInput('200h', 8192)).toEqual({ ok: true, size: { unit: 'h', value: 200 } })
  expect(parseExportScaleInput('1.5x', 8192)).toEqual({ ok: true, size: { unit: 'x', value: 1.5 } })
  expect(parseExportScaleInput('12.5w', 8192)).toEqual({ ok: false, reason: 'invalid_dimension' })
  expect(parseExportScaleInput('0h', 8192)).toEqual({ ok: false, reason: 'invalid_dimension' })

  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('PanelOptions')
  doc.schemaVersion = 10
  const box = node('rectangle', 0, 0, 200, 100)
  box.name = 'HeroBox'
  box.fills = [paint('#3366cc')]
  box.strokes = [stroke('#111111', 8)]
  doc.nodes = { [box.id]: box }
  doc.pages[0].children = [box.id]

  const editor = new Editor(doc)
  editor.select([box.id])
  editors.push(editor)
  root = createRoot(document.getElementById('root') as HTMLElement)
  await act(async () => { root?.render(<ExportPanel editor={editor} onClose={() => {}} />) })

  // 1) PNG: 100w and 200h width/height constraints + Interlace PNG + Save for the web
  const pillCheckbox = (label: string) => [...document.querySelectorAll<HTMLElement>('.dialog-pill-check')]
    .find(el => el.textContent?.trim() === label)?.querySelector<HTMLInputElement>('input')
  await act(async () => { pillCheckbox('1x')?.click() })
  await act(async () => { pillCheckbox('2x')?.click() })
  await act(async () => { pillCheckbox('3x')?.click() })

  const customInput = document.querySelector<HTMLInputElement>('input[aria-label="自定义导出倍率"]') as HTMLInputElement
  const addScaleBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '添加倍率') as HTMLButtonElement
  await act(async () => { setReactInputValue(customInput, '100w') })
  await act(async () => { addScaleBtn.click() })
  await act(async () => { setReactInputValue(customInput, '200h') })
  await act(async () => { addScaleBtn.click() })
  expect([...document.querySelectorAll('.dialog-pill-check')].map(el => el.textContent?.trim())).toContain('100w')
  expect([...document.querySelectorAll('.dialog-pill-check')].map(el => el.textContent?.trim())).toContain('200h')

  const interlaceBox = document.querySelector<HTMLInputElement>('input[aria-label="交错 PNG"]')
  const saveForWebBox = document.querySelector<HTMLInputElement>('input[aria-label="存储为 Web 所用格式"]')
  expect(interlaceBox).not.toBeNull()
  expect(saveForWebBox).not.toBeNull()
  await act(async () => { interlaceBox?.click() })
  await act(async () => { saveForWebBox?.click() })

  createdBlobs.length = 0
  await act(async () => {
    ;[...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '生成 PNG')?.click()
  })
  await vi.waitFor(() => {
    const status = document.querySelector('footer [role="status"]')?.textContent ?? ''
    expect(document.querySelectorAll('.export-assets a'), `footer status=${status}`).toHaveLength(2)
  })
  const pngLinks = [...document.querySelectorAll<HTMLAnchorElement>('.export-assets a')]
  expect(pngLinks.map(a => a.download)).toEqual([
    expect.stringContaining('@100w.png'),
    expect.stringContaining('@200h.png'),
  ])
  const pngW = decodePngRgba(new Uint8Array(await createdBlobs[0].blob.arrayBuffer()))
  const pngH = decodePngRgba(new Uint8Array(await createdBlobs[1].blob.arrayBuffer()))
  expect(pngW.width).toBe(100)
  expect(pngH.height).toBe(200)
  expect(pngW.interlace).toBe(1) // Adam7 interlaced PNG
  expect(pngW.chunks).not.toContain('iCCP') // Save for the web strips color profile chunks

  // 2) JPEG: Progressive JPG (SOF2 = 0xFFC2)
  await chooseAppSelect('导出图像格式', 'jpeg')
  const progressiveBox = document.querySelector<HTMLInputElement>('input[aria-label="渐进式 JPG"]')
  expect(progressiveBox).not.toBeNull()
  await act(async () => { progressiveBox?.click() })
  createdBlobs.length = 0
  await act(async () => {
    ;[...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '生成 JPEG')?.click()
  })
  await vi.waitFor(() => {
    const status = document.querySelector('[role="status"]')?.textContent ?? ''
    expect(document.querySelectorAll('.export-assets a'), `status=${status}`).toHaveLength(2)
  })
  const jpgBytes = new Uint8Array(await createdBlobs[0].blob.arrayBuffer())
  expect(hasJpegMarker(jpgBytes, 0xc2)).toBe(true) // SOF2 progressive JPEG

  // 3) SVG: svgIncludeId + svgSimplifyStroke
  await chooseAppSelect('导出图像格式', 'svg')
  const includeIdBox = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    .find(el => el.getAttribute('aria-label') === '包含 "id" 属性')
  const simplifyStrokeBox = document.querySelector<HTMLInputElement>('input[aria-label="简化描边"]')
  expect(includeIdBox?.checked).toBe(false)
  expect(simplifyStrokeBox?.checked).toBe(true)
  await act(async () => { includeIdBox?.click() })
  await act(async () => { simplifyStrokeBox?.click() }) // uncheck -> outline strokes

  createdBlobs.length = 0
  await act(async () => {
    ;[...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '生成 SVG')?.click()
  })
  await vi.waitFor(() => expect(document.querySelectorAll('.export-assets a')).toHaveLength(1))
  const svgText = await createdBlobs[0].blob.text()
  expect(svgText).toContain('id="HeroBox"')
  expect(svgText).not.toContain('stroke="#111111"') // stroke was outlined into a filled path when simplifyStroke=false
})

test('#6673-III.5: Sketch Slice layerOptions: 2 (includedLayerIds) works across PNG, SVG, PDF, .sketch round-trip, NodeExportPanel, and ExportPanel', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('SliceIncludedLayers')
  doc.schemaVersion = 10
  const redRect = node('rectangle', 0, 0, 50, 100)
  redRect.name = 'RedLeft'
  redRect.fills = [paint('#ff0000')]
  const blueRect = node('rectangle', 50, 0, 50, 100)
  blueRect.name = 'BlueRight'
  blueRect.fills = [paint('#0000ff')]
  // Give blueRect a blur effect so we also prove unselected layers do NOT force vector PDF fallback!
  const blur = effect('blur')
  blur.radius = 8
  blueRect.effects = [blur]
  const slice = node('slice', 0, 0, 100, 100)
  slice.name = 'SelectiveSlice'
  slice.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  doc.nodes = { [redRect.id]: redRect, [blueRect.id]: blueRect, [slice.id]: slice }
  doc.pages[0].children = [redRect.id, blueRect.id, slice.id]

  const editor = new Editor(doc)
  editors.push(editor)
  root = createRoot(document.getElementById('root') as HTMLElement)

  // 1) Configure layerOptions: 2 via NodeExportPanel UI
  await act(async () => {
    root?.render(<LiveNodeExportPanel editor={editor} nodeId={slice.id} figmaMode={false} />)
  })
  const specifiedToggle = document.querySelector<HTMLInputElement>('input[aria-label="仅导出指定图层"]')
  expect(specifiedToggle).not.toBeNull()
  expect(specifiedToggle?.checked).toBe(false)
  await act(async () => { specifiedToggle?.click() })

  const list = document.querySelector('[data-testid="slice-included-layers-list"]')
  expect(list).not.toBeNull()
  const redCheck = list?.querySelector<HTMLInputElement>('input[aria-label="包含图层 RedLeft"]')
  expect(redCheck).not.toBeNull()
  await act(async () => { redCheck?.click() })

  expect(readSliceLayerMode(editor.state.doc, editor.state.doc.nodes[slice.id])).toBe(2)
  expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toEqual([redRect.id])

  // 2) Runtime PNG export: red pixels present at (20,50), blue excluded (transparent) at (75,50)!
  const target = sliceExportTarget(editor.state.doc, slice.id)
  expect(target).toMatchObject({ kind: 'slice', includedLayerIds: [redRect.id] })
  const pngAsset = await exportImage(editor.state.doc, doc.pages[0].id, 'png', 1, undefined, undefined, target)
  const pngImg = decodePngRgba(new Uint8Array(await pngAsset.blob.arrayBuffer()))
  expect(pixelAt(pngImg, 20, 50)).toEqual([255, 0, 0, 255])
  expect(pixelAt(pngImg, 75, 50)).toEqual([0, 0, 0, 0])

  // 3) Runtime SVG export: contains RedLeft (#ff0000), excludes BlueRight (#0000ff)!
  const svgAsset = await exportImage(editor.state.doc, doc.pages[0].id, 'svg', 1, undefined, undefined, target)
  const svgText = await svgAsset.blob.text()
  expect(svgText).toContain('#ff0000')
  expect(svgText).not.toContain('#0000ff')

  // 4) Runtime Vector PDF export: BlueRight's blur is ignored so PDF stays pure vector (fallback undefined)!
  expect(pdfVectorIssues(editor.state.doc, doc.pages[0].id, target)).toEqual([])
  const pdfAsset = await exportImage(editor.state.doc, doc.pages[0].id, 'pdf-vector', 1, undefined, undefined, target)
  expect(pdfAsset.vector).toBe(true)
  expect(pdfAsset.fallback).toBeUndefined()

  // 5) Empty includedLayerIds ([] with layerOptions: 2) fails closed to an empty transparent slice (never leaks all layers)!
  const emptyDoc = structuredClone(editor.state.doc)
  setSliceLayerMode(emptyDoc, emptyDoc.nodes[slice.id], 2, [])
  const emptyTarget = sliceExportTarget(emptyDoc, slice.id)
  expect(emptyTarget).toMatchObject({ kind: 'slice', includedLayerIds: [] })
  const emptyPng = await exportImage(emptyDoc, doc.pages[0].id, 'png', 1, undefined, undefined, emptyTarget)
  const emptyImg = decodePngRgba(new Uint8Array(await emptyPng.blob.arrayBuffer()))
  expect(pixelAt(emptyImg, 20, 50)).toEqual([0, 0, 0, 0])
  expect(pixelAt(emptyImg, 75, 50)).toEqual([0, 0, 0, 0])
  const emptySvg = await exportImage(emptyDoc, doc.pages[0].id, 'svg', 1, undefined, undefined, emptyTarget)
  expect(await emptySvg.blob.text()).not.toContain('#ff0000')

  // 6) .sketch round-trip preserves layerOptions: 2 and includedLayerIds!
  const exportedZip = new Uint8Array(export_sketch_json(JSON.stringify(editor.state.doc)))
  const files = unzipSync(exportedZip)
  const pageEntry = Object.entries(files).find(([name]) => name.startsWith('pages/') && name.endsWith('.json'))
  expect(pageEntry).toBeDefined()
  const pageJson = JSON.parse(new TextDecoder().decode(pageEntry?.[1])) as { layers: Array<Record<string, unknown>> }
  const exportedSlice = pageJson.layers.find(layer => layer._class === 'slice') as { exportOptions: { layerOptions: number; includedLayerIds: string[] } }
  expect(exportedSlice.exportOptions.layerOptions).toBe(2)
  expect(exportedSlice.exportOptions.includedLayerIds).toEqual([redRect.id])

  const reimported = (parseDocumentJson(import_sketch_json(exportedZip)) as { document: DesignDocument }).document
  const reimportedSlice = Object.values(reimported.nodes).find(n => n.kind === 'slice')
  expect(reimportedSlice).toBeDefined()
  if (reimportedSlice) {
    expect(readSliceLayerMode(reimported, reimportedSlice)).toBe(2)
    const rtTarget = sliceExportTarget(reimported, reimportedSlice.id)
    expect(rtTarget.includedLayerIds).toHaveLength(1)
  }

  // 7) ExportPanel canvas slice mode loads & honors layerOptions: 2 includedLayerIds
  await act(async () => { root?.render(<ExportPanel editor={editor} initialTarget="page" onClose={() => {}} />) })
  const sliceRadio = [...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')][2]
  await act(async () => { sliceRadio.click() })
  await chooseAppSelect('选择画布切片', slice.id)
  const panelSpecified = document.querySelector<HTMLInputElement>('input[aria-label="仅导出指定图层"]')
  expect(panelSpecified?.checked).toBe(true)
  expect(document.querySelector('[data-testid="export-panel-slice-included-layers"]')).not.toBeNull()
})
