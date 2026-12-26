import type { NativeRenderBridgeApi, NativeRenderFrameOptions, NativeSharedTextureFrame } from '../desktop'

let activeMotion: NativeMotion | undefined
const MAX_MAGNIFICATION = 1.25

type Camera = NativeRenderFrameOptions
type Goal = { camera: Camera; revision: number; dpr?: number; gesture: number }
type Basis = { request: Goal; source: Camera }

// Add a bounded margin in device pixels, never at the cost of sampling
// density. A small canvas can afford a larger relative pan reserve.
function reserve(request: Goal, atRest: boolean): Camera {
  const camera = request.camera
  if (!request.dpr) return camera
  const {width,height,view} = camera
  let margin = Math.min(256,Math.floor(Math.min(width,height)/6))
  while (margin && (width+2*margin)*(height+2*margin)>8_388_608) margin >>>= 1
  // Spend remaining headroom on actual samples, not additional CSS
  // magnification. Keep the entire pan reserve and one bounded texture.
  // Only the idle producer can pay the extra raster cost.
  const w = width + 2*margin, h = height + 2*margin
  const density = atRest
    ? [11/8, 4/3, 5/4, 9/8].find(scale => Math.ceil(w*scale)*Math.ceil(h*scale) <= 8_388_608) ?? 1
    : 1
  return {...camera,width:Math.ceil(w*density),height:Math.ceil(h*density),
    view:{x:(view.x+margin)*density,y:(view.y+margin)*density,zoom:view.zoom*density}}
}

function placement({request,source}: Basis, goal: Goal | undefined, live?: Camera['view']) {
  if (!goal || request.gesture !== goal.gesture || goal.dpr !== request.dpr) return
  if (!goal.dpr && request.revision !== goal.revision) return
  const t=goal.camera, prev=request.camera
  if (prev.pageId !== t.pageId || prev.width !== t.width || prev.height !== t.height ||
      prev.rasterProfile !== t.rasterProfile || prev.transparent !== t.transparent) return
  const dpr=goal.dpr ?? 1
  const zoom = live ? live.zoom*dpr : t.view.zoom
  const ratio = zoom/source.view.zoom
  const x=(live ? live.x*dpr : t.view.x)-source.view.x*ratio
  const y=(live ? live.y*dpr : t.view.y)-source.view.y*ratio
  if (!Number.isFinite(ratio) || !Number.isFinite(x) || !Number.isFinite(y) || zoom < .875*prev.view.zoom || ratio > MAX_MAGNIFICATION || x>0 || y>0 ||
      x+source.width*ratio<t.width || y+source.height*ratio<t.height) return
  return {x:x/dpr,y:y/dpr,ratio}
}

/** One dedicated preview owner. Never publish a newly arrived surface until
 * the matching IPC reply, viewer generation and display extent all agree.
 * One queued goal overwrites the previous one, never the active lease. */
export class NativeMotion {
  private live = true
  private busy = false
  private loaded = false
  private next?: Goal
  private revision = 0
  private gesture = 0
  private basis?: Basis
  private current?: Goal
  private last = 0
  private receiver?: () => void
  private accept?: (frame: NativeSharedTextureFrame) => void

  constructor(private api: NativeRenderBridgeApi, private documentJson: () => string,
    private stage: HTMLCanvasElement, private report: (state:'invalid'|'ready'|'pending'|'cached') => void,
    private readonly tileHost?: HTMLElement) {}

  // In the editor the producer runs at rest. Camera ticks only reuse a
  // certified immutable basis; they never serialize, compile or submit.
  private idleOnly = false
  private visible = false
  private lastX = 0
  private lastY = 0
  private lastZoom = 0
  get prepared() {
    return this.live && this.idleOnly && !this.busy && !!this.basis
  }
  covers(view: Camera['view']) {
    return this.visible && this.prepared &&
      this.lastX === view.x && this.lastY === view.y && this.lastZoom === view.zoom
  }
  // A shrinking viewport near its anchor may need a wider resident
  // cohort at release. Let normal tile scheduling prepare it behind the
  // immutable image. This never promotes a preview to exact readiness.
  canHoldTiles(view: Camera['view'], zoomingOut: boolean) {
    if (!this.covers(view)) return false
    const anchor = this.basis?.request
    if (!anchor?.dpr) return false
    return !zoomingOut || view.zoom * anchor.dpr > anchor.camera.view.zoom * 1.125
  }
  // The resident atlas can be cold during a reversal. Its geometry may
  // only be bypassed with a fully sampled source for the entire new pose.
  // This query must not transfer ownership, advance the gesture or issue IPC.
  canSupply(view: Camera['view'], width: number, height: number, dpr: number) {
    const b = this.basis
    return !!b && this.prepared && b.request.dpr === dpr &&
      b.request.camera.width === Math.ceil(width*dpr) && b.request.camera.height === Math.ceil(height*dpr) &&
      b.source.view.zoom > b.request.camera.view.zoom && view.zoom*dpr <= b.source.view.zoom &&
      !!placement(b,b.request,view)
  }
  private canvasRoot?: HTMLElement
  private transform?: {x:number; y:number; ratio:number}
  private reveal?: () => void
  private hide() {
    if (!this.stage.hidden) this.stage.hidden = true
    if (this.visible) {
      const reveal = this.reveal
      this.reveal = undefined
      reveal?.()
      this.tileHost?.removeAttribute('data-native-motion-covered')
      this.canvasRoot?.removeAttribute('data-native-motion-active')
      this.visible = false
    }
  }
  private show(basis: Basis, target = this.current, view?: Camera['view']) {
    const position = placement(basis,target,view)
    if (!position || !target) return false
    const dpr = target.dpr
    if (dpr) {
      if (!this.visible) {
        this.stage.style.width = basis.source.width/dpr + 'px'
        this.stage.style.height = basis.source.height/dpr + 'px'
      }
      const last = this.transform
      if (!last || last.x !== position.x || last.y !== position.y || last.ratio !== position.ratio) {
        this.stage.style.transform = 'translate('+position.x+'px,'+position.y+'px) scale('+position.ratio+')'
        this.transform = position
      }
    }
    if (!this.visible) {
      this.stage.hidden = false
      this.visible = true
      this.canvasRoot?.setAttribute('data-native-motion-active','1')
      this.tileHost?.setAttribute('data-native-motion-covered','1')
      this.report('ready')
    }
    return true
  }
  /** Keep a single dormant image after release. Never ask for another
   * frame while that image still covers the exact, same-density anchor. */
  prepare(camera: Camera, dpr: number) {
    if (!this.live || this.busy || this.visible || !Number.isFinite(dpr) || dpr <= 0) return
    this.idleOnly = true
    const goal = {camera,revision:this.revision,dpr,gesture:this.gesture}
    if (this.basis && this.basis.request.camera.view.zoom === camera.view.zoom && placement(this.basis,goal)) return
    this.canvasRoot = this.stage.closest<HTMLElement>('[data-testid="canvas"]') ?? undefined
    if (!this.canvasRoot) return
    this.update(camera,dpr)
  }
  // Once a zoom leaves the native density range the resident stack owns
  // the sharper image. Don't promote the older image again on the way
  // back while it would still require upscaling. A supersampled backing
  // can rejoin once it supplies at least one texel per display pixel.
  private returningFrom?: number
  endProjection() {
    this.returningFrom = undefined
    this.hide()
  }
  project(view?: Camera['view'], reveal?: () => void) {
    // Input, layout and an ACK can all publish one camera. Do not redo
    // placement or allocate another transform for an identical live pose.
    if (view && this.covers(view)) {
      if (reveal) this.reveal = reveal
      return true
    }
    const basis = this.basis
    const dpr = basis?.request.dpr
    if (this.live && this.idleOnly && basis && dpr && view && !this.busy) {
      const density = basis.source.view.zoom
      const nativeDetail = density > basis.request.camera.view.zoom && view.zoom*dpr <= density
      if (view.zoom*dpr > density * MAX_MAGNIFICATION ||
          (!nativeDetail && this.returningFrom !== undefined && view.zoom <= this.returningFrom)) {
        this.returningFrom = view.zoom
        this.hide()
        return false
      }
      this.returningFrom = undefined
      if (this.show(basis, basis.request, view)) {
        if (reveal) this.reveal = reveal
        this.lastX = view.x
        this.lastY = view.y
        this.lastZoom = view.zoom
        return true
      }
    }
    this.hide()
    return false
  }
  update(camera?: Camera, dpr?: number) {
    if (!this.live) return
    if (!camera) this.gesture++
    this.current = camera ? {camera,revision:++this.revision,dpr,gesture:this.gesture} : undefined
    if (!this.idleOnly && this.basis && this.show(this.basis)) return
    this.basis = undefined
    this.endProjection()
    this.next = this.current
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
        const basis = {request:this.next,source:reserve(this.next, this.idleOnly)}
        const camera = basis.source
        this.next = undefined
        this.report('pending')
        let drawn = 0, invalid = false, arrivedStale = false, notify: () => void = () => {}
        const arrived = new Promise<void>(resolve => { notify = resolve })
        this.accept = frame => {
          if (!this.live || !placement(basis,this.current)) { arrivedStale = true; notify(); return }
          if (drawn || frame.width !== camera.width ||
              frame.height !== camera.height || !Number.isSafeInteger(frame.frameId) || frame.frameId <= this.last) return
          try {
            if (frame.paintMotion?.() === true) drawn = frame.frameId
          } catch { invalid = true } finally { notify() }
        }
        const result = await this.api.frame(camera,0,'preview','shared-texture')
        if (!this.live || arrivedStale || !placement(basis,this.current)) continue
        if (!result.ok || result.transport !== 'shared-texture') throw new Error()
        if (!drawn) {
          let timer: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([arrived,new Promise<void>(resolve => { timer=setTimeout(resolve,250) })])
          } finally { clearTimeout(timer) }
        }
        this.accept = undefined
        if (!this.live || arrivedStale || !placement(basis,this.current)) continue
        if (invalid || !drawn || result.frameId !== drawn || this.stage.width !== camera.width ||
            this.stage.height !== camera.height || result.width !== camera.width || result.height !== camera.height)
          throw new Error()
        this.last = drawn
        if (!this.idleOnly && !this.show(basis)) continue
        this.next = undefined
        this.basis = basis
        if (this.idleOnly) this.report('cached')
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
    this.hide()
    this.live = false
    this.next = this.current = this.basis = undefined
    this.accept = undefined
    if (activeMotion === this) {
      activeMotion = undefined
      this.receiver?.()
      this.receiver = undefined
      void this.api.stop().catch(() => this.report('invalid'))
    }
  }
}
