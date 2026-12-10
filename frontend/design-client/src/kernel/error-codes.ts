/** Canonical machine-readable error codes emitted by `futureox-design-kernel`
 * across WASM and native preparation boundaries (mirrors `src/error_codes.rs`). */
export const KERNEL_ERROR_CODES = Object.freeze({
  DERIVED_STATE_STALE: 'DERIVED_STATE_STALE',
  DERIVE_UNSUPPORTED_STATE: 'DERIVE_UNSUPPORTED_STATE',
  DOCUMENT_RESOURCE_LIMIT: 'DOCUMENT_RESOURCE_LIMIT',
} as const)

export type KernelErrorCode = (typeof KERNEL_ERROR_CODES)[keyof typeof KERNEL_ERROR_CODES]

export function isKernelErrorCode(error: unknown, code: KernelErrorCode): boolean {
  if (error === code) return true
  const text = error instanceof Error ? error.message : String(error)
  return text === code || text.startsWith(`${code}:`)
}
