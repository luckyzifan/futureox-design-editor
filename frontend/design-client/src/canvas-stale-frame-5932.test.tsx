// @vitest-environment jsdom
// Regression for #5932: a high-zoom Sketch CPU vector edit chain (drag, rotate,
// drag, undo) must keep the live preview pixels, selection chrome and snapped
// leaf bitmap free of stale/shattered regions while exact CPU frames lag.
// Only the render-device boundary is doubled; no real Electron/GPU claim.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { supportsEditPreview } from './edit-preview'
import { cpuLeafTranslationPlan } from './gesture-follow'
import { matrixString, scene, worldMatrix, apply } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, type DesignDocument, type DesignNode, type Network } from './model'

const surface = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  present: null as ((document: DesignDocument) => void) | null,
}))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  const emit = (document?: DesignDocument) => {
    const props = surface.props
    if (!props?.onPresentation) return
    props.onPresentation({
      ...props, ...(document ? { document } : {}),
      epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false,
      computeBackend: 'cpu', preview: false, gpuOverlay: false,
    })
  }
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    surface.props = props
    useLayoutEffect(() => {
      emit(props.document)
      surface.present = (document: DesignDocument) => emit(document)
    }, [])
    return <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary">
      <canvas width={1000} height={800} />
    </div>
  } }
})

const ZOOM = 17.66
let dom: ReturnType<typeof installDom>, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number

beforeEach(() => {
  surface.props = null
  surface.present = null
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux' })
  frames = new Map(); frameId = 0
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  const context2d = ((kind: string) => kind !== '2d' ? null : {
    scale() {}, drawImage() {}, clearRect() {}, setTransform() {}, fillRect() {}, putImageData() {},
    getImageData(x: number, y: number, width: number, height: number) {
      return { data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' } as ImageData
    },
  } as unknown as CanvasRenderingContext2D) as unknown as HTMLCanvasElement['getContext']
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(context2d)
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchAppearance: 'light', sketchCanvas: 'light' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = (): HTMLElement => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
const preview = () => mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!
const pointer = (type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}
async function flushFrames() {
  await act(async () => {
    const pending = [...frames.entries()]
    frames.clear()
    for (const [, fn] of pending) fn(performance.now())
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}

function strokeNetwork(): Network {
  return {
    curveModes: { v0: 'straight', v1: 'straight', v2: 'straight' },
    vertices: [
      { id: 'v0', x: 10, y: 0 },
      { id: 'v1', x: 0, y: 0 },
      { id: 'v2', x: 0, y: 10 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
    ],
    fillRule: 'evenodd',
  }
}

function sketchFixture() {
  const doc = blank('117')
  doc.schemaVersion = 28
  doc.pages[0].background = '#ffffff'
  const frame = node('frame', -10, 0, 220, 180)
  frame.name = '117'
  frame.clip = true
  frame.fills = []
  const group = node('group', 20, 20, 60, 30)
  group.name = '组合 51'
  const panel = node('vector', 0, 0, 60, 30)
  panel.name = '矩形 22'
  panel.locked = true
  panel.fills = [{ ...paint('#081b4b', 'solid'), opacity: 1, visible: true }]
  panel.network = {
    vertices: [
      { id: 'v0', x: 60, y: 0 }, { id: 'v1', x: 60, y: 30 }, { id: 'v2', x: 0, y: 30 }, { id: 'v3', x: 0, y: 0 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' }, { id: 'e3', from: 'v3', to: 'v0' },
    ],
    fillRule: 'evenodd',
  }
  const target = node('vector', 0, 20, 10, 10)
  target.name = '矢量 2'
  target.fills = [paint('#2b74ff', 'solid')]
  target.network = strokeNetwork()
  target.strokes = [{
    id: 's0', paint: paint('#2b74ff', 'solid'), width: 2, cap: 'butt', join: 'miter', miterLimit: 10,
    align: 'center', dash: '', visible: true,
  }]
  const sibling = node('vector', 50, 20, 10, 10)
  sibling.name = '矢量 3'
  sibling.network = strokeNetwork()
  sibling.strokes = [{ ...target.strokes[0], id: 's1' }]
  group.children = [panel.id, target.id, sibling.id]
  const blurred = node('rectangle', 170, 140, 20, 20)
  blurred.name = 'Image'
  blurred.effects = [{ ...effect('gaussian-blur'), radius: 4, visible: true }]
  frame.children = [group.id, blurred.id]
  doc.nodes = { [frame.id]: frame, [group.id]: group, [panel.id]: panel, [target.id]: target, [sibling.id]: sibling, [blurred.id]: blurred }
  doc.pages[0].children = [frame.id]
  return { doc, frame, group, panel, target, sibling, blurred }
}

async function setup() {
  const fixture = sketchFixture()
  editor = new Editor(fixture.doc)
  const world = apply(worldMatrix(fixture.doc, fixture.target.id), { x: 5, y: 5 })
  editor.set({
    view: { x: 500 - world.x * ZOOM, y: 400 - world.y * ZOOM, zoom: ZOOM },
    snap: false, snapPixels: false, pixelGrid: false, grid: false,
  })
  editor.select([fixture.target.id])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
  return fixture
}

test('uniform gaussian-blur layers keep the live SVG edit preview; progressive blur still fails closed', () => {
  const { doc, blurred } = sketchFixture()
  expect(supportsEditPreview(doc, doc.pages[0].id)).toBe(true)
  blurred.effects[0] = {
    ...blurred.effects[0],
    gradientBlur: { sketch: { stops: [{ position: 0, strength: 1 }] } } as unknown as NonNullable<DesignNode['effects'][number]['gradientBlur']>,
  }
  expect(supportsEditPreview(doc, doc.pages[0].id)).toBe(false)
  blurred.effects = [{ ...effect('motion-blur'), radius: 4, visible: true }]
  expect(supportsEditPreview(doc, doc.pages[0].id)).toBe(false)
})

test('a stroked vector leaf snapshot clears and captures the full painted stroke extent', () => {
  const { doc, target } = sketchFixture()
  const entries = scene(doc, doc.pages[0].id)
  const plan = cpuLeafTranslationPlan(doc, doc.pages[0].id, target.id, entries)!
  expect(plan).not.toBeNull()
  // The 2px centered stroke reaches one unit (and miter corners beyond) outside
  // the 10x10 geometry box; the follow crop/hole must include that paint.
  expect(plan.box.x).toBeLessThan(20)
  expect(plan.box.y).toBeLessThan(40)
  expect(plan.box.width).toBeGreaterThan(10)
  expect(plan.box.height).toBeGreaterThan(10)
})

test('Sketch CPU drag/rotate/drag/undo keeps live preview pixels and selection chrome (#5932)', async () => {
  const { target } = await setup()
  const v = editor.state.view
  const screenCenter = (x: number, y: number) => ({ x: v.x + x * v.zoom, y: v.y + y * v.zoom })
  expect(preview().dataset.active).toBe('false')

  // Drag 1 while the exact CPU frame stays on the initial document.
  const center = screenCenter(12, 42)
  await act(async () => pointer('pointerdown', center.x, center.y))
  await act(async () => pointer('pointermove', center.x + 40, center.y + 30))
  await flushFrames()
  expect(mount.querySelector('[data-testid="gesture-follow"]')).not.toBeNull()
  await act(async () => pointer('pointerup', center.x + 40, center.y + 30))
  await flushFrames()
  const committed = editor.state.doc
  expect(committed).not.toBe(surface.props!.document)
  expect(preview().dataset.active).toBe('true')
  // Post-commit hold must keep the selection box and handles on the live
  // document instead of concealing them until the slow exact frame lands.
  expect(outline().style.visibility).toBe('')
  const live = editor.selectionBounds()!
  const pointsAttr = outline().getAttribute('points')
  const pointList = pointsAttr?.trim().split(/\s+/).map(pair => pair.split(',').map(Number)) ?? []
  const pathStart = /M(-?[\d.]+)[ ,](-?[\d.]+)/.exec(outline().getAttribute('d') ?? '')
  const topLeft = pointList.length ? {
    x: Math.min(...pointList.map(point => point[0])),
    y: Math.min(...pointList.map(point => point[1])),
  } : { x: Number(pathStart?.[1]), y: Number(pathStart?.[2]) }
  expect(Math.abs(topLeft.x - (v.x + live.x * v.zoom))).toBeLessThan(2)
  expect(Math.abs(topLeft.y - (v.y + live.y * v.zoom))).toBeLessThan(2)
  expect(mount.querySelectorAll('[data-testid^="resize-"]').length).toBeGreaterThan(0)
  expect([...mount.querySelectorAll<SVGElement>('[data-testid^="resize-"]')].every(el => el.style.visibility !== 'hidden')).toBe(true)
  await act(async () => surface.present!(committed))

  // Rotate: the DOM preview tracks the live authored transform immediately
  // (no gaussian-blur-induced preview shutdown, no stale rectangle).
  const handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-0"]')!
  const hx = Number(handle.getAttribute('data-anchor-x')), hy = Number(handle.getAttribute('data-anchor-y'))
  await act(async () => pointer('pointerdown', hx, hy, {}, handle))
  await act(async () => pointer('pointermove', hx + 40, hy + 30))
  await flushFrames()
  const rotated = editor.state.doc.nodes[target.id].transform
  expect(rotated[1]).not.toBe(0)
  expect(preview().dataset.active).toBe('true')
  expect(preview().style.visibility).toBe('visible')
  const painted = preview().querySelector<SVGElement>(`[data-edit-node="${target.id}"]`)
  expect(painted?.getAttribute('transform')).toBe(matrixString(rotated))
  await act(async () => pointer('pointerup', hx + 40, hy + 30))
  await flushFrames()
  // #6022: a plain Sketch group parent must not draw its dashed outline around
  // the child's previous corner after rotating or moving the child.
  expect(mount.querySelector('[data-testid="sketch-selection-parent"]')).toBeNull()
  await act(async () => surface.present!(editor.state.doc))

  // Drag 2 then undo without waiting for exact CPU frames: both the held move
  // and the undo target must show live preview pixels and live selection chrome.
  const rotatedCenter = apply(worldMatrix(editor.state.doc, target.id), { x: 5, y: 5 })
  const c2 = screenCenter(rotatedCenter.x, rotatedCenter.y)
  await act(async () => pointer('pointerdown', c2.x, c2.y))
  await act(async () => pointer('pointermove', c2.x + 30, c2.y + 20))
  await flushFrames()
  await act(async () => pointer('pointerup', c2.x + 30, c2.y + 20))
  await flushFrames()
  expect(outline().style.visibility).toBe('')
  expect(mount.querySelector('[data-testid="sketch-selection-parent"]')).toBeNull()
  await act(async () => surface.present!(editor.state.doc))

  await act(async () => {
    editor.undo()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const undone = editor.state.doc
  expect(mount.querySelector('[data-testid="gesture-follow"]')).toBeNull()
  expect(preview().dataset.active).toBe('true')
  expect(preview().style.visibility).toBe('visible')
  expect(preview().querySelector<SVGElement>(`[data-edit-node="${target.id}"]`)?.getAttribute('transform'))
    .toBe(matrixString(undone.nodes[target.id].transform))
  expect(outline().style.visibility).toBe('')
  expect(mount.querySelector('[data-testid="sketch-selection-parent"]')).toBeNull()
})
