import { zlibSync } from 'fflate'
import { afterEach, expect, test, vi } from 'vitest'
import { blank, node } from '../model'
import { ResidentDocumentEncoder } from '../resident-document-encoder'
import { EncodeYield } from './gpu/encode-yield'
import { formatWebGpuAdapterLabel } from './gpu/webgpu'
import { scheduleImmediateHostTask, yieldToHost } from './host-yield'

afterEach(() => {
  delete (globalThis as { scheduler?: unknown }).scheduler
})

test('yields in a later macrotask without touching the timer queue', async () => {
  const timer = vi.spyOn(globalThis, 'setTimeout')
  const order: string[] = []
  const yielded = yieldToHost().then(() => { order.push('yield') })
  queueMicrotask(() => order.push('microtask'))
  await yielded
  expect(order).toEqual(['microtask', 'yield'])
  expect(timer).not.toHaveBeenCalled()
  timer.mockRestore()
})

test('prefers scheduler.yield when the host exposes it', async () => {
  const scheduler = { yield: vi.fn(async () => undefined) }
  ;(globalThis as unknown as { scheduler?: typeof scheduler }).scheduler = scheduler
  const timer = vi.spyOn(globalThis, 'setTimeout')
  await yieldToHost()
  expect(scheduler.yield).toHaveBeenCalledTimes(1)
  expect(timer).not.toHaveBeenCalled()
  timer.mockRestore()
})

test('a throwing scheduler falls back to the task channel', async () => {
  ;(globalThis as unknown as { scheduler?: { yield: () => Promise<unknown> } }).scheduler = { yield: () => { throw new Error('unavailable') } }
  const order: string[] = []
  const yielded = yieldToHost().then(() => order.push('yield'))
  queueMicrotask(() => order.push('microtask'))
  await yielded
  expect(order).toEqual(['microtask', 'yield'])
})

test('repeated and concurrent yields keep their order and all settle', async () => {
  const order: number[] = []
  await Promise.all([
    yieldToHost().then(() => order.push(1)),
    yieldToHost().then(() => order.push(2)),
  ])
  expect(order).toEqual([1, 2])
  order.push(3)
  await yieldToHost()
  order.push(4)
  await yieldToHost()
  order.push(5)
  expect(order).toEqual([1, 2, 3, 4, 5])
})

test('scheduleImmediateHostTask cancels cleanly, falls back to setTimeout when MessageChannel is absent, and powers zero-timer document inflation (#2218)', async () => {
  const timer = vi.spyOn(globalThis, 'setTimeout')
  const fired: string[] = []
  const cancelFirst = scheduleImmediateHostTask(() => fired.push('cancelled'))
  scheduleImmediateHostTask(() => fired.push('ran'))
  cancelFirst()
  await yieldToHost()
  expect(fired).toEqual(['ran'])
  expect(timer).not.toHaveBeenCalled()

  // Multi-step (>16 KiB) compressed document inflation uses MessageChannel yields with zero setTimeout calls.
  const doc = blank('inflate-2218')
  const rect = node('rectangle', 0, 0, 120, 80)
  rect.name = 'abcd1234'.repeat(6000)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const largeJson = JSON.stringify(doc)
  const zlibBytes = new Uint8Array(zlibSync(new TextEncoder().encode(largeJson)))
  timer.mockClear()
  const encoder = new ResidentDocumentEncoder(async req => ({
    owner: req.owner,
    sequence: req.sequence,
    documentDeflate: zlibBytes,
  }))
  expect(await encoder.encode(doc)).toBe(largeJson)
  expect(timer).not.toHaveBeenCalled()
  timer.mockRestore()

  // Safe fallback when MessageChannel is unavailable in a minimal JS runtime.
  const savedChannel = globalThis.MessageChannel
  try {
    // @ts-expect-error testing missing MessageChannel fallback
    delete globalThis.MessageChannel
    let fallbackTaskRan = false
    await yieldToHost()
    await new Promise<void>(resolve => {
      scheduleImmediateHostTask(() => {
        fallbackTaskRan = true
        resolve()
      })
    })
    expect(fallbackTaskRan).toBe(true)
    const encodeYield = new EncodeYield()
    encodeYield.begin(0)
    await encodeYield.checkpoint(true, true)
    encodeYield.dispose()
  } finally {
    globalThis.MessageChannel = savedChannel
  }
})

test('formatWebGpuAdapterLabel exposes iGPU/dGPU vendor+architecture even when description is masked and strips unsafe chars (#2218)', () => {
  expect(formatWebGpuAdapterLabel(undefined)).toBe('WebGPU')
  expect(formatWebGpuAdapterLabel({ vendor: 'intel', architecture: 'gen-12lp', description: '' })).toBe('intel gen-12lp')
  expect(formatWebGpuAdapterLabel({ vendor: 'intel', description: 'Intel(R) Iris(R) Xe Graphics' })).toBe('Intel(R) Iris(R) Xe Graphics')
  expect(formatWebGpuAdapterLabel({ vendor: 'nvidia', description: 'RTX 3070 Ti Laptop GPU' })).toBe('nvidia RTX 3070 Ti Laptop GPU')
  expect(formatWebGpuAdapterLabel({ description: 'C:\\driver\\adapter\n\t0x1234' })).toBe('C: driver adapter 0x1234')
  expect(formatWebGpuAdapterLabel({ description: 'x'.repeat(200) }).length).toBe(96)
})