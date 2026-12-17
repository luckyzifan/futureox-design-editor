import code from './byte-box-scan.wgsl?raw'
import type { Texture } from './types'

// Both rectangles must describe the same integral sample lattice. In this
// range the fragment path's half-pixel centres and all taps are exact in f32.
// A window contains at most 1025 bytes per channel, so the u32 sum is exact.
export function canScanByteBox(u: Float32Array, src: Texture, out: Texture): boolean {
  if (u.length !== 256 || u[240] !== 0 || u[242] !== 0 || u[16] !== 22 || u[39] !== 2 || !Number.isInteger(u[36]) || u[36] < 8 || u[36] > 512 ||
      (u[37] !== 0 && u[37] !== 1) || (u[38] !== 0 && u[38] !== 1) ||
      src.width !== out.width || src.height !== out.height || src.width !== u[2] || src.height !== u[3] ||
      src.width * src.height < 16384 || src.resource === out.resource ||
      src.binaryCoverage || src.scalarCoverage || src.uniformColor || src.transparentZero ||
      out.binaryCoverage || out.scalarCoverage || !out.variableFilterStorage ||
      (src.resource as GPUTexture)?.format !== 'rgba8unorm' || (out.resource as GPUTexture)?.format !== 'rgba8unorm') return false
  for (let i = 0; i < 4; i++) {
    if (u[i] !== u[4 + i] || !Number.isInteger(u[i]) || Math.abs(u[i]) > 1048576) return false
  }
  return true
}

export async function createByteBoxScan(device: GPUDevice) {
  device.pushErrorScope('validation')
  let pending: Promise<GPUComputePipeline>
  let validation: Promise<GPUError | null>
  try {
    const module = device.createShaderModule({ code, label: 'Exact byte box scan' })
    pending = device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'boxScan' } })
  } finally {
    // Pop synchronously so parallel pipeline preparation cannot share scopes.
    validation = device.popErrorScope()
  }
  const [pipeline, error] = await Promise.all([pending, validation])
  if (error) throw Error('Byte box pipeline unavailable')
  return { pipeline, layout: pipeline.getBindGroupLayout(0) }
}
