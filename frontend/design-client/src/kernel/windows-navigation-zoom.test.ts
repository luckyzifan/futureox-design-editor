import { expect, test } from 'vitest'
import { NavigationZoom, type NavigationZoomOptions } from './navigation-zoom'

const view = (zoom: number) => ({ x: 0, y: 0, zoom })
function begin(options: NavigationZoomOptions = { adaptiveQuiet: true }) {
  const wheel = new NavigationZoom(view(1), options)
  wheel.update(view(1.1), 0)
  return wheel
}

test('Windows AC isolated wheel repair observes refresh period and stable frames', () => {
  for (const [hz, quiet] of [[120, 100], [144, 12000 / 144], [240, 64], [360, 64]]) {
    const wheel = begin()
    expect(wheel.frame(quiet - 1, hz, undefined, true).active).toBe(true)
    const final = wheel.frame(quiet, hz, undefined, true)
    expect(final.active).toBe(false)
    expect(final.view).toEqual(view(1.1))
    const late = begin()
    expect(late.frame(quiet + 10, hz, undefined, true).active).toBe(true)
  }
})

test('240 Hz AC cadence follows the reference across jitter, eviction and reversal', () => {
  for (const settleHz of [undefined, 240]) {
    const windows = begin()
    const reference = begin()
    let now = 0
    const compare = (at: number) => {
      expect(windows.frame(at, 240, settleHz, true, false))
        .toEqual(reference.frame(at, 240, settleHz, false, false))
    }
    for (const sign of [1, -1]) {
      for (const [index, dt] of [8, 8, 9, 6, 12, 7, 9, 8, 17, 8, 12, 7, 5, 7, 9, 10, 9, 8].entries()) {
        now += dt
        const target = view(1.1 + sign * (index + 1) / 100)
        windows.update(target, now)
        reference.update(target, now)
        for (let elapsed = 0; elapsed < 5; elapsed += 1000 / 240) compare(now + elapsed)
      }
    }
    for (let i = 2; i < 50; i++) compare(now + i * 1000 / 240)
  }
})

test('sustained callbacks at 200 Hz and above keep the Windows quiet floor', () => {
  for (const hz of [200, 240, 360]) {
    const wheel = begin()
    for (let i = 1; i * 1000 / hz < 64; i++)
      expect(wheel.frame(i * 1000 / hz, hz, undefined, true).active).toBe(true)
    expect(wheel.frame(64, hz, undefined, true)).toMatchObject({ active: false, view: view(1.1) })
  }
  const resumed = begin()
  for (let i = 1; i <= 10; i++) resumed.frame(i * 4, 240, undefined, true)
  resumed.update(view(0.9), 49)
  for (let i = 1; i <= 39; i++) expect(resumed.frame(49 + i * 4, 240, undefined, true).active).toBe(true)
  expect(resumed.frame(209, 240, undefined, true).active).toBe(false)
})

test('low or unknown Hz, other hosts, filters and panning retain the original guard', () => {
  for (const hz of [undefined, NaN, Infinity, 0, 60, 119, 1001]) {
    const wheel = begin()
    wheel.frame(32, hz, undefined, true)
    expect(wheel.frame(159, hz, undefined, true).active).toBe(true)
  }
  const control = begin()
  control.frame(32, 240)
  expect(control.frame(159, 240).active).toBe(true)
  for (const options of [{ adaptiveQuiet: 'filtered' }, { adaptiveQuiet: 'camera-dependent' },
    { adaptiveQuiet: true, includeTranslation: true }, {}] as NavigationZoomOptions[]) {
    const wheel = begin(options)
    wheel.frame(20, 240, undefined, true)
    expect(wheel.frame(159, 240, undefined, true).active).toBe(true)
  }
})

test('a second packet, direction change or short resume cancels early repair', () => {
  for (const zoom of [1.05, 1.2]) {
    for (const resumed of [false, true]) {
      const wheel = begin()
      if (resumed) {
        wheel.frame(20, 240, undefined, true)
        expect(wheel.frame(65, 240, undefined, true).active).toBe(false)
      }
      wheel.update(view(zoom), 75)
      wheel.frame(105, 240, undefined, true)
      expect(wheel.frame(234, 240, undefined, true).active).toBe(true)
      expect(wheel.frame(235, 240, undefined, true).active).toBe(false)
    }
  }
})

test('a new held high-refresh burst needs a full regular window after an independent gap', () => {
  for (const gap of [35, 47.99, 48, 60]) {
    const wheel = begin()
    for (let i = 1; i <= 8; i++) wheel.update(view(1.1 + i / 100), i * 5)
    wheel.frame(46, 240, 240, true)
    expect(wheel.frame(66, 240, 240, true).active).toBe(false)
    const start = 40 + gap
    for (let i = 0; i <= 8; i++) {
      wheel.update(view(1.17 - i / 100), start + i * 5)
      expect(wheel.denseWheelReady(240)).toBe(gap >= 48 && i === 8)
    }
    for (const hz of [undefined, 0, 144, 199, NaN, Infinity, 1001]) expect(wheel.denseWheelReady(hz)).toBe(false)
    const hz = wheel.denseWheelReady(240) ? 240 : undefined
    expect(wheel.frame(start + 45, 240, hz, true).active).toBe(true)
    expect(wheel.frame(start + 65, 240, hz, true).active).toBe(gap < 48)
    expect(wheel.frame(start + 200, 240, hz, true)).toMatchObject({ active: false, view: view(1.17 - 8 / 100) })
  }
})
