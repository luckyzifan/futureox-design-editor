import { expect, test } from 'vitest'
import { blank, node } from '../model'
import { pageShapeHistoryCandidate } from './resident-frame-history'

test.each(['rectangle', 'ellipse'] as const)('a final %s keeps the previous frame eligible after deselection', kind => {
  const from = blank(), root = node('frame', 0, 0, 240, 240)
  from.nodes[root.id] = root
  from.pages[0].children.push(root.id)
  const to = structuredClone(from), added = node(kind, 1, 2, 4, 8)
  to.nodes[added.id] = added
  to.pages[0].children.push(added.id)
  const page = from.pages[0].id
  expect(pageShapeHistoryCandidate(from, to, page)).toBe(true)
  expect(pageShapeHistoryCandidate(to, from, page)).toBe(true)
  expect(pageShapeHistoryCandidate(from, to, 'absent')).toBe(false)
  expect(pageShapeHistoryCandidate(from, { ...to, id: 'other' }, page)).toBe(false)
  expect(pageShapeHistoryCandidate(undefined, to, page)).toBe(false)
  added.mask = true
  expect(pageShapeHistoryCandidate(to, from, page)).toBe(false)
  added.mask = false
  to.pages[0].children.reverse()
  expect(pageShapeHistoryCandidate(from, to, page)).toBe(false)
  to.pages[0].children.reverse()
  from.nodes[added.id] = added
  expect(pageShapeHistoryCandidate(from, to, page)).toBe(false)
})

test('moving a different kind of root into a page does not request shape history', () => {
  const from = blank(), to = structuredClone(from)
  const added = node('frame', 0, 0, 8, 8)
  to.nodes[added.id] = added
  to.pages[0].children.push(added.id)
  expect(pageShapeHistoryCandidate(from, to, from.pages[0].id)).toBe(false)
})
