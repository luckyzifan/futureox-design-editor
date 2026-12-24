import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, validateDocument } from './model'
import { assignFixedToViewport, prototypeFixedViews } from './prototype'
import { writeSketchViewport } from './sketch-prototype-viewport'

function scrollingFrame() {
  const doc = blank('fixed prototype')
  doc.schemaVersion = 37
  const frame = node('frame', 10, 20, 320, 640)
  frame.prototypeOverflow = 'vertical'
  const header = node('group', 0, 0, 320, 64); header.name = 'Header'; header.fixedToViewport = true
  const body = node('rectangle', 0, 64, 320, 900); body.name = 'Body'
  const badge = node('ellipse', 280, 20, 24, 24); badge.name = 'Badge'; badge.fixedToViewport = true
  header.children = [badge.id]
  frame.children = [header.id, body.id]
  doc.nodes = Object.fromEntries([frame, header, body, badge].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  return { doc, frame, header, body, badge }
}

test('a fixed layer is hidden in the scrolling view and kept in an unscrolled overlay view', () => {
  const { doc, frame, header, body, badge } = scrollingFrame()
  expect(validateDocument(doc)).toBe(doc)
  const views = prototypeFixedViews(doc, frame.id, true)!
  expect(views.ids.sort()).toEqual([header.id, badge.id].sort())
  expect(views.topIds).toEqual([header.id])
  expect(views.main.nodes[header.id].visible).toBe(false)
  expect(views.main.nodes[body.id].visible).toBe(true)
  expect(views.fixed.nodes[header.id].visible).toBe(true)
  expect(views.fixed.nodes[badge.id].visible).toBe(true)
  expect(views.fixed.nodes[body.id].visible).toBe(false)
  expect(views.fixed.nodes[frame.id].fills).toEqual([])
  expect(views.fixed.pages[0].background).toBe('color(srgb 0 0 0 / 0)')
  expect(doc.nodes[header.id].fixedToViewport).toBe(true)
})

test('nested fixed layers follow their pinned ancestor and the scrolling frame itself is ignored', () => {
  const { doc, frame, header, body, badge } = scrollingFrame()
  doc.nodes[frame.id].fixedToViewport = true
  const views = prototypeFixedViews(doc, frame.id)!
  expect(views.ids.sort()).toEqual([header.id, badge.id].sort())
  expect(views.topIds).toEqual([header.id])
  expect(views.main.nodes[frame.id].visible).toBe(true)
  delete doc.nodes[frame.id].fixedToViewport
  doc.nodes[body.id].fixedToViewport = true
  const both = prototypeFixedViews(doc, frame.id)!
  expect(both.ids.sort()).toEqual([header.id, badge.id, body.id].sort())
  expect(both.topIds.sort()).toEqual([header.id, body.id].sort())
  expect(both.main.nodes[header.id].visible).toBe(false)
  expect(both.main.nodes[body.id].visible).toBe(false)
  expect(both.fixed.nodes[header.id].visible).toBe(true)
})

test('a frame without fixed descendants needs no second surface', () => {
  const { doc, frame, header } = scrollingFrame()
  delete header.fixedToViewport
  for (const child of header.children) delete doc.nodes[child].fixedToViewport
  expect(prototypeFixedViews(doc, frame.id)).toBeNull()
})

test('a fixed footer authored past the scrolling content pins to the viewport bottom', () => {
  const { doc, frame, body } = scrollingFrame()
  const footer = node('rectangle', 0, 1200, 320, 60)
  footer.name = 'Footer'
  footer.fixedToViewport = true
  doc.nodes[footer.id] = footer
  frame.children.push(footer.id)
  expect(validateDocument(doc)).toBe(doc)
  const views = prototypeFixedViews(doc, frame.id, true)!
  // The frame starts at y=20 and is 640 tall, so the viewport bottom is 660.
  const footerTransform = views.fixed.nodes[footer.id].transform
  expect(footerTransform[5] + 20 + 60).toBeCloseTo(660, 9)
  // A fixed layer that already sits inside the viewport keeps its position.
  expect(views.fixed.nodes[body.id].transform).toEqual(doc.nodes[body.id].transform)
})

test('constraint-anchored fixed bars pin to the matching viewport edge', () => {
  const { doc, frame } = scrollingFrame()
  const rightBar = node('rectangle', 900, 0, 40, 200)
  rightBar.fixedToViewport = true
  rightBar.constraints = { horizontal: 'end', vertical: 'start' }
  const leftBar = node('rectangle', -300, 0, 40, 200)
  leftBar.fixedToViewport = true
  leftBar.constraints = { horizontal: 'start', vertical: 'start' }
  doc.nodes[rightBar.id] = rightBar
  doc.nodes[leftBar.id] = leftBar
  frame.children.push(rightBar.id, leftBar.id)
  expect(validateDocument(doc)).toBe(doc)
  const views = prototypeFixedViews(doc, frame.id, true)!
  // Frame x=10..330: the right bar's right edge lands on 330, the left bar's
  // left edge on 10.
  expect(views.fixed.nodes[rightBar.id].transform[4] + 10 + 40).toBeCloseTo(330, 9)
  expect(views.fixed.nodes[leftBar.id].transform[4] + 10).toBeCloseTo(10, 9)
})

test('clearing the pin drops an imported Sketch flag and keeps unrelated flags', () => {
  const layer = node('rectangle', 0, 0, 40, 20)
  layer.bindings = { sketchLayerFlags: JSON.stringify({ isFixedToViewport: true, nameIsFixed: true }) }
  assignFixedToViewport(layer, true)
  expect(layer.fixedToViewport).toBe(true)
  expect(JSON.parse(layer.bindings!.sketchLayerFlags!)).toEqual({ isFixedToViewport: true, nameIsFixed: true })
  assignFixedToViewport(layer, false)
  expect(layer.fixedToViewport).toBeUndefined()
  expect(JSON.parse(layer.bindings!.sketchLayerFlags!)).toEqual({ nameIsFixed: true })
})

test('authoring the pin promotes schema 37 and undo restores the previous document', () => {
  const doc = blank('pin')
  const layer = node('rectangle', 8, 8, 40, 20)
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  const editor = new Editor(doc)
  try {
    const before = editor.state.doc
    const result = editor.change('设置滚动固定', draft => {
      assignFixedToViewport(draft.nodes[layer.id], true)
    })
    expect(result?.status).toBe('committed')
    expect(editor.state.doc.schemaVersion).toBe(37)
    expect(editor.state.doc.nodes[layer.id].fixedToViewport).toBe(true)
    expect(validateDocument(editor.state.doc).schemaVersion).toBe(37)
    editor.undo()
    expect(editor.state.doc).toBe(before)
    expect(editor.state.doc.schemaVersion).toBe(2)
    editor.redo()
    expect(editor.state.doc.nodes[layer.id].fixedToViewport).toBe(true)
    expect(editor.state.doc.schemaVersion).toBe(37)
  } finally {
    editor.dispose()
  }
})


test('custom viewport preservation keeps authored bottom and right margins for tall and wide frames', () => {
  const doc = blank('fixed margins')
  doc.schemaVersion = 37
  const root = node('frame', 80, 120, 1600, 1600)
  root.prototypeOverflow = 'vertical'
  const footer = node('rectangle', 0, 1500, 300, 60)
  footer.fixedToViewport = true
  const rightBar = node('rectangle', 1480, 0, 80, 100)
  rightBar.fixedToViewport = true
  rightBar.constraints = { horizontal: 'end', vertical: 'start' }
  const body = node('rectangle', 0, 0, 1600, 1600)
  root.children = [body.id, footer.id, rightBar.id]
  doc.nodes = Object.fromEntries([root, body, footer, rightBar].map(item => [item.id, item]))
  doc.pages[0].children = [root.id]
  writeSketchViewport(doc, root.id, { name: 'Custom', width: 390, height: 844 })
  const views = prototypeFixedViews(doc, root.id, true, true, true)!
  expect(views.fixed.nodes[footer.id].transform[5]).toBeCloseTo(744, 9)
  expect(views.fixed.nodes[rightBar.id].transform[4]).toBeCloseTo(270, 9)
  expect(doc.nodes[footer.id].transform).toEqual([1, 0, 0, 1, 0, 1500])
})
