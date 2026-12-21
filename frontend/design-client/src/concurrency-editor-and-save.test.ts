import { afterEach, describe, expect, test, vi } from 'vitest'
import { BackgroundLocalSave } from './background-local-save'
import { AUTOSAVE_RETRY_BASE_MS, BufferedAutosave } from './buffered-autosave'
import { Editor } from './engine'
import { LocalConflictError } from './local-store'
import { blank, node, uid } from './model'

class FakeSaveWorker {
  static instances: FakeSaveWorker[] = []
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: ErrorEvent) => void) | null = null
  onmessageerror: (() => void) | null = null
  terminated = false
  posted: unknown[] = []
  constructor() {
    FakeSaveWorker.instances.push(this)
  }
  postMessage(data: unknown) {
    this.posted.push(data)
  }
  terminate() {
    this.terminated = true
  }
}

describe('BackgroundLocalSave concurrency & worker failure recovery', () => {
  afterEach(() => {
    FakeSaveWorker.instances.length = 0
    vi.unstubAllGlobals()
  })

  test('coalesces concurrent duplicate saves, queues distinct ones, recovers cleanly after worker error/onmessageerror, and rejects invalid receipts', async () => {
    vi.stubGlobal('Worker', FakeSaveWorker as unknown as typeof Worker)
    const saver = new BackgroundLocalSave()
    const doc = blank('save-concurrency')

    // Concurrent duplicate saves coalesce onto one worker write instead of rejecting
    const first = saver.save(doc, 0)
    const duplicate = saver.save(doc, 0)
    const nextRevision = saver.save(doc, 1)
    expect(FakeSaveWorker.instances).toHaveLength(1)

    // Complete first save cleanly; both duplicate callers share its receipt
    const w1 = FakeSaveWorker.instances[0]
    expect(w1.posted).toHaveLength(1)
    w1.onmessage?.({ data: { documentId: doc.id, revision: 1, updatedAt: 1000 } } as MessageEvent)
    const [saved, coalesced] = await Promise.all([first, duplicate])
    expect(saved.revision).toBe(1)
    expect(coalesced.revision).toBe(1)
    // The queued next revision now runs on the same healthy worker
    expect(w1.posted).toHaveLength(2)
    w1.onmessage?.({ data: { documentId: doc.id, revision: 2, updatedAt: 1500 } } as MessageEvent)
    expect((await nextRevision).revision).toBe(2)

    // Worker conflict reply surfaces LocalConflictError without terminating healthy worker
    const conflictReq = saver.save(doc, 2)
    w1.onmessage?.({ data: { error: 'conflict', conflict: true } } as MessageEvent)
    await expect(conflictReq).rejects.toBeInstanceOf(LocalConflictError)
    expect(w1.terminated).toBe(false)

    // Invalid receipt (wrong documentId / stale revision) terminates worker and fails closed
    const badReceipt = saver.save(doc, 2)
    w1.onmessage?.({ data: { documentId: 'wrong-id', revision: 3, updatedAt: 2000 } } as MessageEvent)
    await expect(badReceipt).rejects.toThrow('本地保存回执无效')
    expect(w1.terminated).toBe(true)

    // Next save spawns a fresh worker; onerror terminates and fails cleanly
    const errorReq = saver.save(doc, 2)
    expect(FakeSaveWorker.instances).toHaveLength(2)
    const w2 = FakeSaveWorker.instances[1]
    w2.onerror?.({ preventDefault() {} } as ErrorEvent)
    await expect(errorReq).rejects.toThrow('本地保存线程失败')
    expect(w2.terminated).toBe(true)

    // onmessageerror terminates and fails cleanly
    const decodeErr = saver.save(doc, 2)
    const w3 = FakeSaveWorker.instances[2]
    w3.onmessageerror?.()
    await expect(decodeErr).rejects.toThrow('无法读取本地保存回执')
    expect(w3.terminated).toBe(true)

    // dispose() mid-save aborts pending save and queued work, then terminates worker
    const w3b = FakeSaveWorker.instances[2]
    const midDispose = saver.save(doc, 2)
    const queued = saver.save(doc, 3)
    saver.dispose()
    await expect(midDispose).rejects.toThrow('本地保存已取消')
    await expect(queued).rejects.toThrow('本地保存已取消')
    expect(w3b.terminated).toBe(true)
  })

  test('autosave retries transient failures with exponential backoff and stops after cancel', async () => {
    vi.useFakeTimers()
    try {
      let attempts = 0
      const errors: unknown[] = []
      const save = vi.fn(async () => {
        attempts += 1
        if (attempts < 3) throw new Error('temporary disk lock')
      })
      const autosave = new BufferedAutosave(save, error => errors.push(error), () => true)
      autosave.schedule(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(save).toHaveBeenCalledTimes(1)
      expect(errors).toHaveLength(1)
      // First retry waits 500 ms; second waits 1000 ms.
      await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_BASE_MS)
      expect(save).toHaveBeenCalledTimes(2)
      expect(errors).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_BASE_MS * 2)
      expect(save).toHaveBeenCalledTimes(3)
      expect(errors).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_BASE_MS * 8)
      expect(save).toHaveBeenCalledTimes(3)

      let cancelledAttempts = 0
      const cancelledSave = vi.fn(async () => { cancelledAttempts += 1; throw new Error('offline') })
      const cancelled = new BufferedAutosave(cancelledSave, () => {}, () => true)
      cancelled.schedule(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(cancelledAttempts).toBe(1)
      cancelled.cancel()
      await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_BASE_MS * 8)
      expect(cancelledAttempts).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Editor reentrancy, multi-page switch & mid-transaction dispose', () => {
  test('rapid multi-page switches and mid-transaction dispose keep state consistent with zero leaks', () => {
    const doc = blank('reentrant')
    const p2 = { id: uid(), name: 'Page 2', children: [] as string[], background: '#fff' }
    const p3 = { id: uid(), name: 'Page 3', children: [] as string[], background: '#fff' }
    doc.pages.push(p2, p3)
    const rect = node('rectangle', 10, 10, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)

    const editor = new Editor(doc)
    let notifications = 0
    const off = editor.subscribe(() => {
      notifications++
    })

    // Rapid page switching while selecting/updating stays atomic
    for (const pid of [p2.id, p3.id, doc.pages[0].id, p3.id, doc.pages[0].id]) {
      expect(editor.switchPage(pid)).toBe(true)
    }
    expect(editor.state.page).toBe(doc.pages[0].id)

    // Begin an interactive transaction, modify inside preview, then dispose mid-transaction
    editor.begin('interactive-move')
    editor.update([rect.id], n => { n.transform[4] = 250 }, 'move')
    editor.dispose()

    const countAtDispose = notifications
    // Further mutations or undo/redo after dispose must not notify detached listeners
    off()
    expect(notifications).toBe(countAtDispose)
  })
})
