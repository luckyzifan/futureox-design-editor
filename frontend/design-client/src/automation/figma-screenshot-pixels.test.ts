import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { appendFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { readFile } from 'node:fs/promises'
import { blank, node, paint, type DesignDocument } from '../model'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import type { KernelOptions } from '../kernel/client'
import { captureDesignPreview } from './export'
// @ts-expect-error The dependency-free stdio adapter is native JavaScript.
import { FigmaFacade, fileKeyForDocument } from '../../../design-mcp/src/figma-facade.mjs'

type WorkerRequest = { id: number; document?: string; options: KernelOptions; png: boolean; backend: string }

/** Same product CPU export boundary as preview-feedback.test.ts. The Worker
 * message edge is in-process; VectorEngine.render_region_png is the real WASM raster. */
class ProductCpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor(private readonly font: Uint8Array) { this.engine.load_font(font); workers.push(this) }
  postMessage(request: WorkerRequest) {
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (!request.png || request.backend !== 'cpu' || !request.options.exportRegion) throw Error('Only the product CPU export path is allowed by this harness')
        if (request.document) this.engine.load_document(request.document)
        const bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId, ...request.options.exportRegion,
          rasterProfile: request.options.rasterProfile, colorOutput: request.options.colorOutput,
        }))
        this.onmessage?.({ data: { id: request.id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) { this.onmessage?.({ data: { id: request.id, error: String(error) } }) }
    })
  }
  terminate() { if (!this.terminated) { this.terminated = true; this.engine.free() } }
}

const workers: ProductCpuWorker[] = []
let defaultFont: Uint8Array
beforeAll(async () => { defaultFont = new Uint8Array(await readFile(new URL('../../public/fonts/NotoSansSC.ttf', import.meta.url))) })
afterEach(() => { workers.splice(0).forEach(worker => worker.terminate()); vi.unstubAllGlobals() })

function installWorker() {
  vi.stubGlobal('Worker', class extends ProductCpuWorker {
    constructor() { super(defaultFont) }
  })
}

function paeth(left: number, up: number, upLeft: number) {
  const estimate = left + up - upLeft
  const leftDistance = Math.abs(estimate - left), upDistance = Math.abs(estimate - up), diagonal = Math.abs(estimate - upLeft)
  if (leftDistance <= upDistance && leftDistance <= diagonal) return left
  return upDistance <= diagonal ? up : upLeft
}

function decodeRgba(png: Buffer) {
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  let offset = 8, width = 0, height = 0, bitDepth = 0, colorType = 0
  const idat: Buffer[] = []
  while (offset < png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    const data = png.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]
    } else if (type === 'IDAT') idat.push(data)
    offset += length + 12
    if (type === 'IEND') break
  }
  expect({ bitDepth, colorType }).toEqual({ bitDepth: 8, colorType: 6 })
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * 4
  const pixels = Buffer.alloc(stride * height)
  let source = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[source++]
    const row = pixels.subarray(y * stride, (y + 1) * stride)
    const previous = y === 0 ? Buffer.alloc(stride) : pixels.subarray((y - 1) * stride, y * stride)
    for (let x = 0; x < stride; x++) {
      const value = raw[source++]
      const left = x >= 4 ? row[x - 4] : 0
      const up = previous[x]
      const upLeft = x >= 4 ? previous[x - 4] : 0
      const mixed = filter === 0 ? value
        : filter === 1 ? value + left
        : filter === 2 ? value + up
        : filter === 3 ? value + Math.floor((left + up) / 2)
        : filter === 4 ? value + paeth(left, up, upLeft)
        : NaN
      expect(Number.isNaN(mixed)).toBe(false)
      row[x] = mixed & 255
    }
  }
  return { width, height, pixels }
}

function pixel(decoded: { width: number; pixels: Buffer }, x: number, y: number) {
  const index = (y * decoded.width + x) * 4
  return [decoded.pixels[index], decoded.pixels[index + 1], decoded.pixels[index + 2], decoded.pixels[index + 3]]
}

function overlapScene(extra = 0) {
  const document = blank('Screenshot crop')
  const target = node('rectangle', 0, 0, 40, 40)
  const cover = node('rectangle', 12, 12, 16, 16)
  target.id = '1:2'; cover.id = '1:3'
  target.fills = [paint('#ff0000')]; cover.fills = [paint('#0000ff')]
  document.nodes[target.id] = target
  document.nodes[cover.id] = cover
  const extras: string[] = []
  for (let index = 0; index < extra; index++) {
    const item = node('rectangle', 400 + (index % 20) * 8, 400 + Math.floor(index / 20) * 8, 4, 4)
    item.id = `extra-${index}`
    item.fills = [paint('#00ff00')]
    document.nodes[item.id] = item
    extras.push(item.id)
  }
  document.pages[0].children = [target.id, cover.id, ...extras]
  return document
}

async function pngFor(document: DesignDocument, contentsOnly?: boolean) {
  const result = await captureDesignPreview(document, {
    nodeIds: ['1:2'], format: 'png', maxDimension: 1024,
    ...(contentsOnly === undefined ? {} : { contentsOnly }),
  })
  const bytes = Buffer.from(result.dataUrl.slice(result.dataUrl.indexOf(',') + 1), 'base64')
  return { result, decoded: decodeRgba(bytes) }
}

async function medianMs(samples: number, run: () => Promise<unknown>) {
  const times: number[] = []
  for (let index = 0; index < samples; index++) {
    const start = performance.now()
    await run()
    times.push(performance.now() - start)
  }
  times.sort((left, right) => left - right)
  return { median: times[Math.floor(times.length / 2)], times }
}

function recordTiming(entry: Record<string, unknown>) {
  const line = JSON.stringify(entry)
  console.log(line)
  const path = process.env.FUTUREOX_SCREENSHOT_TIMING
  if (path) appendFileSync(path, `${line}\n`)
}

describe('get_screenshot canvas crop pixels', () => {
  it('keeps the Design API default isolated and shows a page sibling only when contentsOnly is false', async () => {
    installWorker()
    const document = overlapScene()
    const before = JSON.stringify(document)
    const isolated = await pngFor(document, true)
    const omitted = await pngFor(document)
    const canvas = await pngFor(document, false)
    expect(JSON.stringify(document)).toBe(before)
    expect(omitted.result.contentsOnly).toBe(true)
    expect(isolated.result.contentsOnly).toBe(true)
    expect(canvas.result.contentsOnly).toBe(false)
    for (const shot of [isolated, omitted, canvas]) {
      expect(shot.decoded.width).toBe(40)
      expect(shot.decoded.height).toBe(40)
      expect(shot.result).toMatchObject({ width: 40, height: 40, naturalWidth: 40, naturalHeight: 40, backend: 'cpu', renderer: 'product-cpu-export', screenshot: false })
    }
    expect(omitted.decoded.pixels.equals(isolated.decoded.pixels)).toBe(true)
    expect(canvas.decoded.pixels.equals(isolated.decoded.pixels)).toBe(false)
    const red = pixel(isolated.decoded, 20, 20)
    const blue = pixel(canvas.decoded, 20, 20)
    const untouched = pixel(canvas.decoded, 2, 2)
    expect(red[0]).toBeGreaterThan(200); expect(red[2]).toBeLessThan(40)
    expect(blue[2]).toBeGreaterThan(200); expect(blue[0]).toBeLessThan(40)
    expect(untouched[0]).toBeGreaterThan(200); expect(untouched[2]).toBeLessThan(40)
    const facadeCalls: Array<Record<string, unknown>> = []
    const api = new FigmaFacade({
      assetBaseUrl: 'http://127.0.0.1:9',
      scope: 'read',
      target: { documentId: document.id, session: 1 },
      methods: ['document.get', 'page.list', 'node.find', 'preview.capture'].map(name => ({ name, description: name, inputSchema: { type: 'object' }, mutates: false })),
      execute: async (request: { method: string; params: any }) => {
        if (request.method === 'preview.capture') facadeCalls.push(request.params)
        const result = request.method === 'preview.capture'
          ? await captureDesignPreview(document, request.params)
          : request.method === 'page.list' ? { pages: document.pages.map(page => ({ id: page.id, name: page.name })) }
          : request.method === 'node.find' ? { nodes: [{ id: '1:2' }, { id: '1:3' }], nextCursor: null }
          : {}
        return { ok: true, method: request.method, documentId: document.id, session: 1, revision: 1, result }
      },
    })
    const shot = await api.callTool('get_screenshot', { fileKey: fileKeyForDocument(document.id), nodeId: '1:2' })
    expect(shot.ok, JSON.stringify(shot.error)).toBe(true)
    expect(facadeCalls[0]).toMatchObject({ format: 'png', maxDimension: 1024, contentsOnly: false, nodeIds: ['1:2'] })
    const stored = api.assets.read(new URL(shot.result.url).pathname.split('/').at(-1)!)
    const fetched = decodeRgba(stored.bytes)
    expect(fetched.pixels.equals(canvas.decoded.pixels)).toBe(true)
    expect(shot.result.dataUrl).toBeUndefined()
    expect(shot.result).toMatchObject({
      width: 40, height: 40, original_width: 40, original_height: 40,
      contentsOnly: false, pixelSource: 'product-cpu-export',
    })
    const warmIsolated = await medianMs(5, () => pngFor(document, true))
    const warmCanvas = await medianMs(5, () => pngFor(document, false))
    recordTiming({ case: 'overlap-40', isolatedMedianMs: warmIsolated.median, canvasMedianMs: warmCanvas.median, isolated: warmIsolated.times, canvas: warmCanvas.times })
    expect(warmCanvas.median).toBeLessThan(Math.max(250, warmIsolated.median * 8))
  }, 60_000)

  it('crops the same node bounds when the page has other rectangles outside the shot', async () => {
    installWorker()
    const document = overlapScene(200)
    await pngFor(document, false)
    const isolated = await medianMs(3, () => pngFor(document, true))
    const canvas = await medianMs(3, () => pngFor(document, false))
    const canvasShot = await pngFor(document, false)
    expect(canvasShot.decoded.width).toBe(40)
    expect(canvasShot.decoded.height).toBe(40)
    expect(pixel(canvasShot.decoded, 20, 20)[2]).toBeGreaterThan(200)
    recordTiming({ case: 'overlap-plus-200', isolatedMedianMs: isolated.median, canvasMedianMs: canvas.median, isolated: isolated.times, canvas: canvas.times })
    expect(canvas.median).toBeLessThan(Math.max(500, isolated.median * 8))
  }, 60_000)
})
