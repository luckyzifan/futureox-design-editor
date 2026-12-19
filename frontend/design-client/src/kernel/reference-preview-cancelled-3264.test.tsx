// @vitest-environment jsdom
// Regression test for Linux canvas status issue #3264: a superseded live preview
// must not paint its internal PREVIEW_CANCELLED code as a red render failure.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { blank } from '../model'

const state = vi.hoisted(() => ({ zoom: false, pending: false, cancels: 0, outcome: 'cancel' as 'cancel' | 'error', renders: 0 }))

vi.mock('./client', () => ({
  RETAINED_DOCUMENT_RELEASE_MS: 1500,
  backendPreference: () => 'cpu',
  gpuColdStartReference: false,
  renderExecutionPolicy: {
    desktopDisplay: true,
    desktopFullMath: true,
    cpuOnly: true,
    hdrCompositing: false,
    imageMips: false,
    imageAtlas: false,
  },
  KernelClient: class {
    render() {
      state.renders++
      if (state.pending) return new Promise(() => {})
      return Promise.reject(new Error(state.outcome === 'cancel' ? 'PREVIEW_CANCELLED' : 'GPU surface exploded'))
    }
    cancelPreview() { state.cancels++ }
    dispose() {}
  },
}))
vi.mock('./ProgressiveSurface', () => ({ ProgressiveSurface: () => null }))
vi.mock('./use-navigation-zoom', () => ({
  useNavigationZoom: () => ({
    active: state.zoom, suspended: false, panEnabled: true, sample: state.zoom ? { sequence: 1 } : undefined,
    zoomingIn: state.zoom, zoomingOut: false, panAfterZoomOut: false,
  }),
}))
vi.mock('./presentation', async original => ({
  ...(await original<typeof import('./presentation')>()),
  useDevicePixelRatio: () => 1,
  useDisplayCapability: () => undefined,
}))

import { ReferenceSurface } from './Surface'

let root: Root | undefined
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.innerHTML = ''
  state.zoom = state.pending = false
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#3264 a cancelled live preview is not shown as a red render failure while a file opens', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  })
  const doc = blank('Open')
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const onRenderFailure = vi.fn()
  const props = {
    document: doc,
    pageId: doc.pages[0].id,
    width: 800,
    height: 600,
    view: { x: 0, y: 0, zoom: 1 },
    grid: false,
    backend: 'cpu' as const,
    onRenderFailure,
  }
  state.outcome = 'cancel'
  state.renders = 0
  await act(async () => {
    root!.render(<ReferenceSurface {...props} />)
    await new Promise(resolve => setTimeout(resolve, 20))
  })
  expect(state.renders).toBe(1)
  const status = host.querySelector('.kernel-status')!
  expect(status.className).not.toContain('error')
  expect(status.textContent).not.toContain('PREVIEW_CANCELLED')
  expect(host.textContent).not.toContain('PREVIEW_CANCELLED')
  expect(onRenderFailure).not.toHaveBeenCalled()
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')

  state.outcome = 'error'
  await act(async () => {
    root!.render(<ReferenceSurface {...props} view={{ x: 0, y: 0, zoom: 2 }} />)
    await new Promise(resolve => setTimeout(resolve, 20))
  })
  expect(host.querySelector('.kernel-status.error')?.textContent).toBe('GPU surface exploded')
  expect(onRenderFailure).toHaveBeenCalledOnce()
})

test.each([false, true])('active CPU wheel navigation coalesces camera frames without cancelling the in-flight preview (hold=%s)', async hold => {
  vi.stubEnv('VITE_DESIGN_NAVIGATION_SCHEDULE_HOLD', hold ? '1' : '0')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const doc = blank('Active zoom')
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const props = {
    document: doc, pageId: doc.pages[0].id, width: 800, height: 600,
    grid: false, backend: 'cpu' as const,
  }
  const render = async (zoom: number) => act(async () => {
    root!.render(<ReferenceSurface {...props} view={{ x: 0, y: 0, zoom }} />)
  })
  state.pending = state.zoom = true
  state.renders = state.cancels = 0
  await render(2)
  expect(state.renders).toBe(1)
  await render(3)
  await render(1.5)
  // The active CPU preview keeps running and the latest camera waits in the
  // single pending slot; no replacement request or cancellation is queued.
  expect(state.cancels).toBe(0)
  expect(state.renders).toBe(1)
  // Once navigation is idle, a new camera still cancels obsolete work.
  state.zoom = false
  await render(0.5)
  expect(state.cancels).toBeGreaterThan(0)
})

test.each([false, true])('reference wheel quiet preserves an identical in-flight exact frame unless a sample was held (hold=%s)', async hold => {
  vi.stubEnv('VITE_DESIGN_NAVIGATION_SCHEDULE_HOLD', hold ? '1' : '0')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const doc = blank('Zoom')
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const props = {
    document: doc, pageId: doc.pages[0].id, width: 800, height: 600,
    grid: false, backend: 'cpu' as const,
  }
  const render = async (zoom: number) => act(async () => {
    root!.render(<ReferenceSurface {...props} view={{ x: 0, y: 0, zoom }} />)
  })
  state.pending = state.zoom = true
  state.renders = state.cancels = 0
  await render(2)
  expect(state.renders).toBe(1)
  const initial = state.cancels
  state.zoom = false
  await render(2)
  expect(state.cancels).toBe(initial + Number(hold))
  const quiet = state.cancels
  await render(1)
  expect(state.cancels).toBeGreaterThan(quiet)
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')
})
