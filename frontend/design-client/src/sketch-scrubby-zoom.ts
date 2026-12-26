import {
  clampCanvasZoom,
  fitBounds,
  screenToWorld,
  zoomAt,
  zoomStep,
  type CanvasCamera,
} from './canvas-camera'
import { createBox } from './canvas-view'
import type { Drag } from './canvas-types'
import type { UiMode } from './interface-preference'
import type { Bounds, Point } from './model'

/** Minimum pointer drag distance in CSS pixels before Sketch Zoom enters scrubby zoom. */
export const SCRUBBY_ZOOM_THRESHOLD_PX = 4

/** Horizontal drag distance (CSS px) that doubles (right) or halves (left) zoom. */
export const SCRUBBY_ZOOM_PIXELS_PER_DOUBLE = 120

/** Active Sketch scrubby drags currently paused by holding Option/Alt so
 * pointer release commits the frozen preview instead of jumping. */
const pausedScrubbyDrags = new WeakSet<Drag>()

export function hasScrubbyZoomActivated(
  startScreen: Point,
  currentScreen: Point,
  alreadyActive: boolean,
): boolean {
  if (alreadyActive) return true
  return Math.hypot(currentScreen.x - startScreen.x, currentScreen.y - startScreen.y) >= SCRUBBY_ZOOM_THRESHOLD_PX
}

export function scrubbyZoomFactor(
  deltaX: number,
  sensitivityPx = SCRUBBY_ZOOM_PIXELS_PER_DOUBLE,
): number {
  if (!Number.isFinite(deltaX) || !(sensitivityPx > 0)) return 1
  return Math.pow(2, deltaX / sensitivityPx)
}

/** Real-time Sketch Scrubby Zoom camera around the initial press anchor point. */
export function computeScrubbyZoomCamera(
  startView: CanvasCamera,
  anchorScreen: Point,
  currentScreenX: number,
  sensitivityPx = SCRUBBY_ZOOM_PIXELS_PER_DOUBLE,
): CanvasCamera {
  const factor = scrubbyZoomFactor(currentScreenX - anchorScreen.x, sensitivityPx)
  const targetZoom = clampCanvasZoom(startView.zoom * factor)
  return zoomAt(startView, targetZoom, anchorScreen)
}

/** Update a Z-tool drag gesture: Sketch uses Scrubby Zoom once total drag
 * exceeds the click threshold (pausing preview while Option/Alt is held);
 * Figma keeps marquee zoom box selection. */
export function updateCanvasZoomDrag(options: {
  d: Drag
  uiMode: UiMode
  altKey: boolean
  worldPoint: Point
  pointerScreen: Point
  scheduleView: (view: CanvasCamera) => void
  setRubber: (box: Bounds | null) => void
}): void {
  const { d, uiMode, altKey, worldPoint, pointerScreen, scheduleView, setRubber } = options
  d.pointer = worldPoint
  if (uiMode === 'sketch') {
    if (hasScrubbyZoomActivated(d.screen, pointerScreen, !!d.scrubbyZoomActive)) {
      d.scrubbyZoomActive = true
      if (altKey) {
        pausedScrubbyDrags.add(d)
        d.scrubbyZoomView ??= d.view
      } else {
        pausedScrubbyDrags.delete(d)
        const nextView = computeScrubbyZoomCamera(d.view, d.screen, pointerScreen.x)
        d.scrubbyZoomView = nextView
        scheduleView(nextView)
      }
    }
    setRubber(null)
    return
  }
  const box = createBox(d.start, worldPoint, false)
  setRubber(altKey ? null : box)
}

/** Compute the final camera and animation flag on Z-tool release. */
export function resolveCanvasZoomRelease(options: {
  d: Drag
  uiMode: UiMode
  altKey: boolean
  releaseScreen: Point
  viewport: { width: number; height: number }
}): { nextView: CanvasCamera; scrubby: boolean } {
  const { d, uiMode, altKey, releaseScreen, viewport } = options
  if (uiMode === 'sketch') {
    const scrubby = !!d.scrubbyZoomActive || hasScrubbyZoomActivated(d.screen, releaseScreen, false)
    if (scrubby) {
      const paused = altKey || pausedScrubbyDrags.has(d)
      pausedScrubbyDrags.delete(d)
      return {
        nextView: paused
          ? (d.scrubbyZoomView ?? d.view)
          : computeScrubbyZoomCamera(d.view, d.screen, releaseScreen.x),
        scrubby: true,
      }
    }
    return {
      nextView: zoomAt(d.view, zoomStep(d.view.zoom, altKey ? -1 : 1, uiMode), releaseScreen),
      scrubby: false,
    }
  }
  const area = createBox(d.start, screenToWorld(d.view, releaseScreen), false)
  const nextView = !altKey && area.width * d.view.zoom >= 3 && area.height * d.view.zoom >= 3
    ? fitBounds(area, { width: viewport.width, height: viewport.height }, { padding: 0 })
    : zoomAt(d.view, zoomStep(d.view.zoom, altKey ? -1 : 1, uiMode), releaseScreen)
  return { nextView, scrubby: false }
}
