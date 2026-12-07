import { afterEach, expect, test, vi } from 'vitest'
import { blank, effect, node } from '../model'
import { affineContentRoot, MotionAffineQuietWindow, motionAffineEligible, motionTranslationEligible, type MotionAffineAdmission } from './motion-affine-preview'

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

test('affineContentRoot admits a single visible root on multi-artboard pages when sibling roots are offscreen-culled', () => {
  const doc = blank(), page = doc.pages[0]
  const boardA = node('frame', 0, 0, 200, 200), childA = node('rectangle', 10, 10, 40, 40)
  const boardB = node('frame', 2000, 0, 200, 200)
  boardA.children = [childA.id]
  doc.nodes = { [boardA.id]: boardA, [childA.id]: childA, [boardB.id]: boardB }
  page.children = [boardA.id, boardB.id]

  // Without compiledScene, conservative behavior declines multi-artboard pages.
  expect(affineContentRoot(doc, page.id, [boardA.id])).toBeUndefined()

  // With compiledScene where boardB is culled (absent from compiledScene.nodes), boardA is admitted.
  const culledScene = { nodes: { [boardA.id]: {}, [childA.id]: {} } } as any
  expect(affineContentRoot(doc, page.id, [boardA.id], culledScene)).toBe(boardA.id)

  // If boardB IS present in compiledScene.nodes, decline so boardB never rotates with boardA.
  const bothVisibleScene = { nodes: { [boardA.id]: {}, [childA.id]: {}, [boardB.id]: {} } } as any
  expect(affineContentRoot(doc, page.id, [boardA.id], bothVisibleScene)).toBeUndefined()

  // Isolated child inside a transparent unclipped unpainted wrapper frame with no other compiled nodes -> admitted.
  boardA.fills = []; boardA.strokes = []; boardA.effects = []; boardA.clip = false
  expect(affineContentRoot(doc, page.id, [childA.id], culledScene)).toBe(childA.id)
  // Once parent clips or paints, decline so parent paint/clip isn't rotated with child.
  boardA.clip = true
  expect(affineContentRoot(doc, page.id, [childA.id], culledScene)).toBeUndefined()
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
