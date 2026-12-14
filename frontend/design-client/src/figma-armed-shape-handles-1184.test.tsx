// Mounted Canvas regression for #1184: a polygon or star that was just drawn
// keeps its bounding-box, point-count, corner-radius and star-ratio handles
// while the Figma creation tool stays armed. jsdom chrome only; not a GPU pixel
// or native-app claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank } from './model'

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
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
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
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  editor = new Editor(blank('形状手柄'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select' })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks()
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
}

async function flush() {
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
}

async function renderCanvas() {
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 8; i++) await Promise.resolve() })
  host().focus()
}

async function draw(tool: 'polygon' | 'star' | 'text', from = { x: 100, y: 100 }, to = { x: 300, y: 250 }) {
  await act(async () => editor.set({ tool, selection: [] }))
  await act(async () => pointer('pointerdown', from.x, from.y))
  await act(async () => pointer('pointermove', to.x, to.y))
  await flush()
  await act(async () => pointer('pointerup', to.x, to.y))
  await flush()
}

for (const [kind, ratio] of [['polygon', false], ['star', true]] as const) {
  test(`issue #1184: a ${kind} drawn while the tool stays armed keeps its transform and parameter handles`, async () => {
    await renderCanvas()
    await draw(kind)
    const id = editor.state.selection[0]
    expect(editor.state.doc.nodes[id]?.kind).toBe(kind)
    expect(editor.state.tool).toBe(kind)
    expect(editor.state.selection).toEqual([id])

    // The bounding box and its four corner resize targets mount immediately.
    expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).not.toBeNull()
    for (let index = 0; index < 4; index++)
      expect(mount.querySelector(`[data-testid="resize-${index}"]`), `resize-${index}`).not.toBeNull()

    // Point count and vertex radius do not wait for a hover, which creation
    // tools never publish.
    expect(mount.querySelector(`[data-testid="shape-points-handle"][data-node-id="${id}"]`)).not.toBeNull()
    expect(mount.querySelector(`[data-testid="shape-cornerRadius-handle"][data-node-id="${id}"]`)).not.toBeNull()
    if (ratio) expect(mount.querySelector(`[data-testid="shape-innerRadius-handle"][data-node-id="${id}"]`)).not.toBeNull()
    else expect(mount.querySelector('[data-testid="shape-innerRadius-handle"]')).toBeNull()

    // The mounted point handle edits the just-drawn shape and remounts after
    // the parameter drag ends.
    const count = mount.querySelector<SVGCircleElement>(`[data-testid="shape-points-handle"][data-node-id="${id}"]`)!
    const before = editor.state.doc.nodes[id].points
    const cx = Number(count.getAttribute('cx')), cy = Number(count.getAttribute('cy'))
    await act(async () => pointer('pointerdown', cx, cy, {}, count))
    await act(async () => pointer('pointermove', cx, cy - 24, {}, count))
    await flush()
    expect(editor.state.doc.nodes[id].points).not.toBe(before)
    await act(async () => pointer('pointerup', cx, cy - 24, {}, count))
    await flush()
    expect(mount.querySelector(`[data-testid="shape-points-handle"][data-node-id="${id}"]`)).not.toBeNull()

    // The next empty-canvas drag still creates a new shape.
    await act(async () => pointer('pointerdown', 420, 100))
    await act(async () => pointer('pointermove', 520, 200))
    await act(async () => pointer('pointerup', 520, 200))
    await flush()
    const next = editor.state.selection[0]
    expect(next).not.toBe(id)
    expect(editor.state.doc.pages[0].children).toHaveLength(2)
    expect(editor.state.doc.nodes[next]?.kind).toBe(kind)
  })
}

test('issue #1184: a text drag does not mount the previous selection transform handles mid-gesture', async () => {
  await renderCanvas()
  await draw('polygon', { x: 100, y: 100 }, { x: 260, y: 220 })
  const polygonId = editor.state.selection[0]
  expect(mount.querySelector('[data-testid="resize-0"]')).not.toBeNull()

  await act(async () => editor.set({ tool: 'text' }))
  await act(async () => pointer('pointerdown', 400, 300))
  await act(async () => pointer('pointermove', 520, 380))
  await flush()
  // The polygon is still selected, but the text gesture owns the pointer; no
  // transform or point handles may be mounted for it.
  expect(editor.state.selection).toEqual([polygonId])
  expect(mount.querySelector('[data-testid="resize-0"]')).toBeNull()
  expect(mount.querySelector('[data-testid="shape-points-handle"]')).toBeNull()
  await act(async () => pointer('pointerup', 520, 380))
  await flush()
})
