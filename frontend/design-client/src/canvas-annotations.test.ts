import { describe, expect, it } from 'vitest'
import {
  MAX_MARKUPS,
  addComment,
  addMarkup,
  addSlice,
  annotationsFor,
  buildMarkupAgentPayload,
  clearMarkups,
  markupHistoryDepth,
  redoMarkup,
  removeComment,
  removeMarkup,
  removeSlice,
  subscribeAnnotations,
  undoMarkup,
} from './canvas-annotations'

describe('canvas-annotations visual markup bridge', () => {
  it('supports box, pen, and text markups with undo/redo and structured agent payloads', () => {
    const docId = `doc-markup-${crypto.randomUUID()}`
    const pageId = 'page-1'
    let notifications = 0
    const unsub = subscribeAnnotations(() => {
      notifications += 1
    })

    const frameBounds = { x: 100, y: 200, width: 1000, height: 500 }
    const mBox = addMarkup(docId, {
      page: pageId,
      kind: 'box',
      targetNodeId: 'hero-1',
      targetLabel: 'Hero Section',
      frameBounds,
      box: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
    })
    const mPen = addMarkup(docId, {
      page: pageId,
      kind: 'pen',
      color: '#2563eb',
      strokeWidth: 3,
      frameBounds,
      points: [
        { x: 0.2, y: 0.3 },
        { x: 0.4, y: 0.5 },
        { x: 0.6, y: 0.25 },
      ],
    })
    const mText = addMarkup(docId, {
      page: pageId,
      kind: 'text',
      anchor: { x: 0.8, y: 0.15 },
      text: 'Increase button contrast',
    })

    expect(annotationsFor(docId).markups).toHaveLength(3)
    expect(markupHistoryDepth(docId)).toEqual({ undo: 3, redo: 0 })
    expect(notifications).toBe(3)

    const payload = buildMarkupAgentPayload(docId, pageId, 'Polish the highlighted CTA')
    expect(payload.version).toBe(1)
    expect(payload.markupCount).toBe(3)
    expect(payload.items[0]).toMatchObject({
      id: mBox.id,
      kind: 'box',
      targetNodeId: 'hero-1',
      targetLabel: 'Hero Section',
      normalizedBox: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
      pixelBox: { x: 200, y: 300, width: 500, height: 200 },
    })
    expect(payload.items[1]).toMatchObject({
      id: mPen.id,
      kind: 'pen',
      pointCount: 3,
      normalizedBox: { x: 0.2, y: 0.25, width: 0.4, height: 0.25 },
    })
    expect(payload.items[2]).toMatchObject({
      id: mText.id,
      kind: 'text',
      normalizedAnchor: { x: 0.8, y: 0.15 },
      text: 'Increase button contrast',
    })

    // Undo / Redo round-trip.
    expect(undoMarkup(docId)).toBe(true)
    expect(annotationsFor(docId).markups).toHaveLength(2)
    expect(redoMarkup(docId)).toBe(true)
    expect(annotationsFor(docId).markups).toHaveLength(3)

    expect(removeMarkup(docId, mPen.id)).toBe(true)
    expect(annotationsFor(docId).markups).toHaveLength(2)
    expect(clearMarkups(docId, pageId)).toBe(2)
    expect(annotationsFor(docId).markups).toHaveLength(0)

    // Backward-compatible comment & slice APIs remain unaffected.
    const c = addComment(docId, pageId, { x: 10, y: 20 })
    const s = addSlice(docId, pageId, { x: 0, y: 0, width: 100, height: 100 })
    expect(annotationsFor(docId).comments).toHaveLength(1)
    expect(annotationsFor(docId).slices).toHaveLength(1)
    removeComment(docId, c.id)
    removeSlice(docId, s.id)
    unsub()
  })

  it('rejects out-of-range normalized coordinates, invalid colors, and cap overflow fail-closed', () => {
    const docId = `doc-markup-invalid-${crypto.randomUUID()}`
    expect(() =>
      addMarkup(docId, {
        page: 'p1',
        kind: 'box',
        box: { x: -0.1, y: 0, width: 0.2, height: 0.2 },
      }),
    ).toThrow(RangeError)
    expect(() =>
      addMarkup(docId, {
        page: 'p1',
        kind: 'box',
        color: 'javascript:alert(1)',
        box: { x: 0, y: 0, width: 0.2, height: 0.2 },
      }),
    ).toThrow(RangeError)
    expect(() =>
      addMarkup(docId, {
        page: 'p1',
        kind: 'pen',
        points: [{ x: 0.1, y: 0.1 }],
      }),
    ).toThrow(RangeError)
    expect(() =>
      addMarkup(docId, {
        page: 'p1',
        kind: 'text',
        anchor: { x: 0.5, y: 0.5 },
        text: '   ',
      }),
    ).toThrow(RangeError)

    for (let i = 0; i < MAX_MARKUPS; i++) {
      addMarkup(docId, {
        page: 'p1',
        kind: 'text',
        anchor: { x: 0.1, y: 0.1 },
        text: `Note ${i}`,
      })
    }
    expect(() =>
      addMarkup(docId, {
        page: 'p1',
        kind: 'text',
        anchor: { x: 0.1, y: 0.1 },
        text: 'Overflow',
      }),
    ).toThrow(RangeError)
    clearMarkups(docId)
  })
})
