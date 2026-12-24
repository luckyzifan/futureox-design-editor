// Mounted Canvas on jsdom with the real Editor/kernel. The render-device
// boundary alone is replaced, so these tests cover the pointer/gesture layer
// that decides who owns a stroke, not GPU presentation.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank } from './model'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})
let dom: any, root: Root, mount: HTMLDivElement, editor: Editor
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map(); frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear(); shortcutPreference.set('sketch-like')
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks()
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(tool: 'pencil' | 'select' = 'pencil') {
  editor.load(blank('Pointer gestures'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  host().focus()
}
type Contact = { pointerType?: 'touch' | 'pen' | 'mouse'; pointerId?: number; isPrimary?: boolean; buttons?: number; button?: number; timeStamp?: number; target?: Element }
function pointer(type: string, x: number, y: number, options: Contact = {}) {
  const { pointerType = 'touch', pointerId = 11, isPrimary = true, buttons = type === 'pointerup' || type === 'pointercancel' ? 0 : 1, button = 0, timeStamp, target = host() } = options
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button, buttons })
  Object.defineProperties(event, {
    pointerId: { value: pointerId }, isPrimary: { value: isPrimary }, pointerType: { value: pointerType },
  })
  if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp })
  target.dispatchEvent(event); return event
}
async function flushFrames(at = 0) {
  await act(async () => { for (let pass = 0; pass < 2; pass++) for (const [id, fn] of [...frames]) { frames.delete(id); fn(at) } })
}
const strokes = () => editor.state.doc.pages[0].children.length
const origin = (id: string) => editor.state.doc.nodes[id].transform.slice(4)

test('a finger still draws when no pen is active', async () => {
  await render()
  await act(async () => pointer('pointerdown', 200, 200))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointermove', 240, 220))
  await act(async () => pointer('pointerup', 240, 220))
  expect(strokes()).toBe(1)
  // The moved finger produced a path whose box starts at the press point.
  const stroke = editor.state.doc.nodes[editor.state.doc.pages[0].children[0]]
  expect(stroke.network?.vertices.length).toBeGreaterThan(1)
  const [x, y] = origin(stroke.id)
  expect(Math.abs(x - 200)).toBeLessThan(4)
  expect(Math.abs(y - 200)).toBeLessThan(4)
})

test('a pen contact retires an in-progress palm stroke even when it is not primary', async () => {
  await render()
  const cancel = vi.spyOn(editor, 'cancel')
  await act(async () => pointer('pointerdown', 200, 200, { pointerId: 11 }))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointermove', 260, 230, { pointerId: 11 }))
  // Windows reports the finger as the primary pointer while it is down. The
  // stylus must still take over instead of being blocked by its stroke.
  await act(async () => pointer('pointerdown', 600, 400, { pointerType: 'pen', pointerId: 21, isPrimary: false }))
  expect(cancel).toHaveBeenCalled()
  expect(editor.interactionActive).toBe(true)
  await flushFrames()
  await act(async () => pointer('pointermove', 620, 410, { pointerType: 'pen', pointerId: 21, isPrimary: false }))
  await act(async () => pointer('pointerup', 620, 410, { pointerType: 'pen', pointerId: 21, isPrimary: false }))
  // The palm stroke never reached the document; only the stylus stroke did.
  expect(strokes()).toBe(1)
  const [x, y] = origin(editor.state.doc.pages[0].children[0])
  expect(Math.abs(x - 600)).toBeLessThan(4)
  expect(Math.abs(y - 400)).toBeLessThan(4)
  await act(async () => pointer('pointerup', 260, 230))
  expect(strokes()).toBe(1)
})

test('a resting palm inside the pen window neither draws nor moves the camera', async () => {
  await render()
  await act(async () => pointer('pointerdown', 100, 100, { pointerType: 'pen', pointerId: 21 }))
  await act(async () => pointer('pointerup', 100, 100, { pointerType: 'pen', pointerId: 21 }))
  await flushFrames()
  // Figma pencil click is a no-op, but the stylus contact still opens the palm window.
  expect(strokes()).toBe(0)
  const before = editor.state.doc, view = { ...editor.state.view }
  await act(async () => pointer('pointerdown', 500, 500, { pointerId: 31 }))
  expect(editor.interactionActive).toBe(false)
  await act(async () => pointer('pointermove', 560, 540, { pointerId: 31 }))
  await flushFrames()
  await act(async () => pointer('pointerup', 560, 540, { pointerId: 31 }))
  expect(editor.state.doc).toBe(before)
  expect(editor.state.view).toEqual(view)
})

test('a mouse still draws while the pen window is open', async () => {
  await render()
  await act(async () => pointer('pointerdown', 120, 120, { pointerType: 'pen', pointerId: 21 }))
  await act(async () => pointer('pointermove', 140, 130, { pointerType: 'pen', pointerId: 21 }))
  await act(async () => pointer('pointerup', 150, 135, { pointerType: 'pen', pointerId: 21 }))
  await flushFrames()
  await act(async () => pointer('pointerdown', 700, 500, { pointerType: 'mouse', pointerId: 1 }))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointermove', 720, 510, { pointerType: 'mouse', pointerId: 1 }))
  await act(async () => pointer('pointerup', 740, 520, { pointerType: 'mouse', pointerId: 1 }))
  expect(strokes()).toBe(2)
})

test('a second finger cancels the stroke and pinches the camera around the midpoint', async () => {
  vi.mocked(dom.window.HTMLElement.prototype.getBoundingClientRect).mockReturnValue(
    dom.window.DOMRect.fromRect({ x: 120, y: 70, width: 1000, height: 800 }),
  )
  await render()
  await act(async () => pointer('pointerdown', 400, 400, { pointerId: 11 }))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointerdown', 500, 400, { pointerId: 12, isPrimary: false }))
  // The half-drawn finger stroke is retired when the gesture starts.
  expect(editor.interactionActive).toBe(false)
  // The first contact can move from an implicitly captured descendant to the
  // canvas host. Losing the old capture leaves it in the gesture pair.
  const child = host().querySelector('[data-testid="surface-boundary"]')!
  const held = vi.spyOn(host(), 'hasPointerCapture').mockImplementation(id => id === 11)
  await act(async () => pointer('lostpointercapture', 400, 400, { pointerId: 11, target: child }))
  held.mockRestore()
  const version = editor.state.version
  await act(async () => {
    pointer('pointermove', 350, 400, { pointerId: 11 })
    pointer('pointermove', 550, 400, { pointerId: 12, isPrimary: false })
  })
  await flushFrames()
  // Separation 100 -> 200 doubles the zoom around the canvas-local midpoint.
  expect(editor.state.view.zoom).toBeCloseTo(2, 9)
  expect(editor.state.view.x + 330 * editor.state.view.zoom).toBeCloseTo(330, 9)
  expect(editor.state.view.y + 330 * editor.state.view.zoom).toBeCloseTo(330, 9)
  expect(editor.state.version).toBe(version)
  // Releasing one finger ends the gesture without drawing or moving the view.
  const pinched = { ...editor.state.view }
  await act(async () => pointer('pointerup', 550, 400, { pointerId: 12, isPrimary: false }))
  await act(async () => pointer('pointermove', 800, 600, { pointerId: 11 }))
  await flushFrames()
  expect(editor.state.view).toEqual(pinched)
  await act(async () => pointer('pointerup', 800, 600, { pointerId: 11 }))
  expect(strokes()).toBe(0)
  expect(editor.interactionActive).toBe(false)
})

test('two palm contacts cannot move the camera while a pen stroke owns the canvas', async () => {
  await render()
  const view = { ...editor.state.view }
  await act(async () => {
    pointer('pointerdown', 200, 200, { pointerType: 'pen', pointerId: 21 })
    pointer('pointerdown', 400, 400, { pointerId: 11 })
    pointer('pointerdown', 500, 400, { pointerId: 12, isPrimary: false })
    pointer('pointermove', 320, 400, { pointerId: 11 })
    pointer('pointermove', 580, 400, { pointerId: 12, isPrimary: false })
  })
  await flushFrames()
  expect(editor.state.view).toEqual(view)
  expect(editor.interactionActive).toBe(true)
  await act(async () => {
    pointer('pointermove', 240, 210, { pointerType: 'pen', pointerId: 21 })
    pointer('pointerup', 240, 210, { pointerType: 'pen', pointerId: 21 })
  })
  expect(strokes()).toBe(1)
})

test('a two finger pan moves the camera without zooming or drawing', async () => {
  await render('select')
  await act(async () => pointer('pointerdown', 300, 300, { pointerId: 11 }))
  await act(async () => pointer('pointerdown', 500, 400, { pointerId: 12, isPrimary: false }))
  await act(async () => {
    pointer('pointermove', 340, 350, { pointerId: 11 })
    pointer('pointermove', 540, 450, { pointerId: 12, isPrimary: false })
  })
  await flushFrames()
  expect(editor.state.view.zoom).toBeCloseTo(1, 12)
  expect(editor.state.view.x).toBeCloseTo(40, 9)
  expect(editor.state.view.y).toBeCloseTo(50, 9)
  expect(strokes()).toBe(0)
  await act(async () => pointer('pointerup', 540, 450, { pointerId: 12, isPrimary: false }))
  await act(async () => pointer('pointerup', 340, 350, { pointerId: 11 }))
  expect(editor.interactionActive).toBe(false)
})

test('a rejected palm contact released outside the canvas cannot hijack a later finger', async () => {
  await render()
  const view = { ...editor.state.view }
  await act(async () => {
    pointer('pointerdown', 200, 200, { pointerType: 'pen', pointerId: 21, timeStamp: 1_000 })
    pointer('pointerup', 200, 200, { pointerType: 'pen', pointerId: 21, timeStamp: 1_010 })
  })
  await flushFrames()
  // The resting palm is rejected during the pen window without being captured.
  await act(async () => pointer('pointerdown', 50, 50, { pointerId: 31, timeStamp: 1_100 }))
  expect(editor.interactionActive).toBe(false)
  // It slides off the canvas and lifts over another element, so the canvas
  // host never sees this release.
  await act(async () => pointer('pointerup', 50, 50, { pointerId: 31, timeStamp: 1_200, target: document.body }))
  await flushFrames()
  // Long after the pen window, one finger still draws instead of pairing with a ghost contact.
  await act(async () => pointer('pointerdown', 300, 300, { pointerId: 41, timeStamp: 5_000 }))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointermove', 400, 300, { pointerId: 41, timeStamp: 5_010 }))
  await act(async () => pointer('pointerup', 400, 300, { pointerId: 41, timeStamp: 5_020 }))
  expect(strokes()).toBe(1)
  expect(editor.state.view).toEqual(view)
})

test('a finger rejected by an existing stroke cannot pair with a later finger', async () => {
  await render()
  const view = { ...editor.state.view }
  await act(async () => pointer('pointerdown', 200, 200, { pointerType: 'mouse', pointerId: 1 }))
  await act(async () => pointer('pointermove', 220, 210, { pointerType: 'mouse', pointerId: 1 }))
  await act(async () => pointer('pointerdown', 50, 50, { pointerId: 31, isPrimary: false }))
  await act(async () => pointer('pointerup', 50, 50, { pointerId: 31, isPrimary: false, target: document.body }))
  await act(async () => pointer('pointerup', 240, 220, { pointerType: 'mouse', pointerId: 1 }))
  await flushFrames()
  expect(strokes()).toBe(1)
  await act(async () => pointer('pointerdown', 300, 300, { pointerId: 41 }))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointermove', 400, 300, { pointerId: 41 }))
  await act(async () => pointer('pointerup', 400, 300, { pointerId: 41 }))
  expect(strokes()).toBe(2)
  expect(editor.state.view).toEqual(view)
})

test('promoting a third finger into the pinch pair captures it', async () => {
  await render('select')
  const captured: number[] = [], held = new Set<number>()
  vi.spyOn(host(), 'setPointerCapture').mockImplementation((id: number) => { held.add(id); captured.push(id) })
  vi.spyOn(host(), 'hasPointerCapture').mockImplementation((id: number) => held.has(id))
  await act(async () => {
    pointer('pointerdown', 300, 300, { pointerId: 11 })
    pointer('pointerdown', 500, 300, { pointerId: 12, isPrimary: false })
    pointer('pointerdown', 700, 300, { pointerId: 13, isPrimary: false })
  })
  expect(held.has(13)).toBe(false)
  captured.length = 0
  await act(async () => pointer('pointerup', 500, 300, { pointerId: 12, isPrimary: false }))
  expect(captured).toContain(13)
  expect(held.has(13)).toBe(true)
})

test.each([2, 5])('a pen press with button %i released outside cannot lock out touch', async button => {
  await render()
  const view = { ...editor.state.view }
  await act(async () => pointer('pointerdown', 200, 200, { pointerType: 'pen', pointerId: 21, button, timeStamp: 1_000 }))
  await act(async () => pointer('pointerup', 200, 200, { pointerType: 'pen', pointerId: 21, button, timeStamp: 1_010, target: document.body }))
  await flushFrames()
  await act(async () => pointer('pointerdown', 300, 300, { pointerId: 41, timeStamp: 5_000 }))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointermove', 400, 300, { pointerId: 41, timeStamp: 5_010 }))
  await act(async () => pointer('pointerup', 400, 300, { pointerId: 41, timeStamp: 5_020 }))
  expect(strokes()).toBe(1)
  expect(editor.state.view).toEqual(view)
})

test('a pen press blocked by a busy editor cannot lock out touch', async () => {
  await render()
  const view = { ...editor.state.view }
  await act(async () => editor.set({ busy: true }))
  await act(async () => pointer('pointerdown', 200, 200, { pointerType: 'pen', pointerId: 21, timeStamp: 1_000 }))
  await act(async () => pointer('pointerup', 200, 200, { pointerType: 'pen', pointerId: 21, timeStamp: 1_010, target: document.body }))
  await act(async () => editor.set({ busy: false }))
  await flushFrames()
  await act(async () => pointer('pointerdown', 300, 300, { pointerId: 41, timeStamp: 5_000 }))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointermove', 400, 300, { pointerId: 41, timeStamp: 5_010 }))
  await act(async () => pointer('pointerup', 400, 300, { pointerId: 41, timeStamp: 5_020 }))
  expect(strokes()).toBe(1)
  expect(editor.state.view).toEqual(view)
})

test('a finger press blocked by a busy editor cannot pair with a later finger', async () => {
  await render()
  const view = { ...editor.state.view }
  await act(async () => editor.set({ busy: true }))
  await act(async () => pointer('pointerdown', 100, 100, { pointerId: 31, timeStamp: 1_000 }))
  expect(editor.interactionActive).toBe(false)
  await act(async () => pointer('pointerup', 100, 100, { pointerId: 31, timeStamp: 1_010, target: document.body }))
  await act(async () => editor.set({ busy: false }))
  await flushFrames()
  await act(async () => pointer('pointerdown', 300, 300, { pointerId: 41, timeStamp: 5_000 }))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointermove', 400, 300, { pointerId: 41, timeStamp: 5_010 }))
  await act(async () => pointer('pointerup', 400, 300, { pointerId: 41, timeStamp: 5_020 }))
  expect(strokes()).toBe(1)
  expect(editor.state.view).toEqual(view)
})
