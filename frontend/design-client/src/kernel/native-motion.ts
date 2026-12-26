import type { NativeRenderBridgeApi, NativeRenderFrameOptions, NativeSharedTextureFrame } from '../desktop'

let activeMotion: NativeMotion | undefined

type Camera = NativeRenderFrameOptions
type Goal = { camera: Camera; revision: number }

/** One dedicated preview owner. Never publish a newly arrived surface until
 * the matching IPC reply, viewer generation and display extent all agree.
 * One queued goal overwrites the previous one, never the active lease. */
export class NativeMotion {
  private live = true
  private busy = false
  private loaded = false
  private next?: Goal
  private revision = 0
  private last = 0
  private receiver?: () => void
  private accept?: (frame: NativeSharedTextureFrame) => void

  constructor(private api: NativeRenderBridgeApi, private documentJson: () => string,
    private stage: HTMLCanvasElement, private report: (state:'invalid'|'ready'|'pending') => void) {}

  update(camera?: Camera) {
    if (!this.live) return
    this.stage.hidden = true
    this.revision++
    this.next = camera ? {camera,revision:this.revision} : undefined
    if (this.next && !this.busy) void this.drain()
  }
  private async drain() {
    this.busy = true
    try {
      if (!this.loaded) {
        if (!this.api.onSharedTextureFrame || !(await this.api.motionAvailable?.())) throw new Error()
        if (!this.live || !this.next) return
        // Electron has a single receiver per renderer. A hidden or secondary
        // surface must not steal it, even when two capability calls overlap.
        if (activeMotion) throw new Error()
        activeMotion = this
        this.receiver = this.api.onSharedTextureFrame(frame => {
          try { this.accept?.(frame) } finally { frame.release() }
        })
        const result = await this.api.load(this.documentJson())
        if (!result.ok) throw new Error()
        this.loaded = true
      }
      while (this.live && this.next) {
        const {camera,revision} = this.next
        this.next = undefined
        this.report('pending')
        let drawn = 0, invalid = false, notify: () => void = () => {}
        const arrived = new Promise<void>(resolve => { notify = resolve })
        this.accept = frame => {
          if (drawn || !this.live || revision !== this.revision || frame.width !== camera.width ||
              frame.height !== camera.height || !Number.isSafeInteger(frame.frameId) || frame.frameId <= this.last) return
          try {
            if (frame.paintMotion?.() === true) drawn = frame.frameId
          } catch { invalid = true } finally { notify() }
        }
        const result = await this.api.frame(camera,0,'preview','shared-texture')
        if (!this.live || revision !== this.revision) continue
        if (!result.ok || result.transport !== 'shared-texture') throw new Error()
        if (!drawn) {
          let timer: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([arrived,new Promise<void>(resolve => { timer=setTimeout(resolve,250) })])
          } finally { clearTimeout(timer) }
        }
        this.accept = undefined
        if (!this.live || revision !== this.revision) continue
        if (invalid || !drawn || result.frameId !== drawn || this.stage.width !== camera.width ||
            this.stage.height !== camera.height || result.width !== camera.width || result.height !== camera.height)
          throw new Error()
        this.last = drawn
        this.stage.hidden = false
        this.report('ready')
      }
    } catch {
      if (this.live) { this.report('invalid'); this.dispose() }
    } finally {
      this.accept = undefined
      this.busy = false
    }
  }
  dispose() {
    if (!this.live) return
    this.stage.hidden = true
    this.live = false
    this.next = undefined
    this.accept = undefined
    if (activeMotion === this) {
      activeMotion = undefined
      this.receiver?.()
      this.receiver = undefined
      void this.api.stop().catch(() => this.report('invalid'))
    }
  }
}
