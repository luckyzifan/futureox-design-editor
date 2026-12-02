import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { blank, type Effect, node } from '../../model'
import { compositorModes } from './compositor-modes'
import {
  GpuRenderer,
  rotatedLocalCaptureRect,
  sketchBackdropReach,
  spreadPathKey,
  type Surface,
} from './renderer'
import { translatePreviewOffsets, translatePreviewScene } from './translated-scene'
import type { Driver, GpuNode, GpuScene, PathMesh, Rect, Texture } from './types'

const vectorFragmentShader = readFileSync(new URL('./vector.glsl', import.meta.url), 'utf8')

function makeEffect(kind: Effect['kind']): Effect {
  return {
    id: `fx-${kind}`,
    kind,
    visible: true,
    color: '#000000',
    opacity: 0.5,
    amount: 0,
    x: 4,
    y: 6,
    radius: 8,
    spread: 0,
    blend: 'normal',
  }
}

const SAMPLE_SPREAD_MESH: PathMesh = {
  first: 0,
  count: 6,
  rule: 'nonzero',
  rect: { x: 10, y: 12, w: 80, h: 60 },
  sampleCount: 4,
}

test('spreadPathKey matches Rust IEEE-754 f64::to_bits hex format', () => {
  expect(spreadPathKey('n1', { kind: 'shadow', spread: 8 })).toBe('n1:shadow:4020000000000000')
  expect(spreadPathKey('n1', { kind: 'shadow', spread: -6 })).toBe('n1:shadow:c018000000000000')
  expect(spreadPathKey('n2', { kind: 'inner-shadow', spread: 5.5 })).toBe(
    'n2:inner-shadow:4016000000000000',
  )
})

test('compositorModes includes mode 0 copy when shadowSpreadPaths is non-empty', () => {
  const baseScene = {
    background: '#ffffff',
    extent: { x: 0, y: 0, w: 100, h: 100 },
    view: { x: 0, y: 0, zoom: 1 },
    vertices: new Float32Array(0),
    roots: [],
    nodes: {},
    images: {},
  } as unknown as GpuScene

  const withoutSpread = compositorModes(baseScene)
  expect(withoutSpread.has(0)).toBe(false)

  const withSpread = compositorModes({
    ...baseScene,
    shadowSpreadPaths: { 'n1:shadow:4020000000000000': SAMPLE_SPREAD_MESH },
  })
  expect(withSpread.has(0)).toBe(true)
})

test('translatePreviewScene and translatePreviewOffsets reject scenes carrying shadowSpreadPaths', () => {
  const before = blank()
  const rectNode = node('rectangle', 20, 20, 80, 60)
  rectNode.id = 'r1'
  rectNode.effects = [{ ...makeEffect('shadow'), spread: 8, shadowKnockout: true }]
  before.nodes[rectNode.id] = rectNode
  before.pages[0].children = [rectNode.id]

  const after = structuredClone(before)
  after.nodes.r1.transform = [1, 0, 0, 1, 30, 20]

  const compiled: GpuScene = {
    version: 8,
    width: 200,
    height: 200,
    background: '#ffffff',
    transparent: false,
    grid: false,
    extent: { x: 0, y: 0, w: 200, h: 200 },
    view: { x: 0, y: 0, zoom: 1 },
    vertices: new Float32Array(12),
    roots: ['r1'],
    shadowSpreadPaths: { [spreadPathKey('r1', rectNode.effects[0])]: SAMPLE_SPREAD_MESH },
    nodes: {
      r1: {
        id: 'r1',
        rect: { x: 0, y: 0, w: 120, h: 100 },
        matrix: [1, 0, 0, 1, 20, 20],
        inverse: [1, 0, 0, 1, -20, -20],
        size: [80, 60],
        radii: [0, 0, 0, 0],
        smoothing: 0,
        opacity: 1,
        blend: 'normal',
        clip: false,
        fill: SAMPLE_SPREAD_MESH,
        fills: [],
        strokes: [],
        effects: rectNode.effects,
        children: [],
      } as unknown as GpuNode,
    },
  }

  expect(translatePreviewScene(compiled, before, after)).toBeNull()
  expect(
    translatePreviewOffsets(compiled, new Map([['r1', [10, 0]]]), new Set(), new Set()),
  ).toBeNull()
})

test('WebGL gathers Gaussian octaves in log-radius space and keeps the bounded box stages', () => {
  expect(vectorFragmentShader).toContain('if(u[12].y>1.5){')
  expect(vectorFragmentShader).toContain('if(u[12].y<2.5){')
  expect(vectorFragmentShader).toContain('return mix(keep,upper,t)')
  expect(vectorFragmentShader).toContain('log2(sigma/lower)/log2(hi/lower)')
  expect(vectorFragmentShader).toContain('if(u[12].y==4.0)')
  expect(vectorFragmentShader).toContain('float boxes=variable&&sigma>=4.?4.:3.;')
})

test('GpuRenderer spreadAlphaSurface rasterizes resolved mask and copies onto targetRect without leaking', async () => {
  const driver = {
    name: 'webgpu',
    managed: true,
    scratchBytes: 0,
    create: (width: number, height: number) =>
      ({ width, height, bytes: width * height * 16, resource: {} }) as Texture,
    clear() {},
    destroy: vi.fn(),
  }
  const renderer = new GpuRenderer(driver as unknown as Driver) as any
  renderer.scene = { integratedBlur: true }
  renderer.reclaimScratch = vi.fn(async () => {})
  renderer.yieldEncoding = () => undefined

  const cachedMask = renderer.acquire(SAMPLE_SPREAD_MESH.rect)
  let observedSample: number | undefined = 99
  renderer.mask = vi.fn(() => {
    observedSample = renderer.sampleIndex
    return cachedMask
  })
  renderer.run = vi.fn((_mode: number, outRect: Rect) => renderer.acquire(outRect))

  renderer.sampleIndex = 2
  const target: Rect = { x: 0, y: 0, w: 120, h: 100 }
  const alpha: Surface = await renderer.spreadAlphaSurface(SAMPLE_SPREAD_MESH, target)

  expect(observedSample).toBeUndefined()
  expect(renderer.sampleIndex).toBe(2)
  expect(renderer.mask).toHaveBeenCalledTimes(1)
  expect(renderer.run).toHaveBeenCalledWith(0, target, [cachedMask])
  expect(alpha.rect).toEqual(target)

  renderer.release(alpha, cachedMask)
  expect(renderer.busy.size).toBe(0)
})

test('GpuRenderer sketchBlurRamp gathers stationary Gaussian plates and preserves its source on steep radial ramps', async () => {
  const driver = {
    name: 'webgpu',
    managed: true,
    scratchBytes: 0,
    create: (width: number, height: number) =>
      ({ width, height, bytes: width * height * 16, resource: {} }) as Texture,
    clear() {},
    destroy: vi.fn(),
  }
  const renderer = new GpuRenderer(driver as unknown as Driver) as any
  renderer.scene = { integratedBlur: true }
  renderer.reclaimScratch = vi.fn(async () => {})
  renderer.yieldEncoding = () => undefined

  const recordedModes: Array<{ inputs: number; modeY: number; lo: number; hi: number }> = []
  renderer.run = vi.fn((mode: number, outRect: Rect, inputs: Surface[], setup?: (u: Float32Array) => void) => {
    expect(mode).toBe(64)
    const u = new Float32Array(256)
    setup?.(u)
    recordedModes.push({ inputs: inputs.length, modeY: u[49], lo: u[52], hi: u[53] })
    return renderer.acquire(outRect)
  })

  const input: Surface = renderer.acquire({ x: 16, y: 12, w: 160, h: 120 })
  const lensNode = {
    id: 'lens',
    rect: { x: 16, y: 12, w: 160, h: 120 },
    matrix: [1, 0, 0, 1, 16, 12],
    size: [160, 120],
    sharpLinearLayer: false,
  } as unknown as GpuNode
  const effect: Effect = {
    ...makeEffect('background-blur'),
    radius: 12,
    gradientBlur: {
      start: [0.5, 0.5],
      end: [0.62, 0.5],
      startCount: 0,
      endCount: 1,
      smooth: true,
      sketch: {
        shape: 'radial',
        ellipse: 0.5,
        stops: [
          { offset: 0, strength: 0 },
          { offset: 0.45, strength: 0.35 },
          { offset: 1, strength: 1 },
        ],
      },
    },
  }

  const out: Surface = await renderer.sketchBlurRamp(input, lensNode, effect, 12.73, true)
  const plateBlends = recordedModes.filter(m => m.modeY === 2)
  const sharpPasses = recordedModes.filter(m => m.modeY === 3)
  expect(plateBlends.length).toBeGreaterThanOrEqual(3)
  expect(plateBlends.every(m => m.inputs === 2)).toBe(true)
  expect(sharpPasses).toHaveLength(0)
  expect(recordedModes.some(m => m.modeY === 4)).toBe(true)

  renderer.release(out, input)
  expect(renderer.busy.size).toBe(0)
})

test('rotatedLocalCaptureRect and rotatedSketchBackdropLayer match native Metal local-grid pipeline without leaking', async () => {
  const rad = (22 * Math.PI) / 180
  const cos = Math.cos(-rad)
  const sin = Math.sin(-rad)
  const matrix = [2 * cos, 2 * sin, -2 * sin, 2 * cos, 76.8, -22.4]
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  const inverse = [
    matrix[3] / det,
    -matrix[1] / det,
    -matrix[2] / det,
    matrix[0] / det,
    (matrix[2] * matrix[5] - matrix[3] * matrix[4]) / det,
    (matrix[1] * matrix[4] - matrix[0] * matrix[5]) / det,
  ]
  const full = rotatedLocalCaptureRect(matrix, inverse, [144, 92], { x: -512, y: -512, w: 2048, h: 2048 }, 24)
  expect(full).toEqual({ x: 0, y: 0, w: 288, h: 184 })
  const cropped = rotatedLocalCaptureRect(matrix, inverse, [144, 92], { x: 80, y: 40, w: 32, h: 28 }, 12)
  expect(cropped).not.toBeNull()
  expect(cropped!.w).toBeLessThan(288)
  expect(cropped!.h).toBeLessThan(184)
  expect(sketchBackdropReach([{ strength: 0 }, { strength: 1 }], 12 * Math.SQRT2 * 0.75)).toBeGreaterThan(48)

  const driver = {
    name: 'webgpu',
    managed: true,
    scratchBytes: 0,
    create: (width: number, height: number) =>
      ({ width, height, bytes: width * height * 16, resource: {} }) as Texture,
    clear() {},
    destroy: vi.fn(),
  }
  const renderer = new GpuRenderer(driver as unknown as Driver) as any
  renderer.scene = { integratedBlur: true, coherentSamples: false }
  renderer.reclaimScratch = vi.fn(async () => {})
  renderer.reclaimForSurface = vi.fn(async () => {})
  renderer.yieldEncoding = () => undefined

  const passes: Array<{ mode: number; outRect: Rect; inputs: number; u: Float32Array }> = []
  renderer.run = vi.fn((mode: number, outRect: Rect, inputs: Surface[], setup?: (u: Float32Array) => void) => {
    const u = new Float32Array(256)
    setup?.(u)
    passes.push({ mode, outRect, inputs: inputs.length, u })
    return renderer.acquire(outRect)
  })

  const backdrop: Surface = renderer.acquire({ x: 0, y: 0, w: 384, h: 288 })
  const fill: Surface = renderer.acquire({ x: 18, y: 0, w: 348, h: 288 })
  const bounds: [number, number, number, number] = [0.25, 0.25, 143.75, 103.75]
  const lensNode = {
    id: 'rot-lens',
    rect: { x: 18, y: 0, w: 348, h: 288 },
    matrix,
    inverse,
    size: [144, 104],
    rotatedBackdropBounds: bounds,
    sketchBackdropBase: [0.6, 0.6, 0.6, 1],
    blend: 'normal',
    opacity: 1,
    sharpLinearLayer: false,
  } as unknown as GpuNode
  const fx: Effect = {
    ...makeEffect('background-blur'),
    radius: 12,
    sketchBackdrop: true,
    colorControls: { brightness: 0, contrast: 1, saturation: 0.3, hue: 0 },
    gradientBlur: {
      start: [0, 52],
      end: [144, 52],
      startCount: 0,
      endCount: 1,
      smooth: true,
      sketch: {
        shape: 'linear',
        ellipse: 0,
        stops: [
          { offset: 0, strength: 0 },
          { offset: 0.5, strength: 1 },
          { offset: 1, strength: 0.25 },
        ],
      },
    },
  }

  const layer: Surface = await renderer.rotatedSketchBackdropLayer(lensNode, backdrop, fill, fx)
  expect(layer.rect).toEqual(lensNode.rect)
  // First pass: mode 26 world->local capture into 288x208 local grid
  expect(passes[0].mode).toBe(26)
  expect(passes[0].outRect).toEqual({ x: 0, y: 0, w: 288, h: 208 })
  expect(Array.from(passes[0].u.slice(52, 55))).toEqual([1, 1, 1])
  // Middle passes include mode 64 local-matrix optical plates and mode 60 SDR-clamped colorControls
  const ccPass = passes.find(p => p.mode === 60)
  expect(ccPass).toBeDefined()
  expect(ccPass!.u[50]).toBe(1)
  // Final layer pass: mode 26 local->screen reconstruction with c*c coverage ([1, 1, 2, 1])
  const reconstruct = passes[passes.length - 1]
  expect(reconstruct.mode).toBe(26)
  expect(reconstruct.inputs).toBe(2)
  expect(Array.from(reconstruct.u.slice(52, 56))).toEqual([1, 1, 2, 1])

  // Verify replaceBackdrop sets u[40] = 1 (c*c knockout) and sketchBackdropBase in analytic mode
  const replaced: Surface = renderer.replaceBackdrop(layer, backdrop, lensNode, undefined, fill)
  const replacePass = passes[passes.length - 1]
  expect(replacePass.mode).toBe(25)
  expect(replacePass.u[40]).toBe(1)
  expect(Array.from(replacePass.u.slice(36, 40))).toEqual([0.6000000238418579, 0.6000000238418579, 0.6000000238418579, 1])

  renderer.release(replaced, layer, backdrop, fill)
  expect(renderer.busy.size).toBe(0)
})
