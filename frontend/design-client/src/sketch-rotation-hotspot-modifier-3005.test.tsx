// Mounted Canvas regression suite for #3005:
// In Sketch layout the rotation hotspot is transparent to the platform
// modifier. A plain click selects the layer behind; Command (macOS Mod) drag
// skips rotation, selects that layer and moves it in the same gesture. Figma
// keeps its handle-owned rotation.
// Only the render-device boundary is mocked. These are jsdom gesture
// contracts, not a native Sketch comparison or a real-GPU run.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: any
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]
let frames: Map<number, FrameRequestCallback>
let frameId: number

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map()
  frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.set('sketch-like')
  editor = new Editor(blank('Rotation hotspot'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    for (let pass = 0; pass < 4 && frames.size > 0; pass++) {
      const pending = [...frames.entries()]
      frames.clear()
      for (const [, fn] of pending) fn(performance.now())
      for (let i = 0; i < 4; i++) await Promise.resolve()
    }
  })
}

async function at(type: string, p: { x: number; y: number }, target?: Element, options: MouseEventInit = {}) {
  await act(async () => { pointer(type, p.x, p.y, options, target) })
  if (type === 'pointermove') await flushFrames()
}

/** A wide rectangle A partly covered by B. The rotation hotspot outside B's
 * top-left corner (world 140,96) paints over A. */
async function mountOverlap(uiMode: 'sketch' | 'figma') {
  const under = node('rectangle', 60, 60, 300, 300)
  under.name = 'Under A'
  const over = node('rectangle', 160, 116, 100, 80)
  over.name = 'Over B'
  const doc = blank('Hotspot overlap')
  doc.nodes = { [under.id]: under, [over.id]: over }
  doc.pages[0].children = [under.id, over.id]
  interfacePreference.set({ uiMode })
  shortcutPreference.set(uiMode === 'sketch' ? 'sketch-like' : 'figma-like')
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  await act(async () => editor.select([over.id]))
  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-0"]')
  expect(handle).not.toBeNull()
  const anchor = {
    x: Number(handle!.getAttribute('data-anchor-x')),
    y: Number(handle!.getAttribute('data-anchor-y')),
  }
  return { under, over, handle: handle!, anchor, before: editor.state.doc }
}

function expectNoRotation(n: DesignNode, before: DesignNode) {
  expect(n.transform).toEqual(before.transform)
}

test('#3005 Sketch: a plain click in the rotation hotspot selects the layer behind without history', async () => {
  const { under, over, handle, anchor, before } = await mountOverlap('sketch')

  await at('pointerdown', anchor, handle)
  await at('pointerup', anchor)

  expect(editor.state.selection).toEqual([under.id])
  expect(editor.state.doc).toBe(before)
  expectNoRotation(editor.state.doc.nodes[over.id], before.nodes[over.id])
  expect(editor.canUndo).toBe(false)
  expect(editor.interactionActive).toBe(false)
})

test('#3005 Sketch: Mod-drag in the rotation hotspot selects and moves the layer behind in one gesture', async () => {
  const { under, over, handle, anchor, before } = await mountOverlap('sketch')

  const end = { x: anchor.x + 40, y: anchor.y + 30 }
  await at('pointerdown', anchor, handle, { metaKey: true })
  await at('pointermove', end, host(), { metaKey: true })
  await at('pointerup', end, host(), { metaKey: true })

  expect(editor.state.selection).toEqual([under.id])
  expectNoRotation(editor.state.doc.nodes[over.id], before.nodes[over.id])
  expect(editor.state.doc.nodes[under.id].transform.slice(4)).toEqual([100, 90])
  expect(editor.canUndo).toBe(true)
  expect(editor.interactionActive).toBe(false)

  // Exactly one history entry covers the move; undo also restores B's selection.
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.selection).toEqual([over.id])
  expect(editor.canUndo).toBe(false)
})

test('#3005 Figma: the rotation hotspot keeps its original click and Mod-drag behavior', async () => {
  const { under, over, handle, anchor, before } = await mountOverlap('figma')

  // A plain click leaves the selected layer and history untouched.
  await at('pointerdown', anchor, handle)
  await at('pointerup', anchor)
  expect(editor.state.selection).toEqual([over.id])
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)

  // Mod-drag still rotates the selected layer, never moving the layer behind.
  const end = { x: anchor.x + 40, y: anchor.y + 30 }
  await at('pointerdown', anchor, handle, { metaKey: true })
  await at('pointermove', end, host(), { metaKey: true })
  await at('pointerup', end, host(), { metaKey: true })

  expect(editor.state.selection).toEqual([over.id])
  expect(editor.state.doc.nodes[over.id].transform).not.toEqual(before.nodes[over.id].transform)
  expect(editor.state.doc.nodes[under.id]).toEqual(before.nodes[under.id])
})
