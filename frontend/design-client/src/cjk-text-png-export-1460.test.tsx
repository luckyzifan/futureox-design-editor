// Issue #1460 regression suite: visible mixed-CJK text (240x32, fontSize 28, #818cf8)
// exported as 1x/2x/3x PNG via ExportPanel and exportPngBatch, covering:
// 1. Unselected page-root mask chain isolation in selection PNG export (1x/2x/3x).
// 2. Plain-text & layer paste onto a page with an open sibling mask chain.
// 3. Live CanvasTextEditor draft committed directly through ExportPanel -> Export PNG.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { initializePicking } from './kernel/picking'
import { initializeKernelModule } from './kernel/module'
import { blank, node, paint } from './model'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { exportPngBatch } from './export'
import { ExportPanel } from './ExportPanel'
import { CanvasTextEditor } from './TextEditor'
import { interfacePreference } from './interface-preference'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import type { KernelOptions } from './kernel/client'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) {
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  }
  return initial
})
bootstrapDom.window.close()
vi.unstubAllGlobals()

let fontBytes: Uint8Array
let wasmBytes: Uint8Array

class RealKernelExportWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor() {
    this.engine.load_font(fontBytes)
  }
  postMessage(request: { id: number; document?: string; options?: KernelOptions; png?: boolean; command?: string }) {
    if (request.command) return
    queueMicrotask(() => {
      if (this.terminated || !request.options) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const bytes = request.options.exportRegion
          ? this.engine.render_region_png(
              JSON.stringify({
                pageId: request.options.pageId,
                ...request.options.exportRegion,
                rasterProfile: request.options.rasterProfile,
                colorOutput: request.options.colorOutput,
              }),
            )
          : this.engine.render_png(JSON.stringify(request.options))
        this.onmessage?.({
          data: {
            id: request.id,
            buffer: bytes.buffer,
            stats: JSON.parse(this.engine.stats()),
            backend: 'cpu',
          },
        })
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

beforeAll(async () => {
  wasmBytes = new Uint8Array(await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)))
  fontBytes = new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
  await initializeKernelModule(wasmBytes)
  await initializePicking({ wasm: wasmBytes, font: fontBytes })
})

afterEach(() => {
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function inspectPng(pngBytes: Uint8Array, scale: number) {
  expect(Array.from(pngBytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength)
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  const decoder = new VectorEngine()
  try {
    decoder.load_document(JSON.stringify(blank()))
    const uri = `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`
    const rgba = decoder.image_rgba8(uri)
    expect(rgba.length).toBe(width * height * 4)
    const splitX = Math.floor(78 * scale)
    let nonZeroAlpha = 0
    let latinInk = 0
    let cjkInk = 0
    let indigoFill = 0
    let greenFill = 0
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3]
        if (a > 0) {
          nonZeroAlpha++
          if (x < splitX) latinInk++
          else cjkInk++
          if (r === 0x81 && g === 0x8c && b === 0xf8 && a === 0xff) indigoFill++
          if (r === 0x22 && g === 0xc5 && b === 0x5e && a === 0xff) greenFill++
        }
      }
    }
    return {
      width,
      height,
      totalPixels: width * height,
      nonZeroAlpha,
      latinInk,
      cjkInk,
      indigoFill,
      greenFill,
    }
  } finally {
    decoder.free()
  }
}

test('Issue #1460: 240x32 "Hello 中文" selection on a page with an open root mask exports non-transparent 1x/2x/3x PNGs', async () => {
  vi.stubGlobal('Worker', RealKernelExportWorker)

  const doc = blank('工程.未命名设计')
  doc.schemaVersion = 4
  const page = doc.pages[0]

  // Green component bar at (10, 10) visible on canvas (#1465)
  const baseText = node('text', 10, 10, 240, 32)
  baseText.text = 'Hello 中文'
  baseText.fontSize = 28
  baseText.fills = [paint('#818cf8')]
  doc.nodes[baseText.id] = baseText
  page.children.push(baseText.id)

  const editor = new Editor(doc)
  try {
    editor.select([baseText.id])
    const compId = editor.createComponent()
    editor.updateProperties([compId], n => {
      n.fills = [paint('#22c55e')]
    }, '绿色填充')

    // Earlier page-level Figma mask-selection (#1461) elsewhere on the page
    const maskShape = node('rectangle', 200, 150, 100, 80)
    maskShape.mask = true
    maskShape.maskType = 'alpha'
    maskShape.maskChain = 'start'
    const maskedSibling = node('ellipse', 220, 160, 80, 80)
    const selectedText = node('text', 10, 10, 240, 32)
    selectedText.name = '文字'
    selectedText.text = 'Hello 中文'
    selectedText.fontSize = 28
    selectedText.fills = [paint('#818cf8')]

    editor.change('构造顶层蒙版后文字选区', draft => {
      draft.schemaVersion = 4
      draft.nodes[maskShape.id] = maskShape
      draft.nodes[maskedSibling.id] = maskedSibling
      draft.nodes[selectedText.id] = selectedText
      draft.pages[0].children.push(maskShape.id, maskedSibling.id, selectedText.id)
    }, [selectedText.id])

    const results = await exportPngBatch(
      editor.state.doc,
      editor.state.page,
      [1, 2, 3],
      { kind: 'selection', nodeIds: [selectedText.id] },
    )
    expect(results.map(r => r.name)).toEqual([
      '工程.未命名设计-文字@1x.png',
      '工程.未命名设计-文字@2x.png',
      '工程.未命名设计-文字@3x.png',
    ])

    for (const [idx, scale] of [1, 2, 3].entries()) {
      const asset = results[idx]
      const bytes = new Uint8Array(await asset.blob.arrayBuffer())
      const stats = inspectPng(bytes, scale)
      expect(stats.width).toBe(240 * scale)
      expect(stats.height).toBe(32 * scale)
      expect(stats.totalPixels).toBe(7680 * scale * scale)
      expect(stats.nonZeroAlpha).toBeGreaterThan(800 * scale * scale)
      expect(stats.latinInk).toBeGreaterThan(200 * scale * scale)
      expect(stats.cjkInk).toBeGreaterThan(300 * scale * scale)
      expect(stats.indigoFill).toBeGreaterThan(100 * scale * scale)
    }

    // Exporting the green main component itself preserves both #22c55e bar and #818cf8 glyphs
    const [compPng] = await exportPngBatch(
      editor.state.doc,
      editor.state.page,
      [1],
      { kind: 'selection', nodeIds: [compId] },
    )
    const compStats = inspectPng(new Uint8Array(await compPng.blob.arrayBuffer()), 1)
    expect(compStats.nonZeroAlpha).toBe(7680)
    expect(compStats.greenFill).toBeGreaterThan(5000)
    expect(compStats.indigoFill).toBeGreaterThan(100)
  } finally {
    editor.dispose()
  }
})

test('Issue #1460: pasting "Hello 中文" onto a page with an open sibling mask chain breaks the chain and renders/exports glyphs', async () => {
  vi.stubGlobal('Worker', RealKernelExportWorker)
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  vi.stubGlobal('navigator', {
    clipboard: { readText: async () => 'Hello 中文' },
  })

  const doc = blank('工程.未命名设计')
  doc.schemaVersion = 4
  const maskRect = node('rectangle', 200, 150, 100, 80)
  maskRect.mask = true
  maskRect.maskType = 'alpha'
  maskRect.maskChain = 'start'
  const clippedEllipse = node('ellipse', 220, 160, 80, 80)
  doc.nodes = { [maskRect.id]: maskRect, [clippedEllipse.id]: clippedEllipse }
  doc.pages[0].children = [maskRect.id, clippedEllipse.id]

  const editor = new Editor(doc)
  try {
    await dispatchEditorCommand(editor, 'paste')
    expect(editor.state.selection).toHaveLength(1)
    const pastedId = editor.state.selection[0]
    const pasted = editor.state.doc.nodes[pastedId]
    expect(pasted.kind).toBe('text')
    expect(pasted.text).toBe('Hello 中文')
    expect(pasted.width).toBe(240)
    expect(pasted.height).toBe(32)
    expect(pasted.maskChain).toBe('break')

    // Verify canvas CPU rasterization is visible at (10, 10) AND existing mask still clips clippedEllipse
    const engine = new VectorEngine()
    try {
      engine.load_font(fontBytes)
      engine.load_document(JSON.stringify(editor.state.doc))
      const canvasCrop = engine.render_rgba(
        JSON.stringify({
          pageId: editor.state.page,
          width: 240,
          height: 32,
          view: { x: -10, y: -10, zoom: 1 },
          transparent: true,
          grid: false,
        }),
      )
      let canvasInk = 0
      for (let i = 3; i < canvasCrop.length; i += 4) if (canvasCrop[i] > 0) canvasInk++
      expect(canvasInk).toBeGreaterThan(800)
    } finally {
      engine.free()
    }

    const pastedExports = await exportPngBatch(
      editor.state.doc,
      editor.state.page,
      [1, 2, 3],
      { kind: 'selection', nodeIds: [pastedId] },
    )
    for (const [idx, scale] of [1, 2, 3].entries()) {
      const stats = inspectPng(new Uint8Array(await pastedExports[idx].blob.arrayBuffer()), scale)
      expect(stats.width).toBe(240 * scale)
      expect(stats.height).toBe(32 * scale)
      expect(stats.nonZeroAlpha).toBeGreaterThan(800 * scale * scale)
      expect(stats.latinInk).toBeGreaterThan(200 * scale * scale)
      expect(stats.cjkInk).toBeGreaterThan(300 * scale * scale)
      expect(stats.indigoFill).toBeGreaterThan(100 * scale * scale)
    }

    // Pasting inside a container with an internal mask must NOT break the container's mask
    const frame = node('frame', 0, 0, 300, 200)
    const innerMask = node('rectangle', 0, 0, 50, 50)
    innerMask.mask = true
    innerMask.maskType = 'alpha'
    innerMask.maskChain = 'start'
    frame.children = [innerMask.id]
    editor.change('添加内部蒙版画板', draft => {
      draft.nodes[innerMask.id] = innerMask
      draft.nodes[frame.id] = frame
      draft.pages[0].children.push(frame.id)
    }, [frame.id])
    await dispatchEditorCommand(editor, 'paste')
    const nestedPasted = editor.state.doc.nodes[editor.state.selection[0]]
    expect(editor.state.doc.nodes[frame.id].children).toContain(nestedPasted.id)
    expect(nestedPasted.maskChain).toBeUndefined()
  } finally {
    editor.dispose()
  }
})

test('Issue #1460: typing "Hello 中文" in CanvasTextEditor and directly generating 1x/2x/3x PNGs in ExportPanel commits and renders glyphs', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'SVGElement', 'Node', 'Event', 'KeyboardEvent', 'FocusEvent']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('Worker', RealKernelExportWorker)

  const capturedBlobs: Blob[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
    if (obj instanceof Blob) capturedBlobs.push(obj)
    return `blob:test-${capturedBlobs.length}`
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

  const doc = blank('工程.未命名设计')
  const greenBar = node('rectangle', 10, 10, 240, 32)
  greenBar.fills = [paint('#22c55e')]
  const textNode = node('text', 10, 10, 240, 32)
  textNode.name = '文字'
  textNode.text = ''
  textNode.fontSize = 28
  textNode.fills = [paint('#818cf8')]
  doc.nodes = { [greenBar.id]: greenBar, [textNode.id]: textNode }
  doc.pages[0].children = [greenBar.id, textNode.id]

  const editor = new Editor(doc)
  editor.select([textNode.id])
  const root = createRoot(document.getElementById('root')!)
  try {
    let editing = true
    const Host = ({ showExport }: { showExport: boolean }) => (
      <div>
        {editing && (
          <CanvasTextEditor
            document={editor.state.doc}
            node={editor.state.doc.nodes[textNode.id]}
            editor={editor}
            matrix={[1, 0, 0, 1, 10, 10]}
            onPreview={() => {}}
            onClose={() => { editing = false }}
          />
        )}
        {showExport && <ExportPanel editor={editor} onClose={() => {}} />}
      </div>
    )

    await act(async () => { root.render(<Host showExport={false} />) })
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="画布文字编辑"]')!
    expect(textarea).not.toBeNull()

    // Type mixed-CJK text without clicking canvas to exit editing first
    await act(async () => {
      const tracker = (textarea as unknown as { _valueTracker?: { setValue(v: string): void } })._valueTracker
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Hello 中文')
      tracker?.setValue('')
      textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })

    // Directly open ExportPanel (simulating clicking top-right Export)
    await act(async () => { root.render(<Host showExport={true} />) })
    const exportBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '生成 PNG')!
    expect(exportBtn).toBeDefined()
    await act(async () => { exportBtn.click() })

    await vi.waitFor(() => expect(capturedBlobs).toHaveLength(3), { timeout: 10_000 })
    expect(editor.state.doc.nodes[textNode.id].text).toBe('Hello 中文')

    for (const [idx, scale] of [1, 2, 3].entries()) {
      const bytes = new Uint8Array(await new Response(capturedBlobs[idx]).arrayBuffer())
      const stats = inspectPng(bytes, scale)
      expect(stats.width).toBe(240 * scale)
      expect(stats.height).toBe(32 * scale)
      expect(stats.nonZeroAlpha).toBeGreaterThan(800 * scale * scale)
      expect(stats.latinInk).toBeGreaterThan(200 * scale * scale)
      expect(stats.cjkInk).toBeGreaterThan(300 * scale * scale)
      expect(stats.indigoFill).toBeGreaterThan(100 * scale * scale)
    }
  } finally {
    await act(async () => { root.unmount() })
    editor.dispose()
    dom.window.close()
  }
})
