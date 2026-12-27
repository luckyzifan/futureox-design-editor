import { tilesCoverBounds, type RasterTile } from './tile-cache'
import { previewCameraScaleWithinLimit } from './tile-preview'
import type { CanvasCamera } from '../canvas-camera'
import type { ResidentAcknowledgement } from './resident-presentation'

/** The worker reserves this optional browser bitmap in the display ledger. */
export const NAVIGATION_BACKING_BYTES = 1024 * 1024
export const MAX_NAVIGATION_GAPS = 64
/** Bounded CSS-pixel padding per side for an immutable native pan backing.
 * The widest entry keeps a common ~120 px gesture on one accepted backing;
 * smaller entries remain fallbacks for tile coverage, texture limits or the
 * display budget. Every margin is a multiple of 8 CSS px for pixel alignment. */
export const NATIVE_PAN_BACKING_MARGINS = [
  [160, 48], [144, 48], [112, 48], [80, 32], [48, 24],
] as const
export const NATIVE_PAN_BACKING_MARGIN_X = NATIVE_PAN_BACKING_MARGINS[0][0]
export const NATIVE_PAN_BACKING_MARGIN_Y = NATIVE_PAN_BACKING_MARGINS[0][1]
export type ScreenRect = { x: number; y: number; width: number; height: number }
export type CameraWindow = { view: CanvasCamera; width: number; height: number }

function project(frame: CameraWindow, target: CameraWindow): ScreenRect {
  const scale = target.view.zoom / frame.view.zoom
  return { x: target.view.x - frame.view.x * scale, y: target.view.y - frame.view.y * scale,
    width: frame.width * scale, height: frame.height * scale }
}

function screenBounds(area: ScreenRect, view: CanvasCamera): ScreenRect {
  return { x: area.x*view.zoom + view.x, y: area.y*view.zoom + view.y,
    width: area.width*view.zoom, height: area.height*view.zoom }
}

function intersect(a: ScreenRect, b: ScreenRect): ScreenRect | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const width = Math.min(a.x + a.width, b.x + b.width) - x
  const height = Math.min(a.y + a.height, b.y + b.height) - y
  if (width > 1e-6 && height > 1e-6) return { x, y, width, height }
}

function sameRect(a: ScreenRect, b: ScreenRect) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

function contains(a: ScreenRect, b: ScreenRect) {
  return a.x <= b.x + 1e-6 && a.y <= b.y + 1e-6 &&
    a.x + a.width >= b.x + b.width - 1e-6 && a.y + a.height >= b.y + b.height - 1e-6
}

function screen(target: CameraWindow): ScreenRect {
  return { x: 0, y: 0, width: target.width, height: target.height }
}

/** A yes/no coverage check needs no strip array. Keep the strict edge
 * comparison and the same minimum intersection as intersect(). Preview
 * holes still need the original scissor-by-scissor coverage check. */
function coversViewport(frame: CameraWindow, target: CameraWindow) {
  const scale = target.view.zoom / frame.view.zoom
  const x = target.view.x - frame.view.x * scale
  const y = target.view.y - frame.view.y * scale
  return target.width > 1e-6 && target.height > 1e-6 && x <= 0 && y <= 0 &&
    x + frame.width * scale >= target.width && y + frame.height * scale >= target.height
}

function hasFullPixels(frame: ResidentAcknowledgement, target: CameraWindow) {
  return frame.preview && frame.previewGaps?.length !== 0
    ? missing(frame, target)?.length === 0
    : coversViewport(frame, target)
}

function outsideStrips(inside: ScreenRect, target: CameraWindow): ScreenRect[] {
  if (inside.x === 0 && inside.y === 0 && inside.width === target.width && inside.height === target.height) return []
  const right = inside.x + inside.width, bottom = inside.y + inside.height
  return [
    { x: 0, y: 0, width: inside.x, height: target.height },
    { x: right, y: 0, width: target.width - right, height: target.height },
    { x: inside.x, y: 0, width: inside.width, height: inside.y },
    { x: inside.x, y: bottom, width: inside.width, height: target.height - bottom },
  ].filter(gap => gap.width > 0 && gap.height > 0)
}

function missing(frame: ResidentAcknowledgement, target: CameraWindow, marginsOnlyIfUnknown = false): ScreenRect[] | undefined {
  const viewport = screen(target), rect = project(frame, target), inside = intersect(viewport, rect)
  // A preview that misses the viewport still owes the whole screen. Unknown
  // internal holes must not hide that fact.
  if (!inside) return [viewport]
  const gaps = outsideStrips(inside, target)
  if (frame.preview) {
    if (!frame.previewGaps || frame.previewGaps.length > MAX_NAVIGATION_GAPS) return marginsOnlyIfUnknown ? gaps : undefined
    const scale = target.view.zoom / (frame.view.zoom * frame.dpr)
    for (const gap of frame.previewGaps) {
      const area = intersect(inside, { x: rect.x + gap.x * scale, y: rect.y + gap.y * scale,
        width: gap.width * scale, height: gap.height * scale })
      if (area) gaps.push(area)
    }
  }
  return gaps
}

function missingOnPage(frame: ResidentAcknowledgement, target: CameraWindow, bounds: ScreenRect) {
  const page = screenBounds(bounds,target.view)
  return missing(frame,target)?.flatMap(hole => intersect(hole,page) ?? [])
}

/** A covering picture can follow the new camera in the browser. Keep it if
 * a narrower result would discard pixels needed on wheel reversal. */
export function keepReversibleZoomBasis(backing: ResidentAcknowledgement, next: ResidentAcknowledgement,
  target: CameraWindow, history?: CameraWindow) {
  if (backing.preview || backing.interaction || next.interaction || next.view.zoom <= backing.view.zoom ||
      !previewCameraScaleWithinLimit(backing.view.zoom, target.view.zoom) ||
      !contains(project(backing, target), screen(target))) return false
  const lost = missing(next, backing)
  const wider = history && project(history, backing)
  return !lost || lost.some(hole => !wider || !contains(wider, hole))
}

/** Coalesced wheel-zoom camera samples arrive before the next React commit.
 * Project them directly on the accepted bitmap only when the frame already
 * covers the sample without gaps (or warm page history proves outward coverage)
 * within the 2× preview scale ratio, avoiding cold zoom-out pin changes. */
export function canProjectCoalescedZoom(
  backing: ResidentAcknowledgement | undefined,
  live: CanvasCamera,
  committed: CanvasCamera,
  width: number,
  height: number,
  canProjectOutward = false,
) {
  if (!backing || backing.interaction ||
      ![live.x, live.y, live.zoom, committed.x, committed.y, committed.zoom, backing.view.zoom, width, height].every(Number.isFinite) ||
      width <= 0 || height <= 0 || live.zoom <= 0 || backing.view.zoom <= 0 ||
      (live.x === committed.x && live.y === committed.y && live.zoom === committed.zoom) ||
      live.zoom === committed.zoom ||
      !previewCameraScaleWithinLimit(backing.view.zoom, live.zoom)) return false
  const target: CameraWindow = { view: live, width, height }
  if (live.zoom >= backing.view.zoom) return hasFullPixels(backing, target)
  return canProjectOutward && (!backing.preview || backing.previewGaps?.length === 0)
}

/** During active zoom, CSS reprojection already places an accepted frame when
 * it covers the live viewport without gaps within the 2× preview ratio and the
 * active composite stack introduces no new GPU tile handle or denser texture. */
export function redundantActiveZoomComposite(
  backing: ResidentAcknowledgement | undefined,
  target: CameraWindow & { dpr: number },
  activeGpuTiles: readonly { gpuTile: number; zoom: number }[],
) {
  if (!backing || backing.interaction || !activeGpuTiles.length ||
      backing.dpr !== target.dpr ||
      (backing.view.x === target.view.x && backing.view.y === target.view.y && backing.view.zoom === target.view.zoom) ||
      !previewCameraScaleWithinLimit(backing.view.zoom, target.view.zoom) ||
      !hasFullPixels(backing, target)) return false
  const accepted = backing.ids.length > 8 && activeGpuTiles.length > 1 ? new Set(backing.ids) : undefined
  const backingDensity = backing.view.zoom * backing.dpr
  return activeGpuTiles.every(tile =>
    (accepted?.has(tile.gpuTile) ?? backing.ids.includes(tile.gpuTile)) && tile.zoom <= backingDensity + 1e-6)
}

/** Decide whether an active wheel-zoom camera sample can stay on main-thread CSS
 * reprojection without submitting a redundant `display-frame` -> `ImageBitmap`
 * worker composite. Yields immediately whenever a sharper focal tile arrives,
 * cold zoom-out exposes unbacked margins (#60), or zoom input settles. */
export function canDeferActiveZoomComposite(
  backing: ResidentAcknowledgement | undefined,
  target: CameraWindow & { dpr: number },
  activeGpuTiles: readonly { gpuTile: number; zoom: number }[],
  hasOutwardHistory: boolean | (() => boolean),
  completeReversal?: () => boolean,
) {
  if (!backing || backing.interaction || !activeGpuTiles.length ||
      backing.dpr !== target.dpr ||
      (backing.view.x === target.view.x && backing.view.y === target.view.y && backing.view.zoom === target.view.zoom)) {
    return false
  }
  const gapFreeBacking = !backing.preview || ((backing.zoomUnderlay === true || backing.previewGaps !== undefined) && !(backing.previewGaps?.length))
  if (!gapFreeBacking) return false
  const accepted = backing.ids.length > 8 && activeGpuTiles.length > 1 ? new Set(backing.ids) : undefined
  const backingDensity = backing.view.zoom * backing.dpr
  if (target.view.zoom >= backing.view.zoom) {
    // Zooming in: if any active tile brings a new GPU handle that is sharper
    // than the current backing density, let ResidentPresenter promote it now!
    const hasNewSharperTile = activeGpuTiles.some(tile =>
      !(accepted?.has(tile.gpuTile) ?? backing.ids.includes(tile.gpuTile)) && tile.zoom > backingDensity * (1 + 1e-6))
    if (hasNewSharperTile) return false
    // Only defer when the current backing covers the live viewport (whether
    // within or past 2×) and no sharper focal tile is ready to promote.
    return coversViewport(backing, target)
  }
  // Reverse / zoom-out during active wheel input:
  // Only defer when either `backing` itself covers `target` without gaps, OR
  // warm `NavigationBacking` history covers the exposed outward margins (#60)
  // AND no new near-target GPU tile has arrived yet.
  if (coversViewport(backing, target)) {
    return activeGpuTiles.every(tile => (accepted?.has(tile.gpuTile) ?? backing.ids.includes(tile.gpuTile)))
  }
  // History coverage can walk many saved regions. It is relevant only for
  // zoom-out margins that the accepted frame cannot cover by itself.
  if (!(typeof hasOutwardHistory === 'function' ? hasOutwardHistory() : hasOutwardHistory)) return false
  // A verified, replayable viewport may already have every newly exposed
  // pixel in the acknowledged history. Keep the CSS camera live instead of
  // repeatedly replacing its backing with an intermediate motion preview.
  // Sharper tiles, incomplete history, and every settled camera still submit.
  if (completeReversal && !backing.preview && previewCameraScaleWithinLimit(backing.view.zoom,target.view.zoom) &&
      activeGpuTiles.every(tile => tile.zoom <= backingDensity + 1e-6) && completeReversal()) return true
  const minNearDensity = target.view.zoom * target.dpr * 0.5
  const hasNewNearTile = activeGpuTiles.some(tile => !(accepted?.has(tile.gpuTile) ?? backing.ids.includes(tile.gpuTile)) && tile.zoom >= minNearDensity - 1e-6)
  return !hasNewNearTile
}

export function keepCompleteCameraBacking(backing: ResidentAcknowledgement | undefined, next: ResidentAcknowledgement,
  allowed: boolean, zooming = false, target?: CameraWindow, history?: CameraWindow, preserveZoomBasis = false) {
  const backingComplete = !!backing && (!backing.preview || (backing.zoomUnderlay === true && !(backing.previewGaps?.length)))
  if (!allowed || !backing || !backingComplete || backing.interaction || next.interaction) return false
  // A fit or zoom-out past 2× still owns the last complete picture. A preview
  // or a frame with gaps is not the closer replacement, so it must not punch
  // rectangles through that picture. A gap-free frame may replace it only when
  // that frame covers the live viewport. A narrow crop from another camera
  // must not become the picture, and an older crop must not cover a wider one.
  if (!previewCameraScaleWithinLimit(backing.view.zoom, next.view.zoom)) {
    // A covering resample of the old picture, with ready finer tiles on it,
    // replaces the stretched hold. A preview that would punch a hole does not.
    if (next.zoomUnderlay && !(next.previewGaps?.length)) {
      if (!target) return true
      return !contains(project(next, target), screen(target))
    }
    if (next.preview || (next.previewGaps?.length ?? 0) > 0) return true
    if (!target) return false
    if (next.view.zoom < backing.view.zoom && target.view.zoom <= next.view.zoom) {
      const nextCovered = intersect(screen(target), project(next, target))
      const oldCovered = intersect(screen(target), project(backing, target))
      if (nextCovered && (!oldCovered || nextCovered.width * nextCovered.height > oldCovered.width * oldCovered.height + 1)) return false
    }
    return !contains(project(next, target), screen(target))
  }
  if (!target) return !!next.preview || zooming && next.view.zoom > backing.view.zoom
  const old = intersect(screen(target), project(backing, target))
  if (!old) return false
  if (preserveZoomBasis && zooming && keepReversibleZoomBasis(backing, next, target, history)) return true
  const fallback = history && project(history, target)
  if (next.preview) {
    const holes = missing(next, target)
    if (!holes) return true
    // The preview bitmap paints these holes opaquely. Publishing it while its
    // camera matches the live view hides the history layer, so a wider atlas
    // cannot show through. Keep the previous picture when any hole still
    // covers pixels it owns. A hole only in the newly exposed strip does not,
    // and that strip may publish.
    return holes.some(hole => intersect(old, hole) !== undefined)
  }
  const live = screen(target)
  const nextCovers = contains(project(next, target), live)
  const oldCovers = contains(old, live)
  // A late coarser bitmap must not snap back over a picture that still covers
  // this camera. Continuous zoom stays inside the 2× window, so the old
  // "any higher zoom is a narrow crop" rule also dropped covering sharper
  // frames and left the previous bitmap stretched for the whole gesture.
  if (next.view.zoom < backing.view.zoom && oldCovers) return true
  if (fallback && contains(fallback, old)) return false
  return !nextCovers && (zooming && next.view.zoom > backing.view.zoom || oldCovers)
}

/** One small, wider image of this content revision. Only show it through
 * measured holes, never through intentionally transparent document pixels. */
export class NavigationBacking {
  private surface?: HTMLCanvasElement
  private clip?: HTMLDivElement
  private scope?: object
  private boundsKey = ''
  private generation = 0
  private lastClip = ''
  private fullClip?: {
    crop: ScreenRect; history: ScreenRect; width: number; height: number
    pixelsWide: number; pixelsHigh: number
  }
  private atlas?: {bounds: ScreenRect; covered: Map<number, ScreenRect>; complete: boolean}
  private tried = new Set<number>()
  private copying = false
  private granted = false
  private lastCapture = ''
  private captureSerial = 0
  get completeFrame() { return !this.atlas || this.atlas.complete ? this.frame : undefined }
  frame?: CameraWindow

  constructor(private host: HTMLElement) {}

  bind(scope?: object) {
    if (this.scope === scope) return
    this.scope = scope
    this.granted = false
    this.boundsKey = ''
    this.generation++
    this.frame = undefined
    this.atlas = undefined
    this.tried.clear()
    this.lastCapture = ''
    this.captureSerial = 0
    this.hide()
    if (this.surface) { this.surface.width = 0; this.surface.height = 0 }
  }

  private useBounds(bounds: ScreenRect) {
    const key = [bounds.x,bounds.y,bounds.width,bounds.height].join('/')
    if (this.boundsKey && this.boundsKey !== key) {
      this.generation++
      this.frame = undefined
      this.atlas = undefined
      this.tried.clear()
      this.lastCapture = ''
      this.hide()
    }
    this.boundsKey = key
  }

  private prepareSurface(w: number, h: number) {
    if (!this.clip) {
      this.clip = document.createElement('div')
      this.clip.dataset.cameraHistory = 'true'
      this.clip.setAttribute('aria-hidden', 'true')
      this.clip.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;display:none'
      this.surface = document.createElement('canvas')
      this.surface.setAttribute('aria-hidden', 'true')
      this.surface.style.cssText = 'position:absolute;transform-origin:0 0;image-rendering:auto'
      this.clip.append(this.surface)
      this.host.append(this.clip)
    }
    const canvas = this.surface!
    if (canvas.width !== w || canvas.height !== h) { canvas.width = 1; canvas.height = h; canvas.width = w }
    return canvas.getContext('2d')
  }

  capture(source: HTMLCanvasElement, frame: ResidentAcknowledgement, page?: ScreenRect, zooming = false) {
    if (this.granted && frame.navigationBackingBytes !== NAVIGATION_BACKING_BYTES) {
      const scope=this.scope
      this.bind(undefined)
      this.bind(scope)
    }
    this.granted = frame.navigationBackingBytes === NAVIGATION_BACKING_BYTES
    if (!this.granted || !this.scope || (frame.gpuOverlayVisible ?? frame.gpuOverlay) || frame.preview || frame.interaction ||
        !source.width || !source.height) return
    if (page) {
      this.useBounds(page)
      // A full overview for this revision already backs reversals. Copying
      // each moving viewport back into it adds a GPU-to-canvas transfer and
      // replaces stable page pixels with intermediate resamples.
      if (zooming && this.hasCapturedCompleteOverview) return
      const region = {x:-frame.view.x/frame.view.zoom,y:-frame.view.y/frame.view.zoom,
        width:frame.width/frame.view.zoom,height:frame.height/frame.view.zoom}
      const key = JSON.stringify(region)
      if (this.lastCapture === key) return
      // Sixteen rotating slots forgot the wide page after a pinch. Keep that
      // region and drop only a smaller one. The slot count stays bounded.
      this.dropSmallestCoverage()
      if (this.paintRegion(source,page,region,0,-(++this.captureSerial))) {
        this.lastCapture=key
      }
      return
    }
    if (this.atlas) return
    if (this.frame) {
      const old = project(this.frame, frame), next = screen(frame)
      // Keep the widest known camera through both directions of a wheel burst.
      if (intersect(old, next) && (!contains(next, old) || contains(old, next))) return
    }
    const ratio = Math.min(1, 1024 / Math.max(source.width, source.height),
      Math.sqrt(NAVIGATION_BACKING_BYTES / (4 * source.width * source.height)))
    const w = Math.max(1, Math.floor(source.width * ratio)), h = Math.max(1, Math.floor(source.height * ratio))
    const ctx = this.prepareSurface(w, h)
    if (!ctx) return
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(source, 0, 0, w, h)
    this.frame = { view: { ...frame.view }, width: frame.width, height: frame.height }
    this.lastClip = ''
    this.fullClip = undefined
  }

  /** The wide page is the largest region. A long zoom may replace smaller
   * slots; it must not replace that page. Forty-eight is the existing warm
   * cap's order, not a new byte budget. */
  private dropSmallestCoverage() {
    const covered = this.atlas?.covered
    if (!covered || covered.size < 48) return
    let largestId: number | undefined
    let largest = -1
    for (const [id, rect] of covered) {
      const area = rect.width * rect.height
      if (area > largest) { largest = area; largestId = id }
    }
    let drop: number | undefined
    let area = Infinity
    for (const [id, rect] of covered) {
      if (id === largestId) continue
      const next = rect.width * rect.height
      if (next < area) { area = next; drop = id }
    }
    if (drop !== undefined) covered.delete(drop)
  }

  private paintRegion(source: ImageBitmap | HTMLCanvasElement, bounds: ScreenRect, region: ScreenRect, gutter: number, id: number) {
    if (!intersect(region,bounds) || bounds.width <= 0 || bounds.height <= 0) return false
    const scale = Math.min(1024 / Math.max(bounds.width,bounds.height),
      Math.sqrt(NAVIGATION_BACKING_BYTES/(4*bounds.width*bounds.height)))
    const width = Math.max(1,Math.floor(bounds.width*scale)), height = Math.max(1,Math.floor(bounds.height*scale))
    const ctx = this.prepareSurface(width,height)
    if (!ctx) return false
    if (!this.atlas) {
      ctx.clearRect(0,0,width,height)
      this.atlas = {bounds,covered:new Map(),complete:false}
      this.frame = {view:{x:-bounds.x,y:-bounds.y,zoom:1},width:bounds.width,height:bounds.height}
    }
    const sx=width/bounds.width, sy=height/bounds.height
    const left=Math.round((region.x-bounds.x)*sx), top=Math.round((region.y-bounds.y)*sy)
    const w=Math.round((region.x+region.width-bounds.x)*sx)-left, h=Math.round((region.y+region.height-bounds.y)*sy)-top
    if (w <= 0 || h <= 0) return false
    ctx.globalCompositeOperation='source-over'
    ctx.clearRect(left,top,w,h)
    ctx.drawImage(source,gutter,gutter,source.width-2*gutter,source.height-2*gutter,left,top,w,h)
    this.atlas.covered.set(id,region)
    if (!this.atlas.complete && (contains(region,bounds) ||
        tilesCoverBounds([...this.atlas.covered.values()].map((rect,index) => ({...rect,key:String(index),zoom:1,gutter:0})),bounds)))
      this.atlas.complete = true
    this.lastClip=''
    this.fullClip=undefined
    return true
  }

  /** Only the immutable source capability can seed this atlas. Draw behind
   * acquired viewport pixels and keep the existing one-MiB grant. */
  seed(scope: object, bounds: ScreenRect, bitmap: ImageBitmap | HTMLCanvasElement, scale: number, frame?: ResidentAcknowledgement) {
    if (this.scope !== scope) return false
    if (frame) this.granted = frame.navigationBackingBytes === NAVIGATION_BACKING_BYTES
    if (!this.granted || !Number.isFinite(scale) || scale <= 0 ||
        bitmap.width !== Math.min(256,Math.ceil(bounds.width*scale)) || bitmap.height !== Math.min(256,Math.ceil(bounds.height*scale)) ||
        bitmap.width > 256 || bitmap.height > 256) return false
    this.useBounds(bounds)
    const ratio = Math.min(1024 / Math.max(bounds.width,bounds.height),
      Math.sqrt(NAVIGATION_BACKING_BYTES/(4*bounds.width*bounds.height)))
    const width = Math.max(1,Math.floor(bounds.width*ratio)),height = Math.max(1,Math.floor(bounds.height*ratio))
    const ctx = this.prepareSurface(width,height)
    if (!ctx) return false
    ctx.save()
    try {
      // An equally sized canvas may still contain the preceding revision.
      if (!this.atlas) ctx.clearRect(0,0,width,height)
      ctx.globalCompositeOperation='destination-over'
      ctx.drawImage(bitmap,0,0,bounds.width*scale,bounds.height*scale,0,0,width,height)
    } finally { ctx.restore() }
    this.atlas ??= {bounds,covered:new Map(),complete:true}
    this.atlas.complete = true
    this.atlas.covered.set(0,bounds)
    this.frame={view:{x:-bounds.x,y:-bounds.y,zoom:1},width:bounds.width,height:bounds.height}
    this.lastClip=''
    this.fullClip=undefined
    return true
  }

  /** True when the current scope already captured the full page overview from a
   * presented viewport framebuffer, making per-tile overview readbacks redundant. */
  get hasCapturedCompleteOverview() {
    return !!this.atlas?.complete && this.lastCapture !== ''
  }

  /** Copy already-rasterized page tiles while the display worker is available.
   * Their own raster origins, phases and gutters position the content. The
   * atlas extent sets the scale only; unpopulated sections never cover a gap. */
  warm(bounds: ScreenRect | undefined, tiles: readonly (RasterTile & {gpuTile?:number})[],
    copy: (id: number, consume: (bitmap: ImageBitmap) => void) => Promise<void>, refresh: () => void) {
    if (!this.granted || !this.scope || !bounds || bounds.width <= 0 || bounds.height <= 0 ||
        ![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite)) return
    if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && this.hasCapturedCompleteOverview) return
    this.useBounds(bounds)
    if (this.copying) return
    const generation = this.generation
    if (this.tried.size >= 64) {
      const resident = new Set(tiles.map(tile=>tile.gpuTile))
      for (const id of this.tried) if (!resident.has(id)) {
        this.tried.delete(id)
        this.atlas?.covered.delete(id)
      }
    }
    if (this.tried.size >= 64) return
    const tile = tiles.find(t => t.gpuTile && !this.tried.has(t.gpuTile) && t.width <= 514 && t.height <= 514 &&
      t.zoom > 0 && Math.max(bounds.width,bounds.height)*t.zoom <= 4096)
    if (!tile?.gpuTile) return
    const id = tile.gpuTile, scope = this.scope
    const gutter = tile.gutter ?? 1
    const region = { x:(tile.x + gutter - (tile.phaseX ?? 0)) / tile.zoom,
      y:(tile.y + gutter - (tile.phaseY ?? 0)) / tile.zoom,
      width:(tile.width-2*gutter)/tile.zoom, height:(tile.height-2*gutter)/tile.zoom }
    this.tried.add(id)
    this.copying = true
    let copied = false
    void copy(id, bitmap => {
      if (this.scope !== scope || this.generation !== generation || bitmap.width !== tile.width || bitmap.height !== tile.height || !intersect(region,bounds)) return
      copied = this.paintRegion(bitmap,bounds,region,gutter,id)
    }).catch(() => {
      // A busy worker or a declined reservation can be retried on the next
      // presentation. Do not start another copy in the failing callback.
      if (this.generation === generation) this.tried.delete(id)
    }).finally(() => {
      this.copying=false
      if (this.scope && (copied || this.generation!==generation)) refresh()
    })
  }

  private coverage(target: CameraWindow): ScreenRect[] {
    if (!this.frame) return []
    if (!this.atlas || this.atlas.complete) return [project(this.frame,target)]
    return Array.from(this.atlas.covered.values(), area => screenBounds(area,target.view))
  }

  /** Wide camera basis for reversible zoom-in admission. Multi-tile page
   * atlases can cover every on-page pixel lost on wheel reversal before every
   * distant overview tile finishes copying. */
  reversibleBasis(backing: ResidentAcknowledgement, next: ResidentAcknowledgement, bounds?: ScreenRect): CameraWindow | undefined {
    // A complete page atlas may exclude the pasteboard surrounding a
    // fitted page. Check the actual painted intersection first. Requiring
    // the atlas to cover empty margins stalls every inward GPU zoom frame.
    if (import.meta.env?.VITE_DESIGN_GPU_ZOOM !== '0' && bounds && this.coversPage(next,backing,bounds))
      return {view:{...backing.view},width:backing.width,height:backing.height}
    if (this.completeFrame) return this.completeFrame
    if (bounds && this.coversPage(next, backing, bounds))
      return { view: { ...backing.view }, width: backing.width, height: backing.height }
  }

  /** A shrinking viewport crop may reveal real artwork. Only a matching page
   * preview or actual submitted pixels can supply those parts of the page. */
  coversPage(backing: ResidentAcknowledgement, target: CameraWindow, bounds: ScreenRect) {
    const required = missingOnPage(backing,target,bounds)
    if (!required) return false
    if (!required.length) return true
    const coverage = this.coverage(target)
    if (!coverage.length) return false
    if (coverage.length === 1) return required.every(rect => contains(coverage[0],rect))
    const tiles = coverage.map((rect,index) => ({...rect,key:String(index),zoom:1,gutter:0}))
    return required.every(rect => tilesCoverBounds(tiles,rect))
  }

  canProject(backing: ResidentAcknowledgement, target: CameraWindow, bounds: ScreenRect) {
    const required = missingOnPage(backing,target,bounds)
    if (!required) return false
    // The unchanged crop alone is not a wider backing. Allow motion as soon
    // as cached world pixels can actually appear in a newly exposed area.
    return !required.length || this.coverage(target).some(region=>required.some(hole=>intersect(region,hole)))
  }

  canAdvance(previous: ResidentAcknowledgement, next: ResidentAcknowledgement, target: CameraWindow, bounds: ScreenRect) {
    if (this.coversPage(next,target,bounds)) return true
    if (!this.canProject(previous,target,bounds)) return false
    const page = intersect(screen(target),screenBounds(bounds,target.view))
    const holes = missingOnPage(next,target,bounds)
    // The GPU and browser can supply different parts of a sparse page. Keep
    // the last frame if the candidate supplies no actual page pixels at all.
    return !!page && !!holes && holes.reduce((sum,r)=>sum+r.width*r.height,0) < page.width*page.height
  }

  show(backing: ResidentAcknowledgement, target: CameraWindow) {
    if (!this.frame || !this.clip || !this.surface) return
    if (this.surface.width <= 0 || this.surface.height <= 0) {
      this.hide()
      return
    }
    // Most native pan samples stay inside an oversized backing. Do not allocate
    // margin strips or visit the history atlas until the camera leaves it.
    if ((!backing.preview || backing.previewGaps?.length === 0) && coversViewport(backing, target)) {
      this.hide()
      return
    }
    // A far atlas is blurry, not a reason to leave the hole blank. Camera
    // reprojection hides this layer once a closer covering image exists.
    // A preview crop often has no gap list. `missing` then refuses to certify
    // the interior, which also used to hide the wide page in the margin.
    const rect = project(this.frame, target)
    // Input, React and the worker may all request the same strip. A preview
    // can acquire new holes and a partial atlas can gain tiles at any time.
    // Only reuse geometry for complete images, independent of their contents.
    const previous = this.fullClip
    if (!backing.preview && (!this.atlas || this.atlas.complete)) {
      const crop = project(backing, target)
      if (this.lastClip !== '' && previous && previous.width === target.width && previous.height === target.height &&
          previous.pixelsWide === this.surface.width && previous.pixelsHigh === this.surface.height &&
          sameRect(previous.crop, crop) && sameRect(previous.history, rect)) return
      this.fullClip = { crop, history: rect, width: target.width, height: target.height,
        pixelsWide: this.surface.width, pixelsHigh: this.surface.height }
    } else this.fullClip = undefined
    const holes = missing(backing, target, true)
    if (!holes?.length) { this.hide(); return }
    const covered = this.atlas && !this.atlas.complete ? this.coverage(target) : [rect]
    const repairs: ScreenRect[] = []
    for (const hole of holes) for (const region of covered) {
      const area = intersect(region, hole)
      if (area) repairs.push(area)
    }
    if (!repairs.length) { this.hide(); return }
    const path = repairs.map(({x,y,width,height}) => `M${x} ${y}h${width}v${height}h${-width}Z`).join(' ')
    const sx = rect.width / this.surface.width
    const sy = rect.height / this.surface.height
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(rect.x) || !Number.isFinite(rect.y)) {
      this.hide()
      return
    }
    const key = [rect.x,rect.y,rect.width,rect.height,this.surface.width,this.surface.height,path].join('/')
    if (key === this.lastClip) return
    this.lastClip = key
    this.surface.style.width = `${this.surface.width}px`
    this.surface.style.height = `${this.surface.height}px`
    this.surface.style.transform = `matrix(${sx},0,0,${sy},${rect.x},${rect.y})`
    this.clip.style.clipPath = `path("${path}")`
    this.clip.style.display = 'block'
  }

  hide() {
    if (this.clip && this.clip.style.display !== 'none') this.clip.style.display = 'none'
    this.lastClip = ''
    this.fullClip = undefined
  }
  dispose() {
    this.bind(undefined)
    this.clip?.remove()
    if (this.surface) { this.surface.width = 0; this.surface.height = 0 }
    this.surface = undefined; this.clip = undefined; this.frame = undefined
  }
}
