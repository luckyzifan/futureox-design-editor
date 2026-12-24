import { afterEach, expect, test } from 'vitest'
import { exportImage } from './export'
import { VectorEngine, transcode_export_png } from './generated/design-kernel/design_kernel'
import type { KernelOptions } from './kernel/client'
import { blank, node, paint } from './model'
import { collectPrintableSheets } from './print-setup'

class ExportWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private readonly engine = new VectorEngine()
  private loaded = ''

  postMessage(request: { command?: string; id: number; document?: string; options: KernelOptions; png?: boolean }) {
    if (request.command === 'wasm-module') return
    queueMicrotask(() => {
      try {
        if (request.document && request.document !== this.loaded) {
          this.engine.load_document(request.document)
          this.loaded = request.document
        }
        const region = request.options.exportRegion
        if (!region) throw new Error('Expected exportRegion')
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
        if (request.options.exportFormat)
          bytes = transcode_export_png(bytes, request.options.exportFormat, Number(region.scale ?? 1)).slice()
        this.onmessage?.({
          data: {
            id: request.id,
            backend: 'cpu',
            buffer: bytes.buffer,
            stats: JSON.parse(this.engine.stats()),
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

afterEach(() => {
  delete (globalThis as { Worker?: unknown }).Worker
})

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return `data:${mime};base64,${btoa(binary)}`
}

function pixelReader(bytes: Uint8Array, mime: string) {
  const engine = new VectorEngine()
  try {
    const rgba = engine.image_rgba8(bytesToDataUrl(bytes, mime)).slice()
    return (x: number, y: number, width: number): [number, number, number, number] => {
      const at = (y * width + x) * 4
      return [rgba[at], rgba[at + 1], rgba[at + 2], rgba[at + 3]]
    }
  } finally {
    engine.free()
  }
}

test('#5979 current-page print target paints page.background only when backgrounds are enabled', async () => {
  ;(globalThis as { Worker?: unknown }).Worker = ExportWorker
  const doc = blank('Page background print')
  doc.pages[0].background = '#f2f2f2'
  const shape = node('rectangle', 20, 15, 30, 20)
  shape.fills = [paint('#ff0000')]
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  const pageId = doc.pages[0].id
  const plan = collectPrintableSheets(doc, pageId, [], 'current-page')[0]

  const opaque = await exportImage(doc, pageId, 'png', 1, undefined, undefined, plan.target)
  const opaqueWidth = opaque.width as number
  const opaqueBytes = new Uint8Array(await opaque.blob.arrayBuffer())
  const opaquePixel = pixelReader(opaqueBytes, 'image/png')
  expect(opaquePixel(0, 0, opaqueWidth)).toEqual([242, 242, 242, 255])

  const transparent = await exportImage(doc, pageId, 'png', 1, undefined, undefined, {
    ...plan.target,
    transparentBackground: true,
  })
  const transparentWidth = transparent.width as number
  const transparentBytes = new Uint8Array(await transparent.blob.arrayBuffer())
  const transparentPixel = pixelReader(transparentBytes, 'image/png')
  expect(transparentPixel(0, 0, transparentWidth)).toEqual([0, 0, 0, 0])
})

test('#5979 selecting a slice produces a slice print target that renders its content', async () => {
  ;(globalThis as { Worker?: unknown }).Worker = ExportWorker
  const doc = blank('Slice print export')
  doc.schemaVersion = 10
  doc.pages[0].background = '#ffffff'
  const shape = node('rectangle', 20, 20, 30, 20)
  shape.fills = [paint('#ff0000')]
  const slice = node('slice', 10, 10, 60, 40)
  slice.name = 'Card slice'
  doc.nodes = { [shape.id]: shape, [slice.id]: slice }
  doc.pages[0].children = [shape.id, slice.id]
  const plan = collectPrintableSheets(doc, doc.pages[0].id, [slice.id], 'selection')[0]
  expect(plan.target).toMatchObject({ kind: 'slice' })

  const asset = await exportImage(doc, doc.pages[0].id, 'png', 1, undefined, undefined, plan.target)
  const width = asset.width as number
  const bytes = new Uint8Array(await asset.blob.arrayBuffer())
  const pixel = pixelReader(bytes, 'image/png')
  expect(pixel(20, 20, width)).toEqual([255, 0, 0, 255])
  expect(pixel(0, 0, width)).toEqual([0, 0, 0, 0])
})
