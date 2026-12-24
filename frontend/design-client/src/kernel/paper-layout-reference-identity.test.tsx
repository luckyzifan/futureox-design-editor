// @vitest-environment jsdom
// Layout switches project page backgrounds into a new immutable document with
// the same id. A late frame from the previous projection must not overwrite or
// hold pixels for the requested projection.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank, node, type DesignDocument } from '../model'
import { installTestGlobals } from '../test-dom'
import { interfacePreference } from '../interface-preference'
import { paperDocument } from '../sketch-appearance'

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
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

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
function projection(doc: DesignDocument, background: string): DesignDocument {
  return { ...doc, pages: doc.pages.map(page => ({ ...page, background })) }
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
  interfacePreference.reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('a late paper-projection frame for the old layout is rejected after switching back', async () => {
  const authored = blank('Paper layout'), shape = node('rectangle', 0, 0, 20, 20)
  authored.nodes[shape.id] = shape
  authored.pages[0].children = [shape.id]
  const sketch = projection(authored, '#f5f5f5')
  const props = (document: DesignDocument) => ({
    document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom: 1 }, grid: false, backend: 'cpu' as const,
    onPresentation: (frame: PresentedFrame | null) => { presented.push(frame) },
  })

  await act(async () => { root!.render(<ReferenceSurface {...props(authored)} />); await flush() })
  expect(state.jobs).toHaveLength(1)
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(authored)

  await act(async () => { root!.render(<ReferenceSurface {...props(sketch)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  expect(state.jobs[1].document).toBe(sketch)
  // Switch back to Figma (authored identity) before the Sketch frame returns.
  await act(async () => { root!.render(<ReferenceSurface {...props(authored)} />); await flush() })
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(presented.some(frame => frame?.document === sketch)).toBe(false)
  expect(state.jobs).toHaveLength(3)
  expect(state.jobs[2].document).toBe(authored)
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(authored)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
})

test('Sketch paper history fence keeps the restored undo request live (#5957)', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const before = blank('Sketch undo'), shape = node('vector', 0, 0, 10, 10)
  before.nodes[shape.id] = shape
  before.pages[0].children = [shape.id]
  const reverted = { ...before, nodes: { ...before.nodes, [shape.id]: { ...shape, transform: [1, 0, 0, 1, 7, 9] as typeof shape.transform } } }
  const projectedBefore = paperDocument(before, before.pages[0].id, '#121212')
  const projectedReverted = paperDocument(reverted, reverted.pages[0].id, '#121212')
  expect(projectedReverted).not.toBe(reverted)
  expect(projectedReverted).not.toBe(projectedBefore)
  let historyListener: ((document?: DesignDocument) => void) | undefined
  const props = (document: DesignDocument) => ({
    document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom: 1 }, grid: false, backend: 'cpu' as const,
    subscribeHistoryChanges: (listener: (document?: DesignDocument) => void) => {
      historyListener = listener
      return () => { historyListener = undefined }
    },
    onPresentation: (frame: PresentedFrame | null) => { presented.push(frame) },
  })

  await act(async () => { root!.render(<ReferenceSurface {...props(projectedBefore)} />); await flush() })
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(projectedBefore)

  // Undo renders the restored Sketch projection from the external-store
  // subscriber before the history listener receives the authored document.
  await act(async () => { root!.render(<ReferenceSurface {...props(projectedReverted)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  expect(state.jobs[1].document).toBe(projectedReverted)
  await act(async () => { historyListener!(reverted) })
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(projectedReverted)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')

  // Negative control: a history event for a different authored document still
  // invalidates the in-flight request for the current projection.
  await act(async () => { root!.render(<ReferenceSurface {...props(projectedBefore)} />); await flush() })
  expect(state.jobs).toHaveLength(3)
  const presentedBeforeInvalidation = presented.length
  await act(async () => { historyListener!(reverted) })
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(presented.length).toBe(presentedBeforeInvalidation)
  expect(presented.at(-1)?.document).toBe(projectedReverted)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')
})

test('retained wider frames from the prior paper projection are not reused across layout identities', async () => {
  const authored = blank('Retained paper'), shape = node('rectangle', 0, 0, 20, 20)
  authored.nodes[shape.id] = shape
  authored.pages[0].children = [shape.id]
  const sketch = projection(authored, '#f5f5f5')
  const props = (document: DesignDocument, zoom: number) => ({
    document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom }, grid: false, backend: 'cpu' as const,
    onPresentation: (frame: PresentedFrame | null) => { presented.push(frame) },
  })

  await act(async () => { root!.render(<ReferenceSurface {...props(authored, 0.5)} />); await flush() })
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(authored)

  await act(async () => { root!.render(<ReferenceSurface {...props(sketch, 1)} />); await flush() })
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(sketch)

  // The wider authored-layout frame must not be selected while the Sketch
  // zoom-out request is still pending.
  await act(async () => { root!.render(<ReferenceSurface {...props(sketch, 0.25)} />); await flush() })
  expect(state.jobs).toHaveLength(3)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-reference-held')).toBe('latest')
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(sketch)
})
