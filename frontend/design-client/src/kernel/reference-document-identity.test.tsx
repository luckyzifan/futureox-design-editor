// @vitest-environment jsdom
// Regression boundary for stale CPU reference frames (#5488/#5492): edits and
// undo replace immutable document snapshots while keeping the same document id,
// page and session epoch. A frame from another revision or history boundary
// must never publish or replace the displayed pixels.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank, node, type DesignDocument } from '../model'
import { installTestGlobals } from '../test-dom'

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
    // Deliberately leave settled work alone: sameFile/history identity fences
    // must reject late worker results even when cancellation races delivery.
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
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

function result(options: Job['options']) {
  return {
    backend: 'cpu' as const,
    bytes: new Uint8Array(options.width * options.height * 4),
    milliseconds: 4,
    renderMs: 4,
    compileMs: 0,
    drawCalls: 1,
    triangles: 1,
    stats: { nodes: 1 },
    reason: '',
  }
}
function resolveJob(job: Job) {
  expect(job.settled).toBe(false)
  job.settled = true
  job.resolve(result(job.options))
}
function revision(base: DesignDocument, x: number): DesignDocument {
  const id = base.pages[0].children[0]
  return { ...base, nodes: { ...base.nodes, [id]: { ...base.nodes[id], transform: [1, 0, 0, 1, x, 0] } } }
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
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

test('a stale revision request finishing after a new document edit is rejected', async () => {
  const doc0 = blank('Identity'), shape = node('rectangle', 0, 0, 20, 20)
  doc0.nodes[shape.id] = shape
  doc0.pages[0].children = [shape.id]
  const doc1 = revision(doc0, 10)
  const doc2 = revision(doc0, 20)
  const props = (document: DesignDocument) => ({
    document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom: 1 }, grid: false, backend: 'cpu' as const,
    onPresentation: (frame: PresentedFrame | null) => { presented.push(frame) },
  })

  await act(async () => { root!.render(<ReferenceSurface {...props(doc0)} />); await flush() })
  expect(state.jobs).toHaveLength(1)
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(doc0)

  await act(async () => { root!.render(<ReferenceSurface {...props(doc1)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  await act(async () => { root!.render(<ReferenceSurface {...props(doc2)} />); await flush() })
  // The active request belongs to doc1; resolving it now must not paint or
  // publish doc1 while doc2 is the requested revision.
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(presented.some(frame => frame?.document === doc1)).toBe(false)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')
  expect(state.jobs).toHaveLength(3)
  expect(state.jobs[2].document).toBe(doc2)
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(doc2)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
})

test('retained wider frames from an earlier document revision are never reused', async () => {
  const doc0 = blank('Retained identity'), shape = node('rectangle', 0, 0, 20, 20)
  doc0.nodes[shape.id] = shape
  doc0.pages[0].children = [shape.id]
  const doc1 = revision(doc0, 12)
  const props = (document: DesignDocument, zoom: number) => ({
    document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom }, grid: false, backend: 'cpu' as const,
    onPresentation: (frame: PresentedFrame | null) => { presented.push(frame) },
  })

  await act(async () => { root!.render(<ReferenceSurface {...props(doc0, 0.5)} />); await flush() })
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(doc0)

  await act(async () => { root!.render(<ReferenceSurface {...props(doc1, 1)} />); await flush() })
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(doc1)

  // While the doc1 zoom-out request is pending, the wider retained doc0 frame
  // must not be selected over the displayed doc1 frame.
  await act(async () => { root!.render(<ReferenceSurface {...props(doc1, 0.25)} />); await flush() })
  expect(state.jobs).toHaveLength(3)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-reference-held')).toBe('latest')
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(doc1)
})

test('a synchronous history boundary rejects an in-flight frame before React renders the undo document', async () => {
  const doc0 = blank('History fence'), shape = node('rectangle', 0, 0, 20, 20)
  doc0.nodes[shape.id] = shape
  doc0.pages[0].children = [shape.id]
  const doc1 = revision(doc0, 15)
  let historyListener: ((document?: DesignDocument) => void) | undefined
  const subscribeHistoryChanges = (listener: (document?: DesignDocument) => void) => {
    historyListener = listener
    return () => { historyListener = undefined }
  }
  const props = (document: DesignDocument) => ({
    document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom: 1 }, grid: false, backend: 'cpu' as const,
    subscribeHistoryChanges,
    onPresentation: (frame: PresentedFrame | null) => { presented.push(frame) },
  })

  await act(async () => { root!.render(<ReferenceSurface {...props(doc0)} />); await flush() })
  expect(state.jobs).toHaveLength(1)
  expect(historyListener).toBeTypeOf('function')
  await act(async () => { historyListener!() })
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(presented.every(frame => frame === null)).toBe(true)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')

  await act(async () => { root!.render(<ReferenceSurface {...props(doc1)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(doc1)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')

  // If an external-store subscriber rendered the replacement snapshot before
  // the history event ran, that replacement request must remain live.
  const doc2 = revision(doc0, 25)
  await act(async () => { root!.render(<ReferenceSurface {...props(doc2)} />); await flush() })
  expect(state.jobs).toHaveLength(3)
  expect(state.jobs[2].document).toBe(doc2)
  await act(async () => { historyListener!(doc2) })
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(doc2)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
})
