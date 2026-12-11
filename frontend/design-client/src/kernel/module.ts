import { documentCapacity, pinDocumentCapacity } from '../document-capacity'
import initKernel, { validate_document_json, configure_document_capacity } from '../generated/design-kernel/design_kernel'
import { InitializationGate, compileKernelAssetStreaming, readKernelAsset } from './initialization'

let ready = false
let compiledModule: WebAssembly.Module | undefined
let resourceIdentity: Readonly<{ wasmSha256: string; bundled: boolean }> | undefined
// The generated initializer owns an irreversible singleton. A timed-out or
// failed installation may still publish it later, so a retry's input bytes
// cannot certify that singleton. Preserve ordinary initialization behavior,
// but permanently disable off-thread proof in this ambiguous realm.
let installationIdentityUncertain = false
/** Identity of the successfully committed runtime bytes, not a build label. */
export function kernelModuleResourceIdentity() { return ready && !installationIdentityUncertain ? resourceIdentity : undefined }
/** Compiled WebAssembly.Module cached after initialization so sibling Workers can
 * instantiate the kernel via structured clone without re-fetching or re-compiling. */
export function compiledKernelModule(): WebAssembly.Module | undefined { return ready ? compiledModule : undefined }
/** Initialization-only fingerprint. Hash the already-owned bytes, without a
 * second explicit asset copy. Unavailable WebCrypto leaves identity unknown;
 * ordinary initialization remains usable, but off-thread adoption is disabled. */
export async function kernelResourceSha256(bytes: Uint8Array): Promise<string | undefined> {
  try {
    const hash = await globalThis.crypto?.subtle?.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
    return hash ? Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('') : undefined
  } catch { return undefined }
}
export function kernelModuleReady() { return ready }
const initialization = new InitializationGate()
const MAX_WASM_BYTES = 64 * 1024 * 1024

export const isCompiledWasmModule = (value: unknown): boolean =>
  typeof WebAssembly !== 'undefined' && typeof WebAssembly.Module === 'function' && value instanceof WebAssembly.Module

/** Module readiness is independent of fonts, VectorEngine and rendering. */
export function initializeKernelModule(wasm?: Uint8Array | WebAssembly.Module, memoryBytes?: number): Promise<void> {
  if (memoryBytes !== undefined) pinDocumentCapacity(memoryBytes)
  const capacity = documentCapacity()
  return initialization.run(async (lease) => {
    let module: WebAssembly.Module
    let wasmSha256: string | undefined
    const bundled = wasm === undefined
    if (isCompiledWasmModule(wasm)) {
      module = wasm as WebAssembly.Module
    } else {
      const raw = wasm as Uint8Array | undefined
      if (raw && raw.byteLength > MAX_WASM_BYTES) throw new Error('内核资源超过大小限制')
      // Bundled fetch: compile while bytes arrive (compileStreaming over a
      // tee'd response), hashing the identity branch of the same bytes. Realms
      // without streaming — or a failed streaming attempt — fall back to the
      // buffered compile+hash path with exact SHA-256 identity verification.
      const streamed = raw ? undefined
        : await compileKernelAssetStreaming('/kernel/design_kernel_bg.wasm', MAX_WASM_BYTES, lease.signal, kernelResourceSha256)
      lease.assertCurrent()
      if (streamed) {
        module = streamed.module
        wasmSha256 = streamed.wasmSha256
      } else {
        const bytes = raw ? new Uint8Array(raw) : await readKernelAsset('/kernel/design_kernel_bg.wasm', MAX_WASM_BYTES, lease.signal)
        lease.assertCurrent()
        // A fresh typed array owns an ArrayBuffer even when the caller supplied a
        // SharedArrayBuffer-backed view; compilation never reads caller-owned bytes.
        ;[module, wasmSha256] = await Promise.all([
          WebAssembly.compile(bytes.buffer as ArrayBuffer), kernelResourceSha256(bytes),
        ])
      }
    }
    lease.assertCurrent()
    // Chromium disallows synchronous WebAssembly.Instance on the main thread
    // for modules above 8 MiB, so instantiation must stay asynchronous; the
    // generated initializer may publish after our lease expires. Unlike a
    // compile/hash timeout, that makes every later input-based proof uncertain.
    const invalidateInstallation = () => { installationIdentityUncertain = true }
    lease.signal.addEventListener('abort', invalidateInstallation, { once: true })
    let committed = false
    try {
      await initKernel({ module_or_path: module })
      lease.assertCurrent()
      configure_document_capacity(capacity.memoryBytes)
      lease.commit(() => {
        compiledModule = module
        resourceIdentity = !installationIdentityUncertain && wasmSha256
          ? Object.freeze({ wasmSha256, bundled }) : undefined
        ready = true
      })
      committed = true
    } finally {
      // Successful InitializationGate completion also aborts its signal. Remove
      // the observer before that cleanup, without treating success as uncertain.
      lease.signal.removeEventListener('abort', invalidateInstallation)
      if (!committed) invalidateInstallation()
    }
  })
}

export function validateKernelDocument(json: string): void {
  if (!ready) throw new Error('文档校验内核尚未就绪；请等待初始化后重试')
  validate_document_json(json)
}
