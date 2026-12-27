import { desktopBridge } from './desktop'
import { stageHasCamera } from './canvas-camera-free'
import { dispatchCapturedPan } from './canvas-interaction-kinds'
import type { CanvasPointerInput, Drag } from './canvas-types'
import type { Editor } from './engine'

/** Chromium can align multiple pointermoves to one animation tick. A trusted
 * captured mouse packet can reach the same pan handler earlier. Never store
 * a second pointer history, accumulate deltas or predict a new position. */
export function listenForCapturedPan(
  el: HTMLElement | null, editor: Editor, drag: { current: Drag | null },
  stage: { current: SVGSVGElement | null }, move: { current: (event: CanvasPointerInput) => void },
) {
  const platform = desktopBridge()?.platform
  if (!el || platform !== 'darwin') return
  const raw = (event: Event) => {
    const e = event as PointerEvent
    const active = drag.current
    if (!e.isTrusted || !active || active.pointerButton !== 0 || active.ownerButtonReleased ||
        !dispatchCapturedPan(active, e, editor, platform) || !el.hasPointerCapture(e.pointerId) ||
        !stageHasCamera(stage.current, editor.effectiveView()) ||
        !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY) ||
        (active.lastInput && active.lastInput.timeStamp > e.timeStamp)) return
    move.current(e)
  }
  el.addEventListener('pointerrawupdate', raw, {passive:true})
  return () => el.removeEventListener('pointerrawupdate', raw)
}

/** Only ignore an older packet or the matching pointermove for a raw
 * packet. A different position at the same clock resolution is real. */
type Packet = Pick<PointerEvent,'type'|'pointerId'|'timeStamp'|'clientX'|'clientY'|'buttons'>
export function alreadyPanned(last: Packet | undefined, next: Packet) {
  return last?.type === 'pointerrawupdate' && next.type === 'pointermove' &&
    next.pointerId === last.pointerId && last.buttons === next.buttons &&
    (last.timeStamp > next.timeStamp || last.timeStamp === next.timeStamp &&
      last.clientX === next.clientX && last.clientY === next.clientY)
}
