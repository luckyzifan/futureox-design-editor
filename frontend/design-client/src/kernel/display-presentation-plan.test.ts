import { expect, test } from 'vitest'
import {
  SDR_SURFACE_COLOR_SPACE,
  displayPresentationModeCode,
  displayPresentationPlan,
  displaySurfaceColorSpace,
  displaySurfaceOutcome,
  displaySurfaceSpaceCode,
} from './display-presentation-plan'

test('the default plan is the SDR8 byte surface in sRGB', () => {
  expect(displayPresentationPlan(undefined, false))
    .toEqual({ space: 'srgb', mode: 'sdr8', bits: 8 })
  expect(Object.isFrozen(displayPresentationPlan(undefined, false))).toBe(true)
  expect(Object.isFrozen(displayPresentationPlan({ colorSpace: 'display-p3' }, true))).toBe(true)
})

test('a 10-bit host panel never upgrades the plan without the HDR launch bit', () => {
  // Chromium's WebGPU canvas has no 10-bit format: depth stays advisory and the
  // transport remains the SDR8 byte surface.
  expect(displayPresentationPlan({ colorSpace: 'display-p3', depthPerComponent: 10, colorDepth: 30 }, false))
    .toEqual({ space: 'display-p3', mode: 'sdr8', bits: 8, reportedDepthPerComponent: 10 })
  expect(displayPresentationPlan({ depthPerComponent: 10 }, false).bits).toBe(8)
  expect(displayPresentationPlan({ depthPerComponent: 10 }, false).mode).toBe('sdr8')
})

test('only the explicit HDR bit selects the float16 transport', () => {
  expect(displayPresentationPlan({ colorSpace: 'display-p3', depthPerComponent: 10 }, true))
    .toEqual({ space: 'display-p3', mode: 'float16', bits: 16, reportedDepthPerComponent: 10 })
  // The float transport does not invent host data it was not given.
  expect(displayPresentationPlan(undefined, true))
    .toEqual({ space: 'srgb', mode: 'float16', bits: 16 })
  // Anything other than a real boolean opt-in stays SDR8.
  for (const value of ['1', 1, {}, null] as const)
    expect(displayPresentationPlan(undefined, value as unknown as boolean).mode).toBe('sdr8')
})

test('Windows probe observations are recorded but never change the transport', () => {
  const digest = 'd'.repeat(64)
  const capability = {
    colorSpace: 'display-p3' as const,
    hdrSupported: true,
    hdrEnabled: true,
    bitsPerChannel: 10,
    sdrWhiteNits: 400,
    iccSha256: digest,
  }
  // #2008 decision stands: an HDR-enabled panel without the explicit launch bit
  // keeps the SDR8 byte surface.
  expect(displayPresentationPlan(capability, false)).toEqual({
    space: 'display-p3',
    mode: 'sdr8',
    bits: 8,
    reportedHdrSupported: true,
    reportedHdrEnabled: true,
    reportedBitsPerChannel: 10,
    reportedSdrWhiteNits: 400,
    reportedIccSha256: digest,
  })
  // Even with the launch bit the recorded fields only annotate the plan; they
  // do not contribute a third transport or a different bit count.
  expect(displayPresentationPlan(capability, true)).toMatchObject({ mode: 'float16', bits: 16 })
  expect(displayPresentationPlan(capability, true).reportedBitsPerChannel).toBe(10)
  // A 10-bit SDR panel alone still never upgrades the plan.
  expect(displayPresentationPlan({ hdrSupported: false, bitsPerChannel: 10 }, false).mode).toBe('sdr8')
  expect(Object.isFrozen(displayPresentationPlan(capability, false))).toBe(true)
})

test('compositor-owned surfaces stay tagged sRGB even on a wide-gamut host', () => {
  const wide = displayPresentationPlan({ colorSpace: 'display-p3' }, false)
  expect(displaySurfaceColorSpace('srgb-encoded', wide)).toBe('srgb')
  expect(displaySurfaceColorSpace('srgb-encoded', wide)).toBe(SDR_SURFACE_COLOR_SPACE)
  expect(displaySurfaceColorSpace('presentation-encoded', wide)).toBe('display-p3')
  expect(displaySurfaceColorSpace('presentation-encoded', displayPresentationPlan(undefined, true))).toBe('srgb')
})

test('a rejected or unretained canvas tag fails closed to sRGB with a reason', () => {
  expect(displaySurfaceOutcome({ requested: 'srgb', retained: 'srgb' }))
    .toEqual({ space: 'srgb', fallback: null })
  // No probe available: keep the request instead of silently changing it.
  expect(displaySurfaceOutcome({ requested: 'display-p3', retained: undefined }))
    .toEqual({ space: 'display-p3', fallback: null })
  expect(displaySurfaceOutcome({ requested: 'display-p3', retained: 'display-p3' }))
    .toEqual({ space: 'display-p3', fallback: null })
  expect(displaySurfaceOutcome({ requested: 'display-p3', retained: 'srgb' }))
    .toEqual({ space: 'srgb', fallback: 'display-surface:color-space-rejected' })
  expect(displaySurfaceOutcome({ requested: 'display-p3', retained: 'display-p3', rejected: true }))
    .toEqual({ space: 'srgb', fallback: 'display-surface:color-space-rejected' })
  expect(displaySurfaceOutcome({ requested: 'srgb', retained: 'display-p3' }))
    .toEqual({ space: 'srgb', fallback: 'display-surface:color-space-rejected' })
})

test('diagnostic codes stay bounded scalars', () => {
  expect(displayPresentationModeCode).toEqual({ sdr8: 1, float16: 2 })
  expect(displaySurfaceSpaceCode).toEqual({ srgb: 1, 'display-p3': 2 })
  expect(Object.isFrozen(displayPresentationModeCode)).toBe(true)
  expect(Object.isFrozen(displaySurfaceSpaceCode)).toBe(true)
})