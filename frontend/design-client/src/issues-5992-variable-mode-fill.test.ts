// Exact CPU kernel regression for #5992: switching a bound fill from Dark back
// to Value must restore the exact Value pixel, and the Dark → Value patch
// damage must cover the bound blurred layer so retained display tiles repaint.
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { documentPatch } from './document-patch'
import { emptySystem, setNodeVariableMode } from './design-system'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { blank, effect, node, paint } from './model'

test('#5992 Dark → Value restores the exact bound fill and covers it in damage', () => {
  const doc = blank('Variable mode fill')
  doc.schemaVersion = 28
  doc.pages[0].background = '#e8f1ff'
  const title = node('rectangle', 20, 10, 80, 40)
  title.name = '矩形 5'
  title.fills = [paint('#051227')]
  title.effects = [{ ...effect('background-blur'), radius: 6, sketchBackdrop: true, visible: true }]
  title.bindings = { 'fills.0.color': 'fill' }
  title.variableModes = { colors: 'Value' }
  doc.nodes[title.id] = title
  doc.pages[0].children = [title.id]
  const system = doc.designSystem = emptySystem()
  system.collections.colors = { name: 'Collection', modes: ['Value', 'Dark'], defaultMode: 'Value' }
  system.activeModes.colors = 'Value'
  system.variables.fill = {
    name: '试颜量', collection: 'colors', kind: 'color',
    values: { Value: '#ffffff', Dark: '#ff0000' },
  }
  const editor = new Editor(doc)
  const engine = new VectorEngine()
  const options = JSON.stringify({
    pageId: doc.pages[0].id,
    width: 120, height: 60,
    view: { x: 0, y: 0, zoom: 1 },
    transparent: false, grid: false, rasterProfile: 'analytic',
  })
  const center = (rgba: Uint8Array) => {
    const offset = ((30 * 120) + 60) * 4
    return Array.from(rgba.slice(offset, offset + 4))
  }
  try {
    let previous = editor.state.doc
    engine.load_document(JSON.stringify(previous))
    const baseline = engine.render_rgba(options)
    expect(center(baseline)).toEqual([255, 255, 255, 255])

    editor.change('设置图层局部模式', draft => setNodeVariableMode(draft, title.id, 'colors', 'Dark'))
    const dark = editor.state.doc
    expect(dark.nodes[title.id].fills[0].color).toBe('#ff0000')
    engine.apply_document_patch_with_damage(JSON.stringify(documentPatch(previous, dark)))
    previous = dark
    expect(center(engine.render_rgba(options))).toEqual([255, 0, 0, 255])

    editor.change('设置图层局部模式', draft => setNodeVariableMode(draft, title.id, 'colors', 'Value'))
    const restored = editor.state.doc
    expect(restored.nodes[title.id].fills[0].color).toBe('#ffffff')
    expect(restored.nodes[title.id].bindings).toEqual({ 'fills.0.color': 'fill' })
    const damage = JSON.parse(
      engine.apply_document_patch_with_damage(JSON.stringify(documentPatch(previous, restored))),
    ) as { full: boolean; bounds?: number[]; rects?: number[][] }
    expect(Array.from(engine.render_rgba(options))).toEqual(Array.from(baseline))
    if (!damage.full) {
      expect(damage.rects?.length).toBeGreaterThan(0)
      for (const [x, y] of [[20, 10], [100, 10], [20, 50], [100, 50]]) {
        expect(damage.rects!.some(([left, top, width, height]) =>
          left <= x && top <= y && x <= left + width && y <= top + height)).toBe(true)
      }
    }
  } finally {
    engine.free()
    editor.dispose()
  }
})
