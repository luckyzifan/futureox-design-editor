// DOM is scoped per test. This checks the frame flag only. It does not
// submit a WebGPU device or certify pixels.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { ResidentCompositeSurface } from './ResidentCompositeSurface'
import { blank } from '../model'

vi.mock('./content-plane', () => ({ registerContentPlane: () => () => {} }))
vi.mock('./interaction-renderer', () => ({ InteractionRenderer: class {
  tiles: never[] = []
  ready = false
  lastSampleMs = 0
  lastSampleCompileMs = 0
  lastSampleGraphMs = 0
  dispose() {}
  prepare() {}
  items() { return null }
} }))
vi.mock('./page-translation', () => ({ PageTranslation: class {
  tiles: never[] = []
  prepare() { return false }
  clear() {}
} }))

let dom: JSDOM
const roots: ReturnType<typeof createRoot>[] = []
afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount())
  roots.length = 0
  dom.window.close()
  vi.unstubAllGlobals()
})

test('a closer camera submits the retained picture under a ready finer tile', async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLCanvasElement', 'Node', 'Event'] as const)
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  HTMLCanvasElement.prototype.transferControlToOffscreen = () => ({} as OffscreenCanvas)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  const doc = blank('zoom')
  const presented = vi.fn()
  const client = {
    attachPresentation: vi.fn(),
    present: presented,
    releasePresented: vi.fn(),
    presentationDiagnosticsEnabled: () => false,
    onPresentation: undefined as ((stats: Record<string, unknown>) => void) | undefined,
  }
  const tile = { serial: 1, gpuTile: 7, key: 'coarse', x: 0, y: 0, width: 256, height: 256, zoom: 2, bytes: new Uint8Array() }
  const view = { x: 0, y: 0, zoom: 1 }
  const props = {
    client, items: [{ tile, active: true, layer: 1 }], view, width: 128, height: 128, dpr: 2,
    pageId: doc.pages[0].id, rasterProfile: 'analytic', backend: 'webgpu', sourceDocument: doc,
    translationItems: [], allowPageTranslation: false, onReady: vi.fn(), onGone: vi.fn(), onFailure: vi.fn(),
    presentation: {
      document: doc, pageId: doc.pages[0].id, epoch: 0, view, width: 128, height: 128, pixelRatio: 2, managed: false,
    },
  }
  await act(async () => root.render(<ResidentCompositeSurface {...props as never} />))
  const first = presented.mock.calls.at(-1)?.[0]
  expect(first?.zoomUnderlay).toBeUndefined()
  await act(async () => client.onPresentation?.({
    presented: {
      presentationId: first.presentationId, view, width: 128, height: 128, dpr: 2, interaction: false, ids: [7],
    },
  }))
  const closer = { x: -64, y: -64, zoom: 2 }
  const fine = { ...tile, serial: 2, gpuTile: 9, key: 'fine', zoom: 8 }
  await act(async () => root.render(<ResidentCompositeSurface {...props as never} view={closer} items={[{ tile: fine, active: true, layer: 2 }]} />))
  expect(presented.mock.calls.at(-1)?.[0].zoomUnderlay).toBe(true)
  await act(async () => root.render(<ResidentCompositeSurface {...props as never} view={closer} items={[{ tile, active: true, layer: 1 }]} />))
  expect(presented.mock.calls.at(-1)?.[0].zoomUnderlay).toBeUndefined()
})
