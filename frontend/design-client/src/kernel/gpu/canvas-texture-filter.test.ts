import { afterEach, expect, test, vi } from 'vitest'
import { canvasTextureWgsl } from './canvas-texture-filter'
import { GpuRenderer } from './renderer'
import type { Effect } from '../../model'
import type { GpuNode } from './types'

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

function sampleNode(): GpuNode {
  return {
    id: 'n1',
    rect: { x: 10, y: 20, w: 64, h: 64 },
    size: [64, 64],
    matrix: [1, 0, 0, 1, 10, 20],
    inverse: [1, 0, 0, 1, -10, -20],
    fills: [],
    strokes: [],
    effects: [],
    children: [],
  } as unknown as GpuNode
}

function sampleTextureEffect(overrides: Partial<Effect> = {}): Effect {
  return {
    kind: 'texture',
    radius: 4,
    amount: 0,
    opacity: 0.25,
    visible: true,
    texture: { noiseSize: [1, 1], clipToShape: false },
    ...overrides,
  } as Effect
}

test('canvasTextureWgsl exposes expected bindings and avoids reserved WGSL keywords', () => {
  expect(canvasTextureWgsl).toContain('@group(0) @binding(0) var<uniform> params:Params;')
  expect(canvasTextureWgsl).toContain('@group(0) @binding(1) var sourceA:texture_2d<f32>;')
  expect(canvasTextureWgsl).toContain('@vertex fn quad(')
  expect(canvasTextureWgsl).toContain('@fragment fn fragment(')
  expect(canvasTextureWgsl).not.toMatch(/\bcommon\b/)
  expect(canvasTextureWgsl).toContain('fn texGrad(point:vec2<f32>,plan:vec3<f32>)->vec2<f32>{')
  expect(canvasTextureWgsl.match(/seedPlan\(channel,octave\)/g)?.length).toBe(1)
})

test('canUseCanvasTexture stays default-off and admits only explicit opt-in SDR WebGPU canvas presentation', () => {
  const make = (overrides: {
    driver?: Record<string, unknown>
    scene?: Record<string, unknown>
    outputFrame?: Record<string, unknown>
    envZero?: boolean
    optIn?: boolean
  } = {}) => {
    vi.stubEnv('VITE_DESIGN_CANVAS_TEXTURE_PROCEDURAL', overrides.optIn === false ? undefined : '1')
    vi.stubEnv('VITE_DESIGN_CANVAS_BLUR_FLOAT', overrides.envZero ? '0' : undefined)
    const driver = {
      name: 'webgpu',
      managed: true,
      hdr: false,
      displayMath: false,
      canvasTextureReady: true,
      canvasTexturePass: vi.fn(),
      ...overrides.driver,
    }
    const renderer = new GpuRenderer(driver as any) as any
    renderer.scene = { softwareRaster: false, displayFilters: false, ...overrides.scene }
    renderer.outputFrame = { present: true, readback: false, ...overrides.outputFrame }
    return renderer
  }

  const node = sampleNode()
  const fx = sampleTextureEffect()

  // Default-off negative control: exact CPU displacement field remains active unless opted in
  expect(make({ optIn: false }).canUseCanvasTexture(node, fx)).toBe(false)

  // Positive control: explicit opt-in SDR WebGPU presentation with seed-0 procedural texture
  expect(make().canUseCanvasTexture(node, fx)).toBe(true)
  expect(make().canUseCanvasTexture(node, sampleTextureEffect({ texture: { noiseSize: [0.5, 0.5], clipToShape: true } }))).toBe(true)

  // Negative controls: exact readback, non-presentation, HDR, displayMath, softwareRaster, displayFilters, non-webgpu, env opt-out
  expect(make({ outputFrame: { present: true, readback: true } }).canUseCanvasTexture(node, fx)).toBe(false)
  expect(make({ outputFrame: { present: false, readback: false } }).canUseCanvasTexture(node, fx)).toBe(false)
  expect(make({ driver: { hdr: true } }).canUseCanvasTexture(node, fx)).toBe(false)
  expect(make({ driver: { displayMath: true } }).canUseCanvasTexture(node, fx)).toBe(false)
  expect(make({ driver: { managed: false } }).canUseCanvasTexture(node, fx)).toBe(false)
  expect(make({ driver: { name: 'webgl2' } }).canUseCanvasTexture(node, fx)).toBe(false)
  expect(make({ driver: { canvasTextureReady: false } }).canUseCanvasTexture(node, fx)).toBe(false)
  expect(make({ scene: { softwareRaster: true } }).canUseCanvasTexture(node, fx)).toBe(false)
  expect(make({ scene: { displayFilters: true } }).canUseCanvasTexture(node, fx)).toBe(false)
  expect(make({ envZero: true }).canUseCanvasTexture(node, fx)).toBe(false)

  // Non-seed-0 noise variants stay on exact CPU field path
  expect(make().canUseCanvasTexture(node, sampleTextureEffect({ texture: { noiseSize: [1, 1], clipToShape: false, noise: 'perlin' } as any }))).toBe(false)
  expect(make().canUseCanvasTexture(node, sampleTextureEffect({ texture: { noiseSize: [1, 1], clipToShape: false, noise: 'gabor' } as any }))).toBe(false)
  expect(make().canUseCanvasTexture(node, sampleTextureEffect({ texture: undefined }))).toBe(false)
})
