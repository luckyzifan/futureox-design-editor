import { producerIdentityFields } from '../../../design-desktop/src/render-diagnostic-identity.mjs'

/** Handshake command that carries an already-compiled kernel module from the
 * realm that owns the committed runtime bytes to a worker realm. */
export const KERNEL_MODULE_SHARE_COMMAND = 'kernel-module'

/** A compiled kernel module plus the commit-time identity it was published with.
 * `bundled` is true only when the sender initialized from the packaged asset. */
export type SharedKernelModule = Readonly<{
  module: WebAssembly.Module
  wasmSha256: string
  bundled: boolean
}>

const digest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

/** Build-certified digest of the packaged runtime WASM. Dev/HMR and unpackaged
 * hosts report no build identity, so adoption stays disabled there and the
 * ordinary byte path remains the default. */
export function certifiedKernelModuleSha256(fields = producerIdentityFields()): string | undefined {
  return fields.producerIdentityStatus === 2 && fields.producerBuildMode === 1 && digest(fields.producerWasmInputSha256)
    ? fields.producerWasmInputSha256 : undefined
}

/** A precompiled module may replace the byte path only when the sender's
 * committed digest equals the build-certified runtime input. A compiled module
 * cannot be re-hashed in the receiving realm, so an unproven digest fails
 * closed to the existing fetch/compile path instead of trusting the message. */
export function admissibleSharedKernelModule(
  value: unknown,
  expectedSha256 = certifiedKernelModuleSha256(),
): SharedKernelModule | undefined {
  if (!expectedSha256 || !value || typeof value !== 'object') return undefined
  const { module, wasmSha256, bundled } = value as { module?: unknown; wasmSha256?: unknown; bundled?: unknown }
  if (!(module instanceof WebAssembly.Module)) return undefined
  if (wasmSha256 !== expectedSha256) return undefined
  return Object.freeze({ module, wasmSha256, bundled: bundled === true })
}

/** Posts the handshake message only when this realm's committed digest is the
 * build-certified runtime input; dev/HMR hosts send nothing and every worker
 * keeps its own byte path. Clone failures are contained the same way. */
export function postKernelModuleShare(
  target: { postMessage(message: unknown): void },
  share: SharedKernelModule | undefined,
  expectedSha256 = certifiedKernelModuleSha256(),
): boolean {
  if (!share || !expectedSha256 || share.wasmSha256 !== expectedSha256) return false
  try {
    target.postMessage({ command: KERNEL_MODULE_SHARE_COMMAND, module: share.module, wasmSha256: share.wasmSha256, bundled: share.bundled })
    return true
  } catch { return false }
}