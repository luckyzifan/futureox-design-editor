// Mounted Canvas + real Editor/WASM regressions for #6434 and #6451.
// Only the render-device boundary is doubled; no Electron, GPU or pixel claim.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { apply, boxPoints, multiply, pointInContours, rotate, translate, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, type DesignDocument, type DesignNode, type Network } from './model'
import { shortcutPreference } from './shortcut-preference'

const surface = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  presented: null as DesignDocument | null,
}))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      surface.props = props
      useLayoutEffect(() => {
        surface.presented = props.document
        props.onPresentation?.({
          ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false,
          computeBackend: 'cpu', preview: false,
        })
      }, [])
      return <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary">
        <canvas width={1000} height={800} />
      </div>
    },
  }
})

let dom: ReturnType<typeof installDom>
let frames: Map<number, FrameRequestCallback>
let frameId = 0
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]

beforeEach(() => {
  surface.props = null
  surface.presented = null
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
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
  shortcutPreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')

function pointer(type: string, x: number, y: number, target: Element) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}
async function flushFrames() {
  await act(async () => {
    for (let pass = 0; pass < 4 && frames.size > 0; pass++) {
      const batch = [...frames.values()]
      frames.clear()
      for (const callback of batch) callback(performance.now())
      for (let i = 0; i < 6; i++) await Promise.resolve()
    }
  })
}

function lNetwork(): Network {
  return {
    curveModes: { v0: 'straight', v1: 'straight', v2: 'straight' },
    vertices: [{ id: 'v0', x: 10, y: 0 }, { id: 'v1', x: 0, y: 0 }, { id: 'v2', x: 0, y: 10 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }],
    fillRule: 'evenodd',
  }
}

function doc117() {
  const doc = blank('117')
  doc.schemaVersion = 28
  doc.pages[0].background = '#ffffff'
  const frame = node('frame', -410, 358, 1922, 1080)
  frame.name = '117'; frame.clip = true; frame.fills = []
  const backdrop = node('frame', 0, 5, 1922, 1080)
  backdrop.name = '背景'; backdrop.opacity = .08; backdrop.fills = []
  const hero = node('rectangle', 271.5625, 140.987060546875, 1393, 762.82)
  hero.name = '主视觉'; hero.opacity = .4; hero.fills = [paint('#1a2b3c')]
  const group = node('group', 1120, 152, 238, 118)
  group.name = '组合 51'
  const target = node('vector', 36.861836659110395, 137.01489433223952, 10, 10)
  target.name = '矢量 5'
  target.fills = []
  target.network = lNetwork()
  target.strokes = [{
    id: 's0', paint: paint('#2b74ff'), width: 2, cap: 'butt', join: 'miter', miterLimit: 10,
    align: 'center', dash: '', visible: true,
  }]
  const unsupported = node('rectangle', 5000, 0, 10, 10)
  unsupported.effects = [effect('glass')]
  group.children = [target.id]
  frame.children = [backdrop.id, hero.id, group.id, unsupported.id]
  doc.nodes = Object.fromEntries([frame, backdrop, hero, group, target, unsupported].map(n => [n.id, n]))
  doc.pages[0].children = [frame.id]
  return { doc, frame, backdrop, hero, group, target, unsupported }
}

async function mount117(uiMode: 'figma' | 'sketch', zoom: number) {
  const fixture = doc117()
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  shortcutPreference.set(uiMode === 'figma' ? 'figma-like' : 'sketch-like')
  editor = new Editor(blank('117'))
  editor.load(fixture.doc)
  const centre = apply(worldMatrix(editor.state.doc, fixture.target.id), { x: 5, y: 5 })
  editor.set({ view: { zoom, x: 500 - centre.x * zoom, y: 400 - centre.y * zoom }, snap: false, snapPixels: false, pixelGrid: false, grid: false })
  editor.select([fixture.target.id])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  await flushFrames()
  return fixture
}

function targetCorners(id: string) {
  const transform = worldMatrix(editor.state.doc, id)
  return boxPoints({ x: 0, y: 0, width: 10, height: 10 }).map(point => apply(transform, point))
}
function screenPoint(point: { x: number; y: number }, view = editor.state.view) {
  return { x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y }
}
function turn(point: { x: number; y: number }, centre: { x: number; y: number }, degrees: number) {
  const radians = degrees * Math.PI / 180, cosine = Math.cos(radians), sine = Math.sin(radians)
  return {
    x: centre.x + (point.x - centre.x) * cosine - (point.y - centre.y) * sine,
    y: centre.y + (point.x - centre.x) * sine + (point.y - centre.y) * cosine,
  }
}
function polygonContains(element: Element, point: { x: number; y: number }) {
  const points = element.getAttribute('points')!.trim().split(/\s+/).map(pair => {
    const [x, y] = pair.split(',').map(Number)
    return { x, y }
  })
  return pointInContours(point, [points], 'nonzero')
}
function foregroundMatrix() {
  const follow = mount.querySelector<HTMLElement>('[data-testid="gesture-follow"]')
  if (!follow) return null
  for (const canvas of follow.querySelectorAll<HTMLCanvasElement>('canvas')) {
    const match = canvas.style.transform.match(/matrix\(([^)]+)\)/)
    if (match) return match[1].split(',').map(Number)
  }
  return null
}

test('#6434 Figma drag then outside-corner rotation keeps the selected vector, parents, geometry and undo', async () => {
  const fixture = await mount117('figma', 92.92)
  const initial = editor.state.doc
  const view = editor.state.view
  const beforeDrag = structuredClone(initial.nodes[fixture.target.id])
  const heroBefore = structuredClone(initial.nodes[fixture.hero.id])

  // Small drag inside the selected deep vector.
  await act(async () => pointer('pointerdown', 500, 400, host()))
  await act(async () => pointer('pointermove', 512, 408, host()))
  await flushFrames()
  await act(async () => pointer('pointerup', 512, 408, host()))
  await flushFrames()
  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(editor.parentMap().get(fixture.target.id)).toBe(fixture.group.id)
  expect(editor.parentMap().get(fixture.hero.id)).toBe(fixture.frame.id)
  expect(editor.state.doc.nodes[fixture.hero.id]).toEqual(heroBefore)
  const movedTransform = [...editor.state.doc.nodes[fixture.target.id].transform]
  expect(movedTransform[4]).toBeCloseTo(beforeDrag.transform[4] + 12 / view.zoom, 6)
  expect(movedTransform[5]).toBeCloseTo(beforeDrag.transform[5] + 8 / view.zoom, 6)

  // Pressing the exterior top-right rotation hotspot on the canvas surface must
  // rotate the selected vector instead of selecting/moving the overlapping hero.
  const topRight = screenPoint(targetCorners(fixture.target.id)[1], view)
  const start = { x: topRight.x + 26, y: topRight.y - 25 }
  await act(async () => pointer('pointerdown', start.x, start.y, host()))
  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(host().dataset.transformGesture).toBe('rotate')
  await act(async () => pointer('pointermove', start.x + 30, start.y - 70, host()))
  await flushFrames()
  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(editor.parentMap().get(fixture.target.id)).toBe(fixture.group.id)
  expect(editor.parentMap().get(fixture.hero.id)).toBe(fixture.frame.id)
  expect(editor.state.doc.nodes[fixture.hero.id]).toEqual(heroBefore)
  // Reclaimed Figma gesture-follow rotates its own bitmap and polygon without
  // double-drawing into editor.state.doc before release (#6521).
  const liveMatrix = foregroundMatrix()
  expect(liveMatrix).not.toBeNull()
  expect(liveMatrix!.slice(0, 4)).not.toEqual([1, 0, 0, 1])
  expect(mount.querySelector<SVGPolygonElement>('[data-testid="gesture-follow"] polygon')?.style.display).not.toBe('none')
  expect(outline()?.style.visibility).toBe('hidden')
  expect(editor.state.doc.nodes[fixture.target.id].transform).toEqual(movedTransform)
  await act(async () => pointer('pointerup', start.x + 30, start.y - 70, host()))
  await flushFrames()
  const committed = editor.state.doc.nodes[fixture.target.id]
  expect(committed.width).toBe(10)
  expect(committed.height).toBe(10)
  expect(committed.network).toEqual(beforeDrag.network)
  expect(committed.transform.slice(0, 4)).not.toEqual(movedTransform.slice(0, 4))
  expect(Math.hypot(committed.transform[0], committed.transform[1])).toBeCloseTo(1, 8)
  expect(committed.transform[0] * committed.transform[3] - committed.transform[1] * committed.transform[2]).toBeCloseTo(1, 8)
  expect(editor.undoLabel).toBe('旋转图层')
  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(editor.parentMap().get(fixture.hero.id)).toBe(fixture.frame.id)

  await act(async () => editor.undo())
  await flushFrames()
  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(editor.state.doc.nodes[fixture.target.id].transform).toEqual(movedTransform)
  expect(editor.parentMap().get(fixture.hero.id)).toBe(fixture.frame.id)
  await act(async () => editor.undo())
  await flushFrames()
  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(editor.state.doc).toEqual(initial)
  expect(editor.parentMap().get(fixture.target.id)).toBe(fixture.group.id)
  expect(editor.parentMap().get(fixture.hero.id)).toBe(fixture.frame.id)
})

test('#6451 Sketch stale CPU presentation keeps the held live pixels rotating with the selection chrome', async () => {
  const fixture = await mount117('sketch', 17.58)
  const initial = editor.state.doc
  const presentedAtStart = surface.presented
  const view = editor.state.view
  const heroBefore = structuredClone(initial.nodes[fixture.hero.id])

  // First drag commits live geometry while the CPU presentation stays stale.
  await act(async () => pointer('pointerdown', 500, 400, host()))
  await act(async () => pointer('pointermove', 545, 420, host()))
  await flushFrames()
  await act(async () => pointer('pointerup', 545, 420, host()))
  await flushFrames()
  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(editor.parentMap().get(fixture.target.id)).toBe(fixture.group.id)
  expect(surface.presented).toBe(presentedAtStart)
  expect(editor.state.doc).not.toBe(initial)
  const movedTransform = [...editor.state.doc.nodes[fixture.target.id].transform]
  expect(movedTransform[4]).toBeGreaterThan(initial.nodes[fixture.target.id].transform[4])
  expect(mount.querySelector('[data-testid="gesture-follow"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()
  expect(foregroundMatrix()?.slice(0, 4)).toEqual([1, 0, 0, 1])

  const topRight = screenPoint(targetCorners(fixture.target.id)[1], view)
  const start = { x: topRight.x + 20, y: topRight.y - 20 }
  const handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-1"]')!
  expect(handle).not.toBeNull()
  const liveCentre = screenPoint(apply(worldMatrix(editor.state.doc, fixture.target.id), { x: 5, y: 5 }), view)
  const end = turn(start, liveCentre, -10)
  const outlineBefore = outline()?.getAttribute('d')

  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  await flushFrames()
  expect(mount.querySelector('[data-testid="gesture-follow"]')).not.toBeNull()
  await act(async () => pointer('pointermove', end.x, end.y, host()))
  await flushFrames()

  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(editor.parentMap().get(fixture.target.id)).toBe(fixture.group.id)
  expect(editor.state.doc.nodes[fixture.hero.id]).toEqual(heroBefore)
  expect(editor.parentMap().get(fixture.hero.id)).toBe(fixture.frame.id)
  const rotated = editor.state.doc.nodes[fixture.target.id]
  expect(rotated.width).toBe(10)
  expect(rotated.height).toBe(10)
  expect(rotated.network).toEqual(initial.nodes[fixture.target.id].network)
  expect(rotated.transform.slice(0, 4)).not.toEqual(movedTransform.slice(0, 4))
  expect(Math.hypot(rotated.transform[0], rotated.transform[1])).toBeCloseTo(1, 8)
  expect(rotated.transform[0] * rotated.transform[3] - rotated.transform[1] * rotated.transform[2]).toBeCloseTo(1, 8)
  // The held live-pixel snapshot must stay mounted and rotate with the selection,
  // never dropping back to the stale pre-drag CPU frame.
  expect(mount.querySelector('[data-testid="gesture-follow"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="rotation-source-preview"]')).toBeNull()
  expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()
  const matrix = foregroundMatrix()
  expect(matrix).not.toBeNull()
  expect(matrix!.slice(0, 4)).not.toEqual([1, 0, 0, 1])
  expect(Math.atan2(matrix![1], matrix![0])).toBeCloseTo(Math.atan2(rotated.transform[1], rotated.transform[0]), 5)
  expect(outline()?.getAttribute('d')).not.toBe(outlineBefore)

  await act(async () => pointer('pointerup', end.x, end.y, host()))
  await flushFrames()
  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(editor.parentMap().get(fixture.target.id)).toBe(fixture.group.id)
  expect(editor.undoLabel).toBe('旋转图层')

  await act(async () => editor.undo())
  await flushFrames()
  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(editor.state.doc.nodes[fixture.target.id].transform).toEqual(movedTransform)
  expect(editor.parentMap().get(fixture.hero.id)).toBe(fixture.frame.id)
  await act(async () => editor.undo())
  await flushFrames()
  expect(editor.state.selection).toEqual([fixture.target.id])
  expect(editor.state.doc).toEqual(initial)
  expect(editor.parentMap().get(fixture.target.id)).toBe(fixture.group.id)
  expect(editor.parentMap().get(fixture.hero.id)).toBe(fixture.frame.id)
})
