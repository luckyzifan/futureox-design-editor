import { afterEach, expect, test, vi } from 'vitest'
import { canvasGaussianWgsl } from './canvas-gaussian-filter'
import { GpuRenderer } from './renderer'

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

function sampleSurface(overrides: Record<string, unknown> = {}) {
  return {
    rect: { x: 0, y: 0, w: 64, h: 64 },
    texture: { width: 64, height: 64, bytes: 64 * 64 * 16, scalarCoverage: false, binaryCoverage: false },
    ...overrides,
  }
}

test('canvasGaussianWgsl exposes RGBA and scalar entry points and avoids reserved WGSL keywords', () => {
  expect(canvasGaussianWgsl).toContain('@vertex fn quad(')
  expect(canvasGaussianWgsl).toContain('@fragment fn fragmentRgba(')
  expect(canvasGaussianWgsl).toContain('@fragment fn fragmentScalar(')
  expect(canvasGaussianWgsl).not.toMatch(/\b(common|meta)\b/)
})

test('canUseCanvasGaussian stays default-off and admits only explicit opt-in SDR WebGPU canvas presentation', () => {
  const make = (overrides: {
    driver?: Record<string, unknown>
    scene?: Record<string, unknown>
    outputFrame?: Record<string, unknown>
    envZero?: boolean
    optIn?: boolean
  } = {}) => {
    vi.stubEnv('VITE_DESIGN_CANVAS_GAUSSIAN_2PASS', overrides.optIn === false ? undefined : '1')
    vi.stubEnv('VITE_DESIGN_CANVAS_BLUR_FLOAT', overrides.envZero ? '0' : undefined)
    const driver = {
      name: 'webgpu',
      managed: true,
      hdr: false,
      displayMath: false,
      canvasGaussianReady: true,
      canvasGaussianPass: vi.fn(),
      ...overrides.driver,
    }
    const renderer = new GpuRenderer(driver as any) as any
    renderer.scene = { softwareRaster: false, displayFilters: false, ...overrides.scene }
    renderer.outputFrame = { present: true, readback: false, ...overrides.outputFrame }
    return renderer
  }

  const surf = sampleSurface()

  // Default-off negative control: exact rational box blur remains active unless opted in
  expect(make({ optIn: false }).canUseCanvasGaussian(surf, 4)).toBe(false)

  // Positive controls: explicit opt-in SDR WebGPU presentation with 0 < sigma <= 6 (RGBA or scalar)
  expect(make().canUseCanvasGaussian(surf, 4)).toBe(true)
  expect(make().canUseCanvasGaussian(surf, 6)).toBe(true)
  expect(make().canUseCanvasGaussian(sampleSurface({ texture: { width: 64, height: 64, bytes: 64 * 64 * 4, scalarCoverage: true, binaryCoverage: false } }), 5)).toBe(true)

  // Negative controls: readback, non-present, HDR, displayMath, softwareRaster, displayFilters, non-webgpu, env opt-out, sigma > 6 (stays on O(1) BoxPrefix), binaryCoverage
  expect(make({ outputFrame: { present: true, readback: true } }).canUseCanvasGaussian(surf, 4)).toBe(false)
  expect(make({ outputFrame: { present: false, readback: false } }).canUseCanvasGaussian(surf, 4)).toBe(false)
  expect(make({ driver: { hdr: true } }).canUseCanvasGaussian(surf, 4)).toBe(false)
  expect(make({ driver: { displayMath: true } }).canUseCanvasGaussian(surf, 4)).toBe(false)
  expect(make({ driver: { managed: false } }).canUseCanvasGaussian(surf, 4)).toBe(false)
  expect(make({ driver: { name: 'webgl2' } }).canUseCanvasGaussian(surf, 4)).toBe(false)
  expect(make({ driver: { canvasGaussianReady: false } }).canUseCanvasGaussian(surf, 4)).toBe(false)
  expect(make({ scene: { softwareRaster: true } }).canUseCanvasGaussian(surf, 4)).toBe(false)
  expect(make({ scene: { displayFilters: true } }).canUseCanvasGaussian(surf, 4)).toBe(false)
  expect(make({ envZero: true }).canUseCanvasGaussian(surf, 4)).toBe(false)
  expect(make().canUseCanvasGaussian(surf, 6.5)).toBe(false)
  expect(make().canUseCanvasGaussian(surf, 0)).toBe(false)
  expect(make().canUseCanvasGaussian(sampleSurface({ texture: { width: 64, height: 64, bytes: 64 * 64 * 4, scalarCoverage: false, binaryCoverage: true } }), 4)).toBe(false)
})
