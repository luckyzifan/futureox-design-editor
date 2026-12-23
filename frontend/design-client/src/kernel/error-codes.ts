/** Canonical machine-readable error codes shared across `futureox-design-foundation`,
 * `futureox-design-kernel`, `futureox-design-desktop-backend`, and the TypeScript
 * preparation/render/session boundaries (mirrors `crates/design-foundation/src/error_codes.rs`). */
export const KERNEL_ERROR_CODES = Object.freeze({
  DERIVED_STATE_STALE: 'DERIVED_STATE_STALE',
  DERIVE_UNSUPPORTED_STATE: 'DERIVE_UNSUPPORTED_STATE',
  DOCUMENT_RESOURCE_LIMIT: 'DOCUMENT_RESOURCE_LIMIT',
  DOCUMENT_TOO_LARGE: 'DOCUMENT_TOO_LARGE',
  FRAME_TOO_LARGE: 'FRAME_TOO_LARGE',
  GPU_DEVICE_LOST: 'GPU_DEVICE_LOST',
  NATIVE_RENDER_TOO_LARGE: 'NATIVE_RENDER_TOO_LARGE',
  POSE_LEAF_UNAVAILABLE: 'POSE_LEAF_UNAVAILABLE',
  PREPARATION_SESSION_EXHAUSTED: 'PREPARATION_SESSION_EXHAUSTED',
  PREVIEW_CANCELLED: 'PREVIEW_CANCELLED',
  PRODUCT_EXPORT_REJECTED: 'PRODUCT_EXPORT_REJECTED',
  SEQUENTIAL_DISPLAY_UNSUPPORTED: 'SEQUENTIAL_DISPLAY_UNSUPPORTED',
} as const)

export type KernelErrorCode = (typeof KERNEL_ERROR_CODES)[keyof typeof KERNEL_ERROR_CODES]

export function isKernelErrorCode(error: unknown, code: KernelErrorCode): boolean {
  if (error === code) return true
  if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === code) {
    return true
  }
  const text = error instanceof Error ? error.message : String(error)
  return text === code || text.startsWith(`${code}:`)
}

export function includesKernelErrorCode(error: unknown, code: KernelErrorCode): boolean {
  if (isKernelErrorCode(error, code)) return true
  const text = error instanceof Error ? error.message : String(error)
  return text.includes(code) || String(error).includes(code)
}

export function isPreviewCancelledError(error: unknown): boolean {
  return includesKernelErrorCode(error, KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
}

export function isDocumentCapacityError(error: unknown): boolean {
  return (
    includesKernelErrorCode(error, KERNEL_ERROR_CODES.DOCUMENT_RESOURCE_LIMIT) ||
    includesKernelErrorCode(error, KERNEL_ERROR_CODES.DOCUMENT_TOO_LARGE) ||
    includesKernelErrorCode(error, KERNEL_ERROR_CODES.NATIVE_RENDER_TOO_LARGE)
  )
}

/** A native preparation transport/admission failure is recoverable: the
 * client retires the failed native session and the next render retries on the
 * exact local engine (or a fresh session). Malformed requests and real canvas
 * failures must stay visible instead of being retried. */
export function isPreparationTransportError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? '')
  if (/PREVIEW_CANCELLED|AbortError/.test(text)) return false
  return /PREPARATION_RESET|native-preparation|Native preparation (?:closed|worker exited|exited|timed out|failed|session limit exceeded|request budget exceeded|queue or sequence limit exceeded)|Desktop transfer capacity busy/i.test(text)
}
