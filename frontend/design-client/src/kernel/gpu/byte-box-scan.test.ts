import { describe, expect, it, vi } from 'vitest'
import { canScanByteBox, createByteBoxScan, selectByteBoxVariant } from './byte-box-scan'
import type { Texture } from './types'

function fixture() {
  const u = new Float32Array(256)
  u.set([-49, 4, 255, 131, -49, 4, 255, 131])
  u[16] = 22
  u.set([54, 0, 0, 2], 36)
  const texture = (): Texture => ({
    resource: { format: 'rgba8unorm' } as GPUTexture,
    width: 255, height: 131, bytes: 255 * 131 * 4,
  })
  const src = texture(), dst = texture()
  dst.variableFilterStorage = true
  return { u, src, dst }
}

describe('byte box filter admission', () => {
  it('keeps both axes and both edge policies on the same integral lattice', () => {
    const { u, src, dst } = fixture()
    for (const radius of [8, 53, 54, 147, 512]) {
      for (const axis of [0, 1]) for (const clamp of [0, 1]) {
        u.set([radius, axis, clamp, 2], 36)
        expect(canScanByteBox(u, src, dst)).toBe(true)
      }
    }
  })
  it('rejects other operations, shifted inputs, non-uniform kernels and display conversion', () => {
    for (const [i, value] of [[16, 29], [39, 1], [39, 3], [39, 4], [36, 7], [36, 513],
      [36, 8.1], [37, 2], [38, -1], [0, 12], [5, 40], [6, 256], [240, 1], [242, 1]]) {
      const { u, src, dst } = fixture()
      u[i] = value
      expect(canScanByteBox(u, src, dst)).toBe(false)
    }
    const { u, src, dst } = fixture()
    for (const origin of [0.25, NaN, 1048577]) {
      u[0] = u[4] = origin
      expect(canScanByteBox(u, src, dst)).toBe(false)
    }
  })
  it('requires an independent full-size byte target with storage usage', () => {
    const { u, src, dst } = fixture()
    expect(canScanByteBox(u, src, { ...dst, variableFilterStorage: undefined })).toBe(false)
    expect(canScanByteBox(u, src, { ...dst, resource: src.resource })).toBe(false)
    for (const change of [{ width: 254 }, { height: 130 }, { scalarCoverage: true as const },
      { binaryCoverage: true as const }, { resource: { format: 'rgba16float' } as GPUTexture }]) {
      expect(canScanByteBox(u, { ...src, ...change }, dst)).toBe(false)
      expect(canScanByteBox(u, src, { ...dst, ...change })).toBe(false)
    }
    expect(canScanByteBox(u, { ...src, transparentZero: true }, dst)).toBe(false)
    expect(canScanByteBox(u, { ...src, uniformColor: true }, dst)).toBe(false)
  })
  it('closes the validation scope synchronously and never publishes a rejected pipeline', async () => {
    const getBindGroupLayout = vi.fn()
    const popErrorScope = vi.fn(async () => ({ message: 'invalid' }))
    const probe = createByteBoxScan({
      pushErrorScope: vi.fn(), popErrorScope, createShaderModule: vi.fn(),
      createComputePipelineAsync: async () => ({ getBindGroupLayout }),
    } as unknown as GPUDevice)
    expect(popErrorScope).toHaveBeenCalledOnce()
    await expect(probe).rejects.toThrow('Byte box pipeline unavailable')
    expect(getBindGroupLayout).not.toHaveBeenCalled()
  })
  it('routes small/medium radii to shared-memory tiled variants and large radii to sliding scan', async () => {
    expect(selectByteBoxVariant(8)).toBe('tiled')
    expect(selectByteBoxVariant(23)).toBe('tiled')
    expect(selectByteBoxVariant(24)).toBe('tiledBlocks')
    expect(selectByteBoxVariant(56)).toBe('tiledBlocks')
    expect(selectByteBoxVariant(57)).toBe('scan')
    expect(selectByteBoxVariant(512)).toBe('scan')
    const entries: string[] = []
    const getBindGroupLayout = vi.fn(() => ({ layout: true }))
    const scan = await createByteBoxScan({
      pushErrorScope: vi.fn(),
      popErrorScope: vi.fn(async () => null),
      createShaderModule: vi.fn(() => ({ module: true })),
      createComputePipelineAsync: vi.fn(async (desc: { compute: { entryPoint: string } }) => {
        entries.push(desc.compute.entryPoint)
        return { entry: desc.compute.entryPoint, getBindGroupLayout }
      }),
    } as unknown as GPUDevice)
    expect(entries).toEqual(['boxScan', 'boxScanTiled', 'boxScanTiledBlocks'])
    expect(scan.pipeline).toBeDefined()
    expect(scan.tiled.pipeline).toBeDefined()
    expect(scan.tiledBlocks.pipeline).toBeDefined()
  })
})
