// @vitest-environment jsdom
// Regression test for Linux canvas status issue #3264: a superseded live preview
// must not paint its internal PREVIEW_CANCELLED code as a red render failure.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { blank } from '../model'

const state = vi.hoisted(() => ({ outcome: 'cancel' as 'cancel' | 'error', renders: 0 }))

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
      return Promise.reject(new Error(state.outcome === 'cancel' ? 'PREVIEW_CANCELLED' : 'GPU surface exploded'))
    }
    cancelPreview() {}
    dispose() {}
  },
}))
vi.mock('./ProgressiveSurface', () => ({ ProgressiveSurface: () => null }))
vi.mock('./use-navigation-zoom', () => ({
  useNavigationZoom: () => ({
    active: false, suspended: false, panEnabled: true, sample: undefined,
    zoomingIn: false, zoomingOut: false, panAfterZoomOut: false,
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
