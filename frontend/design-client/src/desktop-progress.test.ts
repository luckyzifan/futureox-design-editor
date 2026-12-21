import { afterEach, expect, test, vi } from 'vitest'

const mock = vi.hoisted(() => {
  const values: number[] = []
  const setProgressBar = vi.fn(async (value: number) => {
    values.push(value)
    return { status: 'ok' as const }
  })
  return { values, setProgressBar }
})

vi.mock('./desktop', () => ({
  desktopBridge: () => ({ version: 1, setProgressBar: mock.setProgressBar }),
}))

import { reportDesktopProgress } from './desktop-progress'

afterEach(() => {
  vi.restoreAllMocks()
  mock.setProgressBar.mockClear()
  reportDesktopProgress(-1)
  mock.setProgressBar.mockClear()
  mock.values.length = 0
})

test('reportDesktopProgress coalesces duplicate/fine updates and always forwards boundaries and reset', () => {
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  reportDesktopProgress(-1)
  mock.setProgressBar.mockClear()
  mock.values.length = 0
  reportDesktopProgress(0)
  reportDesktopProgress(0)
  now += 1
  reportDesktopProgress(0.001)
  reportDesktopProgress(0.005)
  now += 150
  reportDesktopProgress(0.005)
  reportDesktopProgress(0.02)
  reportDesktopProgress(1)
  reportDesktopProgress(1)
  reportDesktopProgress(-1)
  reportDesktopProgress(0.5)
  expect(mock.setProgressBar.mock.calls.map(call => call[0])).toEqual([0, 0.005, 0.02, 1, -1, 0.5])
  expect(mock.values).toEqual([0, 0.005, 0.02, 1, -1, 0.5])
})

test('reportDesktopProgress ignores non-finite ratios and coerces out-of-range progress', () => {
  mock.setProgressBar.mockClear()
  reportDesktopProgress(NaN)
  reportDesktopProgress(Infinity)
  expect(mock.setProgressBar).not.toHaveBeenCalled()
  reportDesktopProgress(2)
  expect(mock.setProgressBar).toHaveBeenCalledWith(1)
  reportDesktopProgress(-0.5)
  expect(mock.setProgressBar).toHaveBeenLastCalledWith(0)
})
