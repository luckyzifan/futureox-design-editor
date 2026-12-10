import { webPath } from '../web-path'
// Editing and rendering share the same Rust geometry implementation.
import initialize, { geometry_json } from '../generated/design-kernel/design_kernel'

let moduleReady: Promise<unknown> | undefined
function ensureReady(wasmModule?: WebAssembly.Module) {
  moduleReady ??= initialize({
    module_or_path: typeof WebAssembly !== 'undefined' && typeof WebAssembly.Module === 'function' && wasmModule instanceof WebAssembly.Module
      ? wasmModule
      : webPath('/kernel/design_kernel_bg.wasm'),
  })
  return moduleReady
}

self.onmessage = async (e) => {
  try {
    const wrapped = e.data && typeof e.data === 'object' && 'wasmModule' in e.data && 'payload' in e.data
    const payload = wrapped ? e.data.payload : e.data
    await ensureReady(wrapped ? e.data.wasmModule : undefined)
    const results = JSON.parse(geometry_json(JSON.stringify(payload)))
    self.postMessage({ results })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
