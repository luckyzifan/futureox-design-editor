import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { documentChildEnvironment } from './document-capacity.mjs'

// Below this, JSON work is cheaper than a thread hop and stays on the caller.
export const SQLITE_OFFTHREAD_BYTES = 32 * 1024

class WorkspaceSqliteWorker {
  constructor({ timeoutMs = 60_000, workerUrl = new URL('./workspace-sqlite-worker.mjs', import.meta.url), onWorkerFailure } = {}) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TypeError('Invalid SQLite worker timeout')
    this.timeoutMs = Math.min(timeoutMs, 2_147_483_647)
    this.onWorkerFailure = typeof onWorkerFailure === 'function' ? onWorkerFailure : undefined
    this.worker = new Worker(workerUrl, { env: documentChildEnvironment(process.env) })
    this.pending = new Map()
    this.closed = false
    this.worker.on('message', (message) => {
      const pending = this.pending.get(message?.id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(message.error))
      else if (pending.op === 'encode-request') {
        // Worker structured clone turns a transferred Buffer into Uint8Array.
        // Restore its zero-copy Node view before the sidecar's frame admission.
        if (!(message.frame instanceof Uint8Array)) pending.reject(new Error('Invalid SQLite request frame'))
        else {
          message.frame = Buffer.from(message.frame.buffer, message.frame.byteOffset, message.frame.byteLength)
          pending.resolve(message)
        }
      } else pending.resolve(message)
    })
    this.worker.on('error', (error) => {
      const wasOpen = !this.closed
      this.failAndTerminate(error)
      if (wasOpen) this.notifyFailure({ reason: 'error', code: error?.code })
    })
    this.worker.on('messageerror', () => {
      const wasOpen = !this.closed
      this.failAndTerminate(new Error('SQLite worker message deserialization failed'))
      if (wasOpen) this.notifyFailure({ reason: 'messageerror' })
    })
    this.worker.on('exit', (code) => {
      const wasOpen = !this.closed
      this.fail(new Error(`SQLite worker exited (${code})`))
      if (wasOpen && code !== 0) this.notifyFailure({ reason: 'abnormal-exit', exitCode: code })
    })
  }

  notifyFailure(event) {
    try { this.onWorkerFailure?.(event) }
    catch { /* a diagnostic sink must not prevent failing pending requests or crash the host */ }
  }

  failAndTerminate(error) {
    this.fail(error)
    return this.worker.terminate().catch(() => 0)
  }

  fail(error) {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  call(op, fields, transfer) {
    if (this.closed) return Promise.reject(new Error('SQLite worker closed'))
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = Object.assign(new Error('SQLite payload worker timed out'), { code: 'BACKEND_TIMEOUT' })
        // Terminate a wedged worker so the host spawns a fresh thread on the next request.
        this.fail(error)
        void this.worker.terminate().catch(() => {})
        try { this.onWorkerFailure?.({ reason: 'timeout', code: error.code }) }
        catch { /* a diagnostic sink must not turn a timeout into a host crash */ }
      }, this.timeoutMs)
      this.pending.set(id, { resolve, reject, timer, op })
      try { this.worker.postMessage({ id, op, ...fields }, transfer) }
      catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  encodeRequest(requestId, method, params) {
    const bytes = params && !Object.hasOwn(params, 'documentJson') ? params.documentDeflate : undefined
    if (bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.buffer instanceof ArrayBuffer) {
      // A retry may need the original compressed payload even after the
      // worker fails. Transfer only private, exactly sized storage.
      const copy = new Uint8Array(bytes)
      return this.call('encode-request', { requestId, method, params: { ...params, documentDeflate: copy } }, [copy.buffer])
    }
    return this.call('encode-request', { requestId, method, params })
  }

  decodeResponse(frame) {
    // Copy into private, exact-sized buffers so caller storage is never
    // detached (preserving retryability) and duplicate buffer references
    // never throw DataCloneError on transfer.
    const parts = (Array.isArray(frame) ? frame : [frame]).map(part =>
      part instanceof ArrayBuffer ? new Uint8Array(part.slice(0)) : new Uint8Array(part))
    const transfers = Array.from(new Set(parts.map(part => part.buffer)))
    return this.call('decode-response', { parts }, transfers)
  }

  close() {
    this.fail(new Error('SQLite worker closed'))
    return this.worker.terminate()
  }
}

// The thread starts on the first large SQLite payload, not at process import.
export function createWorkspaceSqliteCodec({ timeoutMs = 60_000, workerUrl, onWorkerFailure } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError('Invalid SQLite worker timeout')
  }
  let worker
  let explicitlyClosed = false
  const current = () => {
    if (explicitlyClosed) throw new Error('SQLite worker closed')
    if (!worker || worker.closed) worker = new WorkspaceSqliteWorker({ timeoutMs, ...(workerUrl ? { workerUrl } : {}), ...(onWorkerFailure ? { onWorkerFailure } : {}) })
    return worker
  }
  return {
    encodeRequest: (requestId, method, params) => {
      try { return current().encodeRequest(requestId, method, params) }
      catch (error) { return Promise.reject(error) }
    },
    decodeResponse: (frame) => {
      try { return current().decodeResponse(frame) }
      catch (error) { return Promise.reject(error) }
    },
    close: () => {
      explicitlyClosed = true
      const running = worker
      worker = undefined
      return running ? running.close() : Promise.resolve()
    },
  }
}
