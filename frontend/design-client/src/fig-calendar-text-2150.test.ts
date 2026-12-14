import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import { blank, defaultTextStyle, node, paint, type DesignNode } from './model'

const TEXT = 'Posted the Assigned  task on: ?Tuesday 6am, Saturdays at 10pm'
const NOTO_BYTES = readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))

test('the calendar note keeps its authored text and one glyph per code point, and U+2028 nodes in 01有料素材.fig break lines cleanly', () => {
  const bytes = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/01有料素材.fig', import.meta.url))
  const imported = importFig(new Uint8Array(bytes), '01有料素材.fig')
  const calendarNode = Object.values(imported.document.nodes).find(value => value.text?.includes('?Tuesday'))
  expect(calendarNode?.text).toBe(TEXT)

  const softBreakNode = Object.values(imported.document.nodes).find(value =>
    value.text?.includes('Average On Monthly Basis\u2028Assigned Tasks'),
  )
  expect(softBreakNode).toBeTruthy()

  const engine = new VectorEngine()
  try {
    engine.load_font(NOTO_BYTES)
    const layout = JSON.parse(engine.text_layout(JSON.stringify(calendarNode))) as {
      glyphs: { cluster: number; clusterEnd: number; fontId: string }[]
    }
    expect(layout.glyphs).toHaveLength([...TEXT].length)
    const question = layout.glyphs.filter(glyph => glyph.cluster === TEXT.indexOf('?'))
    expect(question).toHaveLength(1)
    expect(question[0]).toMatchObject({ cluster: 30, clusterEnd: 31, fontId: 'default' })
    expect(layout.glyphs.find(glyph => glyph.cluster === 29)?.clusterEnd).toBe(30)
    expect(layout.glyphs.find(glyph => glyph.cluster === 31)?.clusterEnd).toBe(32)

    const softLayout = JSON.parse(engine.text_layout(JSON.stringify(softBreakNode))) as {
      lines: { start: number; end: number }[]
      glyphs: { id: number; cluster: number }[]
    }
    expect(softLayout.lines).toHaveLength(2)
    expect(softLayout.glyphs.every(g => g.id !== 0)).toBe(true)
  } finally {
    engine.free()
  }
})

test('default-ignorable, control, tab, and separator codepoints before Tuesday never paint .notdef ink on Linux CPU canvas or PNG export', () => {
  const makeNode = (content: string): DesignNode => {
    const n = node('text', 10, 10, 560, 80)
    n.text = content
    n.fontSize = 16
    n.textStyle = { ...defaultTextStyle(), letterSpacing: 1.5 }
    n.fills = [paint('#111111')]
    return n
  }

  const renderRgba = (n: DesignNode): Uint8Array => {
    const doc = blank('2150 Control & Ignorable Matrix')
    doc.nodes = { [n.id]: n }
    doc.pages[0].children = [n.id]
    const engine = new VectorEngine()
    try {
      engine.load_font(NOTO_BYTES)
      engine.load_document(JSON.stringify(doc))
      const opts = JSON.stringify({
        pageId: doc.pages[0].id,
        width: 580,
        height: 100,
        view: { x: 0, y: 0, zoom: 1 },
        rasterProfile: 'analytic',
      })
      const png = engine.render_png(opts)
      expect(png.subarray(0, 8)).toEqual(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))
      return engine.render_rgba(opts)
    } finally {
      engine.free()
    }
  }

  const cleanText = 'Posted the Assigned task on: Tuesday 6am'
  const cleanRgba = renderRgba(makeNode(cleanText))

  const ignorables = [
    '\uFEFF', // BOM / ZWNBSP
    '\u200B', // ZWSP
    '\u200C', // ZWNJ
    '\u200D', // ZWJ
    '\u200E', // LRM
    '\u200F', // RLM
    '\u2060', // Word Joiner
    '\u00AD', // Soft Hyphen
    '\u202A\u202C', // BiDi LRE + PDF
    '\u2066\u2069', // BiDi LRI + PDI
    '\uFE0F', // VS16 trailing after space
    '\u0007', // C0 BEL control
    '\u007F', // DEL control
    '\u009F', // C1 APC control
  ]
  for (const ignorable of ignorables) {
    const withIgnorable = `Posted the Assigned task on: ${ignorable}Tuesday 6am`
    const rgba = renderRgba(makeNode(withIgnorable))
    expect(rgba).toEqual(cleanRgba)
  }

  // Tab `\t` advances horizontally without painting any `.notdef` pixels in the tab gap
  const engine = new VectorEngine()
  try {
    engine.load_font(NOTO_BYTES)
    const spaceNode = makeNode('on: Tuesday')
    const tabNode = makeNode('on:\tTuesday')
    const spaceLayout = JSON.parse(engine.text_layout(JSON.stringify(spaceNode))) as {
      width: number
      spans: { path: string }[]
    }
    const tabLayout = JSON.parse(engine.text_layout(JSON.stringify(tabNode))) as {
      width: number
      spans: { path: string }[]
    }
    const bareNode = makeNode('on:Tuesday')
    const bareLayout = JSON.parse(engine.text_layout(JSON.stringify(bareNode))) as {
      spans: { path: string }[]
    }
    expect(tabLayout.width).toBeGreaterThan(spaceLayout.width + 6)
    // Exact same number of contour Move commands as `on:Tuesday` (zero `.notdef` contours painted for `\t`)
    const countMoves = (s: { path: string }[]) =>
      s.reduce((acc, span) => acc + (span.path.match(/M/g)?.length ?? 0), 0)
    expect(countMoves(tabLayout.spans)).toBe(countMoves(bareLayout.spans))

    // U+2028 (LS), U+2029 (PS), and \r break lines cleanly into 2 lines
    for (const sep of ['\u2028', '\u2029', '\r', '\r\n']) {
      const broken = JSON.parse(engine.text_layout(JSON.stringify(makeNode(`Posted on:${sep}Tuesday`)))) as {
        lines: { start: number; end: number }[]
      }
      expect(broken.lines).toHaveLength(2)
    }
  } finally {
    engine.free()
  }
})
