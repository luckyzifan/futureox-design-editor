// @vitest-environment jsdom
// #6221/#6223: a Figma/Sketch layout switch changes the canvas viewport
// (Figma is 11px wider; Sketch is 38px taller under the Linux menu/toolbar).
// The retained CPU frame stays top-left anchored, so the newly uncovered strip
// used to show only the page background until the full exact CPU pass finished
// ~6s later. A bounded complete preview must paint that strip first.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank, node, type DesignDocument } from '../model'
import { installTestGlobals } from '../test-dom'
import { paperDocument } from '../sketch-appearance'
import {
  REFERENCE_RESIZE_PREVIEW_MAX_PIXELS,
  referenceResizePreviewMaxPixels,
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

import { KernelSurface, ReferenceSurface, type PresentedFrame } from './Surface'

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
  const doc = blank('Layout resize paint')
  const shape = node('rectangle', 0, 0, 20, 20)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  doc.pages[0].background = '#ffffff'
  const sketch = paperDocument(doc, doc.pages[0].id, '#f5f5f5')
  expect(sketch).not.toBe(doc)
  return { doc, sketch }
}

function props(document: DesignDocument, width: number, height: number) {
  return {
    document, pageId: document.pages[0].id, width, height,
    view: { x: 0, y: 0, zoom: 2.73 }, grid: false, backend: 'cpu' as const,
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

test('resize preview budget only applies to a large viewport grown past its retained frame', () => {
  const requested = { x: 0, y: 0, zoom: 2.73 }
  const base = { requested, width: 1200, height: 800, pixelRatio: 1 }
  expect(referenceResizePreviewMaxPixels({ ...base, frame: null })).toBeUndefined()
  // Same viewport: the retained frame already covers all pixels.
  expect(referenceResizePreviewMaxPixels({ ...base, frame: { view: requested, width: 1200, height: 800 } })).toBeUndefined()
  // Shrinking the viewport needs no preview.
  expect(referenceResizePreviewMaxPixels({ ...base, frame: { view: requested, width: 1211, height: 838 } })).toBeUndefined()
  // Sketch -> Figma widens the viewport by 11px; Figma -> Sketch grows height by 38px.
  expect(referenceResizePreviewMaxPixels({ ...base, frame: { view: requested, width: 1189, height: 800 } }))
    .toBe(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS)
  expect(referenceResizePreviewMaxPixels({ ...base, frame: { view: requested, width: 1211, height: 762 } }))
    .toBe(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS)
  // Small viewports finish their exact CPU frame quickly without the extra pass.
  expect(referenceResizePreviewMaxPixels({
    requested, width: 400, height: 300, pixelRatio: 1,
    frame: { view: requested, width: 390, height: 300 },
  })).toBeUndefined()
})

test('#6221 Sketch -> Figma paints a complete bounded preview across the wider right strip before the exact CPU frame', async () => {
  const { doc, sketch } = fixture()
  await act(async () => { root!.render(<ReferenceSurface {...props(sketch, 1189, 800)} />); await flush() })
  expect(state.jobs).toHaveLength(1)
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  expect(frameWidth(activeSurface()!)).toBeGreaterThanOrEqual(1189)

  // Figma layout widens the canvas to 1211px.
  await act(async () => { root!.render(<ReferenceSurface {...props(doc, 1211, 800)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  const preview = state.jobs[1]
  expect(preview.document).toBe(doc)
  // Ceil rounding of the two backing dimensions adds at most width+height pixels.
  expect(preview.options.width * preview.options.height)
    .toBeLessThanOrEqual(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS + 1211 + 800)
  expect(preview.options.width * preview.options.height).toBeLessThan(1211 * 800)

  resolveJob(preview)
  await act(async () => { await flush() })
  // The preview covers the entire new viewport before the exact frame starts.
  const canvas = activeSurface()!
  expect(canvas.dataset.frameVisible).toBe('true')
  expect(frameWidth(canvas)).toBeGreaterThanOrEqual(1211)
  expect(frameHeight(canvas)).toBeGreaterThanOrEqual(800)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')
  expect(presented.at(-1)).toMatchObject({ document: doc, width: 1211, height: 800, preview: true })
  // Exact full-density frame is queued directly behind the preview.
  expect(state.jobs).toHaveLength(3)
  const exact = state.jobs[2]
  expect(exact.document).toBe(doc)
  expect(exact.options.width).toBeGreaterThanOrEqual(1211)
  expect(exact.options.height).toBeGreaterThanOrEqual(800)
  expect(exact.options.width * exact.options.height).toBeGreaterThan(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS)
  resolveJob(exact)
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  expect(presented.at(-1)).toMatchObject({ document: doc, width: 1211, height: 800, preview: false })
})

test('#6223 Figma -> Sketch paints a complete bounded preview across the taller lower strip before the exact CPU frame', async () => {
  const { doc, sketch } = fixture()
  await act(async () => { root!.render(<ReferenceSurface {...props(doc, 1211, 800)} />); await flush() })
  expect(state.jobs).toHaveLength(1)
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })

  // Sketch layout narrows the canvas by 11px and grows it 38px taller.
  await act(async () => { root!.render(<ReferenceSurface {...props(sketch, 1200, 838)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  const preview = state.jobs[1]
  expect(preview.document).toBe(sketch)
  expect(preview.options.width * preview.options.height)
    .toBeLessThanOrEqual(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS + 1200 + 838)

  resolveJob(preview)
  await act(async () => { await flush() })
  const canvas = activeSurface()!
  expect(canvas.dataset.frameVisible).toBe('true')
  expect(frameWidth(canvas)).toBeGreaterThanOrEqual(1200)
  expect(frameHeight(canvas)).toBeGreaterThanOrEqual(838)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')
  expect(presented.at(-1)).toMatchObject({ document: sketch, width: 1200, height: 838, preview: true })

  expect(state.jobs).toHaveLength(3)
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  expect(presented.at(-1)).toMatchObject({ document: sketch, width: 1200, height: 838, preview: false })
})

test('#6221 KernelSurface publishes the CPU resize preview as preview, not as an exact frame', async () => {
  const { doc, sketch } = fixture()
  const surface = (document: DesignDocument, width: number, height: number) => {
    const { backend: _backend, ...rest } = props(document, width, height)
    return rest
  }
  await act(async () => { root!.render(<KernelSurface {...surface(sketch, 1189, 800)} />); await flush() })
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  const presentation = () => host.querySelector('.kernel-presentation')
  expect(presentation()?.getAttribute('data-presentation-state')).toBe('ready')

  await act(async () => { root!.render(<KernelSurface {...surface(doc, 1211, 800)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(presentation()?.getAttribute('data-presentation-state')).toBe('preview')
  expect(presentation()?.getAttribute('data-presentation-ready')).toBe('false')
  expect(presentation()?.getAttribute('data-preview-active')).toBe('true')
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')
  expect(frameWidth(activeSurface()!)).toBeGreaterThanOrEqual(1211)

  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(presentation()?.getAttribute('data-presentation-state')).toBe('ready')
  expect(presentation()?.getAttribute('data-presentation-ready')).toBe('true')
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
})

test('negative controls: same-size layout switches and viewport shrinks do not add a preview request', async () => {
  const { doc, sketch } = fixture()
  await act(async () => { root!.render(<ReferenceSurface {...props(sketch, 1200, 800)} />); await flush() })
  expect(state.jobs).toHaveLength(1)
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })

  // Same canvas size: the retained frame still covers the viewport.
  await act(async () => { root!.render(<ReferenceSurface {...props(doc, 1200, 800)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })

  // Shrinking the viewport keeps the previous frame covering every new pixel.
  await act(async () => { root!.render(<ReferenceSurface {...props(doc, 1180, 780)} />); await flush() })
  expect(state.jobs).toHaveLength(3)
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
})

test('a failed resize preview is silent and leaves the queued exact frame to finish', async () => {
  const { doc, sketch } = fixture()
  await act(async () => { root!.render(<ReferenceSurface {...props(sketch, 1189, 800)} />); await flush() })
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })

  await act(async () => { root!.render(<ReferenceSurface {...props(doc, 1211, 800)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  const preview = state.jobs[1]
  preview.settled = true
  preview.reject(new Error('preview refused'))
  await act(async () => { await flush() })
  expect(state.jobs).toHaveLength(3)
  expect(host.querySelector('.kernel-status')?.className).not.toContain('error')
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
})
