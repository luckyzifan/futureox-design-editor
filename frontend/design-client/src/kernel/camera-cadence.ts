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

/** Count changing input cameras only. A GPU acknowledgement, layout or
 * unchanged wheel endpoint must not make a slow stream appear fast. */
export class ZoomInputCadence {
  private owner?: object
  private lastZoom = 0
  private lastAt = -Infinity
  private recent = 0
  private samples = 0
  update(owner: object, active:boolean, zoom:number, at:number, hz?:number) {
    if (!active || !validDisplayFrequencyHz(hz) || hz<=60 || !Number.isFinite(at) || !(zoom>0)) {
      this.owner=undefined
      return false
    }
    const threshold=Math.max(12,1500/hz)
    if (this.owner!==owner || at<this.lastAt || at-this.lastAt>Math.max(64,4*threshold)) {
      this.owner=owner
      this.lastAt=at
      this.lastZoom=zoom
      this.recent=this.samples=0
      return false
    }
    if (this.lastZoom!==zoom) {
      this.recent=((this.recent<<1) | Number(at-this.lastAt<=threshold)) & 15
      this.samples=Math.min(this.samples+1,4)
      this.lastAt=at
      this.lastZoom=zoom
    }
    // Three of four recent steps arrived within the fast window. One missed
    // callback does not toggle the path repeatedly in a continuous gesture.
    const two=this.recent & (this.recent-1)
    return this.samples>=3 && !!(two & (two-1))
  }
}

type Pose = { view: CanvasCamera; width: number; height: number; dpr: number }

/** A burst of tile arrivals can follow an accepted camera within the same
 * display interval. Give the latest set one wake. Never retain tile handles
 * or wait for an ACK. A wake may not defer its own redraw. */
export class ZoomRefinement {
  private wake?: number
  private owner?: object
  private flushing = false

  cancel() {
    if (this.wake !== undefined) cancelAnimationFrame(this.wake)
    this.wake = undefined
    this.owner = undefined
  }

  defer(owner: object, previous: Pose, next: Pose, redraw: () => void) {
    if (owner !== this.owner) this.cancel()
    if (this.flushing || previous.width !== next.width || previous.height !== next.height ||
        previous.dpr !== next.dpr || previous.view.x !== next.view.x ||
        previous.view.y !== next.view.y || previous.view.zoom !== next.view.zoom) {
      this.cancel()
      return false
    }
    if (this.wake === undefined) {
      this.owner = owner
      this.wake = requestAnimationFrame(() => {
        this.wake = undefined
        if (this.owner !== owner) return
        this.flushing = true
        try { redraw() } finally { this.flushing = false }
      })
    }
    return true
  }
}
