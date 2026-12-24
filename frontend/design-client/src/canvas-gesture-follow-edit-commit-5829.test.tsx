// Mounted production Canvas + real Editor/WASM regression for #5829.
// After a CPU drag release the gesture-follow overlay holds until the exact
// frame of the committed document presents. A later edit commit (arrow-key
// nudge) supersedes that wait: the overlay must keep holding only until the
// live document's exact frame presents, instead of staying frozen on the
// dragged bitmap until the 20 s CPU hold timeout. Only the render-device
// boundary is doubled; no real-GPU Electron or pixel-quality claim.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'

const surface = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  stale: null as DesignDocument | null,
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
      // The slow CPU reference frame already in flight when the pointer lifts:
      // it still describes the pre-drag revision and never presents as doc1.
      emit(surface.stale ?? undefined)
      surface.present = (document: DesignDocument) => emit(document)
    }, [])
    return <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary">
      <canvas width={1000} height={800} />
    </div>
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(async () => {
  surface.props = null
  surface.stale = null
  surface.present = null
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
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
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  // The gesture-follow capture needs a 2D context; jsdom has none. The stub
  // records nothing: bounds and geometry stay pure document math.
  const context2d = ((kind: string) => kind !== '2d' ? null : {
    scale() {}, drawImage() {}, clearRect() {}, setTransform() {}, fillRect() {}, putImageData() {},
    getImageData(x: number, y: number, width: number, height: number) {
      return { data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' } as ImageData
    },
  } as unknown as CanvasRenderingContext2D) as unknown as HTMLCanvasElement['getContext']
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(context2d)
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', sketchAppearance: 'light', sketchCanvas: 'light' })
  editor = new Editor(blank('Gesture follow edit commit 5829'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); interfacePreference.reset()
  document.body.replaceChildren(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const followLayer = () => mount.querySelector('[data-testid="gesture-follow"]')
const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}
function key(value: string, options: KeyboardEventInit = {}, type = 'keydown', target: EventTarget = host()) {
  const event = new KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event); return event
}
async function renderWithRectangle() {
  const doc = blank('Gesture follow 5829')
  const shape = node('rectangle', 200, 200, 100, 80)
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  // The presented reference frame lags the live document by one revision, as
  // on a large CPU document whose exact frame takes longer than the next edit.
  surface.stale = structuredClone(doc)
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  host().focus()
  return { doc, shape }
}

test('an edit commit after drag release re-targets the held overlay to the live document (#5829)', async () => {
  const { doc, shape } = await renderWithRectangle()
  expect(followLayer()).toBeNull()
  await act(async () => pointer('pointerdown', 250, 240))
  await act(async () => pointer('pointermove', 300, 240))
  await act(async () => pointer('pointerup', 300, 240))
  const doc1 = editor.state.doc
  expect(doc1).not.toBe(doc)
  expect(doc1.nodes[shape.id].transform[4]).toBeCloseTo(250, 6)
  // Released into the commit hold: the overlay covers the dragged crop and the
  // live selection outline stays concealed until exact pixels replace it.
  expect(followLayer()).not.toBeNull()
  expect(outline()).not.toBeNull()
  expect(outline()!.style.visibility).toBe('hidden')

  // The next edit (arrow-key nudge, as in the issue) commits doc2 while the
  // hold still waits for doc1. The overlay must keep holding — dropping it
  // here would expose the hole before any exact frame replaces the bitmap.
  await act(async () => { key('ArrowRight'); key('ArrowRight', {}, 'keyup') })
  const doc2 = editor.state.doc
  expect(doc2).not.toBe(doc1)
  expect(doc2.nodes[shape.id].transform[4]).toBeCloseTo(251, 6)
  expect(followLayer()).not.toBeNull()
  expect(outline()!.style.visibility).toBe('hidden')

  // The stale in-flight frame of the superseded revision must not release it.
  await act(async () => surface.present!(surface.stale!))
  expect(editor.state.doc).toBe(doc2)
  expect(followLayer()).not.toBeNull()

  // The exact frame of the live document presents: the hold must end now,
  // uncover the canvas and restore the selection outline.
  await act(async () => surface.present!(doc2))
  expect(editor.state.doc).toBe(doc2)
  expect(followLayer()).toBeNull()
  expect(outline()!.style.visibility).not.toBe('hidden')
})

test('the commit hold still releases on the exact frame of the document it waits for', async () => {
  const { doc, shape } = await renderWithRectangle()
  await act(async () => pointer('pointerdown', 250, 240))
  await act(async () => pointer('pointermove', 300, 240))
  await act(async () => pointer('pointerup', 300, 240))
  const doc1 = editor.state.doc
  expect(doc1).not.toBe(doc)
  expect(doc1.nodes[shape.id].transform[4]).toBeCloseTo(250, 6)
  expect(followLayer()).not.toBeNull()
  expect(outline()!.style.visibility).toBe('hidden')
  // No further edit: the committed document's exact frame presents and
  // replaces the preview without any timeout.
  await act(async () => surface.present!(doc1))
  expect(followLayer()).toBeNull()
  expect(outline()!.style.visibility).not.toBe('hidden')
})
