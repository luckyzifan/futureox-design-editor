import { afterEach, expect, test, vi } from 'vitest'
import { scheduleRasterMaintenance, type MaintenanceDriver } from './idle-raster-maintenance'
import { maintenanceDelayMs } from './power-policy'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function clock() {
  const delay = new Set<() => void>(), idle = new Set<() => void>()
  const add = (queue: Set<() => void>, run: () => void) => { queue.add(run); return () => { queue.delete(run) } }
  const driver: MaintenanceDriver = { delay: run => add(delay, run), idle: run => add(idle, run) }
  const fire = (queue: Set<() => void>) => { const jobs = [...queue]; queue.clear(); jobs.forEach(run => run()) }
  return { driver, delay, idle, advance: () => fire(delay), opportunity: () => fire(idle) }
}
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }

test('overview starts only after quiet and idle, admitting one tile at a time', async () => {
  const c = clock(), submit = vi.fn(async () => {}), error = vi.fn()
  const cancel = scheduleRasterMaintenance([1, 2, 3], submit, () => true, error, c.driver)
  expect(submit).not.toHaveBeenCalled()
  c.advance(); await flush(); expect(submit).not.toHaveBeenCalled()
  c.opportunity(); await flush(); expect(submit.mock.calls).toEqual([[1]])
  c.opportunity(); await flush(); expect(submit).toHaveBeenCalledTimes(1)
  c.advance(); c.opportunity(); await flush(); expect(submit.mock.calls).toEqual([[1], [2]])
  cancel(); c.advance(); c.opportunity(); await flush()
  expect(submit).toHaveBeenCalledTimes(2); expect(error).not.toHaveBeenCalled()
})

test.each(['delay', 'idle', 'running'] as const)('navigation cancels %s work and never starts a successor', async phase => {
  const c = clock(), error = vi.fn()
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  let current = true
  const submit = vi.fn(() => pending)
  const cancel = scheduleRasterMaintenance([1, 2], submit, () => current, error, c.driver)
  if (phase !== 'delay') c.advance()
  if (phase === 'running') { c.opportunity(); await flush() }
  current = false; cancel(); finish(); c.advance(); c.opportunity(); await flush()
  expect(submit).toHaveBeenCalledTimes(phase === 'running' ? 1 : 0)
  expect(error).not.toHaveBeenCalled(); expect(c.delay.size + c.idle.size).toBe(0)
})

test('maintenance failure is reported once without retrying a write or continuing the queue', async () => {
  const c = clock(), error = vi.fn(), failure = Error('GPU budget'), submit = vi.fn(async () => { throw failure })
  scheduleRasterMaintenance([1, 2], submit, () => true, error, c.driver)
  c.advance(); c.opportunity(); await flush(); c.advance(); c.opportunity(); await flush()
  expect(error).toHaveBeenCalledWith(failure); expect(submit).toHaveBeenCalledTimes(1)
})

test('browser driver tracks live host display frequency updates via onDisplayFrequency (#2664)', () => {
  let frequencyListener: ((hz: number | undefined) => void) | undefined
  vi.stubGlobal('window', {
    coreDesktop: {
      version: 1,
      displayFrequencyHz: 60,
      onDisplayFrequency: (listener: (hz: number | undefined) => void) => {
        frequencyListener = listener
        return () => { frequencyListener = undefined }
      },
    },
  })
  const delays: number[] = []
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((_fn: TimerHandler, ms?: number) => {
    delays.push(Number(ms ?? 0))
    return delays.length as unknown as ReturnType<typeof setTimeout>
  }) as unknown as typeof setTimeout)
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation(() => {})

  const cancel60 = scheduleRasterMaintenance([1], async () => {}, () => true, () => {})
  expect(delays.at(-1)).toBe(maintenanceDelayMs(undefined, 60))
  cancel60()

  // Cross-display move from 60 Hz to 120 Hz must take effect without reload
  expect(frequencyListener).toBeTypeOf('function')
  frequencyListener?.(120)
  const cancel120 = scheduleRasterMaintenance([1], async () => {}, () => true, () => {})
  expect(delays.at(-1)).toBe(maintenanceDelayMs(undefined, 120))
  expect(delays.at(-1)).toBeLessThan(maintenanceDelayMs(undefined, 60))
  cancel120()

  // Moving back to 60 Hz restores the 60 Hz delay
  frequencyListener?.(60)
  const cancelBack = scheduleRasterMaintenance([1], async () => {}, () => true, () => {})
  expect(delays.at(-1)).toBe(maintenanceDelayMs(undefined, 60))
  cancelBack()
})

test('minimized/hidden window suspends background raster maintenance timers until visible again (#2218)', async () => {
  let visibilityState = 'hidden'
  const listeners = new Set<() => void>()
  vi.stubGlobal('document', {
    get visibilityState() { return visibilityState },
    addEventListener: (type: string, cb: () => void) => { if (type === 'visibilitychange') listeners.add(cb) },
    removeEventListener: (type: string, cb: () => void) => { if (type === 'visibilitychange') listeners.delete(cb) },
  })
  const c = clock()
  let waitVisibleCalls = 0
  const driver: MaintenanceDriver = {
    ...c.driver,
    waitVisible(run) {
      waitVisibleCalls++
      if (document.visibilityState !== 'hidden') { run(); return () => {} }
      const onVis = () => {
        if (document.visibilityState !== 'hidden') {
          document.removeEventListener('visibilitychange', onVis)
          run()
        }
      }
      document.addEventListener('visibilitychange', onVis)
      return () => document.removeEventListener('visibilitychange', onVis)
    },
  }
  const submit = vi.fn(async () => {})
  const cancel = scheduleRasterMaintenance([1, 2], submit, () => true, () => {}, driver)
  expect(waitVisibleCalls).toBe(1)
  expect(c.delay.size).toBe(0)
  expect(submit).not.toHaveBeenCalled()

  // Restore window visibility -> maintenance resumes one tile at a time.
  visibilityState = 'visible'
  for (const cb of [...listeners]) cb()
  expect(c.delay.size).toBe(1)
  c.advance(); c.opportunity(); await flush()
  expect(submit.mock.calls).toEqual([[1]])

  // Minimize again before second tile -> suspends without arming another delay timer.
  visibilityState = 'hidden'
  // Next tile parked on visibilitychange, zero active timers; cancelling removes listener cleanly.
  cancel()
  expect(listeners.size).toBe(0)
})
