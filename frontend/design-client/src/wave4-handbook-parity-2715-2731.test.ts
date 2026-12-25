import { expect, test } from 'vitest'
import { tidyOffsets } from './align-engine'
import { planBatchRename } from './batch-rename'
import { applySampledColorToNode } from './canvas-color-picker'
import { devHandoffCode } from './dev-handoff'
import { smartSelection, smartSpacing, smartReorder } from './smart-selection'
import { fillNodeWithPlacedImage } from './image-editing'
import { blank, node, paint, stroke, type Bounds } from './model'
import { Editor } from './engine'
import { copyProperties, pasteProperties, readProperties } from './property-clipboard'
import { sketchSourceOverrideInventory } from './sketch-source-overrides'
import { interfacePreference } from './interface-preference'
import { emptySystem } from './design-system'
import { roundSelectionToPixels } from './sketch-pixel-alignment'
import { reverseSelectionPath } from './sketch-path-commands'

const rect = (x: number, y: number, width: number, height: number): Bounds => ({ x, y, width, height })
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lT7j5QAAAABJRU5ErkJggg=='

test('#2718 every Smart Selection gap handle moves the whole run in one undo', () => {
  const doc = blank('spacing')
  const row = [0, 60, 120].map(x => node('rectangle', x, 0, 40, 40))
  for (const shape of row) doc.nodes[shape.id] = shape
  doc.pages[0].children = row.map(shape => shape.id)
  const editor = new Editor(doc)
  const model = smartSelection(editor.state.doc, editor.state.page, row.map(shape => shape.id))!
  const patches = smartSpacing(editor.state.doc, model, 'x', 35)
  for (const [id, patch] of Object.entries(patches)) Object.assign(editor.state.doc.nodes[id], patch)
  expect(row.map(shape => editor.state.doc.nodes[shape.id].transform[4])).toEqual([0, 75, 150])
  expect(smartSelection(editor.state.doc, editor.state.page, row.map(shape => shape.id))!.gapX).toBe(35)
  editor.dispose()
})

test('#2718 asymmetic grid Tidy forms one Smart Selection and a lone tail starts in column zero', () => {
  const rects = [
    rect(0, 0, 40, 40), rect(60, 0, 80, 40), rect(160, 0, 40, 40),
    rect(0, 60, 80, 40), rect(100, 60, 40, 40), rect(160, 60, 40, 40),
    rect(35, 140, 40, 40),
  ]
  const moved = rects.map((item, index) => {
    const delta = tidyOffsets(rects)![index]
    return { ...item, x: item.x + delta.x, y: item.y + delta.y }
  })
  expect(moved[6].x).toBe(0)
  const doc = blank('tidy')
  const nodes = moved.slice(0, 6).map((box, index) => {
    const item = node('rectangle', box.x, box.y, box.width, box.height)
    item.name = `r${index}`
    doc.nodes[item.id] = item
    return item
  })
  doc.pages[0].children = nodes.map(item => item.id)
  const model = smartSelection(doc, doc.pages[0].id, nodes.map(item => item.id), undefined, true)
  expect(model).not.toBeNull()
  expect(model!.gapsX ? new Set(model!.gapsX.map(value => Math.round(value * 1000))).size : 1).toBe(1)
})

test('#2718 reordering unequal grid cells reflows columns without overlap', () => {
  const doc = blank('reorder')
  const cells = [
    node('rectangle', 0, 0, 40, 40), node('rectangle', 50, 0, 80, 40),
    node('rectangle', 0, 50, 40, 40), node('rectangle', 50, 50, 80, 40),
  ]
  for (const cell of cells) doc.nodes[cell.id] = cell
  doc.pages[0].children = cells.map(cell => cell.id)
  const model = smartSelection(doc, doc.pages[0].id, cells.map(cell => cell.id))!
  const patches = smartReorder(doc, model, [cells[0].id], cells[1].id, true)
  const first = patches[cells[0].id].transform[4]
  const widened = patches[cells[1].id].transform[4]
  expect(widened + cells[1].width).toBeLessThanOrEqual(first)
  expect(first + cells[0].width).toBeLessThanOrEqual(patches[cells[3].id].transform[4] + cells[3].width + 0.001)
})

test('#2725 nested quantifiers are rejected before the rename preview runs', () => {
  const doc = blank('rename')
  const layer = node('rectangle', 0, 0, 10, 10)
  layer.name = 'Card'
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  expect(() => planBatchRename(doc, doc.pages[0].id, [layer.id], { find: '((a+))+$', replace: 'x', useRegex: true }))
    .toThrow('安全复杂度')
  expect(() => planBatchRename(doc, doc.pages[0].id, [layer.id], { find: '(a|aa)+$', replace: 'x', useRegex: true }))
    .toThrow('安全复杂度')
  const plan = planBatchRename(doc, doc.pages[0].id, [layer.id], { prefix: '$nn_', suffix: '_%W×%H' })
  expect(plan.entries[0].to).toBe('01_Card_10×10')
})

test('#2726 replacing image material clears the old crop, tiling and adjustments', () => {
  const doc = blank('image')
  const shape = node('rectangle', 0, 0, 100, 100)
  shape.fills = [{
    ...paint('#ffffff', 'image'), image, fit: 'cover',
    transform: [2, 0, 0, 1, 0, 0], tile: { mode: 'grid', size: [20, 20], offset: [0, 0] },
    adjust: { exposure: 0.4, contrast: 0, temperature: 0, tint: 0, highlights: 0, shadows: 0, color: 0 },
    video: 'file:///old.mp4',
  }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  expect(fillNodeWithPlacedImage(editor, shape.id, { uri: image, width: 2, height: 1, name: 'new.png' })).toBe(true)
  const fill = editor.state.doc.nodes[shape.id].fills[0]
  expect(fill.image).toBe(image)
  expect(fill.transform).toBeUndefined()
  expect(fill.tile).toBeUndefined()
  expect(fill.adjust).toBeUndefined()
  expect(fill.video).toBeUndefined()
  editor.dispose()
})

test('#2727 eyedropper replaces the top material and detaches variables/styles', () => {
  const layer = node('rectangle', 0, 0, 10, 10)
  layer.fills = [
    { ...paint('#0000ff'), id: 'bottom' },
    { ...paint('#ff0000'), id: 'top', adjust: undefined },
  ]
  layer.bindings = { 'fills.1.color': 'brand' }
  layer.styleRefs = { fills: 'style' }
  applySampledColorToNode(layer, '#00ff00', 'fill', null)
  expect(layer.fills[0].color).toBe('#0000ff')
  expect(layer.fills[1]).toMatchObject({ id: 'top', kind: 'solid', color: '#00ff00' })
  expect(Object.hasOwn(layer, 'bindings')).toBe(false)
  expect(Object.hasOwn(layer, 'styleRefs')).toBe(false)

  const mixed = node('rectangle', 0, 0, 10, 10)
  mixed.fills = [{ ...paint('#0000ff'), id: 'bottom' }, { ...paint('#ff0000'), id: 'top' }]
  mixed.bindings = { 'fills.1.color': 'brand', 'fills.0.color': 'other' }
  mixed.styleRefs = { fills: 'style', strokes: 'otherStyle' }
  applySampledColorToNode(mixed, '#00ff00', 'fill', null)
  expect(mixed.fills[0].color).toBe('#0000ff')
  expect(mixed.fills[1]).toMatchObject({ id: 'top', kind: 'solid', color: '#00ff00' })
  expect(mixed.bindings).toEqual({ 'fills.0.color': 'other' })
  expect(mixed.styleRefs).toEqual({ strokes: 'otherStyle' })
})

test('#2727 copying and pasting properties in one document keeps variable identities', () => {
  const doc = blank('properties')
  doc.schemaVersion = 4
  const source = node('rectangle', 0, 0, 10, 10)
  const target = node('rectangle', 20, 0, 10, 10)
  source.fills = [paint('#ff0000')]
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  doc.designSystem.variables.accent = {
    name: 'Brand/accent', kind: 'color', collection: 'theme', values: { Light: '#ff0000' },
  }
  source.bindings = { 'fills.0.color': 'accent' }
  doc.nodes[source.id] = source
  doc.nodes[target.id] = target
  doc.pages[0].children = [source.id, target.id]
  pasteProperties(doc, [target.id], readProperties(copyProperties(doc, source.id)))
  expect(Object.keys(doc.designSystem!.collections)).toHaveLength(1)
  expect(doc.nodes[target.id].bindings!['fills.0.color']).toBe('accent')
})

test('#2729 a new Sketch symbol exposes native Can Override rows', () => {
  const doc = blank('symbol')
  const master = node('frame', 0, 0, 100, 60)
  const label = node('text', 10, 10, 80, 20)
  label.text = 'Label'
  master.children = [label.id]
  master.component = { variants: {}, properties: {} }
  doc.nodes[master.id] = master
  doc.nodes[label.id] = label
  doc.pages[0].children = [master.id]
  const inventory = sketchSourceOverrideInventory(doc, master)!
  expect(inventory.rows.length).toBeGreaterThan(0)
  expect(inventory.rows[0].field).toBe('stringValue')
  expect(inventory.rows[0].enabled).toBe(true)
})

test('#2731 Round to Pixel snaps a group origin without rescaling integer children', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('pixels')
  const group = node('group', 10, 10, 10, 10)
  group.transform = [1, 0, 0, 1, 10.4, 10.4]
  const first = node('rectangle', 0, 0, 40, 40)
  const second = node('rectangle', 50.4, 0, 40, 40)
  group.children = [first.id, second.id]
  for (const item of [group, first, second]) doc.nodes[item.id] = item
  doc.pages[0].children = [group.id]
  const editor = new Editor(doc)
  editor.select([group.id])
  roundSelectionToPixels(editor)
  expect(editor.state.doc.nodes[group.id].transform.slice(0, 4)).toEqual([1, 0, 0, 1])
  expect(editor.state.doc.nodes[group.id].transform[4]).toBe(10)
  expect(editor.state.doc.nodes[first.id].width).toBe(40)
  editor.dispose()
})

test('#2719 Reversed triangle endpoints survive the Sketch path reversal as editable markers', () => {
  const doc = blank('arrow')
  doc.schemaVersion = 8
  const line = node('line', 0, 0, 100, 10)
  line.strokes = [{ ...stroke('#000000', 4), startMarker: 'circle', endMarker: 'triangle' }]
  doc.nodes[line.id] = line
  doc.pages[0].children = [line.id]
  const editor = new Editor(doc)
  editor.select([line.id])
  expect(reverseSelectionPath(editor)).toBe(true)
  expect(editor.state.doc.nodes[line.id].strokes[0]).toMatchObject({ startMarker: 'triangle', endMarker: 'circle' })
  editor.dispose()
})

test('#2717 SwiftUI keeps P3, alpha, independent corners, text colour and compose opacity', () => {
  const doc = blank('handoff')
  const card = node('frame', 0, 0, 100, 60)
  card.radii = [0, 16, 16, 0]
  card.opacity = 0.8
  card.fills = [{
    ...paint('color(display-p3 1 0 0 / 0.5)'), opacity: 0.5,
  }]
  const title = node('text', 10, 10, 80, 20)
  title.text = 'Hello'
  title.fills = [{ ...paint('#e11d48'), opacity: 0.75 }]
  card.children = [title.id]
  for (const item of [card, title]) doc.nodes[item.id] = item
  doc.pages[0].children = [card.id]
  const swift = devHandoffCode(doc, doc.pages[0].id, [card.id], 'swiftui').text
  expect(swift).toContain('UnevenRoundedRectangle')
  expect(swift).toContain('.displayP3')
  expect(swift).toContain('opacity: 0.25')
  expect(swift).toContain('.foregroundStyle(Color(red: 0.882')
  const compose = devHandoffCode(doc, doc.pages[0].id, [card.id], 'compose').text
  expect(compose).toContain('ColorSpaces.DisplayP3')
  expect(compose).toContain('.alpha(0.8f)')
})
