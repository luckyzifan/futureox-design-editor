import { parseDocumentJson } from './document-compact-json'
import { installDom } from './test-dom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { unzipSync } from 'fflate'
import { afterEach, expect, test, vi } from 'vitest'
import * as exportApi from './export'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { ExportPanel } from './ExportPanel'
import type { KernelOptions } from './kernel/client'
import { VectorEngine, transcode_export_png } from './generated/design-kernel/design_kernel'

class ExportCpuWorker {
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
        if (request.options.exportFormat) bytes = transcode_export_png(bytes, request.options.exportFormat, region.scale)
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

const blobs: Blob[] = []
function mountDom() {
  const dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'Document'], '<html><body><div id="root"></div></body></html>', 'https://design.invalid')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('Worker', ExportCpuWorker)
  blobs.length = 0
  let sequence = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(value => { blobs.push(value as Blob); return `blob:asset-${sequence++}` })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  return dom
}

// #3023: the presets panel is the React.lazy `./AllAssetsExport` chunk behind a
// Suspense fallback. On a cold single-worker run the first dynamic import can
// take about a second, so a test can reach the preset list later than the
// ordinary `waitFor` poll. Resolve the same module up front instead of
// stretching the poll timeout; production routing and assertions stay as-is.
async function presetsModuleReady() {
  await import('./AllAssetsExport')
}

function issueEditor() {
  const doc = blank('assets')
  doc.schemaVersion = 10
  const rect = node('rectangle', 0, 0, 40, 30)
  const ellipse = node('ellipse', 80, 10, 20, 16)
  rect.name = '矩形'
  ellipse.name = '椭圆'
  rect.fills = [paint('#e11d48')]
  ellipse.fills = [paint('#2563eb')]
  rect.exportSettings = [
    { id: 'rect-png', format: 'png', scale: 1, suffix: '@one' },
    { id: 'rect-svg', format: 'svg', scale: 1, suffix: '@vector' },
  ]
  ellipse.exportSettings = [
    { id: 'ell-png', format: 'png', scale: 1, suffix: '@one' },
    { id: 'ell-svg', format: 'svg', scale: 1, suffix: '@vector' },
  ]
  doc.nodes = { [rect.id]: rect, [ellipse.id]: ellipse }
  doc.pages[0].children = [rect.id, ellipse.id]
  const editor = new Editor(doc)
  editor.select([rect.id, ellipse.id])
  return { editor, rect, ellipse }
}

afterEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('merged selection stays one file while All Assets is a separate preset list', async () => {
  const dom = mountDom()
  const { editor, rect, ellipse } = issueEditor()
  const raster = vi.spyOn(exportApi, 'exportRasterBatch').mockResolvedValue([{ name: 'merged.png', blob: new Blob(['png']), backend: 'cpu', width: 100, height: 30, scale: 1 }])
  const root = createRoot(document.getElementById('root')!)
  const closed = vi.fn()
  try {
    await act(async () => { root.render(<ExportPanel editor={editor} onClose={closed} />) })
    expect(document.body.textContent).toContain('合并为一个文件')
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === '生成 PNG')!.click() })
    await vi.waitFor(() => expect(raster).toHaveBeenCalledTimes(1))
    const target = raster.mock.calls[0][3]
    expect(target).toMatchObject({ kind: 'selection', nodeIds: [rect.id, ellipse.id] })
    const assets = [...document.querySelectorAll('input[name="export-target"]')].find(input => input.parentElement?.textContent?.includes('全部图层预设')) as HTMLInputElement
    expect(assets).toBeTruthy()
    await presetsModuleReady()
    await act(async () => { assets.click() })
    await vi.waitFor(() => expect(document.querySelector('[aria-label="全部资产"]')).toBeTruthy())
    expect(raster).toHaveBeenCalledTimes(1)
    expect([...document.querySelectorAll('button')].some(button => button.textContent === '生成 PNG')).toBe(false)
    expect(document.querySelectorAll('[aria-label$="@one"], [aria-label*="@one"]')).toHaveLength(2)
    expect(editor.state.version).toBe(0)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.doc.nodes[rect.id].exportSettings).toEqual(rect.exportSettings)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('both layouts can filter, uncheck and export the issue presets without touching history', async () => {
  const dom = mountDom()
  const { editor, rect } = issueEditor()
  const root = createRoot(document.getElementById('root')!)
  const closed = vi.fn()
  const before = editor.state.doc
  try {
    await presetsModuleReady()
    for (const mode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ locale: 'zh-CN', uiMode: mode })
      await act(async () => { root.render(<ExportPanel editor={editor} onClose={closed} initialTarget="assets" />) })
      await vi.waitFor(() => expect(document.querySelector('[aria-label="全部资产"]')).toBeTruthy())
      expect(document.body.textContent).toContain(mode === 'figma' ? '已选 4 / 4' : '已选 4 / 4 项预设')
    }
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    await act(async () => {})
    expect(document.body.textContent).toContain('Export selected presets')
    expect(document.body.textContent).toContain('4 of 4 presets selected')
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    await act(async () => {})
    const advancedDetails = document.querySelector<HTMLDetailsElement>('[data-testid="figma-export-advanced-options"]')
    if (advancedDetails && !advancedDetails.open) {
      await act(async () => { advancedDetails.open = true })
    }
    const format = document.querySelector<HTMLButtonElement>('[aria-label="按格式筛选资产"]')!
    const chooseFormat = async (value: string) => {
      await act(async () => { format.click() })
      await act(async () => { document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)!.click() })
    }
    await chooseFormat('svg')
    expect(document.querySelector('[aria-label="矩形 PNG 1x @one"]')).toBeNull()
    expect(document.querySelector('[aria-label="矩形 SVG 1x @vector"]')).toBeTruthy()
    expect(document.body.textContent).toContain('已选 4 / 4')
    await chooseFormat('all')
    const box = document.querySelector<HTMLInputElement>('[aria-label="椭圆 PNG 1x @one"]')!
    await act(async () => { box.click() })
    expect(document.body.textContent).toContain('已选 3 / 4')
    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(0)
    expect(editor.canUndo).toBe(false)
    expect(JSON.stringify(editor.state.doc.nodes[rect.id].exportSettings)).toBe(JSON.stringify(rect.exportSettings))
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="figma-export-primary-btn"]')!.click() })
    await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toContain('已导出 3 个文件'), { timeout: 20000 })
    expect(document.body.textContent).not.toContain('已导出 4 个文件')
    expect(editor.state.version).toBe(0)
    expect(editor.canUndo).toBe(false)
    const zip = [...document.querySelectorAll('a')].find(anchor => anchor.textContent?.includes('下载 ZIP'))!
    await act(async () => { zip.click() })
    const packed = blobs.at(-1)!
    const files = unzipSync(new Uint8Array(await packed.arrayBuffer()))
    expect(Object.keys(files).filter(name => name !== 'manifest.json').sort()).toEqual(['椭圆@vector.svg', '矩形@one.png', '矩形@vector.svg'])
    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']))
    expect(manifest.complete).toBe(true)
    expect(manifest.counts).toMatchObject({ selected: 3, delivered: 3, failed: 0 })
    expect(manifest.items.map((item: { path: string; nodeId: string }) => item.nodeId).sort()).toEqual([rect.id, rect.id, editor.state.doc.pages[0].children[1]].sort())
    const dialog = document.querySelector<HTMLElement>('[aria-label="导出"]')!
    const stops = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]')]
    expect(stops.length).toBeGreaterThan(4)
    stops.at(-1)!.focus()
    await act(async () => { stops.at(-1)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(stops[0])
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(closed).toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

function transparentFrame(x = 0) {
  const doc = blank('Sketch 2026 export')
  doc.schemaVersion = 10
  const frame = node('frame', x, 0, 64, 64)
  frame.fills = []
  frame.exportSettings = [{ id: 'png', scale: 1, suffix: '', format: 'png' }]
  const shape = node('rectangle', 7, 11, 48, 36)
  shape.fills = [paint('#ff0000')]
  frame.children = [shape.id]
  doc.pages[0].children = [frame.id]
  doc.nodes = { [frame.id]: frame, [shape.id]: shape }
  return { doc, frame, shape }
}

test('removing layer export settings clears the previous preview count and links (#2422)', async () => {
  const { NodeExportPanel } = await import('./NodeExportPanel')
  const dom = mountDom()
  const { doc, frame } = transparentFrame()
  frame.exportSettings = [
    { id: 'png-1', scale: 1, suffix: '', format: 'png' },
    { id: 'png-2', scale: 2, suffix: '@2x', format: 'png' },
  ]
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const editor = new Editor(doc)
  const root = createRoot(document.getElementById('root')!)
  const rendered = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'layer.png', blob: new Blob(['png']), width: 64, height: 64, scale: 1,
  })
  try {
    const render = () => act(async () => { root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[frame.id]} figmaMode />) })
    await render()
    await act(async () => {
      [...document.querySelectorAll('button')].find(button => button.textContent === `Export ${frame.name}`)!.click()
    })
    await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toContain('Saved 2 files'))
    expect(document.querySelectorAll('.node-export-preview a')).toHaveLength(2)
    expect(rendered).toHaveBeenCalledTimes(2)

    for (const index of [2, 1]) {
      const remove = document.querySelector<HTMLButtonElement>(`button[aria-label="Remove export setting ${index}"]`)!
      await act(async () => { remove.click() })
      await render()
    }
    expect(editor.state.doc.nodes[frame.id].exportSettings).toEqual([])
    expect(document.querySelector('.node-export-panel [role="status"]')).toBeNull()
    expect(document.querySelectorAll('.node-export-preview a')).toHaveLength(0)
    expect(document.body.textContent).not.toContain('Saved 2 files')
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('changing the checked preset set invalidates the previous batch ZIP even at the same count (#2429)', async () => {
  const dom = mountDom()
  ;(dom.window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    exportProductFile: vi.fn(async () => ({ status: 'ok' })),
  }
  const { editor } = issueEditor()
  const root = createRoot(document.getElementById('root')!)
  const { AllAssetsExport } = await import('./AllAssetsExport')
  const encode = async () => ({ bytes: new Uint8Array([137, 80, 78, 71]), width: 1, height: 1 })
  try {
    await act(async () => { root.render(<AllAssetsExport editor={editor} encode={encode} />) })
    const click = async (selector: string) => {
      const input = document.querySelector<HTMLInputElement>(selector)!
      await act(async () => { input.click() })
    }
    await click('[aria-label="选择 椭圆 的预设"]')
    expect(document.body.textContent).toContain('已选 2 / 4 项预设')
    await act(async () => {
      [...document.querySelectorAll('button')].find(button => button.textContent === '导出所选预设')!.click()
    })
    await vi.waitFor(() => expect(document.body.textContent).toContain('已导出 2 个文件'))
    const zipLabel = () => document.body.textContent?.includes('保存 ZIP（2 个文件和清单）')
    expect(zipLabel()).toBe(true)

    // Same count, different set: one old asset leaves, one new asset enters.
    await click('[aria-label="矩形 PNG 1x @one"]')
    await click('[aria-label="椭圆 SVG 1x @vector"]')
    expect(document.body.textContent).toContain('已选 2 / 4 项预设')
    expect(zipLabel()).toBe(false)
    expect(document.body.textContent).not.toContain('已导出 2 个文件')

    const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!
    await act(async () => { button('勾选所列').click() })
    expect(document.body.textContent).toContain('已选 4 / 4 项预设')
    expect(zipLabel()).toBe(false)

    await act(async () => { button('取消所列').click() })
    expect(document.body.textContent).toContain('已选 0 / 4 项预设')
    expect(zipLabel()).toBe(false)
    expect(button('导出所选预设').disabled).toBe(true)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('Sketch 2026 export controls respect history, FD and Sketch saves and stay out of the Figma inspector', async () => {
  const { NodeExportPanel } = await import('./NodeExportPanel')
  const { export_sketch_json, import_sketch_json, forma_decode_json, forma_encode_json } =
    await import('./generated/design-kernel/design_kernel')
  const dom = mountDom()
  const { doc, frame } = transparentFrame(0.25)
  const editor = new Editor(doc)
  const root = createRoot(document.getElementById('root')!)
  const render = async (figma = false) => act(async () => {
    interfacePreference.set({ locale: 'en', uiMode: figma ? 'figma' : 'sketch' })
    root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[frame.id]} figmaMode={figma}/>)
  })
  const trim = () => document.querySelector<HTMLInputElement>('input[aria-label="Trim transparent pixels"]')
  const warning = () => document.querySelector('.sketch-export-warning')
  try {
    await render()
    expect(trim()?.checked).toBe(false)
    expect(warning()?.textContent).toContain('whole pixels')
    await act(async () => trim()!.click())
    await render()
    expect(trim()?.checked).toBe(true)
    const fd = forma_decode_json(forma_encode_json(JSON.stringify(editor.state.doc)))
    const reopened = parseDocumentJson(import_sketch_json(export_sketch_json(fd))).document
    expect(reopened.designSystem.sketchContainers.nodeMetadata[frame.id].bindings.sketchTrimTransparentPixels).toBe('true')
    await render(true)
    expect(trim()).toBeNull()
    expect(warning()).toBeNull()
    await act(async () => editor.undo())
    await render()
    expect(trim()?.checked).toBe(false)
    await act(async () => editor.redo())
    await render()
    expect(trim()?.checked).toBe(true)
    await act(async () => editor.updateProperties([frame.id], n => { n.transform[4] = 2.00000000001 }))
    await render()
    expect(warning()).toBeNull()
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('Sketch 2026 shouldTrim crops frame and slice raster exports including actual asset dimensions', async () => {
  const { setSketchNodeBinding } = await import('./sketch-node-bindings')
  const dom = mountDom()
  const { doc, frame, shape } = transparentFrame()
  const slice = node('slice', 0, 0, 64, 64)
  doc.nodes[slice.id] = slice
  doc.pages[0].children.push(slice.id)
  const png = async (id: string, scale: number, width: number, height: number) => {
    const target = id === frame.id ? { kind: 'selection' as const, nodeIds: [id] } : exportApi.sliceExportTarget(doc, id)
    const result = await exportApi.exportImage(doc, doc.pages[0].id, 'png', scale, undefined, undefined, target)
    const header = new DataView(await result.blob.arrayBuffer())
    expect([header.getUint32(16), header.getUint32(20)]).toEqual([width, height])
    expect([result.width, result.height]).toEqual([width, height])
  }
  try {
    await png(frame.id, 1, 64, 64)
    setSketchNodeBinding(doc, frame, 'sketchTrimTransparentPixels', 'true')
    // Independent Sketch 2026.4.1 PNG dimensions on this transparent 64pt Frame.
    await png(frame.id, 1, 48, 36)
    await png(frame.id, 2, 96, 72)
    await png(slice.id, 1, 64, 64)
    setSketchNodeBinding(doc, slice, 'sketchTrimTransparentPixels', 'true')
    await png(slice.id, 1, 48, 36)
    shape.width = 48.25
    await png(frame.id, 1, 49, 36)
    shape.visible = false
    await png(frame.id, 1, 1, 1)
  } finally { dom.window.close() }
})

test('Sketch 50w and 50h fit the visible artwork when trim is enabled', async () => {
  const { setSketchExportSize, setSketchExportTrim, setSketchFrameFillIncludedInExport } = await import('./export-metadata')
  const { planAllAssets } = await import('./all-assets-plan')
  const { encodeAllAssetTask } = await import('./all-assets-run')
  const dom = mountDom()
  const { doc, frame } = transparentFrame()
  const render = async (unit: 'w' | 'h') => {
    setSketchExportSize(doc, frame, 0, { unit, value: 50 })
    const [task] = planAllAssets(doc, { scope: 'page', pageId: doc.pages[0].id, revision: 1 }).tasks
    return encodeAllAssetTask(task, doc, new AbortController().signal, '')
  }
  try {
    setSketchExportTrim(doc, frame, true)
    expect(await render('w')).toMatchObject({ width:50, height:38 })
    expect(await render('h')).toMatchObject({ width:67, height:50 })
    frame.fills = [paint('#ff0000')]
    setSketchFrameFillIncludedInExport(doc, frame, false)
    expect(await render('w')).toMatchObject({ width:38, height:29 })
  } finally { dom.window.close() }
})

test('#7482 AllAssetsExport lists local component instances inheriting master presets on Screens page', async () => {
  const dom = mountDom()
  const { uid } = await import('./model')
  const doc = blank('Icons')
  doc.schemaVersion = 38
  doc.pages[0].name = 'Components'
  const screensPageId = uid()
  const icon = node('frame', 0, 0, 24, 24)
  icon.name = 'Icon/Home'
  icon.fills = [paint('#0f172a')]
  icon.exportSettings = [{ id: 'home-2x', format: 'png', scale: 2, suffix: '@2x' }]
  doc.nodes = { [icon.id]: icon }
  doc.pages[0].children = [icon.id]
  doc.pages.push({ id: screensPageId, name: 'Screens', children: [], background: '#ffffff' })
  const editor = new Editor(doc)
  const root = createRoot(document.getElementById('root')!)
  try {
    editor.select([icon.id])
    const masterId = editor.createComponent()!
    expect(editor.switchPage(screensPageId)).toBe(true)
    expect(editor.insertComponent(masterId, { x: 40, y: 40 })).toBeTruthy()
    await presetsModuleReady()
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    await act(async () => { root.render(<ExportPanel editor={editor} onClose={() => {}} initialTarget="assets" />) })
    await vi.waitFor(() => expect(document.querySelector('[aria-label="全部资产"]')).toBeTruthy())
    expect(document.body.textContent).toContain('已选 1 / 1')
    expect(document.body.textContent).toContain('Icon/Home@2x.png')
    expect(document.body.textContent).not.toContain('这个范围里还没有图层预设')
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})
