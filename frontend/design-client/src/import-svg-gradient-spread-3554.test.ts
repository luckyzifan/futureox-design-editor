import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is the installed CPU XML test host.
import { JSDOM } from 'jsdom'
import { importSvg } from './import-svg'
import { Editor } from './engine'
import { validateDocument, type DesignDocument } from './model'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { svgSource } from './export'

const host = new JSDOM('')
beforeAll(() => {
  vi.stubGlobal('DOMParser', host.window.DOMParser)
  vi.stubGlobal('document', host.window.document)
})
afterAll(() => {
  host.window.close()
  vi.unstubAllGlobals()
})
afterEach(() => vi.restoreAllMocks())

const stops = '<stop offset="0" stop-color="#e22331"/><stop offset="1" stop-color="#1463d8"/>'
const svg = (gradient: string, content = '<rect id="shape" width="80" height="80" fill="url(#g)"/>') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><defs>${gradient}</defs>${content}</svg>`

function imported(source: string) {
  const document = validateDocument(importSvg(source).document)
  const nodes = Object.values(document.nodes)
  const shape = nodes.find(node => node.kind === 'rectangle')
    ?? nodes.find(node => node.fills.some(fill => fill.kind === 'linear'))!
  return { document, fill: shape.fills.find(fill => fill.kind === 'linear')! }
}

function renderRgba(doc: DesignDocument, width = 80, height = 80): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width,
      height,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'analytic',
    })).slice()
  } finally {
    engine.free()
  }
}

function pixelAt(rgba: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const i = (y * width + x) * 4
  return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

function spreadParameter(t: number, method: 'pad' | 'repeat' | 'reflect'): number {
  if (method === 'pad') return Math.min(1, Math.max(0, t))
  if (method === 'repeat') return t - Math.floor(t)
  const wrapped = t - 2 * Math.floor(t / 2)
  return wrapped > 1 ? 2 - wrapped : wrapped
}

function expectedColor(t: number, method: 'pad' | 'repeat' | 'reflect'): [number, number, number] {
  const u = spreadParameter(t, method)
  const from = [0xe2, 0x23, 0x31], to = [0x14, 0x63, 0xd8]
  return from.map((v, i) => Math.round(v + (to[i] - v) * u)) as [number, number, number]
}

function expectColor(actual: [number, number, number, number], expected: readonly number[], message: string, tolerance = 3) {
  expect(actual[3], message).toBe(255)
  for (let c = 0; c < 3; c++) expect(Math.abs(actual[c] - expected[c]), message).toBeLessThanOrEqual(tolerance)
}

const gradient = (method: string, options: { units?: 'userSpaceOnUse' | 'objectBoundingBox'; axis?: 'horizontal' | 'vertical' } = {}) => {
  const units = options.units ?? 'userSpaceOnUse'
  const axis = options.axis ?? 'horizontal'
  const user = units === 'userSpaceOnUse'
  const coordinates = axis === 'horizontal'
    ? user ? 'x1="10" y1="0" x2="30" y2="0"' : 'x1="0.125" y1="0" x2="0.375" y2="0"'
    : user ? 'x1="0" y1="10" x2="0" y2="30"' : 'x1="0" y1="0.125" x2="0" y2="0.375"'
  return `<linearGradient id="g" gradientUnits="${units}" ${coordinates}${method ? ` spreadMethod="${method}"` : ''}>${stops}</linearGradient>`
}

describe('#3554: SVG linear-gradient spreadMethod repeat / reflect', () => {
  test('imports repeat/reflect as schema 42 linear paint while pad stays the legacy default', () => {
    const pad = imported(svg(gradient('')))
    const repeat = imported(svg(gradient('repeat')))
    const reflect = imported(svg(gradient('reflect')))
    expect(pad.fill.spreadMethod).toBeUndefined()
    expect(pad.document.schemaVersion).toBe(4)
    expect(repeat.fill.spreadMethod).toBe('repeat')
    expect(reflect.fill.spreadMethod).toBe('reflect')
    expect(repeat.document.schemaVersion).toBe(42)
    expect(reflect.document.schemaVersion).toBe(42)
    expect(repeat.fill.transform).toEqual(pad.fill.transform)
    expect(reflect.fill.transform).toEqual(pad.fill.transform)
    expect(repeat.fill.stops).toEqual(pad.fill.stops)
  })

  test('inherits spreadMethod through local gradient href chains and rejects unknown/radial modes', () => {
    const inherited = imported(svg(`<linearGradient id="base" spreadMethod="reflect">${stops}</linearGradient><linearGradient id="g" href="#base"/>`))
    expect(inherited.fill.spreadMethod).toBe('reflect')
    expect(() => importSvg(svg(gradient('mirror')))).toThrow(/spreadMethod/)
    expect(() => importSvg(svg(`<radialGradient id="g" spreadMethod="repeat">${stops}</radialGradient>`))).toThrow(/径向/)
    expect(() => importSvg(svg(`<radialGradient id="g" spreadMethod="reflect">${stops}</radialGradient>`))).toThrow(/径向/)
  })

  test('repeat and reflect render the expected period and reflection pixels instead of pad', () => {
    const docs = {
      pad: imported(svg(gradient(''))).document,
      repeat: imported(svg(gradient('repeat'))).document,
      reflect: imported(svg(gradient('reflect'))).document,
    }
    const rendered = Object.fromEntries(Object.entries(docs).map(([key, doc]) => [key, renderRgba(doc)]))
    const sample = (x: number, y: number) => Object.fromEntries(
      Object.entries(rendered).map(([key, rgba]) => [key, pixelAt(rgba, 80, x, y)]),
    ) as Record<keyof typeof docs, [number, number, number, number]>
    // Pixel centers: x+0.5, period 20 starting at x=10.
    for (const [x, y] of [[34, 12], [49, 12], [12, 12], [30, 12]]) {
      const t = ((x + 0.5) - 10) / 20
      const pixels = sample(x, y)
      for (const method of ['pad', 'repeat', 'reflect'] as const) {
        expectColor(pixels[method], expectedColor(t, method), `${method} at (${x},${y})`)
      }
    }
    const at34 = sample(34, 12)
    expect(at34.repeat).not.toEqual(at34.pad)
    expect(at34.reflect).not.toEqual(at34.pad)
    expect(at34.repeat).not.toEqual(at34.reflect)
    // Period boundary x=30 (t=1.025): repeat restarts at 0.025 while pad stays at the end stop.
    expectColor(sample(30, 12).repeat, expectedColor(1.025, 'repeat'), 'repeat boundary')
    expectColor(sample(30, 12).reflect, expectedColor(1.025, 'reflect'), 'reflect boundary')
  })

  test.each(['userSpaceOnUse', 'objectBoundingBox'] as const)(
    '%s coordinates keep repeat/reflect across horizontal and vertical axes',
    units => {
      for (const method of ['repeat', 'reflect'] as const) {
        const horizontal = imported(svg(gradient(method, { units, axis: 'horizontal' })))
        const vertical = imported(svg(gradient(method, { units, axis: 'vertical' })))
        expect(horizontal.fill.spreadMethod).toBe(method)
        expect(vertical.fill.spreadMethod).toBe(method)
        const hPixels = renderRgba(horizontal.document)
        const vPixels = renderRgba(vertical.document)
        for (const [x, y] of [[12, 34], [34, 12], [49, 12], [12, 49], [5, 5]]) {
          const transposed = pixelAt(vPixels, 80, y, x)
          expect(pixelAt(hPixels, 80, x, y)[3]).toBe(transposed[3])
          expectColor(pixelAt(hPixels, 80, x, y), transposed, `${units} ${method} transposed (${x},${y})`, 1)
          const horizontalT = ((x + 0.5) - 10) / 20
          const verticalT = ((y + 0.5) - 10) / 20
          expectColor(pixelAt(hPixels, 80, x, y), expectedColor(horizontalT, method), `${units} ${method} (${x},${y})`)
          expectColor(pixelAt(vPixels, 80, x, y), expectedColor(verticalT, method), `${units} ${method} vertical (${x},${y})`)
        }
      }
    },
  )

  test('matches userSpaceOnUse and objectBoundingBox geometry and survives FD cold open', () => {
    for (const method of ['repeat', 'reflect'] as const) {
      const user = imported(svg(gradient(method, { units: 'userSpaceOnUse' })))
      const box = imported(svg(gradient(method, { units: 'objectBoundingBox' })))
      expect(user.fill.transform).toEqual(box.fill.transform)
      const pixels = renderRgba(user.document)
      const encoded = encodeDocumentBinary(user.document)
      const decoded = validateDocument(decodeDocumentBinary(encoded))
      const restored = Object.values(decoded.nodes).find(node => node.kind === 'rectangle')!
      expect(restored.fills[0].spreadMethod).toBe(method)
      expect(restored.fills[0].transform).toEqual(user.fill.transform)
      expect(decoded.schemaVersion).toBe(42)
      expect(renderRgba(decoded)).toEqual(pixels)
    }
  })

  test('SVG export preserves repeat/reflect on linear gradients', () => {
    for (const method of ['repeat', 'reflect'] as const) {
      const { document } = imported(svg(gradient(method)))
      const exported = svgSource(document, document.pages[0].id).source
      expect(exported).toContain(`spreadMethod="${method}"`)
    }
    const pad = imported(svg(gradient('')))
    expect(svgSource(pad.document, pad.document.pages[0].id).source).not.toContain('spreadMethod')
  })

  test('an edited gradient promotes the schema and survives undo and redo', () => {
    const { document } = imported(svg(gradient('')))
    const shape = Object.values(document.nodes).find(n => n.fills.some(fill => fill.kind === 'linear'))!
    const editor = new Editor(document)
    try {
      const before = editor.state.doc.schemaVersion
      editor.change('Repeat gradient', draft => {
        draft.nodes[shape.id].fills[0].spreadMethod = 'repeat'
      }, [shape.id])
      expect(editor.state.doc.schemaVersion).toBe(42)
      const oldVersion = { ...editor.state.doc, schemaVersion: 41 }
      expect(() => validateDocument(oldVersion, { pageId: document.pages[0].id, ids: [shape.id] })).toThrow(/42/)
      editor.undo()
      expect(editor.state.doc.schemaVersion).toBe(before)
      expect(editor.state.doc.nodes[shape.id].fills[0].spreadMethod).toBeUndefined()
      editor.redo()
      expect(editor.state.doc.nodes[shape.id].fills[0].spreadMethod).toBe('repeat')
      expect(editor.state.doc.schemaVersion).toBe(42)
    } finally {
      editor.dispose()
    }
  })

  test('negative control: legacy schema and non-linear paints reject spreadMethod and flip axis still differs', () => {
    const { document } = imported(svg(gradient('repeat')))
    const legacy = structuredClone(document)
    legacy.schemaVersion = 41
    expect(() => validateDocument(legacy)).toThrow(/42/)
    const radial = structuredClone(document)
    const shape = Object.values(radial.nodes).find(node => node.kind === 'rectangle')!
    shape.fills[0].kind = 'radial'
    expect(() => validateDocument(radial)).toThrow(/图层数据无效/)
    const tampered = structuredClone(document)
    tampered.nodes[shape.id].fills[0].spreadMethod = 'mirror' as never
    expect(() => validateDocument(tampered)).toThrow(/图层数据无效/)
    // A wrong-axis control gradient must not equal the horizontal repeat render.
    const wrong = imported(svg(gradient('repeat', { axis: 'vertical' }))).document
    expect(renderRgba(wrong)).not.toEqual(renderRgba(document))
  })
})
