import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { retireWorker } from './retired-worker'

// Contract for a render worker its client gave up: it is asked to end itself
// and is ended by force only at the deadline, or at once when the request
// cannot be delivered.

function fakeWorker(delivers = true) {
  const worker = {
    postMessage: vi.fn(() => { if (!delivers) throw new Error('closed') }),
    terminate: vi.fn(),
  }
  return { worker: worker as unknown as Worker, postMessage: worker.postMessage, terminate: worker.terminate }
}

describe('a retired render worker', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

  test('is asked to quiesce and is not ended at once', () => {
    const { worker, postMessage, terminate } = fakeWorker()
    retireWorker(worker)
    expect(postMessage).toHaveBeenCalledTimes(1)
    expect(postMessage).toHaveBeenCalledWith({ command: 'quiesce' })
    expect(terminate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(179_999)
    expect(terminate).not.toHaveBeenCalled()
  })

  test('is ended at the deadline when it never settles', () => {
    const { worker, terminate } = fakeWorker()
    retireWorker(worker)
    vi.advanceTimersByTime(180_000)
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  test('is ended at once when the request cannot be delivered', () => {
    const { worker, postMessage, terminate } = fakeWorker(false)
    retireWorker(worker)
    expect(postMessage).toHaveBeenCalledTimes(1)
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(180_000)
    expect(terminate).toHaveBeenCalledTimes(1)
  })
})
