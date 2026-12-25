import { expect, test } from 'vitest'
import { autoLayoutDropPreview } from './auto-layout-drop'
import { applyBooleanCreate, prepareBooleanCreate } from './commands/boolean-command'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, paint } from './model'
import { sketchReservesSpace } from './sketch-container-sizing'
import { readSketchNodeBinding, setSketchNodeBinding, sketchInheritedCopyBindings } from './sketch-node-bindings'
import { stackDropPreview } from './stack-drag-preview'

test('#5873 boolean merge of all-absolute children keeps the wrapper ignore-layout absolute', () => {
  const doc = blank('Boolean absolute')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 320, 120)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [0, 0, 0, 0] }
  const a = node('rectangle', 10, 20, 40, 40)
  const b = node('rectangle', 100, 20, 40, 40)
  for (const shape of [a, b]) {
    shape.fills = [paint('#3366ff')]
    shape.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }
  }
  stack.children = [a.id, b.id]
  doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [stack.id]
  const plan = prepareBooleanCreate(doc, [a.id, b.id], { operation: 'union' }, { fresh: true }, 'existing-fill')
  applyBooleanCreate(doc, plan)
  expect(doc.nodes[plan.wrapper.id].sizing).toMatchObject({ absolute: true, width: 'fixed', height: 'fixed' })
  for (const id of [a.id, b.id]) expect(doc.nodes[id].sizing?.absolute).toBe(false)
})

test('#5873 copy/paste preserves sketchModernLayout preserve-space binding', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Preserve space copy')
  const stack = node('frame', 0, 0, 300, 100)
  stack.layout = { ...defaultLayout(), mode: 'horizontal' }
  const child = node('rectangle', 0, 0, 40, 30)
  stack.children = [child.id]
  doc.nodes = { [stack.id]: stack, [child.id]: child }
  doc.pages[0].children = [stack.id]
  expect(sketchInheritedCopyBindings).toContain('sketchModernLayout')
  setSketchNodeBinding(doc, child, 'sketchModernLayout', JSON.stringify({ flexItem: { preserveSpaceWhenHidden: true } }))
  const editor = new Editor(doc)
  try {
    editor.select([child.id])
    editor.copy()
    editor.paste(false, { x: 80, y: 0 })
    const pasted = editor.state.selection[0]
    expect(pasted).not.toBe(child.id)
    expect(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[pasted], 'sketchModernLayout')).toBe(JSON.stringify({ flexItem: { preserveSpaceWhenHidden: true } }))
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})

test('#5873 duplicate preserves sketchModernLayout preserve-space binding', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Preserve space duplicate')
  const stack = node('frame', 0, 0, 300, 100)
  stack.layout = { ...defaultLayout(), mode: 'horizontal' }
  const child = node('rectangle', 0, 0, 40, 30)
  stack.children = [child.id]
  doc.nodes = { [stack.id]: stack, [child.id]: child }
  doc.pages[0].children = [stack.id]
  setSketchNodeBinding(doc, child, 'sketchModernLayout', JSON.stringify({ flexItem: { preserveSpaceWhenHidden: true } }))
  const editor = new Editor(doc)
  try {
    editor.select([child.id])
    const result = editor.duplicate()
    expect(result?.status).toBe('committed')
    const copy = editor.state.selection[0]
    expect(copy).not.toBe(child.id)
    expect(sketchReservesSpace(editor.state.doc, editor.state.doc.nodes[copy])).toBe(true)
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})

test('#5873 drag reordering counts hidden preserve-space items as flow placeholders', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Preserve space drag reorder')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 120, 20)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0], stackingOrder: 'last-on-top' }
  const a = node('rectangle', 0, 0, 40, 20)
  const b = node('rectangle', 0, 0, 40, 20)
  const c = node('rectangle', 0, 0, 40, 20)
  b.visible = false
  stack.children = [a.id, b.id, c.id]
  doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b, [c.id]: c }
  doc.pages[0].children = [stack.id]
  setSketchNodeBinding(doc, b, 'sketchModernLayout', JSON.stringify({ flexItem: { preserveSpaceWhenHidden: true } }))
  const editor = new Editor(doc)
  try {
    expect(editor.state.doc.nodes[c.id].transform[4]).toBeCloseTo(80, 8)
    editor.select([c.id])
    editor.begin('Move')
    expect(editor.previewLayoutOrder(c.id, { x: 40, y: 10 })).toBe(true)
    expect(editor.state.doc.nodes[stack.id].children).toEqual([a.id, c.id, b.id])
    editor.cancel()
    expect(stackDropPreview(editor, [c.id], { x: 40, y: 10 })?.before).toBe(b.id)
    expect(autoLayoutDropPreview(editor.state.doc, c.id, { x: 40, y: 10 })?.beforeId).toBe(b.id)
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})
