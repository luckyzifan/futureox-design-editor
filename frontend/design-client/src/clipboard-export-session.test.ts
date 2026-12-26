import { afterEach, expect, test, vi } from 'vitest'
import { blank, node } from './model'
import { renderSketchClipboardRepresentations } from './clipboard-export'
import * as exports from './export'

afterEach(() => { vi.restoreAllMocks() })

test.each([false, true])('clipboard shares the snapshot across representations and disposes it (SVG failure %s)', async rejectSvg => {
  const doc = blank()
  const box = node('rectangle', 0, 0, 40, 20)
  doc.nodes[box.id] = box
  doc.pages[0].children = [box.id]
  const run = vi.fn(async (_page: string, format: string) => {
    if (format === 'svg' && rejectSvg) throw new Error('unsupported')
    return { blob: new Blob([format === 'svg' ? '<svg/>' : 'png'], { type: format === 'svg' ? 'image/svg+xml' : 'image/png' }) }
  })
  const dispose = vi.fn()
  const session = vi.spyOn(exports, 'createExportSession').mockReturnValue({
    exportImage: run, exportRasterBatch: vi.fn(), exportPdfVector: vi.fn(), dispose,
  } as unknown as exports.ExportSession)
  delete doc.colorManagement
  const result = await renderSketchClipboardRepresentations(doc, doc.pages[0].id, [box.id])
  expect(result.svg).toBe(rejectSvg ? undefined : '<svg/>')
  expect(run).toHaveBeenNthCalledWith(1, doc.pages[0].id, 'svg', 1, undefined,
    { kind: 'selection', nodeIds: [box.id] }, { svgIncludeId: true })
  expect(result.image).toBe('data:image/png;base64,cG5n')
  expect(session).toHaveBeenCalledExactlyOnceWith(doc)
  expect(run).toHaveBeenCalledTimes(2)
  expect(run).toHaveBeenNthCalledWith(2, doc.pages[0].id, 'png', 2, undefined, { kind: 'selection', nodeIds: [box.id] })
  expect(dispose).toHaveBeenCalledTimes(1)
})

function selectionDoc() {
  const doc = blank()
  const box = node('rectangle', 0, 0, 40, 20)
  doc.nodes[box.id] = box
  doc.pages[0].children = [box.id]
  delete doc.colorManagement
  return { doc, box }
}

test('clipboard passes an abort signal into createExportSession only when supplied', async () => {
  const { doc, box } = selectionDoc()
  const run = vi.fn(async (_page: string, format: string) => ({
    blob: new Blob([format === 'svg' ? '<svg/>' : 'png'], { type: format === 'svg' ? 'image/svg+xml' : 'image/png' }),
  }))
  const dispose = vi.fn()
  const session = vi.spyOn(exports, 'createExportSession').mockReturnValue({
    exportImage: run, exportRasterBatch: vi.fn(), exportPdfVector: vi.fn(), dispose,
  } as unknown as exports.ExportSession)
  const controller = new AbortController()
  const result = await renderSketchClipboardRepresentations(doc, doc.pages[0].id, [box.id], controller.signal)
  expect(result).toEqual({ svg: '<svg/>', image: 'data:image/png;base64,cG5n' })
  expect(session).toHaveBeenCalledExactlyOnceWith(doc, controller.signal)
  expect(dispose).toHaveBeenCalledTimes(1)
})

test('clipboard aborted before SVG never creates a session', async () => {
  const { doc, box } = selectionDoc()
  const session = vi.spyOn(exports, 'createExportSession')
  const controller = new AbortController()
  controller.abort()
  const result = await renderSketchClipboardRepresentations(doc, doc.pages[0].id, [box.id], controller.signal)
  expect(result).toEqual({})
  expect(session).not.toHaveBeenCalled()
})

test('clipboard abort during SVG export skips PNG, settles promptly and disposes once', async () => {
  const { doc, box } = selectionDoc()
  const controller = new AbortController()
  let rejectSvg: ((error: Error) => void) | undefined
  const run = vi.fn((_page: string, format: string) => {
    if (format === 'svg') return new Promise((_resolve, reject) => { rejectSvg = reject })
    throw new Error('PNG must not render after abort')
  })
  const dispose = vi.fn()
  vi.spyOn(exports, 'createExportSession').mockReturnValue({
    exportImage: run, exportRasterBatch: vi.fn(), exportPdfVector: vi.fn(), dispose,
  } as unknown as exports.ExportSession)
  const promise = renderSketchClipboardRepresentations(doc, doc.pages[0].id, [box.id], controller.signal)
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
  controller.abort()
  expect(await promise).toEqual({})
  expect(run.mock.calls.map(([, format]) => format)).toEqual(['svg'])
  expect(dispose).toHaveBeenCalledTimes(1)
  // A late rejection from the abandoned export must not surface as unhandled.
  rejectSvg?.(new Error('late abort rejection'))
  await Promise.resolve()
})

test('clipboard abort while reading SVG text skips PNG and disposes once', async () => {
  const { doc, box } = selectionDoc()
  const controller = new AbortController()
  const run = vi.fn(async (_page: string, format: string) => {
    if (format === 'svg') return {
      blob: {
        size: 6,
        text: async () => { controller.abort(); return '<svg/>' },
      } as unknown as Blob,
    }
    throw new Error('PNG must not render after abort')
  })
  const dispose = vi.fn()
  vi.spyOn(exports, 'createExportSession').mockReturnValue({
    exportImage: run, exportRasterBatch: vi.fn(), exportPdfVector: vi.fn(), dispose,
  } as unknown as exports.ExportSession)
  expect(await renderSketchClipboardRepresentations(doc, doc.pages[0].id, [box.id], controller.signal)).toEqual({})
  expect(run.mock.calls.map(([, format]) => format)).toEqual(['svg'])
  expect(dispose).toHaveBeenCalledTimes(1)
})

test('clipboard abort while reading PNG bytes skips base64 and disposes once', async () => {
  const { doc, box } = selectionDoc()
  const controller = new AbortController()
  const pngBlob = {
    size: 4,
    arrayBuffer: async () => { controller.abort(); return new ArrayBuffer(4) },
  } as unknown as Blob
  const run = vi.fn(async (_page: string, format: string) => ({
    blob: format === 'svg' ? new Blob(['<svg/>'], { type: 'image/svg+xml' }) : pngBlob,
  }))
  const dispose = vi.fn()
  vi.spyOn(exports, 'createExportSession').mockReturnValue({
    exportImage: run, exportRasterBatch: vi.fn(), exportPdfVector: vi.fn(), dispose,
  } as unknown as exports.ExportSession)
  expect(await renderSketchClipboardRepresentations(doc, doc.pages[0].id, [box.id], controller.signal)).toEqual({})
  expect(run.mock.calls.map(([, format]) => format)).toEqual(['svg', 'png'])
  expect(dispose).toHaveBeenCalledTimes(1)
})
