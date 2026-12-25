// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, type DesignDocument } from './model'

const surface = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      surface.props = props
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
          computeBackend: 'cpu',
          preview: false,
          gpuOverlay: false,
        })
      }, [])
      return (
        <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary">
          <canvas width={1000} height={800} />
        </div>
      )
    },
  }
})

let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined
let frames: Map<number, FrameRequestCallback>
let frameId = 0

beforeEach(() => {
  surface.props = null
  frames = new Map()
  frameId = 0
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', sketchAppearance: 'light', sketchCanvas: 'light' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(globalThis as { devicePixelRatio?: number }).devicePixelRatio = 1
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((fn: FrameRequestCallback) => {
    frames.set(++frameId, fn)
    return frameId
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
    frames.delete(id)
  })
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.hasPointerCapture = () => false
  HTMLElement.prototype.releasePointerCapture = () => {}
  window.matchMedia = () => ({ matches: false, media: '', onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })
  const ctx2d = {
    scale() {}, drawImage() {}, clearRect() {}, setTransform() {}, fillRect() {}, putImageData() {},
    getImageData(_x: number, _y: number, width: number, height: number) {
      return { data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' } as ImageData
    },
  } as unknown as CanvasRenderingContext2D
  const getContextMock = ((kind: string) => (kind === '2d' ? ctx2d : null)) as unknown as HTMLCanvasElement['getContext']
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContextMock)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  mount?.remove()
  mount = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function pointer(type: string, x: number, y: number, target: Element, pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
  })
  target.dispatchEvent(event)
}

async function flushFrames() {
  await act(async () => {
    const pending = [...frames.entries()]
    frames.clear()
    for (const [, fn] of pending) fn(performance.now())
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

test('#6752 CPU resize of top-level minWidth Auto Layout frame does not mount stretched gesture-follow bitmap and honors minWidth during drag', async () => {
  const doc: DesignDocument = blank('cpu-resize-minwidth')
  doc.schemaVersion = 42
  doc.pages[0].background = '#ffffff'
  const frame = node('frame', 100, 100, 200, 100)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10], gap: 8 }
  frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', minWidth: 180 }
  const child = node('rectangle', 10, 10, 80, 40)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]

  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 } })
  editor.select([frame.id])

  await act(async () => {
    root?.render(<Canvas editor={editor!} />)
  })
  await flushFrames()

  const host = mount?.querySelector<HTMLElement>('[data-testid="canvas"]')
  const rightEdge = mount?.querySelector<SVGLineElement>('[data-testid="resize-edge-1"]')
  expect(host).not.toBeNull()
  expect(rightEdge).not.toBeNull()
  if (!host || !rightEdge) return

  // Right-edge midpoint of frame (100..300, 100..200) is at (300, 150).
  // Drag left to x=150 (attempting width=50px < minWidth=180px).
  await act(async () => {
    pointer('pointerdown', 300, 150, rightEdge)
  })
  await act(async () => {
    pointer('pointermove', 150, 150, host)
  })
  await flushFrames()

  // Static bitmap gesture-follow must NOT mount for resize, and live layout width stays clamped at 180px.
  expect(mount?.querySelector('[data-testid="gesture-follow"]')).toBeNull()
  expect(editor.state.doc.nodes[frame.id].width).toBeCloseTo(180, 6)

  await act(async () => {
    pointer('pointerup', 150, 150, host)
  })
  await flushFrames()

  expect(editor.state.doc.nodes[frame.id].width).toBeCloseTo(180, 6)
})
