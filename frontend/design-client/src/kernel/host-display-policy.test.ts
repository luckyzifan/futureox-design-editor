import { installDom } from '../test-dom'
import { expect, test, vi } from 'vitest'
import {
  cssDisplaySignals,
  displayCapabilityLabel,
  displayQueries,
  displayPresentation,
  hdrCompositingSetting,
  hostDisplayCapability,
  hostHdrDisplay,
} from './host-display-policy'

test('the HDR display bit is off by default and the host launch bit wins over dev overrides', () => {
  // No host statement, no override: SDR byte display stays the default.
  expect(hdrCompositingSetting({ hostRenderPolicy: undefined, buildFlag: undefined, storedFlag: null })).toBe(false)
  expect(hdrCompositingSetting({ hostRenderPolicy: {}, buildFlag: '0', storedFlag: null })).toBe(false)
  // Web/older hosts keep the documented dev chain.
  expect(hdrCompositingSetting({ hostRenderPolicy: {}, buildFlag: '1', storedFlag: null })).toBe(true)
  expect(hdrCompositingSetting({ hostRenderPolicy: {}, buildFlag: undefined, storedFlag: '1' })).toBe(true)
  // A host bit is authoritative in both directions.
  expect(hdrCompositingSetting({ hostRenderPolicy: { hdrDisplay: true }, buildFlag: '0', storedFlag: null })).toBe(true)
  expect(hdrCompositingSetting({ hostRenderPolicy: { hdrDisplay: false }, buildFlag: '1', storedFlag: '1' })).toBe(false)
})

test('unknown host or build values fail closed instead of enabling float display', () => {
  for (const value of ['1', 'true', 1, null, {}] as const)
    expect(hostHdrDisplay({ hdrDisplay: value })).toBe(false)
  expect(hostHdrDisplay({ hdrDisplay: true })).toBe(true)
  expect(hostHdrDisplay({ hdrDisplay: false })).toBe(false)
  expect(hostHdrDisplay({ cpuOnly: false })).toBeUndefined()
  expect(hostHdrDisplay(null)).toBeUndefined()
  expect(hostHdrDisplay('hdr')).toBeUndefined()
  for (const buildFlag of ['true', 'yes', 1, true])
    expect(hdrCompositingSetting({ hostRenderPolicy: undefined, buildFlag, storedFlag: null })).toBe(false)
  // A non-boolean bridge value is a host statement of "off", not a fallback.
  expect(hdrCompositingSetting({ hostRenderPolicy: { hdrDisplay: '1' }, buildFlag: '1', storedFlag: '1' })).toBe(false)
})

test('host display capability keeps only recognized, bounded fields', () => {
  expect(hostDisplayCapability(undefined)).toBeUndefined()
  expect(hostDisplayCapability({})).toBeUndefined()
  expect(hostDisplayCapability({ colorSpace: 'rec2020' })).toBeUndefined()
  expect(hostDisplayCapability({ colorSpace: ' display-p3' })).toBeUndefined()
  expect(hostDisplayCapability({ colorSpace: 'display-p3', depthPerComponent: 0, colorDepth: 30 }))
    .toEqual({ colorSpace: 'display-p3', colorDepth: 30 })
  for (const depth of [1.5, '10', 65, Number.NaN, Infinity])
    expect(hostDisplayCapability({ depthPerComponent: depth })).toBeUndefined()
  expect(hostDisplayCapability({ colorSpace: 'srgb', depthPerComponent: 10, colorDepth: 30 }))
    .toEqual({ colorSpace: 'srgb', depthPerComponent: 10, colorDepth: 30 })
  expect(Object.isFrozen(hostDisplayCapability({ colorSpace: 'display-p3' }))).toBe(true)
})

test('probe-only capability fields are whitelisted and bounded', () => {
  const digest = 'c'.repeat(64)
  expect(hostDisplayCapability({
    hdrSupported: true,
    hdrEnabled: false,
    bitsPerChannel: 10,
    sdrWhiteNits: 203,
    iccSha256: digest,
  })).toEqual({ hdrSupported: true, hdrEnabled: false, bitsPerChannel: 10, sdrWhiteNits: 203, iccSha256: digest })
  // Booleans must be real booleans; the bridge never coerces truthy strings.
  expect(hostDisplayCapability({ hdrSupported: '1', hdrEnabled: 0 })).toBeUndefined()
  // Numbers stay inside the host probe bounds.
  for (const bits of [0, 65, 1.5, '10', Number.NaN]) expect(hostDisplayCapability({ bitsPerChannel: bits })).toBeUndefined()
  for (const nits of [0, 100001, 203.5, '203']) expect(hostDisplayCapability({ sdrWhiteNits: nits })).toBeUndefined()
  for (const digestValue of ['C'.repeat(64), 'c'.repeat(63), '', 7])
    expect(hostDisplayCapability({ iccSha256: digestValue })).toBeUndefined()
  // Unknown fields never survive normalization.
  expect(hostDisplayCapability({ hdrEnabled: true, monitorPath: '\\\\?\\DISPLAY1' })).toEqual({ hdrEnabled: true })
})

test('wide gamut prefers the host color space and falls back to the CSS query', () => {
  expect(displayPresentation({ colorSpace: 'display-p3' }, { p3: false, high: false }))
    .toEqual({ space: 'display-p3', extendedRange: false })
  expect(displayPresentation({ colorSpace: 'srgb' }, { p3: true, high: true }))
    .toEqual({ space: 'srgb', extendedRange: true })
  expect(displayPresentation(undefined, { p3: true, high: false }))
    .toEqual({ space: 'display-p3', extendedRange: false })
  expect(displayPresentation(undefined, { p3: false, high: true }))
    .toEqual({ space: 'srgb', extendedRange: true })
})

test('extended range stays on the CSS signal; host bit depth is advisory only', () => {
  // Electron reports per-component depth for SDR panels too, so it must not
  // become an HDR gate (that is #2008 work and would change macOS behavior).
  expect(displayPresentation({ depthPerComponent: 8 }, { p3: false, high: true }).extendedRange).toBe(true)
  expect(displayPresentation({ depthPerComponent: 10 }, { p3: false, high: true }).extendedRange).toBe(true)
  expect(displayPresentation({ depthPerComponent: 10 }, { p3: false, high: false }).extendedRange).toBe(false)
  expect(Object.isFrozen(displayPresentation(undefined, { p3: false, high: false }))).toBe(true)
})

test('the presentation identity keeps the legacy CSS label without host data', () => {
  expect(displayCapabilityLabel(undefined, { p3: true, high: true })).toBe('p3/high')
  expect(displayCapabilityLabel(undefined, { p3: false, high: false })).toBe('srgb/standard')
  expect(displayCapabilityLabel({ colorSpace: 'srgb' }, { p3: true, high: false })).toBe('srgb/standard')
  expect(displayCapabilityLabel({ colorSpace: 'display-p3' }, { p3: false, high: true })).toBe('p3/high')
  expect(displayCapabilityLabel({ colorSpace: 'display-p3', depthPerComponent: 10 }, { p3: true, high: true }))
    .toBe('p3/high')
})

test('camera snapshots reuse live media queries without caching display answers across hosts', () => {
  const gamut = { matches: false }, range = { matches: false }
  const matchMedia = vi.fn((query: string) => query.includes('color-gamut') ? gamut : range)
  const dom = installDom(['window'])
  try {
    dom.window.matchMedia = matchMedia
    const subscribed = displayQueries()
    expect(cssDisplaySignals()).toEqual({ p3: false, high: false })
    gamut.matches = true
    for (let i = 0; i < 100; i++) expect(cssDisplaySignals()).toEqual({ p3: true, high: false })
    range.matches = true
    expect(cssDisplaySignals()).toEqual({ p3: true, high: true })
    expect(displayQueries()).toBe(subscribed)
    expect(matchMedia).toHaveBeenCalledTimes(2)
    dom.window.matchMedia = matchMedia.bind(dom.window)
    expect(displayQueries()).not.toBe(subscribed)
    expect(matchMedia).toHaveBeenCalledTimes(4)
    delete dom.window.matchMedia
    expect(cssDisplaySignals()).toEqual({ p3: false, high: false })
  } finally { dom.window.close(); vi.unstubAllGlobals() }
})
