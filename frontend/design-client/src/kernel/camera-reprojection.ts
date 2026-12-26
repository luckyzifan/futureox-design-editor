import { setStageProjection } from '../canvas-camera-free'
import { followNativeProjection, nativeZoomSupplies } from './native-motion-projection'
import { validColor } from '../color'
import type { CanvasCamera } from '../canvas-camera'
import { frameTransform, rasterCanvasCssSize } from './presentation'
import type { ResidentAcknowledgement } from './resident-presentation'
import { previewCameraScaleWithinLimit, showRetainedPreview, zoomOutBeyondPreview } from './tile-preview'

import { NavigationBacking, type ScreenRect } from './navigation-backing'
import { scheduleImmediateHostTask } from './host-yield'
import { currentTileSchedulePolicy } from './tile-schedule-source'
export { keepCompleteCameraBacking } from './navigation-backing'

/** Scale zoom-hold window above 60 Hz so high-refresh displays settle crisp
 * faster while 60 Hz and unknown hosts keep the exact 80 ms baseline. */
export function zoomHoldDelayMs(displayFrequencyHz?: number): number {
  if (typeof displayFrequencyHz !== 'number' || !Number.isFinite(displayFrequencyHz) || displayFrequencyHz <= 60 || displayFrequencyHz > 1000) {
    return 80
  }
  return Math.max(32, Math.min(80, Math.round(4800 / displayFrequencyHz)))
}

/** Main-thread ownership makes image replacement and CSS camera publication
 * atomic. A worker-owned live canvas must never use this reprojection path. */
export function atomicPresentationContext(canvas:HTMLCanvasElement) {
  if(import.meta.env.VITE_DESIGN_CAMERA_REPROJECTION==='0'||typeof OffscreenCanvas==='undefined'||typeof ImageBitmapRenderingContext==='undefined')return null
  return canvas.getContext('bitmaprenderer')
}
/** A same-zoom sample that has not been committed yet. Zoom changes stay on
 * the render that owns scale, gaps and the exact frame. */
export function coalescedSameZoomPan(live: CanvasCamera, committed: CanvasCamera) {
  return [live.x, live.y, live.zoom, committed.x, committed.y, committed.zoom].every(Number.isFinite)
    && live.zoom === committed.zoom && (live.x !== committed.x || live.y !== committed.y)
}

/** Use only a complete resident image whose exact physical pixels cover
 * the latest view. Chrome includes CSS-pixel-snapped strokes. */
export function nativePanBackingCovers(
  backing: ResidentAcknowledgement,
  view: CanvasCamera,
  width: number,
  height: number,
  dpr: number,
) {
  if (!backing.panBacking || backing.preview || backing.interaction ||
    backing.dpr !== dpr || backing.view.zoom !== view.zoom) return false
  const dx = backing.view.x - view.x, dy = backing.view.y - view.y
  return Number.isSafeInteger(dx * dpr) && Number.isSafeInteger(dy * dpr) &&
    (!backing.gpuOverlay || (Number.isSafeInteger(dx) && Number.isSafeInteger(dy))) &&
    dx >= 0 && dy >= 0 && dx + width <= backing.width && dy + height <= backing.height
}

export type PanFollowOwner = {
  subscribeCamera?: (listener: () => void) => () => void
  effectiveView?: () => CanvasCamera
  isCommandView?: (view: CanvasCamera) => boolean
}

/** Camera listeners already run for samples that have not re-rendered the
 * editor. Project those samples without waiting for the next animation frame. */
export function subscribeCoalescedPan(owner: PanFollowOwner | undefined, project: (view: CanvasCamera) => void) {
  if (!owner?.subscribeCamera || !owner.effectiveView) return () => {}
  const read = owner.effectiveView.bind(owner)
  return owner.subscribeCamera(() => {
    const live = read()
    if ([live.x, live.y, live.zoom].every(Number.isFinite)) project(live)
  })
}

export function consumePresentationBitmap(context:ImageBitmapRenderingContext,canvas:HTMLCanvasElement,bitmap:ImageBitmap) {
  if(canvas.width!==bitmap.width)canvas.width=bitmap.width
  if(canvas.height!==bitmap.height)canvas.height=bitmap.height
  context.transferFromImageBitmap(bitmap)
}

/** The browser compositor can move an already accepted canvas even when its
 * raster worker is busy. This owns no texture and certifies no new pixels.
 * Callers must first prove the same document/page/session/display contract. */
export class CameraReprojection {
  private pose?: {
    active: boolean; tx?: number; ty?: number; scale?: number
    width: number; height: number; backingWidth?: number; backingHeight?: number
    x: number; y: number; zoom: number; hasUnderlay: boolean; scaleOk: boolean; gapColor: string
  }
  private displayedBacking?: ResidentAcknowledgement
  private displayedView?: CanvasCamera
  /** Requested camera last refused while a cold zoom-out kept the old picture. */
  private heldRequest?: CanvasCamera
  private heldOutward = false
  private heldCommandJump = false
  nativeProjected = false
  hasNativePose(view: CanvasCamera) {
    return this.nativeProjected && this.pose?.active === true && this.pose.x === view.x &&
      this.pose.y === view.y && this.pose.zoom === view.zoom
  }
  get holdingCommandJump() { return this.heldCommandJump }
  private gaps: (HTMLDivElement | undefined)[] = []
  private gapBoxes: ([number, number, number, number] | undefined)[] = []
  private gapColors: (string | undefined)[] = []
  private zoom?:number
  private width?: number
  private height?: number
  private zoomTimer?:ReturnType<typeof setTimeout>
  private cancelZoomJumpTask?:()=>void
  private zoomHold?:ReturnType<typeof setTimeout>
  private lastRawGapBackground?: string
  private lastValidGapColor = '#f5f5f5'
  zooming=false
  readonly history: NavigationBacking
  constructor(private canvas: HTMLCanvasElement, private host: HTMLElement,private zoomSettled?:()=>void) { this.history = new NavigationBacking(host) }

  /** Only release a completed, current, immutable replacement. Preserve the
   * wide basis while wheel input, a cold outward jump or an edit still owns it. */
  settleExact(next: ResidentAcknowledgement, target: {view:CanvasCamera; width:number; height:number; dpr:number;
    zoomInputActive?:boolean; panGestureActive?:boolean; interaction?:{active?:boolean}}) {
    if (!this.zooming || this.heldCommandJump || this.heldOutward || target.zoomInputActive ||
        target.panGestureActive || target.interaction?.active || next.interaction || next.preview ||
        next.previewGaps?.length || next.zoomUnderlay || next.dpr !== target.dpr ||
        next.width !== target.width || next.height !== target.height || next.view.x !== target.view.x ||
        next.view.y !== target.view.y || next.view.zoom !== target.view.zoom) return false
    this.cancelZoomJumpTask?.()
    this.cancelZoomJumpTask = undefined
    clearTimeout(this.zoomTimer)
    clearTimeout(this.zoomHold)
    this.zoomTimer = this.zoomHold = undefined
    this.zooming = false
    this.zoom = target.view.zoom
    return true
  }

  update(backing: ResidentAcknowledgement | undefined, view: CanvasCamera, width: number, height: number, allowed: boolean, bounds?: ScreenRect, hasUnderlay=false, commandCamera=false, gapBackground?: string, fallbackDpr?: number) {
    const sameSize = width === this.width && height === this.height
    if(!allowed||!backing||!sameSize){this.cancelZoomJumpTask?.();this.cancelZoomJumpTask=undefined;clearTimeout(this.zoomTimer);clearTimeout(this.zoomHold);this.zoomTimer=this.zoomHold=undefined;this.zooming=false;this.zoom=undefined}
    this.width = width
    this.height = height
    if(allowed&&backing){
      if(this.zoom!==undefined&&this.zoom!==view.zoom){
        // Preserve the wide immutable basis across wheel reversals. Two quiet
        // animation frames can occur between individual wheel events; accepting
        // a narrow crop there makes the next zoom-out expose a white rectangle.
        // A jump past the preview scale limit still asks for the exact frame
        // immediately, and the old bitmap stays up until that frame covers.
        const jump=!previewCameraScaleWithinLimit(this.zoom,view.zoom)
        // The exact frame is still requested on a large jump. The gesture
        // itself stays open for the same quiet window, so a narrow crop cannot
        // replace the wide picture between two wheel events.
        this.zooming=true;this.cancelZoomJumpTask?.();this.cancelZoomJumpTask=undefined;clearTimeout(this.zoomTimer);clearTimeout(this.zoomHold)
        const holdMs = zoomHoldDelayMs(currentTileSchedulePolicy().displayFrequencyHz)
        if(jump){
          this.cancelZoomJumpTask=scheduleImmediateHostTask(()=>{this.cancelZoomJumpTask=undefined;this.zoomSettled?.()})
          // A narrow exact image may have been discarded during the hold.
          // Wake the presenter again once it can accept the latest cohort.
          this.zoomHold=setTimeout(()=>{this.zoomHold=undefined;this.zooming=false;this.zoomSettled?.()},holdMs)
        }else this.zoomTimer=setTimeout(()=>{this.zoomTimer=undefined;this.zooming=false;this.zoomSettled?.()},holdMs)
      }
      this.zoom=view.zoom
    }
    if (allowed && backing && bounds && !hasUnderlay) {
      // Holding a high-zoom bitmap past a >16× zoom-out (e.g. 25600% -> 100%)
      // would require syncStageTransform() to scale svg.stage by >16×, which it
      // must reject, leaving the canvas stuck at 256× while the blue box jumps
      // to 1× (#6751). Allow CSS downscaling to track the live camera instead.
      const heldZoom = this.displayedBacking === backing && sameSize && this.displayedView
        ? this.displayedView.zoom
        : backing.view.zoom
      const withinStageScaleLimit = view.zoom > 0 && heldZoom <= view.zoom * 16
      const coldOutward = view.zoom < backing.view.zoom && withinStageScaleLimit &&
        (previewCameraScaleWithinLimit(backing.view.zoom, view.zoom) || this.heldOutward) &&
        !(!commandCamera && import.meta.env.VITE_DESIGN_SHARED_MOTION === '1' &&
          nativeZoomSupplies(this.host,view,width,height,backing.dpr)) &&
        !this.history.canProject(backing,{view,width,height},bounds)
      const coldCommandJump = withinStageScaleLimit && (commandCamera ||
        (this.heldCommandJump && this.displayedBacking === backing && sameSize &&
          view.zoom === (this.heldRequest?.zoom ?? view.zoom))) &&
        !this.history.coversPage(backing,{view,width,height},bounds)
      if (coldOutward || coldCommandJump) {
        this.heldOutward = coldOutward
        this.heldCommandJump = coldCommandJump
        // Preserve the last visible camera if the overview is still cold or its
        // budget was declined. Warming a tile or accepting a frame retries it.
        // A large zoom-out is not this case: pinning the old camera there leaves
        // the high-zoom crop on screen after Actual Size or zoom-to-selection.
        // A later pan at that same requested zoom still has to slide the picture.
        // Keeping the zoom pin and ignoring x/y left the content fixed while the
        // pointer moved.
        if (this.displayedBacking === backing && sameSize) {
          const requested = view
          const held = this.displayedView
          const base = this.heldRequest
          const follow = !commandCamera && !!held && !!base && requested.zoom === base.zoom &&
            (requested.x !== base.x || requested.y !== base.y)
          if (!follow || !held || !base) {
            this.heldRequest = { ...requested }
            this.syncStageTransform(held)
            return { active: false, changed: false, view: held ?? backing.view }
          }
          view = { x: held.x + (requested.x - base.x), y: held.y + (requested.y - base.y), zoom: held.zoom }
          this.heldRequest = { ...requested }
        } else {
          this.heldRequest = coldOutward ? { ...view } : undefined
          this.heldCommandJump = false
          // A late intermediate bitmap may cover the camera already on screen.
          // Publishing its capture camera here would visibly step backwards on
          // every ACK while the requested wider view is still waiting for pixels.
          // Only retain the displayed pose when this bitmap/history fully covers
          // it; mere intersection does not authorize introducing another gap.
          view = sameSize && this.displayedView &&
            this.history.coversPage(backing,{view:this.displayedView,width,height},bounds)
            ? this.displayedView : backing.view
        }
      } else {
        this.heldRequest = undefined
        this.heldOutward = false
        this.heldCommandJump = false
      }
    } else {
      this.heldRequest = undefined
      this.heldOutward = false
      this.heldCommandJump = false
    }
    this.displayedBacking = backing
    const active = !!backing && allowed && (backing.view.x !== view.x || backing.view.y !== view.y ||
      backing.view.zoom !== view.zoom || backing.width !== width || backing.height !== height)
    const scaleOk = !backing || !active || previewCameraScaleWithinLimit(backing.view.zoom, view.zoom)
    // A far bitmap is not a certified frame, but hiding it before a closer
    // image covers the viewport is the blank pasteboard. Memory declines and
    // in-flight refines both keep this last picture, CSS-reprojected.
    const holdPrevious = !!backing && active && showRetainedPreview({
      sourceZoom: backing.view.zoom,
      viewZoom: view.zoom,
      intersects: true,
      replacementCovers: hasUnderlay,
    })
    const transform = active && backing && (scaleOk || holdPrevious) ? frameTransform(view, backing.view) : undefined
    const placed = !!transform
    const shown = active ? view : backing?.view || view
    const canvasSize = rasterCanvasCssSize(active && backing ? backing.width : width,
      active && backing ? backing.height : height, backing?.dpr ?? fallbackDpr ?? 1)
    const wantWidth = `${canvasSize.width}px`
    const wantHeight = `${canvasSize.height}px`
    if (this.canvas.style.width !== wantWidth) this.canvas.style.width = wantWidth
    if (this.canvas.style.height !== wantHeight) this.canvas.style.height = wantHeight
    if (gapBackground !== this.lastRawGapBackground) {
      this.lastRawGapBackground = gapBackground
      this.lastValidGapColor = gapBackground && validColor(gapBackground, true) ? gapBackground : '#f5f5f5'
    }
    const gapColor = this.lastValidGapColor
    // The same pose may arrive from input, React and a worker receipt.
    // Keep primitive snapshots: callers can reuse a mutable camera object.
    const prior = this.pose
    const changed = !prior || prior.active !== active || prior.tx !== transform?.x || prior.ty !== transform?.y ||
      prior.scale !== transform?.scale || prior.width !== width || prior.height !== height ||
      prior.backingWidth !== backing?.width || prior.backingHeight !== backing?.height ||
      prior.x !== shown.x || prior.y !== shown.y || prior.zoom !== shown.zoom ||
      prior.hasUnderlay !== hasUnderlay || prior.scaleOk !== scaleOk || prior.gapColor !== gapColor
    if (changed) {
      if (!prior) this.canvas.style.transformOrigin = '0 0'
      if (!prior || prior.active !== active || (prior.scale !== undefined) !== placed) {
        this.canvas.style.visibility = active && !placed ? 'hidden' : ''
        this.canvas.style.imageRendering = placed ? 'auto' : ''
        this.canvas.dataset.cameraReprojected = String(placed)
      }
      if (!prior || prior.active !== active || prior.scaleOk !== scaleOk)
        this.canvas.dataset.previewUpscaleRejected = String(active && !scaleOk)
      this.canvas.dataset.projectedCamera = JSON.stringify(shown)
      this.pose = { active, tx: transform?.x, ty: transform?.y, scale: transform?.scale,
        width, height, backingWidth: backing?.width, backingHeight: backing?.height,
        x: shown.x, y: shown.y, zoom: shown.zoom, hasUnderlay, scaleOk, gapColor }
    }
    // The projection may synchronously reveal the resident canvas. During
    // this call the current update owns the repair, outside it the owner
    // calls revealMargins before unmasking the compositor (including edits).
    const wasCovered = !!this.occluded
    this.occluded = undefined
    this.nativeProjected = import.meta.env?.VITE_DESIGN_SHARED_MOTION === '1' &&
      followNativeProjection(this.canvas, placed && allowed ? shown : undefined, this.revealMargins)
    this.displayedView = allowed && backing ? {...view} : undefined
    if (this.nativeProjected && backing) {
      // Retain only the latest pose. The clipped history atlas, gap boxes
      // and SVG clip paths behind this opaque layer cannot affect the frame.
      this.occluded = backing
    } else {
      if (changed || wasCovered) this.paintBacking(backing)
      // A warm tile can add coverage with the same camera and CSS placement.
      if (placed && backing) this.history.show(backing, {view, width, height})
      else this.history.hide()
    }
    this.syncStageTransform(placed ? shown : undefined)
    return { active: placed, changed, view: shown }
  }
  private occluded?: ResidentAcknowledgement
  private revealMargins = () => {
    const backing = this.occluded
    if (!backing || !this.pose) return
    this.occluded = undefined
    this.nativeProjected = false
    if (this.canvas.parentElement !== this.host) return
    this.paintBacking(backing)
    const {x,y,zoom,width,height} = this.pose
    this.history.show(backing, {view:{x,y,zoom}, width, height})
  }
  private backingTransform() {
    const pose = this.pose
    return pose?.scale === undefined ? '' : `translate(${pose.tx}px, ${pose.ty}px) scale(${pose.scale})`
  }
  private paintBacking(backing?: ResidentAcknowledgement) {
    if (!this.pose) return
    const {width,height,tx=0,ty=0,scale,zoom,hasUnderlay,gapColor} = this.pose
    // Apply the bitmap and its edge repairs together. When native pixels
    // cover this pose, changing an invisible compositor transform on every
    // pointer event only dirties a second layer.
    this.canvas.style.transform = this.backingTransform()
    // Same-zoom pans expose strips around the accepted canvas. Keep them
    // out of the picture and let the acknowledged history fill them.
    // Use fixed per-edge slots (0: left, 1: right, 2: top, 3: bottom) so
    // empty strips allocate nothing and unchanged axes incur zero DOM writes.
    const setGap = (i: number, x: number, y: number, w: number, h: number) => {
      if (w <= 0 || h <= 0) {
        if (this.gapBoxes[i]) {
          const existing = this.gaps[i]
          if (existing) existing.style.display = 'none'
          this.gapBoxes[i] = undefined
        }
        return
      }
      let gap = this.gaps[i]
      if (!gap) {
        gap = this.gaps[i] = this.host.insertBefore(document.createElement('div'), this.canvas)
        gap.setAttribute('aria-hidden', 'true')
        Object.assign(gap.style, { position: 'absolute', pointerEvents: 'none' })
      }
      const last = this.gapBoxes[i]
      if (!last) gap.style.display = 'block'
      if (last?.[0] !== x) gap.style.left = `${x}px`
      if (last?.[1] !== y) gap.style.top = `${y}px`
      if (last?.[2] !== w) gap.style.width = `${w}px`
      if (last?.[3] !== h) gap.style.height = `${h}px`
      if (this.gapColors[i] !== gapColor) {
        gap.style.backgroundColor = gapColor
        this.gapColors[i] = gapColor
      }
      this.gapBoxes[i] = [x, y, w, h]
    }
    if (scale !== undefined && backing && !hasUnderlay && !zoomOutBeyondPreview(backing.view.zoom, zoom)) {
      const left = Math.max(0, Math.min(width, tx))
      const top = Math.max(0, Math.min(height, ty))
      const right = Math.max(left, Math.min(width, tx + backing.width * scale))
      const bottom = Math.max(top, Math.min(height, ty + backing.height * scale))
      setGap(0, 0, 0, left, height)
      setGap(1, right, 0, width - right, height)
      setGap(2, left, 0, right - left, top)
      setGap(3, left, bottom, right - left, height - bottom)
    } else {
      for (let i = 0; i < 4; i++) setGap(i, 0, 0, 0, 0)
    }
  }
  private cachedStage: SVGSVGElement | null = null
  private stagePose?: { x: number; y: number; scale: number; css: string }
  /** The selection stage may already use the projected camera while the bitmap
   * still uses its capture camera. Compute the delta from the SVG's own geometry. */
  private syncStageTransform(shown?: CanvasCamera) {
    let stage = this.cachedStage
    if (!stage || !stage.isConnected) {
      const found = this.canvas.closest('[data-testid="canvas"]')?.querySelector('svg.stage')
      stage = found && 'style' in found ? (found as SVGSVGElement) : null
      if (this.cachedStage && this.cachedStage !== stage) setStageProjection(this.cachedStage, this, false)
      this.cachedStage = stage
      this.stagePose = undefined
    }
    if (!stage) return
    const style = stage.style
    if (style.transformOrigin !== '0px 0px') style.transformOrigin = '0px 0px'
    const chromeZoom = Number(style.getPropertyValue('--canvas-chrome-zoom'))
    const scale = shown && chromeZoom > 0 ? shown.zoom / chromeZoom : 0
    if (import.meta.env?.VITE_DESIGN_SHARED_MOTION === '1') {
      if (!shown || !(scale > 0 && scale <= 16)) {
        if (!setStageProjection(stage,this,false)) return
      } else if (this.nativeProjected) setStageProjection(stage,this,true)
    }
    const previous = this.stagePose
    // Input, React and worker acknowledgements can all visit the same pose.
    // CSSOM serializes calc() expressions. Compare the browser's own value,
    // including any outside reset, before building and parsing the CSS again.
    if (shown && previous && previous.scale === scale && previous.x === shown.x &&
        previous.y === shown.y && previous.css === style.transform) return
    const delta = shown && chromeZoom > 0
      ? (scale > 0 && Number.isFinite(scale) && scale <= 16
          ? `translate(calc(${shown.x}px - var(--canvas-chrome-x) * ${scale}), calc(${shown.y}px - var(--canvas-chrome-y) * ${scale})) scale(${scale})`
          : '')
      : shown && (!this.displayedBacking || shown.zoom <= this.displayedBacking.view.zoom * 16)
        ? this.occluded ? this.backingTransform() : this.canvas.style.transform
        : ''
    if (style.transform !== delta) style.transform = delta
    this.stagePose = shown && scale > 0 && scale <= 16 && style.transform
      ? { x: shown.x, y: shown.y, scale, css: style.transform }
      : undefined
  }
  clearStageTransform() {
    let stage = this.cachedStage
    if (!stage || !stage.isConnected) {
      const found = this.canvas.closest('[data-testid="canvas"]')?.querySelector('svg.stage')
      stage = found && 'style' in found ? (found as SVGSVGElement) : null
      if (this.cachedStage && this.cachedStage !== stage) setStageProjection(this.cachedStage,this,false)
      this.cachedStage = stage
    }
    if (stage && !setStageProjection(stage,this,false)) return
    if (stage && stage.style.transform !== '') stage.style.transform = ''
    this.stagePose = undefined
  }
  dispose() {
    this.occluded = undefined
    this.nativeProjected = false
    if (import.meta.env?.VITE_DESIGN_SHARED_MOTION === '1') followNativeProjection(this.canvas)
    this.pose = undefined; this.width = undefined; this.height = undefined; this.history.dispose(); this.cancelZoomJumpTask?.(); this.cancelZoomJumpTask = undefined; clearTimeout(this.zoomTimer);clearTimeout(this.zoomHold);this.zoomTimer=this.zoomHold=undefined;this.zooming=false;this.displayedView=undefined;this.heldRequest=undefined;this.heldOutward=false;this.heldCommandJump=false;this.displayedBacking=undefined;this.lastRawGapBackground=undefined;this.lastValidGapColor='#f5f5f5';this.gaps.forEach(gap => gap?.remove()); this.gaps = []; this.gapBoxes = []; this.gapColors = []; this.canvas.style.transform = ''; this.canvas.style.visibility = ''; this.canvas.style.imageRendering = ''; this.syncStageTransform(); this.cachedStage = null }
}
