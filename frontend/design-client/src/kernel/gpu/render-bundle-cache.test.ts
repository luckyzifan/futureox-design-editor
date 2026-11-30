import { expect, test } from 'vitest'
import {
  RenderBundleCache,
  decodeFloat16ToFloat32,
  float16BitsToFloat32,
  formatBytesPerPixel,
  selectManagedLayerFormat,
} from './render-bundle-cache'

test('selectManagedLayerFormat halves interactive display-math layer bytes while preserving rgba32float for exact and HDR', () => {
  expect(selectManagedLayerFormat(false, false, false)).toBe('rgba8unorm')
  expect(selectManagedLayerFormat(true, false, false)).toBe('rgba32float')
  expect(selectManagedLayerFormat(true, true, false)).toBe('rgba32float')
  expect(selectManagedLayerFormat(true, true, true)).toBe('rgba32float')
  expect(selectManagedLayerFormat(true, false, true)).toBe('rgba32float')
  expect(selectManagedLayerFormat(true, false, true, true)).toBe('rgba16float')
  expect(selectManagedLayerFormat(true, false, true, false)).toBe('rgba32float')

  expect(formatBytesPerPixel('rgba32float')).toBe(16)
  expect(formatBytesPerPixel('rgba16float')).toBe(8)
  expect(formatBytesPerPixel('rgba8unorm')).toBe(4)
  expect(formatBytesPerPixel('r32float')).toBe(4)
})

test('decodeFloat16ToFloat32 decodes signed zeros, subnormals, normals, infinities, and NaN accurately', () => {
  expect(Object.is(float16BitsToFloat32(0x0000), 0)).toBe(true)
  expect(Object.is(float16BitsToFloat32(0x8000), -0)).toBe(true)
  expect(float16BitsToFloat32(0x3c00)).toBe(1)
  expect(float16BitsToFloat32(0xbc00)).toBe(-1)
  expect(float16BitsToFloat32(0x3800)).toBe(0.5)
  expect(float16BitsToFloat32(0x0001)).toBeCloseTo(2 ** -24, 12)
  expect(float16BitsToFloat32(0x7c00)).toBe(Infinity)
  expect(float16BitsToFloat32(0xfc00)).toBe(-Infinity)
  expect(Number.isNaN(float16BitsToFloat32(0x7e00))).toBe(true)

  const unpacked = decodeFloat16ToFloat32(new Uint16Array([0x3c00, 0x3800, 0x3400, 0x3c00]))
  expect(Array.from(unpacked)).toEqual([1, 0.5, 0.25, 1])
})

test('RenderBundleCache records once, replays on hit, invalidates destroyed textures, and bounds capacity', () => {
  const recordedOps: string[][] = []
  const executedBundles: unknown[] = []
  const device = {
    createRenderBundleEncoder({ colorFormats }: { colorFormats: GPUTextureFormat[] }) {
      const ops: string[] = [`format:${colorFormats[0]}`]
      return {
        setPipeline(p: { label: string }) {
          ops.push(`pipe:${p.label}`)
        },
        setBindGroup(_idx: number, _g: object, offsets: readonly number[]) {
          ops.push(`bind:${offsets[0] ?? -1}`)
        },
        draw(v: number) {
          ops.push(`draw:${v}`)
        },
        finish() {
          recordedOps.push(ops)
          return { ops } as unknown as GPURenderBundle
        },
      }
    },
  } as unknown as GPUDevice

  const pass = {
    executeBundles(bundles: readonly GPURenderBundle[]) {
      executedBundles.push(bundles[0])
    },
  } as unknown as GPURenderPassEncoder

  const cache = new RenderBundleCache(2)
  const pA = { label: 'copy' } as unknown as GPURenderPipeline
  const pB = { label: 'filterR' } as unknown as GPURenderPipeline
  const pC = { label: 'filterG' } as unknown as GPURenderPipeline
  const g1 = {} as GPUBindGroup
  const g2 = {} as GPUBindGroup
  const tex1 = { id: 'tex1' }
  const tex2 = { id: 'tex2' }

  // First call records; second call with identical tuple hits without re-recording
  cache.executeFullscreenQuad(pass, device, 'rgba16float', [pA], g1, [0], [tex1])
  cache.executeFullscreenQuad(pass, device, 'rgba16float', [pA], g1, [0], [tex1])
  expect(cache.records).toBe(1)
  expect(cache.hits).toBe(1)
  expect(executedBundles.length).toBe(2)
  expect(executedBundles[0]).toBe(executedBundles[1])

  // Multi-pipeline pass records all stages in one bundle
  cache.executeFullscreenQuad(pass, device, 'rgba16float', [pB, pC], g2, [1024], [tex2])
  expect(cache.records).toBe(2)
  expect(recordedOps[1]).toEqual(['format:rgba16float', 'pipe:filterR', 'bind:1024', 'draw:3', 'pipe:filterG', 'bind:1024', 'draw:3'])

  // Destroying tex1 invalidates its bundle immediately
  cache.invalidateTexture(tex1)
  expect(cache.size).toBe(1)
  cache.executeFullscreenQuad(pass, device, 'rgba16float', [pA], g1, [0], [tex1])
  expect(cache.records).toBe(3)

  // Capacity bound (maxEntries = 2) evicts LRU entry
  const g3 = {} as GPUBindGroup
  cache.executeFullscreenQuad(pass, device, 'rgba16float', [pA], g3, [2048], [tex2])
  expect(cache.size).toBe(2)
  expect(cache.evictions).toBe(1)
})
