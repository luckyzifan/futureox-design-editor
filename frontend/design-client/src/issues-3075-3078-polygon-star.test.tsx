// Polygon/star canvas contracts for #3075-#3078. Mounted jsdom pointer and
// geometry checks only; no real-window or GPU acceptance claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { regularShapeCornerRadiusLimit, regularShapeCountHandlePoint, regularShapePoints } from './geometry'
import { kernelSvgPaths } from './kernel/picking'
import { isSketchRoundedRectangleMode, isSketchTriangleMode } from './editor-commands'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { SketchWindowTools } from './SketchWindowTools'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrap.window.close()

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
  for (const name of ['attachEvent', 'detachEvent'] as const) dom.window.HTMLElement.prototype[name] = () => {}
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear(); shortcutPreference.set('figma-like'); interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  dom.window.close(); vi.unstubAllGlobals(); vi.restoreAllMocks()
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id), schemaVersion: DesignDocument['schemaVersion'] = 7) {
  const doc = blank('polygon star'); doc.schemaVersion = schemaVersion
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = roots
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
function polygonAt(x: number, y: number, width: number, height: number, points: number) {
  const polygon = node('polygon', x, y, width, height)
  polygon.points = points
  return polygon
}

test('#3075 the count handle uses the first contour point clockwise from the top', () => {
  const vertices = regularShapePoints(100, 80, 3)
  const polygon = regularShapeCountHandlePoint(100, 80, 3, 'polygon')
  expect(polygon).toEqual(vertices[1])
  expect(polygon.x).toBeCloseTo(50 + Math.cos(Math.PI / 6) * 50, 6)
  expect(polygon.y).toBeCloseTo(40 + Math.cos(Math.PI / 3) * 40, 6)
  const starVertices = regularShapePoints(100, 80, 5, 0.382)
  expect(regularShapeCountHandlePoint(100, 80, 5, 'star', 0.382)).toEqual(starVertices[2])
  // Every anchor is authored geometry, not the bounding box, so the handle
  // never floats over empty space for a shape like a triangle.
  expect(starVertices).toContainEqual(regularShapeCountHandlePoint(100, 80, 5, 'star', 0.382))
})

test('#3075 the count handle sits on the contour and stays hoverable on approach', async () => {
  const polygon = polygonAt(40, 40, 100, 80, 3)
  await render([polygon])
  await act(async () => editor.select([polygon.id]))
  await act(async () => pointer('pointermove', 90, 80))
  await flush()
  const handle = mount.querySelector<SVGCircleElement>('[data-testid="shape-points-handle"]')
  expect(handle).not.toBeNull()
  expect(Number(handle!.getAttribute('cx'))).toBeCloseTo(133.3013, 3)
  expect(Number(handle!.getAttribute('cy'))).toBeCloseTo(100, 3)
  // A point just outside the triangle, still inside the selected layer's
  // approach buffer, must not unmount the handle mid-path.
  await act(async () => pointer('pointermove', 136, 102))
  await flush()
  expect(mount.querySelector('[data-testid="shape-points-handle"]')).not.toBeNull()
})

test('#3075 a four-sided polygon keeps the count handle hovered past the contour', async () => {
  const polygon = polygonAt(40, 40, 100, 80, 4)
  await render([polygon])
  await act(async () => editor.select([polygon.id]))
  await act(async () => pointer('pointermove', 90, 80))
  await flush()
  expect(mount.querySelector('[data-testid="shape-points-handle"]')).not.toBeNull()
  // Outside the diamond but within 18 px of its bounding box.
  await act(async () => pointer('pointermove', 136, 102))
  await flush()
  expect(mount.querySelector('[data-testid="shape-points-handle"]')).not.toBeNull()
})

const rotatedTransforms = [
  ['90° rotation', [0, 1, -1, 0, 200, 50]],
  ['vertical flip', [1, 0, 0, -1, 40, 140]],
  ['180° rotation', [-1, 0, 0, -1, 300, 200]],
] as const

async function beginHandle(testid: string) {
  const handle = mount.querySelector<SVGCircleElement>(`[data-testid="${testid}"]`)
  expect(handle, testid).not.toBeNull()
  const x = Number(handle!.getAttribute('cx')), y = Number(handle!.getAttribute('cy'))
  await act(async () => pointer('pointerdown', x, y, {}, handle!))
  return { x, y }
}
async function endHandle(x: number, y: number) {
  await act(async () => pointer('pointerup', x, y))
}
function localAxis(m: readonly number[], localY: number): { dx: number; dy: number } {
  return { dx: m[2] * localY, dy: m[3] * localY }
}

for (const [name, transform] of rotatedTransforms) {
  test(`#3076 corner-radius drag follows the node transform under ${name}`, async () => {
    const polygon = polygonAt(0, 0, 100, 100, 3)
    polygon.transform = [...transform]
    polygon.cornerRadius = 10
    await render([polygon])
    await act(async () => editor.select([polygon.id]))
    await act(async () => editor.hoverLayer(polygon.id, 'canvas'))
    const { x, y } = await beginHandle('shape-cornerRadius-handle')
    // The authored handle moves along local +Y as the radius grows.
    const step = localAxis(transform, 10)
    await act(async () => pointer('pointermove', x + step.dx, y + step.dy))
    await flush()
    expect(editor.state.doc.nodes[polygon.id].cornerRadius).toBeCloseTo(20, 6)
    await endHandle(x + step.dx, y + step.dy)
  })

  test(`#3076 point-count drag follows the node transform under ${name}`, async () => {
    const polygon = polygonAt(0, 0, 100, 100, 3)
    polygon.transform = [...transform]
    await render([polygon])
    await act(async () => editor.select([polygon.id]))
    await act(async () => editor.hoverLayer(polygon.id, 'canvas'))
    const { x, y } = await beginHandle('shape-points-handle')
    // Two count steps need 24 authored units opposite local +Y.
    const step = localAxis(transform, -24)
    await act(async () => pointer('pointermove', x + step.dx, y + step.dy))
    await flush()
    expect(editor.state.doc.nodes[polygon.id].points).toBe(5)
    await endHandle(x + step.dx, y + step.dy)
  })
}

test('#3077 the corner-radius limit matches where WASM fillet geometry actually stops changing on non-uniform shapes', () => {
  // On a non-uniform 240×65 triangle, the two sharp base corners saturate at
  // ~12.79 while the wider top apex keeps rounding up to ~122.35. Clamping at
  // the minimum vertex cap (12.79) stopped the drag prematurely while real WASM
  // geometry still visibly changed at 15.99 and beyond.
  const wideLimit = regularShapeCornerRadiusLimit(240, 65, 3, 'polygon')
  expect(wideLimit).toBeGreaterThan(15.99)
  expect(wideLimit).toBeCloseTo(122.35122592441442, 6)

  const pathAt = (radius: number) => {
    const tri = polygonAt(0, 0, 240, 65, 3)
    tri.cornerRadius = radius
    return kernelSvgPaths(tri)?.fill
  }
  const atBaseCap = pathAt(12.79)
  const at1599 = pathAt(15.99)
  const atLimit = pathAt(wideLimit)
  const pastLimit = pathAt(wideLimit + 50)
  expect(atBaseCap).toBeTruthy()
  expect(at1599).not.toBe(atBaseCap)
  expect(atLimit).not.toBe(at1599)
  // Past the maximum vertex saturation limit every corner is clamped and WASM
  // output stops changing.
  expect(pastLimit).toBe(atLimit)

  // Smoothing spreads the fillet, so the same edge cap consumes half the radius.
  const limit = regularShapeCornerRadiusLimit(100, 80, 3, 'polygon')
  expect(limit).toBeGreaterThan(18.92)
  expect(regularShapeCornerRadiusLimit(100, 80, 3, 'polygon', 0, 1)).toBeCloseTo(limit / 2, 9)
  expect(regularShapeCornerRadiusLimit(100, 80, 3, 'polygon', 0, 2)).toBeCloseTo(limit / 2, 9)
  // A five-point star keeps rounding its inner valleys after outer tips cap.
  const starLimit = regularShapeCornerRadiusLimit(100, 100, 5, 'star', 0.382)
  expect(starLimit).toBeGreaterThan(5.902297180780654)
  const starAt = (radius: number) => {
    const star = node('star', 0, 0, 100, 100)
    star.points = 5
    star.innerRadius = 0.382
    star.cornerRadius = radius
    return kernelSvgPaths(star)?.fill
  }
  expect(starAt(starLimit)).not.toBe(starAt(5.902297180780654))
  expect(starAt(starLimit + 40)).toBe(starAt(starLimit))
  expect(regularShapeCornerRadiusLimit(0, 0, 3, 'polygon')).toBe(0)
})

test('#3077 a corner-radius drag clamps at the geometric maximum without a reverse dead zone', async () => {
  const polygon = polygonAt(40, 40, 100, 80, 3)
  await render([polygon])
  await act(async () => editor.select([polygon.id]))
  await act(async () => editor.hoverLayer(polygon.id, 'canvas'))
  const limit = regularShapeCornerRadiusLimit(100, 80, 3, 'polygon')
  const { x, y } = await beginHandle('shape-cornerRadius-handle')
  await act(async () => pointer('pointermove', x, y + 200))
  await flush()
  expect(editor.state.doc.nodes[polygon.id].cornerRadius).toBeCloseTo(limit, 6)
  // Pulling back into the drawable range must respond at once. Before the
  // clamp the authored value was 200, so the shape stayed pinned at its drawn
  // maximum through this pull (the reverse-pull dead zone).
  await act(async () => pointer('pointermove', x, y + 10))
  await flush()
  expect(editor.state.doc.nodes[polygon.id].cornerRadius).toBeCloseTo(10, 6)
  await endHandle(x, y + 10)
})

for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#3077 the ${uiMode} inspector exposes polygon/star corner smoothing`, async () => {
    interfacePreference.set({ uiMode })
    const polygon = polygonAt(0, 0, 100, 80, 5)
    const doc = blank('polygon smoothing'); doc.schemaVersion = 7
    doc.nodes = { [polygon.id]: polygon }; doc.pages[0].children = [polygon.id]
    editor.load(doc); editor.select([polygon.id])
    await act(async () => { root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>); for (let i = 0; i < 4; i++) await Promise.resolve() })
    expect(mount.querySelector('.geometry-primitive-smoothing')).not.toBeNull()
    const input = mount.querySelector<HTMLInputElement>('input[aria-label="圆角平滑 %"]')
    expect(input, `${uiMode} smoothing field`).not.toBeNull()
    expect(input!.value).toBe('0')
    await act(async () => {
      input!.focus()
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '40')
      input!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(editor.state.doc.nodes[polygon.id].smoothing).toBeCloseTo(0.4, 6)
  })
}


test('#3078 Sketch Triangle and Rounded Rectangle menu commands arm drag creation', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const existing = node('rectangle', 20, 20, 60, 40)
  const doc = blank('sketch shape tools'); doc.schemaVersion = 7
  doc.nodes = { [existing.id]: existing }; doc.pages[0].children = [existing.id]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select' })
  const noop = () => {}
  await act(async () => {
    root.render(<>
      <SketchWindowTools editor={editor} disabled={false} onPresets={noop} onImages={noop}
        onSystems={noop} onShapeBuilder={noop} onSection={noop} onEditText={noop} />
      <Canvas editor={editor} />
    </>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
  const menuItem = async (name: string) => {
    await act(async () => mount.querySelector<HTMLButtonElement>('button[aria-label="置入"]')!.click())
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="置入"]')
    expect(menu, name).not.toBeNull()
    await act(async () => menu!.querySelector<HTMLButtonElement>('[data-insert-submenu="shapes"]')!.click())
    const shapesSubmenu = document.querySelector<HTMLElement>('[data-insert-submenu-panel="shapes"]')
    expect(shapesSubmenu, name).not.toBeNull()
    const item = [...shapesSubmenu!.querySelectorAll('button')].find(button => (button.querySelector('span')?.textContent ?? button.textContent) === name)
    expect(item, name).not.toBeNull()
    await act(async () => item!.click())
  }

  await menuItem('三角形')
  expect(editor.state.tool).toBe('polygon')
  expect(isSketchTriangleMode(editor)).toBe(true)
  expect(editor.state.doc.pages[0].children).toEqual([existing.id])

  await act(async () => pointer('pointerdown', 200, 200))
  await act(async () => pointer('pointermove', 300, 280))
  await flush()
  const triangleGhost = mount.querySelector('[data-testid="creation-fill"]')
  expect(triangleGhost).not.toBeNull()
  await act(async () => pointer('pointerup', 300, 280))
  const triangle = editor.state.doc.nodes[editor.state.selection[0]]
  expect(triangle.kind).toBe('polygon')
  expect(triangle.points).toBe(3)
  expect(triangle.name).toBe('三角形')
  expect(triangle.width).toBe(100)
  expect(triangle.height).toBe(80)
  // Sketch shape tools are one-shot: the drag ends back on the select tool.
  expect(editor.state.tool).toBe('select')

  await menuItem('圆角矩形')
  expect(editor.state.tool).toBe('rectangle')
  expect(isSketchRoundedRectangleMode(editor)).toBe(true)
  expect(editor.state.doc.pages[0].children).toHaveLength(2)

  await act(async () => pointer('pointerdown', 200, 320))
  await act(async () => pointer('pointermove', 320, 400))
  await flush()
  await act(async () => pointer('pointerup', 320, 400))
  const rounded = editor.state.doc.nodes[editor.state.selection[0]]
  expect(rounded.kind).toBe('rectangle')
  expect(rounded.radii).toEqual([8, 8, 8, 8])
  expect(rounded.name).toBe('圆角矩形')
  expect(editor.state.tool).toBe('select')
})
