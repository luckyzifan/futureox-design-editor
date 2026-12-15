import { afterEach, describe, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import { importSvg } from './import-svg'
import { validateDocument, type DesignDocument } from './model'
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

const dashOf = (doc: DesignDocument, kind: string) => {
  const node = Object.values(doc.nodes).find(n => n.kind === kind)!
  return node.strokes[0]
}

// SVG 2 §13.5.6: 100% of stroke-dasharray equals sqrt((w² + h²) / 2) in user units.
const normalizedDiagonal = (width: number, height: number) => Math.hypot(width, height) / Math.SQRT2

describe('#3473: stroke-dasharray percentages resolve against the normalized viewport diagonal', () => {
  test('issue repro: 10% 5% on a 140x20 viewBox equals 10 5 with byte-identical pixels', () => {
    withDom(() => {
      const source = (dash: string) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="20" viewBox="0 0 140 20">
          <path d="M10 10 H130" fill="none" stroke="black" stroke-width="2" stroke-dasharray="${dash}"/>
        </svg>`
      const percent = validateDocument(importSvg(source('10% 5%')).document)
      const absolute = validateDocument(importSvg(source('10 5')).document)
      expect(normalizedDiagonal(140, 20)).toBe(100)
      expect(dashOf(percent, 'vector').dash).toBe('10 5')
      expect(dashOf(absolute, 'vector').dash).toBe('10 5')
      expect(dashOf(percent, 'vector').dashOffset).toBe(dashOf(absolute, 'vector').dashOffset)
      expect(dashOf(percent, 'vector').width).toBe(dashOf(absolute, 'vector').width)

      const percentRgba = renderRgba(percent, 140, 20)
      const absoluteRgba = renderRgba(absolute, 140, 20)
      expect(percentRgba.length).toBe(140 * 20 * 4)
      expect(percentRgba).toEqual(absoluteRgba)
      let opaque = 0
      for (let i = 3; i < percentRgba.length; i += 4) if (percentRgba[i] !== 0) opaque += 1
      expect(opaque).toBeGreaterThan(0)
    })
  })

  test('mixed absolute and percentage dashes resolve token by token', () => {
    withDom(() => {
      const source = (dash: string) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="20" viewBox="0 0 140 20">
          <rect id="shape" x="10" y="10" width="120" height="0.01" fill="none" stroke="black" stroke-width="2" stroke-dasharray="${dash}"/>
        </svg>`
      expect(dashOf(validateDocument(importSvg(source('10 5%')).document), 'rectangle').dash).toBe('10 5')
      expect(dashOf(validateDocument(importSvg(source('10%, 5px, 2.5%')).document), 'rectangle').dash).toBe('10 5 2.5')
    })
  })

  test('non-square viewport uses the SVG 2 normalized diagonal, not width or height', () => {
    withDom(() => {
      const source = (dash: string, attrs = 'width="200" height="100" viewBox="0 0 200 100"') =>
        `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>
          <rect id="shape" x="10" y="10" width="120" height="0.01" fill="none" stroke="black" stroke-width="2" stroke-dasharray="${dash}"/>
        </svg>`
      const diagonal = normalizedDiagonal(200, 100)
      expect(diagonal).toBeCloseTo(158.11388300841897, 12)
      const resolved = dashOf(validateDocument(importSvg(source('10% 5%')).document), 'rectangle').dash.split(' ').map(Number)
      expect(resolved[0]).toBeCloseTo(diagonal * 0.1, 12)
      expect(resolved[1]).toBeCloseTo(diagonal * 0.05, 12)
      expect(resolved[0]).not.toBeCloseTo(20, 6)
      expect(resolved[0]).not.toBeCloseTo(10, 6)

      // Same normalized diagonal when the root omits viewBox (viewport in user units = width × height).
      const noViewBox = dashOf(
        validateDocument(importSvg(source('10% 5%', 'width="200" height="100"')).document),
        'rectangle',
      ).dash.split(' ').map(Number)
      expect(noViewBox[0]).toBeCloseTo(diagonal * 0.1, 12)
      expect(noViewBox[1]).toBeCloseTo(diagonal * 0.05, 12)

      const percentDoc = validateDocument(importSvg(source('10% 5%')).document)
      const absoluteDoc = validateDocument(importSvg(source(`${diagonal * 0.1} ${diagonal * 0.05}`)).document)
      expect(renderRgba(percentDoc, 200, 100)).toEqual(renderRgba(absoluteDoc, 200, 100))
    })
  })

  test('nested viewport percentages use the nested viewBox diagonal', () => {
    withDom(() => {
      const doc = validateDocument(
        importSvg(
          `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="20" viewBox="0 0 140 20">
            <svg x="0" y="0" width="140" height="20" viewBox="0 0 20 20">
              <rect id="shape" x="0" y="0" width="20" height="0.01" fill="none" stroke="black" stroke-width="1" stroke-dasharray="10% 5%"/>
            </svg>
          </svg>`,
        ).document,
      )
      expect(dashOf(doc, 'rectangle').dash).toBe('2 1')
    })
  })

  test('percentage dashoffset keeps its diagonal base and pathLength still scales resolved dashes', () => {
    withDom(() => {
      const doc = validateDocument(
        importSvg(
          `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="20" viewBox="0 0 140 20">
            <path id="shape" d="M10 10 H130" pathLength="60" fill="none" stroke="black" stroke-width="2"
                  stroke-dasharray="10% 5%" stroke-dashoffset="3%"/>
          </svg>`,
        ).document,
      )
      // Path is 120 user units; pathLength 60 scales dashes and offset by 2 after percent resolution.
      expect(dashOf(doc, 'vector').dash).toBe('20 10')
      expect(dashOf(doc, 'vector').dashOffset).toBeCloseTo(6, 12)
    })
  })
})
