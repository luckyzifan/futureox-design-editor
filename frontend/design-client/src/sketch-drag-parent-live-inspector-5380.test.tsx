// @vitest-environment jsdom
// #5380: Sketch cross-board drags. A mixed selection keeps a distant page layer
// at the page root, and the live inspector reads the hovered board's local
// coordinates for as long as the reparented preview is served from the cache.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { allParents, apply, worldMatrix, type Matrix } from './geometry'
import { remapMovePreviewPatchesForTarget } from './width-tool-hit'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let root: Root, mount: HTMLDivElement, editor: Editor
/** The canvas coalesces pointer moves into one animation frame; tests drain that frame. */
const frames = new Map<number, FrameRequestCallback>()
let frameId = 0, nativeFrame: typeof requestAnimationFrame, nativeCancel: typeof cancelAnimationFrame

beforeEach(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  nativeFrame = globalThis.requestAnimationFrame
  nativeCancel = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId }
  globalThis.cancelAnimationFrame = (id: number) => { frames.delete(id) }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } })
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
    setPointerCapture: { configurable: true, value: () => {} },
    hasPointerCapture: { configurable: true, value: () => false },
    releasePointerCapture: { configurable: true, value: () => {} },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch' })
  editor = new Editor(blank())
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  mount.remove()
  frames.clear()
  globalThis.requestAnimationFrame = nativeFrame
  globalThis.cancelAnimationFrame = nativeCancel
  interfacePreference.reset()
  vi.restoreAllMocks()
})

/** Artboard A spans x 40..300 and Artboard B x 440..700; the mover is a child of A. */
function crossBoards() {
  const doc = blank('Sketch cross-board drag 5380')
  const a = node('frame', 40, 0, 260, 200), b = node('frame', 440, 0, 260, 200), mover = node('rectangle', 60, 40, 100, 60)
  a.children = [mover.id]
  doc.nodes = Object.fromEntries([a, b, mover].map(n => [n.id, n]))
  doc.pages[0].children = [a.id, b.id]
  return { doc, a, b, mover }
}

/** A clipped board x 60..380 holds `inside`; `distant` sits 600px away at the page root. */
function mixedSelection() {
  const doc = blank('Sketch mixed selection 5380')
  const board = node('frame', 60, 0, 320, 200), inside = node('rectangle', 100, 40, 80, 50), distant = node('rectangle', 620, 80, 120, 80)
  board.children = [inside.id]
  doc.nodes = Object.fromEntries([board, inside, distant].map(n => [n.id, n]))
  doc.pages[0].children = [board.id, distant.id]
  return { doc, board, inside, distant }
}

const moved = (n: DesignNode, dx: number, dy: number): Matrix => [1, 0, 0, 1, n.transform[4] + dx, n.transform[5] + dy]
const worldOrigin = (n: DesignNode) => { const p = apply(worldMatrix(editor.state.doc, n.id), { x: 0, y: 0 }); return [p.x, p.y] }

function pointer(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  const host = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!host) throw new Error('Canvas did not mount')
  host.dispatchEvent(event)
}
const field = (label: string) => Number(mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.getAttribute('aria-valuenow'))

async function mountWorkspace(doc: DesignDocument) {
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, pixelGrid: false, snap: false, snapPixels: false })
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Canvas editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}
/** One processed pointer sample: the canvas queues the event and drains it in the same frame. */
async function sample(type: string, x: number, y: number) {
  await act(async () => { pointer(type, x, y) })
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
}

test('#5380 Sketch live inspector follows the destination board while a cross-board drag is served from the move cache', async () => {
  const { doc, a, b, mover } = crossBoards()
  await mountWorkspace(doc)
  await act(async () => { editor.select([mover.id]) })
  await sample('pointerdown', 150, 70)
  expect(field('X')).toBe(60)
  // The pointer walks into board B: 400px right of its origin, then two more frames inside B.
  const readouts: Array<[number, number, number, number]> = []
  for (const x of [550, 565, 580]) {
    await sample('pointermove', x, 70)
    readouts.push([field('X'), field('Y'), field('距画框右边'), field('距画框下边')])
    // Every frame publishes the reparented preview; the next one is a cache hit.
    expect(allParents(editor.state.doc).get(mover.id)).toBe(b.id)
  }
  // Local to board B (x = 440): no source-board readings of 460/475/490 and no negative right edge.
  expect(readouts).toEqual([[60, 40, 100, 100], [75, 40, 85, 100], [90, 40, 70, 100]])
  await sample('pointerup', 580, 70)
  expect(allParents(editor.state.doc).get(mover.id)).toBe(b.id)
  expect(editor.state.doc.nodes[a.id].children).toEqual([])
  // Release commits the last live pose: no 400px jump.
  expect(field('X')).toBe(readouts[2][0])
  expect(field('Y')).toBe(40)
  expect(field('距画框右边')).toBe(70)
  expect(editor.state.doc.nodes[mover.id].transform).toEqual([1, 0, 0, 1, 90, 40])
  expect(worldOrigin(mover)).toEqual([530, 40])
})

test.each(['sketch', 'figma'] as const)('#5380 a cached cross-board hit names its target in the %s layout and commits the same pose', mode => {
  interfacePreference.set({ uiMode: mode })
  const { doc, a, b, mover } = crossBoards()
  const instance = new Editor(doc)
  try {
    instance.select([mover.id])
    instance.begin('Move')
    const source = instance.state.doc, parents = allParents(source)
    for (const dx of [400, 415, 430]) {
      const patches = { [mover.id]: { transform: moved(mover, dx, 0) } }
      const move = { ids: [mover.id], point: { x: 150 + dx, y: 70 }, force: false, preserveParent: false }
      const preview = instance.canvasMovePreview(patches, move, mode === 'figma')
      if (dx === 400) { expect(preview.retainsParents).toBe(false); expect(preview.moveTarget?.target).toBe(b.id) }
      else {
        expect(preview.retainsParents).toBe(true)
        // Sketch follows the hovered board; the Figma layout keeps its source readout.
        expect(preview.moveTarget?.target).toBe(mode === 'sketch' ? b.id : undefined)
      }
      expect(instance.preview(patches, move)).toBe(true)
      expect(instance.state.doc.nodes[mover.id].transform).toEqual([1, 0, 0, 1, dx - 340, 40])
      if (mode === 'sketch') {
        // Panels rebase the gesture's source-space patches into the named target.
        const live = preview.moveTarget ? remapMovePreviewPatchesForTarget(source, parents, patches, preview.moveTarget) : patches
        expect(live[mover.id].transform).toEqual(instance.state.doc.nodes[mover.id].transform)
      }
    }
    instance.finishCanvasMove({ x: 580, y: 70 }, false, false, false, mode === 'figma')
    instance.commit()
    expect(allParents(instance.state.doc).get(mover.id)).toBe(b.id)
    expect(instance.state.doc.nodes[a.id].children).toEqual([])
    expect(instance.state.doc.nodes[mover.id].transform).toEqual([1, 0, 0, 1, 90, 40])
  } finally { instance.dispose() }
})

test('#5380 Sketch multi-selection micro-drag keeps the distant page layer at the page root', () => {
  const { doc, board, inside, distant } = mixedSelection()
  const instance = new Editor(doc), page = instance.state.page, ids = [inside.id, distant.id]
  try {
    instance.select(ids)
    instance.begin('Move')
    const before = instance.state.doc
    const patches = { [inside.id]: { transform: moved(inside, 30, 15) }, [distant.id]: { transform: moved(distant, 30, 15) } }
    const move = { ids, point: { x: 230, y: 80 }, force: false, preserveParent: false }
    // The pointer stays over `inside` inside the clipped board; `distant` never reaches that board.
    const preview = instance.canvasMovePreview(patches, move)
    expect(preview.retainsParents).toBe(true)
    expect(preview.moveTarget).toBeUndefined()
    expect(instance.preview(patches, move)).toBe(true)
    const previewed = allParents(instance.state.doc)
    expect(previewed.get(inside.id)).toBe(board.id)
    expect(previewed.get(distant.id)).toBe(page)
    expect(instance.state.doc.nodes[distant.id].transform).toEqual([1, 0, 0, 1, 650, 95])
    instance.finishCanvasMove(move.point)
    instance.commit()
    const committed = allParents(instance.state.doc)
    expect(committed.get(inside.id)).toBe(board.id)
    expect(committed.get(distant.id)).toBe(page)
    expect(instance.state.doc.nodes[board.id].children).toEqual([inside.id])
    expect(instance.state.doc.pages[0].children).toEqual([board.id, distant.id])
    expect(apply(worldMatrix(instance.state.doc, distant.id), { x: 0, y: 0 })).toEqual({ x: 650, y: 95 })
    expect(apply(worldMatrix(instance.state.doc, inside.id), { x: 0, y: 0 })).toEqual({ x: 190, y: 55 })
    instance.undo()
    expect(instance.state.doc).toEqual(before)

    // A release that was not flushed through a move preview resolves the same placement.
    instance.select(ids)
    instance.begin('Move')
    instance.preview(patches)
    instance.finishCanvasMove(move.point)
    instance.commit()
    expect(allParents(instance.state.doc).get(distant.id)).toBe(page)
    expect(allParents(instance.state.doc).get(inside.id)).toBe(board.id)
  } finally { instance.dispose() }
})

test('#5380 Sketch members that reach the board still join it in a multi-selection, exactly like a single layer', () => {
  const { doc, board, inside, distant } = mixedSelection()
  const instance = new Editor(doc), page = instance.state.page, ids = [inside.id, distant.id]
  try {
    const settle = (selected: string[], patches: Record<string, { transform: Matrix }>, point: { x: number; y: number }) => {
      instance.select(selected)
      instance.begin('Move')
      const preview = instance.canvasMovePreview(patches, { ids: selected, point, force: false, preserveParent: false })
      expect(instance.preview(patches, { ids: selected, point, force: false, preserveParent: false })).toBe(true)
      instance.finishCanvasMove(point)
      instance.commit()
      return preview
    }
    const dragged = (dx: number, dy: number) => ({ [inside.id]: { transform: moved(inside, 30, 15) }, [distant.id]: { transform: moved(distant, dx, dy) } })
    // `distant` lands wholly inside the clipped board and joins it; `inside` was already there.
    const landing = settle(ids, dragged(-520, 30), { x: 230, y: 80 })
    expect(landing.moveTarget).toEqual({ target: board.id, moving: [distant.id] })
    expect(instance.state.doc.nodes[board.id].children).toEqual([inside.id, distant.id])
    expect(apply(worldMatrix(instance.state.doc, distant.id), { x: 0, y: 0 })).toEqual({ x: 100, y: 110 })
    instance.undo()
    expect(allParents(instance.state.doc).get(distant.id)).toBe(page)
    // Straddling the board's right edge reaches it: the member still joins, as before the fix.
    settle(ids, dragged(-290, 40), { x: 230, y: 80 })
    expect(allParents(instance.state.doc).get(distant.id)).toBe(board.id)
    expect(instance.state.doc.nodes[distant.id].transform).toEqual([1, 0, 0, 1, 270, 120])
    // Alone, the same straddling layer follows the pointer rule unchanged.
    instance.undo()
    const alone = node('rectangle', 620, 80, 120, 80)
    instance.change('Add lone layer', draft => { draft.nodes[alone.id] = alone; draft.pages[0].children.push(alone.id) })
    settle([alone.id], { [alone.id]: { transform: [1, 0, 0, 1, 330, 120] } }, { x: 360, y: 160 })
    expect(allParents(instance.state.doc).get(alone.id)).toBe(board.id)
    expect(instance.state.doc.nodes[alone.id].transform).toEqual([1, 0, 0, 1, 270, 120])
  } finally { instance.dispose() }
})

test('#5380 Figma multi-selection keeps its pointer-based placement', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const { doc, board, inside, distant } = mixedSelection()
  const instance = new Editor(doc), ids = [inside.id, distant.id]
  try {
    instance.select(ids)
    instance.begin('Move')
    const patches = { [inside.id]: { transform: moved(inside, 30, 15) }, [distant.id]: { transform: moved(distant, 30, 15) } }
    const move = { ids, point: { x: 230, y: 80 }, force: false, preserveParent: false }
    // The issue is scoped to Sketch: the Figma layout still adopts the pointer's board for every member.
    expect(instance.canvasMovePreview(patches, move, true).moveTarget).toEqual({ target: board.id, moving: [distant.id] })
    expect(instance.preview(patches, move)).toBe(true)
    instance.finishCanvasMove(move.point, false, false, false, true)
    instance.commit()
    expect(allParents(instance.state.doc).get(distant.id)).toBe(board.id)
  } finally { instance.dispose() }
})

test('#5380 Sketch canvas multi-selection drag leaves the page root and the clipped board unchanged', async () => {
  const { doc, board, inside, distant } = mixedSelection()
  await mountWorkspace(doc)
  await act(async () => { editor.select([inside.id, distant.id]) })
  await sample('pointerdown', 200, 65)
  expect([...editor.state.selection].sort()).toEqual([inside.id, distant.id].sort())
  await sample('pointermove', 230, 80)
  // The in-gesture preview already leaves the page root alone.
  expect(allParents(editor.state.doc).get(distant.id)).toBe(editor.state.page)
  await sample('pointerup', 230, 80)
  const parents = allParents(editor.state.doc)
  expect(parents.get(inside.id)).toBe(board.id)
  expect(parents.get(distant.id)).toBe(editor.state.page)
  expect(editor.state.doc.nodes[board.id].children).toEqual([inside.id])
  expect(worldOrigin(distant)).toEqual([650, 95])
  expect(worldOrigin(inside)).toEqual([190, 55])
})
