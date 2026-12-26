import { afterEach, expect, test } from 'vitest'
import { allParents } from './geometry'
import { blank, defaultLayout, node, type DesignNode } from './model'
import { emptySystem } from './design-system'
import { autoLayoutInsertionParent, canvasDropFrame, canvasMoveKeepsContainer, createCanvasDropIndex, retainedFigmaAutoLayoutTrack } from './canvas-drop'
import { interfacePreference } from './interface-preference'

const original = interfacePreference.getSnapshot()
afterEach(() => interfacePreference.set(original))

function scene(...nodes: DesignNode[]) {
  const doc = blank()
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  const children = new Set(nodes.flatMap(n => n.children))
  doc.pages[0].children = nodes.filter(n => !children.has(n.id)).map(n => n.id)
  return { doc, page: doc.pages[0].id, parents: allParents(doc) }
}

test('non-invertible frames do not suppress valid drop targets or retain a singular track', () => {
  const back = node('frame', 0, 0, 200, 200), front = node('frame', 0, 0, 100, 100)
  const item = node('rectangle', 0, 0, 10, 10)
  front.transform = [0, 0, 0, 1, 0, 0]
  front.layout = { ...defaultLayout(), mode: 'horizontal' }
  front.children = [item.id]
  const { doc, page, parents } = scene(back, front, item)
  expect(canvasDropFrame(doc, page, [], { x: 10, y: 10 })).toBe(back.id)
  expect(retainedFigmaAutoLayoutTrack(doc, page, [item.id], { x: 10, y: 10 }, parents, { uiMode: 'figma' })).toBeUndefined()
})

test('mask geometry filters direct and nested frame hits with live chain breaks during a gesture', () => {
  const mask = node('ellipse', 0, 0, 100, 100), frame = node('frame', 0, 0, 200, 200)
  mask.mask = true
  mask.maskType = 'shape'
  const inner = node('frame', 0, 0, 150, 150)
  frame.children = [inner.id]
  const { doc, page } = scene(mask, frame, inner)
  const index = createCanvasDropIndex(doc, page)
  const hit = (x: number, y: number) => canvasDropFrame(doc, page, [], { x, y }, false, index)
  expect(hit(50, 50)).toBe(inner.id)
  expect(hit(4, 4)).toBeUndefined()
  expect(hit(180, 180)).toBeUndefined()
  mask.visible = false
  expect(hit(4, 4)).toBeUndefined()
  expect(hit(50, 50)).toBe(inner.id)
  frame.maskChain = 'break'
  expect(hit(4, 4)).toBe(inner.id)
  expect(hit(180, 180)).toBe(frame.id)
})

test('Sketch forced drags stay grouped only for a mask itself and its clipped members', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const group = node('group')
  const [below, mask, inside, stop, after] = Array.from({ length: 5 }, () => node('rectangle'))
  mask.mask = true
  stop.maskChain = 'break'
  const layers = [below, mask, inside, stop, after]
  group.children = layers.map(n => n.id)
  const { doc, parents } = scene(group, ...layers)
  expect(layers.map(n => canvasMoveKeepsContainer(doc, n.id, true, parents))).toEqual([false, true, true, false, false])
})

test('grid flows retain children while editable component masters admit insertion only on writable pages', () => {
  const grid = node('frame', 0, 0, 300, 200), item = node('rectangle', 0, 0, 10, 10)
  grid.layout = { ...defaultLayout(), mode: 'grid' }
  grid.children = [item.id]
  const { doc, page, parents } = scene(grid, item)
  const point = { x: 80, y: 30 }
  expect(retainedFigmaAutoLayoutTrack(doc, page, [item.id], point, parents, { uiMode: 'figma' })).toBe(grid.id)
  grid.component = { variants: {}, properties: {} }
  expect(autoLayoutInsertionParent(doc, page, point, [item.id])).toBe(grid.id)
  expect(autoLayoutInsertionParent(doc, page, point)).toBe(grid.id)
  delete grid.component
  doc.designSystem = emptySystem()
  doc.designSystem.sketchContainers = { sketchAuxiliaryPages: { [page]: 'Aux' } }
  expect(autoLayoutInsertionParent(doc, page, point, [item.id])).toBeUndefined()
  expect(autoLayoutInsertionParent(doc, page, point)).toBeUndefined()
})
