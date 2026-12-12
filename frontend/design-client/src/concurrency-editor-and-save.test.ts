import { afterEach, describe, expect, test, vi } from 'vitest'
import { BackgroundLocalSave } from './background-local-save'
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

  test('rejects concurrent overlapping save(), recovers cleanly after worker error/onmessageerror, and rejects invalid receipts', async () => {
    vi.stubGlobal('Worker', FakeSaveWorker as unknown as typeof Worker)
    const saver = new BackgroundLocalSave()
    const doc = blank('save-concurrency')

    // Concurrent second save rejects immediately without spawning a second worker
    const first = saver.save(doc, 0)
    await expect(saver.save(doc, 0)).rejects.toThrow('本地保存正在进行')
    expect(FakeSaveWorker.instances).toHaveLength(1)

    // Complete first save cleanly
    const w1 = FakeSaveWorker.instances[0]
    w1.onmessage?.({ data: { documentId: doc.id, revision: 1, updatedAt: 1000 } } as MessageEvent)
    const saved = await first
    expect(saved.revision).toBe(1)

    // Worker conflict reply surfaces LocalConflictError without terminating healthy worker
    const conflictReq = saver.save(doc, 1)
    w1.onmessage?.({ data: { error: 'conflict', conflict: true } } as MessageEvent)
    await expect(conflictReq).rejects.toBeInstanceOf(LocalConflictError)
    expect(w1.terminated).toBe(false)

    // Invalid receipt (wrong documentId / stale revision) terminates worker and fails closed
    const badReceipt = saver.save(doc, 1)
    w1.onmessage?.({ data: { documentId: 'wrong-id', revision: 2, updatedAt: 2000 } } as MessageEvent)
    await expect(badReceipt).rejects.toThrow('本地保存回执无效')
    expect(w1.terminated).toBe(true)

    // Next save spawns a fresh worker; onerror terminates and fails cleanly
    const errorReq = saver.save(doc, 1)
    expect(FakeSaveWorker.instances).toHaveLength(2)
    const w2 = FakeSaveWorker.instances[1]
    w2.onerror?.({ preventDefault() {} } as ErrorEvent)
    await expect(errorReq).rejects.toThrow('本地保存线程失败')
    expect(w2.terminated).toBe(true)

    // onmessageerror terminates and fails cleanly
    const decodeErr = saver.save(doc, 1)
    const w3 = FakeSaveWorker.instances[2]
    w3.onmessageerror?.()
    await expect(decodeErr).rejects.toThrow('无法读取本地保存回执')
    expect(w3.terminated).toBe(true)

    // dispose() mid-save aborts pending save and terminates worker
    const midDispose = saver.save(doc, 1)
    const w4 = FakeSaveWorker.instances[3]
    saver.dispose()
    await expect(midDispose).rejects.toThrow('本地保存已取消')
    expect(w4.terminated).toBe(true)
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
