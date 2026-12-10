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
  const data = e.data
  const isObject = !!data && typeof data === 'object'
  const id = isObject && 'id' in data && typeof data.id === 'number' ? data.id : undefined
  try {
    const wrapped = isObject && ('wasmModule' in data || id !== undefined) && 'payload' in data
    const payload = wrapped ? data.payload : data
    await ensureReady(wrapped ? data.wasmModule : undefined)
    const results = JSON.parse(geometry_json(JSON.stringify(payload)))
    self.postMessage(id !== undefined ? { id, results } : { results })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    self.postMessage(id !== undefined ? { id, error: message } : { error: message })
  }
}
