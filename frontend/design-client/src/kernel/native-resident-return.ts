import type { PresentedFrame } from './Surface'
import type { ResidentFrame } from './gpu/resident-presenter'
import type { ResidentAcknowledgement } from './resident-presentation'
import { sameResidentFrame } from './gpu/resident-frame'
import { presentationMatches } from './presentation'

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
