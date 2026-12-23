// Actual mounted Canvas/event propagation + Editor + real WASM VectorEngine rasterization.
// Only the async Worker/WebGPU Surface presenter is stubbed; WASM pixels are verified directly.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()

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

const CANVAS_BG = [245, 245, 245, 255]
const DEFAULT_SHAPE_FILL = [217, 217, 217, 255]

let dom: JSDOM
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
  dom.window.matchMedia = (() => ({
    matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof dom.window.matchMedia
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 800 },
    clientHeight: { configurable: true, get: () => 600 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  editor = new Editor(blank('Figma 形状测试'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

async function renderCanvas(nodes: DesignNode[] = [], roots = nodes.map(entry => entry.id)) {
  const doc = blank('Figma 形状测试')
  doc.nodes = Object.fromEntries(nodes.map(entry => [entry.id, entry]))
  doc.pages[0].children = roots
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
}

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 11) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

function rasterizePixels(
  document: DesignDocument,
  points: readonly [number, number][],
  view = { x: 0, y: 0, zoom: 1 },
  width = 500,
  height = 400,
) {
  const renderer = new VectorEngine()
  try {
    renderer.load_document(JSON.stringify(document))
    const rgba = renderer.render_rgba(JSON.stringify({
      pageId: document.pages[0].id,
      width,
      height,
      view,
      transparent: false,
      grid: false,
      rasterProfile: 'figma',
    }))
    return points.map(([x, y]) => {
      const offset = 4 * (Math.round(y) * width + Math.round(x))
      return Array.from(rgba.slice(offset, offset + 4))
    })
  } finally {
    renderer.free()
  }
}

test('Issue #1459: dragging polygon and negative-Y star in Figma mode renders #d9d9d9 fill even after top-level mask-selection', async () => {
  const baseRect = node('rectangle', 20, 20, 100, 80)
  baseRect.fills = [paint('#e85d4c')]
  baseRect.radii = [16, 16, 16, 16]
  baseRect.strokes = [stroke('#303344', 1)]
  const topEllipse = node('ellipse', 50, 30, 90, 90)
  topEllipse.fills = [paint('#d9d9d9')]
  await renderCanvas([baseRect, topEllipse])

  // Reproduce the preceding Figma in-place mask chain on page.children.
  await act(async () => {
    editor.select([baseRect.id, topEllipse.id])
    await dispatchEditorCommand(editor, 'mask-selection')
  })
  expect(editor.authoredDocument.nodes[baseRect.id]).toMatchObject({
    mask: true, maskType: 'alpha', maskChain: 'start',
  })
  expect(rasterizePixels(editor.authoredDocument, [[75, 60], [25, 25]])).toEqual([
    DEFAULT_SHAPE_FILL,
    CANVAS_BG,
  ])

  // 1. Select Polygon from shape tools and drag a 142x142 polygon at (220, 40).
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-regular-polygon') })
  expect(editor.state.tool).toBe('polygon')
  await act(async () => { pointer('pointerdown', 220, 40) })
  await act(async () => { pointer('pointermove', 362, 182) })
  const polygonGhost = mount.querySelector('[data-testid="creation-fill"]')
  expect(polygonGhost?.getAttribute('data-fill')).toBe('#d9d9d9')
  expect(polygonGhost?.querySelector('polygon')?.getAttribute('fill')).toBe('#d9d9d9')
  await act(async () => { pointer('pointerup', 362, 182) })

  const polygonId = editor.state.selection[0]
  const polygonNode = editor.authoredDocument.nodes[polygonId]
  expect(polygonNode).toMatchObject({
    kind: 'polygon',
    width: 142,
    height: 142,
    points: 3,
  })
  expect(polygonNode.fills).toMatchObject([{ kind: 'solid', color: '#d9d9d9', visible: true, opacity: 1 }])
  await act(async () => editor.set({ tool: 'select' }))
  const frame = globalThis.requestAnimationFrame
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 1 })
  await act(async () => pointer('pointermove', 291, 130))
  vi.stubGlobal('requestAnimationFrame', frame)
  expect(mount.querySelector(`[data-testid="shape-points-handle"][data-node-id="${polygonId}"]`)).not.toBeNull()
  expect(mount.querySelector(`[data-testid="shape-cornerRadius-handle"][data-node-id="${polygonId}"]`)).not.toBeNull()

  // Polygon interior must render #d9d9d9 (217,217,217,255), NOT canvas background (245,245,245,255),
  // while the earlier masked siblings keep their existing alpha clip.
  expect(rasterizePixels(editor.authoredDocument, [[291, 130], [75, 60], [25, 25]])).toEqual([
    DEFAULT_SHAPE_FILL,
    DEFAULT_SHAPE_FILL,
    CANVAS_BG,
  ])

  // 2. Pan camera so top of viewport has negative world Y, then drag a 143x142 Star at Y = -112.
  const negativeYView = { x: 0, y: 200, zoom: 1 }
  await act(async () => {
    editor.set({ view: negativeYView })
    await dispatchEditorCommand(editor, 'set-tool-star')
  })
  expect(editor.state.tool).toBe('star')
  await act(async () => { pointer('pointerdown', 220, 88) })
  await act(async () => { pointer('pointermove', 363, 230) })
  const starGhost = mount.querySelector('[data-testid="creation-fill"]')
  expect(starGhost?.getAttribute('data-fill')).toBe('#d9d9d9')
  expect(starGhost?.querySelector('polygon')?.getAttribute('fill')).toBe('#d9d9d9')
  await act(async () => { pointer('pointerup', 363, 230) })

  const starId = editor.state.selection[0]
  const starNode = editor.authoredDocument.nodes[starId]
  expect(starNode.kind).toBe('star')
  expect(starNode.transform.slice(4)).toEqual([220, -112])
  expect(starNode.width).toBe(143)
  expect(starNode.height).toBe(142)
  expect(starNode.points).toBe(5)
  await act(async () => editor.set({ tool: 'select' }))
  await act(async () => editor.hoverLayer(starId, 'canvas'))
  expect(mount.querySelector(`[data-testid="shape-points-handle"][data-node-id="${starId}"]`)).not.toBeNull()
  expect(mount.querySelector(`[data-testid="shape-cornerRadius-handle"][data-node-id="${starId}"]`)).not.toBeNull()
  expect(mount.querySelector(`[data-testid="shape-innerRadius-handle"][data-node-id="${starId}"]`)).not.toBeNull()

  // Star center at world (291.5, -41) -> screen (292, 159) under view { x: 0, y: 200, zoom: 1 }.
  expect(rasterizePixels(editor.authoredDocument, [[292, 159]], negativeYView)).toEqual([
    DEFAULT_SHAPE_FILL,
  ])
})

test('Return keyboard placement after a top-level mask also renders visible polygon/star fill', async () => {
  const maskRect = node('rectangle', 10, 10, 40, 40)
  await renderCanvas([maskRect])
  await act(async () => {
    editor.select([maskRect.id])
    await dispatchEditorCommand(editor, 'mask-selection')
    editor.set({ tool: 'polygon', selection: [] })
  })
  await act(async () => {
    host().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  const placedId = editor.state.selection[0]
  const placed = editor.authoredDocument.nodes[placedId]
  expect(placed.kind).toBe('polygon')
  const center: [number, number] = [placed.transform[4] + placed.width / 2, placed.transform[5] + placed.height / 2]
  expect(rasterizePixels(editor.authoredDocument, [center], { x: 0, y: 0, zoom: 1 }, 800, 600)).toEqual([
    DEFAULT_SHAPE_FILL,
  ])
})

test('changing polygon vertex count and negative-Y star innerRadius updates rendered fill pixels; a single mask group does not clip later siblings', async () => {
  const frame = node('frame', 20, 20, 120, 120)
  const frameMask = node('rectangle', 0, 0, 50, 50)
  frame.children = [frameMask.id]
  await renderCanvas([frame, frameMask], [frame.id])
  await act(async () => {
    editor.select([frameMask.id])
    await dispatchEditorCommand(editor, 'mask-selection')
  })

  // Drawing a polygon inside the masked Frame keeps Frame-scoped masking intact.
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-regular-polygon') })
  await act(async () => { pointer('pointerdown', 80, 80) })
  await act(async () => { pointer('pointerup', 130, 130) })
  const insideFrameId = editor.state.selection[0]
  expect(editor.authoredDocument.nodes[frame.id].children).toContain(insideFrameId)
  expect(editor.authoredDocument.nodes[insideFrameId].maskChain).toBeUndefined()
  // A single Figma mask wraps frameMask in its own Mask group. The new
  // polygon is a sibling of that group, so the group does not clip it.
  expect(rasterizePixels(editor.authoredDocument, [[105, 105]])).toEqual([DEFAULT_SHAPE_FILL])

  // Dragging a top-level 142x142 polygon at (220, 40) renders a 3-vertex triangle; updating points to 6 expands fill into upper-left shoulder.
  expect(editor.state.tool).toBe('select')
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-regular-polygon') })
  await act(async () => { pointer('pointerdown', 220, 40) })
  await act(async () => { pointer('pointerup', 362, 182) })
  const polygonId = editor.state.selection[0]
  const shoulderPoint: [number, number] = [220 + 28, 40 + 35]
  const centerPoint: [number, number] = [220 + 71, 40 + 95]
  expect(rasterizePixels(editor.authoredDocument, [centerPoint, shoulderPoint])).toEqual([
    DEFAULT_SHAPE_FILL,
    CANVAS_BG,
  ])
  await act(async () => { editor.update([polygonId], { points: 6 }) })
  expect(rasterizePixels(editor.authoredDocument, [centerPoint, shoulderPoint])).toEqual([
    DEFAULT_SHAPE_FILL,
    DEFAULT_SHAPE_FILL,
  ])

  // Negative-Y star (220, -112, 143x142): updating innerRadius from default ~0.382 to 0.85 fills the upper-right valley.
  const view = { x: 0, y: 200, zoom: 1 }
  await act(async () => {
    editor.set({ view })
    await dispatchEditorCommand(editor, 'set-tool-star')
  })
  await act(async () => { pointer('pointerdown', 220, 88) })
  await act(async () => { pointer('pointerup', 363, 230) })
  const starId = editor.state.selection[0]
  // Upper-right concave valley at angle -pi/2 + pi/5 (radius ~0.62 of half-size): outside default 0.382 innerRadius, inside 0.85 innerRadius.
  const valleyAngle = -Math.PI / 2 + Math.PI / 5
  const valleyScreen: [number, number] = [
    Math.round(220 + 143 / 2 + Math.cos(valleyAngle) * (143 / 2) * 0.62),
    Math.round(88 + 142 / 2 + Math.sin(valleyAngle) * (142 / 2) * 0.62),
  ]
  expect(rasterizePixels(editor.authoredDocument, [[292, 159], valleyScreen], view)).toEqual([
    DEFAULT_SHAPE_FILL,
    CANVAS_BG,
  ])
  await act(async () => { editor.update([starId], { innerRadius: 0.85 }) })
  expect(rasterizePixels(editor.authoredDocument, [[292, 159], valleyScreen], view)).toEqual([
    DEFAULT_SHAPE_FILL,
    DEFAULT_SHAPE_FILL,
  ])

  // Click-creating a star on negative-Y canvas after an open top-level mask also renders #d9d9d9 solid fill.
  const topMask = node('rectangle', 10, 10, 30, 30)
  await act(async () => {
    editor.change('添加顶层蒙版源', doc => {
      doc.nodes[topMask.id] = topMask
      doc.pages[0].children.push(topMask.id)
    }, [topMask.id])
    await dispatchEditorCommand(editor, 'mask-selection')
    await dispatchEditorCommand(editor, 'set-tool-star')
  })
  await act(async () => { pointer('pointerdown', 40, 50) })
  await act(async () => { pointer('pointerup', 40, 50) })
  const clickedStar = editor.authoredDocument.nodes[editor.state.selection[0]]
  expect(clickedStar).toMatchObject({ kind: 'star', width: 100, height: 100 })
  expect(clickedStar.transform[5]).toBe(-150)
  expect(rasterizePixels(editor.authoredDocument, [[90, 100]], view)).toEqual([
    DEFAULT_SHAPE_FILL,
  ])
})
