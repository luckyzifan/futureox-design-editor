import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RETIRED_WORKER_DEADLINE_MS, retireWorker, type RetiredWorkerHandle } from './retired-worker'

// Contract for a render worker its client gave up: it is asked to end itself
// and is ended by force only at the deadline, once it acknowledges quiescence,
// or at once when the request cannot be delivered.

function fakeWorker(delivers = true) {
  const worker: RetiredWorkerHandle = {
    onmessage: null,
    onerror: null,
    postMessage: vi.fn(() => { if (!delivers) throw new Error('closed') }),
    terminate: vi.fn(),
  }
  return { worker, postMessage: worker.postMessage as ReturnType<typeof vi.fn>, terminate: worker.terminate as ReturnType<typeof vi.fn> }
}

describe('a retired render worker', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

  test('is asked to quiesce and is not ended at once', () => {
    const { worker, postMessage, terminate } = fakeWorker()
    const onSettled = vi.fn()
    void retireWorker(worker, onSettled)
    expect(postMessage).toHaveBeenCalledTimes(1)
    expect(postMessage).toHaveBeenCalledWith({ command: 'quiesce' })
    expect(terminate).not.toHaveBeenCalled()
    expect(onSettled).not.toHaveBeenCalled()
    vi.advanceTimersByTime(RETIRED_WORKER_DEADLINE_MS - 1)
    expect(terminate).not.toHaveBeenCalled()
    expect(onSettled).not.toHaveBeenCalled()
  })

  test('terminates and settles immediately when the worker acknowledges quiescence', async () => {
    const { worker, terminate } = fakeWorker()
    const onSettled = vi.fn()
    const done = retireWorker(worker, onSettled)
    worker.onmessage?.({ data: { other: true } } as MessageEvent)
    expect(terminate).not.toHaveBeenCalled()
    worker.onmessage?.({ data: { quiesced: true } } as MessageEvent)
    await done
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  test('is ended at the deadline when it never settles', async () => {
    const { worker, terminate } = fakeWorker()
    const onSettled = vi.fn()
    const done = retireWorker(worker, onSettled)
    vi.advanceTimersByTime(RETIRED_WORKER_DEADLINE_MS)
    await done
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  test('is ended at once when the request cannot be delivered', async () => {
    const { worker, postMessage, terminate } = fakeWorker(false)
    const onSettled = vi.fn()
    const done = retireWorker(worker, onSettled)
    await done
    expect(postMessage).toHaveBeenCalledTimes(1)
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(RETIRED_WORKER_DEADLINE_MS)
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledTimes(1)
  })
})
