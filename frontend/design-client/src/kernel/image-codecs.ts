import type { GpuNode, GpuPaint } from './gpu/types'
import { mipLevelsFor } from './gpu/renderer-surface-math'
import { VectorEngine, image_mip_level, source_jpeg_srgb8, srgb8_band_window, wide_image_gaussian_pixels, wide_image_gaussian_source_window } from '../generated/design-kernel/design_kernel'

export { source_jpeg_srgb8 as decodeSourceJpeg, srgb8_band_window as decodeSrgbBand,
  wide_image_gaussian_pixels as projectGaussianPixels, wide_image_gaussian_source_window as gaussianSourceWindow }

/** Validate a bounded in-memory image with the same decoder used by the editor. */
export function verifyKernelImage(dataUrl: string) {
  const engine = new VectorEngine()
  try { engine.image_info(dataUrl) } finally { engine.free() }
}

export function sampledImageLevel(n: GpuNode, p: GpuPaint, dims: [number, number], mips: boolean) {
    if (p.paintProjection || (!mips && !p.sketchBitmapSampling)) return 0
    const paintJson = JSON.stringify({ kind: 'image', color: p.color, fit: p.fit, transform: p.transform, tile: p.tile, adjust: p.adjust })

    // Call Rust to compute geometric mip level based on screen-space size
    const raw = image_mip_level(
      JSON.stringify((n.previewSource || n).rect),
      new Float64Array((n.previewSource || n).matrix),
      new Float64Array(n.size),
      new Uint32Array(dims),
      paintJson,
      !mips && p.sketchBitmapSampling === true,
    )
    return Math.min(raw, mipLevelsFor(dims) - 1)
}
