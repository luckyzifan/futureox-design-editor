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
      if (!this.closed) this.onWorkerFailure?.({ reason: 'error', code: error?.code })
      this.failAndTerminate(error)
    })
    this.worker.on('messageerror', () => {
      if (!this.closed) this.onWorkerFailure?.({ reason: 'messageerror' })
      this.failAndTerminate(new Error('SQLite worker message deserialization failed'))
    })
    this.worker.on('exit', (code) => {
      if (!this.closed && code !== 0) this.onWorkerFailure?.({ reason: 'abnormal-exit', exitCode: code })
      this.fail(new Error(`SQLite worker exited (${code})`))
    })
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
    // Pooled or sliced views must never expose or detach a sibling's storage.
    const parts = (Array.isArray(frame) ? frame : [frame]).map(part => {
      if (part instanceof Uint8Array && part.buffer instanceof ArrayBuffer &&
          part.byteOffset === 0 && part.byteLength === part.buffer.byteLength) return part
      return new Uint8Array(part)
    })
    return this.call('decode-response', { parts }, parts.map(part => part.buffer))
  }

  close() {
    this.fail(new Error('SQLite worker closed'))
    return this.worker.terminate()
  }
}

// The thread starts on the first large SQLite payload, not at process import.
export function createWorkspaceSqliteCodec({ timeoutMs = 60_000, workerUrl, onWorkerFailure } = {}) {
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
