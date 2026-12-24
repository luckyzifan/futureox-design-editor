import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { collectExportablePdfFrames, exportFramesToPdfBook } from './export-frames-pdf'
import type { KernelOptions } from './kernel/client'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { blank, node, paint, validateDocument } from './model'
import { setSketchNodeBinding } from './sketch-node-bindings'

const DEG = Math.PI / 180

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
        const bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...region,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        }))
        const header = new DataView(bytes.buffer, bytes.byteOffset)
        const exportSize = { width: header.getUint32(16), height: header.getUint32(20) }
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

function shadowEffect(radius: number) {
  return {
    id: 'shadow', kind: 'shadow' as const, color: '#000000', opacity: 0.4,
    x: 0, y: 10, radius, spread: 0, amount: 0, visible: true,
  }
}

function pdfText(bytes: Uint8Array) {
  return new TextDecoder('latin1').decode(bytes)
}

test('#5982: rotated shadowed frame raster fallback clips to its local MediaBox instead of squashing shadow bounds', async () => {
  const originalWorker = (globalThis as { Worker?: unknown }).Worker
  Object.defineProperty(globalThis, 'Worker', { value: ExportCpuWorker, configurable: true, writable: true })
  try {
    ExportCpuWorker.requests = []
    const doc = blank('rotated-shadow')
    doc.schemaVersion = 19
    const frame = node('frame', 300, 100, 200, 100)
    frame.name = 'F1-RotatedShadow'
    frame.fills = [paint('#ffffff')]
    frame.effects = [shadowEffect(25)]
    const angle = 30 * DEG, cos = Math.cos(angle), sin = Math.sin(angle)
    frame.transform = [cos, sin, -sin, cos, 300, 100]
    const square = node('rectangle', 0, 0, 100, 100)
    square.fills = [paint('#2b6de8')]
    frame.children = [square.id]
    doc.nodes = { [frame.id]: frame, [square.id]: square }
    doc.pages[0].children = [frame.id]

    const [entry] = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id, rasterScale: 2 })
    expect(entry).toMatchObject({ width: 200, height: 100, rotated: true, rasterFallback: true })
    const result = await exportFramesToPdfBook(doc, {
      frameIds: [frame.id],
      pageId: doc.pages[0].id,
      rasterScale: 2,
    })
    expect(result.rasterFallbackCount).toBe(1)
    const request = ExportCpuWorker.requests.at(-1)
    expect(request?.exportRegion?.bounds).toEqual({ x: 0, y: 0, width: 200, height: 100 })
    expect([request?.width, request?.height]).toEqual([400, 200])
    const pdf = pdfText(new Uint8Array(await result.blob.arrayBuffer()))
    expect(pdf).toContain('/MediaBox [0 0 200 100]')
    expect(pdf).toMatch(/\/Subtype \/Image \/Width 400 \/Height 200/)
  } finally {
    if (originalWorker === undefined) delete (globalThis as { Worker?: unknown }).Worker
    else Object.defineProperty(globalThis, 'Worker', { value: originalWorker, configurable: true, writable: true })
  }
})

test('#5977: 1440x5000 shadowed frame preflights the 2x raster limit before rendering and admits 1x', async () => {
  const doc = blank('tall-frame')
  doc.schemaVersion = 19
  const frame = node('frame', 0, 0, 1440, 5000)
  frame.name = 'F5-Landing-1440x5000'
  frame.fills = [paint('#ffffff')]
  frame.effects = [shadowEffect(25)]
  doc.nodes = { [frame.id]: frame }
  doc.pages[0].children = [frame.id]

  const [high] = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id, rasterScale: 2 })
  expect(high.blocked).toBe('raster-scale')
  expect(high.maxRasterScale).toBeGreaterThanOrEqual(1)
  expect(high.maxRasterScale).toBeLessThan(1.5)
  const [low] = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id, rasterScale: 1 })
  expect(low.blocked).toBeUndefined()

  await expect(exportFramesToPdfBook(doc, {
    frameIds: [frame.id],
    pageId: doc.pages[0].id,
    rasterScale: 2,
  })).rejects.toThrow(/8192.*8388608.*1\.0/)
})

test('#5977: Sketch hotspots are hidden from frame PDF vector output', async () => {
  const doc = blank('hotspot-pdf')
  doc.schemaVersion = 19
  const frame = node('frame', 0, 0, 100, 100)
  frame.fills = [paint('#ffffff')]
  const hotspot = node('rectangle', 10, 10, 20, 20)
  hotspot.fills = [paint('#ff00ff')]
  frame.children = [hotspot.id]
  doc.nodes = { [frame.id]: frame, [hotspot.id]: hotspot }
  doc.pages[0].children = [frame.id]
  setSketchNodeBinding(doc, hotspot, 'sketchSourceHotspot', 'true')
  const result = await exportFramesToPdfBook(doc, { frameIds: [frame.id], pageId: doc.pages[0].id })
  expect(result.vectorCount).toBe(1)
  const pdf = pdfText(new Uint8Array(await result.blob.arrayBuffer()))
  expect(pdf).toContain('/MediaBox [0 0 100 100]')
  expect(pdf).not.toContain('1 0 1 rg')
})

test('#5977: 3D spatial frames are reported as raster fallback for the dialog badge', () => {
  const doc = blank('spatial-pdf-badge')
  doc.schemaVersion = 42
  const frame = node('frame', 0, 0, 300, 240)
  frame.fills = []
  frame.spatial = { preserve3d: true }
  const child = node('rectangle', 80, 70, 100, 80)
  child.fills = [paint('#3b82f6')]
  child.spatial = {
    pose: {
      rotateX: 54.74, rotateY: 0, rotateZ: 45, depth: 0, origin: [0.5, 0.5],
      backfaceVisible: true, visible: true,
      extrusion: { depth: 28, color: '#1d4ed8', lighting: 0.75 },
    },
  }
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  validateDocument(doc)
  const [entry] = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id })
  expect(entry.blocked).toBeUndefined()
  expect(entry.rasterFallback).toBe(true)
})
