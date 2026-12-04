import { afterEach, expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

function driver() {
  vi.stubGlobal('OffscreenCanvas', class { constructor(readonly width: number, readonly height: number) {} })
  const writes: { offset: number; bytes: number }[] = []
  const gpu = Object.assign(new WebGpuDriver(false), {
    device: { queue: { writeBuffer(_buffer: unknown, offset: number, data: Uint32Array) {
      writes.push({ offset, bytes: data.byteLength })
    } } },
    uniforms: {},
    solidBuffer: {},
    uniformData: new Float32Array(64),
    solidData: new Float32Array(64),
    offset: 0,
    solidOffset: 0,
    uploadedOffset: 0,
    solidUploaded: 0,
    uniformUploadBytes: 0,
    solidUploadBytes: 0,
  })
  return { gpu: gpu as WebGpuDriver & { offset: number; solidOffset: number; uniformData: Float32Array; solidData: Float32Array }, writes }
}

test('unchanged uniform and solid records are not written again', () => {
  const { gpu, writes } = driver()
  gpu.uniformData.set([1, 2, 3, 4, 5, 6, 7, 8])
  gpu.offset = 32
  gpu.solidData.set([9, 8, 7, 6])
  gpu.solidOffset = 4
  ;(gpu as unknown as { uploadUniforms(): void }).uploadUniforms()
  expect(writes.map(write => write.bytes)).toEqual([16, 32])
  ;(gpu as unknown as { uploadUniforms(): void }).uploadUniforms()
  expect(writes).toHaveLength(2)
  gpu.uniformData[5] = 6.5
  gpu.solidData[1] = 1.5
  ;(gpu as unknown as { uploadUniforms(): void }).uploadUniforms()
  expect(writes.slice(2)).toEqual([{ offset: 4, bytes: 4 }, { offset: 20, bytes: 4 }])
})

test('explicit full upload rewrites every live byte', () => {
  vi.stubEnv('VITE_DESIGN_RESIDENT_UNIFORMS', '0')
  const { gpu, writes } = driver()
  gpu.uniformData.set([1, 2, 3, 4])
  gpu.offset = 16
  const upload = () => (gpu as unknown as { uploadUniforms(): void }).uploadUniforms()
  upload()
  upload()
  expect(writes).toEqual([{ offset: 0, bytes: 16 }, { offset: 0, bytes: 16 }])
})
