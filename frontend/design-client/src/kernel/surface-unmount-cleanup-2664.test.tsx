// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank } from '../model'

const state = vi.hoisted(() => ({
  navigating: true,
  sequence: 1,
}))

vi.mock('./use-navigation-zoom', () => ({
  useNavigationZoom: (view: unknown, _identity: string, enabled: boolean) => ({
    active: enabled && state.navigating,
    suspended: false,
    sample: enabled && state.navigating ? { sequence: state.sequence, view } : undefined,
  }),
}))
vi.mock('./TileCompositeSurface', () => ({ TileCompositeSurface: () => null }))
vi.mock('./ResidentCompositeSurface', () => ({ ResidentCompositeSurface: () => null }))
vi.mock('./use-zoom-activity', () => ({ useZoomActivity: () => true, useCameraActivity: () => true }))
vi.mock('./presentation', async original => ({
  ...(await original<Record<string, unknown>>()),
  useDevicePixelRatio: () => 1,
  useDisplayCapability: () => undefined,
}))

beforeEach(() => {
  vi.stubEnv('VITE_DESIGN_NATIVE_NAVIGATION', '0')
  state.navigating = true
  state.sequence = 1
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetModules()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
})

test('Surface coalesces CPU motion, cancels at rest and disposes on unmount (#2664 / #1917)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WebGL2RenderingContext', function () {})
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      preparation: {
        open: async () => 'owned',
        close: async () => {},
        request: async (_id: unknown, r: { args: unknown[] }) => ({ id: 1, value: JSON.stringify(r.args[0]) }),
      },
    },
  })

  class WorkerStub {
    static instances: WorkerStub[] = []
    messages: Record<string, unknown>[] = []
    onmessage?: (event: unknown) => void
    constructor() { WorkerStub.instances.push(this) }
    postMessage(m: Record<string, unknown>) { this.messages.push(m) }
    terminate() {}
  }
  vi.stubGlobal('Worker', WorkerStub)

  const { KernelClient } = await import('./client')
  const cancelSpy = vi.spyOn(KernelClient.prototype, 'cancelPreview')
  const disposeSpy = vi.spyOn(KernelClient.prototype, 'dispose')
  const { KernelSurface } = await import('./Surface')
  const doc = blank('Surface unmount')
  const container = document.createElement('div')
  const root = createRoot(container)
  const props = {
    document: doc,
    pageId: doc.pages[0].id,
    width: 120,
    height: 120,
    view: { x: 0, y: 0, zoom: 1 },
    grid: false,
    backend: 'cpu' as const,
  }

  try {
    await act(async () => { root.render(<KernelSurface {...props} />) })
    // Wait until the initial schedule owns a pending preview request
    await vi.waitFor(() => expect(WorkerStub.instances.length).toBeGreaterThan(0))
    const callsBeforeChange = cancelSpy.mock.calls.length

    // Repeated camera changes must not starve a running CPU frame.
    state.sequence = 2
    await act(async () => { root.render(<KernelSurface {...props} view={{ x: 40, y: 0, zoom: 2 }} />) })
    expect(cancelSpy.mock.calls.length).toBe(callsBeforeChange)
    state.navigating = false
    await act(async () => { root.render(<KernelSurface {...props} view={{ x: 60, y: 0, zoom: 2 }} />) })
    expect(cancelSpy.mock.calls.length).toBeGreaterThan(callsBeforeChange)
  } finally {
    await act(async () => { root.unmount() })
    expect(disposeSpy).toHaveBeenCalledOnce()
    disposeSpy.mockRestore()
    cancelSpy.mockRestore()
  }
})

test('ProgressiveSurface marks navigationScheduleMounted false BEFORE releaseSchedule runs on unmount (#2664 / #1917)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WebGL2RenderingContext', function () {})
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      preparation: {
        open: async () => 'owned',
        close: async () => {},
        request: async (_id: unknown, r: { args: unknown[] }) => ({ id: 1, value: JSON.stringify(r.args[0]) }),
      },
    },
  })

  class WorkerStub {
    static instances: WorkerStub[] = []
    messages: Record<string, unknown>[] = []
    onmessage?: (event: unknown) => void
    constructor() { WorkerStub.instances.push(this) }
    postMessage(m: Record<string, unknown>) { this.messages.push(m) }
    terminate() {}
    requests() { return this.messages.filter(m => m.id && !m.command) }
  }
  vi.stubGlobal('Worker', WorkerStub)

  const { ProgressiveSurface } = await import('./ProgressiveSurface')
  const doc = blank('Progressive unmount')
  const container = document.createElement('div')
  const root = createRoot(container)
  const props = {
    document: doc,
    pageId: doc.pages[0].id,
    width: 100,
    height: 100,
    view: { x: 0, y: 0, zoom: 1 },
    grid: false,
    backend: 'cpu' as const,
    onFallback: vi.fn(),
  }

  try {
    await act(async () => { root.render(<ProgressiveSurface {...props} />) })
    const worker = WorkerStub.instances[0]
    await vi.waitFor(() => expect(worker.requests()).toHaveLength(1))
    const firstId = worker.requests()[0].id

    // Unmount while the schedule key is still equal to navigationSchedulePending.
    // Because the mounted-flag effect is registered BEFORE the schedule effect,
    // unmount sets navigationScheduleMounted=false first so releaseSchedule()
    // cancels the preview request instead of returning early.
    await act(async () => { root.unmount() })
    expect(worker.messages.filter(m => m.command === 'cancel-request').map(m => m.requestId)).toEqual([firstId])
  } finally {
    await act(async () => { root.unmount() })
  }
})
