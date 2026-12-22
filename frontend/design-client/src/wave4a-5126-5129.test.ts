import { describe, expect, test, vi } from 'vitest'
import { canvasPhrase, canvasText } from './canvas-interface-messages'
import { sampledImageLevel } from './kernel/image-codecs'
import { GpuRenderer } from './kernel/gpu/renderer'
import type { Driver, GpuNode, GpuPaint, Rect, Texture } from './kernel/gpu/types'
import { paint } from './model'

function withNavigatorPlatform<T>(platform: string, run: () => T): T {
  const nav = globalThis.navigator
  const own = nav ? Object.getOwnPropertyDescriptor(nav, 'platform') : undefined
  if (nav) {
    Object.defineProperty(nav, 'platform', { configurable: true, get: () => platform })
  }
  try {
    return run()
  } finally {
    if (nav) {
      if (own) Object.defineProperty(nav, 'platform', own)
      else Reflect.deleteProperty(nav, 'platform')
    }
  }
}

describe('#5126 platform-aware pen and rotation origin modifier hints', () => {
  test('uses Alt on Linux and Windows and preserves macOS Option/⌥ wording', () => {
    for (const platform of ['linux', 'windows'] as const) {
      expect(canvasPhrase('penHint', 'zh-CN', 'figma', platform)).toContain('Alt 单侧手柄')
      expect(canvasPhrase('penHint', 'zh-CN', 'figma', platform)).not.toContain('⌥')
      expect(canvasPhrase('penHint', 'en', 'figma', platform)).toContain('Alt for one handle')
      expect(canvasPhrase('penHint', 'en', 'figma', platform)).not.toContain('Option')

      expect(canvasPhrase('penToolHint', 'zh-CN', 'figma', platform)).toContain('Alt 单侧')
      expect(canvasPhrase('penToolHint', 'zh-CN', 'figma', platform)).not.toContain('⌥')
      expect(canvasPhrase('penToolHint', 'en', 'figma', platform)).toContain('Alt one side')
      expect(canvasPhrase('penToolHint', 'en', 'figma', platform)).not.toContain('Option')

      expect(canvasPhrase('rotateOrigin', 'zh-CN', 'figma', platform)).toContain('Alt+R')
      expect(canvasPhrase('rotateOrigin', 'en', 'figma', platform)).toContain('Alt+R')
    }

    expect(canvasPhrase('penHint', 'zh-CN', 'figma', 'mac')).toContain('⌥ 单侧手柄')
    expect(canvasPhrase('penHint', 'en', 'figma', 'mac')).toContain('Option for one handle')
    expect(canvasPhrase('penToolHint', 'zh-CN', 'figma', 'mac')).toContain('⌥ 单侧')
    expect(canvasPhrase('penToolHint', 'en', 'figma', 'mac')).toContain('Option one side')
    expect(canvasPhrase('rotateOrigin', 'zh-CN', 'figma', 'mac')).toContain('⌥R')
    expect(canvasPhrase('rotateOrigin', 'en', 'figma', 'mac')).toContain('⌥R')
  })

  test('canvasText reflects runtime navigator.platform dynamically', () => {
    withNavigatorPlatform('Linux x86_64', () => {
      expect(canvasText['zh-CN'].penHint).toContain('Alt 单侧手柄')
      expect(canvasText['zh-CN'].penHint).not.toContain('⌥')
      expect(canvasText.en.penHint).toContain('Alt for one handle')
      expect(canvasText['zh-CN'].penToolHint).toContain('Alt 单侧')
      expect(canvasText.en.penToolHint).toContain('Alt one side')
    })
    withNavigatorPlatform('Win32', () => {
      expect(canvasText['zh-CN'].penHint).toContain('Alt 单侧手柄')
      expect(canvasText.en.penToolHint).toContain('Alt one side')
    })
    withNavigatorPlatform('MacIntel', () => {
      expect(canvasText['zh-CN'].penHint).toContain('⌥ 单侧手柄')
      expect(canvasText.en.penHint).toContain('Option for one handle')
      expect(canvasText['zh-CN'].penToolHint).toContain('⌥ 单侧')
      expect(canvasText.en.penToolHint).toContain('Option one side')
    })
  })
})

function projectedGaussianFixture(options: {
  imageMips?: boolean
  matrix?: [number, number, number, number, number, number]
  size?: [number, number]
  reportedDims?: [number, number]
  decodedDims?: [number, number]
} = {}) {
  const output: Rect = { x: 0, y: 0, w: 4, h: 4 }
  const matrix = options.matrix ?? [64, 0, 0, 64, 0, 0]
  const size = options.size ?? [4, 4]
  const reportedDims = options.reportedDims ?? [4, 4]
  const decodedDims = options.decodedDims ?? reportedDims
  const uploaded: Float32Array[] = []

  const create = (w: number, h: number) => ({ resource: {}, width: w, height: h, bytes: w * h * 16 }) as Texture
  const driver = {
    name: 'webgpu',
    managed: true,
    hdr: false,
    displayMath: false,
    create,
    pass: vi.fn(),
    clear: vi.fn(),
    destroy: vi.fn(),
    uploadLinear: vi.fn((pixels: Float32Array, w: number, h: number) => {
      uploaded.push(new Float32Array(pixels))
      return create(w, h)
    }),
  }

  const pixels = new Float32Array(decodedDims[0] * decodedDims[1] * 4)
  for (let i = 0; i < decodedDims[0] * decodedDims[1]; i++) {
    pixels[i * 4] = ((i % decodedDims[0]) + 0.5) / decodedDims[0]
    pixels[i * 4 + 1] = (Math.floor(i / decodedDims[0]) + 0.5) / decodedDims[1]
    pixels[i * 4 + 2] = 0.25
    pixels[i * 4 + 3] = 1
  }
  const dispose = vi.fn()
  const loader = Object.assign(
    vi.fn((_uri: string, _byte: boolean, _level: number) => ({
      width: decodedDims[0],
      height: decodedDims[1],
      pixels,
      dispose,
    })),
    {
      dimensions: vi.fn((_uri: string, _byte: boolean): [number, number] => reportedDims),
    },
  )

  const renderer = new GpuRenderer(driver as unknown as Driver, true, false) as any
  renderer.imageMips = options.imageMips ?? false
  renderer.managedImageLoader = loader
  renderer.frameCurrent = () => true
  renderer.reclaimForSurface = vi.fn(async () => {})

  const imagePaint = { ...paint('#ffffff'), kind: 'image', fit: 'cover', image: 'data:image/png;base64,fixture' } as GpuPaint
  const node = {
    id: 'blur-img',
    rect: output,
    matrix,
    size,
    fills: [imagePaint],
    strokes: [],
    effects: [{ visible: true, kind: 'gaussian-blur', radius: 300 }],
    children: [],
    opacity: 1,
    blend: 'normal',
    wideImageGaussian: { output, radii: [1, 1, 1] as [number, number, number] },
  } as unknown as GpuNode

  renderer.scene = {
    extent: output,
    coherentSamples: false,
    colorManagement: undefined,
    resolve: false,
    presentation: false,
    nodes: { 'blur-img': node },
  }

  return { renderer, driver, node, imagePaint, loader, dispose, uploaded }
}

describe('#5129 projectedImageGaussian allows level-0 mips while rejecting non-zero levels and restricted modes', () => {
  test('imageMips=true matches default imageMips=false bit-for-bit when geometric sample level is 0 (32x zoom)', async () => {
    const baseline = projectedGaussianFixture({ imageMips: false, matrix: [64, 0, 0, 64, 0, 0], size: [4, 4], reportedDims: [4, 4] })
    const withMips = projectedGaussianFixture({ imageMips: true, matrix: [64, 0, 0, 64, 0, 0], size: [4, 4], reportedDims: [4, 4] })

    expect(sampledImageLevel(withMips.node, withMips.imagePaint, [4, 4], true)).toBe(0)

    const outBaseline = await baseline.renderer.projectedImageGaussian(baseline.node)
    const outMips = await withMips.renderer.projectedImageGaussian(withMips.node)

    expect(outBaseline.rect).toEqual(outMips.rect)
    expect(baseline.uploaded).toHaveLength(1)
    expect(withMips.uploaded).toHaveLength(1)
    expect(withMips.uploaded[0]).toEqual(baseline.uploaded[0])
    expect(withMips.dispose).toHaveBeenCalledTimes(1)
  })

  test('imageMips=true rejects non-zero geometric mip level before loading source pixels', async () => {
    const minified = projectedGaussianFixture({
      imageMips: true,
      matrix: [1, 0, 0, 1, 0, 0],
      size: [4, 4],
      reportedDims: [256, 256],
    })

    expect(sampledImageLevel(minified.node, minified.imagePaint, [256, 256], true)).toBeGreaterThan(0)

    await expect(minified.renderer.projectedImageGaussian(minified.node)).rejects.toThrow('Unsupported bounded image Gaussian renderer')
    expect(minified.loader.dimensions).toHaveBeenCalledTimes(1)
    expect(minified.loader).not.toHaveBeenCalled()
  })

  test('imageMips=true re-verifies decoded source dimensions and disposes source on non-zero level', async () => {
    const mismatched = projectedGaussianFixture({
      imageMips: true,
      matrix: [1, 0, 0, 1, 0, 0],
      size: [4, 4],
      reportedDims: [4, 4],
      decodedDims: [256, 256],
    })

    await expect(mismatched.renderer.projectedImageGaussian(mismatched.node)).rejects.toThrow('Unsupported bounded image Gaussian renderer')
    expect(mismatched.loader).toHaveBeenCalledTimes(1)
    expect(mismatched.dispose).toHaveBeenCalledTimes(1)
  })

  test.each(['hdr', 'colorManagement', 'resolve', 'presentation', 'sketchBitmapSampling', 'sampleIndex'] as const)(
    'imageMips=true preserves %s fail-closed restriction even at level 0',
    async restriction => {
      const f = projectedGaussianFixture({ imageMips: true, matrix: [64, 0, 0, 64, 0, 0], size: [4, 4], reportedDims: [4, 4] })
      if (restriction === 'hdr') f.driver.hdr = true
      if (restriction === 'colorManagement') f.renderer.scene.colorManagement = { documentSpace: 'display-p3', outputSpace: 'display-p3' }
      if (restriction === 'resolve') f.renderer.scene.resolve = true
      if (restriction === 'presentation') f.renderer.scene.presentation = true
      if (restriction === 'sketchBitmapSampling') f.imagePaint.sketchBitmapSampling = true
      if (restriction === 'sampleIndex') f.renderer.sampleIndex = 0

      await expect(f.renderer.projectedImageGaussian(f.node)).rejects.toThrow('Unsupported bounded image Gaussian renderer')
      expect(f.loader).not.toHaveBeenCalled()
    },
  )
})
