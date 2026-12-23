// Mounted production Canvas + Inspector + real Editor/WASM regression for #5698.
// The render-device boundary retains the pre-drag CPU picture (as the Linux
// reference renderer does after a retained-pressure refusal at 9340% zoom);
// no real-GPU Electron or pixel-quality claim is made.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'
import { interfacePreference } from './interface-preference'
import { defaultColorSettings } from './color'

const surface = vi.hoisted(() => ({ document: null as DesignDocument | null }))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        const retained = surface.document ??= props.document
        props.onPresentation?.({
          ...props,
          document: retained,
          view: props.view,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
          computeBackend: 'cpu',
          // The retained cached picture belongs to an older document/view.
          preview: true,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div className="kernel-presentation" data-presentation-ready="false" data-testid="surface-boundary" />
    },
  }
})

const ZOOM = 93.4, LEFT = 300, TOP = 100
let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number

beforeEach(() => {
  surface.document = null
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux' })
  frames = new Map(); frameId = 0
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value },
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
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor = new Editor(blank('Extreme zoom 5698'))
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const pointer = (type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host()) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
}
async function flushFrames() {
  await act(async () => {
    for (let pass = 0; pass < 8; pass++) {
      const pending = [...frames.entries()]
      if (!pending.length) break
      frames.clear()
      for (const [, fn] of pending) fn(performance.now())
      for (let i = 0; i < 4; i++) await Promise.resolve()
    }
  })
}
const inputValue = (label: string) => mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.value
const outlinePath = () => mount.querySelector<SVGPathElement>('[data-testid="canvas-selection-outline"]')!
function outlineStart() {
  const match = /M([-\d.]+) ([-\d.]+)/.exec(outlinePath().getAttribute('d') || '')
  expect(match).not.toBeNull()
  return { x: Number(match![1]), y: Number(match![2]) }
}
function viewFor(zoom: number, x: number, y: number, left: number, top: number) {
  return { zoom, x: left - x * zoom, y: top - y * zoom }
}

async function setup() {
  const group = node('group', 0, 0, 10, 10)
  group.name = '组合 51'
  const vec = node('vector', 0, 0, 10, 10)
  vec.name = '矢量 1'
  vec.transform = [1, 0, 0, 1, 1120, 152]
  group.children = [vec.id]
  const doc = blank('Extreme zoom 5698')
  doc.schemaVersion = 3
  doc.rasterProfile = 'figma'
  // Disable the editable SVG fallback so the retained CPU picture is the only
  // presentation, as on the live Linux reference surface.
  doc.colorManagement = defaultColorSettings()
  doc.nodes = { [group.id]: group, [vec.id]: vec }
  doc.pages[0].children = [group.id]
  editor.load(doc)
  editor.set({ view: viewFor(ZOOM, 1120, 152, LEFT, TOP), snap: true, snapPixels: true, pixelGrid: false })
  editor.select([vec.id])
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Canvas editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
  return { vec }
}

async function drag(from: { x: number; y: number }, to: { x: number; y: number }) {
  await act(async () => pointer('pointerdown', from.x, from.y))
  await act(async () => pointer('pointermove', to.x, to.y))
  await flushFrames()
  await act(async () => pointer('pointerup', to.x, to.y))
  await flushFrames()
}

test('extreme-zoom retained CPU picture keeps drag chrome, inspector, rotation and undo on the live document (#5698)', async () => {
  const { vec } = await setup()
  expect(inputValue('X')).toBe('1120')
  expect(inputValue('Y')).toBe('152')
  expect(outlineStart()).toEqual({ x: LEFT, y: TOP })

  // Drag 1: 60 CSS px at 9340% snaps to 82/128 = 0.640625 document units.
  const center = { x: LEFT + 10 * ZOOM / 2, y: TOP + 10 * ZOOM / 2 }
  await act(async () => pointer('pointerdown', center.x, center.y))
  await act(async () => pointer('pointermove', center.x + 60, center.y + 60))
  await flushFrames()
  const firstMid = editor.state.doc.nodes[vec.id].transform
  expect(firstMid[4]).toBeCloseTo(1120.640625, 6)
  expect(firstMid[5]).toBeCloseTo(152.640625, 6)
  const movedOutline = outlineStart()
  expect(movedOutline.x).toBeGreaterThan(LEFT + 50)
  expect(movedOutline.y).toBeGreaterThan(TOP + 50)
  expect(outlinePath().style.visibility).toBe('')
  await act(async () => pointer('pointerup', center.x + 60, center.y + 60))
  await flushFrames()
  expect(editor.state.version).toBe(2)
  // Inspector updates immediately after the first committed drag.
  expect(inputValue('X')).toBe('1120.64')
  expect(inputValue('Y')).toBe('152.64')
  const afterFirstDrag = outlineStart()

  // Drag 2 moves to 1121.28125/153.28125 and the outline follows again.
  await drag({ x: center.x + 60, y: center.y + 60 }, { x: center.x + 120, y: center.y + 120 })
  expect(editor.state.doc.nodes[vec.id].transform[4]).toBeCloseTo(1121.28125, 6)
  expect(inputValue('X')).toBe('1121.28')
  expect(inputValue('Y')).toBe('153.28')
  expect(outlineStart().x).toBeGreaterThan(afterFirstDrag.x)
  expect(outlineStart().y).toBeGreaterThan(afterFirstDrag.y)

  // Rotate with the published handle: the angle field tracks live and commit.
  const rotate = mount.querySelector<SVGElement>('[data-testid="rotate-corner-0"]')!
  const points = (rotate.getAttribute('points') || '').split(' ').map(v => v.split(',').map(Number))
  const xs = points.map(p => p[0]), ys = points.map(p => p[1])
  const rotateStart = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
  const live = editor.state.doc.nodes[vec.id].transform
  const rotationCenter = { x: (live[4] + 5) * ZOOM + LEFT - 1120 * ZOOM, y: (live[5] + 5) * ZOOM + TOP - 152 * ZOOM }
  const turn = (point: { x: number; y: number }, degrees: number) => {
    const rad = degrees * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad)
    return {
      x: rotationCenter.x + (point.x - rotationCenter.x) * c - (point.y - rotationCenter.y) * s,
      y: rotationCenter.y + (point.x - rotationCenter.x) * s + (point.y - rotationCenter.y) * c,
    }
  }
  await act(async () => pointer('pointerdown', rotateStart.x, rotateStart.y, {}, rotate))
  const rotatedPoint = turn(rotateStart, -15)
  await act(async () => pointer('pointermove', rotatedPoint.x, rotatedPoint.y))
  await flushFrames()
  const angleWhileRotating = inputValue('旋转 °')
  expect(Number(angleWhileRotating)).toBeCloseTo(15, 1)
  await act(async () => pointer('pointerup', rotatedPoint.x, rotatedPoint.y))
  await flushFrames()
  expect(Number(inputValue('旋转 °'))).toBeCloseTo(15, 1)

  // Drag 3 then undo three times: history removes drag 3, rotation, drag 2,
  // leaving drag 1 with matching document, inspector and outline.
  const rotatedCenter = turn(center, -15)
  await drag(rotatedCenter, { x: rotatedCenter.x + 60, y: rotatedCenter.y + 60 })
  const beforeUndos = editor.state.version
  await act(async () => { editor.undo(); editor.undo(); editor.undo() })
  await flushFrames()
  expect(editor.state.version).toBe(beforeUndos + 3)
  expect(editor.state.doc.nodes[vec.id].transform.slice(4)).toEqual([1120.640625, 152.640625])
  expect(Number(inputValue('旋转 °'))).toBe(0)
  expect(inputValue('X')).toBe('1120.64')
  expect(inputValue('Y')).toBe('152.64')
  expect(outlineStart()).toEqual(afterFirstDrag)
  expect(outlinePath().style.visibility).toBe('')
})
