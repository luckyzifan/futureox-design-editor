import { VectorEngine, source_jpeg_srgb8, srgb8_band_window } from '../generated/design-kernel/design_kernel'

export { source_jpeg_srgb8 as decodeSourceJpeg, srgb8_band_window as decodeSrgbBand }

/** Validate a bounded in-memory image with the same decoder used by the editor. */
export function verifyKernelImage(dataUrl: string) {
  const engine = new VectorEngine()
  try { engine.image_info(dataUrl) } finally { engine.free() }
}
