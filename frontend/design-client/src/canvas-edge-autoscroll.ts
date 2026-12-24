import type { CanvasCamera } from './canvas-camera'
import type { Point } from './model'

const EDGE_MARGIN_PX = 28
const MAX_STEP_PX = 18

export const EDGE_SCROLL_DRAG_KINDS = new Set(['move', 'marquee', 'resize', 'scale', 'create'])

export function edgeAutoScrollDelta(
  screen: Point,
  viewport: { width: number; height: number },
): Point | null {
  if (!(viewport.width > 0) || !(viewport.height > 0)) return null
  const axis = (pos: number, size: number) => {
    if (pos < EDGE_MARGIN_PX) {
      const ratio = Math.min(1, (EDGE_MARGIN_PX - pos) / EDGE_MARGIN_PX)
      return Math.ceil(Math.max(2, ratio * MAX_STEP_PX))
    }
    if (pos > size - EDGE_MARGIN_PX) {
      const ratio = Math.min(1, (pos - (size - EDGE_MARGIN_PX)) / EDGE_MARGIN_PX)
      return -Math.ceil(Math.max(2, ratio * MAX_STEP_PX))
    }
    return 0
  }
  const dx = axis(screen.x, viewport.width)
  const dy = axis(screen.y, viewport.height)
  return dx !== 0 || dy !== 0 ? { x: dx, y: dy } : null
}

/** Smoothly pans the camera on rAF while a pointer drag holds near or past a
 * canvas viewport edge, re-projecting the active drag gesture each frame (#4982). */
export function createCanvasEdgeAutoScroll(step: () => boolean) {
  let frame = 0
  let ticking = false
  let cancelled = false
  const cancelFrame = () => {
    if (frame) { cancelAnimationFrame(frame); frame = 0 }
  }
  const tick = () => {
    frame = 0
    if (cancelled) return
    ticking = true
    let keepGoing = false
    try {
      keepGoing = step()
    } finally {
      ticking = false
    }
    if (keepGoing && !frame && !cancelled && typeof requestAnimationFrame === 'function')
      frame = requestAnimationFrame(tick)
  }
  return {
    sync(active: boolean) {
      if (!active) {
        cancelled = true
        cancelFrame()
        return
      }
      cancelled = false
      if (!frame && !ticking && typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(tick)
    },
    stop() {
      cancelled = true
      cancelFrame()
    },
  }
}

export function panCameraByDelta(view: CanvasCamera, delta: Point): CanvasCamera {
  return { ...view, x: view.x + delta.x, y: view.y + delta.y }
}
