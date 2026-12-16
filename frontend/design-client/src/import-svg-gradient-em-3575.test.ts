import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is the installed CPU XML test host.
import { JSDOM } from 'jsdom'
import { importSvg } from './import-svg'
import { validateDocument, type DesignDocument } from './model'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { VectorEngine } from './generated/design-kernel/design_kernel'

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

function imported(markup: string) {
  const document = validateDocument(importSvg(markup).document)
  const shape = Object.values(document.nodes).find(node => node.kind === 'rectangle')!
  return { document, fill: shape.fills[0] }
}

function renderRgba(doc: DesignDocument): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width: 128,
      height: 128,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'analytic',
    })).slice()
  } finally {
    engine.free()
  }
}

function gradientSvg(
  fontSize: number,
  mode: 'attribute' | 'inline',
  axis: 'horizontal' | 'vertical',
  em: boolean,
) {
  const rootFont = mode === 'attribute' ? `font-size="${fontSize}px"` : `style="font-size:${fontSize}px"`
  const first = em ? '1em' : String(fontSize)
  const second = em ? '3em' : String(fontSize * 3)
  const coordinates = axis === 'horizontal'
    ? `x1="${first}" y1="0" x2="${second}" y2="0"`
    : `x1="0" y1="${first}" x2="0" y2="${second}"`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" ${rootFont}>
    <defs>
      <linearGradient id="g" gradientUnits="userSpaceOnUse" ${coordinates}>
        <stop offset="0" stop-color="#0050e0"/>
        <stop offset="1" stop-color="#ffd040"/>
      </linearGradient>
    </defs>
    <rect width="128" height="128" fill="url(#g)"/>
  </svg>`
}

describe('#3575: userSpaceOnUse gradient em coordinates resolve against the root SVG font size', () => {
  const matrix = ([16, 24, 32] as const).flatMap(fontSize =>
    (['attribute', 'inline'] as const).flatMap(mode =>
      (['horizontal', 'vertical'] as const).map(axis => [fontSize, mode, axis] as const),
    ),
  )

  test.each(matrix)(
    'root %ipx (%s) %s em gradient coordinates equal explicit numbers',
    (fontSize, mode, axis) => {
      const em = imported(gradientSvg(fontSize, mode, axis, true))
      const numeric = imported(gradientSvg(fontSize, mode, axis, false))
      const expected = axis === 'horizontal'
        ? [fontSize / 64, 0, 0, fontSize / 64, fontSize / 128, 0]
        : [0, fontSize / 64, -fontSize / 64, 0, 0, fontSize / 128]

      expect(em.fill.kind).toBe('linear')
      expect(em.fill.transform).toEqual(expected)
      expect(numeric.fill.transform).toEqual(expected)
      expect(em.fill.transform).toEqual(numeric.fill.transform)
      expect(em.fill.stops).toEqual(numeric.fill.stops)

      if (fontSize !== 16) {
        const legacy = imported(gradientSvg(16, mode, axis, false))
        expect(em.fill.transform).not.toEqual(legacy.fill.transform)
      }

      const emPixels = renderRgba(em.document)
      expect(emPixels.length).toBe(128 * 128 * 4)
      expect(emPixels).toEqual(renderRgba(numeric.document))
      let opaque = 0
      for (let at = 3; at < emPixels.length; at += 4) if (emPixels[at] !== 0) opaque++
      expect(opaque).toBeGreaterThan(0)

      const decoded = validateDocument(decodeDocumentBinary(encodeDocumentBinary(em.document)))
      const restored = Object.values(decoded.nodes).find(node => node.kind === 'rectangle')!
      expect(restored.fills[0].transform).toEqual(expected)
      expect(restored.fills[0].stops).toEqual(numeric.fill.stops)
      expect(renderRgba(decoded)).toEqual(emPixels)
    },
  )

  test('unsupported gradient coordinate units and unknown spread modes keep explicit diagnostics', () => {
    const raw = (attributes: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" font-size="32px">
      <defs><linearGradient id="g" ${attributes}>
        <stop offset="0" stop-color="#0050e0"/><stop offset="1" stop-color="#ffd040"/>
      </linearGradient></defs>
      <rect width="128" height="128" fill="url(#g)"/>
    </svg>`
    expect(() => importSvg(raw('gradientUnits="objectBoundingBox" x1="1em"'))).toThrow(/渐变坐标/)
    expect(() => importSvg(raw('gradientUnits="userSpaceOnUse" x1="1vw"'))).toThrow(/渐变坐标/)
    expect(() => importSvg(raw('gradientUnits="userSpaceOnUse" spreadMethod="mirror" x1="1em" x2="3em"'))).toThrow(/spreadMethod/)
    const repeated = imported(`<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" font-size="16px">
      <defs><linearGradient id="g" gradientUnits="userSpaceOnUse" spreadMethod="repeat" x1="1em" x2="3em">
        <stop offset="0" stop-color="#0050e0"/><stop offset="1" stop-color="#ffd040"/>
      </linearGradient></defs><rect width="128" height="128" fill="url(#g)"/>
    </svg>`)
    expect(repeated.fill.spreadMethod).toBe('repeat')
    expect(repeated.document.schemaVersion).toBe(42)
  })
})
