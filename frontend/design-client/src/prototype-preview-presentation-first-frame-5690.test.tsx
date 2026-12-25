// Mounted Figma prototype preview/presentation first-frame regressions for #5690.
// Real PrototypePlayer + KernelSurface + ReferenceSurface + KernelClient +
// production render-worker + production WASM execute in-process. Only the
// browser Worker transport, layout rects and 2D pixel sink are doubled; no
// Electron window, GPU adapter or physical presentation claim is made.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, type DesignDocument } from './model'
import { installDom, installTestGlobals } from './test-dom'

vi.mock('./kernel/client', async (original) => {
  const actual = await original<typeof import('./kernel/client')>()
  return {
    ...actual,
    backendPreference: () => 'cpu',
    renderExecutionPolicy: { ...actual.renderExecutionPolicy, cpuOnly: true },
  }
})

const fontBytes = new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))

type CapturedFrame = { width: number; height: number; data: Uint8ClampedArray }
type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number; x: number; y: number; toJSON(): unknown }

const pixels: CapturedFrame[] = []
const sharedScope: any = { postMessage: () => {} }
let activeWorker: BridgeWorker | undefined
const requestOwners = new Map<number, BridgeWorker>()
let booted: Promise<any> | undefined
let prepPort: MessagePort | undefined
let heldRender: { event: MessageEvent; release: () => void } | undefined
let holdNextRender = false

function rect(left: number, top: number, right: number, bottom: number): Rect {
  return { left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }
}

function bootWorker() {
  if (booted) return booted
  // The worker module is shared only by this in-process test bridge. A second
  // client can send a module warm-up while a prior frame is in flight; do not
  // route that frame's reply to the most recent sender.
  sharedScope.postMessage = (data: unknown) => {
    const message = data as { id?: number; buffer?: unknown; error?: unknown }
    const owner = message.id === undefined ? activeWorker : requestOwners.get(message.id)
    if (message.id !== undefined && (message.buffer !== undefined || message.error !== undefined))
      requestOwners.delete(message.id)
    if (owner && !owner.terminated) owner.onmessage?.({ data })
  }
  booted = (async () => {
    const preparationScope: any = {}
    installTestGlobals({ self: preparationScope })
    await import('./kernel/preparation-worker')
    const pair = new MessageChannel()
    prepPort = pair.port2
    preparationScope.onmessage({ data: { port: pair.port2 } })
    const original = pair.port2.onmessage!
    pair.port2.onmessage = function (this: MessagePort, event: MessageEvent) {
      if (holdNextRender && event.data?.method === 'render_cpu_frame') {
        holdNextRender = false
        const held = event
        heldRender = { event: held, release: () => original.call(pair.port2, held) }
        return
      }
      original.call(pair.port2, event)
    }
    installTestGlobals({ self: sharedScope })
    await import('./kernel/render-worker')
    sharedScope.onmessage({ data: { command: 'prepare-port', port: pair.port1 } })
    return sharedScope
  })()
  return booted
}

class BridgeWorker {
  onmessage?: (event: { data: unknown }) => void
  onerror?: (event: { message?: string }) => void
  onmessageerror?: () => void
  terminated = false
  postMessage(data: unknown) {
    if (this.terminated) return
    activeWorker = this
    const requestId = (data as { id?: number } | null)?.id
    if (requestId !== undefined) requestOwners.set(requestId, this)
    const command = (data as { command?: string } | null)?.command
    void bootWorker().then(() => {
      sharedScope.onmessage?.({ data })
      if (command === 'cancel-preview' && heldRender) {
        const cancellation = (heldRender.event.data as { cancellation?: unknown })?.cancellation
        if (typeof SharedArrayBuffer !== 'undefined' && cancellation instanceof SharedArrayBuffer &&
            Atomics.load(new Int32Array(cancellation), 0) !== 0) {
          const held = heldRender
          heldRender = undefined
          held.release()
        }
      }
    }).catch(error => { this.onerror?.({ message: String(error) }) })
  }
  terminate() {
    this.terminated = true
    for (const [id, owner] of requestOwners) if (owner === this) requestOwners.delete(id)
  }
}

let root: Root | undefined
let ownerDocument: Document | undefined
let closeWindow: (() => void) | undefined

function mountDom(width: number, height: number, initialStage: Rect, initialCanvas: Rect) {
  const dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLSelectElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent',
    'localStorage', 'sessionStorage',
  ], '<!doctype html><html><body><div id="root"></div></body></html>', 'https://design.invalid/')
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: height })
  Object.defineProperty(dom.window, 'devicePixelRatio', { configurable: true, value: 1 })
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    self: sharedScope,
    Worker: BridgeWorker,
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    fetch: async (input: unknown) => {
      if (String(input).includes('NotoSansSC')) return new Response(fontBytes)
      throw new Error(`Unexpected fetch ${String(input)}`)
    },
    ImageData: class {
      constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
    },
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  let stage = initialStage
  let canvas = initialCanvas
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    const element = this as HTMLElement
    if (element.classList?.contains('prototype-present-stage-viewport')) return stage as unknown as DOMRect
    if (element.classList?.contains('canvas-workspace')) return canvas as unknown as DOMRect
    return rect(0, 0, width, height) as unknown as DOMRect
  }
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return width } })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return height } })
  dom.window.HTMLCanvasElement.prototype.getContext = function () {
    return {
      putImageData: (image: ImageData) => {
        pixels.push({ width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) })
      },
      drawImage() {},
      clearRect() {},
    } as unknown as CanvasRenderingContext2D
  }
  const host = dom.window.document.getElementById('root')!
  ownerDocument = dom.window.document
  closeWindow = () => dom.window.close()
  root = createRoot(host)
  return {
    dom,
    host,
    resizeStage: (next: Rect) => { stage = next },
    resizeCanvas: (next: Rect) => { canvas = next },
  }
}

function frame117Document() {
  const doc = blank('117')
  doc.schemaVersion = 39
  const frame = node('frame', -410, 358, 1922, 1080)
  frame.name = '117'
  frame.clip = true
  frame.fills = [paint('#0f172a')]
  const dashboard = node('rectangle', 80, 80, 900, 300)
  dashboard.name = '仪表板'
  dashboard.fills = [paint('#1e293b')]
  const rectangle5 = node('rectangle', 1060, 120, 620, 360)
  rectangle5.name = '矩形 5'
  rectangle5.fills = [paint('#dc2626')]
  frame.children = [dashboard.id, rectangle5.id]
  doc.nodes[frame.id] = frame
  doc.nodes[dashboard.id] = dashboard
  doc.nodes[rectangle5.id] = rectangle5
  doc.pages[0].children = [frame.id]
  return { doc, frame }
}

function expectFrame117Pixels(frame: CapturedFrame | undefined) {
  expect(frame).toBeDefined()
  const { width, height, data } = frame!
  expect(width).toBeGreaterThan(0)
  expect(height).toBeGreaterThan(0)
  let opaque = 0
  let dark = 0
  let red = 0
  for (let index = 0; index < data.length; index += 4) {
    const r = data[index], g = data[index + 1], b = data[index + 2], a = data[index + 3]
    if (a === 255) opaque++
    if (a === 255 && r < 50 && g < 60 && b < 90) dark++
    if (a === 255 && r > 150 && g < 90 && b < 90) red++
  }
  expect(opaque).toBe(width * height)
  expect(dark).toBeGreaterThan(width * height * 0.25)
  expect(red).toBeGreaterThan(100)
}

function surfaceClientCount(): number { return activeWorker ? 1 : 0 }

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  ownerDocument = undefined
  closeWindow?.()
  closeWindow = undefined
  heldRender = undefined
  holdNextRender = false
  pixels.length = 0
  activeWorker = undefined
  requestOwners.clear()
  vi.unstubAllGlobals()
})

afterAll(() => { prepPort?.close(); prepPort = undefined })

test('mounted Figma inline preview and presentation draw frame 117 on first render without clicks', async () => {
  const { dom, host, resizeCanvas } = mountDom(
    1440, 900,
    rect(0, 48, 1440, 848),
    rect(240, 60, 1180, 880),
  )
  const { doc, frame } = frame117Document()
  const editor = new Editor(doc as DesignDocument)
  const canvasHost = dom.window.document.createElement('div')
  canvasHost.className = 'canvas-workspace'
  const { PrototypePlayer } = await import('./PrototypePlayer')
  try {
    await act(async () => {
      root!.render(React.createElement(PrototypePlayer, {
        document: editor.state.doc, pageId: editor.state.page, startNode: frame.id,
        inline: true, inlineCanvas: { current: canvasHost } as React.RefObject<HTMLElement | null>,
        onClose: () => {},
      }))
    })
    await vi.waitFor(() => expect(pixels.length).toBeGreaterThan(0), { timeout: 10_000 })
    const inline = pixels.at(-1)
    expect(inline).toMatchObject({ width: 544, height: Math.floor(544 * frame.height / frame.width + 1e-6) })
    expectFrame117Pixels(inline)
    expect(host.querySelector('.prototype-inline-header strong')?.textContent).toBe('117')

    const beforePresentation = pixels.length
    await act(async () => {
      root!.render(React.createElement(PrototypePlayer, {
        document: editor.state.doc, pageId: editor.state.page, startNode: frame.id,
        presentation: true, onClose: () => {},
      }))
    })
    await vi.waitFor(() => expect(pixels.length).toBeGreaterThan(beforePresentation), { timeout: 10_000 })
    const presented = pixels.at(-1)
    expect(presented).toMatchObject({ width: Math.floor(768 * frame.width / frame.height + 1e-6), height: 768 })
    expectFrame117Pixels(presented)
    expect(host.querySelector('.prototype-present-header strong')?.textContent).toContain('117')

    // No pointer/click/keyboard event was dispatched to either mode.
    expect(surfaceClientCount()).toBeGreaterThan(0)
    resizeCanvas(rect(240, 60, 1180, 880))
  } finally {
    editor.dispose()
  }
}, 30_000)

test('cancelled in-flight CPU layout renders do not block the first mounted preview or presentation frame', async () => {
  const { dom, resizeStage, resizeCanvas } = mountDom(
    940, 852,
    rect(0, 48, 940, 800),
    rect(100, 60, 800, 820),
  )
  const { doc, frame } = frame117Document()
  const editor = new Editor(doc as DesignDocument)
  const canvasHost = dom.window.document.createElement('div')
  canvasHost.className = 'canvas-workspace'
  const { PrototypePlayer } = await import('./PrototypePlayer')
  try {
    holdNextRender = true
    heldRender = undefined
    await act(async () => {
      root!.render(React.createElement(PrototypePlayer, {
        document: editor.state.doc, pageId: editor.state.page, startNode: frame.id,
        inline: true, inlineCanvas: { current: canvasHost } as React.RefObject<HTMLElement | null>,
        onClose: () => {},
      }))
    })
    await vi.waitFor(() => expect(heldRender).toBeDefined(), { timeout: 10_000 })
    const heldInline = heldRender!.event.data as { cancellable?: boolean; cancellation?: unknown }
    expect(heldInline.cancellable).toBe(true)
    expect(heldInline.cancellation).toBeInstanceOf(SharedArrayBuffer)
    resizeCanvas(rect(100, 60, 500, 820))
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('resize')) })
    await vi.waitFor(() => expect(pixels.length).toBeGreaterThan(0), { timeout: 5_000 })
    expect(heldRender).toBeUndefined()
    // Fit must floor both backing dimensions from the same authored aspect ratio,
    // not use a rounded-up height that would extend past the scaled frame.
    const resizedInlineWidth = 356
    const resizedInlineHeight = Math.floor(resizedInlineWidth * frame.height / frame.width + 1e-6)
    expect(resizedInlineHeight).toBe(200)
    expect(pixels.at(-1)).toMatchObject({ width: resizedInlineWidth, height: resizedInlineHeight })
    expectFrame117Pixels(pixels.at(-1))

    pixels.length = 0
    holdNextRender = true
    heldRender = undefined
    await act(async () => {
      root!.render(React.createElement(PrototypePlayer, {
        document: editor.state.doc, pageId: editor.state.page, startNode: frame.id,
        presentation: true, onClose: () => {},
      }))
    })
    await vi.waitFor(() => expect(heldRender).toBeDefined(), { timeout: 10_000 })
    const heldPresentation = heldRender!.event.data as { cancellable?: boolean; cancellation?: unknown }
    expect(heldPresentation.cancellable).toBe(true)
    expect(heldPresentation.cancellation).toBeInstanceOf(SharedArrayBuffer)
    resizeStage(rect(0, 48, 1200, 700))
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('resize')) })
    await vi.waitFor(() => expect(pixels.length).toBeGreaterThan(0), { timeout: 5_000 })
    expect(heldRender).toBeUndefined()
    const resizedPresentationHeight = 620
    const resizedPresentationWidth = Math.floor(resizedPresentationHeight * frame.width / frame.height + 1e-6)
    expect(resizedPresentationWidth).toBe(1103)
    expect(pixels.at(-1)).toMatchObject({ width: resizedPresentationWidth, height: resizedPresentationHeight })
    expectFrame117Pixels(pixels.at(-1))
  } finally {
    editor.dispose()
  }
}, 30_000)
