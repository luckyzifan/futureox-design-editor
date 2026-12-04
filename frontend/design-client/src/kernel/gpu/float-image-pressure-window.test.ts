import {expect, test, vi} from 'vitest'
import {GpuRenderer} from './renderer'
import type {Driver, Texture} from './types'

vi.mock('../../generated/design-kernel/design_kernel', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    image_sampling_axes_placed: (rectJson: string) => {
      const rect = JSON.parse(rectJson) as {w: number; h: number}
      const span = Math.max(rect.w, rect.h)
      const axes = new Float32Array(span * 8)
      for (let i = 0; i < rect.w; i++) {
        axes[i * 4] = 0
        axes[i * 4 + 2] = 1
        axes[i * 4 + 3] = -1
      }
      for (let i = 0; i < rect.h; i++) {
        const at = (span + i) * 4
        axes[at] = 0
        axes[at + 2] = 1
        axes[at + 3] = -1
      }
      return axes
    },
  }
})

const uri = 'memory://tall-artboard'
function fixture(readback = false) {
  const uploaded: {width: number; height: number; bytes: number}[] = []
  const driver = {
    name: 'webgpu', managed: true, hdr: false, linearLight: true, displayMath: false,
    scratchBytes: 0, resourceEpoch: 3, completedResourceEpoch: 3,
    uploadLinear: vi.fn((data: Float32Array, width: number, height: number) => {
      const texture = {width, height, bytes: data.byteLength, resource: {}} as Texture
      uploaded.push({width, height, bytes: texture.bytes})
      return texture
    }),
    uploadParameters: vi.fn((data: Float32Array, width: number, height: number) => {
      return {width, height, bytes: data.byteLength, resource: {}} as Texture
    }),
    destroy: vi.fn(),
  } as unknown as Driver
  const renderer = new GpuRenderer(driver, true) as any
  let decoded = false
  renderer.managedImageLoader = Object.assign(() => { decoded = true; throw Error('full float decode') }, {
    sampleWindow: (_uri: string, _dims: readonly number[], window: {w: number; h: number}) => new Float32Array(window.w * window.h * 4),
  })
  renderer.imageDims.set(uri, [1024, 1024])
  renderer.scene = {
    coherentSamples: true, floatCompositing: true, nodes: {},
    view: {x: 0, y: 0, zoom: 1},
    extent: {x: 0, y: 0, w: 32, h: 24},
    output: {x: 0, y: 0, w: 32, h: 24},
  }
  renderer.sampleIndex = 0
  renderer.outputFrame = {present: true, readback}
  renderer.frameBudget = 64 * 1024 * 1024
  renderer.bytes = 50 * 1024 * 1024
  const node = {rect: {x: 0, y: 0, w: 32, h: 24}, matrix: [1, 0, 0, 1, 0, 0], size: [1024, 1024], fills: [], children: [], effects: [], strokes: []}
  const paint = {kind: 'image', image: uri, visible: true, opacity: 1, blend: 'normal', stops: [], angle: 0, fit: 'fill'}
  return {renderer, uploaded, node, paint, decoded: () => decoded}
}

test('a display tile windows a float image that does not fit the remaining host budget', () => {
  const f = fixture()
  const budget = f.renderer.frameBudget
  const painted = f.renderer.sourceImagePaint(f.node, f.paint)
  expect(painted?.image.rect).toEqual({x: 0, y: 0, w: 256, h: 256})
  expect(f.uploaded).toEqual([{width: 256, height: 256, bytes: 256 * 256 * 16}])
  expect(f.decoded()).toBe(false)
  expect(f.renderer.frameBudget).toBe(budget)
  // The visible window leaves room for a small shadow intermediate.
  const shadowBytes = 64 * 64 * 16
  expect(f.renderer.bytes + shadowBytes).toBeLessThanOrEqual(budget)
  expect(f.renderer.bytes).toBeLessThan(50 * 1024 * 1024 + 1024 * 1024 * 16)
})

test('readback keeps full-image admission and does not window under the same pressure', () => {
  const f = fixture(true)
  expect(f.renderer.sourceImagePaint(f.node, f.paint)).toBeUndefined()
  expect(f.uploaded).toEqual([])
  expect(f.decoded()).toBe(false)
  expect(f.renderer.frameBudget).toBe(64 * 1024 * 1024)
})

test('a float image that still fits the host budget is not replaced by a window', () => {
  const f = fixture()
  f.renderer.bytes = 0
  expect(f.renderer.sourceImagePaint(f.node, f.paint)).toBeUndefined()
  expect(f.uploaded).toEqual([])
  expect(f.decoded()).toBe(false)
})
