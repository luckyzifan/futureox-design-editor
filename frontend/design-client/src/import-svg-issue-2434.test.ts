// Browser comparison is a color-math control, not a native Sketch or Figma run.
// @ts-expect-error jsdom is the installed CPU XML test host.
import { JSDOM } from 'jsdom'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { importSvg } from './import-svg'
import { svgSource } from './export'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { validateDocument, type DesignDocument } from './model'

const host = new JSDOM('')
beforeAll(() => {
  vi.stubGlobal('DOMParser', host.window.DOMParser)
  vi.stubGlobal('document', host.window.document)
})
afterAll(() => {
  host.window.close()
  vi.unstubAllGlobals()
})

const source = (defs: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100" viewBox="0 0 160 100">${defs}<rect width="160" height="100" fill="url(#a)"/></svg>`
const linear = '<defs><linearGradient id="a" x1="0%" y1="0%" x2="100%" y2="100%">' +
  '<stop stop-color="#ff8800"/><stop offset=".5" stop-color="#2da869" stop-opacity=".55"/>' +
  '<stop offset="1" stop-color="#009aff"/></linearGradient></defs>'
const radial = '<defs><radialGradient id="a">' +
  '<stop stop-color="#ff8800"/><stop offset=".5" stop-color="#2da869" stop-opacity=".55"/>' +
  '<stop offset="1" stop-color="#009aff"/></radialGradient></defs>'

function imported(markup: string) {
  const document = validateDocument(importSvg(markup, 'gradient.svg').document)
  const shape = Object.values(document.nodes).find(node => node.kind === 'rectangle')!
  return { document, shape }
}

function render(document: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    return engine.render_rgba(JSON.stringify({
      pageId: document.pages[0].id, width: 160, height: 100,
      view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'analytic',
    })).slice()
  } finally {
    engine.free()
  }
}

function pixel(bytes: Uint8Array, x: number, y: number) {
  const at = (y * 160 + x) * 4
  return [...bytes.slice(at, at + 4)]
}

function compare(actual: number[], expected: number[], tolerance: number) {
  actual.forEach((value, channel) =>
    expect(Math.abs(value - expected[channel]), `channel ${channel}`).toBeLessThanOrEqual(tolerance))
}

test('opaque SVG gradients keep the default interpolation marker', () => {
  const { shape } = imported(source('<defs><linearGradient id="a">' +
    '<stop stop-color="#ff8800"/><stop offset="1" stop-color="#009aff"/></linearGradient></defs>'))
  expect(shape.fills[0].colorInterpolation).toBeUndefined()
})

test.each([
  ['linear', linear],
  ['radial', radial],
] as const)('semi-transparent middle stops keep straight sRGB interpolation in %s gradients', (kind, defs) => {
  const { document, shape } = imported(source(defs))
  expect(shape.fills[0]).toMatchObject({ kind, colorInterpolation: 'rgb' })
  const restored = validateDocument(decodeDocumentBinary(encodeDocumentBinary(document)))
  expect(Object.values(restored.nodes).find(node => node.kind === 'rectangle')!.fills[0].colorInterpolation)
    .toBe('rgb')
  const exported = svgSource(document, document.pages[0].id)
  expect(exported.issues).toEqual([])
  expect(exported.source).toContain('stop-opacity="0.55"')

  const fixed = render(document)
  // Independent Chromium/WebKit reference at (39,24), 1x transparent PNG.
  // This pixel sits between the first two stops where both color and alpha vary.
  const actual = pixel(fixed, 39, 24)
  if (kind === 'linear') {
    expect(actual[3]).toBeGreaterThanOrEqual(197)
    expect(actual[3]).toBeLessThanOrEqual(201)
    compare(actual, [152, 152, 52, 199], 4)
  } else {
    expect(actual[3]).toBeGreaterThan(0)
  }

  // Negative control: the premultiplied interpolation used before the fix is
  // the large color shift reported in this issue.
  const legacy = structuredClone(document)
  delete Object.values(legacy.nodes).find(node => node.kind === 'rectangle')!.fills[0].colorInterpolation
  const oldBytes = render(legacy)
  let shifted = 0
  for (let at = 0; at < fixed.length; at += 4) {
    const premultiplied = [0, 1, 2].map(channel => fixed[at + channel] * fixed[at + 3] / 255)
    const legacyPremultiplied = [0, 1, 2].map(channel => oldBytes[at + channel] * oldBytes[at + 3] / 255)
    if (legacyPremultiplied.some((value, channel) => Math.abs(value - premultiplied[channel]) > 8)) shifted++
  }
  expect(shifted).toBeGreaterThan(1000)
  if (kind === 'linear') {
    const old = pixel(oldBytes, 39, 24)
    expect(old[0]).toBeGreaterThan(176)
    expect(old[1]).toBeGreaterThan(140)
    expect(old[2]).toBeLessThan(45)
  }
})
