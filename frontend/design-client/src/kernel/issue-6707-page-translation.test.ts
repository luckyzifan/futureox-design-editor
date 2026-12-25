// CPU-side presentation bookkeeping regression tests for #6707 Defect 1.
// No hardware GPU or Electron window timing claims.
import { expect, test, vi } from 'vitest'
import { blank, node } from '../model'
import { PageTranslation } from './page-translation'
import type { InteractionProps } from './interaction-layers'

function makeClippedBoardFixture() {
  const doc = blank('6707 PageTranslation')
  const board = node('frame', 0, 0, 400, 200)
  const neighbor = node('frame', 900, 0, 100, 200)
  for (const frame of [board, neighbor]) {
    frame.blend = 'normal'
    frame.clip = true
    doc.nodes[frame.id] = frame
  }
  const fill = board.fills[0]
  if (fill.kind !== 'solid') throw new Error('expected solid fill')
  fill.color = 'color(srgb 0.8 0.9 1 / 1)'
  const page = doc.pages[0]
  page.children = [board.id, neighbor.id]
  const props: InteractionProps = {
    document: doc,
    selection: [board.id],
    active: true,
    epoch: 1,
    figmaBoardPreview: true,
    control: { current: null },
    onReady() {},
  }
  const camera = { view: { x: 0, y: 0, zoom: 1 }, width: 300, height: 200, dpr: 1 }
  const tile = {
    key: 'expanded',
    serial: 1,
    gpuTile: 7,
    bytes: new Uint8Array(),
    x: -100,
    y: -1,
    width: 600,
    height: 202,
    zoom: 1,
  }
  return { doc, board, page, props, camera, tile }
}

test.each(['exact-doc0', 'cloned-doc0', 'history-hook'] as const)(
  '#6707 Defect 1: fractional board drag + immediate Undo retires x=101 handoff ghost (%s)',
  (mode) => {
    const { doc, board, page, props, camera, tile } = makeClippedBoardFixture()
    const changed = vi.fn()
    const native = vi.fn(() => ({ x: 100.5, y: 0 }))
    const movement = new PageTranslation(changed, native, undefined, vi.fn(() => true))
    expect(
      movement.prepare(props, page.id, doc, [], doc, true, false, camera, [{ tile, active: true, layer: 0 }]),
    ).toBe(true)

    const fractional: typeof board.transform = [1, 0, 0, 1, 100.5, 0]
    expect(movement.control.apply(doc, { [board.id]: { transform: fractional } })).toEqual({ x: 100.5, y: 0 })
    expect(movement.handingOff).toBe(true)

    const committed = { ...doc, nodes: { ...doc.nodes, [board.id]: { ...board, transform: fractional } } }
    // While dragging / warming committed doc1, handoff snap stays at nearest device pixel (x = 101).
    expect(movement.items(camera.view, committed)?.find(item => item.layer === 4)?.clip?.left).toBeCloseTo(101, 6)

    movement.control.releaseInput?.('move')
    movement.control.end(committed)
    // Negative control: while committed doc1 is still warming before Undo, valid moved sprite stays at x = 101.
    movement.prepare(
      { ...props, active: false, document: committed },
      page.id, doc, [], doc, true, false, camera, [{ tile, active: true, layer: 0 }],
    )
    expect(movement.items(camera.view, committed)?.find(item => item.layer === 4)?.clip?.left).toBeCloseTo(101, 6)

    // Immediate Cmd+Z restores doc0 before native committed frame arrives.
    const restored = mode === 'cloned-doc0' ? structuredClone(doc) : doc
    if (mode === 'history-hook') {
      expect(movement.control.applyHistoryDocument).toBeTypeOf('function')
      movement.control.applyHistoryDocument?.(restored)
      expect(movement.handingOff).toBe(false)
    }
    // Even BEFORE prepare() re-runs, items(view, restored) must not snap back to stale x=101.
    const beforePrepareSprite = movement.items(camera.view, restored)?.find(item => item.layer === 4)
    expect(beforePrepareSprite?.clip?.left ?? 0).toBeCloseTo(0, 6)

    movement.prepare(
      { ...props, active: false, document: restored },
      page.id, doc, [], doc, true, false, camera, [{ tile, active: true, layer: 0 }],
    )
    expect(movement.handingOff).toBe(false)
    const afterPrepareSprite = movement.items(camera.view, restored)?.find(item => item.layer === 4)
    expect(afterPrepareSprite?.clip?.left ?? 0).toBeCloseTo(0, 6)
  },
)

test('#6707 Defect 1: releasing back to original doc0 retires revoked handoff snap', () => {
  const { doc, board, page, props, camera, tile } = makeClippedBoardFixture()
  const movement = new PageTranslation(vi.fn(), vi.fn(() => ({ x: 100.5, y: 0 })), undefined, vi.fn(() => true))
  expect(
    movement.prepare(props, page.id, doc, [], doc, true, false, camera, [{ tile, active: true, layer: 0 }]),
  ).toBe(true)
  movement.control.apply(doc, { [board.id]: { transform: [1, 0, 0, 1, 100.5, 0] } })
  expect(movement.items(camera.view)?.find(item => item.layer === 4)?.clip?.left).toBeCloseTo(101, 6)
  movement.control.releaseInput?.('move')
  movement.control.end(doc)
  expect(movement.handingOff).toBe(false)
  expect(movement.items(camera.view, doc)).toBeNull()
})
