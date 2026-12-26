import { documentCapacity } from './document-capacity'
import { kernelModuleShareDescriptor } from './kernel/module'
import { admissibleSharedKernelModule } from './kernel/module-sharing'

/** Only the single-use import worker can own this helper. No parser settings
 * or worker limits enter via the archive. The string is immutable. */
export function checkFigWire(json: string) {
  if (typeof document !== 'undefined' || typeof Worker !== 'function' ||
      typeof navigator === 'undefined' || !(navigator.hardwareConcurrency >= 4)) return
  const capacity = documentCapacity()
  // Smaller sources spend more time booting the second module than
  // parsing. Keep these in the already warmed import worker.
  if (json.length < 24 * 1024 * 1024 || json.length > Math.min(48 * 1024 * 1024, capacity.memoryBytes / 32)) return
  const share = admissibleSharedKernelModule(kernelModuleShareDescriptor())
  if (!share) return
  let worker: Worker
  try { worker = new Worker(new URL('./fig-admission-worker.ts', import.meta.url), { type: 'module' }) }
  catch { return }
  return validationTicket(worker, { json, memoryBytes: capacity.memoryBytes, share })
}

/** Failure or timeout always owes the ordinary local kernel validation. */
export function validationTicket(worker: Worker, payload: unknown) {
  let finish: (admitted: boolean) => void = () => {}
  const ready = new Promise<boolean>(resolve => { finish = resolve })
  let closed = false
  const complete = (valid = false) => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    worker.terminate()
    finish(valid)
  }
  const timer = setTimeout(complete, 15000)
  worker.onmessage = event => complete(event.data === true)
  worker.onerror = worker.onmessageerror = () => complete()
  try { worker.postMessage(payload) } catch { complete() }
  return { ready, close: () => complete() }
}
