import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, effect, node, paint, stroke, validateDocument } from './model'
import { selectedPaintSwap, swapSelectionPaints, toggleSketchPaintVisibility } from './sketch-paint-commands'
import { SKETCH_INSTANCE_TINT_ID } from './sketch-tint-fills'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { colorPlan, replaceDocumentColors } from './sketch-find-color'

interface Token {
  name: string
  collection: string
  kind: 'color'
  values: Record<string, string>
}

function tokenDoc() {
  const doc = blank('Swap #6037')
  doc.schemaVersion = 8
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  const colors: [string, string, string][] = [
    ['red', '#ff0000', '#aa0000'], ['blue', '#0000ff', '#0000aa'], ['tint', '#00ff00', '#008800'],
  ]
  for (const [id, light, dark] of colors) {
    system.variables[id] = { name: id, collection: 'theme', kind: 'color', values: { Light: light, Dark: dark } } satisfies Token
  }
  return { doc, system }
}

test('#6037 Shift+X swaps image fills, bound paints and frame tints while remapping bindings', () => {
  const { doc } = tokenDoc()
  const frame = node('frame', 0, 0, 120, 80)
  const fill = { ...paint('#ff0000'), kind: 'image' as const, image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }
  fill.id = 'fill-1'
  frame.fills = [fill, { ...paint('#00ff00'), id: SKETCH_INSTANCE_TINT_ID }]
  frame.strokes = [{ ...stroke('#0000ff', 3), paint: { ...paint('#0000ff'), id: 'stroke-paint' }, id: 'stroke-1' }]
  frame.bindings = {
    'fills.0.color': 'red',
    'fills.1.color': 'tint',
    'strokes.0.paint.color': 'blue',
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    expect(selectedPaintSwap(editor)?.length).toBe(1)
    swapSelectionPaints(editor, 'rejected')
    const out = editor.state.doc.nodes[frame.id]
    expect(out.fills).toHaveLength(2)
    expect(out.fills[0]).toMatchObject({ kind: 'solid', color: '#0000ff' })
    expect(out.fills[1]).toMatchObject({ id: SKETCH_INSTANCE_TINT_ID, kind: 'solid', color: '#00ff00' })
    expect(out.strokes).toHaveLength(1)
    expect(out.strokes[0].paint).toMatchObject({ kind: 'image', image: fill.image })
    expect(out.bindings).toEqual({
      'strokes.0.paint.color': 'red',
      'fills.1.color': 'tint',
      'fills.0.color': 'blue',
    })
    // Variable modes still recolor the swapped image border and solid fill.
    editor.change('dark', draft => { draft.designSystem!.activeModes.theme = 'Dark' })
    expect(editor.state.doc.nodes[frame.id].strokes[0].paint.color).toBe('#aa0000')
    expect(editor.state.doc.nodes[frame.id].fills[0].color).toBe('#0000aa')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  } finally { editor.dispose() }
})

test('#6037 Shift+X pairs only enabled rows top-down and normalizes translucent fill gradients to opaque borders', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Enabled pairing')
  doc.schemaVersion = 8
  const rect = node('rectangle', 0, 0, 100, 100)
  const disabledFill = { ...paint('#111111'), visible: false }
  const disabledStroke = { ...stroke('#222222', 1), visible: false }
  rect.fills = [
    disabledFill,
    { ...paint('#ff0000', 'linear'), opacity: 0.5, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] },
    { ...paint('#00ff00'), visible: true },
  ]
  rect.strokes = [
    disabledStroke,
    { ...stroke('#333333', 2), visible: true, paint: { ...paint('#333333'), visible: true } },
    { ...stroke('#444444', 4), visible: true, paint: { ...paint('#444444'), visible: true } },
  ]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    swapSelectionPaints(editor, 'rejected')
    const out = editor.state.doc.nodes[rect.id]
    expect(out.fills[0]).toMatchObject({ color: '#111111', visible: false })
    expect(out.fills[1]).toMatchObject({ color: '#333333', visible: true })
    expect(out.fills[2]).toMatchObject({ color: '#444444', visible: true })
    expect(out.strokes[0]).toMatchObject({ visible: false })
    expect(out.strokes[0].paint.color).toBe('#222222')
    expect(out.strokes[1].visible).toBe(true)
    expect(out.strokes[1].paint).toMatchObject({ kind: 'linear', color: '#ff0000', opacity: 1, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] })
    expect(out.strokes[2].paint).toMatchObject({ kind: 'solid', color: '#00ff00' })
  } finally { editor.dispose(); interfacePreference.reset() }
})

test('#6037 toggling fills restores rows when a layer starts with every fill disabled', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Toggle all off')
  const rect = node('rectangle', 0, 0, 50, 50)
  rect.fills = [{ ...paint('#ff0000'), visible: false }, { ...paint('#00ff00'), visible: false }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    toggleSketchPaintVisibility(editor, 'fills')
    expect(editor.state.doc.nodes[rect.id].fills.every(row => row.visible)).toBe(true)
    toggleSketchPaintVisibility(editor, 'fills')
    expect(editor.state.doc.nodes[rect.id].fills.every(row => !row.visible)).toBe(true)
    toggleSketchPaintVisibility(editor, 'fills')
    expect(editor.state.doc.nodes[rect.id].fills.every(row => row.visible)).toBe(true)
  } finally { editor.dispose(); interfacePreference.reset() }
})

test('#6037 find color replaces gradient stops, shadows, text runs and glass tint with variables', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const { doc } = tokenDoc()
  const rect = node('rectangle', 0, 0, 120, 80)
  const gradient = { ...paint('#ff0000', 'linear'), stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }
  const shadow = { ...effect('shadow'), color: '#ff0000', opacity: 1 }
  const glass = { ...effect('glass'), color: '#ff0000', opacity: 1 }
  glass.glass = { ...glass.glass!, tintColor: '#ff0000' }
  const text = node('text', 140, 0, 120, 40)
  text.text = 'Hello'
  text.fills = [paint('#000000')]
  text.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]
  rect.fills = [gradient]
  rect.effects = [shadow, glass]
  doc.nodes[rect.id] = rect
  doc.nodes[text.id] = text
  doc.pages[0].children = [rect.id, text.id]
  const options = {
    find: { color: '#ff0000', opacity: 1 },
    replace: { color: '#ff0000', variable: 'red', opacity: 1 },
    allOpacities: false,
    preserveOpacity: false,
  }
  expect(colorPlan(doc, options).changes).toHaveLength(4)
  const editor = new Editor(doc)
  try {
    expect(replaceDocumentColors(editor, editor.state.doc, options)).toBe(true)
    const out = editor.state.doc.nodes[rect.id]
    expect(out.bindings).toMatchObject({
      'fills.0.stops.0.color': 'red',
      'effects.0.color': 'red',
      'effects.1.glass.tintColor': 'red',
    })
    expect(editor.state.doc.nodes[text.id].bindings?.['textRuns.0.color']).toBe('red')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  } finally { editor.dispose(); interfacePreference.reset() }
})
