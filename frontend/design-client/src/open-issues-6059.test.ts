import { stackInsertionIndex } from './stack-drag-preview'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node } from './model'
import { displayedLayerChildren, layerFlowOrder } from './layer-order'
import { editSketchStack, sketchStackArrowPlan } from './sketch-stack-commands'
import { layoutHandleForPair, layoutHandles } from './canvas-layout-handles'
import { restoreCanvasDropSizing } from './layout-sizing'
import { sameStackDrop, stackDropPreview } from './stack-drag-preview'

const editors: Editor[] = []
afterEach(() => {
  interfacePreference.reset()
  for (const editor of editors.splice(0)) editor.dispose()
})

test('#6059 new Sketch Stack defaults to first-on-top while preserving visual flow', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch stack defaults')
  doc.schemaVersion = 38
  const left = node('rectangle', 10, 10, 40, 20)
  const right = node('rectangle', 70, 10, 40, 20)
  left.name = 'Left'; right.name = 'Right'
  doc.nodes = { [left.id]: left, [right.id]: right }
  doc.pages[0].children = [left.id, right.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([left.id, right.id])
  editor.autoLayout('horizontal')
  const stack = editor.state.doc.nodes[editor.state.selection[0]]
  expect(stack.layout?.stackingOrder).toBe('first-on-top')
  expect(stack.children).toEqual([right.id, left.id])
  expect(editor.state.doc.nodes[left.id].transform[4]).toBeLessThan(editor.state.doc.nodes[right.id].transform[4])
  expect(displayedLayerChildren(stack, stack.children, true)).toEqual([left.id, right.id])
})

test('#6059 switching Sketch stacking order mirrors all painter slots without reversing the layer list', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Stacking order')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 200, 80)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [0, 0, 0, 0], stackingOrder: 'first-on-top' }
  const a = node('rectangle', 0, 0, 40, 20)
  const b = node('rectangle', 50, 0, 40, 20)
  const badge = node('rectangle', 10, 10, 12, 12)
  badge.sizing = { ...defaultSizing(), absolute: true }
  stack.children = [badge.id, b.id, a.id]
  doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b, [badge.id]: badge }
  doc.pages[0].children = [stack.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([stack.id])
  const before = displayedLayerChildren(editor.state.doc.nodes[stack.id], editor.state.doc.nodes[stack.id].children, true)
  editSketchStack(editor, 'sketch-stack-layering-last')
  const after = editor.state.doc.nodes[stack.id]
  expect(after.layout?.stackingOrder).toBe('last-on-top')
  expect(after.children).toEqual([a.id, b.id, badge.id])
  expect(layerFlowOrder(after, true)).toBe(true)
  expect(displayedLayerChildren(after, after.children, true)).toEqual(before)
})

test('#6059 dragging relative layers into and out of a Stack recalculates ratios and keeps visual size', () => {
  const doc = blank('Relative drag')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 400, 200)
  const stack = node('frame', 400, 0, 200, 100)
  stack.bindings = { sketchStack: 'true' }
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0], stackingOrder: 'last-on-top' }
  const fixed = node('rectangle', 0, 0, 100, 50)
  const child = node('rectangle', 0, 0, 100, 50)
  child.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.25 }
  frame.children = []
  stack.children = [fixed.id, child.id]
  doc.nodes = { [frame.id]: frame, [stack.id]: stack, [fixed.id]: fixed, [child.id]: child }
  doc.pages[0].children = [frame.id, stack.id]
  restoreCanvasDropSizing(doc, new Map([[child.id, structuredClone(child.sizing)]]), [child.id], false)
  expect(doc.nodes[child.id].sizing?.width).toBe('relative')
  expect(doc.nodes[child.id].sizing?.widthRatio).toBeCloseTo(1, 10)

  const target = node('frame', 0, 0, 400, 200)
  target.children = [child.id]
  stack.children = [fixed.id]
  frame.children = []
  doc.nodes[target.id] = target
  doc.pages[0].children = [stack.id, target.id]
  restoreCanvasDropSizing(doc, new Map([[child.id, { ...defaultSizing(), width: 'relative', widthRatio: 0.5 }]]), [child.id], false)
  expect(doc.nodes[child.id].sizing?.width).toBe('relative')
  expect(doc.nodes[child.id].sizing?.widthRatio).toBeCloseTo(0.25, 10)
})

test('#6059 deep negative gap preview reorders by slot rather than an assumed ascending center list', () => {
  const doc = blank('Negative gap reorder')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 300, 80)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: -70, padding: [0, 0, 0, 0], stackingOrder: 'last-on-top' }
  const a = node('rectangle', 0, 0, 60, 40)
  const b = node('rectangle', -10, 0, 60, 40)
  const c = node('rectangle', -20, 0, 60, 40)
  stack.children = [a.id, b.id, c.id]
  doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b, [c.id]: c }
  doc.pages[0].children = [stack.id]
  const editor = new Editor(doc)
  editors.push(editor)
  // Layout normalizes negative coordinates before the gesture. Aim at
  // the midpoint of the two remaining *displayed* slots.
  const center = (id: string) => editor.state.doc.nodes[id].transform[4] + editor.state.doc.nodes[id].width / 2
  const centers = [center(b.id), center(c.id)]
  expect(centers[0]).toBeGreaterThan(centers[1])
  expect(stackInsertionIndex(centers, centers[0] + 1)).toBe(0)
  expect(stackInsertionIndex(centers, centers[1] - 1)).toBe(2)
  editor.begin('Reorder')
  expect(editor.previewLayoutOrder(a.id, { x: (centers[0] + centers[1]) / 2, y: 20 })).toBe(true)
  expect(editor.state.doc.nodes[stack.id].children).toEqual([b.id, a.id, c.id])
  editor.cancel()
})

test('#6059 deep negative gap keeps a live spacing handle for the captured pair', () => {
  const doc = blank('Negative gap handle')
  const stack = node('frame', 0, 0, 200, 80)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: -70, padding: [0, 0, 0, 0] }
  const a = node('rectangle', 0, 0, 60, 40)
  const b = node('rectangle', 0, 0, 60, 40)
  stack.children = [a.id, b.id]
  doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [stack.id]
  const handle = layoutHandles(doc, stack.id).find(item => item.property === 'gap' && item.axis === 'x')
  expect(handle).toBeDefined()
  expect(handle?.pair).toEqual([a.id, b.id])
  const live = layoutHandleForPair(doc, stack.id, [a.id, b.id], 'x', handle!.key)
  expect(live?.point).toEqual({ x: 30, y: 20 })
  doc.nodes[b.id].transform[4] = 5
  const moved = layoutHandleForPair(doc, stack.id, [a.id, b.id], 'x', handle!.key)
  expect(moved?.point.x).toBeCloseTo(32.5, 10)
})

test('#6059 wrapped Stack arrow keys move items across rows', () => {
  const doc = blank('Wrapped arrows')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 120, 80)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 0, lineGap: 0, padding: [0, 0, 0, 0], stackingOrder: 'last-on-top' }
  const a = node('rectangle', 0, 0, 50, 30)
  const b = node('rectangle', 60, 0, 50, 30)
  const c = node('rectangle', 0, 40, 50, 30)
  const d = node('rectangle', 60, 40, 50, 30)
  stack.children = [a.id, b.id, c.id, d.id]
  doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b, [c.id]: c, [d.id]: d }
  doc.pages[0].children = [stack.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([c.id])
  expect(sketchStackArrowPlan(editor, 'ArrowUp', false)?.get(stack.id)).toEqual([c.id, b.id, a.id, d.id])
  // c has a right-hand neighbor on the same row. The last cell is the
  // boundary case, while the assertion above exercises cross-row movement.
  expect(sketchStackArrowPlan(editor, 'ArrowRight', false)?.get(stack.id)).toEqual([a.id, b.id, d.id, c.id])
  editor.select([d.id])
  expect(sketchStackArrowPlan(editor, 'ArrowRight', false)?.size).toBe(0)
})

test('#6059 dragging inside a Stack reports a parent-local insertion indicator', () => {
  const doc = blank('Insertion indicator')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 200, 60)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0], stackingOrder: 'last-on-top' }
  const a = node('rectangle', 0, 0, 100, 60)
  const b = node('rectangle', 100, 0, 100, 60)
  stack.children = [a.id, b.id]
  doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [stack.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const start = stackDropPreview(editor, [a.id], { x: 50, y: 30 })
  expect(start).toEqual({ frameId: stack.id, mode: 'horizontal', axis: 'x', x1: 100, y1: 0, x2: 100, y2: 60, before: b.id })
  expect(sameStackDrop(start, { ...start! })).toBe(true)
  const end = stackDropPreview(editor, [a.id], { x: 180, y: 30 })
  expect(end).toMatchObject({ frameId: stack.id, axis: 'x', x1: 200, before: undefined })
  expect(sameStackDrop(start, end)).toBe(false)
})

test('#6059 Alt-drag copy inside a Stack previews reordered flow before release', () => {
  const doc = blank('Copy reorder preview')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 200, 60)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0], stackingOrder: 'last-on-top' }
  const a = node('rectangle', 0, 0, 100, 60)
  const b = node('rectangle', 100, 0, 100, 60)
  stack.children = [a.id, b.id]
  doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [stack.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([a.id])
  editor.begin('Drag copy')
  const [copy] = editor.moveDuplication(true, [a.id])
  expect(editor.state.doc.nodes[copy].sizing?.absolute).toBe(true)
  expect(editor.previewLayoutOrder(copy, { x: 180, y: 30 })).toBe(true)
  expect(editor.state.doc.nodes[stack.id].children).toEqual([a.id, b.id, copy])
  expect(editor.state.doc.nodes[copy].sizing?.absolute).toBe(false)
  editor.cancel()
})
