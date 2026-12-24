import { expect, test, vi } from 'vitest'
import {
  clearFrameHud,
  frameRateHudEnabled,
  latestFrameHudSample,
  MAX_FRAME_HUD_INTERVAL_MS,
  MAX_FRAME_HUD_RATE,
  publishFrameHudWindow,
  subscribeFrameHud,
} from './frame-hud'

test('published windows retain only the three bounded HUD numbers', () => {
  publishFrameHudWindow({
    uiFrames: 61, uiRafHz: 61.26, uiIntervalCount: 60, uiIntervalP95Ms: 16.67,
    inputToSubmitCount: 3, inputToSubmitP95Ms: 21.34,
    softwareSubmits: 99, windowMs: 1000,
    // A malformed or future producer cannot smuggle identity or content into
    // the HUD store; non-numeric extras are dropped with every other key.
    documentId: 123456789, nodeName: 'secret-node',
  } as unknown as Record<string, number>)
  expect(latestFrameHudSample()).toEqual({ uiRafHz: 61.26, uiIntervalP95Ms: 16.67, inputToSubmitP95Ms: 21.34 })
  expect(JSON.stringify(latestFrameHudSample())).not.toMatch(/secret|123456789/)
})

test('missing, negative or overflowing values stay finite and bounded', () => {
  // A missing sample or invalid cadence value is unavailable, not zero.
  publishFrameHudWindow({
    uiFrames: 1, uiRafHz: Number.NaN, uiIntervalCount: 0, uiIntervalP95Ms: -4,
    inputToSubmitCount: 0, inputToSubmitP95Ms: 18,
  })
  expect(latestFrameHudSample()).toEqual({})
  publishFrameHudWindow({ uiFrames: 2, uiRafHz: 1e9, uiIntervalCount: 1, uiIntervalP95Ms: 1e9 })
  expect(latestFrameHudSample()).toEqual({ uiRafHz: MAX_FRAME_HUD_RATE, uiIntervalP95Ms: MAX_FRAME_HUD_INTERVAL_MS })
})

test('clearing the HUD drops the stale sample and notifies subscribers', () => {
  publishFrameHudWindow({ uiFrames: 58, uiRafHz: 58, uiIntervalCount: 57, uiIntervalP95Ms: 17 })
  const seen = vi.fn()
  const stop = subscribeFrameHud(seen)
  clearFrameHud()
  stop()
  expect(latestFrameHudSample()).toBeUndefined()
  expect(seen).toHaveBeenCalledOnce()
  clearFrameHud()
  expect(seen).toHaveBeenCalledOnce()
})

test('subscribers observe each window once and unsubscribe cleanly', () => {
  const seen = vi.fn()
  const stop = subscribeFrameHud(seen)
  publishFrameHudWindow({ uiFrames: 58, uiRafHz: 58, uiIntervalCount: 57, uiIntervalP95Ms: 17 })
  stop()
  publishFrameHudWindow({ uiFrames: 57, uiRafHz: 57, uiIntervalCount: 56, uiIntervalP95Ms: 18 })
  expect(seen).toHaveBeenCalledOnce()
})

test('the HUD is enabled only by the existing host render-diagnostics switch', () => {
  vi.unstubAllGlobals()
  expect(frameRateHudEnabled()).toBe(false)
  vi.stubGlobal('window', { coreDesktop: { renderDiagnostics: false } })
  expect(frameRateHudEnabled()).toBe(false)
  vi.stubGlobal('window', { coreDesktop: {} })
  expect(frameRateHudEnabled()).toBe(false)
  vi.stubGlobal('window', { coreDesktop: { renderDiagnostics: true } })
  expect(frameRateHudEnabled()).toBe(true)
  vi.unstubAllGlobals()
})
