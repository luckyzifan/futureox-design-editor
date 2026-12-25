// Mounted standalone Sketch prototype preview regressions for #6085.
// Real Preview + PrototypePlayer + KernelSurface + ReferenceSurface +
// KernelClient + production render-worker + production WASM execute
// in-process. Only the browser Worker transport, layout rects and 2D pixel
// sink are doubled; no Electron window, GPU adapter or physical presentation
// claim is made.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import { blank, node, paint, type DesignDocument } from './model'
import { installDom, installTestGlobals } from './test-dom'
import { interfacePreference } from './interface-preference'
import type { PrototypeWindowBridge, PrototypeWindowState } from './prototype-window-contract'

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
const canvasPixels = new WeakMap<HTMLCanvasElement, CapturedFrame>()
const sharedScope: any = { postMessage: () => {} }
const requestOwners = new Map<number, BridgeWorker>()
let activeWorker: any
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
  // client (such as transparent overlay warm-up) can send while an initial frame
  // is in flight; route each reply to its requesting worker instead of the most
  // recent sender.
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

function mountDom(width: number, height: number) {
  const dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLSelectElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent',
    'localStorage', 'sessionStorage', 'crypto',
  ], '<!doctype html><html><body><div id="root"></div></body></html>', 'https://design.invalid/')
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: height })
  Object.defineProperty(dom.window, 'devicePixelRatio', { configurable: true, value: 1 })
  const matchMedia = () => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: matchMedia })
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
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    const element = this as HTMLElement
    if (element.classList?.contains('prototype-present-stage-viewport')) return rect(0, 0, width, height) as unknown as DOMRect
    if (element.classList?.contains('canvas-workspace')) return rect(0, 0, width, height) as unknown as DOMRect
    return rect(0, 0, width, height) as unknown as DOMRect
  }
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return width } })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return height } })
  dom.window.HTMLCanvasElement.prototype.getContext = function () {
    const canvas = this as HTMLCanvasElement
    return {
      putImageData: (image: ImageData) => {
        const captured = { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) }
        pixels.push(captured)
        canvasPixels.set(canvas, captured)
      },
      drawImage() {},
      clearRect() {},
    } as unknown as CanvasRenderingContext2D
  }
  const host = dom.window.document.getElementById('root')!
  ownerDocument = dom.window.document
  closeWindow = () => dom.window.close()
  root = createRoot(host)
  return { dom, host }
}

function cartOrderDocument() {
  const doc = blank('6085')
  doc.schemaVersion = 39
  const cart = node('frame', 0, 0, 160, 180)
  cart.name = 'Cart'
  cart.clip = true
  cart.fills = [paint('#2929AC')]
  const hotspot = node('rectangle', 0, 0, 160, 180)
  hotspot.name = 'Go to Order'
  hotspot.fills = []
  cart.children = [hotspot.id]
  const order = node('frame', 240, 0, 160, 180)
  order.name = 'Order'
  order.clip = true
  order.fills = [paint('#3A2AAC')]
  doc.nodes = { [cart.id]: cart, [hotspot.id]: hotspot, [order.id]: order }
  doc.pages[0].children = [cart.id, order.id]
  doc.prototype = {
    flows: [{ id: 'main', name: 'Main', startNode: cart.id }],
    interactions: {
      [hotspot.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: order.id, transitionStyle: 'none' }] }],
    },
  }
  return { doc, cart, order, hotspot }
}

function previewHost(doc: DesignDocument, start: string): PrototypeWindowBridge {
  const state: PrototypeWindowState = {
    revision: 1,
    snapshot: JSON.stringify(doc),
    start,
    page: doc.pages[0].id,
    selection: null,
    locale: 'zh-CN',
    follow: false,
    floating: false,
    playbackRequest: 0,
  }
  return {
    async close() {},
    async read(last) { return last === state.revision ? { ...state, snapshot: undefined } : { ...state } },
    onChange() { return () => {} },
    follow: async () => {},
    floating: async () => {},
    flag: async () => {},
    reveal: async () => {},
  }
}

function visibleCanvasFrame(): CapturedFrame | undefined {
  if (!ownerDocument) return undefined
  const canvases = [...ownerDocument.querySelectorAll<HTMLCanvasElement>('canvas.kernel-surface[data-frame-visible="true"]')]
  for (const canvas of canvases) {
    let visible = true
    for (let element: HTMLElement | null = canvas; element; element = element.parentElement) {
      if (element.style.visibility === 'hidden' || element.style.display === 'none') {
        visible = false
        break
      }
    }
    if (!visible) continue
    const frame = canvasPixels.get(canvas)
    if (frame) return frame
  }
  return undefined
}

function expectCenterColor(frame: CapturedFrame | undefined, expected: { r: number; g: number; b: number }) {
  expect(frame).toBeDefined()
  const { width, height, data } = frame!
  const index = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4
  expect(data[index]).toBeCloseTo(expected.r, -1)
  expect(data[index + 1]).toBeCloseTo(expected.g, -1)
  expect(data[index + 2]).toBeCloseTo(expected.b, -1)
  expect(data[index + 3]).toBe(255)
}

async function mountPreview() {
  const { host } = mountDom(800, 680)
  const { doc, cart, order, hotspot } = cartOrderDocument()
  const { Preview } = await import('./PrototypeWindow')
  await act(async () => { root!.render(<Preview host={previewHost(doc, cart.id)} />) })
  await vi.waitFor(() => expect(ownerDocument!.querySelector('.prototype-player[data-sketch-preview]')).not.toBeNull(), { timeout: 10_000 })
  await vi.waitFor(() => expectCenterColor(visibleCanvasFrame(), { r: 41, g: 41, b: 172 }), { timeout: 10_000 })
  return { host, doc, cart, order, hotspot }
}

async function mountFigmaPlayer() {
  const { host } = mountDom(800, 680)
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { doc, cart, order, hotspot } = cartOrderDocument()
  const { PrototypePlayer } = await import('./PrototypePlayer')
  await act(async () => {
    root!.render(<PrototypePlayer sketch={false} document={doc} pageId={doc.pages[0].id} startNode={cart.id} onClose={() => {}} />)
  })
  await vi.waitFor(() => expect(host.querySelector('.prototype-player')).not.toBeNull(), { timeout: 10_000 })
  await vi.waitFor(() => expectCenterColor(visibleCanvasFrame(), { r: 41, g: 41, b: 172 }), { timeout: 10_000 })
  return { host, doc, cart, order, hotspot }
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  ownerDocument = undefined
  closeWindow?.()
  closeWindow = undefined
  heldRender = undefined
  holdNextRender = false
  pixels.length = 0
  requestOwners.clear()
  activeWorker = undefined
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

afterAll(() => { prepPort?.close(); prepPort = undefined })

test('standalone Sketch preview keeps the painted Cart frame until Instant hotspot target Order presents', async () => {
  const { host, order } = await mountPreview()
  holdNextRender = true
  await act(async () => {
    host.querySelector<HTMLButtonElement>('.prototype-hotspot')!.click()
  })
  expect(ownerDocument!.title).toContain(order.name)
  await vi.waitFor(() => expect(heldRender).toBeDefined(), { timeout: 10_000 })
  // While Order is still rendering, the previous complete Cart picture stays
  // displayed instead of exposing the new screen's blank white page backdrop.
  expect(host.querySelector('[data-testid="prototype-retained-frame"]')).not.toBeNull()
  expectCenterColor(visibleCanvasFrame(), { r: 41, g: 41, b: 172 })

  heldRender!.release()
  heldRender = undefined
  await vi.waitFor(() => expectCenterColor(visibleCanvasFrame(), { r: 58, g: 42, b: 172 }), { timeout: 10_000 })
  expect(host.querySelector('[data-testid="prototype-retained-frame"]')).toBeNull()
}, 90_000)

test('standalone Sketch preview keeps the painted Order frame until returning to Cart presents', async () => {
  const { host, cart } = await mountPreview()
  holdNextRender = true
  await act(async () => {
    host.querySelector<HTMLButtonElement>('.prototype-hotspot')!.click()
  })
  await vi.waitFor(() => expect(heldRender).toBeDefined(), { timeout: 10_000 })
  heldRender!.release()
  heldRender = undefined
  await vi.waitFor(() => expectCenterColor(visibleCanvasFrame(), { r: 58, g: 42, b: 172 }), { timeout: 10_000 })

  holdNextRender = true
  const back = host.querySelector<HTMLButtonElement>('.prototype-player[data-sketch-preview] header button[aria-label="返回"]')!
  await act(async () => { back.click() })
  expect(ownerDocument!.title).toContain(cart.name)
  await vi.waitFor(() => expect(heldRender).toBeDefined(), { timeout: 10_000 })
  expect(host.querySelector('[data-testid="prototype-retained-frame"]')).not.toBeNull()
  expectCenterColor(visibleCanvasFrame(), { r: 58, g: 42, b: 172 })

  heldRender!.release()
  heldRender = undefined
  await vi.waitFor(() => expectCenterColor(visibleCanvasFrame(), { r: 41, g: 41, b: 172 }), { timeout: 10_000 })
  expect(host.querySelector('[data-testid="prototype-retained-frame"]')).toBeNull()
}, 90_000)

test('#6193 Figma prototype player keeps the painted Cart frame instead of flashing blank until Order presents', async () => {
  const { host, order } = await mountFigmaPlayer()
  holdNextRender = true
  await act(async () => {
    host.querySelector<HTMLButtonElement>('.prototype-hotspot')!.click()
  })
  await vi.waitFor(() => expect(heldRender).toBeDefined(), { timeout: 10_000 })
  expect(host.querySelector('[data-testid="prototype-retained-frame"]')).not.toBeNull()
  expectCenterColor(visibleCanvasFrame(), { r: 41, g: 41, b: 172 })

  heldRender!.release()
  heldRender = undefined
  await vi.waitFor(() => expectCenterColor(visibleCanvasFrame(), { r: 58, g: 42, b: 172 }), { timeout: 10_000 })
  expect(host.querySelector('[data-testid="prototype-retained-frame"]')).toBeNull()
}, 90_000)
