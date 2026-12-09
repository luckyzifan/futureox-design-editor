import { afterEach, expect, test, vi } from 'vitest'
import { ResidentGeometryWorker, type GeometryWorkerLike } from './geometry-worker-client'

class FakeWorker implements GeometryWorkerLike {
  onmessage: ((event: { data?: unknown }) => void) | null = null
  onerror: ((event: { message?: string }) => void) | null = null
  posted: unknown[] = []
  terminate = vi.fn()
  failPost: Error | null = null
  postMessage(value: unknown) {
    if (this.failPost) throw this.failPost
    this.posted.push(value)
  }
}

function makeClient(prepare?: (worker: FakeWorker) => void) {
  const workers: FakeWorker[] = []
  const client = new ResidentGeometryWorker(() => new Error('geometry cancelled'), {
    createWorker: () => {
      const worker = new FakeWorker()
      prepare?.(worker)
      workers.push(worker)
      return worker
    },
  })
  return { client, workers }
}

afterEach(() => { vi.useRealTimers() })

test('a successful job keeps the resident worker for the next job', async () => {
  const { client, workers } = makeClient()
  const first = client.run({ job: 1 })
  expect(client.inFlight).toBe(true)
  workers[0].onmessage!({ data: { results: [[[]]] } })
  await expect(first).resolves.toEqual([[[]]])
  expect(client.inFlight).toBe(false)
  const second = client.run({ job: 2 })
  expect(workers).toHaveLength(1)
  workers[0].onmessage!({ data: { results: [] } })
  await expect(second).resolves.toEqual([])
  expect(workers[0].posted).toEqual([{ job: 1 }, { job: 2 }])
  expect(workers[0].terminate).not.toHaveBeenCalled()
})

test('a reported error rejects and replaces the worker', async () => {
  const { client, workers } = makeClient()
  const job = client.run({})
  workers[0].onmessage!({ data: { error: 'geometry failed' } })
  await expect(job).rejects.toThrow('geometry failed')
  expect(workers[0].terminate).toHaveBeenCalledTimes(1)
  expect(workers[0].onmessage).toBeNull()
  expect(workers[0].onerror).toBeNull()
  expect(client.inFlight).toBe(false)
  const retry = client.run({})
  expect(workers).toHaveLength(2)
  client.cancel()
  await expect(retry).rejects.toThrow('geometry cancelled')
})

test('the 15s budget rejects with the unchanged timeout message and terminates', async () => {
  vi.useFakeTimers()
  const { client, workers } = makeClient()
  const job = client.run({})
  const rejection = expect(job).rejects.toThrow('几何运算超时，原图层已保留')
  await vi.advanceTimersByTimeAsync(14_999)
  expect(client.inFlight).toBe(true)
  await vi.advanceTimersByTimeAsync(1)
  await rejection
  expect(workers[0].terminate).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

test('cancel rejects the active job with the owner error and releases the worker', async () => {
  const { client, workers } = makeClient()
  const job = client.run({})
  client.cancel()
  await expect(job).rejects.toThrow('geometry cancelled')
  expect(workers[0].terminate).toHaveBeenCalledTimes(1)
  expect(client.inFlight).toBe(false)
  // Idle release is also cancellation: the next job starts a fresh realm.
  client.cancel()
  expect(workers[0].terminate).toHaveBeenCalledTimes(1)
  const retry = client.run({})
  expect(workers).toHaveLength(2)
  client.dispose()
  await expect(retry).rejects.toThrow('geometry cancelled')
})

test('a superseding job terminates the previous worker and ignores its late reply', async () => {
  const { client, workers } = makeClient()
  const first = client.run({ job: 1 })
  const staleHandler = workers[0].onmessage!
  const second = client.run({ job: 2 })
  await expect(first).rejects.toThrow('geometry cancelled')
  expect(workers[0].terminate).toHaveBeenCalledTimes(1)
  expect(workers).toHaveLength(2)
  expect(client.inFlight).toBe(true)
  staleHandler({ data: { results: [[[]]] } })
  expect(client.inFlight).toBe(true)
  workers[1].onmessage!({ data: { results: [[[{ x: 1, y: 2 }]]] } })
  await expect(second).resolves.toEqual([[[{ x: 1, y: 2 }]]])
})

test('worker errors reject, terminate and release their handlers', async () => {
  vi.useFakeTimers()
  const { client, workers } = makeClient()
  const job = client.run({})
  workers[0].onerror!({ message: 'worker crashed' })
  await expect(job).rejects.toThrow('worker crashed')
  expect(workers[0].terminate).toHaveBeenCalledTimes(1)
  expect(workers[0].onmessage).toBeNull()
  expect(workers[0].onerror).toBeNull()
  expect(client.inFlight).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
  client.dispose()
})

test('a synchronous post failure rejects and replaces the worker', async () => {
  vi.useFakeTimers()
  const { client, workers } = makeClient(worker => { worker.failPost = new Error('post failed') })
  await expect(client.run({})).rejects.toThrow('post failed')
  expect(workers[0].terminate).toHaveBeenCalledTimes(1)
  expect(workers[0].onmessage).toBeNull()
  expect(client.inFlight).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
  client.dispose()
})

test('dispose releases the idle resident worker and refuses later jobs', async () => {
  const { client, workers } = makeClient()
  const job = client.run({})
  workers[0].onmessage!({ data: { results: [] } })
  await job
  client.dispose()
  expect(workers[0].terminate).toHaveBeenCalledTimes(1)
  expect(workers[0].onmessage).toBeNull()
  await expect(client.run({})).rejects.toThrow('geometry cancelled')
  expect(workers).toHaveLength(1)
})