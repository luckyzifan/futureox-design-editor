import { afterEach, expect, test, vi } from 'vitest'
import { createCanvasEdgeAutoScroll } from './canvas-edge-autoscroll'
import { installTestGlobals } from './test-dom'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

test('#6243 reentrant tick sync keeps one pending rAF and stop leaks none', () => {
  let nextId = 0
  const frames = new Map<number, FrameRequestCallback>()
  const cancelled: number[] = []
  installTestGlobals({
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = ++nextId
      frames.set(id, callback)
      return id
    },
    cancelAnimationFrame: (id: number) => { cancelled.push(id); frames.delete(id) },
  })
  let steps = 0
  let scroll: ReturnType<typeof createCanvasEdgeAutoScroll>
  scroll = createCanvasEdgeAutoScroll(() => {
    steps++
    scroll.sync(true)
    return true
  })
  scroll.sync(true)
  for (let frame = 0; frame < 12; frame++) {
    expect(frames.size).toBe(1)
    const pending = [...frames.values()]
    frames.clear()
    for (const callback of pending) callback(frame * 16)
  }
  expect(steps).toBe(12)
  expect(frames.size).toBe(1)
  scroll.stop()
  expect(frames.size).toBe(0)
  expect(cancelled).toHaveLength(1)
})
