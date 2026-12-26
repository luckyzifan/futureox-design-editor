import { produceDocumentDraft } from '../document-patch'
import { freezeOwnedDocument, indexPreparedRows } from '../immutable-document'
import { expect, test } from 'vitest'
import { blank, effect, node } from '../model'
import { pageShapeHistoryCandidate, resizingBoard } from './resident-frame-history'

test('only a complex clipped page root changing dimensions asks for an early exact viewport', () => {
  const d = blank(), board = node('frame'), page = d.pages[0]
  page.children.push(board.id)
  d.nodes[board.id] = board
  for (let i = 0; i < 20; i++) {
    const child = node('rectangle')
    board.children.push(child.id)
    d.nodes[child.id] = child
  }
  const next = { ...d, nodes: { ...d.nodes, [board.id]: { ...board, width: board.width + 1 } } }
  expect(resizingBoard(d, next, page.id, board)).toBe(true)
  expect(resizingBoard(d, next, page.id, { ...board })).toBe(false)
  expect(resizingBoard(d, next, 'missing', board)).toBe(false)
  expect(resizingBoard(d, { ...next, pages: [...d.pages] }, page.id, board)).toBe(false)
  next.nodes[board.id].effects = [{ ...effect('background-blur'), sketchBackdrop: true, visible: true }]
  expect(resizingBoard(d, next, page.id, board)).toBe(false)
  next.nodes[board.id].effects = []
  next.nodes[board.id].width = board.width
  next.nodes[board.id].transform = [0, 1, -1, 0, 0, 5]
  expect(resizingBoard(d, next, page.id, board)).toBe(false)
})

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

test('a clipped root resize can retain a frame without forcing pose-only moves into history', () => {
  const d = blank(), root = node('frame'), page = d.pages[0]
  page.children.push(root.id)
  d.nodes[root.id] = root
  for (let i = 0; i < 520; i++) {
    const child = node('rectangle', i)
    d.nodes[child.id] = child
    root.children.push(child.id)
  }
  expect(freezeOwnedDocument(d)).toBe(true)
  indexPreparedRows(d)
  const moved = produceDocumentDraft(d, draft => { draft.nodes[root.id].transform = [0, 1, -1, 0, 12, 5] })
  expect(pageShapeHistoryCandidate(d, moved, page.id)).toBe(false)
  const changed = produceDocumentDraft(d, draft => { draft.nodes[root.id].height += 32 })
  expect(pageShapeHistoryCandidate(d, changed, page.id)).toBe(true)
  expect(pageShapeHistoryCandidate(d, changed, 'unrelated')).toBe(false)
})
