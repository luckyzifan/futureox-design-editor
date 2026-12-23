import { afterEach, expect, test, vi } from 'vitest'
import { GpuRenderer, type Surface } from './renderer'
import type { Driver, Rect, Texture } from './types'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function makeFixture(displayPyramidBlur: boolean, present: boolean, readback: boolean) {
  const modes: number[] = []
  const create = (width: number, height: number) =>
    ({ width, height, bytes: width * height * 16, resource: {} }) as Texture
  const driver = {
    name: 'webgpu',
    managed: true,
    displayMath: false,
    hdr: false,
    displayPyramidBlur,
    resourceEpoch: 2,
    completedResourceEpoch: 1,
    scratchBytes: 0,
    create,
    destroy: vi.fn(),
    clear: vi.fn(),
    pass: vi.fn((_target: Texture, u: Float32Array, _sources: Texture[], _region?: Rect) => {
      modes.push(u[16])
    }),
  }
  const renderer = new GpuRenderer(driver as unknown as Driver, true, false) as any
  const rect = { x: 0, y: 0, w: 64, h: 64 }
  renderer.scene = {
    integratedBlur: true,
    extent: rect,
    width: 64,
    height: 64,
    view: { x: 0, y: 0, zoom: 16 },
    roots: [],
    nodes: {},
  }
  renderer.outputFrame = { present, readback }
  const kernel = { texture: { width: 8, height: 1, bytes: 128, resource: {} } as Texture, rect: { x: 0, y: 0, w: 8, h: 1 } }
  renderer.filterKernel = vi.fn(() => kernel)
  renderer.certifiedKernel = vi.fn(() => undefined)
  const input = renderer.acquire(rect) as Surface
  return { renderer, driver, input, modes }
}

test('display-only WebGPU pyramid blur downsamples >512px blurs in bounded memory while readback stays exact', async () => {
  const display = makeFixture(true, true, false)
  const out = await (display.renderer.blur(display.input, 600, false, false, false, true) as Promise<Surface>)
  expect(out.rect).toEqual({ x: 0, y: 0, w: 64, h: 64 })
  // Mode 75 (downsample), Mode 22 (separable blur at <=256px), Mode 74 (upsample)
  expect(display.modes).toContain(75)
  expect(display.modes).toContain(22)
  expect(display.modes.at(-1)).toBe(74)
  display.renderer.release(out, display.input)

  // Readback / export path must never downsample and must keep its exact >512px failure.
  const exact = makeFixture(true, false, true)
  expect(() => exact.renderer.blur(exact.input, 600, false, false, false, true)).toThrow('GPU 积分模糊半径超过 512 像素')
  exact.renderer.release(exact.input)
})

test('non-integrated display blurs above 512 use the bounded half-resolution lane', async () => {
  const foreground = makeFixture(true, true, false)
  foreground.renderer.scene.integratedBlur = false
  const out = await foreground.renderer.blur(foreground.input, 2724, false, false, false, true) as Surface
  expect(out.rect).toEqual({ x: 0, y: 0, w: 64, h: 64 })
  expect(foreground.modes).toContain(75)
  expect(foreground.modes).toContain(22)
  expect(foreground.modes.at(-1)).toBe(74)
  foreground.renderer.release(out, foreground.input)

  const backdrop = makeFixture(true, true, false)
  backdrop.renderer.scene.integratedBlur = false
  const backdropFx = { kind: 'background-blur', radius: 5448, visible: true } as const
  const backdropNode = { id: 'bg', rect: { x: 0, y: 0, w: 64, h: 64 }, matrix: [1, 0, 0, 1, 0, 0], size: [64, 64],
    blend: 'normal', passthrough: false, children: [], strokes: [], fills: [], effects: [backdropFx] } as any
  const filtered = await backdrop.renderer.interactionBackdropDisplay(backdropNode, backdrop.input, 2724) as Surface
  expect(filtered.rect).toEqual({ x: 0, y: 0, w: 64, h: 64 })
  expect(backdrop.modes).toContain(75)
  expect(backdrop.modes).toContain(22)
  expect(backdrop.modes.at(-1)).toBe(74)
  backdrop.renderer.release(filtered, backdrop.input)
})
