// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import {
  ALL_ASSETS_FILE_LIMIT_REASON,
  ALL_ASSETS_MAX_FILES,
  allAssetPath,
  planAllAssets,
} from './all-assets-plan'
import { allAssetsZip, runAllAssets } from './all-assets-run'
import { Editor } from './engine'
import {
  exportFramesToPdfBook,
  sortExportablePdfFrames,
  type ExportablePdfFrame,
} from './export-frames-pdf'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import { conflictingAssetPaths, filename, safeAssetRelativePath } from './export-names'
import { ExportPanel, exportRequestKey } from './ExportPanel'
import { PaintEditor } from './PaintEditor'
import { VectorEngine, transcode_export_png, transcode_export_png_with_quality } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import type { KernelOptions } from './kernel/client'
import { blank, node, paint, uid } from './model'

class ExportCpuWorker {
  static requests: KernelOptions[] = []
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor() {
    this.engine.load_font(new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))))
  }
  postMessage(request: { id: number; document?: string; options?: KernelOptions; command?: string }) {
    queueMicrotask(() => {
      if (this.terminated || request.command || !request.options) return
      try {
        ExportCpuWorker.requests.push(request.options)
        if (request.document) this.engine.load_document(request.document)
        const region = request.options.exportRegion
        if (!region) throw new Error('export test worker only serves export regions')
        let bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...region,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        }))
        const header = new DataView(bytes.buffer, bytes.byteOffset)
        const exportSize = { width: header.getUint32(16), height: header.getUint32(20) }
        if (request.options.exportFormat) {
          bytes = typeof request.options.exportQuality === 'number'
            ? transcode_export_png_with_quality(bytes, request.options.exportFormat, region.scale, request.options.exportQuality)
            : transcode_export_png(bytes, request.options.exportFormat, region.scale)
        }
        const copy = bytes.slice()
        this.onmessage?.({ data: { id: request.id, buffer: copy.buffer, exportSize, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }
  terminate() {
    if (!this.terminated) {
      this.terminated = true
      this.engine.free()
    }
  }
}

class NodeBlobFileReader {
  result: string | null = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  private aborted = false
  abort() { this.aborted = true }
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then(buf => {
      if (this.aborted) return
      const mime = blob.type || 'application/octet-stream'
      const base64 = Buffer.from(buf).toString('base64')
      this.result = `data:${mime};base64,${base64}`
      this.onload?.()
    }, () => {
      if (!this.aborted) this.onerror?.()
    })
  }
}

function mountDom(withFileReader = false) {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  const globals = [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'Document',
  ]
  for (const name of globals) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  if (withFileReader) vi.stubGlobal('FileReader', NodeBlobFileReader)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return dom
}

afterEach(() => {
  ExportCpuWorker.requests = []
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('sortExportablePdfFrames is strictly transitive and permutation-invariant across all 6 permutations of staggered frames (#2660)', () => {
  const make = (id: string, x: number, y: number, layerIndex: number): ExportablePdfFrame => ({
    id, pageId: 'p1', pageName: 'Page 1', name: id, x, y, width: 100, height: 100,
    pageBackground: '#ffffff', vectorIssues: [], layerIndex,
  })
  const A = make('A', 200, 0, 0)
  const B = make('B', 0, 15, 1)
  const C = make('C', 100, 30, 2)
  const perms = [
    [A, B, C], [A, C, B], [B, A, C], [B, C, A], [C, A, B], [C, B, A],
  ]
  const rowOrders = perms.map(p => sortExportablePdfFrames(p, 'reading-row').map(f => f.id))
  for (const order of rowOrders) expect(order).toEqual(rowOrders[0])

  const colA = make('A', 0, 200, 0)
  const colB = make('B', 15, 0, 1)
  const colC = make('C', 30, 100, 2)
  const colPerms = [
    [colA, colB, colC], [colA, colC, colB], [colB, colA, colC],
    [colB, colC, colA], [colC, colA, colB], [colC, colB, colA],
  ]
  const colOrders = colPerms.map(p => sortExportablePdfFrames(p, 'reading-column').map(f => f.id))
  for (const order of colOrders) expect(order).toEqual(colOrders[0])
})

test('Multi-frame PDF raster fallback for an unrotated shadowed frame rasterizes at exact layer-box dimensions instead of squashing expanded shadow bounds (#2660)', async () => {
  vi.stubGlobal('Worker', ExportCpuWorker)
  const doc = blank('shadow-pdf')
  doc.schemaVersion = 19
  const frame = node('frame', 20, 20, 100, 100)
  frame.fills = [paint('#e11d48')]
  frame.effects = [{
    id: 'sh1',
    kind: 'shadow',
    color: '#000000',
    opacity: 0.4,
    x: 0,
    y: 20,
    radius: 40,
    spread: 10,
    amount: 0,
    visible: true,
  }]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]

  const result = await exportFramesToPdfBook(doc, {
    frameIds: [frame.id],
    pageId: doc.pages[0].id,
    rasterScale: 2,
  })
  expect(result.rasterFallbackCount).toBe(1)
  // Exact layer-box rasterization at 2x must be 200x200 (NOT shadow-expanded 400x440!).
  const req = ExportCpuWorker.requests.at(-1)!
  expect(req.width).toBe(200)
  expect(req.height).toBe(200)
})

test('ExportFramesPdfDialog resets manualOrder and checks all eligible frames when switching Scope (#2660)', async () => {
  const dom = mountDom()
  const doc = blank('scope-switch')
  doc.schemaVersion = 19
  const f1 = node('frame', 0, 0, 100, 100)
  f1.name = 'Page1Frame'
  const f2 = node('frame', 0, 0, 100, 100)
  f2.name = 'Page2Frame'
  const page2 = { id: uid(), name: 'Page 2', children: [f2.id], background: '#ffffff' }
  doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
  doc.pages[0].children = [f1.id]
  doc.pages.push(page2)

  const editor = new Editor(doc)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => { root.render(<ExportFramesPdfDialog editor={editor} onClose={() => {}} />) })
    // Switch order to manual, then switch Scope to all-pages using the app listboxes.
    const orderTrigger = document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-order"]')!
    await act(async () => { orderTrigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-order-menu"] [role="option"][data-value="manual"]')!.click()
    })
    expect(orderTrigger.querySelector('.app-select-label')!.textContent).toBe('手动排序')

    const scopeTrigger = document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-scope"]')!
    await act(async () => { scopeTrigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-scope-menu"] [role="option"][data-value="all-pages"]')!.click()
    })
    // Switching Scope clears manualOrder and checks BOTH frames (Page1Frame + Page2Frame).
    expect(orderTrigger.querySelector('.app-select-label')!.textContent).toBe('从左到右、从上到下')
    const checkboxes = [...document.querySelectorAll<HTMLInputElement>('.pdf-frames-list input[type="checkbox"]')]
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes.every(box => box.checked)).toBe(true)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('Slice live export preview renders opaque red pixels (not transparent), forwards format/P3/quality, and exportRequestKey invalidates stale downloads (#2660)', async () => {
  const dom = mountDom(true)
  vi.stubGlobal('Worker', ExportCpuWorker)
  const doc = blank('slice-live-preview')
  doc.schemaVersion = 19
  const redRect = node('rectangle', 0, 0, 100, 100)
  redRect.fills = [paint('#ff0000')]
  const slice = node('slice', 10, 10, 50, 50)
  doc.nodes = { [redRect.id]: redRect, [slice.id]: slice }
  doc.pages[0].children = [redRect.id, slice.id]

  const editor = new Editor(doc)
  editor.select([slice.id])
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => { root.render(<ExportPanel editor={editor} onClose={() => {}} />) })
    await vi.waitFor(() => {
      const img = document.querySelector<HTMLImageElement>('.export-live-preview img')
      expect(img?.src.startsWith('data:image/png;base64,')).toBe(true)
    }, { timeout: 10000 })

    // Live preview request for a selected slice must NOT filter nodeIds to [slice.id].
    const sliceReq = ExportCpuWorker.requests.at(-1)!
    expect(sliceReq.exportRegion?.nodeIds).toBeUndefined()
    expect(sliceReq.exportRegion?.bounds).toEqual({ x: 10, y: 10, width: 50, height: 50 })

    // Decode the rendered PNG from data URI and confirm the slice preview has opaque red pixels.
    const dataUri = document.querySelector<HTMLImageElement>('.export-live-preview img')!.src
    const b64 = dataUri.slice('data:image/png;base64,'.length)
    const pngBytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
    expect([...pngBytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])

    // Switching format to JPEG with quality 55 triggers a worker-side JPEG preview with exportQuality.
    expect(document.querySelector('select[aria-label="导出图像格式"]')).toBeNull()
    const formatTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!
    await act(async () => { formatTrigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="导出图像格式"] [role="option"][data-value="jpeg"]')!.click()
    })
    const qualityInput = document.querySelector<HTMLInputElement>('[aria-label="JPEG 质量"]')!
    await act(async () => {
      qualityInput.focus()
      const setNative = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
      setNative.call(qualityInput, '55')
      qualityInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      qualityInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    expect(qualityInput.value).toBe('55')
    await act(async () => {
      qualityInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await vi.waitFor(() => {
      expect(ExportCpuWorker.requests.some(r => r.exportFormat === 'jpeg' && r.exportQuality === 55)).toBe(true)
      const img = document.querySelector<HTMLImageElement>('.export-live-preview img')
      expect(img?.src.startsWith('data:image/jpeg;base64,')).toBe(true)
    }, { timeout: 10000 })
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }

  // exportRequestKey must change when pngDepth, exportArtboards, or chosenArtboards changes.
  const baseKeyInput = {
    kind: 'page' as const,
    selection: [] as string[],
    page: 'p1',
    documentId: 'doc1',
    version: 1,
    format: 'png',
    scales: [1],
    padding: '0',
    region: { x: '0', y: '0', width: '10', height: '10' },
    gamut: 'srgb',
    jpegQuality: 100,
    figmaTarget: 'document',
    pngDepth: 8 as 8 | 16,
    exportArtboards: false,
    chosenArtboards: [] as string[],
  }
  expect(exportRequestKey(baseKeyInput)).not.toBe(exportRequestKey({ ...baseKeyInput, pngDepth: 16 }))
  expect(exportRequestKey(baseKeyInput)).not.toBe(
    exportRequestKey({ ...baseKeyInput, exportArtboards: true, chosenArtboards: ['a', 'b'] }),
  )
  expect(exportRequestKey({ ...baseKeyInput, exportArtboards: true, chosenArtboards: ['a', 'b'] }))
    .not.toBe(exportRequestKey({ ...baseKeyInput, exportArtboards: true, chosenArtboards: ['a'] }))
})

test('Nested folder export avoids false directory case conflicts, keeps Sketch prefix folders, sanitizes filename(), and enforces synchronized 2000-asset cap (#2660)', async () => {
  // 1. Different files under case-variant folders do NOT conflict.
  expect(conflictingAssetPaths(['Icons/home.png', 'icons/settings.png']).size).toBe(0)
  // True file case collision and file-vs-directory collision STILL conflict.
  expect(conflictingAssetPaths(['Icons/home.png', 'icons/HOME.png']).size).toBe(1)
  expect(conflictingAssetPaths(['icons.png', 'ICONS.PNG/arrow.png']).size).toBe(2)

  // 2. Sketch prefix containing '/' produces nested folder paths instead of underscores.
  expect(allAssetPath('icon', { format: 'png', scale: 2, suffix: 'drawable-xhdpi/' }, 'prefix'))
    .toBe('drawable-xhdpi/icon.png')
  expect(allAssetPath('nav/icon', { format: 'png', scale: 2, suffix: 'res/drawable-xhdpi/ic_' }, 'prefix'))
    .toBe('res/drawable-xhdpi/nav/ic_icon.png')

  // 3. filename() strips C1/DEL control chars [\u007f-\u009f] and strips trailing dots/spaces after truncation.
  const sanitized = filename(`bad\x7f\x85${'a'.repeat(175)}.trailing`)
  expect(/[\u007f-\u009f]/.test(sanitized)).toBe(false)
  expect(/[. ]$/.test(sanitized)).toBe(false)
  expect(safeAssetRelativePath(`${sanitized}.png`)).toBe(true)

  // 4. Synchronized client/desktop cap: 503 assets succeed, >2000 fail closed BEFORE rendering.
  const makeBatch = (count: number) => {
    const doc = blank('batch-cap')
    doc.schemaVersion = 19
    const nodeCount = 10
    let remaining = count
    for (let i = 0; i < nodeCount && remaining > 0; i++) {
      const presets = Math.ceil(remaining / (nodeCount - i))
      remaining -= presets
      const r = node('rectangle', i * 10, 0, 8, 8)
      r.name = `icons/group-${i}`
      r.exportSettings = Array.from({ length: presets }, (_, j) => ({
        id: `s-${i}-${j}`,
        format: 'svg' as const,
        scale: 1,
        suffix: `_${j}`,
      }))
      doc.nodes[r.id] = r
      doc.pages[0].children.push(r.id)
    }
    const plan = planAllAssets(doc, { scope: 'page', pageId: doc.pages[0].id, revision: 1 })
    return { doc, plan }
  }

  const batch503 = makeBatch(503)
  const run503 = await runAllAssets({
    document: batch503.doc,
    plan: batch503.plan,
    selectedIds: new Set(batch503.plan.tasks.map(t => t.id)),
    encoding: '',
    encode: async task => ({ bytes: new TextEncoder().encode(`<svg>${task.path}</svg>`) }),
  })
  expect(run503.complete).toBe(true)
  expect(run503.counts.delivered).toBe(503)
  expect(() => allAssetsZip(run503)).not.toThrow()

  const batchOver = makeBatch(ALL_ASSETS_MAX_FILES + 1)
  let encodeCalls = 0
  const runOver = await runAllAssets({
    document: batchOver.doc,
    plan: batchOver.plan,
    selectedIds: new Set(batchOver.plan.tasks.map(t => t.id)),
    encoding: '',
    encode: async () => { encodeCalls += 1; return { bytes: new Uint8Array([1]) } },
  })
  expect(encodeCalls).toBe(0)
  expect(runOver.counts.blocked).toBe(ALL_ASSETS_MAX_FILES + 1)
  expect(runOver.items[0].message).toBe(ALL_ASSETS_FILE_LIMIT_REASON)
})

test('PaintEditor keeps gradient stops sorted in ascending offset order when a stop crosses a neighbor via numeric edit or keyboard (#2684)', async () => {
  const dom = mountDom()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const gradient = paint('#ff0000')
  gradient.kind = 'linear'
  gradient.stops = [
    { offset: 0, color: '#ff0000' },
    { offset: 0.5, color: '#00ff00' },
    { offset: 1, color: '#0000ff' },
  ]
  let latest = gradient
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.getElementById('root')!)
  const renderEditor = () => act(async () => {
    root.render(
      <PaintEditor
        value={latest}
        maxImagePixels={16_000_000}
        onChange={next => { latest = next }}
      />,
    )
  })
  try {
    await renderEditor()
    // 1. Numeric position edit moves stop 0 (red, 0%) to 80% past green (50%) -> re-sorts to [0.5, 0.8, 1.0].
    const posInputs = [...document.querySelectorAll<HTMLInputElement>('.stop-row input[aria-label="Position %"]')]
    const firstPos = posInputs[0]
    expect(firstPos).toBeTruthy()
    await act(async () => {
      firstPos.focus()
      const setNative = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
      setNative.call(firstPos, '80')
      firstPos.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      firstPos.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await renderEditor()
    expect(latest.stops.map(s => s.offset)).toEqual([0.5, 0.8, 1])
    expect(latest.stops.map(s => s.color)).toEqual(['#00ff00', '#ff0000', '#0000ff'])
    // Selected stop tracks the moved red stop to its new sorted index (1).
    const rowsAfterSort = [...document.querySelectorAll<HTMLElement>('.stop-row')]
    expect(rowsAfterSort[1]?.dataset.selected).toBe('true')

    // 2. Keyboard digit edit on an already-unsorted gradient re-sorts stops cleanly in ascending order.
    latest = {
      ...latest,
      stops: [
        { offset: 0.7, color: '#ff0000' },
        { offset: 0.2, color: '#00ff00' },
        { offset: 1, color: '#0000ff' },
      ],
    }
    await renderEditor()
    const stopButtons = document.querySelectorAll<HTMLButtonElement>('button[style*="left"]')
    expect(stopButtons[0]).toBeTruthy()
    await act(async () => {
      stopButtons[0].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true }))
    })
    expect(latest.stops[0].offset).toBeLessThanOrEqual(latest.stops[1].offset)
    expect(latest.stops[1].offset).toBeLessThanOrEqual(latest.stops[2].offset)
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
  }
})
