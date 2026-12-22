import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { blank, defaultTextStyle, node, paint, type DesignNode } from './model'

const NOTO_BYTES = readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))

function labelNode(text: string, transform: [number, number, number, number, number, number]): DesignNode {
  const layer = node('text', 0, 0, 220, 40)
  layer.name = 'v3.8.0'
  layer.text = text
  layer.fontSize = 24
  layer.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  layer.fills = [paint('#111111')]
  layer.transform = transform
  return layer
}

function renderInk(text: string, transform: [number, number, number, number, number, number]) {
  const layer = labelNode(text, transform)
  const doc = blank('5181 emoji fallback')
  doc.nodes = { [layer.id]: layer }
  doc.pages[0].children = [layer.id]
  const engine = new VectorEngine()
  try {
    engine.load_font(NOTO_BYTES)
    engine.load_document(JSON.stringify(doc))
    const layout = JSON.parse(engine.text_layout(JSON.stringify(layer))) as {
      glyphs: { id: number; cluster: number; fontId: string }[]
      width: number
    }
    const options = JSON.stringify({
      pageId: doc.pages[0].id, width: 400, height: 300,
      view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'analytic',
    })
    const rgba = engine.render_rgba(options)
    let ink = 0
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] < 220 || rgba[i + 1] < 220 || rgba[i + 2] < 220) ink++
    }
    return { layout, ink }
  } finally {
    engine.free()
  }
}

test('#5181 imported FIG text keeps v3.8.0 🎉 and renders the celebration emoji in CPU and rotated text', () => {
  const transform: [number, number, number, number, number, number] = [1, 0, 0, 1, 16, 24]
  const emoji = '🎉'
  const withEmoji = renderInk('v3.8.0 🎉', transform)
  const withoutEmoji = renderInk('v3.8.0 ', transform)
  const emojiOffset = 'v3.8.0 '.length
  const glyph = withEmoji.layout.glyphs.find(item => item.cluster === emojiOffset)
  expect(glyph).toBeTruthy()
  expect(glyph!.id).not.toBe(0)
  expect(glyph!.fontId).not.toBe('default')
  expect(withEmoji.layout.width).toBeGreaterThan(withoutEmoji.layout.width)
  expect(withEmoji.ink).toBeGreaterThan(withoutEmoji.ink + 20)

  const angle = 30 * Math.PI / 180
  const rotated: [number, number, number, number, number, number] = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 60, 120]
  const rotatedWith = renderInk(`v3.8.0 ${emoji}`, rotated)
  const rotatedWithout = renderInk('v3.8.0 ', rotated)
  const rotatedGlyph = rotatedWith.layout.glyphs.find(item => item.cluster === emojiOffset)
  expect(rotatedGlyph).toBeTruthy()
  expect(rotatedGlyph!.id).not.toBe(0)
  expect(rotatedWith.ink).toBeGreaterThan(rotatedWithout.ink + 20)
})
