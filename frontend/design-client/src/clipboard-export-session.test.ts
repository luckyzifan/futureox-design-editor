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
  expect(result.image).toBe('data:image/png;base64,cG5n')
  expect(session).toHaveBeenCalledExactlyOnceWith(doc)
  expect(run).toHaveBeenCalledTimes(2)
  expect(run).toHaveBeenNthCalledWith(2, doc.pages[0].id, 'png', 2, undefined, { kind: 'selection', nodeIds: [box.id] })
  expect(dispose).toHaveBeenCalledTimes(1)
})
