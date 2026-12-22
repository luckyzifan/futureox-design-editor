import { projectGaussianPixels, gaussianSourceWindow } from '../image-codecs'
import type { GpuNode, GpuPaint } from './types'

export function projectGaussianStripe(n: GpuNode, stripe: NonNullable<GpuNode['wideImageGaussian']>,
  placement: Omit<GpuPaint, 'image'>, source: { width: number; height: number; pixels: Float32Array }) {
  const geometry = [JSON.stringify(stripe), new Float64Array(n.matrix), new Float64Array(n.size),
    new Uint32Array([source.width, source.height]), JSON.stringify(placement)] as const
  const window = gaussianSourceWindow(...geometry)
  const [left, top, width, height] = window
  const stride = source.width * 4
  const start = top * stride + left * 4
  if (width === source.width) {
    return projectGaussianPixels(...geometry, source.pixels.subarray(start, start + height * stride), window)
  }
  const rowLength = width * 4
  const compact = new Float32Array(rowLength * height)
  for (let row = 0; row < height; row++) {
    const input = start + row * stride
    compact.set(source.pixels.subarray(input, input + rowLength), row * rowLength)
  }
  return projectGaussianPixels(...geometry, compact, window)
}
