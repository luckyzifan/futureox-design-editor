import type { PresentedFrame } from './Surface'
import type { ResidentFrame } from './gpu/resident-presenter'
import type { ResidentAcknowledgement } from './resident-presentation'
import { sameResidentFrame } from './gpu/resident-frame'
import { presentationContentMatches, presentationMatches } from './presentation'

/** Re-exposing an unchanged, accepted bitmap is a visibility change only.
 * The incoming request retains its own ID, worker fences and readback flow.
 * A preview, a partial cohort or a different terminal request cannot qualify. */
export function canRevealAcceptedBitmap(actual: ResidentAcknowledgement, source: PresentedFrame,
  shown: ResidentFrame, next: ResidentFrame, requested: PresentedFrame) {
  if (!actual.presentationId || actual.presentationId !== shown.presentationId ||
      actual.interaction || actual.preview || actual.panBacking || actual.zoomUnderlay ||
      actual.previewGaps?.length || !actual.ids.length || source.preview || requested.preview ||
      source.interactionDocument || requested.interactionDocument || source.animation || requested.animation ||
      source.managed || requested.managed || source.computeBackend !== requested.computeBackend ||
      source.gpuOverlayCapture || requested.gpuOverlayCapture ||
      source.gpuOverlayIdentity !== requested.gpuOverlayIdentity ||
      source.gpuOverlayHoldIdentity !== requested.gpuOverlayHoldIdentity ||
      source.gpuSelectionIdentity !== requested.gpuSelectionIdentity ||
      shown.terminalQuality || next.terminalQuality || shown.cameraPreview || shown.zoomSample ||
      shown.panGesture || shown.interaction || !presentationMatches(source, requested)) return false
  if (actual.width !== next.width || actual.height !== next.height || actual.dpr !== next.dpr ||
      actual.view.x !== next.view.x || actual.view.y !== next.view.y ||
      actual.view.zoom !== next.view.zoom) return false
  const ids = new Set(actual.ids)
  if (!shown.items.some(item => item.active) ||
      shown.items.some(item => item.active && (!item.tile.gpuTile || !ids.has(item.tile.gpuTile)))) return false
  // Compare the actual capture and requested composition, ignoring only the
  // newly allocated transport ID. This includes tile handles and chrome.
  return sameResidentFrame(shown, {...next, presentationId: actual.presentationId})
}

/** An incoming worker bitmap can be complete for its own request yet
 * originate from a preview plan. Do not let it evict the exact anchor
 * underneath a verified native projection, or after a return to that
 * anchor. The caller still closes and rejects the incoming bitmap. */
export function supersededMotionPreview(
  backing: ResidentAcknowledgement, shown: PresentedFrame, incoming: ResidentAcknowledgement,
  source: PresentedFrame, requested: PresentedFrame, covered: boolean,
) {
  if (!source.preview || shown.preview || shown.managed || shown.animation ||
      shown.interactionDocument || source.interactionDocument || requested.interactionDocument ||
      source.animation || requested.animation || source.managed || requested.managed ||
      backing.preview || backing.interaction || backing.panBacking || backing.zoomUnderlay ||
      backing.previewGaps?.length || incoming.interaction || !backing.ids.length ||
      shown.gpuOverlayCapture || source.gpuOverlayCapture || requested.gpuOverlayCapture ||
      shown.gpuSelectionIdentity || source.gpuSelectionIdentity || requested.gpuSelectionIdentity ||
      shown.computeBackend !== source.computeBackend || shown.computeBackend !== requested.computeBackend ||
      !presentationContentMatches(shown, source) || !presentationContentMatches(shown, requested)) return false
  return covered || (presentationMatches(shown, requested) &&
    backing.view.x === requested.view.x && backing.view.y === requested.view.y &&
    backing.view.zoom === requested.view.zoom && backing.dpr === requested.pixelRatio &&
    backing.width === requested.width && backing.height === requested.height)
}
