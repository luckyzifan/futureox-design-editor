import { expect, test } from 'vitest'
import { blank, node } from './model'
import { scene } from './geometry'
import { nestedPrototypeView, nestedPrototypeScroll, nestedPrototypeClip } from './prototype-nested-scroll'
import { prototypeFixedViews } from './prototype'

test('Independent nested scrolling clamps, clips interactions, skips pinned layers, and consumes its own axis at boundaries', () => {
  const doc = blank('Screens')
  const root = node('frame', 10, 15, 500, 480), outer = node('frame', 50, 40, 180, 120)
  const inner = node('frame', 0, 0, 130, 180), child = node('rectangle', 0, 40, 130, 200)
  const pinned = node('rectangle', 20, 40, 30, 20)
  pinned.fixedToViewport = true
  root.children = [outer.id]; outer.children = [inner.id]; inner.children = [child.id, pinned.id]
  inner.prototypeOverflow = outer.prototypeOverflow = 'vertical'
  inner.clip = outer.clip = false
  doc.nodes = Object.fromEntries([root, outer, inner, child, pinned].map(n => [n.id, n]))
  doc.pages[0].children = [root.id]
  const before = structuredClone(doc)
  const point = { x: 90, y: 120 }, delta = { x: 0, y: 500 }
  const view = nestedPrototypeView(doc, root.id, {}, true)
  const first = nestedPrototypeScroll(view, scene(view.doc, doc.pages[0].id), point, delta, {})
  expect(first).toEqual({ id: inner.id, x: 0, y: 60 })
  const offsets = { [inner.id]: first! }
  const scroll = nestedPrototypeView(doc, root.id, offsets, true)
  const entries = scene(scroll.doc, doc.pages[0].id), lookup = new Map(entries.map(e => [e.id, e]))
  expect(scroll.doc.nodes[child.id].transform[5]).toBe(-20)
  expect(scroll.doc.nodes[inner.id].clip).toBe(true)
  expect(scroll.doc.nodes[pinned.id]).toBe(pinned)
  const fixed = prototypeFixedViews(doc, root.id, true, true)!
  expect(fixed.ids).toEqual([pinned.id])
  expect(fixed.topIds).toEqual([pinned.id])
  expect(fixed.fixed.nodes[pinned.id].visible).toBe(true)
  expect(fixed.main.nodes[pinned.id].visible).toBe(false)
  expect(nestedPrototypeClip(scroll, lookup, lookup.get(child.id)!, 1)).toContain('20px')
  // Once the inner list reaches its edge, the same pure-vertical gesture stays
  // consumed by that list instead of scrolling the parent frame.
  expect(nestedPrototypeScroll(scroll, entries, point, delta, offsets)).toEqual({ id: inner.id, x: 0, y: 60 })
  expect(nestedPrototypeScroll(scroll, entries, point, { x: 0, y: -500 }, offsets)).toEqual({ id: inner.id, x: 0, y: 0 })
  const atTop = { [inner.id]: { x: 0, y: 0 } }
  expect(nestedPrototypeScroll(scroll, entries, point, { x: 0, y: -120 }, atTop)).toEqual({ id: inner.id, x: 0, y: 0 })
  expect(nestedPrototypeScroll(scroll, entries, { x: 200, y: 120 }, delta, offsets)).toEqual({ id: outer.id, x: 0, y: 60 })
  expect(nestedPrototypeScroll(scroll, entries, { x: 90, y: 195 }, delta, offsets)).toBeUndefined()
  expect(nestedPrototypeView(doc, root.id, offsets, false).doc).toBe(doc)
  expect(doc).toEqual(before)
})
