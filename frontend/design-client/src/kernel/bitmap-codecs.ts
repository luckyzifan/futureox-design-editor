import { VectorEngine } from '../generated/design-kernel/design_kernel'
import { cachedKernelFontBytes } from './kernel-resources'
export { ImageRowDecoder } from '../generated/design-kernel/design_kernel'

/** One software-region PNG render through an owned engine realm. Shared by the
 * Home preview worker and its synchronous fallback without duplicating the
 * kernel binding import in either caller. */
export function renderRegionPngSync(documentJson: string, requestJson: string): Uint8Array {
  const engine = new VectorEngine()
  try {
    const font = cachedKernelFontBytes()
    if (font) engine.load_font(font)
    engine.load_document(documentJson)
    const rendered = engine.render_region_png(requestJson)
    return rendered instanceof Uint8Array ? rendered : new Uint8Array(rendered)
  } finally {
    engine.free()
  }
}
