import { afterEach, expect, test, vi } from 'vitest'
import {
  canvasGaussianBilinearWgsl,
  canvasGaussianWgsl,
  computeBilinearGaussianTaps,
  packBilinearGaussianUniforms,
} from './canvas-gaussian-filter'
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
  expect(canvasGaussianBilinearWgsl).toContain('@vertex fn quad(')
  expect(canvasGaussianBilinearWgsl).toContain('@fragment fn fragmentRgba(')
  expect(canvasGaussianBilinearWgsl).toContain('@fragment fn fragmentScalar(')
  expect(canvasGaussianBilinearWgsl).toContain('textureSampleLevel(')
  expect(canvasGaussianBilinearWgsl).not.toMatch(/\b(common|meta)\b/)
})

test('computeBilinearGaussianTaps halves tap count and matches discrete Gaussian algebraically', () => {
  for (const [sigma, radius] of [[1.5, 4], [3, 8], [6, 15], [6, 16]] as const) {
    const folded = computeBilinearGaussianTaps(sigma, radius)
    expect(folded.pairs.length).toBe(Math.ceil(radius / 2))
    const weightSum = folded.centerWeight + 2 * folded.pairs.reduce((s, p) => s + p.weight, 0)
    expect(Math.abs(weightSum - 1)).toBeLessThan(1e-12)

    // Verify linear signal convolution parity against discrete integer-tap Gaussian.
    const signal = new Float64Array(64)
    for (let i = 0; i < signal.length; i++) signal[i] = Math.sin(i * 0.37) + 0.5 * Math.cos(i * 0.13)
    const sampleLinear = (pos: number) => {
      const i0 = Math.floor(pos)
      const f = pos - i0
      return signal[i0] * (1 - f) + signal[i0 + 1] * f
    }
    const center = 32
    // Reference discrete Gaussian
    const inv2s2 = 1 / (2 * sigma * sigma)
    let refNum = signal[center]
    let refDen = 1
    for (let d = 1; d <= radius; d++) {
      const w = Math.exp(-d * d * inv2s2)
      refNum += w * (signal[center + d] + signal[center - d])
      refDen += 2 * w
    }
    const refVal = refNum / refDen

    // Folded hardware bilinear Gaussian
    let got = signal[center] * folded.centerWeight
    for (const pair of folded.pairs) {
      got += pair.weight * (sampleLinear(center + pair.distance) + sampleLinear(center - pair.distance))
    }
    expect(Math.abs(got - refVal)).toBeLessThan(1e-12)

    // Verify uniform packing layout matches shader header & pairs.
    const u = new Float32Array(256)
    packBilinearGaussianUniforms(u, sigma, radius, 128, 64)
    expect(u[43]).toBe(1)
    expect(u[44]).toBeCloseTo(folded.centerWeight, 6)
    expect(u[45]).toBe(folded.pairs.length)
    expect(u[46]).toBeCloseTo(1 / 128, 6)
    expect(u[47]).toBeCloseTo(1 / 64, 6)
  }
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
