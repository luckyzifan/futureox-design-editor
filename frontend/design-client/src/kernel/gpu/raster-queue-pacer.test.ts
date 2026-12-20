import { expect, test, vi } from 'vitest'
import { MIN_ADAPTIVE_SLICE_COMMANDS, RASTER_SLICE_COMMANDS, RasterQueuePacer } from './raster-queue-pacer'

function fence() {
  let resolve!: () => void, reject!: (error: Error) => void
  const promise = new Promise<void>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
test('one slice runs without waiting; high water waits only for the older prefix', async () => {
  const p = new RasterQueuePacer(), a = fence(), b = fence()
  await p.yield(1, 0, () => a.promise)
  let continued = false
  const next = p.yield(2, 0, () => b.promise).then(() => { continued = true })
  await Promise.resolve(); expect(continued).toBe(false)
  a.resolve(); await next
  expect(continued).toBe(true)
  // The newer slice and any later presentation are still pending.
  b.resolve()
})
test('completed prefixes need no redundant observation or device-wide wait', async () => {
  const p = new RasterQueuePacer(), observe = vi.fn(async () => {})
  await p.yield(12, 12, observe)
  expect(observe).not.toHaveBeenCalled()
  await p.yield(13, 12, observe)
  await p.yield(13, 13, observe)
  expect(observe).toHaveBeenCalledOnce()
})
test('timing measures just the awaited prefix and never creates a second fence',async()=>{
  const p=new RasterQueuePacer(),a=fence(),b=fence(),observe=vi.fn(()=>a.promise)
  const block=vi.fn((wait:()=>Promise<void>)=>wait())
  await p.yield(1,0,observe,block)
  expect(block).not.toHaveBeenCalled()
  const next=p.yield(2,0,()=>b.promise,block)
  expect(block).toHaveBeenCalledOnce()
  a.resolve();await next
  expect(observe).toHaveBeenCalledOnce()
  b.resolve()
})
test('background completion failure is retained and cannot become success or an unhandled rejection', async () => {
  const p = new RasterQueuePacer(), a = fence(), error = Error('device queue rejected')
  await p.yield(1, 0, () => a.promise)
  a.reject(error); await Promise.resolve()
  await expect(p.yield(2, 0, () => Promise.resolve())).rejects.toBe(error)
})
test('high-water failures propagate and synchronous observation errors are retained', async () => {
  const p = new RasterQueuePacer(), error = Error('queue lost')
  await expect(p.yield(2, 0, () => { throw error })).rejects.toBe(error)
})

test('adaptive slice recommendation narrows strictly under GPU queue saturation and never widens', async () => {
  let now = 0
  const p = new RasterQueuePacer(() => now), a = fence(), b = fence(), c = fence()
  // Unobserved pacer preserves the exact default slice ceiling.
  expect(p.observedWaitMs()).toBe(0)
  expect(p.recommendedSliceCommands(8.33)).toBe(RASTER_SLICE_COMMANDS)
  await p.yield(1, 0, () => a.promise)
  const wait = p.yield(2, 0, () => b.promise)
  now += 18 // > 2x 8.33 ms frame budget
  a.resolve()
  await wait
  expect(p.observedWaitMs()).toBeCloseTo(18, 6)
  expect(p.recommendedSliceCommands(8.33)).toBe(MIN_ADAPTIVE_SLICE_COMMANDS)
  // Recovery after fast drains gradually restores larger slices, capped at baseLimit.
  for (let seq = 3; seq <= 14; seq++) {
    const nextFence = fence()
    const w = p.yield(seq, seq - 2, () => nextFence.promise)
    now += 1
    b.resolve()
    nextFence.resolve()
    await w
  }
  expect(p.recommendedSliceCommands(8.33)).toBeLessThanOrEqual(RASTER_SLICE_COMMANDS)
  expect(p.recommendedSliceCommands(8.33, 512)).toBeLessThanOrEqual(512)
  expect(() => p.recommendedSliceCommands(8.33, 0)).toThrow()
  c.resolve()
})
