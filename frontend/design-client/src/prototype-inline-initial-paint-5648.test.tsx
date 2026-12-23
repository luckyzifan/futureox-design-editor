// @vitest-environment jsdom
// Inline prototype previews must have a real-sized surface layer on first
// paint. The absolute KernelSurface root fills this layer with `inset: 0`;
// when the layer collapses to 0x0, Chromium/Linux can defer the canvas paint
// until an unrelated DOM/style change (previously the click hint attribute)
// invalidates the preview. No pointer input may be needed to show frame 117.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank, node, type DesignDocument } from './model'
import { installTestGlobals } from './test-dom'

type Job = {
  document: DesignDocument
  options: {
    width: number; height: number; pageId: string
    view: { x: number; y: number; zoom: number }
    livePreview?: boolean
  }
  resolve: (result: unknown) => void
  reject: (error: unknown) => void
  settled: boolean
}
const state = vi.hoisted(() => ({
  jobs: [] as Job[],
  cancels: 0,
  painted: 0,
  inlineCanvas: { current: null as HTMLElement | null },
}))

vi.mock('./kernel/client', () => ({
  RETAINED_DOCUMENT_RELEASE_MS: 1500,
  backendPreference: () => 'cpu',
  gpuColdStartReference: false,
  renderExecutionPolicy: {
    desktopDisplay: false, desktopFullMath: true, cpuOnly: true,
    hdrCompositing: false, imageMips: false, imageAtlas: false,
  },
  KernelClient: class {
    render(document: DesignDocument, options: Job['options']) {
      return new Promise((resolve, reject) => {
        state.jobs.push({ document, options, resolve, reject, settled: false })
      })
    }
    cancelPreview() {
      state.cancels++
      for (const job of state.jobs) {
        if (job.settled) continue
        job.settled = true
        job.reject(new Error('PREVIEW_CANCELLED'))
      }
    }
    bindNavigationInput() { return () => {} }
    releaseRetainedDocument() {}
    dispose() {}
  },
}))
vi.mock('./kernel/ProgressiveSurface', () => ({ ProgressiveSurface: () => null }))
vi.mock('./kernel/use-navigation-zoom', () => ({
  useNavigationZoom: () => ({
    active: false, suspended: false, panEnabled: false,
    zoomingIn: false, zoomingOut: false, panAfterZoomOut: false, sample: undefined,
  }),
}))
vi.mock('./kernel/presentation', async original => ({
  ...(await original<typeof import('./kernel/presentation')>()),
  useDevicePixelRatio: () => 1,
  useDisplayCapability: () => undefined,
}))
vi.mock('./PrototypeOverlay', () => ({ Overlay: () => null }))

import { PrototypePlayer } from './PrototypePlayer'

let root: Root | undefined
let host: HTMLDivElement
let rect: DOMRect
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

function result(options: Job['options']) {
  return {
    backend: 'cpu' as const,
    bytes: new Uint8Array(options.width * options.height * 4),
    milliseconds: 4, renderMs: 4, compileMs: 0, drawCalls: 1, triangles: 1,
    stats: { nodes: 1 }, reason: '',
  }
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  installTestGlobals({
    matchMedia,
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} },
    ImageData: class {
      data: Uint8ClampedArray
      constructor(data: Uint8ClampedArray, public width: number, public height: number) { this.data = data }
    },
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    putImageData: () => { state.painted++ }, clearRect: vi.fn(), drawImage: vi.fn(),
  })) as unknown as HTMLCanvasElement['getContext'])
  // The editor canvas becomes narrower than the inline card's preferred size.
  rect = { left: 240, top: 38, right: 720, bottom: 700, width: 480, height: 662, x: 240, y: 38, toJSON() {} }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => rect)
  const canvasHost = document.createElement('div')
  canvasHost.getBoundingClientRect = () => rect
  state.inlineCanvas = { current: canvasHost }
  host = document.createElement('div')
  document.body.append(host)
  state.jobs.length = 0
  state.cancels = 0
  state.painted = 0
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  host.remove()
  state.inlineCanvas.current = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('inline preview requests, sizes and paints the start frame without pointer input', async () => {
  const doc = blank('Prototype 117')
  doc.schemaVersion = 39
  const frame = node('frame', -410, 358, 1922, 1080)
  frame.name = '117'
  const child = node('rectangle', 0, 0, 100, 100)
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]
  doc.prototype = { flows: [{ id: 'main', name: 'Main', startNode: frame.id }], interactions: {} }

  await act(async () => {
    root?.render(<PrototypePlayer
      document={doc}
      inline
      inlineCanvas={state.inlineCanvas}
      pageId={doc.pages[0].id}
      startNode={frame.id}
      onClose={() => {}}
    />)
    await flush()
  })

  expect(state.jobs.length).toBeGreaterThanOrEqual(1)
  const job = state.jobs.at(-1)
  expect(job?.options.livePreview).toBe(true)
  expect(job?.options.width).toBeGreaterThan(0)
  expect(job?.options.width).toBeLessThanOrEqual(rect.width)
  expect(job?.options.height).toBeGreaterThan(0)
  expect(job?.options.height).toBeLessThanOrEqual(rect.height)

  const layer = host.querySelector<HTMLElement>('[data-testid="prototype-frame-surface"]')
  expect(layer).not.toBeNull()
  expect(layer?.style.position).toBe('absolute')
  expect(layer?.style.width).toBe(`${job?.options.width}px`)
  expect(layer?.style.height).toBe(`${job?.options.height}px`)
  expect(layer?.querySelector('.kernel-presentation')).not.toBeNull()

  // No pointer/click/hover interaction was dispatched to wake the preview.
  expect(host.querySelector('.prototype-player')?.getAttribute('data-figma-hints')).toBeNull()
  expect(host.querySelector('[data-testid="prototype-viewport"]')?.getAttribute('data-figma-hints')).toBeNull()

  if (!job) throw new Error('Missing inline preview render job')
  job.settled = true
  job.resolve(result(job.options))
  await act(async () => { await flush() })

  const painted = host.querySelector<HTMLCanvasElement>('canvas.kernel-surface[data-frame-visible="true"]')
  expect(painted).not.toBeNull()
  expect(painted?.style.visibility).toBe('visible')
  expect(state.painted).toBeGreaterThan(0)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
})
