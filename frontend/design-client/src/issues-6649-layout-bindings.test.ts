import { expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, stroke, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { createEditorDesignAutomation } from './automation/index'
import { prepareLayoutAdd, prepareLayoutRemove } from './commands/layout-command'

const request = (e: Editor, method: string, params: Record<string, unknown>) => ({
  method,
  params,
  expectedRevision: e.state.version,
  documentId: e.state.doc.id,
  session: e.sessionGeneration,
})

function boundDoc() {
  const doc = blank('Layout Non-Geometry Bindings #6649')
  doc.schemaVersion = 42
  const sys = (doc.designSystem = emptySystem())
  sys.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  sys.activeModes.tokens = 'Default'
  sys.variables = {
    vRadius: { name: 'Radius', collection: 'tokens', kind: 'number', values: { Default: 12 } },
    vStrokeW: { name: 'StrokeW', collection: 'tokens', kind: 'number', values: { Default: 2 } },
    vFontSize: { name: 'FontSize', collection: 'tokens', kind: 'number', values: { Default: 16 } },
    vWeight: { name: 'Weight', collection: 'tokens', kind: 'number', values: { Default: 600 } },
    vGap: { name: 'Gap', collection: 'tokens', kind: 'number', values: { Default: 8 } },
    vPad: { name: 'Pad', collection: 'tokens', kind: 'number', values: { Default: 16 } },
    vSize: { name: 'Size', collection: 'tokens', kind: 'number', values: { Default: 200 } },
    vCta: { name: 'CTA', collection: 'tokens', kind: 'string', values: { Default: 'Buy Now' } },
    vVisible: { name: 'ShowBadge', collection: 'tokens', kind: 'boolean', values: { Default: true } },
    vAccent: { name: 'Accent', collection: 'tokens', kind: 'color', values: { Default: '#0d99ff' } },
  }
  return doc
}

test('#6649 Shift+A on an ordinary frame with radii/strokeWeights/layoutGrids/visible bindings succeeds and preserves them', () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma' })
  const doc = boundDoc()
  const frame = node('frame', 20, 20, 240, 120)
  frame.name = 'BoundRadiusFrame'
  frame.radii = [12, 12, 12, 12]
  frame.strokes = [stroke('#000000', 2)]
  frame.strokeWeights = [2, 2, 2, 2]
  frame.layoutGrids = [{ axis: 'column', count: 4, gutter: 8, margin: 12, color: '#0d99ff', visible: true, opacity: 0.2 }]
  frame.bindings = {
    'radii.0': 'vRadius',
    'strokeWeights.0': 'vStrokeW',
    'layoutGrids.0.color': 'vAccent',
    visible: 'vVisible',
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]

  const editor = new Editor(doc)
  const api = createEditorDesignAutomation(editor)
  try {
    const before = editor.state.doc
    editor.select([frame.id])
    // Shift+A inferred path
    editor.autoLayout()
    expect(editor.state.doc.nodes[frame.id].layout?.mode).not.toBe('none')
    expect(editor.state.doc.nodes[frame.id].bindings).toEqual(frame.bindings)

    editor.undo()
    expect(editor.state.doc).toEqual(before)

    // Explicit MCP layout.add parity
    const res = api.execute(request(editor, 'layout.add', { ids: [frame.id], mode: 'horizontal' }))
    expect(res.ok, JSON.stringify(res)).toBe(true)
    expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('horizontal')
    expect(editor.state.doc.nodes[frame.id].bindings).toEqual(frame.bindings)
  } finally {
    api.dispose()
    editor.dispose()
    interfacePreference.set(previous)
  }
})

test.each(['figma', 'sketch'] as const)('#6649 %s Shift+A / Stack wraps layers with radii/text/visible/fontSize/textRuns.color bindings intact', uiMode => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode })
  const doc = boundDoc()
  const rect = node('rectangle', 20, 20, 80, 40)
  rect.radii = [12, 12, 12, 12]
  rect.bindings = { 'radii.0': 'vRadius', visible: 'vVisible' }

  const text = node('text', 120, 20, 120, 28)
  text.text = 'Buy Now'
  text.fontSize = 16
  text.textStyle = { ...defaultTextStyle(), weight: 600 }
  text.textRuns = [{ start: 0, end: 7, color: '#0d99ff' }]
  text.bindings = {
    text: 'vCta',
    fontSize: 'vFontSize',
    'textStyle.weight': 'vWeight',
    'textRuns.0.color': 'vAccent',
  }

  doc.nodes = { [rect.id]: rect, [text.id]: text }
  doc.pages[0].children = [rect.id, text.id]

  const editor = new Editor(doc)
  try {
    const before = editor.state.doc
    editor.select([rect.id, text.id])
    editor.autoLayout()
    const [wrapperId] = editor.state.selection
    const wrapper = editor.state.doc.nodes[wrapperId]
    expect(wrapper.layout?.mode).toBe('horizontal')
    expect(wrapper.children).toEqual(uiMode === 'sketch' ? [text.id, rect.id] : [rect.id, text.id])
    expect(editor.state.doc.nodes[rect.id].bindings).toEqual(rect.bindings)
    expect(editor.state.doc.nodes[text.id].bindings).toEqual(text.bindings)

    editor.undo()
    expect(editor.state.doc).toEqual(before)
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})

test.each(['figma', 'sketch'] as const)('#6649 %s remove auto-layout (⌥⇧A) succeeds with bound text/radii/visible/fontSize/textRuns.color and preserves non-layout bindings', uiMode => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode })
  const doc = boundDoc()
  const frame = node('frame', 40, 40, 240, 80)
  frame.name = 'ALWithBoundText'
  frame.radii = [12, 12, 12, 12]
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [16, 16, 16, 16] }
  frame.bindings = {
    'radii.0': 'vRadius',
    'layout.gap': 'vGap',
    'layout.padding.0': 'vPad',
    ...(uiMode === 'sketch' ? { sketchStack: 'true' } : {}),
  }

  const cta = node('text', 16, 16, 100, 24)
  cta.name = 'BoundCTA'
  cta.text = 'Buy Now'
  cta.fontSize = 16
  cta.textRuns = [{ start: 0, end: 7, color: '#0d99ff' }]
  cta.bindings = {
    text: 'vCta',
    fontSize: 'vFontSize',
    visible: 'vVisible',
    'textRuns.0.color': 'vAccent',
  }

  frame.children = [cta.id]
  doc.nodes = { [frame.id]: frame, [cta.id]: cta }
  doc.pages[0].children = [frame.id]

  const editor = new Editor(doc)
  const api = createEditorDesignAutomation(editor)
  try {
    const before = editor.state.doc
    editor.select([frame.id])
    editor.autoLayout('none')
    expect(editor.state.doc.nodes[frame.id].layout).toBeUndefined()
    // Layout-specific bindings removed cleanly; non-geometry bindings preserved
    expect(editor.state.doc.nodes[frame.id].bindings).toEqual({ 'radii.0': 'vRadius' })
    expect(editor.state.doc.nodes[cta.id].bindings).toEqual(cta.bindings)

    editor.undo()
    expect(editor.state.doc).toEqual(before)

    // MCP layout.remove parity
    const res = api.execute(request(editor, 'layout.remove', { ids: [frame.id] }))
    expect(res.ok, JSON.stringify(res)).toBe(true)
    expect(editor.state.doc.nodes[frame.id].layout).toBeUndefined()
    expect(editor.state.doc.nodes[frame.id].bindings).toEqual({ 'radii.0': 'vRadius' })
    expect(editor.state.doc.nodes[cta.id].bindings).toEqual(cta.bindings)
  } finally {
    api.dispose()
    editor.dispose()
    interfacePreference.set(previous)
  }
})

test('#6649 fail-closed negative control: width/height/sizing/unknown bindings still reject layout commands', () => {
  for (const path of ['width', 'height', 'sizing.minWidth', 'sizing.maxHeight', 'customUnknownPath']) {
    const doc: DesignDocument = boundDoc()
    const frame = node('frame', 0, 0, 200, 100)
    frame.sizing = { ...defaultSizing(), minWidth: 50, maxHeight: 400 }
    frame.fills = [paint('#ffffff')]
    frame.bindings = { [path]: 'vSize' }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    expect(() => prepareLayoutAdd(doc, [frame.id], { mode: 'horizontal' }, { fresh: true }))
      .toThrow(/Bound or dependent layout geometry/)
    frame.layout = defaultLayout()
    expect(() => prepareLayoutRemove(doc, [frame.id], { fresh: true }))
      .toThrow(/Bound or dependent layout geometry/)
  }
})
