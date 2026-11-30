import type { CanvasCamera } from '../canvas-camera'
import { frameTransform } from './presentation'
import type { ResidentAcknowledgement } from './resident-presentation'
import { previewCameraScaleWithinLimit, showRetainedPreview, zoomOutBeyondPreview } from './tile-preview'

import { NavigationBacking, type ScreenRect } from './navigation-backing'
export { keepCompleteCameraBacking } from './navigation-backing'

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
  private key = ''
  private displayedBacking?: ResidentAcknowledgement
  private displayedView?: CanvasCamera
  /** Requested camera last refused while a cold zoom-out kept the old picture. */
  private heldRequest?: CanvasCamera
  private gaps: HTMLDivElement[] = []
  private zoom?:number
  private size=''
  private zoomTimer?:ReturnType<typeof setTimeout>
  private zoomHold?:ReturnType<typeof setTimeout>
  zooming=false
  readonly history: NavigationBacking
  constructor(private canvas: HTMLCanvasElement, private host: HTMLElement,private zoomSettled?:()=>void) { this.history = new NavigationBacking(host) }

  update(backing: ResidentAcknowledgement | undefined, view: CanvasCamera, width: number, height: number, allowed: boolean, bounds?: ScreenRect, hasUnderlay=false) {
    const size=`${width}/${height}`
    const sameSize = size===this.size
    if(!allowed||!backing||!sameSize){clearTimeout(this.zoomTimer);clearTimeout(this.zoomHold);this.zoomTimer=this.zoomHold=undefined;this.zooming=false;this.zoom=undefined}
    this.size=size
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
        this.zooming=true;clearTimeout(this.zoomTimer);clearTimeout(this.zoomHold)
        if(jump){
          this.zoomTimer=setTimeout(()=>{this.zoomTimer=undefined;this.zoomSettled?.()},0)
          // A narrow exact image may have been discarded during the hold.
          // Wake the presenter again once it can accept the latest cohort.
          this.zoomHold=setTimeout(()=>{this.zoomHold=undefined;this.zooming=false;this.zoomSettled?.()},80)
        }else this.zoomTimer=setTimeout(()=>{this.zoomTimer=undefined;this.zooming=false;this.zoomSettled?.()},80)
      }
      this.zoom=view.zoom
    }
    if (allowed && backing && bounds && !hasUnderlay && view.zoom < backing.view.zoom &&
        previewCameraScaleWithinLimit(backing.view.zoom, view.zoom) &&
        !this.history.canProject(backing,{view,width,height},bounds)) {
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
        const follow = !!held && !!base && requested.zoom === base.zoom &&
          (requested.x !== base.x || requested.y !== base.y)
        if (!follow || !held || !base) {
          this.heldRequest = { ...requested }
          return {active:false,changed:false}
        }
        view = { x: held.x + (requested.x - base.x), y: held.y + (requested.y - base.y), zoom: held.zoom }
        this.heldRequest = { ...requested }
      } else {
        this.heldRequest = undefined
        // A late intermediate bitmap may cover the camera already on screen.
        // Publishing its capture camera here would visibly step backwards on
        // every ACK while the requested wider view is still waiting for pixels.
        // Only retain the displayed pose when this bitmap/history fully covers
        // it; mere intersection does not authorize introducing another gap.
        view = sameSize && this.displayedView &&
          this.history.coversPage(backing,{view:this.displayedView,width,height},bounds)
          ? this.displayedView : backing.view
      }
    } else this.heldRequest = undefined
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
    const key = JSON.stringify([active, transform, width, height, backing?.width, backing?.height])
    const changed = key !== this.key; this.key = key
    this.canvas.style.width = `${active && backing ? backing.width : width}px`
    this.canvas.style.height = `${active && backing ? backing.height : height}px`
    this.canvas.style.transformOrigin = '0 0'
    this.canvas.style.transform = placed && transform ? `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})` : ''
    this.canvas.style.visibility = active && !placed ? 'hidden' : ''
    this.canvas.style.imageRendering = placed ? 'auto' : ''
    this.canvas.dataset.cameraReprojected = String(!!placed)
    this.canvas.dataset.previewUpscaleRejected = String(active && !scaleOk)
    this.canvas.dataset.projectedCamera = JSON.stringify(active ? view : backing?.view || view)
    this.syncStageTransform()
    this.displayedView = allowed && backing ? {...view} : undefined
    this.gaps.forEach(gap => { gap.style.display = 'none' })
    // A same-zoom pan still marks the new strip. A 3200% return is outside
    // the preview ratio: the gray plate covers the wide page and the opening
    // picture. The crop stays; history and whatever is behind fill the margin.
    if (placed && backing && !hasUnderlay && !zoomOutBeyondPreview(backing.view.zoom, view.zoom)) {
      const scale = view.zoom / backing.view.zoom
      const left = Math.max(0, Math.min(width, view.x - backing.view.x * scale))
      const top = Math.max(0, Math.min(height, view.y - backing.view.y * scale))
      const right = Math.max(left, Math.min(width, view.x - backing.view.x * scale + backing.width * scale))
      const bottom = Math.max(top, Math.min(height, view.y - backing.view.y * scale + backing.height * scale))
      const boxes = [[0,0,left,height],[right,0,width-right,height],[left,0,right-left,top],[left,bottom,right-left,height-bottom]]
      boxes.forEach(([x,y,w,h],i) => {
        if (!w || !h) return
        const gap = this.gaps[i] ??= this.host.insertBefore(document.createElement('div'), this.canvas)
        gap.setAttribute('aria-hidden', 'true')
        Object.assign(gap.style, { display: 'block', position: 'absolute', pointerEvents: 'none',
          left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`,
          background: '#f5f5f5' })
      })
    }
    if (placed && backing) this.history.show(backing, {view, width, height})
    else this.history.hide()
    return { active: !!placed, changed }
  }
  /** The selection stage is drawn in the committed camera. The same CSS delta
   * that slides the bitmap keeps that chrome on the picture between commits. */
  private syncStageTransform() {
    const stage = this.canvas.closest('[data-testid="canvas"]')?.querySelector('svg.stage')
    if (!stage || !('style' in stage)) return
    const style = (stage as SVGSVGElement).style
    style.transformOrigin = '0 0'
    style.transform = this.canvas.style.transform
  }
  dispose() { this.history.dispose(); clearTimeout(this.zoomTimer);clearTimeout(this.zoomHold);this.zoomTimer=this.zoomHold=undefined;this.zooming=false;this.displayedView=undefined;this.heldRequest=undefined;this.displayedBacking=undefined;this.gaps.forEach(gap => gap.remove()); this.gaps = []; this.canvas.style.transform = ''; this.canvas.style.visibility = ''; this.canvas.style.imageRendering = ''; this.syncStageTransform() }
}
