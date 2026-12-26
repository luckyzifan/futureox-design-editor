// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { blank } from './model'
import type { PresentedFrame } from './kernel/Surface'
import { usePrototypeFrameLayers, type PrototypeVisualLayer } from './prototype-frame-layers'

test('returning to A before B paints keeps A visible until the new A surface presents', () => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.createElement('div'))
  const doc = blank()
  const frame = { document: doc, pageId: doc.pages[0].id } as PresentedFrame
  const layer: PrototypeVisualLayer = { key: 'A', document: doc, pageId: frame.pageId,
    width: 100, height: 80, x: 0, y: 0, left: 0, top: 0, transform: '', transformOrigin: '', opacity: 1, zoom: 1 }
  let current!: ReturnType<typeof usePrototypeFrameLayers>
  function Host({ screen }: { screen: PrototypeVisualLayer }) {
    current = usePrototypeFrameLayers(screen)
    return null
  }
  const visit = (screen: PrototypeVisualLayer) => act(() => root.render(<Host screen={screen} />))
  try {
    visit(layer)
    const first = current.onActiveLayerPresented
    const originalSurface = current.activeSurfaceId
    act(() => first(frame))
    visit({ ...layer, key: 'B' })
    const pending = current.onActiveLayerPresented
    expect(current.retainedVisualLayer).toBe(layer)
    visit({ ...layer })
    expect(current.retainedVisualLayer).toBe(layer)
    expect(current.retainedSurfaceId).toBe(originalSurface)
    expect(current.activeSurfaceId).not.toBe(originalSurface)
    act(() => { first(frame); pending(frame); current.onActiveLayerPresented(null) })
    expect(current.retainedVisualLayer).toBe(layer)
    act(() => current.onActiveLayerPresented(frame))
    expect(current.retainedVisualLayer).toBeNull()
    visit({ ...layer, zoom: 2 })
    expect(current.retainedVisualLayer).toBeNull()
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
