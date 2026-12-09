import { expect, test, vi } from 'vitest'
import { CancellationPoll, type CancellationTimer } from './cancellation-poll'
import { cancellationPollIntervalMs, type PowerSnapshot } from './power-policy'

class FakeTimer implements CancellationTimer {
  starts: Array<{ run: () => void; intervalMs: number }> = []
  stops: unknown[] = []
  start(run: () => void, intervalMs: number) {
    const handle = { run, intervalMs }
    this.starts.push(handle)
    return handle
  }
  stop(handle: unknown) {
    this.stops.push(handle)
  }
}

test('AC and unknown keep the 4 ms baseline shared-flag poll', () => {
  for (const snapshot of [{ state: 'ac', adaptive: true }, { state: 'unknown', adaptive: true }] as PowerSnapshot[]) {
    const timer = new FakeTimer(), poll = new CancellationPoll(() => cancellationPollIntervalMs(snapshot), timer)
    const run = vi.fn()
    poll.arm(run)
    expect(timer.starts.at(-1)).toMatchObject({ run, intervalMs: 4 })
    poll.stop()
  }
})

test('a battery snapshot re-arms the same job at a bounded 16 ms and stop clears it', () => {
  let snapshot: PowerSnapshot = { state: 'ac', adaptive: true }
  const timer = new FakeTimer(), poll = new CancellationPoll(() => cancellationPollIntervalMs(snapshot), timer)
  const run = vi.fn()
  poll.arm(run)
  snapshot = { state: 'battery', adaptive: true }
  poll.rearm()
  expect(timer.starts.map(entry => entry.intervalMs)).toEqual([4, 16])
  expect(timer.stops.length).toBe(1)
  expect(timer.starts.at(-1)?.run).toBe(run)
  poll.stop()
  expect(timer.stops.length).toBe(2)
  poll.rearm()
  expect(timer.starts.length).toBe(2)
})

test('the host switch off keeps 4 ms even when the host reports battery', () => {
  const timer = new FakeTimer(), poll = new CancellationPoll(
    () => cancellationPollIntervalMs({ state: 'battery', adaptive: false }), timer)
  poll.arm(() => {})
  expect(timer.starts.at(-1)?.intervalMs).toBe(4)
  poll.stop()
})

test('the poll interval is clamped to the 4..16 ms bound for any budget input', () => {
  expect(cancellationPollIntervalMs({ state: 'battery', adaptive: true })).toBe(16)
  const timer = new FakeTimer(), poll = new CancellationPoll(() => cancellationPollIntervalMs({ state: 'battery', adaptive: true }), timer)
  poll.arm(() => {})
  expect(timer.starts.at(-1)?.intervalMs).toBeLessThanOrEqual(16)
  expect(timer.starts.at(-1)?.intervalMs).toBeGreaterThanOrEqual(4)
  poll.stop()
})