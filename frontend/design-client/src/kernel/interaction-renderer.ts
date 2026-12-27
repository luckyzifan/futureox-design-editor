import { desktopBridge } from '../desktop'
import { KERNEL_ERROR_CODES } from './error-codes'
import { isOffAxisText } from './gpu/retained-commit'
import { poseTransformMatches } from './pose-transform-match'
import { isBitmapPoseLayer, isInnerShadowFill } from './interaction-patch-transforms'
import { captureFailureCause, observedFailureCause, type FailedCaptureCause } from './pose-failed-cause'
import { PoseActionCorrelation, type PoseActionToken } from './pose-action-correlation'
import type { OverlayCaptureCohort, SurfaceProps } from './Surface'
import { createHandoffTrace, gestureCode, type HandoffTrace } from './handoff-trace'
import { createPoseDiagnostics, type PoseDiagnostics } from './pose-diagnostics'
import { PoseFeedback } from './pose-feedback'
import type { Bounds, DesignDocument, Matrix } from '../model'
import { opaquePageClear } from '../color'
import { translateOverlay, transformOverlay, type CanvasOverlay } from './gpu/canvas-overlay'
import type { CanvasCamera } from '../canvas-camera'
import { allowsReducedSampling } from './render-quality'
import { isOptInFlagEnabled } from './render-flag-policy'
import { interactionAdaptiveScale } from './interaction-adaptive-density'
import { renderFailureFields } from './render-failure-telemetry'
import { MAX_LIVE_SELECTION } from './interaction-limit'
import { interactionCaptureTiles, recoverableInteractionBudget } from './interaction-capture-tiles'
import { isZoomSourceHaloAdmission, zoomSourcePreviewExceedsDeviceHalo, type WorldRect } from './zoom-source-preview'
import { canvasRasterPlan } from './canvas-raster-plan'
import { expandedInteractionCapture } from './interaction-capture-window'
import { tilePlacementAtView } from './tile-preview'
import { scene, unionBounds } from '../geometry'
import { projectedIds, projectedNode } from '../immutable-document'
import { kernelSpatialDocument } from './picking'
import { buildInteractionDependencyScope } from './interaction-scene-bounds'
import { rigidInteractionCapture } from './rigid-interaction-capture'
import { guardedForegroundSafe } from './guarded-foreground'
import { KernelClient, type KernelOptions, type KernelResult } from './client'
import type { BackendPreference } from './gpu/types'
import type { CompositeItem, CompositeTile } from './gpu/tile-compositor'
import { clipInteractionLayers, interactionOffsets, interactionPatchedDocument, interactionPatchedOffsets, interactionPatchedTransforms, InteractionAffinePlan, interactionPoseMatrices, interactionTransformsOnly, InteractionLayerPlanner,
  siblingIntervalClip, siblingIntervalOrder, siblingIntervalShift,
  type GpuMoveControl, type InteractionPlan, type InteractionProps, type InteractionInput } from './interaction-layers'

let serial = -1
type ResidentInteraction = {
  held?: {plan:InteractionPlan;offsets?:Map<string,{x:number;y:number}>;parentLinear?:Map<string,number[]>;visibleBounds?:Bounds;blend:boolean;
    capture?:ResidentInteraction['overlayCapture'];workerPoses:boolean;viewportRevision:number;
    worldShift?:Map<string,{x:number;y:number}>;clip?:Bounds|null;layerOrder?:number[]}
  sampleOrder?: number
  displayedOffsets?: Map<string, {x:number;y:number}>
  plan: InteractionPlan; tiles: CompositeTile[]; scale: number;
  offsets: Map<string, { x: number; y: number }>; active: boolean
  live?: boolean
  rootBounds?: Map<string, Bounds>
  parentLinear?: Map<string, number[]>
  parentMatrices?: Map<string, Matrix>
  affine?: boolean
  affinePlan?: InteractionAffinePlan
  inputPriority?: boolean
  clippedViewportRevision?: number
  displayedTransforms?: Record<string, Matrix>
  // Only a complete capture may retain chrome from that exact document. World
  // AABBs, size text and measurements cannot be recovered by inverse affine.
  overlayCapture?: { document: DesignDocument; tiles: CompositeTile[]; slots: readonly number[]; cohort: OverlayCaptureCohort;
    pageId: string; epoch: number; generation: number; handoffGeneration?: number;
    ids: ReadonlySet<string>; geometryValid?: boolean; overlay?: { uiIdentity:string; sourceCommands:CanvasOverlay; commands:CanvasOverlay };
    checkedDocument?: DesignDocument; checkedValid?: boolean }
  localizedBounds?: Set<string>
  shortTravelBounds?: Set<string>
  fixedBounds?: Set<string>
  finalForeground?: boolean
  containedForeground?: boolean
  foregroundExclusions?: Bounds[]
  maskedRotationBounds?: Bounds
  maskWarmOnly?: boolean
  foregroundCapture?: boolean
  foregroundCaptureBounds?: boolean
  captureBounds?: Bounds
  expandedTravel?: boolean
  dependencyPadding?: number
  visibleBounds?: Bounds
  repairBounds?: Bounds
  workerPoses?: boolean
  backgroundLinear?:KernelResult['backgroundLinear']
  requestedScale?:number
  tiledExact?:boolean
  retainedFallback?:boolean
  /** Idle root-layer plan was deferred while the exact canvas settled; promote
   * back to retained layers instead of live repaint when a gesture starts. */
  deferredRetained?:boolean
  headlessScope?: {
    staticEffectPad: number
    stationaryRootBounds?: Bounds
    canSliceScene: boolean
    activeTopRoots: ReadonlySet<string>
    stationarySceneBounds?: Bounds
  }
}

function nodeMaxEffectPad(effects: readonly { visible: boolean; radius: number; x?: number; y?: number; spread?: number }[]): number {
  let maxPad = 0
  for (let i = 0; i < effects.length; i++) {
    const e = effects[i]
    if (!e.visible) continue
    const pad = e.radius * 3 + Math.abs(e.x || 0) + Math.abs(e.y || 0) + Math.abs(e.spread || 0)
    if (pad > maxPad) maxPad = pad
  }
  return maxPad
}

function getHeadlessScope(resident: ResidentInteraction): NonNullable<ResidentInteraction['headlessScope']> {
  if (resident.headlessScope) return resident.headlessScope
  const baseDoc = resident.plan.document
  const selected = new Set(resident.plan.ids)
  let staticEffectPad = 16
  for (const id of projectedIds(baseDoc)) {
    const node = projectedNode(baseDoc, id)
    if (selected.has(node.id)) continue
    const pad = nodeMaxEffectPad(node.effects)
    if (pad > staticEffectPad) staticEffectPad = pad
  }
  let stationaryRootBounds: Bounds | undefined
  if (resident.rootBounds) {
    const stationary: Bounds[] = []
    for (const [id, b] of resident.rootBounds) {
      if (!selected.has(id)) stationary.push(b)
    }
    if (stationary.length > 0) stationaryRootBounds = unionBounds(stationary)
  }
  const page = baseDoc.pages.find(p => p.id === resident.plan.pageId)
  const hasTopLevelMask = !!page?.children.some(id => projectedNode(baseDoc, id)?.mask)
  const canSliceScene = !hasTopLevelMask && kernelSpatialDocument(baseDoc) === baseDoc
  const activeTopRoots = new Set<string>()
  let stationarySceneBounds: Bounds | undefined
  if (canSliceScene) {
    const entries = scene(baseDoc, resident.plan.pageId)
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      if (selected.has(entry.id) || entry.ancestors.some(a => selected.has(a))) {
        activeTopRoots.add(entry.ancestors[0] ?? entry.id)
      }
    }
    for (const id of selected) {
      if (page?.children.includes(id)) activeTopRoots.add(id)
    }
    const stationaryEntries: Bounds[] = []
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      if (!activeTopRoots.has(entry.ancestors[0] ?? entry.id)) stationaryEntries.push(entry.bounds)
    }
    if (stationaryEntries.length > 0) stationarySceneBounds = unionBounds(stationaryEntries)
  }
  const computed = { staticEffectPad, stationaryRootBounds, canSliceScene, activeTopRoots, stationarySceneBounds }
  resident.headlessScope = computed
  return computed
}
type IdleWarmContext = {
  resident: ResidentInteraction; document: DesignDocument; pageId: string; ids: string[]
  epoch: number; generation: number; viewportRevision: number
  view: CanvasCamera; width: number; height: number; dpr: number
  profile: KernelOptions['rasterProfile']; backend: BackendPreference | undefined
  prepareBeforeFrame?: true
}

function exactInnerShadowGesture(r: ResidentInteraction) {
  return r.containedForeground && r.plan.ids.length === 1 && isInnerShadowFill(projectedNode(r.plan.document, r.plan.ids[0]))
}

/** A bounded, kernel-rendered set of isolated layer intervals. It is reusable
 * outside the original viewport and preserves order across board overlap.
 * This transient SDR presentation never certifies exact output or exports. */
let nextInteractionOwner = 0
export class InteractionRenderer {
  private qualityZoom = 1
  private client: KernelClient | null = null
  private readonly interactionOwner = ++nextInteractionOwner
  private generation = 0
  private focusStandbyRequested = false
  private presentedOverview?: {
    document: DesignDocument; pageId: string; epoch: number; view: CanvasCamera
    width: number; height: number; dpr: number
  }
  private viewportStandby?: {
    document: DesignDocument; pageId: string; epoch: number; view: CanvasCamera
    width: number; height: number; dpr: number; id?: string
  }
  // Navigation can retire an empty generation on every camera publication.
  // Only captures that actually borrow a signal need a controller.
  private captureAbort?: AbortController
  private captureSignal() { return (this.captureAbort ??= new AbortController()).signal }
  private poseCaptureAbort?: AbortController
  private nextGeneration() {
    // A shared worker may serve other interaction owners. Retire only requests
    // issued by this obsolete capture, not the entire interaction channel.
    this.cancelIdleWarmTimer(); this.idleWarmCapture = undefined
    if(this.navigationWarmTimer!==undefined)clearTimeout(this.navigationWarmTimer)
    this.navigationWarmTimer=undefined
    this.navigationWarmRequest=undefined
    this.handoff = undefined
    this.handoffCommitUnseen = false
    const previous = this.captureAbort
    this.captureAbort = undefined
    previous?.abort()
    return ++this.generation
  }
  private holdReleasedDocument(resident: ResidentInteraction, document: DesignDocument) {
    if (!this.props || !this.viewport || this.sessionEpoch === undefined) {
      this.handoff = undefined
      this.handoffCommitUnseen = false
      return
    }
    this.handoff = {
      resident, document, previousDocument: this.props.document, epoch: this.sessionEpoch,
      viewportRevision: this.viewportRevision,
    }
    this.handoffCommitUnseen = true
  }
  private pending?: { document: DesignDocument; pageId: string; ids: string; scale: number; viewportRevision:number; idleHaloRejected?: true }
  private pendingDensity?: Parameters<InteractionRenderer['prepare']>
  private resident?: ResidentInteraction
  private readonly layerPlanner = new InteractionLayerPlanner()
  private readonly poseTopology=new WeakMap<InteractionPlan,readonly string[]>()
  private samePoseTopology(plan:InteractionPlan,document:DesignDocument){
    if(plan.document===document)return true
    const before=plan.document
    if(before.id!==document.id)return false
    let ids=this.poseTopology.get(plan)
    if(!ids){
      const parents=new Map<string,string>();for(const id of projectedIds(before)){const n=projectedNode(before,id);for(const child of n.children)parents.set(child,n.id)}
      const chain=new Set<string>();for(const id of plan.ids){let at:string|undefined=id;while(at&&!chain.has(at)){chain.add(at);at=parents.get(at)}}
      ids=[...chain];this.poseTopology.set(plan,ids)
    }
    for(const id of ids){const a=projectedNode(before,id),b=projectedNode(document,id);if(!a||!b||a.children.length!==b.children.length||a.children.some((child,i)=>child!==b.children[i]))return false}
    const a=before.pages.find(p=>p.id===plan.pageId),b=document.pages.find(p=>p.id===plan.pageId)
    return !!a&&!!b&&a.children.length===b.children.length&&a.children.every((id,i)=>id===b.children[i])
  }
  private neutralPageCandidates = new WeakMap<ResidentInteraction,{viewportRevision:number;plan:InteractionPlan|null}>()
  private props?: InteractionProps
  private overlaySource?: SurfaceProps['overlay']
  private disposed = false
  private profile?: KernelOptions['rasterProfile']
  private backend?: BackendPreference
  private sessionEpoch?: number
  // Monotonic authored-document observations, separate from pointer sequence.
  // A complete newer page may hide old pixels without retiring the warm owner.
  private sourceOrder = 0
  // A warm native pose can outlive an authored commit/undo. Its capture's old
  // order must not hide newly sampled input behind a newer complete page.
  // Store the order at submission, never borrow the order at completion.
  private readonly poseOrders = new Map<number,number>()
  private completePageOrder = 0
  private livePendingOrder = 0
  private liveRequestedOrder = -1
  private livePending?: DesignDocument | (()=>DesignDocument)
  private liveRunning = false
  private liveCapture?: {resident:ResidentInteraction;generation:number;foreground:boolean}
  private liveRequested?: DesignDocument
  private liveCancelled = false
  private liveDeferred = false
  private viewport?: { view: CanvasCamera; width: number; height: number; dpr: number }
  /** Whole-page preview world rect, when this prepare has a finite camera. */
  private previewWorld(): WorldRect | undefined {
    const frame = this.viewport
    if (!frame || !(frame.view.zoom > 0)) return undefined
    return {
      x: -frame.view.x / frame.view.zoom, y: -frame.view.y / frame.view.zoom,
      width: frame.width / frame.view.zoom, height: frame.height / frame.view.zoom,
    }
  }
  private wholePageZoomPreviewRejected(document: DesignDocument, pageId: string, scale: number) {
    return zoomSourcePreviewExceedsDeviceHalo(document, pageId, scale, this.previewWorld())
  }
  private layersFit(plan: InteractionPlan, viewZoom: number, dpr: number) {
    if (allowsReducedSampling(viewZoom)) return true
    const scale = viewZoom * dpr
    const hasSplit = plan.layers.some(layer => layer.interval || layer.nestedSplit)
    const totalLimit = hasSplit ? 12_582_912 : 8_388_608
    let total = 0
    for (const layer of plan.layers) {
      const w = layer.bounds.width * scale, h = layer.bounds.height * scale
      const pixels = w * h
      if (!Number.isFinite(pixels) || w > 8192 || h > 8192 || pixels > 8_388_608) return false
      total += pixels
      if (total > totalLimit) return false
    }
    return true
  }
  private settledViewport?: { document:DesignDocument; pageId:string; epoch:number;
    view:CanvasCamera; width:number; height:number; dpr:number; profile:KernelOptions['rasterProfile']; backend:BackendPreference }
  private settledViewportMatches(document:DesignDocument,view:CanvasCamera) {
    const ready=this.settledViewport,v=this.viewport
    return !!ready&&!!v&&ready.document===document&&ready.pageId===this.resident?.plan.pageId&&ready.epoch===this.props?.epoch&&
      ready.profile===this.profile&&ready.backend===this.backend&&ready.width===v.width&&ready.height===v.height&&ready.dpr===v.dpr&&
      ready.view.x===view.x&&ready.view.y===view.y&&ready.view.zoom===view.zoom&&
      v.view.x===view.x&&v.view.y===view.y&&v.view.zoom===view.zoom
  }
  private viewportRevision = 0
  private lastNavigationAt = -Infinity
  private navigationWarmTimer?: ReturnType<typeof setTimeout>
  private navigationWarmRequest?: Parameters<InteractionRenderer['prepare']>
  private lastSettledDocument?: DesignDocument
  private idleWarmTimer?: ReturnType<typeof setTimeout>
  private idleWarmWaiting?: IdleWarmContext
  private idleWarmCapture?: IdleWarmContext
  private idleWarmAttempt?: IdleWarmContext
  private idleWarmFailed?: IdleWarmContext
  private inputs = new WeakMap<DesignDocument,InteractionInput>()
  private failedGesture = false
  private feedbackDeferred = false
  private readonly feedbackOwners = new WeakMap<DesignDocument, object>()
  private poseDocumentGeneration=0
  private poseRetiredThrough=0
  private poseRetiredReason=2
  private poseEndedThrough=0
  private poseEndSequence:number|undefined
  private readonly poseActions=new PoseActionCorrelation()
  private readonly poseLog:PoseDiagnostics
  private poseEvent(stage:number,reason=0,sequence=this.lastInput.sequence,sampleKind=0,trace?:PoseActionToken,cause?:Record<string,number>) {
    if(!this.poseLog.enabled)return
    this.poseLog.record(stage,reason,sequence,{...this.poseActions.fields(sequence,trace),...cause,interactionGeneration:this.generation,poseEpoch:this.props?.epoch??0,poseSampleKind:sampleKind,poseDocumentGeneration:this.poseDocumentGeneration,poseActive:Number(!!this.resident?.active),poseReady:Number(!!this.resident?.tiles.length),poseDeferred:Number(this.feedbackDeferred)})
  }
  private clearPoseFeedback(reason:number) { this.poseEndSequence=undefined;this.pendingPresentedInput=undefined;this.poseEvent(6,reason);this.poseRetiredThrough=this.lastInput.sequence;this.poseRetiredReason=reason;this.poseFeedback.clear();this.poseDocumentGeneration++ }
  private readonly poseFeedback = new PoseFeedback()
  private lastInput: InteractionInput = {sequence:0,at:0}
  private lastPresentedInput: InteractionInput = {sequence:0,at:0}
  // The worker's synchronous presenter ACK precedes its sample notification.
  // Retain only the newest proven frame ACK, not another document or input queue.
  private pendingPresentedInput?: { sequence:number;at:number;generation:number;resident:ResidentInteraction;owner:object;slot?:number }
  private latestCandidate?: DesignDocument
  private latestPatch?: { document:DesignDocument; patches:Parameters<typeof interactionPatchedDocument>[1] }
  private affineBase?: { plan: InteractionPlan; document: DesignDocument; valid: boolean }
  private patchBase?: { plan:InteractionPlan; document:DesignDocument; offsets:ReturnType<typeof interactionOffsets> }
  readonly inputPreparationTrace:number[]=[]
  private baseOffsets(plan:InteractionPlan,document:DesignDocument) {
    if(import.meta.env.VITE_DESIGN_POSE_PATCHES==='0')return interactionOffsets(plan,document)
    if(this.patchBase?.plan===plan&&this.patchBase.document===document)return this.patchBase.offsets
    const offsets=document===plan.document?new Map(plan.ids.map(id=>[id,{x:0,y:0}])):interactionOffsets(plan,document)
    this.patchBase={plan,document,offsets};return offsets
  }
  private candidateDocument() {
    if(!this.latestCandidate&&this.latestPatch){
      this.latestCandidate=interactionPatchedDocument(this.latestPatch.document,this.latestPatch.patches)
      this.inputs.set(this.latestCandidate,this.lastInput)
    }
    return this.latestCandidate
  }
  private pendingLiveDocument(){
    if(typeof this.livePending==='function')this.livePending=this.livePending()
    return this.livePending
  }
  private queueLivePose(){
    if(!this.liveRunning||!this.latestPatch){this.renderLive(this.candidateDocument()!);return}
    const {document,patches}=this.latestPatch,input=this.lastInput
    // Only the newest compact pose waits behind an in-flight capture. Copying
    // the complete node dictionary for every coalesced pointer sample blocks
    // the UI even though none of those intermediate documents can be rendered.
    this.livePending=()=>{const candidate=interactionPatchedDocument(document,patches);this.inputs.set(candidate,input);return candidate}
    this.livePendingOrder=this.sourceOrder;this.liveRequested=undefined
  }
  private poseMatches(document: DesignDocument, next: DesignDocument) {
    const ids = this.resident?.plan.ids
    if (!ids?.length) return false
    return ids.every(id => {
      const left = projectedNode(document, id)?.transform, right = projectedNode(next, id)?.transform
      return poseTransformMatches(left, right)
    })
  }
  /** The released pose is already on screen. Another whole-viewport capture
   * would convert, transfer and redraw the same image. */
  private shownPose(document: DesignDocument) {
    const shown = this.resident?.displayedTransforms, ids = this.resident?.plan.ids
    if (!shown || !ids?.length) return false
    return ids.every(id => {
      const next = projectedNode(document, id)?.transform, prev = shown[id]
      return poseTransformMatches(next, prev)
    })
  }
  /** Drop an in-flight affine redraw that is no longer the pose we need.
   * Completed pixels stay up; the capture's own completion fence still runs. */
  private yieldStaleAffineCapture(next: DesignDocument) {
    const resident = this.resident
    if (!resident?.affine || !resident.tiles.length || !this.liveRunning || !this.poseCaptureAbort || this.poseCaptureAbort.signal.aborted) return false
    const running = this.liveRequested
    if (!running || this.poseMatches(running, next)) return false
    this.livePending = next
    this.livePendingOrder = this.sourceOrder
    this.poseCaptureAbort.abort()
    return true
  }
  private inlineDisabled = false
  private boardPromotion?: { slot: number; sent: boolean }
  private recoverySerial = 0
  private recoveryScope?: { serial: number; document: DesignDocument; epoch: number; pageId: string }
  private retireRecovery() { this.recoverySerial++; this.recoveryScope = undefined }
  private liveAuthored?: DesignDocument
  private endedDocument?: DesignDocument
  private endedMove = false
  /** Keep completed interaction pixels visible while the committed document
   * transfers to exact canvas tiles, without starting another tiled capture. */
  private handoff?: {
    resident: ResidentInteraction; document: DesignDocument; previousDocument: DesignDocument; epoch: number; viewportRevision: number
    settled?: true
  }
  /** True only until React prepares the document end() just committed.
   * A later visit to the pre-commit snapshot is undo, not that stale frame. */
  private handoffCommitUnseen = false
  /** Undo hides the released pose immediately. Redo of that same snapshot may show it again. */
  private suppressReleasedPose = false
  private releasedPoseDocument?: DesignDocument
  error = ''
  warming = false
  moves = 0
  samples = 0
  lastSampleMs = 0
  lastSampleCompileMs = 0
  lastSampleGraphMs = 0
  lastSampleReused = false
  lastSampleGroupHits = 0
  lastSampleLoadMs = 0
  lastSamplePrepareMs = 0
  lastEnd = ''
  get tracing() { return import.meta.env.DEV || this.poseLog.enabled }
  readonly sampleTrace: { phaseReplay?:boolean; documentForks?:number; total: number; prepare: number; load: number; compile: number; graph: number; finish: number; reused: boolean; active: boolean; backend?:string; reason?:string; scale?:number; pixels?:number;sceneUpdateBytes?:number;geometryUploadBytes?:number;residentProgramHits?:number;residentProgramHitBytes?:number;posePrepareMs?:number;documentMs?:number;translationMs?:number;patchSession?:boolean;affectedNodes?:number;passTimings?:unknown[];compileStats?:Record<string,unknown>;fieldUploadBytes?:number;groupBytes?:number;prefixHits?:number;fieldHits?:number;checkpointMs?:number;fieldMs?:number;drawCalls?:number;passPixels?:number;textureBytes?:number }[] = []
  readonly control: GpuMoveControl
  private releasingForCommit = false
  onUnreadyTranslation?: (
    document: DesignDocument,
    patches: Parameters<GpuMoveControl['apply']>[1],
    guides?: InteractionInput['guides'],
  ) => void

  constructor(private readonly changed: () => void, private readonly sharedClient?: KernelClient,
    private readonly allowIdleWarm = false, poseDiagnostics?:PoseDiagnostics, private readonly handoffTrace:HandoffTrace=createHandoffTrace()) {
    this.poseLog=poseDiagnostics??createPoseDiagnostics(this.interactionOwner)
    this.control = {
      prioritizeClippedRelease:()=>{
        const resident=this.resident
        if (resident && this.useClippedPoseStartup(resident))this.control.releaseInput?.('move')
      },
      releaseInput:gesture=>{
        const r=this.resident
        if(gesture==='rotate' && !r?.affine)return
        if(r && this.usesCanonicalOpticalRelease(r))return
        if(r?.active&&r.live&&r.workerPoses&&!this.error&&!this.inlineDisabled&&r.tiles[0]?.gpuTile) {
          // Settling promotes a queued preview into another exact render.
          // Skip it when end() will hand the same input to canvas tiles.
          const id = r.plan.ids[0]
          // A handoff clears the patch before the resident plan catches up.
          // The last accepted document still owns the rotated transform.
          const source = this.latestPatch?.document ?? this.latestCandidate ?? r.plan.document
          if (this.needsCanvasTiles(r, source, this.latestPatch?.patches[id]?.transform)) return
          if(r.containedForeground&&!exactInnerShadowGesture(r))this.sharedClient?.stopResidentInteraction(r.tiles[0].gpuTile)
          else this.sharedClient?.settleResidentInteraction(r.tiles[0].gpuTile,this.lastInput.sequence)
        }
      },
      setReleasingForCommit: releasing => { this.releasingForCommit = releasing },
      applyHistoryDocument: document => {
        const r = this.resident
        if (r && this.suppressReleasedPose && !r.active && document === this.releasedPoseDocument) {
          this.suppressReleasedPose = false
          r.active = true
          this.endedDocument = document
          this.endedMove = true
          this.holdReleasedDocument(r, document)
          this.handoffCommitUnseen = false
          this.props?.onReady()
          this.changed()
          return
        }
        const handoff = this.handoff
        if (!handoff || handoff.document === document) return
        if (!r || r !== handoff.resident || !r.active) return
        this.handoff = undefined
        this.endedDocument = undefined
        this.endedMove = false
        this.handoffCommitUnseen = false
        this.suppressReleasedPose = true
        this.releasedPoseDocument = handoff.document
        r.active = false
        if (this.lastInput.sequence > this.lastPresentedInput.sequence)
          this.lastPresentedInput = { ...this.lastPresentedInput, sequence: this.lastInput.sequence }
        this.props?.onReady()
        this.changed()
      },
      isActive: () => !!this.resident?.active && !this.suppressReleasedPose,
      guidesInSurface: () => !!this.sharedClient,
      blocksCanvasRefinement:(document,ids,view)=>{
        const r=this.resident,v=this.viewport
        if(import.meta.env.VITE_DESIGN_ACTIVE_GESTURE_PRIORITY!=='0'&&import.meta.env.VITE_DESIGN_RETAINED_INPUT_PRIORITY!=='0'&&
            this.sharedClient&&r?.active&&!this.error&&!this.endedDocument&&!this.handoff&&this.sameIds(ids)){
          if((this.lastSettledDocument===document||r.inputPriority===true)&&this.settledViewportMatches(document,view))return true
          if(r.live&&this.props?.active&&this.props.document===document&&this.settledViewport&&
              this.settledViewport.document.id===document.id&&this.settledViewportMatches(this.settledViewport.document,view))return true
        }
        if(import.meta.env.VITE_DESIGN_RETAINED_INPUT_PRIORITY!=='1')return false
        return !!this.sharedClient&&!!r&&r.active&&!r.live&&!r.affine&&!this.error&&!this.endedDocument&&!this.handoff&&
          !!v&&v.view.x===view.x&&v.view.y===view.y&&v.view.zoom===view.zoom&&r.scale>=view.zoom*v.dpr&&
          r.tiles.length===r.plan.layers.length&&r.tiles.length>0&&r.tiles.every(tile=>!!tile.gpuTile&&tile.zoom>=view.zoom*v.dpr)&&
          this.sameIds(ids)&&!!this.baseOffsets(r.plan,document)
      },
      apply: (document, patches, trace, guides, rotationFromStart) => {
        const inputStarted=performance.now()
        const committedHandoff=!!this.endedDocument||!!this.handoff
        this.endedDocument = undefined
        const r = this.resident
        if (!r || this.error && (!r.tiles.length || r.live && !r.retainedFallback) || Object.keys(patches).some(id => !this.selectionIds(r.plan).has(id))) { this.poseEvent(7,!r?11:this.error?5:13,0,0,trace);return null }
        const fast=import.meta.env.VITE_DESIGN_POSE_PATCHES!=='0'
        const offsets = interactionPatchedOffsets(r.plan, document, patches,fast?this.baseOffsets(r.plan,document):undefined)
        const affineBase = document === r.plan.document || this.affineBase?.plan === r.plan && this.affineBase.document === document
          ? document === r.plan.document || this.affineBase!.valid : interactionTransformsOnly(r.plan, document)
        this.affineBase = { plan: r.plan, document, valid: affineBase }
        const poses = interactionPatchedTransforms(r.plan, document, patches, affineBase)
        if (!poses || !affineBase) { this.poseEvent(7,13,0,0,trace);return null }
        const affine = !offsets
        if (affine) {
          if(r.affinePlan?.plan!==r.plan)r.affinePlan=new InteractionAffinePlan(r.plan)
          if(!r.affinePlan.accepts(patches)){this.poseEvent(7,13,0,0,trace);return null}
        }
        // Never affine-transform retained bitmap pixels. The first affine pose
        // promotes to a fresh native capture with compiler-owned halos.
        if (affine && !r.affine) {
          r.affine = true; r.captureBounds = undefined; this.inlineDisabled = true
          if (r.tiles[0]?.gpuTile) this.sharedClient?.stopResidentInteraction(r.tiles[0].gpuTile)
          if (!r.parentMatrices) Object.assign(r, buildInteractionDependencyScope(document, r.plan.pageId,
            this.props?.scene?.entriesFor(document,r.plan.pageId,this.props.epoch) ?? scene(document,r.plan.pageId),
            r.plan.ids, { zoom: this.qualityZoom, dpr: this.viewport?.dpr || 1, allowFixedBackdrop: false }))
        }
        // The warm worker knows the fixed capture, not later backdrop readers.
        // Check this input's complete old/new support before forwarding a pose.
        // The overlap proof needs only the selected transforms. Materialize
        // the patched document once the raster owner can consume the sample.
        const foregroundSafe=this.foregroundSafeFor(r,poses,offsets)
        const capture=this.liveCapture
        if(r.foregroundExclusions&&foregroundSafe&&this.liveRunning&&capture?.resident===r&&
            capture.generation===this.generation&&!capture.foreground){
          // The pointer has returned outside every later backdrop reader.
          // Its obsolete whole-viewport capture must not hold a small latest
          // pose behind seconds of work. Revoke this request only; completed
          // pixels stay visible until the replacement is actually accepted.
          this.nextGeneration();this.liveRequested=undefined
          this.inlineDisabled=true;r.captureBounds=undefined
          if(r.tiles[0]?.gpuTile)this.sharedClient?.stopResidentInteraction(r.tiles[0].gpuTile)
        }
        if (r.foregroundExclusions && foregroundSafe !== r.foregroundCapture && !this.inlineDisabled) {
          this.inlineDisabled = true; r.captureBounds = undefined
          if (r.tiles[0]?.gpuTile) this.sharedClient?.stopResidentInteraction(r.tiles[0].gpuTile)
        }
        // A useful same-context capture can finish into the first/latest pose
        // handoff. Only an unstarted idle timer is cancelled by this gesture.
        this.cancelIdleWarmTimer(); this.idleWarmCapture = undefined
        // A new accepted gesture owns new capture work. The previous complete
        // pixels remain available while an aborted predecessor unwinds.
        this.handoff = undefined
        this.handoffCommitUnseen = false
        this.suppressReleasedPose = false
        this.releasedPoseDocument = undefined
        const transforms = poses
        if (this.liveAuthored !== document) this.clearPoseFeedback(2)
        if (!this.recoveryScope || this.recoveryScope.document !== document) {
          this.recoveryScope = { serial: ++this.recoverySerial, document, epoch: this.props!.epoch, pageId: r.plan.pageId }
        }
        this.liveAuthored=document
        this.latestPatch={document,patches:Object.fromEntries(r.plan.ids.map(id=>[id,{transform:transforms[id]}]))}
        this.latestCandidate=fast?undefined:interactionPatchedDocument(document,patches)
        const wasActive = r.active
        const newGesture=!wasActive||committedHandoff
        if(newGesture)r.inputPriority=false
        const retainedRebase = !r.live && (affine || !!offsets && !this.retainedOffsetsReusable(r, offsets))
        if (!retainedRebase && offsets) r.offsets = offsets
        r.active = true; this.moves++
        this.suppressReleasedPose = false
        this.releasedPoseDocument = undefined
        const inputPriority=!!this.viewport&&!!this.control.blocksCanvasRefinement?.(document,r.plan.ids,this.viewport.view)
        if(inputPriority&&(newGesture||!r.inputPriority))this.sharedClient?.cancelPreview('canvas')
        r.inputPriority=inputPriority
        this.lastInput={sequence:this.moves,at:performance.now(),guides:guides?.slice(0,2).map(g=>({...g}))}
        this.poseOrders.set(this.moves,this.sourceOrder)
        while(this.poseOrders.size>180)this.poseOrders.delete(this.poseOrders.keys().next().value!)
        if(this.poseLog.enabled){this.poseActions.bind(this.moves,trace);this.poseEndSequence=this.moves}
        if(this.latestCandidate)this.inputs.set(this.latestCandidate,this.lastInput)
        const heldSpriteFollow = !!r.held?.blend && !!r.held.worldShift
        if ((!r.live || heldSpriteFollow) && !retainedRebase) this.lastPresentedInput = this.lastInput
        if (!affine && !this.ready) this.onUnreadyTranslation?.(document, patches, guides)
        if (!(import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && this.releasingForCommit &&
            r.live && r.workerPoses && !this.inlineDisabled && r.tiles[0]?.gpuTile)) this.changed()
        if (newGesture) this.props?.onReady()
        if (retainedRebase) {
          if (r.tiles.length) this.promoteRetained(this.candidateDocument()!)
          else {
            // No isolated pixels exist yet, and this pose cannot reuse them
            // even when they arrive. Keep the complete page underneath and
            // spend this owner's work on the latest exact pose immediately.
            this.nextGeneration(); this.pending = undefined; this.pendingDensity = undefined; this.warming = false
            if (this.props && this.props.document !== document) {
              // PageTranslation can hand off from its displayed translated
              // snapshot while input still belongs to the authored document.
              // Adopt that validated owner before starting the async sample;
              // the following React prepare must not treat it as an older edit.
              this.props = { ...this.props, document }; this.sourceOrder++
              if (this.lastSettledDocument === document) this.completePageOrder = this.sourceOrder
            }
            r.live = true
            if (!r.parentMatrices) Object.assign(r, buildInteractionDependencyScope(document,r.plan.pageId,
              this.props?.scene?.entriesFor(document,r.plan.pageId,this.props.epoch) ?? scene(document,r.plan.pageId),
              r.plan.ids,{zoom:this.qualityZoom,dpr:this.viewport?.dpr||1,allowFixedBackdrop:!affine}))
            this.renderLive(this.candidateDocument()!)
          }
        }
        else if (r.live && !heldSpriteFollow) {
          if(this.sharedClient&&r.workerPoses&&!this.inlineDisabled&&r.tiles[0]?.gpuTile){
            const slot = r.tiles[0].gpuTile, promotion = this.boardPromotion
            if (promotion?.slot === slot && !promotion.sent) {
              promotion.sent = true
              this.sharedClient.moveResidentInteraction(slot, transforms, this.lastInput, false, true)
            } else this.sharedClient.moveResidentInteraction(slot,transforms,this.lastInput)
          }else this.queueLivePose()
        }
        const id = r.plan.ids[0], next = patches[id]?.transform, current = projectedNode(document, id).transform
        const m = r.parentLinear?.get(id) || [1, 0, 0, 1], dx = next ? next[4] - current[4] : 0, dy = next ? next[5] - current[5] : 0
        if(import.meta.env.DEV){this.inputPreparationTrace.push(performance.now()-inputStarted);if(this.inputPreparationTrace.length>180)this.inputPreparationTrace.shift()}
        const matrix = affine ? interactionPoseMatrices(Object.fromEntries(r.plan.ids.map(id => [id, projectedNode(document, id).transform])),
          transforms, r.parentMatrices)?.get(id) : undefined
        const offset = { x: m[0] * dx + m[2] * dy, y: m[1] * dx + m[3] * dy,
          ...(matrix ? { matrix } : {}), ...(rotationFromStart ? { rotationFromStart } : {}) }
        // Even an integer retained move crosses the compositor queue. Chrome
        // must follow the accepted draw, not the requested pointer position.
        this.poseFeedback.submit(this.lastInput.sequence, offset, this.feedbackOwner(document))
        this.feedbackDeferred = true
        this.poseEvent(1)
        return offset
      },
      covers: (document, ids, _view) => !!this.resident && (!this.error || (!this.resident.live || !!this.resident.retainedFallback) && this.ready) && this.sameIds(ids) &&
        (this.resident.live && document.id === this.resident.plan.document.id && (this.props?.active || this.resident.active) ||
          !!this.sharedClient && !this.error && !this.failedGesture && !!this.props?.active && document.id === this.resident.plan.document.id &&
            !this.wholePageZoomPreviewRejected(document, this.resident.plan.pageId, Math.max(this.resident.scale, this.viewport ? this.viewport.view.zoom * this.viewport.dpr : 0)) ||
          !!this.baseOffsets(this.resident.plan, document) || interactionTransformsOnly(this.resident.plan, document)),
      feedbackPending: () => this.feedbackDeferred,
      inputSequence: () => this.lastInput.sequence,
      previewFailure: () => this.error ? 1 : 0,
      end: document => {
        this.lastInput={...this.lastInput,guides:undefined}
        this.lastPresentedInput={...this.lastPresentedInput,guides:undefined}
        // Diagnostic-only provenance: consume the last accepted apply once.
        // Reset/retirement clears eligibility; never read a newer Canvas action.
        const endPatch=this.poseLog.enabled?this.latestPatch:undefined
        const endMatches=!!endPatch&&endPatch.document===this.liveAuthored&&document.id===endPatch.document.id&&
          Object.entries(endPatch.patches).every(([id,patch])=>!!patch.transform&&
            patch.transform.every((value,index)=>value===projectedNode(document, id)?.transform[index]))
        const endSequence=endMatches&&this.poseEndSequence===this.lastInput.sequence?this.poseEndSequence:undefined
        this.poseEndSequence=undefined
        if (this.recoveryScope) this.retireRecovery()
        this.poseEvent(5)
        this.poseEndedThrough=this.lastInput.sequence
        this.poseFeedback.clear(); this.pendingPresentedInput=undefined; this.feedbackDeferred = false
        const r = this.resident
        // Canvas forwards idle editor notifications (including hover) here.
        // They must not dispose a warmed worker before the first pointer-down.
        if (!r?.active) return
        if(this.endedDocument===document)return
        // A whole-page zoom preview at this scale is rejected before it
        // produces pixels. Retire the empty cover so the exact canvas can
        // publish the released focus without waiting for that rejection.
        if (r.live && !r.tiles.length && this.wholePageZoomPreviewRejected(document, r.plan.pageId, Math.max(r.scale, this.viewport ? this.viewport.view.zoom * this.viewport.dpr : 0))) {
          this.nextGeneration()
          this.livePending = this.liveRequested = undefined
          this.endedDocument = document
          r.active = false
          this.changed()
          return
        }
        this.endedMove=this.props?.gestureKind==='move'
        this.latestPatch=undefined;this.latestCandidate=document
        if (this.error && r.live && !r.retainedFallback) {
          // Normal editor.preview now owns the authored transform. Do not keep
          // the failed native pose active over that new document, or submit it
          // a second time as a successful gesture handoff. Retain allocations
          // until ordinary ownership retirement; only stop this pose session.
          if (r.tiles[0]?.gpuTile) this.sharedClient?.stopResidentInteraction(r.tiles[0].gpuTile)
          this.endedDocument = document
          this.failedGesture = true
          this.inlineDisabled = true
          this.livePending = this.liveRequested = undefined
          this.handoff = undefined
          this.nextGeneration()
          r.active = false
          this.changed()
          return
        }
        const offsets = this.baseOffsets(r.plan, document)
        // Rotation/scale edits have no translation offsets, but a selected-
        // transforms-only diff still validates the last completed capture as
        // the pose to retain across the commit handoff below. A cancelled
        // gesture reverts to the plan snapshot and must not take that fence.
        const affine = !offsets && document !== r.plan.document && interactionTransformsOnly(r.plan, document)
        this.lastEnd = offsets ? [...offsets.values()].map(p => `${p.x},${p.y}`).join(';') : affine ? 'affine' : 'content-changed'
        r.active = r.live ? document !== r.plan.document && document.id === r.plan.document.id :
          !!offsets && [...offsets.values()].some(p => p.x !== 0 || p.y !== 0)
        if (offsets && !r.live && !this.retainedOffsetsReusable(r, offsets)) {
          if (r.tiles.length) this.promoteRetained(document)
          this.changed(); return
        }
        if (offsets) r.offsets = offsets
        const interruptedBitmapMove = !!offsets && !r.affine && this.overviewImagePose(r) &&
          (this.inlineDisabled || this.liveRunning || !!this.livePending)
        const canvasRelease = r.live && r.active && !!(offsets || affine) && this.needsCanvasTiles(r, document)
        const opticalRelease = canvasRelease || !!offsets && this.endedMove && this.usesCanonicalOpticalRelease(r)
        const retainOpticalPose = opticalRelease && !canvasRelease && import.meta.env.VITE_DESIGN_CANONICAL_TILE_POSE_SOURCE !== '0' &&
          import.meta.env.VITE_DESIGN_CANONICAL_TILE_SCISSOR !== '0'
        if((!opticalRelease||retainOpticalPose)&&!interruptedBitmapMove&&(!r.containedForeground||exactInnerShadowGesture(r))&&r.live&&r.active&&(offsets||affine)&&r.workerPoses&&this.sharedClient&&!this.liveRunning&&!this.livePending&&r.tiles[0]?.gpuTile){
          // Finish the gesture through the already compiled pose session.
          // The settled document lane will apply its own patch; it must not
          // wait behind a redundant whole-viewport interaction render. Both
          // translation and admitted affine poses are freshly native-compiled.
          this.latestCandidate=document;this.liveAuthored=document
          this.lastInput={sequence:++this.moves,at:performance.now()}
          if(this.poseLog.enabled&&endSequence!==undefined)this.poseActions.inherit(endSequence,this.moves)
          this.sharedClient.moveResidentInteraction(r.tiles[0].gpuTile,
            Object.fromEntries(r.plan.ids.map(id=>[id,projectedNode(document, id).transform])),this.lastInput,true)
          this.endedDocument = document
          this.holdReleasedDocument(r, document)
          if (!(import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && this.releasingForCommit)) this.changed()
          return
        }
        const contentRelease = this.props?.active && this.props.gestureKind === 'resize'
        const sketchTranslationRelease = this.props?.figmaBoardPreview === false && this.endedMove && !!offsets && !r.affine
        // A released reparented move already committed its final document to
        // ProgressiveSurface (channel 0). Abort any stale in-flight interaction
        // preview instead of launching another redundant live capture ahead of
        // the atomic exact viewport commit.
        const reparentedMoveRelease = this.endedMove && !r.affine &&
          (!!r.held || r.tiles.length === 0 || (!offsets && !affine && !this.samePoseTopology(r.plan, document)))
        if (this.sharedClient && r.live && (r.active || contentRelease) &&
            (opticalRelease || contentRelease || r.containedForeground || interruptedBitmapMove || sketchTranslationRelease || reparentedMoveRelease || offsets && !r.workerPoses || affine) &&
            this.viewport && this.props && this.sessionEpoch !== undefined && this.props.epoch === this.sessionEpoch &&
            document.id === r.plan.document.id && this.props.document.id === document.id &&
            this.sameIds(this.props.selection) && document.pages.some(page => page.id === r.plan.pageId) &&
            r.plan.ids.every(id => !!projectedNode(document, id))) {
          this.nextGeneration()
          // A released first capture has no useful successor in this lane.
          // Waiting for it to become tiled/complete first can enqueue an entire
          // old capture and a final capture ahead of the exact canvas repair.
          // Its private abort retains the physical request's completion fence;
          // empty residents remain unready and cannot certify any new pixels.
          this.livePending = this.liveRequested = undefined
          this.pending = undefined; this.pendingDensity = undefined
          this.holdReleasedDocument(r, document)
          // Only this explicit handoff carries the completed capture's chrome
          // across capture cancellation. Other generations cannot borrow it.
          if(r.overlayCapture)r.overlayCapture.handoffGeneration=this.generation
          this.endedDocument = document
          this.liveAuthored = document
          this.warming = false
          // r.active describes visible preview ownership, not permission to
          // enqueue more work. Hiding it here would jump back to old page pixels.
          r.active = !contentRelease || r.tiles.length > 0
          if (opticalRelease || contentRelease || r.containedForeground || interruptedBitmapMove || sketchTranslationRelease || reparentedMoveRelease || (affine && this.liveRunning)) {
            // Keep the completed preview visible while ordinary page tiles
            // repair the released document, without queuing another preview.
            if (r.tiles[0]?.gpuTile) this.sharedClient.stopResidentInteraction(r.tiles[0].gpuTile)
            this.inlineDisabled = true
          }
          this.changed()
          return
        }
        this.endedDocument = document
        if(r.live&&r.tiles[0]?.gpuTile){this.sharedClient?.stopResidentInteraction(r.tiles[0].gpuTile);this.inlineDisabled=true}
        if (r.live) {
          // The last accepted sample is already the released pose. Do not
          // convert and upload the image again before canvas repair.
          if (r.affine && this.shownPose(document) && !this.liveRunning && !this.livePending) { this.changed(); return }
          // A stale in-flight angle must not finish before the pose the user
          // actually released. Keep the current picture and render that pose.
          if (r.affine && r.active && this.yieldStaleAffineCapture(document)) { this.changed(); return }
          if (r.affine && r.active && this.liveRunning && this.liveRequested && this.poseMatches(this.liveRequested, document)) { this.changed(); return }
          if (r.active) this.renderLive(document)
          else { this.livePending = undefined; this.nextGeneration(); this.releaseClient() }
        }
        this.changed()
      },
    }
  }

  private overviewImagePose(resident: ResidentInteraction) {
    if (this.profile !== 'analytic' || !this.viewport || !this.sharedClient ||
        !allowsReducedSampling(this.qualityZoom) || resident.plan.ids.length !== 1) return false
    return isBitmapPoseLayer(projectedNode(resident.plan.document, resident.plan.ids[0]))
  }

  private waitForColdInnerShadowPose(resident: ResidentInteraction) {
    // The exact viewport already supplies the unmodified placement. Queuing
    // another authored capture here would put the first moved pose behind it.
    const viewport = this.viewport
    return import.meta.env.VITE_DESIGN_COLD_INNER_SHADOW_SCOPE !== '0' && !!viewport &&
      this.profile === 'analytic' && viewport.view.zoom >= 2 && exactInnerShadowGesture(resident) &&
      !resident.affine && !resident.tiles.length && this.settledViewportMatches(resident.plan.document, viewport.view)
  }

  private isColdOverviewVectorPose(resident: ResidentInteraction) {
    const viewport = this.viewport, id = resident.plan.ids[0]
    return import.meta.env.VITE_DESIGN_COLD_FIRST_MOVED_CAPTURE !== '0' &&
      this.profile === 'analytic' && this.backend === 'webgpu' &&
      !!this.sharedClient && !!viewport && viewport.view.zoom < 1 && resident.scale < 2 &&
      !resident.tiles.length && resident.shortTravelBounds?.has(id) === true && !resident.fixedBounds?.has(id) &&
      this.usesCanonicalOpticalRelease(resident) && this.settledViewportMatches(resident.plan.document, viewport.view)
  }

  // The preview filter window and glyph coverage can differ from the
  // canvas lattice used by undo. Test the latest input before commit and
  // the actual document afterwards, including moves of pre-rotated text.
  private needsCanvasTiles(r: ResidentInteraction, document: DesignDocument, transform?: Matrix) {
    if (r.plan.ids.length !== 1) return false
    const id = r.plan.ids[0], node = projectedNode(document, id)
    if (isOffAxisText(node && transform ? { kind: node.kind, transform } : node)) return true
    const original = document === r.plan.document ? node : projectedNode(r.plan.document, id)
    return this.profile === 'analytic' && desktopBridge()?.platform === 'win32' &&
      original?.effects.some(fx => fx.visible && fx.kind === 'background-blur')
  }

  private usesCanonicalOpticalRelease(resident: ResidentInteraction) {
    if (import.meta.env.VITE_DESIGN_CANONICAL_OPTICAL_DAMAGE === '0' || this.profile !== 'analytic' ||
        resident.affine || resident.plan.ids.length !== 1 || !resident.foregroundExclusions?.length) return false
    const layer = projectedNode(resident.plan.document, resident.plan.ids[0])
    return layer?.kind === 'vector' && !layer.children.length && layer.effects.every(effect => !effect.visible)
  }

  private retainedOffsetsReusable(r: ResidentInteraction, offsets: Map<string, { x: number; y: number }>) {
    if (r.plan.aboveBackdropExclusions?.length && r.plan.movingBounds) {
      const id = r.plan.ids[0]
      const local = offsets.get(id), parent = r.parentLinear?.get(id)
      const dx = local && parent ? parent[0] * local.x + parent[2] * local.y : local?.x ?? 0
      const dy = local && parent ? parent[1] * local.x + parent[3] * local.y : local?.y ?? 0
      const mb = r.plan.movingBounds
      const moved = { x: mb.x + dx, y: mb.y + dy, width: mb.width, height: mb.height }
      if (r.plan.aboveBackdropExclusions.some(ex =>
          moved.x < ex.x + ex.width && ex.x < moved.x + moved.width &&
          moved.y < ex.y + ex.height && ex.y < moved.y + moved.height)) return false
    }
    if (allowsReducedSampling(this.qualityZoom)) return true
    // Sibling-interval and nested-split bitmaps already isolate the moving
    // layer. Translating that one texture keeps the authored stack on
    // fractional pointer samples instead of waiting for another full capture.
    if (r.plan.layers.some(layer => (layer.interval || layer.nestedSplit) && layer.moving)) return true
    if(this.desktopRetainedTranslation(r))return true
    return r.plan.layers.every((layer, index) => {
      const local = layer.moving && offsets.get(layer.moving), parent=layer.moving && r.parentLinear?.get(layer.moving)
      const offset=local&&parent ? {x:parent[0]*local.x+parent[2]*local.y,y:parent[1]*local.x+parent[3]*local.y} : local
      const scale = r.tiles[index]?.zoom ?? r.scale
      return !offset || [offset.x * scale, offset.y * scale].every(Number.isSafeInteger)
    })
  }

  private desktopRetainedTranslation(r:ResidentInteraction){
    // Independent root intervals already preserve clipping, masks, effects
    // and linear-light order. Move their full-density pixels with the current
    // pointer pose, including fractional device pixels. This is a transient
    // interaction frame; the committed document still requires native-phase
    // page tiles. Re-rasterizing every fractional pointer position starved
    // this presentation even though the isolated content did not change.
    return import.meta.env.VITE_DESIGN_RETAINED_TRANSLATION!=='0'&&this.allowIdleWarm&&!!this.sharedClient&&
      (this.profile==='figmaSubpixel'||(this.profile==='analytic'&&this.qualityZoom<8))&&!r.live&&!r.affine&&r.plan.layers.length>0&&
      (r.tiles.length===0||r.tiles.length===r.plan.layers.length)
  }

  private promoteRetained(document: DesignDocument) {
    const r = this.resident
    if (!r || r.live || !r.tiles.length) return
    // A fractional translation changes coverage phase. Keep the last complete
    // isolated layers until the kernel publishes a freshly rasterized pose;
    // do not snap the pointer or translate old antialiasing samples instead.
    r.displayedOffsets = new Map(r.offsets)
    r.live = true; r.retainedFallback = true
    if (this.viewport) {
      // Retained pixels keep their own tile.zoom after a camera change. New
      // native poses must instead use the current viewport density: using a
      // previous 32x capture to raster the wider 1x view wastes up to 1024x
      // the pixel work and can reject an otherwise ordinary rotation.
      r.scale = this.viewport.view.zoom * this.viewport.dpr
      r.requestedScale = r.scale; r.captureBounds = undefined
    }
    this.liveAuthored = this.latestPatch?.document || this.props?.document
    this.renderLive(document)
  }

  private foregroundSafeFor(r:ResidentInteraction,transforms:Readonly<Record<string,Matrix>>,offsets:ReturnType<typeof interactionOffsets>) {
    if(r.foregroundExclusions&&r.affine&&import.meta.env.VITE_DESIGN_GUARDED_ROTATION_CAPTURE!=='0')
      return !!rigidInteractionCapture(r.plan,transforms,r.rootBounds,r.localizedBounds,r.fixedBounds,r.parentMatrices,r.scale,r.foregroundExclusions)
    const preciseSweep = import.meta.env.VITE_DESIGN_CANONICAL_VECTOR_DIAGONAL_SWEEP !== '0' &&
      r.scale < 2 && this.usesCanonicalOpticalRelease(r)
    return guardedForegroundSafe(r.foregroundExclusions,r.rootBounds,r.plan.ids,offsets,r.parentLinear,r.scale,preciseSweep)
  }

  private readonly planSelections = new WeakMap<InteractionPlan, ReadonlySet<string>>()
  private selectionIds(plan: InteractionPlan) {
    let ids=this.planSelections.get(plan)
    if(!ids){ids=new Set(plan.ids);this.planSelections.set(plan,ids)}
    return ids
  }
  private sameIds(ids: string[], countOverlayWork=false) {
    const plan=this.resident?.plan
    if(!plan||ids.length!==plan.ids.length||new Set(ids).size!==ids.length)return false
    const selected=this.selectionIds(plan)
    return ids.every(id=>{if(countOverlayWork)this.overlayWork.ownerMembershipChecks++;return selected.has(id)})
  }
  private readonly overlayWork = { geometryChecks:0, snapshotCopies:0, snapshotReuses:0, ownerMembershipChecks:0 }
  get overlayCaptureDiagnostics(){return {...this.overlayWork}}
  private overlayGeometryValid(plan:InteractionPlan,document:DesignDocument){
    this.overlayWork.geometryChecks++
    return interactionTransformsOnly(plan,document)
  }

  private useClippedPoseStartup(resident: ResidentInteraction) {
    const viewport = this.viewport
    if (!viewport || resident.containedForeground || allowsReducedSampling(viewport.view.zoom)) return false
    const width = Math.ceil(viewport.width * viewport.dpr), height = Math.ceil(viewport.height * viewport.dpr)
    return resident.clippedViewportRevision === this.viewportRevision &&
      this.profile === 'analytic' && this.backend === 'webgpu' && !!this.sharedClient &&
      width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 8_388_608 &&
      import.meta.env.VITE_DESIGN_CLIPPED_POSE_AHEAD !== '0'
  }

  private captureMoveOverlay(document:DesignDocument,resident:ResidentInteraction,planOffsets:ReturnType<typeof interactionOffsets>) {
    const source=this.overlaySource,ids=resident.plan.ids,commands=source?.commands,owners=commands?.selection?.owners
    // Freeze chrome with the consumed capture input, before awaiting the GPU.
    // Uniform translation preserves local bounds/size labels. Affine AABBs,
    // measured distances and dependency edits require their own Canvas snapshot.
    if(!source||!source.uiIdentity||!commands||resident.affine||!ids.length||commands.measurements?.length||
        !owners||owners.length!==ids.length||new Set(owners).size!==owners.length||owners.some(id=>!this.selectionIds(resident.plan).has(id))||
        source.document!==this.props?.document||source.epoch!==this.sessionEpoch)return
    if(source.document!==document&&!interactionTransformsOnly(resident.plan,source.document))return
    const offsets=source.document===resident.plan.document?planOffsets:
      interactionOffsets({...resident.plan,document:source.document},document)
    if(!offsets)return
    const worldOffsets=new Map<string,{x:number;y:number}>()
    let uniform:{x:number;y:number}|undefined
    for(const id of ids){
      const local=offsets.get(id),parent=resident.parentLinear?.get(id)||[1,0,0,1]
      if(!local)return
      const offset={x:parent[0]*local.x+parent[2]*local.y,y:parent[1]*local.x+parent[3]*local.y}
      if(!Number.isFinite(offset.x)||!Number.isFinite(offset.y))return
      if(!uniform)uniform=offset
      else if(Math.abs(offset.x-uniform.x)>1e-6||Math.abs(offset.y-uniform.y)>1e-6)return
      worldOffsets.set(id,offset)
    }
    const original=structuredClone(commands)
    const snapshot=translateOverlay(original,worldOffsets)
    snapshot.transforms=Object.fromEntries(ids.map(id=>[id,[...projectedNode(document, id).transform] as Matrix]))
    this.overlayWork.snapshotCopies++
    const projected = {uiIdentity:source.uiIdentity,sourceCommands:commands,commands:snapshot}
    // The fixed native slot already knows the absolute compiled pose. Keep
    // its chrome on the original authored basis through every later sample.
    const authored = this.useClippedPoseStartup(resident) && source.document === resident.plan.document
      ? {...projected,commands:original} : undefined
    return {projected,authored}
  }

  private cancelIdleWarmTimer() {
    if (this.idleWarmTimer !== undefined) clearTimeout(this.idleWarmTimer)
    this.idleWarmTimer = undefined; this.idleWarmWaiting = undefined
  }
  private sameIdleWarmContext(context: IdleWarmContext, props: InteractionProps | undefined,
    pageId: string, profile: KernelOptions['rasterProfile'], backend: BackendPreference | undefined) {
    const viewport = this.viewport
    return !this.disposed && !!props && !!viewport && this.resident === context.resident &&
      this.generation === context.generation && this.viewportRevision === context.viewportRevision &&
      props.document === context.document && props.epoch === context.epoch && pageId === context.pageId &&
      profile === context.profile && backend === context.backend &&
      props.selection.length === context.ids.length && props.selection.every((id, i) => id === context.ids[i]) &&
      viewport.view.x === context.view.x && viewport.view.y === context.view.y && viewport.view.zoom === context.view.zoom &&
      viewport.width === context.width && viewport.height === context.height && viewport.dpr === context.dpr
  }
  private scheduleIdleWarm() {
    const props = this.props, resident = this.resident, viewport = this.viewport
    const mask = resident?.maskedRotationBounds
    const warmMask = !!mask && !!viewport && !allowsReducedSampling(viewport.view.zoom) &&
      (mask.width + 64) * (mask.height + 64) * (viewport.view.zoom * viewport.dpr) ** 2 <= 1_048_576
    const legacyWarm = this.allowIdleWarm && import.meta.env.VITE_DESIGN_NESTED_IDLE_WARM === '1' &&
      this.profile === 'figmaSubpixel'
    const warmClipped = (props?.retainedBoardStandby || import.meta.env.VITE_DESIGN_CLIPPED_IDLE_CAPTURE === '1') &&
      !!props?.clippedBoardHandoff && !!resident && this.useClippedPoseStartup(resident)
    const warmAnalytic = import.meta.env.VITE_DESIGN_ANALYTIC_POSE_DEMAND !== '0' && this.allowIdleWarm &&
      this.profile === 'analytic' && !!viewport && !!resident && !resident.affine &&
      exactInnerShadowGesture(resident) && viewport.view.zoom >= 2 && !props?.navigating &&
      (import.meta.env.VITE_DESIGN_COLD_INNER_SHADOW_SCOPE === '0' || this.focusStandbyRequested)
    const selected = resident && projectedNode(resident.plan.document, resident.plan.ids[0])
    const presented = this.presentedOverview
    const overviewReady = import.meta.env.VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT !== '1' ||
      !!presented && !!viewport && !!props && presented.document === props.document &&
      presented.pageId === resident?.plan.pageId && presented.epoch === props.epoch &&
      presented.view.x === viewport.view.x && presented.view.y === viewport.view.y &&
      presented.view.zoom === viewport.view.zoom && presented.width === viewport.width &&
      presented.height === viewport.height && presented.dpr === viewport.dpr
    const warmOverviewLeaf = ((overviewReady && selected?.kind === 'vector' &&
        isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_VECTOR_SELECTION_WARM')) ||
      (selected?.kind === 'text' && isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_TEXT_SELECTION_WARM'))) && this.allowIdleWarm &&
      this.profile === 'analytic' && !!viewport && viewport.view.zoom*viewport.dpr < 2 && !!resident &&
      !resident.affine && resident.plan.ids.length === 1 && resident.shortTravelBounds?.has(resident.plan.ids[0]) &&
      selected.effects.every(effect=>!effect.visible) && !props?.navigating &&
      this.settledViewportMatches(resident.plan.document,viewport.view)
    // Prepare the existing exact worker capture once for a selected nested
    // layer on Windows. The ordinary context and viewport guards below own
    // cancellation, including a gesture that arrives before the timer.
    // Even below 2x a Sketch backdrop can retain a cropped idle capture.
    // Let the committed canvas own its pixels regardless of input timing.
    const windowsSelection = this.allowIdleWarm && this.profile === 'analytic' && viewport && resident &&
      !resident.affine && resident.plan.ids.length === 1 && !props?.navigating &&
      selected && !(props?.figmaBoardPreview === false &&
        selected.effects.some(effect => effect.visible && effect.kind === 'background-blur')) &&
      (selected.children.length > 0 || selected.effects.some(effect => effect.visible &&
        (effect.kind === 'background-blur' || effect.kind === 'gaussian-blur'))) &&
      viewport.width * viewport.height * viewport.dpr ** 2 <= 4_194_304 &&
      desktopBridge()?.platform === 'win32' && this.settledViewportMatches(resident.plan.document, viewport.view)
    if ((!warmMask && !legacyWarm && !warmClipped && !warmAnalytic && !warmOverviewLeaf && !windowsSelection) || !this.sharedClient || this.backend !== 'webgpu' && this.backend !== 'auto' ||
        !props || !resident?.live || !viewport || this.disposed ||
        props.active || resident.active || this.handoff || this.error || this.liveRunning || this.livePending ||
        (!warmAnalytic && this.lastSettledDocument !== props.document) || resident.plan.document !== props.document ||
        this.sessionEpoch !== props.epoch || !this.sameIds(props.selection) ||
        resident.tiles.length > 0 && !this.inlineDisabled) return
    const page = props.document.pages.find(page => page.id === resident.plan.pageId)
    if (!page || !props.selection.length ||
        (warmClipped ? props.selection.length !== 1 || !page.children.includes(props.selection[0]) :
          props.selection.some(id => page.children.includes(id)))) return
    const same = (context: IdleWarmContext | undefined) => !!context &&
      this.sameIdleWarmContext(context, props, resident.plan.pageId, this.profile, this.backend)
    if (same(this.idleWarmWaiting) || same(this.idleWarmAttempt)) return
    this.cancelIdleWarmTimer()
    const context: IdleWarmContext = { resident, document: props.document, pageId: resident.plan.pageId,
      ids: [...props.selection], epoch: props.epoch, generation: this.generation, viewportRevision: this.viewportRevision,
      view: { ...viewport.view }, width: viewport.width, height: viewport.height, dpr: viewport.dpr,
      profile: this.profile, backend: this.backend, ...(warmAnalytic ? { prepareBeforeFrame: true } : {}) }
    this.idleWarmWaiting = context
    this.idleWarmTimer = setTimeout(() => {
      if (this.idleWarmWaiting !== context) return
      this.idleWarmTimer = undefined; this.idleWarmWaiting = undefined
      if (!this.sameIdleWarmContext(context, this.props, context.pageId, this.profile, this.backend) ||
          (!context.prepareBeforeFrame && this.lastSettledDocument !== context.document) ||
          this.props!.active || this.props!.navigating || resident.active ||
          this.liveRunning || this.livePending || this.handoff || this.error ||
          resident.tiles.length > 0 && !this.inlineDisabled) return
      // One attempt per stable context, including failures. This moves work to
      // an idle moment; it neither removes GPU work nor acknowledges an input.
      if (warmMask && this.settledViewportMatches(context.document, context.view)) {
        resident.affine = true
        resident.maskWarmOnly = true
      }
      else if (!legacyWarm && !context.prepareBeforeFrame &&
          !((warmClipped || warmAnalytic || warmOverviewLeaf || windowsSelection) && this.settledViewportMatches(context.document, context.view))) return
      this.idleWarmAttempt = context; this.idleWarmCapture = context; this.idleWarmFailed = undefined
      this.renderLive(context.document)
    }, warmAnalytic || warmOverviewLeaf || windowsSelection ? 0 : 150)
  }

  acknowledgeOverview(acknowledged: NonNullable<InteractionRenderer['presentedOverview']>) {
    if (import.meta.env.VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT !== '1' ||
        !this.viewport || this.viewport.view.zoom * this.viewport.dpr >= 2) return
    this.presentedOverview = acknowledged
    this.scheduleIdleWarm()
  }

  prepare(props: InteractionProps | undefined, pageId: string, view: CanvasCamera, dpr: number,
    profile: KernelOptions['rasterProfile'], backend: BackendPreference, settledDocument?: DesignDocument,
    size?: { width: number; height: number }, overlay?: SurfaceProps['overlay']) {
    const previous = this.presentedOverview
    if (previous && (!props || view.zoom * dpr >= 2 || previous.document.id !== props.document.id ||
        previous.pageId !== pageId || previous.epoch !== props.epoch)) this.presentedOverview = undefined
    const standby = this.viewportStandbyProps(props,pageId,view,dpr,profile,backend,settledDocument,size)
    this.focusStandbyRequested = standby !== props
    props = standby
    this.prepareCurrent(props,pageId,view,dpr,profile,backend,settledDocument,size,overlay)
    if (this.resident && props && !props.active && settledDocument === props.document) this.resident.repairBounds = undefined
    // Selection/capture replacement can close residents without replacing the
    // complete page. Publish this proof only after the new context is installed.
    if(props&&size&&this.props===props&&settledDocument===props.document){
      this.settledViewport={document:settledDocument,pageId,epoch:props.epoch,
        view:{...view},dpr,...size,profile,backend}
      // The exact settle proof becomes current during this prepare. Without a
      // fresh evaluation here a leaf warm would wait for an unrelated later
      // React prepare (or overview acknowledgement) before it can be scheduled.
      this.scheduleIdleWarm()
    }
  }
  /** While a high-density frame is already refining, prepare one local pose
   * at its focus. Selection and presentation still belong to real inputs. */
  private viewportStandbyProps(props: InteractionProps | undefined, pageId: string, view: CanvasCamera, dpr: number,
    profile: KernelOptions['rasterProfile'], backend: BackendPreference, settledDocument?: DesignDocument,
    size?: { width: number; height: number }) {
    if (!isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_VIEWPORT_POSE_WARM') ||
        !this.allowIdleWarm || !this.sharedClient || !props || props.active || props.selection.length ||
        props.navigating || !size || profile !== 'analytic' || backend !== 'webgpu' || view.zoom < 2)
      return props
    const old = this.viewportStandby
    if (old && old.document === props.document && old.pageId === pageId && old.epoch === props.epoch &&
        old.view.x === view.x && old.view.y === view.y && old.view.zoom === view.zoom &&
        old.dpr === dpr && old.width === size.width && old.height === size.height)
      return old.id ? { ...props, selection:[old.id] } : props
    if (settledDocument === props.document && this.resident) {
      const ready = this.resident
      if (ready.active || ready.held || ready.affine || this.inlineDisabled || this.handoff ||
          !ready.workerPoses || !ready.tiles[0]?.gpuTile || ready.plan.document !== props.document ||
          ready.plan.pageId !== pageId || !exactInnerShadowGesture(ready) ||
          !this.settledViewportMatches(props.document,view)) return props
      const id=ready.plan.ids[0], transform=projectedNode(props.document, id).transform
      if (!ready.displayedTransforms?.[id]?.every((value,i)=>Object.is(value,transform[i]))) return props
      this.viewportStandby={ document:props.document, pageId, epoch:props.epoch, view:{...view}, dpr,...size,id }
      return { ...props, selection:[id] }
    }

    const entries = props.scene?.entriesFor(props.document,pageId,props.epoch) ?? scene(props.document,pageId)
    const focusX = (size.width/2-view.x)/view.zoom, focusY = (size.height/2-view.y)/view.zoom
    const radius = 80/view.zoom
    const density = view.zoom*dpr
    const nearby = entries.flatMap(entry => {
      const b=entry.bounds, node=projectedNode(props.document, entry.id)
      if (!entry.ancestors.length || entry.hidden || entry.locked || !isInnerShadowFill(node) ||
          b.width <= 0 || b.height <= 0 || Math.max(b.width,b.height)*density > 384)
        return []
      const distance=Math.hypot(b.x+b.width/2-focusX,b.y+b.height/2-focusY)
      return distance <= radius ? [{ id:entry.id, distance }] : []
    }).sort((a,b)=>a.distance-b.distance)
    const matched=nearby.slice(0,4).find(({id})=>buildInteractionDependencyScope(
      props.document,pageId,entries,[id],{zoom:view.zoom,dpr,allowFixedBackdrop:false}).containedForeground)
    const id=matched?.id
    this.viewportStandby={document:props.document,pageId,epoch:props.epoch,view:{...view},dpr,...size,id}
    return id ? { ...props, selection:[id] } : props
  }
  private prepareCurrent(props: InteractionProps | undefined, pageId: string, view: CanvasCamera, dpr: number,
    profile: KernelOptions['rasterProfile'], backend: BackendPreference, settledDocument?: DesignDocument,
    size?: { width: number; height: number }, overlay?: SurfaceProps['overlay']) {
    this.overlaySource=overlay&&props&&overlay.document===props.document&&overlay.pageId===pageId&&overlay.epoch===props.epoch?overlay:undefined
    const previousViewport = this.viewport
    this.viewport = size ? { view, dpr, ...size } : undefined
    this.qualityZoom = view.zoom
    const cameraChanged = !!size && (!previousViewport || previousViewport.view.zoom !== view.zoom ||
      previousViewport.view.x !== view.x || previousViewport.view.y !== view.y || previousViewport.dpr !== dpr ||
      previousViewport.width !== size.width || previousViewport.height !== size.height)
    if (cameraChanged) this.viewportRevision++
    // A historical ready camera is not proof that its exact pixels survived
    // navigation/eviction. Only a gesture that actually began on a complete
    // current page may keep suspending its background work.
    if(this.resident&&(cameraChanged||!props?.active&&(!this.resident.active||this.endedDocument===props?.document)&&
        settledDocument!==props?.document))this.resident.inputPriority=false
    const navigationPriority=import.meta.env.VITE_DESIGN_NAVIGATION_CAPTURE_PRIORITY==='1'&&!!this.sharedClient&&!!size
    if(navigationPriority&&(props?.navigating||cameraChanged&&previousViewport))this.lastNavigationAt=performance.now()
    this.lastSettledDocument = settledDocument
    if (this.sharedClient && size && this.warming && this.pending && this.resident && !this.resident.live &&
        !props?.active && (!this.resident.active || !!props && this.endedDocument === props.document) &&
        (cameraChanged || settledDocument !== props?.document)) {
      // Isolated root-layer captures are optional while no gesture owns them.
      // Unlike live captures, the old density-wait path could keep encoding a
      // stale warm-up ahead of a new exact canvas plan. Revoke only this owner's
      // signal: accepted document mutations and already submitted GPU resources
      // still complete through the worker's existing cancellation boundary.
      // A matched end() snapshot retires input ownership even while r.active
      // keeps the last complete pose visible; imperative apply() clears it.
      this.nextGeneration()
      this.pending = undefined; this.pendingDensity = undefined; this.warming = false
      // Completed layers remain reusable. An empty, cancelled plan must not hit
      // the same-document fast return and strand the next real pointer input.
      if (!this.resident.tiles.length) this.closeResidents()
    }
    const idleWarm = this.idleWarmCapture || this.idleWarmWaiting
    if (idleWarm && (!this.sameIdleWarmContext(idleWarm, props, pageId, profile, backend) ||
        !props?.active && !this.resident?.active && !idleWarm.prepareBeforeFrame && settledDocument !== idleWarm.document)) {
      const capture = this.idleWarmCapture
      this.cancelIdleWarmTimer()
      if (capture) {
        this.nextGeneration()
        this.livePending = this.liveRequested = undefined
        this.pending = undefined; this.pendingDensity = undefined
        this.liveCancelled = this.liveDeferred = true
      }
    } else if (props?.active) {
      this.cancelIdleWarmTimer(); this.idleWarmCapture = undefined
    }
    if (cameraChanged && this.resident?.live) {
      if (this.liveRunning || this.livePending) {
        // Active captures have the same camera ownership as idle ones. A
        // completed old crop cannot replace the current pose after zoom/pan.
        // Keep completed pixels while this owner's obsolete work unwinds.
        this.nextGeneration()
        this.livePending = this.liveRequested = undefined
        this.pending = undefined; this.pendingDensity = undefined
        this.liveCancelled = true
      }
      if(this.resident.tiles[0]?.gpuTile)this.sharedClient?.stopResidentInteraction(this.resident.tiles[0].gpuTile)
      this.inlineDisabled=true
      this.resident.captureBounds = undefined
      this.resident.scale = view.zoom * dpr
      this.liveRequested = undefined
    }
    if (!!this.props?.retainedBoardStandby !== !!props?.retainedBoardStandby && this.resident) {
      this.nextGeneration()
      this.closeResidents()
      this.pending = undefined; this.pendingDensity = undefined; this.warming = false
    }
    if (this.props?.control !== props?.control && this.props?.control.current === this.control) this.props.control.current = null
    if (this.props?.document !== props?.document) { this.clearPoseFeedback(2); this.retireRecovery(); this.sourceOrder++ }
    const previousFloor=this.completePageOrder
    if (props && settledDocument === props.document) this.completePageOrder = this.sourceOrder
    this.props = props
    if(previousFloor!==this.completePageOrder)this.traceHandoff(2,0)
    if (props) props.control.current = this.control
    if (this.disposed) return
    if (!props) {
      this.nextGeneration(); this.releaseClient(); this.pending = undefined; this.pendingDensity = undefined
      this.closeResidents(); this.warming = false; return
    }
    if (this.sessionEpoch !== props.epoch) {
      this.nextGeneration(); this.releaseClient(); this.pending = undefined; this.pendingDensity = undefined
      this.closeResidents(); this.error = ''; this.sessionEpoch = props.epoch
    }
    if (this.failedGesture) {
      // React updates from ordinary editor.preview must not reclaim the same
      // failed gesture and reapply its retained native pose. Retry only after
      // the gesture ends or its selection/session ownership changes.
      if (props.active && this.resident?.plan.pageId === pageId && this.sameIds(props.selection)) return
      this.failedGesture = false
      this.pending = undefined; this.pendingDensity = undefined
      this.closeResidents(); this.error = ''
    }
    const idle = this.resident
    if(import.meta.env.VITE_DESIGN_NEUTRAL_PAGE_GROUP==='1'&&this.allowIdleWarm&&this.sharedClient&&size&&
        idle?.live&&!props.active&&!idle.active&&!this.handoff&&!this.error&&!this.liveRunning&&!this.livePending&&
        settledDocument===props.document&&idle.plan.document===props.document&&idle.plan.pageId===pageId&&this.sameIds(props.selection)&&
        profile==='figmaSubpixel'&&profile===this.profile&&backend===this.backend&&(backend==='webgpu'||backend==='auto')){
      let cached=this.neutralPageCandidates.get(idle)
      if(cached?.viewportRevision!==this.viewportRevision){
        const pad=128/view.zoom,capture={x:-view.x/view.zoom-pad,y:-view.y/view.zoom-pad,
          width:size.width/view.zoom+2*pad,height:size.height/view.zoom+2*pad}
        let plan=this.layerPlanner.plan(props.document,pageId,props.selection,capture,
          {neutralPageGroup:true,scene:props.scene,epoch:props.epoch})
        if(plan&&!this.layersFit(plan,view.zoom,dpr))plan=null
        cached={viewportRevision:this.viewportRevision,plan};this.neutralPageCandidates.set(idle,cached)
      }
      if(cached.plan){
        // A temporary live lease installed before canvas readiness must not
        // permanently suppress an eligible independent capture. Promotion is
        // idle-only: the exact page is visible, and no gesture or handoff owns
        // the old pixels. The existing owner-scoped cancellation retires it.
        this.nextGeneration();this.pending=undefined;this.pendingDensity=undefined
        this.livePending=this.liveRequested=undefined;this.closeResidents();this.warming=false
      }
    }
    let r = this.resident
    const key = props.selection.join(',')
    const samePolicy = profile === this.profile && backend === this.backend
    const releasedViewport = !!r && !cameraChanged && !props.navigating && r.plan.pageId === pageId &&
      this.sameIds(props.selection) && samePolicy && !!this.viewport && props.epoch === this.sessionEpoch
    if (r && this.suppressReleasedPose && releasedViewport && !r.active && !props.active &&
        props.document === this.releasedPoseDocument) {
      this.suppressReleasedPose = false
      r.active = true
      this.endedDocument = props.document
      this.endedMove = true
      this.holdReleasedDocument(r, props.document)
      this.handoffCommitUnseen = false
      return
    }
    const handoff = this.handoff
    if (handoff) {
      // end() can run synchronously before React publishes the final document.
      // Keep the fence for that first stale props pass and after the committed
      // frame has already settled (!r.active, preserving the warm pose session
      // across ordinary undo). An unsettled active pose returning to
      // previousDocument is a fast undo and must drop the released pose now.
      if ((this.handoffCommitUnseen || (handoff.settled && !r?.active)) &&
          props.document === handoff.previousDocument && props.document !== handoff.document &&
          props.epoch === handoff.epoch && r === handoff.resident && r.plan.pageId === pageId &&
          this.sameIds(props.selection) && samePolicy && !!this.viewport && !cameraChanged &&
          this.viewportRevision === handoff.viewportRevision) {
        const leaf = r.plan.ids.length === 1 && projectedNode(props.document, r.plan.ids[0])
        const restoredLeaf = leaf &&
          ((leaf.kind === 'vector' && isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_VECTOR_SELECTION_WARM')) ||
            (leaf.kind === 'text' && isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_TEXT_SELECTION_WARM'))) &&
          handoff.settled && settledDocument === props.document && !props.active &&
          r.shortTravelBounds?.has(leaf.id) &&
          leaf.effects.every(effect => !effect.visible) && profile === 'analytic' && view.zoom*dpr < 2
        if (!restoredLeaf) return
        // Undo can restore the exact object reference that preceded commit.
        // Once the committed frame has settled, that reference represents a
        // new gesture base, and its warmed native crop needs a fresh origin.
        this.nextGeneration()
        this.closeResidents()
        this.pending = undefined
        this.pendingDensity = undefined
        this.livePending = this.liveRequested = undefined
        r = undefined
      }
      const sameHandoff = !!r && r === handoff.resident && props.document === handoff.document &&
        props.epoch === handoff.epoch && r.plan.pageId === pageId && this.sameIds(props.selection) &&
        !!this.viewport && samePolicy && !cameraChanged && this.viewportRevision === handoff.viewportRevision
      if (r && sameHandoff) {
        this.handoffCommitUnseen = false
        // ProgressiveSurface supplies fullPlanReady here. Waiting for a later
        // presentation ACK would keep the interaction layer covering that frame.
        if (settledDocument === props.document) {
          handoff.settled = true
          if (r.active) {
            r.active = false
            this.suppressReleasedPose = false
            this.releasedPoseDocument = undefined
            props.onReady()
          }
        }
        // Retain the ownership fence across idle React updates, even after
        // preview retirement. A real apply(), changed authored snapshot or
        // context revokes it; an active no-op click alone needs no recapture.
        return
      }
      this.handoff = undefined
      this.endedDocument = undefined
      this.endedMove = false
      this.handoffCommitUnseen = false
      if (r && releasedViewport && !props.active && r === handoff.resident &&
          this.viewportRevision === handoff.viewportRevision) {
        if (r.active) {
          this.suppressReleasedPose = true
          this.releasedPoseDocument = handoff.document
          r.active = false
          if (this.lastInput.sequence > this.lastPresentedInput.sequence)
            this.lastPresentedInput = { ...this.lastPresentedInput, sequence: this.lastInput.sequence }
          props.onReady()
        }
        if (!(r.live && this.inlineDisabled && settledDocument === props.document)) return
      }
    }
    if (!props.active && (props.navigating || cameraChanged) && samePolicy && r?.live &&
        r.plan.pageId === pageId && r.plan.document.id === props.document.id && this.sameIds(props.selection)) {
      // A release handoff may keep r.active solely to retain visible pixels.
      // It is not an object gesture and must not recapture every new camera.
      this.cancelIdleWarmTimer(); this.liveDeferred = true
      return
    }
    if(navigationPriority&&!props.active&&(!r?.active||this.endedDocument===props.document)&&
        (props.navigating||performance.now()-this.lastNavigationAt<100)){
      // A cached exact viewport may be ready between wheel samples. That does
      // not make speculative selection capture current visible work. Wait for
      // a quiet camera, retaining completed layers and their source identity.
      this.cancelIdleWarmTimer()
      this.navigationWarmRequest=[props,pageId,view,dpr,profile,backend,settledDocument,size]
      if(this.navigationWarmTimer===undefined){
        const generation=this.generation
        this.navigationWarmTimer=setTimeout(()=>{
          this.navigationWarmTimer=undefined
          const request=this.navigationWarmRequest;this.navigationWarmRequest=undefined
          if(this.disposed||generation!==this.generation||!this.props||this.props.active||!request)return
          this.prepare(...request)
        },Math.max(16,100-(performance.now()-this.lastNavigationAt)))
      }
      return
    }
    if (r?.live && !r.deferredRetained && (this.liveCancelled || this.liveDeferred) && props.active && samePolicy && r.plan.pageId === pageId &&
        props.document.id === r.plan.document.id && this.sameIds(props.selection)) {
      // A deferred or cancelled capture has no reusable pixels even when its authored
      // object and density are unchanged. Retry for an active gesture before
      // same-document reuse can hide the interruption. Idle camera preparation
      // must leave the queue to the exact canvas instead of warming a full view.
      r.active = true
      this.liveAuthored = props.document
      const candidate = this.latestPatch?.document === props.document ? this.candidateDocument() : undefined
      // The exact canvas already covers the authored pose. Defer the native
      // capture until a valid pointer sample.
      if (!candidate && (this.waitForColdInnerShadowPose(r) ||
          props.gestureKind === 'move' && this.isColdOverviewVectorPose(r))) return
      this.renderLive(candidate || props.document)
      return
    }
    // Normal/high zoom cannot keep a drag bitmap upscaled by up to 25% after
    // the camera settles. Only the explicitly reduced low-zoom tier retains
    // hysteresis; native tiers refresh whenever their real sampled density
    // falls below the current camera/DPR requirement.
    const requestedScale = view.zoom * dpr
    const needsDensity = !!r && !r.live && requestedScale > (allowsReducedSampling(view.zoom)
      ? (r.requestedScale || r.scale) * 1.25 : r.scale)
    if (!needsDensity) this.pendingDensity = undefined
    const viewport = size ? { x: -view.x / view.zoom, y: -view.y / view.zoom,
      width: size.width / view.zoom, height: size.height / view.zoom } : undefined
    const capture = r?.plan.viewport
    const needsViewport = !!capture && !!viewport && (viewport.x < capture.x || viewport.y < capture.y ||
      viewport.x + viewport.width > capture.x + capture.width || viewport.y + viewport.height > capture.y + capture.height)
    if (r?.live && r.deferredRetained && props.active && !r.tiles.length && samePolicy &&
        r.plan.pageId === pageId && this.sameIds(props.selection) && r.plan.document === props.document) {
      r = undefined
    }
    if (r && samePolicy && r.plan.pageId === pageId && this.sameIds(props.selection)) {
      if(props.active&&props.document.id===r.plan.document.id&&!this.samePoseTopology(r.plan,props.document)){
        // A structural pointer preview needs a fresh pose owner immediately.
        // A full-scene capture stays at its old placement: those pixels include
        // every sibling, so a new parent matrix would move the whole stack.
        // A sibling-interval bitmap is only the moving layer. Translate that
        // sprite to the new world position and slot while the exact capture
        // is still pending.
        const held=r.held||{plan:r.plan,offsets:r.live?r.displayedOffsets:r.offsets,parentLinear:r.parentLinear,visibleBounds:r.visibleBounds,blend:!r.live||!!r.retainedFallback,
          capture:r.overlayCapture,workerPoses:!!r.workerPoses,viewportRevision:this.viewportRevision}
        const entries=props.scene?.entriesFor(props.document,pageId,props.epoch)??scene(props.document,pageId)
        if (held.blend) {
          const shift = siblingIntervalShift(held.plan, props.document, undefined, entries)
          const moving = held.plan.layers.find(layer => (layer.interval || layer.nestedSplit) && layer.moving)?.moving
          const clip = moving && shift ? siblingIntervalClip(props.document, pageId, moving, entries) : undefined
          if (shift && moving && clip !== undefined) {
            held.worldShift = shift
            held.clip = clip
            held.layerOrder = siblingIntervalOrder(held.plan, props.document, entries)
          } else {
            held.worldShift = undefined
            held.clip = undefined
            held.layerOrder = undefined
          }
        }
        // When a captured sibling-interval / nested-split sprite cleanly tracks
        // the reparented world position, clip, and z-order, keep translating it
        // directly on the GPU compositor without stalling on a full-viewport
        // live re-capture during rapid irregular dragging across frames.
        const spriteTracksReparent = !!r.tiles.length && held.blend && !!held.worldShift
        // The first capture may still be pending when the pointer crosses a
        // parent. Its source pixels nevertheless exist in the settled page.
        // Freeze their erase footprint before replacing the source/scope.
        const original = r.plan.ids.every(id=>r.rootBounds?.has(id))
          ? unionBounds(r.plan.ids.map(id=>r.rootBounds!.get(id)!)) : viewport
        if (original) {
          const halo=16+(r.dependencyPadding||0)
          const erase={x:original.x-halo,y:original.y-halo,width:original.width+2*halo,height:original.height+2*halo}
          r.repairBounds=unionBounds([erase,...(r.repairBounds?[r.repairBounds]:[]),...(r.visibleBounds?[r.visibleBounds]:[])])
        }
        if (!spriteTracksReparent) {
          this.nextGeneration();if(r.tiles[0]?.gpuTile)this.sharedClient?.stopResidentInteraction(r.tiles[0].gpuTile)
        }
        this.latestPatch=undefined;this.latestCandidate=undefined;this.patchBase=undefined;this.affineBase=undefined
        this.livePending=undefined;this.liveRequested=undefined;this.pending=undefined;this.pendingDensity=undefined
        r.held=r.tiles.length?held:undefined;r.plan={document:props.document,pageId,ids:[...props.selection],layers:[]}
        r.live=true;r.active=true
        r.offsets=new Map(props.selection.map(id=>[id,{x:0,y:0}]))
        r.workerPoses=false;r.retainedFallback=false;r.displayedOffsets=undefined;r.displayedTransforms=undefined;r.overlayCapture=undefined;r.affinePlan=undefined;r.captureBounds=undefined
        if (spriteTracksReparent) {
          const parentLinear = new Map<string, number[]>()
          for (const id of props.selection) {
            const e = entries.find(item => item.id === id)
            const pEntry = e && e.parent !== pageId ? entries.find(item => item.id === e.parent) : undefined
            parentLinear.set(id, pEntry ? pEntry.matrix.slice(0, 4) : [1, 0, 0, 1])
          }
          r.parentLinear = parentLinear
          this.liveAuthored = props.document
          props.onReady(); this.changed(); return
        }
        this.inlineDisabled=true
        Object.assign(r,buildInteractionDependencyScope(props.document,pageId,entries,props.selection,{zoom:view.zoom,dpr,allowFixedBackdrop:!r.affine}))
        this.liveAuthored=props.document;this.renderLive(props.document);props.onReady();this.changed();return
      }
      if (r.live && props.document.id === r.plan.document.id && (props.active || r.active && settledDocument !== props.document)) {
        r.active = true
        // When a reparented sprite cleanly tracks the current pose, keep
        // translating it on the compositor without queuing a full live capture.
        if (r.held?.blend && r.held.worldShift) {
          if (props.active) {
            const offsets = this.baseOffsets(r.plan, props.document)
            if (offsets) r.offsets = offsets
            this.liveAuthored = props.document
            this.changed()
          }
          return
        }
        // Imperative pointer updates precede the authored commit. A React
        // repaint must not enqueue the old authored position over newer input.
        if (props.active && (this.liveAuthored !== props.document || cameraChanged)) { this.liveAuthored = props.document; this.renderLive(cameraChanged?(this.candidateDocument()||props.document):props.document) }
        return
      }
      const candidate = r.active && this.latestPatch?.document === props.document ? this.candidateDocument() : undefined
      const offsets = this.baseOffsets(r.plan, candidate || props.document)
      if (this.sharedClient && size && !r.live && r.tiles.length && !props.active &&
          (!r.active || this.endedDocument === props.document) && settledDocument !== props.document &&
          offsets && this.retainedOffsetsReusable(r, offsets)) {
        // Keep completed layers, including a final pose awaiting canvas repair.
        // An optional density/viewport replacement must not restart after its
        // owner was cancelled. A real apply() or a complete canvas can retry.
        r.offsets = offsets; return
      }
      // A page fast-path handover warms the last displayed pose while the
      // authored document remains unchanged. Do not replace that useful warm
      // job with the old authored pose on the next React layout pass.
      if (candidate && r.active && this.pending && !needsDensity && !needsViewport && !cameraChanged) return
      if (!r.live && offsets && !this.retainedOffsetsReusable(r, offsets) && r.tiles.length) {
        this.promoteRetained(candidate || props.document); return
      }
      if (offsets && (r.active || props.active && this.warming && !r.live) && settledDocument !== props.document && !needsDensity && !needsViewport) {
        r.offsets = offsets
        if (props.active) r.active = true
        return
      }
      const inlineRetired = r.live && this.inlineDisabled && !props.active && !r.active && settledDocument === props.document
      if (!inlineRetired && r.plan.document === props.document && !needsDensity && !needsViewport) {
        // A boolean/dependency capture may adopt the committed document after
        // end() has run. Even this same-document reuse must retire its preview
        // once the complete page takes over; otherwise Canvas stays "editing".
        if(!props.active&&settledDocument===props.document&&r.active){r.active=false;props.onReady()}
        this.scheduleIdleWarm(); return
      }
      if (!inlineRetired && offsets && settledDocument === props.document && !needsDensity && !needsViewport && !cameraChanged) {
        // The final pose already owns the right pixels/programs. Publishing the
        // authored translation must not synchronously rebuild scene bounds and
        // warm the same selection again before the committed frame can paint.
        // Keep the original local source and cumulative offsets for a second
        // drag; any content/policy/viewport change still revokes this reuse.
        r.offsets = offsets
        if(r.active){r.active=false;props.onReady()}
        this.liveAuthored = props.document
        this.scheduleIdleWarm()
        return
      }
      if (settledDocument === props.document && r.active) { r.active = false; props.onReady() }
    }
    if (samePolicy && this.pending?.document === props.document && this.pending.pageId === pageId && this.pending.ids === key &&
        (!needsViewport||this.pending.viewportRevision===this.viewportRevision) &&
        !(props.active && this.pending.idleHaloRejected) &&
        (!this.error || this.pending.scale === requestedScale)) {
      // Preserve one useful capture and remember only the latest higher
      // density. Recompiling/cancelling on every small zoom input would turn
      // native-density fidelity into an unbounded warm-up backlog.
      this.pendingDensity = needsDensity && this.pending.scale < requestedScale
        ? [props, pageId, { ...view }, dpr, profile, backend, settledDocument, size && { ...size }]
        : undefined
      return
    }
    this.pendingDensity = undefined
    this.profile = profile; this.backend = backend
    const token = this.nextGeneration()
    if (!this.sharedClient) this.client?.cancelPreview()
    this.pending = { document: props.document, pageId, ids: key, scale: requestedScale,viewportRevision:this.viewportRevision }
    // Resize changes content bounds, even before its first document patch.
    // Warm the same live capture used by the subsequent resize samples.
    const contentGesture = props.active && (!!r && !this.baseOffsets(r.plan, props.document) ||
      ['resize', 'rotate', 'scale'].includes(props.gestureKind || ''))
    // Managed layers require linear-light recomposition. The legacy byte
    // presenter leaves that work to the kernel instead of blending sRGB bytes.
    const pad = 128 / view.zoom
    const captureViewport = viewport ? { x: viewport.x - pad, y: viewport.y - pad,
      width: viewport.width + 2 * pad, height: viewport.height + 2 * pad } : undefined
const layerOptions = {scene:props.scene,epoch:props.epoch,
      neutralPageGroup:import.meta.env.VITE_DESIGN_NEUTRAL_PAGE_GROUP==='1'&&this.allowIdleWarm&&!!this.sharedClient&&
      profile==='figmaSubpixel'&&(backend==='webgpu'||backend==='auto')}
    const managedBytes = props.document.colorManagement && !this.sharedClient
    let plan = contentGesture || props.clippedBoardHandoff || managedBytes
      ? null : this.layerPlanner.plan(props.document, pageId, props.selection, captureViewport, layerOptions)
    // Sibling-interval drags keep the camera fixed, so stationary below/above
    // layers only need a small gutter around the viewport instead of a 128px
    // pan margin (which otherwise inflates Retina layers past the per-layer cap).
    if (plan && viewport && plan.layers.some(layer => layer.interval)) {
      const tightPad = 4 / view.zoom
      const tightViewport = { x: viewport.x - tightPad, y: viewport.y - tightPad,
        width: viewport.width + 2 * tightPad, height: viewport.height + 2 * tightPad }
      plan = clipInteractionLayers(plan, tightViewport)
    }
    if (plan && !this.layersFit(plan, view.zoom, dpr)) plan = null
    // A zoom-blur center edit is not a transform, so it used to drop the
    // scoped layer plan and compile the whole page. That page preview is the
    // request rejected with "Zoom source filter halo exceeds 2048 device
    // pixels". Keep the layer the preview actually hits when it still fits.
    const wholePageHalo = zoomSourcePreviewExceedsDeviceHalo(props.document, pageId, view.zoom * dpr, viewport)
    if (!plan && wholePageHalo && contentGesture && !managedBytes) {
      const layered = this.layerPlanner.plan(props.document, pageId, props.selection, captureViewport, layerOptions)
      if (layered && this.layersFit(layered, view.zoom, dpr)) plan = layered
    }
    // Idle root-layer warming competed with exact viewport repair after every
    // zoom. Install a callable live lease now, but leave capture to the gesture
    // while the current page is incomplete. Nested plans already do this.
    let deferredRetained = false
    if (plan && this.sharedClient && size && !props.active && !r?.active && settledDocument !== props.document) {
      plan = null
      deferredRetained = true
    }
    if (!plan && wholePageHalo) {
      // No scoped layer can paint this focus. Do not submit the whole-page
      // preview: it fails admission, drops the interaction snapshot, and
      // resends the document ahead of the exact canvas. While the gesture is
      // active, an empty cover keeps the last exact frame on screen.
      this.closeResidents(); this.warming = false
      // Keep the rejected idle request deduplicated when onReady causes the
      // surface to prepare again. A new gesture may still install a live cover.
      if (props.active) this.pending = undefined
      else this.pending = { document: props.document, pageId, ids: key, scale: requestedScale,
        viewportRevision: this.viewportRevision, idleHaloRejected: true }
      this.pendingDensity = undefined
      this.livePending = undefined; this.liveRequested = undefined; this.liveDeferred = false
      this.error = ''
      if (props.active && props.selection.length && props.selection.length <= MAX_LIVE_SELECTION && props.selection.every(id => projectedNode(props.document, id))) {
        const livePlan = { document: props.document, pageId, ids: [...props.selection], layers: [] }
        const offsets = interactionOffsets(livePlan, props.document)
        if (offsets) {
          this.resident = { plan: livePlan, tiles: [], scale: view.zoom * dpr, offsets, active: true, live: true, affine: false }
          this.liveAuthored = props.document
        }
      }
      props.onReady(); this.changed(); return
    }
    if (!plan) {
      this.closeResidents(); this.warming = false
      // Dependency-sensitive/nested selections keep the complete kernel scene.
      // Coalesce input, but present every completed interaction sample instead
      // of cancelling it on the next pointer move and starving the display.
      if (props.selection.length && props.selection.length <= MAX_LIVE_SELECTION && props.selection.every(id => projectedNode(props.document, id))) {
        // Live captures use liveRunning/livePending, not the independent-layer
        // marker. A stale marker here blocked a fresh scope after undo. Keep
        // the no-selection marker below to deduplicate idle notifications.
        this.pending=undefined;this.pendingDensity=undefined
        const livePlan = { document: props.document, pageId, ids: [...props.selection], layers: [] }
        this.resident = { plan: livePlan, tiles: [], scale: view.zoom * dpr,
          offsets: interactionOffsets(livePlan, props.document)!, active: props.active, live: true,
          deferredRetained: deferredRetained || undefined,
          affine: ['rotate', 'scale'].includes(props.gestureKind || ''),
          clippedViewportRevision: props.clippedBoardHandoff ? this.viewportRevision : undefined }
        // Borrow only current Canvas geometry under its original slot/scope
        // guards. No cache is created for mutable or standalone callers.
        const entries = props.scene?.entriesFor(props.document, pageId, props.epoch) ?? scene(props.document, pageId)
        Object.assign(this.resident, buildInteractionDependencyScope(props.document, pageId, entries,
          props.selection, { zoom: view.zoom, dpr, allowFixedBackdrop: import.meta.env.VITE_DESIGN_LOCAL_BACKDROP !== '0' }))
        this.liveAuthored = props.document
        this.error = ''; props.onReady()
        // Navigation temporarily removes interaction props and recreates this
        // resident when it settles. Install its control/scope now, but give the
        // exact canvas the queue until an actual gesture needs live pixels.
        if (props.active) {
          if (this.useClippedPoseStartup(this.resident)) {
            // The handoff supplies the first fractional position in the
            // same input event. Do not queue the unchanged screen first.
            const resident = this.resident
            queueMicrotask(() => {
              if (!this.disposed && token === this.generation && this.resident === resident &&
                  this.props?.document === props.document && this.props.active &&
                  !this.endedDocument && !this.liveRunning && !this.livePending) this.renderLive(props.document)
            })
          } else if (!this.waitForColdInnerShadowPose(this.resident) &&
              !(props.gestureKind === 'move' && this.isColdOverviewVectorPose(this.resident))) {
            this.renderLive(props.document)
          }
        } else { this.liveDeferred = true; this.scheduleIdleWarm() }
      } else { this.releaseClient() }
      props.onReady(); this.changed(); return
    }
    // Incompatible edits must never display a stale moved layer. Ordinary
    // exact page residents remain underneath while a new selection warms.
    if (!r || !this.baseOffsets(r.plan, props.document) || !this.sameIds(props.selection)) this.closeResidents()
    this.resident ??= { plan, tiles: [], scale: view.zoom * dpr,
      offsets: interactionOffsets(plan, props.document)!, active: false, parentLinear: plan.parentLinear }
    props.onReady()
    this.warming = true; this.error = ''
    const current = () => !this.disposed && this.generation === token
    this.client ??= this.sharedClient || new KernelClient()
    const client = this.client, tiles: CompositeTile[] = []
    const signal = this.sharedClient ? this.captureSignal() : undefined
    let backgroundLinear:KernelResult['backgroundLinear']
    let accepted=false, rebase:DesignDocument|undefined
    void (async () => {
      try {
        // Up to 12M pixels total across intervals (max 8M per layer); this lets
        // Retina 3-layer splits keep full viewport Below + compact Moving/Above.
        const hasSplit = plan.layers.some(layer => layer.interval || layer.nestedSplit)
        const pixelsPerLayer = Math.min(8_388_608, (hasSplit ? 12_582_912 : 8_388_608) / Math.max(1, plan.layers.length))
        for (const [index, layer] of plan.layers.entries()) {
          if (!current()) return
          const b = layer.bounds
          const reduced=allowsReducedSampling(view.zoom)
          let scale = reduced ? Math.min(view.zoom * dpr, 8192 / Math.max(b.width, b.height),
            Math.sqrt(pixelsPerLayer / Math.max(1, b.width * b.height))) : view.zoom*dpr
          const targetScale=scale
          let phaseX=0,phaseY=0
          let width = 1, height = 1, originX = 0, originY = 0, result: KernelResult | undefined
          for (let attempt = 0; attempt < 5 && current(); attempt++) {
            // Low zoom permits a budget fallback, but does not imply that
            // this capture was reduced. At actual DPR keep the page lattice;
            // otherwise stationary text gets filtered a second time on place.
            const nativeDensity=scale===view.zoom*dpr
            phaseX=nativeDensity?view.x*dpr-Math.floor(view.x*dpr):0
            phaseY=nativeDensity?view.y*dpr-Math.floor(view.y*dpr):0
            originX = Math.floor(b.x * scale+phaseX); originY = Math.floor(b.y * scale+phaseY)
            width = Math.max(1, Math.ceil((b.x + b.width) * scale+phaseX) - originX)
            height = Math.max(1, Math.ceil((b.y + b.height) * scale+phaseY) - originY)
            try {
              const opaqueBelow = layer.nestedSplit?.part === 'below' &&
                !!opaquePageClear(layer.document.pages.find(p => p.id === pageId)?.background)
              result = await client.render(layer.document, { pageId, width, height,
                ...(layer.nestedSplit ? { gpuNestedSplit: layer.nestedSplit } : layer.interval ? { gpuSiblingInterval: layer.interval } : { gpuRoots: layer.roots }),
                view: { x: -originX + phaseX, y: -originY + phaseY, zoom: scale },
                interactionOwner: this.interactionOwner, interactionGeneration: token, interactionBranch: 1,
                transparent: !opaqueBelow, grid: false, rasterProfile: profile, livePreview: true, renderIntent: 'preview', interactionChannel: !!this.sharedClient,
              }, false, backend, !this.sharedClient, false, undefined, undefined, signal)
              break
            } catch (error) {
              // Read-only transient rasterization: bounded resolution reduction
              // handles effect intermediates, not just output bitmap area.
              if (!reduced || attempt === 4 || !/PREVIEW_BUDGET|GPU.*(?:budget|预算)/i.test(String(error))) throw error
              if(import.meta.env.DEV)console.debug('[interaction-budget]',JSON.stringify({scale,reason:String(error)}))
              scale = targetScale * [.7,.5,.25,.125][attempt]
            }
          }
          if (!current()) {result?.bitmap?.close();if(result?.gpuTile)this.sharedClient?.releasePresented([result.gpuTile]);return}
          if (!result) throw Error('交互图层未能完成渲染')
          backgroundLinear=result.backgroundLinear
          // Straight RGBA is intentional for isolated source-over layers.
          result.bitmap?.close()
          if (!current()) return
          if (!result.gpuTile && result.bytes.length !== width * height * 4) throw Error('交互图层像素不完整')
          tiles.push({ key: `interaction:${token}:${index}`, serial: serial--,
            x: originX, y: originY, width, height, zoom: scale, phaseX, phaseY, bytes: result.bytes, gpuTile: result.gpuTile })
        }
        if (!current()) return
        const candidate=this.resident?.active?this.candidateDocument():undefined
        const latestPatch=this.latestPatch
        const offsets=interactionOffsets(plan,candidate||this.props!.document)
        if (!offsets) return
        const active = !!this.resident?.active
        const keepFeedback=active&&!!latestPatch&&latestPatch.document===this.liveAuthored&&
          !!this.resident&&(this.desktopRetainedTranslation(this.resident)||
            this.resident.plan.layers.some(layer => (layer.interval || layer.nestedSplit) && layer.moving))
        this.closeResidents(keepFeedback)
        this.resident = { plan, tiles, offsets, scale: Math.min(...tiles.map(tile=>tile.zoom)),requestedScale:view.zoom*dpr,active,backgroundLinear,parentLinear:plan.parentLinear }
        if (!this.retainedOffsetsReusable(this.resident, offsets)) {
          this.resident.offsets = new Map(plan.ids.map(id => [id, { x: 0, y: 0 }]))
          rebase = candidate || this.props!.document
        } else this.lastPresentedInput = this.lastInput
        this.poseEvent(2,0,0,3)
        accepted=true
        this.latestCandidate=candidate; this.latestPatch=latestPatch
        this.warming = false
        if (!rebase) { this.props?.onReady(); this.changed() }
      } catch (error) {
        if (!current()) return
        this.warming = false; this.error = String(error); this.props?.onReady(); this.changed()
      } finally {
        if(!accepted){for(const tile of tiles)tile.bitmap?.close();this.sharedClient?.releasePresented(tiles.flatMap(tile=>tile.gpuTile?[tile.gpuTile]:[]))}
        if (current()) {
          // A prepared interaction must not occupy the second raster GPU slot
          // indefinitely and starve image export/prototype clients.
          if (client !== this.sharedClient) client.dispose(); this.client = null
          if (!this.error) this.pending = undefined
          const refresh = this.pendingDensity
          this.pendingDensity = undefined
          // A failure applies to the attempted density, not a newer request
          // already waiting behind it. Consume that request once; an unchanged
          // failed signature remains latched until the user changes input.
          if (refresh) this.prepare(...refresh)
          else if (!this.error && rebase) this.promoteRetained(rebase)
        }
      }
    })()
  }

  items(view: CanvasCamera): CompositeItem[] | null {
    if (this.waitingForBoardPixels || this.suppressReleasedPose) return null
    const r = this.resident
    // Warming reproduces the original pixels. Let the accepted page keep
    // painting until the worker produces this gesture's first sampled pose.
    if (!r?.active || !r.tiles.length || r.maskWarmOnly) return null
    if (r.live && !r.retainedFallback && !r.held?.blend && (r.sampleOrder ?? -1) < this.completePageOrder) { this.traceHandoff(6,4,r.sampleOrder);return null }
    return r.tiles.map((tile, i) => {
      const source = r.held?.plan ?? r.plan
      const layer = source.layers[i]
      const offsets = r.held?r.held.offsets:r.retainedFallback ? r.displayedOffsets : r.offsets
      const moving: string | undefined = r.held
        ? (r.held.blend ? layer?.moving : undefined)
        : ((!r.live || r.retainedFallback) ? layer?.moving : undefined)
      const shift = moving ? r.held?.worldShift?.get(moving) : undefined
      let offset: { x: number; y: number } | undefined
      if (shift && moving) {
        const localDelta = r.offsets.get(moving)
        const newParent = r.parentLinear?.get(moving)
        const worldDelta = localDelta && newParent
          ? { x: newParent[0] * localDelta.x + newParent[2] * localDelta.y, y: newParent[1] * localDelta.x + newParent[3] * localDelta.y }
          : localDelta
        offset = { x: shift.x + (worldDelta?.x || 0), y: shift.y + (worldDelta?.y || 0) }
      } else {
        const local = moving ? offsets?.get(moving) : undefined
        const parent = moving ? (r.held ? r.held.parentLinear : r.parentLinear)?.get(moving) : undefined
        offset = local && parent ? { x: parent[0] * local.x + parent[2] * local.y, y: parent[1] * local.x + parent[3] * local.y } : local
      }
      const scale = view.zoom / tile.zoom
      const windowClip=r.held?r.held.blend?undefined:r.held.visibleBounds:r.live&&!r.retainedFallback?r.visibleBounds:undefined
      const fixed = r.held?.worldShift ? (moving ? r.held.clip ?? undefined : undefined) : layer?.clip
      const screen = (bounds: Bounds) => ({ left: bounds.x * view.zoom + view.x, top: bounds.y * view.zoom + view.y,
        width: bounds.width * view.zoom, height: bounds.height * view.zoom })
      const windowScreen = windowClip ? screen(windowClip) : undefined
      const fixedScreen = fixed ? screen(fixed) : undefined
      const clip = windowScreen && fixedScreen ? {
        left: Math.max(windowScreen.left, fixedScreen.left), top: Math.max(windowScreen.top, fixedScreen.top),
        width: Math.min(windowScreen.left + windowScreen.width, fixedScreen.left + fixedScreen.width) - Math.max(windowScreen.left, fixedScreen.left),
        height: Math.min(windowScreen.top + windowScreen.height, fixedScreen.top + fixedScreen.height) - Math.max(windowScreen.top, fixedScreen.top),
      } : windowScreen || fixedScreen
      return { tile, active: true, layer: r.held?.layerOrder?.[i] ?? i, gutter: tile.gutter ?? 0, blend: r.held?r.held.blend:!r.live || !!r.retainedFallback,
        ...(clip && clip.width > 0 && clip.height > 0 ? { clip } : {}),
        placement: { ...tilePlacementAtView(tile,view),
          left: (tile.x-(tile.phaseX||0)) * scale + view.x + (offset?.x || 0) * view.zoom,
          top: (tile.y-(tile.phaseY||0)) * scale + view.y + (offset?.y || 0) * view.zoom } }
    })
  }
  capturedOverlay(document:DesignDocument,pageId:string,epoch:number,commands:CanvasOverlay,uiIdentity?:string):{commands?:CanvasOverlay;cohort?:OverlayCaptureCohort;overlayPoseSlot?:number}|undefined {
    const r=this.resident,capture=r?.overlayCapture,props=this.props,owners=commands.selection?.owners
    if(r?.held){
      const held=r.held,old=held.capture
      // Structural movement retains an entire old capture, including its own
      // chrome. Its stopped worker slot supplies the last compiled parent basis;
      // no geometry from the new parent may be projected onto these pixels.
      if(this.disposed||this.error||!this.sharedClient||!r.active||r.affine||held.blend||!old?.overlay||!props||
          !uiIdentity||old.overlay.uiIdentity!==uiIdentity||props.document!==document||document.id!==old.document.id||
          props.epoch!==epoch||this.sessionEpoch!==epoch||old.epoch!==epoch||old.pageId!==pageId||r.plan.pageId!==pageId||
          this.viewportRevision!==held.viewportRevision||!this.sameIds(props.selection)||
          !owners||owners.length!==old.ids.size||new Set(owners).size!==owners.length||owners.some(id=>!old.ids.has(id))||
          r.tiles!==old.tiles||!r.tiles.length||r.tiles.some((tile,i)=>!tile.gpuTile||tile.gpuTile!==old.slots[i])||
          (props.active?props.gestureKind!=='move':!this.endedMove||this.endedDocument!==document))return {}
      return {commands:old.overlay.commands,cohort:old.cohort,...(held.workerPoses?{overlayPoseSlot:old.slots[0]}:{})}
    }
    // Undefined means this is not a capture-owned path. An empty resolution
    // means the capture owns chrome but proof failed: the caller must keep DOM
    // visible, not retry a geometry-only fallback over the same old pixels.
    if(!r?.live||r.retainedFallback||r.workerPoses&&r.affine)return undefined
    const unavailable = {}
    // Inline programs still require worker-side pose/session proof.
    if(this.disposed||this.error||!r.active||r.workerPoses&&this.inlineDisabled||!capture||!props||!uiIdentity||
        props.document!==document||props.epoch!==epoch||this.sessionEpoch!==epoch||
        capture.epoch!==epoch||capture.pageId!==pageId||r.plan.pageId!==pageId||
        !this.sameIds(props.selection,true)||!owners||owners.length!==capture.ids.size||new Set(owners).size!==owners.length||
        owners.some(id=>{this.overlayWork.ownerMembershipChecks++;return !capture.ids.has(id)})||
        r.tiles!==capture.tiles||!r.tiles.length||r.tiles.some((tile,i)=>!tile.gpuTile||tile.gpuTile!==capture.slots[i])||
        capture.generation!==this.generation&&!(capture.handoffGeneration===this.generation&&this.handoff?.resident===r)||
        props.gestureKind==='resize'||props.active&&!['move','rotate','scale'].includes(props.gestureKind||'')||
        !props.active&&this.handoff?.resident!==r)return unavailable
    // A new C capture has no authority to retain S commands. Without C's own
    // Canvas snapshot, no whole-document transform proof can make it usable.
    if(document!==capture.document&&!capture.overlay)return unavailable
    capture.geometryValid??=this.overlayGeometryValid(r.plan,capture.document)
    if(!capture.geometryValid)return unavailable
    if(capture.checkedDocument!==document){
      capture.checkedDocument=document
      capture.checkedValid=document===capture.document?true:this.overlayGeometryValid(r.plan,document)
    }
    if(!capture.checkedValid)return unavailable
    // Canvas memoizes an immutable command object. Snapshot at most once per
    // exact producer object/UI context, not once per compositor repaint.
    if(document===capture.document){
      if(capture.overlay?.sourceCommands!==commands||capture.overlay.uiIdentity!==uiIdentity){
        capture.overlay={uiIdentity,sourceCommands:commands,commands:structuredClone(commands)}
        this.overlayWork.snapshotCopies++
      }else this.overlayWork.snapshotReuses++
    }
    // The compiler-owned slot, rather than the latest pointer or main-thread
    // ACK, determines the actual pose. A missing worker basis clears chrome.
    // Affine/AABB changes remain excluded by the checks above.
    return capture.overlay?.uiIdentity===uiIdentity ? {commands:capture.overlay.commands,cohort:capture.cohort,
      ...(r.workerPoses?{overlayPoseSlot:capture.slots[0]}:{})} : unavailable
  }

  overlay(overlay:CanvasOverlay):CanvasOverlay|undefined {
    const r=this.resident
    if(r?.held)return undefined
    if(!r?.active||!overlay.transforms)return overlay
    // The GPU worker applies the last completed pose, not the latest pointer
    // input, for an inline live scene. Once inline poses are disabled (rebased),
    // fall through so chrome stays aligned with the last rendered non-inline pose.
    if(r.live&&r.workerPoses&&!this.inlineDisabled)return overlay
    if (r.live && r.affine && r.displayedTransforms) {
      const matrices = interactionPoseMatrices(overlay.transforms, r.displayedTransforms, r.parentMatrices)
      return matrices ? { ...transformOverlay(overlay, matrices), transforms: undefined } : undefined
    }
    const source=interactionPatchedOffsets(r.plan,r.plan.document,Object.fromEntries(Object.entries(overlay.transforms).map(([id,transform])=>[id,{transform}])))
    const actual=r.live?r.displayedOffsets:r.offsets
    if(!source||!actual)return undefined
    const offsets=new Map<string,{x:number;y:number}>()
    for(const [id,p] of actual){const base=source.get(id)||{x:0,y:0},m=r.parentLinear?.get(id)||[1,0,0,1],x=p.x-base.x,y=p.y-base.y
      offsets.set(id,{x:m[0]*x+m[2]*y,y:m[1]*x+m[3]*y})}
    return { ...translateOverlay(overlay,offsets), transforms: undefined }
  }
  get tiles() { return this.resident?.tiles || [] }
  get isRetainedBoardStandby() { return this.props?.retainedBoardStandby === true }
  private get waitingForBoardPixels() {
    return !!this.boardPromotion && this.boardPromotion.slot === this.resident?.tiles[0]?.gpuTile
  }
  keepsRetainedBoardStandby(props: InteractionProps, pageId: string, view: CanvasCamera,
    width: number, height: number, dpr: number) {
    const current = this.props, v = this.viewport
    return this.isRetainedBoardStandby && !!current && !!v && props.epoch === current.epoch &&
      props.document.id === current.document.id && this.resident?.plan.pageId === pageId &&
      this.sameIds(props.selection) && v.width === width && v.height === height && v.dpr === dpr &&
      v.view.x === view.x && v.view.y === view.y && v.view.zoom === view.zoom
  }
  promotePreparedBoard(props: InteractionProps, document: DesignDocument, pageId: string, view: CanvasCamera,
    width: number, height: number, dpr: number) {
    const resident = this.resident, slot = resident?.tiles[0]?.gpuTile
    if (!resident?.workerPoses || !slot || this.error || this.inlineDisabled ||
        !this.keepsRetainedBoardStandby(props, pageId, view, width, height, dpr) ||
        !this.baseOffsets(resident.plan, document)) return false
    this.props = { ...props, document, retainedBoardStandby: false, clippedBoardHandoff: true }
    this.props.control.current = this.control
    this.boardPromotion = { slot, sent: false }
    return true
  }
  releasePreparedBoard(document: DesignDocument, id: string, transform: Matrix) {
    const resident = this.resident, viewport = this.viewport, slot = resident?.tiles[0]?.gpuTile
    if (!this.isRetainedBoardStandby || !resident?.workerPoses || !slot || !viewport ||
        resident.plan.document.id !== document.id || resident.plan.ids.length !== 1 || resident.plan.ids[0] !== id ||
        !this.settledViewportMatches(resident.plan.document, viewport.view) || this.error || this.inlineDisabled) return
    const offset = this.baseOffsets(resident.plan, document)?.get(id)
    if (!offset || offset.x !== 0 || offset.y !== 0 ||
        transform.every((value, i) => value === projectedNode(document, id).transform[i])) return
    // Only a terminal transform enters the standby lane. Its exact output
    // remains private until the worker matches the committed document.
    this.sharedClient?.moveResidentInteraction(slot, { [id]: transform }, { sequence: ++this.moves, at: performance.now() }, true)
  }
  get displayedDocument(): DesignDocument | undefined {
    const r = this.resident
    if (!r?.active || !r.tiles.length) return undefined
    if (r.held) return r.held.capture?.document ?? r.held.plan.document
    if (r.live && r.workerPoses && this.liveAuthored) return this.liveAuthored
    return r.overlayCapture?.document ?? r.plan.document
  }
  get holdingReleasedMove() { return this.endedMove&&!!this.endedDocument&&!!this.resident?.active&&!this.resident.affine }
  get holdingMoveCapture() {
    const r=this.resident
    return !this.error&&!!r?.live&&r.active&&!r.affine&&!!this.props?.active&&this.props.gestureKind==='move'&&
      (!r.tiles.length||!!r.held&&!r.held.blend||!r.held&&!!r.workerPoses&&this.inlineDisabled&&(this.liveRunning||!!this.livePending))
  }
  get ready() { return !!this.resident?.tiles.length && !this.waitingForBoardPixels }
  get mode() { return this.resident?.live && !this.resident.retainedFallback && !this.resident.held?.blend ? 'live-kernel' : 'retained-layers' }
  /** Page plate for a transparent retained-layer composite. Live captures
   * already include the page, and a non-opaque fill must not be flattened. */
  get pageBackground() {
    const resident = this.resident
    if (!resident || this.mode === 'live-kernel') return
    const page = resident.plan.document.pages.find(page => page.id === resident.plan.pageId)
    return opaquePageClear(page?.background)
  }
  get presentedInput() { return this.resident?.live ? this.lastPresentedInput : this.lastInput }
  get backgroundLinear(){return this.resident?.backgroundLinear}
  /** Only the compositor's owner-validated presented-frame acknowledgement
   * may advance DOM feedback. Native sampling completion alone is insufficient. */
  private feedbackOwner(document: DesignDocument) {
    let owner = this.feedbackOwners.get(document)
    if (!owner) { owner = {}; this.feedbackOwners.set(document, owner) }
    return owner
  }

  acceptPresentedInput(sequence: number, at = performance.now(), ownerMatches=true, framePresented=true, presentedSlots?: readonly number[]) {
    // A retired gesture stays retired even when its capture is also frozen.
    // Keep the terminal reason distinct from a temporarily held live capture.
    if(this.disposed||!this.resident?.active||sequence<=this.poseEndedThrough){this.poseEvent(4,6,sequence);return}
    if((this.resident?.held && !(this.resident.held.blend && this.resident.held.worldShift)) ||
        (this.resident?.live && this.inlineDisabled)){this.poseEvent(4,9,sequence);return}
    if(!framePresented){this.poseEvent(4,4,sequence);return}
    this.poseEvent(3,0,sequence)
    if(!ownerMatches){this.poseEvent(4,1,sequence);return}
    if(presentedSlots && this.resident && (!this.resident.tiles.length ||
        this.resident.tiles.some(tile=>!tile.gpuTile || !presentedSlots.includes(tile.gpuTile)))) {
      this.poseEvent(4,9,sequence);return
    }
    this.acceptSampledInput(sequence,at)
  }

  private acceptSampledInput(sequence:number,at:number) {
    const owner=this.liveAuthored&&this.feedbackOwner(this.liveAuthored)
    const status=this.poseFeedback.status(sequence,owner)
    // Preserve the previous consumption order for owner-valid frame ACKs.
    // New owner/no-frame observations must never consume feedback.
    const reason=this.disposed||!this.resident?.active||sequence<=this.poseEndedThrough?6:this.error?5:
      !this.liveAuthored||!this.props?11:sequence<=this.poseRetiredThrough?this.poseRetiredReason:status
    if (!reason && sequence > this.lastPresentedInput.sequence) {
      // The frame is owner-validated, but its sampled pose has not arrived.
      // Never advance feedback from this ACK alone; sampling rechecks every
      // ordinary retirement/document/sequence gate before consuming it.
      if (!this.pendingPresentedInput || sequence > this.pendingPresentedInput.sequence)
        this.pendingPresentedInput={sequence,at,generation:this.generation,resident:this.resident!,owner:owner!,slot:this.resident!.tiles[0]?.gpuTile}
      return
    }
    const offset=this.poseFeedback.present(sequence,owner)
    if(reason||!offset){this.poseEvent(4,reason||3,sequence);return}
    if(this.pendingPresentedInput && this.pendingPresentedInput.sequence<=sequence)this.pendingPresentedInput=undefined
    this.poseEvent(8,0,sequence)
    this.props!.onPosePresented?.({ sequence, offset, document: this.liveAuthored!, epoch: this.props!.epoch, control:this.control, latencyMs: Math.max(0, performance.now() - at) })
  }

  acceptResidentSample(sample:{slot:number;sequence:number;at:number;guides?:InteractionInput['guides'];total?:number;compileMs?:number;nativePose?:boolean;phaseReplay?:boolean;graphMs?:number;finishMs?:number;groupHits?:number;sceneUpdateBytes?:number;geometryUploadBytes?:number;residentProgramHits?:number;residentProgramHitBytes?:number;posePrepareMs?:number;documentMs?:number;translationMs?:number;patchSession?:boolean;affectedNodes?:number;passTimings?:unknown[];compileStats?:Record<string,unknown>;fieldUploadBytes?:number;groupBytes?:number;prefixHits?:number;fieldHits?:number;checkpointMs?:number;fieldMs?:number;drawCalls?:number;passPixels?:number;textureBytes?:number;bounds?:Bounds;needsRebase?:boolean;expandCapture?:boolean;signature?:string}, accepted?:()=>void) {
    const resident=this.resident
    if(this.disposed||!resident?.live||resident.held||this.suppressReleasedPose||this.inlineDisabled||!resident.workerPoses||resident.tiles[0]?.gpuTile!==sample.slot){this.poseEvent(4,this.disposed?6:9,sample.sequence);return}
    this.poseEvent(2,0,sample.sequence,1)
    if(sample.needsRebase){
      this.poseEvent(4,10,sample.sequence)
      if(this.inlineDisabled)return
      if(sample.expandCapture!==true){this.inlineDisabled=true;resident.captureBounds=undefined}
      else {resident.workerPoses=false;resident.expandedTravel=true}
      this.liveRequested=undefined
      this.renderLive(this.candidateDocument()||this.props!.document);return
    }
    if(sample.sequence>this.lastInput.sequence||sample.sequence<=this.lastPresentedInput.sequence){this.poseEvent(4,7,sample.sequence);return}
    if (this.boardPromotion?.slot === sample.slot) this.boardPromotion = undefined
    resident.maskWarmOnly = false
    this.lastPresentedInput={sequence:sample.sequence,at:sample.at,guides:sample.guides}
    const sampleOrder=this.poseOrders.get(sample.sequence)
    if(sampleOrder!==undefined)resident.sampleOrder=sampleOrder
    for(const sequence of this.poseOrders.keys())if(sequence<=sample.sequence)this.poseOrders.delete(sequence)
    // Update presentation dedup only after this owner accepts the sample and
    // before notifying chrome/repainting. Rejected late samples have no say.
    accepted?.()
    const pending=this.pendingPresentedInput
    if(pending && sample.sequence>=pending.sequence){
      this.pendingPresentedInput=undefined
      if(sample.sequence===pending.sequence && sample.slot===pending.slot && pending.generation===this.generation && pending.resident===resident &&
          this.liveAuthored && pending.owner===this.feedbackOwner(this.liveAuthored))
        this.acceptSampledInput(pending.sequence,pending.at)
    }
    if(sample.bounds)resident.visibleBounds=sample.bounds
    this.samples++;this.lastSampleMs=sample.total||0;this.lastSampleCompileMs=sample.compileMs||0;this.lastSampleGraphMs=sample.graphMs||0
    this.lastSampleReused=!sample.nativePose;this.lastSampleLoadMs=0;this.lastSampleGroupHits=sample.groupHits||0
    if(this.tracing){this.sampleTrace.push({total:this.lastSampleMs,prepare:0,load:0,compile:this.lastSampleCompileMs,graph:this.lastSampleGraphMs,
      finish:sample.finishMs||0,reused:this.lastSampleReused,active:!!this.props?.active,backend:'webgpu',scale:resident.scale,
      phaseReplay:sample.phaseReplay,sceneUpdateBytes:sample.sceneUpdateBytes,geometryUploadBytes:sample.geometryUploadBytes,residentProgramHits:sample.residentProgramHits,residentProgramHitBytes:sample.residentProgramHitBytes,posePrepareMs:sample.posePrepareMs,documentMs:sample.documentMs,translationMs:sample.translationMs,patchSession:sample.patchSession,affectedNodes:sample.affectedNodes,passTimings:sample.passTimings,compileStats:sample.compileStats,fieldUploadBytes:sample.fieldUploadBytes,
      groupBytes:sample.groupBytes,prefixHits:sample.prefixHits,fieldHits:sample.fieldHits,checkpointMs:sample.checkpointMs,fieldMs:sample.fieldMs,drawCalls:sample.drawCalls,passPixels:sample.passPixels,textureBytes:sample.textureBytes})
      if(this.sampleTrace.length>120)this.sampleTrace.shift()}
    this.changed()
  }
  private traceHandoff(decision:number,reason:number,sampleOrder?:number,generation=this.generation) {
    this.handoffTrace.record(decision,reason,{interactionOwner:this.interactionOwner,interactionGeneration:generation,
      handoffGesture:gestureCode(this.props?.gestureKind),handoffActive:Number(!!this.props?.active),
      handoffSourceOrder:this.sourceOrder,handoffFloor:this.completePageOrder,
      handoffSampleKnown:Number(sampleOrder!==undefined),handoffSampleOrder:Math.max(0,sampleOrder??0)})
  }
  private renderLive(document: DesignDocument, order = this.sourceOrder) {
    const handoff = this.handoff
    if (handoff && handoff.resident === this.resident && handoff.document === document) return
    const currentResident = this.resident
    const scale = this.viewport ? this.viewport.view.zoom * this.viewport.dpr : currentResident?.scale ?? 0
    if (currentResident && this.wholePageZoomPreviewRejected(document, currentResident.plan.pageId, scale)) {
      // The queued whole-page sample cannot be admitted. Leave the last exact
      // frame in place and do not chain another document payload behind it.
      this.livePending = undefined
      return
    }
    if (this.liveRequested === document && this.liveRequestedOrder === order) return
    this.liveRequestedOrder = order; this.livePendingOrder = order
    this.liveRequested = document; this.livePending = document
    this.liveCancelled = false
    this.liveDeferred = false
    if (this.liveRunning) return
    this.liveRunning = true
    const token = this.generation, resident = this.resident!, captureViewport = this.viewportRevision
    const poseCapture = new AbortController()
    const parentAbort = this.captureSignal()
    const abortPose = () => poseCapture.abort()
    if (parentAbort.aborted) poseCapture.abort()
    else parentAbort.addEventListener('abort', abortPose, { once: true })
    this.poseCaptureAbort = poseCapture
    const signal = this.sharedClient ? poseCapture.signal : undefined
    const current = () => !this.disposed && token === this.generation && this.resident === resident && captureViewport === this.viewportRevision
    let captureSerial = this.recoverySerial, captureHadScope = !!this.recoveryScope
    let captureCause:FailedCaptureCause|undefined, causePhase=0, causeAttempt=0, causeBranch=0
    void (async () => {
      try {
        while (current() && this.livePending) {
          captureCause=undefined;causePhase=0;causeAttempt=0;causeBranch=0
          captureSerial = this.recoverySerial; captureHadScope = !!this.recoveryScope
          const started = performance.now()
          const viewportRevision = this.viewportRevision
          let document = this.pendingLiveDocument()!
          const sampleOrder = this.livePendingOrder
          this.livePending = undefined
          this.traceHandoff(3,0,sampleOrder,token)
          // A capture of an authored baseline is not the latest pointer pose.
          // Never acknowledge a newer input that merely arrived during setup.
          let input = this.inputs.get(document) || { sequence: 0, at: 0 }
          // Freeze the actual consumed input before any preparation or await.
          captureCause=this.poseLog.enabled?captureFailureCause(input.sequence,token,this.props?.epoch??0,this.poseActions.fields(input.sequence)):undefined
          causePhase=1;causeAttempt=0;causeBranch=0
          const offsets = interactionOffsets(resident.plan, document)
          let sampledOffsets = offsets
          let capturedCommands = this.captureMoveOverlay(document,resident,offsets)
          const roots = resident.rootBounds
          const transforms=resident.affine
            ? Object.fromEntries(resident.plan.ids.map(id=>[id,projectedNode(document, id)?.transform]))
            : {}
          const foregroundSafe = this.foregroundSafeFor(resident,transforms,offsets)
          const boundedAnalyticLeaf = import.meta.env.VITE_DESIGN_BOUNDED_ANALYTIC_LEAF !== '0' &&
            this.profile === 'analytic' && !!this.sharedClient && !!this.viewport && !!offsets &&
            foregroundSafe && !resident.affine && resident.plan.ids.length === 1 &&
            resident.shortTravelBounds?.has(resident.plan.ids[0]) === true &&
            !resident.fixedBounds?.has(resident.plan.ids[0])
          const coldInnerShadow = boundedAnalyticLeaf && this.waitForColdInnerShadowPose(resident)
          const coldOverviewVector = boundedAnalyticLeaf && this.isColdOverviewVectorPose(resident)
          this.liveCapture={resident,generation:token,foreground:foregroundSafe}
          if (resident.foregroundExclusions && foregroundSafe !== resident.foregroundCaptureBounds) {
            resident.captureBounds = undefined; resident.foregroundCaptureBounds = foregroundSafe
          }
          let bounds: Bounds
          let pad: number
          if (this.viewport) {
            bounds = {
              x: -this.viewport.view.x / this.viewport.view.zoom,
              y: -this.viewport.view.y / this.viewport.view.zoom,
              width: this.viewport.width / this.viewport.view.zoom,
              height: this.viewport.height / this.viewport.view.zoom,
            }
            pad = coldInnerShadow ? 4 : 16
          } else {
            const headless = getHeadlessScope(resident)
            pad = headless.staticEffectPad
            for (let i = 0; i < resident.plan.ids.length; i++) {
              const target = projectedNode(document, resident.plan.ids[i])
              if (target) {
                const p = nodeMaxEffectPad(target.effects)
                if (p > pad) pad = p
              }
            }
            if (offsets && roots && resident.plan.ids.every(id => roots.has(id))) {
              const moved = resident.plan.ids.map(id => {
                const b = roots.get(id)!
                const d = offsets.get(id)
                return { ...b, x: b.x + (d?.x || 0), y: b.y + (d?.y || 0) }
              })
              bounds = unionBounds(headless.stationaryRootBounds ? [headless.stationaryRootBounds, ...moved] : moved)
            } else if (headless.canSliceScene && kernelSpatialDocument(document) === document) {
              const activeBounds = scene(document, resident.plan.pageId, headless.activeTopRoots).map(e => e.bounds)
              bounds = unionBounds(headless.stationarySceneBounds ? [headless.stationarySceneBounds, ...activeBounds] : activeBounds)
            } else {
              bounds = unionBounds(scene(document, resident.plan.pageId).map(e => e.bounds))
            }
          }
          const paddedWidth = Math.ceil((bounds.width + 2 * pad) * resident.scale) + 1
          const paddedHeight = Math.ceil((bounds.height + 2 * pad) * resident.scale) + 1
          // A clipped bitmap can require the ordinary native patch path.
          // Keep it on one full viewport lease when that fits at the current DPR.
          const bitmapViewport = this.viewport && !resident.affine && this.overviewImagePose(resident) &&
            resident.fixedBounds?.has(resident.plan.ids[0]) && paddedWidth <= 8192 && paddedHeight <= 8192 &&
            paddedWidth * paddedHeight <= 4_194_304
          const maskedRotation = this.viewport && resident.affine && resident.maskedRotationBounds &&
            this.settledViewportMatches(resident.plan.document, this.viewport.view) ? resident.maskedRotationBounds : undefined
          const rotationBounds=maskedRotation ?? (this.viewport&&resident.affine&&(!resident.foregroundExclusions||import.meta.env.VITE_DESIGN_GUARDED_ROTATION_CAPTURE!=='0')?rigidInteractionCapture(resident.plan,transforms,roots,
            resident.localizedBounds,resident.fixedBounds,resident.parentMatrices,resident.scale,resident.foregroundExclusions):undefined)
          if(rotationBounds){
            const x=Math.max(bounds.x,rotationBounds.x-pad),y=Math.max(bounds.y,rotationBounds.y-pad)
            const right=Math.min(bounds.x+bounds.width,rotationBounds.x+rotationBounds.width+pad)
            const bottom=Math.min(bounds.y+bounds.height,rotationBounds.y+rotationBounds.height+pad)
            if(right>x&&bottom>y)bounds={x,y,width:right-x,height:bottom-y}
          }
          let localizedContentEdit = false
          if (this.viewport && !bitmapViewport && !resident.affine && foregroundSafe && offsets && roots && resident.plan.ids.every(id => roots.has(id))) {
            // Re-render the swept selection plus its backdrop dependency halo.
            // Unaffected pixels continue using the settled resident tile stack.
            const affected = unionBounds(resident.plan.ids.flatMap(id => {
              const source=roots.get(id)!,m=resident.parentLinear?.get(id)||[1,0,0,1]
              // The first clipped capture uses the same computation origin
              // as the authored position, even when its pixels have moved.
              const local=(!resident.captureBounds && this.useClippedPoseStartup(resident) ? undefined : offsets.get(id)) || {x:0,y:0}
              const offset={x:m[0]*local.x+m[2]*local.y,y:m[1]*local.x+m[3]*local.y}
              return resident.fixedBounds?.has(id) ? [source] : [source,{...source,x:source.x+offset.x,y:source.y+offset.y}]
            }))
            const halo=pad+(resident.dependencyPadding || 0)
            const x=Math.max(bounds.x,affected.x-halo),y=Math.max(bounds.y,affected.y-halo)
            const right=Math.min(bounds.x+bounds.width,affected.x+affected.width+halo),bottom=Math.min(bounds.y+bounds.height,affected.y+affected.height+halo)
            if(right>x&&bottom>y)bounds={x,y,width:right-x,height:bottom-y}
          } else if (this.viewport && !bitmapViewport && !resident.affine && !offsets && roots &&
              this.settledViewport && this.settledViewport.document.id === document.id &&
              this.settledViewportMatches(this.settledViewport.document, this.viewport.view) &&
              resident.plan.ids.every(id => roots.has(id) && !resident.fixedBounds?.has(id))) {
            // Localized resize / parameter capture: when only the selected
            // subtree mutated and the settled page tiles cover the rest of the
            // viewport without overlapping backdrop readers, compile only the
            // union of the prior and updated subtree bounds plus effect halos.
            const baseDoc = resident.plan.document
            const basePage = baseDoc.pages.find(p => p.id === resident.plan.pageId)
            const nextPage = document.pages.find(p => p.id === resident.plan.pageId)
            const subtree = new Set<string>()
            const stack = [...resident.plan.ids]
            let backdropInSubtree = false
            while (stack.length) {
              const at = stack.pop()!
              if (subtree.has(at)) continue
              subtree.add(at)
              const a = projectedNode(baseDoc, at), bNode = projectedNode(document, at)
              for (const n of [a, bNode]) {
                if (!n) continue
                if (n.mask || n.booleanOperation || n.effects.some(e => e.visible && (e.kind === 'background-blur' || e.kind === 'glass')))
                  backdropInSubtree = true
                stack.push(...n.children)
              }
            }
            const samePageRoots = !!basePage && !!nextPage && basePage.background === nextPage.background &&
              basePage.children.length === nextPage.children.length &&
              basePage.children.every((id, idx) => id === nextPage.children[idx])
            let nonSubtreeUnchanged = samePageRoots && !backdropInSubtree &&
              projectedIds(baseDoc).length === projectedIds(document).length
            if (nonSubtreeUnchanged) {
              for (const key of projectedIds(document)) {
                if (!subtree.has(key) && projectedNode(document, key) !== projectedNode(baseDoc, key)) {
                  nonSubtreeUnchanged = false
                  break
                }
              }
            }
            if (nonSubtreeUnchanged) {
              const liveEntries = this.props?.scene?.entriesFor(document, resident.plan.pageId, this.props.epoch) ?? scene(document, resident.plan.pageId)
              const nextBoxes = liveEntries.filter(entry => subtree.has(entry.id)).map(entry => entry.bounds)
              if (nextBoxes.length) {
                let effectHalo = 0
                for (const id of subtree) {
                  const n = projectedNode(document, id)
                  if (!n) continue
                  for (const e of n.effects) {
                    if (e.visible) effectHalo = Math.max(effectHalo, e.radius * 3 + Math.abs(e.x || 0) + Math.abs(e.y || 0) + Math.abs(e.spread || 0))
                  }
                  for (const s of n.strokes) if (s.visible) effectHalo = Math.max(effectHalo, s.width * 2)
                }
                const affected = unionBounds([...resident.plan.ids.map(id => roots.get(id)!), ...nextBoxes])
                const halo = pad + Math.max(resident.dependencyPadding || 0, effectHalo)
                const cand = { x: affected.x - halo, y: affected.y - halo, width: affected.width + 2 * halo, height: affected.height + 2 * halo }
                const hitsExclusion = resident.foregroundExclusions?.some(ex =>
                  cand.x < ex.x + ex.width && ex.x < cand.x + cand.width &&
                  cand.y < ex.y + ex.height && ex.y < cand.y + cand.height)
                if (!hitsExclusion) {
                  const x = Math.max(bounds.x, cand.x), y = Math.max(bounds.y, cand.y)
                  const right = Math.min(bounds.x + bounds.width, cand.x + cand.width)
                  const bottom = Math.min(bounds.y + bounds.height, cand.y + cand.height)
                  if (right > x && bottom > y) {
                    bounds = { x, y, width: right - x, height: bottom - y }
                    localizedContentEdit = true
                  }
                }
              }
            }
          }
          if (this.viewport && resident.active && !resident.retainedFallback && (resident.visibleBounds || resident.repairBounds)) {
            // A structural rebase can replace the pose's source document while
            // the settled page still contains the gesture's original pixels.
            // Keep repairing the previously displayed footprint too; shrinking
            // to only the latest local source exposes old text/shapes below it.
            const prior=unionBounds([...(resident.visibleBounds?[resident.visibleBounds]:[]),...(resident.repairBounds?[resident.repairBounds]:[])]),view=this.viewport
            const x=Math.max(-view.view.x/view.view.zoom,Math.min(bounds.x,prior.x))
            const y=Math.max(-view.view.y/view.view.zoom,Math.min(bounds.y,prior.y))
            const right=Math.min((view.width-view.view.x)/view.view.zoom,Math.max(bounds.x+bounds.width,prior.x+prior.width))
            const bottom=Math.min((view.height-view.view.y)/view.view.zoom,Math.max(bounds.y+bounds.height,prior.y+prior.height))
            if(right>x&&bottom>y)bounds={x,y,width:right-x,height:bottom-y}
          }
          // Keep a stable capture coordinate system through a gesture. Even
          // sub-ulp differences from regrouping bounds used to change the
          // compile key on the first move; root motion near a page edge also
          // needs a small guard before expanding/recompiling the capture.
          let b = resident.captureBounds
          if (localizedContentEdit && b && this.viewport) {
            const maxReserve = 2 * (pad + Math.max(48 / this.viewport.view.zoom, bounds.width * .1, bounds.height * .1))
            if (b.width > bounds.width + maxReserve || b.height > bounds.height + maxReserve)
              b = resident.captureBounds = undefined
          }
          const epsilon = Math.max(1, bounds.width, bounds.height) * 1e-9
          const expandPending = resident.expandedTravel === true
          resident.expandedTravel = false
          if (!b || expandPending || bounds.x - pad < b.x - epsilon || bounds.y - pad < b.y - epsilon ||
              bounds.x + bounds.width + pad > b.x + b.width + epsilon || bounds.y + bounds.height + pad > b.y + b.height + epsilon) {
            // The proven final foreground needs only a short movement reserve.
            // The complete old/new footprint and semantic pad remain in bounds;
            // leaving this reserve still expands and recompiles the capture.
            const finalForeground = !!(this.viewport && offsets && resident.finalForeground)
            const localizedDesktop = !!(this.viewport && this.allowIdleWarm && this.sharedClient &&
              this.profile === 'figmaSubpixel' && resident.plan.ids.every(id => resident.localizedBounds?.has(id) && !resident.fixedBounds?.has(id)))
            const shortTravel = this.profile === 'analytic' && resident.plan.ids.every(id => resident.shortTravelBounds?.has(id))
            // The cold vector only reserves a short continuation. The
            // swept bounds and dependency pad still cover the actual move.
            let guard = maskedRotation || bitmapViewport ? pad :
              localizedContentEdit && this.viewport ? pad + Math.max(24 / this.viewport.view.zoom, bounds.width * .05, bounds.height * .05) :
              coldInnerShadow && this.viewport ? pad + 4 / this.viewport.view.zoom :
              boundedAnalyticLeaf && this.viewport ?
                pad + Math.max((coldOverviewVector ? 72 : 96) / this.viewport.view.zoom, bounds.width * .05, bounds.height * .05) :
              shortTravel && this.viewport ? pad + Math.max(16 / this.viewport.view.zoom, bounds.width * .05, bounds.height * .05) :
              finalForeground ? pad + Math.max(32 / this.viewport!.view.zoom, bounds.width * .05) :
              localizedDesktop ? pad + Math.max(48 / this.viewport!.view.zoom, bounds.width * .05, bounds.height * .05) :
              pad + Math.max(64, this.viewport ? 96 / this.viewport.view.zoom : 0, bounds.width * .05, bounds.height * .05)
            if (!maskedRotation && !bitmapViewport && !localizedContentEdit &&
                this.viewport && resident.plan.ids.every(id => resident.localizedBounds?.has(id)) &&
                (expandPending || (!finalForeground && !localizedDesktop && !shortTravel))) {
              const travelPx = expandPending ? 320 : 256
              const travelGuard = Math.max(guard, pad + travelPx / this.viewport.view.zoom)
              if ((bounds.width + 2 * travelGuard) * (bounds.height + 2 * travelGuard) * resident.scale ** 2 <= 4_194_304)
                guard = travelGuard
            }
            if (import.meta.env.VITE_DESIGN_CANONICAL_VECTOR_TRAVEL !== '0' && boundedAnalyticLeaf &&
                this.viewport && resident.scale < 2 && this.usesCanonicalOpticalRelease(resident)) {
              // A bounded vector can keep its native lease through a larger
              // change of direction at overview zoom. The expanded window
              // must fit the existing queued-gesture surface limit.
              const travel = pad + (coldOverviewVector ? 72 : 120) / this.viewport.view.zoom
              const rasterWidth = Math.ceil((bounds.width + travel * 2) * resident.scale) + 1
              const rasterHeight = Math.ceil((bounds.height + travel * 2) * resident.scale) + 1
              if (travel > guard && rasterWidth * rasterHeight <= 524288) guard = travel
            }
            let capture = { x:bounds.x-guard,y:bounds.y-guard,width:bounds.width+guard*2,height:bounds.height+guard*2 }
            const local = offsets?.get(resident.plan.ids[0])
            if (!b && coldInnerShadow && local && this.viewport && input.sequence > 0 &&
                import.meta.env.VITE_DESIGN_COLD_DIRECTIONAL_CAPTURE !== '0') {
              // Reserve one continuation in the actual first input's direction.
              // The visible window remains the old and moved paint footprint.
              const [a,b,c,d] = resident.parentLinear?.get(resident.plan.ids[0]) ?? [1,0,0,1]
              const reserve = 72 / this.viewport.view.zoom
              const dx = a * local.x + c * local.y, dy = b * local.x + d * local.y
              const x = Math.sign(dx) * reserve, y = Math.sign(dy) * reserve
              const ahead = { x:capture.x+Math.min(0,x),y:capture.y+Math.min(0,y),
                width:capture.width+Math.abs(x),height:capture.height+Math.abs(y) }
              if (Math.ceil(ahead.width*resident.scale)*Math.ceil(ahead.height*resident.scale) <= 262144)
                capture = ahead
              if (import.meta.env.VITE_DESIGN_COLD_BIDIRECTIONAL_CAPTURE !== '0') {
                // The padded footprint already covers the shape and its effect.
                // Use the travel reserve as the outer margin on both sides.
                const margin = Math.max(guard, reserve)
                const bidirectional = { x: bounds.x-margin, y: bounds.y-margin,
                  width: bounds.width+margin*2, height: bounds.height+margin*2 }
                const scale = resident.scale
                const width = Math.ceil((bidirectional.x+bidirectional.width)*scale)-Math.floor(bidirectional.x*scale)
                const height = Math.ceil((bidirectional.y+bidirectional.height)*scale)-Math.floor(bidirectional.y*scale)
                if (width * height <= 262144) capture = bidirectional
              }
            }
            b = resident.captureBounds = expandedInteractionCapture(b, capture, resident.scale)
          }
          const reduced=allowsReducedSampling(this.qualityZoom)
          // Gesture-time adaptive density (strict opt-in): a still-moving
          // capture above the pixel budget rasterizes at a budget-based
          // stepped density instead of full zoom*DPR. Settled exact tiles and
          // the low-zoom reduced tier are unchanged.
          const gestureScale = interactionAdaptiveScale(resident.scale, b, this.props?.active === true, reduced)
          const adaptive = gestureScale !== resident.scale
          if(!adaptive && !reduced && b.width*b.height*resident.scale**2>8_000_000){
            // Spend the native pixel budget on visible output, not speculative
            // movement guard. A later pose can expand/rebase the exact capture.
            const area=8_000_000/resident.scale**2
            const guard=Math.max(0,Math.min(pad,(-(bounds.width+bounds.height)+Math.sqrt((bounds.width-bounds.height)**2+4*area))/4))
            b=resident.captureBounds={x:bounds.x-guard,y:bounds.y-guard,width:bounds.width+2*guard,height:bounds.height+2*guard}
          }
          let scale = reduced ? Math.min(resident.scale, 8192 / Math.max(1, b.width, b.height),
            Math.sqrt(4_194_304 / Math.max(1, b.width * b.height))) : gestureScale
          const targetScale=scale
          this.lastSamplePrepareMs = performance.now() - started
          let result: KernelResult | undefined, width = 1, height = 1, originX = 0, originY = 0, phaseX = 0, phaseY = 0
          let capturedTiles: CompositeTile[] | undefined
          this.client ??= this.sharedClient || new KernelClient()
          const client = this.client
          for (let attempt = 0; attempt < 5 && current(); attempt++) {
            causeAttempt=attempt+1;causePhase=1;causeBranch=0
            // Capture on the world pixel lattice. A fractional capture origin
            // adds a second resampling phase when the final pose joins the page.
            originX = Math.floor(b.x * scale); originY = Math.floor(b.y * scale)
            width = Math.max(1, Math.ceil((b.x + b.width) * scale) - originX)
            height = Math.max(1, Math.ceil((b.y + b.height) * scale) - originY)
            b = resident.captureBounds = { x: originX / scale, y: originY / scale, width: width / scale, height: height / scale }
            // HQ resolve also has screen-anchored byte dithering. Use the
            // settled tile compiler/camera instead of relocating a whole
            // resolved snapshot or applying an unscaled interaction window.
            if(this.sharedClient && this.profile==='figma')resident.tiledExact=true
            const renderTiles = async () => {
              causePhase=1;causeBranch=2
              // Use the settled canvas's computation camera too. Re-anchoring
              // exact geometry at the capture origin changes floating-point
              // operation order, even if the final world position is identical.
              const raster=this.viewport?canvasRasterPlan(this.viewport.view,scale/this.viewport.view.zoom,
                this.viewport.width,this.viewport.height,{rasterProfile:this.profile,samplingScale:scale,exactPhase:!reduced}):
                {camera:{x:0,y:0,zoom:scale},phase:{x:0,y:0}}
              const plan=interactionCaptureTiles(originX,originY,width,height,scale).map(tile=>({...tile,
                phaseX:raster.phase.x,phaseY:raster.phase.y})), staged:CompositeTile[]=[]
              try {
                causePhase=2;causeBranch=2
                const result=await client.render(document,{pageId:resident.plan.pageId,width,height,
                  view:raster.camera,transparent:false,grid:false,rasterProfile:this.profile,
                  interactionOwner:this.interactionOwner,interactionGeneration:token,interactionBranch:2,
                  livePreview:true,renderIntent:'preview',interactionChannel:!!this.sharedClient,
                  tileViewport:plan,tilePrepareViewport:{x:originX+Math.floor(raster.camera.x)-1,
                    y:originY+Math.floor(raster.camera.y)-1,w:width+2,h:height+2}},
                  false,this.backend,false,false,undefined,tile=>{
                    staged.push({...tile,serial:serial--})
                  }, signal)
                causePhase=3
                if(!current())throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                if(staged.length!==plan.length)throw Error('Incomplete exact interaction tile group')
                capturedTiles=staged
                return result
              } catch(error) {
                for(const tile of staged)tile.bitmap?.close()
                client.releasePresented(staged.flatMap(tile=>tile.gpuTile?[tile.gpuTile]:[]))
                throw error
              }
            }
            try {
              if(resident.tiledExact){result=await renderTiles();break}
              const nativeDensity = scale === resident.scale && !adaptive
              // Fractional bitmap drags need exact new coverage at overview
              // zoom. Keep them on one native compiler lease when the capture
              // already has full device density.
              const nativeImagePose = nativeDensity && this.overviewImagePose(resident)
              const localNativePose = reduced && nativeDensity && resident.plan.ids.every(id=>resident.shortTravelBounds?.has(id)) &&
                import.meta.env.VITE_DESIGN_LOW_ZOOM_NATIVE_POSE !== '0'
              const canonical=this.viewport?canvasRasterPlan(this.viewport.view,scale/this.viewport.view.zoom,
                this.viewport.width,this.viewport.height,{rasterProfile:this.profile,samplingScale:scale,exactPhase:nativeDensity}):undefined
              const nativeRegionalCapture = import.meta.env.VITE_DESIGN_RR_ANALYTIC_BOUNDS !== '0' &&
                this.profile === 'analytic' && nativeDensity && scale >= 2 && !!this.sharedClient && !!offsets && !resident.affine
              const worldCapture=!!this.sharedClient && !reduced && this.profile!=='figma' && this.profile!=='figmaSoftware' &&
                canonical?.camera.x===0 && canonical?.camera.y===0
              const canonicalCapture = !!((maskedRotation && nativeDensity || nativeImagePose ||
                boundedAnalyticLeaf && nativeDensity || nativeRegionalCapture) && canonical) ||
                (import.meta.env.VITE_DESIGN_CANONICAL_CAPTURE==='1'||exactInnerShadowGesture(resident)||!!resident.foregroundExclusions&&foregroundSafe&&!resident.affine)&&this.allowIdleWarm&&!!this.sharedClient&&nativeDensity&&
                this.profile==='figmaSubpixel'&&!!canonical
              phaseX = canonical?.phase.x || 0; phaseY = canonical?.phase.y || 0
              const captureCamera=canonicalCapture?canonical!.camera:{x:worldCapture?0:-originX+phaseX,y:worldCapture?0:-originY+phaseY,zoom:scale}
              // Keep the already-established camera arithmetic, but tell the
              // compiler the actual consumed output. A localized capture that
              // omits this region still prepares/allocates a whole page graph.
              const boundedCapture=this.allowIdleWarm&&!!this.sharedClient&&(
                (import.meta.env.VITE_DESIGN_BOUNDED_POSE_CAPTURE === '1' ||
                  resident.containedForeground && import.meta.env.VITE_DESIGN_BOUNDED_POSE_CAPTURE !== '0') &&
                  !reduced && this.profile === 'figmaSubpixel' ||
                localNativePose&&(this.profile==='figmaSubpixel'||this.profile==='analytic')) ||
                (localizedContentEdit && !!this.sharedClient && !reduced && (this.profile==='figmaSubpixel'||this.profile==='analytic'))
              let captureViewport=canonicalCapture?{x:originX+Math.floor(captureCamera.x),y:originY+Math.floor(captureCamera.y),w:width,h:height}:
                worldCapture?{x:originX,y:originY,w:width,h:height}:boundedCapture?{x:0,y:0,w:width,h:height}:undefined
              let fixedClippedViewport = false
              const viewport = this.viewport
              const clippedBoard = resident.clippedViewportRevision === viewportRevision && nativeDensity && !resident.affine
              // A magnified backdrop can reserve more than the whole window
              // for motion. Clip only an idle capture on the canonical lattice.
              // The compiler still sees the full source and its filter halo.
              const clipBackdrop = viewport && nativeRegionalCapture && canonicalCapture && !resident.active &&
                this.idleWarmCapture?.resident === resident && resident.plan.ids.length === 1 &&
                !this.props?.retainedBoardStandby && desktopBridge()?.platform === 'win32' &&
                width * height > Math.ceil(viewport.width * viewport.dpr) * Math.ceil(viewport.height * viewport.dpr) &&
                projectedNode(resident.plan.document, resident.plan.ids[0])?.effects.some(effect => effect.visible && effect.kind === 'background-blur')
              if ((clippedBoard || clipBackdrop) && viewport &&
                  !resident.containedForeground && this.profile === 'analytic') {
                const x = captureCamera.x - viewport.view.x * viewport.dpr
                const y = captureCamera.y - viewport.view.y * viewport.dpr
                const w = Math.ceil(viewport.width * viewport.dpr), h = Math.ceil(viewport.height * viewport.dpr)
                // Keep the original computation camera. Only the consumed
                // output is smaller, and every edge is on its pixel lattice.
                if ([x, y, w, h].every(Number.isSafeInteger) && Math.abs(x) <= 16_000_000 && Math.abs(y) <= 16_000_000 &&
                    w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 8_388_608) {
                  captureViewport = { x, y, w, h }
                  fixedClippedViewport = true
                  originX = x - Math.floor(captureCamera.x)
                  originY = y - Math.floor(captureCamera.y)
                  width = w; height = h
                  const { view, width: cssWidth, height: cssHeight } = viewport
                  bounds = { x: -view.x / view.zoom, y: -view.y / view.zoom, width: cssWidth / view.zoom, height: cssHeight / view.zoom }
                }
              }
              causePhase=2;causeBranch=3
              // The pointer sample can arrive before React publishes gesture
              // props. A sequenced input can claim direct preparation for
              // this exact native capture as soon as it arrives.
              const firstMovedCapture = import.meta.env.VITE_DESIGN_COLD_FIRST_MOVED_CAPTURE !== '0' &&
                nativeDensity && !!captureViewport && input.sequence > 0 && !resident.held &&
                (coldInnerShadow || coldOverviewVector)
              const options: KernelOptions = { pageId: resident.plan.pageId, width, height,
                view:captureCamera,transparent:false,grid:false,...(bitmapViewport||exactInnerShadowGesture(resident)||boundedAnalyticLeaf?{checkerboard:false}:{}),
                ...(captureViewport?{captureViewport}:{}),
                interactionOwner: this.interactionOwner, interactionGeneration: token, interactionBranch: 3,
                rasterProfile: this.profile, livePreview: true, retainInteractionGraph: true, interactionSelection: resident.plan.ids,
                interactionNative: !!resident.affine || !reduced || localNativePose || nativeImagePose,
                interactionAffine: !!resident.affine, interactionLocalFootprint: resident.containedForeground,
                ...(firstMovedCapture ? { interactionFirstMovedCapture: true } : {}),
                ...(exactInnerShadowGesture(resident) && this.idleWarmCapture?.prepareBeforeFrame && this.idleWarmCapture.resident === resident &&
                  !resident.active ? { interactionLocalIdleCapture: true } : {}),
                ...(boundedAnalyticLeaf && nativeDensity && captureViewport ? { interactionBoundedLeaf: true } : {}),
                ...(clippedBoard ? { interactionClippedBoard: true } : {}),
                ...(fixedClippedViewport && this.idleWarmCapture?.resident===resident && !resident.active
                  ? { interactionClippedIdleCapture: true, interactionRetainedBoardStandby: this.isRetainedBoardStandby } : {}),
                ...(maskedRotation && nativeDensity ? { interactionFixedMask: true } : {}),
                ...(exactInnerShadowGesture(resident)&&roots?.get(resident.plan.ids[0])&&!resident.repairBounds?{interactionBaseFill:roots.get(resident.plan.ids[0])}:{}),
                renderIntent: 'preview', interactionChannel: !!this.sharedClient,
                interactionWindowFixed: fixedClippedViewport || !!resident.affine || resident.plan.ids.every(id=>resident.fixedBounds?.has(id)),
                ...(fixedClippedViewport ? { interactionWindow: captureViewport } :
                  this.viewport ? { interactionWindow: { x: bounds.x*scale+captureCamera.x,
                  y:bounds.y*scale+captureCamera.y,
                  w: bounds.width * scale, h: bounds.height * scale } } : {}) }
              if (!firstMovedCapture && import.meta.env.VITE_DESIGN_COLD_POSE_BOOTSTRAP !== '0' && coldInnerShadow &&
                  nativeDensity && captureViewport && input.sequence > 0 && !resident.held) {
                try {
                  result = await client.render(resident.plan.document, { ...options, interactionColdBootstrap:true },
                    false, this.backend, false, false, undefined, undefined, signal)
                  // The borrowed texture contains the authored pose. Publish
                  // it with sequence zero and forward only the newest input
                  // to the native lease once ownership is established.
                  if (current() && !this.livePending) {
                    this.livePending = document
                    this.livePendingOrder = sampleOrder
                  }
                  document = resident.plan.document
                  input = { sequence:0, at:0 }
                  sampledOffsets = interactionOffsets(resident.plan, document)
                  capturedCommands = this.captureMoveOverlay(document, resident, sampledOffsets)
                } catch (error) {
                  if (!String(error).includes('LOCAL_BOOTSTRAP_UNAVAILABLE') || !current()) throw error
                }
              }
              result ??= await client.render(document, options, false, this.backend, false, false, undefined, undefined, signal)
              causePhase=3
              break
            } catch (error) {
              if (!current()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
              if(!reduced && !resident.tiledExact && recoverableInteractionBudget(error)){
                // Keep the previous complete pose until every replacement
                // tile is ready. The kernel owns backdrop halo and HQ resolve.
                resident.tiledExact=true
                result=await renderTiles();break
              }
              if (!reduced || attempt === 4 || !/PREVIEW_BUDGET|GPU.*(?:budget|预算)/i.test(String(error))) throw error
              if(import.meta.env.DEV)console.debug('[interaction-budget]',JSON.stringify({scale,reason:String(error)}))
              scale = targetScale * [.7,.5,.25,.125][attempt]
            }
          }
          if (!current()) {
            this.traceHandoff(5,5,sampleOrder,token)
            result?.bitmap?.close();for(const tile of capturedTiles||[])tile.bitmap?.close()
            client.releasePresented([...(result?.gpuTile?[result.gpuTile]:[]),...(capturedTiles||[]).flatMap(t=>t.gpuTile?[t.gpuTile]:[])])
            return
          }
          if (sampleOrder < this.completePageOrder) {
            this.traceHandoff(5,4,sampleOrder,token)
            // The exact page has already advanced past this in-flight sample.
            // Never bring the old pose back; keep the page and the warm owner.
            result?.bitmap?.close(); for (const tile of capturedTiles || []) tile.bitmap?.close()
            client.releasePresented([...(result?.gpuTile ? [result.gpuTile] : []), ...(capturedTiles || []).flatMap(t => t.gpuTile ? [t.gpuTile] : [])])
            continue
          }
          if (!result || !capturedTiles && !result.gpuTile && !result.bitmap && result.bytes.length !== width * height * 4) throw Error('交互场景像素不完整')
          let completedOffsets = sampledOffsets
          if(!interactionTransformsOnly(resident.plan,document)){
            // A reparent/content preview has now produced a complete kernel
            // capture. Only this completion may become the new pose baseline;
            // changing it before the await would reinterpret old pixels using
            // new parent matrices. Keep pending newer captures and their order.
            resident.plan={document,pageId:resident.plan.pageId,ids:[...resident.plan.ids],layers:[]}
            resident.affinePlan=undefined
            completedOffsets=new Map(resident.plan.ids.map(id=>[id,{x:0,y:0}]))
            resident.offsets=completedOffsets
            const entries=this.props?.scene?.entriesFor(document,resident.plan.pageId,this.props.epoch)??scene(document,resident.plan.pageId)
            Object.assign(resident,buildInteractionDependencyScope(document,resident.plan.pageId,entries,resident.plan.ids,
              {zoom:this.qualityZoom,dpr:this.viewport?.dpr||1,allowFixedBackdrop:!resident.affine}))
            this.patchBase=undefined;this.affineBase=undefined
            if(this.latestPatch&&!interactionTransformsOnly(resident.plan,this.latestPatch.document)){this.latestPatch=undefined;this.latestCandidate=undefined}
            else if(this.latestCandidate&&!interactionTransformsOnly(resident.plan,this.latestCandidate))this.latestCandidate=undefined
          }
          // Remember a successful budget negotiation. Retrying an oversized
          // capture on every pointer sample discarded the warmed GPU caches.
          // An adaptively reduced gesture sample must not overwrite the full
          // device-density record: post-gesture density bookkeeping and the
          // next gesture's demand computation both read resident.scale.
          if (this.viewportRevision === viewportRevision && !adaptive) resident.scale = scale
          resident.visibleBounds = this.viewport ? { ...bounds } : undefined
          if (input.sequence > 0) resident.maskWarmOnly = false
          this.poseEvent(2,0,input.sequence,2)
          this.lastPresentedInput = input
          this.error = ''
          resident.held=undefined
          resident.retainedFallback = false
          resident.sampleOrder = sampleOrder
          this.traceHandoff(4,0,sampleOrder,token)
          resident.displayedOffsets=completedOffsets||undefined
          resident.displayedTransforms = Object.fromEntries(resident.plan.ids.map(id => [id, [...projectedNode(document, id).transform] as Matrix]))
          resident.workerPoses=!capturedTiles && result.residentInteraction===true
          resident.foregroundCapture=foregroundSafe
          this.inlineDisabled=false
          for (const tile of resident.tiles) tile.bitmap?.close()
          resident.tiles = capturedTiles || [{ key: `interaction-live:${token}`, serial: serial--,
            x: originX, y: originY, width, height, zoom: scale, phaseX, phaseY, bytes: result.bytes, bitmap: result.bitmap, gpuTile: result.gpuTile }]
          const slots=Object.freeze(resident.tiles.map(tile=>tile.gpuTile||0))
          resident.overlayCapture = { document, tiles:resident.tiles, slots, cohort:Object.freeze({slots}),
            pageId:resident.plan.pageId, epoch:this.sessionEpoch!, generation:token, ids:this.selectionIds(resident.plan),
            overlay:resident.workerPoses && capturedCommands?.authored ? capturedCommands.authored : capturedCommands?.projected }
          this.samples++; this.lastSampleMs = performance.now() - started
          this.lastSampleCompileMs = result.compileMs; this.lastSampleGraphMs = result.graphMs || 0
          this.lastSampleReused = !!result.compileCacheHit
          this.lastSampleGroupHits = result.retainedGroupHits || 0
          this.lastSampleLoadMs = result.loadMs || 0
          if (this.tracing) {
            this.sampleTrace.push({ total: this.lastSampleMs, prepare: this.lastSamplePrepareMs, load: this.lastSampleLoadMs,
              documentForks:result.documentForks,compile: result.compileMs, graph: result.graphMs || 0, finish: result.finishMs || 0,
              fieldMs:result.materialFieldBuildMs,fieldUploadBytes:result.materialFieldUploadBytes,checkpointMs:result.checkpointMs,
              reused: !!result.compileCacheHit, active: !!this.props?.active, backend:result.backend,reason:result.reason,scale,pixels:width*height })
            if (this.sampleTrace.length > 120) this.sampleTrace.shift()
          }
          // Pointer tasks can replace this field across the awaited capture.
          const pending = this.pendingLiveDocument()
          const pendingInput = pending && this.inputs.get(pending)
          if (import.meta.env.VITE_DESIGN_RESIDENT_PENDING_POSE !== '0' && pending && pendingInput &&
              pendingInput.sequence > input.sequence && current() &&
              this.viewportRevision === viewportRevision && resident.workerPoses &&
              !this.inlineDisabled && this.sharedClient && result.gpuTile &&
              interactionTransformsOnly({ ...resident.plan, document }, pending)) {
            const poses=Object.fromEntries(resident.plan.ids.map(id=>[id,projectedNode(pending, id).transform]))
            if(this.foregroundSafeFor(resident,poses,interactionOffsets(resident.plan,pending))===foregroundSafe){
              // Inputs arriving during the first capture can use its warmed
              // worker lease when they still have the same backdrop scope.
              this.livePending = undefined
              this.sharedClient.moveResidentInteraction(result.gpuTile,poses,pendingInput)
            }
          }
          causePhase=4
          this.props?.onReady(); this.changed()
        }
      } catch (error) {
        // Snapshot before recovery microtasks; latest input may change meanwhile.
        const failedCause=captureCause, failedPhase=causePhase, failedAttempt=causeAttempt, failedBranch=causeBranch
        if (current()) {
          const idleWarm = this.idleWarmCapture
          const failedIdleWarm = idleWarm?.generation === token && idleWarm.resident === resident &&
            !resident.active && !this.props?.active
          const deviceLost = renderFailureFields(error).failureCategory === 4 ||
            /device lost|GPU device|has been lost|设备已丢失/i.test(String(error))
          if (String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) {
            // Cancellation is an interrupted preview, not a rendering failure.
            // Clear the request dedup fence so a later prepare or pointer input
            // can retry. Do not call onReady here: that schedules React prepare
            // and would turn repeated cancellations into a self-retry loop.
            this.liveCancelled = true
            this.liveRequested = undefined
          } else if (isZoomSourceHaloAdmission(error)) {
            // The document was synchronized. The whole-page pixel plan was
            // rejected. Keep the last valid focus and do not queue the release
            // sample that would resend the document before the exact canvas.
            this.livePending = undefined
            this.liveRequested = undefined
            this.changed()
          } else if (failedIdleWarm && !deviceLost) {
            // Optional preparation must not disable a selection before its
            // first gesture. Keep this context's failed attempt (no idle loop),
            // while a real gesture can retry the ordinary capture/fallback.
            this.idleWarmFailed = idleWarm
            this.liveDeferred = true; this.liveRequested = undefined
          } else {
            this.error = String(error)
            // apply() must return so Canvas can publish its latest pending patch.
            // Native wrappers may throw synchronously before the first await.
            queueMicrotask(() => {
            if (!current()) return
            const scope = this.recoveryScope, props = this.props
            if (scope && props?.onPreviewFailed && resident.active && !resident.retainedFallback &&
                scope.document === this.liveAuthored && scope.document === props.document && scope.epoch === props.epoch &&
                scope.pageId === resident.plan.pageId && this.sameIds(props.selection) &&
                (scope.serial === captureSerial || !captureHadScope && scope.serial === captureSerial + 1)) {
              // Retire the failed native pose before handing the absolute edit to
              // the editor. A reentrant callback cannot recover this scope twice.
              const failure = { document: scope.document, epoch: scope.epoch, pageId: scope.pageId,
                sequence: this.lastInput.sequence, ids: [...resident.plan.ids] }
              const failureDiagnostic=this.poseLog.enabled?
                observedFailureCause(failedCause,failedPhase,failedAttempt,failedBranch,this.lastInput.sequence,this.generation,this.props?.epoch??0):undefined
              this.poseEvent(7,5,this.lastInput.sequence,0,undefined,failureDiagnostic)
              this.poseEvent(5,5,this.lastInput.sequence,0,undefined,failureDiagnostic)
              this.poseEndedThrough=this.lastInput.sequence
              this.retireRecovery()
              if (resident.tiles[0]?.gpuTile) this.sharedClient?.stopResidentInteraction(resident.tiles[0].gpuTile)
              resident.active = false; this.failedGesture = true; this.inlineDisabled = true
              this.livePending = this.liveRequested = undefined; this.handoff = undefined
              this.clearPoseFeedback(5); this.nextGeneration()
              props.onPreviewFailed(failure)
            }
            })
            this.props?.onReady()
          }
          this.changed()
        }
      }
      finally {
        parentAbort.removeEventListener('abort', abortPose)
        if (this.poseCaptureAbort === poseCapture) this.poseCaptureAbort = undefined
        this.liveRunning = false
        if(this.liveCapture?.generation===token)this.liveCapture=undefined
        if (this.idleWarmCapture?.generation === token && this.idleWarmCapture.resident === resident)
          this.idleWarmCapture = undefined
        // Keep the warmed WASM/font state for the next input sample. The client
        // pool can park this idle GPU without destroying that state when an
        // export or another consumer needs its device slot.
        // A new owner may have queued work while the old job was unwinding.
        if (this.livePending && !this.disposed) { const pending = this.pendingLiveDocument()!, order = this.livePendingOrder; this.liveRequested = undefined; this.renderLive(pending, order) }
      }
    })()
  }
  private releaseClient() {
    if (this.client !== this.sharedClient) this.client?.dispose()
    this.client = null
  }
  private closeResidents(keepFeedback=false) {
    if(this.resident)this.traceHandoff(7,5,this.resident.sampleOrder)
    if(!keepFeedback)this.retireRecovery()
    this.poseEvent(5,this.disposed?6:9)
    this.cancelIdleWarmTimer(); this.idleWarmCapture = undefined
    this.idleWarmAttempt = this.idleWarmFailed = undefined
    if(this.resident?.tiles[0]?.gpuTile)this.sharedClient?.stopResidentInteraction(this.resident.tiles[0].gpuTile)
    for (const tile of this.resident?.tiles || []) tile.bitmap?.close()
    this.failedGesture = false
    if(!keepFeedback)this.poseOrders.clear()
    this.completePageOrder = 0
    this.settledViewport=undefined
    if(!keepFeedback){this.clearPoseFeedback(9);this.liveAuthored=undefined;this.feedbackDeferred=false}
    this.resident = undefined; this.livePending = undefined; this.liveRequested = undefined
    this.liveCancelled = false
    this.liveDeferred = false
    this.latestCandidate=undefined;this.latestPatch=undefined;this.patchBase=undefined;this.affineBase=undefined;this.inlineDisabled=false
    this.endedDocument=undefined
    this.handoff=undefined
    this.handoffCommitUnseen=false
    this.suppressReleasedPose=false
    this.releasedPoseDocument=undefined
    this.boardPromotion = undefined
  }
  dispose() {
    this.disposed = true; this.nextGeneration(); this.releaseClient(); this.pendingDensity = undefined
    this.layerPlanner.clear()
    if (this.props?.control.current === this.control) this.props.control.current = null
    this.closeResidents()
  }
}
