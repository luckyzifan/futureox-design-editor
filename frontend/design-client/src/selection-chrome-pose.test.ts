import { expect, test } from 'vitest'
import { rotationChromeHeldToTexture, rotationDocumentChromeSuppressed, rotationStartMemberCorners, rotationStartOutline } from './selection-chrome-pose'

const live = { id: 'live' }
const shown = { id: 'shown' }

test('live rotation chrome tracks the pointer immediately instead of freezing on a stale presented texture', () => {
  expect(rotationChromeHeldToTexture({ kind: 'rotate', liveDocument: live, presentedDocument: shown, gestureFollow: false })).toBe(false)
  expect(rotationChromeHeldToTexture({ kind: 'rotate', liveDocument: live, presentedDocument: live, gestureFollow: false })).toBe(false)
  expect(rotationChromeHeldToTexture({ kind: 'rotate', liveDocument: live, presentedDocument: shown, gestureFollow: true })).toBe(false)
  expect(rotationChromeHeldToTexture({ kind: 'move', liveDocument: live, presentedDocument: shown, gestureFollow: false })).toBe(false)
  expect(rotationChromeHeldToTexture({ kind: 'rotate', liveDocument: live, presentedDocument: null, gestureFollow: false })).toBe(false)
  expect(rotationDocumentChromeSuppressed({ kind: 'rotate', sourcePaint: true, holding: false })).toBe(true)
  expect(rotationDocumentChromeSuppressed({ kind: 'rotate', sourcePaint: true, holding: true })).toBe(false)
  expect(rotationDocumentChromeSuppressed({ kind: 'rotate', sourcePaint: false, holding: false })).toBe(false)
  expect(rotationDocumentChromeSuppressed({ kind: 'move', sourcePaint: true, holding: false })).toBe(false)
})

test('the held outline is the start quad, not the live rotation', () => {
  const start = [0, 1, -1, 0, 10, 20] as [number, number, number, number, number, number]
  const members = rotationStartMemberCorners([{ id: 'a', bounds: { x: 0, y: 0, width: 4, height: 2 } }], { a: start })
  expect(members).toHaveLength(1)
  expect(rotationStartOutline(members!)).toEqual([
    { x: 10, y: 20 },
    { x: 10, y: 24 },
    { x: 8, y: 24 },
    { x: 8, y: 20 },
  ])
  expect(rotationStartMemberCorners([{ id: 'a', bounds: { x: 0, y: 0, width: 4, height: 2 } }], {})).toBeNull()
  const flat = rotationStartMemberCorners([{ id: 'line', bounds: { x: 1, y: 2, width: 8, height: 0 } }], { line: [1, 0, 0, 1, 0, 0] })
  expect(flat?.[0]).toEqual([{ x: 1, y: 2 }, { x: 9, y: 2 }, { x: 9, y: 2 }, { x: 1, y: 2 }])
})
