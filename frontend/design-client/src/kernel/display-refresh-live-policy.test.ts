import { installDom } from '../test-dom'
import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { hoverRefreshDelayMs } from './power-policy'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
})

test('live host display refresh updates hover and native admission consumers after a cross-display move', async ({ onTestFinished }) => {
  let listener: ((hz: number | undefined) => void) | undefined
  const dom = installDom(['window'])
  onTestFinished(() => dom.window.close())
  dom.window.coreDesktop = {
    version: 1,
    displayFrequencyHz: 60,
    onDisplayFrequency: (callback: (hz: number | undefined) => void) => {
      listener = callback
      return () => { listener = undefined }
    },
  }
  vi.resetModules()
  const { currentTileSchedulePolicy } = await import('./tile-schedule-source')
  expect(currentTileSchedulePolicy().displayFrequencyHz).toBe(60)
  expect(hoverRefreshDelayMs(undefined, currentTileSchedulePolicy().displayFrequencyHz)).toBe(32)

  listener?.(120)
  expect(currentTileSchedulePolicy().displayFrequencyHz).toBe(120)
  expect(hoverRefreshDelayMs(undefined, currentTileSchedulePolicy().displayFrequencyHz)).toBe(17)

  // Moving to a display with unknown refresh must clear the launch value,
  // not fall back to the stale 120 Hz launch argument.
  listener?.(undefined)
  expect(currentTileSchedulePolicy().displayFrequencyHz).toBeUndefined()
  expect(hoverRefreshDelayMs(undefined, currentTileSchedulePolicy().displayFrequencyHz)).toBe(32)

  const canvas = readFileSync(new URL('../Canvas.tsx', import.meta.url), 'utf8')
  expect(canvas).toContain('hoverRefreshDelayMs(currentPowerSnapshot(), currentTileSchedulePolicy().displayFrequencyHz)')
  expect(canvas).not.toContain('hoverRefreshDelayMs(currentPowerSnapshot(), desktopBridge()?.displayFrequencyHz)')
  const native = readFileSync(new URL('./NativeSourceSurface.tsx', import.meta.url), 'utf8')
  expect(native).not.toContain('schedulePolicy.displayFrequencyHz ?? desktopBridge()?.displayFrequencyHz')
})
