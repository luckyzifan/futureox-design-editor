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
import { overlayVertices } from './kernel/gpu/canvas-overlay'
import { kernelTextInkBounds } from './kernel/picking'
import { blank, defaultTextStyle, node } from './model'
import { interfacePreference } from './interface-preference'

const surfaceCapture = vi.hoisted(() => ({
  overlay: undefined as import('./kernel/Surface').SurfaceProps['overlay'],
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    surfaceCapture.overlay = props.overlay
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
  surfaceCapture.overlay = undefined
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

/** Extract Sketch GPU handle disc centers from `overlayVertices` output.
 * Layout for a single selection box with no guides/members:
 * 4 outline edges × 6 verts = 24 verts, then 8 handles × (48 outer + 48 inner verts). */
function gpuSketchHandleCenters(vertices: Float32Array) {
  const STRIDE = 8, OUTLINE_VERTS = 24, HANDLE_VERTS = 96
  expect(vertices.length).toBe((OUTLINE_VERTS + 8 * HANDLE_VERTS) * STRIDE)
  return Array.from({ length: 8 }, (_, index) => {
    const base = (OUTLINE_VERTS + index * HANDLE_VERTS) * STRIDE
    return { x: vertices[base], y: vertices[base + 1] }
  })
}

/** Extract Figma GPU corner handle square centers from `overlayVertices` output.
 * Layout: 4 outline edges × 6 verts = 24 verts, then 4 handles × (6 outer + 6 inner verts). */
function gpuFigmaHandleCenters(vertices: Float32Array) {
  const STRIDE = 8, OUTLINE_VERTS = 24, HANDLE_VERTS = 12
  expect(vertices.length).toBe((OUTLINE_VERTS + 4 * HANDLE_VERTS) * STRIDE)
  return Array.from({ length: 4 }, (_, index) => {
    const base = (OUTLINE_VERTS + index * HANDLE_VERTS) * STRIDE
    // Quad indices emitted as [0, 1, 2, 0, 2, 3]; midpoint of vertices 0 and 2 is exact center.
    return {
      x: (vertices[base] + vertices[base + 2 * STRIDE]) / 2,
      y: (vertices[base + 1] + vertices[base + 2 * STRIDE + 1]) / 2,
    }
  })
}

function pointerEvent(type: string, clientX: number, clientY: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY })
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'mouse' },
    isPrimary: { value: true },
  })
  return event
}

test('GPU-drawn handle vertices and interactive pointer hit targets stay aligned within 0.01px for overhanging text (#2964)', async () => {
  // Position nominal box at (100, 100) so left glyph overhang lands at ~85.226
  // while the nominal box corner stays at (100, 100) — the exact #3101 review repro.
  const text = node('text', 100, 100, 223.86, 37.8)
  text.text = '测试文字 Linux UI'
  text.fontSize = 32
  text.textStyle = { ...defaultTextStyle(), wrap: false, align: 'center' }
  const doc = blank('Text GPU vs hit alignment')
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editor.load(doc)
  const view = { x: 0, y: 0, zoom: 1 }
  editor.set({ view, tool: 'select', snap: false, snapPixels: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
  await act(async () => editor.select([text.id]))

  const opened = editor.state.doc.nodes[text.id]
  const ink = kernelTextInkBounds(opened)
  if (!ink || !('bounds' in ink)) throw new Error('text ink unavailable')
  // Precondition: left glyph overhang pulls the chrome left edge well past x=100.
  expect(100 + ink.bounds.x).toBeLessThan(95)

  // 1. Sketch mode: all 8 GPU disc centers must match the 8 interactive SVG hit circles.
  const sketchOverlay = surfaceCapture.overlay!
  expect(sketchOverlay?.commands.selection?.handles).toBe(true)
  const sketchGpuHandles = gpuSketchHandleCenters(overlayVertices(sketchOverlay.commands, view, 1000, 800))
  expect(sketchGpuHandles[0].x).toBeCloseTo(100 + ink.bounds.x, 2)
  expect(sketchGpuHandles[0].y).toBeCloseTo(100, 2)

  for (let i = 0; i < 8; i++) {
    const circle = mount.querySelector<SVGCircleElement>(`[data-testid="resize-${i}"]`)!
    expect(circle, `Sketch resize-${i}`).not.toBeNull()
    const hitX = Number(circle.getAttribute('cx'))
    const hitY = Number(circle.getAttribute('cy'))
    expect(Math.abs(sketchGpuHandles[i].x - hitX), `Sketch handle ${i} x drift`).toBeLessThan(0.01)
    expect(Math.abs(sketchGpuHandles[i].y - hitY), `Sketch handle ${i} y drift`).toBeLessThan(0.01)
  }
  // Edge resize hit lines and exterior rotation corner must also align with the GPU corners.
  for (let i = 0; i < 4; i++) {
    const edge = mount.querySelector<SVGLineElement>(`[data-testid="resize-edge-${i}"]`)!
    expect(Math.abs(Number(edge.getAttribute('x1')) - sketchGpuHandles[i].x)).toBeLessThan(0.01)
    expect(Math.abs(Number(edge.getAttribute('y1')) - sketchGpuHandles[i].y)).toBeLessThan(0.01)
    const next = sketchGpuHandles[(i + 1) % 4]
    expect(Math.abs(Number(edge.getAttribute('x2')) - next.x)).toBeLessThan(0.01)
    expect(Math.abs(Number(edge.getAttribute('y2')) - next.y)).toBeLessThan(0.01)
  }
  const rotate0 = mount.querySelector<SVGPolygonElement>('[data-testid="rotate-corner-0"]')!
  expect(Math.abs(Number(rotate0.getAttribute('data-anchor-x')) - (sketchGpuHandles[0].x - 20))).toBeLessThan(0.01)
  expect(Math.abs(Number(rotate0.getAttribute('data-anchor-y')) - (sketchGpuHandles[0].y - 20))).toBeLessThan(0.01)

  // 2. Figma mode: all 4 GPU square handle centers must match the 4 interactive SVG hit polygons.
  await act(async () => {
    interfacePreference.set({ uiMode: 'figma' })
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  const figmaOverlay = surfaceCapture.overlay!
  expect(figmaOverlay?.commands.selection?.handles).toBe(true)
  const figmaGpuHandles = gpuFigmaHandleCenters(overlayVertices(figmaOverlay.commands, view, 1000, 800))
  for (let i = 0; i < 4; i++) {
    const poly = mount.querySelector<SVGPolygonElement>(`[data-testid="resize-${i}"]`)!
    expect(poly, `Figma resize-${i}`).not.toBeNull()
    const pts = pointsOf(poly)
    const hitX = pts.reduce((sum, p) => sum + p.x, 0) / pts.length
    const hitY = pts.reduce((sum, p) => sum + p.y, 0) / pts.length
    expect(Math.abs(figmaGpuHandles[i].x - hitX), `Figma handle ${i} x drift`).toBeLessThan(0.01)
    expect(Math.abs(figmaGpuHandles[i].y - hitY), `Figma handle ${i} y drift`).toBeLessThan(0.01)
  }

  // 3. High-zoom (>16x) Sketch screen-space chrome also matches GPU handle coordinates within 0.01px.
  const highZoom = 32
  const highView = { x: 200 - sketchGpuHandles[0].x * highZoom, y: 200 - sketchGpuHandles[0].y * highZoom, zoom: highZoom }
  await act(async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    editor.set({ view: highView, pixelGrid: false })
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  const highOverlay = surfaceCapture.overlay!
  const highGpu = overlayVertices(highOverlay.commands, highView, 1000, 800)
  // First emitted white disc vertex is handle 0's exact GPU center in screen pixels.
  let highGpuHandle0: { x: number; y: number } | undefined
  for (let i = 0; i < highGpu.length; i += 8) {
    if (highGpu[i + 2] === 1 && highGpu[i + 3] === 1 && highGpu[i + 4] === 1 && highGpu[i + 5] === 1) {
      highGpuHandle0 = { x: highGpu[i], y: highGpu[i + 1] }
      break
    }
  }
  expect(highGpuHandle0).toBeDefined()
  const highHit0 = mount.querySelector<SVGCircleElement>('[data-testid="resize-0"]')!
  expect(Math.abs(highGpuHandle0!.x - Number(highHit0.getAttribute('cx')))).toBeLessThan(0.01)
  expect(Math.abs(highGpuHandle0!.y - Number(highHit0.getAttribute('cy')))).toBeLessThan(0.01)

  // 4. Dragging the top-left handle at its GPU-drawn coordinate resizes the text box cleanly.
  await act(async () => {
    editor.set({ view })
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  const handle0 = mount.querySelector<SVGCircleElement>('[data-testid="resize-0"]')!
  const beforeWidth = editor.state.doc.nodes[text.id].width
  await act(async () => {
    handle0.dispatchEvent(pointerEvent('pointerdown', sketchGpuHandles[0].x, sketchGpuHandles[0].y))
    host().dispatchEvent(pointerEvent('pointermove', sketchGpuHandles[0].x - 20, sketchGpuHandles[0].y))
    host().dispatchEvent(pointerEvent('pointerup', sketchGpuHandles[0].x - 20, sketchGpuHandles[0].y))
  })
  expect(editor.state.doc.nodes[text.id].width).toBeGreaterThan(beforeWidth)
})
