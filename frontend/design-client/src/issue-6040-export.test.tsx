// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readBlobBytes } from './shared/encoding'
import { Editor } from './engine'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import { exportFramesToPdfBook } from './export-frames-pdf'
import { buildLayerDragExportFiles } from './export-drag'
import {
  formatLayerExportPath,
  isSketchFrameFillIncludedInExport,
  readLayerExportOptions,
  setLayerExportOptions,
  setSketchFrameFillIncludedInExport,
} from './export-metadata'
import { decodeSvgFileBytes, svgFileBytes } from './export-options'
import { exportImage } from './export'
import * as exportFramesPdf from './export-frames-pdf'
import { interfacePreference } from './interface-preference'
import { NodeExportPanel } from './NodeExportPanel'
import { blank, node, paint, uid } from './model'

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  localStorage.clear()
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function mount(element: ReactNode) {
  root = createRoot(document.getElementById('root')!)
  return act(async () => root?.render(element))
}

test('#6040 Sketch SVG honors user scale and exposes format options including compression', async () => {
  const doc = blank('Sketch SVG scale')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 24, 24)
  shape.name = 'camping'
  shape.fills = [paint('#2c7a4b')]
  shape.exportSettings = [{ id: uid(), format: 'svg', scale: 2, suffix: '' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[shape.id]} figmaMode={false} />)
  const scaleInput = document.querySelector<HTMLInputElement>('input[aria-label="导出倍率 1"]')!
  expect(scaleInput.value).toBe('2x')
  expect(scaleInput.disabled).toBe(false)
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="导出选项 1"]')!
  expect(trigger).not.toBeNull()
  await act(async () => trigger.click())
  const popover = document.querySelector<HTMLElement>('[data-testid="sketch-export-options-0"]')!
  expect(popover).not.toBeNull()
  const includeId = popover.querySelector<HTMLInputElement>('input[aria-label="包含 \\"id\\" 属性"]')!
  expect(includeId).not.toBeNull()
  expect(popover.querySelector<HTMLInputElement>('input[aria-label="文字转轮廓"]')).not.toBeNull()
  expect(popover.querySelector<HTMLInputElement>('input[aria-label="简化描边"]')).not.toBeNull()
  await act(async () => includeId.click())
  expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[shape.id], 0).svgIncludeId).toBe(true)
  const compression = popover.querySelector<HTMLButtonElement>('button[aria-label="SVG 压缩 1"]')!
  expect(compression).not.toBeNull()
  await act(async () => compression.click())
  const gzip = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="SVG 压缩 1"] [data-value="gzip"]')!
  await act(async () => gzip.click())
  expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[shape.id], 0).svgCompression).toBe('gzip')
})

test('#6040 switching bitmap to vector in Sketch resets scale and automatic suffix like Figma', async () => {
  const doc = blank('Sketch reset')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 40, 30)
  shape.exportSettings = [{ id: uid(), format: 'png', scale: 2, suffix: '@2x' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[shape.id]} figmaMode={false} />)
  const format = document.querySelector<HTMLButtonElement>('button[aria-label="导出格式 1"]')!
  await act(async () => format.click())
  const svg = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="导出格式 1"] [data-value="svg"]')!
  await act(async () => svg.click())
  expect(editor.state.doc.nodes[shape.id].exportSettings?.[0]).toMatchObject({ format: 'svg', scale: 1, suffix: '' })
})

test('#6040 Graphic exports default to excluding fills while Frame defaults to including them', async () => {
  const doc = blank('Graphic fills')
  doc.schemaVersion = 23
  const frame = node('frame', 0, 0, 80, 60)
  frame.name = 'Frame'
  frame.fills = [paint('#ff0000')]
  frame.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  const graphic = node('frame', 100, 0, 80, 60)
  graphic.name = 'Graphic'
  graphic.graphic = true
  graphic.fills = [paint('#00ff00')]
  graphic.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  doc.nodes[frame.id] = frame
  doc.nodes[graphic.id] = graphic
  doc.pages[0].children = [frame.id, graphic.id]
  expect(isSketchFrameFillIncludedInExport(doc, frame)).toBe(true)
  expect(isSketchFrameFillIncludedInExport(doc, graphic)).toBe(false)
  setSketchFrameFillIncludedInExport(doc, frame, false)
  expect(isSketchFrameFillIncludedInExport(doc, frame)).toBe(false)
  setSketchFrameFillIncludedInExport(doc, graphic, true)
  expect(isSketchFrameFillIncludedInExport(doc, graphic)).toBe(true)
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }> | undefined
  expect(graphic.bindings?.sketchOmitFrameFillInExport ?? metadata?.[graphic.id]?.bindings?.sketchOmitFrameFillInExport).toBe('false')
  setSketchFrameFillIncludedInExport(doc, graphic, false)
  editor = new Editor(doc)
  await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[graphic.id]} figmaMode={false} />)
  const checkbox = document.querySelector<HTMLInputElement>('input[aria-label="导出中包含背景色"]')!
  expect(checkbox).not.toBeNull()
  expect(checkbox.checked).toBe(false)
  await act(async () => checkbox.click())
  expect(isSketchFrameFillIncludedInExport(editor.state.doc, editor.state.doc.nodes[graphic.id])).toBe(true)
})

test('#6040 drag, multi-selection, and vector PDF honor configured vector scales', async () => {
  const doc = blank('Vector scale')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 30, 20)
  shape.name = 'asset'
  shape.fills = [paint('#3366ff')]
  shape.exportSettings = [
    { id: 'svg', format: 'svg', scale: 2, suffix: '' },
    { id: 'pdf', format: 'pdf-vector', scale: 2, suffix: '' },
  ]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const { files } = await buildLayerDragExportFiles(doc, doc.pages[0].id, [shape.id])
  const svgFile = files.find(file => file.filename.endsWith('.svg'))
  expect(svgFile).toBeDefined()
  expect(new TextDecoder().decode(svgFile?.bytes)).toMatch(/width="60" height="40" viewBox="0 0 30 20"/)
  const pdfFile = files.find(file => file.filename.endsWith('.pdf'))
  expect(pdfFile).toBeDefined()
  expect(new TextDecoder('latin1').decode(pdfFile?.bytes)).toContain('/MediaBox [0 0 60 40]')
  const direct = await exportImage(doc, doc.pages[0].id, 'pdf-vector', 2, undefined, undefined, {
    kind: 'selection', nodeIds: [shape.id],
  })
  expect([direct.width, direct.height]).toEqual([60, 40])
})

test('#6040 SVG per-row compression emits .svgz with lossless gzip bytes', async () => {
  const doc = blank('SVG gzip')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 20, 10)
  shape.name = 'icon'
  shape.fills = [paint('#ff0000')]
  shape.exportSettings = [{ id: 'svg', format: 'svg', scale: 1, suffix: '' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  setLayerExportOptions(doc, shape, 0, { svgCompression: 'gzip' })
  expect(formatLayerExportPath(shape.name, shape.exportSettings[0], 'suffix', 'svgz')).toBe('icon.svgz')
  const { files } = await buildLayerDragExportFiles(doc, doc.pages[0].id, [shape.id])
  expect(files.map(file => file.filename)).toEqual(['icon.svgz'])
  const decoded = decodeSvgFileBytes(files[0].bytes, true)
  expect(decoded).toContain('<svg')
  expect(decoded).toContain('#ff0000')
  expect(decodeSvgFileBytes(svgFileBytes(decoded, 'gzip'), true)).toBe(decoded)
})

test('#6040 Export Frames to PDF exposes titles, bitmaps, and comments and passes them to export', async () => {
  const doc = blank('PDF options UI')
  doc.schemaVersion = 10
  const frame = node('frame', 0, 0, 120, 80)
  frame.name = 'Red Card'
  frame.fills = [paint('#ffffff')]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  doc.reviews = [{
    id: uid(), pageId: doc.pages[0].id, nodeId: frame.id, position: { x: 0, y: 0 },
    kind: 'comment', resolved: false,
    messages: [{ id: uid(), author: 'Alice', text: 'Review note', createdAt: 1 }],
  }]
  editor = new Editor(doc)
  const book = vi.spyOn(exportFramesPdf, 'exportFramesToPdfBook').mockResolvedValue({
    name: 'PDF options UI.pdf', blob: new Blob([new Uint8Array([1])], { type: 'application/pdf' }),
    pageCount: 1, vectorCount: 1, rasterFallbackCount: 0,
  })
  await mount(<ExportFramesPdfDialog editor={editor} onClose={() => {}} />)
  const titles = document.querySelector<HTMLInputElement>('[data-testid="export-frames-pdf-titles"]')!
  const bitmaps = document.querySelector<HTMLInputElement>('[data-testid="export-frames-pdf-bitmaps"]')!
  const comments = document.querySelector<HTMLInputElement>('[data-testid="export-frames-pdf-comments"]')!
  expect([titles.checked, bitmaps.checked, comments.checked]).toEqual([false, false, false])
  await act(async () => { titles.click(); bitmaps.click(); comments.click() })
  const submit = document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')!
  await act(async () => { submit.click() })
  await act(async () => { await Promise.resolve() })
  expect(book).toHaveBeenCalledTimes(1)
  expect(book.mock.calls[0][1]).toMatchObject({
    includeFrameTitles: true, renderAsBitmaps: true, includeComments: true,
  })
  vi.restoreAllMocks()
  const real = await exportFramesToPdfBook(editor.state.doc, {
    frameIds: [frame.id], pageId: doc.pages[0].id,
    includeFrameTitles: true, includeComments: true,
  })
  const content = Buffer.from(await readBlobBytes(real.blob)).toString('latin1')
  expect(content).toContain('/MediaBox [0 0 120 108]')
  expect(content).toContain('/Subtype /Text')
  expect(content).toContain('/Contents (Review note)')
  expect(content).toContain('/T (Alice)')
})
