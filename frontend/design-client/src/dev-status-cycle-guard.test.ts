import { describe, expect, test } from 'vitest'
import { devStatusApplies, devStatusLocked, pageOfNode } from './dev-status'
import { allParents } from './geometry'
import { blank, node, type DesignDocument } from './model'

// A malformed document can claim two nodes as each other's children. The
// published parent map then cycles between them, so every parent-chain walk
// must terminate instead of spinning forever.
function cyclicDocument(): { document: DesignDocument; a: string; b: string } {
  const document = blank('cycle')
  const frame = node('frame', 0, 0, 100, 100)
  const child = node('rectangle', 10, 10, 40, 40)
  document.nodes[frame.id] = frame
  document.nodes[child.id] = child
  frame.children = [child.id]
  child.children = [frame.id]
  return { document, a: frame.id, b: child.id }
}

describe('dev-status parent-chain cycle guards', () => {
  test('devStatusLocked terminates on a cyclic parent map and fails closed as locked', () => {
    const { document, a, b } = cyclicDocument()
    const parents = allParents(document)
    expect(devStatusLocked(document, a, parents)).toBe(true)
    expect(devStatusLocked(document, b, parents)).toBe(true)
    // A hand-crafted disconnected cycle behaves the same way.
    const disconnected = new Map<string, string>([[a, b], [b, a]])
    expect(devStatusLocked(document, a, disconnected)).toBe(true)
  })

  test('pageOfNode terminates on a cyclic parent map without reporting a page', () => {
    const { document, a, b } = cyclicDocument()
    const parents = allParents(document)
    expect(pageOfNode(document, a, parents)).toBeUndefined()
    expect(pageOfNode(document, b, parents)).toBeUndefined()
    const disconnected = new Map<string, string>([[a, b], [b, a]])
    expect(pageOfNode(document, a, disconnected)).toBeUndefined()
  })

  test('normal documents keep the exact locked and page results', () => {
    const document = blank('normal')
    const frame = node('frame', 0, 0, 100, 100)
    const inner = node('rectangle', 10, 10, 40, 40)
    document.nodes[frame.id] = frame
    document.nodes[inner.id] = inner
    document.pages[0].children = [frame.id]
    frame.children = [inner.id]
    const parents = allParents(document)
    expect(devStatusApplies(frame)).toBe(true)

    frame.locked = true
    expect(devStatusLocked(document, inner.id, parents)).toBe(true)
    expect(devStatusLocked(document, frame.id, parents)).toBe(true)
    frame.locked = false
    expect(devStatusLocked(document, inner.id, parents)).toBe(false)
    expect(devStatusLocked(document, 'missing', parents)).toBe(false)

    expect(pageOfNode(document, inner.id, parents)).toBe(document.pages[0].id)
    expect(pageOfNode(document, frame.id, parents)).toBe(document.pages[0].id)
    // This file's contract: a page id is its own page (canvas-navigation's
    // pageOfNode differs and must stay separate).
    expect(pageOfNode(document, document.pages[0].id, parents)).toBe(document.pages[0].id)
    expect(pageOfNode(document, 'missing', parents)).toBeUndefined()
  })
})
