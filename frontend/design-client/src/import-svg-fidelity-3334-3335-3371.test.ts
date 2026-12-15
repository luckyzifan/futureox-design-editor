import { afterEach, describe, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import { importSvg } from './import-svg'
import { validateDocument, type DesignDocument } from './model'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { encodePngDataUri } from './png-rgba'
import { importWarningText } from './ImportNotice'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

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

const svgDoc = (width: number, height: number, content: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${content}</svg>`

describe('#3334: symbol/use viewport clipping honors overflow', () => {
  const repro = `<svg xmlns="http://www.w3.org/2000/svg" width="157" height="131" viewBox="0 0 157 131">
    <rect width="157" height="131" fill="#f2e9da"/>
    <defs>
      <symbol id="unit" viewBox="-25 17 62 40"
              preserveAspectRatio="xMinYMin slice" overflow="hidden">
        <rect x="-25" y="17" width="62" height="40" fill="#1e78d6"/>
        <rect x="-21" y="22" width="16" height="11" fill="#dc2541"/>
        <rect x="10" y="35" width="20" height="14" fill="#ab8723"/>
      </symbol>
    </defs>
    <g transform="translate(7 5)">
      <use x="17" y="21" width="38" height="81" href="#unit"/>
    </g>
  </svg>`

  test('slice + overflow=hidden clips drawing to the use viewport; overflow=visible keeps it and translate(x y) is preserved', () => {
    withDom(() => {
      const res = importSvg(repro)
      expect(res.warnings).toEqual([])
      const rgba = renderRgba(validateDocument(res.document), 157, 131)
      // Viewport is x∈[24,62), y∈[26,107). (66,50) is 4px right of it.
      expect(pixelAt(rgba, 157, 66, 50)).toEqual([242, 233, 218, 255])
      expect(pixelAt(rgba, 157, 120, 60)).toEqual([242, 233, 218, 255])
      expect(pixelAt(rgba, 157, 23, 50)).toEqual([242, 233, 218, 255])
      expect(pixelAt(rgba, 157, 50, 108)).toEqual([242, 233, 218, 255])
      // Inside the viewport: blue background and the translated red rect.
      expect(pixelAt(rgba, 157, 60, 100)).toEqual([30, 120, 214, 255])
      expect(pixelAt(rgba, 157, 40, 45)).toEqual([220, 37, 65, 255])

      // Explicit overflow=visible draws outside the viewport (not a page-level clip).
      const visibleRes = importSvg(repro.replace('overflow="hidden"', 'overflow="visible"'))
      expect(visibleRes.warnings).toEqual([])
      const visibleRgba = renderRgba(validateDocument(visibleRes.document), 157, 131)
      expect(pixelAt(visibleRgba, 157, 66, 50)).toEqual([30, 120, 214, 255])
      expect(pixelAt(visibleRgba, 157, 120, 60)).toEqual([30, 120, 214, 255])
      // The use viewport still leaves the background to the left of it.
      expect(pixelAt(visibleRgba, 157, 23, 50)).toEqual([242, 233, 218, 255])
    })
  })

  test('meet/none alignments and use translations remain positioned correctly; default symbol overflow clips', () => {
    withDom(() => {
      const symbol = (preserve: string, overflow = '') =>
        `<rect width="60" height="40" fill="#f2e9da"/>
        <defs><symbol id="u" viewBox="0 0 10 10" preserveAspectRatio="${preserve}"${overflow ? ` overflow="${overflow}"` : ''}>
          <rect width="10" height="10" fill="#1e78d6"/>
        </symbol></defs><use href="#u" x="0" y="0" width="40" height="20"/>`

      // xMaxYMax meet: 20x20 content anchored to the right edge of the 40-wide viewport.
      const meet = validateDocument(importSvg(svgDoc(60, 40, symbol('xMaxYMax meet', 'hidden'))).document)
      const meetRgba = renderRgba(meet, 60, 40)
      expect(pixelAt(meetRgba, 60, 30, 10)).toEqual([30, 120, 214, 255])
      expect(pixelAt(meetRgba, 60, 5, 10)).toEqual([242, 233, 218, 255])
      expect(pixelAt(meetRgba, 60, 30, 30)).toEqual([242, 233, 218, 255])

      // none stretches the 10x10 viewBox over the 40x20 viewport rect only.
      const none = validateDocument(importSvg(svgDoc(60, 40, symbol('none', 'hidden'))).document)
      const noneRgba = renderRgba(none, 60, 40)
      expect(pixelAt(noneRgba, 60, 5, 10)).toEqual([30, 120, 214, 255])
      expect(pixelAt(noneRgba, 60, 35, 18)).toEqual([30, 120, 214, 255])
      expect(pixelAt(noneRgba, 60, 45, 10)).toEqual([242, 233, 218, 255])

      // use x/y translation places the symbol viewport.
      const translated = validateDocument(
        importSvg(svgDoc(60, 40, symbol('none', 'hidden').replace('x="0" y="0"', 'x="10" y="5"'))).document,
      )
      const translatedRgba = renderRgba(translated, 60, 40)
      expect(pixelAt(translatedRgba, 60, 15, 10)).toEqual([30, 120, 214, 255])
      expect(pixelAt(translatedRgba, 60, 5, 10)).toEqual([242, 233, 218, 255])
      expect(pixelAt(translatedRgba, 60, 45, 20)).toEqual([30, 120, 214, 255])

      // Symbol overflow defaults to hidden: a child extending past the viewBox is clipped.
      const overflowDefault = `<rect width="60" height="40" fill="#f2e9da"/>
        <defs><symbol id="wide" viewBox="0 0 10 10"><rect x="-10" y="-10" width="30" height="30" fill="#1e78d6"/></symbol></defs>
        <use href="#wide" x="20" y="10" width="20" height="20"/>`
      const clipped = validateDocument(importSvg(svgDoc(60, 40, overflowDefault)).document)
      const clippedRgba = renderRgba(clipped, 60, 40)
      expect(pixelAt(clippedRgba, 60, 25, 15)).toEqual([30, 120, 214, 255])
      expect(pixelAt(clippedRgba, 60, 10, 15)).toEqual([242, 233, 218, 255])
      expect(pixelAt(clippedRgba, 60, 45, 15)).toEqual([242, 233, 218, 255])
      const visible = validateDocument(
        importSvg(svgDoc(60, 40, overflowDefault.replace('<symbol id="wide" viewBox="0 0 10 10">', '<symbol id="wide" viewBox="0 0 10 10" overflow="visible">'))).document,
      )
      const visibleRgba = renderRgba(visible, 60, 40)
      expect(pixelAt(visibleRgba, 60, 10, 15)).toEqual([30, 120, 214, 255])
    })
  })
})

describe('#3335: pathLength scales stroke-dasharray and stroke-dashoffset', () => {
  const dashed = (d: string, dashOffset: number, pathLength?: number) =>
    svgDoc(
      128,
      71,
      `<rect width="128" height="71" fill="#f2e9da"/>
       <path d="${d}"${pathLength === undefined ? '' : ` pathLength="${pathLength}"`}
             fill="none" stroke="#1c50bd" stroke-width="8"
             stroke-linecap="butt" stroke-dasharray="12 8" stroke-dashoffset="${dashOffset}"/>`,
    )

  const explicit = (d: string, dash: string, dashOffset: number) =>
    svgDoc(
      128,
      71,
      `<rect width="128" height="71" fill="#f2e9da"/>
       <path d="${d}" fill="none" stroke="#1c50bd" stroke-width="8"
             stroke-linecap="butt" stroke-dasharray="${dash}" stroke-dashoffset="${dashOffset}"/>`,
    )

  test('line and 90-degree polyline match explicit scaled dashes across ratios and offsets, with exact pixels', () => {
    withDom(() => {
      const shapes = [
        ['straight line', 'M12 20 L108 20'],
        ['90-degree polyline', 'M12 20 L60 20 L60 68'],
      ] as const
      for (const [, d] of shapes) {
        for (const pathLength of [24, 48, 96, 192]) {
          const ratio = 96 / pathLength
          const dash = `${12 * ratio} ${8 * ratio}`
          for (const offset of [0, 3, -3]) {
            const expectedOffset = offset * ratio
            const withPathLength = importSvg(dashed(d, offset, pathLength))
            expect(withPathLength.warnings).toEqual([])
            const doc = validateDocument(withPathLength.document)
            const path = Object.values(doc.nodes).find(node => node.kind === 'vector')!
            expect(path.strokes[0].dash).toBe(dash)
            expect(path.strokes[0].dashOffset).toBeCloseTo(expectedOffset, 12)
            // Pixel-equality against the explicit scaled control for representative
            // ratios/offsets; the full 24 combinations are covered by the exact
            // stroke declarations above.
            if (
              (d === shapes[0][1] && pathLength === 24 && offset === 0) ||
              (d === shapes[0][1] && pathLength === 48 && offset === 3) ||
              (d === shapes[1][1] && pathLength === 192 && offset === -3) ||
              (d === shapes[1][1] && pathLength === 96 && offset === 3)
            ) {
              const control = validateDocument(importSvg(explicit(d, dash, expectedOffset)).document)
              expect(renderRgba(doc, 128, 71)).toEqual(renderRgba(control, 128, 71))
            }
          }
        }
      }
    })
  }, 90_000)

  test('reproduction pixel and no-pathLength controls remain unchanged', () => {
    withDom(() => {
      const repro = validateDocument(importSvg(dashed('M12 20 L108 20', 0, 24)).document)
      const rgba = renderRgba(repro, 128, 71)
      // Scaled dashes are 48 on / 32 off along the 96px path.
      expect(pixelAt(rgba, 128, 50, 20)).toEqual([28, 80, 189, 255])
      expect(pixelAt(rgba, 128, 70, 20)).toEqual([242, 233, 218, 255])
      const reproPath = Object.values(repro.nodes).find(node => node.kind === 'vector')!
      expect(reproPath.strokes[0].dash).toBe('48 32')
      expect(reproPath.strokes[0].dashOffset).toBe(0)

      // No pathLength: original dash declaration and pixels are untouched.
      const plainRes = importSvg(dashed('M12 20 L108 20', 0))
      expect(plainRes.warnings).toEqual([])
      const plain = validateDocument(plainRes.document)
      const plainPath = Object.values(plain.nodes).find(node => node.kind === 'vector')!
      expect(plainPath.strokes[0].dash).toBe('12 8')
      const plainRgba = renderRgba(plain, 128, 71)
      expect(pixelAt(plainRgba, 128, 50, 20)).toEqual([242, 233, 218, 255])
      expect(pixelAt(plainRgba, 128, 16, 20)).toEqual([28, 80, 189, 255])
    })
  })

  test('pathLength also scales basic-shape strokes and rejects non-positive values', () => {
    withDom(() => {
      const rectSvg = (pathLength: string, dash: string) =>
        svgDoc(
          80,
          60,
          `<rect x="10" y="10" width="40" height="20" fill="none" stroke="#1c50bd"
                 stroke-width="4" pathLength="${pathLength}" stroke-dasharray="${dash}"/>`,
        )
      const scaled = validateDocument(importSvg(rectSvg('30', '4 2')).document)
      // Rect perimeter is 120; pathLength 30 scales dashes by 4.
      expect(Object.values(scaled.nodes).find(node => node.kind === 'rectangle')!.strokes[0].dash).toBe('16 8')
      const control = validateDocument(importSvg(rectSvg('120', '16 8')).document)
      expect(renderRgba(scaled, 80, 60)).toEqual(renderRgba(control, 80, 60))

      expect(() => importSvg(dashed('M12 20 L108 20', 0, 0))).toThrow(/pathLength/)
      expect(() => importSvg(dashed('M12 20 L108 20', 0, -4))).toThrow(/pathLength/)
    })
  })
})

describe('#3371: image preserveAspectRatio anchors position embedded rasters', () => {
  const quadrantPng = (() => {
    const width = 32, height = 20
    const pixels = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const color: [number, number, number, number] =
          y < 10
            ? (x < 16 ? [219, 35, 68, 255] : [34, 160, 84, 255])
            : (x < 16 ? [226, 196, 44, 255] : [42, 92, 214, 255])
        pixels.set(color, (y * width + x) * 4)
      }
    }
    return encodePngDataUri(width, height, pixels)
  })()
  const RED: [number, number, number, number] = [219, 35, 68, 255]
  const GREEN: [number, number, number, number] = [34, 160, 84, 255]
  const YELLOW: [number, number, number, number] = [226, 196, 44, 255]
  const BLUE: [number, number, number, number] = [42, 92, 214, 255]
  const BACKGROUND: [number, number, number, number] = [240, 235, 228, 255]

  const imageSvg = (attrs: string) =>
    svgDoc(
      153,
      119,
      `<rect width="153" height="119" fill="#f0ebe4"/>
       <image x="14" y="14" href="${quadrantPng}" ${attrs}/>`,
    )
  const imageFill = (doc: DesignDocument) =>
    Object.values(doc.nodes).find(node => node.fills.some(fill => fill.kind === 'image'))!.fills.find(fill => fill.kind === 'image')!

  test('xMinYMin meet places the scaled image at the top instead of centering', () => {
    withDom(() => {
      const res = importSvg(imageSvg('width="42" height="83" preserveAspectRatio="xMinYMin meet"'))
      expect(res.warnings).toEqual([])
      const doc = validateDocument(res.document)
      const fill = imageFill(doc)
      expect(fill.fit).toBe('contain')
      // 32x20 scaled by 42/32 = 1.3125 -> 42 x 26.25 at the viewport top.
      expect(fill.transform).toEqual([1, 0, 0, 26.25 / 83, 0, 0])
      const rgba = renderRgba(doc, 153, 119)
      expect(pixelAt(rgba, 153, 17, 17)).toEqual(RED)
      expect(pixelAt(rgba, 153, 50, 17)).toEqual(GREEN)
      expect(pixelAt(rgba, 153, 17, 38)).toEqual(YELLOW)
      expect(pixelAt(rgba, 153, 50, 38)).toEqual(BLUE)
      expect(pixelAt(rgba, 153, 17, 50)).toEqual(BACKGROUND)

      // Negative control: xMidYMid meet centers the image vertically.
      const centered = validateDocument(importSvg(imageSvg('width="42" height="83" preserveAspectRatio="xMidYMid meet"')).document)
      expect(imageFill(centered).transform).toBeUndefined()
      const centeredRgba = renderRgba(centered, 153, 119)
      expect(pixelAt(centeredRgba, 153, 17, 17)).toEqual(BACKGROUND)
      expect(pixelAt(centeredRgba, 153, 17, 50)).toEqual(RED)
      expect(centeredRgba).not.toEqual(rgba)
    })
  })

  test('meet anchors follow the effective horizontal and vertical axes', () => {
    withDom(() => {
      // 32x20 image in 42x20 viewport: horizontal slack 10px.
      const xMin = validateDocument(importSvg(imageSvg('width="42" height="20" preserveAspectRatio="xMinYMid meet"')).document)
      const xMax = validateDocument(importSvg(imageSvg('width="42" height="20" preserveAspectRatio="xMaxYMid meet"')).document)
      const xMinRgba = renderRgba(xMin, 153, 119)
      const xMaxRgba = renderRgba(xMax, 153, 119)
      expect(pixelAt(xMinRgba, 153, 27, 20)).toEqual(RED)
      expect(pixelAt(xMinRgba, 153, 50, 20)).toEqual(BACKGROUND)
      expect(pixelAt(xMaxRgba, 153, 17, 20)).toEqual(BACKGROUND)
      expect(pixelAt(xMaxRgba, 153, 27, 20)).toEqual(RED)
      expect(pixelAt(xMaxRgba, 153, 50, 20)).toEqual(GREEN)

      // 32x20 image in 32x42 viewport: vertical slack 22px.
      const yMin = validateDocument(importSvg(imageSvg('width="32" height="42" preserveAspectRatio="xMidYMin meet"')).document)
      const yMax = validateDocument(importSvg(imageSvg('width="32" height="42" preserveAspectRatio="xMidYMax meet"')).document)
      const yMinRgba = renderRgba(yMin, 153, 119)
      const yMaxRgba = renderRgba(yMax, 153, 119)
      expect(pixelAt(yMinRgba, 153, 20, 20)).toEqual(RED)
      expect(pixelAt(yMinRgba, 153, 20, 50)).toEqual(BACKGROUND)
      expect(pixelAt(yMaxRgba, 153, 20, 20)).toEqual(BACKGROUND)
      expect(pixelAt(yMaxRgba, 153, 20, 50)).toEqual(YELLOW)
      expect(pixelAt(yMaxRgba, 153, 20, 40)).toEqual(RED)
    })
  })

  test('slice anchors crop the wider/taller scaled image at the requested edge', () => {
    withDom(() => {
      // 32x20 in 42x83: slice scale 83/20 = 4.15, width overflows.
      const xMin = validateDocument(importSvg(imageSvg('width="42" height="83" preserveAspectRatio="xMinYMin slice"')).document)
      const xMid = validateDocument(importSvg(imageSvg('width="42" height="83" preserveAspectRatio="xMidYMid slice"')).document)
      const xMax = validateDocument(importSvg(imageSvg('width="42" height="83" preserveAspectRatio="xMaxYMid slice"')).document)
      expect(imageFill(xMin).fit).toBe('cover')
      expect(imageFill(xMin).transform).toEqual([83 / 20 * 32 / 42, 0, 0, 1, 0, 0])
      expect(imageFill(xMid).transform).toBeUndefined()
      const xMinRgba = renderRgba(xMin, 153, 119)
      const xMidRgba = renderRgba(xMid, 153, 119)
      const xMaxRgba = renderRgba(xMax, 153, 119)
      // xMin shows the left half; xMax shows the right half; centered straddles both.
      expect(pixelAt(xMinRgba, 153, 17, 17)).toEqual(RED)
      expect(pixelAt(xMinRgba, 153, 50, 17)).toEqual(RED)
      expect(pixelAt(xMinRgba, 153, 17, 70)).toEqual(YELLOW)
      expect(pixelAt(xMidRgba, 153, 17, 17)).toEqual(RED)
      expect(pixelAt(xMidRgba, 153, 50, 17)).toEqual(GREEN)
      expect(pixelAt(xMidRgba, 153, 50, 70)).toEqual(BLUE)
      expect(pixelAt(xMaxRgba, 153, 17, 17)).toEqual(GREEN)
      expect(pixelAt(xMaxRgba, 153, 17, 70)).toEqual(BLUE)

      // 32x20 in 42x20: slice scale 42/32 = 1.3125, height overflows.
      const yMin = validateDocument(importSvg(imageSvg('width="42" height="20" preserveAspectRatio="xMidYMin slice"')).document)
      const yMax = validateDocument(importSvg(imageSvg('width="42" height="20" preserveAspectRatio="xMidYMax slice"')).document)
      const yMinRgba = renderRgba(yMin, 153, 119)
      const yMaxRgba = renderRgba(yMax, 153, 119)
      expect(pixelAt(yMinRgba, 153, 45, 24)).toEqual(GREEN)
      expect(pixelAt(yMaxRgba, 153, 45, 24)).toEqual(BLUE)
      expect(pixelAt(yMinRgba, 153, 45, 18)).toEqual(GREEN)
      expect(pixelAt(yMaxRgba, 153, 45, 18)).toEqual(GREEN)
    })
  })

  test('preserveAspectRatio=none still stretches the full viewport', () => {
    withDom(() => {
      const res = importSvg(imageSvg('width="42" height="83" preserveAspectRatio="none"'))
      expect(res.warnings).toEqual([])
      const doc = validateDocument(res.document)
      const fill = imageFill(doc)
      expect(fill.fit).toBe('stretch')
      expect(fill.transform).toBeUndefined()
      const rgba = renderRgba(doc, 153, 119)
      expect(pixelAt(rgba, 153, 17, 17)).toEqual(RED)
      expect(pixelAt(rgba, 153, 50, 17)).toEqual(GREEN)
      expect(pixelAt(rgba, 153, 17, 70)).toEqual(YELLOW)
      expect(pixelAt(rgba, 153, 50, 70)).toEqual(BLUE)
    })
  })

  test('inexpressible anchor precision emits a named warning instead of silently centering', () => {
    withDom(() => {
      // 1x4096 image in a 1e7 x 0.01 viewport: the required paint transform
      // determinant (1 * 0.01 / (4096 * 1e7)) is below the editable 1e-12 limit.
      const width = 1, height = 4096
      const pixels = new Uint8Array(width * height * 4)
      for (let i = 0; i < width * height; i++) pixels.set([219, 35, 68, 255], i * 4)
      const uri = encodePngDataUri(width, height, pixels)
      const source = `<svg xmlns="http://www.w3.org/2000/svg" width="10000000" height="0.01" viewBox="0 0 10000000 0.01">
        <image x="0" y="0" width="10000000" height="0.01" preserveAspectRatio="xMinYMid meet" href="${uri}"/>
      </svg>`
      const res = importSvg(source)
      const message = 'SVG 图片 preserveAspectRatio 锚点超出可编辑精度范围，已按居中导入'
      expect(res.warnings).toContain(message)
      expect(importWarningText(message, 'en')).toBe('SVG image preserveAspectRatio alignment exceeded editable precision and was imported centered.')
      const doc = validateDocument(res.document)
      expect(imageFill(doc).transform).toBeUndefined()
    })
  })
})
