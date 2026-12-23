// Mounted history dialog regression for #5719: real DocumentHistoryDialog,
// KernelSurface/ReferenceSurface, KernelClient, production render-worker and
// production WASM execute in-process. Only the browser Worker transport,
// layout rects and the 2D pixel sink are doubled; this is not an Electron or
// physical-display acceptance claim.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import { blank, node, paint, type DesignDocument } from './model'
import { installDom, installTestGlobals } from './test-dom'
import { interfacePreference } from './interface-preference'
import { prepareDocument, takePreparedDocument } from './prepared-document'

const historyMock = vi.hoisted(() => ({ api: null as any }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => historyMock.api }))
vi.mock('./kernel/client', async (original) => {
  const actual = await original<typeof import('./kernel/client')>()
  return {
    ...actual,
    backendPreference: () => 'cpu',
    renderExecutionPolicy: { ...actual.renderExecutionPolicy, cpuOnly: true, desktopFullMath: true, desktopDisplay: true },
  }
})

const fontBytes = new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
type CapturedFrame = { width: number; height: number; data: Uint8ClampedArray }
type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number; x: number; y: number; toJSON(): unknown }
const framesByCanvas = new Map<HTMLCanvasElement, CapturedFrame[]>()
const sharedScope: any = { postMessage: () => {} }
let booted: Promise<any> | undefined
let prepPort: MessagePort | undefined
let activeBridge: BridgeWorker | undefined
let activeRequestId: number | undefined
const requestQueue: { bridge: BridgeWorker; data: any }[] = []

function rect(left: number, top: number, right: number, bottom: number): Rect {
  return { left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }
}
function terminalMessage(data: any) {
  return !!data && typeof data.id === 'number' &&
    (data.error !== undefined || data.backend !== undefined || data.buffer !== undefined ||
      data.bitmap !== undefined || data.tile !== undefined)
}
function pumpRequests() {
  if (activeBridge || !requestQueue.length) return
  const next = requestQueue.shift()!
  if (next.bridge.terminated) { pumpRequests(); return }
  activeBridge = next.bridge
  activeRequestId = next.data.id
  void bootWorker().then(() => {
    sharedScope.onmessage?.({ data: next.data })
  }).catch(error => {
    const bridge = activeBridge
    activeBridge = undefined
    activeRequestId = undefined
    bridge?.onerror?.({ message: String(error) })
    pumpRequests()
  })
}
sharedScope.postMessage = (data: unknown) => {
  const bridge = activeBridge
  if (bridge && activeRequestId !== undefined && terminalMessage(data) &&
      (data as { id?: unknown }).id === activeRequestId) {
    activeBridge = undefined
    activeRequestId = undefined
    bridge.onmessage?.({ data })
    pumpRequests()
    return
  }
  bridge?.onmessage?.({ data })
}
function bootWorker() {
  if (booted) return booted
  booted = (async () => {
    const preparationScope: any = {}
    installTestGlobals({ self: preparationScope })
    await import('./kernel/preparation-worker')
    const pair = new MessageChannel()
    prepPort = pair.port2
    preparationScope.onmessage({ data: { port: pair.port2 } })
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
    if (data && typeof data === 'object' && typeof (data as { id?: unknown }).id === 'number') {
      requestQueue.push({ bridge: this, data })
      pumpRequests()
      return
    }
    void bootWorker().then(() => { sharedScope.onmessage?.({ data }) }).catch(error => { this.onerror?.({ message: String(error) }) })
  }
  terminate() { this.terminated = true }
}

let root: Root | undefined
let host: HTMLElement | undefined
let closeWindow: (() => void) | undefined

function mountDom(width = 1440, height = 900) {
  const dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLSelectElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent',
    'localStorage', 'sessionStorage',
  ], '<!doctype html><html><body><div id="root"></div></body></html>', 'https://design.invalid/')
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: height })
  Object.defineProperty(dom.window, 'devicePixelRatio', { configurable: true, value: 2 })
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
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () { return rect(0, 0, width, height) as unknown as DOMRect }
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return width } })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return height } })
  dom.window.HTMLCanvasElement.prototype.getContext = function () {
    const canvas = this as HTMLCanvasElement
    return {
      putImageData: (image: ImageData) => {
        const frames = framesByCanvas.get(canvas) ?? []
        frames.push({ width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) })
        framesByCanvas.set(canvas, frames)
      },
      drawImage() {},
      clearRect() {},
    } as unknown as CanvasRenderingContext2D
  }
  const rootHost = dom.window.document.getElementById('root')!
  host = rootHost
  closeWindow = () => dom.window.close()
  root = createRoot(rootHost)
}

function frame117Documents(): { before: DesignDocument; after: DesignDocument } {
  const before = blank('117')
  before.schemaVersion = 39
  const frame = node('frame', -410, 358, 1922, 1080)
  frame.name = '117'
  frame.clip = true
  frame.fills = [paint('#0f172a')]
  const dashboard = node('rectangle', 80, 80, 900, 300)
  dashboard.name = '仪表板'
  dashboard.fills = [paint('#1e293b')]
  const rectangle5 = node('rectangle', 1060, 120, 620, 360)
  rectangle5.name = '矩形 5'
  rectangle5.fills = [paint('#2563eb')]
  const label = node('text', 120, 460, 240, 48)
  label.name = '标题'
  label.text = '117'
  label.fontSize = 36
  label.fills = [paint('#ffffff')]
  frame.children = [dashboard.id, rectangle5.id, label.id]
  before.nodes[frame.id] = frame
  before.nodes[dashboard.id] = dashboard
  before.nodes[rectangle5.id] = rectangle5
  before.nodes[label.id] = label
  before.pages[0].children = [frame.id]
  const after = structuredClone(before)
  after.nodes[rectangle5.id].fills = [paint('#dc2626')]
  return { before, after }
}

function frameColors(frame: CapturedFrame) {
  let dark = 0, red = 0, blue = 0, opaque = 0
  const { data } = frame
  for (let index = 0; index < data.length; index += 4) {
    const r = data[index], g = data[index + 1], b = data[index + 2], a = data[index + 3]
    if (a !== 255) continue
    opaque++
    if (r < 50 && g < 60 && b < 90) dark++
    if (r > 150 && g < 90 && b < 90) red++
    if (b > 150 && r < 90 && g < 140) blue++
  }
  return { dark, red, blue, opaque, total: frame.width * frame.height }
}
function visiblePainted(scope: ParentNode) {
  const canvases = [...scope.querySelectorAll<HTMLCanvasElement>('canvas.kernel-surface')]
  return canvases.map(canvas => ({
    canvas,
    frame: framesByCanvas.get(canvas)?.at(-1),
  })).filter((entry): entry is { canvas: HTMLCanvasElement; frame: CapturedFrame } => !!entry.frame)
}
function buttonByText(label: string) {
  return [...host!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  host = undefined
  closeWindow?.()
  closeWindow = undefined
  framesByCanvas.clear()
  requestQueue.length = 0
  activeBridge = undefined
  activeRequestId = undefined
  interfacePreference.reset()
  vi.unstubAllGlobals()
})
afterAll(() => { prepPort?.close(); prepPort = undefined })

test('history preview, side-by-side, overlay and pixel diff render both snapshots', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  mountDom()
  const documents = frame117Documents()
  const prepared = new Map<number, DesignDocument>()
  const docFor = (revision: number) => {
    if (!prepared.has(revision)) {
      const source = revision === 1 ? documents.before : revision === 2 ? documents.after : documents.after
      prepared.set(revision, takePreparedDocument(prepareDocument(structuredClone(source)))!)
    }
    return prepared.get(revision)!
  }
  historyMock.api = {
    route: 'desktop',
    list: vi.fn(async () => ({ entries: [{ revision: 2, createdAt: 2000 }, { revision: 1, createdAt: 1000 }], hasMore: false })),
    load: vi.fn(async (_id: string, revision: number) => ({ document: docFor(revision), revision })),
    restore: vi.fn(async () => null),
  }
  const { DocumentHistoryDialog } = await import('./DocumentHistoryDialog')
  await act(async () => {
    root!.render(React.createElement(DocumentHistoryDialog, {
      documentId: docFor(2).id, documentName: '117', unsaved: false, onLocalAdopt: () => true, onClose: () => {},
    }))
  })
  await vi.waitFor(() => expect(host!.querySelector('button[aria-label="预览版本 2"]')).not.toBeNull(), { timeout: 10_000 })

  // Read-only preview draws frame pixels with bounded backing resolution.
  await act(async () => { host!.querySelector<HTMLButtonElement>('button[aria-label="预览版本 2"]')!.click() })
  await vi.waitFor(() => expect(host!.querySelector('[data-history-preview]')).not.toBeNull(), { timeout: 10_000 })
  const preview = host!.querySelector<HTMLElement>('[data-history-preview]')!
  await vi.waitFor(() => expect(visiblePainted(preview).length).toBeGreaterThan(0), { timeout: 10_000 })
  const previewFrame = visiblePainted(preview)[0].frame
  expect(previewFrame.width).toBeLessThanOrEqual(480)
  expect(previewFrame.height).toBeLessThanOrEqual(480)
  const previewColors = frameColors(previewFrame)
  expect(previewColors.opaque).toBe(previewColors.total)
  expect(previewColors.dark).toBeGreaterThan(previewColors.total * 0.2)
  expect(previewColors.red).toBeGreaterThan(100)
  await act(async () => { buttonByText('退出预览')!.click() })

  // Side-by-side paints both the base (blue) and target (red) snapshots.
  await act(async () => { host!.querySelector<HTMLButtonElement>('button[aria-label="比较版本 2"]')!.click() })
  await vi.waitFor(() => expect(host!.textContent).toContain('版本 1 → 2'), { timeout: 10_000 })
  await act(async () => { buttonByText('并排对比')!.click() })
  const side = host!.querySelector<HTMLElement>('[data-testid="history-visual-side-by-side"]')!
  await vi.waitFor(() => expect(visiblePainted(side).length).toBe(2), { timeout: 10_000 })
  const sideColors = visiblePainted(side).map(entry => frameColors(entry.frame))
  expect(sideColors.filter(colors => colors.blue > 100)).toHaveLength(1)
  expect(sideColors.filter(colors => colors.red > 100)).toHaveLength(1)
  expect(sideColors.every(colors => colors.dark > colors.total * 0.2)).toBe(true)

  // Overlay paints both documents; the second surface must not hit the host
  // native-preparation session limit while the previous view is unmounting.
  await act(async () => { buttonByText('叠层对比')!.click() })
  const overlay = host!.querySelector<HTMLElement>('[data-testid="history-visual-overlay"]')!
  await vi.waitFor(() => expect(visiblePainted(overlay).length).toBe(2), { timeout: 10_000 })
  const overlayColors = visiblePainted(overlay).map(entry => frameColors(entry.frame))
  expect(overlayColors.filter(colors => colors.blue > 100)).toHaveLength(1)
  expect(overlayColors.filter(colors => colors.red > 100)).toHaveLength(1)
  expect(overlay.querySelector('[role="alert"]')).toBeNull()

  // Pixel diff renders an actual image and changed-pixel summary, including
  // default-styled text, instead of the unavailable fallback message.
  await act(async () => { buttonByText('像素差异')!.click() })
  await vi.waitFor(() => expect(host!.querySelector('[data-testid="history-pixel-diff-image"]')).not.toBeNull(), { timeout: 10_000 })
  const pixel = host!.querySelector<HTMLElement>('[data-testid="history-visual-pixel-diff"]')!
  expect(pixel.querySelector('[role="alert"]')).toBeNull()
  expect(pixel.textContent).not.toContain('此页面无法生成像素差异')
  expect(pixel.querySelector<HTMLImageElement>('[data-testid="history-pixel-diff-image"]')!.src).toMatch(/^data:image\/png;base64,/)
  expect(pixel.textContent).toMatch(/共有 (\d+) \/ (\d+) 个像素不同/)
}, 60_000)
