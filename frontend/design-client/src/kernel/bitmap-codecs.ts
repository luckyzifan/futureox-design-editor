import { VectorEngine } from '../generated/design-kernel/design_kernel'
export { ImageRowDecoder } from '../generated/design-kernel/design_kernel'

/** One software-region PNG render through an owned engine realm. Shared by the
 * Home preview worker and its synchronous fallback. The bundled default font is
 * required by text layers (including missing-source-font fallbacks); callers
 * load it once and pass the same bytes here. */
export function renderRegionPngSync(documentJson: string, requestJson: string, defaultFont?: Uint8Array): Uint8Array {
  const engine = new VectorEngine()
  try {
    if (defaultFont) engine.load_font(defaultFont)
    engine.load_document(documentJson)
    const rendered = engine.render_region_png(requestJson)
    return rendered instanceof Uint8Array ? rendered : new Uint8Array(rendered)
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  } finally {
    engine.free()
  }
}
