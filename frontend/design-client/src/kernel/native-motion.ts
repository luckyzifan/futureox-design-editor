import type { NativeRenderBridgeApi, NativeRenderFrameOptions, NativeSharedTextureFrame } from '../desktop'

let activeMotion: NativeMotion | undefined
const MAX_MAGNIFICATION = 1.25
// The IPC response and the imported VideoFrame use independent queues.
// Only the dormant focus level has a longer grace period. The verified
// wide image remains interactive and no input or release awaits this timer.
const FOCUS_DELIVERY_MS = 1000
const PRIMARY_DELIVERY_MS = 250

type Camera = NativeRenderFrameOptions
type Goal = { camera: Camera; revision: number; dpr?: number; gesture: number }
type Basis = { request: Goal; source: Camera }

// Two independent idle captures, each below the preview limit. Charge
// padded RGBA rows against the existing Metal surface pool size. Neither
// camera ticks nor worker acknowledgments can request a new detail level.
export function detailCamera(anchor: Camera, wide: Camera): Camera | undefined {
  const density = 2.4
  // Start at 1.6x, inside the wide surface's 1.35x * 1.25 overlap.
  // Keeping the sharper crop tight saves about 29% of its raster area.
  const width = Math.ceil(anchor.width * 1.5)
  const height = Math.ceil(anchor.height * 1.5)
  const bytes = (w: number, h: number) => Math.ceil(w / 64) * 256 * h
  if (width * height > 8_388_608 || bytes(width,height) + bytes(wide.width,wide.height) > 64 * 1024 * 1024 ||
      wide.view.zoom < anchor.view.zoom * 1.35) return
  const {view} = anchor
  return {...anchor, width, height, view: {
    x: (view.x - anchor.width / 2) * density + width / 2,
    y: (view.y - anchor.height / 2) * density + height / 2,
    zoom: view.zoom * density,
  }}
}

// Add a bounded margin in device pixels, never at the cost of sampling
// density. A small canvas can afford a larger relative pan reserve.
function reserve(request: Goal, atRest: boolean): Camera {
  const camera = request.camera
  if (!request.dpr) return camera
  const {width,height,view} = camera
  let margin = Math.min(256,Math.floor(Math.min(width,height)/6))
  while (margin && (width+2*margin)*(height+2*margin)>8_388_608) margin >>>= 1
  // Spend remaining headroom on actual samples, not additional CSS
  // magnification. Keep the entire pan reserve in the wide texture.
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
  private detail?: Basis
  private displayed?: HTMLCanvasElement
  private warmingDetail = false
  private current?: Goal
  private last = 0
  private receiver?: () => void
  private accept?: (frame: NativeSharedTextureFrame) => void
  private cancelArrival?: () => void

  constructor(private api: NativeRenderBridgeApi, private documentJson: () => string,
    private stage: HTMLCanvasElement, private report: (state:'invalid'|'ready'|'pending'|'cached') => void,
    private readonly tileHost?: HTMLElement,
    private readonly detailStage?: HTMLCanvasElement,
    private readonly diagnostics = false) {}

  // In the editor the producer runs at rest. Camera ticks only reuse a
  // certified immutable basis; they never serialize, compile or submit.
  private idleOnly = false
  private visible = false
  private lastX = 0
  private lastY = 0
  private lastZoom = 0
  get prepared() {
    return this.live && this.idleOnly && !!this.basis && (!this.busy || this.warmingDetail)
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
    const b = this.select(view)
    return !!b && this.prepared && b.request.dpr === dpr &&
      b.request.camera.width === Math.ceil(width*dpr) && b.request.camera.height === Math.ceil(height*dpr) &&
      b.source.view.zoom > b.request.camera.view.zoom && view.zoom*dpr <= b.source.view.zoom &&
      !!placement(b,b.request,view)
  }
  // The pending input can outrun the resident atlas's 2x scale bound.
  // Only a separately sampled detail camera may cover that interval. This
  // is a preview proof, never an exact-resolution or cold-outward receipt.
  canPreviewDetail(view: Camera['view'], width: number, height: number, dpr: number) {
    const detail = this.detail
    if (!detail || !this.prepared || this.select(view) !== detail || this.returningFrom !== undefined) return false
    const {request} = detail
    return request.dpr === dpr && request.camera.width === Math.ceil(width*dpr) &&
      request.camera.height === Math.ceil(height*dpr)
  }
  // Once a crop loses an edge, wait for a small overlap before re-entering
  // it. Never defer an exit: every visible pose needs full coverage.
  private leftDetail = false
  private select(view: Camera['view']) {
    const wide = this.basis, detail = this.detail
    // A new focal point may expose an edge. Never combine partially
    // overlapping images or reveal a gap just to keep a level active.
    if (detail && wide && detail.request === wide.request && detail.request.dpr &&
        view.zoom * detail.request.dpr >= wide.request.camera.view.zoom * (this.leftDetail ? 1.66 : 1.6) &&
        placement(detail, detail.request, view)) return detail
    return wide
  }
  private canvasRoot?: HTMLElement
  private transform?: {x:number; y:number; ratio:number}
  private reveal?: () => void
  // A hidden canvas retains its pixel store across React owner changes.
  // Reset both dimensions only after the old image has been retired. A
  // gesture release alone still leaves the two certified levels warm.
  private retireSurfaces() {
    for (const layer of [this.stage,this.detailStage]) {
      if (!layer?.hidden) continue
      if (layer.width) layer.width = 0
      if (layer.height) layer.height = 0
    }
    this.transform = undefined
  }
  private hide() {
    if (this.displayed) this.displayed.hidden = true
    this.displayed = undefined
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
    const stage = basis === this.detail ? this.detailStage : this.stage
    if (!stage) return false
    if (dpr) {
      if (this.displayed !== stage) {
        this.transform = undefined
        stage.style.width = basis.source.width/dpr + 'px'
        stage.style.height = basis.source.height/dpr + 'px'
      }
      const last = this.transform
      if (!last || last.x !== position.x || last.y !== position.y || last.ratio !== position.ratio) {
        stage.style.transform = 'translate('+position.x+'px,'+position.y+'px) scale('+position.ratio+')'
        this.transform = position
      }
    }
    if (this.displayed !== stage) {
      if (stage === this.detailStage) this.leftDetail = false
      else if (this.displayed && this.displayed === this.detailStage) this.leftDetail = true
      stage.hidden = false
      if (this.displayed) this.displayed.hidden = true
      this.displayed = stage
    }
    if (!this.visible) {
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
    const cached = this.basis
    // A small wheel adjustment must not recompile two full scenes after
    // release. Keep the original anchor (no drifting transforms) only when
    // its source still covers the exact pose with spare sampling density.
    if (cached && placement(cached,goal) && (cached.request.camera.view.zoom === camera.view.zoom ||
        (this.detail && camera.view.zoom * 1.125 <= cached.source.view.zoom &&
         camera.view.zoom >= cached.request.camera.view.zoom &&
         camera.view.zoom <= cached.request.camera.view.zoom * 1.125))) return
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
    this.leftDetail = false
    this.hide()
  }
  project(view?: Camera['view'], reveal?: () => void) {
    // Input, layout and an ACK can all publish one camera. Do not redo
    // placement or allocate another transform for an identical live pose.
    if (view && this.covers(view)) {
      if (reveal) this.reveal = reveal
      return true
    }
    const basis = view && this.select(view)
    const dpr = basis?.request.dpr
    if (this.prepared && basis && dpr && view) {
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
    if (this.warmingDetail || !camera) this.cancelArrival?.()
    this.current = camera ? {camera,revision:++this.revision,dpr,gesture:this.gesture} : undefined
    if (!this.idleOnly && this.basis && this.show(this.basis)) return
    const retiring = this.idleOnly && (!!this.basis || !camera)
    this.basis = this.detail = undefined
    this.endProjection()
    if (retiring) this.retireSurfaces()
    else if (this.detailStage) this.detailStage.width = 0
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
        this.next = undefined
        if (!await this.capture(basis, this.stage) || !this.live || !placement(basis,this.current)) continue
        if (!this.idleOnly && !this.show(basis)) continue
        this.next = undefined
        this.basis = basis
        if (!this.idleOnly) continue
        this.report('cached')
        const detail = this.detailStage
        if (!detail || !basis.request.dpr || !this.live || detail.ownerDocument?.hidden) continue
        const source = detailCamera(basis.request.camera, basis.source)
        if (!source) continue
        const level = {request:basis.request,source}
        this.warmingDetail = true
        try {
          if (await this.capture(level,detail) && this.basis === basis && this.live) {
            this.detail = level
            detail.dataset.motionState = 'cached'
          }
        } catch {
          // The independently verified wide surface is still usable.
          if (this.live && this.basis === basis) {
            detail.width = 0
            detail.dataset.motionState = 'invalid'
          }
        } finally { this.warmingDetail = false }
      }
    } catch {
      if (this.live) { this.report('invalid'); this.dispose() }
    } finally {
      this.accept = undefined
      this.busy = false
    }
  }
  private async capture(basis: Basis, stage: HTMLCanvasElement) {
    const camera = basis.source
    const detail = stage !== this.stage
    // A detail camera is a crop. Validate its anchor ownership here and
    // require full viewport coverage again at every actual projection.
    const valid = () => this.live && (detail
      ? this.current === basis.request && this.basis?.request === basis.request
      : !!placement(basis,this.current))
    const measured = this.diagnostics
    let reason = 'transport'
    const start = measured ? performance.now() : 0
    try {
      if (measured) {
        delete stage.dataset.motionFailure
        delete stage.dataset.motionTiming
      }
      if (detail) stage.dataset.motionState = 'pending'
      else this.report('pending')
      let drawn = 0, invalid = false, arrivedStale = false, notify: () => void = () => {}
      const arrived = new Promise<void>(resolve => { notify = resolve })
      this.cancelArrival = () => { arrivedStale = true; notify() }
      let receipt: number | undefined, painted: number | undefined
      this.accept = frame => {
        if (!valid()) { arrivedStale = true; notify(); return }
        if (drawn || invalid || frame.width !== camera.width ||
            frame.height !== camera.height || !Number.isSafeInteger(frame.frameId) || frame.frameId <= this.last) return
        try {
          if (measured) receipt = performance.now()
          if (frame.paintMotion?.(detail ? 'detail' : undefined) === true) drawn = frame.frameId
          else invalid = true
        } catch { invalid = true } finally { if (measured) painted = performance.now(); notify() }
      }
      const result = await this.api.frame(camera,0,'preview','shared-texture')
      if (arrivedStale || !valid()) return false
      if (!result.ok) {
        if (result.code === 'GPU_PRESENT_FAILED') reason = 'gpu-wait'
        else if (result.code === 'SHARED_TEXTURE_POOL_EXHAUSTED') reason = 'pool'
        else if (result.code === 'SUPERSEDED') reason = 'superseded'
        else reason = 'host'
        throw new Error()
      }
      const reply = measured ? performance.now() : 0
      reason = 'metadata'
      if (result.transport !== 'shared-texture' || !Number.isSafeInteger(result.frameId) ||
          result.width !== camera.width || result.height !== camera.height) throw new Error()
      // A negative paint or a mismatched lease is final. Only allow a
      // still-outstanding transport callback to catch up with its IPC reply.
      if (!drawn && !invalid) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const limit = detail ? FOCUS_DELIVERY_MS : PRIMARY_DELIVERY_MS
          await Promise.race([arrived,new Promise<void>(resolve => { timer=setTimeout(resolve,limit) })])
        } finally { clearTimeout(timer) }
      }
      this.accept = undefined
      if (arrivedStale || !valid()) return false
      if (measured) {
        const stats = result.stats
        stage.dataset.motionTiming = JSON.stringify({
          compile: stats?.compile_ms, crops: stats?.crop_compile_ms, encode: stats?.encode_ms,
          gpu: stats?.gpu_ms, present: stats?.present_ms, transfer: stats?.transfer_ms,
          reply: reply-start, arrival: receipt === undefined ? undefined : receipt-start,
          paint: receipt === undefined || painted === undefined ? undefined : painted-receipt,
        })
      }
      reason = invalid ? 'paint' : !drawn ? 'receipt' : result.frameId !== drawn ? 'lease' : 'extent'
      if (invalid || !drawn || result.frameId !== drawn || stage.width !== camera.width ||
          stage.height !== camera.height || result.width !== camera.width || result.height !== camera.height)
        throw new Error()
      this.last = drawn
      return true
    } catch (error) {
      if (measured && valid()) stage.dataset.motionFailure = reason
      throw error
    } finally { this.accept = this.cancelArrival = undefined }
  }
  dispose() {
    if (!this.live) return
    this.hide()
    this.live = false
    this.cancelArrival?.()
    this.next = this.current = this.basis = this.detail = undefined
    this.accept = undefined
    if (this.idleOnly) this.retireSurfaces()
    this.canvasRoot = undefined
    if (activeMotion === this) {
      activeMotion = undefined
      this.receiver?.()
      this.receiver = undefined
      void this.api.stop().catch(() => this.report('invalid'))
    }
  }
}
