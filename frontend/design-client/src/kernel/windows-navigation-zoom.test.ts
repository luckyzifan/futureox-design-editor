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

test('a fast Windows display also needs sustained stable callbacks for earlier exact repair', () => {
  for (const [hz, quiet] of [[200, 60], [240, 50], [360, 50]]) {
    const wheel = begin()
    for (let i = 1; i < 8; i++)
      expect(wheel.frame(i * 1000 / hz, hz, undefined, true).active).toBe(true)
    expect(wheel.frame(quiet - 1, hz, undefined, true).active).toBe(true)
    expect(wheel.frame(quiet, hz, undefined, true)).toMatchObject({ active: false, view: view(1.1) })
    for (const onAc of [false, true]) {
      const sparse = begin()
      for (let i = 1; i <= (onAc ? 7 : 12); i++)
        expect(sparse.frame(i * quiet / (onAc ? 7 : 12), hz, undefined, onAc).active).toBe(true)
    }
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
