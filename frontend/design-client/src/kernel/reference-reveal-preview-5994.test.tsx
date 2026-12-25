// @vitest-environment jsdom
// #5994: selecting a component variant from the Figma layer tree reveals its
// off-screen bounds with a command-camera pan at 4300% zoom. On the Linux CPU
// path the old retained frame only survived as a left strip while the exact
// CPU pass took seconds, so the live selection box appeared around blank page
// background. An uncovered command jump now paints a bounded complete preview
// first, and that preview outranks the retained strip; the exact frame still
// replaces it before the surface reports ready.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank, node, type DesignDocument } from '../model'
import { installTestGlobals } from '../test-dom'
import {
  REFERENCE_RESIZE_PREVIEW_MAX_PIXELS,
  referenceCameraPreviewMaxPixels,
} from './reference-zoom-frame'

type Job = {
  document: DesignDocument
  options: { width: number; height: number; pageId: string; view: { x: number; y: number; zoom: number } }
  resolve: (result: unknown) => void
  reject: (error: unknown) => void
  settled: boolean
}
const state = vi.hoisted(() => ({ jobs: [] as Job[] }))

vi.mock('./client', () => ({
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
    cancelPreview() {}
    bindNavigationInput() { return () => {} }
    releaseRetainedDocument() {}
    dispose() {}
  },
}))
vi.mock('./ProgressiveSurface', () => ({ ProgressiveSurface: () => null }))
vi.mock('./use-navigation-zoom', () => ({
  useNavigationZoom: () => ({
    active: false, suspended: false, panEnabled: false,
    zoomingIn: false, zoomingOut: false, panAfterZoomOut: false, sample: undefined,
  }),
}))
vi.mock('./presentation', async original => ({
  ...(await original<typeof import('./presentation')>()),
  useDevicePixelRatio: () => 1,
  useDisplayCapability: () => undefined,
}))

import { ReferenceSurface, type PresentedFrame } from './Surface'

let root: Root | undefined
let host: HTMLDivElement
let presented: (PresentedFrame | null)[]
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve() }

function result(options: Job['options']) {
  return {
    backend: 'cpu' as const,
    bytes: new Uint8Array(options.width * options.height * 4),
    milliseconds: 4, renderMs: 4, compileMs: 0, drawCalls: 1, triangles: 1,
    stats: { nodes: 1 }, reason: '',
  }
}
function resolveJob(job: Job) {
  expect(job.settled).toBe(false)
  job.settled = true
  job.resolve(result(job.options))
}

function fixture() {
  const doc = blank('117')
  const label = node('text', 85, 48, 29, 22)
  label.name = '200 / 变体 2'
  doc.nodes[label.id] = label
  doc.pages[0].children = [label.id]
  doc.pages[0].background = '#1e1e1e'
  return doc
}

const WIDTH = 1000, HEIGHT = 800, ZOOM = 43
const REVEAL = { x: 48 - 85 * ZOOM, y: 48 - 48 * ZOOM, zoom: ZOOM }
// Old frame right edge remains as a 40px strip on the left of the new view.
const PREVIOUS = { x: REVEAL.x + WIDTH - 40, y: REVEAL.y, zoom: ZOOM }

function props(document: DesignDocument, view: typeof REVEAL, commandCamera?: boolean) {
  return {
    document, pageId: document.pages[0].id, width: WIDTH, height: HEIGHT,
    view, grid: false, backend: 'cpu' as const, commandCamera,
    onPresentation: (frame: PresentedFrame | null) => { presented.push(frame) },
  }
}

const activeSurface = () => host.querySelector<HTMLCanvasElement>('canvas.kernel-surface')
const frameWidth = (canvas: HTMLCanvasElement) => Number.parseFloat(canvas.style.width)
const frameHeight = (canvas: HTMLCanvasElement) => Number.parseFloat(canvas.style.height)

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  installTestGlobals({
    matchMedia: window.matchMedia,
    ImageData: class {
      data: Uint8ClampedArray
      constructor(data: Uint8ClampedArray, public width: number, public height: number) { this.data = data }
    },
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    putImageData: vi.fn(), clearRect: vi.fn(), drawImage: vi.fn(),
  })) as unknown as HTMLCanvasElement['getContext'])
  host = document.createElement('div')
  document.body.append(host)
  state.jobs.length = 0
  presented = []
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('referenceCameraPreviewMaxPixels only requests a bounded preview for an uncovered expensive command jump', () => {
  const frame = { view: PREVIOUS, width: WIDTH, height: HEIGHT }
  const input = {
    requested: REVEAL, frames: [frame], width: WIDTH, height: HEIGHT, pixelRatio: 1,
    commandCamera: true,
  }
  // The old frame leaves most of the revealed viewport uncovered (40px strip).
  expect(referenceCameraPreviewMaxPixels(input)).toBe(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS)
  // A retained frame already covering the destination needs no extra pass.
  expect(referenceCameraPreviewMaxPixels({ ...input, frames: [{ ...frame, view: REVEAL }] })).toBeUndefined()
  // Non-command navigation keeps the existing path; cold/small views do not add one.
  expect(referenceCameraPreviewMaxPixels({ ...input, commandCamera: false })).toBeUndefined()
  expect(referenceCameraPreviewMaxPixels({ ...input, frames: [null] })).toBeUndefined()
  expect(referenceCameraPreviewMaxPixels({ ...input, frames: [] })).toBeUndefined()
  expect(referenceCameraPreviewMaxPixels({ ...input, width: 400, height: 300 })).toBeUndefined()
})

test('#5994 Figma layer-reveal command jump paints a complete preview before the exact CPU frame', async () => {
  const doc = fixture()
  await act(async () => { root!.render(<ReferenceSurface {...props(doc, PREVIOUS)} />); await flush() })
  expect(state.jobs).toHaveLength(1)
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  expect(presented.at(-1)).toMatchObject({ document: doc, preview: false, view: PREVIOUS })

  // Selecting "200 / Variant 2" reveals its off-screen bounds with the same zoom.
  await act(async () => { root!.render(<ReferenceSurface {...props(doc, REVEAL, true)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  const preview = state.jobs[1]
  expect(preview.options.width * preview.options.height)
    .toBeLessThanOrEqual(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS + WIDTH + HEIGHT)
  expect(preview.options.width * preview.options.height).toBeLessThan(WIDTH * HEIGHT)

  resolveJob(preview)
  await act(async () => { await flush() })
  // The full-viewport preview must replace the retained left strip, not stay hidden.
  const canvas = activeSurface()!
  expect(canvas.dataset.frameVisible).toBe('true')
  expect(canvas.style.transform).toBe('translate(0px,0px) scale(1)')
  expect(frameWidth(canvas)).toBeGreaterThanOrEqual(WIDTH)
  expect(frameHeight(canvas)).toBeGreaterThanOrEqual(HEIGHT)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')
  expect(presented.at(-1)).toMatchObject({ document: doc, preview: true, view: REVEAL })

  // Exact device-resolution frame is queued directly behind the preview.
  expect(state.jobs).toHaveLength(3)
  const exact = state.jobs[2]
  expect(exact.options.width).toBe(WIDTH)
  expect(exact.options.height).toBe(HEIGHT)
  resolveJob(exact)
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  expect(presented.at(-1)).toMatchObject({ document: doc, preview: false, view: REVEAL })
  expect(activeSurface()!.style.transform).toBe('translate(0px,0px) scale(1)')
})

test('#5994 negative control: an uncovered non-command camera change keeps exact-only scheduling', async () => {
  const doc = fixture()
  await act(async () => { root!.render(<ReferenceSurface {...props(doc, PREVIOUS)} />); await flush() })
  expect(state.jobs).toHaveLength(1)
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })

  await act(async () => { root!.render(<ReferenceSurface {...props(doc, REVEAL, false)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  expect(state.jobs[1].options.width).toBe(WIDTH)
  expect(state.jobs[1].options.height).toBe(HEIGHT)
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  expect(presented.at(-1)).toMatchObject({ document: doc, preview: false, view: REVEAL })
})

test('a same-document resize preview also outranks the older smaller exact frame', async () => {
  const doc = fixture()
  const narrow = { ...props(doc, PREVIOUS) }
  await act(async () => { root!.render(<ReferenceSurface {...narrow} />); await flush() })
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })

  const wider = { ...props(doc, PREVIOUS), width: 1211, height: 838 }
  await act(async () => { root!.render(<ReferenceSurface {...wider} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  const preview = state.jobs[1]
  expect(preview.options.width * preview.options.height)
    .toBeLessThanOrEqual(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS + 1211 + 838)
  resolveJob(preview)
  await act(async () => { await flush() })
  const canvas = activeSurface()!
  expect(canvas.style.transform).toBe('translate(0px,0px) scale(1)')
  expect(frameWidth(canvas)).toBeGreaterThanOrEqual(1211)
  expect(frameHeight(canvas)).toBeGreaterThanOrEqual(838)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
})
