// #3053 behaviour contracts for the Sketch Canvas settings. Real Editor + WASM
// in jsdom; a synthetic paint frame clock stands in for display frames.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, uid } from './model'
import { dispatchEditorCommand } from './editor-commands'
import { cameraAtAnimationProgress, CAMERA_ANIMATION_DURATION_MS, CAMERA_ANIMATION_FRAMES } from './canvas-camera-animation'
import { wheelCamera, worldToScreen } from './canvas-camera'
import { WheelCameraGesture } from './wheel-camera-gesture'
import { CanvasGuides } from './CanvasGuides'
import { DEFAULT_INTERFACE_PREFERENCES, interfacePreference } from './interface-preference'

let editor: Editor, root: Root, host: HTMLDivElement, dom: any, shape: string
const size = { width: 800, height: 600 }
const view = { x: 0, y: 0, zoom: 1 }

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Element', 'Event', 'KeyboardEvent', 'StorageEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as any).coreDesktop = {}
  vi.spyOn(console, 'log').mockImplementation(() => {})
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  document.body.append(canvas)
  localStorage.clear()
  interfacePreference.reset()
  const doc = blank('Canvas 3053')
  const rectangle = node('rectangle', 100, 100, 40, 50)
  doc.nodes[rectangle.id] = rectangle
  doc.pages[0].children.push(rectangle.id)
  editor = new Editor(doc)
  shape = rectangle.id
  editor.set({ view: { ...view }, selection: [shape] })
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  dom.window.close()
  vi.unstubAllGlobals()
})

/** Deterministic display frames: the editor coalesces writes through rAF too.
 * All callbacks scheduled for one display frame receive the same timestamp. */
function installFrameClock(frameMs = 1000 / 60) {
  const queue: { id: number; run: FrameRequestCallback }[] = []
  const cancelled = new Set<number>()
  let id = 0, now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { queue.push({ id: ++id, run }); return id })
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => { cancelled.add(frame) })
  const frame = () => {
    const jobs = queue.splice(0)
    now += frameMs
    for (const next of jobs) if (!cancelled.has(next.id)) next.run(now)
    return jobs.length > 0
  }
  return {
    frameMs,
    now: () => now,
    frame,
    pending: () => queue.filter(item => !cancelled.has(item.id)).length,
    pump(limit = CAMERA_ANIMATION_FRAMES * 6) {
      let frames = 0
      while (queue.length && frames++ < limit) frame()
      return frames
    },
  }
}

test('#3053-4 Animate Zoom eases between cameras and still lands on the exact command target', async () => {
  const clock = installFrameClock()
  interfacePreference.set({ uiMode: 'sketch', sketchAnimateZoom: true })
  await dispatchEditorCommand(editor, 'zoom-in')
  // The transition starts on the next display frame; nothing jumps immediately.
  expect(editor.state.view).toEqual(view)
  expect(clock.pending()).toBeGreaterThan(0)
  clock.pump(1)
  expect(editor.effectiveView().zoom).toBeGreaterThan(1)
  expect(editor.effectiveView().zoom).toBeLessThan(2)
  clock.pump()
  expect(editor.state.view.zoom).toBe(2)
})

test.each([30, 60, 120, 144])('#3053-4c camera transition keeps its wall-clock duration at %i Hz', async hz => {
  const clock = installFrameClock(1000 / hz)
  interfacePreference.set({ uiMode: 'sketch', sketchAnimateZoom: true })
  await dispatchEditorCommand(editor, 'zoom-in')
  let frames = 0
  while (editor.state.view.zoom !== 2 && frames < 120) { clock.frame(); frames++ }
  expect(editor.state.view.zoom).toBe(2)
  expect(clock.now()).toBeGreaterThanOrEqual(CAMERA_ANIMATION_DURATION_MS - 1e-6)
  expect(clock.now()).toBeLessThan(CAMERA_ANIMATION_DURATION_MS + clock.frameMs + 1e-6)
  expect(frames).toBe(Math.ceil(CAMERA_ANIMATION_DURATION_MS / clock.frameMs - 1e-9))
  if (hz >= 120) expect(frames).toBeGreaterThan(CAMERA_ANIMATION_FRAMES)
  else if (hz === 60) expect(frames).toBe(CAMERA_ANIMATION_FRAMES)
  else expect(frames).toBeLessThan(CAMERA_ANIMATION_FRAMES)
})

test('#3053-4b reduced motion skips the transition and never animates zooms in Figma', async () => {
  const clock = installFrameClock()
  interfacePreference.set({ uiMode: 'sketch', sketchAnimateZoom: true, reducedMotion: true })
  await dispatchEditorCommand(editor, 'zoom-in')
  expect(editor.state.view.zoom).toBe(2)
  expect(clock.pending()).toBe(0)

  editor.set({ view: { ...view } })
  interfacePreference.set({ uiMode: 'figma', reducedMotion: false })
  await dispatchEditorCommand(editor, 'zoom-in')
  expect(editor.state.view.zoom).toBeGreaterThan(1) // Figma keeps its discrete stop
})

test('#3053-5 Zoom In On Selection anchors the step on the selection instead of the canvas center', async () => {
  const center = { x: 120, y: 125 }
  interfacePreference.set({ uiMode: 'sketch', sketchZoomSelection: true })
  await dispatchEditorCommand(editor, 'zoom-in')
  const anchored = worldToScreen(editor.state.view, center)
  expect(anchored.x).toBeCloseTo(worldToScreen(view, center).x, 6)
  expect(anchored.y).toBeCloseTo(worldToScreen(view, center).y, 6)
  expect(editor.state.view.zoom).toBe(2)

  editor.set({ view: { ...view } })
  interfacePreference.set({ sketchZoomSelection: false })
  await dispatchEditorCommand(editor, 'zoom-in')
  const centred = worldToScreen(editor.state.view, center)
  expect(centred).not.toEqual(anchored)
})

test('#3053-6 Zoom Back returns to the camera recorded before the last Zoom In', async () => {
  interfacePreference.set({ uiMode: 'sketch', sketchZoomBack: true, sketchZoomSelection: true })
  const first = editor.state.view
  await dispatchEditorCommand(editor, 'zoom-in')
  const second = editor.state.view
  await dispatchEditorCommand(editor, 'zoom-out')
  expect(editor.state.view).toEqual(first)

  await dispatchEditorCommand(editor, 'zoom-in')
  await dispatchEditorCommand(editor, 'zoom-in')
  await dispatchEditorCommand(editor, 'zoom-out')
  expect(editor.state.view).toEqual(second)
  await dispatchEditorCommand(editor, 'zoom-out')
  expect(editor.state.view).toEqual(first)

  // Without the preference, zooming out follows the ordinary center anchor.
  editor.set({ view: { ...view } })
  interfacePreference.set({ sketchZoomBack: false })
  await dispatchEditorCommand(editor, 'zoom-in')
  await dispatchEditorCommand(editor, 'zoom-out')
  expect(editor.state.view.zoom).toBe(1)
  expect(editor.state.view).not.toEqual(first)
})

test('#3053-7 Invert scroll direction flips wheel zoom but leaves pinch and pan untouched', () => {
  const up = { deltaX: 0, deltaY: -120, deltaMode: 0, ctrlKey: true }
  const gesture = new WheelCameraGesture()
  expect(gesture.update(view, up, size, { x: 300, y: 200 }, false, false, false).zoom).toBeGreaterThan(1)
  expect(gesture.update(view, up, size, { x: 300, y: 200 }, false, false, true).zoom).toBeLessThan(1)

  const pinch = { ...up, ctrlKey: true }
  expect(wheelCamera(view, pinch, size, { x: 300, y: 200 }, false, true, true).zoom)
    .toBeCloseTo(wheelCamera(view, pinch, size, { x: 300, y: 200 }, false, true, false).zoom, 9)
  expect(wheelCamera(view, { deltaX: 0, deltaY: 40, deltaMode: 0 }, size, { x: 300, y: 200 }, false, false, true))
    .toEqual({ x: 0, y: -40, zoom: 1 })
})

test('#3053-8 Guide colors apply to ruler guides in Sketch and stay bounded and defaulted elsewhere', async () => {
  editor.set({ rulers: true })
  editor.change('fixture', doc => { doc.pages[0].guides = [{ id: uid(), axis: 'y', position: 40 }] })
  interfacePreference.set({ uiMode: 'sketch', sketchGuideColor: '#3366cc' })
  const render = () => act(async () => root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={() => false} />))
  const stroke = () => host.querySelector('[data-testid="ruler-guide"] line')!.getAttribute('stroke')
  await render()
  expect(stroke()).toBe('#3366cc')

  await act(async () => interfacePreference.set({ uiMode: 'figma' }))
  expect(stroke()).toBe('#f24822')

  interfacePreference.set({ sketchGuideColor: 'not-a-color' })
  expect(interfacePreference.getSnapshot().sketchGuideColor).toBe(DEFAULT_INTERFACE_PREFERENCES.sketchGuideColor)
  interfacePreference.set({ sketchGuideColor: '#ABCDEF' })
  expect(interfacePreference.getSnapshot().sketchGuideColor).toBe('#abcdef')
})

test('#3053-9 camera interpolation is linear-anchor straight-line zoom with exact endpoints', () => {
  const from = { x: 10, y: -20, zoom: 1 }
  const to = { x: 30, y: 20, zoom: 8 }
  expect(cameraAtAnimationProgress(from, to, 0)).toEqual(from)
  expect(cameraAtAnimationProgress(from, to, 1)).toEqual(to)
  const middle = cameraAtAnimationProgress(from, to, 0.5)
  // Cubic ease-out reaches 0.875 at the midpoint; pan and zoom advance linearly
  // in the same eased parameter so every world point moves on a straight line.
  expect(middle.zoom).toBeCloseTo(1 + (8 - 1) * 0.875, 9)
  expect(middle.x).toBeCloseTo(10 + 20 * 0.875, 9)
  expect(middle.y).toBeCloseTo(-20 + 40 * 0.875, 9)
  const point = { x: 7, y: 3 }
  const screen = (view: typeof from) => ({ x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y })
  const a = screen(from), b = screen(to), c = screen(middle)
  expect(c.x).toBeCloseTo(a.x + (b.x - a.x) * 0.875, 9)
  expect(c.y).toBeCloseTo(a.y + (b.y - a.y) * 0.875, 9)
})

test('#3053-10 reopening the same document id cancels the previous session animation', async () => {
  const clock = installFrameClock()
  interfacePreference.set({ uiMode: 'sketch', sketchAnimateZoom: true })
  await dispatchEditorCommand(editor, 'zoom-in')
  const previousSession = editor.sessionGeneration
  expect(clock.pending()).toBeGreaterThan(0)
  // Same document id, page, selection and camera, but a fresh editor session.
  expect(editor.load(structuredClone(editor.state.doc), true)).toBe(true)
  expect(editor.sessionGeneration).toBeGreaterThan(previousSession)
  expect(editor.state.view).toEqual(view)
  expect(clock.pending()).toBe(0)
  clock.pump()
  expect(editor.state.view).toEqual(view)
  expect(editor.effectiveView()).toEqual(view)
})

test('#3053-11 switching pages cancels a queued animation even after switching back', async () => {
  const clock = installFrameClock()
  const second = blank('Second page').pages[0]
  expect(editor.load({ ...editor.state.doc, pages: [...editor.state.doc.pages, second] }, true)).toBe(true)
  interfacePreference.set({ uiMode: 'sketch', sketchAnimateZoom: true })
  const first = editor.state.page
  await dispatchEditorCommand(editor, 'zoom-in')
  expect(clock.pending()).toBeGreaterThan(0)
  editor.set({ page: second.id })
  editor.set({ page: first })
  expect(editor.state.view).toEqual(view)
  expect(clock.pending()).toBe(0)
  clock.pump()
  expect(editor.state.view).toEqual(view)
  expect(editor.effectiveView()).toEqual(view)
})
