import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { authorSketchHotspot } from './sketch-hotspot'
import { setSketchOverlay, sketchOverlay, setSketchFlowOverlay, sketchFlowOverlay } from './sketch-overlay'
import { interfacePreference } from './interface-preference'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { writeSketchViewport } from './sketch-prototype-viewport'
import { assignFixedToViewport, prototypeFixedViews } from './prototype'
import { parseDocumentJson } from './document-compact-json'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'

test('#5360 a paintless Sketch hotspot is selectable inside the transformed rectangle, respecting locks', () => {
  const saved = interfacePreference.getSnapshot().uiMode
  const doc = blank()
  const shape = node('rectangle', 20, 30, 100, 60)
  shape.transform = [0, 1, -1, 0, 100, 30]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  authorSketchHotspot(doc, shape)
  interfacePreference.set({ uiMode: 'sketch' })
  const editor = new Editor(doc)
  try {
    expect(editor.hit({ x: 60, y: 100 }, true)).toBe(shape.id)
    expect(editor.hit({ x: 30, y: 105 }, true)).not.toBe(shape.id)
    editor.change('Lock', draft => { draft.nodes[shape.id].locked = true })
    expect(editor.hit({ x: 60, y: 100 }, true)).not.toBe(shape.id)
  } finally { editor.dispose(); interfacePreference.set({ uiMode: saved }) }
})

test('#5360 fixed and sticky are exclusive and native flags stay cleared after a Sketch round trip', () => {
  const doc = blank()
  doc.schemaVersion = 39
  const layer = node('rectangle', 10, 10, 40, 40)
  layer.name = 'Fixed layer'
  layer.stickyScroll = true
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  setSketchNodeBinding(doc, layer, 'sketchLayerFlags', JSON.stringify({ isFixedToViewport: true, nameIsFixed: true }))
  assignFixedToViewport(layer, true, doc)
  expect(layer.fixedToViewport).toBe(true)
  expect(layer.stickyScroll).toBeUndefined()
  assignFixedToViewport(layer, false, doc)
  expect(JSON.parse(readSketchNodeBinding(doc, layer, 'sketchLayerFlags')!)).toEqual({ nameIsFixed: true })
  const reopened = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(doc)))).document as DesignDocument
  const saved = Object.values(reopened.nodes).find(n => n.name === layer.name)!
  expect(saved).toBeDefined()
  expect(saved.fixedToViewport).not.toBe(true)
})

test('#5360 the Sketch viewport pins a footer above the fold without modifying the source', () => {
  const doc = blank()
  doc.schemaVersion = 37
  const root = node('frame', 80, 120, 390, 1600)
  const footer = node('rectangle', 0, 1540, 390, 60)
  footer.fixedToViewport = true
  root.children = [footer.id]
  root.prototypeOverflow = 'vertical'
  doc.nodes = { [root.id]:root, [footer.id]:footer }
  doc.pages[0].children = [root.id]
  writeSketchViewport(doc, root.id, { name:'Custom', width:390, height:844 })
  expect(prototypeFixedViews(doc, root.id, true, true, true)?.fixed.nodes[footer.id].transform[5]).toBe(784)
  expect(prototypeFixedViews(doc, root.id, true, true, false)?.fixed.nodes[footer.id].transform[5]).toBe(1540)
  expect(footer.transform[5]).toBe(1540)
})

test('#5360 a larger interaction region does not expand the group PNG or SVG', async () => {
  const { svgSource, rasterExportBounds } = await import('./export')
  const doc = blank(), group = node('group', 0, 0, 44, 44)
  const area = node('rectangle', 0, 0, 44, 44), icon = node('rectangle', 10, 10, 24, 24)
  group.children = [icon.id, area.id]
  doc.nodes = { [group.id]:group, [icon.id]:icon, [area.id]:area }
  doc.pages[0].children = [group.id]
  authorSketchHotspot(doc, area)
  const target = {kind:'selection' as const, nodeIds:[group.id]}
  const region = rasterExportBounds(doc, doc.pages[0].id, target)
  const svg = svgSource(doc, doc.pages[0].id, target)
  expect(region).toEqual({ x:10, y:10, width:24, height:24 })
  expect(svg.source).toMatch(/viewBox="(?:0 0|10 10) 24 24"/)
  expect(readSketchNodeBinding(doc, area, 'sketchSourceHotspot')).toBe('true')
  expect(area.visible).toBe(true)
})

test('#5360 removing a Sketch overlay restores navigation and keeps other targets intact', () => {
  const doc = blank(), home = node('frame'), target = node('frame'), other = node('frame')
  doc.pages[0].children = [home.id, target.id, other.id]
  doc.nodes = { [home.id]:home, [target.id]:target, [other.id]:other }
  setSketchOverlay(doc, target.id, 0)
  setSketchOverlay(doc, other.id, 1)
  setSketchFlowOverlay(doc, home, { toggle:true })
  doc.prototype = { interactions: { [home.id]: [{ trigger:'click', actions:[
    {kind:'overlay',target:target.id}, {kind:'overlay',target:other.id},
  ] }] } }
  setSketchOverlay(doc, target.id, undefined)
  expect(sketchOverlay(doc,target)).toBeUndefined()
  expect(doc.prototype.interactions[home.id][0].actions).toEqual([
    {kind:'navigate',target:target.id}, {kind:'overlay',target:other.id},
  ])
  expect(sketchFlowOverlay(doc,home)).toEqual({ toggle:true })
  setSketchOverlay(doc, other.id, undefined)
  expect(sketchFlowOverlay(doc,home)).toBeUndefined()
})
