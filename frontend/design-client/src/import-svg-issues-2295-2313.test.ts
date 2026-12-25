import { afterEach, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import { importSvg } from './import-svg'
import { importSvgArtifact } from './import-svg-artifact'
import { validateDocument, type DesignNode } from './model'
import { matchSourceFontsInDocument, unmatchedEditableSourceFonts } from './font-management'
import { unmatchedSourceFonts } from './font-matching'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { VectorEngine } from './generated/design-kernel/design_kernel'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const svg = (content: string, attrs = 'width="400" height="300" viewBox="0 0 400 300"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${content}</svg>`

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

test('#2295: Sketch-exported single-line and multi-line <tspan> text imports cleanly with exact positions', () => {
  withDom(() => {
    const sketchSvg = svg(`
      <rect id="bg" x="0" y="0" width="400" height="300" fill="#FFFFFF"/>
      <text id="Heading" font-family="PingFangSC-Semibold, PingFang SC" font-size="24" font-weight="500" fill="#1D2129">
        <tspan x="32" y="56">单行标题</tspan>
      </text>
      <text id="Body" font-family="Helvetica, Arial, sans-serif" font-size="16" fill="#4E5969">
        <tspan x="32" y="96">第一行正文</tspan>
        <tspan x="32" y="124">第二行正文</tspan>
      </text>
    `)
    const result = importSvg(sketchSvg)
    const doc = validateDocument(result.document)
    const nodes = Object.values(doc.nodes)
    const heading = nodes.find(n => n.name === 'Heading')!
    expect(heading.kind).toBe('text')
    expect(heading.text).toBe('单行标题')
    expect(heading.fontSize).toBe(24)
    expect(heading.textStyle?.weight).toBe(500)
    expect(heading.transform).toEqual([1, 0, 0, 1, 32, 32])
    expect(heading.fills[0].color).toBe('#1d2129')
    expect(unmatchedSourceFonts(doc, heading)).toEqual(['PingFangSC-Semibold'])

    const bodyGroup = nodes.find(n => n.name === 'Body')!
    expect(bodyGroup.kind).toBe('group')
    expect(bodyGroup.children).toHaveLength(2)
    const [line1, line2] = bodyGroup.children.map(id => doc.nodes[id])
    expect(line1.text).toBe('第一行正文')
    expect(line1.transform).toEqual([1, 0, 0, 1, 32, 80])
    expect(line2.text).toBe('第二行正文')
    expect(line2.transform).toEqual([1, 0, 0, 1, 32, 108])
    expect(unmatchedSourceFonts(doc, line1)).toEqual(['Helvetica'])
    expect(unmatchedSourceFonts(doc, line2)).toEqual(['Helvetica'])
  })
})

test('#2295: inline styled <tspan> runs and relative dx/dy breaks preserve style overrides and run fonts', () => {
  withDom(() => {
    const rich = svg(`
      <text id="Rich" x="20" y="50" font-family="Helvetica" font-size="18" fill="#111111">
        Hello <tspan font-weight="bold" fill="#ff0000">World</tspan> <tspan font-style="italic" font-family="Georgia" letter-spacing="2">Italics</tspan>
      </text>
      <text id="Stacked" x="20" y="100" font-size="14" fill="#222222">
        <tspan x="20" dy="0">Alpha</tspan><tspan x="20" dy="22">Beta</tspan>
      </text>
    `)
    const doc = validateDocument(importSvg(rich).document)
    const richNode = Object.values(doc.nodes).find(n => n.name === 'Rich')!
    expect(richNode.kind).toBe('text')
    expect(richNode.text.trim()).toContain('Hello World Italics')
    expect(richNode.textRuns?.some(r => r.weight === 700 && r.color === '#ff0000')).toBe(true)
    expect(richNode.textRuns?.some(r => r.italic === true && r.letterSpacing === 2)).toBe(true)
    expect(unmatchedSourceFonts(doc, richNode)).toEqual(['Helvetica', 'Georgia'])

    const stacked = Object.values(doc.nodes).find(n => n.name === 'Stacked')!
    expect(stacked.kind).toBe('group')
    expect(stacked.children).toHaveLength(2)
    const [a, b] = stacked.children.map(id => doc.nodes[id])
    expect(a.text).toBe('Alpha')
    expect(a.transform[5]).toBe(100 - 14)
    expect(b.text).toBe('Beta')
    expect(b.transform[5]).toBe(122 - 14)
  })
})

test('#2295: gradient stop-opacity maps to sRGB stop alpha, validates, roundtrips .fd, and renders', () => {
  withDom(() => {
    const grad = svg(`
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="#000000" stop-opacity="1"/>
          <stop offset="0.5" style="stop-opacity: .5" stop-opacity="1" stop-color="#AF52DE"/>
          <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <rect id="box" x="0" y="0" width="100" height="50" fill="url(#g)"/>
    `, 'width="100" height="50"')
    const doc = validateDocument(importSvg(grad).document)
    const box = Object.values(doc.nodes).find(n => n.name === 'box')!
    const stops = box.fills[0].stops
    expect(stops[0]).toEqual({ offset: 0, color: '#000000' })
    expect(stops[1].offset).toBe(0.5)
    expect(stops[1].color).toMatch(/^color\(srgb .+ \/ 0\.5\)$/)
    expect(stops[2]).toEqual({ offset: 1, color: 'color(srgb 1 1 1 / 0)' })

    const decoded = validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
    expect(Object.values(decoded.nodes).find(n => n.name === 'box')!.fills[0].stops).toEqual(stops)

    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(doc))
      const rgba = engine.render_rgba(JSON.stringify({
        pageId: doc.pages[0].id, width: 100, height: 50,
        view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'analytic',
      }))
      // Left edge opaque, middle semi-transparent, far right transparent.
      const alphaAt = (x: number) => rgba[(25 * 100 + x) * 4 + 3]
      expect(alphaAt(2)).toBeGreaterThan(230)
      expect(alphaAt(50)).toBeGreaterThan(80)
      expect(alphaAt(50)).toBeLessThan(200)
      expect(alphaAt(98)).toBeLessThan(30)
    } finally {
      engine.free()
    }
  })
})

test('#2295: external <image> and <foreignObject> degrade with warnings while never fetching external URLs', () => {
  const fetchSpy = vi.fn(() => { throw new Error('Network fetch must never run during SVG import') })
  withDom(() => {
    vi.stubGlobal('fetch', fetchSpy)
    const mixed = svg(`
      <rect id="kept" x="10" y="10" width="80" height="40" fill="#2563eb"/>
      <image id="ext" href="https://example.invalid/missing-file.png" x="100" y="20" width="120" height="80"/>
      <foreignObject x="0" y="0" width="100" height="50">
        <div xmlns="http://www.w3.org/1999/xhtml">Hello HTML</div>
      </foreignObject>
    `)
    const result = importSvg(mixed)
    const doc = validateDocument(result.document)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(Object.values(doc.nodes).find(n => n.name === 'kept')).toBeDefined()
    const placeholder = Object.values(doc.nodes).find(n => n.name === 'ext')!
    expect(placeholder).toMatchObject({ kind: 'rectangle', width: 120, height: 80 })
    expect(placeholder.fills[0].kind).toBe('solid')
    expect(result.warnings).toContain('SVG 外链图片已替换为占位图层（未加载外部链接）')
    expect(result.warnings).toContain('已跳过不支持的 SVG foreignObject 内容')

    // Strict artifact mode still rejects both external image hrefs and foreignObject.
    expect(() => importSvgArtifact(new TextEncoder().encode(svg('<foreignObject width="10" height="10"/>')), 'svg')).toThrow()
    expect(() => importSvgArtifact(new TextEncoder().encode(svg('<image href="missing-file.png" width="10" height="10"/>')), 'svg')).toThrow()
  })
})

test('standard non-centre image preserveAspectRatio imports as stretch/contain/cover', () => {
  const data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
  withDom(() => {
    const cases = [
      ['xMinYMin slice', 'cover'],
      ['xMaxYMax meet', 'contain'],
      ['xMidYMid', 'contain'],
      ['none', 'stretch'],
    ] as const
    for (const [aspect, fit] of cases) {
      const result = importSvg(svg(`<image id="photo" href="${data}" x="10" y="10" width="80" height="40" preserveAspectRatio="${aspect}"/>`))
      const photo = Object.values(result.document.nodes).find(node => node.name === 'photo')!
      expect(photo.fills[0]).toMatchObject({ kind: 'image', fit })
    }
    expect(() => importSvg(svg(`<image href="${data}" width="10" height="10" preserveAspectRatio="xUnknownYMid"/>`))).toThrow(/preserveAspectRatio/)
  })
})

test('#2295: malformed XML and non-SVG plain text produce sanitized messages without parser internals', () => {
  // Explicitly test the WorkerXmlParser (@xmldom/xmldom) path by ensuring DOMParser is undefined.
  vi.stubGlobal('DOMParser', undefined)
  const inputs = [
    '<svg xmlns="http://www.w3.org/2000/svg"><text>unclosed</svg>',
    'just plain text pretending to be an svg',
    '<<<broken',
  ]
  for (const input of inputs) {
    let message = ''
    try {
      importSvg(input)
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toBe('SVG XML 格式无效，无法导入')
    expect(message).not.toMatch(/Reporting fatalError|Opening and ending|missing root element|caused Error/i)
  }
})

test('#2313: SVG text preserves font-family stack, bold/bolder/lighter weights, italic, letter-spacing, anchor, and supports font matching', () => {
  withDom(() => {
    const source = svg(`
      <rect x="0" y="0" width="400" height="300" fill="#FFFFFF"/>
      <text id="bold-en" x="250" y="60" font-family="Helvetica" font-size="20" font-weight="bold">Export 123</text>
      <text id="cjk" x="250" y="130" font-family="'PingFang SC', sans-serif" font-size="24">导出测试中文</text>
      <text id="missing" x="250" y="180" font-family="Definitely Missing Font XYZ" font-size="18">Missing font</text>
      <text id="italic-spaced" x="200" y="230" font-family="Georgia, serif" font-size="20" font-style="italic" letter-spacing="6" text-anchor="middle">Italic Spaced</text>
      <text id="generic-only" x="10" y="270" font-family="sans-serif" font-size="14" font-weight="lighter">Generic</text>
    `)
    const result = importSvg(source)
    const doc = validateDocument(result.document)
    const byName = (name: string): DesignNode => Object.values(doc.nodes).find(n => n.name === name)!

    expect(byName('bold-en').textStyle?.weight).toBe(700)
    expect(unmatchedSourceFonts(doc, byName('bold-en'))).toEqual(['Helvetica'])

    expect(unmatchedSourceFonts(doc, byName('cjk'))).toEqual(['PingFang SC'])
    expect(unmatchedSourceFonts(doc, byName('missing'))).toEqual(['Definitely Missing Font XYZ'])

    const italicNode = byName('italic-spaced')
    expect(italicNode.textStyle?.letterSpacing).toBe(6)
    expect(italicNode.textStyle?.align).toBe('center')
    expect(italicNode.transform[4]).toBeLessThan(200)
    expect(italicNode.textRuns?.length).toBe(1)
    expect(italicNode.textRuns?.[0]).toMatchObject({ start: 0, end: italicNode.text.length, italic: true })
    expect(unmatchedSourceFonts(doc, italicNode)).toEqual(['Georgia'])
    expect(doc.schemaVersion).toBeGreaterThanOrEqual(27)

    // Generic-only font-family does not pollute missing-font lists.
    expect(unmatchedSourceFonts(doc, byName('generic-only'))).toEqual([])
    expect(byName('generic-only').textStyle?.weight).toBe(100)

    // Missing fonts panel reads unmatchedEditableSourceFonts.
    expect(unmatchedEditableSourceFonts(doc)).toEqual([
      'Helvetica',
      'PingFang SC',
      'Definitely Missing Font XYZ',
      'Georgia',
    ])

    // "Match source document fonts" resolves available fonts and leaves unavailable ones listed.
    const matched = matchSourceFontsInDocument(doc, new Map([
      ['Helvetica', { id: 'font-helvetica', resource: { family: 'Helvetica', data: 'AA==', postscript: 'Helvetica' } }],
      ['PingFang SC', { id: 'font-pingfang', resource: { family: 'PingFang SC', data: 'AQ==', postscript: 'PingFangSC-Regular' } }],
    ]))
    expect(matched.changed).toBe(2)
    expect(byName('bold-en').textStyle?.fontId).toBe('font-helvetica')
    expect(byName('bold-en').textStyle?.weight).toBe(700)
    expect(byName('cjk').textStyle?.fontId).toBe('font-pingfang')
    expect(byName('missing').textStyle?.fontId).toBe('default')
    expect(unmatchedEditableSourceFonts(doc)).toEqual(['Definitely Missing Font XYZ', 'Georgia'])
  })
})
