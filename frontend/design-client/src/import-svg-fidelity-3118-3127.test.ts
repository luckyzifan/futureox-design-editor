import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import { importSvg } from './import-svg'
import { validateDocument, type DesignDocument } from './model'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { importWarningText } from './ImportNotice'

const NOTO_FONT = new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function renderRgba(doc: DesignDocument, width: number, height: number, loadFont = false): Uint8Array {
  const engine = new VectorEngine()
  try {
    if (loadFont) engine.load_font(NOTO_FONT)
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

function runWithBothParsers(fn: (parserMode: 'worker-xmldom' | 'jsdom') => void) {
  // 1. Offline desktop Worker XML parser (@xmldom/xmldom) path
  vi.stubGlobal('DOMParser', undefined)
  fn('worker-xmldom')
  // 2. Browser / JSDOM DOMParser path
  const dom = new JSDOM('')
  vi.stubGlobal('DOMParser', dom.window.DOMParser)
  vi.stubGlobal('document', dom.window.document)
  try {
    fn('jsdom')
  } finally {
    vi.unstubAllGlobals()
    dom.window.close()
  }
}

describe('#3118: SVG open <path> and <polyline> preserve fill without closing stroke topology', () => {
  test('open <polyline> and open <path> fill red at (30,30) while keeping open stroke unclosed', () => {
    runWithBothParsers(() => {
      const polylineSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <polyline points="20,20 60,20 60,60 20,60" fill="#ff0000"/>
      </svg>`
      const pathSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <path d="M20 20 L60 20 L60 60 L20 60" fill="#ff0000"/>
      </svg>`

      for (const source of [polylineSvg, pathSvg]) {
        const res = importSvg(source)
        expect(res.warnings).toEqual([])
        const doc = validateDocument(res.document)
        const rgba = renderRgba(doc, 100, 100)
        expect(pixelAt(rgba, 100, 30, 30)).toEqual([255, 0, 0, 255])
        expect(pixelAt(rgba, 100, 10, 10)).toEqual([0, 0, 0, 0])

        // Verify .fd binary roundtrip preserves fill.
        const decoded = validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
        expect(pixelAt(renderRgba(decoded, 100, 100), 100, 30, 30)).toEqual([255, 0, 0, 255])
      }

      // Open polyline with BOTH fill and stroke: interior is red, top edge (40, 20) is blue stroke,
      // while the open left closing edge (18, 40) has NO stroke!
      const fillAndStroke = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <polyline points="20,20 60,20 60,60 20,60" fill="#ff0000" stroke="#0000ff" stroke-width="6"/>
      </svg>`
      const fsDoc = validateDocument(importSvg(fillAndStroke).document)
      const fsRgba = renderRgba(fsDoc, 100, 100)
      expect(pixelAt(fsRgba, 100, 40, 40)).toEqual([255, 0, 0, 255])
      expect(pixelAt(fsRgba, 100, 40, 19)).toEqual([0, 0, 255, 255])
      expect(pixelAt(fsRgba, 100, 18, 40)).toEqual([0, 0, 0, 0])
      expect(pixelAt(fsRgba, 100, 22, 40)).toEqual([255, 0, 0, 255])
    })
  })
})

describe('#3119: valid nested <svg> viewports import with coordinate mapping, preserveAspectRatio, and clipping', () => {
  test('nested <svg x="20" y="20" width="40" height="40" viewBox="0 0 10 10"> matches Inkscape pixels', () => {
    runWithBothParsers(() => {
      const nestedSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <svg x="20" y="20" width="40" height="40" viewBox="0 0 10 10">
          <rect width="10" height="10" fill="#ff0000"/>
        </svg>
      </svg>`
      const res = importSvg(nestedSvg)
      expect(res.warnings).toEqual([])
      const doc = validateDocument(res.document)
      const rgba = renderRgba(doc, 100, 100)
      expect(pixelAt(rgba, 100, 30, 30)).toEqual([255, 0, 0, 255])
      expect(pixelAt(rgba, 100, 70, 30)).toEqual([0, 0, 0, 0])

      // Non-uniform preserveAspectRatio="none" + default overflow clipping
      const nonUniformClipped = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <svg x="10" y="20" width="80" height="40" viewBox="0 0 10 10" preserveAspectRatio="none">
          <rect x="-5" y="-5" width="20" height="20" fill="#00ff00"/>
        </svg>
      </svg>`
      const doc2 = validateDocument(importSvg(nonUniformClipped).document)
      const rgba2 = renderRgba(doc2, 100, 100)
      expect(pixelAt(rgba2, 100, 50, 40)).toEqual([0, 255, 0, 255])
      expect(pixelAt(rgba2, 100, 85, 55)).toEqual([0, 255, 0, 255])
      expect(pixelAt(rgba2, 100, 5, 40)).toEqual([0, 0, 0, 0])
      expect(pixelAt(rgba2, 100, 50, 65)).toEqual([0, 0, 0, 0])
    })
  })
})

describe('#3120: local vector <pattern> tiling imports with exact repeat period and clipping', () => {
  test('userSpaceOnUse pattern repeats red/transparent/red at (25,30), (35,30), (45,30)', () => {
    runWithBothParsers(() => {
      const patSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <defs>
          <pattern id="p" width="20" height="20" patternUnits="userSpaceOnUse">
            <rect width="10" height="20" fill="#ff0000"/>
          </pattern>
        </defs>
        <rect x="20" y="20" width="60" height="60" fill="url(#p)"/>
      </svg>`
      const res = importSvg(patSvg)
      expect(res.warnings).toEqual([])
      const doc = validateDocument(res.document)
      const rgba = renderRgba(doc, 100, 100)
      expect(pixelAt(rgba, 100, 25, 30)).toEqual([255, 0, 0, 255])
      expect(pixelAt(rgba, 100, 35, 30)).toEqual([0, 0, 0, 0])
      expect(pixelAt(rgba, 100, 45, 30)).toEqual([255, 0, 0, 255])
      // Outside the target rect [20..80]×[20..80], pattern is clipped cleanly:
      expect(pixelAt(rgba, 100, 5, 30)).toEqual([0, 0, 0, 0])
      expect(pixelAt(rgba, 100, 85, 30)).toEqual([0, 0, 0, 0])

      // Also verify objectBoundingBox default patternUnits & cycle guard!
      const obbPat = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <defs>
          <pattern id="p2" width="0.5" height="0.5">
            <rect width="15" height="30" fill="#0000ff"/>
          </pattern>
        </defs>
        <rect x="20" y="20" width="60" height="60" fill="url(#p2)"/>
      </svg>`
      const obbRgba = renderRgba(validateDocument(importSvg(obbPat).document), 100, 100)
      expect(pixelAt(obbRgba, 100, 25, 30)).toEqual([0, 0, 255, 255])
      expect(pixelAt(obbRgba, 100, 40, 30)).toEqual([0, 0, 0, 0])
      expect(pixelAt(obbRgba, 100, 55, 30)).toEqual([0, 0, 255, 255])

      // Self-referencing pattern must fail closed.
      const cyclicPat = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
        <defs><pattern id="cyc" width="10" height="10" patternUnits="userSpaceOnUse"><rect width="10" height="10" fill="url(#cyc)"/></pattern></defs>
        <rect width="20" height="20" fill="url(#cyc)"/>
      </svg>`
      expect(() => importSvg(cyclicPat)).toThrow(/循环/)
    })
  })
})

describe('#3124: SVG paint-order="stroke fill" renders fill over inner stroke half', () => {
  test('paint-order="stroke fill" renders red at (22,44), blue at (16,44), red at (48,44); default renders blue at (22,44)', () => {
    runWithBothParsers(() => {
      const strokeFirst = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <rect x="20" y="20" width="50" height="50" fill="#ff0000" stroke="#0000ff" stroke-width="12" paint-order="stroke fill"/>
      </svg>`
      const res = importSvg(strokeFirst)
      expect(res.warnings).toEqual([])
      const doc = validateDocument(res.document)
      const rgba = renderRgba(doc, 100, 100)
      expect(pixelAt(rgba, 100, 22, 44)).toEqual([255, 0, 0, 255])
      expect(pixelAt(rgba, 100, 16, 44)).toEqual([0, 0, 255, 255])
      expect(pixelAt(rgba, 100, 48, 44)).toEqual([255, 0, 0, 255])

      // Negative control: default paint-order (fill stroke) leaves blue stroke covering (22,44).
      const fillFirst = strokeFirst.replace(' paint-order="stroke fill"', '')
      const rgbaDefault = renderRgba(validateDocument(importSvg(fillFirst).document), 100, 100)
      expect(pixelAt(rgbaDefault, 100, 22, 44)).toEqual([0, 0, 255, 255])
      expect(pixelAt(rgbaDefault, 100, 16, 44)).toEqual([0, 0, 255, 255])
      expect(pixelAt(rgbaDefault, 100, 48, 44)).toEqual([255, 0, 0, 255])
    })
  })
})

describe('#3125: vector-effect="non-scaling-stroke" preserves screen stroke width under transforms', () => {
  test('scale(2) with 8px non-scaling-stroke renders transparent at (25,34) and red at (25,40)', () => {
    runWithBothParsers(() => {
      const nonScaling = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <g transform="scale(2)"><path d="M5 20 H42" stroke="#ff0000" stroke-width="8" vector-effect="non-scaling-stroke"/></g>
      </svg>`
      const res = importSvg(nonScaling)
      expect(res.warnings).toEqual([])
      const doc = validateDocument(res.document)
      const rgba = renderRgba(doc, 100, 100)
      expect(pixelAt(rgba, 100, 25, 34)).toEqual([0, 0, 0, 0])
      expect(pixelAt(rgba, 100, 25, 40)).toEqual([255, 0, 0, 255])

      // Negative control without vector-effect: 8px × 2 = 16px stroke covers y in [32..48], so (25,34) is red.
      const scaling = nonScaling.replace(' vector-effect="non-scaling-stroke"', '')
      const rgbaScaling = renderRgba(validateDocument(importSvg(scaling).document), 100, 100)
      expect(pixelAt(rgbaScaling, 100, 25, 34)).toEqual([255, 0, 0, 255])
      expect(pixelAt(rgbaScaling, 100, 25, 40)).toEqual([255, 0, 0, 255])

      // Non-uniform scale(2, 4): baked screen-space stroke keeps exact 8px vertical stroke width (half=4 -> [76..84])!
      const nonUniform = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <g transform="scale(2, 4)"><path d="M5 20 H42" stroke="#ff0000" stroke-width="8" vector-effect="non-scaling-stroke"/></g>
      </svg>`
      const nuRgba = renderRgba(validateDocument(importSvg(nonUniform).document), 100, 100)
      expect(pixelAt(nuRgba, 100, 25, 80)).toEqual([255, 0, 0, 255])
      expect(pixelAt(nuRgba, 100, 25, 74)).toEqual([0, 0, 0, 0])
    })
  })
})

describe('#3126: custom <marker> preserves marker-mid and custom marker colors/geometry', () => {
  test('marker-mid circle and custom red marker-end rect render opaque red at (61,17)', () => {
    runWithBothParsers(() => {
      const midMarkerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <defs><marker id="m" markerWidth="6" markerHeight="6" refX="3" refY="3"><circle cx="3" cy="3" r="2.5" fill="#ff0000"/></marker></defs>
        <path d="M20 20 L60 20 L60 60" fill="none" stroke="#0000ff" stroke-width="3" marker-mid="url(#m)"/>
      </svg>`
      const resMid = importSvg(midMarkerSvg)
      expect(resMid.warnings).toEqual([])
      const docMid = validateDocument(resMid.document)
      const rgbaMid = renderRgba(docMid, 100, 100)
      expect(pixelAt(rgbaMid, 100, 61, 17)).toEqual([255, 0, 0, 255])
      // Main blue stroke still rendered along path away from marker:
      expect(pixelAt(rgbaMid, 100, 30, 20)).toEqual([0, 0, 255, 255])

      const endRectMarkerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
        <defs><marker id="m" markerWidth="6" markerHeight="6" refX="3" refY="3"><rect x="0" y="0" width="6" height="6" fill="#ff0000"/></marker></defs>
        <path d="M20 20 L60 20" fill="none" stroke="#0000ff" stroke-width="3" marker-end="url(#m)"/>
      </svg>`
      const resEnd = importSvg(endRectMarkerSvg)
      expect(resEnd.warnings).toEqual([])
      const docEnd = validateDocument(resEnd.document)
      const rgbaEnd = renderRgba(docEnd, 100, 100)
      expect(pixelAt(rgbaEnd, 100, 61, 17)).toEqual([255, 0, 0, 255])
      expect(pixelAt(rgbaEnd, 100, 30, 20)).toEqual([0, 0, 255, 255])
    })
  })
})

describe('#3127: SVG <textPath> imports as editable native textPath with visible rendered glyphs', () => {
  test('<textPath href="#p">HELLO</textPath> preserves text, textPath binding, and renders red glyphs', () => {
    runWithBothParsers(() => {
      const textPathSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
        <defs><path id="p" d="M10 48 H95"/></defs>
        <text font-size="16" fill="red"><textPath href="#p">HELLO</textPath></text>
      </svg>`
      const res = importSvg(textPathSvg)
      expect(res.warnings).toEqual([])
      const doc = validateDocument(res.document)
      const textNode = Object.values(doc.nodes).find(n => n.kind === 'text')!
      expect(textNode).toBeDefined()
      expect(textNode.text).toBe('HELLO')
      expect(textNode.textPath).toBeDefined()
      expect(textNode.textPath!.network.vertices.length).toBeGreaterThanOrEqual(2)
      expect(textNode.width).toBeCloseTo(85, 6)

      const rgba = renderRgba(doc, 100, 100, true)
      let redOpaquePixels = 0
      for (let i = 0; i < rgba.length; i += 4) {
        if (rgba[i + 3] > 64 && rgba[i] > 180 && rgba[i + 1] < 60 && rgba[i + 2] < 60) {
          redOpaquePixels++
        }
      }
      expect(redOpaquePixels).toBeGreaterThan(100)

      // Also verify startOffset="50%" + text-anchor="middle" + nested <tspan> + xlink:href
      const centeredTp = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="120" height="100">
        <defs><path id="curve" d="M10 60 Q60 20 110 60"/></defs>
        <text font-size="14" fill="#0000ff" text-anchor="middle">
          <textPath xlink:href="#curve" startOffset="50%">HI <tspan font-weight="bold" fill="#ff0000">ARC</tspan></textPath>
        </text>
      </svg>`
      const resCentered = importSvg(centeredTp)
      expect(resCentered.warnings).toEqual([])
      const centeredDoc = validateDocument(resCentered.document)
      const centeredNode = Object.values(centeredDoc.nodes).find(n => n.kind === 'text')!
      expect(centeredNode.text).toBe('HI ARC')
      expect(centeredNode.textPath?.offset).toBeCloseTo(0, 6)
      expect(centeredNode.textRuns?.some(r => r.weight === 700 && r.color === '#ff0000')).toBe(true)
      const centeredRgba = renderRgba(centeredDoc, 120, 100, true)
      let visibleCount = 0
      for (let i = 3; i < centeredRgba.length; i += 4) if (centeredRgba[i] > 64) visibleCount++
      expect(visibleCount).toBeGreaterThan(80)
    })
  })

  test('new PDF/SVG warnings localize cleanly to English without leaked CJK', () => {
    const warnings = [
      'PDF 中未支持的混合模式已回退为正常叠加',
      'PDF 中未支持的图案平铺填充未完整转换',
      'PDF 中部分可见批注未完整转换',
      'SVG textPath 引用包含多段路径，已仅沿首段连续路径排布文字',
      'SVG pattern 平铺数量超出上限，已跳过该图案填充',
      'SVG vector-effect=non-rotation 暂不支持无损导入，已按普通缩放描边保留',
      'SVG textPath 路径引用 #missing 无效或为空，已跳过',
    ]
    for (const w of warnings) {
      const en = importWarningText(w, 'en')
      expect(en, w).not.toBe(w)
      expect(en, w).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
})
