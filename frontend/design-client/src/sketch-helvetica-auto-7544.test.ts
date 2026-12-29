import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { decodePngRgba } from './animation-export'
import { parseDocumentJson } from './document-compact-json'
import {
  export_sketch_json, font_faces_json, import_sketch_json, VectorEngine,
} from './generated/design-kernel/design_kernel'

function label(id: string, size: number, text: string, y: number) {
  return {
    id, name: id, kind: 'text', text, fontSize: size, width: 123, height: size === 28 ? 34 : 15,
    transform: [1, 0, 0, 1, 26, y], fills: [{ kind: 'solid', color: '#000000' }],
    textStyle: { fontId: 'default', lineHeightAuto: true, lineHeight: 1.35, wrap: false },
  }
}

const source = {
  schemaVersion: 38, id: 'font-test', name: 'Sample',
  pages: [{ id: 'p', name: 'Page', background: '#ffffff', children: ['group'] }],
  nodes: {
    group: { id: 'group', name: 'Group', kind: 'group', width: 283, height: 115, children: ['bg', 'title', 'value'] },
    bg: { id: 'bg', kind: 'rectangle', width: 283, height: 115, fills: [{ kind: 'solid', color: '#ffffff' }] },
    title: label('title', 12, '120.35', 21),
    value: label('value', 28, '12,345.6', 35),
  },
  designSystem: { sketchContainers: { nodeMetadata: {
    title: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'Helvetica' }) } },
    value: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'Helvetica-Bold' }) } },
  } } },
}

function lineBox(engine: VectorEngine, node: object) {
  const layout = JSON.parse(engine.text_layout(JSON.stringify(node)))
  expect(layout.glyphs[0].fontId).toMatch(/^\0host:/)
  const { height, baselineOffset } = layout.lines[0]
  return [height - baselineOffset, height]
}

test.skipIf(process.platform !== 'darwin')('Sketch automatic Helvetica boxes and 1× layer PNG use AppKit leading (#7544)', () => {
  const engine = new VectorEngine()
  try {
    const ttc = readFileSync('/System/Library/Fonts/Helvetica.ttc')
    const faces: { postscript: string; index: number }[] = JSON.parse(font_faces_json(ttc))
    const digest = createHash('sha256').update(ttc).digest('hex')
    const payload = ['Helvetica', 'Helvetica-Bold'].map((postscript, i) => ({
      family: 'Helvetica', postscript,
      ...(i === 0 ? { data: ttc.toString('base64') } : { shareDigest: digest }),
      index: faces.find(f => f.postscript === postscript)!.index,
    }))
    const archive = export_sketch_json(JSON.stringify(source))
    const doc = parseDocumentJson(import_sketch_json(archive)).document
    engine.load_font(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
    engine.load_document(JSON.stringify(doc))
    expect(engine.load_local_fonts(JSON.stringify(payload))).toBe(2)
    const value = doc.nodes.value
    expect(lineBox(engine, value)).toEqual([28, 34])
    expect(lineBox(engine, doc.nodes.title)).toEqual([11, 14])
    // AppKit rounds ascent and descent before calculating leading.
    // Fractional sizes distinguish this from rounding 20% of the font size.
    for (const [size, baseline, height] of [[12.5, 13, 16], [17.5, 16, 20], [22, 21, 26], [32, 31, 38]]) {
      expect(lineBox(engine, { ...value, fontSize: size })).toEqual([baseline, height])
    }
    const fixed = {
      ...value,
      textStyle: {
        ...value.textStyle, lineHeightAuto: false, lineHeightPixels: 34, lineBoxBaseline: 'sketch-fixed-advance',
      },
      textRuns: [{
        start: 0, end: value.text.length, paragraph: { minimumLineHeight: 34, maximumLineHeight: 34 },
      }],
    }
    expect(lineBox(engine, fixed)).toEqual([25, 34])
    // A Figma auto box uses the unmodified ascent and em height.
    const figma = { ...value, textStyle: { ...value.textStyle, lineBoxBaseline: 'figma-font-metrics' } }
    expect(lineBox(engine, figma)).toEqual([1577 * 28 / 2048, 28])
    const png = engine.render_region_png(JSON.stringify({
      pageId: doc.pages[0].id, nodeIds: [doc.pages[0].children[0]], scale: 1,
      bounds: { x: 0, y: 0, width: 283, height: 115 }, rasterProfile: 'figmaSoftware',
    }))
    const { rgba, width, height } = decodePngRgba(png)
    expect([width, height]).toEqual([283, 115])
    // Sketch 2026.4.2 starts the 28 pt number at y=43. Without leading
    // it started at y=37 even though the horizontal bounds matched.
    const top = Array.from({ length: height }, (_, y) => y).find(y =>
      y >= 34 && rgba.subarray(y * width * 4, (y + 1) * width * 4).some(v => v < 120))
    expect(top).toBe(43)
  } finally {
    engine.free()
  }
})

test('a host alias for Helvetica does not change the substitute font metrics', () => {
  const bytes = readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url))
  const engine = new VectorEngine()
  try {
    engine.load_font(bytes)
    engine.load_document(JSON.stringify(source))
    const payload = [{ family: 'Helvetica', postscript: 'Helvetica', index: 0, data: bytes.toString('base64') }]
    expect(engine.load_local_fonts(JSON.stringify(payload))).toBe(1)
    const title = source.nodes.title
    expect(lineBox(engine, title)).toEqual([12, 15])
  } finally {
    engine.free()
  }
})
