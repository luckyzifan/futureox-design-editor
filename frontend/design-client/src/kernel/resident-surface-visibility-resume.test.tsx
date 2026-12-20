// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { notifyMemoryReclaim } from './memory-reclaim-bus'
import { ResidentCompositeSurface } from './ResidentCompositeSurface'

vi.mock('./resident-presentation', () => ({
  ResidentPresentation: class {
    stage() { return undefined }
    resolve() {}
    snapshotResolver() { return () => undefined }
    setPanActive() { return false }
    retirePendingBitmaps() {}
  },
}))
vi.mock('./content-plane', () => ({ registerContentPlane: () => () => {} }))
vi.mock('./interaction-renderer', () => ({
  InteractionRenderer: class {
    tiles = []
    ready = false
    lastSampleMs = 0
    lastSampleCompileMs = 0
    lastSampleGraphMs = 0
    lastSampleCheckpointMs = 0
    dispose() {}
    prepare() {}
    items() { return null }
  },
}))
vi.mock('./page-translation', () => ({
  PageTranslation: class {
    tiles = []
    prepare() { return false }
    clear() {}
  },
}))

const roots: ReturnType<typeof createRoot>[] = []
let dom: any

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  Object.defineProperty(dom.window.document, 'hidden', { configurable: true, value: false })
  Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, value: 'visible' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLCanvasElement', 'Node', 'Event']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
})

afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount())
  roots.length = 0
  dom.window.close()
  vi.unstubAllGlobals()
})

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' })
  document.dispatchEvent(new Event('visibilitychange'))
}

test('ResidentCompositeSurface skips redundant present on quick alt-tab and re-composites on rAF after background reclaim-memory', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const rafQueue: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafQueue.push(cb)
    return rafQueue.length
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  HTMLCanvasElement.prototype.transferControlToOffscreen = vi.fn(() => ({} as OffscreenCanvas))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)

  const client = {
    attachPresentation: vi.fn(),
    present: vi.fn(),
    releasePresented: vi.fn(),
    presentationDiagnosticsEnabled: () => false,
  }
  const tileItem = {
    tile: { serial: 1, gpuTile: 42, key: 'tile-1', x: 0, y: 0, width: 256, height: 256, zoom: 1, bytes: new Uint8Array() },
    active: true,
    layer: 0,
  }
  const props = {
    client,
    items: [tileItem],
    view: { x: 0, y: 0, zoom: 1 },
    width: 256,
    height: 256,
    dpr: 2,
    pageId: 'page-1',
    rasterProfile: 'analytic',
    backend: 'webgpu',
    sourceDocument: { id: 'doc-1' },
    translationItems: [],
    allowPageTranslation: false,
    onReady: vi.fn(),
    onGone: vi.fn(),
    onFailure: vi.fn(),
    presentation: null,
  }

  await act(async () => root.render(<ResidentCompositeSurface {...(props as any)} />))
  expect(client.present).toHaveBeenCalledTimes(1)

  // Staying visible does not spuriously re-present.
  setDocumentHidden(false)
  expect(client.present).toHaveBeenCalledTimes(1)

  // Short hide/show without background reclaim-memory does not trigger a
  // redundant WebGPU swapchain present.
  setDocumentHidden(true)
  expect(client.present).toHaveBeenCalledTimes(1)
  setDocumentHidden(false)
  expect(rafQueue).toHaveLength(0)
  expect(client.present).toHaveBeenCalledTimes(1)

  // Long hide with background reclaim-memory schedules one rAF re-composite on
  // foreground return to warm presenter backbuffer from live GPU tiles.
  setDocumentHidden(true)
  notifyMemoryReclaim()
  expect(client.present).toHaveBeenCalledTimes(1)
  setDocumentHidden(false)
  expect(rafQueue).toHaveLength(1)
  expect(client.present).toHaveBeenCalledTimes(1)
  rafQueue.shift()!(16)
  expect(client.present).toHaveBeenCalledTimes(2)
  expect(client.present.mock.calls[1][0].items).toHaveLength(1)
  expect(client.present.mock.calls[1][0].items[0].tile.gpuTile).toBe(42)

  // Cleanup removes listener cleanly.
  await act(async () => root.unmount())
  roots.length = 0
  setDocumentHidden(true)
  notifyMemoryReclaim()
  setDocumentHidden(false)
  expect(rafQueue).toHaveLength(0)
  expect(client.present).toHaveBeenCalledTimes(2)
})
