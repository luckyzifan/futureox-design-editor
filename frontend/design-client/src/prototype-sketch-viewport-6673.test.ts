import { expect, test } from 'vitest'
import { blank, defaultLayout, node, paint } from './model'
import { scene } from './geometry'
import { nestedPrototypeScroll, nestedPrototypeView } from './prototype-nested-scroll'
import { writeSketchViewport } from './sketch-prototype-viewport'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { encodeDocumentBinary } from './kernel/binfmt'

function fixture() {
  const doc = blank('Nested viewport')
  doc.schemaVersion = 44
  const root = node('frame', 0, 0, 200, 160)
  const list = node('frame', 20, 20, 160, 120)
  const head = node('rectangle', 0, 0, 160, 60)
  const tail = node('rectangle', 0, 60, 160, 60)
  root.children = [list.id]
  list.children = [head.id, tail.id]
  list.prototypeOverflow = 'vertical'
  root.clip = list.clip = true
  root.fills = [paint('#ffffff')]
  head.fills = [paint('#ff0000')]
  tail.fills = [paint('#0000ff')]
  doc.pages[0].children = [root.id]
  for (const item of [root, list, head, tail]) doc.nodes[item.id] = item
  writeSketchViewport(doc, list.id, { name: 'Custom', width: 80, height: 50 })
  return { doc, root, list, head, tail }
}

test('#6673 Sketch clip, wheel ownership and software pixels move together without editing the FD', () => {
  const { doc, root, list } = fixture()
  const source = encodeDocumentBinary(doc)
  const engine = new VectorEngine()
  const pageId = doc.pages[0].id
  const sample = (y: number, sketch: boolean) => {
    const view = nestedPrototypeView(doc, root.id, { [list.id]: { x: 0, y } }, true, false, undefined, sketch)
    const wheel = (x: number, y: number) =>
      nestedPrototypeScroll(view, scene(view.doc, pageId), { x, y }, { x: 0, y: 500 }, {})
    engine.load_document(JSON.stringify(view.doc))
    const rgba = engine.render_rgba(JSON.stringify({
      pageId, width: 200, height: 160, view: { x: 0, y: 0, zoom: 1 },
      transparent: true, grid: false, rasterProfile: 'analytic',
    }))
    const pixel = (x: number, y: number) => {
      const start = (y * 200 + x) * 4
      return Array.from(rgba.subarray(start, start + 4))
    }
    return { wheel, pixels: [pixel(50, 40), pixel(130, 40), pixel(50, 100)] }
  }
  const white = [255, 255, 255, 255], red = [255, 0, 0, 255], blue = [0, 0, 255, 255]
  try {
    const initial = sample(0, true)
    expect(initial.pixels).toEqual([red, white, white])
    expect(initial.wheel(130, 40)).toBeUndefined()
    expect(initial.wheel(50, 100)).toBeUndefined()
    expect(initial.wheel(50, 40)).toEqual({ id: list.id, x: 0, y: 70 })
    expect(sample(70, true).pixels).toEqual([blue, white, white])
    expect(sample(70, false).pixels).toEqual([red, red, blue])
    expect(encodeDocumentBinary(doc)).toEqual(source)
    list.prototypeOverflow = 'none'
    expect(sample(70, true).pixels).toEqual([red, red, blue])
  } finally { engine.free() }
})

test('#6673 an overlay limits the outer scroll range to the visible nested viewport', () => {
  const { doc, root, list, tail } = fixture()
  root.prototypeOverflow = 'both'
  list.prototypeOverflow = 'both'
  list.transform = [1, 0, 0, 1, 160, 130]
  const group = node('group')
  group.children = [list.id]
  doc.nodes[group.id] = group
  root.children = [group.id]
  const fixed = node('rectangle', 140, 100, 20, 20)
  fixed.fixedToViewport = true
  fixed.constraints = { horizontal: 'end', vertical: 'end' }
  list.children.push(fixed.id)
  doc.nodes[fixed.id] = fixed
  const view = nestedPrototypeView(doc, root.id, {
    [list.id]: { x: 300, y: 300 }, [root.id]: { x: 300, y: 300 },
  }, true, true, { width: 90, height: 65 }, true)
  expect(view.ranges.get(root.id)?.max).toEqual({ x: 150, y: 115 })
  expect(view.ranges.get(list.id)?.max).toEqual({ x: 80, y: 70 })
  expect(view.doc.nodes[fixed.id].transform.slice(4)).toEqual([60, 30])
  expect(view.doc.nodes[tail.id].transform.slice(4)).toEqual([-80, -10])
  expect(view.doc.nodes[root.id]).toMatchObject({ width: 200, height: 160 })
})

test('#6673 preserve solved siblings and clip extents across a grouped, rotated Sketch scroll area', () => {
  const { doc, root, list } = fixture()
  const outer = node('frame', 0, 0, 120, 100)
  const group = node('group')
  const sibling = node('rectangle', 200, 0, 10, 10)
  const layout = { ...defaultLayout(), mode: 'horizontal' as const }
  root.layout = layout
  root.children = [outer.id, sibling.id]
  outer.prototypeOverflow = 'both'
  outer.children = [group.id]
  group.children = [list.id]
  list.transform = [0, 1, -1, 0, 140, 40]
  for (const item of [outer, group, sibling]) doc.nodes[item.id] = item
  const view = nestedPrototypeView(doc, root.id, {}, true, false, undefined, true)
  expect(view.ranges.get(outer.id)?.max).toEqual({ x: 20, y: 20 })
  expect(view.doc.nodes[root.id].layout).toBeUndefined()
  expect(view.doc.nodes[sibling.id].transform).toEqual(sibling.transform)
  expect(root.layout).toBe(layout)
  expect(list.transform).toEqual([0, 1, -1, 0, 140, 40])
})

test('#6673 wider viewports retain fractional dimensions and invalid bindings leave the frame unchanged', () => {
  const { doc, root, list } = fixture()
  const project = () => nestedPrototypeView(doc, root.id, {}, true, false, undefined, true)
  writeSketchViewport(doc, list.id, { name: 'Large', width: 170.5, height: 130.25 })
  expect(project().doc.nodes[list.id]).toMatchObject({ width: 170.5, height: 130.25 })
  expect(project().ranges.get(list.id)?.max).toEqual({ x: 0, y: 0 })
  list.bindings = { sketchPrototypeViewport: '{"name":"Invalid","width":0,"height":20}' }
  expect(project().doc).toBe(doc)
  expect(project().ranges.get(list.id)?.viewport).toBeUndefined()
})
