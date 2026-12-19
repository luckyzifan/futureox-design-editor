import type { CanvasCamera } from '../canvas-camera'
import { validDisplayFrequencyHz } from './tile-scheduler'

type Stamp = { id: string; at: number; camera: CanvasCamera }

/** Paces only redundant, projected navigation work. The live DOM camera
 * is always updated first. ACKs are observations, never resource fences. */
export class CameraCadence {
  private outstanding?: Stamp
  private owner?: object
  private submitted = -Infinity
  private latency = 0
  private raf?: number

  cancel() {
    if (this.raf !== undefined) cancelAnimationFrame(this.raf)
    this.raf = undefined
    this.outstanding = undefined
    this.owner = undefined
    this.submitted = -Infinity
    this.latency = 0
  }

  defer(owner: object, hz: number | undefined, now: number, wake: () => void) {
    if (this.owner !== owner || !validDisplayFrequencyHz(hz) || hz <= 60) this.cancel()
    if (!validDisplayFrequencyHz(hz) || hz <= 60) return false
    this.owner = owner
    const step = 1000 / hz
    // Keep one camera in the worker. A lost or obsolete response must not
    // prevent a new frame forever. Only the latest props are re-evaluated.
    const timeout = Math.min(4 * step, Math.max(2 * step, this.latency * 1.5))
    const wait = now - this.submitted < step * .875 ||
      (this.outstanding && now - this.outstanding.at < timeout)
    if (wait && this.raf === undefined) {
      this.raf = requestAnimationFrame(() => {
        this.raf = undefined
        if (this.owner === owner) wake()
      })
    }
    return !!wait
  }

  sent(owner: object, id: string | undefined, camera: CanvasCamera, at: number) {
    if (!id || this.owner !== owner) return
    this.outstanding = { id, at, camera: { ...camera } }
    this.submitted = at
  }

  accept(owner: object, id: string | undefined, camera: CanvasCamera, at: number) {
    const pending = this.outstanding
    if (!pending || this.owner !== owner || pending.id !== id || at < pending.at ||
        pending.camera.zoom !== camera.zoom || pending.camera.x !== camera.x || pending.camera.y !== camera.y) return
    this.outstanding = undefined
    const elapsed = at - pending.at
    this.latency = this.latency ? this.latency * .75 + elapsed * .25 : elapsed
  }
}
