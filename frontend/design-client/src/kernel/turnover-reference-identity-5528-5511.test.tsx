// @vitest-environment jsdom
// Regression boundary for stale CPU reference frames (#5528/#5511): edits and
// undo replace immutable document snapshots while keeping the same document id,
// page and session epoch. A frame from another revision or history boundary
// must never publish, replace the displayed pixels, or be reused from a
// retained slot after the replacement frame arrives.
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
const state = vi.hoisted(() => ({ jobs: [] as Job[], markers: new WeakMap<object, number>() }))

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
    // A worker can deliver a result after cancellation raced the control
    // message. The surface itself must reject the stale document/history.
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
const paintedByCanvas = new WeakMap<HTMLCanvasElement, number>()
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

function marker(document: DesignDocument) { return state.markers.get(document) ?? 0 }
function result(job: Job) {
  return {
    backend: 'cpu' as const,
    bytes: new Uint8Array(job.options.width * job.options.height * 4).fill(marker(job.document)),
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
  job.resolve(result(job))
}
function revision(base: DesignDocument, x: number, angle = 0): DesignDocument {
  const id = base.pages[0].children[0]
  const c = Math.cos(angle), s = Math.sin(angle)
  return { ...base, nodes: { ...base.nodes, [id]: { ...base.nodes[id], transform: [c, s, -s, c, x, 0] } } }
}
function activeMarker() {
  const active = host.querySelectorAll<HTMLCanvasElement>('canvas[data-frame-visible="true"]')
  expect(active).toHaveLength(1)
  return paintedByCanvas.get(active[0])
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
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return {
      putImageData: (image: { data: Uint8ClampedArray }) => paintedByCanvas.set(this, image.data[0]),
      clearRect: vi.fn(), drawImage: vi.fn(),
    }
  } as unknown as HTMLCanvasElement['getContext'])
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

test('#5528 a rotated frame finishing after undo cannot replace the restored horizontal frame', async () => {
  const base = blank('Turnover')
  const shape = node('rectangle', 0, 0, 147, 21)
  base.nodes[shape.id] = shape
  base.pages[0].children = [shape.id]
  const rotated = revision(base, 0, Math.PI / 18)
  const undone = revision(base, 0)
  state.markers.set(base, 11)
  state.markers.set(rotated, 22)
  state.markers.set(undone, 33)
  const props = (document: DesignDocument) => ({
    document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom: 1 }, grid: false, backend: 'cpu' as const,
    onPresentation: (frame: PresentedFrame | null) => { presented.push(frame) },
  })

  await act(async () => { root!.render(<ReferenceSurface {...props(base)} />); await flush() })
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(base)
  expect(activeMarker()).toBe(11)

  // A slow rotation render starts, then undo publishes a new horizontal
  // snapshot before the rotation frame returns.
  await act(async () => { root!.render(<ReferenceSurface {...props(rotated)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  await act(async () => { root!.render(<ReferenceSurface {...props(undone)} />); await flush() })
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(presented.some(frame => frame?.document === rotated)).toBe(false)
  expect(activeMarker()).toBe(11)

  // The undo frame is still live and eventually paints the horizontal state.
  expect(state.jobs).toHaveLength(3)
  expect(state.jobs[2].document).toBe(undone)
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(undone)
  expect(activeMarker()).toBe(33)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
})

test('#5528 the undo history boundary invalidates queued work before React publishes the restored document', async () => {
  const base = blank('History fence')
  const shape = node('rectangle', 0, 0, 147, 21)
  base.nodes[shape.id] = shape
  base.pages[0].children = [shape.id]
  const rotated = revision(base, 0, Math.PI / 18)
  const undone = revision(base, 0)
  state.markers.set(base, 1)
  state.markers.set(rotated, 2)
  state.markers.set(undone, 3)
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

  await act(async () => { root!.render(<ReferenceSurface {...props(rotated)} />); await flush() })
  expect(state.jobs).toHaveLength(1)
  expect(historyListener).toBeTypeOf('function')
  // The undo event arrives before React renders the replacement snapshot.
  await act(async () => { historyListener!(undone) })
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(presented.some(frame => frame?.document === rotated)).toBe(false)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')

  await act(async () => { root!.render(<ReferenceSurface {...props(undone)} />); await flush() })
  expect(state.jobs).toHaveLength(2)
  expect(state.jobs[1].document).toBe(undone)
  // If the external-store subscriber already rendered the undo snapshot, the
  // history event must not cancel that new request.
  await act(async () => { historyListener!(undone) })
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(undone)
  expect(activeMarker()).toBe(3)
})

test('#5511 retained wider frames from an earlier revision never paint over the current selection', async () => {
  const base = blank('Retained revision')
  const shape = node('rectangle', 0, 0, 147, 21)
  base.nodes[shape.id] = shape
  base.pages[0].children = [shape.id]
  const shifted = revision(base, 8)
  state.markers.set(base, 41)
  state.markers.set(shifted, 52)
  const props = (document: DesignDocument, zoom: number) => ({
    document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom }, grid: false, backend: 'cpu' as const,
    onPresentation: (frame: PresentedFrame | null) => { presented.push(frame) },
  })

  // Wider fit frame from the old revision stays in a retained slot.
  await act(async () => { root!.render(<ReferenceSurface {...props(base, 0.25)} />); await flush() })
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(base)

  // The text moves; the new revision's tighter frame displays.
  await act(async () => { root!.render(<ReferenceSurface {...props(shifted, 1)} />); await flush() })
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(shifted)
  expect(activeMarker()).toBe(52)

  // Zooming out keeps the wider old-revision bitmap out of the DOM canvas so
  // the painted text cannot drift away from the live selection box.
  await act(async () => { root!.render(<ReferenceSurface {...props(shifted, 0.5)} />); await flush() })
  expect(state.jobs).toHaveLength(3)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-reference-held')).toBe('latest')
  expect(activeMarker()).toBe(52)
  resolveJob(state.jobs[2])
  await act(async () => { await flush() })
  expect(presented.at(-1)?.document).toBe(shifted)
  expect(activeMarker()).toBe(52)
})
