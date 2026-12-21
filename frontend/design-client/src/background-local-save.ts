import { documentCapacity } from './document-capacity'
import { LocalConflictError, localSave, type LocalRecord } from './local-store'
import type { DesignDocument } from './model'
import { kernelModuleShareDescriptor } from './kernel/module'
import { postKernelModuleShare } from './kernel/module-sharing'

export type LocalSaveRequest = { document: DesignDocument; revision: number; memoryBytes: number }
export type LocalSaveReply = Omit<LocalRecord, 'document'> & { documentId: string }
  | { error: string; conflict: boolean }

type SaveWaiter = { resolve: (record: LocalRecord) => void; reject: (error: unknown) => void }
type PendingSave = { document: DesignDocument; revision: number; waiters: SaveWaiter[] }

/** Browser storage has its own worker so encoding and IndexedDB commit do not
 * take a turn on the canvas thread. Requests are queued; duplicate concurrent
 * requests for the same snapshot coalesce onto one write instead of rejecting. */
export class BackgroundLocalSave {
  private worker?: Worker
  private failPending?: (error: Error) => void
  private active?: PendingSave
  private queue: PendingSave[] = []

  save = (document: DesignDocument, revision = 0): Promise<LocalRecord> => {
    if (typeof Worker === 'undefined') return localSave(document, revision)
    return new Promise((resolve, reject) => {
      const waiter: SaveWaiter = { resolve, reject }
      if (this.active?.document.id === document.id && this.active.revision === revision) {
        this.active.waiters.push(waiter)
        return
      }
      const queued = this.queue.find(item => item.document.id === document.id && item.revision === revision)
      if (queued) {
        queued.waiters.push(waiter)
        return
      }
      this.queue.push({ document, revision, waiters: [waiter] })
      this.pump()
    })
  }

  private pump() {
    if (this.active) return
    const pending = this.queue.shift()
    if (!pending) return
    let worker: Worker
    try {
      worker = this.worker ??= new Worker(new URL('./local-save-worker.ts', import.meta.url), { type: 'module' })
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      this.rejectQueued(failure)
      pending.waiters.forEach(waiter => waiter.reject(failure))
      return
    }
    this.active = pending
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      if (this.active === pending) this.active = undefined
      if (this.failPending === fail) this.failPending = undefined
    }
    const rejectPending = (error: Error) => pending.waiters.forEach(waiter => waiter.reject(error))
    const fail = (error: Error, terminate: boolean) => {
      finish()
      if (terminate) {
        worker.terminate()
        if (this.worker === worker) this.worker = undefined
        this.rejectQueued(error)
      }
      rejectPending(error)
      if (!terminate) this.pump()
    }
    this.failPending = error => fail(error, true)
    worker.onerror = event => { event.preventDefault(); fail(new Error('本地保存线程失败'), true) }
    worker.onmessageerror = () => fail(new Error('无法读取本地保存回执'), true)
    worker.onmessage = ({ data }: MessageEvent<LocalSaveReply>) => {
      if (data && 'error' in data) {
        fail(data.conflict ? new LocalConflictError() : new Error(data.error), false)
        return
      }
      if (!data || data.documentId !== pending.document.id || data.revision !== pending.revision + 1 || !Number.isFinite(data.updatedAt)) {
        fail(new Error('本地保存回执无效'), true)
        return
      }
      finish()
      const record = { document: pending.document, revision: data.revision, updatedAt: data.updatedAt }
      pending.waiters.forEach(waiter => waiter.resolve(record))
      this.pump()
    }
    try {
      // The storage realm may adopt the committed module; an unproven module
      // leaves its existing byte path as the only kernel source.
      postKernelModuleShare(worker, kernelModuleShareDescriptor())
      worker.postMessage({ document: pending.document, revision: pending.revision,
        memoryBytes: documentCapacity().memoryBytes } satisfies LocalSaveRequest)
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)), true)
    }
  }

  private rejectQueued(error: Error) {
    for (const pending of this.queue.splice(0)) pending.waiters.forEach(waiter => waiter.reject(error))
  }

  dispose() {
    const cancelled = new Error('本地保存已取消')
    if (this.failPending) this.failPending(cancelled)
    else { this.worker?.terminate(); this.worker = undefined; this.rejectQueued(cancelled) }
  }
}
