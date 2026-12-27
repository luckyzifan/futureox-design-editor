import { beforeEach, expect, test, vi } from 'vitest'
import { scheduleCanvasView } from './canvas-view-schedule'
import { WheelModifierHistory } from './wheel-camera-gesture'

const host = vi.hoisted(() => ({ platform: 'win32', state: 'ac', displayFrequencyHz: 240 }))
vi.mock('./desktop', () => ({ desktopBridge: () => host }))
vi.mock('./kernel/tile-schedule-source', () => ({ currentTileSchedulePolicy: () => host }))
vi.mock('./kernel/power-source', () => ({ currentPowerSnapshot: () => host }))

beforeEach(() => { Object.assign(host, { platform: 'win32', state: 'ac', displayFrequencyHz: 240 }) })

function leading({ pending = false, held = true, release = false, pinch = false } = {}) {
  const keys = new WheelModifierHistory()
  const view = { x: 0, y: 0, zoom: 1 }
  const target = { x: -2, y: -1, zoom: 1.1 }
  const key = { ctrlKey: true, metaKey: false, timeStamp: 10 }
  if (held) keys.record(key)
  keys.acceptZoom({ ...key, timeStamp: 11 }, target, !pinch)
  if (release) keys.record({ ...key, ctrlKey: false, timeStamp: 12 })
  const setViewCoalesced = vi.fn()
  scheduleCanvasView({
    state: { view } as Parameters<typeof scheduleCanvasView>[0]['state'],
    effectiveView: () => view, cameraCommitPending: () => pending,
    flushPendingView: () => { throw Error('unexpected flush') }, setViewCoalesced,
  }, target, run => run())
  expect(setViewCoalesced).toHaveBeenCalledTimes(1)
  expect(setViewCoalesced.mock.calls[0][0]).toBe(target)
  return setViewCoalesced.mock.calls[0][1]
}

test('only the first physical Windows high-refresh AC wheel may lead the frame', () => {
  expect(leading()).toBe(true)
  for (const options of [{ pending: true }, { held: false }, { release: true }, { pinch: true }]) {
    expect(leading(options)).toBe(false)
  }
  for (const hz of [0, 144, 199, NaN, Infinity, 1001]) {
    host.displayFrequencyHz = hz
    expect(leading()).toBe(false)
  }
  host.displayFrequencyHz = 240
  host.state = 'battery'
  expect(leading()).toBe(false)
  host.state = 'ac'
  host.platform = 'linux'
  expect(leading()).toBe(false)
})
