import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { blank, node } from './model'
import { emptySystem } from './design-system'
import { exportImage, exportPngBatch, MAX_RASTER_BATCH_PIXELS, targetBounds } from './export'
import { initializePicking, kernelExportPlan } from './kernel/picking'
import type { KernelOptions } from './kernel/client'
import { VectorEngine } from './generated/design-kernel/design_kernel'

type Request = {
  id: number
  document?: string
  options: KernelOptions
  png: boolean
  backend: string
}
const requests: Request[] = []
const workers: CpuWorker[] = []
let held = false
class CpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor() {
    workers.push(this)
  }
  postMessage(request: Request) {
    if ('command' in request && request.command === 'wasm-module') {
      expect(request).toEqual({ command: 'wasm-module', wasmModule: expect.any(WebAssembly.Module) })
      return
    }
    requests.push(request)
    if (held) return
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const bytes = this.engine.render_region_png(
          JSON.stringify({
            pageId: request.options.pageId,
            ...request.options.exportRegion,
            rasterProfile: request.options.rasterProfile,
            colorOutput: request.options.colorOutput,
          }),
        )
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
beforeAll(async () =>
  initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  }),
)
afterEach(() => {
  vi.unstubAllGlobals()
  workers.splice(0)
  requests.splice(0)
  held = false
})
function installWorker() {
  vi.stubGlobal('Worker', CpuWorker)
  vi.stubGlobal('localStorage', { getItem: () => 'webgpu' })
}
function fixture() {
  const doc = blank(),
    frame = node('frame', -12.375, 7.125, 24, 24)
  frame.name = 'Icon'
  frame.fills[0].color = '#ff0000'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  return { doc, frame, page: doc.pages[0].id }
}
async function dimensions(blob: Blob) {
  const view = new DataView(await blob.arrayBuffer())
  return [view.getUint32(16), view.getUint32(20)]
}
test('exact selection and explicit page padding are independent targets', () => {
  const { doc, frame, page } = fixture()
  expect(targetBounds(doc, page, { kind: 'selection', nodeIds: [frame.id] })).toEqual({
    x: -12.375,
    y: 7.125,
    width: 24,
    height: 24,
  })
  expect(targetBounds(doc, page, { kind: 'page', padding: 0 }).width).toBe(24)
  expect(targetBounds(doc, page, { kind: 'page' }).width).toBe(104)
  expect(() => targetBounds(doc, page, { kind: 'selection', nodeIds: ['missing'] })).toThrow()
})
test('Rust export planning never reads device DPR or editor zoom', () => {
  for (const dpr of [1, 2, 3]) {
    vi.stubGlobal('devicePixelRatio', dpr)
    for (const scale of [1, 2, 3]) {
      expect(kernelExportPlan({ x: -12.375, y: 7.125, width: 24, height: 24 }, scale)).toEqual({
        width: 24 * scale,
        height: 24 * scale,
        view: { x: 12.375 * scale, y: -7.125 * scale, zoom: scale },
      })
    }
  }
})
test('a projected page PNG uses the same Figma coverage as the selection route', async () => {
  installWorker()
  const doc = blank(), page = doc.pages[0], otherPage = blank().pages[0]
  const frame = node('frame', 0, 0, 300, 200), shape = node('rectangle', 60, 80, 100, 60)
  const ordinary = node('rectangle', 0, 0, 20, 20)
  doc.schemaVersion = 24
  frame.clip = false
  frame.spatial = { perspective: { distance: 540, visible: true } }
  shape.spatial = { pose: { rotateX: 30, rotateY: 25, rotateZ: 0, depth: 40, origin: [.5, .5],
    backfaceVisible: true, visible: true } }
  shape.fills[0].color = '#d9d9d9'
  frame.children = [shape.id]
  doc.nodes = { [frame.id]: frame, [shape.id]: shape, [ordinary.id]: ordinary }
  page.children = [frame.id]
  otherPage.children = [ordinary.id]
  doc.pages.push(otherPage)
  const snapshot = JSON.stringify(doc), target = { kind: 'page' as const, padding: 0 }
  const [actual] = await exportPngBatch(doc, page.id, [1], target)
  expect(requests.at(-1)?.options.rasterProfile).toBe('figma')
  const [reference] = await exportPngBatch({ ...doc, rasterProfile: 'figma' }, page.id, [1], target)
  expect(await actual.blob.arrayBuffer()).toEqual(await reference.blob.arrayBuffer())
  await exportPngBatch(doc, page.id, [1], { kind: 'selection', nodeIds: [shape.id] })
  expect(requests.at(-1)?.options.rasterProfile).toBe('figma')
  await exportPngBatch(doc, otherPage.id, [1], target)
  expect(requests.at(-1)?.options.rasterProfile).toBe('analytic')
  await exportPngBatch({ ...doc, rasterProfile: 'figmaSoftware' }, page.id, [1], target)
  expect(requests.at(-1)?.options.rasterProfile).toBe('figmaSoftware')
  expect(JSON.stringify(doc)).toBe(snapshot)
})
test('batch uses one real CPU Engine and stable 1x/2x/3x dimensions and filenames', async () => {
  installWorker()
  const { doc, frame, page } = fixture()
  const before = JSON.stringify(doc)
  const assets = await exportPngBatch(doc, page, [1, 2, 3], {
    kind: 'selection',
    nodeIds: [frame.id],
  })
  expect(workers).toHaveLength(1)
  expect(workers[0].terminated).toBe(true)
  expect(requests.every((request) => request.backend === 'cpu' && request.png)).toBe(true)
  expect(requests.filter((request) => request.document !== undefined)).toHaveLength(1)
  expect(await Promise.all(assets.map((asset) => dimensions(asset.blob)))).toEqual([
    [24, 24],
    [48, 48],
    [72, 72],
  ])
  expect(assets.map((asset) => asset.name)).toEqual(
    [1, 2, 3].map((scale) => `${doc.name}-Icon@${scale}x.png`),
  )
  expect(JSON.stringify(doc)).toBe(before)
})
test('existing whole-page PNG remains 2x with explicit 40-unit presentation margin', async () => {
  installWorker()
  const { doc, page } = fixture()
  const asset = await exportImage(doc, page, 'png')
  expect(await dimensions(asset.blob)).toEqual([208, 208])
  expect(requests[0].backend).toBe('cpu')
})
test('a single imported Sketch group rounds its PNG bounds before scaling', async () => {
  installWorker()
  const doc = blank()
  doc.schemaVersion = 4
  const group = node('group', 2.5, -1.5, 41.25, 28.6)
  const child = node('rectangle', 0, 0, group.width, group.height)
  group.children = [child.id]
  doc.designSystem = { ...emptySystem(), sketchContainers: {
    nodeMetadata: { [group.id]: { bindings: { sketchSourceGroup: 'true' } } },
  } }
  doc.nodes = { [group.id]: group, [child.id]: child }
  const page = doc.pages[0]
  page.children = [group.id]
  const target = { kind: 'selection' as const, nodeIds: [group.id] }
  const assets = await exportPngBatch(doc, page.id, [0.2, 0.5, 1, 2], target)
  expect(await Promise.all(assets.map((asset) => dimensions(asset.blob)))).toEqual([
    [9, 6], [21, 15], [42, 30], [84, 60],
  ])
  expect(requests[0].options.exportRegion?.bounds).toEqual({ x: 2, y: -2, width: 42, height: 30 })
  expect(await dimensions((await exportImage(doc, page.id, 'png', 2, undefined, undefined,
    { kind: 'selection', nodeIds: [child.id] })).blob)).toEqual([83, 58])
  expect(await dimensions((await exportImage({ ...doc, rasterProfile: 'figma' }, page.id, 'png', 2,
    undefined, undefined, target)).blob)).toEqual([83, 58])
})
test('fractional manual slices preserve origin and never stretch to fit rounded dimensions', async () => {
  installWorker()
  const { doc, page } = fixture()
  const bounds = { x: -12.375, y: 7.125, width: 12.25, height: 9.5 }
  const assets = await exportPngBatch(doc, page, [1, 2, 3], { kind: 'slice', bounds })
  expect(await Promise.all(assets.map((asset) => dimensions(asset.blob)))).toEqual([
    [13, 10],
    [25, 19],
    [37, 29],
  ])
  expect(requests.map((request) => request.options.view.zoom)).toEqual([1, 2, 3])
  expect(
    requests.every(
      (request) => JSON.stringify(request.options.exportRegion?.bounds) === JSON.stringify(bounds),
    ),
  ).toBe(true)
})
test('invalid and aggregate over-budget requests allocate no workers', async () => {
  installWorker()
  const { doc, page } = fixture()
  for (const scales of [[], [1, 1], [NaN], [0], [129]]) {
    await expect(exportPngBatch(doc, page, scales)).rejects.toThrow()
  }
  const scales = [1, 2, 3]
  const scaleArea = scales.reduce((sum, scale) => sum + scale * scale, 0)
  const side = Math.floor(Math.sqrt(MAX_RASTER_BATCH_PIXELS / scaleArea)) + 1
  // Each individual export fits; only the aggregate must be rejected before allocation.
  expect(side * side * 9).toBeLessThan(MAX_RASTER_BATCH_PIXELS)
  expect(side * side * scaleArea).toBeGreaterThan(MAX_RASTER_BATCH_PIXELS)
  await expect(
    exportPngBatch(doc, page, scales, {
      kind: 'slice',
      bounds: { x: 0, y: 0, width: side, height: side },
    }),
  ).rejects.toThrow('批量')
  expect(workers).toHaveLength(0)
})
test('cancelled and failed requests dispose their worker; a new request can succeed', async () => {
  installWorker()
  const { doc, page } = fixture()
  const cancelled = new AbortController()
  cancelled.abort()
  await expect(
    exportPngBatch(doc, page, [1], { kind: 'page' }, undefined, cancelled.signal),
  ).rejects.toThrow('取消')
  expect(workers).toHaveLength(0)
  held = true
  const pending = new AbortController()
  const attempt = exportPngBatch(doc, page, [1], { kind: 'page' }, undefined, pending.signal)
  await vi.waitFor(() => expect(workers).toHaveLength(1))
  pending.abort()
  await expect(attempt).rejects.toThrow()
  expect(workers[0].terminated).toBe(true)
  held = false
  await expect(
    exportPngBatch(doc, page, [1], { kind: 'page' }, { space: 'rec2100-pq', toneMap: 'clip' }),
  ).rejects.toThrow('need document color management')
  expect(workers[1].terminated).toBe(true)
  expect(await exportPngBatch(doc, page, [1])).toHaveLength(1)
  expect(workers[2].terminated).toBe(true)
})
