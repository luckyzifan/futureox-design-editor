import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { documentChildEnvironment } from './document-capacity.mjs'

// Below this, JSON work is cheaper than a thread hop and stays on the caller.
export const SQLITE_OFFTHREAD_BYTES = 32 * 1024

class WorkspaceSqliteWorker {
  constructor({ workerUrl = new URL('./workspace-sqlite-worker.mjs', import.meta.url), timeoutMs = 60_000, onClose } = {}) {
    this.worker = new Worker(workerUrl, { env: documentChildEnvironment(process.env) })
    this.timeoutMs = timeoutMs
    this.onClose = onClose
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
    this.worker.on('error', (error) => this.failAndTerminate(error))
    this.worker.on('messageerror', () => this.failAndTerminate(new Error('SQLite worker message deserialization failed')))
    this.worker.on('exit', (code) => {
      this.fail(new Error(code === 0 ? 'SQLite worker exited' : `SQLite worker exited with code ${code}`))
    })
  }

  fail(error) {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
    try { this.onClose?.(this) } catch {}
  }

  failAndTerminate(error) {
    this.fail(error)
    return this.worker.terminate().catch(() => 0)
  }

  call(op, fields, transfer) {
    if (this.closed) return Promise.reject(new Error('SQLite worker closed'))
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const timeoutError = Object.assign(new Error('SQLite payload worker timed out'), { code: 'BACKEND_TIMEOUT' })
        void this.failAndTerminate(timeoutError)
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
      if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
        return this.call('encode-request', { requestId, method, params }, [bytes.buffer])
      }
      const copy = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice()
      return this.call('encode-request', { requestId, method, params: { ...params, documentDeflate: copy } }, [copy.buffer])
    }
    return this.call('encode-request', { requestId, method, params })
  }

  decodeResponse(frame) {
    if (frame instanceof Uint8Array && frame.byteLength > 0 && frame.buffer instanceof ArrayBuffer &&
        frame.byteOffset === 0 && frame.byteLength === frame.buffer.byteLength) {
      return this.call('decode-response', { frame }, [frame.buffer])
    }
    const copy = Buffer.from(frame)
    return this.call('decode-response', { frame: copy }, [copy.buffer])
  }

  close() {
    this.fail(new Error('SQLite worker closed'))
    return this.worker.terminate().catch(() => 0)
  }
}

// The thread starts on the first large SQLite payload, not at process import.
// If the worker crashes, exits, or times out, it is terminated and evicted so
// the next request spins up a clean worker instead of failing permanently.
export function createWorkspaceSqliteCodec(options = {}) {
  let worker
  const current = () => {
    if (!worker || worker.closed) {
      worker = new WorkspaceSqliteWorker({
        ...options,
        onClose: (instance) => {
          if (worker === instance) worker = undefined
        },
      })
    }
    return worker
  }
  return {
    encodeRequest: (requestId, method, params) => current().encodeRequest(requestId, method, params),
    decodeResponse: (frame) => current().decodeResponse(frame),
    isRunning: () => Boolean(worker && !worker.closed),
    close: () => {
      const running = worker
      worker = undefined
      return running ? running.close() : Promise.resolve()
    },
  }
}
