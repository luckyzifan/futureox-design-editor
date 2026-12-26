import type { Editor } from './engine'
import { isZoomWithinCameraFreeBudget, stageHasCamera } from './canvas-camera-free'
import { heldWheelZoom } from './wheel-camera-gesture'
import { validDisplayFrequencyHz } from './kernel/tile-scheduler'
import { currentTileSchedulePolicy } from './kernel/tile-schedule-source'

type Owner = Pick<Editor, 'viewSnapshot' | 'effectiveView' | 'canvasSnapshot' | 'subscribe' | 'isCommandView'>

/** Input and the compositor still see every camera. Only the renderer leaf
 * can yield a notification, and only for an already projected wheel frame.
 * Its snapshot is always the real committed view, including on a parent
 * render. Never replay a parked pose when a late frame callback fires. */
export function nativeWheelSubscription(editor: Owner, stage: { current: SVGSVGElement | null }) {
  return (notify: () => void) => {
    let previous = editor.viewSnapshot()
    let content = editor.canvasSnapshot()
    let direction = 0
    let at = -Infinity
    let frame: number | undefined
    const cancel = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
    }
    const flush = () => {
      frame = undefined
      notify()
    }
    const unsubscribe = editor.subscribe(() => {
      const view = editor.viewSnapshot()
      const state = editor.canvasSnapshot()
      const now = performance.now()
      const sign = Math.sign(view.zoom - previous.zoom)
      const hz = currentTileSchedulePolicy().displayFrequencyHz
      const covered = state === content && sign !== 0 && validDisplayFrequencyHz(hz) && hz > 60 &&
        heldWheelZoom(view) && !editor.isCommandView(view) && stageHasCamera(stage.current, view)
      const yieldFrame = covered && frame === undefined && direction === sign &&
        now >= at && now - at <= 1500 / hz && isZoomWithinCameraFreeBudget(previous.zoom, view.zoom)
      previous = view
      content = state
      direction = covered ? sign : 0
      at = now
      if (yieldFrame) {
        // A second commit supersedes the intermediate work. With no more
        // input, wake on the next frame even if the modifier was released.
        frame = requestAnimationFrame(() => {
          // The next wheel packet can already own the pixels before
          // the editor's rAF has committed it. Never wake the renderer
          // for the preceding pose in the middle of that handoff.
          const live = editor.effectiveView()
          if (live !== previous && heldWheelZoom(live) && stageHasCamera(stage.current, live))
            frame = requestAnimationFrame(flush)
          else flush()
        })
      } else {
        cancel()
        notify()
      }
    })
    return () => { cancel(); unsubscribe() }
  }
}
