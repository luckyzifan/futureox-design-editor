import type { CanvasCamera, CanvasSize } from '../canvas-camera'
import { frameCovers, frameTransform } from './presentation'
import { previewCameraScaleWithinLimit, previewPlacementIntersects } from './tile-preview'

export type ShownReferenceFrame = { view: CanvasCamera; width: number; height: number }

/** Bounded backing-store budget for the complete low-density CPU preview that
 * fills a layout or panel resize before the slow exact frame arrives. */
export const REFERENCE_RESIZE_PREVIEW_MAX_PIXELS = 131_072
/** Small viewports finish their exact frame quickly enough without the extra
 * low-density pass; above this budget the preview saves at least 2x pixels. */
export const REFERENCE_RESIZE_PREVIEW_MIN_PIXELS = 262_144

/** A retained CPU frame stays top-left anchored in the live camera. When the
 * viewport grows past it (Figma/Sketch columns or a taller Sketch canvas),
 * the uncovered strip would show only the page background until the full
 * exact CPU pass finishes. Return a bounded pixel budget for one complete
 * low-density preview so the whole viewport paints immediately. */
export function referenceResizePreviewMaxPixels(input: {
  requested: CanvasCamera
  frame: ShownReferenceFrame | null
  width: number
  height: number
  pixelRatio: number
}): number | undefined {
  const { requested, frame, width, height, pixelRatio } = input
  if (!frame || !(width > 0) || !(height > 0) || !(pixelRatio > 0) ||
      ![width, height, pixelRatio, requested.x, requested.y, requested.zoom].every(Number.isFinite)) return undefined
  if (!(frame.width < width || frame.height < height)) return undefined
  if (frameCovers(requested, frame.view, { width: frame.width, height: frame.height }, { width, height })) return undefined
  const exactPixels = width * height * pixelRatio * pixelRatio
  if (!Number.isFinite(exactPixels) || exactPixels <= REFERENCE_RESIZE_PREVIEW_MIN_PIXELS) return undefined
  return REFERENCE_RESIZE_PREVIEW_MAX_PIXELS
}

/** A discrete command-camera jump (layer reveal, zoom to selection) can land
 * outside every retained CPU frame. The old frame only reprojects as a strip
 * (or disappears) while the exact frame takes seconds on a complex high-zoom
 * page, leaving the live selection chrome around the flat page background.
 * Give an uncovered expensive destination the same bounded complete preview
 * before the exact pass; a retained frame that already covers it needs none. */
export function referenceCameraPreviewMaxPixels(input: {
  requested: CanvasCamera
  frames: readonly (ShownReferenceFrame | null)[]
  width: number
  height: number
  pixelRatio: number
  commandCamera: boolean
}): number | undefined {
  const { requested, frames, width, height, pixelRatio, commandCamera } = input
  if (!commandCamera || !(width > 0) || !(height > 0) || !(pixelRatio > 0) ||
      ![width, height, pixelRatio, requested.x, requested.y, requested.zoom].every(Number.isFinite)) return undefined
  if (!frames.some(frame => frame)) return undefined
  if (frames.some(frame => frame && frameCovers(requested, frame.view,
    { width: frame.width, height: frame.height }, { width, height }))) return undefined
  const exactPixels = width * height * pixelRatio * pixelRatio
  if (!Number.isFinite(exactPixels) || exactPixels <= REFERENCE_RESIZE_PREVIEW_MIN_PIXELS) return undefined
  return REFERENCE_RESIZE_PREVIEW_MAX_PIXELS
}

/** CSS pixels of `frame` that land inside the requested viewport after the
 * same reprojection the reference surface uses. */
export function referenceFrameCoveragePx(
  requested: CanvasCamera,
  frame: CanvasCamera,
  frameWidth: number,
  frameHeight: number,
  viewportWidth: number,
  viewportHeight: number,
) {
  if (!(requested.zoom > 0) || !(frame.zoom > 0) || frameWidth <= 0 || frameHeight <= 0 ||
      viewportWidth <= 0 || viewportHeight <= 0) return 0
  const placed = frameTransform(requested, frame)
  if (!Number.isFinite(placed.scale) || placed.scale <= 0) return 0
  const left = Math.max(0, placed.x)
  const top = Math.max(0, placed.y)
  const right = Math.min(viewportWidth, placed.x + frameWidth * placed.scale)
  const bottom = Math.min(viewportHeight, placed.y + frameHeight * placed.scale)
  return Math.max(0, right - left) * Math.max(0, bottom - top)
}

/** A CPU frame that finished after the wheel moved can still fill the board.
 * Zooming out leaves pasteboard around a tighter crop. Keep the finished
 * frame when it covers the request, or when it covers more of that request
 * than the picture already on screen. A tighter zoom-in must not replace a
 * wider frame. */
export function retainMovedReferenceFrame(input: {
  finished: CanvasCamera
  requested: CanvasCamera
  displayed: ShownReferenceFrame | null
  frameWidth: number
  frameHeight: number
  viewportWidth: number
  viewportHeight: number
}): boolean {
  const { finished, requested, displayed, frameWidth, frameHeight, viewportWidth, viewportHeight } = input
  if (frameCovers(requested, finished, { width: frameWidth, height: frameHeight },
    { width: viewportWidth, height: viewportHeight })) return true
  const next = referenceFrameCoveragePx(requested, finished, frameWidth, frameHeight, viewportWidth, viewportHeight)
  if (!displayed) return next > 0
  const current = referenceFrameCoveragePx(requested, displayed.view, displayed.width, displayed.height, viewportWidth, viewportHeight)
  return next > current + 1
}

/** Pick the retained CPU bitmap that covers the most of the live viewport.
 * The latest commit wins ties, so a finished 3200% crop stays while it still
 * fills the screen. After that crop is zoomed back out, an older wider
 * bitmap covers the board and the tight crop is only a speck. Showing the
 * wider bitmap lets the picture follow a pan until the live camera's own
 * frame arrives. */
export function coveringReferenceIndex(
  live: CanvasCamera,
  frames: readonly (ShownReferenceFrame | null)[],
  viewportWidth: number,
  viewportHeight: number,
  latestIndex: number,
) {
  const coverage = (frame: ShownReferenceFrame | null) => frame
    ? referenceFrameCoveragePx(live, frame.view, frame.width, frame.height, viewportWidth, viewportHeight)
    : 0
  const latest = frames[latestIndex] ?? null
  let best = latestIndex
  let bestCoverage = coverage(latest)
  for (let index = 0; index < frames.length; index++) {
    if (index === latestIndex) continue
    const next = coverage(frames[index] ?? null)
    if (next > bestCoverage + 1) {
      best = index
      bestCoverage = next
    }
  }
  return best
}

/** A render that still matches the lagging render view must not replace a
 * wider picture once the live camera has zoomed out. Rotation makes that
 * render slow enough to finish after the zoom, which flashed a tight crop
 * on the pasteboard. */
export function acceptFinishedReferenceFrame(input: {
  live: CanvasCamera
  finished: CanvasCamera
  displayed: ShownReferenceFrame | null
  frameWidth: number
  frameHeight: number
  viewportWidth: number
  viewportHeight: number
  renderViewCurrent: boolean
}): boolean {
  const zoomingOut = input.finished.zoom > 0 && input.live.zoom < input.finished.zoom * (1 - 1e-6)
  if (!zoomingOut && input.renderViewCurrent) return true
  return retainMovedReferenceFrame({
    finished: input.finished,
    requested: input.live,
    displayed: input.displayed,
    frameWidth: input.frameWidth,
    frameHeight: input.frameHeight,
    viewportWidth: input.viewportWidth,
    viewportHeight: input.viewportHeight,
  })
}

/** CPU pixels are CSS-fit to the live camera. Overlay chrome uses that same
 * camera. A presented frame from before the zoom, including one committed
 * by a rotation, must not keep the blue box at the old scale. */
export function referenceOverlayCamera(input: {
  cpu: boolean
  live: CanvasCamera
  presented: CanvasCamera | null
  scopeMatches: boolean
  editPreview: boolean
  /** A bitmap held past the preview ratio is CSS-reprojected into the live
   * camera, so the blue box uses that same live camera and stays on the
   * picture. A 2400% pasteboard frame must not keep drawing its grid after
   * Center Selection has moved onto the group. */
  viewport?: CanvasSize
}): CanvasCamera {
  if (input.cpu || input.editPreview || !input.scopeMatches || !input.presented) return input.live
  if (input.viewport && input.viewport.width > 0 && input.viewport.height > 0) {
    if (!previewCameraScaleWithinLimit(input.presented.zoom, input.live.zoom)) return input.live
    const placed = frameTransform(input.live, input.presented)
    if (!previewPlacementIntersects(placed, input.viewport.width, input.viewport.height, input.viewport.width, input.viewport.height))
      return input.live
  }
  return input.presented
}


/** Select the next CPU reference slot while keeping the visible frame and the
 * widest retained frame. A third slot prevents a rapid zoom-in from evicting
 * the fit view, so zooming back out does not expose a tight partial crop. */
export function nextReferenceSlot(
  frames: readonly (ShownReferenceFrame | null)[],
  displayedSlot: number,
): number {
  for (let index = 0; index < frames.length; index++)
    if (index !== displayedSlot && !frames[index]) return index
  let widest = -1
  for (let index = 0; index < frames.length; index++) {
    const frame = frames[index]
    if (!frame) continue
    if (frame.view.zoom < (frames[widest]?.view.zoom ?? Infinity) - 1e-9) widest = index
  }
  let chosen = -1
  for (let index = 0; index < frames.length; index++) {
    if (index === displayedSlot || index === widest) continue
    const frame = frames[index]
    if (!frame) return index
    if (frame.view.zoom > (frames[chosen]?.view.zoom ?? -Infinity) + 1e-9) chosen = index
  }
  if (chosen >= 0) return chosen
  return frames.findIndex((_, index) => index !== displayedSlot)
}
