import { inflateSync } from 'node:zlib'
import { afterEach, expect, test, vi } from 'vitest'
import { exportImage } from './export'
import { VectorEngine, transcode_export_png } from './generated/design-kernel/design_kernel'
import type { KernelOptions } from './kernel/client'
import { blank, node, paint, type DesignNode } from './model'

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

function decodeImage(bytes: Uint8Array, mime: string) {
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

function pdfAlpha(bytes: Uint8Array): Uint8Array {
  const text = Buffer.from(bytes).toString('latin1')
  for (const object of text.split('endobj')) {
    if (!object.includes('/ColorSpace /DeviceGray')) continue
    const length = Number(/\/Length (\d+)/.exec(object)?.[1])
    const streamAt = object.indexOf('>>\nstream\n')
    if (!Number.isFinite(length) || streamAt < 0) continue
    const start = streamAt + '>>\nstream\n'.length
    const raw = Buffer.from(object.slice(start, start + length), 'latin1')
    return new Uint8Array(inflateSync(raw))
  }
  throw new Error('PDF alpha mask missing')
}

function transparentDoc() {
  const doc = blank('Transparent')
  doc.pages[0].background = '#f2f2f2'
  const shape = node('rectangle', 20, 15, 30, 20)
  shape.fills = [paint('#ff0000')]
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  return { doc, pageId: doc.pages[0].id }
}

test('#4381 transparent page, slice, PNG, WebP and PDF exports omit page background without invalid color parsing', async () => {
  ;(globalThis as { Worker?: unknown }).Worker = ExportWorker
  const { doc, pageId } = transparentDoc()
  const before = JSON.stringify(doc)
  const slice = { kind: 'slice' as const, bounds: { x: 0, y: 0, width: 80, height: 60 }, includePageBackground: true }

  const pagePng = await exportImage(doc, pageId, 'png', 1, undefined, undefined, {
    kind: 'page', padding: 10, transparentBackground: true,
  })
  const pagePixel = decodeImage(new Uint8Array(await pagePng.blob.arrayBuffer()), 'image/png')
  expect(pagePixel(0, 0, 50)).toEqual([0, 0, 0, 0])
  expect(pagePixel(15, 10, 50)).toEqual([255, 0, 0, 255])

  // Non-transparent slices still paint the visible page fill unchanged.
  const opaque = await exportImage(doc, pageId, 'png', 1, undefined, undefined, slice)
  const opaquePixel = decodeImage(new Uint8Array(await opaque.blob.arrayBuffer()), 'image/png')
  expect(opaquePixel(0, 0, 80)).toEqual([242, 242, 242, 255])
  expect(opaquePixel(30, 20, 80)).toEqual([255, 0, 0, 255])

  // Turning on transparent background hides that page fill for every target/format.
  for (const format of ['png', 'webp', 'pdf'] as const) {
    const asset = await exportImage(doc, pageId, format, 1, undefined, undefined, {
      ...slice, transparentBackground: true,
    })
    const bytes = new Uint8Array(await asset.blob.arrayBuffer())
    if (format === 'png') {
      const pixel = decodeImage(bytes, 'image/png')
      expect(pixel(0, 0, 80)).toEqual([0, 0, 0, 0])
      expect(pixel(30, 20, 80)).toEqual([255, 0, 0, 255])
    } else if (format === 'webp') {
      expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('RIFF')
      expect(new TextDecoder().decode(bytes.subarray(8, 12))).toBe('WEBP')
      const pixel = decodeImage(bytes, 'image/webp')
      expect(pixel(0, 0, 80)[3]).toBe(0)
      expect(pixel(30, 20, 80)).toEqual([255, 0, 0, 255])
    } else {
      expect(new TextDecoder().decode(bytes.subarray(0, 8))).toContain('%PDF-1.4')
      const alpha = pdfAlpha(bytes)
      expect(alpha[0]).toBe(0)
      expect(alpha[30 + 20 * 80]).toBe(255)
    }
  }
  expect(JSON.stringify(doc)).toBe(before)
})

test('#4381 transparent selection SVG omits the selected frame fill', async () => {
  const doc = blank('SvgTransparent')
  const frame = node('frame', 0, 0, 80, 60)
  frame.name = 'Card'
  frame.fills = [paint('#ee00aa')]
  const child = node('rectangle', 10, 10, 30, 20)
  child.fills = [paint('#00aa33')]
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const asset = await exportImage(doc, doc.pages[0].id, 'svg', 1, undefined, undefined, {
    kind: 'selection', nodeIds: [frame.id], transparentBackground: true,
  })
  const source = await asset.blob.text()
  expect(source).not.toContain('#ee00aa')
  expect(source).toContain('#00aa33')
})

function idDocument() {
  const doc = blank('SvgIds')
  const frame = node('frame', 0, 0, 140, 90)
  frame.name = 'Hero Card'
  frame.fills = [paint('#eeeeee')]
  const nameOf = (n: DesignNode, name: string) => ({ ...n, name })
  const badge = nameOf(node('rectangle', 10, 10, 20, 20), 'Badge / 1')
  const duplicate = nameOf(node('rectangle', 40, 10, 20, 20), 'Hero Card')
  const leading = nameOf(node('rectangle', 70, 10, 20, 20), '123 title')
  const collision = nameOf(node('rectangle', 10, 40, 20, 20), `visual-${badge.id}`)
  for (const n of [badge, duplicate, leading, collision]) n.fills = [paint('#3366cc')]
  frame.children = [badge.id, duplicate.id, leading.id, collision.id]
  doc.nodes = { [frame.id]: frame, [badge.id]: badge, [duplicate.id]: duplicate, [leading.id]: leading, [collision.id]: collision }
  doc.pages[0].children = [frame.id]
  return { doc, pageId: doc.pages[0].id, frame, badge, collision, duplicate, leading }
}

function svgIds(source: string) {
  const ids = [...source.matchAll(/\sid="([^"]+)"/g)].map(match => match[1])
  return { ids, unique: new Set(ids) }
}

function expectReferencesResolve(source: string) {
  const known = new Set([...source.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]))
  for (const match of source.matchAll(/(?:href="#|url\(#)([^"\)]+)/g)) expect(known.has(match[1])).toBe(true)
}

test('#4391 SVG include-id emits sanitized unique layer ids for page and multi-selection exports', async () => {
  const { doc, pageId, badge, collision } = idDocument()
  const page = await exportImage(doc, pageId, 'svg', 1, undefined, undefined, { kind: 'page' }, { svgIncludeId: true })
  const pageSource = await page.blob.text()
  const pageIds = svgIds(pageSource)
  expect(pageIds.unique.size).toBe(pageIds.ids.length)
  expect(pageIds.ids).toEqual(expect.arrayContaining(['Hero_Card', 'Badge_1', '_123_title', `visual-${badge.id}_2`]))
  expect(pageIds.ids.filter(id => id === `visual-${badge.id}`)).toHaveLength(1)
  expect(pageIds.ids.filter(id => id === 'Hero_Card')).toHaveLength(1)
  expect(pageIds.ids.some(id => id.startsWith('Hero_Card_'))).toBe(true)
  expect(pageSource).not.toContain('data-export-node')
  expectReferencesResolve(pageSource)

  const multi = await exportImage(
    doc, pageId, 'svg', 1, undefined, undefined,
    { kind: 'selection', nodeIds: [badge.id, collision.id] },
    { svgIncludeId: true },
  )
  const multiSource = await multi.blob.text()
  const multiIds = svgIds(multiSource)
  expect(multiIds.unique.size).toBe(multiIds.ids.length)
  expect(multiIds.ids).toEqual(expect.arrayContaining(['Badge_1', `visual-${badge.id}_2`]))
  expect(multiSource).not.toMatch(/<svg\b[^>]*\sid="/)
  expectReferencesResolve(multiSource)
})

test('#4391 SVG include-id keeps the single selection root id and names descendant layers', async () => {
  const { doc, pageId, frame, badge } = idDocument()
  const single = await exportImage(
    doc, pageId, 'svg', 1, undefined, undefined,
    { kind: 'selection', nodeIds: [frame.id] },
    { svgIncludeId: true },
  )
  const source = await single.blob.text()
  const ids = svgIds(source)
  expect(ids.unique.size).toBe(ids.ids.length)
  expect(source).toMatch(/<svg\b[^>]*\sid="Hero_Card"/)
  expect(ids.ids).toContain('Badge_1')
  expect(ids.ids).toContain('_123_title')
  expect(ids.ids.filter(id => id === 'Hero_Card')).toHaveLength(1)
  expect(ids.ids.some(id => id.startsWith('Hero_Card_'))).toBe(true)
  expectReferencesResolve(source)
})
