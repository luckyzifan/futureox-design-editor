import { afterEach, describe, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import { importSvg } from './import-svg'
import { validateDocument, type DesignDocument } from './model'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { VectorEngine } from './generated/design-kernel/design_kernel'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function withDom<T>(fn: () => T): T {
  const dom = new JSDOM('')
  vi.stubGlobal('DOMParser', dom.window.DOMParser)
  vi.stubGlobal('document', dom.window.document)
  try {
    return fn()
  } finally {
    vi.unstubAllGlobals()
    dom.window.close()
  }
}

function renderRgba(doc: DesignDocument, width: number, height: number): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine
      .render_rgba(
        JSON.stringify({
          pageId: doc.pages[0].id,
          width,
          height,
          view: { x: 0, y: 0, zoom: 1 },
          transparent: true,
          grid: false,
          rasterProfile: 'analytic',
        }),
      )
      .slice()
  } finally {
    engine.free()
  }
}

function pixelAt(rgba: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const i = (y * width + x) * 4
  return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

function nonTransparent(rgba: Uint8Array): number {
  let count = 0
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 0) count += 1
  return count
}

const PURPLE: [number, number, number, number] = [78, 42, 217, 255]
const CLEAR: [number, number, number, number] = [0, 0, 0, 0]

const size = 148
const height = 108
const line = (d = 'M 24 46 L 119 46') => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${height}" viewBox="0 0 ${size} ${height}">
  <path d="${d}" fill="none" stroke="#4e2ad9" stroke-width="8"/>
</svg>`
const dashed = (attrs: string, d = 'M 24 46 L 119 46') => line(d).replace('stroke-width="8"', `stroke-width="8" ${attrs}`)
const imported = (source: string) => {
  const result = importSvg(source)
  expect(result.warnings).toEqual([])
  return validateDocument(result.document)
}

describe('#3711: legal zero-length dashes keep round/square end caps', () => {
  test('issue repro keeps the "0 12" round dash and renders eight dots at the reference pixels', () => {
    withDom(() => {
      const doc = imported(dashed('stroke-linecap="round" stroke-dasharray="0 12"'))
      const path = Object.values(doc.nodes).find(node => node.kind === 'vector')!
      expect(path.strokes[0]).toMatchObject({ width: 8, cap: 'round', dash: '0 12' })
      expect(path.strokes[0].dashOffset ?? 0).toBe(0)

      const rgba = renderRgba(doc, size, height)
      // librsvg reference for 0 12 on this 95px line: eight 8px round dots,
      // centers at x = 24, 36, …, 108, 480 non-transparent pixels.
      for (const x of [24, 36, 48, 60, 72, 84, 96, 108]) {
        expect(pixelAt(rgba, size, x, 46)).toEqual(PURPLE)
      }
      for (const x of [18, 30, 42, 54, 66, 78, 90, 102, 114]) {
        expect(pixelAt(rgba, size, x, 46)).toEqual(CLEAR)
      }
      expect(pixelAt(rgba, size, 20, 42)).toEqual(CLEAR)
      expect(nonTransparent(rgba)).toBe(480)

      // FD binary persistence and reopen keep the same rendered pixels.
      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
      expect(renderRgba(reopened, size, height)).toEqual(rgba)
    })
  })

  test('square caps fill their corners and rotate with a diagonal tangent', () => {
    withDom(() => {
      const square = imported(dashed('stroke-linecap="square" stroke-dasharray="0 12"'))
      const squareRgba = renderRgba(square, size, height)
      expect(squareRgba).not.toEqual(renderRgba(imported(dashed('stroke-linecap="round" stroke-dasharray="0 12"')), size, height))
      expect(pixelAt(squareRgba, size, 24, 46)).toEqual(PURPLE)
      expect(pixelAt(squareRgba, size, 20, 42)).toEqual(PURPLE)
      expect(pixelAt(squareRgba, size, 30, 46)).toEqual(CLEAR)
      expect(nonTransparent(squareRgba)).toBe(512)

      const diagonal = imported(
        dashed('stroke-linecap="square" stroke-dasharray="0 200"', 'M 30 30 L 110 110'),
      )
      const diagonalRgba = renderRgba(diagonal, size, height)
      expect(pixelAt(diagonalRgba, size, 30, 30)).toEqual(PURPLE)
      // A rotated square excludes the axis-aligned corner pixel (26,26).
      expect(pixelAt(diagonalRgba, size, 26, 26)).toEqual(CLEAR)
    })
  })

  test('butt caps stay invisible; dashoffset shifts the dot phase', () => {
    withDom(() => {
      const butt = imported(dashed('stroke-linecap="butt" stroke-dasharray="0 12"'))
      const path = Object.values(butt.nodes).find(node => node.kind === 'vector')!
      expect(path.strokes[0].dash).toBe('0 12')
      expect(path.strokes[0].cap).toBe('butt')
      expect(nonTransparent(renderRgba(butt, size, height))).toBe(0)

      const shifted = imported(
        dashed('stroke-linecap="round" stroke-dasharray="0 12" stroke-dashoffset="3"'),
      )
      const shiftedRgba = renderRgba(shifted, size, height)
      expect(pixelAt(shiftedRgba, size, 24, 46)).toEqual(CLEAR)
      expect(pixelAt(shiftedRgba, size, 33, 46)).toEqual(PURPLE)
      expect(pixelAt(shiftedRgba, size, 39, 46)).toEqual(CLEAR)
      expect(pixelAt(shiftedRgba, size, 117, 46)).toEqual(PURPLE)
    })
  })

  test('negative controls: ordinary dashes and all-zero solid stay unchanged; invalid patterns still reject', () => {
    withDom(() => {
      const ordinary = imported(dashed('stroke-linecap="round" stroke-dasharray="8 12"'))
      const ordinaryRgba = renderRgba(ordinary, size, height)
      expect(pixelAt(ordinaryRgba, size, 28, 46)).toEqual(PURPLE)
      expect(pixelAt(ordinaryRgba, size, 36, 46)).toEqual(CLEAR)

      const zero = imported(dashed('stroke-linecap="round" stroke-dasharray="0 0"'))
      expect(pixelAt(renderRgba(zero, size, height), size, 71, 46)).toEqual(PURPLE)

      for (const dash of ['-1 12', '0 -12', '0 0.0000001']) {
        expect(() => importSvg(dashed(`stroke-linecap="round" stroke-dasharray="${dash}"`))).toThrow(/stroke-dasharray/)
      }
    })
  })
})
