// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { createClip } from './animation'
import { AnimationPreview } from './AnimationPanel'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { mockRender, mockSave, mockProbe } = vi.hoisted(() => ({
  // Valid 1x1 transparent PNG (offline raster decode needs a real container).
  mockRender: vi.fn(async () => ({
    bytes: Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
      0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54,
      0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
      0x0d, 0x0a, 0x2d, 0xb4,
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]),
    width: 1,
    height: 1,
  })),
  mockSave: vi.fn(async () => 'saved' as const),
  mockProbe: vi.fn(async () => ({ ok: false as const, message: 'missing' })),
}))

vi.mock('./kernel/client', () => ({
  KernelClient: class {
    render = mockRender
    dispose = vi.fn()
  },
}))

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => <div data-testid="mock-kernel-surface" />,
}))

vi.mock('./motion-export-delivery', () => ({
  saveMotionExportBlob: mockSave,
  probeDesktopVideoEncode: mockProbe,
}))

const { mockVideo } = vi.hoisted(() => ({ mockVideo: { available: false } }))
vi.mock('./desktop', () => ({
  desktopBridge: () =>
    mockVideo.available
      ? { version: 1, videoEncode: { status: async () => ({ status: 'ok' as const, available: true }), encode: vi.fn() } }
      : undefined,
}))

const cleanupCallbacks: (() => void)[] = []

afterEach(() => {
  while (cleanupCallbacks.length) cleanupCallbacks.pop()?.()
  mockRender.mockClear()
  mockSave.mockClear()
  mockProbe.mockClear()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  vi.restoreAllMocks()
})

function mountElement(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  act(() => {
    root.render(element)
  })
  const unmount = () => {
    act(() => {
      root.unmount()
    })
    host.remove()
  }
  cleanupCallbacks.push(unmount)
  return { host, root, unmount }
}

async function flushUntil(check: () => boolean, limit = 400) {
  for (let i = 0; i < limit && !check(); i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
  return check()
}

test('dispose releases live blur listeners and no live blur update reaches them afterwards', () => {
  const originalResize = globalThis.ResizeObserver
  if (typeof originalResize !== 'function')
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  cleanupCallbacks.push(() => {
    if (typeof originalResize !== 'function') globalThis.ResizeObserver = originalResize
  })

  const editor = new Editor(blank('liveblur-dispose'))
  try {
    let fired = 0
    const unsubscribe = editor.subscribeLiveBlur(() => { fired++ })
    const live: { session: number; page: string; documentId: string; nodeId: string; effectId: string } = {
      session: 1, page: 'p', documentId: 'd', nodeId: 'n', effectId: 'e',
    }
    editor.setLiveBlur(live)
    expect(fired).toBe(1)

    editor.dispose()
    // Public API: after dispose the readout stays quiet even if a late gesture
    // lands on the disposed editor.
    editor.setLiveBlur({ ...live, session: 2 })
    expect(fired).toBe(1)
    // Regression: dispose must also release the subscribers themselves; the
    // set is otherwise the one listener collection the editor keeps alive.
    const store = editor as unknown as { liveBlurListeners: Set<unknown>; liveBlur: unknown }
    expect(store.liveBlurListeners.size).toBe(0)
    expect(store.liveBlur).toBeNull()
    unsubscribe()
    expect(store.liveBlurListeners.size).toBe(0)
  } finally {
    editor.dispose()
  }
})

test('a stale offline raster export never reaches URL.createObjectURL', async () => {
  const originalResize = globalThis.ResizeObserver
  let roCallback: ResizeObserverCallback | null = null
  class StubRO {
    constructor(cb: ResizeObserverCallback) { roCallback = cb }
    observe() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = StubRO as unknown as typeof ResizeObserver
  cleanupCallbacks.push(() => { globalThis.ResizeObserver = originalResize })

  const createdUrls: string[] = []
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:stale-export-${createdUrls.length}`
    createdUrls.push(url)
    return url
  })

  const doc = blank('stale-export')
  const rect = node('rectangle', 0, 0, 80, 80)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const clip = createClip(doc, doc.pages[0].id, [rect.id])
  doc.animations = [clip]

  let releaseSave: (() => void) | undefined
  const saveGate = new Promise<void>(resolve => { releaseSave = resolve })
  mockSave.mockImplementation(async () => {
    await saveGate
    return 'saved'
  })

  const { host, unmount } = mountElement(
    <AnimationPreview document={doc} clip={clip} onClose={() => {}} />,
  )
  await act(async () => { await Promise.resolve() })
  act(() => {
    roCallback?.([{ contentRect: { width: 800, height: 450 } } as ResizeObserverEntry], {} as ResizeObserver)
  })

  const gifButton = host.querySelector<HTMLButtonElement>('[data-testid="preview-export-gif"]')
  expect(gifButton).not.toBeNull()
  await act(async () => { gifButton?.click() })
  expect(await flushUntil(() => mockSave.mock.calls.length > 0)).toBe(true)

  // Closing the panel while the host save is still in flight makes the running
  // export stale: the unmount cleanup nulls exportClient.current.
  unmount()
  releaseSave?.()
  await flushUntil(() => createdUrls.length > 0, 50)

  expect(createObjectURL).not.toHaveBeenCalled()
  expect(createdUrls).toEqual([])
})
