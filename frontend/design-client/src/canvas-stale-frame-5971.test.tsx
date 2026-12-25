// @vitest-environment jsdom
// Regression for #5971: Figma-layout high-zoom CPU vector drag, rotate, drag and
// undo must move the rendered content with the live selection instead of
// waiting for the slow exact CPU frame. The fixture mirrors the live Linux
// sRGB color-managed Figma document where the SVG preview is used only as
// transient feedback; exact frames remain authoritative.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { defaultColorSettings } from './color'
import { supportsEditPreview } from './edit-preview'
import { Editor } from './engine'
import { matrixString, worldMatrix, apply } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, type DesignDocument, type Network } from './model'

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

const ZOOM = 93.4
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
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', sketchAppearance: 'light', sketchCanvas: 'light' })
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
const painted = (id: string) => preview().querySelector<SVGElement>(`[data-edit-node="${id}"]`)?.getAttribute('transform')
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
    vertices: [{ id: 'v0', x: 10, y: 0 }, { id: 'v1', x: 0, y: 0 }, { id: 'v2', x: 0, y: 10 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }],
    fillRule: 'evenodd',
  }
}

function figmaFixture() {
  const doc = blank('117')
  doc.schemaVersion = 28
  doc.rasterProfile = 'figma'
  doc.colorManagement = defaultColorSettings()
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
  const fixture = figmaFixture()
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

test('managed sRGB Figma documents allow transient SVG feedback; wider/HDR spaces fail closed', () => {
  const { doc } = figmaFixture()
  expect(supportsEditPreview(doc, doc.pages[0].id)).toBe(true)
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  expect(supportsEditPreview(doc, doc.pages[0].id)).toBe(false)
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'rec2020' }
  expect(supportsEditPreview(doc, doc.pages[0].id)).toBe(false)
})

test('Figma CPU drag/rotate/drag/undo keeps rendered content in sync with selection (#5971)', async () => {
  const { target, group } = await setup()
  const initialDoc = editor.state.doc
  const original = [...initialDoc.nodes[target.id].transform]
  const v = editor.state.view
  const screenPoint = (x: number, y: number) => ({ x: v.x + x * v.zoom, y: v.y + y * v.zoom })

  // Drag 1: while the exact CPU frame is still the pre-drag document, the live
  // preview paints the committed transform and the authored selection chrome
  // is restored for the commit hold.
  const center = editor.selectionBounds()
  const start = screenPoint(center.x + 2, center.y + 2)
  await act(async () => pointer('pointerdown', start.x, start.y))
  await act(async () => pointer('pointermove', start.x + 40, start.y + 30))
  await flushFrames()
  expect(mount.querySelector('[data-testid="gesture-follow"]')).not.toBeNull()
  await act(async () => pointer('pointerup', start.x + 40, start.y + 30))
  await flushFrames()
  const moved = editor.state.doc
  expect(moved).not.toBe(initialDoc)
  expect(preview().dataset.active).toBe('true')
  expect(preview().style.visibility).toBe('visible')
  expect(painted(target.id)).toBe(matrixString(moved.nodes[target.id].transform))
  expect(outline().style.visibility).toBe('')
  expect([...mount.querySelectorAll<SVGElement>('[data-testid^="resize-"]')].every(el => el.style.visibility !== 'hidden')).toBe(true)
  await act(async () => surface.present!(moved))
  expect(preview().dataset.active).toBe('false')

  // Rotate: the live preview rotates immediately and the outline follows the
  // committed pose while the exact frame is still the dragged document.
  const handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-0"]')!
  const hx = Number(handle.getAttribute('data-anchor-x')), hy = Number(handle.getAttribute('data-anchor-y'))
  await act(async () => pointer('pointerdown', hx, hy, {}, handle))
  await act(async () => pointer('pointermove', hx + 40, hy + 30))
  await flushFrames()
  expect(preview().dataset.active).toBe('true')
  expect(painted(target.id)).toBe(matrixString(editor.state.doc.nodes[target.id].transform))
  await act(async () => pointer('pointerup', hx + 40, hy + 30))
  await flushFrames()
  const rotated = editor.state.doc
  expect(rotated).not.toBe(moved)
  expect(rotated.nodes[target.id].transform[1]).not.toBe(original[1])
  expect(preview().dataset.active).toBe('true')
  expect(painted(target.id)).toBe(matrixString(rotated.nodes[target.id].transform))
  expect(outline().style.visibility).toBe('')
  await act(async () => surface.present!(rotated))

  // Drag 2 after rotation: live preview and chrome stay aligned through commit.
  const rotatedCenter = apply(worldMatrix(editor.state.doc, target.id), { x: 5, y: 5 })
  const second = screenPoint(rotatedCenter.x, rotatedCenter.y)
  await act(async () => pointer('pointerdown', second.x, second.y))
  await act(async () => pointer('pointermove', second.x + 30, second.y + 20))
  await flushFrames()
  await act(async () => pointer('pointerup', second.x + 30, second.y + 20))
  await flushFrames()
  const movedAgain = editor.state.doc
  expect(movedAgain).not.toBe(rotated)
  expect(preview().dataset.active).toBe('true')
  expect(painted(target.id)).toBe(matrixString(movedAgain.nodes[target.id].transform))
  expect(outline().style.visibility).toBe('')
  await act(async () => surface.present!(movedAgain))

  // Three undos: each intermediate revision must render its own transform and
  // chrome immediately, before its exact frame presents.
  const expected: DesignDocument[] = []
  for (let index = 0; index < 3; index++) {
    await act(async () => { editor.undo(); for (let i = 0; i < 8; i++) await Promise.resolve() })
    const undone = editor.state.doc
    expected.push(undone)
    expect(mount.querySelector('[data-testid="gesture-follow"]')).toBeNull()
    expect(preview().dataset.active).toBe('true')
    expect(painted(target.id)).toBe(matrixString(undone.nodes[target.id].transform))
    expect(outline().style.visibility).toBe('')
    await act(async () => surface.present!(undone))
  }
  expect(editor.state.doc.nodes[target.id].transform).toEqual(original)
  expect(expected[2].nodes[group.id].transform).toEqual(editor.state.doc.nodes[group.id].transform)
  expect(editor.state.selection).toEqual([target.id])
})
