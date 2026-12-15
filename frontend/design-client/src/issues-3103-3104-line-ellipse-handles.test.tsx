// Mounted canvas regressions for #3103 and #3104. The render-device boundary
// is replaced with a synchronous presentation; this is DOM/event coverage,
// not a native GPU or pixel-quality claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, stroke, type DesignNode } from './model'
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

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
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
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear(); shortcutPreference.set('figma-like'); interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks()
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

async function render(nodes: DesignNode[]) {
  const doc = blank('Shape handles'); doc.schemaVersion = 40; doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = nodes.map(n => n.id)
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select' })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 8; i++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
}
async function flush() {
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
}
function horizontalLine(marker = false) {
  const line = node('line', 200, 220, 220, 1)
  line.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 220, y: 0 }],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    fillRule: 'nonzero',
  }
  if (marker) line.strokes = [{ ...stroke(), endMarker: 'arrow' }]
  return line
}

test.each([false, true])('#3103 (%s arrow) a selected 2-point line replaces the 8 box handles with two endpoint controls', async marker => {
  const line = horizontalLine(marker)
  await render([line])
  await act(async () => editor.select([line.id]))
  const transform = host().querySelectorAll('[data-testid^="resize-"], [data-testid^="rotate-corner-"]')
  expect(transform).toHaveLength(0)
  const start = mount.querySelector<SVGCircleElement>('[data-testid="shape-lineStart-handle"]')!
  const end = mount.querySelector<SVGCircleElement>('[data-testid="shape-lineEnd-handle"]')!
  expect(Number(start.getAttribute('cx'))).toBeCloseTo(200, 4)
  expect(Number(start.getAttribute('cy'))).toBeCloseTo(220, 4)
  expect(Number(end.getAttribute('cx'))).toBeCloseTo(420, 4)
  expect(Number(end.getAttribute('cy'))).toBeCloseTo(220, 4)
  expect(start.style.cursor).toBe('move')
  expect(end.style.cursor).toBe('move')
})

test('#3103 dragging the right endpoint down accepts the vertical component and never mirrors the node', async () => {
  const line = horizontalLine()
  await render([line])
  await act(async () => editor.select([line.id]))
  const target = mount.querySelector('[data-testid="shape-lineEnd-hit"]')!
  await act(async () => pointer('pointerdown', 420, 220, {}, target))
  await act(async () => pointer('pointermove', 360, 340, {}, target))
  await flush()
  expect(host().style.cursor).toBe('move')
  await act(async () => pointer('pointerup', 360, 340, {}, target))
  const moved = editor.state.doc.nodes[line.id]
  expect(moved.network!.vertices).toEqual([{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 160, y: 120 }])
  expect(moved.transform).toEqual([1, 0, 0, 1, 200, 220])
  expect(moved.width).toBe(160)
  expect(moved.height).toBe(120)
  const [a, b, c, d] = moved.transform
  expect(a * d - b * c).toBeGreaterThan(0)
  // The committed line is diagonal, not a dead horizontal box.
  expect(moved.height).toBeGreaterThan(1)
})

test('#3103 Sketch uses the same two endpoint controls instead of a line box', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const line = horizontalLine()
  await render([line])
  await act(async () => editor.select([line.id]))
  expect(host().querySelectorAll('[data-testid^="resize-"], [data-testid^="rotate-corner-"]')).toHaveLength(0)
  expect(mount.querySelector('[data-testid="shape-lineStart-handle"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="shape-lineEnd-handle"]')).not.toBeNull()
})

test('#3103 negative control: rectangles and multi-selections keep their box handles', async () => {
  const line = horizontalLine()
  const rectangle = node('rectangle', 100, 100, 120, 80)
  await render([line, rectangle])
  await act(async () => editor.select([rectangle.id]))
  expect(mount.querySelector('[data-testid="resize-0"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="resize-edge-1"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="shape-lineStart-handle"]')).toBeNull()
  await act(async () => editor.select([line.id, rectangle.id]))
  expect(mount.querySelector('[data-testid="resize-0"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="shape-lineEnd-handle"]')).toBeNull()
})

const TAU = Math.PI * 2

test('#3104 a closed ellipse arc handle sits inboard of the resize edge and survives a 12-step pointer approach', async () => {
  const ellipse = node('ellipse', 40, 50, 160, 100)
  await render([ellipse])
  await act(async () => editor.select([ellipse.id]))
  await act(async () => pointer('pointermove', 120, 100))
  await flush()
  const handle = () => mount.querySelector<SVGCircleElement>('[data-testid="shape-arcSweep-handle"]')
  expect(handle()).not.toBeNull()
  expect(Number(handle()!.getAttribute('cx'))).toBeCloseTo(180, 4)
  expect(Number(handle()!.getAttribute('cy'))).toBeCloseTo(100, 4)
  // The x = width resize edge is 20 units away at zoom 1; both 11px hit
  // targets no longer share a pixel.
  expect(200 - Number(handle()!.getAttribute('cx'))).toBeGreaterThan(11 + 4)
  for (let step = 1; step <= 12; step++) {
    const x = 120 + (180 - 120) * step / 12
    await act(async () => pointer('pointermove', x, 100))
    await flush()
    expect(handle(), `handle at step ${step}`).not.toBeNull()
  }
  await act(async () => pointer('pointerdown', 180, 100, {}, handle()!))
  await act(async () => pointer('pointermove', 120, 40, {}, handle()!))
  await flush()
  const arc = editor.state.doc.nodes[ellipse.id].arc!
  expect(Math.abs(arc.sweepAngle)).toBeGreaterThan(0.1)
  expect(Math.abs(arc.sweepAngle)).toBeLessThan(TAU - 1e-3)
  expect(editor.state.doc.nodes[ellipse.id].width).toBeCloseTo(160, 6)
  expect(editor.state.doc.nodes[ellipse.id].height).toBeCloseTo(100, 6)
  await act(async () => pointer('pointerup', 120, 40, {}, handle()!))
})

test('#3104 negative control: the right resize edge still resizes instead of opening the arc', async () => {
  const ellipse = node('ellipse', 40, 50, 160, 100)
  await render([ellipse])
  await act(async () => editor.select([ellipse.id]))
  const edge = mount.querySelector('[data-testid="resize-edge-1"]')!
  await act(async () => pointer('pointerdown', 200, 100, {}, edge))
  await act(async () => pointer('pointermove', 230, 100, {}, edge))
  await flush()
  await act(async () => pointer('pointerup', 230, 100, {}, edge))
  const resized = editor.state.doc.nodes[ellipse.id]
  expect(resized.width).toBeGreaterThan(160)
  expect(Math.abs(resized.arc?.sweepAngle ?? TAU)).toBeCloseTo(TAU, 6)
})
