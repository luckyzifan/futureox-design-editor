import { afterEach, expect, test } from 'vitest'
import { canvasMarqueeSelection } from './canvas-selection-workflows'
import { stampKeys, insertInstance } from './components'
import { Editor } from './engine'
import { allParents, apply, worldMatrix } from './geometry'
import { blank, node, paint, type Network } from './model'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function editorFor(doc: ReturnType<typeof blank>) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

const marqueeOptions = { deep: false, contained: false, additive: false, toggle: false }

test('#6245 transparent frame fallback keeps group and nested-frame shallow barriers', () => {
  const doc = blank(), group = node('group', 0, 0, 200, 200)
  const transparent = node('frame', 20, 20, 100, 100)
  transparent.fills = []
  transparent.strokes = []
  group.children = [transparent.id]
  doc.nodes = { [group.id]: group, [transparent.id]: transparent }
  doc.pages[0].children = [group.id]
  const editor = editorFor(doc)
  expect(editor.selectionHit({ x: 60, y: 60 })).toBe(group.id)
  expect(editor.selectionHit({ x: 60, y: 60 }, true)).toBe(transparent.id)
  editor.select([group.id])
  expect(editor.selectDeeper({ x: 60, y: 60 })).toEqual({ id: transparent.id, changed: true })

  const nestedDoc = blank(), outer = node('frame', 0, 0, 300, 200)
  const nested = node('frame', 50, 50, 150, 100), leaf = node('frame', 80, 70, 80, 60)
  for (const frame of [outer, nested, leaf]) {
    frame.fills = []
    frame.strokes = []
  }
  outer.children = [nested.id]
  nested.children = [leaf.id]
  nestedDoc.nodes = { [outer.id]: outer, [nested.id]: nested, [leaf.id]: leaf }
  nestedDoc.pages[0].children = [outer.id]
  const nestedEditor = editorFor(nestedDoc)
  expect(nestedEditor.selectionHit({ x: 150, y: 150 })).toBe(nested.id)
  expect(nestedEditor.selectionHit({ x: 150, y: 150 }, true)).toBe(leaf.id)
  nestedEditor.select([outer.id])
  expect(nestedEditor.selectionHit({ x: 150, y: 150 })).toBe(nested.id)
})

test('#6245 transparent frame fallback keeps the component instance boundary', () => {
  const doc = blank(), main = node('frame', 0, 0, 100, 100)
  const inner = node('frame', 10, 10, 60, 60)
  main.component = { variants: {}, properties: {} }
  main.fills = []
  main.strokes = []
  inner.fills = []
  inner.strokes = []
  main.children = [inner.id]
  doc.nodes = { [main.id]: main, [inner.id]: inner }
  doc.pages[0].children = [main.id]
  stampKeys(doc, main.id)
  const instance = insertInstance(doc, main.id, doc.pages[0].id, { x: 200, y: 0 })
  const editor = editorFor(doc)
  const derived = Object.values(editor.state.doc.nodes).find(node => node.instanceOrigin?.owner === instance)
  expect(derived?.kind).toBe('frame')
  const point = apply(worldMatrix(editor.state.doc, derived!.id, allParents(editor.state.doc)), { x: 5, y: 5 })
  expect(editor.selectionHit(point)).toBe(instance)
  expect(editor.selectionHit(point, true)).toBe(derived!.id)
  editor.select([instance])
  expect(editor.selectDeeper(point)).toEqual({ id: derived!.id, changed: true })
})

test.each([
  { name: 'rounded', radii: [50, 50, 50, 50] as [number, number, number, number], smoothing: 0 },
  { name: 'smoothed', radii: [30, 30, 30, 30] as [number, number, number, number], smoothing: 0.6 },
])('#6245 transparent $name frames use their true contour for shallow, deep and double-click picking', ({ radii, smoothing }) => {
  const doc = blank(), frame = node('frame', 0, 0, 100, 100)
  frame.fills = []
  frame.strokes = []
  frame.radii = [...radii]
  frame.smoothing = smoothing
  doc.nodes = { [frame.id]: frame }
  doc.pages[0].children = [frame.id]
  const editor = editorFor(doc)
  expect(editor.selectionHit({ x: 50, y: 50 })).toBe(frame.id)
  expect(editor.selectionHit({ x: 50, y: 50 }, true)).toBe(frame.id)
  expect(editor.selectDeeper({ x: 50, y: 50 })).toEqual({ id: frame.id, changed: true })
  expect(editor.selectionHit({ x: 1, y: 1 })).toBeNull()

  const groupDoc = blank(), group = node('group', 0, 0, 200, 200), child = node('frame', 20, 20, 100, 100)
  child.fills = []
  child.strokes = []
  child.radii = [...radii]
  child.smoothing = smoothing
  group.children = [child.id]
  groupDoc.nodes = { [group.id]: group, [child.id]: child }
  groupDoc.pages[0].children = [group.id]
  const grouped = editorFor(groupDoc)
  expect(grouped.selectionHit({ x: 70, y: 70 })).toBe(group.id)
  expect(grouped.selectionHit({ x: 70, y: 70 }, true)).toBe(child.id)
  grouped.select([group.id])
  expect(grouped.selectDeeper({ x: 70, y: 70 })).toEqual({ id: child.id, changed: true })
})

test('#6245 transparent rounded frames still let clicks and deep picks reach lower layers', () => {
  const doc = blank(), frame = node('frame', 0, 0, 100, 100), lower = node('rectangle', 0, 0, 100, 100)
  frame.fills = []
  frame.strokes = []
  frame.radii = [50, 50, 50, 50]
  lower.fills = [paint('#3366ff')]
  doc.nodes = { [frame.id]: frame, [lower.id]: lower }
  doc.pages[0].children = [lower.id, frame.id]
  const editor = editorFor(doc)
  for (const point of [{ x: 50, y: 50 }, { x: 1, y: 1 }]) {
    expect(editor.selectionHit(point)).toBe(lower.id)
    expect(editor.selectionHit(point, true)).toBe(lower.id)
  }
})

test('#6245 rotated groups marquee with current descendant bounds instead of stale authored dimensions', () => {
  const doc = blank(), group = node('group', 0, 0, 100, 100), child = node('rectangle', 200, 0, 100, 100)
  const s = Math.SQRT1_2
  group.transform = [s, -s, s, s, 0, 0]
  child.fills = [paint('#ffffff')]
  group.children = [child.id]
  doc.nodes = { [group.id]: group, [child.id]: child }
  doc.pages[0].children = [group.id]
  const editor = editorFor(doc)
  const entries = editor.entries(), page = doc.pages[0].id
  const center = apply(group.transform, { x: 250, y: 50 })
  expect(canvasMarqueeSelection(doc, page, [], entries,
    { x: center.x - 10, y: center.y - 10, width: 20, height: 20 }, marqueeOptions)).toEqual([group.id])
  const stale = apply(group.transform, { x: 50, y: 50 })
  expect(canvasMarqueeSelection(doc, page, [], entries,
    { x: stale.x - 5, y: stale.y - 5, width: 10, height: 10 }, marqueeOptions)).toEqual([])
})

test('#6245 rotated boolean marquee follows real contours rather than its solid box', () => {
  const doc = blank(), shape = node('vector', 0, 0, 100, 100)
  doc.schemaVersion = 4
  const vertices = [
    [0, 0], [100, 0], [100, 100], [0, 100],
    [25, 25], [75, 25], [75, 75], [25, 75],
  ].map(([x, y], index) => ({ id: `v${index}`, x, y }))
  const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4]]
    .map(([from, to], index) => ({ id: `e${index}`, from: `v${from}`, to: `v${to}` }))
  const network: Network = { vertices, edges, fillRule: 'evenodd' }
  const s = Math.SQRT1_2
  const outer = node('rectangle', 0, 0, 100, 100), inner = node('rectangle', 25, 25, 50, 50)
  shape.booleanOperation = 'subtract'
  shape.network = network
  shape.fills = [paint('#ff5500')]
  shape.transform = [s, -s, s, s, 0, 0]
  shape.children = [outer.id, inner.id]
  outer.fills = [paint('#ff5500')]
  inner.fills = [paint('#ff5500')]
  doc.nodes = { [shape.id]: shape, [outer.id]: outer, [inner.id]: inner }
  doc.pages[0].children = [shape.id]
  const editor = editorFor(doc)
  const entries = editor.entries(), page = doc.pages[0].id
  const band = apply(shape.transform, { x: 50, y: 12 })
  expect(canvasMarqueeSelection(doc, page, [], entries,
    { x: band.x - 10, y: band.y - 10, width: 20, height: 20 }, marqueeOptions)).toEqual([shape.id])
  const hole = apply(shape.transform, { x: 50, y: 50 })
  expect(canvasMarqueeSelection(doc, page, [], entries,
    { x: hole.x - 5, y: hole.y - 5, width: 10, height: 10 }, marqueeOptions)).toEqual([])
})
