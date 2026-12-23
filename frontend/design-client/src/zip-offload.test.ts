import { afterEach, expect, test } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { zipOffThread } from './zip-offload'

const savedWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
function setTestWorker(value: unknown) {
  Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value })
}
afterEach(() => {
  if (savedWorker) Object.defineProperty(globalThis, 'Worker', savedWorker)
  else delete (globalThis as { Worker?: unknown }).Worker
})

test('zip offload falls back to exact fflate bytes without Worker', async () => {
  setTestWorker(undefined)
  const files = { 'a.txt': strToU8('alpha'), 'nested/b.bin': new Uint8Array([0, 1, 2, 255]) }
  expect(await zipOffThread(files)).toEqual(zipSync(files))
})

test('zip offload round-trips through a worker with transferred buffers', async () => {
  const received: Array<{ protocol: number; id: string; files: Record<string, Uint8Array> }> = []
  const transfers: ArrayBuffer[][] = []
  class FakeWorker {
    onmessage: ((event: MessageEvent) => void) | null = null
    onerror: ((event: any) => void) | null = null
    onmessageerror: (() => void) | null = null
    terminated = false
    constructor(_url: URL, _options: WorkerOptions) {}
    postMessage(request: { protocol: number; id: string; files: Record<string, Uint8Array> }, options?: { transfer?: ArrayBuffer[] }) {
      received.push(request)
      transfers.push(options?.transfer ?? [])
      const bytes = zipSync(request.files)
      queueMicrotask(() => this.onmessage?.({
        data: { protocol: 1, id: request.id, bytes: bytes.slice().buffer },
      } as MessageEvent))
    }
    terminate() { this.terminated = true }
  }
  setTestWorker(FakeWorker)
  const files = { 'a.txt': strToU8('alpha'), 'nested/b.bin': new Uint8Array([0, 1, 2, 255]) }
  const expected = zipSync(files)
  const result = await zipOffThread({ 'a.txt': strToU8('alpha'), 'nested/b.bin': new Uint8Array([0, 1, 2, 255]) })
  expect(received).toHaveLength(1)
  expect(received[0]!.protocol).toBe(1)
  expect(transfers[0]!.length).toBe(2)
  expect(result).toEqual(expected)
})
