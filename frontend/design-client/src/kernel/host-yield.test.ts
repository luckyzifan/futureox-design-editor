import { afterEach, expect, test, vi } from 'vitest'
import { yieldToHost } from './host-yield'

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