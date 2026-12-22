import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { GpuRenderer, samplingFieldOverGuard, isSamplingFieldOverGuardError } from './renderer'
import { byteImageCoordinateSource } from './image-coordinate-source'
import { image_sampling_axes_placed } from '../../generated/design-kernel/design_kernel'
import type { Driver, GpuNode, GpuPaint, Rect, Texture } from './types'

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

// The kernel rejects dense grids over 4,194,304 pixels and axis proofs over
// 2,097,152 span entries. Oversize rects must route to the chunked regional
// path (3200% zoom regression), never fail the render request.
test('sampling field guard matches the kernel limits', () => {
  expect(samplingFieldOverGuard({ w: 2048, h: 2048 })).toBe(false)
  expect(samplingFieldOverGuard({ w: 2049, h: 2048 })).toBe(true)
  expect(samplingFieldOverGuard({ w: 2_097_153, h: 1 })).toBe(true)
  expect(samplingFieldOverGuard({ w: 2_097_152, h: 1 })).toBe(false)
})

test('kernel axes proof throws the oversize guard message the matcher expects', () => {
  const paint = JSON.stringify({ kind: 'image', color: '#ffffff', fit: 'cover' })
  let thrown: unknown
  try {
    image_sampling_axes_placed(
      JSON.stringify({ x: 0, y: 0, w: 2_500_000, h: 4 }),
      new Float64Array([1, 0, 0, 1, 0, 0]),
      new Float64Array([2_500_000, 4]),
      new Uint32Array([64, 64]),
      paint, 4, 0, new Int32Array([0, 0]))
  } catch (error) { thrown = error }
  expect(String(thrown)).toContain('exceeds 64 MiB')
  expect(isSamplingFieldOverGuardError(thrown)).toBe(true)
  expect(isSamplingFieldOverGuardError(new Error('GPU surface budget exceeded'))).toBe(false)
})

test('byteImageCoordinateSource rewrites byteImageAddress to subtract u(51).xy while keeping WGSL structure intact', () => {
  const source = readFileSync(new URL('../../../../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl', import.meta.url), 'utf8')
  const patched = byteImageCoordinateSource(source)
  expect(patched).toContain('fn byteImageAddress(p:vec2<f32>)->vec4<f32>{')
  expect(patched).toContain('let pixel:vec2<i32>=vec2<i32>(floor(p-u(51).xy));')
  expect(patched).not.toEqual(source)
})

function rendererFixture(managed: boolean) {
  const passes: { u: Float32Array; scissor?: Rect; fieldSize?: [number, number] }[] = []
  const uploads: { width: number; height: number; bytes: number }[] = []
  const driver = {
    name: 'webgpu',
    managed,
    scratchBytes: 0,
    create(width: number, height: number): Texture {
      return { width, height, bytes: width * height * (managed ? 16 : 4), resource: {} as GPUTexture }
    },
    clear: vi.fn(),
    uploadParameters(values: Float32Array, width: number, height: number): Texture {
      uploads.push({ width, height, bytes: values.byteLength })
      return { width, height, bytes: values.byteLength, resource: {} as GPUTexture }
    },
    uploadLinear(values: Float32Array, width: number, height: number): Texture {
      uploads.push({ width, height, bytes: values.byteLength })
      return { width, height, bytes: values.byteLength, resource: {} as GPUTexture }
    },
    pass(_target: Texture, u: Float32Array, inputs: Texture[], scissor?: Rect) {
      passes.push({
        u: u.slice(),
        scissor: scissor ? { ...scissor } : undefined,
        fieldSize: inputs[3] ? [inputs[3].width, inputs[3].height] : undefined,
      })
    },
    destroy: vi.fn(),
    checkpoint: vi.fn(async () => {}),
  } as unknown as Driver
  const renderer = new GpuRenderer(driver) as any
  renderer.scene = { compactImageFields: true, coherentSamples: true, nodes: {}, roots: [] }
  renderer.frameBudget = 1024 * 1024 * 1024
  return { renderer, driver, passes, uploads }
}

test('oversized unmanaged coherent-sample image fill (>4M px) chunks regionally with field origin in u(51).xy', async () => {
  const { renderer, passes, uploads } = rendererFixture(false)
  const bigRect = { x: 10, y: 20, w: 4096, h: 1025 } // 4,198,400 > 4,194,304 px
  expect(samplingFieldOverGuard(bigRect)).toBe(true)
  const paint = { kind: 'image', color: '#ffffff', fit: 'stretch', angle: 0, opacity: 1, stops: [], image: 'img://1', visible: true, blend: 'normal' } as unknown as GpuPaint
  const node = { id: 'big-img', rect: bigRect, matrix: [1, 0.25, 0, 1, 0, 0], inverse: [1, -0.25, 0, 1, 0, 0], size: [4096, 1025], fills: [paint], strokes: [], children: [], effects: [] } as unknown as GpuNode
  const imageTex = { width: 64, height: 64, bytes: 64 * 64 * 4, resource: {} } as Texture
  const imageSurface = { rect: { x: 0, y: 0, w: 64, h: 64 }, texture: imageTex }
  const maskSurface = { rect: bigRect, texture: { width: bigRect.w, height: bigRect.h, bytes: bigRect.w * bigRect.h, resource: {} } as Texture }
  renderer.imageLevel = () => 0
  renderer.baseDims = () => [64, 64]
  renderer.admitImageFor = () => imageSurface
  renderer.sampleIndex = 0
  const out = await renderer.paintWithBoundedImageFields(node, paint, maskSurface)
  expect(out.rect).toEqual(bigRect)
  expect(passes.length).toBeGreaterThan(1)
  expect(uploads.every(u => u.bytes <= 64 * 1024 * 1024)).toBe(true)
  expect([passes[0].u[204], passes[0].u[205]]).toEqual([10, 20])
  expect(passes.at(-1)!.u[205]).toBeGreaterThan(20)
})

test('oversized axis-aligned unmanaged image (>4M px) keeps single-pass cached 2-row compact field', async () => {
  const { renderer, passes, uploads } = rendererFixture(false)
  const bigRect = { x: 10, y: 20, w: 4096, h: 1025 } // 4,198,400 > 4,194,304 px, axis-aligned
  expect(samplingFieldOverGuard(bigRect)).toBe(true)
  const paint = { kind: 'image', color: '#ffffff', fit: 'stretch', angle: 0, opacity: 1, stops: [], image: 'img://aligned', visible: true, blend: 'normal' } as unknown as GpuPaint
  const node = { id: 'aligned-img', rect: bigRect, matrix: [1, 0, 0, 1, 0, 0], inverse: [1, 0, 0, 1, 0, 0], size: [4096, 1025], fills: [paint], strokes: [], children: [], effects: [] } as unknown as GpuNode
  const imageTex = { width: 64, height: 64, bytes: 64 * 64 * 4, resource: {} } as Texture
  const imageSurface = { rect: { x: 0, y: 0, w: 64, h: 64 }, texture: imageTex }
  const maskSurface = { rect: bigRect, texture: { width: bigRect.w, height: bigRect.h, bytes: bigRect.w * bigRect.h, resource: {} } as Texture }
  renderer.imageLevel = () => 0
  renderer.baseDims = () => [64, 64]
  renderer.admitImageFor = () => imageSurface
  renderer.imageFor = () => imageSurface
  renderer.sampleIndex = 0
  const out = await renderer.paintWithBoundedImageFields(node, paint, maskSurface)
  expect(out.rect).toEqual(bigRect)
  expect(passes).toHaveLength(1)
  expect(uploads).toHaveLength(1)
  expect(uploads[0]).toEqual({ width: 4096, height: 2, bytes: 4096 * 2 * 16 })
  expect([passes[0].u[204], passes[0].u[205]]).toEqual([10, 20])
})

test('oversized managed gradient fill (>4M px) chunks in bounded bands even for non-present readback/export', async () => {
  const { renderer, passes, uploads } = rendererFixture(true)
  const bigRect = { x: 0, y: 0, w: 4096, h: 1025 } // 4,198,400 > 4,194,304 px
  const paint = {
    kind: 'radial', color: '#000000', angle: 0, opacity: 1, visible: true, blend: 'normal',
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    transform: [1, 0.3, -0.2, 0.8, 0, 0],
  } as unknown as GpuPaint
  const node = { id: 'big-grad', rect: bigRect, matrix: [1, 0, 0, 1, 0, 0], inverse: [1, 0, 0, 1, 0, 0], size: [4096, 1025], fills: [paint], strokes: [], children: [], effects: [] } as unknown as GpuNode
  const maskSurface = { rect: bigRect, texture: { width: bigRect.w, height: bigRect.h, bytes: bigRect.w * bigRect.h * 4, resource: {} } as Texture }
  renderer.outputFrame = { present: false, readback: true }
  renderer.sampleIndex = 0
  const out = await renderer.paintWithBoundedImageFields(node, paint, maskSurface)
  expect(out.rect).toEqual(bigRect)
  expect(passes).toHaveLength(Math.ceil(1025 / 32))
  expect(uploads.every(u => u.width <= 4096 && u.height <= 32 && u.bytes <= 2 * 1024 * 1024)).toBe(true)
  expect([passes[0].u[188], passes[0].u[189], passes[0].u[190]]).toEqual([1, 0, 0])
  expect([passes[1].u[188], passes[1].u[189], passes[1].u[190]]).toEqual([1, 0, 32])
})

test('oversized image and gradient strokes route through paintWithBoundedImageFields', async () => {
  const { renderer } = rendererFixture(true)
  const bigRect = { x: 0, y: 0, w: 4096, h: 1025 }
  const imgPaint = { kind: 'image', color: '#ffffff', fit: 'stretch', angle: 0, opacity: 1, stops: [], image: 'img://s', visible: true, blend: 'normal' } as unknown as GpuPaint
  const gradPaint = { kind: 'radial', color: '#000000', angle: 0, opacity: 1, visible: true, blend: 'normal', stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }] } as unknown as GpuPaint
  const strokeNode = {
    id: 'stroked', rect: bigRect, matrix: [1, 0, 0, 1, 0, 0], inverse: [1, 0, 0, 1, 0, 0], size: [4096, 1025],
    fills: [], strokes: [
      { path: { rect: bigRect, commands: [] }, align: 'center', paint: imgPaint },
      { path: { rect: bigRect, commands: [] }, align: 'center', paint: gradPaint },
    ],
    children: [], effects: [], opacity: 1, blend: 'normal', visible: true, passthrough: false, clip: false,
  } as unknown as GpuNode
  renderer.scene.nodes = { stroked: strokeNode }
  const dummySurface = { rect: bigRect, texture: { width: 1, height: 1, bytes: 16, resource: {} } as Texture }
  renderer.empty = () => dummySurface
  renderer.mask = () => dummySurface
  renderer.drawList = async (_c: unknown, layer: unknown) => layer
  renderer.merge = (_a: unknown, b: unknown) => b
  renderer.release = vi.fn()
  const boundedSpy = vi.spyOn(renderer, 'paintWithBoundedImageFields').mockResolvedValue(dummySurface)
  const directSpy = vi.spyOn(renderer, 'paint')
  await renderer.nodeSource('stroked', dummySurface)
  expect(boundedSpy).toHaveBeenCalledTimes(2)
  expect(directSpy).not.toHaveBeenCalled()
})

test('runBoxAxis rebases shift-invariant box passes beyond 2^20 to (0,0) and restores output rect', async () => {
  const { renderer } = rendererFixture(true)
  const farOutput = { x: 1_536_000, y: -1_200_000, w: 64, h: 64 }
  const farCurrent = {
    rect: { x: 1_535_992, y: -1_200_000, w: 80, h: 64 },
    texture: { width: 80, height: 64, bytes: 80 * 64 * 16, resource: {} } as Texture,
  }
  const kernelSurface = { rect: { x: 0, y: 0, w: 17, h: 1 }, texture: { width: 17, height: 1, bytes: 17 * 16, resource: {} } as Texture }
  renderer.filterKernel = () => kernelSurface
  renderer.certifiedKernel = () => undefined
  renderer.drawRegion = () => undefined
  let seenOutput: Rect | undefined
  let seenInputRect: Rect | undefined
  renderer.run = (_mode: number, out: Rect, inputs: { rect: Rect }[]) => {
    seenOutput = out
    seenInputRect = inputs[0].rect
    return { rect: out, texture: { width: out.w, height: out.h, bytes: out.w * out.h * 16, resource: {} } as Texture }
  }
  const result = await renderer.runBoxAxis(farCurrent, farOutput, 0, 8, 'background-blur')
  expect(seenOutput).toEqual({ x: 0, y: 0, w: 64, h: 64 })
  expect(seenInputRect).toEqual({ x: -8, y: 0, w: 80, h: 64 })
  expect(result.rect).toEqual(farOutput)
})

test('#5129 wide Gaussian accepts an exact level-zero projection but never substitutes it for a requested mip', async () => {
  const { renderer } = rendererFixture(true)
  renderer.scene.coherentSamples = false
  renderer.imageMips = true
  const paint = { kind: 'image', image: 'data:image/png;base64,AA==', color: '#ffffff', fit: 'cover' }
  const output = { x: 0, y: 0, w: 32, h: 32 }
  const node = { rect: output, wideImageGaussian: { output }, fills: [paint], matrix: [1, 0, 0, 1, 0, 0], size: [32, 32] }
  renderer.baseDims = () => [256, 256]
  const stop = new Error('base plane requested')
  renderer.managedImageLoader = vi.fn(() => { throw stop })
  await expect(renderer.projectedImageGaussian(node)).rejects.toThrow('Unsupported bounded image Gaussian renderer')
  expect(renderer.managedImageLoader).not.toHaveBeenCalled()
  const enlarged = { ...node, matrix: [32, 0, 0, 32, 0, 0] }
  await expect(renderer.projectedImageGaussian(enlarged)).rejects.toBe(stop)
  expect(renderer.managedImageLoader).toHaveBeenCalledWith(paint.image, false, 0)
  renderer.scene.colorManagement = { documentSpace: 'srgb' }
  await expect(renderer.projectedImageGaussian(enlarged)).rejects.toThrow('Unsupported bounded image Gaussian renderer')
  expect(renderer.managedImageLoader).toHaveBeenCalledTimes(1)
})
