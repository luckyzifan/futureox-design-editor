// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { afterEach, expect, test, vi } from 'vitest'
import { scheduleCanvasView } from './canvas-view-schedule'
import { CameraReprojection, coalescedSameZoomPan, subscribeCoalescedPan } from './kernel/camera-reprojection'
import { Editor } from './engine'
import { blank } from './model'
import type { CanvasCamera } from './canvas-camera'

const worlds: JSDOM[] = []
afterEach(() => {
  worlds.splice(0).forEach(dom => dom.window.close())
  vi.unstubAllGlobals()
})

function harness() {
  const dom = new JSDOM('<div><canvas></canvas></div>', { url: 'http://localhost/' })
  worlds.push(dom)
  const frames = new Map<number, FrameRequestCallback>()
  let sequence = 0
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++sequence, fn)
    return sequence
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  const editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 } })
  const host = document.querySelector('div')!
  const canvas = document.querySelector('canvas')!
  const projection = new CameraReprojection(canvas, host)
  const backing = {
    presentationId: 'accepted', view: { x: 0, y: 0, zoom: 1 }, width: 100, height: 80, dpr: 2, interaction: false, ids: [1],
  }
  const bounds = { x: 0, y: 0, width: 400, height: 400 }
  projection.update(backing, backing.view, 100, 80, true, bounds)
  return { editor, canvas, projection, backing, bounds, frames }
}

function slide(projection: CameraReprojection, backing: { view: CanvasCamera; width: number; height: number }, bounds: { x: number; y: number; width: number; height: number }, cameras: readonly CanvasCamera[]) {
  for (const camera of cameras) projection.update(backing as never, camera, 100, 80, true, bounds)
}

test('a final command camera supersedes queued wheel input and expires on the next gesture', () => {
  const { editor, frames } = harness()
  editor.setViewCoalesced({ x: 20, y: 0, zoom: .5 })
  editor.setViewFromCommand({ x: 40, y: 50, zoom: 32 })
  const command = editor.state.view
  expect(editor.isCommandView(command)).toBe(true)
  expect(frames.size).toBe(0)
  editor.set({ message: 'Ready' })
  expect(editor.isCommandView(editor.state.view)).toBe(true)
  editor.setViewCoalesced({ x: 25, y: 30, zoom: 8 })
  editor.flushPendingView()
  expect(editor.isCommandView(editor.state.view)).toBe(false)
  expect(editor.state.view.zoom).toBe(8)
  editor.dispose()
})

test('folding a pan into a parked shrink leaves the retained picture fixed', () => {
  const { editor, canvas, projection, backing, bounds } = harness()
  const shrunk = { x: 25, y: 20, zoom: 0.5 }
  const panned = { x: 85, y: 20, zoom: 0.5 }
  const seen: CanvasCamera[] = []
  editor.subscribe(() => seen.push({ ...editor.state.view }))
  editor.setViewCoalesced(shrunk)
  editor.setViewCoalesced(panned)
  editor.flushPendingView()
  expect(seen).toEqual([panned])
  slide(projection, backing, bounds, [panned])
  expect(canvas.style.transform).toBe('')
  editor.dispose()
})

test('a parked shrink is published before the immediate pan and the retained picture slides', () => {
  const { editor, canvas, projection, backing, bounds } = harness()
  const shrunk = { x: 25, y: 20, zoom: 0.5 }
  const panned = { x: 85, y: 20, zoom: 0.5 }
  const published: CanvasCamera[] = []
  scheduleCanvasView(editor, shrunk, run => run())
  expect(editor.cameraCommitPending()).toBe(true)
  expect(editor.state.view).toEqual({ x: 0, y: 0, zoom: 1 })
  scheduleCanvasView(editor, panned, run => {
    run()
    published.push({ ...editor.state.view })
  })
  expect(published).toEqual([shrunk, panned])
  expect(editor.state.view).toEqual(panned)
  slide(projection, backing, bounds, published)
  expect(canvas.style.transform).toBe('translate(60px, 0px) scale(1)')
  expect(JSON.parse(canvas.dataset.projectedCamera!)).toEqual({ x: 60, y: 0, zoom: 1 })
  editor.dispose()
})

test('only the pan commit of a parked-zoom + pan pair takes a lighter flush; the zoom flush keeps its own', () => {
  const active = harness()
  const shrunk = { x: 25, y: 20, zoom: 0.5 }
  const panned = { x: 85, y: 20, zoom: 0.5 }
  const published: CanvasCamera[] = []
  const zoomFlush = vi.fn((run: () => void) => { run(); published.push({ ...active.editor.state.view }) })
  const panFlush = vi.fn((run: () => void) => { run(); published.push({ ...active.editor.state.view }) })
  scheduleCanvasView(active.editor, shrunk, zoomFlush)
  // The camera-free canvas shell passes a plain call for the pan commit only.
  scheduleCanvasView(active.editor, panned, zoomFlush, true, panFlush)
  expect(published).toEqual([shrunk, panned])
  expect(zoomFlush).toHaveBeenCalledTimes(1)
  expect(panFlush).toHaveBeenCalledTimes(1)
  expect(active.editor.state.view).toEqual(panned)
  active.editor.dispose()
  // Without the argument the pan commit keeps the caller's flush, as before.
  const legacy = harness()
  const flush = vi.fn((run: () => void) => run())
  scheduleCanvasView(legacy.editor, shrunk, flush)
  scheduleCanvasView(legacy.editor, panned, flush)
  expect(flush).toHaveBeenCalledTimes(2)
  expect(legacy.editor.state.view).toEqual(panned)
  legacy.editor.dispose()
})

test('coalesced same-zoom samples slide the accepted bitmap and stage before the next frame', () => {
  const dom = new JSDOM('<div data-testid="canvas"><div id="host"><canvas></canvas></div><svg class="stage"></svg></div>', { url: 'http://localhost/' })
  worlds.push(dom)
  const frames = new Map<number, FrameRequestCallback>()
  let sequence = 0
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++sequence, fn); return sequence })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  const editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 } })
  const canvas = dom.window.document.querySelector('canvas')!
  const stage = dom.window.document.querySelector('svg.stage')!
  const projection = new CameraReprojection(canvas, dom.window.document.querySelector('#host')!)
  const backing = {
    presentationId: 'accepted', view: { x: 0, y: 0, zoom: 1 }, width: 100, height: 80, dpr: 2, interaction: false, ids: [1],
  }
  const bounds = { x: 0, y: 0, width: 400, height: 400 }
  projection.update(backing, backing.view, 100, 80, true, bounds)
  const committed = { x: 4, y: 1, zoom: 1 }
  editor.setViewCoalesced(committed, true)
  expect(editor.state.view).toEqual(committed)
  let projections = 0
  const stop = subscribeCoalescedPan(editor, view => {
    if (!coalescedSameZoomPan(view, editor.state.view)) return
    projection.update(backing, view, 100, 80, true, bounds)
    projections++
  })
  editor.setViewCoalesced({ x: 28, y: 9, zoom: 1 }, true)
  expect(editor.state.view).toEqual(committed)
  expect(frames.size).toBe(1)
  expect(projections).toBe(1)
  expect(canvas.style.transform).toBe('translate(28px, 9px) scale(1)')
  expect(stage.style.transform).toBe(canvas.style.transform)
  expect(canvas.dataset.cameraReprojected).toBe('true')
  editor.setViewCoalesced({ x: 28, y: 9, zoom: 1.5 }, true)
  expect(projections).toBe(1)
  expect(coalescedSameZoomPan({ x: 1, y: 2, zoom: 2 }, { x: 3, y: 4, zoom: 1 })).toBe(false)
  stop()
  projection.dispose()
  expect(stage.style.transform).toBe('')
  editor.dispose()
})

test('a zoom-only burst stays parked and a pan at the committed zoom is not split', () => {
  const parked = harness()
  const flush = vi.fn((run: () => void) => run())
  scheduleCanvasView(parked.editor, { x: 10, y: 0, zoom: 0.5 }, flush)
  scheduleCanvasView(parked.editor, { x: 12, y: 4, zoom: 0.25 }, flush)
  expect(flush).not.toHaveBeenCalled()
  expect(parked.editor.state.view.zoom).toBe(1)
  expect(parked.editor.effectiveView()).toEqual({ x: 12, y: 4, zoom: 0.25 })
  parked.editor.dispose()
  const committed = harness()
  scheduleCanvasView(committed.editor, { x: 40, y: 4, zoom: 1 }, flush)
  expect(flush).not.toHaveBeenCalled()
  expect(committed.editor.state.view).toEqual({ x: 40, y: 4, zoom: 1 })
  committed.editor.dispose()
})
