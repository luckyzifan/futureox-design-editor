import { afterEach, expect, test, vi } from 'vitest'
import { GpuRenderer } from './renderer'
import { recoverFailedTileRenderer } from '../tile-failure'
import type { Driver, Texture } from './types'

afterEach(() => vi.unstubAllGlobals())

function createDriver(uploaded: { width: number; height: number; bytes: number }[]) {
  return {
    name: 'webgpu',
    managed: true,
    hdr: false,
    linearLight: true,
    displayMath: false,
    sourceImageLimit: 8192,
    scratchBytes: 0,
    resourceEpoch: 3,
    completedResourceEpoch: 3,
    uploadLinear: vi.fn((data: Float32Array, width: number, height: number) => {
      const texture = { width, height, bytes: data.byteLength, resource: {} } as Texture
      uploaded.push({ width, height, bytes: texture.bytes })
      return texture
    }),
    uploadParameters: vi.fn((data: Float32Array, width: number, height: number) => {
      return { width, height, bytes: data.byteLength, resource: {} } as Texture
    }),
    destroy: vi.fn(),
  } as unknown as Driver
}

function pressureFixture(readback = false) {
  const uri = 'memory://tall-artboard'
  const uploaded: { width: number; height: number; bytes: number }[] = []
  const driver = createDriver(uploaded)
  const renderer = new GpuRenderer(driver, true) as any
  let decoded = false
  renderer.managedImageLoader = Object.assign(
    () => {
      decoded = true
      throw Error('full float decode')
    },
    {
      sampleWindow: (_uri: string, _dims: readonly number[], window: { w: number; h: number }) =>
        new Float32Array(window.w * window.h * 4),
    },
  )
  renderer.imageDims.set(uri, [1024, 1024])
  renderer.scene = {
    coherentSamples: true,
    floatCompositing: true,
    nodes: {},
    view: { x: 0, y: 0, zoom: 1 },
    extent: { x: 0, y: 0, w: 32, h: 24 },
    output: { x: 0, y: 0, w: 32, h: 24 },
  }
  renderer.sampleIndex = 0
  renderer.outputFrame = { present: true, readback }
  renderer.frameBudget = 64 * 1024 * 1024
  renderer.bytes = 50 * 1024 * 1024
  const node = {
    rect: { x: 0, y: 0, w: 32, h: 24 },
    matrix: [1, 0, 0, 1, 0, 0],
    size: [1024, 1024],
    fills: [],
    children: [],
    effects: [],
    strokes: [],
  }
  const paint = {
    kind: 'image',
    color: '#000000',
    image: uri,
    visible: true,
    opacity: 1,
    blend: 'normal',
    stops: [],
    angle: 0,
    fit: 'fill',
  }
  return { renderer, uploaded, node, paint, decoded: () => decoded }
}

test('a display tile windows a float image that does not fit the remaining host budget', () => {
  const f = pressureFixture()
  const budget = f.renderer.frameBudget
  const painted = f.renderer.sourceImagePaint(f.node, f.paint)
  expect(painted?.image.rect).toEqual({ x: 0, y: 0, w: 256, h: 256 })
  expect(f.uploaded).toEqual([{ width: 256, height: 256, bytes: 256 * 256 * 16 }])
  expect(f.decoded()).toBe(false)
  expect(f.renderer.frameBudget).toBe(budget)
  const shadowBytes = 64 * 64 * 16
  expect(f.renderer.bytes + shadowBytes).toBeLessThanOrEqual(budget)
  expect(f.renderer.bytes).toBeLessThan(50 * 1024 * 1024 + 1024 * 1024 * 16)
})

test('readback keeps full-image admission and does not window under the same pressure', () => {
  const f = pressureFixture(true)
  expect(f.renderer.sourceImagePaint(f.node, f.paint)).toBeUndefined()
  expect(f.uploaded).toEqual([])
  expect(f.decoded()).toBe(false)
  expect(f.renderer.frameBudget).toBe(64 * 1024 * 1024)
})

test('a float image that still fits the host budget is not replaced by a window', () => {
  const f = pressureFixture()
  f.renderer.bytes = 0
  expect(f.renderer.sourceImagePaint(f.node, f.paint)).toBeUndefined()
  expect(f.uploaded).toEqual([])
  expect(f.decoded()).toBe(false)
})

test.each([
  { label: '50% Retina', deviceZoom: 1.0, expectedLevel: 0 },
  { label: '100% Retina', deviceZoom: 2.0, expectedLevel: 0 },
  { label: '226.7% Retina Fit-Selection', deviceZoom: 4.534, expectedLevel: 0 },
])('S7 Dual Plus 3840x19686 indexed source bitmap windows within the unchanged 256 MiB host budget at $label', ({ deviceZoom, expectedLevel }) => {
  const spanReads: number[][] = []
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      status = 200
      response: ArrayBuffer = new ArrayBuffer(0)
      url = ''
      open(_method: string, url: string) {
        this.url = url
      }
      send(samples: Uint32Array) {
        spanReads.push([...samples])
        if (this.url.endsWith('&span=1')) {
          this.response = new Uint8Array(samples[2] * samples[3] * 4).buffer
        } else {
          const width = samples[0]
          const height = samples[1]
          this.response = new Uint8Array(width * height * 4).buffer
        }
      }
    },
  )

  const uploaded: { width: number; height: number; bytes: number }[] = []
  const renderer = new GpuRenderer(createDriver(uploaded), true) as any
  renderer.managedImageLoader = Object.assign(
    () => {
      throw Error('Decoded image budget exceeded: 3840x19686 source pixels cannot fit without loss; automatic downsampling is disabled')
    },
    {},
  )
  const budget = 256 * 1024 * 1024
  renderer.frameBudget = budget
  renderer.scene = {
    coherentSamples: true,
    floatCompositing: true,
    sourceDetailTile: false,
    nodes: {},
    view: { x: 0, y: 0, zoom: deviceZoom },
    extent: { x: 0, y: 0, w: 256, h: 256 },
    output: { x: 0, y: 0, w: 256, h: 256 },
  }
  renderer.sampleIndex = 0
  renderer.outputFrame = { present: true, readback: false }

  const uri = `design-app://app/source-image/owned-s7/${'a'.repeat(64)}-3840x19686.png?samples=1`
  const node = {
    rect: { x: 0, y: 0, w: 256, h: 256 },
    matrix: [deviceZoom, 0, 0, deviceZoom, 0, -2500 * deviceZoom],
    size: [1920, 9843],
    fills: [],
    children: [],
    effects: [],
    strokes: [],
  }
  const paint = {
    kind: 'image',
    color: '#000000',
    image: uri,
    visible: true,
    opacity: 1,
    blend: 'normal',
    stops: [],
    angle: 0,
    fit: 'stretch',
    sketchBitmapSampling: true,
  }

  expect(renderer.imageLevel(node, paint)).toBe(expectedLevel)
  const painted = renderer.sourceImagePaint(node, paint)
  expect(painted).toBeDefined()
  expect(uploaded).toHaveLength(1)
  expect(uploaded[0].bytes).toBeLessThanOrEqual(16 * 1024 * 1024)
  expect(renderer.bytes).toBeLessThanOrEqual(budget)
  expect(renderer.frameBudget).toBe(budget)
  expect(spanReads.length).toBeGreaterThanOrEqual(1)
})

test.each([
  { label: '50% Retina (mip level 2)', deviceZoom: 1.0, expectedLevel: 2 },
  { label: '100% Retina (mip level 1, 43.9 MiB mip)', deviceZoom: 2.0, expectedLevel: 1 },
])('S7 Dual Plus 4160x2768 IMG_2588 windows even when sketchBitmapSampling selects mip level > 0 under budget pressure at $label', ({ deviceZoom, expectedLevel }) => {
  const spanReads: number[][] = []
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      status = 200
      response: ArrayBuffer = new ArrayBuffer(0)
      url = ''
      open(_method: string, url: string) {
        this.url = url
      }
      send(samples: Uint32Array) {
        spanReads.push([...samples])
        if (this.url.endsWith('&span=1')) {
          this.response = new Uint8Array(samples[2] * samples[3] * 4).buffer
        } else {
          this.response = new Uint8Array(samples[0] * samples[1] * 4).buffer
        }
      }
    },
  )

  const uploaded: { width: number; height: number; bytes: number }[] = []
  const renderer = new GpuRenderer(createDriver(uploaded), true) as any
  renderer.managedImageLoader = Object.assign(() => {
    throw Error('full mip upload should not run when source window satisfies pressure')
  }, {})
  const budget = 256 * 1024 * 1024
  renderer.frameBudget = budget
  renderer.bytes = 250 * 1024 * 1024
  renderer.scene = {
    coherentSamples: true,
    floatCompositing: true,
    sourceDetailTile: false,
    nodes: {},
    view: { x: 0, y: 0, zoom: deviceZoom },
    extent: { x: 0, y: 0, w: 128, h: 128 },
    output: { x: 0, y: 0, w: 128, h: 128 },
  }
  renderer.sampleIndex = 0
  renderer.outputFrame = { present: true, readback: false }

  const uri = `design-app://app/source-image/owned-s7/${'c'.repeat(64)}-4160x2768.png?samples=1`
  const node = {
    rect: { x: 0, y: 0, w: 128, h: 128 },
    matrix: [deviceZoom, 0, 0, deviceZoom, 0, 0],
    size: [745, 495.7],
    fills: [],
    children: [],
    effects: [],
    strokes: [],
  }
  const paint = {
    kind: 'image',
    color: '#000000',
    image: uri,
    visible: true,
    opacity: 1,
    blend: 'normal',
    stops: [],
    angle: 0,
    fit: 'stretch',
    sketchBitmapSampling: true,
  }

  expect(renderer.imageLevel(node, paint)).toBe(expectedLevel)
  const painted = renderer.sourceImagePaint(node, paint)
  expect(painted).toBeDefined()
  expect(uploaded).toHaveLength(1)
  expect(renderer.bytes).toBeLessThanOrEqual(budget)
  expect(renderer.frameBudget).toBe(budget)
  expect(spanReads.length).toBeGreaterThanOrEqual(1)
})

test('S7 Dual Plus shadowed group bitmap windows under cumulative working-set pressure without raising frameBudget', () => {
  const uploaded: { width: number; height: number; bytes: number }[] = []
  const renderer = new GpuRenderer(createDriver(uploaded), true) as any
  renderer.managedImageLoader = Object.assign(
    () => {
      throw Error('full decode should not run when sampleWindow handles pressure')
    },
    {
      sampleWindow: (_uri: string, _dims: readonly number[], window: { w: number; h: number }) =>
        new Float32Array(window.w * window.h * 4),
    },
  )
  const budget = 256 * 1024 * 1024
  renderer.frameBudget = budget
  // Prior 2400x4736 bitmap (173.4 MiB) + shadow filter planes (~42 MiB) leave ~40.6 MiB < 54.5 MiB.
  renderer.bytes = 216 * 1024 * 1024
  renderer.filterImageFields = { rect: { x: 0, y: 0, w: 256, h: 256 }, fields: new Map(), pinned: new Set() }
  renderer.scene = {
    coherentSamples: true,
    floatCompositing: true,
    sourceDetailTile: false,
    nodes: {},
    view: { x: 0, y: 0, zoom: 4.534 },
    extent: { x: 0, y: 0, w: 256, h: 256 },
    output: { x: 0, y: 0, w: 256, h: 256 },
  }
  renderer.sampleIndex = 0
  renderer.outputFrame = { present: true, readback: false }

  const uri = `design-app://app/source-image/owned-s7/${'b'.repeat(64)}-2526x1414.png`
  const node = {
    rect: { x: 0, y: 0, w: 256, h: 256 },
    matrix: [4.534, 0, 0, 4.534, 0, 0],
    size: [560, 313],
    fills: [],
    children: [],
    effects: [],
    strokes: [],
  }
  const paint = {
    kind: 'image',
    color: '#000000',
    image: uri,
    visible: true,
    opacity: 1,
    blend: 'normal',
    stops: [],
    angle: 0,
    fit: 'stretch',
    sketchBitmapSampling: true,
  }

  const painted = renderer.sourceImagePaint(node, paint)
  expect(painted).toBeDefined()
  expect(uploaded).toHaveLength(1)
  expect(uploaded[0].bytes).toBeLessThanOrEqual(4 * 1024 * 1024)
  expect(renderer.bytes).toBeLessThanOrEqual(budget)
  expect(renderer.frameBudget).toBe(budget)
})

test('resident tile recovery aborts only frame scratch on float-image budget exceeded without disposing the device', async () => {
  const abort = vi.fn(async () => {})
  const dispose = vi.fn()
  const invalidate = vi.fn()
  const recovered = await recoverFailedTileRenderer(
    Error('GPU 浮点图片内存预算超限'),
    { driver: { abortFrameAndReleaseFilterScratch: abort }, dispose },
    invalidate,
    true,
  )
  expect(recovered).toBe(true)
  expect(abort).toHaveBeenCalledTimes(1)
  expect(dispose).not.toHaveBeenCalled()
  expect(invalidate).not.toHaveBeenCalled()
})
