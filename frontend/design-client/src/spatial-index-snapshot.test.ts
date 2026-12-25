import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { blank, node, defaultTextStyle } from './model'
import { VectorEngine, WasmSpatialIndex } from './generated/design-kernel/design_kernel'

test('an independent index keeps the resolved text layout and painter order of its source engine', () => {
  const doc = blank()
  const text = node('text', 12, 8, 133, 48)
  text.text = 'Spatial index'
  text.textStyle = { ...defaultTextStyle(), lineHeightAuto: true, wrap: true }
  const rect = node('rectangle', 10, 8, 24, 12)
  const page = doc.pages[0]
  for (const item of [text, rect]) {
    page.children.push(item.id)
    doc.nodes[item.id] = item
  }
  const engine = new VectorEngine()
  const index = (() => {
    try {
      engine.load_font(readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url)))
      engine.load_document(JSON.stringify(doc))
      expect(JSON.parse(engine.query_page_viewport_ids(page.id, 0, 0, 400, 256))).toEqual(page.children)
      return WasmSpatialIndex.from_engine(engine, page.id)
    } finally {
      engine.free()
    }
  })()
  try {
    const ids = () => Array.from(index.query_visible_slots(0, 0, 400, 256), i => index.node_id_at(i))
    expect(ids()).toEqual(page.children)
    expect(index.translate_root(rect.id, 1000, 0)).toBe(true)
    expect(ids()).toEqual([text.id])
  } finally {
    index.free()
  }
})
