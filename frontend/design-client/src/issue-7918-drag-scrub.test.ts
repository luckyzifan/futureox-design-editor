import { afterEach, expect, test, vi } from 'vitest'
import { blank, node } from './model'
import { initialPrototype, prototypeEvent, type PrototypeState } from './prototype'
import {
  releasePrototypeDragScrub, resolveSmartAnimateDragDelta, selectDragBranchCandidate,
  type DragBranchCandidate, type PrototypeDragReleaseOptions,
} from './prototype-drag-scrub'
import * as motion from './prototype-motion'

afterEach(() => vi.restoreAllMocks())

function scene() {
  const doc = blank()
  const screen = node('frame', 0, 0, 300, 300)
  const hot = node('rectangle', 10, 10, 100, 100)
  const badge = node('rectangle', 200, 10, 10, 10)
  const panel = node('rectangle', 20, 150, 100, 40)
  panel.visible = false
  screen.children = [hot.id, badge.id, panel.id]
  for (const n of [screen, hot, badge, panel]) doc.nodes[n.id] = n
  doc.pages[0].children = [screen.id]
  doc.prototype = { startNode: screen.id, interactions: {
    [hot.id]: [
      { trigger: 'while-pressing', actions: [{ kind: 'set-visibility', target: badge.id, value: false }] },
      { trigger: 'drag', actions: [{ kind: 'set-visibility', target: panel.id, value: true, durationMs: 300 }] },
    ],
  } }
  const source = initialPrototype(doc, screen.id)
  const down = prototypeEvent(doc, source, hot.id, 'while-pressing')
  const target = prototypeEvent(doc, down, hot.id, 'drag')
  const options: PrototypeDragReleaseOptions = {
    scrub: {
      hotspotId: hot.id, sourceState: down, targetState: target, startX: 0, startY: 0, lastX: 50, lastY: 0,
      lastTime: 0, progress: 0.5, velocity: 0, started: true, axis: 'x', sign: 1, distance: 100,
      departingScroll: { left: 5, top: 8 },
    },
    commit: true, previewState: target, committedState: down, settledDoc: doc, sourceDoc: doc, animationInput: undefined,
    canAnimate: true, captureScroll: () => ({ left: 0, top: 0 }), scrollElement: null,
    setScrollOffset: vi.fn(), setDragPreview: vi.fn(), commitState: vi.fn(), restoreState: vi.fn(),
    lockTransition: vi.fn(), setClockActive: vi.fn(), setCancel: vi.fn(), isCurrentCancel: () => true,
    setProgress: vi.fn(), setError: vi.fn(),
  }
  return { options, target }
}

test('press cleanup keeps the visibility animation started by the drag', () => {
  const { options, target } = scene()
  expect(target.visibilityTransition).toBeDefined()
  expect(target.maintainedInteractions).toBeDefined()
  options.canAnimate = false
  releasePrototypeDragScrub(options)
  const [next] = vi.mocked(options.commitState).mock.calls[0]
  expect(next.maintainedInteractions).toBeUndefined()
  expect(next.visibilityTransition).toEqual(target.visibilityTransition)
  expect(options.setError).not.toHaveBeenCalled()
})

test.each([true, false])('instant release schedules no clock, commit = %s', commit => {
  const start = vi.spyOn(motion, 'startTransitionClock').mockReturnValue(() => {})
  for (const style of [undefined, 'none'] as const) {
    const { options, target } = scene()
    target.transitionMs = style ? 200 : 0
    target.transitionStyle = style
    releasePrototypeDragScrub({ ...options, commit })
    expect(start).not.toHaveBeenCalled()
    expect(options.setProgress).toHaveBeenCalledWith(1)
    expect(options.setCancel).toHaveBeenCalledWith(null)
    expect(options.setClockActive).toHaveBeenCalledWith(false)
    if (!commit) expect(options.setScrollOffset).toHaveBeenCalledWith({ left: 5, top: 8 })
  }
})

test('directional branches yield to free movement on near-perpendicular drags', () => {
  const { target } = scene()
  const candidate = (axis: DragBranchCandidate['axis'], sign: 1 | -1): DragBranchCandidate =>
    ({ targetState: target, axis, sign, distance: 100 })
  const up = candidate('y', -1), right = candidate('x', 1), free = candidate('free', 1)
  expect(selectDragBranchCandidate([up, right], -100, -1)).toBeUndefined()
  expect(selectDragBranchCandidate([free, right], 1, 100)).toBe(free)
  expect(selectDragBranchCandidate([free, right], 80, 30)).toBe(right)
  expect(selectDragBranchCandidate([up], 10, 1)).toBe(up)
})

test('symmetric resizing has no drag direction and stale group extents cannot bias movement', () => {
  const doc = blank()
  const a = node('frame', 0, 0, 300, 200), b = node('frame', 400, 0, 300, 200)
  const left = node('group', 0, 0, 240, 30), right = node('group', 0, 0, 10, 100)
  left.name = right.name = 'Contents'
  const p = node('rectangle', 50, 50, 20, 20), q = node('rectangle', 40, 40, 40, 40)
  p.name = q.name = 'Chip'
  a.children = [left.id]; b.children = [right.id]; left.children = [p.id]; right.children = [q.id]
  for (const n of [a, b, left, right, p, q]) doc.nodes[n.id] = n
  doc.pages[0].children = [a.id, b.id]
  const state: PrototypeState = { current: b.id, history: [a.id], overlays: [], values: {}, transitionMs: 300,
    transition: { from: a.id, to: b.id, magicMove: [], dissolveStart: [], dissolveEnd: [], frameDelta: [400, 0] } }
  expect(resolveSmartAnimateDragDelta(doc, state, left.id)).toBeUndefined()
  const moved = structuredClone(doc)
  moved.nodes[q.id].transform[4] += 35
  expect(resolveSmartAnimateDragDelta(moved, state, left.id)).toEqual([35, 0])
})
