import type { CanvasCamera } from './canvas-camera'
import type { Editor } from './engine'
import { desktopBridge } from './desktop'
import { currentPowerSnapshot } from './kernel/power-source'
import { currentTileSchedulePolicy } from './kernel/tile-schedule-source'
import { heldWheelZoom } from './wheel-camera-gesture'

// Only a physically held modifier can start a leading wheel commit. Keep
// the same one-slot animation-frame mailbox for every subsequent packet.
function leadWheel(view: CanvasCamera) {
  if (import.meta.env.VITE_DESIGN_CAMERA_CADENCE === '0' || !heldWheelZoom(view) ||
      desktopBridge()?.platform !== 'win32' || currentPowerSnapshot().state !== 'ac') return false
  const hz = currentTileSchedulePolicy().displayFrequencyHz
  return hz !== undefined && hz >= 200 && hz <= 1000
}

/** Publish a parked zoom before a same-zoom pan is folded into that frame.
 *  Wheel input keeps one pending camera. A trackpad pan that arrives before
 *  the zoom frame commits used to replace that camera, so the surface saw
 *  only the final pose. The cold zoom-out pin then treated the whole jump as
 *  its base and the retained picture never slid with the pan. The caller
 *  flushes the zoom render before the pan is committed. A zoom-only burst
 *  and a pan that is already at the committed zoom stay on the coalesced path.
 *  `flushPan` wraps only the pan commit of that pair: it defaults to `flush`,
 *  and the camera-free canvas passes a plain call because a same-zoom pan
 *  commit renders nothing there. The zoom flush is never relaxed. */
export function scheduleCanvasView(
  editor: Pick<Editor, 'effectiveView' | 'state' | 'cameraCommitPending' | 'flushPendingView' | 'setViewCoalesced'>,
  next: CanvasCamera,
  flush: (run: () => void) => void,
  leadingPan = true,
  flushPan: (run: () => void) => void = flush,
) {
  const parked = editor.effectiveView()
  const committed = editor.state.view
  const finite = [next.x, next.y, next.zoom, parked.x, parked.y, parked.zoom, committed.x, committed.y, committed.zoom].every(Number.isFinite)
  const sameZoomPan = next.zoom === parked.zoom && (next.x !== parked.x || next.y !== parked.y)
  if (finite && editor.cameraCommitPending() && sameZoomPan && parked.zoom !== committed.zoom) {
    // Two flushes: the zoom render has to install the pin before the pan
    // render slides it. One combined snapshot would keep the old picture fixed.
    flush(() => { editor.flushPendingView() })
    flushPan(() => { editor.setViewCoalesced(next, leadingPan && next.zoom === editor.effectiveView().zoom) })
    return
  }
  const leadingZoom = finite && next.zoom !== parked.zoom && !editor.cameraCommitPending() && leadWheel(next)
  editor.setViewCoalesced(next, leadingZoom || (leadingPan && next.zoom === parked.zoom))
}
