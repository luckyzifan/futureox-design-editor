import { expect, test } from 'vitest'
import { blank, effect, node } from '../model'
import { produceDocumentDraft } from '../document-patch'
import { freezeOwnedDocument, indexPreparedRows } from '../immutable-document'
import { boardEffects } from './board-effects'

test('geometry-only changes reuse filter facts and a changed descendant or page recomputes them', () => {
  const d = blank(), frame = node('frame'), page = d.pages[0]
  d.nodes[frame.id] = frame
  page.children.push(frame.id)
  for (let i = 0; i < 520; i++) {
    const child = node('rectangle', i)
    d.nodes[child.id] = child
    frame.children.push(child.id)
  }
  expect(freezeOwnedDocument(d)).toBe(true)
  indexPreparedRows(d)
  const facts = boardEffects(d, page.id)
  expect(facts.filteredContent).toBe(false)
  const next = produceDocumentDraft(d, draft => {
    draft.nodes[frame.id].width += 23.5
    draft.nodes[frame.id].transform = [0, 1, -1, 0, 0, 5]
  })
  expect(boardEffects(next, page.id)).toBe(facts)
  const filtered = produceDocumentDraft(next, draft => {
    draft.nodes[frame.children[350]].effects = [{ ...effect('background-blur'), sketchBackdrop: true }]
  })
  expect(boardEffects(filtered, page.id)).toMatchObject({filteredContent: true, sketchBackdropContent: true})
  const hidden = produceDocumentDraft(filtered, draft => { draft.nodes[frame.id].visible = false })
  expect(boardEffects(hidden, page.id).filteredContent).toBe(false)
  expect(boardEffects(filtered, 'other').sketchBackdropContent).toBe(false)
})

test('a mutable board cannot retain a stale unfiltered classification', () => {
  const d = blank(), frame = node('frame')
  d.nodes[frame.id] = frame
  d.pages[0].children.push(frame.id)
  expect(boardEffects(d, d.pages[0].id).filteredContent).toBe(false)
  frame.effects = [effect('shadow')]
  expect(boardEffects(d, d.pages[0].id).filteredContent).toBe(true)
})
