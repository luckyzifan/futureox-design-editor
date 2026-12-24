// Mounted Canvas + real Editor/WASM regressions for #6357 and #6361.
// Only the render-device boundary is doubled; no Electron, GPU or pixel claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { apply, multiply, pointInContours, rotate, translate, worldMatrix } from './geometry'
import { selectionMemberCorners } from './selection-outline'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect, useRef } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      const presented = useRef(false)
      useLayoutEffect(() => {
        if (presented.current) return
        presented.current = true
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false, computeBackend: 'cpu', preview: false })
      }, [props])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let frames: Map<number, FrameRequestCallback>
let root: Root
let mount: HTMLDivElement
let editor: Editor

beforeEach(() => {
  const installed = installCanvasGestureDom()
  dom = installed.dom
  frames = installed.frames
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const stage = () => mount.querySelector<SVGElement>('svg.stage')!

function pointer(type: string, x: number, y: number, target: Element, options: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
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

function vectorFixture(angle: number, mirrored: boolean): { doc: DesignDocument; targetId: string } {
  const doc = blank('117')
  doc.schemaVersion = 28
  doc.pages[0].background = '#ffffff'
  const frame = node('frame', -10, 0, 1922, 1080)
  frame.name = '117'
  frame.clip = true
  frame.fills = []
  const group = node('group', 1120, 152, 238, 118)
  group.name = '组合 51'
  const target = node('vector', 0, 0, 10, 12.8125)
  target.name = '矢量 6'
  target.fills = []
  target.network = {
    curveModes: { v0: 'straight', v1: 'straight', v2: 'straight' },
    vertices: [
      { id: 'v0', x: 10, y: 0 },
      { id: 'v1', x: 0, y: 0 },
      { id: 'v2', x: 0, y: 12.8125 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
    ],
    fillRule: 'evenodd',
  }
  target.strokes = [{
    id: 's0', paint: paint('#2b74ff', 'solid'), width: 2, cap: 'butt', join: 'miter', miterLimit: 10,
    align: 'center', dash: '', visible: true,
  }]
  target.transform = multiply(translate(5, 5), multiply(rotate(angle), mirrored ? [1, 0, 0, -1, 0, 0] : [1, 0, 0, 1, 0, 0]))
  group.children = [target.id]
  frame.children = [group.id]
  doc.nodes = { [frame.id]: frame, [group.id]: group, [target.id]: target }
  doc.pages[0].children = [frame.id]
  return { doc, targetId: target.id }
}

async function mountFixture(uiMode: 'figma' | 'sketch', angle: number, mirrored: boolean, view: { zoom: number; x: number; y: number }, snapPixels = true) {
  const fixture = vectorFixture(angle, mirrored)
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  shortcutPreference.set(uiMode === 'figma' ? 'figma-like' : 'sketch-like')
  editor = new Editor(blank('117'))
  editor.load(fixture.doc)
  editor.set({ view, snap: false, snapPixels, pixelGrid: false, grid: false })
  editor.select([fixture.targetId])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  await flushFrames()
  return fixture
}

test('#6361 Sketch dragging a selected vector stroke body between corner handles moves instead of resizing width', async () => {
  const fixture = vectorFixture(14.77, true)
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('sketch-like')
  editor = new Editor(blank('117'))
  editor.load(fixture.doc)
  const zoom = 63.75
  const matrix = worldMatrix(editor.state.doc, fixture.targetId)
  const center = apply(matrix, { x: 5, y: 6.40625 })
  const view = { zoom, x: 500 - center.x * zoom, y: 400 - center.y * zoom }
  editor.set({ view, snap: false, snapPixels: true, pixelGrid: false, grid: false })
  editor.select([fixture.targetId])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  await flushFrames()
  const before = structuredClone(editor.state.doc)
  const nodeBefore = before.nodes[fixture.targetId]
  const leftEdgePoint = (y: number) => {
    const world = apply(matrix, { x: 0, y })
    return { x: world.x * zoom + view.x, y: world.y * zoom + view.y }
  }

  for (const [label, localY, targetSelector] of [
    ['edge line', 4, '[data-testid="resize-edge-3"]'],
    ['edge midpoint handle', 6.40625, '[data-testid="resize-7"]'],
  ] as const) {
    const p = leftEdgePoint(localY)
    const target = mount.querySelector<SVGElement>(targetSelector)
    expect(target, `${label} hit target`).not.toBeNull()
    if (label === 'edge line') {
      const x1 = Number(target!.getAttribute('x1')), y1 = Number(target!.getAttribute('y1'))
      const x2 = Number(target!.getAttribute('x2')), y2 = Number(target!.getAttribute('y2'))
      const cross = (p.x - x1) * (y2 - y1) - (p.y - y1) * (x2 - x1)
      expect(Math.abs(cross) / Math.hypot(x2 - x1, y2 - y1)).toBeLessThan(0.05)
    }
    await act(async () => pointer('pointerdown', p.x, p.y, target!))
    await act(async () => pointer('pointermove', p.x + 45, p.y, host()))
    await flushFrames()
    await act(async () => pointer('pointerup', p.x + 45, p.y, host()))
    await flushFrames()
    const after = editor.state.doc.nodes[fixture.targetId]
    expect(after.width, `${label} width`).toBe(10)
    expect(after.height, `${label} height`).toBe(12.8125)
    expect(after.network, `${label} network`).toEqual(nodeBefore.network)
    expect(after.transform.slice(0, 4), `${label} rotation`).toEqual(nodeBefore.transform.slice(0, 4))
    expect(after.transform[4], `${label} moved x`).toBeGreaterThan(nodeBefore.transform[4])
    expect(editor.undoLabel).toBe('移动图层')
    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[fixture.targetId]).toEqual(nodeBefore)
    // Re-render after undo so the next iteration reads fresh handles.
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
  }
})

test('#6361 control: Sketch edge resize where no stroke is painted and Figma stroke-edge resize still resize', async () => {
  for (const [uiMode, edge, point] of [
    ['sketch', 'resize-edge-1', { x: 10, y: 4 }],
    ['figma', 'resize-edge-3', { x: 0, y: 4 }],
  ] as const) {
    const fixture = vectorFixture(14.77, true)
    interfacePreference.set({ uiMode, locale: 'zh-CN' })
    shortcutPreference.set(uiMode === 'figma' ? 'figma-like' : 'sketch-like')
    editor = new Editor(blank('117'))
    editor.load(fixture.doc)
    const zoom = 63.75
    const matrix = worldMatrix(editor.state.doc, fixture.targetId)
    const center = apply(matrix, { x: 5, y: 6.40625 })
    const view = { zoom, x: 500 - center.x * zoom, y: 400 - center.y * zoom }
    editor.set({ view, snap: false, snapPixels: true, pixelGrid: false, grid: false })
    editor.select([fixture.targetId])
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    await flushFrames()
    const before = editor.state.doc.nodes[fixture.targetId]
    const world = apply(matrix, point)
    const p = { x: world.x * zoom + view.x, y: world.y * zoom + view.y }
    const target = mount.querySelector<SVGElement>(`[data-testid="${edge}"]`)!
    await act(async () => pointer('pointerdown', p.x, p.y, target))
    await act(async () => pointer('pointermove', p.x + 45, p.y, host()))
    await flushFrames()
    await act(async () => pointer('pointerup', p.x + 45, p.y, host()))
    await flushFrames()
    const after = editor.state.doc.nodes[fixture.targetId]
    expect(after.width).not.toBeCloseTo(before.width, 5)
    expect(after.height).toBeCloseTo(before.height, 5)
    expect(after.transform.slice(0, 4)).toEqual(before.transform.slice(0, 4))
    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[fixture.targetId]).toEqual(before)
    await act(async () => root.unmount())
    root = createRoot(mount)
    editor.dispose()
  }
})

test('#6357 Figma rotating from just outside the top-right corner rotates only and preserves exact width/network path with undo', async () => {
  const fixture = vectorFixture(11.669, true)
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  editor = new Editor(blank('117'))
  editor.load(fixture.doc)
  const zoom = 63.75
  const matrix = worldMatrix(editor.state.doc, fixture.targetId)
  const corners = selectionMemberCorners(editor.state.doc, fixture.targetId, matrix)!
  const corner = corners.reduce((best, p) => p.x - p.y > best.x - best.y ? p : best, corners[0]!)
  const view = { zoom, x: 720 - corner.x * zoom, y: 160 - corner.y * zoom }
  editor.set({ view, snap: false, snapPixels: true, pixelGrid: false, grid: false })
  editor.select([fixture.targetId])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  await flushFrames()
  const before = structuredClone(editor.state.doc)
  const nodeBefore = before.nodes[fixture.targetId]
  const screenCorners = corners.map(p => ({ x: p.x * zoom + view.x, y: p.y * zoom + view.y }))
  const start = { x: screenCorners.find((p, i) => corners[i] === corner)!.x + 26, y: screenCorners.find((p, i) => corners[i] === corner)!.y - 25 }
  const rotate = mount.querySelector<SVGPolygonElement>('[data-testid^="rotate-corner-"]')!
  // Locate the rotate polygon that actually contains the outside-corner point.
  const hitRotate = [...mount.querySelectorAll<SVGPolygonElement>('[data-testid^="rotate-corner-"]')].find(poly => {
    const pts = poly.getAttribute('points')!.trim().split(/\s+/).map(pair => {
      const [x, y] = pair.split(',').map(Number)
      return { x, y }
    })
    return pointInContours(start, [pts], 'nonzero')
  })
  expect(hitRotate ?? rotate).not.toBeNull()

  // Real-browser target first: the SVG rotation hotspot keeps pure rotation.
  await act(async () => pointer('pointerdown', start.x, start.y, hitRotate ?? rotate))
  await act(async () => pointer('pointermove', start.x + 110, start.y + 70, host()))
  await flushFrames()
  await act(async () => pointer('pointerup', start.x + 110, start.y + 70, host()))
  await flushFrames()
  let after = editor.state.doc.nodes[fixture.targetId]
  expect(after.width).toBe(nodeBefore.width)
  expect(after.height).toBe(nodeBefore.height)
  expect(after.network).toEqual(nodeBefore.network)
  expect(after.transform.slice(0, 4)).not.toEqual(nodeBefore.transform.slice(0, 4))
  expect(Math.hypot(after.transform[0], after.transform[1])).toBeCloseTo(1, 8)
  expect(after.transform[0] * after.transform[3] - after.transform[1] * after.transform[2])
    .toBeCloseTo(nodeBefore.transform[0] * nodeBefore.transform[3] - nodeBefore.transform[1] * nodeBefore.transform[2], 8)
  expect(editor.undoLabel).toBe('旋转图层')
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[fixture.targetId]).toEqual(nodeBefore)

  // Canvas surface fallback: the same outside-corner press resolves the rotate
  // hotspot from geometry instead of turning into a translation.
  await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
  const targetSurface = hitRotate ? host() : stage()
  await act(async () => pointer('pointerdown', start.x, start.y, targetSurface))
  await act(async () => pointer('pointermove', start.x + 110, start.y + 70, host()))
  await flushFrames()
  await act(async () => pointer('pointerup', start.x + 110, start.y + 70, host()))
  await flushFrames()
  after = editor.state.doc.nodes[fixture.targetId]
  expect(after.width).toBe(nodeBefore.width)
  expect(after.height).toBe(nodeBefore.height)
  expect(after.network).toEqual(nodeBefore.network)
  expect(after.transform.slice(0, 4)).not.toEqual(nodeBefore.transform.slice(0, 4))
  expect(editor.undoLabel).toBe('旋转图层')
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[fixture.targetId]).toEqual(nodeBefore)
})
