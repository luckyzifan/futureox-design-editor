/// <reference types="@webgpu/types" />
/** Acceptance probe for a float display surface. `configure()` returning does
 * not prove the browser honored the request, and `getConfiguration()` without a
 * tone mapping object means the default `standard` mode. Everything is pure so
 * the mismatch classification can be unit tested without a GPU. */

export type FloatCanvasExpectation = Readonly<{
  format: 'rgba16float'
  colorSpace: 'srgb' | 'display-p3'
  alphaMode: 'premultiplied'
  toneMapping: 'extended' | 'standard'
}>

/** Structured display failures. The code crosses the Surface boundary without
 * carrying document content, node ids or paths. */
export type FloatDisplayFailure = FloatCanvasMismatch | 'webgpu-unavailable' | 'adapter-unavailable' |
  'surface-unavailable' | 'configure-rejected' | 'device-lost' |
  'encode-failed' | 'encode-superseded' | 'encode-worker-error' | 'encode-worker-unavailable'
export class FloatDisplayError extends Error {
  constructor(message: string, readonly code: FloatDisplayFailure) {
    super(message)
    this.name = 'FloatDisplayError'
  }
}

/** First rejected field, in the order a presentation degrades decisively. */
export type FloatCanvasMismatch =
  | 'configuration-missing'
  | 'format'
  | 'color-space'
  | 'alpha-mode'
  | 'tone-mapping'

export function floatCanvasExpectation(
  colorSpace: FloatCanvasExpectation['colorSpace'],
  toneMapping: FloatCanvasExpectation['toneMapping'],
): FloatCanvasExpectation {
  return Object.freeze({
    format: 'rgba16float',
    colorSpace,
    alphaMode: 'premultiplied',
    toneMapping,
  })
}

/** Returns the first field the browser did not accept, or `undefined` when the
 * retained configuration matches the request exactly. */
export function floatCanvasConfigurationMismatch(
  actual: unknown,
  expected: FloatCanvasExpectation,
): FloatCanvasMismatch | undefined {
  if (!actual || typeof actual !== 'object') return 'configuration-missing'
  const configuration = actual as {
    format?: unknown
    colorSpace?: unknown
    alphaMode?: unknown
    toneMapping?: { mode?: unknown } | null
  }
  if (configuration.format !== expected.format) return 'format'
  if (configuration.colorSpace !== expected.colorSpace) return 'color-space'
  if (configuration.alphaMode !== expected.alphaMode) return 'alpha-mode'
  const mode = configuration.toneMapping && typeof configuration.toneMapping === 'object'
    ? configuration.toneMapping.mode ?? 'standard'
    : 'standard'
  if (mode !== expected.toneMapping) return 'tone-mapping'
  return undefined
}

/** Stable, content-free reason recorded when a frame degrades to the sRGB byte
 * presentation. Unknown errors are reported generically instead of echoing text
 * that could carry document data. */
export function floatDisplayFailureReason(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' && /^[a-z][a-z-]{0,31}$/.test(code)
    ? `float-display:${code}`
    : 'float-display:unavailable'
}