import { expect, test, vi } from 'vitest'
import {
  frameRateHudEnabled,
  latestFrameHudSample,
  MAX_FRAME_HUD_INTERVAL_MS,
  MAX_FRAME_HUD_RATE,
  publishFrameHudWindow,
  subscribeFrameHud,
} from './frame-hud'

test('published windows retain only the three bounded HUD numbers', () => {
  publishFrameHudWindow({
    uiFps: 61.26, uiIntervalP95Ms: 16.7, inputPresentCount: 3, inputPresentP95Ms: 21.34,
    softwareSubmits: 99, windowMs: 1000,
    // A malformed or future producer cannot smuggle identity or content into
    // the HUD store; non-numeric extras are dropped with every other key.
    documentId: 123456789, nodeName: 'secret-node',
  } as unknown as Record<string, number>)
  expect(latestFrameHudSample()).toEqual({ uiFps: 61.3, uiIntervalP95Ms: 16.7, inputPresentP95Ms: 21.3 })
  expect(Object.keys(latestFrameHudSample()!)).toEqual(['uiFps', 'uiIntervalP95Ms', 'inputPresentP95Ms'])
  expect(JSON.stringify(latestFrameHudSample())).not.toMatch(/secret|123456789/)
})

test('missing, negative or overflowing values stay finite and bounded', () => {
  // Without correlated input samples the input-to-present value is absent
  // rather than a misleading zero, and invalid cadence values zero out.
  publishFrameHudWindow({ uiFps: Number.NaN, uiIntervalP95Ms: -4, inputPresentCount: 0, inputPresentP95Ms: 18 })
  expect(latestFrameHudSample()).toEqual({ uiFps: 0, uiIntervalP95Ms: 0 })
  publishFrameHudWindow({ uiFps: 1e9, uiIntervalP95Ms: 1e9 })
  expect(latestFrameHudSample()).toEqual({ uiFps: MAX_FRAME_HUD_RATE, uiIntervalP95Ms: MAX_FRAME_HUD_INTERVAL_MS })
})

test('subscribers observe each window once and unsubscribe cleanly', () => {
  const seen = vi.fn()
  const stop = subscribeFrameHud(seen)
  publishFrameHudWindow({ uiFps: 58, uiIntervalP95Ms: 17 })
  stop()
  publishFrameHudWindow({ uiFps: 57, uiIntervalP95Ms: 18 })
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