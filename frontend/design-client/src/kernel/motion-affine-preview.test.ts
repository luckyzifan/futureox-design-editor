import { afterEach, expect, test, vi } from 'vitest'
import { blank, effect, node } from '../model'
import { affineContentRoot, affineContentRoots, MotionAffineQuietWindow, motionAffineEligible, motionTranslationEligible, type MotionAffineAdmission } from './motion-affine-preview'

afterEach(() => vi.useRealTimers())

function admission(extra: Partial<MotionAffineAdmission> = {}): MotionAffineAdmission {
  return {
    enabled: true,
    coversDisplay: true,
    transforms: { 'node-1': [0, 1, -1, 0, 30, 20] },
    session: { native: true, affine: true, fixedWindow: true, stopped: false, affineContentRoot: 'node-1' },
    scene: {},
    ...extra,
  }
}

test('a single-selection full-viewport rotation pose is admitted', () => {
  expect(motionAffineEligible(admission())).toBe(true)
})

test('a disabled preview and every exact/explicit pose keep the native path', () => {
  expect(motionAffineEligible(admission({ enabled: false }))).toBe(false)
  // Terminal/release and quiet-window re-queues must render exact immediately.
  expect(motionAffineEligible(admission({ terminal: true }))).toBe(false)
  expect(motionAffineEligible(admission({ forceExact: true }))).toBe(false)
  expect(motionAffineEligible(admission({ coversDisplay: false }))).toBe(false)
})

test('only an isolated moving root can reproject the cached capture', () => {
  const doc = blank(), page = doc.pages[0]
  const board = node('frame', 0, 0, 100, 100), child = node('rectangle', 0, 0, 20, 20)
  const sibling = node('rectangle', 10, 10, 20, 20)
  doc.nodes = { [board.id]: board, [child.id]: child, [sibling.id]: sibling }
  board.children = [child.id]
  page.children = [board.id]
  expect(affineContentRoot(doc, page.id, [board.id])).toBe(board.id)
  expect(affineContentRoot(doc, page.id, [child.id])).toBeUndefined()
  page.children.push(sibling.id)
  expect(affineContentRoot(doc, page.id, [board.id])).toBeUndefined()
  sibling.visible = false
  child.effects = [effect('glass')]
  expect(affineContentRoot(doc, page.id, [board.id])).toBeUndefined()
  child.effects = [effect('background-blur')]
  expect(affineContentRoot(doc, page.id, [board.id])).toBeUndefined()
  expect(motionAffineEligible(admission({ transforms: { other: [1, 0, 0, 1, 0, 0] } }))).toBe(false)
  expect(motionAffineEligible(admission({ scene: { checkerboard: true } }))).toBe(false)
})

test('a pure translation of the isolated capture is admitted and a resize is not', () => {
  const base = admission({
    transforms: { 'node-1': [1, 0, 0, 1, 12, -4] },
    session: { ...admission().session, affine: false, fixedWindow: false },
  })
  expect(motionTranslationEligible({ ...base, pureTranslation: true })).toBe(true)
  // Width/height edits are not an affine session and are not a pure translation.
  expect(motionTranslationEligible({ ...base, pureTranslation: false })).toBe(false)
  expect(motionAffineEligible(base)).toBe(false)
  expect(motionTranslationEligible({ ...base, pureTranslation: true, scene: { grid: true } })).toBe(false)
  expect(motionTranslationEligible({ ...base, pureTranslation: true, session: { ...base.session, clippedBoard: true } })).toBe(false)
  expect(motionTranslationEligible({ ...base, pureTranslation: true, session: { ...base.session, nativePosePending: true } })).toBe(false)
  // An older compile may still own the GPU. The displayed texture matches the
  // compiled scene, so the pointer pose can move before that compile returns.
  expect(motionTranslationEligible({ ...base, pureTranslation: true, compileInFlight: true, session: { ...base.session, nativePosePending: true } })).toBe(true)
  expect(motionAffineEligible(admission({ compileInFlight: true, session: { ...admission().session, nativePosePending: true } }))).toBe(true)
})

test('resize and other non-affine or structural sessions are not covered', () => {
  // Resize is not an affine gesture: interaction-renderer only marks rotate and
  // scale residents affine, so a resize pose keeps the exact per-sample render.
  expect(motionAffineEligible(admission({ session: { ...admission().session, affine: false } }))).toBe(false)
  expect(motionAffineEligible(admission({ session: { ...admission().session, fixedWindow: false } }))).toBe(false)
  expect(motionAffineEligible(admission({ session: { ...admission().session, native: false } }))).toBe(false)
  expect(motionAffineEligible(admission({ transforms: { a: [1, 0, 0, 1, 0, 0], b: [1, 0, 0, 1, 1, 1] } }))).toBe(false)
  for (const scene of [{ interactionLocalFootprint: true }, { interactionFixedMask: true }, { displayFilters: true },
    { displayMaterialSource: true }, { displayImageSource: true }, { linearRetainedCapture: true },
    { resolve: true }, { presentation: true }, { softwareRaster: true }])
    expect(motionAffineEligible(admission({ scene }))).toBe(false)
  expect(motionAffineEligible(admission({ session: { ...admission().session, stopped: true } }))).toBe(false)
})

test('the quiet window fires once with the latest armed pose', () => {
  vi.useFakeTimers()
  const fired: { session: number; pose: string }[] = []
  const quiet = new MotionAffineQuietWindow<{ slot: number }, string>(80, (session, pose) => fired.push({ session: session.slot, pose }))
  quiet.arm({ slot: 7 }, 'first')
  vi.advanceTimersByTime(40)
  quiet.arm({ slot: 7 }, 'second')
  vi.advanceTimersByTime(79)
  expect(fired).toEqual([])
  vi.advanceTimersByTime(1)
  expect(fired).toEqual([{ session: 7, pose: 'second' }])
  expect(quiet.session).toBeUndefined()
  vi.advanceTimersByTime(200)
  expect(fired).toHaveLength(1)
})

test('cancelling the quiet window prevents an exact re-queue', () => {
  vi.useFakeTimers()
  const fire = vi.fn()
  const quiet = new MotionAffineQuietWindow<{ slot: number }, string>(80, fire)
  quiet.arm({ slot: 7 }, 'pose')
  quiet.cancel()
  vi.advanceTimersByTime(200)
  expect(fire).not.toHaveBeenCalled()
  quiet.arm({ slot: 7 }, 'pose')
  quiet.cancel({ slot: 8 })
  vi.advanceTimersByTime(200)
  expect(fire).toHaveBeenCalledTimes(1)
  quiet.cancel({ slot: 7 })
  vi.advanceTimersByTime(200)
  expect(fire).toHaveBeenCalledTimes(1)
})

test('multi-select of all visible page roots is admitted for GPU motion affine reprojection', () => {
  const doc = blank(), page = doc.pages[0]
  const a = node('ellipse', 20, 20, 80, 60)
  const b = node('text', 140, 40, 120, 32)
  const hidden = node('rectangle', 300, 20, 40, 40)
  hidden.visible = false
  doc.nodes = { [a.id]: a, [b.id]: b, [hidden.id]: hidden }
  page.children = [a.id, b.id, hidden.id]

  expect(affineContentRoots(doc, page.id, [a.id, b.id])).toEqual([a.id, b.id])
  // Unselected visible sibling blocks whole-viewport reprojection.
  expect(affineContentRoots(doc, page.id, [a.id])).toBeUndefined()
  // Glass or background-blur inside any selected root blocks reprojection.
  b.effects = [effect('background-blur')]
  expect(affineContentRoots(doc, page.id, [a.id, b.id])).toBeUndefined()
  b.effects = []
  expect(motionAffineEligible(admission({
    transforms: { [a.id]: [0, 1, -1, 0, 50, 20], [b.id]: [0, 1, -1, 0, 50, 20] },
    session: { native: true, affine: true, fixedWindow: true, stopped: false, affineContentRoots: [a.id, b.id] },
  }))).toBe(true)
  // Terminal release still renders exact immediately.
  expect(motionAffineEligible(admission({
    terminal: true,
    transforms: { [a.id]: [0, 1, -1, 0, 50, 20], [b.id]: [0, 1, -1, 0, 50, 20] },
    session: { native: true, affine: true, fixedWindow: true, stopped: false, affineContentRoots: [a.id, b.id] },
  }))).toBe(false)
})
