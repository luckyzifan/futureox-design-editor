import { documentCapacity, pinDocumentCapacity } from '../document-capacity'
import initKernel, { viewport_rectangle_programs, validate_document_json, configure_document_capacity, VectorEngine } from '../generated/design-kernel/design_kernel'
import { InitializationGate, compileKernelAssetStreaming, readKernelAsset } from './initialization'
import { admissibleSharedKernelModule, type SharedKernelModule } from './module-sharing'

let ready = false
let resourceIdentity: Readonly<{ wasmSha256: string; bundled: boolean }> | undefined
// The generated initializer owns an irreversible singleton. A timed-out or
// failed installation may still publish it later, so a retry's input bytes
// cannot certify that singleton. Preserve ordinary initialization behavior,
// but permanently disable off-thread proof in this ambiguous realm.
let installationIdentityUncertain = false
// Retain the exact compiled module so this realm can hand it to workers. One
// reference per realm; no bytes, engines or per-request state are retained.
let installedModule: WebAssembly.Module | undefined
// An offered module is a performance hint only: it is used when its identity is
// build-certified, and every other case (including a late offer) keeps the
// existing fetch/compile path authoritative.
let offeredModule: SharedKernelModule | undefined
/** Identity of the successfully committed runtime bytes, not a build label. */
export function kernelModuleResourceIdentity() { return ready && !installationIdentityUncertain ? resourceIdentity : undefined }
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
export function compiledKernelModule(): WebAssembly.Module | undefined { return ready ? installedModule : undefined }
export const isCompiledWasmModule = (value: unknown): boolean => {
  if (typeof WebAssembly === 'undefined' || !value || typeof value !== 'object') return false
  if (typeof WebAssembly.Module === 'function' && value instanceof WebAssembly.Module) return true
  if (typeof WebAssembly.Module?.exports === 'function') {
    try { return Array.isArray(WebAssembly.Module.exports(value as WebAssembly.Module)) } catch { return false }
  }
  return false
}
/** The committed module plus its identity for worker adoption. Absent until this
 * realm owns certified bytes, and absent again when installation is uncertain. */
export function kernelModuleShareDescriptor(): SharedKernelModule | undefined {
  const identity = kernelModuleResourceIdentity()
  if (!identity || !installedModule) return undefined
  return Object.freeze({ module: installedModule, wasmSha256: identity.wasmSha256, bundled: identity.bundled })
}
/** Host handshake entry for worker realms. Only an adoption whose digest is
 * certifiable against the build identity is retained; anything else is ignored
 * so the caller's ordinary initialization still fetches and compiles bytes. */
export function offerKernelModuleShare(value: unknown): boolean {
  if (ready) return false
  const share = admissibleSharedKernelModule(value)
  if (!share) return false
  offeredModule = share
  return true
}
const initialization = new InitializationGate()
const MAX_WASM_BYTES = 64 * 1024 * 1024

/** Module readiness is independent of fonts, VectorEngine and rendering.
 * `adoption` is an untrusted handshake payload: when it cannot be certified as
 * the build's exact WASM input it is ignored and the byte path runs unchanged. */
export function initializeKernelModule(wasm?: Uint8Array | WebAssembly.Module, memoryBytes?: number, adoption?: unknown): Promise<void> {
  if (memoryBytes !== undefined) pinDocumentCapacity(memoryBytes)
  const capacity = documentCapacity()
  // Explicit caller bytes outrank any offered module. A handshake payload must
  // be re-certified here; a rejected offer never blocks the byte path.
  const offered = wasm !== undefined ? undefined
    : adoption !== undefined ? admissibleSharedKernelModule(adoption) : offeredModule
  return initialization.run(async (lease) => {
    // Chromium disallows synchronous WebAssembly.Instance on the main thread
    // for modules above 8 MiB, so instantiation must stay asynchronous; the
    // generated initializer may publish after our lease expires. Unlike a
    // compile/hash timeout, that makes every later input-based proof uncertain.
    const install = async (module: WebAssembly.Module, wasmSha256: string | undefined, bundled: boolean) => {
      const invalidateInstallation = () => { installationIdentityUncertain = true }
      lease.signal.addEventListener('abort', invalidateInstallation, { once: true })
      let committed = false
      try {
        await initKernel({ module_or_path: module })
        lease.assertCurrent()
        configure_document_capacity(capacity.memoryBytes)
        lease.commit(() => {
          resourceIdentity = !installationIdentityUncertain && wasmSha256
            ? Object.freeze({ wasmSha256, bundled }) : undefined
          installedModule = module
          // Any successful commit owns the exact module this realm will
          // instantiate; a stale or unused offer must not be retained.
          offeredModule = undefined
          ready = true
        })
        committed = true
      } finally {
        // Successful InitializationGate completion also aborts its signal. Remove
        // the observer before that cleanup, without treating success as uncertain.
        lease.signal.removeEventListener('abort', invalidateInstallation)
        if (!committed) invalidateInstallation()
      }
    }
    if (isCompiledWasmModule(wasm)) {
      await install(wasm as WebAssembly.Module, undefined, false)
      return
    }
    const raw = wasm as Uint8Array | undefined
    if (raw && raw.byteLength > MAX_WASM_BYTES) throw new Error('内核资源超过大小限制')
    if (offered) {
      try {
        // A certified module is instantiated directly: no second fetch, compile
        // or hash. Its digest was proven against the build identity above.
        await install(offered.module, offered.wasmSha256, offered.bundled)
        return
      } catch (error) {
        // A certified module that cannot install is a kernel failure, not a
        // sharing failure. Drop the offer so an explicit retry uses the bytes.
        if (offeredModule === offered) offeredModule = undefined
        throw error
      }
    }
    // Compile and hash the same fetched body. The streaming loader also owns
    // buffered fallback once it has opened a response.
    const streamed = raw ? undefined
      : await compileKernelAssetStreaming('/kernel/design_kernel_bg.wasm', MAX_WASM_BYTES, lease.signal, kernelResourceSha256)
    lease.assertCurrent()
    if (streamed) {
      await install(streamed.module, streamed.wasmSha256, true)
      return
    }
    const bytes = raw ? new Uint8Array(raw) : await readKernelAsset('/kernel/design_kernel_bg.wasm', MAX_WASM_BYTES, lease.signal)
    lease.assertCurrent()
    // A fresh typed array owns an ArrayBuffer even when the caller supplied a
    // SharedArrayBuffer-backed view; compilation never reads caller-owned bytes.
    const [module, wasmSha256] = await Promise.all([
      WebAssembly.compile(bytes.buffer as ArrayBuffer), kernelResourceSha256(bytes),
    ])
    lease.assertCurrent()
    await install(module, wasmSha256, wasm === undefined)
  })
}

export function validateKernelDocument(json: string): void {
  if (!ready) throw new Error('文档校验内核尚未就绪；请等待初始化后重试')
  validate_document_json(json)
}

/** One software-region PNG render through an owned engine realm. Shared by the
 * Home preview worker and its synchronous fallback without duplicating the
 * kernel binding import in either caller. */
export function renderRegionPngSync(documentJson: string, requestJson: string): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(documentJson)
    const rendered = engine.render_region_png(requestJson)
    return rendered instanceof Uint8Array ? rendered : new Uint8Array(rendered)
  } finally {
    engine.free()
  }
}
export function compileViewportRectangles(world: Float64Array, view: Float64Array, extent: Int32Array) {
  if (!ready) return
  const values = viewport_rectangle_programs(world, view, extent)
  if (values && values.buffer instanceof ArrayBuffer)
    return new Float32Array(values.buffer, values.byteOffset, values.length)
}
