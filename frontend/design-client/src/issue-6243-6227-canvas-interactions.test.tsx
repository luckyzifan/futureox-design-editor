// Mounted Canvas + Editor/WASM regression coverage for #6243 and #6227.
// Only the render-device boundary is replaced; no compositor/GPU claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, paint, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'
import { interfacePreference } from './interface-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>
beforeEach(() => {
  ;({ dom, frames } = installCanvasGestureDom())
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear(); shortcutPreference.set('figma-like'); interfacePreference.reset()
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); interfacePreference.reset(); dom.window.close()
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id)) {
  const doc = blank('Continuous interaction regressions')
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = roots
  await act(async () => {
    editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus(); return editor.state.doc
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}
function key(value: string, options: KeyboardEventInit = {}, type = 'keydown', target: EventTarget = host()) {
  const event = new KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event); return event
}
async function flushFrames() {
  await act(async () => {
    const batch = [...frames.values()]; frames.clear()
    for (const fn of batch) fn(performance.now())
  })
}
function trackCapture() {
  const canvas = host(), captured = new Set<number>(), released: number[] = []
  canvas.setPointerCapture = (id: number) => { captured.add(id) }
  canvas.hasPointerCapture = (id: number) => captured.has(id)
  canvas.releasePointerCapture = (id: number) => { captured.delete(id); released.push(id) }
  return { captured, released }
}

test('#6243 edge auto-scroll waits for the drag threshold and stops on release', async () => {
  const shape = node('rectangle', 940, 250, 100, 100)
  await render([shape])
  await act(async () => editor.select([shape.id]))
  await flushFrames()
  const before = editor.state.doc
  await act(async () => pointer('pointerdown', 980, 300, { buttons: 1 }))
  await act(async () => pointer('pointermove', 981, 300, { buttons: 1 }))
  await flushFrames()
  expect(editor.effectiveView()).toEqual({ x: 0, y: 0, zoom: 1 })
  expect(editor.state.doc).toBe(before)
  await act(async () => pointer('pointermove', 985, 300, { buttons: 1 }))
  await flushFrames()
  await flushFrames()
  const view = editor.effectiveView()
  expect(view.x).toBeLessThan(0)
  expect(view.x).toBeGreaterThan(-40)
  await act(async () => pointer('pointerup', 985, 300, { buttons: 0 }))
  await flushFrames()
  await flushFrames()
  expect(editor.interactionActive).toBe(false)
  const released = editor.effectiveView()
  await flushFrames()
  expect(editor.effectiveView()).toEqual(released)
})

test('#6227 pointercancel clears smart guides and stops pending edge auto-scroll', async () => {
  const moving = node('rectangle', 100, 100, 50, 50), peer = node('rectangle', 300, 100, 50, 50)
  await render([moving, peer])
  await act(async () => { editor.select([moving.id]); editor.set({ snap: true }) })
  await flushFrames()
  await act(async () => pointer('pointerdown', 125, 125, { buttons: 1 }))
  await act(async () => pointer('pointermove', 325, 125, { buttons: 1 }))
  await flushFrames()
  expect(mount.querySelector('[data-testid="canvas-alignment-guide"]')).toBeTruthy()
  await act(async () => pointer('pointercancel', 325, 125, { buttons: 0 }))
  expect(mount.querySelector('[data-testid="canvas-alignment-guide"]')).toBeNull()
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc.nodes[moving.id].transform.slice(4)).toEqual([100, 100])

  const edge = node('rectangle', 940, 250, 100, 100)
  await render([edge])
  await act(async () => editor.select([edge.id]))
  await flushFrames()
  await act(async () => pointer('pointerdown', 980, 300, { buttons: 1 }))
  await act(async () => pointer('pointermove', 985, 300, { buttons: 1 }))
  await flushFrames()
  expect(frames.size).toBeGreaterThan(0)
  await act(async () => pointer('pointercancel', 985, 300, { buttons: 0 }))
  expect(frames.size).toBe(0)
  expect(editor.interactionActive).toBe(false)
})

test('#6227 Escape cancels image crop drag, clears overlay, and releases pointer capture', async () => {
  const image = node('rectangle', 100, 100, 200, 150)
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', fit: 'cover' }]
  await render([image])
  const { captured, released } = trackCapture()
  await flushFrames()
  await act(async () => { editor.select([image.id]); editor.set({ tool: 'crop' }) })
  await act(async () => pointer('pointerdown', 150, 150, { buttons: 1 }))
  expect(captured.has(7)).toBe(true)
  await act(async () => pointer('pointermove', 220, 200, { buttons: 1 }))
  await flushFrames()
  expect(mount.querySelector('[data-testid="crop-overlay"]')).toBeTruthy()
  await act(async () => key('Escape'))
  expect(mount.querySelector('[data-testid="crop-overlay"]')).toBeNull()
  expect(released).toContain(7)
  expect(captured.has(7)).toBe(false)
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.tool).toBe('select')
})

test('#6227 Alt duplication failure clears guides, edge auto-scroll, capture, and cursor', async () => {
  const moving = node('rectangle', 100, 100, 50, 50), peer = node('rectangle', 300, 100, 50, 50)
  const before = await render([moving, peer])
  await act(async () => { editor.select([moving.id]); editor.set({ snap: true }) })
  const { captured, released } = trackCapture()
  await flushFrames()
  await act(async () => pointer('pointerdown', 125, 125, { buttons: 1 }))
  await act(async () => pointer('pointermove', 325, 125, { buttons: 1 }))
  await flushFrames()
  expect(mount.querySelector('[data-testid="canvas-alignment-guide"]')).toBeTruthy()
  vi.spyOn(editor, 'moveDuplication').mockImplementation(() => { throw new Error('duplication blocked') })
  await act(async () => pointer('pointermove', 980, 125, { altKey: true, buttons: 1 }))
  await flushFrames()
  expect(mount.querySelector('[data-testid="canvas-alignment-guide"]')).toBeNull()
  expect(released).toContain(7)
  expect(captured.has(7)).toBe(false)
  expect(host().style.cursor).toBe('')
  expect(editor.effectiveView()).toEqual({ x: 0, y: 0, zoom: 1 })
  await flushFrames()
  expect(editor.effectiveView()).toEqual({ x: 0, y: 0, zoom: 1 })
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})
