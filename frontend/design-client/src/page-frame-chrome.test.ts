import { expect, test } from 'vitest'
import { apply, bounds, boxPoints, scene } from './geometry'
import { blank, node, paint } from './model'
import { canvasOverlayCommands } from './canvas-overlay-commands'
import { selectionLocalBounds } from './canvas-view'
import {
  COMPONENT_SET_PURPLE, visibleTitleEntries, frameChromeLabel, frameTitleShown, sectionLabelColor,
} from './page-frame-chrome'

test('frame titles and section labels use their own display styles', () => {
  const frame = node('frame', 0, 0, 200, 120)
  const section = node('section', 0, 0, 180, 90)
  section.fills = [paint('#102040')]
  expect(frameChromeLabel(section, false)).toMatchObject({ kind: 'section-title', chip: '#102040', color: '#ffffff', offset: { x: 6, y: -6 } })
  expect(frameChromeLabel(section, true).color).toBe('#4597f7')
  expect(frameChromeLabel(frame, false)).toMatchObject({ kind: 'frame-title', color: '#73778b', offset: { x: 0, y: -12 } })
  expect(sectionLabelColor('#e7e8ef')).toBe('#1e1e1e')
  const set = node('section', 0, 0, 240, 160)
  set.componentSet = true
  set.name = '矩形 组件集'
  expect(frameChromeLabel(set, false, 'figma')).toEqual({ offset: { x: 0, y: -12 }, color: COMPONENT_SET_PURPLE, kind: 'section-title' })
  expect(frameChromeLabel(set, true, 'figma').color).toBe(COMPONENT_SET_PURPLE)
  expect(frameChromeLabel(set, true, 'figma').chip).toBeUndefined()
})

test('a selected frame reveals direct child frame titles and the overlay chips a section', () => {
  const doc = blank('pages')
  const frame = node('frame', 0, 0, 400, 300)
  const child = node('frame', 30, 40, 80, 50)
  child.name = 'Inner'
  const nested = node('frame', 8, 8, 20, 20)
  nested.name = 'Deep'
  child.children = [nested.id]
  frame.children = [child.id]
  const section = node('section', 20, 20, 160, 80)
  section.name = '区域'
  doc.nodes = { [frame.id]: frame, [child.id]: child, [nested.id]: nested, [section.id]: section }
  doc.pages[0].children = [frame.id, section.id]
  const entries = scene(doc, doc.pages[0].id)
  const selected = new Set([frame.id])
  const visible = entries.filter(entry => frameTitleShown(entry, doc.nodes[entry.id], selected, doc.nodes[entry.ancestors.at(-1) ?? ''], 'sketch'))
  expect(visible.map(entry => doc.nodes[entry.id].name).sort()).toEqual(['Inner', '区域', '画板'].sort())
  const sectionEntry = entries.find(entry => entry.id === section.id)!
  const local = selectionLocalBounds(doc, section.id)
  const corners = boxPoints(local).map(point => apply(sectionEntry.matrix, point))
  const overlay = canvasOverlayCommands({
    document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected: [sectionEntry], owners: [section.id], frameTitles: [sectionEntry],
    localSelection: local, selectionCorners: corners, selectionBox: bounds(corners), measurementTarget: null,
  })
  expect(overlay.commands.labels?.find(label => label.kind === 'section-title')).toMatchObject({
    text: '区域', chip: '#e7e8ef', color: '#4597f7', offset: { x: 6, y: -6 },
  })
  expect(overlay.commands.labels?.some(label => label.kind === 'selection-name')).toBe(false)
  expect(visible.some(entry => doc.nodes[entry.id].name === 'Deep')).toBe(false)
})

test('Figma keeps a nested title off its selected parent and fits long labels to the frame at overview scale', () => {
  const doc = blank('Pages')
  const frame = node('frame', 0, 0, 400, 300)
  frame.name = '03_E-Commerce_Products_Quick Add'
  const child = node('frame', 12, 48, 180, 100)
  child.name = 'Product list'
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const [outer, inner] = scene(doc, doc.pages[0].id)
  expect(frameTitleShown(inner, child, new Set([outer.id]), frame, 'figma')).toBe(false)
  expect(frameTitleShown(inner, child, new Set([inner.id]), frame, 'figma')).toBe(true)
  const overlay = (zoom: number) => canvasOverlayCommands({
    document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected: [], owners: [], frameTitles: [outer], localSelection: null, selectionCorners: [],
    selectionBox: outer.bounds, measurementTarget: null, uiMode: 'figma', zoom,
  })
  expect(overlay(1).commands.labels[0].text).toBe(frame.name)
  expect(overlay(1.35).uiIdentity).toBe(overlay(1).uiIdentity)
  expect(overlay(1.85).uiIdentity).toBe(overlay(1).uiIdentity)
  expect(overlay(.11).commands.labels[0].text).toBe('03…')
  expect(overlay(.11).uiIdentity).not.toBe(overlay(1).uiIdentity)
  expect(overlay(.01).commands.labels).toEqual([])
  expect(overlay(.01).uiIdentity).not.toBe(overlay(.11).uiIdentity)
})

test('Sketch fits long frame titles to their own frame at overview scale (#2983)', () => {
  const doc = blank('Pages')
  const long = node('frame', 0, 0, 1440, 900)
  long.name = '02_E-Commerce_Product'
  const short = node('frame', 1600, 0, 1440, 900)
  short.name = 'A'
  doc.nodes = { [long.id]: long, [short.id]: short }
  doc.pages[0].children = [long.id, short.id]
  const entries = scene(doc, doc.pages[0].id)
  const labelsAt = (zoom: number) => canvasOverlayCommands({
    document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected: [], owners: [], frameTitles: entries, localSelection: null, selectionCorners: [],
    selectionBox: { x: 0, y: 0, width: 1440, height: 900 }, measurementTarget: null, uiMode: 'sketch', zoom,
  }).commands.labels?.filter(label => label.kind === 'frame-title') ?? []
  const overview = labelsAt(.06)
  expect(overview.find(label => label.owners?.at(-1) === long.id)?.text).toMatch(/…$/)
  expect(overview.find(label => label.owners?.at(-1) === long.id)?.text).not.toBe(long.name)
  // The short neighbour is already inside its frame and keeps its whole name.
  expect(overview.find(label => label.owners?.at(-1) === short.id)?.text).toBe('A')
  // At working zoom the same title is not shortened.
  expect(labelsAt(1).find(label => label.owners?.at(-1) === long.id)?.text).toBe(long.name)
})

test('overlay uiIdentity stays zoom-invariant without active target measurement and updates when Option spacing zooms', () => {
  const doc = blank('Zoom identity')
  const left = node('rectangle', 0, 0, 40, 40)
  const right = node('rectangle', 52, 0, 40, 40)
  doc.nodes = { [left.id]: left, [right.id]: right }
  doc.pages[0].children = [left.id, right.id]
  const entries = scene(doc, doc.pages[0].id)
  const selected = entries.find(entry => entry.id === left.id)!
  const target = entries.find(entry => entry.id === right.id)!
  const local = selectionLocalBounds(doc, left.id)
  const corners = boxPoints(local).map(point => apply(selected.matrix, point))
  const build = (zoom: number, measure = false) => canvasOverlayCommands({
    document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected: [selected], owners: [left.id], frameTitles: [], localSelection: local,
    selectionCorners: corners, selectionBox: bounds(corners),
    measurementTarget: measure ? { id: right.id, bounds: target.bounds } : null,
    uiMode: 'figma', zoom,
  })
  expect(build(1.12).uiIdentity).toBe(build(1).uiIdentity)
  expect(build(1.75).uiIdentity).toBe(build(1).uiIdentity)
  expect(build(1.6, true).uiIdentity).not.toBe(build(1.2, true).uiIdentity)
})

test('early title filtering preserves nearby titles and offscreen interactive owners', () => {
  const doc = blank(), page = doc.pages[0]
  for (let i = 0; i < 90; i++) {
    const n = node('frame', i * 10000, 10, 64, 32)
    n.name = 'Frame'
    doc.nodes[n.id] = n; page.children.push(n.id)
  }
  const all = scene(doc, page.id)
  const visible = visibleTitleEntries(all, doc.nodes, new Set([all[20].id]), all[30].id, all[40].id,
    {x: 0, y: 0, zoom: 1}, {width: 600, height: 500}, 128)
  expect(visible.map(e => e.id)).toEqual([0,20,30,40].map(i => all[i].id))
})
