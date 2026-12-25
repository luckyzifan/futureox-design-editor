// @vitest-environment jsdom
// Regression for #5997: undoing an inserted component instance on the CPU
// reference path must immediately replace the inserted instance's pixels with
// the exact pre-insert frame retained for the restored immutable document,
// while still requiring a fresh exact frame for detail readiness. A stale
// render awaiting the history fence must not expose retained pixels early.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { installTestGlobals } from './test-dom'

type Job = {
  document: DesignDocument
  options: { width: number; height: number; pageId: string; view: { x: number; y: number; zoom: number } }
  resolve: (result: unknown) => void
  reject: (error: unknown) => void
  settled: boolean
}
const state = vi.hoisted(() => ({ jobs: [] as Job[], markers: new WeakMap<object, number>() }))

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
    cancelPreview() {}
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

import { ReferenceSurface, type PresentedFrame } from './kernel/Surface'

let root: Root | undefined
let host: HTMLDivElement
let presented: (PresentedFrame | null)[]
const paintedByCanvas = new WeakMap<HTMLCanvasElement, number>()
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

function activeMarker() {
  const active = host.querySelectorAll<HTMLCanvasElement>('canvas[data-frame-visible="true"]')
  expect(active).toHaveLength(1)
  return paintedByCanvas.get(active[0])
}
function result(job: Job) {
  return {
    backend: 'cpu' as const,
    bytes: new Uint8Array(job.options.width * job.options.height * 4).fill(state.markers.get(job.document) ?? 0),
    milliseconds: 4, renderMs: 4, compileMs: 0, drawCalls: 1, triangles: 1,
    stats: { nodes: 1 }, reason: '',
  }
}
function resolveJob(job: Job) {
  expect(job.settled).toBe(false)
  job.settled = true
  job.resolve(result(job))
}
function undoFixture() {
  const base = blank('117'), master = node('frame', 24, 48, 29, 22)
  master.name = '200'
  master.component = { variants: {}, properties: {} }
  base.nodes[master.id] = master
  base.pages[0].children = [master.id]
  state.markers.set(base, 11)
  const editor = new Editor(base)
  editor.select([master.id])
  return { editor, before: editor.state.doc, master }
}
function surfaceProps(document: DesignDocument,
  subscribeHistoryChanges: (listener: (document?: DesignDocument) => void) => () => void) {
  return {
    document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom: 43 }, grid: false, backend: 'cpu' as const,
    subscribeHistoryChanges,
    onPresentation: (frame: PresentedFrame | null) => { presented.push(frame) },
  }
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
  state.markers = new WeakMap()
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

test('undoing a component instance insert immediately restores the retained pre-insert pixels', async () => {
  const { editor, before, master } = undoFixture()
  let historyListener: ((document?: DesignDocument) => void) | undefined
  const subscribeHistoryChanges = (listener: (document?: DesignDocument) => void) => {
    historyListener = listener
    return () => { historyListener = undefined }
  }
  try {
    await act(async () => { root!.render(<ReferenceSurface {...surfaceProps(before, subscribeHistoryChanges)} />); await flush() })
    resolveJob(state.jobs[0])
    await act(async () => { await flush() })
    expect(presented.at(-1)?.document).toBe(before)
    expect(activeMarker()).toBe(11)

    let inserted!: DesignDocument
    await act(async () => {
      const instanceId = editor.insertComponent(master.id, { x: -367.4, y: 897.4 })
      inserted = editor.state.doc
      expect(inserted.nodes[instanceId]).toBeDefined()
      state.markers.set(inserted, 22)
      root!.render(<ReferenceSurface {...surfaceProps(inserted, subscribeHistoryChanges)} />)
      await flush()
    })
    expect(state.jobs).toHaveLength(2)
    resolveJob(state.jobs[1])
    await act(async () => { await flush() })
    expect(presented.at(-1)?.document).toBe(inserted)
    expect(activeMarker()).toBe(22)

    await act(async () => {
      editor.undo()
      expect(editor.state.doc).toBe(before)
      historyListener?.(editor.state.doc)
      root!.render(<ReferenceSurface {...surfaceProps(editor.state.doc, subscribeHistoryChanges)} />)
      await flush()
    })
    expect(state.jobs).toHaveLength(3)
    expect(state.jobs[2].document).toBe(before)
    // The restored pre-insert snapshot already has exact pixels in a retained
    // slot; show them immediately while the fresh exact frame is still pending.
    expect(presented.at(-1)?.document).toBe(before)
    expect(presented.at(-1)?.preview).toBe(true)
    expect(activeMarker()).toBe(11)
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')

    resolveJob(state.jobs[2])
    await act(async () => { await flush() })
    expect(presented.at(-1)?.document).toBe(before)
    expect(presented.at(-1)?.preview).not.toBe(true)
    expect(activeMarker()).toBe(11)
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  } finally {
    editor.dispose()
  }
})

test('a restored snapshot rendered before its history event waits for the fence before reused pixels appear', async () => {
  const { editor, before, master } = undoFixture()
  let historyListener: ((document?: DesignDocument) => void) | undefined
  const subscribeHistoryChanges = (listener: (document?: DesignDocument) => void) => {
    historyListener = listener
    return () => { historyListener = undefined }
  }
  try {
    await act(async () => { root!.render(<ReferenceSurface {...surfaceProps(before, subscribeHistoryChanges)} />); await flush() })
    resolveJob(state.jobs[0])
    await act(async () => { await flush() })
    let inserted!: DesignDocument
    await act(async () => {
      editor.insertComponent(master.id, { x: -367.4, y: 897.4 })
      inserted = editor.state.doc
      state.markers.set(inserted, 22)
      root!.render(<ReferenceSurface {...surfaceProps(inserted, subscribeHistoryChanges)} />)
      await flush()
    })
    resolveJob(state.jobs[1])
    await act(async () => { await flush() })
    expect(activeMarker()).toBe(22)

    await act(async () => {
      editor.undo()
      expect(editor.state.doc).toBe(before)
      // An external-store subscriber renders before the history event arrives.
      root!.render(<ReferenceSurface {...surfaceProps(editor.state.doc, subscribeHistoryChanges)} />)
      await flush()
    })
    expect(state.jobs).toHaveLength(3)
    expect(presented.at(-1)?.document).toBe(inserted)
    expect(activeMarker()).toBe(22)

    await act(async () => {
      historyListener?.(before)
      await flush()
    })
    // The matching history event authenticates the restored snapshot, keeps the
    // freshly queued exact request live, and switches to its retained pixels.
    expect(state.jobs).toHaveLength(3)
    expect(state.jobs[2].document).toBe(before)
    expect(presented.at(-1)?.document).toBe(before)
    expect(presented.at(-1)?.preview).toBe(true)
    expect(activeMarker()).toBe(11)

    resolveJob(state.jobs[2])
    await act(async () => { await flush() })
    expect(presented.at(-1)?.document).toBe(before)
    expect(presented.at(-1)?.preview).not.toBe(true)
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  } finally {
    editor.dispose()
  }
})
