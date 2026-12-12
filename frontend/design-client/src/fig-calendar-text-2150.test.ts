import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'

const TEXT = 'Posted the Assigned  task on: ?Tuesday 6am, Saturdays at 10pm'

test('the calendar note keeps its authored text and one glyph per code point', () => {
  const bytes = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/01有料素材.fig', import.meta.url))
  const imported = importFig(new Uint8Array(bytes), '01有料素材.fig')
  const node = Object.values(imported.document.nodes).find(value => value.text?.includes('?Tuesday'))
  expect(node?.text).toBe(TEXT)
  const engine = new VectorEngine()
  try {
    engine.load_font(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
    const layout = JSON.parse(engine.text_layout(JSON.stringify(node))) as {
      glyphs: { cluster: number; clusterEnd: number; fontId: string }[]
    }
    expect(layout.glyphs).toHaveLength([...TEXT].length)
    const question = layout.glyphs.filter(glyph => glyph.cluster === TEXT.indexOf('?'))
    expect(question).toHaveLength(1)
    expect(question[0]).toMatchObject({ cluster: 30, clusterEnd: 31, fontId: 'default' })
    expect(layout.glyphs.find(glyph => glyph.cluster === 29)?.clusterEnd).toBe(30)
    expect(layout.glyphs.find(glyph => glyph.cluster === 31)?.clusterEnd).toBe(32)
  } finally {
    engine.free()
  }
})
