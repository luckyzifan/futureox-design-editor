/** Identity of one continuous-zoom preview turn.
 * Wheel input publishes a new camera every frame, but the raster sample, the
 * zoom direction and the pan cell change much less often. Restarting the
 * viewport composite on the frames in between only aborts the GPU redraw that
 * is already in flight. Still frames (navigation inactive) stay on a null key
 * so exact settle keeps its own turn. */

const PAN_CELL_PX = 192

export type NavigationPreviewScheduleInput = {
  holdEnabled: boolean
  active: boolean
  suspended: boolean
  sampleSequence: number | undefined
  zoomingIn: boolean
  zoomingOut: boolean
  panAfterZoomOut: boolean
  panGestureActive: boolean
  identity: string
  revision: number
  width: number
  height: number
  dpr: number
  x: number
  y: number
  zoom: number
}

export function navigationPreviewScheduleKey(input: NavigationPreviewScheduleInput): string | null {
  if (!input.holdEnabled || !input.active || input.suspended) return null
  const finite = [input.revision, input.width, input.height, input.dpr, input.x, input.y, input.zoom]
  if (!finite.every(value => Number.isFinite(value))) return null
  if (!Number.isSafeInteger(input.revision) || input.revision < 0) return null
  if (!(input.width > 0) || !(input.height > 0) || !(input.dpr > 0) || !(input.zoom > 0)) return null
  if (input.sampleSequence !== undefined && (!Number.isSafeInteger(input.sampleSequence) || input.sampleSequence < 0)) return null
  const cell = Math.max(1e-4, input.zoom * PAN_CELL_PX)
  const panX = Math.round(-input.x / cell)
  const panY = Math.round(-input.y / cell)
  const direction = input.zoomingIn ? 'in' : input.zoomingOut ? 'out' : input.panAfterZoomOut ? 'pan' : 'hold'
  const sample = input.sampleSequence === undefined ? 'none' : String(input.sampleSequence)
  return [
    input.identity, input.revision, input.width, input.height, input.dpr,
    sample, direction, input.panGestureActive ? 1 : 0, panX, panY,
  ].join('|')
}

/** True when this camera frame belongs to the preview turn already running. */
export function navigationPreviewContinues(owned: string | null, next: string | null) {
  return owned !== null && owned === next
}
