import { pinDocumentCapacity } from '../document-capacity'
import { initializeKernelModule, offerKernelModuleShare } from './module'
import { KERNEL_MODULE_SHARE_COMMAND } from './module-sharing'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import { prepareStretchOutline } from './prepare-stretch-outline'
import { renderCpuFrame } from './cpu-frame'
import type { PreparationMethod } from './preparation-channel'
import { preparationProtocol } from '../../../design-desktop/src/preparation-methods-v1'
import { loadKernelResources } from './kernel-resources'
import { KERNEL_ERROR_CODES } from './error-codes'
import { PreparationSnapshots } from './preparation-snapshot'
import { PreparationStates } from './preparation-state'

const allowed = new Set<PreparationMethod>(preparationProtocol.methods.flatMap(method => method.browser ? [method.name] : []))
let initialized: Promise<Uint8Array> | undefined
let sharedWasmModule: WebAssembly.Module | undefined
const engines = new Map<string, VectorEngine>()
function resources() {
  if (!initialized) {
    const attempt = loadKernelResources(() => initializeKernelModule(sharedWasmModule)).catch(error => {
      if (initialized === attempt) initialized = undefined
      throw error
    })
    initialized = attempt
  }
  return initialized
}
async function engine(lane: string) {
  if (lane !== 'canvas' && lane !== 'interaction') throw Error('Invalid CPU preparation lane')
  let result = engines.get(lane)
  if (result) return result
  const font = await resources()
  result = new VectorEngine()
  try { result.load_font(font); result.set_image_mips(snapshots.imageMips(lane)); engines.set(lane, result); return result }
  catch (error) { result.free(); throw error }
}
const snapshots = new PreparationSnapshots()
const states = new PreparationStates()
let attached = false
let pending = 0
self.onmessage = event => {
  // The host may hand this realm the committed kernel module before the port
  // bootstrap. An unproven module is ignored, preserving the fetch/compile path.
  if (event.data?.command === KERNEL_MODULE_SHARE_COMMAND) { offerKernelModuleShare(event.data); return }
  if (event.data?.command === 'prepare-stretch') {
    if (attached && !pending && engines.has('canvas')) prepareStretchOutline(event.data.geometry)
    return
  }
  if (attached || !(event.data.port instanceof MessagePort)) return
  if (event.data.memoryBytes !== undefined) pinDocumentCapacity(event.data.memoryBytes, 'trusted-worker-bootstrap')
  if (typeof WebAssembly !== 'undefined' && event.data.wasmModule instanceof WebAssembly.Module) sharedWasmModule = event.data.wasmModule
  attached = true
  const port = event.data.port as MessagePort
  let queue = Promise.resolve()
  port.onmessage = event => {
    if (event.data.cancel) return // Without shared memory, retain the physical fence until completion.
    const { id, lane, method, args, diagnostics, cancellation } = event.data as { id: number; lane: string; method: PreparationMethod; args: unknown[]; diagnostics?: unknown; cancellation?: SharedArrayBuffer }
    const receivedAt = performance.now()
    const progress = (boundaryCode: number) => { const elapsed = performance.now() - receivedAt; if (diagnostics) port.postMessage({ id, progress: { backendCode: 1, boundaryCode, ...(elapsed <= 120000 ? { boundaryDurationMs: elapsed } : {}) } }) }
    progress(1)
    pending++
    queue = queue.then(async () => {
      try {
        progress(7)
        if (!Number.isSafeInteger(id) || !allowed.has(method) || !Array.isArray(args)) throw Error('Invalid CPU preparation request')
        if (lane !== 'canvas' && lane !== 'interaction') throw Error('Invalid CPU preparation lane')
        if (method === 'preparation_capabilities_v1') {
          port.postMessage({ id, value: { protocol: 1, emptyDeltaDerivation: true, guardedPatchReceiptV1: true } }); return
        }
        if (method === 'reset_interaction_document') {
          if (lane !== 'interaction' || args.length) throw Error('Invalid interaction reset')
          states.revoke(lane); snapshots.invalidate(lane)
          const retired = engines.get(lane)
          engines.delete(lane)
          retired?.free()
          port.postMessage({ id, stateReceipt: null }); return
        }
        if (method === 'derive_document_v1') {
          const request = states.validateDerive(lane, args)
          if (snapshots.imageMips('canvas') !== snapshots.imageMips('interaction')) throw Error('RESOURCE_POLICY_MISMATCH')
          const candidate = engines.get('canvas')?.fork_static_render_engine()
          if (!candidate) throw Error(KERNEL_ERROR_CODES.DERIVE_UNSUPPORTED_STATE)
          let settings: string
          try { settings = candidate.color_settings() } catch (error) { candidate.free(); throw error }
          // No await between validation, fork and atomic publication.
          const previous = engines.get(lane)
          engines.set(lane, candidate); snapshots.invalidate(lane)
          const stateReceipt = states.mint('interaction', request.baseReceipt)
          candidate.bind_frame_scene_scope(JSON.stringify(stateReceipt))
          previous?.free()
          port.postMessage({ id, settings, stateReceipt, documentFork: true }); return
        }
        if (method === 'apply_document_patch_with_damage') states.validatePatch(lane, args)
        const mutation = ['initialize', 'load_document', 'apply_document_patch_with_damage', 'apply_interaction_transforms'].includes(method)
        const previousReceipt = mutation ? states.revoke(lane) : null
        if (method === 'apply_interaction_transforms' && lane !== 'interaction') throw Error('Transform-only updates require the interaction lane')
        if (method === 'warm_resources') {
          progress(2); await resources(); progress(3)
          port.postMessage({ id })
          return
        }
        // A matching canvas snapshot already owns the default font. Do not
        // allocate/hash it in a throwaway interaction engine before cloning.
        if (method === 'initialize' && lane === 'interaction' && !engines.has(lane)) {
          progress(2); await resources(); snapshots.initialize(lane, args[0] === true); progress(3)
          port.postMessage({ id, settings: 'null', stateReceipt: null }); return
        }
        let kernel = engines.get(lane), value: unknown, documentFork = false
        if (method === 'load_document' && args.length <= 1 && import.meta.env.VITE_DESIGN_DOCUMENT_FORK !== '0' && snapshots.canFork(lane, args[0] as string)) {
          const fork = engines.get('canvas')?.fork_static_render_engine()
          if (fork) { const previous = kernel; kernel = fork; engines.set(lane, fork); previous?.free(); documentFork = true }
        }
        kernel ??= await engine(lane)
        if (method === 'load_document') snapshots.invalidate(lane)
        const commitSnapshot = method === 'apply_document_patch_with_damage' ? snapshots.beginPatch(lane, args[0] as string) : undefined
        if (method === 'apply_interaction_transforms') snapshots.invalidate(lane)
        progress(2)
        if (method === 'initialize') { kernel.set_image_mips(args[0] === true); snapshots.initialize(lane, args[0] === true) }
        else if (method === 'load_document' && documentFork) value = undefined
        else if (method === 'load_document') {
          value = kernel.load_document(args[0] as string)
          const install = (kernel as VectorEngine & { load_local_fonts?(resources: string): number }).load_local_fonts
          if (typeof install === 'function') {
            const payload = typeof args[1] === 'string' && args[1].length <= 48 * 1024 * 1024 ? args[1] : '[]'
            try { install.call(kernel, payload) } catch { try { install.call(kernel, '[]') } catch { /* ignore */ } }
          }
        }
        else if (method === 'render_cpu_frame' && typeof SharedArrayBuffer !== 'undefined' && cancellation instanceof SharedArrayBuffer && cancellation.byteLength === 4) {
          const flag = new Int32Array(cancellation)
          value = (kernel as VectorEngine & { render_rgba_cancellable(options: string, probe: () => boolean): Uint8Array })
            .render_rgba_cancellable(args[0] as string, () => Atomics.load(flag, 0) !== 0)
        }
        else if (method === 'render_cpu_frame') value = renderCpuFrame(kernel, args[0] as string, args[1] as Parameters<typeof renderCpuFrame>[2])
        else if (method === 'compile_gpu_packet' && typeof SharedArrayBuffer !== 'undefined' && cancellation instanceof SharedArrayBuffer && cancellation.byteLength === 4) {
          const flag = new Int32Array(cancellation)
          value = kernel.compile_gpu_packet_cancellable(args[0] as string, () => Atomics.load(flag, 0) !== 0)
        }
        else if(method==='load_source_snapshot'||method==='source_hit'||method==='host_fonts_v1'||method==='host_platform_fonts_v1')throw Error('NATIVE_SOURCE_UNSUPPORTED')
        else value = (kernel[method] as (...args: any[]) => unknown).apply(kernel, method === 'apply_document_patch_with_damage' ? args.slice(0, 1) : args)
        progress(3)
        commitSnapshot?.()
        if (method === 'load_document') snapshots.loaded(lane, args[0] as string)
        const settings = method === 'initialize' || method === 'load_document' || method === 'apply_document_patch_with_damage'
          ? kernel.color_settings() : undefined
        const encodedSrgb = method === 'initialize' || method === 'load_document' || method === 'apply_document_patch_with_damage'
          ? kernel.encoded_srgb_declaration() : undefined
        const transfer = value instanceof Uint8Array || value instanceof Float32Array ? [value.buffer] : []
        const compileStats=import.meta.env.DEV&&method==='compile_gpu_packet'
          ?JSON.parse(kernel.gpu_compile_cache_stats()):undefined
        const stateReceipt = mutation ? (method === 'load_document' || previousReceipt
          ? states.mint(lane, previousReceipt, method === 'load_document') : null) : undefined
        if(stateReceipt)kernel.bind_frame_scene_scope(JSON.stringify(stateReceipt))
        port.postMessage({ id, value, settings, encodedSrgb, documentFork, compileStats, ...(mutation ? { stateReceipt } : {}) }, transfer)
      } catch (error) { port.postMessage({ id, error: error instanceof Error ? error.message : String(error) }) }
      finally { pending-- }
    })
  }
  port.start()
}
