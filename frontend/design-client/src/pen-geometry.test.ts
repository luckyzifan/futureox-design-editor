import { expect, test } from 'vitest'
import { changeCurveModes, constrainToAngles, deleteAndHealVertex, dragBezierHandle, mirrorAcross, penHandleMove, penPointerDown, popPenPoint, recordPenStep, redoPenDraft, toggleAnchorSmoothing, translatePenAnchor, undoPenDraft, type PenDraft } from './pen-geometry'
import type { Network } from './model'

const empty = (): PenDraft => ({ network: { vertices: [], edges: [], fillRule: 'evenodd' }, last: null, first: null })

test('explicit independent mode survives a collinear pair and both mirror modes keep their constraints', () => {
  const network: Network = {
    vertices: [{ id: 'a', x: -90, y: 0 }, { id: 'b', x: 0, y: 0 }, { id: 'c', x: 90, y: 0 }],
    edges: [{ id: 'left', from: 'a', to: 'b', c2: { x: -30, y: 0 } },
      { id: 'right', from: 'b', to: 'c', c1: { x: 20, y: 0 } }],
    fillRule: 'nonzero',
  }
  expect(changeCurveModes(network, ['b'], 'independent')).toBe(true)
  expect(dragBezierHandle(network, 'right', 'c1', { x: 0, y: 10 }, false).edges[0].c2).toEqual({ x: -30, y: 0 })
  expect(changeCurveModes(network, ['b'], 'mirrored')).toBe(true)
  expect(dragBezierHandle(network, 'right', 'c1', { x: 0, y: 10 }, false).edges[0].c2).toEqual({ x: 0, y: -10 })
  expect(dragBezierHandle(network, 'right', 'c1', { x: 40, y: 0 }, true).curveModes).toEqual({ b: 'independent' })
  expect(changeCurveModes(network, ['b'], 'asymmetric')).toBe(true)
  expect(dragBezierHandle(network, 'right', 'c1', { x: 0, y: 10 }, false).edges[0].c2).toEqual({ x: 0, y: -30 })
  expect(deleteAndHealVertex(network, 'b').curveModes).toBeUndefined()
})

test('shift snaps a pen segment to the nearest 45 degrees without changing its length', () => {
  const placed = constrainToAngles({ x: 100, y: 100 }, { x: 160, y: 130 })
  const length = Math.hypot(60, 30)
  expect(placed.x).toBeCloseTo(100 + length * Math.cos(Math.PI / 4), 6)
  expect(placed.y).toBeCloseTo(100 + length * Math.sin(Math.PI / 4), 6)
})

test('a drag mirrors the incoming handle and option leaves that side straight', () => {
  let draft = empty()
  draft = penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft
  draft = penHandleMove(draft, draft.last!, { x: 0, y: 0 }, { x: 0, y: 40 }, false, false, 2)
  const second = penPointerDown(draft, { x: 100, y: 0 }, false, 8)
  draft = penHandleMove(second.draft, second.dragVertex!, { x: 100, y: 0 }, { x: 140, y: -30 }, false, false, 2)
  const edge = draft.network.edges[0]
  expect(edge.c1).toEqual({ x: 0, y: 40 })
  expect(edge.c2).toEqual(mirrorAcross({ x: 100, y: 0 }, { x: 140, y: -30 }))
  const independent = penHandleMove(second.draft, second.dragVertex!, { x: 100, y: 0 }, { x: 140, y: -30 }, true, false, 2)
  expect(independent.network.edges[0].c1).toEqual({ x: 0, y: 40 })
  expect(independent.network.edges[0].c2).toBeUndefined()
  expect(independent.outgoing).toEqual({ x: 140, y: -30 })
})

test('returning inside the drag threshold keeps the handle that was already pulled', () => {
  let draft = penPointerDown(empty(), { x: 100, y: 100 }, false, 8).draft
  draft = penHandleMove(draft, draft.last!, { x: 100, y: 100 }, { x: 120, y: 115 }, false, false, 2)
  const back = penHandleMove(draft, draft.last!, { x: 100, y: 100 }, { x: 100.25, y: 100.25 }, false, false, 2)
  expect(back).toBe(draft)
  expect(back.outgoing).toEqual({ x: 120, y: 115 })
})

test('clicking the first point of a triangle closes the path and ignores further point appends (#2291)', () => {
  let draft = empty()
  draft = penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft
  draft = penPointerDown(draft, { x: 80, y: 0 }, false, 8).draft
  draft = penPointerDown(draft, { x: 40, y: 50 }, false, 8).draft
  draft = penPointerDown(draft, { x: 1, y: 1 }, false, 8).draft
  expect(draft.closed).toBe(true)
  expect(draft.network.edges).toHaveLength(3)
  expect(draft.network.vertices).toHaveLength(3)
  const extra = penPointerDown(draft, { x: 200, y: 120 }, false, 8)
  expect(extra.dragVertex).toBeNull()
  expect(extra.draft.network.vertices).toHaveLength(3)
  expect(extra.draft.network.edges).toHaveLength(3)
})

test('option-click heals a degree-2 point and undo removes the last placed point', () => {
  let draft = empty()
  for (const point of [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 20 }]) draft = penPointerDown(draft, point, false, 8).draft
  const healed = penPointerDown(draft, { x: 50, y: 0 }, true, 8)
  expect(healed.healed).toBe(true)
  expect(healed.draft.network.vertices).toHaveLength(2)
  expect(healed.draft.network.edges).toHaveLength(1)
  expect(healed.draft.network.edges[0].from).not.toBe(healed.draft.network.edges[0].to)
  const popped = popPenPoint(draft)
  expect(popped.network.vertices).toHaveLength(2)
  expect(popped.network.edges).toHaveLength(1)
  expect(popPenPoint(popPenPoint(popped)).network.vertices).toHaveLength(0)
})

test('clicking a segment inserts a point instead of starting a detached vertex', () => {
  let draft = empty()
  draft = penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft
  draft = penPointerDown(draft, { x: 100, y: 0 }, false, 8).draft
  draft = { ...draft, last: null }
  const inserted = penPointerDown(draft, { x: 50, y: 1 }, false, 8)
  expect(inserted.draft.network.vertices).toHaveLength(3)
  expect(inserted.draft.network.edges).toHaveLength(2)
  expect(inserted.draft.last).toBe(inserted.dragVertex)
})

test('dragging a mirrored handle moves its sister, and alt does not', () => {
  const network: Network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
    edges: [
      { id: 'in', from: 'z', to: 'a', c2: { x: -30, y: 0 } },
      { id: 'out', from: 'a', to: 'b', c1: { x: 30, y: 0 } },
    ],
  }
  network.vertices.push({ id: 'z', x: -100, y: 0 })
  const moved = dragBezierHandle(network, 'out', 'c1', { x: 40, y: 20 }, false)
  expect(moved.edges.find(edge => edge.id === 'out')!.c1).toEqual({ x: 40, y: 20 })
  const sister = moved.edges.find(edge => edge.id === 'in')!.c2!
  expect(sister.x).toBeCloseTo(-40, 6)
  expect(sister.y).toBeCloseTo(-20, 6)
  const broken = dragBezierHandle(network, 'out', 'c1', { x: 40, y: 20 }, true)
  expect(broken.edges.find(edge => edge.id === 'in')!.c2).toEqual({ x: -30, y: 0 })
})

test('delete and heal drops a branch point and its edges when more than two meet', () => {
  const network: Network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }, { id: 'c', x: 0, y: 10 }, { id: 'd', x: -10, y: 0 }],
    edges: [
      { id: 'ab', from: 'a', to: 'b' },
      { id: 'ac', from: 'a', to: 'c' },
      { id: 'ad', from: 'a', to: 'd' },
    ],
  }
  const healed = deleteAndHealVertex(network, 'a')
  expect(healed.vertices.map(vertex => vertex.id).sort()).toEqual(['b', 'c', 'd'])
  expect(healed.edges).toHaveLength(0)
})

test('#2618 option breaks only the forward mirror and keeps the authored incoming curve', () => {
  let draft = empty()
  draft = penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft
  draft = penHandleMove(draft, draft.last!, { x: 0, y: 0 }, { x: 0, y: 40 }, false, false, 2)
  const second = penPointerDown(draft, { x: 100, y: 0 }, false, 8)
  const mirrored = penHandleMove(second.draft, second.dragVertex!, { x: 100, y: 0 }, { x: 140, y: -30 }, false, false, 2)
  const authored = mirrored.network.edges[0].c2
  expect(authored).toBeDefined()
  const broken = penHandleMove(mirrored, second.dragVertex!, { x: 100, y: 0 }, { x: 160, y: -10 }, true, false, 2)
  expect(broken.network.edges[0].c2).toEqual(authored)
  expect(broken.outgoing).toEqual({ x: 160, y: -10 })
})

test('#2618 a two-anchor curved path can close into a leaf', () => {
  let draft = empty()
  draft = penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft
  draft = penHandleMove(draft, draft.last!, { x: 0, y: 0 }, { x: 0, y: 60 }, false, false, 2)
  const second = penPointerDown(draft, { x: 100, y: 0 }, false, 8)
  draft = penHandleMove(second.draft, second.dragVertex!, { x: 100, y: 0 }, { x: 100, y: -60 }, false, false, 2)
  const closing = penPointerDown(draft, { x: 0, y: 0 }, false, 8)
  expect(closing.draft.closed).toBe(true)
  expect(closing.draft.network.vertices).toHaveLength(2)
  expect(closing.draft.network.edges).toHaveLength(2)
  expect(closing.draft.network.edges.every(edge => edge.c1 || edge.c2)).toBe(true)
})

test('#2618 double-click toggles a corner anchor to mirrored handles and back', () => {
  const network: Network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 60, y: 40 }, { id: 'c', x: 120, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }],
  }
  expect(toggleAnchorSmoothing(network, 'b')).toBe(true)
  const smooth = network.edges.find(edge => edge.id === 'ab')!.c2!
  const outgoing = network.edges.find(edge => edge.id === 'bc')!.c1!
  expect(smooth.x + outgoing.x).toBeCloseTo(120, 8)
  expect(smooth.y + outgoing.y).toBeCloseTo(80, 8)
  expect(network.curveModes?.b).toBe('mirrored')
  expect(outgoing).toBeDefined()
  expect(toggleAnchorSmoothing(network, 'b')).toBe(true)
  expect(network.edges.every(edge => !edge.c1 && !edge.c2)).toBe(true)
  expect(network.curveModes?.b).toBe('straight')
})

test('drawing-time undo uses a draft snapshot stack and never eats the authored base', () => {
  const base = empty()
  const first = recordPenStep(base, penPointerDown(base, { x: 0, y: 0 }, false, 8).draft)
  const second = recordPenStep(first, penPointerDown(first, { x: 100, y: 0 }, false, 8).draft)
  const curved = penHandleMove(second, second.last!, { x: 100, y: 0 }, { x: 140, y: 30 }, false, false, 2)
  const third = recordPenStep(second, penPointerDown(curved, { x: 150, y: 90 }, false, 8).draft)
  expect(third.network.vertices).toHaveLength(3)
  expect(third.network.edges).toHaveLength(2)

  const backToSecond = undoPenDraft(third)!
  expect(backToSecond.network.vertices).toHaveLength(2)
  expect(backToSecond.network.edges).toHaveLength(1)
  expect(backToSecond.last).toBe(second.last)
  const backToFirst = undoPenDraft(backToSecond)!
  expect(backToFirst.network.vertices).toHaveLength(1)
  const backToBase = undoPenDraft(backToFirst)!
  expect(backToBase.network.vertices).toHaveLength(0)
  expect(undoPenDraft(backToBase)).toBeNull()

  const replayed = redoPenDraft(redoPenDraft(redoPenDraft(backToBase)!)!)!
  expect(replayed.network.vertices).toHaveLength(3)
  expect(replayed.network.edges).toHaveLength(2)
  expect(replayed.network.edges[0].c2).toEqual({ x: 60, y: -30 })
  expect(replayed.network.edges[1].c1).toEqual({ x: 140, y: 30 })
})

test('a draft undo after adding a curve restores the exact authored handle', () => {
  let draft = empty()
  draft = recordPenStep(draft, penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft)
  draft = recordPenStep(draft, penPointerDown(draft, { x: 100, y: 0 }, false, 8).draft)
  // A separate handle gesture starts by pressing the anchor again, which is
  // the draft state its undo must restore.
  const anchored = recordPenStep(draft, penPointerDown(draft, { x: 100, y: 0 }, false, 8).draft)
  const curved = penHandleMove(anchored, anchored.last!, { x: 100, y: 0 }, { x: 140, y: 50 }, false, false, 2)
  expect(curved.outgoing).toEqual({ x: 140, y: 50 })
  expect(curved.network.edges[0].c2).toEqual({ x: 60, y: -50 })
  const undone = undoPenDraft(curved)!
  expect(undone.outgoing).toBeUndefined()
  expect(undone.network.edges[0].c2).toBeUndefined()
  expect(undone.network.vertices).toHaveLength(2)
})

test('#4491 clicking the last anchor to retract its outgoing handle preserves the incoming curve c2', () => {
  let draft = empty()
  draft = penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft
  draft = penHandleMove(draft, draft.last!, { x: 0, y: 0 }, { x: 0, y: 40 }, false, false, 2)
  const second = penPointerDown(draft, { x: 100, y: 0 }, false, 8)
  draft = penHandleMove(second.draft, second.dragVertex!, { x: 100, y: 0 }, { x: 140, y: -30 }, false, false, 2)
  const incoming = draft.network.edges[0].c2
  expect(incoming).toEqual(mirrorAcross({ x: 100, y: 0 }, { x: 140, y: -30 }))
  const retract = penPointerDown(draft, { x: 100, y: 0 }, false, 8)
  expect(retract.dragVertex).toBe(draft.last)
  expect(retract.draft.outgoing).toBeUndefined()
  expect(retract.draft.network.edges[0].c2).toEqual(incoming)
})

test('#4491 delete and heal remaps filled faces through the merged edge instead of dropping them', () => {
  const network: Network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }, { id: 'c', x: 100, y: 100 }, { id: 'd', x: 0, y: 100 }],
    edges: [
      { id: 'e1', from: 'a', to: 'b' },
      { id: 'e2', from: 'b', to: 'c' },
      { id: 'e3', from: 'c', to: 'd' },
      { id: 'e4', from: 'd', to: 'a' },
    ],
    filledFaces: [['e1', 'e2', 'e3', 'e4']],
  }
  const healed = deleteAndHealVertex(network, 'b')
  expect(healed.vertices.map(vertex => vertex.id)).toEqual(['a', 'c', 'd'])
  expect(healed.edges).toHaveLength(3)
  expect(healed.filledFaces).toHaveLength(1)
  expect(healed.filledFaces?.[0]).toHaveLength(3)
  expect(new Set(healed.filledFaces?.[0])).toEqual(new Set(healed.edges.map(edge => edge.id)))
  expect(network.filledFaces?.[0]).toHaveLength(4)
})

test('#4491 branch hubs do not mirror or redirect unrelated handles', () => {
  const network: Network = {
    fillRule: 'nonzero',
    vertices: [
      { id: 'h', x: 0, y: 0 }, { id: 'a', x: 100, y: 0 },
      { id: 'b', x: -50, y: 80 }, { id: 'c', x: -50, y: -80 },
    ],
    edges: [
      { id: 'out', from: 'h', to: 'a', c1: { x: 30, y: 0 } },
      { id: 'in1', from: 'b', to: 'h', c2: { x: -20, y: 30 } },
      { id: 'in2', from: 'c', to: 'h', c2: { x: -20, y: -30 } },
    ],
    curveModes: { h: 'mirrored' },
  }
  const explicit = dragBezierHandle(network, 'out', 'c1', { x: 40, y: 20 }, false)
  expect(explicit.edges.find(edge => edge.id === 'out')?.c1).toEqual({ x: 40, y: 20 })
  expect(explicit.edges.find(edge => edge.id === 'in1')?.c2).toEqual({ x: -20, y: 30 })
  expect(explicit.edges.find(edge => edge.id === 'in2')?.c2).toEqual({ x: -20, y: -30 })
  const inferredNetwork = structuredClone(network)
  delete inferredNetwork.curveModes
  const inferred = dragBezierHandle(inferredNetwork, 'out', 'c1', { x: 40, y: 20 }, false)
  expect(inferred.edges.find(edge => edge.id === 'in1')?.c2).toEqual({ x: -20, y: 30 })
  expect(inferred.edges.find(edge => edge.id === 'in2')?.c2).toEqual({ x: -20, y: -30 })
  const draft: PenDraft = { network: structuredClone(network), last: 'h', first: 'h' }
  const dragged = penHandleMove(draft, 'h', { x: 0, y: 0 }, { x: 20, y: 10 }, false, false, 2)
  expect(dragged.outgoing).toEqual({ x: 20, y: 10 })
  expect(dragged.network.edges.find(edge => edge.id === 'out')?.c1).toEqual({ x: 30, y: 0 })
  expect(dragged.network.edges.find(edge => edge.id === 'in1')?.c2).toEqual({ x: -20, y: 30 })
  expect(dragged.network.edges.find(edge => edge.id === 'in2')?.c2).toEqual({ x: -20, y: -30 })
})

test('Space translates a pen anchor and both incident handles rigidly', () => {
  let draft = empty()
  draft = penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft
  draft = penPointerDown(draft, { x: 100, y: 0 }, false, 8).draft
  draft = penHandleMove(draft, draft.last!, { x: 100, y: 0 }, { x: 140, y: 40 }, false, false, 2)
  const moved = translatePenAnchor(draft, draft.last!, { x: 10, y: -5 })
  const vertex = moved.network.vertices.find(v => v.id === draft.last)!
  expect(vertex).toMatchObject({ x: 110, y: -5 })
  expect(moved.network.edges[0].c2).toEqual({ x: 70, y: -45 })
  expect(moved.network.edges[0].c1).toBeUndefined()
  expect(moved.outgoing).toEqual({ x: 150, y: 35 })
  expect(translatePenAnchor(moved, draft.last!, { x: 0, y: 0 })).toBe(moved)
})
