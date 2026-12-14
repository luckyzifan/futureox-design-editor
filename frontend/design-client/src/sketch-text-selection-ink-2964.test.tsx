// Mounted Canvas chrome. jsdom only: the surface boundary is replaced and no
// Electron, GPU or pixel-quality claim is made here.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { apply, boxPoints, scene } from './geometry'
import { kernelTextInkBounds } from './kernel/picking'
import { blank, defaultTextStyle, node } from './model'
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

let dom: JSDOM, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { void fn; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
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
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
  localStorage.clear()
  interfacePreference.set({ uiMode: 'sketch' })
  editor = new Editor(blank())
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
const pointsOf = (element: Element) => element.getAttribute('points')!.trim().split(/\s+/)
  .map(pair => pair.split(',').map(Number)).map(([x, y]) => ({ x, y }))

test('Sketch text selection chrome encloses glyph ink and keeps the authored size chip', async () => {
  const text = node('text', 0, 0, 223.86, 37.8)
  text.text = '测试文字 Linux UI'
  text.fontSize = 32
  text.textStyle = { ...defaultTextStyle(), wrap: false, align: 'center' }
  const doc = blank('Text selection ink'); doc.nodes[text.id] = text; doc.pages[0].children = [text.id]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, tool: 'select', snap: false, snapPixels: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
  await act(async () => editor.select([text.id]))

  const opened = editor.state.doc.nodes[text.id]
  expect(opened.width).toBe(223.86)
  expect(opened.height).toBe(37.8)
  const ink = kernelTextInkBounds(opened)
  if (!ink || !('bounds' in ink)) throw new Error('text ink unavailable')
  const entry = scene(editor.state.doc, editor.state.page).find(item => item.id === text.id)!
  const inkCorners = boxPoints(ink.bounds).map(point => apply(entry.matrix, point))

  const outline = mount.querySelector('[data-testid="canvas-selection-outline"]')!
  const corners = pointsOf(outline)
  expect(corners).toHaveLength(4)
  const minX = Math.min(...corners.map(point => point.x)), maxX = Math.max(...corners.map(point => point.x))
  const minY = Math.min(...corners.map(point => point.y)), maxY = Math.max(...corners.map(point => point.y))
  // The ink overflows the authored 223.86-wide box on both sides; the drawn
  // outline must still contain every corner.
  expect(inkCorners.some(point => point.x < 0 || point.x > 223.86)).toBe(true)
  expect(maxX - minX).toBeGreaterThan(223.86)
  expect(inkCorners.every(point => point.x >= minX - 1e-9 && point.x <= maxX + 1e-9 &&
    point.y >= minY - 1e-9 && point.y <= maxY + 1e-9)).toBe(true)

  const chip = mount.querySelector('[data-testid="canvas-selection-size"]')!
  expect(chip.textContent).toBe('223.86 × 37.8')
})
