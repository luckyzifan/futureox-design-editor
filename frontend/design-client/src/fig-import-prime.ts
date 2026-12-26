import { documentCapacity } from './document-capacity'
import { kernelModuleShareDescriptor } from './kernel/module'
import { admissibleSharedKernelModule, postKernelModuleShare } from './kernel/module-sharing'

type Slot = { file: File; stop: () => void; take: () => Worker }
const warming = new WeakMap<AbortSignal, Slot>()

/** A cold file gesture can start the import worker's bundled font and WASM
 * installation while the UI installs its own. No file, result, document
 * version or authority crosses this boundary. The real import still checks
 * the completed runtime, ownership and source before reading the file. */
export function primeFigImporter(file: File, owner: AbortSignal) {
  if (owner.aborted || typeof Worker !== 'function' || typeof navigator === 'undefined' ||
      !(navigator.hardwareConcurrency >= 4) || documentCapacity().memoryBytes < 512 * 1024 * 1024) return
  const share = admissibleSharedKernelModule(kernelModuleShareDescriptor())
  if (!share) return
  warming.get(owner)?.stop()
  let worker: Worker
  try { worker = new Worker(new URL('./import-worker.ts', import.meta.url), { type: 'module' }) }
  catch { return }
  const take = () => {
    warming.delete(owner)
    clearTimeout(timer)
    owner.removeEventListener('abort', stop)
    worker.onerror = worker.onmessageerror = null
    return worker
  }
  const stop = () => {
    if (warming.get(owner)?.take === take) take().terminate()
  }
  const timer = setTimeout(stop, 15000)
  warming.set(owner, { file, stop, take })
  owner.addEventListener('abort', stop, { once: true })
  worker.onerror = worker.onmessageerror = stop
  try {
    if (!postKernelModuleShare(worker, share)) stop()
    else worker.postMessage({ command: 'warm-fig-runtime', memoryBytes: documentCapacity().memoryBytes })
  } catch { stop() }
  return stop
}

export function consumeFigImporter(owner: AbortSignal | undefined, payload: unknown) {
  if (!owner) return
  const entry = warming.get(owner)
  if (!entry) return
  if (!owner.aborted && payload && typeof payload === 'object' &&
      'format' in payload && payload.format === 'fig' && 'prepareRuntime' in payload && payload.prepareRuntime &&
      'file' in payload && payload.file === entry.file) return entry.take()
  entry.stop()
}
