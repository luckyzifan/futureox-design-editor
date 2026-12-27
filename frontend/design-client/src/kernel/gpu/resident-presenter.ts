import { coldStartProgramsEnabled } from './program-builds'
import { PresenterTexturePool, type PresenterTextureKey } from './presenter-texture-pool'
import type { Rect } from './types'
import { MAX_NAVIGATION_GAPS, NATIVE_PAN_BACKING_MARGINS, NAVIGATION_BACKING_BYTES } from '../navigation-backing'
import { PresenterPayloadLedger, type PayloadToken } from './presenter-payload-ledger'
import { deviceDiagnosticFields, registerDeviceDiagnosticOwner, recordDeviceLifecycle, recordDeviceCallback, deviceLostReason, deviceLifecyclePhase } from './device-lifecycle-diagnostics'
import { TerminalQualityGate, type TerminalQuality } from './terminal-quality'
import { gpuDiagnosticsDetail } from '../../../../design-desktop/src/render-terminal-diagnostics.mjs'
import type { CanvasCamera } from '../../canvas-camera'
import type { CompositeItem } from './tile-compositor'
import { presentationQuality } from './presentation-quality'
import { compositeDrawPlan, compositeRasterQuad, subtract } from './composite-draw-plan'
import { DISPLAY_TEXTURE_BUDGET, isDisplayBudgetError } from './display-budget'
import { CanvasOverlayRenderer, translateOverlay, transformOverlay, type CanvasOverlay } from './canvas-overlay'
import { ResidentUniforms } from './resident-uniforms'
import { physicalCoverage, physicalPixelCoverage, physicalCoverageGaps } from './physical-coverage'
import { backgroundPaintRects, emptyBackgroundTile, pageBackgroundProof, previewBackgroundPaintRects, type PageBackgroundProof, type PixelContentProof } from './page-background'
import { opaqueByteClear } from './resident-frame'
import { presentedFragmentQuality } from './presented-fragment-quality'
import { PresenterAlphaTrace } from './presenter-alpha-trace'
import { cameraPreviewCoverage, cameraPreviewShader, type CameraPreview } from './camera-preview'
import { retainedPreviewUnderlay } from '../zoom-underlay'
import { paintDamageIntersects, paintDamageRects, viewportDamage, type PaintDamage, type PaintRect } from '../paint-damage'
import { dirtyPresentRegions, ordinaryZoom, scissorIntersection, type PresentFragment } from './dirty-tile-present'
import { bridgeDisplayCapability, type HostDisplayColorSpace } from '../host-display-policy'
import {
  displayPresentationPlan,
  displayPresentationModeCode,
  displaySurfaceColorSpace,
  displaySurfaceOutcome,
  displaySurfaceSpaceCode,
} from '../display-presentation-plan'
import { computeCameraReprojectionQuad } from './worker-offscreen-presenter'

const QUEUED_FRAME_WAIT_MS = 150
/** Dynamic-offset slots for the transient motion-preview affine uniforms. The
 * worker previews one selection slot at a time; the cap is a hard guard. */
const AFFINE_UNIFORM_SLOTS = 256

export type ResidentItem = Omit<CompositeItem, 'tile'> & {
  tile: Omit<CompositeItem['tile'], 'bytes' | 'bitmap'> & { gpuTile: number }
  /** Optional motion-preview content affine in display viewport coordinates.
   * When present the placed content quad is transformed on the GPU instead of
   * being re-rasterized. Worker-local only; never a wire/exact certificate. */
  affine?: import('../../model').Matrix
}
/** Reject impossible pan margins before sorting and clipping every candidate.
 * A complete native bitmap needs a source at all four corners. Include the
 * entire gutter and a full CSS pixel of slack (DPR >= 1) around each corner.
 * A hit never certifies coverage. The exact plan and pixel proof still do. */
export function possiblePanCorners(items: readonly ResidentItem[], view: CanvasCamera, width: number, height: number, density: number) {
  let corners = 0
  const scale = view.zoom / density
  for (const item of items) {
    const tile = item.tile
    if (tile.zoom !== density || item.placement || item.clip) continue
    if ((item.gutter ?? 1) < 0) return true
    const left = (tile.x - (tile.phaseX || 0)) * scale + view.x
    const top = (tile.y - (tile.phaseY || 0)) * scale + view.y
    const right = left + tile.width * scale, bottom = top + tile.height * scale
    const edges = (left <= 1 ? 1 : 0) | (right >= width - 1 ? 2 : 0)
    if (top <= 1) corners |= edges
    if (bottom >= height - 1) corners |= edges << 2
    if (corners === 15) return true
  }
  return false
}

export type ResidentFrame = {
  /** A motion draw from immutable resident pixels never certifies exact output. */
  zoomSample?: true
  /** Diagnostic request ordering only, not a content identity. */
  diagnosticSequence?: number
  overlay?: CanvasOverlay
  /** Worker-local placement from the completed resident pose, not input. */
  overlayPose?: Record<string, {x:number;y:number}>
  overlayAffines?: Record<string, import('../../model').Matrix>
  /** Resolve only through this worker's compiled live/stopped slot basis. */
  overlayPoseSlot?: number
  terminalQuality?: TerminalQuality
  presentationId?: string
  items: ResidentItem[]
  view: CanvasCamera
  width: number
  height: number
  dpr: number
  interaction?: boolean
  panGesture?: boolean
  /** Worker-local wide bitmap containing only certified native pixels. */
  panBacking?: boolean
  /** Transient GPU affine motion preview. Coverage/terminal-quality gates are
   * bypassed because the picture is an explicitly approximate cached-pose
   * reprojection, not a native exact frame. Only set by the worker when the
   * motion-affine-preview experiment is enabled. */
  affinePreview?: boolean
  gestureGuides?: boolean
  allowEmpty?: boolean
  allowBackground?: boolean
  /** Sample the retained picture under any ready finer tiles. Used only when
   * those tiles do not yet cover the viewport. Not a native certificate. */
  zoomUnderlay?: boolean
  /** Same-content camera navigation. Unavailable pixels are marked pending,
   * independently of exact coverage and isolated-layer transparency. */
  cameraPreview?: CameraPreview
  /** Uniform translation of all authored page roots, in world units. Only
   * changes the compiler-owned paint support used for background gap proof. */
  backgroundTranslation?: { x: number; y: number }
  /** World-space support of the moved board and stationary clipped frames.
   * Computed only by the isolated-board preview after verifying the page. */
  backgroundBoard?: { moving: import('../../model').Bounds; stationary: import('../../model').Bounds[] }
  linearBlend?: boolean
  backgroundLinear?: [number, number, number, number]
  /** Straight sRGB unorm of an opaque page fill. Used only when an interaction
   * composite is allowed to leave pixels uncovered. */
  pageBackground?: [number, number, number, number]
  input?: import('../interaction-layers').InteractionInput & { owner?:string }
}
type DisplayRow = {
  item: ResidentItem
  entry: {
    texture: GPUTexture
    bytes: number
    bind: GPUBindGroup
    background?: PageBackgroundProof
    content?: PixelContentProof
    raster?: { view: CanvasCamera; rect: Rect; gutter: number }
    constantBackground?: boolean
    linear?: boolean
    samples?: 1 | 4
  }
  raster: NonNullable<ReturnType<typeof compositeRasterQuad>>
  constant?: boolean
}

type ZoomBasis = {
  texture: GPUTexture
  width: number
  height: number
  payload: PayloadToken
  bind: GPUBindGroup
  camera: { view: CanvasCamera; width: number; height: number; dpr: number }
  content: PixelContentProof
}
function sameContent(a: PixelContentProof | undefined, b: PixelContentProof) {
  return a?.owner === b.owner && a.contract === b.contract
}

let nextTexture = 0
let nextPresentationToken = 0
const source = `override COLOR_MODE:i32=0;struct U { box:vec4<f32>,uv:vec4<f32>,viewport:vec2<f32>,sample:f32,pad:f32 }
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var pixels:texture_2d<f32>;
@group(0) @binding(2) var filtering:sampler;
struct V { @builtin(position) p:vec4<f32>, @location(0) uv:vec2<f32> }
@vertex fn vertex(@builtin(vertex_index) i:u32)->V {
 let corners=array<vec2<f32>,6>(vec2(0,0),vec2(1,0),vec2(0,1),vec2(0,1),vec2(1,0),vec2(1,1));
 let q=corners[i];let p=(u.box.xy+q*u.box.zw)/u.viewport;
 return V(vec4(p.x*2.-1.,1.-p.y*2.,0.,1.),u.uv.xy+q*u.uv.zw);
}
@fragment fn fragment(v:V)->@location(0) vec4<f32>{
 let value=textureSampleLevel(pixels,filtering,v.uv,0.);
 if(COLOR_MODE==0){return value;}if(value.a<=0.){return vec4<f32>(0);}
 let c=clamp(value.rgb/value.a,vec3<f32>(0),vec3<f32>(1));
 if(COLOR_MODE==1){let linear=select(pow((c+0.055)/1.055,vec3<f32>(2.4)),c/12.92,c<=vec3<f32>(0.04045));return vec4(linear*value.a,value.a);}
 let encoded=select(1.055*pow(c,vec3<f32>(1./2.4))-0.055,12.92*c,c<=vec3<f32>(0.0031308));
 return vec4(encoded*value.a,value.a);
}`
// Preserve coverage/background correlation between independent retained
// layers. Each raster phase is composed before the single final resolve.
const sampleSource = source.replace('pixels:texture_2d<f32>', 'pixels:texture_2d_array<f32>')
  .replace('let value=textureSampleLevel(pixels,filtering,v.uv,0.);', `
 var value=textureSampleLevel(pixels,filtering,v.uv,i32(u.sample),0.);
 if(COLOR_MODE==2){value=(textureSampleLevel(pixels,filtering,v.uv,0,0.)+textureSampleLevel(pixels,filtering,v.uv,1,0.)+
 textureSampleLevel(pixels,filtering,v.uv,2,0.)+textureSampleLevel(pixels,filtering,v.uv,3,0.))*0.25;}`)

/** Motion-preview affine content quad. The same box/uv placement as the normal
 * raster, but each viewport-space corner is additionally mapped by a 2x3 affine
 * (row0=(a,c,e), row1=(b,d,f) for x'=a*x+c*y+e, y'=b*x+d*y+f) before projection.
 * The texture content therefore follows the object while the UV mapping stays
 * tied to the original quad. Transient preview only; never an exact frame. */
const affineSource = `struct U { box:vec4<f32>,uv:vec4<f32>,viewport:vec2<f32>,pad:vec2<f32>,row0:vec4<f32>,row1:vec4<f32> }
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var pixels:texture_2d<f32>;
@group(0) @binding(2) var filtering:sampler;
struct V { @builtin(position) p:vec4<f32>, @location(0) uv:vec2<f32> }
@vertex fn vertex(@builtin(vertex_index) i:u32)->V {
 let corners=array<vec2<f32>,6>(vec2(0,0),vec2(1,0),vec2(0,1),vec2(0,1),vec2(1,0),vec2(1,1));
 let q=corners[i];let p=u.box.xy+q*u.box.zw;
 let ap=vec2(u.row0.x*p.x+u.row0.y*p.y+u.row0.z,u.row1.x*p.x+u.row1.y*p.y+u.row1.z);
 let n=ap/u.viewport;
 return V(vec4(n.x*2.-1.,1.-n.y*2.,0.,1.),u.uv.xy+q*u.uv.zw);
}
@fragment fn fragment(v:V)->@location(0) vec4<f32>{return textureSampleLevel(pixels,filtering,v.uv,0.);}`
/** Replace exposed device pixels with the same clear the full pass would have stored.
 * The color lives in the second vec4 so it shares the resident uniform slot size. */
const clearSource = `struct U { box:vec4<f32>, color:vec4<f32>, viewport:vec2<f32>, sample:f32, pad:f32 }
@group(0) @binding(0) var<uniform> u:U;
@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32> {
 let corners=array<vec2<f32>,3>(vec2(-1,1),vec2(-1,-3),vec2(3,1));
 return vec4(corners[i],0.,1.);
}
@fragment fn fragment()->@location(0) vec4<f32> { return u.color; }`

/** The raster device also owns display textures and the final canvas. Frames
 * contain handles and transforms only; no ImageBitmap or pixel readback. */
export class ResidentPresenter {
  private transformData = new ResidentUniforms()
  private context: GPUCanvasContext
  private layout: GPUBindGroupLayout
  private sampleLayout: GPUBindGroupLayout
  private pipeline: GPURenderPipeline
  private blendPipeline: GPURenderPipeline
  private linearPipeline: GPURenderPipeline
  private linearBlendPipeline: GPURenderPipeline
  private linearSourcePipeline: GPURenderPipeline
  private linearSourceBlendPipeline: GPURenderPipeline
  private resolvePipeline: GPURenderPipeline
  private samplePipeline: GPURenderPipeline
  private sampleBlendPipeline: GPURenderPipeline
  private sampleResolvePipeline: GPURenderPipeline
  private affineLayout?: GPUBindGroupLayout
  private affinePipeline?: GPURenderPipeline
  private affineUniforms?: GPUBuffer
  private affineScratch?: Float32Array
  private readonly affineBinds = new Map<GPUTexture, GPUBindGroup>()
  private previewPipeline?: GPURenderPipeline
  private linearTarget?: { texture: GPUTexture; bind: GPUBindGroup; width: number; height: number; samples:1|4; payload: PayloadToken }
  private sampler: GPUSampler
  private uniforms: GPUBuffer
  private readonly pool?: PresenterTexturePool
  private textures = new Map<number, { reusable?: boolean; texture: GPUTexture; view: GPUTextureView; poolKey?: PresenterTextureKey; bytes: number; bind: GPUBindGroup; payload: PayloadToken; background?:PageBackgroundProof; content?:PixelContentProof; raster?:{view:CanvasCamera; rect:Rect; gutter:number}; repair?:{owner:object;bounds:PaintRect;rects?:PaintRect[]}; constantBackground?:boolean;linear?:boolean;samples?:1|4 }>()
  private readonly composedViewports = new WeakSet<GPUTexture>()
  private readonly clippedReplays = new WeakMap<
    GPUTexture,
    { background: object; board: { left: number; top: number; right: number; bottom: number }; token: object }
  >()
  private terminalQualityGate = new TerminalQualityGate()
  private latest?: ResidentFrame
  private drawn?: ResidentFrame
  private drawnPreview = false
  private drawnIds: number[] = []
  private navigationBacking?: PayloadToken
  private bitmapVisible?: PayloadToken
  private bitmapReserved?: PayloadToken
  private bitmapPending?: { token:number; payload:PayloadToken; frame:ResidentFrame; sent:boolean; onReleased?: () => void; publish?: () => void }
  // The transferred front image is immutable. Only the next bounded camera
  // sample (same-scale pan or active zoom sample) may use the vacated canvas
  // while its predecessor awaits browser ACK. Edits, interaction, terminal
  // quality, linear and affine previews never enter this speculative path.
  private bitmapFront?: ResidentPresenter['bitmapPending']
  private readonly doubleBuffer = import.meta.env?.VITE_DESIGN_DOUBLE_BUFFER_PRESENT !== '0'
  get navigationAwaitingPixels() {
    const pending = this.bitmapPending
    return !!pending && !pending.sent && !pending.frame.terminalQuality && !pending.frame.interaction &&
      !!(pending.frame.panGesture || pending.frame.zoomSample)
  }
  private canPipeline(frame: ResidentFrame) {
    const pending = this.bitmapPending
    if (!this.doubleBuffer || this.bitmapFront || !pending?.sent || pending.onReleased) return false
    const prior = pending.frame
    if (prior === frame ||
        prior.linearBlend || frame.linearBlend ||
        prior.terminalQuality || frame.terminalQuality ||
        prior.affinePreview || frame.affinePreview ||
        prior.allowEmpty || frame.allowEmpty ||
        prior.width !== frame.width || prior.height !== frame.height || prior.dpr !== frame.dpr ||
        prior.presentationId !== frame.presentationId) return false
    const finite = (camera: CanvasCamera) =>
      [camera.x, camera.y, camera.zoom].every(Number.isFinite) && camera.zoom > 0
    if (!finite(prior.view) || !finite(frame.view)) return false
    const pan = !prior.interaction && !frame.interaction &&
      prior.panGesture === true && frame.panGesture === true &&
      prior.zoomSample !== true && frame.zoomSample !== true &&
      prior.view.zoom === frame.view.zoom
    // Continuous wheel/pinch samples are bounded by the same single pending
    // mailbox; they may change zoom between frames but never size or DPR.
    const zoomSample = !prior.interaction && !frame.interaction &&
      prior.zoomSample === true && frame.zoomSample === true &&
      prior.panGesture !== true && frame.panGesture !== true
    // Interactive drag frames at the same fixed viewport/camera may pipeline
    // into the vacated canvas without stalling on the prior browser bitmap ACK.
    const dragInteraction = prior.interaction === true && frame.interaction === true &&
      prior.view.x === frame.view.x && prior.view.y === frame.view.y && prior.view.zoom === frame.view.zoom
    return pan || zoomSample || dragInteraction
  }
  private clearBitmapPresentation() {
    const pending = this.bitmapPending
    if (this.bitmapFront) this.payload.retire(this.bitmapFront.payload)
    this.bitmapFront = undefined
    if(pending)this.payload.retire(pending.payload)
    if(this.bitmapVisible)this.payload.retire(this.bitmapVisible)
    this.bitmapPending=undefined;this.bitmapVisible=undefined
    pending?.onReleased?.()
  }
  acceptPresentation(token:number,accepted=true) {
    const pending=this.bitmapFront ?? this.bitmapPending
    if(!pending?.sent||pending.token!==token||this.disposed)return
    if(accepted){
      if(this.bitmapVisible)this.payload.retire(this.bitmapVisible)
      this.bitmapVisible=pending.payload
    }else this.payload.retire(pending.payload)
    if (this.bitmapFront) {
      this.bitmapFront = undefined
      // An early fence completion alone cannot publish the second image.
      this.bitmapPending?.publish?.()
      return accepted ? pending.frame : undefined
    }
    this.bitmapPending=undefined
    try { if(this.latest!==pending.frame)this.repaint() }
    finally { pending.onReleased?.() }
    if (accepted) return pending.frame
  }
  /** An exact pose can be queued behind the browser's previous image. Resume
   * the commit after that handoff submits the latest draw. The caller still
   * validates the actual snapshot, including on cancellation or timeout. */
  waitForQueuedFrame(frame: ResidentFrame, signal?: AbortSignal): Promise<void> | undefined {
    const pending = this.bitmapPending
    if (this.disposed || !pending || pending.onReleased || signal?.aborted) return
    // The UI can reflect the current pose with a new frame object while its
    // draw remains queued. Match that presentation and still verify the
    // actual texture after the handoff.
    const input = frame.input
    const samePresentation = (candidate: ResidentFrame | undefined) =>
      candidate === frame || candidate?.interaction && frame.interaction &&
      !!frame.presentationId && candidate.presentationId === frame.presentationId &&
      !!input?.owner && candidate.input?.owner === input.owner && candidate.input.sequence === input.sequence &&
      candidate.width === frame.width && candidate.height === frame.height && candidate.dpr === frame.dpr &&
      candidate.view.x === frame.view.x && candidate.view.y === frame.view.y && candidate.view.zoom === frame.view.zoom
    if (!samePresentation(this.latest) || samePresentation(this.drawn)) return
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', finish)
        pending.onReleased = undefined
        resolve()
      }
      const timer = setTimeout(finish, QUEUED_FRAME_WAIT_MS)
      pending.onReleased = finish
      signal?.addEventListener('abort', finish, { once: true })
    })
  }
  /** A confirmed release supersedes queued motion. Leave the submitted
   * image on its existing completion path and keep the browser's backing. */
  cancelQueuedPoseRepaint(frame: ResidentFrame, slot: number, owner: string | undefined, sequence: number) {
    const pending = this.bitmapPending?.frame, latest = this.latest
    const obsolete = (candidate: ResidentFrame | undefined) => candidate?.interaction &&
      candidate.input?.owner === owner && (candidate.input?.sequence ?? Infinity) < sequence &&
      candidate.width === frame.width && candidate.height === frame.height && candidate.dpr === frame.dpr &&
      candidate.view.x === frame.view.x && candidate.view.y === frame.view.y && candidate.view.zoom === frame.view.zoom &&
      candidate.items.some(item => item.active && item.tile.gpuTile === slot)
    if (obsolete(pending) && obsolete(latest)) this.latest = pending
  }
  hasDeferredPosePresentation(slot:number) {
    const pending = this.bitmapPending, frame = this.latest
    return !!pending && !!frame?.interaction && frame !== pending.frame &&
      (frame.input?.sequence ?? 0) > (pending.frame.input?.sequence ?? 0) &&
      frame.items.some(item => item.active && item.tile.gpuTile === slot)
  }
  private translatedProof?:{frame:ResidentFrame;source:PageBackgroundProof;offset:{x:number;y:number}}
  private translatedProofChecks=0
  // An admitted, exactly aligned SDR capture can also own the immutable
  // presented backing. Detach before the next write. Releasing the tile
  // transfers its single ledger token to the backing until it too retires.
  private backbuffer?: { texture: GPUTexture; width: number; height: number; payload: PayloadToken; borrowed?: true }
  private retireBacking(backing: NonNullable<ResidentPresenter['backbuffer']>) {
    if (backing.borrowed) return
    this.payload.retire(backing.payload)
    backing.texture.destroy()
  }
  /** Exact device fragments last stored in the backbuffer. Not a preview. */
  private presentLattice?: {
    zoom: number
    x: number
    y: number
    dpr: number
    width: number
    height: number
    w: number
    h: number
    fragments: PresentFragment[]
    clear: readonly number[]
  }
  private textureSerials?: WeakMap<GPUTexture, number>
  private targetViews = new WeakMap<GPUTexture, GPUTextureView[]>()
  private nextTextureSerial = 1
  private clearPipeline?: GPURenderPipeline
  private clearBind?: GPUBindGroup
  /** Successful ordinary-zoom presents that shaded only dirty device rectangles. */
  dirtyTilePresents = 0
  /** Why the latest frame kept the full clear. Zero means the incremental path ran or was not considered. */
  dirtyTileSkip = 0
  /** The picture a zoom-in is allowed to resample. Later frames sample this
   * texture, not the already enlarged result, so the hold is not stretched twice. */
  private zoomBasis?: ZoomBasis
  private drawnContent?: PixelContentProof
  private drawnUnderlay = false
  private payload: PresenterPayloadLedger
  private diagnosticCoverageAt = -Infinity
  private frames = 0
  private captures = 0
  private imports = 0
  private bytes = 0
  private disposed = false
  /** Pinned at first construction, never re-derived per frame: this presenter
   * only ever presents the SDR byte surface, so its transport is SDR8 and its
   * compositor shaders emit sRGB-encoded primaries. */
  private readonly presentation = displayPresentationPlan(bridgeDisplayCapability(), false)
  private readonly surfaceSpace = displaySurfaceColorSpace('srgb-encoded', this.presentation)
  /** 1 when the browser refused the requested canvas tag and the surface was
   * re-configured with sRGB. Diagnostic scalar only; never document content. */
  private surfaceFallback = 0
  private overlay?: CanvasOverlayRenderer
  private alphaTrace?: PresenterAlphaTrace
  private readonly traceAlpha = import.meta.env.VITE_DESIGN_PRESENT_ALPHA_TRACE === '1'
  get payloadStats() { return this.payload.snapshot() }
  diagnosticFields() {
    const payload = this.payloadStats
    return { ...deviceDiagnosticFields(this), deviceCounterMask: 15, devicePendingCaptures: payload.pendingCaptures,
      devicePendingCapturePayloadBytes: payload.captureReservedBytes, devicePendingReadbacks: payload.pendingReadbacks,
      deviceLogicalPayloadBytes: this.residentBytes, deviceRetiringPayloadBytes: payload.retiringBytes,
      displayPresentationMode: displayPresentationModeCode[this.presentation.mode],
      displayPresentationBits: this.presentation.bits,
      displaySurfaceSpace: displaySurfaceSpaceCode[this.surfaceSpace], displaySurfaceFallback: this.surfaceFallback }
  }
  /** Configure the display canvas with the frozen surface tag. `configure()`
   * returning does not prove the tag was honored, so a rejection — or a
   * retained tag other than the request — fails closed to sRGB with a
   * structured reason instead of presenting the wrong primaries. */
  private configureDisplaySurface() {
    const request = (colorSpace: HostDisplayColorSpace) => {
      this.context.configure({
        device: this.device,
        format: this.format,
        alphaMode: 'premultiplied',
        colorSpace,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
      })
      return typeof this.context.getConfiguration === 'function'
        ? this.context.getConfiguration()?.colorSpace
        : undefined
    }
    let retained: unknown, rejected = false
    try { retained = request(this.surfaceSpace) } catch { rejected = true }
    const outcome = displaySurfaceOutcome({ requested: this.surfaceSpace, retained, rejected })
    if (outcome.fallback) request(outcome.space)
    this.surfaceFallback = outcome.fallback ? 1 : 0
  }
  attachCanvas(canvas: OffscreenCanvas, atomic = false) {
    if (this.canvas === canvas && this.atomic === atomic) return
    this.clearBitmapPresentation();this.atomic=atomic
    this.context.unconfigure()
    this.canvas = canvas
    this.context = canvas.getContext('webgpu')!
    if (!this.context) throw Error('WebGPU display canvas unavailable')
    this.configureDisplaySurface()
    // Reattachment may happen while latest is still incomplete. The accepted
    // backing survives independently of its tile handles, so restore it without
    // acknowledging the pending camera or trying to resurrect retired tiles.
    if (this.backbuffer && this.drawn && !this.disposed) {
      this.payload.assertOpen()
      const { width, height, texture } = this.backbuffer, frame = this.drawn
      this.canvas.width = width
      this.canvas.height = height
      const encoder = this.device.createCommandEncoder(), output = this.context.getCurrentTexture()
      encoder.copyTextureToTexture({ texture }, { texture: output }, [width, height])
      this.drawOverlay(encoder, output, frame)
      this.device.queue.submit([encoder.finish()])
    }
    this.repaint()
    recordDeviceLifecycle(this, deviceLifecyclePhase.attached, this.diagnosticFields())
  }
  constructor(
    private device: GPUDevice,
    private canvas: OffscreenCanvas,
    readonly format: GPUTextureFormat,
    private report: (stats: Record<string, unknown>) => void,
    private atomic = false,
    private observeQueueCompletion?: (completion: Promise<void>) => void,
    displayBudgetBytes = DISPLAY_TEXTURE_BUDGET,
  ) {
    if (import.meta.env?.VITE_DESIGN_PRESENTER_TEXTURE_POOL !== '0' && (format === 'rgba8unorm' || format === 'bgra8unorm'))
      this.pool = new PresenterTexturePool(displayBudgetBytes)
    this.payload = new PresenterPayloadLedger(() => device.queue.onSubmittedWorkDone(), displayBudgetBytes,
      () => this.overlay?.residentBytes || 0, undefined, this.pool)
    const diagnosticIdentity = registerDeviceDiagnosticOwner(this, device, 2)
    const payload = this.payload
    // A healthy parked driver is disposed but deliberately retains this
    // presenter. Its driver loss callback can return early in that state, so
    // pending presenter outputs must observe loss independently.
    void device.lost.then(info => {
      if (this.device !== device || this.payload !== payload) return
      payload.close('lost')
      recordDeviceCallback(this, diagnosticIdentity, this.disposed ? deviceLifecyclePhase.callbackDiscarded : deviceLifecyclePhase.lost,
        { ...this.diagnosticFields(), deviceLostReason: deviceLostReason(info.reason), deviceCallbackDisposition: this.disposed ? 3 : 1 })
    })
    this.context = canvas.getContext('webgpu')!
    if (!this.context) throw Error('WebGPU display canvas unavailable')
    this.configureDisplaySurface()
    const makeLayout = (array=false) => device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 48 },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension:array?'2d-array':'2d' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    })
    this.layout=makeLayout();this.sampleLayout=makeLayout(true)
    const module = device.createShaderModule({ code: source }),
      layout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      sampleModule = device.createShaderModule({code:sampleSource}),
      sampleLayout = device.createPipelineLayout({bindGroupLayouts:[this.sampleLayout]})
    const pipeline = (format: GPUTextureFormat, mode = 0, blend?: GPUBlendState,array=false) =>
      device.createRenderPipeline({
        layout:array?sampleLayout:layout,
        vertex: { module:array?sampleModule:module, entryPoint: 'vertex' },
        fragment: {
          module:array?sampleModule:module,
          entryPoint: 'fragment',
          constants: { COLOR_MODE: mode },
          targets: [{ format, blend }],
        },
        primitive: { topology: 'triangle-list' },
      })
    const blend: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
    }
    this.pipeline = pipeline(format)
    this.blendPipeline = pipeline(format, 0, blend)
    this.linearPipeline = pipeline('rgba16float', 1)
    this.linearBlendPipeline = pipeline('rgba16float', 1, blend)
    this.linearSourcePipeline = pipeline('rgba16float', 0)
    this.linearSourceBlendPipeline = pipeline('rgba16float', 0, blend)
    this.resolvePipeline = pipeline(format, 2)
    this.samplePipeline=pipeline('rgba16float',0,undefined,true)
    this.sampleBlendPipeline=pipeline('rgba16float',0,blend,true)
    this.sampleResolvePipeline=pipeline(format,2,undefined,true)
    // Enlarged cached pixels are a temporary hold, not a certified frame.
    // Linear magnification keeps that hold soft. It does not invent detail;
    // a 1:1 sample still reads the texel under its center.
    this.sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' })
    this.uniforms = device.createBuffer({
      size: 4096 * 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    recordDeviceLifecycle(this, deviceLifecyclePhase.attached, this.diagnosticFields())
  }
  capture(width: number, height: number, background?:PageBackgroundProof, content:PixelContentProof|undefined=background,linear=false,samples:1|4=1, fullOverwrite=false) {
    if (this.disposed) throw Error('Display device retired')
    if(samples!==1&&samples!==4||samples===4&&!linear)throw Error('Invalid retained sample encoding')
    const bytes = width * height * (linear?8:4)*samples
    const format = linear ? 'rgba16float' : this.format
    const usage =
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_DST |
      GPUTextureUsage.COPY_SRC
    const layout = samples===4?this.sampleLayout:this.layout
    const key: PresenterTextureKey = { width, height, format, linear, samples, usage, layout }
    const reusable = !!this.pool && fullOverwrite &&
      (!linear || import.meta.env?.VITE_DESIGN_PRESENTER_TEXTURE_POOL === '1')
    const cached = reusable ? this.pool?.take(key) : undefined
    let texture: GPUTexture | undefined = cached?.texture
    let payload: PayloadToken | undefined
    try {
      payload = this.payload.reserve(bytes)
      let view: GPUTextureView, bind: GPUBindGroup
      if (cached && texture) {
        view = cached.view
        bind = cached.bind
      } else {
        texture ??= this.device.createTexture({
        size: [width, height,samples],
        format,
        usage,
        })
        view = texture.createView({dimension:samples===4?'2d-array':'2d'})
        bind = this.device.createBindGroup({
          layout,
          entries: [
            { binding: 0, resource: { buffer: this.uniforms, size: 48 } },
            { binding: 1, resource: view },
            { binding: 2, resource: this.sampler },
          ],
        })
      }
      const id = ++nextTexture
      this.payload.commit(payload)
      this.textures.set(id, { texture, view, poolKey: reusable ? key : undefined, bytes, bind, payload, background, content,linear,samples, reusable })
      this.bytes += bytes
      this.captures++
      return { id, texture }
    } catch (error) {
      // Registration has not completed, so release(ids) cannot find this yet.
      try { texture?.destroy() } finally { if (payload) this.payload.cancel(payload) }
      throw error
    }
  }

  import(bitmap: ImageBitmap) {
    let capture: ReturnType<ResidentPresenter['capture']> | undefined
    try {
      capture = this.capture(bitmap.width, bitmap.height)
      this.device.queue.copyExternalImageToTexture(
        { source: bitmap },
        { texture: capture.texture, premultipliedAlpha: true },
        [bitmap.width, bitmap.height],
      )
      this.imports++
      return capture.id
    } catch (error) {
      if (capture) this.release([capture.id])
      throw error
    } finally {
      // Ownership arrives here even when resident admission rejects the copy.
      bitmap.close()
    }
  }

  /** Reserve both the destination and the temporary bitmap before the producer
   * creates an output. The transfer remains charged through destination-queue
   * completion; closing ImageBitmap is not a GPU completion certificate. */
  reserveBitmapImport(width:number,height:number,background?:PageBackgroundProof,content:PixelContentProof|undefined=background){
    const transfer=this.payload.reserve(width*height*4)
    let capture:ReturnType<ResidentPresenter['capture']>
    try{capture=this.capture(width,height,background,content)}catch(error){this.payload.cancel(transfer);throw error}
    let consumed=false
    return {
      id:capture.id,texture:capture.texture,
      cancel:()=>{if(!consumed){consumed=true;this.payload.cancel(transfer)}this.release([capture.id])},
      copy:(bitmap:ImageBitmap)=>{
        let queued=false
        try{
          if(consumed)throw Error('Display transfer already consumed')
          this.payload.assertOpen()
          if(bitmap.width!==width||bitmap.height!==height)throw Error('Display transfer dimensions changed')
          this.device.queue.copyExternalImageToTexture({source:bitmap},{texture:capture.texture,premultipliedAlpha:true},[width,height])
          queued=true;this.imports++;return capture.id
        }finally{
          try{bitmap.close()}finally{
            if(!consumed){consumed=true;if(queued)this.payload.retire(transfer);else{this.payload.cancel(transfer);this.release([capture.id])}}
          }
        }
      },
    }
  }

  contentToken(slot:number):object|undefined {
    const entry = this.disposed ? undefined : this.textures.get(slot)
    return entry && (this.clippedReplays.get(entry.texture)?.token ?? (entry.reusable ? entry.payload : entry.texture))
  }
  private retireTile(entry: { texture: GPUTexture; view: GPUTextureView; poolKey?: PresenterTextureKey; bytes: number; bind: GPUBindGroup; payload: PayloadToken; reusable?: boolean }) {
    const { texture } = entry
    this.affineBinds.delete(texture)
    // A displayed capture still owns its texture. Transfer its allocation to
    // the backbuffer before considering pooling or physical destruction.
    if (this.backbuffer?.borrowed && this.backbuffer.texture === texture) {
      this.backbuffer.borrowed = undefined
      return
    }
    const completed = entry.reusable && entry.poolKey && !this.disposed && !this.payload.snapshot().closed
      ? this.pool?.retire({ key: entry.poolKey, texture, view: entry.view, bind: entry.bind, bytes: entry.bytes }) : undefined
    if (completed) {
      this.textureSerials?.delete(texture)
      this.clippedReplays.delete(texture)
      this.composedViewports.delete(texture)
    }
    this.payload.retire(entry.payload, completed)
    if (!completed) texture.destroy()
  }
  release(ids: number[]) {
    for (const id of ids) {
      const entry = this.textures.get(id)
      if (entry) {
        this.textures.delete(id)
        this.bytes -= entry.bytes
        this.retireTile(entry)
      }
    }
  }
  replace(slot: number, next: number) {
    const old = this.textures.get(slot),
      replacement = this.textures.get(next)
    if (
      !old ||
      !replacement ||
      old.texture.width !== replacement.texture.width ||
      old.texture.height !== replacement.texture.height
    )
      throw Error('Resident interaction texture ownership changed')
    if (slot === next) return
    this.retireTile(old)
    this.bytes -= old.bytes
    this.textures.delete(next)
    this.textures.set(slot, replacement)
  }
  snapshotExactClippedViewport(owner: object, contract: string, view: CanvasCamera, output: Rect, allowSubset = false) {
    const frame = this.drawn
    const backing = this.backbuffer
    if (!frame || !backing || frame.interaction || frame.linearBlend || frame.allowEmpty || this.drawnPreview || !this.drawnIds.length ||
        frame.view.zoom * frame.dpr !== view.zoom ||
        !this.drawnIds.every(id => {
          const tile = this.textures.get(id), raster = tile?.raster
          return !!raster && !tile?.linear && tile?.content?.owner === owner && tile.content.contract === contract &&
            raster.view.zoom === view.zoom && Number.isSafeInteger(raster.view.x - view.x) &&
            Number.isSafeInteger(raster.view.y - view.y)
        })) return
    const width = Math.ceil(frame.width * frame.dpr), height = Math.ceil(frame.height * frame.dpr)
    const crop = { ...output, x: output.x - (view.x - frame.view.x * frame.dpr),
      y: output.y - (view.y - frame.view.y * frame.dpr) }
    if (crop.x === 0 && crop.y === 0 && output.w === width && output.h === height)
      return this.snapshot()?.gpuTile
    if (!allowSubset || backing.width !== width || backing.height !== height || !this.fitsClippedTexture(backing.texture, crop)) return
    return this.clippedCopy(crop.w, crop.h, (dst, commands) =>
      commands.copyTextureToTexture({ texture: backing.texture, origin: [crop.x, crop.y] }, { texture: dst }, [crop.w, crop.h]))
  }
  private clippedTexture(slot: number) {
    const entry = this.textures.get(slot)
    return !this.disposed && entry && !entry.linear && entry.samples === 1 ? entry.texture : undefined
  }
  private clippedCopy(width: number, height: number, encode: (dst: GPUTexture, commands: GPUCommandEncoder) => void) {
    let target: ReturnType<ResidentPresenter['capture']> | undefined
    try {
      target = this.capture(width, height)
      const commands = this.device.createCommandEncoder()
      encode(target.texture, commands)
      this.device.queue.submit([commands.finish()])
      return target.id
    } catch (error) {
      if (target) this.release([target.id])
      if (!isDisplayBudgetError(error)) throw error
    }
  }
  saveClippedBackground(slot: number, hole: Rect, sample: { x: number; y: number }) {
    const source = this.clippedTexture(slot)
    if (!source || !this.fitsClippedTexture(source, hole) ||
        !this.fitsClippedTexture(source, { ...sample, w: 1, h: 1 })) return
    const single = this.clippedCopy(1, 1, (dst, commands) =>
      commands.copyTextureToTexture({ texture: source, origin: [sample.x, sample.y] }, { texture: dst }, [1, 1]))
    if (single === undefined) return
    try {
      const { width, height } = source
      const bounds = { left: 0, top: 0, right: width, bottom: height }
      const stationary = subtract([bounds], { left: hole.x, top: hole.y, right: hole.x + hole.w, bottom: hole.y + hole.h })
      return this.clippedCopy(width, height, (dst, commands) => {
        this.transformData.begin()
        this.transformData.set(0, [hole.x, hole.y, hole.w, hole.h, .5, .5, 0, 0, width, height, 0, 0])
        this.transformData.upload((offset, data) => this.device.queue.writeBuffer(this.uniforms, offset, data))
        const pass = commands.beginRenderPass({
          colorAttachments: [{ view: dst.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
        })
        pass.setPipeline(this.pipeline)
        pass.setBindGroup(0, this.textures.get(single)!.bind, [0])
        pass.setScissorRect(hole.x, hole.y, hole.w, hole.h)
        pass.draw(6)
        pass.end()
        for (const { left, top, right, bottom } of stationary)
          commands.copyTextureToTexture({ texture: source, origin: [left, top] }, { texture: dst, origin: [left, top] },
            [right - left, bottom - top])
      })
    } finally { this.release([single]) }
  }
  private fitsClippedTexture(texture: GPUTexture, { x, y, w, h }: Rect) {
    return [x, y, w, h].every(Number.isSafeInteger) && x >= 0 && y >= 0 && w > 0 && h > 0 &&
      x + w <= texture.width && y + h <= texture.height
  }
  saveClippedRegion(slot: number, region: Rect) {
    const source = this.clippedTexture(slot)
    if (!source || !this.fitsClippedTexture(source, region)) return
    return this.clippedCopy(region.w, region.h, (dst, commands) =>
      commands.copyTextureToTexture({ texture: source, origin: [region.x, region.y] }, { texture: dst }, [region.w, region.h]))
  }
  copyClippedPose(background: number, board: number, from: Rect, to: { x: number; y: number }, slot?: number) {
    const base = this.clippedTexture(background), tile = this.clippedTexture(board)
    if (!base || !tile || this.clippedReplays.has(base) || !this.fitsClippedTexture(tile, from) ||
        !this.fitsClippedTexture(base, { ...from, ...to })) return
    const bounds = { left: to.x, top: to.y, right: to.x + from.w, bottom: to.y + from.h }
    const target = slot === undefined ? undefined : this.clippedTexture(slot)
    const baseToken = this.contentToken(background)
    if (!baseToken) return
    const previous = target && this.clippedReplays.get(target)
    const compose = (dst: GPUTexture, commands: GPUCommandEncoder, oldBoard?: typeof bounds) => {
      const restore = subtract([oldBoard ?? { left: 0, top: 0, right: base.width, bottom: base.height }], bounds)
      for (const area of restore) {
        const origin = [area.left, area.top], size = [area.right - area.left, area.bottom - area.top]
        commands.copyTextureToTexture({ texture: base, origin }, { texture: dst, origin }, size)
      }
      commands.copyTextureToTexture({ texture: tile, origin: [from.x, from.y] },
        { texture: dst, origin: [to.x, to.y] }, [from.w, from.h])
    }
    if (target && target !== base && target !== tile && previous?.background === baseToken) {
      // Earlier presenters already encoded their reads on this queue. The
      // next pose only restores the old board pixels that become exposed.
      this.payload.assertOpen()
      const commands = this.device.createCommandEncoder()
      compose(target, commands, previous.board)
      this.device.queue.submit([commands.finish()])
      this.clippedReplays.set(target, { background: baseToken, board: bounds, token: {} })
      return slot
    }
    const next = this.clippedCopy(base.width, base.height, compose)
    const texture = next === undefined ? undefined : this.clippedTexture(next)
    if (texture) this.clippedReplays.set(texture, { background: baseToken, board: bounds, token: {} })
    return next
  }
  tagExactTile(id:number, owner:object, contract:string, gutter:number) {
    const entry = this.textures.get(id)
    const raster = entry?.content?.raster
    if (!entry || !raster || this.disposed || entry.linear || entry.content?.owner !== owner || entry.content.contract !== contract ||
        !Object.values(raster.rect).every(Number.isSafeInteger) || entry.texture.width !== raster.rect.w ||
        entry.texture.height !== raster.rect.h || (gutter !== 0 && gutter !== 1)) return
    entry.raster = {...raster, gutter}
  }

  /** A matching authored history entry proves its original texels again.
   * Intermediate damage receipts do not mutate those resident textures. */
  restoreExactRasterOwner(retained: object, current: object) {
    if (this.disposed || retained === current) return 0
    let count = 0
    for (const entry of this.textures.values()) {
      if (!entry.raster || entry.linear || entry.content?.owner !== retained) continue
      entry.content = {...entry.content, owner:current}
      if (entry.background?.owner === retained) entry.background = {...entry.background, owner:current}
      entry.repair = undefined
      count++
    }
    return count
  }

  forwardPaintDamage(before: object, after: object, damage: PaintDamage) {
    if (this.disposed || before === after || damage.full) return
    const rectangles = paintDamageRects(damage)
    if (rectangles.some(rect => rect.some(value => !Number.isFinite(value)) || rect[2] < 0 || rect[3] < 0)) return
    const union = (a: PaintRect | undefined, b: PaintRect): PaintRect => {
      if (!a) return b
      const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1])
      return [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y]
    }
    const damageBounds = rectangles.reduce<PaintRect | undefined>(union,undefined)
    const native = damage.nativeDisplay
    const validNative = native && native.rects.length <= 64 && native.rects.every(rect =>
      rect.every(Number.isFinite) && rect[2] >= 0 && rect[3] >= 0) ? native : undefined
    for (const entry of this.textures.values()) {
      const raster = entry.raster, content = entry.content
      if (!raster || !content || entry.linear) continue
      const earlier = entry.repair?.owner === before ? entry.repair : undefined
      if (content.owner !== before && !earlier) continue
      const { view, rect } = raster
      if (!(view.zoom > 0) || ![view.x, view.y, view.zoom].every(Number.isFinite)) continue
      const bounds:PaintRect = [(rect.x-view.x-2)/view.zoom,(rect.y-view.y-2)/view.zoom,
        (rect.w+4)/view.zoom,(rect.h+4)/view.zoom]
      const sameNative = validNative && view.x === validNative.x && view.y === validNative.y && view.zoom === validNative.zoom
      const touched = sameNative ? validNative.rects.filter(r=>paintDamageIntersects({full:false,rects:[r]},bounds)) : undefined
      const current = touched ? touched.reduce<PaintRect | undefined>(union,undefined) :
        paintDamageIntersects(damage,bounds) ? damageBounds : undefined
      const invalid = current ? union(earlier?.bounds,current) : earlier?.bounds
      if (invalid) {
        const accumulated = touched ? [...(earlier?.rects ?? (earlier ? [earlier.bounds] : [])),...touched] : undefined
        entry.repair = { owner:after,bounds:invalid,rects:accumulated && accumulated.length<=8 ? accumulated : undefined }
      }
      else {
        entry.repair = undefined
        entry.content = { ...content, owner: after }
      }
    }
  }

  /** Copy only the unchanged core texels from already-owned native tiles.
   * The unpublished destination is charged to the existing display ledger.
   * Cancellation releases it; only an exact new-owner patch can publish it. */
  beginViewportRepair(before:object, after:object, contract:string, view:CanvasCamera, width:number, height:number,
    damage:Rect, origin={x:0,y:0}, copyRegions?:readonly Rect[], exactTile=false, includePendingViewportDamage=false) {
    if (this.disposed || !contract || before === after || ![width,height,damage.x,damage.y,damage.w,damage.h,origin.x,origin.y].every(Number.isSafeInteger) ||
        width<=0 || height<=0 || width*height>16_777_216 || damage.w<=0 || damage.h<=0 || damage.x<0 || damage.y<0 ||
        damage.x+damage.w>width || damage.y+damage.h>height) return
    const windowCamera = { ...view, x: view.x - origin.x, y: view.y - origin.y }
    if (includePendingViewportDamage && !copyRegions && !exactTile) {
      const expand = (current: Rect, outstanding: Rect): Rect | undefined => {
        const x = Math.min(current.x, outstanding.x), y = Math.min(current.y, outstanding.y)
        const w = Math.max(current.x + current.w, outstanding.x + outstanding.w) - x
        const h = Math.max(current.y + current.h, outstanding.y + outstanding.h) - y
        if (w * h <= width * height * .75) return { x, y, w, h }
      }
      let whole: Rect | undefined
      let cohort: Rect | undefined = damage
      for (const entry of this.textures.values()) {
        const raster = entry.raster, content = entry.content
        if (!raster || entry.linear || content?.contract !== contract ||
            raster.view.x !== view.x || raster.view.y !== view.y || raster.view.zoom !== view.zoom) continue
        const {rect, gutter} = raster
        if (rect.x + gutter >= origin.x + width || rect.x + rect.w - gutter <= origin.x ||
            rect.y + gutter >= origin.y + height || rect.y + rect.h - gutter <= origin.y) continue
        const spansViewport = gutter === 0 && rect.x === origin.x && rect.y === origin.y && rect.w === width && rect.h === height
        if (spansViewport && (content.owner === before || content.owner === after)) {
          whole = damage
          break
        }
        if (entry.repair?.owner !== after) continue
        const outstanding = viewportDamage({ full: false, bounds: entry.repair.bounds }, windowCamera, width, height)
        if (!outstanding) continue
        if (spansViewport) {
          const widened = expand(damage, outstanding)
          if (widened && (!whole || widened.w * widened.h < whole.w * whole.h)) whole = widened
        } else if (cohort) {
          cohort = expand(cohort, outstanding)
        }
      }
      // Prefer a single native viewport. A completed tiled frame may also
      // supply same-lattice cores once its pending damage is covered. The
      // ordinary copy planner still tests every source and remaining hole.
      damage = whole ?? cohort ?? damage
    }
    const regions = copyRegions ?? [damage]
    const contains = (outer:Rect, inner:Rect) => inner.x >= outer.x && inner.y >= outer.y &&
      inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h
    if (!regions.length || regions.length > 2 || regions.some(r =>
      ![r.x,r.y,r.w,r.h].every(Number.isSafeInteger) || r.w <= 0 || r.h <= 0 || !contains(damage,r))) return
    let holes = [{left:0,top:0,right:width,bottom:height}]
    for (const {x,y,w,h} of regions) holes = subtract(holes, {left:x,top:y,right:x+w,bottom:y+h})
    const copies: { texture:GPUTexture; x:number; y:number; dstX:number; dstY:number; w:number; h:number }[] = []
    for (const entry of this.textures.values()) {
      const r=entry.raster
      if (!r || entry.linear || entry.content?.contract!==contract ||
          r.view.zoom!==view.zoom || r.view.x!==view.x || r.view.y!==view.y) continue
      if (entry.content.owner!==before && entry.content.owner!==after) {
        // Canceled captures may have advanced several authored revisions.
        // Every unresolved native rectangle needs a verified replacement.
        const pending = entry.repair
        if (pending?.owner !== after) continue
        const missing = exactTile && pending.rects ? pending.rects : [pending.bounds]
        if (!missing.every(bounds => {
          const part = viewportDamage({full:false,bounds},windowCamera,width,height)
          return !!part && regions.some(r => contains(r,part))
        })) continue
      }
      const left = r.rect.x - origin.x, top = r.rect.y - origin.y
      if (exactTile && (left !== 0 || top !== 0 || r.rect.w !== width || r.rect.h !== height)) continue
      // The ordinary viewport path consumes tile cores. A repair of that same
      // canonical tile may also reuse its unchanged original gutter texels.
      const gutter = exactTile ? 0 : r.gutter
      const core={left:left+gutter,top:top+gutter,right:left+r.rect.w-gutter,bottom:top+r.rect.h-gutter}
      for(const hole of holes){
        const x=Math.max(core.left,hole.left),y=Math.max(core.top,hole.top)
        const w=Math.min(core.right,hole.right)-x,h=Math.min(core.bottom,hole.bottom)-y
        if(w>0 && h>0) copies.push({texture:entry.texture,x:x-left,y:y-top,dstX:x,dstY:y,w,h})
      }
      holes=subtract(holes,core)
      if(copies.length>128||holes.length>128)return
      if(!holes.length)break
    }
    const background=holes.length && !exactTile ? [...this.textures.values()].find(e=>!e.linear && e.background?.pixel &&
      holes.every(h=>emptyBackgroundTile(e.background!,before,contract,view,{x:h.left+origin.x,y:h.top+origin.y,w:h.right-h.left,h:h.bottom-h.top}))) : undefined
    if (holes.length && !background) return

    const target=this.capture(width,height)
    let live=true
    const cancel=()=>{if(live){live=false;this.release([target.id])}}
    try{
      const encoder=this.device.createCommandEncoder()
      if (background) {
        const [u,v]=background.background!.pixel!
        this.transformData.begin()
        this.transformData.set(0,[0,0,width,height,u,v,0,0,width,height,0,0])
        this.transformData.upload((offset, data) => this.device.queue.writeBuffer(this.uniforms, offset, data))
        const pass=encoder.beginRenderPass({colorAttachments:[{view:target.texture.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]})
        pass.setPipeline(this.pipeline);pass.setBindGroup(0,background.bind,[0]);pass.draw(6);pass.end()
      }
      for(const c of copies)encoder.copyTextureToTexture({texture:c.texture,origin:[c.x,c.y]},
        {texture:target.texture,origin:[c.dstX,c.dstY]},[c.w,c.h])
      this.device.queue.submit([encoder.finish()])
    }catch(error){cancel();throw error}
    return { region: damage, cancel, finish:(id:number, pose?:{texture:object;rect:Rect})=>{
      const patch=this.textures.get(id),dst=this.textures.get(target.id),r=patch?.raster
      if(!live||this.disposed||dst?.texture!==target.texture||!patch||patch.linear)return
      const source=pose?.rect??r?.rect
      if(!source||source.w!==patch.texture.width||source.h!==patch.texture.height)return
      if(pose ? patch.texture!==pose.texture : (!r||patch.content?.owner!==after||patch.content.contract!==contract||
          r.view.x!==view.x||r.view.y!==view.y||r.view.zoom!==view.zoom))return
      const patchOffsets = regions.map(r => ({
        x:r.x+origin.x-source.x, y:r.y+origin.y-source.y, region:r,
      }))
      if (patchOffsets.some(({x,y,region:r}) => !Number.isSafeInteger(x) || !Number.isSafeInteger(y) ||
          x<0 || y<0 || x+r.w>source.w || y+r.h>source.h)) return
      const encoder=this.device.createCommandEncoder()
      for (const {x,y,region:r} of patchOffsets) encoder.copyTextureToTexture({texture:patch.texture,origin:[x,y]},
        {texture:target.texture,origin:[r.x,r.y]},[r.w,r.h])
      this.device.queue.submit([encoder.finish()])
      dst.content={owner:after,contract}
      dst.raster={view:{...view},rect:{...origin,w:width,h:height},gutter:0}
      live=false
      return target.id
    }}
  }

  /** The worker has verified the authored commit. Compose its complete
   * viewport using the normal rows, without submitting a browser image. */
  captureInteractionViewport(frame: ResidentFrame) {
    if (this.disposed || !this.atomic || !frame.interaction || frame.linearBlend) return
    return this.drawAvailable(frame, true)
  }
  snapshot(background?:PageBackgroundProof) {
    if (!this.backbuffer || !this.drawn || this.disposed) return
    const { width, height, texture } = this.backbuffer
    const captured = this.capture(width, height, background)
    try {
      const encoder = this.device.createCommandEncoder()
      encoder.copyTextureToTexture({ texture }, { texture: captured.texture }, [width, height])
      this.device.queue.submit([encoder.finish()])
      return { gpuTile: captured.id, frame: this.drawn }
    } catch (error) { this.release([captured.id]); throw error }
  }
  backgroundTile(owner:object,contract:string,view:CanvasCamera,output:{x:number;y:number;w:number;h:number}){
    if(this.disposed)return
    for(const entry of this.textures.values()){
      const proof=entry.background
      if(!proof||!emptyBackgroundTile(proof,owner,contract,view,output))continue
      // A one-texel texture is constant under both compositor samplers. Copy
      // the actual encoded pixel; never reproduce color conversion in JS.
      const target=this.capture(1,1,{...proof,pixel:[.5,.5]})
      this.textures.get(target.id)!.constantBackground=true
      try{
        const encoder=this.device.createCommandEncoder()
        encoder.copyTextureToTexture({texture:entry.texture,origin:[Math.floor(proof.pixel![0]*entry.texture.width),Math.floor(proof.pixel![1]*entry.texture.height)]},
          {texture:target.texture},[1,1])
        this.device.queue.submit([encoder.finish()])
        return target.id
      }catch(error){this.release([target.id]);throw error}
    }
  }
  snapshotPageTranslation(sourceOwner:object,targetOwner:object,offset:{x:number;y:number},width:number,height:number,scale:number,contract:string){
    const proof=this.translatedProof,frame=this.drawn
    const decline=(reason:number)=>{if(gpuDiagnosticsDetail())this.report({pageCommitStage:2,pageCommitReason:reason,pageCommitChecks:this.translatedProofChecks});return undefined}
    if(!proof||!frame)return decline(1)
    if(proof.frame!==frame)return decline(2)
    if(proof.source.owner!==sourceOwner)return decline(3)
    if(!contract||proof.source.contract!==contract)return decline(4)
    if(proof.offset.x!==offset.x||proof.offset.y!==offset.y)return decline(5)
    if(frame.view.zoom*frame.dpr!==scale||Math.ceil(frame.width*frame.dpr)!==width||Math.ceil(frame.height*frame.dpr)!==height)return decline(6)
    const dx=frame.view.x*frame.dpr-proof.source.view.x+offset.x*scale
    const dy=frame.view.y*frame.dpr-proof.source.view.y+offset.y*scale
    if(![dx,dy].every(Number.isSafeInteger))return decline(7)
    const source={owner:targetOwner,contract,view:{x:frame.view.x*frame.dpr,y:frame.view.y*frame.dpr,zoom:scale},
      bounds:proof.source.bounds.map(b=>[b[0]+dx,b[1]+dy,b[2]+dx,b[3]+dy])}
    const result=this.snapshot(pageBackgroundProof(source,{x:0,y:0,w:width,h:height},width,height))
    if(result&&gpuDiagnosticsDetail())this.report({pageCommitStage:2,pageCommitReason:10,pageCommitChecks:this.translatedProofChecks})
    return result
  }

  private contentFrame() {
    const frame=this.drawn
    if(!frame)throw Error('No displayed document content')
    return {presentationId:frame.presentationId,view:frame.view,width:frame.width,height:frame.height,dpr:frame.dpr,
      interaction:!!frame.interaction,preview:this.drawnPreview,zoomUnderlay:this.drawnUnderlay,ids:this.drawnIds.slice()}
  }
  async readContentPixel(u:number,v:number,expected?:import('../resident-presentation').ResidentAcknowledgement) {
    if(!this.backbuffer||![u,v].every(Number.isFinite)||u<0||v<0||u>=1||v>=1)throw Error('Invalid content sample')
    const owner = this.backbuffer
    const payload = await this.payload.reserveAsync(256, 'readback')
    let buffer: GPUBuffer | undefined, submitted = false, completed = false
    try {
      this.payload.assertOpen()
      if (this.backbuffer !== owner) throw Error('画面已变化，请重新取色')
      const {texture,width,height}=owner,frame=this.contentFrame()
      if(expected&&(expected.presentationId!==frame.presentationId||expected.view.x!==frame.view.x||expected.view.y!==frame.view.y||expected.view.zoom!==frame.view.zoom||expected.width!==frame.width||expected.height!==frame.height||expected.dpr!==frame.dpr))
        throw Error('画面已变化，请重新取色')
      buffer=this.device.createBuffer({size:256,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ})
      const encoder=this.device.createCommandEncoder()
      encoder.copyTextureToBuffer({texture,origin:[Math.floor(u*width),Math.floor(v*height),0]},{buffer,bytesPerRow:256},[1,1])
      this.device.queue.submit([encoder.finish()]);submitted=true;await buffer.mapAsync(GPUMapMode.READ)
      this.payload.assertOpen()
      const bytes=new Uint8Array(buffer.getMappedRange().slice(0,4));buffer.unmap();completed=true
      if(this.format.startsWith('bgra'))[bytes[0],bytes[2]]=[bytes[2],bytes[0]]
      const alpha=bytes[3]/255
      return {contentPixel:[...bytes.slice(0,3)].map(c=>alpha?Math.min(255,Math.round(c/alpha)):0).concat(bytes[3]),contentFrame:frame}
    } finally {
      try { buffer?.destroy() } finally {
        if (submitted && (!completed || this.payloadStats.closed)) this.payload.retire(payload)
        else this.payload.cancel(payload)
      }
    }
  }
  private navigationTransfer?: { token: number; payload: PayloadToken }

  releaseNavigationTransfer(token: number) {
    if (this.navigationTransfer?.token !== token) return
    this.payload.retire(this.navigationTransfer.payload)
    this.navigationTransfer = undefined
  }

  async captureContentBitmap() {
    const owner = this.backbuffer
    if (!owner) throw Error('No displayed document content')
    const payload = await this.payload.reserveAsync(owner.width * owner.height * 4, 'capture')
    return this.copyOwnedBitmap(owner, payload, () => {
      if (this.backbuffer !== owner) throw Error('Content snapshot owner changed')
      return {contentFrame: this.contentFrame()}
    })
  }

  async captureNavigationTile(id: number, token: number) {
    const entry = this.textures.get(id)
    if (!this.navigationBacking || this.navigationTransfer || !entry?.content || entry.linear ||
        entry.texture.width > 514 || entry.texture.height > 514) throw Error('Navigation tile unavailable')
    const {width, height} = entry.texture
    // A copy is optional. Never queue it ahead of the required display frame.
    const payload = this.payload.reserve(width * height * 4, 'capture')
    this.navigationTransfer = {token, payload}
    try {
      return await this.copyOwnedBitmap({texture: entry.texture, width, height}, payload, () => {
        if (this.textures.get(id) !== entry) throw Error('Navigation tile owner changed')
        return {navigationToken: token}
      }, true)
    } catch (error) {
      if (this.navigationTransfer?.payload === payload) this.navigationTransfer = undefined
      throw error
    }
  }

  private async copyOwnedBitmap<T extends object>(owner: {texture: GPUTexture; width: number; height: number},
    payload: PayloadToken, identity: () => T, transfer = false) {
    let context: GPUCanvasContext | undefined, bitmap: ImageBitmap | undefined
    let submitted = false, completed = false, cleanupFailed = false
    try {
      this.payload.assertOpen()
      const receipt = identity()
      const {texture,width,height}=owner
      const canvas=new OffscreenCanvas(width,height)
      context=canvas.getContext('webgpu')!
      if (!context) throw Error('WebGPU content snapshot unavailable')
      context.configure({device:this.device,format:this.format,alphaMode:'premultiplied',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT})
      const encoder=this.device.createCommandEncoder()
      encoder.copyTextureToTexture({texture},{texture:context.getCurrentTexture()},[width,height])
      this.device.queue.submit([encoder.finish()]);submitted=true;await this.device.queue.onSubmittedWorkDone()
      this.payload.assertOpen()
      bitmap=canvas.transferToImageBitmap();completed=true
      return {bitmap,...receipt}
    } finally {
      try { context?.unconfigure() }
      catch (error) { cleanupFailed=true;bitmap?.close();throw error }
      finally {
        if (cleanupFailed || (submitted && (!completed || this.payloadStats.closed))) this.payload.retire(payload)
        // Transferred captures stay reserved until the consuming browser task releases them.
        else if (!transfer || !completed) this.payload.cancel(payload)
      }
    }
  }
  draw(frame: ResidentFrame) {
    this.latest = frame
    if (this.disposed) return
    this.payload.assertOpen()
    if (this.atomic && this.bitmapPending && !this.canPipeline(frame)) return
    if (this.atomic && frame.zoomSample) {
      const w=Math.ceil(frame.width*frame.dpr),h=Math.ceil(frame.height*frame.dpr)
      const detach=!this.backbuffer || this.backbuffer.borrowed || this.backbuffer.width!==w || this.backbuffer.height!==h
      if (!this.payload.canPresent(w*h*(detach ? 8 : 4))) {
        this.report({coverageDeferred:1,coverageDeferredPresentationId:frame.presentationId,
          diagnosticSequence:frame.diagnosticSequence})
        return
      }
    }
    try {
      let backed = false
      for (const backing of this.nativePanBackings(frame)) {
        try {
          this.drawAvailable(backing.frame, false, frame, backing.plan)
          backed = true
          break
        } catch (error) {
          if (!isDisplayBudgetError(error) || this.payload.snapshot().closed) throw error
          if (this.bitmapReserved) this.payload.cancel(this.bitmapReserved)
          this.bitmapReserved = undefined
        }
      }
      if (!backed) this.drawAvailable(frame)
    } catch (error) {
      // The accepted image and the handoff retain their normal budget.
      // Retry speculative composition after ACK if the extra slot won't fit.
      if (!this.canPipeline(frame) || !isDisplayBudgetError(error)) throw error
    }
    finally { if(this.bitmapReserved){this.payload.cancel(this.bitmapReserved);this.bitmapReserved=undefined} }
  }
  /** An immutable pan image can include pixels already owned by whole
   * native tiles outside the viewport. Every surviving fragment must address
   * the same texel lattice, and the existing display ledger admits the image.
   * Candidates yield widest-first; the caller retries a smaller bounded margin
   * when tile coverage, texture limits or the display budget reject one. */
  private *nativePanBackings(frame: ResidentFrame) {
    if (import.meta.env.VITE_DESIGN_NATIVE_PAN_BACKING === '0' || !this.atomic || !frame.panGesture ||
      !(Number.isFinite(frame.dpr) && frame.dpr >= 1 && frame.dpr <= 4) || frame.interaction || frame.allowEmpty || frame.linearBlend ||
      (frame.overlay?.pixelGrid && frame.view.zoom >= 4) || frame.overlay?.measurements?.length ||
      frame.gestureGuides || ![frame.width, frame.height].every(Number.isSafeInteger)) return
    const density = frame.view.zoom * frame.dpr
    if (!Number.isFinite(density) || density <= 0) return
    const active = frame.items.filter(item => item.active)
    if (!active.length || active.some(item => item.affine || item.blend || !this.textures.has(item.tile.gpuTile))) return
    for (const [x, y] of NATIVE_PAN_BACKING_MARGINS) {
      const view = { x: frame.view.x + x, y: frame.view.y + y, zoom: frame.view.zoom }
      const width = frame.width + 2 * x, height = frame.height + 2 * y
      const w = width * frame.dpr, h = height * frame.dpr
      if (![x * frame.dpr, y * frame.dpr, w, h].every(Number.isSafeInteger)) continue
      if (w * h > 8_388_608 || w > this.device.limits.maxTextureDimension2D || h > this.device.limits.maxTextureDimension2D) continue
      if (coldStartProgramsEnabled() && !possiblePanCorners(active, view, width, height, density)) continue
      const rows = compositeDrawPlan(active as CompositeItem[], view, width, height)
      let witness: PixelContentProof | undefined
      const boxes: { x: number; y: number; width: number; height: number }[] = []
      let eligible = true
      for (const row of rows) {
        const item = row.item as ResidentItem, tile = item.tile
        const raster = compositeRasterQuad(row.placement, row.clip, width, height, frame.dpr)
        if (!raster) continue
        const entry = this.textures.get(tile.gpuTile)!
        // A certified empty tile stores the actual encoded page background
        // in one texel. Its whole tile is exact on a matching device lattice.
        const nativeSource = entry.constantBackground
          ? !!entry.background && entry.texture.width === 1 && entry.texture.height === 1
          : entry.raster?.view.zoom === density && entry.texture.width === tile.width &&
            entry.texture.height === tile.height && entry.raster.gutter === (item.gutter ?? 1)
        if (item.placement || item.clip || entry.linear || tile.zoom !== density || !entry.content || !nativeSource ||
          !Number.isSafeInteger(view.x * frame.dpr - (tile.phaseX ?? 0)) ||
          !Number.isSafeInteger(view.y * frame.dpr - (tile.phaseY ?? 0)) ||
          (witness && !sameContent(entry.content, witness))) { eligible = false; break }
        witness ??= entry.content
        boxes.push(raster)
      }
      if (eligible && witness && physicalPixelCoverage(boxes, w, h))
        yield { frame: { ...frame, items: active, view, width, height, panBacking: true as const, terminalQuality: undefined }, plan: rows }
    }
  }
  private drawAvailable(frame:ResidentFrame, captureOnly = false, requestFrame = frame, panPlan?: ReturnType<typeof compositeDrawPlan>) {
    const { view, width, height, dpr } = frame,
      w = Math.max(1, Math.ceil(width * dpr)),
      h = Math.max(1, Math.ceil(height * dpr))
    const detailedDiagnostics = gpuDiagnosticsDetail()
    const strictSharpDiagnostics = import.meta.env.VITE_DESIGN_SHARP_ZOOM === '1' && detailedDiagnostics
    // Independent measurement switch: trace every submitted fragment without
    // selecting another navigation/rendering policy. Off for timing runs.
    const traceQuality = import.meta.env.VITE_DESIGN_MOTION_QUALITY_TRACE === '1' && detailedDiagnostics
    if (
      w > this.device.limits.maxTextureDimension2D ||
      h > this.device.limits.maxTextureDimension2D
    )
      throw Error('Display dimensions exceed device limits')
    const rows: DisplayRow[] = []
    // A nonresident tile cannot occlude a valid lower-density source. Filter
    // before planning, not after covered rectangles have removed that source.
    // The synchronous pan proof just checked every active texture. Consume
    // its exact ordered fragments once, never across a frame or an ACK.
    const available = panPlan ? frame.items : frame.items.filter(item => this.textures.has(item.tile.gpuTile))
    const plan = panPlan ?? compositeDrawPlan(available as CompositeItem[], view, width, height)
    // The axis-aligned plan can hide a source the affine preview still needs.
    const missing = panPlan ? [] : strictSharpDiagnostics && !frame.affinePreview ? [...new Set(compositeDrawPlan(frame.items as CompositeItem[], view, width, height)
      .filter(planned => !this.textures.has((planned.item as ResidentItem).tile.gpuTile) &&
        compositeRasterQuad(planned.placement, planned.clip, width, height, dpr))
      .map(planned => (planned.item as ResidentItem).tile.gpuTile))] :
      frame.items.filter(item => item.active && !this.textures.has(item.tile.gpuTile)).map(item => item.tile.gpuTile)
    if (missing.length) this.report({ missingGpuTiles: missing })
    let undersampled = false
    const targetDensity = view.zoom * dpr
    for (const planned of plan) {
      const item = planned.item as ResidentItem
      const { tile, active } = item,
        entry = this.textures.get(tile.gpuTile)
      if (!active || !entry) continue
      const raster = compositeRasterQuad(planned.placement, planned.clip, width, height, dpr)
      if (!raster) continue
      // A full scissor proves coverage only. Check surviving sources before
      // synthetic page-background rows are added. A custom placement may
      // stretch the source beyond its recorded camera density.
      const p = item.placement
      if (!(tile.zoom >= targetDensity * (1 - 1e-10)) ||
          (p && (p.width * dpr > entry.texture.width * (1 + 1e-10) ||
                 p.height * dpr > entry.texture.height * (1 + 1e-10)))) undersampled = true
      rows.push({
        item,
        entry,
        raster,
      })
    }
    // A few ready tiles are not authority to replace the entire backbuffer.
    // Check the actual surviving physical draws before resizing, allocating,
    // clearing or acknowledging this camera. Explicit empty interaction
    // captures retain their existing separate clear/background contract.
    let complete=physicalPixelCoverage(rows.map(row=>({...row.raster,blend:row.item.blend})),w,h),backgroundAdded=false
    // An ACK can replay a queued preview after one of its handles was retired.
    // Keep the accepted image until the live sources can draw the approximation
    // or a new exact frame arrives. Axis-aligned coverage alone cannot vouch
    // for an affine draw that went missing or was clipped out.
    const incompleteAffine = frame.affinePreview && (missing.length > 0 || !rows.some(row => row.item.affine))
    if (frame.affinePreview && !incompleteAffine) complete = true
    let backgroundDecline=complete?0:1,previewBackground=false
    if(!complete&&frame.allowBackground&&!frame.linearBlend){
      // Draw order starts with overview/history. Those certificates describe
      // their own sampling density, so choose a density-matched native source
      // instead of letting the first coarse row veto the entire frame.
      const backgroundView=frame.backgroundTranslation ? {
        ...view,x:view.x+frame.backgroundTranslation.x*view.zoom,y:view.y+frame.backgroundTranslation.y*view.zoom,
      } : view
      // Keep projected bounds local to this draw. Preview bounds are never
      // reused as an exact proof. The physical rows stay fixed until success.
      const findPaint = (project: typeof backgroundPaintRects) => {
        for (const row of rows) {
          const certificate = row.entry.background
          if (!certificate?.pixel) continue
          const paint = project(certificate, backgroundView, dpr, w, h)
          if (paint) return { row, certificate, paint }
        }
      }
      let checkedGaps: ReturnType<typeof physicalCoverageGaps>
      let gapsReady = false
      const getGaps = () => {
        if (!gapsReady) {
          checkedGaps = physicalCoverageGaps(rows.map(row => ({ ...row.raster, blend: row.item.blend })), w, h)
          gapsReady = true
        }
        return checkedGaps
      }
      const native = findPaint(backgroundPaintRects)
      const source = native?.row, proof = native?.certificate
      backgroundDecline = native || rows.some(row => row.entry.background?.pixel) ? 4 :
        rows.some(row => row.entry.background) ? 3 : 2
      if(source&&proof&&rows.every(row=>row.entry.content?.owner===proof.owner&&row.entry.content.contract===proof.contract)){
        backgroundDecline=4
        const board=frame.interaction&&!frame.backgroundTranslation?frame.backgroundBoard:undefined
        const density=view.zoom*dpr
        let paint: ReturnType<typeof backgroundPaintRects> = native?.paint
        if(board&&[board.moving,...board.stationary].every(b=>[b.x,b.y,b.width,b.height].every(Number.isFinite)&&b.width>0&&b.height>0)){
          paint=backgroundPaintRects({ ...proof, view: { x: 0, y: 0, zoom: density },
            bounds: board.stationary.map(b=>[b.x*density,b.y*density,(b.x+b.width)*density,(b.y+b.height)*density]) },view,dpr,w,h)
          const {x,y,width:boardWidth,height:boardHeight}=board.moving
          const left=x*view.zoom+view.x,top=y*view.zoom+view.y,width=boardWidth*view.zoom,height=boardHeight*view.zoom
          // The moving texture uses the compositor's pixel-centre scissor.
          // Stationary native paint keeps its conservative outward bounds.
          const moved=compositeRasterQuad({left,top,width,height},{left,top,right:left+width,bottom:top+height},frame.width,frame.height,dpr)
          if(moved)paint?.push(moved)
        }
        const gaps=paint&&getGaps()
        if(paint)backgroundDecline=5
        if(paint&&gaps?.every(gap=>!paint.some(b=>gap.x<b.x+b.width&&gap.x+gap.width>b.x&&gap.y<b.y+b.height&&gap.y+gap.height>b.y))){
          const [u,v]=proof.pixel!
          rows.unshift({item:{...source.item,blend:false},entry:source.entry,constant:true,
            raster:{x:0,y:0,width:w,height:h,box:[0,0,width,height],uv:[u,v,0,0]}})
          complete=true;backgroundAdded=true;backgroundDecline=0
        }
      }
      // Non-exact zoom-out/preview frames exposing empty pasteboard outside all
      // certified page paint rects can still fill that pasteboard with the
      // sampled background texel without ever certifying settled exact output.
      if(!complete&&!frame.interaction&&!frame.terminalQuality&&(frame.zoomSample||frame.zoomUnderlay||frame.cameraPreview)){
        const projected = findPaint(previewBackgroundPaintRects)
        const previewSource=projected?.row,previewProof=projected?.certificate,previewPixel=previewProof?.pixel
        if(previewSource&&previewProof&&previewPixel&&rows.every(row=>row.entry.content?.owner===previewProof.owner&&row.entry.content.contract===previewProof.contract)){
          const paint=projected?.paint
          const gaps=paint&&getGaps()
          if(paint&&gaps?.every(gap=>!paint.some(b=>gap.x<b.x+b.width&&gap.x+gap.width>b.x&&gap.y<b.y+b.height&&gap.y+gap.height>b.y))){
            const [u,v]=previewPixel
            rows.unshift({item:{...previewSource.item,blend:false},entry:previewSource.entry,constant:true,
              raster:{x:0,y:0,width:w,height:h,box:[0,0,width,height],uv:[u,v,0,0]}})
            complete=true;backgroundAdded=true;backgroundDecline=0;previewBackground=true
          }
        }
      }
    }
    if (captureOnly) {
      if (!complete || missing.length || frame.affinePreview || rows.some(row => row.item.blend || row.entry.linear || row.item.affine)) return
      const captured = this.capture(w, h)
      try {
        this.submitRows(rows, frame, w, h, undefined, undefined, captured.texture)
        this.composedViewports.add(captured.texture)
        return { gpuTile: captured.id, frame }
      } catch (error) {
        this.release([captured.id])
        throw error
      }
    }
    const witness = rows[0]?.entry.content
    const content = witness && rows.every(row => !row.item.blend && !row.entry.linear && sameContent(row.entry.content, witness))
      ? witness : undefined
    const basis = this.drawnUnderlay ? this.zoomBasis : undefined
    const previous = this.drawn
    const source = this.backbuffer
    const basisCamera = basis?.camera ?? previous
    const basisContent = basis?.content ?? (!this.drawnPreview || (this.drawn?.zoomSample && !this.drawnUnderlay) ? this.drawnContent : undefined)
    const basisDensity = basisCamera ? basisCamera.view.zoom * basisCamera.dpr : 0
    const deepZoomResample = !!basisCamera && view.zoom > basisCamera.view.zoom * 16
    const underlayContent = content ?? (deepZoomResample && !!basisContent && (!rows.length || rows.every(row => !row.entry.content || sameContent(row.entry.content, basisContent))) ? basisContent : undefined)
    const coarseBackedUnderlay = !incompleteAffine && !!frame.zoomUnderlay && complete && !frame.interaction && !frame.linearBlend &&
      !!content && basisDensity > 0 &&
      rows.some(row => row.item.tile.zoom * 2 < view.zoom * dpr - 1e-6) &&
      rows.some(row => row.item.tile.zoom > basisDensity * (1 + 1e-9))
    const underlay = !incompleteAffine && frame.zoomUnderlay && !complete && !frame.interaction && !frame.linearBlend &&
      basisCamera && source && underlayContent && sameContent(basisContent, underlayContent) &&
      (deepZoomResample || rows.some(row => row.item.tile.zoom > basisDensity * (1 + 1e-9)))
      ? retainedPreviewUnderlay({
          view: basisCamera.view, width: basisCamera.width, height: basisCamera.height, dpr: basisCamera.dpr,
          textureWidth: basis?.width ?? source.width, textureHeight: basis?.height ?? source.height,
        }, frame) : undefined
    let usedZoomUnderlay = coarseBackedUnderlay
    let freshZoomBasis: ZoomBasis | undefined
    if (underlay && source && basisCamera && underlayContent) {
      let texture: GPUTexture | undefined
      let payload: PayloadToken | undefined
      try {
        let hold = basis
        if (!hold) {
          const bytes = source.width * source.height * 4
          // Leave room for the atomic bitmap handoff before adding a second texture.
          payload = this.atomic ? this.payload.reserveNavigationBacking(bytes, w * h * 4) : this.payload.reserve(bytes)
          if (payload) {
            texture = this.device.createTexture({
              size: [source.width, source.height], format: this.format,
              usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
            })
            const bind = this.device.createBindGroup({ layout: this.layout, entries: [
              { binding: 0, resource: { buffer: this.uniforms, size: 48 } },
              { binding: 1, resource: texture.createView() },
              { binding: 2, resource: this.sampler },
            ] })
            freshZoomBasis = hold = { texture, width: source.width, height: source.height, payload, bind, camera: basisCamera, content: underlayContent }
          }
        }
        if (hold) {
          const directQuad = !this.atomic
            ? computeCameraReprojectionQuad(hold.camera, { view, width, height, dpr })
            : null
          const underlayBox: [number, number, number, number] = directQuad
            ? [directQuad.box[0] / dpr, directQuad.box[1] / dpr, directQuad.box[2] / dpr, directQuad.box[3] / dpr]
            : [0, 0, width, height]
          const underlayUv: [number, number, number, number] = directQuad
            ? [directQuad.uv[0], directQuad.uv[1], directQuad.uv[2], directQuad.uv[3]]
            : [underlay.u0, underlay.v0, underlay.u1 - underlay.u0, underlay.v1 - underlay.v0]
          rows.unshift({
            item: { active: true, layer: 0, blend: false, gutter: 0, tile: {
              key: 'zoom-underlay', serial: 0, gpuTile: 0, x: 0, y: 0,
              width: hold.width, height: hold.height, zoom: basisDensity,
            } },
            entry: { texture: hold.texture, bytes: hold.payload.bytes, bind: hold.bind },
            raster: { x: 0, y: 0, width: w, height: h, box: underlayBox, uv: underlayUv },
          })
          complete = true
          usedZoomUnderlay = true
        }
      } catch {
        try { texture?.destroy() } finally { if (payload) this.payload.cancel(payload) }
        freshZoomBasis = undefined
      }
    }
    const preview = !complete && frame.cameraPreview && !frame.interaction && !frame.linearBlend
      ? cameraPreviewCoverage(this.textures.get(frame.cameraPreview.anchor)?.content,
        rows.map(row => ({ ...row.raster, blend: row.item.blend, content: row.entry.content })), w, h) : undefined
    // Empty background is intentional for isolated interaction layers, but a
    // missing source is never intentional transparency. Do not clear the
    // accepted backing when an imported/released interaction handle is absent.
    if (incompleteAffine || (!frame.allowEmpty && !complete && !preview) || (frame.allowEmpty && missing.length > 0)) {
      const densityProofs=rows.flatMap(row=>row.entry.background?.pixel&&row.entry.background.view.zoom===view.zoom*dpr?[row.entry.background]:[])
      const backgroundPhaseError=densityProofs.length?Math.min(...densityProofs.map(p=>{
        const dx=view.x*dpr-p.view.x,dy=view.y*dpr-p.view.y;return Math.max(Math.abs(dx-Math.round(dx)),Math.abs(dy-Math.round(dy)))
      })):0
      this.report({ coverageDeferred: 1, coverageDeferredDraws: rows.length, backgroundDecline,
        coverageDeferredPresentationId: frame.presentationId,
        backgroundDensitySources:densityProofs.length,backgroundPhaseError,
        ...(frame.interaction ? { interactionCoverageMissing: true, input: frame.input } : {}),
        diagnosticSequence: frame.diagnosticSequence, missingTextureCount: missing.length })
      return
    }
    let submitted: { drawCount: number; uploadBytes: number; linear: boolean; bitmapPayload: PayloadToken | undefined }
    try {
      submitted = this.submitRows(rows, frame, w, h, preview, freshZoomBasis)
    } catch (error) {
      if (freshZoomBasis) {
        try { freshZoomBasis.texture.destroy() } finally { this.payload.cancel(freshZoomBasis.payload) }
      }
      throw error
    }
    const { drawCount, uploadBytes, linear, bitmapPayload } = submitted
    if (freshZoomBasis) {
      this.payload.commit(freshZoomBasis.payload)
      this.zoomBasis = freshZoomBasis
    } else if (!usedZoomUnderlay && this.zoomBasis) {
      const retiring = this.zoomBasis
      this.zoomBasis = undefined
      this.payload.retire(retiring.payload)
      retiring.texture.destroy()
    }
    this.drawnContent = complete && !preview && !frame.affinePreview && !frame.interaction && !frame.linearBlend ? (usedZoomUnderlay ? underlayContent : content) : undefined
    this.drawnUnderlay = usedZoomUnderlay
    const speculative = !!this.bitmapPending
    const pending: typeof this.bitmapPending = bitmapPayload
      ? {token:++nextPresentationToken,payload:bitmapPayload,frame:requestFrame,sent:false} : undefined
    if (pending) {
      this.payload.commit(pending.payload)
      this.bitmapFront = this.bitmapPending
      this.bitmapPending = pending
      this.bitmapReserved = undefined
    }
    const submittedEpoch = performance.timeOrigin + performance.now()
    const changedCamera = !this.drawn || this.drawn.view.zoom!==view.zoom ||
      this.drawn.view.x!==view.x || this.drawn.view.y!==view.y
    this.drawn = frame
    this.drawnPreview = undersampled || !!preview || usedZoomUnderlay || !!frame.affinePreview || !!frame.zoomSample || previewBackground
    this.drawnIds = available.filter(item => item.active).map(item => item.tile.gpuTile)
    this.translatedProof=undefined
    const translation=frame.backgroundTranslation,sourceProof=rows.find(row=>row.entry.background?.pixel)?.entry.background
    this.translatedProofChecks=Number(complete)|Number(!!frame.interaction)<<1|Number(!!translation)<<2|Number(!!sourceProof)<<3|
      Number(!!sourceProof?.contract)<<4|Number(sourceProof?.view.zoom===view.zoom*dpr)<<5|
      Number(!!sourceProof&&rows.every(row=>row.entry.content?.owner===sourceProof.owner))<<6|
      Number(!!sourceProof&&rows.every(row=>row.entry.content?.contract===sourceProof.contract))<<7
    if(complete&&frame.interaction&&translation&&sourceProof&&sourceProof.view.zoom===view.zoom*dpr&&
      Number.isSafeInteger(width*dpr)&&Number.isSafeInteger(height*dpr)&&
      [translation.x*view.zoom*dpr,translation.y*view.zoom*dpr].every(Number.isSafeInteger)&&
      rows.every(row=>!row.item.blend&&row.entry.content?.owner===sourceProof.owner&&row.entry.content.contract===sourceProof.contract&&
        (row.constant||row.entry.constantBackground||(()=>{
          const tile=row.item.tile,s=view.zoom/tile.zoom,p=row.item.placement
          return !!p&&tile.zoom===view.zoom*dpr&&tile.width===row.entry.texture.width&&tile.height===row.entry.texture.height&&
            [p.left*dpr,p.top*dpr].every(Number.isSafeInteger)&&p.width*dpr===row.entry.texture.width&&p.height*dpr===row.entry.texture.height&&
            p.left===(tile.x-(tile.phaseX||0))*s+view.x+translation.x*view.zoom&&
            p.top===(tile.y-(tile.phaseY||0))*s+view.y+translation.y*view.zoom&&
            p.width===tile.width*s&&p.height===tile.height*s
        })()))){
      // Strict pixel-lattice checks above and complete integer scissors are
      // authority here. The sparse/toleranced quality diagnostics are not.
      this.translatedProof={frame,source:sourceProof,offset:{...translation}}
    }
    this.frames++
    const coverageAt=performance.now()
    const terminalQuality = this.terminalQualityGate.claim(complete && !this.drawnPreview ? frame.terminalQuality : undefined, detailedDiagnostics)
    const measureCoverage=!frame.affinePreview && (strictSharpDiagnostics || traceQuality || !!terminalQuality || import.meta.env.DEV || (detailedDiagnostics && coverageAt-this.diagnosticCoverageAt>=250))
    if(measureCoverage)this.diagnosticCoverageAt=coverageAt
    const report = {
      ...this.diagnosticFields(),
      coverageDeferred: 0,
      ...(!complete&&!frame.interaction?{pixelCoverageComplete:false,nativeCoverageComplete:false,qualityTerminal:false}:{}),
      backgroundCoverage: Number(backgroundAdded),
      diagnosticSequence: frame.diagnosticSequence, submittedEpoch,
      gridVisible: !this.atomic && !!frame.overlay?.pixelGrid && view.zoom>=4, dpr,
      ...(terminalQuality ? { ...terminalQuality, qualityTerminal: true } : {}),
      coverageMeasured:measureCoverage,
      ...(measureCoverage?{coverageAt}:{}),
      compositor: 'webgpu-resident',
      compositorFrames: this.frames,
      ...(import.meta.env.VITE_DESIGN_GPU_ZOOM !== '0' ? { zoomSample: !!frame.zoomSample, changedCamera } : {}),
      panBackingWidth: frame.panBacking ? width : 0,
      compositorTransformUploadBytes: uploadBytes,
      compositorUploads: this.imports,
      compositorCaptures: this.captures,
      compositorBytes: this.residentBytes,
      compositorOverlayBytes: this.overlay?.residentBytes || 0,
      compositorTiles: this.textures.size,
      compositorDraws: drawCount + (linear ? 1 : 0) + (preview?.gaps.length || 0),
      linearBlend: linear,
      ...(frame.affinePreview ? { affinePreview: true } : {}),
      presented: {
        presentationId: frame.presentationId,
        presentationToken: pending?.token,
        ...(this.navigationBacking ? { navigationBackingBytes: this.navigationBacking.bytes } : {}),
        ...(this.atomic && preview && preview.gaps.length <= MAX_NAVIGATION_GAPS ? {previewGaps: preview.gaps} : {}),
        ...(frame.panBacking ? { panBacking: true } : {}),
        // A complete coarse frame has no holes, even though it is not exact detail.
        // Omitting this field marks coverage unknown and pins a reversing zoom.
        ...((frame.zoomSample || usedZoomUnderlay || undersampled) && complete && !preview && !frame.affinePreview
          ? {previewGaps:[]} : {}),
        preview: this.drawnPreview,
        zoomUnderlay: usedZoomUnderlay,
        gpuOverlay: !!frame.overlay,
        gpuOverlayVisible: Boolean(frame.overlay?.selection || frame.overlay?.measurements?.length ||
          frame.overlay?.labels?.length || (!this.atomic && frame.overlay?.pixelGrid && view.zoom >= 4) ||
          (frame.gestureGuides && frame.input?.guides?.length)),
        gpuSelection: !!frame.overlay?.selection,
        gpuPixelGrid: !this.atomic && !!frame.overlay?.pixelGrid && view.zoom>=4,
        view,
        width,
        height,
        dpr,
        interaction: !!frame.interaction,
        ids: this.drawnIds.slice(),
      },
      input: frame.input,
      missingTextureCount: missing.length,
      ...(strictSharpDiagnostics || traceQuality || backgroundAdded ? presentedFragmentQuality(rows.map(row => ({ ...row.raster,constant:row.constant,
        sourceWidth: row.entry.texture.width, sourceHeight: row.entry.texture.height, blend: row.item.blend })), w, h) :
        measureCoverage ? { ...presentationQuality(available as CompositeItem[], view, width, height, dpr),
          ...physicalCoverage(rows.map(row=>({...row.raster,
            blend:row.item.blend,native:!!row.constant||Math.min(row.item.tile.width*row.raster.uv[2]/row.raster.box[2],row.item.tile.height*row.raster.uv[3]/row.raster.box[3])>=dpr*(1-1e-10)})),w,h) } : {}),
      // These fields must follow sampled diagnostics: placeholder coverage is
      // never exact content coverage, even when diagnostic probes miss a gap.
      cameraPreview: !!preview, previewPendingPixels: preview?.pendingPixels || 0,
      previewCachedPixels: preview ? w * h - preview.pendingPixels : w * h,
      ...(undersampled ? { nativeCoverageComplete: false, qualityTerminal: false } : {}),
      ...(preview || usedZoomUnderlay || frame.zoomSample || previewBackground ? { pixelCoverageComplete: false, nativeCoverageComplete: false, qualityTerminal: false } : {}),
      // Diagnostic geometry of pixels actually submitted, excluding missing
      // textures. Tests can distinguish absent document content from the known
      // empty page background outside the document's paint bounds.
      ...(import.meta.env.DEV ? { worldCoverage: JSON.stringify(rows.map(row => ({
        x: (row.raster.box[0] - view.x) / view.zoom,
        y: (row.raster.box[1] - view.y) / view.zoom,
        width: row.raster.box[2] / view.zoom, height: row.raster.box[3] / view.zoom,
        density: row.item.tile.zoom,
      }))) } : {}),
    }
    if(!pending){this.report(report);return}
    // Transfer an immutable, completed image. The DOM canvas and its camera
    // transform are replaced together on the window event loop; a live worker
    // canvas must never change beneath a previously applied CSS transform.
    let completion:Promise<void>
    try{completion=this.device.queue.onSubmittedWorkDone()}catch(error){completion=Promise.reject(error)}
    this.observeQueueCompletion?.(completion)
    const fail = (error: unknown) => {
      if (this.bitmapPending !== pending || this.disposed) return
      this.bitmapPending = this.bitmapFront
      this.bitmapFront = undefined
      this.payload.retire(pending.payload)
      pending.onReleased?.()
      this.report({error:String(error)})
    }
    let queueDoneEpoch: number | undefined
    const publish = () => {
      if (this.disposed || this.bitmapPending !== pending) return
      pending.publish = undefined
      if (speculative && this.latest !== pending.frame) {
        // A newer camera or a release arrived during the overlap. Do not
        // publish the obsolete intermediate pose or delay the terminal frame.
        this.bitmapPending = undefined
        this.payload.retire(pending.payload)
        try { this.repaint() } catch (error) { this.report({error:String(error)}) }
        finally { pending.onReleased?.() }
        return
      }
      try {
        this.payload.assertOpen()
        const bitmap = this.canvas.transferToImageBitmap()
        try {
          pending.sent = true
          this.report({...report, atomicPresentation:true, bitmap, queueDoneEpoch, completedEpoch:performance.timeOrigin+performance.now()})
        } catch (error) { bitmap.close(); throw error }
      } catch (error) { fail(error); return }
      if (this.latest && this.canPipeline(this.latest)) {
        try { this.repaint() } catch (error) { this.report({error:String(error)}) }
      }
    }
    void completion.then(() => {
      if (this.disposed || this.bitmapPending !== pending) return
      if (frame.diagnosticSequence !== undefined) queueDoneEpoch = performance.timeOrigin + performance.now()
      if (this.bitmapFront) pending.publish = publish
      else publish()
    }, fail)
  }
  repaint() {
    if (this.latest) this.draw(this.latest)
  }
  /** Lazily build the motion-preview affine pipeline. Nothing here is created
   * while the experiment is off, so the default presentation path is unchanged. */
  private ensureAffinePipeline() {
    if (this.affinePipeline) return
    this.affineLayout = this.device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 80 } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ] })
    const module = this.device.createShaderModule({ code: affineSource })
    this.affinePipeline = this.device.createRenderPipeline({
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.affineLayout] }),
      vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    })
    this.affineUniforms = this.device.createBuffer({ size: AFFINE_UNIFORM_SLOTS * 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  }
  private affineBind(texture: GPUTexture) {
    let bind = this.affineBinds.get(texture)
    if (!bind) {
      bind = this.device.createBindGroup({ layout: this.affineLayout!, entries: [
        { binding: 0, resource: { buffer: this.affineUniforms!, size: 80 } },
        { binding: 1, resource: texture.createView() },
        { binding: 2, resource: this.sampler },
      ] })
      this.affineBinds.set(texture, bind)
    }
    return bind
  }
  /** Device-pixel AABB of an affine-transformed content quad, clamped to the
   * viewport. Used only as the preview scissor; it is not an exact coverage proof. */
  private affineScissor(box: readonly [number, number, number, number], m: import('../../model').Matrix,
    width: number, height: number, w: number, h: number) {
    const sx = w / width, sy = h / height
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const [qx, qy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const px = box[0] + qx * box[2], py = box[1] + qy * box[3]
      const x = m[0] * px + m[2] * py + m[4], y = m[1] * px + m[3] * py + m[5]
      left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y)
    }
    if (![left, top, right, bottom].every(Number.isFinite)) return undefined
    const x = Math.max(0, Math.floor(left * sx - 1)), y = Math.max(0, Math.floor(top * sy - 1))
    const rr = Math.min(w, Math.ceil(right * sx + 1)), bb = Math.min(h, Math.ceil(bottom * sy + 1))
    if (rr <= x || bb <= y) return undefined
    return { x, y, width: rr - x, height: bb - y }
  }
  private serialOf(texture: GPUTexture) {
    this.textureSerials ??= new WeakMap()
    let serial = this.textureSerials.get(texture)
    if (serial === undefined) {
      this.nextTextureSerial ||= 1
      serial = this.nextTextureSerial++
      this.textureSerials.set(texture, serial)
    }
    return serial
  }
  private presentFragments(rows: DisplayRow[]): PresentFragment[] {
    return rows.map(row => ({
      id: this.serialOf(row.entry.texture),
      blend: row.item.blend === true,
      constant: row.constant === true,
      x: row.raster.x, y: row.raster.y, width: row.raster.width, height: row.raster.height,
      box: row.raster.box, uv: row.raster.uv,
    }))
  }
  private supportsPresentReuse(rows: DisplayRow[], frame: ResidentFrame) {
    return import.meta.env.VITE_DESIGN_DIRTY_TILE_PRESENT !== '0' && ordinaryZoom(frame.view.zoom) &&
      !frame.interaction && !frame.affinePreview && !frame.linearBlend &&
      !rows.some(row => row.item.affine || row.entry.linear || row.entry.samples === 4 ||
        this.clippedReplays.has(row.entry.texture))
  }
  /** Ordinary-zoom reuse of the backbuffer. Undefined keeps the full clear. */
  private planPresentReuse(rows: DisplayRow[], frame: ResidentFrame, w: number, h: number, clear: readonly number[],
    presentFragments: () => PresentFragment[]) {
    if (!this.supportsPresentReuse(rows, frame)) {
      this.dirtyTileSkip = 1
      return
    }
    const lattice = this.presentLattice
    if (!lattice || lattice.zoom !== frame.view.zoom || lattice.dpr !== frame.dpr ||
      lattice.width !== frame.width || lattice.height !== frame.height || lattice.w !== w || lattice.h !== h ||
      clear.some((channel, index) => !Object.is(channel, lattice.clear[index]))) {
      this.dirtyTileSkip = 2
      return
    }
    if (lattice.x !== frame.view.x || lattice.y !== frame.view.y) {
      this.dirtyTileSkip = 3
      return
    }
    const plan = dirtyPresentRegions(lattice.fragments, presentFragments(), w, h)
    if (!plan) {
      this.dirtyTileSkip = 4
      return
    }
    let draws = plan.length
    for (const row of rows) for (const rect of plan) if (scissorIntersection(row.raster, rect)) draws++
    if (draws > 4096 || rows.length + plan.length > 4096) {
      this.dirtyTileSkip = 5
      return
    }
    this.dirtyTileSkip = 0
    return plan
  }
  private ensureClearPipeline() {
    if (this.clearPipeline && this.clearBind) return true
    try {
      const layout = this.device.createBindGroupLayout({ entries: [{
        binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 48 },
      }] })
      const module = this.device.createShaderModule({ code: clearSource })
      this.clearPipeline = this.device.createRenderPipeline({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: this.format }] },
        primitive: { topology: 'triangle-list' },
      })
      this.clearBind = this.device.createBindGroup({ layout, entries: [
        { binding: 0, resource: { buffer: this.uniforms, size: 48 } },
      ] })
      return true
    } catch {
      this.clearPipeline = undefined
      this.clearBind = undefined
      return false
    }
  }
  private rememberPresent(rows: DisplayRow[], frame: ResidentFrame, w: number, h: number, clear: readonly number[], exact: boolean,
    presentFragments: () => PresentFragment[]) {
    if (!exact || !this.supportsPresentReuse(rows, frame)) {
      this.presentLattice = undefined
      return
    }
    this.presentLattice = {
      zoom: frame.view.zoom, x: frame.view.x, y: frame.view.y, dpr: frame.dpr,
      width: frame.width, height: frame.height, w, h, fragments: presentFragments(), clear,
    }
  }
  private submitRows(rows: DisplayRow[], frame: ResidentFrame, w: number, h: number,
    preview: ReturnType<typeof cameraPreviewCoverage>, freshZoomBasis: ZoomBasis | undefined, capture?: GPUTexture) {
    const { view, width, height, dpr } = frame
    const linear = frame.linearBlend === true && rows.some(row => row.item.blend)
    if (preview && !this.previewPipeline) {
      const module = this.device.createShaderModule({ code: cameraPreviewShader })
      this.previewPipeline = this.device.createRenderPipeline({ layout: 'auto',
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: this.format }] },
        primitive: { topology: 'triangle-list' } })
    }
    if(!linear&&rows.some(row=>row.entry.linear))throw Error('Linear retained layers require linear composition')
    const samples:1|4=linear&&rows.some(row=>row.entry.samples===4)?4:1
    const row = rows.length === 1 ? rows[0] : undefined
    const immutable = import.meta.env.VITE_DESIGN_VIEWPORT_SOLIDS==='1' && !this.traceAlpha && !frame.affinePreview &&
      !frame.allowEmpty && row && !row.item.affine && !row.entry.linear && row.entry.samples===1 && row.entry.raster?.gutter===0 &&
      !row.entry.constantBackground && row.entry.texture.format===this.format &&
      (this.format==='rgba8unorm' || this.format==='bgra8unorm') ? this.textures.get(row.item.tile.gpuTile) : undefined
    const retainedViewport = !capture && !frame.interaction && !preview && !freshZoomBasis && !linear && row &&
      !row.item.blend && !row.constant && row.item.tile.zoom === view.zoom * dpr &&
      width * dpr === w && height * dpr === h &&
      row.raster.x === 0 && row.raster.y === 0 && row.raster.width === w && row.raster.height === h &&
      row.raster.box[0] === 0 && row.raster.box[1] === 0 && row.raster.box[2] === width && row.raster.box[3] === height &&
      row.raster.uv[0] === 0 && row.raster.uv[1] === 0 && row.raster.uv[2] === 1 && row.raster.uv[3] === 1 &&
      (immutable || this.composedViewports.has(row.entry.texture)) && row.entry.texture.width === w && row.entry.texture.height === h
      ? row.entry.texture : undefined
    // An exact full-viewport composed SDR capture is immutable unless a later
    // interaction frame writes over it. Borrow it directly as the presented
    // backing instead of copying the same pixels into a fresh backbuffer; tile
    // release transfers its single ledger token to the backing until retired.
    const retainedEntry = retainedViewport && row ? this.textures.get(row.item.tile.gpuTile) : undefined
    const composedBorrow = retainedEntry && !this.traceAlpha && retainedEntry.samples === 1 &&
      retainedEntry.texture.format === this.format && (this.format === 'rgba8unorm' || this.format === 'bgra8unorm') &&
      this.composedViewports.has(retainedEntry.texture) ? retainedEntry : undefined
    const borrow = retainedViewport
      ? (immutable?.texture === retainedViewport ? immutable : composedBorrow?.texture === retainedViewport ? composedBorrow : undefined)
      : undefined
    const drawSamples = retainedViewport ? 0 : samples
    const drawCount = rows.length * drawSamples
    if (drawCount + (linear ? 1 : 0) > 4096) throw Error('Too many visible display tiles')
    // Reserve the entire replacement peak before creating either target. Keep
    // the old targets and visible canvas unchanged if admission/setup fails.
    const replaceBack = !capture && !borrow && (!this.backbuffer || this.backbuffer.borrowed || this.backbuffer.width !== w || this.backbuffer.height !== h)
    const replaceLinear = linear && (!this.linearTarget || this.linearTarget.width !== w || this.linearTarget.height !== h || this.linearTarget.samples!==samples)
    let backPayload: PayloadToken | undefined, linearPayload: PayloadToken | undefined, bitmapPayload: PayloadToken | undefined
    let nextBack: typeof this.backbuffer, nextLinear: typeof this.linearTarget
    try {
      if (replaceBack) backPayload = this.payload.reserve(w * h * 4)
      if (replaceLinear) linearPayload = this.payload.reserve(w * h * 8*samples)
      if (this.atomic && !capture) bitmapPayload = this.bitmapReserved = this.payload.reserve(w * h * 4)
      if (backPayload) {
        const texture = this.device.createTexture({ size: [w, h], format: this.format,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | (this.traceAlpha ? GPUTextureUsage.TEXTURE_BINDING : 0) })
        nextBack = { texture, width: w, height: h, payload: backPayload }
      }
      if (linearPayload) {
        const texture = this.device.createTexture({ size: [w, h,samples], format: 'rgba16float',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING })
        // Register the cleanup owner before bind creation can throw.
        nextLinear = { texture, width: w, height: h, samples, payload: linearPayload, bind: undefined! }
        nextLinear.bind = this.device.createBindGroup({ layout: samples===4?this.sampleLayout:this.layout, entries: [
          { binding: 0, resource: { buffer: this.uniforms, size: 48 } },
          { binding: 1, resource: texture.createView({dimension:samples===4?'2d-array':'2d'}) }, { binding: 2, resource: this.sampler },
        ] })
      }
    } catch (error) {
      try { nextBack?.texture.destroy(); nextLinear?.texture.destroy() }
      finally {
        if (backPayload) this.payload.cancel(backPayload); if (linearPayload) this.payload.cancel(linearPayload); if(bitmapPayload)this.payload.cancel(bitmapPayload)
      }
      throw error
    }
    // Publish every new owner before retiring either old target: retirement
    // can synchronously fail its observer and close further admission.
    const oldBack = this.backbuffer, oldLinear = this.linearTarget
    if (nextBack) this.payload.commit(nextBack.payload)
    if (nextLinear) this.payload.commit(nextLinear.payload)
    if (nextBack) this.backbuffer = nextBack
    if (replaceBack) this.presentLattice = undefined
    if (nextLinear) this.linearTarget = nextLinear
    if (nextBack && oldBack) this.retireBacking(oldBack)
    if (nextLinear && oldLinear) { this.payload.retire(oldLinear.payload); oldLinear.texture.destroy() }
    if (this.atomic && !capture && !this.navigationBacking && !linear && !frame.interaction && !frame.allowEmpty &&
        w * h >= 65536 && import.meta.env.VITE_DESIGN_NAVIGATION_BACKING !== '0') {
      this.navigationBacking = this.payload.reserveNavigationBacking(NAVIGATION_BACKING_BYTES, w * h * 4)
      if (this.navigationBacking) this.payload.commit(this.navigationBacking)
    }
    this.payload.assertOpen()
    if (!capture && this.canvas.width !== w) this.canvas.width = w
    if (!capture && this.canvas.height !== h) this.canvas.height = h
    const byteClear = !linear && frame.allowEmpty ? opaqueByteClear(frame.pageBackground) ?? [0, 0, 0, 0] : [0, 0, 0, 0]
    let cachedFragments: PresentFragment[] | undefined
    const presentFragments = () => cachedFragments ??= this.presentFragments(rows)
    let dirty = !retainedViewport && !replaceBack && !capture && !linear && !preview && !freshZoomBasis
      ? this.planPresentReuse(rows, frame, w, h, byteClear, presentFragments) : undefined
    if (dirty?.length && !this.ensureClearPipeline()) dirty = undefined
    const shadeDirty = !!dirty?.length
    let shadedDraws = drawCount
    if (dirty) {
      shadedDraws = dirty.length
      for (const row of rows) for (const rect of dirty) if (scissorIntersection(row.raster, rect)) shadedDraws++
    }
    let uploadBytes = 0
    if (!retainedViewport && !(dirty && !shadeDirty)) {
      this.transformData.begin()
      const rowCount = rows.length
      if (typeof this.transformData.set12 === 'function') {
        for (let phase = 0; phase < samples; phase++) {
          const base = phase * rowCount
          for (let i = 0; i < rowCount; i++) {
            const r = rows[i]!.raster, box = r.box, uv = r.uv
            this.transformData.set12(
              base + i,
              box[0], box[1], box[2], box[3],
              uv[0], uv[1], uv[2], uv[3],
              width, height, phase, 0,
            )
          }
        }
        if (shadeDirty) {
          const clearList = dirty!
          for (let index = 0; index < clearList.length; index++) {
            this.transformData.set12(
              rowCount + index,
              0, 0, 0, 0,
              byteClear[0], byteClear[1], byteClear[2], byteClear[3],
              width, height, 0, 0,
            )
          }
        }
        if (linear) {
          this.transformData.set12(drawCount, 0, 0, width, height, 0, 0, 1, 1, width, height, 0, 0)
        }
      } else {
        for (let phase = 0; phase < samples; phase++) {
          rows.forEach((row, i) => this.transformData.set(phase * rowCount + i, [...row.raster.box, ...row.raster.uv, width, height, phase, 0]))
        }
        if (shadeDirty) {
          dirty!.forEach((_, index) => this.transformData.set(rowCount + index, [0, 0, 0, 0, ...byteClear, width, height, 0, 0]))
        }
        if (linear) this.transformData.set(drawCount, [0, 0, width, height, 0, 0, 1, 1, width, height, 0, 0])
      }
      const uniformSlots = shadeDirty ? rowCount + dirty!.length : drawCount + (linear ? 1 : 0)
      if (typeof this.transformData.upload === 'function') {
        uploadBytes = this.transformData.upload(
          (offset, data) => this.device.queue.writeBuffer(this.uniforms, offset, data),
          import.meta.env.VITE_DESIGN_RESIDENT_TRANSFORMS === '0' ? uniformSlots : undefined,
        )
      } else {
        const legacy = (this.transformData as unknown as { changed?: () => Float32Array | undefined }).changed?.()
        if (legacy) {
          this.device.queue.writeBuffer(this.uniforms, 0, legacy)
          uploadBytes = legacy.byteLength
        }
      }
    }
    // Motion-preview affine rows carry their own 80-byte uniforms (box/uv plus
    // the 2x3 content matrix). They are written to a dedicated buffer so the
    // normal raster uniform layout and its dynamic offsets stay untouched. The
    // slots pack only affine rows, so a late affine row cannot offset past the
    // preview buffer regardless of how many ordinary rows precede it.
    let affineSlots: Map<number, number> | undefined
    for (let i = 0; i < rows.length; i++) {
      if (rows[i]!.item.affine) {
        affineSlots ??= new Map<number, number>()
        affineSlots.set(i, affineSlots.size)
      }
    }
    if (affineSlots && affineSlots.size > AFFINE_UNIFORM_SLOTS) throw Error('Resident affine preview row overflow')
    if (affineSlots) {
      this.ensureAffinePipeline()
      const scratch = (this.affineScratch ??= new Float32Array(AFFINE_UNIFORM_SLOTS * 64))
      let count = 0
      for (const [rowIndex, slot] of affineSlots) {
        const row = rows[rowIndex]!, r = row.raster, box = r.box, uv = r.uv, m = row.item.affine!
        const at = slot * 64
        scratch[at] = box[0]; scratch[at + 1] = box[1]; scratch[at + 2] = box[2]; scratch[at + 3] = box[3]
        scratch[at + 4] = uv[0]; scratch[at + 5] = uv[1]; scratch[at + 6] = uv[2]; scratch[at + 7] = uv[3]
        scratch[at + 8] = width; scratch[at + 9] = height; scratch[at + 10] = 0; scratch[at + 11] = 0
        scratch[at + 12] = m[0]; scratch[at + 13] = m[2]; scratch[at + 14] = m[4]; scratch[at + 15] = 0
        scratch[at + 16] = m[1]; scratch[at + 17] = m[3]; scratch[at + 18] = m[5]; scratch[at + 19] = 0
        count++
      }
      // Single coalesced upload covering every packed 256-byte slot (trailing
      // slots stay tightly bounded to `count` and last slot only needs 20 floats).
      const uploadFloats = (count - 1) * 64 + 20
      this.device.queue.writeBuffer(this.affineUniforms!, 0, scratch.subarray(0, uploadFloats))
    }
    const background = frame.backgroundLinear || [1, 1, 1, 1]
    const encoder = this.device.createCommandEncoder()
    const basisSource=oldBack?.borrowed ? oldBack : this.backbuffer
    if (freshZoomBasis && basisSource) {
      encoder.copyTextureToTexture({ texture: basisSource.texture }, { texture: freshZoomBasis.texture }, [freshZoomBasis.width, freshZoomBasis.height])
    }
    if (retainedViewport) {
      if (!borrow) encoder.copyTextureToTexture({ texture: retainedViewport }, { texture: this.backbuffer!.texture }, [w, h])
    }
    const passes = dirty && !shadeDirty ? 0 : drawSamples
    const renderTarget = linear ? this.linearTarget!.texture : capture ?? borrow?.texture ?? this.backbuffer!.texture
    let cachedViews = this.targetViews.get(renderTarget)
    if (!cachedViews) { cachedViews = []; this.targetViews.set(renderTarget, cachedViews) }
    for(let phase=0;phase<passes;phase++){
    const targetView = cachedViews[phase] ?? (cachedViews[phase] = renderTarget.createView({dimension:'2d',baseArrayLayer:phase,arrayLayerCount:1}))
    const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: targetView,
            loadOp: dirty ? 'load' : 'clear',
            storeOp: 'store',
            clearValue: linear
              ? [
                  background[0] * background[3],
                  background[1] * background[3],
                  background[2] * background[3],
                  background[3],
                ]
              : byteClear,
          },
        ],
      })
    let activePipeline: GPURenderPipeline | undefined
    const bindPipeline = (next: GPURenderPipeline) => {
      if (activePipeline !== next) {
        activePipeline = next
        pass.setPipeline(next)
      }
    }
    if (shadeDirty) {
      bindPipeline(this.clearPipeline!)
      const clearList = dirty!
      for (let index = 0; index < clearList.length; index++) {
        const rect = clearList[index]!
        pass.setScissorRect(rect.x, rect.y, rect.w, rect.h)
        pass.setBindGroup(0, this.clearBind!, [(rows.length + index) * 256])
        pass.draw(3)
      }
    }
    if (preview) {
      bindPipeline(this.previewPipeline!)
      for (const gap of preview.gaps) {
        pass.setScissorRect(gap.x, gap.y, gap.width, gap.height)
        pass.draw(3)
      }
    }
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!, r = row.raster, m = row.item.affine
      if (m && !linear) {
        const sc = this.affineScissor(r.box, m, width, height, w, h)
        if (!sc) continue
        pass.setScissorRect(sc.x, sc.y, sc.width, sc.height)
        const slot = affineSlots?.get(i)
        if (!this.affinePipeline || slot === undefined) throw Error('Missing affine presentation resources')
        bindPipeline(this.affinePipeline)
        pass.setBindGroup(0, this.affineBind(row.entry.texture), [slot * 256])
        pass.draw(6)
        continue
      }
      const nextPipeline = linear
        ? row.entry.samples === 4
          ? row.item.blend ? this.sampleBlendPipeline : this.samplePipeline
          : row.entry.linear
            ? row.item.blend ? this.linearSourceBlendPipeline : this.linearSourcePipeline
            : row.item.blend
              ? this.linearBlendPipeline
              : this.linearPipeline
        : row.item.blend
          ? this.blendPipeline
          : this.pipeline
      const uniformOffset = (phase * rows.length + i) * 256
      if (!shadeDirty) {
        bindPipeline(nextPipeline)
        pass.setScissorRect(r.x, r.y, r.width, r.height)
        pass.setBindGroup(0, row.entry.bind, [uniformOffset])
        pass.draw(6)
        continue
      }
      const dirtyList = dirty!
      let pipelineBound = false
      for (let d = 0; d < dirtyList.length; d++) {
        const scissor = scissorIntersection(r, dirtyList[d]!)
        if (!scissor) continue
        if (!pipelineBound) {
          bindPipeline(nextPipeline)
          pipelineBound = true
        }
        pass.setScissorRect(scissor.x, scissor.y, scissor.width, scissor.height)
        pass.setBindGroup(0, row.entry.bind, [uniformOffset])
        pass.draw(6)
      }
    }
    pass.end()
    }
    if (linear) {
      const backTexture = this.backbuffer!.texture
      let backViews = this.targetViews.get(backTexture)
      if (!backViews) { backViews = []; this.targetViews.set(backTexture, backViews) }
      const backView = backViews[0] ?? (backViews[0] = backTexture.createView())
      const resolve = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: backView,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: [0, 0, 0, 0],
          },
        ],
      })
      resolve.setPipeline(samples===4?this.sampleResolvePipeline:this.resolvePipeline)
      resolve.setBindGroup(0, this.linearTarget!.bind, [drawCount * 256])
      resolve.draw(6)
      resolve.end()
    }
    let alpha: ReturnType<PresenterAlphaTrace['encode']> | undefined
    if (!capture) {
      const output = this.context.getCurrentTexture()
      const shown = borrow?.texture ?? this.backbuffer!.texture
      encoder.copyTextureToTexture({ texture: shown }, { texture: output }, [w, h])
      this.drawOverlay(encoder, output, frame)
      if (this.traceAlpha) this.alphaTrace ??= new PresenterAlphaTrace(this.device, this.payload, fields => this.report(fields))
      alpha = this.alphaTrace?.encode(encoder, shown, {
        ...deviceDiagnosticFields(this), alphaFrame: this.frames + 1, alphaSequence: frame.diagnosticSequence, alphaWidth: w, alphaHeight: h,
      })
    }
    try { this.device.queue.submit([encoder.finish()]) }
    catch (error) { alpha?.cancel(); throw error }
    alpha?.submitted()
    if (borrow) {
      this.backbuffer={ texture:borrow.texture,width:w,height:h,payload:borrow.payload,borrowed:true }
      if (oldBack) this.retireBacking(oldBack)
    }
    if (dirty) this.dirtyTilePresents++
    if (!capture) this.rememberPresent(rows, frame, w, h, byteClear, !retainedViewport && !preview && !linear && !frame.zoomSample, presentFragments)
    return { drawCount: dirty ? shadedDraws : drawCount, uploadBytes, linear, bitmapPayload }
  }
  private drawOverlay(encoder: GPUCommandEncoder, output: GPUTexture, frame: ResidentFrame) {
    const guides = frame.gestureGuides ? frame.input?.guides : undefined
    if (!frame.overlay && !guides?.length) return
    this.overlay ??= new CanvasOverlayRenderer(this.device, this.format)
    // Atomic images are reprojected between native frames. A baked grid would
    // survive below 400% and alias on fast zoom; the window owns this chrome.
    const base = frame.overlay ? {...frame.overlay,pixelGrid:!this.atomic&&frame.overlay.pixelGrid} : { pixelGrid:false }
    const overlay = frame.overlayAffines ? transformOverlay(base, frame.overlayAffines) :
      frame.overlayPose ? translateOverlay(base, frame.overlayPose) : base
    // Guide coordinates already describe this sampled pose and its stationary
    // targets. Never affine-transform them with the selected object again.
    this.overlay.draw(encoder, output, { ...overlay, guides }, frame.view,
      output.width / frame.dpr, output.height / frame.dpr, frame.dpr)
  }
  get residentBytes() {
    return (
      this.bytes + (this.pool?.bytes ?? 0) + (this.linearTarget ? this.linearTarget.width * this.linearTarget.height * 8*this.linearTarget.samples : 0) +
      (this.navigationBacking?.bytes || 0) + (this.navigationTransfer?.payload.bytes || 0) +
      (this.bitmapFront?.payload.bytes || 0) + (this.bitmapVisible?.bytes || 0) + (this.bitmapPending?.payload.bytes || 0) +
      (this.backbuffer && !this.backbuffer.borrowed ? this.backbuffer.width * this.backbuffer.height * 4 : 0) +
      (this.zoomBasis ? this.zoomBasis.width * this.zoomBasis.height * 4 : 0) + (this.overlay?.residentBytes || 0)
    )
  }
  lost(message: string) {
    // Release presented bitmap/navigation surfaces and unconfigure the swapchain
    // immediately so Chromium never leaves a frozen stale frame on screen after TDR.
    this.clearBitmapPresentation()
    if (this.navigationBacking) {
      this.payload.retire(this.navigationBacking)
      this.navigationBacking = undefined
    }
    if (this.navigationTransfer) this.releaseNavigationTransfer(this.navigationTransfer.token)
    try { this.context.unconfigure() } catch {}
    this.payload.close('lost')
    this.report({ ...this.diagnosticFields(), error: `GPU display device lost: ${message}` })
  }
  /** Release idle/transient presentation surfaces (zoom basis, navigation backing,
   * linear/backbuffer targets) without tearing down the presenter or swapchain. */
  reclaimIdle() {
    if (this.disposed) return
    this.pool?.reclaim()
    this.clearBitmapPresentation()
    if (this.navigationBacking) {
      this.payload.retire(this.navigationBacking)
      this.navigationBacking = undefined
    }
    if (this.navigationTransfer) this.releaseNavigationTransfer(this.navigationTransfer.token)
    if (this.linearTarget) {
      this.payload.retire(this.linearTarget.payload)
      this.linearTarget.texture.destroy()
      this.linearTarget = undefined
    }
    if (this.zoomBasis) {
      this.payload.retire(this.zoomBasis.payload)
      this.zoomBasis.texture.destroy()
      this.zoomBasis = undefined
    }
    if (this.backbuffer) {
      this.retireBacking(this.backbuffer)
      this.backbuffer = undefined
      this.drawn = undefined
    }
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.clearBitmapPresentation()
    if (this.navigationBacking) this.payload.retire(this.navigationBacking)
    this.navigationBacking = undefined
    if (this.navigationTransfer) this.releaseNavigationTransfer(this.navigationTransfer.token)
    this.alphaTrace?.close()
    this.payload.close('disposed')
    recordDeviceLifecycle(this, deviceLifecyclePhase.disposed, this.diagnosticFields())
    this.overlay?.dispose()
    this.release([...this.textures.keys()])
    if (this.linearTarget) { this.payload.retire(this.linearTarget.payload); this.linearTarget.texture.destroy(); this.linearTarget = undefined }
    if (this.zoomBasis) { this.payload.retire(this.zoomBasis.payload); this.zoomBasis.texture.destroy(); this.zoomBasis = undefined }
    if (this.backbuffer) { this.retireBacking(this.backbuffer); this.backbuffer = undefined }
    this.uniforms.destroy()
    this.affineUniforms?.destroy()
    this.affineBinds.clear()
    this.context.unconfigure()
  }
}
