import { expect, test } from 'vitest'
import { Editor } from './engine'
import { documentPatch } from './document-patch'
import { emptySystem } from './design-system'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { blank, effect, node, paint, type DesignDocument } from './model'

/** #6250: switching a bound fill from Dark back to Value must restore the
 * exact Value rendering, including a Sketch backdrop blur over the title bar. */
function fixture(valueColor: string) {
  const doc = blank('Variable mode backdrop')
  doc.schemaVersion = 12
  doc.pages[0].background = '#203040'
  const background = node('rectangle', 0, 0, 120, 60)
  background.fills = [paint('#112233')]
  const title = node('rectangle', 20, 10, 80, 40)
  title.name = '矩形 5'
  title.fills = [paint('#051227')]
  title.effects = [{ ...effect('background-blur'), radius: 6, sketchBackdrop: true }]
  title.bindings = { 'fills.0.color': 'v' }
  doc.nodes = { [background.id]: background, [title.id]: title }
  doc.pages[0].children = [background.id, title.id]
  doc.designSystem = emptySystem()
  doc.designSystem.collections.c = { name: 'Collection', modes: ['Value', 'Dark'], defaultMode: 'Value' }
  doc.designSystem.activeModes.c = 'Value'
  doc.designSystem.variables.v = {
    name: '试颜量',
    collection: 'c',
    kind: 'color',
    values: { Value: valueColor, Dark: '#ff0000' },
  }
  return { doc, titleId: title.id }
}

function sample(rgba: Uint8Array) {
  const offset = ((30 * 120) + 60) * 4
  return Array.from(rgba.slice(offset, offset + 4))
}

test.each(['#051227', '#ffffff'] as const)('#6250 Dark → Value restores the exact bound fill rendering (%s)', (valueColor) => {
  const { doc, titleId } = fixture(valueColor)
  const editor = new Editor(JSON.parse(JSON.stringify(doc)))
  const engine = new VectorEngine()
  const options = JSON.stringify({
    pageId: doc.pages[0].id,
    width: 120,
    height: 60,
    view: { x: 0, y: 0, zoom: 1 },
    transparent: false,
    grid: false,
    rasterProfile: 'figma',
  })
  try {
    let previous = editor.state.doc
    engine.load_document(JSON.stringify(previous))
    const baseline = engine.render_rgba(options)
    const baselinePixel = sample(baseline)
    expect(baselinePixel).toEqual(valueColor === '#ffffff' ? [255, 255, 255, 255] : [5, 18, 39, 255])

    editor.change('Dark', (draft) => { draft.nodes[titleId].variableModes = { c: 'Dark' } })
    const dark = editor.state.doc
    expect(dark.nodes[titleId].fills[0].color).toBe('#ff0000')
    engine.apply_document_patch(JSON.stringify(documentPatch(previous, dark)))
    previous = dark
    expect(sample(engine.render_rgba(options))).toEqual([255, 0, 0, 255])

    editor.change('Value', (draft) => { draft.nodes[titleId].variableModes = { c: 'Value' } })
    const restored = editor.state.doc
    expect(restored.nodes[titleId].fills[0].color).toBe(valueColor)
    expect(restored.nodes[titleId].bindings).toEqual({ 'fills.0.color': 'v' })
    engine.apply_document_patch(JSON.stringify(documentPatch(previous, restored)))
    expect(Array.from(engine.render_rgba(options))).toEqual(Array.from(baseline))
  } finally {
    engine.free()
    editor.dispose()
  }
})
