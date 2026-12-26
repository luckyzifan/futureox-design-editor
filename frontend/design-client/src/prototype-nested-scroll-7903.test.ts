import { expect, test } from 'vitest'
import { blank, defaultLayout, defaultSizing, node, type DesignNode } from './model'
import { scene } from './geometry'
import { nestedPrototypeClip, nestedPrototypeScroll, nestedPrototypeView } from './prototype-nested-scroll'
import { nestedPrototypeLocalClip } from './prototype-player-helpers'

function screen(root: DesignNode, ...layers: DesignNode[]) {
  const doc = blank()
  doc.nodes = Object.fromEntries([root, ...layers].map(n => [n.id, n]))
  doc.pages[0].children = [root.id]
  root.prototypeOverflow = 'vertical'
  return doc
}

test('cross-axis wheel passes through a carousel to a scrollable root, same axis stays inside', () => {
  const root = node('frame', 0, 0, 400, 500), row = node('frame', 0, 100, 400, 120)
  const item = node('rectangle', 0, 0, 800, 80), body = node('rectangle', 0, 0, 400, 900)
  row.prototypeOverflow = 'horizontal'
  row.children = [item.id]
  root.children = [body.id, row.id]
  const doc = screen(root, row, body, item)
  const view = nestedPrototypeView(doc, root.id, {}, true, true)
  const entries = scene(view.doc, doc.pages[0].id)
  const point = { x: 50, y: 150 }
  expect(nestedPrototypeScroll(view, entries, point, { x: 0, y: 80 }, {})).toEqual({ id: root.id, x: 0, y: 80 })
  expect(nestedPrototypeScroll(view, entries, point, { x: 30, y: 0 }, {})).toEqual({ id: row.id, x: 30, y: 0 })
  const innerOnly = nestedPrototypeView(doc, root.id, {}, true)
  expect(nestedPrototypeScroll(innerOnly, entries, point, { x: 0, y: 80 }, {})).toBeUndefined()
})

test.each([true, false])('fixed scale constraints resize without mutating the source, grouped=%s', grouped => {
  const root = node('frame', 0, 0, 400, 1000), group = node('group'), layer = node('rectangle', 40, 200, 200, 100)
  layer.fixedToViewport = true
  layer.constraints = { horizontal: 'scale', vertical: 'scale' }
  group.children = [layer.id]
  root.children = [grouped ? group.id : layer.id]
  const doc = screen(root, layer, ...(grouped ? [group] : []))
  const before = structuredClone(doc)
  const view = nestedPrototypeView(doc, root.id, {}, true, true, { width: 200, height: 500 })
  expect(view.doc.nodes[layer.id]).toMatchObject({ transform: [1, 0, 0, 1, 20, 100], width: 100, height: 50 })
  expect(doc).toEqual(before)
})

test('fixed start constraints retain negative margins in the authored viewport', () => {
  const root = node('frame', 0, 0, 400, 500), bar = node('rectangle', -5, -10, 400, 60)
  bar.fixedToViewport = true
  bar.constraints = { horizontal: 'start', vertical: 'start' }
  root.children = [bar.id]
  const doc = screen(root, bar)
  expect(nestedPrototypeView(doc, root.id, {}, true, true).doc.nodes[bar.id].transform.slice(4)).toEqual([-5, -10])
})

test.each(['vertical', 'none'] as const)('non-scrolling clip frames bound both world and local hotspots in a %s screen', overflow => {
  const root = node('frame', 0, 0, 400, 500), card = node('frame', 0, 0, 100, 100), button = node('rectangle', 0, 0, 300, 60)
  root.children = [card.id]
  card.children = [button.id]
  const doc = screen(root, card, button)
  root.prototypeOverflow = overflow
  const view = nestedPrototypeView(doc, root.id, {}, true, true)
  const table = new Map(scene(view.doc, doc.pages[0].id).map(entry => [entry.id, entry]))
  const target = table.get(button.id)!
  const expected = 'polygon(0px 0px,100px 0px,100px 60px,0px 60px)'
  expect(nestedPrototypeClip(view, table, target, 1)).toBe(expected)
  expect(nestedPrototypeLocalClip(view.ranges, view.doc, table, target)).toBe(expected)
  card.clip = false
  expect(nestedPrototypeClip(view, table, target, 1)).toContain('300px')
})

test('only in-flow children add layout padding and fixed descendants do not add blank scroll range', () => {
  const root = node('frame', 0, 0, 390, 600), body = node('rectangle', 0, 0, 390, 500)
  const bar = node('rectangle', 0, 550, 390, 50), group = node('group'), pinned = node('rectangle', 0, 750, 200, 50)
  pinned.fixedToViewport = true
  bar.sizing = { ...defaultSizing(), absolute: true }
  group.children = [pinned.id]
  root.children = [body.id, bar.id, group.id]
  root.layout = { ...defaultLayout(), mode: 'vertical', padding: [0, 0, 40, 0] }
  const doc = screen(root, body, bar, group, pinned)
  const max = () => nestedPrototypeView(doc, root.id, {}, true, true).ranges.get(root.id)!.max.y
  expect(max()).toBe(0)
  body.height = 590
  expect(max()).toBe(30)
  pinned.fixedToViewport = false
  expect(max()).toBe(240)
})
