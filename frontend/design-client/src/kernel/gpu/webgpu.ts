import { canScanByteBox, createByteBoxScan } from './byte-box-scan'
import { displayTextureBudget } from './display-budget'
import {DENSE_PAINT_MODE,densePaintWgsl} from './dense-paint-shader'
import {sourceLayerWgsl,sourceImageLayerWgsl} from './source-layer-shader'
import {SOURCE_LAYER_MODE,SOURCE_IMAGE_LAYER_MODE,noteHostedSourceImageLayer} from './source-layer'
import {sourceSolidLayerDisplay} from './source-solid-layers'
import {gaussianPrefixWorthwhile} from './gaussian-selection'
import {sceneEffectScan} from './scene-effect-scan'
import {straight_srgb8_table} from '../../generated/design-kernel/design_kernel'
import {exactArithmeticIdentities} from './exact-arithmetic-identities'
import {BoxPrefix,BOX_PREFIX_BYTES,uniformBoxRadius} from './box-prefix'
import { pageBackgroundProof, pageBackgroundSource, pixelContentProof } from './page-background'
import { textureAllocationError, annotateTextureFailure } from '../../../../design-desktop/src/render-texture-failure.mjs'
import { PassDrawWork } from '../../../../design-desktop/src/render-pass-work.mjs'
import { GRADIENT_PAINT_OVER_MODE, gradientFieldMaximumStop, gradientPaintOverWgsl, gradientFusionWorthwhile } from './gradient-paint-over'
import { captureDeviceDiagnosticRequest, deviceDiagnosticFields, registerDeviceDiagnosticOwner, recordDeviceLifecycle, recordDeviceDiagnostic, recordDeviceCallback, deviceLifecyclePhase, deviceLostReason } from './device-lifecycle-diagnostics'
import { markRenderFailure, renderFailureFields, withRenderFailureStage } from '../render-failure-telemetry'
import { recordGpuDiagnostic, gpuDiagnosticsEnabled } from '../../../../design-desktop/src/render-terminal-diagnostics.mjs'
import { QueueWaitStats, queueWaitReasons, type QueueWaitReason } from './queue-wait-stats'
import { isOptInFlagEnabled } from '../render-flag-policy'
import { ReadbackStagingPool, type ReadbackStagingLease } from './readback-staging-pool'
import { validateLinearImageDimensions, writeLinearImageRows } from './linear-image-rows'
import { adapterPowerPreference, type GpuAdapterPreference } from '../render-policy'
import { textureByteLength } from './texture-byte-length'
/// <reference types="@webgpu/types" />
import defaultVectorShader from '../../../../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl?raw'
import { analyticSolidBatchWgsl, sampledSolidBatchWgsl } from './compositor-solid-shaders'
import { linearToStraightRgba8, minifiedPreviewRgba8, packReadbackRows, unorm8ToFloat32 } from './rgba8'
import { resolvePreviewBytes } from './preview-q12'
import samplingShader from '../../../../../design-studio/crates/design-gpu-packet/shaders/sampling.wgsl?raw'
import { exactFilterWgsl, rationalStubWgsl } from './exact-filter'
import { canvasBlurPassEligible, canvasBlurSceneEligible, canvasBlurGeometry } from './canvas-blur-filter'
import { canvasTextureWgsl } from './canvas-texture-filter'
import { canvasGaussianWgsl } from './canvas-gaussian-filter'
import { unmanagedByteGaussianBox } from './gaussian-region'
import { canvasSpatialBlurWgsl } from './canvas-spatial-blur'
import { ZOOM_MASK_SUMMARY_MODE, ZOOM_MASK_COMPOSITE_MODE, zoomFocusMaskWgsl } from './zoom-focus-mask'
import { exactFilterPacketLayout, exactFilterPacketTexels } from './exact-filter-packet-layout'
import { managedBackgroundEntryPoint, managedBackgroundWgsl } from './managed-background'
import { compositorSpecialization, translatorSamplingSource, type WgslStageEntry } from './wgsl-specialization'
import { RenderBundleCache, decodeFloat16ToFloat32, formatBytesPerPixel, type ManagedLayerFormat, selectManagedLayerFormat } from './render-bundle-cache'
import { baseCompositorModes, compositorModes, constantCompositorModes, SOLID_BIN_DRAW_MODE } from './compositor-modes'
import { coldStartProgramsEnabled, trackProgramBuilds } from './program-builds'
import { gaussianReductionWgsl } from './gaussian-reduction'
import { linearRetainedCaptureWgsl } from './linear-retained-capture'
import { emptyManagedComposeScene } from './empty-scene-compose'
import { TexturePrefix, PREFIX_SCRATCH_BYTES } from './texture-prefix'
import { ByteTentPrefix, type ByteTentPrefixLease, planByteTentPrefix, type ByteTentOptions } from './byte-tent-prefix'
import { prefixModule } from './prefix-module'
import { bridgeDisplayCapability, type HostDisplayColorSpace } from '../host-display-policy'
import { displayPresentationPlan, displaySurfaceColorSpace, displaySurfaceOutcome } from '../display-presentation-plan'
import { POLICY1_BOX_PREFIX_MIN_RADIUS, PREFIX_MIN_RADIUS } from './prefix-band'
import { certifyPrefixRationalBound, prefixRationalBoundBits, type PrefixRationalBoundCertificate } from './prefix-preflight'
import {certifyWidePrefix,certifyLargeWidePrefix,certifyShadowWidePrefix,widePrefixBoundBits,type WidePrefixCertificate} from './prefix-wide-bound'
import { completeFilterAxisSupport } from './opaque-filter'
import { filterSourceWindowUniforms, snapshotFilterSourceWindow, type FilterSourceWindow } from './filter-source-window'
import { displayFilterWgsl, pairedDisplayFilterWgsl, writeBoundedDisplayCoefficients } from './display-filter'
import { VARIABLE_FILTER_LANES, VARIABLE_FILTER_REACH, variableFilterSource } from './variable-filter'
import { displayArithmeticSource } from './display-arithmetic'
import { displayImageSource } from './display-image-source'
import { byteImageCoordinateSource, hostedByteImageSource, imageCoordinateSource } from './image-coordinate-source'
import { hostedStraightFloatInputs, noteHostedStraightImage, straightImageUploadRows } from './source-bitmap-grid'
import { IMAGE_RESOLVE_STEP_MODE, imageResolveStepWgsl } from './image-resolve-step'
import { certifyExactImageRange, imageXTablePlanRange, type ExactImageRange, type ExactImageXTablePlan } from './exact-image-x-table'
import { ImageXTablePipeline, ImageXTableStorage } from './image-x-table-gpu'
import type { ExactImageTable } from './types'
import { scalarCoverageSource, SCALAR_COVERAGE_UNIFORM } from './scalar-coverage'
import { ResidentPresenter, type ResidentFrame } from './resident-presenter'
import { RasterQueuePacer, RASTER_SLICE_COMMANDS } from './raster-queue-pacer'
import { gradientWindowSource } from './gradient-window-source'
import { gradientPhaseFieldLayout, gradientPhaseSource } from './gradient-phase-field'
import { isDisplayBudgetError } from './display-budget'
import byteSamplingShader from '../../../../../design-studio/crates/design-gpu-packet/shaders/byte-sampling.wgsl?raw'
import { areaShaderWgsl } from './area-shader'
import { sampleOnlyAreaShaderWgsl } from './sample-only-area-shader'
import { SampleOnlyAreaPrograms } from './sample-only-area-programs'
import { opaqueSolidShader } from './opaque-solid-shader'
import { hasOpaqueSolidGroups } from './scene-index'
import { rational_tent_kernel_rgba,certified_tent_prefix_plan } from '../../generated/design-kernel/design_kernel'
import type { Driver, Texture, PathMesh, Rect, GpuScene, GpuAdmissionDiagnostic, OpaqueSolidBatch } from './types'
import { parameters, intersect, previewUniforms, type PreviewPresentation } from './types'
import { MAX_SOLID_INSTANCES, SOLID_INSTANCE_FLOATS } from './solid-batch'
import { ANALYTIC_GRADIENT_FLOATS, ANALYTIC_SOLID_FLOATS, ANALYTIC_SOLID_LIMIT, acceptAnalyticGradientBatch } from './analytic-solid-batch'
import { GpuBindingCache } from './binding-cache'
import { ResidentGeometry } from './resident-geometry'
import { ResidentVertices } from './resident-vertices'
import { viewportGrid } from './viewport-solids'
import { ResidentPrograms, type ProgramPlan, uploadProgramSpans, programHistoryWords } from './resident-programs'
import { PipelineRegistry } from './pipeline-registry'
import { encodeSolidBinScene, SolidBinPipeline, SOLID_BIN_MAX_SIDE, SOLID_BIN_SIDE, type SolidBinScene } from './solid-bins'
const vectorShader = import.meta.env?.VITE_DESIGN_ZERO_PHASE_SAMPLING === '1'
  ? defaultVectorShader.replace('const SMP_POINT_FAST:bool=false;', 'const SMP_POINT_FAST:bool=true;')
  : defaultVectorShader

/** `queue.writeTexture` copies its source synchronously, so an ordinary
 * ArrayBuffer view cannot change before that copy and needs no snapshot. A
 * SharedArrayBuffer can be mutated by another thread mid-copy, so it keeps a
 * private snapshot; the uploaded bytes are identical either way. */
function synchronousUploadView(bytes: Uint8Array): Uint8Array {
  return bytes.buffer instanceof ArrayBuffer ? bytes : new Uint8Array(bytes)
}

const maskShader = `struct Params{values:array<vec4<f32>,64>} @group(0) @binding(0) var<uniform> p:Params;
@vertex fn mesh(@location(0) point:vec2<f32>)->@builtin(position) vec4<f32>{return vec4<f32>((point.x-p.values[1].x)/p.values[0].z*2.-1.,1.-(point.y-p.values[1].y)/p.values[0].w*2.-1.,0.,1.);}
@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{return vec4<f32>(f32((i<<1u)&2u)*2.-1.,1.-f32(i&2u)*2.,0.,1.);}
@fragment fn white()->@location(0) vec4<f32>{return vec4<f32>(1);}`

/** Consecutive frames of ≥4× overprovision before a geometry buffer shrinks. */
const CAPACITY_SHRINK_FRAMES = 60
// A second bound in addition to the renderer's unchanged working-set budget.
// Count unique pinned sources conservatively even though their bytes already
// belong to the renderer ledger. Never accumulate an unlimited GPU backlog.
const IMAGE_RETIREMENT_BATCHES = 3
const IMAGE_RETIREMENT_BYTES = 64 * 1024 * 1024
type ImageTableRetirement = {
  tables: readonly ExactImageTable[]
  epoch: number
  complete: boolean
  error?: unknown
}
/** How long a parked driver keeps its (non-lost) device and compiled pipelines
 * between a dispose and the next matching create. Preview-tile budget recovery
 * disposes and immediately re-creates the whole GPU stack; parking lets that
 * re-entry reuse the device and pipelines instead of paying a full
 * adapter/device/pipeline rebuild. Idle entries are reaped so the memory
 * returns when no recovery follows (freeGPUMemoryForWorker semantics). */
const PARKED_REAP_MS = 30_000
function boundedDisplayRadius(radius: number, limit: number, channels = 15) {
  return Number.isFinite(limit) && limit > 0 && limit <= 32 && Number.isFinite(radius) &&
    radius > 0 && radius <= limit && channels === 15 && Math.ceil(Math.fround(radius)) === Math.ceil(radius)
}
function displayFilterPass(enabled: boolean, limit: number | undefined, prepared: boolean,
  u: Float32Array, channels: number, filter?: {kind: 'tent'; radius: number}) {
  if (!enabled || u[16] !== 22 || u[39] === 2 || u[39] === 4) return false
  if (limit === undefined) return true // Existing unbounded web display contract.
  // The rational and display coefficient textures have different layouts.
  // Keep the original radius, not just its rounded uniform, in the decision.
  return prepared && filter?.kind === 'tent' && Math.fround(filter.radius) === u[36] &&
    boundedDisplayRadius(filter.radius, limit, channels)
}
type ParkedDriver = {
  driver: WebGpuDriver
  key: string
  settled: Promise<void>
  reaper: ReturnType<typeof setTimeout>
}

/** Format a bounded, sanitized WebGPU adapter label from `GPUAdapterInfo` so
 * users on dual-GPU Windows hosts can see whether Chromium selected an iGPU
 * or dGPU even when `info.description` is masked to an empty string (#2218). */
export function formatWebGpuAdapterLabel(info?: {
  vendor?: string
  architecture?: string
  device?: string
  description?: string
} | null): string {
  const clean = (raw?: string) =>
    typeof raw === 'string'
      ? raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/[\\/]/g, ' ').replace(/\s+/g, ' ').trim()
      : ''
  const description = clean(info?.description)
  const vendor = clean(info?.vendor)
  const architecture = clean(info?.architecture)
  const device = clean(info?.device)
  let label = description
  if (label && vendor && !label.toLowerCase().includes(vendor.toLowerCase())) {
    label = `${vendor} ${label}`
  }
  if (!label) {
    label = [vendor, architecture, device].filter(Boolean).join(' ')
  }
  return (label || 'WebGPU').slice(0, 96)
}

export class WebGpuDriver implements Driver {
  private gaussianAutoEnabled=import.meta.env.VITE_DESIGN_GAUSSIAN_AUTO!=='0'
  private gaussianPrefixRequested=false
  private fullDensityRegionalGaussian=false
  canvasGaussianPrefixPasses=0
  variableFilterPasses = 0
  private canvasBlurRequested = false
  private canvasUniformBoxPipeline?: GPURenderPipeline
  private canvasUniformBoxFailed = false
  private canvasTexturePipeline?: GPURenderPipeline
  private canvasTextureFailed = false
  private canvasTextureRequested = false
  get canvasTextureReady() { return !!this.canvasTexturePipeline && this.canvasTextureRequested }
  private canvasGaussianRgbaPipeline?: GPURenderPipeline
  private canvasGaussianScalarPipeline?: GPURenderPipeline
  private canvasGaussianFailed = false
  private canvasGaussianRequested = false
  get canvasGaussianReady() { return !!this.canvasGaussianRgbaPipeline && !!this.canvasGaussianScalarPipeline && this.canvasGaussianRequested }
  private canvasBlurPipelines: GPURenderPipeline[] = []
  private canvasBlurScalarPipeline?: GPURenderPipeline
  private canvasBlurAlphaPipeline?: GPURenderPipeline
  private canvasBlurRgbaPipeline?: GPURenderPipeline
  private canvasSpatialPipelines = new Map<number, GPURenderPipeline>()
  private zoomFocusMaskModule?: GPUShaderModule
  private zoomFocusMaskRequested = false
  private focusCaptureRequested = false
  private focusRasterSubmitted = 0
  private focusRasterCompleted = 0
  private clippedRasterSubmitted?: { epoch: number; sequence: number }
  private clippedRasterObserved = 0
  get zoomFocusMask() {
    return this.zoomFocusMaskRequested && this.canvasSpatialPipelines.has(ZOOM_MASK_SUMMARY_MODE) &&
      this.canvasSpatialPipelines.has(ZOOM_MASK_COMPOSITE_MODE)
  }
  private canvasSpatialFailed = new Set<number>()
  private canvasSpatialModule?: GPUShaderModule
  private canvasBlurFailed = false
  canvasBlurPasses = 0
  canvasMotionBlurPasses = 0
  canvasZoomBlurPasses = 0
  private drawWork = new PassDrawWork()
  drawWorkSnapshot(){return {...this.drawWork?.snapshot(),...(gpuDiagnosticsEnabled()?{
    fastSampleOnlyPasses:this.sampleOnlyCoveragePasses||0,fastSampleOnlyPixels:this.sampleOnlyCoveragePixels||0,
    fastPackedCoveragePasses:this.packedCoverageFramePasses||0,fastCanvasBlurPasses:this.canvasBlurPasses||0,
    fastCanvasMotionPasses:this.canvasMotionBlurPasses||0,fastCanvasZoomPasses:this.canvasZoomBlurPasses||0,
  }: {})}}
  private noteDraw(mode:number,count=1,pixels?:number){this.drawCalls+=count;this.drawWork?.draw(mode,count,pixels)}
  private queueWaitStats = new QueueWaitStats(import.meta.env.VITE_DESIGN_QUEUE_WAIT_TIMING === '1')
  private submissionSequence = 0
  private completedSubmissionSequence = 0
  private admissionCompletion?: {
    device: GPUDevice
    epoch: number
    encoder: GPUCommandEncoder
    sequence?: number
  }
  rasterPacing = false
  private rasterPacer?: { device: GPUDevice; pacer: RasterQueuePacer }
  private fenceSequence = 0
  private submitTraceSkipped = 0
  private fenceTraceSkipped = 0
  private retirementTraceSequence = 0
  private retirementTraceSkipped = 0
  private submitQueue(command: GPUCommandBuffer) {
    this.queueWaitStats.submit(() => this.device.queue.submit([command]))
    this.submissionSequence = (this.submissionSequence || 0) + 1
    if (!gpuDiagnosticsEnabled()) return
    // Routine submissions are sampled; every slow/rejected completion below
    // still carries the frozen submission range and workload counters.
    if (this.submissionSequence % 32 !== 1) { this.submitTraceSkipped++; return }
    recordDeviceDiagnostic('gpu-submit', {
      ...captureDeviceDiagnosticRequest(), ...deviceDiagnosticFields(this),
      deviceSubmitSequence: this.submissionSequence, deviceSubmitTraceSkipped: this.submitTraceSkipped, resourceEpoch: this.resourceEpoch,
      drawCalls: this.drawCalls, opaqueTentPasses: this.opaqueTentPasses,
      ...this.drawWorkSnapshot(),
      deviceSubmitTableCount: this.imageTables?.size || 0,
      deviceSubmitTableWidthMax: [...(this.imageTables?.keys() || [])].reduce((max, table) => Math.max(max, table.width), 0),
      deviceSubmitTableHeightMax: [...(this.imageTables?.keys() || [])].reduce((max, table) => Math.max(max, table.height), 0),
      ...this.imageRetirementFields(),
    })
  }
  private waitForQueue(reason: QueueWaitReason, admission?: GpuAdmissionDiagnostic, asynchronous = false, geometryReason = 0) {
    const device = this.device, last = this.submissionSequence || 0
    const enabled = gpuDiagnosticsEnabled()
    const fenceId = this.fenceSequence = (this.fenceSequence || 0) + 1
    const diagnosticIdentity = enabled ? { ...captureDeviceDiagnosticRequest(), ...deviceDiagnosticFields(this),
      deviceFenceResourceEpoch: this.resourceEpoch, deviceFenceCompletedResourceEpoch: this.completedResourceEpoch,
      deviceFenceId: fenceId,
      deviceFenceSubmitFirst: Math.min(last, (this.completedSubmissionSequence || 0) + 1), deviceFenceSubmitLast: last,
      deviceFenceAsync: Number(asynchronous), deviceFenceGeometryReason: geometryReason, deviceGpuTimingEnabled: Number(!!this.timingQueries),
      ...this.imageRetirementFields(),
      drawCalls: this.drawCalls, opaqueTentPasses: this.opaqueTentPasses,
      ...this.drawWorkSnapshot(),
      deviceSubmitTraceSkipped: this.submitTraceSkipped || 0,
      deviceSubmitTableCount: this.imageTables?.size || 0,
      deviceSubmitTableWidthMax: [...(this.imageTables?.keys() || [])].reduce((max, table) => Math.max(max, table.width), 0),
      deviceSubmitTableHeightMax: [...(this.imageTables?.keys() || [])].reduce((max, table) => Math.max(max, table.height), 0),
    } : undefined
    const sampled = fenceId % 32 === 1
    const started = enabled ? performance.now() : 0
    const reasonCode = queueWaitReasons.indexOf(reason)+1
    if (enabled && sampled) recordDeviceDiagnostic('fence', { ...admission, ...diagnosticIdentity, reasonCode, deviceFencePhase: 1, deviceFenceTraceSkipped: this.fenceTraceSkipped || 0 })
    // A background completion observation is not a blocking finish wait. Keep
    // it out of QueueWaitStats' cpu-queue-completion-wait totals/histogram.
    const pending = asynchronous ? (() => { try { return device.queue.onSubmittedWorkDone() } catch (error) { return Promise.reject(error) } })() :
      this.queueWaitStats.wait(reason, () => device.queue.onSubmittedWorkDone(), () => this.lost)
    const ended = (outcome: number) => {
      if (!enabled) return
      const elapsed = performance.now()-started
      if (!sampled && outcome === 1 && elapsed < 32) { this.fenceTraceSkipped++; return }
      recordDeviceDiagnostic('fence', { ...admission, ...diagnosticIdentity, reasonCode,
        deviceFenceTraceSkipped: this.fenceTraceSkipped || 0,
        deviceFencePhase: 2, deviceFenceOutcome: outcome, queueWaitMs: elapsed,
        deviceCompletedSubmitSequence: this.completedSubmissionSequence || 0,
        resourceEpoch: this.resourceEpoch, completedResourceEpoch: this.completedResourceEpoch })
    }
    return pending.then(() => {
      if (!this.lost && this.device === device) this.completedSubmissionSequence = Math.max(this.completedSubmissionSequence || 0, last)
      ended(this.lost ? 3 : 1)
    }, error => { ended(this.lost ? 3 : 2); throw markRenderFailure(error, { failureStage: 9 }) })
  }
  private bindingCache = new GpuBindingCache()
  private renderBundles = new RenderBundleCache()
  private renderBundlesEnabled = import.meta.env.VITE_DESIGN_RENDER_BUNDLES === '1'
  private displayHalfFloatEnabled = import.meta.env.VITE_DESIGN_DISPLAY_HALF_FLOAT === '1'
  // Rollout gate until real-device validation and timings are available. The
  // static-offset route remains an exact negative control for bisection.
  private dynamicUniformBindings = import.meta.env.VITE_DESIGN_DYNAMIC_UNIFORMS !== '0'
  resourceEpoch = 0
  completedResourceEpoch = 0
  private rationalKernelBounds = new WeakMap<Texture, { packet: PrefixRationalBoundCertificate; resource: unknown; width: number; height: number }>()
  private wideKernelBounds = new WeakMap<Texture,{packet:WidePrefixCertificate;resource:unknown;width:number;height:number}>()
  private shadowKernelBounds = new WeakMap<Texture,{packet:WidePrefixCertificate;resource:unknown;width:number;height:number;radius:number}>()
  private shadowKernelProof(kernel:Texture|undefined,radius:number) {
    if(import.meta.env.VITE_DESIGN_BOUNDED_SHADOW_TENT==='0'||!this.managed||!this.certifiedFilter||this.displayMath||this.hdr)return
    const proof=kernel&&this.shadowKernelBounds?.get(kernel)
    if(!proof||!Object.is(radius,proof.radius)||!this.textures.has(kernel!)||kernel!.resource!==proof.resource||
      kernel!.width!==proof.width||kernel!.height!==proof.height||!widePrefixBoundBits(proof.packet,radius))return
    return proof.packet
  }
  private pipelines = new PipelineRegistry()
  private readonly emptySceneComposeEnabled = import.meta.env.VITE_DESIGN_EMPTY_SCENE_COMPOSE === '1'
  private curveMirror = new ResidentGeometry()
  private vertexMirror = new ResidentVertices()
  private bankVertices = false
  private sparseVertexUpload = false
  private geometryUploadBytes = 0
  private rasterReadbackBytes = 0
  /** Bounded MAP_READ staging reuse; retired by releaseFrameResources on
   * device loss, park and teardown. */
  private readonly readbackStaging = new ReadbackStagingPool(isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_READBACK_STAGING_POOL'))
  private crossDeviceBitmaps = 0
  private residentCaptures = 0
  private programArena = new ResidentPrograms()
  private recyclePrograms = false
  private scenePrograms?: NonNullable<PathMesh['area']>[]
  private programOffsets?: Map<number,number>
  private programGpuValid = false
  private programArenaActive = false
  private preparedGeometryOwner?: {
    device: GPUDevice; generation: number; vertices?: GPUBuffer; curves?: GPUBuffer
  }
  private programHits = 0
  private programHitBytes = 0
  private readonly sampleOnlyCoverageEnabled = import.meta.env.VITE_DESIGN_SAMPLE_ONLY_COVERAGE !== '0'
  private readonly sparseCoverageEnabled = import.meta.env.VITE_DESIGN_SPARSE_COVERAGE === '1'
  private sampleOnlyRequested = false
  private sampleOnlyPrograms = new SampleOnlyAreaPrograms()
  private sampleOnlyPreparing?: Promise<void>
  private sampleOnlyUnavailable = false
  private sampleOnlyColorPipeline?: GPURenderPipeline
  private sampleOnlyBytePipeline?: GPURenderPipeline
  private sampleOnlyScalarPipeline?: GPURenderPipeline
  private readonly packedCoverageEnabled = import.meta.env.VITE_DESIGN_PACKED_COVERAGE === '1'
  private packedCoveragePipeline?: GPURenderPipeline
  packedCoveragePasses = 0
  private packedCoverageFramePasses = 0
  private sampleOnlyDispatch?: { target: Texture; uniform: Float32Array; buffer: GPUBuffer; epoch: number }
  private sampleOnlyCoveragePasses = 0
  private sampleOnlyCoveragePixels = 0
  private sampleOnlyCoverageLifetimePasses = 0
  private sampleOnlyCoverageLifetimePixels = 0
  private sampleOnlyCoverageEligibleScenes = 0
  private boxPrefix?:BoxPrefix
  private boxPrefixFailed=false
  private boxKernels=new WeakMap<Texture,{radius:number;resource:unknown;width:number;height:number}>()
  private backgroundScene?: ReturnType<typeof pageBackgroundSource>
  private contentScene?: ReturnType<typeof pixelContentProof>
  private tileCamera?: GpuScene['view']
  captureDisplay = false
  get windowedGradientFields(){return this.managed&&!this.hdr&&import.meta.env.VITE_DESIGN_GRADIENT_WINDOW_FIELDS!=='0'}
  get gradientPhaseFields(){return this.managed && !this.hdr && import.meta.env.VITE_DESIGN_GRADIENT_PHASE_FIELDS !== '0'}
  private presenter?: ResidentPresenter
  private presentationDevice?:GPUDevice
  /** 1 when the browser refused the requested canvas tag and this surface was
   * re-configured with sRGB. Diagnostic scalar only; never document content. */
  private surfaceFallback = 0
  private lifecycleFields() {
    const counters = this.presenter?.diagnosticFields()
    return { ...counters, ...deviceDiagnosticFields(this), deviceCounterMask: counters?.deviceCounterMask ?? 0,
      displaySurfaceFallback: this.surfaceFallback }
  }
  attachPresenter(canvas: OffscreenCanvas, report: (stats: Record<string, unknown>) => void, atomic=false) {
    if(this.presenter)this.presenter.attachCanvas(canvas,atomic)
    else this.presenter=new ResidentPresenter(this.presentationDevice||this.device, canvas, this.format, report,atomic,
      this.presentationDevice ? undefined : completion=>this.observeResidentRasterCompletion(completion), this.displayBudgetBytes)
  }
  private observeResidentRasterCompletion(completion: Promise<void>) {
    // Snapshot the last fully validated raster before awaiting the compositor
    // fence. A later encoder may still be open when this promise resolves.
    const focus = this.focusRasterSubmitted, clipped = this.clippedRasterSubmitted, device = this.device
    const observeFocus = focus > this.focusRasterCompleted
    const observeClipped = clipped && clipped.epoch > Math.max(this.completedResourceEpoch, this.clippedRasterObserved)
    if (!observeFocus && !observeClipped) return
    if (observeClipped) this.clippedRasterObserved = clipped.epoch
    void completion.then(() => {
      if (this.device !== device || this.lost || this.disposed) return
      if (observeFocus) this.focusRasterCompleted = Math.max(this.focusRasterCompleted, focus)
      if (observeClipped) {
        this.completedResourceEpoch = Math.max(this.completedResourceEpoch, clipped.epoch)
        this.completedSubmissionSequence = Math.max(this.completedSubmissionSequence, clipped.sequence)
      }
    }, () => {})
  }
  acceptPresentation(token:number,accepted=true){return this.presenter?.acceptPresentation(token,accepted)}
  hasDeferredPosePresentation(slot:number){return this.presenter?.hasDeferredPosePresentation(slot) ?? false}
  cancelQueuedPoseRepaint(frame:ResidentFrame,slot:number,owner:string|undefined,sequence:number){
    this.presenter?.cancelQueuedPoseRepaint(frame,slot,owner,sequence)
  }
  waitForQueuedFrame(frame:ResidentFrame, signal?:AbortSignal) { return this.presenter?.waitForQueuedFrame(frame, signal) }
  presentFrame(frame: ResidentFrame) {
    this.presenter?.draw(frame)
    // The first presented frame of a scene that draws something asks for the
    // two programs later frames may adopt: none of them competed with the
    // programs a first frame waited for, and a blank canvas never needs them.
    if (this.displayUpgradesWanted && !this.displayUpgrades) void this.requestDisplayUpgrades().catch(() => {})
    this.schedulePipelineWarmup()
  }
  /** Both programs a displayed frame may run ahead of, once per device. The
   * registry keeps a failed build, and so does the device: a frame that
   * follows it rejects with that error instead of drawing without it. */
  private requestDisplayUpgrades() {
    return this.displayUpgrades ??= this.pipelines.prepare(['shadow-over', 'analytic-solid']).then(
      () => {}, error => { this.displayUpgradeFailure = { error }; throw error })
  }
  releasePresented(ids: number[]) { this.presenter?.release(ids) }
  replacePresented(slot:number,next:number){this.presenter?.replace(slot,next)}
  snapshotExactClippedViewport(...args: Parameters<ResidentPresenter['snapshotExactClippedViewport']>) { return this.presenter?.snapshotExactClippedViewport(...args) }
  reserveRetainedPoseSlot(width: number, height: number) { return this.presenter?.capture(width, height).id }
  saveClippedBackground(...args: Parameters<ResidentPresenter['saveClippedBackground']>) { return this.presenter?.saveClippedBackground(...args) }
  saveClippedRegion(...args: Parameters<ResidentPresenter['saveClippedRegion']>) { return this.presenter?.saveClippedRegion(...args) }
  copyClippedPose(...args: Parameters<ResidentPresenter['copyClippedPose']>) { return this.presenter?.copyClippedPose(...args) }

  presentedContentToken(slot:number){return this.lost||this.disposed?undefined:this.presenter?.contentToken(slot)}
  tagExactTile(...args: Parameters<ResidentPresenter['tagExactTile']>) { this.presenter?.tagExactTile(...args) }
  forwardPaintDamage(...args: Parameters<ResidentPresenter['forwardPaintDamage']>) { this.presenter?.forwardPaintDamage(...args) }
  restoreExactRasterOwner(retained:object,current:object) { return this.presenter?.restoreExactRasterOwner(retained,current) ?? 0 }
  beginViewportRepair(...args: Parameters<ResidentPresenter['beginViewportRepair']>) { return this.presenter?.beginViewportRepair(...args) }
  snapshotPresented(){return this.presenter?.snapshot()}
  captureInteractionViewport(frame:ResidentFrame){return this.presenter?.captureInteractionViewport(frame)}
  backgroundTile(owner:object,contract:string,view:{x:number;y:number;zoom:number},output:Rect){
    if(this.hdr||this.lost)return
    return this.presenter?.backgroundTile(owner,contract,view,output)
  }
  snapshotPageTranslation(sourceOwner:object,targetOwner:object,offset:{x:number;y:number},width:number,height:number,scale:number,contract:string){
    return this.presenter?.snapshotPageTranslation(sourceOwner,targetOwner,offset,width,height,scale,contract)
  }
  async readContentPixel(u:number,v:number,expected?:import('../resident-presentation').ResidentAcknowledgement){if(!this.presenter)throw Error('No resident display');return this.presenter.readContentPixel(u,v,expected)}
  async captureNavigationTile(id:number,token:number){if(!this.presenter)throw Error('No resident display');return this.presenter.captureNavigationTile(id,token)}
  releaseNavigationTransfer(token:number){this.presenter?.releaseNavigationTransfer(token)}
  async captureContentBitmap(){if(!this.presenter)throw Error('No resident display');return this.presenter.captureContentBitmap()}
  importPresented(bitmap: ImageBitmap) {
    if (!this.presenter) { bitmap.close(); throw Error('No resident display') }
    return this.presenter.import(bitmap)
  }
  readonly supportsDisplayFilters = true
  readonly zeroTextureSampling = true
  readonly constantTextureSampling = true
  readonly sequentialSampleResolve = true
  readonly exactImageResolveStep = true
  // Scene intent is mutable; both arithmetic domains retain their own pipeline
  // on this device. A late compilation may populate the cache, never intent.
  private displayImageRequested = false
  private displayImageUnavailable = false
  private displayImageBaseSource?: string
  private displayImagePipeline?: GPURenderPipeline
  private displayImagePreparing?: Promise<void>
  displayImageSourcePasses = 0
  readonly scalarAlphaFilter = true
  readonly innerShadowPaintOver = true
  // Decided once per frame in begin() under the Windows cold-start program
  // policy; immediate on hosts that build exactShadowOver in the compose group.
  private frameExactShadowOver = false
  get exactShadowOver(){return this.managed && this.coldStartPrograms ? this.frameExactShadowOver : true}
  private displayFilters = false
  private displayFilterRadiusLimit?: number
  private boundedDisplayFilterFailed = false
  boundedDisplayFilterPasses = 0
  private displayFilterPipeline?: GPURenderPipeline
  private pairedDisplay?: GPURenderPipeline
  private byteBoxScan?: Awaited<ReturnType<typeof createByteBoxScan>>
  private byteBoxRequested = false
  private byteBoxFailed = false
  private variableFilterRequested = false
  private variableFilter?: { layout: GPUBindGroupLayout; pipeline: GPUComputePipeline }
  private variableFilterFailed = false
  private pairDisplayTaps = true
  pairedFilterPasses = 0
  private pairedDisplayFailed = false
  private softwareRaster = false
  readonly name = 'webgpu' as const
  readonly exactSolidPaintOver = true
  get exactGradientPaintOver(){return this.managed&&!this.displayMath&&!this.hdr&&import.meta.env.VITE_DESIGN_FUSED_GRADIENT!=='0'}
  readonly canvas = new OffscreenCanvas(1, 1)
  description = 'WebGPU'
  lost = false
  drawCalls = 0
  private submittedDrawCalls = 0
  private submittedVariableFilterPasses = 0
  get pendingDrawCalls() {
    return this.drawCalls - this.submittedDrawCalls + this.variableFilterPasses - this.submittedVariableFilterPasses
  }
  get rasterUniformSliceReady() {
    // A uniform-only command can fill the slice before the draw count does.
    // Route it through the task yield when it fits in the existing queue window.
    return this.offset >= RASTER_SLICE_COMMANDS * 1024 &&
      this.submissionSequence - this.completedSubmissionSequence < 2
  }
  opaqueTentPasses = 0
  private mergedExactFilterPasses = 0
  triangles = 0
  commandSubmissions = 0
  private presentationSubmissions = 0
  private releasePose = false
  private clippedViewport = false
  private releaseFence?: { device: GPUDevice; epoch: number; completion: Promise<void> }
  private periodicFence?: { device: GPUDevice; epoch: number; completion: Promise<void> }
  waitForRasterTurn() {
    const fence = this.releaseFence
    if (!fence) return
    return fence.completion.then(() => {
      if (this.releaseFence !== fence || this.device !== fence.device || this.lost || this.disposed)
        throw Error('GPU pose completion owner changed')
      this.releaseFence = undefined
      this.completedResourceEpoch = Math.max(this.completedResourceEpoch, fence.epoch)
      this.presentationSubmissions = 0
      this.shrinkCapacities()
    }, error => {
      if (this.releaseFence === fence) this.releaseFence = undefined
      throw error
    })
  }
  // Queue-ordered resident display can reuse its bounded exact-filter scratch.
  // Explicit readback, timing, nonresident output and the negative control
  // retain their original per-frame completion boundary.
  private residentFilterScratch = import.meta.env.VITE_DESIGN_RESIDENT_FILTER_SCRATCH === '1'
  private prefixCounterSamples = 0
  private prefixCounterDeferredFrames = 0
  private interactionPresentation = false
  private nativeInteractionPresentation = false
private queuedNativeInteractionPresentation = false
  private queuedInteractionPresentation = false
  private prefix?: TexturePrefix
  private byteTent?: ByteTentPrefix
  private byteTentPreparing?: Promise<boolean>
  private byteTentLeases = new Map<ByteTentPrefixLease, { encoder: GPUCommandEncoder; submitted: boolean }>()
  private byteTentTextures = new WeakMap<Texture, { resource: GPUTexture; width: number; height: number; format: GPUTextureFormat }>()
  private byteTentRecordingFailed = false
  byteTentAlphaPasses = 0
  private prefixEnabled = false
  private frameScopeOpen = false
  private submittedBoundaryReady = false
  private submittedBoundaryGeneration = 0
  frameScratchBytes = 0
  /** Peak transient bytes the finish path itself allocated (presentation copy,
   * readback target and MAP_READ staging coexist at this peak). Frame-scoped:
   * begin() resets it. */
  finishTransientBytes = 0
  private imageRanges = new WeakMap<Texture, ExactImageRange>()
  private displayImageUploads = new WeakMap<Texture, { resource: GPUTexture; width: number; height: number; range: ExactImageRange }>()
  private imageAxisPrograms = new WeakMap<Texture, Float32Array>()
  private imageTablePipeline?: Promise<ImageXTablePipeline>
  private imageTables = new Map<ExactImageTable, {storage: ImageXTableStorage; pipeline: ImageXTablePipeline; image: Texture; opaqueAlpha: boolean; retired: boolean; retirement?: ImageTableRetirement}>()
  private imageTableRetirements: ImageTableRetirement[] = []
  private preparingImageTables = new Map<Texture, number>()
  usesDisplayFilter(radius: number, channels = 15): boolean {
    if (!this.managed || this.hdr || this.disposed || this.lost || !this.displayFilters || !this.displayFilterPipeline) return false
    return this.displayFilterRadiusLimit === undefined ? Number.isFinite(radius) && radius > 0 && radius <= 16384 :
      !this.displayMath && boundedDisplayRadius(radius, this.displayFilterRadiusLimit, channels)
  }
  usesDisplayImageSource(image: Texture): boolean {
    if (!this.displayImageRequested || this.displayImageUnavailable || !this.displayImagePipeline ||
        !this.managed || this.displayMath || this.hdr || this.disposed || this.lost) return false
    const range = this.imageTableRange(image)
    const upload = this.displayImageUploads.get(image), resource = image.resource as GPUTexture
    return !!range && !!upload && upload.range === range && upload.resource === resource &&
      upload.width === image.width && upload.height === image.height && resource.width === upload.width &&
      resource.height === upload.height && resource.format === 'rgba32float' && range.nonnegativeRgb &&
      range.opaqueAlpha && range.maximum.every(value => value <= 127)
  }
  get scratchBytes(){ return (this.solidBinPipeline?.bytes || 0) + (this.boxPrefix?.scratchBytes || 0) + (this.prefix?.scratchBytes || 0) + [...(this.imageTables?.keys() || [])].reduce((sum,table)=>sum+table.bytes,0) +
    [...(this.byteTentLeases?.keys() || [])].reduce((sum,lease)=>sum+lease.bytes,0) }
  get retiredImageTableBytes() {
    let bytes = 0
    for (const [table, entry] of this.imageTables) if (entry.retired) bytes += table.bytes
    return bytes
  }
  imageTableRange(image: Texture) { return image.finitePixels === true && this.textures.has(image) ? this.imageRanges.get(image) : undefined }
  immutableImageRange(image:Texture){
    if(this.disposed||this.lost)return
    const range=this.imageTableRange(image),upload=this.displayImageUploads.get(image),resource=image.resource as GPUTexture
    if(range&&upload&&upload.range===range&&upload.resource===resource&&upload.width===image.width&&upload.height===image.height&&
      resource.width===upload.width&&resource.height===upload.height&&resource.format==='rgba32float')return range
  }
  imageTableAxes(field: Texture) { return field.finitePixels === true && this.textures.has(field) ? this.imageAxisPrograms.get(field)?.slice() : undefined }
  hasActiveImageTableSource(image: Texture) {
    return this.preparingImageTables.has(image) || [...this.imageTables.values()].some(entry => entry.image === image)
  }
  private imageRetirementFields() {
    let bytes = 0
    const sources = new Set<Texture>()
    for (const [table, entry] of this.imageTables || []) if (entry.retired) { bytes += table.bytes; sources.add(entry.image) }
    return { deviceRetirementBatchCount: this.imageTableRetirements?.length || 0,
      deviceRetiringScratchBytes: bytes,
      deviceRetiringSourceBytes: [...sources].reduce((sum, source) => sum + source.bytes, 0) }
  }
  /** The callback only certifies a frozen snapshot; collection is synchronous
   * inside the renderer's scratch-delta accounting boundary, never in a microtask. */
  collectCompletedImageTables() {
    const batches = this.imageTableRetirements || []
    const failed = batches.find(batch => batch.error !== undefined)
    if (failed) throw failed.error
    for (const batch of [...batches]) if (batch.complete) this.collectRetiredImageTables(batch.tables, 1)
  }
  private canDeferImageTables() {
    const fields = this.imageRetirementFields()
    return fields.deviceRetirementBatchCount < IMAGE_RETIREMENT_BATCHES &&
      fields.deviceRetiringScratchBytes + fields.deviceRetiringSourceBytes <= IMAGE_RETIREMENT_BYTES
  }
  private deferImageTables(tables: readonly ExactImageTable[]) {
    const snapshot = tables.filter(table => !this.imageTables.get(table)?.retirement)
    if (!snapshot.length) return
    const batch: ImageTableRetirement = { tables: snapshot, epoch: this.resourceEpoch, complete: false }
    this.imageTableRetirements.push(batch)
    for (const table of snapshot) this.imageTables.get(table)!.retirement = batch
    const device = this.device
    const valid = () => this.device === device && this.imageTableRetirements.includes(batch)
    // Capture the fence NOW, directly after this submission, not in a later
    // microtask after a following frame may have submitted more commands.
    void this.waitForQueue('image-table-scratch', undefined, true).then(() => {
      if (!valid()) return
      if (this.lost) { batch.error = new Error('GPU 设备已丢失'); return }
      batch.complete = true
      this.completedResourceEpoch = Math.max(this.completedResourceEpoch, batch.epoch)
    }, error => { if (valid()) batch.error = error ?? new Error('GPU queue completion rejected') })
  }
  private releaseImageTables() {
    if (this.imageTables?.size && gpuDiagnosticsEnabled()) recordDeviceDiagnostic('gpu-retirement', {
      ...captureDeviceDiagnosticRequest(), ...deviceDiagnosticFields(this), ...this.imageRetirementFields(),
      deviceRetirementPhase: 3, deviceRetirementTableCount: this.imageTables.size,
      deviceRetirementReleasedBytes: [...this.imageTables.keys()].reduce((sum, table) => sum + table.bytes, 0),
      resourceEpoch: this.resourceEpoch, completedResourceEpoch: this.completedResourceEpoch,
    })
    this.imageTableRetirements = []
    for(const entry of this.imageTables?.values() || [])entry.storage.destroy()
    this.imageTables?.clear()
  }
  /** Freeze only the logical retirements covered by the caller's next real
   * completion boundary. Finish may close every remaining table first. */
  private retiredImageTableSnapshot(includeActive = false): ExactImageTable[] {
    const snapshot: ExactImageTable[] = []
    for (const [table, entry] of this.imageTables) {
      if (includeActive) entry.retired = true
      if (entry.retired) snapshot.push(table)
    }
    return snapshot
  }
  /** Call only after submitted references in this snapshot actually completed.
   * A later retirement is not covered by an earlier queue-completion promise. */
  private collectRetiredImageTables(snapshot: readonly ExactImageTable[], phase = 2): void {
    let count = 0, bytes = 0
    for (const table of snapshot) {
      const entry = this.imageTables.get(table)
      if (!entry?.retired) continue
      entry.storage.destroy()
      count++; bytes += table.bytes
      this.imageTables.delete(table)
    }
    this.imageTableRetirements = (this.imageTableRetirements || []).filter(batch => batch.tables.some(table => this.imageTables.has(table)))
    if (!count || !gpuDiagnosticsEnabled()) return
    this.retirementTraceSequence = (this.retirementTraceSequence || 0) + 1
    if (bytes < 48 * 1024 * 1024 && this.retirementTraceSequence % 32 !== 1) { this.retirementTraceSkipped++; return }
    recordDeviceDiagnostic('gpu-retirement', {
      ...captureDeviceDiagnosticRequest(), ...deviceDiagnosticFields(this), ...this.imageRetirementFields(),
      deviceRetirementPhase: phase, deviceRetirementTraceSkipped: this.retirementTraceSkipped || 0, deviceRetirementTableCount: count, deviceRetirementReleasedBytes: bytes,
      resourceEpoch: this.resourceEpoch, completedResourceEpoch: this.completedResourceEpoch,
    })
  }
  async prepareImageTable(image: Texture, plan: ExactImageXTablePlan, availableBytes: number): Promise<ExactImageTable | undefined> {
    const range=this.imageTableRange(image)
    const bytes=256+plan.tableBytes+plan.x.byteLength+plan.y.byteLength
    if(import.meta.env.VITE_DESIGN_EXACT_IMAGE_X_TABLE === '0' || !this.managed || this.displayMath ||
        !range || imageXTablePlanRange(plan)!==range || plan.uniform.length!==20 ||
        plan.uniform[4]!==image.width || plan.uniform[5]!==image.height ||
        plan.uniform[7]!==Number(range.opaqueAlpha) ||
        range.minimum.some((value,index)=>plan.uniform[8+index]!==value) ||
        !Number.isSafeInteger(bytes) || !Number.isSafeInteger(availableBytes) || availableBytes<0 || bytes>availableBytes) return
    // Pipeline compilation can yield. Freeze the admitted inputs before that
    // boundary; later caller writes cannot change the uploaded table program.
    const captured={...plan,x:plan.x.slice(),y:plan.y.slice(),uniform:plan.uniform.slice()}
    this.preparingImageTables.set(image,(this.preparingImageTables.get(image)||0)+1)
    try {
    const pipeline=await (this.imageTablePipeline ??= ImageXTablePipeline.create(this.device))
    if(this.disposed || this.lost || this.imageTableRange(image)!==range)throw Error('Image interpolation source retired')
    const storage=new ImageXTableStorage(this.device,captured)
    const handle:ExactImageTable=Object.freeze({resource:Object.freeze({}),width:storage.width,height:storage.height,bytes:storage.bytes,
      ...(range.opaqueAlpha?{opaqueAlpha:true as const}:{}),
      ...(range.nonnegativeRgb?{nonnegativeResolved:true as const}:{})})
    this.imageTables.set(handle,{storage,pipeline,image,opaqueAlpha:range.opaqueAlpha,retired:false})
    this.frameScratchBytes=Math.max(this.frameScratchBytes,this.scratchBytes)
    this.closeOver()
    pipeline.encodeBuild(this.encoder,image.resource as GPUTexture,storage,this.timingQueries ?
      this.timestampWrites({ stage:'image-x-table-build', mode:51, radius:0, width:storage.width, height:captured.rowCount, channel:captured.xSampleCount }) : undefined)
    return handle
    } finally {
      const remaining=(this.preparingImageTables.get(image)||1)-1
      if(remaining)this.preparingImageTables.set(image,remaining)
      else this.preparingImageTables.delete(image)
    }
  }
  resolveImageTable(target: Texture, table: ExactImageTable, offsetX: number, offsetY: number) {
    const entry=this.imageTables.get(table)
    if(!entry || entry.retired || !this.imageTableRange(entry.image) || !this.textures.has(target) || target.resource===entry.image.resource ||
        (target.resource as GPUTexture).format!=='rgba32float' ||
        ![offsetX,offsetY].every(Number.isSafeInteger) || offsetX<0 || offsetY<0 ||
        offsetX+target.width>table.width || offsetY+target.height>table.height)
      throw Error('Invalid exact image table window')
    this.invalidateTextureCertificates(target);delete target.uniformColor;delete target.transparentZero
    this.closeOver()
    const words=new Uint32Array(256);words.set(entry.storage.config)
    words.set([offsetX,offsetY,target.width,target.height],12)
    const binding=this.uniformWords(words)
    entry.pipeline.encodeResolve(this.encoder,target.resource as GPUTexture,entry.storage,binding,this.timingQueries ?
      this.timestampWrites({ stage:'image-x-table-resolve', mode:51, radius:0, width:target.width, height:target.height }) : undefined)
    this.noteDraw(51)
    if(entry.opaqueAlpha)target.opaqueAlpha=true
  }
  async retireImageTable(table: ExactImageTable) {
    const entry=this.imageTables.get(table);if(!entry)return
    // End sampling immediately, but keep the buffers, source pin and ledger
    // until a later real completion boundary covers their queued reads.
    entry.retired = true
  }
  private device!: GPUDevice
  private context!: GPUCanvasContext
  private format!: GPUTextureFormat
  private layout!: GPUBindGroupLayout
  private maskLayout!: GPUBindGroupLayout
  private paintPipeline!: GPURenderPipeline
  private compositorModule!: GPUShaderModule
  /** Specialized entries of the compositor module. Absent when the source has
   * no shape this build can specialize or the backend rejects the clones;
   * every pipeline then keeps its generic entry and constants. */
  private compositorEntries?: ReturnType<typeof compositorSpecialization>
  gestureSoftEffects = false
  sourceSoftEffects = false
  displayPyramidBlur = false
  private sourceImageSampling=false
  private straightSources=new WeakSet<Texture>()
  private straightTable?:Uint8Array<ArrayBuffer>
  private byteBlank?:Texture
  get sourceImageLimit(){return this.device.limits.maxTextureDimension2D}
  private gaussianReductionModule?: GPUShaderModule
  private exactMotionSource?: string
  private exactMotionModule?: GPUShaderModule
  private requiresExactBoxFilters = false
  private modePipelines = new Map<number, GPURenderPipeline>()
  // Constant variants of the same fragment program. Byte compositing on
  // filtered canvases repeatedly shades large textures with these modes.
  private static readonly byteDisplayModes = new Set([0, 2, 3, 12, 25, 28, 29, 35])
  private byteProgramsStarted = false
  private byteProgramsReady = false
  private byteProgramsForFrame = false
  // The two programs a displayed frame may run ahead of (see exactShadowOver
  // and analyticSolidsReady). Nothing requests them before a scene that draws
  // something is presented; a failed build is kept and fails every later frame
  // of the device, as a failed compose program does.
  private displayUpgradesWanted = false
  private displayUpgrades?: Promise<void>
  private displayUpgradeFailure?: { error: unknown }
  private filterPipelines: GPURenderPipeline[] = []
  private smallExactBoxPipeline?: GPURenderPipeline
  private smallExactBoxBuild?: Promise<void>
  private smallExactBoxRequested = false
  private normalPipeline?: GPURenderPipeline
  private solidPaintOverPipeline?: GPURenderPipeline
  private resolveStepPipeline?: GPURenderPipeline
  private imageResolveStepPipeline?: GPURenderPipeline
  private scalarFilterPipeline?: GPURenderPipeline
  private alphaResolvePipeline?: GPURenderPipeline
  private shadowOverPipeline?: GPURenderPipeline
  private normalCornerPipeline?: GPURenderPipeline
  private copyCornerPipeline?: GPURenderPipeline
  private copyPipeline?: GPURenderPipeline
  private areaPipeline?: GPURenderPipeline
  private binaryAreaPipeline?: GPURenderPipeline
  private scalarAreaPipeline?: GPURenderPipeline
  private scalarPipelines = new Map<number, GPURenderPipeline>()
  get scalarMaskExtrema() { return this.scalarPipelines.has(5) }
  private binaryPipelines = new Map<number, GPURenderPipeline>()
  private overPipeline!: GPURenderPipeline
  private solidPipeline!: GPURenderPipeline
  private analyticSolidPipeline?: GPURenderPipeline
  private nativeTentKernels=new WeakMap<Texture,{operator:'rational-tent'|'certified-tent';radius:number;resource:unknown;width:number;height:number;boundBits:number}>()
  private certifiedTentPasses=0
  private opaqueSolidPipeline?: GPURenderPipeline
  private opaqueSolidRequested = false
  private opaqueSolidBatches = new WeakMap<OpaqueSolidBatch, {data:Float32Array;rect:Rect;buffer:GPUBuffer;epoch:number}>()
  private opaqueSolidDraws = 0
  private solidLayout!: GPUBindGroupLayout
  private solidBuffer?: GPUBuffer
  private solidBind?: GPUBindGroup
  private solidData = new Float32Array(MAX_SOLID_INSTANCES * SOLID_INSTANCE_FLOATS)
  private solidOffset = 0
  private solidBinPipeline?: SolidBinPipeline
  private solidBinScene?: SolidBinScene
  private solidBinPlans = new WeakMap<GpuScene, SolidBinScene | null>()
  // Only explicitly initialized planes are valid for skipping the
  // intermediate integer-centre sampling of newly painted finite pixels.
  private solidBinBases = import.meta.env.VITE_DESIGN_SOLID_BINS === '1' || import.meta.env.VITE_DESIGN_GPU_DRIVEN_BINS === '1'
    ? new WeakMap<Texture, boolean>() : undefined
  solidBinDispatches = 0
  solidBinNodes = 0
  private solidUploaded = 0
  private solidUploadBytes = 0
  /** Device image of the solid-instance arena. Drag rewrites only changed records. */
  private solidMirror = new ResidentGeometry()
  private solidRanges = new Map<Float32Array, number>()
  private presentPipeline!: GPURenderPipeline
  private encodedP3 = false
  private linearCapture=false
  private linearCapturePipeline?: GPURenderPipeline
  retainedSampleCapture(){return this.linearCapture&&this.captureDisplay&&!this.presentationDevice}
  private maskPipelines = new Map<string, GPURenderPipeline>()
  private coverPipelines = new Map<string, GPURenderPipeline>()
  private uniforms!: GPUBuffer
  private vertices?: GPUBuffer
  private curves?: GPUBuffer
  private curveCapacity = 0
  private vertexCapacity = 0
  /** Consecutive low-demand frames and the window's peak demand per buffer,
   * feeding the capacity shrink in finish(). */
  private vertexShrink = { frames: 0, maxDemand: 0 }
  private curveShrink = { frames: 0, maxDemand: 0 }
  private initialized = false
  private parkedForReuse = false
  private poolKey?: string
  private static parkedDriver?: ParkedDriver
  private offset = 0
  private uploadedOffset = 0
  private uniformUploadBytes = 0
  /** Device image of the uniform arena. Unchanged draw records are not written again. */
  private uniformMirror = new ResidentGeometry()
  private uniformCommands = 0
  private uniformData = new Float32Array(1024 * 1024)
  private uniformDataU32 = new Uint32Array(this.uniformData.buffer, this.uniformData.byteOffset, this.uniformData.length)
  private readonly bindKey7: object[] = new Array(7)
  private readonly bindKey8: object[] = new Array(8)
  private readonly byteBoxKey4: object[] = new Array(4)
  private static readonly EMPTY_OFFSETS: number[] = []
  private static readonly EMPTY_RESOURCES: readonly object[] = Object.freeze([])
  private timingQueries?: GPUQuerySet
  private passTimings?: { mode: number; radius: number; width: number; height: number; count: number; ms: number }[]
  private timingRows: { mode: number; radius: number; width: number; height: number; blend?: number; paint?: number; integerCentres?: boolean; stage?: string; channel?: number }[] = []
  private timingSkipped = 0
  private encoder!: GPUCommandEncoder
  /** Textures the open command encoder already samples or attaches.
   * `queue.writeTexture` is not ordered with those commands; a later atlas
   * slot write has to submit them before it can touch the same page. */
  private unsubmittedTextures = new Set<GPUTexture>()
  private activeOver?: GPURenderPassEncoder
  private activeTarget?: Texture
  private blank!: Texture
  private textures = new Set<Texture>()
  private replayParameterTextures = new Set<Texture>()
  private transient: GPUTexture[] = []
  private transientTargets: Texture[] = []
  private transientBytes = 0
  private msaa = new Map<
    string,
    { color: GPUTexture; depth: GPUTexture; high: Texture; low: Texture }
  >()
  private disposed = false
  // Irreversible device ownership, unlike disposed during reusable park.
  // This fence covers binary/scalar publication only, not all async GPU work.
  private terminal = false
  private assertPipelinePublicationOwner(device: GPUDevice) {
    if (this.terminal || this.device !== device) throw new Error('WebGPU 设备已丢失')
  }
  private errors: string[] = []
  constructor(
    readonly managed = false,
    public hdr = false,
    readonly linearLight = managed,
    readonly certifiedFilter = managed,
    readonly displayMath = false,
    readonly coldStartPrograms = coldStartProgramsEnabled(),
    readonly displayBudgetBytes = displayTextureBudget(),
    readonly gpuAdapterPreference?: GpuAdapterPreference,
  ) {}
  private get layerFormat(): ManagedLayerFormat {
    return selectManagedLayerFormat(this.managed, this.hdr, this.displayMath, this.displayHalfFloatEnabled)
  }
  static async create(managed = false, hdr = false, linearLight = managed, certified = true, displayMath = false,
    gpuWorkingBudgetMiB?: number, gpuAdapterPreference?: GpuAdapterPreference) {
    displayMath = displayMath && managed && !hdr
    const coldStartPrograms = coldStartProgramsEnabled()
    const displayBudgetBytes = displayTextureBudget(gpuWorkingBudgetMiB)
    const preference = gpuAdapterPreference === 'auto' ? undefined : gpuAdapterPreference
    const poolKey = JSON.stringify([managed, hdr, linearLight, certified, displayMath, coldStartPrograms, displayBudgetBytes, preference])
    const revived = await WebGpuDriver.reviveParked(poolKey)
    if (revived) {
      revived.prefixEnabled = managed && certified && import.meta.env.VITE_DESIGN_EXACT_PREFIX !== '0'
      return revived
    }
    const driver = new WebGpuDriver(managed, hdr, linearLight, managed && certified && import.meta.env.VITE_DESIGN_CERTIFIED_FILTER !== '0', displayMath, coldStartPrograms, displayBudgetBytes, preference)
    try {
      await driver.initialize()
      if (driver.terminal) throw new Error('WebGPU 设备已丢失')
      driver.poolKey = poolKey
      driver.prefixEnabled = managed && certified && import.meta.env.VITE_DESIGN_EXACT_PREFIX !== '0'
      return driver
    } catch (e) {
      driver.dispose()
      throw e
    }
  }
  /** Serve a parked (non-lost, matching-config) driver to the next create so
   * budget-failure recovery reuses its device and compiled pipelines; anything
   * else (lost device, config mismatch, revive failure) falls through to the
   * existing full rebuild. */
  private static async reviveParked(key: string): Promise<WebGpuDriver | undefined> {
    const parked = WebGpuDriver.parkedDriver
    if (!parked) return undefined
    WebGpuDriver.parkedDriver = undefined
    clearTimeout(parked.reaper)
    try {
      await parked.settled
    } catch (error) {
      console.debug(`DESIGN_GPU_PARK ${JSON.stringify({ event: 'park-cleanup-failed', error: String(error) })}`)
      parked.driver.destroyDeviceNow()
      return undefined
    }
    const terminated = parked.driver.terminal || parked.driver.lost
    if (terminated || parked.key !== key) {
      const configBits=(value:string)=>{try{return (JSON.parse(value) as boolean[]).reduce((bits,v,i)=>bits|(v?1<<i:0),0)}catch{return -1}}
      recordGpuDiagnostic('cache',{reasonCode:terminated?2:1,oldConfig:configBits(parked.key),newConfig:configBits(key)})
      console.debug(`DESIGN_GPU_PARK ${JSON.stringify({
        event: 'discarded', reason: terminated ? 'device-lost' : 'config-mismatch',
      })}`)
      parked.driver.destroyDeviceNow()
      return undefined
    }
    try {
      recordDeviceLifecycle(parked.driver, deviceLifecyclePhase.reviveStart, parked.driver.lifecycleFields())
      await parked.driver.revive()
      // Loss may be observed while the existing revive queue fence is pending.
      // Never return a terminal pooled owner; this is not a global ready fence.
      if (parked.driver.terminal) throw new Error('WebGPU 设备已丢失')
      recordDeviceLifecycle(parked.driver, deviceLifecyclePhase.reviveReady, parked.driver.lifecycleFields())
      console.debug(`DESIGN_GPU_PARK ${JSON.stringify({ event: 'revived', key })}`)
      return parked.driver
    } catch (error) {
      recordDeviceLifecycle(parked.driver, deviceLifecyclePhase.reviveFailed, parked.driver.lifecycleFields())
      console.debug(`DESIGN_GPU_PARK ${JSON.stringify({ event: 'revive-failed', error: String(error) })}`)
      parked.driver.destroyDeviceNow()
      return undefined
    }
  }
  private async initialize() {
    if (!navigator.gpu) throw new Error('浏览器未提供 WebGPU')
    const powerPreference = adapterPowerPreference(this.gpuAdapterPreference)
    const adapterOptions = powerPreference === undefined ? undefined : { powerPreference }
    const adapter = await navigator.gpu.requestAdapter(adapterOptions)
      .catch(error => { throw new Error(`GPU_UNAVAILABLE: ${String(error)}`, { cause: error }) })
    if (!adapter) throw new Error('没有可用的 WebGPU 适配器')
    if (adapter.info?.isFallbackAdapter === true) {
      throw new Error('GPU_UNAVAILABLE: Hardware WebGPU adapter unavailable (fallback adapter rejected)')
    }
    // Explicit profiling builds only; normal development/release builds do not
    // request timestamps or change their pass ordering.
    const timing = import.meta.env.VITE_DESIGN_GPU_TIMINGS === '1'
    if (timing && !adapter.features.has('timestamp-query')) throw new Error('GPU timestamp queries unavailable')
    const requiredFeatures: GPUFeatureName[] = timing ? ['timestamp-query'] : []
    if (adapter.features.has('float32-filterable')) requiredFeatures.push('float32-filterable')
    const al = adapter.limits
    const requiredLimits: Record<string, number> = {}
    if (al) {
      // Request full hardware adapter limits without artificial static caps.
      if (typeof al.maxTextureDimension2D === 'number' && al.maxTextureDimension2D > 8192)
        requiredLimits.maxTextureDimension2D = al.maxTextureDimension2D
      if (typeof al.maxBufferSize === 'number' && al.maxBufferSize > 256 * 1024 * 1024)
        requiredLimits.maxBufferSize = al.maxBufferSize
      if (typeof al.maxStorageBufferBindingSize === 'number' && al.maxStorageBufferBindingSize > 128 * 1024 * 1024)
        requiredLimits.maxStorageBufferBindingSize = al.maxStorageBufferBindingSize
      if (typeof al.maxColorAttachmentBytesPerSample === 'number' && al.maxColorAttachmentBytesPerSample > 32)
        requiredLimits.maxColorAttachmentBytesPerSample = al.maxColorAttachmentBytesPerSample
    }
    const deviceDescriptor: GPUDeviceDescriptor = Object.keys(requiredLimits).length
      ? { requiredFeatures, requiredLimits }
      : { requiredFeatures }
    this.device = trackProgramBuilds(await adapter.requestDevice(deviceDescriptor)
      .catch(error => { throw new Error(`GPU_UNAVAILABLE: ${String(error)}`, { cause: error }) }))
    if(!this.hdr&&import.meta.env.VITE_DESIGN_SEPARATE_PRESENT_DEVICE==='1'){
      // GPUAdapter is single-use on current Chromium. The same hardware class
      // supplies a presentation-only queue; all document pixel work stays on
      // this existing renderer and its unchanged working-resource budget.
      const displayAdapter=await navigator.gpu.requestAdapter(adapterOptions)
      if(!displayAdapter||displayAdapter.info.isFallbackAdapter)throw Error('Hardware presentation adapter unavailable')
      this.presentationDevice=trackProgramBuilds(await displayAdapter.requestDevice({requiredLimits:{maxTextureDimension2D:this.device.limits.maxTextureDimension2D}}))
      this.presentationDevice.lost.then(info=>{
        if(this.terminal)return
        this.terminal=true
        this.errors.push(info.message||'Presentation device lost')
        // Existing abort paths may skip fences only for a truly lost producer.
        // Retire that producer too instead of falsely marking it as lost.
        this.device.destroy()
      })
      this.presentationDevice.addEventListener('uncapturederror',event=>{
        this.errors.push(event.error.message);this.presentationDevice?.destroy()
      })
    }
    if (this.dynamicUniformBindings) {
      const alignment = this.device.limits.minUniformBufferOffsetAlignment
      if (!Number.isInteger(alignment) || alignment < 1 || 1024 % alignment !== 0)
        throw new Error('WebGPU dynamic uniform alignment does not support the exact 1024-byte stride')
    }
    const diagnosticIdentity = registerDeviceDiagnosticOwner(this, this.device, 1)
    recordDeviceLifecycle(this, deviceLifecyclePhase.created, { deviceCounterMask: 0 })
    if (timing) this.timingQueries = this.device.createQuerySet({ type: 'timestamp', count: 4096 })
    this.description = formatWebGpuAdapterLabel(adapter.info)
    this.device.lost.then((info) => {
      this.terminal = true
      // Intentional teardown (dispose/reaper) has nothing further to report.
      const fields = { ...this.lifecycleFields(), deviceLostReason: deviceLostReason(info.reason) }
      if (info.reason === 'destroyed' && this.disposed) {
        recordDeviceCallback(this, diagnosticIdentity, deviceLifecyclePhase.callbackDiscarded, { ...fields, deviceCallbackDisposition: 2 })
        return
      }
      this.lost = true
      this.cancelPipelineWarmup()
      this.presentationDevice?.destroy()
      this.submittedBoundaryReady = false; this.submittedBoundaryGeneration++
      if (this.disposed) {
        recordDeviceCallback(this, diagnosticIdentity, deviceLifecyclePhase.callbackDiscarded, { ...fields, deviceCallbackDisposition: 3 })
        return
      }
      recordDeviceCallback(this, diagnosticIdentity, deviceLifecyclePhase.lost, { ...fields, deviceCallbackDisposition: 1 })
      this.presenter?.lost(info.message || 'device lost')
      this.errors.push(info.message || 'GPU device lost')
      // freeGpuMemory semantics: reclaim every pooled texture/buffer/querySet
      // immediately instead of waiting for the next request to dispose. Every
      // destroy() on a lost device is a safe no-op, so this races nothing.
      this.releaseLostResources()
    })
    this.device.addEventListener('uncapturederror', (e) => this.errors.push(e.error.message))
    this.context = this.canvas.getContext('webgpu')!
    if (!this.context) throw new Error('WebGPU Canvas 不可用')
    this.format = this.linearLight && this.hdr ? 'rgba16float' : navigator.gpu.getPreferredCanvasFormat()
    // Pinned once for this canvas, never re-derived per frame. This surface's
    // fragment shaders always encode sRGB primaries (display-p3 working values
    // are folded back in `p3WorkingToLinearSrgb`), so the tag stays sRGB even on
    // a wide-gamut host. The float `ColorPresenter` is the only surface that
    // encodes into the presentation space and is tagged with it.
    const presentation = displayPresentationPlan(bridgeDisplayCapability(), this.hdr)
    const surfaceSpace = displaySurfaceColorSpace('srgb-encoded', presentation)
    const configureSurface = (colorSpace: HostDisplayColorSpace) => {
      this.context.configure({
        device: this.device,
        format: this.format,
        alphaMode: 'premultiplied',
        colorSpace,
        toneMapping: { mode: this.hdr ? 'extended' : 'standard' },
      })
      return typeof this.context.getConfiguration === 'function'
        ? this.context.getConfiguration()?.colorSpace
        : undefined
    }
    let retained: unknown, surfaceRejected = false
    try { retained = configureSurface(surfaceSpace) } catch { surfaceRejected = true }
    const surfaceOutcome = displaySurfaceOutcome({ requested: surfaceSpace, retained, rejected: surfaceRejected })
    // Fail closed with the structured reason instead of presenting the wrong
    // primaries: a browser that refuses the tag is re-configured with sRGB.
    if (surfaceOutcome.fallback) configureSurface(surfaceOutcome.space)
    this.surfaceFallback = surfaceOutcome.fallback ? 1 : 0
    this.hdr = this.hdr && this.context.getConfiguration()?.toneMapping?.mode === 'extended'
    const paintEntryPoint = managedBackgroundEntryPoint(this.managed, this.displayMath, import.meta.env.VITE_DESIGN_MANAGED_MODE12_ENTRY)
    const compositorCode =
        `const BYTE_SURFACE:bool=${!this.managed};\n` +
        (this.managed
          ? samplingShader + '\n' + rationalStubWgsl
          : byteSamplingShader +
            '\nfn rationalBlur(point:vec2<f32>,axis:vec2<f32>)->vec4<f32>{return vec4<f32>(0);}' + '\nfn bsCorner4(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>)->vec4<f32>{return a;}') +
        '\n' +
        vectorShader + (paintEntryPoint === 'managedBackgroundFragment' ? managedBackgroundWgsl : '') + `
fn p3WorkingToLinearSrgb(value:vec4<f32>)->vec4<f32>{
 if(value.a<=0.){return vec4<f32>(0);}
 let c=value.rgb/value.a;
 let x=abs(c);
 let p3=sign(c)*select(pow((x+0.055)/1.055,vec3<f32>(2.4)),x/12.92,x<=vec3<f32>(0.04045));
 let linear=vec3<f32>(dot(vec3<f32>(1.22494018,-0.22494018,0.),p3),
  dot(vec3<f32>(-0.04205695,1.04205695,0.),p3),
  dot(vec3<f32>(-0.01963755,-0.07863605,1.09827360),p3));
 return vec4<f32>(linear*value.a,value.a);
}
@fragment fn exactPresent(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{
 let value=smp(sourceA,p.xy+u(0).xy,u(1));
 if(u(60).z>0.5){
  if(u(61).y>0.5){return displayColor(p3WorkingToLinearSrgb(value));}
  return displayColor(value);
 }
 if(u(61).x>0.5){return analyticDisplayColor(value);}
 if(u(60).x<0.5){return round(clamp(value,vec4<f32>(0),vec4<f32>(1))*255.)/255.;}
 return value;
}
fn integerSample(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{
 return bsCorner4(at(tex,p,r),at(tex,p+vec2<f32>(1,0),r),at(tex,p+vec2<f32>(0,1),r),at(tex,p+vec2<f32>(1,1),r));
}
@fragment fn exactCopyCorner(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{return integerSample(sourceA,position.xy+u(0).xy,u(1));}
@fragment fn exactResolveStep(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;let quarter=mulRN4(at(sourceA,p,u(1)),vec4<f32>(0.25));
 if(u(4).y==0.){return quarter;}
 return addRN4(at(sourceB,p,u(2)),quarter);
}
@fragment fn exactAlphaResolve(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;
 return vec4<f32>(meanFourRN(at(sourceA,p,u(1)),at(sourceB,p,u(2)),at(sourceC,p,u(3)),at(sourceD,p,u(1))).a);
}
@fragment fn maskExtrema(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;
 let axis=select(vec2<f32>(1,0),vec2<f32>(0,1),u(9).y>.5)*u(9).x;
 let bounds=u(1);
 let lo=bounds.xy+0.5;
 let hi=bounds.xy+bounds.zw-0.5;
 let dilate=u(9).z>.5;
 let a=at(sourceA,select(p-axis,clamp(p-axis,lo,hi),dilate),bounds).a;
 let b=at(sourceA,p,u(1)).a;
 let c=at(sourceA,select(p+axis,clamp(p+axis,lo,hi),dilate),bounds).a;
 let eroded=min(1.,min(min(a,b),c));
 let dilated=max(0.,max(max(a,b),c));
 return vec4<f32>(select(eroded,dilated,dilate));
}
fn exactShadowValue(p:vec2<f32>)->vec4<f32>{
 if(any(p<u(0).xy)||any(p>=u(0).xy+u(0).zw)){return vec4<f32>(0);}
 let a=smp(sourceA,p,u(1));let b=smp(sourceB,p-u(9).yz,u(2)).a;
 let coverage=select(b,mulRN(a.a,addRN(1.,-b)),u(9).w>0.5);
 return mulRN4(mulRN4(vec4<f32>(u(7).yzw,1.),vec4<f32>(u(8).x)),vec4<f32>(coverage));
}
fn canonicalShadowZero(v:vec4<f32>)->vec4<f32>{
 let bits=bitcast<vec4<u32>>(v);
 return bitcast<vec4<f32>>(select(bits,vec4<u32>(0),(bits&vec4<u32>(0x7fffffffu))==vec4<u32>(0)));
}
@fragment fn exactShadowOver(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;
 if(u(10).x==3.){
  let dst=integerSample(sourceD,p,u(0));let coverage=at(sourceA,p,u(1)).a;
  if(coverage==0.){return dst;}
  let t=fixedLinear(p+u(46).xy);let l=linearGradientStop(0u);var base=l;
  if(t>0.){let r=linearGradientStop(1u);base=addRN4(l,mulRN4(addRN4(r,-l),vec4<f32>(t)));}
  let alpha1=smp(sourceB,p-u(9).xy,u(2)).a;
  let shade1=mulRN4(mulRN4(vec4<f32>(u(11).xyz,1.),vec4<f32>(u(11).w)),vec4<f32>(mulRN(base.a,addRN(1.,-alpha1))));
  let first=canonicalShadowZero(over(canonicalShadowZero(base),canonicalShadowZero(shade1),0));
  let alpha2=smp(sourceC,p-u(9).zw,u(3)).a;
  let shade2=mulRN4(mulRN4(vec4<f32>(u(12).xyz,1.),vec4<f32>(u(12).w)),vec4<f32>(mulRN(first.a,addRN(1.,-alpha2))));
  return over(dst,canonicalShadowZero(over(first,canonicalShadowZero(shade2),0)),0);
 }
 if(u(10).x>=1.){
  let plane=canonicalShadowZero(at(sourceA,p,u(1)));
  let shadow=canonicalShadowZero(exactShadowValue(p));
  if(u(10).x==2.){
   let first=canonicalShadowZero(over(plane,mulRN4(shadow,vec4<f32>(1)),0));
   let alpha=smp(sourceC,p-u(12).xy,u(3)).a;
   let coverage=mulRN(first.a,addRN(1.,-alpha));
   let second=canonicalShadowZero(mulRN4(mulRN4(vec4<f32>(u(11).xyz,1.),vec4<f32>(u(11).w)),vec4<f32>(coverage)));
   return over(first,mulRN4(second,vec4<f32>(1)),0);
  }
  if(u(9).w>0.5){return over(plane,mulRN4(shadow,vec4<f32>(1)),0);}
  return over(shadow,mulRN4(plane,vec4<f32>(1)),0);
 }
 let plane=integerSample(sourceA,p,u(1));
 // Preserve the former texture's integer-centre sampling, including neighbour
 // NaN propagation and zero canonicalization, before the same normal blend.
 let shadow=bsCorner4(exactShadowValue(p),exactShadowValue(p+vec2<f32>(1,0)),exactShadowValue(p+vec2<f32>(0,1)),exactShadowValue(p+vec2<f32>(1,1)));
 if(u(9).w>0.5){return over(plane,mulRN4(shadow,vec4<f32>(1)),0);}
 return over(shadow,mulRN4(plane,vec4<f32>(1)),0);
}
@fragment fn exactNormalCorner(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;let a=integerSample(sourceA,p,u(1));var opacity=u(4).z;
 if(u(4).w>0.5){opacity=mulRN(opacity,at(sourceC,p,u(3)).a);}
 let src=mulRN4(a,vec4<f32>(opacity));let dst=integerSample(sourceB,p,u(2));
 if(src.a<=0.){return dst;}if(dst.a<=0.){return src;}
 return addRN4(src,mulRN4(dst,vec4<f32>(addRN(1.,-src.a))));
}
@fragment fn exactSolidPaintOver(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;let dst=integerSample(sourceA,p,u(1));
 if(any(p<u(13).xy)||any(p>=u(13).xy+u(13).zw)){return dst;}
 let paint=mulRN4(mulRN4(vec4<f32>(u(7).yzw,1.),vec4<f32>(u(60).y)),vec4<f32>(u(8).x));
 let covered=mulRN4(paint,vec4<f32>(at(sourceB,p,u(2)).a));
 let bits=bitcast<vec4<u32>>(covered);
 let sampled=bitcast<vec4<f32>>(select(bits,vec4<u32>(0),(bits&vec4<u32>(0x7fffffffu))==vec4<u32>(0)));
 var opacity=1.;if(u(4).w>0.5){opacity=mulRN(opacity,at(sourceC,p,u(3)).a);}
 return over(dst,mulRN4(sampled,vec4<f32>(opacity)),0);
}
@fragment fn exactNormal(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;let a=smp(sourceA,p,u(1));var opacity=u(4).z;
 if(u(4).w>0.5){opacity=mulRN(opacity,at(sourceC,p,u(3)).a);}
 let src=mulRN4(a,vec4<f32>(opacity));let dst=smp(sourceB,p,u(2));
 if(src.a<=0.){return dst;}if(dst.a<=0.){return src;}
 return addRN4(src,mulRN4(dst,vec4<f32>(addRN(1.,-src.a))));
}`
    const exactCode=import.meta.env.VITE_DESIGN_EXACT_IDENTITIES==='1'&&!this.displayMath?exactArithmeticIdentities(compositorCode):compositorCode
    const imageAddressedCode = this.managed ? imageCoordinateSource(exactCode + imageResolveStepWgsl + gradientPaintOverWgsl) : byteImageCoordinateSource(exactCode)
    const parameterCode = this.gradientPhaseFields ? gradientPhaseSource(imageAddressedCode) : imageAddressedCode
    const translatorCompact = this.coldStartPrograms && import.meta.env.VITE_DESIGN_SHADER_SPECIALIZATION !== '0'
    const addressedBase = this.managed ? hostedByteImageSource(scalarCoverageSource(gradientWindowSource(parameterCode))) : imageAddressedCode
    const addressedCode = translatorCompact ? translatorSamplingSource(addressedBase) : addressedBase
    if (this.managed && !this.displayMath && !this.hdr) this.displayImageBaseSource = addressedCode
    const compositorSource = this.displayMath ? displayArithmeticSource(addressedCode, import.meta.env.VITE_DESIGN_NATIVE_DIVISION !== '0') : addressedCode
    const compile = (code: string) => this.device.createShaderModule({ code, label: 'Self-developed vector compositor' })
    const validate = async (m: GPUShaderModule) => {
      const info = await m.getCompilationInfo()
      return info.messages.filter((m) => m.type === 'error')
    }
    // Generic entries stay. A specialized one is the same program without the
    // branches its pipeline constants make unreachable, which the Windows
    // backend translator would otherwise inline before folding, per program.
    this.compositorEntries = this.specializeCompositor(compositorSource, paintEntryPoint)
    let module = compile(this.compositorEntries?.code ?? compositorSource)
    let errors = await validate(module)
    if (errors.length && this.compositorEntries) {
      // The clones did not validate on this backend: keep the generic programs.
      this.noteSpecialization({ ready: 0 })
      this.compositorEntries = undefined
      module = compile(compositorSource)
      errors = await validate(module)
    }
    if (errors.length) throw new Error(errors.map((e) => `${e.lineNum}:${e.message}`).join('\n'))
    this.compositorModule = module
    // Motion keeps single-round sampling and arithmetic on both byte and
    // display-math targets. Other presentation modes retain their own policy.
    if (!this.managed) {
      const motionBase = compositorCode.replace(byteSamplingShader, samplingShader)
        .replace('fn bsCorner4(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>)->vec4<f32>{return a;}', '')
      this.exactMotionSource = translatorCompact ? translatorSamplingSource(motionBase) : motionBase
    } else if (this.displayMath) this.exactMotionSource = addressedCode
    const mask = this.device.createShaderModule({ code: maskShader, label: 'Stencil and cover' })
    const maskErrors = await validate(mask)
    if (maskErrors.length) throw new Error(maskErrors.map((e) => `${e.lineNum}:${e.message}`).join('\n'))
    this.layout = this.device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX,
          buffer: { type: 'uniform', minBindingSize: 1024, hasDynamicOffset: this.dynamicUniformBindings },
        },
        ...[1, 2, 3, 5].map((binding) => ({
          binding,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'unfilterable-float' as const },
        })),
        ...(this.managed ? [{
          binding: 6,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'uint' as const },
        }] : []),
        {
          binding: 4,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'read-only-storage', minBindingSize: 16 },
        },
      ],
    })
    this.maskLayout = this.device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'uniform', minBindingSize: 1024 },
        },
      ],
    })
    const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      maskLayout = this.device.createPipelineLayout({ bindGroupLayouts: [this.maskLayout] })
    // Compile independent programs together. Publication is fenced to the
    // same live device; failure does not claim that other jobs have drained.
    const register = (key: string, build: () => Promise<void>) => this.pipelines.register(key, build)
    register('paint', async () => {
    this.paintPipeline = await this.device.createRenderPipelineAsync({
      layout,
      vertex: { module, entryPoint: 'quad' },
      fragment: { ...this.compositorStage(module, paintEntryPoint, this.managed ? { COMPOSITOR_MODE: 12 } : undefined), targets: [{ format: this.layerFormat }] },
      primitive: { topology: 'triangle-list' },
    })
    if (this.managed) this.modePipelines.set(12, this.paintPipeline)
    })
    register('area', async () => {
      const areaModule = this.device.createShaderModule({ code: areaShaderWgsl })
      const errors = (await areaModule.getCompilationInfo()).messages.filter(
        (m) => m.type === 'error',
      )
      if (errors.length) throw new Error(errors.map((m) => `${m.lineNum}:${m.message}`).join('\n'))
      const areaJobs: Promise<GPURenderPipeline>[] = [
        this.device.createRenderPipelineAsync({
          layout,
          vertex: { module: areaModule, entryPoint: 'areaQuad' },
          fragment: {
            module: areaModule,
            entryPoint: 'areaFragment',
            targets: [{ format: this.layerFormat }],
          },
          primitive: { topology: 'triangle-list' },
        }),
      ]
      if (this.managed) {
        areaJobs.push(
          this.device.createRenderPipelineAsync({
            layout, vertex: { module: areaModule, entryPoint: 'areaQuad' },
            fragment: { module: areaModule, entryPoint: 'areaFragment', targets: [{ format: 'rgba8unorm' }] },
            primitive: { topology: 'triangle-list' },
          }),
          this.device.createRenderPipelineAsync({
            layout, vertex:{module:areaModule,entryPoint:'areaQuad'},
            fragment:{module:areaModule,entryPoint:'areaFragment',targets:[{format:'r32float'}]},primitive:{topology:'triangle-list'},
          }),
        )
      }
      const [areaPipe, binaryPipe, scalarPipe] = await Promise.all(areaJobs)
      this.areaPipeline = areaPipe
      if (this.managed) {
        this.binaryAreaPipeline = binaryPipe
        this.scalarAreaPipeline = scalarPipe
      }
    })
    if (this.managed) register('binary', () => {
      const device = this.device
      const jobs = [12, 20].map(async (mode) => {
      this.assertPipelinePublicationOwner(device)
      const pipeline = await device.createRenderPipelineAsync({ layout,
        vertex: { module, entryPoint: 'quad' },
        fragment: { ...this.compositorStage(module, 'fragment', { COMPOSITOR_MODE: mode }), targets: [{ format: 'rgba8unorm' }] },
        primitive: { topology: 'triangle-list' },
      })
      this.assertPipelinePublicationOwner(device)
      this.binaryPipelines.set(mode, pipeline)
      })
      return Promise.all(jobs).then(() => {})
    })
    if(this.managed)register('scalar', () => {
      const device = this.device
      const modes = import.meta.env.VITE_DESIGN_SCALAR_MASK_EXTREMA !== '0' && !this.hdr && !this.displayMath
        ? [5, 12, 17, 20] : [12, 17, 20]
      const jobs = modes.map(async mode=>{
      this.assertPipelinePublicationOwner(device)
      // Mode 5 draws the mask extrema entry, which binds no mode constant;
      // the other modes keep their specialized compositor entry.
      const pipeline = await device.createRenderPipelineAsync({layout,
        vertex:{module,entryPoint:'quad'},
        fragment:{...this.compositorStage(module, mode===5?'maskExtrema':'fragment', mode===5?(this.compositorEntries?undefined:{}):{COMPOSITOR_MODE:mode}),targets:[{format:'r32float'}]},
        primitive:{topology:'triangle-list'}})
      this.assertPipelinePublicationOwner(device)
      this.scalarPipelines.set(mode, pipeline)
      })
      return Promise.all(jobs).then(() => {})
    })
    register('present', async () => {
    this.presentPipeline = await this.device.createRenderPipelineAsync({
      layout,
      vertex: { module, entryPoint: 'quad' },
      fragment: { ...this.compositorStage(module, 'exactPresent'), targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    })
    })
    const deferDisplayUpgrades = this.managed && this.coldStartPrograms
    const make = (entryPoint: string, format: GPUTextureFormat = this.layerFormat) => this.device.createRenderPipelineAsync({ layout,
      vertex: { module, entryPoint: 'quad' }, fragment: { ...this.compositorStage(module, entryPoint), targets: [{ format }] },
      primitive: { topology: 'triangle-list' } })
    if (this.managed && this.emptySceneComposeEnabled) this.registerManagedComposePipelines(layout, module)
    else {
    register('compose', async () => {
    if (this.managed) {
      if (deferDisplayUpgrades) {
        ;[this.normalPipeline, this.copyPipeline, this.normalCornerPipeline, this.copyCornerPipeline, this.solidPaintOverPipeline, this.resolveStepPipeline, this.imageResolveStepPipeline, this.alphaResolvePipeline] = await Promise.all([make('exactNormal'), make('exactPresent'), make('exactNormalCorner'), make('exactCopyCorner'), make('exactSolidPaintOver'), make('exactResolveStep'), make('exactImageResolveStep'), make('exactAlphaResolve', 'r32float')])
      } else {
        ;[this.normalPipeline, this.copyPipeline, this.normalCornerPipeline, this.copyCornerPipeline, this.solidPaintOverPipeline, this.resolveStepPipeline, this.shadowOverPipeline, this.imageResolveStepPipeline, this.alphaResolvePipeline] = await Promise.all([make('exactNormal'), make('exactPresent'), make('exactNormalCorner'), make('exactCopyCorner'), make('exactSolidPaintOver'), make('exactResolveStep'), make('exactShadowOver'), make('exactImageResolveStep'), make('exactAlphaResolve', 'r32float')])
      }
    }
    if (this.managed) this.overPipeline = this.normalPipeline!
    else {
    this.overPipeline = await this.device.createRenderPipelineAsync({
      layout,
      vertex: { module, entryPoint: 'quad' },
      fragment: {
        ...this.compositorStage(module, 'fragment', this.managed ? { COMPOSITOR_MODE: 3 } : undefined),
        targets: [
          {
            format: this.layerFormat,
            blend: this.managed
              ? undefined
              : {
                  color: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                  alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
    })
    }
    })
    // Not part of the group under Windows cold-start program deferral: it is
    // requested by the first presented frame (presentFrame), and a displayed
    // frame composites shadows step by step until it exists (see exactShadowOver).
    if (deferDisplayUpgrades) register('shadow-over', async () => { this.shadowOverPipeline = await make('exactShadowOver') })
    }
    this.solidLayout = this.device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'read-only-storage', minBindingSize: 80 },
        },
      ],
    })
    register('solid', async () => {
    const solidModule = this.device.createShaderModule({
      code: sampledSolidBatchWgsl(this.managed),
      label: 'Instanced sampled solid batch',
    })
    const solidPipelineLayout = this.device.createPipelineLayout({
      bindGroupLayouts: [this.layout, this.solidLayout],
    })
    if (deferDisplayUpgrades) {
      const solidInfo = await solidModule.getCompilationInfo()
      const errors = solidInfo.messages.filter((msg) => msg.type === 'error')
      if (errors.length) throw new Error(errors.map((e) => `${e.lineNum}:${e.message}`).join('\n'))
      this.solidPipeline = await this.device.createRenderPipelineAsync({
        layout: solidPipelineLayout,
        vertex: { module: solidModule, entryPoint: 'solidQuad' },
        fragment: { module: solidModule, entryPoint: 'solidFragment', targets: [{ format: this.layerFormat }] },
        primitive: { topology: 'triangle-list' },
      })
      return
    }
    const analyticModule = this.device.createShaderModule({
      code: analyticSolidBatchWgsl(
        this.managed,
        this.displayMath,
        import.meta.env.VITE_DESIGN_EXACT_IDENTITIES === '1',
        import.meta.env.VITE_DESIGN_NATIVE_DIVISION !== '0',
      ),
      label: 'Analytic solid and gradient batch',
    })
    const [solidInfo, analyticInfo] = await Promise.all([
      solidModule.getCompilationInfo(),
      analyticModule.getCompilationInfo(),
    ])
    for (const info of [solidInfo, analyticInfo]) {
      const errors = info.messages.filter((msg) => msg.type === 'error')
      if (errors.length) throw new Error(errors.map((e) => `${e.lineNum}:${e.message}`).join('\n'))
    }
    ;[this.solidPipeline, this.analyticSolidPipeline] = await Promise.all([
      this.device.createRenderPipelineAsync({
        layout: solidPipelineLayout,
        vertex: { module: solidModule, entryPoint: 'solidQuad' },
        fragment: { module: solidModule, entryPoint: 'solidFragment', targets: [{ format: this.layerFormat }] },
        primitive: { topology: 'triangle-list' },
      }),
      this.device.createRenderPipelineAsync({
        layout: solidPipelineLayout,
        vertex: { module: analyticModule, entryPoint: 'quad' },
        fragment: { module: analyticModule, entryPoint: 'analyticSolidFragment', targets: [{ format: this.layerFormat }] },
        primitive: { topology: 'triangle-list' },
      }),
    ])
    })
    // Not part of the managed solid group under Windows cold-start program deferral:
    // it is requested by the first presented frame (presentFrame), and a displayed
    // frame keeps the sampled batch until it exists (see analyticSolidsReady).
    if (deferDisplayUpgrades) register('analytic-solid', async () => {
    const device = this.device
    const module = device.createShaderModule({
      code: analyticSolidBatchWgsl(
        this.managed,
        this.displayMath,
        import.meta.env.VITE_DESIGN_EXACT_IDENTITIES === '1',
        import.meta.env.VITE_DESIGN_NATIVE_DIVISION !== '0',
      ),
      label: 'Analytic solid and gradient batch',
    })
    const errors = (await module.getCompilationInfo()).messages.filter((msg) => msg.type === 'error')
    if (errors.length) throw new Error(errors.map((e) => `${e.lineNum}:${e.message}`).join('\n'))
    this.assertPipelinePublicationOwner(device)
    const pipeline = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout, this.solidLayout] }),
      vertex: { module, entryPoint: 'quad' },
      fragment: { module, entryPoint: 'analyticSolidFragment', targets: [{ format: this.layerFormat }] },
      primitive: { topology: 'triangle-list' },
    })
    this.assertPipelinePublicationOwner(device)
    this.analyticSolidPipeline = pipeline
    })
    this.pipelines.register('opaque-solid', async () => {
      const module=this.device.createShaderModule({code:opaqueSolidShader,label:'Exact opaque four-sample group'})
      this.opaqueSolidPipeline=await this.device.createRenderPipelineAsync({
        layout:this.device.createPipelineLayout({bindGroupLayouts:[this.layout,this.solidLayout]}),
        vertex:{module,entryPoint:'vertex'},fragment:{module,entryPoint:'fragment',targets:[{format:this.layerFormat}]},
        primitive:{topology:'triangle-list'},
      })
    },false)
    for (const rule of this.managed ? [] : ['evenodd', 'nonzero', 'union']) register(`mask:${rule}`, async () => {
      const op: GPUStencilOperation =
        rule === 'evenodd' ? 'invert' : rule === 'union' ? 'replace' : 'increment-wrap'
      const readMask = rule === 'evenodd' ? 1 : 255
      const [maskPipe, coverPipe] = await Promise.all([
        this.device.createRenderPipelineAsync({
          layout: maskLayout,
          vertex: {
            module: mask,
            entryPoint: 'mesh',
            buffers: [
              {
                arrayStride: 8,
                attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
              },
            ],
          },
          fragment: {
            module: mask,
            entryPoint: 'white',
            targets: [{ format: this.layerFormat, writeMask: 0 }],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          multisample: { count: 4 },
          depthStencil: {
            format: 'depth24plus-stencil8',
            depthWriteEnabled: false,
            depthCompare: 'always',
            stencilFront: { compare: 'always', passOp: op },
            stencilBack: { compare: 'always', passOp: rule === 'nonzero' ? 'decrement-wrap' : op },
            stencilReadMask: readMask,
            stencilWriteMask: readMask,
          },
        }),
        this.device.createRenderPipelineAsync({
          layout: maskLayout,
          vertex: { module: mask, entryPoint: 'quad' },
          fragment: { module: mask, entryPoint: 'white', targets: [{ format: this.layerFormat }] },
          primitive: { topology: 'triangle-list' },
          multisample: { count: 4 },
          depthStencil: {
            format: 'depth24plus-stencil8',
            depthWriteEnabled: false,
            depthCompare: 'always',
            stencilFront: { compare: 'not-equal' },
            stencilBack: { compare: 'not-equal' },
            stencilReadMask: readMask,
            stencilWriteMask: 0,
          },
        }),
      ])
      this.maskPipelines.set(rule, maskPipe)
      this.coverPipelines.set(rule, coverPipe)
    })
    // Only programs required even for an empty viewport block device readiness.
    // All other exact programs are admitted from the compiled scene below.
    await this.pipelines.prepare(import.meta.env.VITE_DESIGN_LAZY_PIPELINES === '0'
      ? this.pipelines.keys() : ['paint', 'present'])

    this.uniforms = this.device.createBuffer({
      size: 4 * 1024 * 1024,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    this.encoder = this.device.createCommandEncoder()
    this.blank = this.create(1, 1)
    this.ensureByteBlank()
    this.clear(this.blank)
    this.submitEncoder()
    await this.waitForQueue('initialization')
    if (this.terminal) throw new Error('WebGPU 设备已丢失')
    this.initialized = true
    this.submittedBoundaryReady = true
  }
  /** Every stage entry the driver creates from the compositor module. */
  private compositorRequests(paintEntryPoint: string): WgslStageEntry[] {
    const exact = ['exactNormal', 'exactPresent', 'exactNormalCorner', 'exactCopyCorner', 'exactSolidPaintOver',
      'exactResolveStep', 'exactShadowOver', 'exactImageResolveStep', 'exactAlphaResolve', 'exactGradientPaintOver']
    return [
      // Managed shaders can also use specialized entry points. Byte display
      // programs keep the generic entry and specialize its pipeline constant.
      ...(this.managed ? [
        { entryPoint: paintEntryPoint, constants: { COMPOSITOR_MODE: 12 } },
        ...constantCompositorModes.map((mode): WgslStageEntry => ({ entryPoint: 'fragment', constants: { COMPOSITOR_MODE: mode } })),
      ] : []),
      ...exact.map((entryPoint): WgslStageEntry => ({ entryPoint })),
    ]
  }
  /** Specialized entries of the assembled compositor, or undefined when
   * disabled or the source has no shape this build can specialize. The generic
   * entries and their constants are then the only programs. */
  private specializeCompositor(code: string, paintEntryPoint: string) {
    if (!this.coldStartPrograms) return undefined
    if (import.meta.env.VITE_DESIGN_SHADER_SPECIALIZATION === '0') return undefined
    try {
      const specialization = compositorSpecialization(code, this.compositorRequests(paintEntryPoint))
      this.noteSpecialization({ ready: 1, entries: specialization.entries })
      return specialization
    } catch (error) {
      // Fail closed to the generic entries and their constants.
      console.warn('Compositor entry specialization unavailable; using generic entries', error)
      this.noteSpecialization({ ready: 0 })
      return undefined
    }
  }
  /** Counters only: no entry name, message or source. A failing observer
   * never reaches the programs it reports on. */
  private noteSpecialization(fields: Record<string, number>) {
    try { recordGpuDiagnostic('specialize', fields) } catch { /* diagnostics own no render path */ }
  }
  /** Fragment stage of a compositor pipeline: its specialized entry when the
   * module has one, else the generic entry with its constants. */
  private compositorStage(module: GPUShaderModule, entryPoint: string, constants?: Record<string, number>) {
    return { module, ...this.compositorEntries?.entry(entryPoint, constants)
      ?? { entryPoint, ...(constants !== undefined ? { constants } : {}) } }
  }
  /** Opt-in same-device descriptor dependencies. The registry alone owns
   * in-flight and sticky failure promises; this map only holds fulfilled objects.
   * Neither completion path reads/reinstalls a scene's mutable policy. */
  private registerManagedComposePipelines(layout: GPUPipelineLayout, module: GPUShaderModule) {
    const registry = this.pipelines, device = this.device, format = this.layerFormat
    const entries = ['exactNormal', 'exactPresent', 'exactNormalCorner', 'exactCopyCorner',
      'exactSolidPaintOver', 'exactResolveStep', 'exactShadowOver', 'exactImageResolveStep'] as const
    const key = (entry: string) => `compose:descriptor:${entry}`
    const fulfilled = new Map<string, GPURenderPipeline>()
    for (const entryPoint of [...entries, 'exactAlphaResolve']) registry.register(key(entryPoint), async () => {
      const pipeline = await device.createRenderPipelineAsync({ layout,
        vertex: { module, entryPoint: 'quad' },
        fragment: { ...this.compositorStage(module, entryPoint), targets: [{ format: entryPoint === 'exactAlphaResolve' ? 'r32float' : format }] },
        primitive: { topology: 'triangle-list' } })
      fulfilled.set(entryPoint, pipeline)
    }, false)
    // Under this opt-in the compose group still builds exactShadowOver itself;
    // the name the first presented frame asks for resolves to that job.
    if (this.coldStartPrograms) registry.register('shadow-over', async () => { await registry.prepare([key('exactShadowOver')]) }, false)
    registry.register('compose:empty-copy', async () => {
      await registry.prepare([key('exactPresent'), key('exactCopyCorner')])
      this.copyPipeline = fulfilled.get('exactPresent')!
      this.copyCornerPipeline = fulfilled.get('exactCopyCorner')!
    }, false)
    registry.register('compose', async () => {
      // First use launches the original eight in the original order. Shared
      // copy jobs may already be in flight/ready/failed from an empty scene.
      // Registry allSettled drains every started sibling before publication or
      // rejection; error selection is descriptor order, not first-reject time.
      await registry.prepare(entries.map(key))
      ;[this.normalPipeline, this.copyPipeline, this.normalCornerPipeline, this.copyCornerPipeline,
        this.solidPaintOverPipeline, this.resolveStepPipeline, this.shadowOverPipeline, this.imageResolveStepPipeline] =
        entries.map(entry => fulfilled.get(entry)!)
      await registry.prepare([key('exactAlphaResolve')])
      this.alphaResolvePipeline = fulfilled.get('exactAlphaResolve')!
      this.overPipeline = this.normalPipeline!
    })
  }
  async prepareScene(scene: GpuScene, displayOnly = false, gradientFusion?: boolean) {
    this.sparseVertexUpload = this.bankVertices = false
    this.encodedP3 = scene.colorManagement?.compositingSpace === 'display-p3'
    this.solidBinScene = undefined
    if (this.solidBinBases && displayOnly && this.managed && !this.hdr && !this.displayMath && !this.encodedP3 &&
        !scene.coherentSamples && !scene.interactionRetained && !scene.softwareRaster &&
        !scene.resolve && !scene.presentation && !scene.progressiveBlurRepair && !this.timingQueries &&
        scene.extent.w <= SOLID_BIN_MAX_SIDE && scene.extent.h <= SOLID_BIN_MAX_SIDE) {
      let plan = this.solidBinPlans.get(scene)
      if (plan === undefined) {
        plan = encodeSolidBinScene(scene) ?? null
        this.solidBinPlans.set(scene, plan)
      }
      if (plan) {
        const device = this.device
        this.pipelines.register('solid-bins', async () => {
          const pipeline = await SolidBinPipeline.create(device)
          this.assertPipelinePublicationOwner(device)
          this.solidBinPipeline = pipeline
        })
        try {
          await this.pipelines.prepare(['solid-bins'])
          this.solidBinScene = plan
        } catch { this.assertPipelinePublicationOwner(device) }
      }
    }
    this.linearCapture=import.meta.env.VITE_DESIGN_LINEAR_RETAINED_CAPTURE==='1'&&scene.linearRetainedCapture===true&&displayOnly&&
      this.captureDisplay&&this.managed&&this.linearLight&&!this.encodedP3&&!this.hdr&&!this.displayMath&&!scene.presentation&&!scene.resolve
    if(this.linearCapture){
      if(this.presentationDevice)throw Error('Linear retained capture requires the display device')
      if(!this.linearCapturePipeline){
        const device=this.device
        this.assertPipelinePublicationOwner(device)
        const module=device.createShaderModule({code:linearRetainedCaptureWgsl,label:'Linear retained layer copy'})
        const pipeline=await device.createRenderPipelineAsync({layout:device.createPipelineLayout({bindGroupLayouts:[this.layout]}),
          vertex:{module,entryPoint:'quad'},fragment:{module,entryPoint:'fragment',targets:[{format:'rgba16float'}]},primitive:{topology:'triangle-list'}})
        this.assertPipelinePublicationOwner(device)
        this.linearCapturePipeline=pipeline
      }
    }
    this.canvasBlurRequested = canvasBlurSceneEligible(scene.canvasBlurApproximation === true,
      scene, this, !displayOnly, displayOnly)
    this.backgroundScene=pageBackgroundSource(scene)
    this.contentScene=pixelContentProof(scene)
    this.tileCamera=this.contentScene && !scene.interactionRetained && !scene.resolve && !scene.presentation && !scene.softwareRaster
      ? {...scene.view} : undefined
    this.certifiedTentPasses=0
    this.sampleOnlyPrograms.resetFrame()
    this.opaqueSolidBatches=new WeakMap();this.opaqueSolidDraws=0
    this.opaqueSolidRequested=(import.meta.env.VITE_DESIGN_OPAQUE_SOLID_BATCH==='1'||import.meta.env.VITE_DESIGN_MIXED_SOLID_RUNS!=='0') && this.managed===true &&
      scene.coherentSamples===true && !scene.softwareRaster && hasOpaqueSolidGroups(scene)
    // Bitmap-assembly display leaves intentionally set captureDisplay=false.
    // Transport is independent of the real render(readback,present) contract;
    // callers omitting its explicit display intent retain the original area.
    this.sampleOnlyRequested = this.sampleOnlyCoverageEnabled && displayOnly === true &&
      (this.managed === true || this.managed === false) && !this.hdr &&
      scene.coherentSamples === true && !scene.softwareRaster && !scene.resolve && !scene.presentation && !scene.grid && !scene.checkerboard
    const displayImageRequested = scene.displayImageSource === true && this.managed && !this.displayMath && !this.hdr && !this.displayImageUnavailable
    this.displayImageRequested = displayImageRequested
    this.interactionPresentation = scene.interactionRetained === true
    this.nativeInteractionPresentation = scene.nativeInteraction === true
this.queuedNativeInteractionPresentation = this.interactionPresentation && this.nativeInteractionPresentation && !scene.softwareRaster
    this.clippedViewport = displayOnly && this.queuedNativeInteractionPresentation && scene.queuedClippedMotion === true
    this.releasePose = this.clippedViewport || (displayOnly && this.queuedNativeInteractionPresentation &&
      scene.interactionRelease === true && scene.interactionFixedMask === true)
    this.smallExactBoxRequested = displayOnly && scene.interactionFixedMask===true && this.queuedNativeInteractionPresentation &&
      this.managed && !this.hdr && !this.displayMath && !scene.displayFilters
    this.queuedInteractionPresentation = scene.interactionRetained === true && scene.nativeInteraction === true &&
      (scene.interactionFixedMask === true || scene.queuedClippedMotion === true) && !scene.softwareRaster
    const radiusLimit = scene.displayFilterRadiusLimit
    this.pairDisplayTaps = (radiusLimit === undefined || displayOnly) &&
      (scene.pairedDisplayFilters ?? (import.meta.env.VITE_DESIGN_PAIRED_DISPLAY === '1'))
    this.displayFilterRadiusLimit = radiusLimit
    this.displayFilters = scene.displayFilters === true && !this.hdr && (radiusLimit === undefined ||
      import.meta.env.VITE_DESIGN_BOUNDED_DISPLAY_FILTER === '1' && !this.displayMath &&
      !this.boundedDisplayFilterFailed && boundedDisplayRadius(radiusLimit, radiusLimit))
    this.softwareRaster = !!scene.softwareRaster && !this.managed

    const canWarmSmallBox = displayOnly && this.captureDisplay && this.managed && !this.hdr && !this.displayMath &&
      !this.smallExactBoxBuild && !scene.interactionRetained && !scene.softwareRaster &&
      !scene.resolve && !scene.presentation && !scene.displayFilters
    const scan = sceneEffectScan(scene, canWarmSmallBox)
    // Analytic sketches have no color-management block, but their display
    // driver is still the float compositor. The regional prefix is the
    // existing >512 box; uniform_box stays capped at 512.
    const regionalGaussianGate = (scene.colorManagement?.documentSpace === 'srgb' || scene.colorManagement == null) &&
      this.gaussianAutoEnabled && this.canvasBlurRequested && !this.hdr && !this.displayMath
    this.fullDensityRegionalGaussian = scan.hasRegionalGaussianCandidate && regionalGaussianGate
    this.gaussianPrefixRequested = this.fullDensityRegionalGaussian ||
      this.gaussianAutoEnabled && this.canvasBlurRequested && scan.hasGaussianPrefixDemand
    this.requiresExactBoxFilters = scan.hasVisibleGaussianBlur
    this.byteBoxRequested = displayOnly && !this.managed && !this.hdr && !this.displayMath &&
      !scene.softwareRaster && scan.hasVisibleGaussianBlur && this.layerFormat === 'rgba8unorm'
    this.canvasGaussianRequested = import.meta.env.VITE_DESIGN_CANVAS_GAUSSIAN_2PASS === '1' && !scene.integratedBlur &&
      this.canvasBlurRequested && scan.hasCanvasGaussianNode
    this.canvasTextureRequested = import.meta.env.VITE_DESIGN_CANVAS_TEXTURE_PROCEDURAL === '1' &&
      this.canvasBlurRequested && scan.hasProceduralTexture
    const maskedBitmap = canWarmSmallBox && scan.maskedImageGroup
    const hasReducedGaussian = scan.hasReducedGaussian
    const hasSoftEffects = scan.hasSoftEffects
    const hasSourceFilters = scan.hasSourceFilters
    const hasVariableFilter = scan.hasVariableGradientBlurSketch || !this.managed && scan.hasVariableGradientBlurBackdrop
    const paths = scene.shadowSpreadPaths ? scan.paths.concat(Object.values(scene.shadowSpreadPaths)) : scan.paths
    this.variableFilterRequested = displayOnly && hasVariableFilter && !this.hdr && !this.displayMath &&
      !scene.softwareRaster && import.meta.env.VITE_DESIGN_VARIABLE_FILTER_CACHE !== '0'
    // A masked bitmap can enter the exact small box pipeline on its first
    // rotation. Compile it on this display device while the existing canvas
    // pipelines prepare, without making the ordinary canvas frame await it.
    if (maskedBitmap && this.requiresExactBoxFilters) void this.prepareSmallExactBox()
    this.recyclePrograms = import.meta.env.VITE_DESIGN_RECYCLE_PROGRAMS === '1' && displayOnly &&
      !this.hdr && !scene.softwareRaster && !scene.resolve && !scene.presentation
    this.scenePrograms = import.meta.env.VITE_DESIGN_PROGRAM_RESIDENCY !== '0' &&
      !paths.some(p=>p.analytic||p.area&&!p.area.fingerprint)
      ? paths.flatMap(p=>p.area?[p.area]:[]) : undefined
    const required = new Set([this.emptySceneComposeEnabled && emptyManagedComposeScene(scene, this.managed)
      ? 'compose:empty-copy' : 'compose'])
    if (paths.length) required.add('solid')
    if (this.opaqueSolidRequested) required.add('opaque-solid')
    if (paths.some(p => p.area && p.count)) required.add('area')
    if (this.managed && paths.length) { required.add('binary'); required.add('scalar') }
    if (!this.managed) for (const path of paths)
      if (path.count && !path.area && !path.analytic) required.add(`mask:${path.rule}`)
    const deferDisplayUpgrades = this.managed && this.coldStartPrograms
    if (displayOnly && deferDisplayUpgrades && scene.roots?.length) this.displayUpgradesWanted = true
    // Every remaining demand input is a pure synchronous scene/flag read, so
    // the compositor mode set is finalized before any compilation starts.
    const modes = this.managed ? compositorModes(scene) : new Set([...compositorModes(scene)].filter(mode => mode === 61 || mode === 62))
    // Filter preparation runs concurrently. Its prefix may become ready only
    // after this method finishes, so pipeline demand must use requested policy
    // rather than the other task's transient readiness.
    if(this.canvasBlurRequested&&this.managed&&!this.hdr&&!this.displayMath&&
      import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX==='1'&&[2,4,8].includes(Number(import.meta.env.VITE_DESIGN_GAUSSIAN_REDUCTION))&&
      hasReducedGaussian)modes.add(74)
    this.gestureSoftEffects = displayOnly && this.captureDisplay && this.managed && !this.hdr &&
      !this.displayMath && !scene.softwareRaster && scene.gestureSoftEffects === true
    this.sourceSoftEffects=import.meta.env.VITE_DESIGN_SOURCE_FILTER_LOD!=='0' && displayOnly && this.managed && !this.hdr &&
      !this.displayMath && !scene.softwareRaster && scene.sourceDetailTile===true && (!scene.colorManagement || scene.colorManagement.documentSpace==='srgb') &&
      hasSoftEffects
    this.displayPyramidBlur=import.meta.env.VITE_DESIGN_SOURCE_FILTER_LOD!=='0' && displayOnly && this.managed && !this.hdr &&
      !this.displayMath && !scene.softwareRaster && (!scene.colorManagement || scene.colorManagement.documentSpace==='srgb') &&
      hasSoftEffects
    this.sourceImageSampling=import.meta.env.VITE_DESIGN_SOURCE_IMAGE_MATH!=='0' && displayOnly && this.managed &&
      !this.hdr && !this.displayMath && !scene.softwareRaster && scene.sourceDetailTile===true && (!scene.colorManagement || scene.colorManagement.documentSpace==='srgb')
    if (this.gestureSoftEffects||this.sourceSoftEffects||this.displayPyramidBlur) { modes.add(74); modes.add(75) }
    if(displayOnly && this.canvasBlurRequested && hasSourceFilters)modes.add(74)
    if(this.exactGradientPaintOver&&(gradientFusion??gradientFusionWorthwhile(scene)))modes.add(GRADIENT_PAINT_OVER_MODE)
    this.zoomFocusMaskRequested = !!scene.zoomFocusNode && this.canvasBlurRequested && modes.has(62)
    this.focusCaptureRequested = !!(scene.zoomFocusNode || scene.progressiveBlurRepair) && displayOnly && !this.presentationDevice
    // Mutually read/write-independent compilation groups run concurrently
    // through the same device-owned registry, which dedups repeated and
    // in-flight keys. Every optional group publishes atomically or records
    // its own sticky failure, so the published-or-failed end state matches
    // the sequential order; only the scene demand can reject in this wave,
    // so rejection identity is unchanged. Validation scopes are pushed and
    // popped synchronously inside each optional candidate, so concurrent
    // groups cannot interleave device error scopes.
    await Promise.all([
      this.pipelines.prepare(required),
      this.byteBoxRequested && !this.byteBoxScan && !this.byteBoxFailed ? this.prepareByteBoxScan() : undefined,
      this.sampleOnlyRequested && required.has('area')
        ? this.prepareSampleOnlyCoverage().then(() => {
            if (this.sampleOnlyScalarPipeline) this.sampleOnlyCoverageEligibleScenes++
          })
        : undefined,
      displayOnly&&scene.sourceDetailTile||sourceSolidLayerDisplay(scene,this,displayOnly)
        ? this.prepareSourceLayers() : undefined,
      displayOnly && scene.densePaint
        ? this.prepareDensePaint().then(() => {
            if (scene.densePaint && Object.keys(scene.densePaint.sources ?? {}).length >= 8) return this.prepareDensePairs()
          })
        : undefined,
      displayImageRequested ? this.prepareDisplayImagePipeline() : undefined,
    ])
    // A program a displayed frame may run ahead of failed to build: nothing
    // more is drawn with this device. An export or a readback is not a
    // displayed frame and waits for both programs.
    if (this.displayUpgradeFailure) throw this.displayUpgradeFailure.error
    if (!displayOnly && deferDisplayUpgrades) await this.requestDisplayUpgrades()
    // Mode demand consumes the set before the zoom-mask modes join it; the
    // spatial blur group reads the completed set (prepareModes snapshots the
    // set synchronously, exactly as the previous sequential order did). The
    // mode demand is the only rejection source in this wave.
    this.selectBytePrograms(this.byteBoxRequested && !!scene.integratedBlur)
    const modesPrepared = this.prepareModes(modes)
    const blurTail = this.canvasBlurRequested ? (async () => {
      if (this.zoomFocusMaskRequested) {
        modes.add(ZOOM_MASK_SUMMARY_MODE)
        modes.add(ZOOM_MASK_COMPOSITE_MODE)
      }
      await this.prepareCanvasSpatialBlur(modes)
      if (this.canvasGaussianRequested && !this.canvasGaussianRgbaPipeline && !this.canvasGaussianFailed) {
        const device = this.device
        device.pushErrorScope('validation')
        let pendingRgba: Promise<GPURenderPipeline>
        let pendingScalar: Promise<GPURenderPipeline>
        try {
          const module = device.createShaderModule({ code: canvasGaussianWgsl, label: 'Canvas separable gaussian' })
          const layout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] })
          pendingRgba = device.createRenderPipelineAsync({
            layout,
            vertex: { module, entryPoint: 'quad' },
            fragment: { module, entryPoint: 'fragmentRgba', targets: [{ format: this.layerFormat }] },
            primitive: { topology: 'triangle-list' },
          })
          pendingScalar = device.createRenderPipelineAsync({
            layout,
            vertex: { module, entryPoint: 'quad' },
            fragment: { module, entryPoint: 'fragmentScalar', targets: [{ format: 'r32float' }] },
            primitive: { topology: 'triangle-list' },
          })
        } catch (error) {
          pendingRgba = Promise.reject(error)
          pendingScalar = Promise.reject(error)
        }
        const checked = device.popErrorScope()
        try {
          const [rgbaPipe, scalarPipe, error] = await Promise.all([pendingRgba, pendingScalar, checked])
          if (error) throw Error(error.message)
          this.assertPipelinePublicationOwner(device)
          this.canvasGaussianRgbaPipeline = rgbaPipe
          this.canvasGaussianScalarPipeline = scalarPipe
        } catch (error) {
          this.canvasGaussianFailed = true
          console.warn('Canvas separable gaussian unavailable; using box filter path', error)
        }
      }
      if (this.canvasTextureRequested && !this.canvasTexturePipeline && !this.canvasTextureFailed) {
        const device = this.device
        device.pushErrorScope('validation')
        let pending: Promise<GPURenderPipeline>
        try {
          const module = device.createShaderModule({ code: canvasTextureWgsl, label: 'Canvas procedural texture' })
          pending = device.createRenderPipelineAsync({
            layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
            vertex: { module, entryPoint: 'quad' },
            fragment: { module, entryPoint: 'fragment', targets: [{ format: this.layerFormat }] },
            primitive: { topology: 'triangle-list' },
          })
        } catch (error) { pending = Promise.reject(error) }
        const checked = device.popErrorScope()
        try {
          const [pipeline, error] = await Promise.all([pending, checked])
          if (error) throw Error(error.message)
          this.assertPipelinePublicationOwner(device)
          this.canvasTexturePipeline = pipeline
        } catch (error) {
          this.canvasTextureFailed = true
          console.warn('Canvas procedural texture unavailable; using CPU displacement field', error)
        }
      }
    })() : undefined
    await Promise.all([modesPrepared, blurTail])
    const residentDisplay = displayOnly && !this.hdr && !scene.softwareRaster && !scene.resolve && !scene.presentation
    this.sparseVertexUpload = residentDisplay && import.meta.env.VITE_DESIGN_SPARSE_VERTEX_UPLOAD === '1'
    this.bankVertices = residentDisplay && import.meta.env.VITE_DESIGN_RESIDENT_VERTEX_BANKS === '1'
  }
  async prepareSourceDisplay(){
    if(!this.managed||this.hdr||this.displayMath)return
    await Promise.all([
      this.pipelines.prepare(['compose','solid','area','binary','scalar']),
      this.prepareModes(new Set([...baseCompositorModes,5,6,60,74,75])),
      this.prepareSourceLayers(),this.prepareFilters(true),
      ...(import.meta.env.VITE_DESIGN_DENSE_PAINT!=='0'?[this.prepareDensePaint()]:[])
    ])
  }
  /** Strict opt-in idle warmup (`VITE_DESIGN_PIPELINE_IDLE_WARMUP === '1'`):
   * after the first presented frame, compile the fixed base compositor mode
   * set and the two canvas spatial blur programs while the device is idle.
   * The warmup set is a code constant, never inferred from document content,
   * and every entry goes through the ordinary preparation admission (registry
   * dedup, sticky failure, publication owner checks) with the same descriptors
   * a first real use would build. Real frames keep absolute priority: the task
   * defers while a frame scope is open, holds no exclusive device resource,
   * and is cancelled on loss, park and disposal. Failures only increment a
   * content-free counter. */
  private static readonly warmupIdleTimeoutMs = 2_000
  private static readonly warmupFallbackDelayMs = 50
  private static readonly warmupTimeBudgetMs = 250
  private static readonly warmupMaxDefers = 32
  private static readonly warmupBlurModes: readonly number[] = [61, 62]
  private pipelineWarmupArmed = false
  private pipelineWarmupCancel?: () => void
  pipelineWarmups = 0
  pipelineWarmupDefers = 0
  pipelineWarmupFailures = 0
  private schedulePipelineWarmup() {
    if (this.pipelineWarmupArmed) return
    this.pipelineWarmupArmed = true
    if (import.meta.env.VITE_DESIGN_PIPELINE_IDLE_WARMUP === '1') this.armPipelineWarmup()
  }
  private armPipelineWarmup() {
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(() => { this.pipelineWarmupCancel = undefined; this.beginPipelineWarmup() },
        { timeout: WebGpuDriver.warmupIdleTimeoutMs })
      this.pipelineWarmupCancel = () => cancelIdleCallback(id)
    } else {
      // Worker-side equivalent: a bounded timer stands in for idle callbacks.
      const timer = setTimeout(() => { this.pipelineWarmupCancel = undefined; this.beginPipelineWarmup() },
        WebGpuDriver.warmupFallbackDelayMs)
      this.pipelineWarmupCancel = () => clearTimeout(timer)
    }
  }
  private beginPipelineWarmup() {
    if (this.disposed || this.lost || this.parkedForReuse || !this.initialized) return
    // Real rendering has absolute priority over speculative compilation.
    if (this.frameScopeOpen || this.activeOver) {
      if (++this.pipelineWarmupDefers > WebGpuDriver.warmupMaxDefers) return
      this.armPipelineWarmup()
      return
    }
    this.pipelineWarmups++
    void this.runPipelineWarmup()
  }
  private async runPipelineWarmup() {
    const start = performance.now()
    try {
      await this.prepareModes(new Set(baseCompositorModes))
      if (performance.now() - start >= WebGpuDriver.warmupTimeBudgetMs) return
      if (this.disposed || this.lost || this.parkedForReuse || this.frameScopeOpen || this.activeOver) return
      if (this.displayImageBaseSource) await this.prepareCanvasSpatialBlur(new Set(WebGpuDriver.warmupBlurModes))
    } catch { this.pipelineWarmupFailures++ }
  }
  private cancelPipelineWarmup() {
    this.pipelineWarmupCancel?.()
    this.pipelineWarmupCancel = undefined
  }
  private selectBytePrograms(eligible: boolean) {
    // Snapshot the complete set at a scene boundary. Do not wait for
    // compilation to show the first frame, or switch programs within it.
    this.byteProgramsForFrame = false
    if (!eligible || this.managed || this.terminal || this.lost || this.disposed ||
        import.meta.env.VITE_DESIGN_SHADER_SPECIALIZATION === '0') return
    this.byteProgramsForFrame = this.byteProgramsReady
    if (this.byteProgramsStarted) return
    this.byteProgramsStarted = true
    const device = this.device
    void this.prepareModes(WebGpuDriver.byteDisplayModes).then(() => {
      if (this.device === device && !this.terminal && !this.lost) this.byteProgramsReady = true
    }, () => {
      // A rejected optional program keeps the generic byte fragment path
      // for this device. The registry retains the failure and no retry loop.
    })
  }
  private bytePaintPipeline(mode: number) {
    return this.byteProgramsForFrame && WebGpuDriver.byteDisplayModes.has(mode)
      ? this.modePipelines.get(mode) ?? this.paintPipeline : this.paintPipeline
  }
  private async prepareModes(modes:Set<number>){
    const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] })
    const pending: string[] = []
    for (const mode of modes) {
      if (this.modePipelines.has(mode)) continue
      const key = `mode:${mode}`; pending.push(key)
      this.pipelines.register(key, async () => {
      const resampling = mode === 74 || mode === 75
      const module = resampling
        ? (this.gaussianReductionModule ??= this.device.createShaderModule({code:gaussianReductionWgsl,label:'Reduced Gaussian display reconstruction'}))
        : (mode === 61 || mode === 62) && this.exactMotionSource !== undefined
        ? (this.exactMotionModule ??= this.device.createShaderModule({code:this.exactMotionSource!,label:'Exact motion sampling and arithmetic'})) : this.compositorModule
      const entryPoint = mode===GRADIENT_PAINT_OVER_MODE?'exactGradientPaintOver':mode===75?'downsample':'fragment'
      const device = this.device
      const pipeline = await device.createRenderPipelineAsync({ layout,
        vertex: { module, entryPoint: 'quad' },
        fragment: { ...(module === this.compositorModule
          ? this.compositorStage(module, entryPoint, mode===GRADIENT_PAINT_OVER_MODE?undefined:{ COMPOSITOR_MODE: mode })
          : { module, entryPoint, constants: mode===GRADIENT_PAINT_OVER_MODE||resampling?{}:{ COMPOSITOR_MODE: mode } }),
          targets: [{ format: this.layerFormat }] },
        primitive: { topology: 'triangle-list' } })
      this.assertPipelinePublicationOwner(device)
      this.modePipelines.set(mode, pipeline)
      })
    }
    await this.pipelines.prepare(pending)
  }
  private async prepareCanvasSpatialBlur(modes: Set<number>) {
    if (!this.displayImageBaseSource) return
    // Mode 64 uses its radius field in the ordinary Sketch box shader.
    for (const mode of [61, 62, ZOOM_MASK_SUMMARY_MODE, ZOOM_MASK_COMPOSITE_MODE]) {
      if (!modes.has(mode) || this.canvasSpatialPipelines.has(mode) || this.canvasSpatialFailed.has(mode)) continue
      const mask = mode === ZOOM_MASK_SUMMARY_MODE || mode === ZOOM_MASK_COMPOSITE_MODE
      if (mask && !this.canvasSpatialPipelines.has(62)) continue
      try {
        const device = this.device
        device.pushErrorScope('validation')
        let pending: Promise<GPURenderPipeline>
        try {
          const module = mask
            ? (this.zoomFocusMaskModule ??= device.createShaderModule({code: this.displayImageBaseSource + zoomFocusMaskWgsl, label: 'Zoom focus coverage'}))
            : (this.canvasSpatialModule ??= device.createShaderModule({code: this.displayImageBaseSource + canvasSpatialBlurWgsl, label: 'Canvas spatial blur'}))
          const entryPoint = mode === ZOOM_MASK_SUMMARY_MODE ? 'summarizeZoomMask' : mode === ZOOM_MASK_COMPOSITE_MODE ? 'canvasZoomMaskComposite' :
              mode === 61 ? 'canvasMotionBlur' : 'canvasZoomBlur'
          pending = device.createRenderPipelineAsync({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
            vertex: { module, entryPoint: 'quad' }, fragment: { module, entryPoint, targets: [{ format: this.layerFormat }] },
            primitive: { topology: 'triangle-list' } })
        } catch (error) { await device.popErrorScope(); throw error }
        const validation = device.popErrorScope(), [pipeline, error] = await Promise.all([pending, validation])
        if (error) throw Error(error.message)
        this.assertPipelinePublicationOwner(device)
        this.canvasSpatialPipelines.set(mode, pipeline)
      } catch (error) {
        this.canvasSpatialFailed.add(mode)
        console.warn('Canvas spatial blur unavailable; using exact filter', error)
      }
    }
  }
  /** Independent exact sample-only program; the original area pipeline remains
   * prepared. Tests may force the private enable bit off after preparing both,
   * without changing scene/program/buffer/uniforms or exposing a request flag. */
  private async prepareSampleOnlyCoverage() {
    if (!this.sampleOnlyCoverageEnabled || this.sampleOnlyUnavailable ||
        this.sampleOnlyScalarPipeline && (!this.packedCoverageEnabled || this.packedCoveragePipeline)) return
    if (!this.sampleOnlyPreparing) this.sampleOnlyPreparing = (async () => {
      try {
        const validated = async <T>(create: () => T | Promise<T>): Promise<T> => {
          this.device.pushErrorScope('validation')
          let pending: Promise<T>
          try { pending = Promise.resolve(create()) }
          catch (error) { await this.device.popErrorScope().catch(() => undefined); throw error }
          // Pair push/pop synchronously before yielding, so this optional
          // candidate cannot absorb a concurrent exact/filter preparation error.
          const validation = this.device.popErrorScope()
          const [value, checked] = await Promise.allSettled([pending, validation])
          if (value.status === 'rejected') throw value.reason
          if (checked.status === 'rejected') throw checked.reason
          if (checked.value) throw Error(checked.value.message)
          return value.value
        }
        const module = await validated(() => this.device.createShaderModule({ code: sampleOnlyAreaShaderWgsl, label: 'Sample-only exact area coverage' }))
        const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error')
        if (errors.length) throw Error(errors.map(message => `${message.lineNum}:${message.message}`).join('\n'))
        const layout = await validated(() => this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] }))
        const jobs = ([this.layerFormat, 'rgba8unorm', 'r32float'] as GPUTextureFormat[]).map(format =>
          validated(() => this.device.createRenderPipelineAsync({ layout, vertex: { module, entryPoint: 'areaQuad' },
            fragment: { module, entryPoint: this.sparseCoverageEnabled ? 'areaSampleFragmentSparse' : 'areaSampleFragment', targets: [{ format }] }, primitive: { topology: 'triangle-list' } })))
        if (this.packedCoverageEnabled) jobs.push(validated(() => this.device.createRenderPipelineAsync({ layout,
          vertex: { module, entryPoint: 'areaQuad' }, fragment: { module, entryPoint: this.sparseCoverageEnabled ? 'areaSamplesFragmentSparse' : 'areaSamplesFragment',
            targets: Array.from({ length: 4 }, () => ({ format: 'rgba8unorm' as GPUTextureFormat })) }, primitive: { topology: 'triangle-list' } })))
        const results = await Promise.allSettled(jobs)
        const failure = results.find(result => result.status === 'rejected')
        if (failure?.status === 'rejected') throw failure.reason
        const pipelines = results.map(result => (result as PromiseFulfilledResult<GPURenderPipeline>).value)
        ;[this.sampleOnlyColorPipeline, this.sampleOnlyBytePipeline, this.sampleOnlyScalarPipeline] = pipelines
        if (this.packedCoverageEnabled) this.packedCoveragePipeline = pipelines[3]
      } catch (error) {
        this.sampleOnlyUnavailable = true
        console.warn('Sample-only coverage unavailable; retaining the original area pipeline', error)
      }
    })()
    await this.sampleOnlyPreparing
  }
  private prepareDisplayImagePipeline(): Promise<void> {
    if (this.displayImagePipeline || this.displayImageUnavailable) return Promise.resolve()
    if (this.displayImagePreparing) return this.displayImagePreparing
    const device = this.device, layout = this.layout, source = this.displayImageBaseSource
    this.displayImagePreparing = (async () => {
      try {
        if (!source) throw new Error('Managed image source is unavailable')
        // Pop each scope before awaiting, so concurrent scene/frame work cannot
        // inherit our scope. Candidate validation must not poison exact frames.
        const validated = async <T>(create: () => T | Promise<T>): Promise<T> => {
          device.pushErrorScope('validation')
          let pending: T | Promise<T>
          try { pending = create() }
          catch (error) { await device.popErrorScope(); throw error }
          const validation = device.popErrorScope()
          const [value, error] = await Promise.all([pending, validation])
          if (error) throw new Error(error.message)
          return value
        }
        const module = await validated(() => device.createShaderModule({ code: displayImageSource(source), label: 'Screen finite image source' }))
        const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error')
        if (errors.length) throw new Error(errors.map(message => `${message.lineNum}:${message.message}`).join('\n'))
        const pipeline = await validated(() => device.createRenderPipelineAsync({
          layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
          vertex: { module, entryPoint: 'quad' },
          fragment: { module, entryPoint: 'exactImageResolveStep', targets: [{ format: 'rgba32float' }] },
          primitive: { topology: 'triangle-list' },
        }))
        // Compiling does not grant a scene capability. The current scene may
        // have switched to export/readback, or this driver may have parked.
        this.displayImagePipeline = pipeline
      } catch (error) {
        this.displayImageUnavailable = true
        this.displayImageRequested = false
        console.warn('Screen finite image source unavailable; using exact image arithmetic', error)
      }
    })()
    return this.displayImagePreparing
  }
  private prepareSmallExactBox() {
    this.smallExactBoxBuild ??= this.buildSmallExactBox()
    return this.smallExactBoxBuild
  }
  private async buildSmallExactBox() {
    const device = this.device
    let pending: Promise<GPURenderPipeline> | undefined
    try {
      device.pushErrorScope('validation')
      try {
        const module = device.createShaderModule({
          code: exactFilterWgsl(this.certifiedFilter, false, false, false, true),
          label: 'Exact small clamped Gaussian box',
        })
        pending = device.createRenderPipelineAsync({
          layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
          vertex: { module, entryPoint: 'quad' },
          fragment: { module, entryPoint: 'fragmentSmallBox', targets: [{ format: 'rgba32float' }] },
          primitive: { topology: 'triangle-list' },
        })
      } catch (error) { pending = Promise.reject(error) }
      const [pipeline, error] = await Promise.all([pending, device.popErrorScope()])
      if (error) throw error
      this.assertPipelinePublicationOwner(device)
      this.smallExactBoxPipeline = pipeline
    } catch (error) {
      void pending?.catch(() => {})
      if (!this.disposed && !this.lost && this.device === device)
        console.warn('Small exact box unavailable; using exact channel filters', error)
    }
  }
  async prepareFilters(prefixUseful = false) {
    if (this.variableFilterRequested && !this.variableFilter && !this.variableFilterFailed) {
      const device = this.device
      try {
        const source = `const BYTE_SURFACE:bool=${!this.managed};\n` + samplingShader + '\n' + rationalStubWgsl + '\n' +
          variableFilterSource(vectorShader, this.layerFormat)
        device.pushErrorScope('validation')
        let pending: Promise<GPUComputePipeline>, layout: GPUBindGroupLayout
        try {
          layout = device.createBindGroupLayout({ entries: [
            { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', minBindingSize: 1024 } },
            { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
            { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
            { binding: 7, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: this.layerFormat } },
          ] })
          const module = device.createShaderModule({ code: source, label: 'Variable blur scanline' })
          pending = device.createComputePipelineAsync({
            layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
            compute: { module, entryPoint: 'variableFilter' },
          }).catch(async error => {
            const info = await module.getCompilationInfo()
            const errors = info.messages.filter(message => message.type === 'error')
            if (errors.length) throw Error(errors.map(message => `${message.lineNum}: ${message.message}`).join('\n'))
            throw error
          })
        } catch (error) {
          await device.popErrorScope()
          throw error
        }
        const [pipeline, validation] = await Promise.all([pending, device.popErrorScope()])
        if (validation) throw Error(validation.message)
        this.assertPipelinePublicationOwner(device)
        this.variableFilter = { layout, pipeline }
      } catch (error) {
        if (this.device === device && !this.lost && !this.disposed) {
          this.variableFilterFailed = true
          console.warn('Variable blur scanline unavailable; using the fragment filter', error)
        }
      }
    }
    if((this.gaussianPrefixRequested||import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX==='1')&&this.canvasBlurRequested&&!this.boxPrefix&&!this.boxPrefixFailed){
      const device=this.device
      device.pushErrorScope('validation')
      let pending:Promise<BoxPrefix>
      try{pending=BoxPrefix.create(device,this.gaussianAutoEnabled&&import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX!=='1')}catch(error){pending=Promise.reject(error)}
      const checked=device.popErrorScope()
      try{const [pipeline,error]=await Promise.all([pending,checked]);if(error)throw Error(error.message);this.assertPipelinePublicationOwner(device);this.boxPrefix=pipeline}
      catch(error){this.boxPrefixFailed=true;console.warn('Box prefix unavailable; using original Gaussian passes',error)}
    }
    const bounded = this.displayFilterRadiusLimit !== undefined
    if (this.managed && this.displayFilters) {
      const device = this.device
      // Complete the validation scope before awaiting compilation. An
      // optional filter may fail while the exact frame still needs the device.
      const validated = async <T>(create: () => T | Promise<T>): Promise<T> => {
        if (!bounded) return create()
        device.pushErrorScope('validation')
        let pending: T | Promise<T>
        try { pending = create() } catch (error) { await device.popErrorScope(); throw error }
        const validation = device.popErrorScope(), [value, error] = await Promise.all([pending, validation])
        if (error) throw new Error(error.message)
        return value
      }
      if (this.pairDisplayTaps && !this.pairedDisplay && !this.pairedDisplayFailed) {
        try {
          const module = await validated(() => device.createShaderModule({ code: pairedDisplayFilterWgsl, label: 'Paired integrated display filter' }))
          const pipeline = await validated(() => device.createRenderPipelineAsync({
            layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
            vertex: { module, entryPoint: 'quad' }, fragment: { module, entryPoint: 'fragment', targets: [{ format: this.layerFormat }] },
            primitive: { topology: 'triangle-list' },
          }))
          this.assertPipelinePublicationOwner(device)
          this.pairedDisplay = pipeline
        } catch (error) {
          this.pairedDisplayFailed = true
          console.warn('Paired integrated display filter unavailable; using integrated tent filter', error)
        }
      }
      if (!this.displayFilterPipeline) {
        try {
          const module = await validated(() => device.createShaderModule({ code: displayFilterWgsl, label: 'Canvas integrated tent' }))
          if (bounded) {
            const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error')
            if (errors.length) throw new Error(errors.map(message => `${message.lineNum}:${message.message}`).join('\n'))
          }
          this.displayFilterPipeline = await validated(() => device.createRenderPipelineAsync({
            layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
            vertex: { module, entryPoint: 'quad' }, fragment: { module, entryPoint: 'fragment', targets: [{ format: this.layerFormat }] },
            primitive: { topology: 'triangle-list' },
          }))
        } catch (error) {
          if (!bounded) throw error
          this.boundedDisplayFilterFailed = true
          if (this.displayFilterRadiusLimit !== undefined) this.displayFilters = false
          console.warn('Bounded display filter unavailable; using exact filters', error)
        }
      }
      if (!bounded && !this.requiresExactBoxFilters) return
    }
    if (this.managed && !this.filterPipelines.length) {
      const filterModule = this.device.createShaderModule({ code: exactFilterWgsl(this.certifiedFilter), label: 'Exact rational filter' })
      const errors = (await filterModule.getCompilationInfo()).messages.filter((m) => m.type === 'error')
      if (errors.length) throw new Error(errors.map((m) => `${m.lineNum}:${m.message}`).join('\n'))
      const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] })
      const [c0, c1, c2, c3, scalar] = await Promise.all([
        ...[0, 1, 2, 3].map((channel) => this.device.createRenderPipelineAsync({ layout,
          vertex: { module: filterModule, entryPoint: 'quad' }, fragment: { module: filterModule, entryPoint: 'fragment',
            constants: { FILTER_CHANNEL: channel }, targets: [{ format: this.layerFormat, writeMask: 1 << channel }] },
          primitive: { topology: 'triangle-list' } })),
        this.device.createRenderPipelineAsync({ layout,
          vertex: { module: filterModule, entryPoint: 'quad' }, fragment: { module: filterModule, entryPoint: 'fragment',
            constants: { FILTER_CHANNEL: 3 }, targets: [{ format: 'r32float' }] },
          primitive: { topology: 'triangle-list' } }),
      ])
      this.filterPipelines = [c0, c1, c2, c3]
      this.scalarFilterPipeline = scalar
    }
    if (this.smallExactBoxRequested) await this.prepareSmallExactBox()
    if (this.canvasBlurRequested && !this.canvasBlurRgbaPipeline && !this.canvasBlurPipelines.length && !this.canvasBlurFailed) {
      try {
        const device = this.device
        const validated = async <T>(create: () => T | Promise<T>): Promise<T> => {
          device.pushErrorScope('validation')
          let pending: T | Promise<T>
          try { pending = create() } catch (error) { await device.popErrorScope(); throw error }
          const validation = device.popErrorScope(), [value, error] = await Promise.all([pending, validation])
          if (error) throw Error(error.message)
          return value
        }
        const module = await validated(() => device.createShaderModule({ code: exactFilterWgsl(this.certifiedFilter, true), label: 'Canvas rational-coefficient blur' }))
        const info = await module.getCompilationInfo()
        if (info.messages.some(m => m.type === 'error')) throw Error('Canvas blur shader validation failed')
        const layout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] })
        const color = (channel:number) => validated(() => device.createRenderPipelineAsync({ layout,
          vertex: { module, entryPoint: 'quad' }, fragment: { module, entryPoint: 'fragment',
            constants: { FILTER_CHANNEL: channel }, targets: [{ format: this.layerFormat, writeMask: 1 << channel }] },
          primitive: { topology: 'triangle-list' } }))
        const [alpha, scalar] = await Promise.all([color(3), validated(() => device.createRenderPipelineAsync({ layout,
            vertex: { module, entryPoint: 'quad' }, fragment: { module, entryPoint: 'fragment', constants: { FILTER_CHANNEL: 3 }, targets: [{ format: 'r32float' }] },
            primitive: { topology: 'triangle-list' } }))])
        this.assertPipelinePublicationOwner(device)
        this.canvasBlurAlphaPipeline = alpha; this.canvasBlurScalarPipeline = scalar
        if(import.meta.env.VITE_DESIGN_CANVAS_BLUR_RGBA !== '0')try{
          const rgba = await validated(() => device.createShaderModule({code:exactFilterWgsl(this.certifiedFilter,true,true),label:'Canvas RGBA rational-coefficient blur'}))
          const rgbaInfo=await rgba.getCompilationInfo()
          if(rgbaInfo.messages.some(m=>m.type==='error'))throw Error('Canvas RGBA blur shader validation failed')
          const pipeline=await validated(()=>device.createRenderPipelineAsync({layout,vertex:{module:rgba,entryPoint:'quad'},
            fragment:{module:rgba,entryPoint:'fragmentRgba',targets:[{format:this.layerFormat}]},primitive:{topology:'triangle-list'}}))
          this.assertPipelinePublicationOwner(device);this.canvasBlurRgbaPipeline=pipeline
        }catch(error){console.warn('Canvas RGBA blur unavailable; using channel filters',error)}
        // RGBA is the preferred colour path. Its three RGB channel pipelines
        // are only needed after explicit opt-out or failed RGBA compilation.
        // Alpha-only RGBA and scalar targets retain their original reducers.
        if(!this.canvasBlurRgbaPipeline){
          const colors=await Promise.all([color(0),color(1),color(2)])
          this.assertPipelinePublicationOwner(device);this.canvasBlurPipelines=[...colors,alpha]
        }
      } catch (error) {
        this.canvasBlurFailed = true
        this.canvasBlurPipelines = []
        this.canvasBlurAlphaPipeline = undefined; this.canvasBlurScalarPipeline = undefined
        console.warn('Canvas blur arithmetic unavailable; using exact filters', error)
      }
    }
    if (import.meta.env.VITE_DESIGN_CANVAS_UNIFORM_BOX !== '0' && this.canvasBlurRequested && this.requiresExactBoxFilters &&
        this.canvasBlurRgbaPipeline && !this.canvasUniformBoxPipeline && !this.canvasUniformBoxFailed) {
      const device = this.device
      device.pushErrorScope('validation')
      let pending: Promise<GPURenderPipeline>
      try {
        const module = device.createShaderModule({
          code: exactFilterWgsl(this.certifiedFilter, true, true, true),
          label: 'Canvas uniform Gaussian box',
        })
        pending = device.createRenderPipelineAsync({
          layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
          vertex: { module, entryPoint: 'quad' },
          fragment: { module, entryPoint: 'fragmentRgba', targets: [{ format: this.layerFormat }] },
          primitive: { topology: 'triangle-list' },
        })
      } catch (error) { pending = Promise.reject(error) }
      const validation = device.popErrorScope()
      try {
        const [pipeline, error] = await Promise.all([pending, validation])
        if (error) throw error
        this.assertPipelinePublicationOwner(device)
        this.canvasUniformBoxPipeline = pipeline
      } catch (error) {
        this.canvasUniformBoxFailed = true
        console.warn('Canvas uniform box unavailable; using the general RGBA filter', error)
      }
    }
    if (this.displayFilters && !bounded) return
    if (this.prefixEnabled && prefixUseful && !this.prefix)
      this.prefix = await TexturePrefix.create(this.device, (u) => this.uniform(u), prefixModule(this.certifiedFilter), false,
        this.timingQueries ? (stage, width, height, radius, channel) =>
          this.timestampWrites({ stage, mode: 22, width, height, radius, channel }) : undefined,
        this.dynamicUniformBindings)
  }
  private byteTentEnabled() {
    return import.meta.env.VITE_DESIGN_BYTE_TENT_PREFIX === '1' &&
      import.meta.env.VITE_DESIGN_EXACT_CLAMP_PREFIX === '1' && !this.managed && !this.disposed && !this.lost
  }
  /** Pipeline-only preparation. Scratch is admitted synchronously per encode. */
  async prepareByteTent(): Promise<boolean> {
    if (!this.byteTentEnabled() || !this.device) return false
    if (this.byteTent) return true
    if (!this.byteTentPreparing) {
      const device = this.device
      const pending = ByteTentPrefix.create(device).then(candidate => {
        if (!this.byteTentEnabled() || this.device !== device) return false
        this.byteTent = candidate
        return true
      })
      this.byteTentPreparing = pending
      // Keep a rejected preparation retryable without turning it into success.
      void pending.then(() => { if (this.byteTentPreparing === pending) this.byteTentPreparing = undefined },
        () => { if (this.byteTentPreparing === pending) this.byteTentPreparing = undefined })
    }
    return this.byteTentPreparing
  }
  /** Alpha-only exact byte tent: RGB is zero. False has no side effects;
   * exceptions abandon the complete encoder and must not be scalar-fallbacked. */
  encodeByteTentAlpha(target: Texture, source: Texture, options: ByteTentOptions, availableBytes: number): boolean {
    if (this.byteTentRecordingFailed) throw Error('Byte tent encoder abandoned; restart the frame')
    if (!this.byteTentEnabled() || !this.byteTent || !this.encoder) return false
    const plan = planByteTentPrefix(options)
    const owned = (texture: Texture, width: number, height: number) => {
      const proof = this.byteTentTextures?.get(texture), resource = texture.resource as GPUTexture
      return !!proof && this.textures.has(texture) && proof.resource === resource && proof.format === 'rgba8unorm' &&
        texture.width === width && texture.height === height && texture.bytes === width * height * 4 &&
        proof.width === width && proof.height === height && resource.width === width && resource.height === height &&
        resource.format === 'rgba8unorm' && resource.dimension === '2d' && resource.depthOrArrayLayers === 1 && resource.sampleCount === 1
    }
    if (!plan || !Number.isSafeInteger(availableBytes) || availableBytes < plan.bytes ||
        source === target || source.resource === target.resource ||
        !owned(source, plan.source.w, plan.source.h) || !owned(target, plan.output.w, plan.output.h) ||
        !((source.resource as GPUTexture).usage & GPUTextureUsage.TEXTURE_BINDING) ||
        !((target.resource as GPUTexture).usage & GPUTextureUsage.RENDER_ATTACHMENT)) return false
    this.closeOver()
    try {
      const lease = this.byteTent.encode(this.encoder, source.resource as GPUTexture, target.resource as GPUTexture,
        { radius: plan.radius, axis: plan.axis, source: plan.source, output: plan.output, scratchBudgetBytes: plan.bytes }, availableBytes)
      if (!lease) throw Error('Validated byte tent recording unexpectedly declined')
      this.byteTentLeases.set(lease, { encoder: this.encoder, submitted: false })
      this.invalidateTextureCertificates(target)
      delete target.uniformColor; delete target.transparentZero
      this.frameScratchBytes = Math.max(this.frameScratchBytes, this.scratchBytes)
      this.byteTentAlphaPasses++
      this.noteDraw(22,lease.plan.bands)
      return true
    } catch (error) {
      this.byteTentRecordingFailed = true
      this.abandonByteTentEncoder()
      throw error
    }
  }
  private byteTentSnapshot() {
    return [...(this.byteTentLeases || [])].filter(([, entry]) => entry.submitted).map(([lease]) => lease)
  }
  private async retireByteTentSnapshot(snapshot: ByteTentPrefixLease[], coveredCompletion: Promise<unknown>) {
    await Promise.all(snapshot.map(async lease => {
      if (!this.byteTentLeases.has(lease)) return
      await lease.retireAfter(coveredCompletion)
      this.byteTentLeases.delete(lease)
    }))
  }
  /** Never called for submitted leases. Their real queue boundary stays owned. */
  private discardByteTentEncoder(encoder: GPUCommandEncoder) {
    for (const [lease, entry] of this.byteTentLeases || []) if (entry.encoder === encoder && !entry.submitted) {
      lease.discardUnsubmitted()
      this.byteTentLeases.delete(lease)
    }
  }
  private abandonByteTentEncoder() {
    this.discardByteTentEncoder(this.encoder)
    this.encoder = this.device.createCommandEncoder()
    this.unsubmittedTextures?.clear()
    this.offset = 0; this.uploadedOffset = 0
  }
  /** Every current-encoder submit, including finish(), shares lease ownership.
   * A thrown queue.submit is uncertain: retain bytes until a real boundary. */
  private submitEncoder() {
    if (this.byteTentRecordingFailed) throw Error('Byte tent encoder abandoned; restart the frame')
    const encoder = this.encoder
    const ownsByteScratch = [...(this.byteTentLeases?.values() || [])].some(entry => entry.encoder === encoder && !entry.submitted)
    let command: GPUCommandBuffer
    try { command = encoder.finish() }
    catch (error) {
      if (ownsByteScratch) { this.byteTentRecordingFailed = true; this.abandonByteTentEncoder() }
      throw error
    }
    try {
      this.submitQueue(command)
      const admission = this.admissionCompletion
      if (admission?.encoder === encoder && admission.device === this.device && admission.epoch === this.resourceEpoch)
        admission.sequence = this.submissionSequence
    }
    catch (error) { if (ownsByteScratch) this.byteTentRecordingFailed = true; throw error }
    finally {
      for (const [lease, entry] of this.byteTentLeases || []) if (entry.encoder === encoder && !entry.submitted) {
        lease.markSubmitted(); entry.submitted = true
      }
    }
    this.unsubmittedTextures?.clear()
  }
  private disposeByteTentLeases() {
    for (const lease of this.byteTentLeases?.keys() || []) lease.disposeAfterDeviceLoss()
    this.byteTentLeases?.clear()
  }
  private certifiedTentPair(kernel:Texture|undefined,certificate:Texture|undefined,radius:number){
    if(import.meta.env.VITE_DESIGN_CERTIFIED_TENT_PREFIX!=='1'||!kernel||!certificate||radius<32||radius>512)return false
    const a=this.nativeTentKernels.get(kernel),b=this.nativeTentKernels.get(certificate)
    return !!(a&&b&&a.operator==='rational-tent'&&b.operator==='certified-tent'&&Object.is(a.radius,radius)&&Object.is(b.radius,radius)&&
      a.resource===kernel.resource&&b.resource===certificate.resource&&a.width===kernel.width&&a.height===kernel.height&&
      b.width===certificate.width&&b.height===certificate.height&&b.boundBits>0&&b.boundBits<=120&&this.textures.has(kernel)&&this.textures.has(certificate))
  }
  private prefixPolicy(u: Float32Array, channels: number, filter?: {kind: 'tent'; radius: number}, kernel?: Texture,certificate?:Texture,target?:Texture) {
    // Actual operator measurements: alpha-only remains faster on the old path;
    // eligible RGBA lines can use 4 MiB bands from the measured crossover.
    return !!(!displayFilterPass(this.displayFilters, this.displayFilterRadiusLimit, !!this.displayFilterPipeline, u, channels, filter) &&
      this.prefix && filter?.kind === 'tent' && (channels===15 || channels===8 && filter.radius>512 &&
        (import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX_LARGE==='1'||!!this.shadowKernelProof(kernel,filter.radius)) && !!target && !target.scalarCoverage && !target.binaryCoverage) && u[16]===22 &&
      (this.wideKernelBoundBits(kernel,filter.radius)>0||this.certifiedTentPair(kernel,certificate,filter.radius)||filter.radius>=PREFIX_MIN_RADIUS&&
      !((!Number.isInteger(filter.radius)||filter.radius>512)&&kernel?.prefixRationalUnsupported===true)))
  }
  private rationalKernelBoundBits(kernel: Texture | undefined, radius: number) {
    const proof = kernel && this.rationalKernelBounds?.get(kernel)
    if (!proof || !this.textures.has(kernel!) || kernel!.resource !== proof.resource ||
        kernel!.width !== proof.width || kernel!.height !== proof.height) return 0
    return prefixRationalBoundBits(proof.packet, radius)
  }
  private wideKernelBoundBits(kernel:Texture|undefined,radius:number){
    if(!this.managed||!this.certifiedFilter||Number.isInteger(radius))return 0
    const shadow=this.shadowKernelProof(kernel,radius);if(shadow)return widePrefixBoundBits(shadow,radius)
    if(import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX!=='1')return 0
    const proof=kernel&&this.wideKernelBounds?.get(kernel)
    if(!proof||!this.textures.has(kernel!)||kernel!.resource!==proof.resource||kernel!.width!==proof.width||kernel!.height!==proof.height)return 0
    return widePrefixBoundBits(proof.packet,radius)
  }
  private boxPrefixEligible(target:Texture,u:Float32Array,inputs:Texture[],channels:number){
    const [source,kernel]=inputs,proof=kernel&&this.boxKernels?.get(kernel)
    const wideRegionalBox = this.fullDensityRegionalGaussian && u[36] > 512 && u[36] <= 1024
    return !!(this.boxPrefix&&(import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX==='1'||wideRegionalBox||this.gaussianAutoEnabled&&gaussianPrefixWorthwhile(u[36],u[37]===0?source?.width:source?.height,u[37]===0?target.width:target.height,target.width*target.height))&&this.canvasBlurRequested&&this.managed&&!this.hdr&&!this.displayMath&&channels===15&&
      u[16]===22&&u[39]===2&&u[38]===0&&[0,1].includes(u[37])&&u[36]>=32&&
      proof&&proof.radius===u[36]&&proof.resource===kernel.resource&&proof.width===kernel.width&&proof.height===kernel.height&&
      this.textures.has(kernel)&&this.textures.has(source)&&this.textures.has(target)&&
      !source.uniformColor&&!source.transparentZero&&!source.scalarCoverage&&!source.binaryCoverage&&
      (source.resource as GPUTexture).format==='rgba32float'&&(target.resource as GPUTexture).format==='rgba32float'&&
      u.subarray(0,8).every(v=>Number.isSafeInteger(v)&&Math.abs(v)<=1048576)&&
      source.width===u[6]&&source.height===u[7]&&target.width===u[2]&&target.height===u[3]&&
      source.width<=16384&&source.height<=16384&&target!==source)
  }
  private canvasUniformBoxEligible(target: Texture, u: Float32Array, inputs: Texture[], smallExact = false) {
    const [source, kernel] = inputs
    const proof = kernel && this.boxKernels.get(kernel)
    const coordinates = smallExact ? (u[39] === 1 || u[39] === 2) && (u[38] === 0 || u[38] === 1) :
      u[39] === 2 && u[38] === 0
    return coordinates && (u[37] === 0 || u[37] === 1) &&
      Number.isInteger(u[36]) && u[36] >= 1 && u[36] <= 24 &&
      !!proof && proof.radius === u[36] && proof.resource === kernel.resource &&
      proof.width === kernel.width && proof.height === kernel.height && this.textures.has(kernel) &&
      !!source && !source.scalarCoverage && !source.binaryCoverage &&
      this.textures.has(source) && this.textures.has(target) &&
      (source.resource as GPUTexture).format === 'rgba32float' && (target.resource as GPUTexture).format === 'rgba32float' &&
      u.subarray(0, 8).every(Number.isSafeInteger) &&
      source.width === u[6] && source.height === u[7] && target.width === u[2] && target.height === u[3]
  }
  private exactRegionalBoxPrefix(target: Texture, u: Float32Array, inputs: Texture[], channels: number) {
    // Policy 3 is the analytic display box. Policy 1 is the same zero-support
    // uniform box on backdrop, layer and shadow passes that stay on marker 1.
    // Policy 2 keeps the float canvas selector: those display bytes are not
    // the rational reducer, so the integer prefix must not replace them.
    const policyOne = u[39] === 1 && u[38] === 0
    const uniformBox = u[39] === 3 || policyOne
    const minRadius = policyOne ? POLICY1_BOX_PREFIX_MIN_RADIUS : 32
    if (!this.prefix || !this.managed || this.hdr || this.displayMath || u[16] !== 22 || !uniformBox ||
        u[36] < minRadius || (channels !== 8 && channels !== 15)) return
    const [source, kernel] = inputs, proof = kernel && this.boxKernels.get(kernel)
    if (proof?.radius === u[36] &&
        proof.resource === kernel.resource && proof.width === kernel.width && proof.height === kernel.height &&
        source && !source.uniformColor && !source.transparentZero && !source.scalarCoverage && !source.binaryCoverage &&
        !target.scalarCoverage && !target.binaryCoverage && this.textures.has(source) &&
        this.textures.has(kernel) && this.textures.has(target)) return this.prefix
  }
  supportsGaussianReduction(){
    return import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX === '1' && this.supportsGaussianRegions() &&
      [2,4,8].includes(Number(import.meta.env.VITE_DESIGN_GAUSSIAN_REDUCTION))
  }
  supportsGaussianRegions(){return !!((import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX==='1'||this.fullDensityRegionalGaussian)&&this.boxPrefix&&this.canvasBlurRequested&&this.managed&&!this.hdr&&!this.displayMath)}
  prepareCanvasBoxPass(target:Texture,u:Float32Array,inputs:Texture[],channels:number,availableBytes:number){
    const exact = this.exactRegionalBoxPrefix(target, u, inputs, channels)
    if (exact && !exact.scratchBytes && availableBytes >= PREFIX_SCRATCH_BYTES &&
        exact.canEncode(target.resource as GPUTexture, [inputs[0], inputs[1], this.blank].map(t => t.resource as GPUTexture),
          u, u[36], 'box', {x:u[0],y:u[1],w:u[2],h:u[3]}, channels)) exact.reserveScratch()
    if(this.boxPrefixEligible(target,u,inputs,channels)&&!this.boxPrefix!.scratchBytes&&availableBytes>=BOX_PREFIX_BYTES)this.boxPrefix!.reserve()
  }
  prepareFilterPass(target: Texture, u: Float32Array, inputs: Texture[], channels: number, filter: {kind: 'tent'; radius: number}, availableBytes: number) {
    this.prepareWindowFilterPass(target, u, inputs, channels, filter, availableBytes)
  }
  private prepareWindowFilterPass(target: Texture, u: Float32Array, inputs: Texture[], channels: number,
    filter: {kind: 'tent'; radius: number}, availableBytes: number, sourceWindow?: FilterSourceWindow) {
    if (!this.prefixPolicy(u, channels, filter, inputs[1],inputs[2],target) || this.prefix!.scratchBytes) return
    recordGpuDiagnostic('prefix',{reasonCode:availableBytes<PREFIX_SCRATCH_BYTES?1:0,availableBytes,scratchBytes:PREFIX_SCRATCH_BYTES,radius:filter.radius,width:u[2],height:u[3]})
    const sources = [0, 1, 2].map((i) => (inputs[i] || this.blank).resource as GPUTexture)
    if (availableBytes < PREFIX_SCRATCH_BYTES || !this.prefix!.canEncode(target.resource as GPUTexture, sources, u, filter.radius, filter.kind, {x:u[0],y:u[1],w:u[2],h:u[3]}, channels,255,sourceWindow,this.shadowKernelProof(inputs[1],filter.radius))) return
    this.prefix!.reserveScratch()
    this.prefix!.resetCounters(this.encoder)
    this.frameScratchBytes = Math.max(this.frameScratchBytes, this.prefix!.scratchBytes)
  }
  async abortFrameAndReleaseFilterScratch(reason: 'admission' | 'cancel' = 'admission') {
    this.submittedBoundaryReady = false; this.submittedBoundaryGeneration++
    this.sampleOnlyPrograms.resetFrame(); this.sampleOnlyDispatch = undefined
    this.closeOver()
    // Abandon recorded commands; already submitted commands retain their
    // resources until this explicit completion boundary.
    this.abandonByteTentEncoder()
    const byteTentSnapshot = this.byteTentSnapshot()
    const epoch = this.resourceEpoch
    const coveredCompletion = this.waitForQueue(reason)
    await coveredCompletion
    if (this.lost) throw new Error('GPU 设备已丢失')
    this.admissionCompletion = undefined
    await this.retireByteTentSnapshot(byteTentSnapshot, coveredCompletion)
    if (!this.lost) this.completedResourceEpoch = Math.max(this.completedResourceEpoch, epoch)
    if (this.frameScopeOpen) {
      const error = await this.device.popErrorScope(); this.frameScopeOpen = false
      if (error || this.errors.length) throw markRenderFailure(new Error([error?.message, ...this.errors].filter(Boolean).join('\n')), { failureStage: 7, failureCategory: error ? renderFailureFields(error).failureCategory : this.lost ? 4 : 0, failureCode: 201 })
    }
    this.prefix?.releaseScratch()
    this.boxPrefix?.release()
    this.releaseImageTables()
    this.solidBinPipeline?.destroy()
    for (const target of this.transientTargets) this.destroy(target)
    this.transientTargets = []
    for (const texture of this.transient) texture.destroy()
    this.transient = []; this.msaa.clear(); this.transientBytes = 0
    this.submittedBoundaryReady = true
  }
  private residentProgramPlan(curves: Float32Array): ProgramPlan | undefined {
    if (!this.curves || !this.programArenaActive || !this.programGpuValid ||
        !this.scenePrograms?.length || this.programArena.bytes > this.curveCapacity) return
    return this.programArena.exactPlan(curves, this.scenePrograms)
  }
  private geometryPreparationReason(vertices: Float32Array, curves: Float32Array, resident?: ProgramPlan) {
    return Number(!!this.vertices && vertices.byteLength > this.vertexCapacity) |
      Number(!!this.curves && Math.max(16, curves.byteLength) > this.curveCapacity) << 1 |
      Number(!!this.curves && !!this.scenePrograms?.length && !resident) << 2
  }
  async prepareFrameResources(vertices: Float32Array, curves = new Float32Array(0)) {
    this.preparedGeometryOwner = undefined
    this.collectCompletedImageTables()
    if (!this.imageTableRetirements?.length) return
    if (this.lost) throw Error('GPU 设备已丢失')
    if (this.errors.length) throw Error(this.errors.join('\n'))
    // Only a read-only all-hit plan can prove that the resident arena and GPU
    // allocation remain unchanged. Misses, resets and growth keep the fence.
    const reason = this.geometryPreparationReason(vertices, curves, this.residentProgramPlan(curves))
    if (this.disposed || this.lost || !this.initialized || !this.submittedBoundaryReady || this.frameScopeOpen || this.activeOver)
      throw Error('Geometry preparation requires an ended GPU frame')
    if (!reason) {
      this.preparedGeometryOwner = { device: this.device, generation: this.submittedBoundaryGeneration,
        vertices: this.vertices, curves: this.curves }
      return
    }
    const epoch = this.resourceEpoch, tables = this.retiredImageTableSnapshot()
    const generation = this.submittedBoundaryGeneration, device = this.device
    await this.waitForQueue('admission', undefined, false, reason)
    if (this.lost) throw Error('GPU 设备已丢失')
    if (this.disposed || !this.initialized || !this.submittedBoundaryReady ||
        this.frameScopeOpen || this.activeOver || this.submittedBoundaryGeneration !== generation || this.device !== device)
      throw Error('Geometry preparation boundary owner changed')
    if (this.errors.length) throw Error(this.errors.join('\n'))
    this.completedResourceEpoch = Math.max(this.completedResourceEpoch, epoch)
    this.collectRetiredImageTables(tables)
  }
  begin(vertices: Float32Array, curves = new Float32Array(0)) {
    const sparseVertices = this.sparseVertexUpload, bankVertices = this.bankVertices
    this.sparseVertexUpload = this.bankVertices = false
    this.admissionCompletion = undefined
    if (this.releaseFence) throw Error('GPU pose completion is pending')
    this.drawWork?.reset(gpuDiagnosticsEnabled())
    const owner = this.preparedGeometryOwner
    this.preparedGeometryOwner = undefined
    if (this.disposed || this.lost) throw new Error('WebGPU 设备已丢失')
    let residentPrograms: ProgramPlan | undefined
    if (this.imageTableRetirements?.length) {
      const failed = this.imageTableRetirements.find(batch => batch.error !== undefined)
      if (failed) throw failed.error
      if (this.errors.length) throw Error(this.errors.join('\n'))
      if (!owner || this.disposed || this.lost || !this.initialized || !this.submittedBoundaryReady ||
          this.frameScopeOpen || this.activeOver || this.device !== owner.device ||
          this.submittedBoundaryGeneration !== owner.generation || this.vertices !== owner.vertices || this.curves !== owner.curves)
        throw Error('Geometry preparation boundary owner changed')
      // Revalidate after the await in the caller, before any mutation. Consume
      // this exact plan synchronously, never invoke mutable plan() twice.
      residentPrograms = this.residentProgramPlan(curves)
      if (this.geometryPreparationReason(vertices, curves, residentPrograms))
        throw Error('Geometry preparation inputs changed')
    }
    this.submittedBoundaryReady = false; this.submittedBoundaryGeneration++
    this.sampleOnlyPrograms.resetFrame(); this.sampleOnlyDispatch = undefined
    this.sampleOnlyCoveragePasses = this.sampleOnlyCoveragePixels = this.packedCoverageFramePasses = 0
    // Decided here, not at a draw: neither program can change the paths of a
    // frame that has already started encoding.
    this.frameAnalyticSolidsReady = !!this.analyticSolidPipeline
    this.frameExactShadowOver = !!this.shadowOverPipeline
    this.discardByteTentEncoder(this.encoder)
    this.geometryUploadBytes = 0
    this.uniformUploadBytes = 0
    this.bindingCache.begin()
    this.pairedFilterPasses = 0
    this.boundedDisplayFilterPasses = 0
    this.canvasBlurPasses = 0
    this.canvasGaussianPrefixPasses=0
    this.variableFilterPasses = 0
    this.canvasMotionBlurPasses = this.canvasZoomBlurPasses = 0
    if (this.disposed || this.lost) throw new Error('WebGPU 设备已丢失')
    this.resourceEpoch++
    this.drawCalls = 0
    this.submittedDrawCalls = 0
    this.submittedVariableFilterPasses = 0
    this.opaqueTentPasses = 0
    this.displayImageSourcePasses = 0
    this.byteTentAlphaPasses = 0
    this.mergedExactFilterPasses = 0
    this.finishTransientBytes = 0
    this.frameScratchBytes = this.scratchBytes
    this.timingRows = []
    this.timingSkipped = 0
    this.triangles = 0
    this.offset = 0
    this.uploadedOffset = 0
    this.uniformCommands = 0
    this.commandSubmissions = 0
    this.solidOffset = 0
    this.solidBinPipeline?.begin()
    this.solidBinDispatches = this.solidBinNodes = 0
    this.solidUploaded = this.solidUploadBytes = 0
    this.solidRanges.clear()
    this.errors = []
    if (!this.programArenaActive) this.programArena.reset()
    const gpuValidWords = this.programGpuValid && this.curves ? (this.curveCapacity >>> 2) : 0
    const recycle = this.recyclePrograms && this.completedSubmissionSequence >= this.submissionSequence
    const history = recycle ? programHistoryWords(this.displayBudgetBytes, this.presenter?.residentBytes ?? 0) : undefined
    const programs=residentPrograms||(this.scenePrograms?this.programArena.plan(curves,this.scenePrograms,gpuValidWords,undefined,recycle,history):undefined)
    this.programOffsets=programs?.offsets
    this.programHits=programs?.hits||0;this.programHitBytes=programs?.hitBytes||0
    if(!programs&&this.programArenaActive){this.programArena.reset();this.curveMirror.reset()}
    if(programs&&!this.programArenaActive){this.programGpuValid=false;this.curveMirror.reset()}
    this.programArenaActive=!!programs
    const curveBytes=programs?this.programArena.bytes:curves.byteLength
    this.trackCapacityDemand(Math.max(16, curveBytes), this.curveCapacity, this.curveShrink, 16)
    if (!this.curves || Math.max(16, curveBytes) > this.curveCapacity) {
      const previous=this.curves,copy=!!(programs&&this.programGpuValid&&previous)
      this.curveMirror.reset()
      if(!copy)this.programGpuValid=false
      this.curveCapacity = Math.max(16, 2 ** Math.ceil(Math.log2(Math.max(16, curveBytes))))
      this.curves = this.device.createBuffer({
        size: this.curveCapacity,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      })
      if(copy){
        // Grow on the same device. The submitted copy retains its old buffer
        // until completion; subsequent queue writes append only new programs.
        const encoder=this.device.createCommandEncoder()
        encoder.copyBufferToBuffer(previous!,0,this.curves,0,Math.min(previous!.size,this.curveCapacity))
        this.submitQueue(encoder.finish());this.commandSubmissions++
      }
      previous?.destroy()
      this.renderBundles.clear()
    }
    let curveUploadedBytes = 0
    if (programs) {
      const valid = this.programGpuValid
      this.programGpuValid = false
      curveUploadedBytes = uploadProgramSpans(programs, valid, this.device.queue, this.curves)
    } else {
      curveUploadedBytes = this.curveMirror.uploadPages(
        curves.byteLength ? curves : new Float32Array(4),
        (offset, data) => this.device.queue.writeBuffer(this.curves!, offset, data),
      )
    }
    this.geometryUploadBytes += curveUploadedBytes
    if(programs)this.programGpuValid=true
    if ((this.sampleOnlyRequested && this.sampleOnlyCoverageEnabled && this.sampleOnlyScalarPipeline ||
        this.opaqueSolidRequested && this.opaqueSolidPipeline) && programs && this.curves)
      this.sampleOnlyPrograms.bind(programs.words, programs.offsets, this.scenePrograms!, this.curves, this.resourceEpoch)
    else this.sampleOnlyPrograms.reset()
    this.encoder = this.device.createCommandEncoder()
    this.unsubmittedTextures?.clear()
    this.byteTentRecordingFailed = false
    this.prefix?.resetCounters(this.encoder)
    this.trackCapacityDemand(vertices.byteLength, this.vertexCapacity, this.vertexShrink, 256)
    if (!this.vertices || vertices.byteLength > this.vertexCapacity)
      this.resizeVertices(Math.max(256, 2 ** Math.ceil(Math.log2(Math.max(1, vertices.byteLength)))))
    this.geometryUploadBytes += this.vertexMirror.upload(vertices, this.vertexCapacity, bankVertices, sparseVertices,
      (offset, data) => this.device.queue.writeBuffer(this.vertices!, offset, data))
    this.device.pushErrorScope('validation')
    this.frameScopeOpen = true
  }
  private resizeVertices(size: number) {
    const buffer = this.device.createBuffer({ size, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
    this.vertices?.destroy()
    this.vertexMirror.reset()
    this.vertexCapacity = size
    this.vertices = buffer
  }
  /** Track consecutive frames whose demand stays ≥4× below the capacity,
   * remembering the window's peak demand so a shrink targets the next
   * doubling tier the growth path would choose. */
  private trackCapacityDemand(
    demand: number,
    capacity: number,
    window: { frames: number; maxDemand: number },
    floorBytes: number,
  ) {
    const tier = Math.max(floorBytes, 2 ** Math.ceil(Math.log2(Math.max(1, demand))))
    window.maxDemand = Math.max(window.maxDemand, demand)
    if (capacity >= tier * 4) window.frames++
    else window.frames = 0
  }
  /** Shrink a ≥4× overprovisioned vertex/curve buffer after 60 consecutive
   * low-demand frames. Call only after a checkpoint: submitted commands may
   * still reference the old buffer, and the onSubmittedWorkOrdered fence in
   * finish() guarantees they are done. */
  private shrinkCapacities() {
    if (this.vertexShrink.frames >= CAPACITY_SHRINK_FRAMES && this.vertices) {
      const target = Math.max(256, 2 ** Math.ceil(Math.log2(Math.max(1, this.vertexShrink.maxDemand))))
      if (target < this.vertexCapacity) {
        console.debug(`DESIGN_GPU_SHRINK ${JSON.stringify({ buffer: 'vertices', from: this.vertexCapacity, to: target })}`)
        this.resizeVertices(target)
      }
      this.vertexShrink = { frames: 0, maxDemand: 0 }
    }
    if (this.curveShrink.frames >= CAPACITY_SHRINK_FRAMES && this.curves) {
      const target = Math.max(16, 2 ** Math.ceil(Math.log2(Math.max(1, this.curveShrink.maxDemand))))
      if (target < this.curveCapacity) {
        console.debug(`DESIGN_GPU_SHRINK ${JSON.stringify({ buffer: 'curves', from: this.curveCapacity, to: target })}`)
        this.curves.destroy()
        this.renderBundles.clear()
        this.curveMirror.reset()
        this.programGpuValid=false
        this.curveCapacity = target
        this.curves = this.device.createBuffer({
          size: target,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
        })
      }
      this.curveShrink = { frames: 0, maxDemand: 0 }
    }
  }
  private async prepareByteBoxScan() {
    const device = this.device
    try {
      const scan = await createByteBoxScan(device)
      this.assertPipelinePublicationOwner(device)
      this.byteBoxScan = scan
    } catch {
      // Optional pipeline. The original exact fragment pass remains available.
      if (this.device === device && !this.lost && !this.disposed) this.byteBoxFailed = true
    }
  }
  variableFilterMode(mode: number) {
    if (mode === 22) return !this.lost && !this.disposed && this.byteBoxRequested && !!this.byteBoxScan
    return !this.lost && !this.disposed && this.variableFilterRequested && !!this.variableFilter &&
      (mode === 64 || mode === 65 && !this.managed)
  }
  create(width: number, height: number, variableFilterStorage = false): Texture {
    return this.createFormat(width, height, this.layerFormat, variableFilterStorage)
  }
  createBinaryCoverage(width: number, height: number): Texture {
    const texture = this.createFormat(width, height, 'rgba8unorm')
    texture.binaryCoverage = true
    return texture
  }
  createConstantCoverage():Texture {
    if(!this.managed)throw Error('Constant coverage requires managed sampling')
    const texture=this.createBinaryCoverage(1,1)
    this.device.queue.writeTexture({texture:texture.resource as GPUTexture},new Uint8Array([255,255,255,255]),{bytesPerRow:4},[1,1])
    texture.uniformColor=true
    return texture
  }
  createScalarCoverage(width:number,height:number):Texture {
    const texture=this.createFormat(width,height,'r32float');texture.scalarCoverage=true;return texture
  }
  supportsExactWholeTentSource(source: Texture): boolean {
    if (!this.managed || this.displayMath || this.displayFilters || this.disposed || this.lost || !this.encoder ||
        this.filterPipelines.length !== 4 || this.filterPipelines.some(pipeline => !pipeline) ||
        !this.textures.has(source) || source.binaryCoverage || source.scalarCoverage || source.uniformColor || source.transparentZero)
      return false
    const proof = this.byteTentTextures.get(source), resource = source.resource as GPUTexture
    return !!proof && proof.resource === resource && proof.format === 'rgba32float' &&
      Number.isSafeInteger(source.width) && Number.isSafeInteger(source.height) && source.width > 0 && source.height > 0 &&
      source.width === proof.width && source.height === proof.height && source.bytes === proof.width * proof.height * 16 &&
      resource.width === proof.width && resource.height === proof.height && resource.format === 'rgba32float' &&
      resource.dimension === '2d' && resource.depthOrArrayLayers === 1 && resource.sampleCount === 1 &&
      !!(resource.usage & GPUTextureUsage.TEXTURE_BINDING) && !!(resource.usage & GPUTextureUsage.RENDER_ATTACHMENT)
  }
  private createByteImage(width: number, height: number): Texture {
    if (
      width < 1 ||
      height < 1 ||
      width > this.device.limits.maxTextureDimension2D ||
      height > this.device.limits.maxTextureDimension2D
    )
      throw textureAllocationError(width, height, this.device.limits.maxTextureDimension2D, 4)
    const bytes = textureByteLength(width, height, 4)
    const resource = this.device.createTexture({
      label: `Straight RGBA8 ${width}x${height}`,
      size: [width, height],
      format: 'rgba8uint',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
    })
    const texture = { width, height, resource, bytes }
    this.textures.add(texture)
    return texture
  }
  private ensureByteBlank() {
    if (!this.managed || this.byteBlank) return
    this.byteBlank = this.createByteImage(1, 1)
  }
  private createFormat(width: number, height: number, format: GPUTextureFormat, variableFilterStorage = false): Texture {
    if (
      width < 1 ||
      height < 1 ||
      width > this.device.limits.maxTextureDimension2D ||
      height > this.device.limits.maxTextureDimension2D
    )
      throw textureAllocationError(width,height,this.device.limits.maxTextureDimension2D,formatBytesPerPixel(format))
    const bytes = textureByteLength(width, height, formatBytesPerPixel(format))
    const resource = this.device.createTexture({
      label: `Forma layer ${width}x${height} ${this.layerFormat}`,
      size: [width, height],
      format,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.COPY_DST |
        (variableFilterStorage ? GPUTextureUsage.STORAGE_BINDING : 0),
    })
    const t = {
      width,
      height,
      resource,
      bytes,
      ...(variableFilterStorage ? { variableFilterStorage: true as const } : {}),
    }
    this.textures.add(t)
    this.byteTentTextures?.set(t, { resource, width, height, format })
    return t
  }
  private invalidateTextureCertificates(texture: Texture) {
    this.solidBinBases?.delete(texture)
    this.boxKernels?.delete(texture)
    this.nativeTentKernels?.delete(texture)
    this.rationalKernelBounds?.delete(texture)
    this.wideKernelBounds?.delete(texture)
    this.shadowKernelBounds?.delete(texture)
    this.imageRanges?.delete(texture)
    this.displayImageUploads?.delete(texture)
    this.imageAxisPrograms?.delete(texture)
    delete texture.finitePixels;delete texture.opaqueAlpha
  }
  destroy(t: Texture) {
    this.invalidateTextureCertificates(t)
    this.byteTentTextures?.delete(t)
    this.replayParameterTextures.delete(t)
    if (this.textures.delete(t)) {
      const resource = t.resource as GPUTexture
      this.renderBundles.invalidateTexture(resource)
      resource.destroy()
    }
  }
  upload(bitmap: ImageBitmap) {
    const t = this.create(bitmap.width, bitmap.height)
    this.device.queue.copyExternalImageToTexture(
      { source: bitmap },
      { texture: t.resource as GPUTexture, premultipliedAlpha: true },
      [bitmap.width, bitmap.height],
    )
    return t
  }
  uploadLinear(values: Float32Array, width: number, height: number) {
    if (!this.managed || values.length !== width * height * 4) throw new Error('无效的浮点纹理')
    const range=import.meta.env.VITE_DESIGN_EXACT_IMAGE_X_TABLE !== '0' && values.buffer instanceof ArrayBuffer
      ? certifyExactImageRange(values) : undefined
    // The same synchronous range proof already visited every actual f32 word
    // and rejected nonfinite values. Reuse it without repeating that full scan.
    // Shared, unknown and invalid uploads still pass through public validation.
    if(!range)return this.uploadParameters(values,width,height)
    const texture=this.createFormat(width,height,'rgba32float')
    this.device.queue.writeTexture({texture:texture.resource as GPUTexture},values,
      {bytesPerRow:width*16},[width,height])
    texture.finitePixels=true
    if(height===2 && values[3]===-1 && width<=8192)this.imageAxisPrograms.set(texture,values.slice())
    this.imageRanges.set(texture,range)
    this.displayImageUploads.set(texture,{resource:texture.resource as GPUTexture,width,height,range})
    return texture
  }
  uploadLinearRows(width:number,height:number,rows:import('../image-row-source').LinearImageRows){
    if(!this.managed)throw Error('PNG float rows require managed textures')
    validateLinearImageDimensions(width,height)
    const texture=this.createFormat(width,height,'rgba32float')
    try{
      const range=writeLinearImageRows(width,height,rows,(y,h,values)=>this.uploadAtlasLinear(texture,0,y,width,h,values),import.meta.env.VITE_DESIGN_EXACT_IMAGE_X_TABLE!=='0')
      // Only the complete stream grants a whole-image receipt. Per-row writes
      // revoke old receipts, and a late decoder/CRC failure destroys the target.
      texture.finitePixels=true
      if(range){
        if(range.opaqueAlpha)texture.opaqueAlpha=true
        this.imageRanges.set(texture,range)
        this.displayImageUploads.set(texture,{resource:texture.resource as GPUTexture,width,height,range})
      }
      return texture
    }catch(error){this.destroy(texture);throw error}
  }
  uploadParameters(values: Float32Array, width: number, height: number) {
    if (values.length !== width * height * 4)
      throw new Error('无效的材质参数纹理')
    // Dense coordinate fields can contain millions of scalars per tile. A
    // direct loop preserves admission without one callback per scalar.
    for (let i = 0; i < values.length; i++)
      if (!Number.isFinite(values[i])) throw new Error('无效的材质参数纹理')
    return this.writeParameters(values, width, height)
  }
  uploadGradientParameters(values: Float32Array, width: number, height: number) {
    if (values.length !== width * height * 4) throw new Error('无效的材质参数纹理')
    // A successful stop-domain check visited every channel of this exact,
    // non-shared view. Upload synchronously while that proof still holds.
    const maximumStop = values.buffer instanceof ArrayBuffer ? gradientFieldMaximumStop(values) : undefined
    const texture = maximumStop === undefined
      ? this.uploadParameters(values, width, height)
      : this.writeParameters(values, width, height)
    return { texture, maximumStop }
  }
  private writeParameters(values: Float32Array, width: number, height: number) {
    let t:Texture
    try { t = this.createFormat(width, height, 'rgba32float') }
    catch(error){throw annotateTextureFailure(error,{textureAllocationKind:2})}
    this.device.queue.writeTexture(
      { texture: t.resource as GPUTexture },
      values,
      { bytesPerRow: width * 16 },
      [width, height],
    )
    // This is the exact post-adjustment/premultiplication upload, not an
    // assertion about the original file. A shared buffer could change between
    // validation and the synchronous queue copy, so it receives no certificate.
    if (values.buffer instanceof ArrayBuffer) t.finitePixels = true
    if(import.meta.env.VITE_DESIGN_EXACT_IMAGE_X_TABLE !== '0' && values.buffer instanceof ArrayBuffer &&
        height===2 && values[3]===-1 && width<=8192)this.imageAxisPrograms.set(t,values.slice())
    return t
  }
  uploadExactTentKernel(bytes:Uint8Array,width:number,height:number,operator:'rational-tent'|'certified-tent',radius:number):Texture{
    // Core-generated bytes are checked before the synchronous upload. The
    // private association follows the actual resource and is revoked on any
    // write; public texture fields or matching radii cannot grant reuse.
    if(!Number.isFinite(radius)||radius<8||radius>512||height!==1||width*4!==bytes.byteLength||bytes.byteLength>65536||
      !(bytes.buffer instanceof ArrayBuffer)||!['rational-tent','certified-tent'].includes(operator))throw Error('Invalid exact tent upload')
    let boundBits=0
    if(operator==='rational-tent'){
      const expected=rational_tent_kernel_rgba(radius)
      if(expected.length!==bytes.length||expected.some((value,index)=>value!==bytes[index]))throw Error('Exact tent bytes differ from core coefficients')
    }else{
      const plan=certified_tent_prefix_plan(radius,bytes)
      if(plan.length!==3||plan[1]!==Math.floor(radius)-1||plan[2]!==Math.ceil(radius))throw Error('Exact tent bytes differ from core coefficients')
      boundBits=plan[0]
    }
    const texture=this.uploadRgba8(bytes,width,height)
    this.nativeTentKernels.set(texture,{operator,radius,resource:texture.resource,width,height,boundBits})
    return texture
  }
  uploadGradientPhaseField(values:Uint32Array){
    if(!this.gradientPhaseFields)throw Error('Gradient phase fields unavailable')
    const {width,height}=gradientPhaseFieldLayout(values)
    const texture=this.createFormat(width,height,'rgba8unorm')
    try {
      this.device.queue.writeTexture({texture:texture.resource as GPUTexture},
        new Uint8Array(values.buffer,values.byteOffset,values.byteLength),{bytesPerRow:width*4},[width,height])
      return texture
    } catch (error) {
      this.destroy(texture)
      throw error
    }
  }
  uploadRgba8(bytes: Uint8Array, width: number, height: number) {
    if (bytes.length !== width * height * 4) throw new Error('无效的 RGBA8 数据纹理')
    // The synchronous upload captures these actual bytes. Keep only the
    // parser's small immutable coefficient proof, never an image-sized copy.
    const box=(this.gaussianAutoEnabled||import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX==='1')?uniformBoxRadius(bytes):undefined
    const packet = import.meta.env.VITE_DESIGN_PREFIX_TIGHT_BOUND === '1' && bytes.buffer instanceof ArrayBuffer
      ? certifyPrefixRationalBound(bytes) : undefined
    const wide=import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX==='1'?(import.meta.env.VITE_DESIGN_LARGE_SHADOW_TENT==='1'?certifyShadowWidePrefix(bytes):import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX_LARGE==='1'?certifyLargeWidePrefix(bytes):certifyWidePrefix(bytes)):undefined
    if (this.managed) {
      const t = this.uploadLinear(
        unorm8ToFloat32(bytes),
        width,
        height,
      )
      if(box!==undefined)this.boxKernels.set(t,{radius:box,resource:t.resource,width:t.width,height:t.height})
      if (packet) this.rationalKernelBounds.set(t, { packet, resource: t.resource, width, height })
      if (wide) this.wideKernelBounds.set(t,{packet:wide,resource:t.resource,width,height})
      return t
    }
    const t = this.create(width, height)
    this.device.queue.writeTexture(
      { texture: t.resource as GPUTexture },
      synchronousUploadView(bytes),
      { bytesPerRow: width * 4 },
      [width, height],
    )
    if (packet) this.rationalKernelBounds.set(t, { packet, resource: t.resource, width, height })
    if (wide) this.wideKernelBounds.set(t,{packet:wide,resource:t.resource,width,height})
    return t
  }
  uploadStraightSrgb8(bytes:Uint8Array,width:number,height:number){
    if(!this.managed||this.hdr||this.displayMath||width<256||height<1||bytes.length!==width*height*4)
      throw Error('Invalid straight sRGB source')
    const table=this.straightTable??=new Uint8Array(straight_srgb8_table())
    if(table.length!==2048)throw Error('Invalid sRGB transfer table')
    const image=straightImageUploadRows(bytes,width,height)
    // rgba8uint textureLoad returns the stored bytes. rgba8unorm would require
    // an unorm conversion before the sRGB table could be reconstructed.
    const texture=this.createByteImage(width,height+2)
    try{
      this.device.queue.writeTexture({texture:texture.resource as GPUTexture},synchronousUploadView(image.bytes),{bytesPerRow:image.bytesPerRow},[width,height])
      this.device.queue.writeTexture({texture:texture.resource as GPUTexture,origin:[0,height]},table,{bytesPerRow:1024},[256,2])
      this.straightSources.add(texture);return texture
    }catch(e){this.destroy(texture);throw e}
  }
  get boundedShadowPacketMaxDimension():number|undefined {
    if(import.meta.env.VITE_DESIGN_BOUNDED_SHADOW_TENT==='0'||!this.managed||!this.certifiedFilter||this.displayMath||this.hdr||
      this.disposed||this.lost||!this.device)return
    const limit=this.device.limits.maxTextureDimension2D
    return Number.isSafeInteger(limit)&&limit>0?limit:undefined
  }
  uploadBoundedShadowKernel(bytes:Uint8Array,width:number,height:number,radius:number):Texture {
    const limit=this.boundedShadowPacketMaxDimension,texels=exactFilterPacketTexels(bytes,4096)
    const layout=limit!==undefined&&texels!==undefined?exactFilterPacketLayout(texels,limit):undefined
    const packet=certifyShadowWidePrefix(bytes)
    if(!(radius>512&&radius<=4096)||!packet||!widePrefixBoundBits(packet,radius)||!layout||
      width!==layout.width||height!==layout.height)throw Error('Invalid bounded shadow coefficient packet')
    let physical=bytes
    if(layout.physicalTexels!==texels){physical=new Uint8Array(layout.physicalTexels*4);physical.set(bytes)}
    const texture=this.uploadLinear(unorm8ToFloat32(physical),width,height)
    this.shadowKernelBounds.set(texture,{packet,resource:texture.resource,width,height,radius})
    return texture
  }
  get exactFilterPacketMaxDimension(): number | undefined {
    if (!(import.meta.env.VITE_DESIGN_EXACT_WHOLE_TENT_2048 === '1' || import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX === '1' && import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX_LARGE === '1') || !this.managed || this.displayMath ||
        this.disposed || this.lost || !this.device) return
    const limit = this.device.limits.maxTextureDimension2D
    return Number.isSafeInteger(limit) && limit > 0 ? limit : undefined
  }
  uploadExactFilterPacket(bytes: Uint8Array, width: number, height: number): Texture {
    const limit = this.exactFilterPacketMaxDimension, logicalTexels = exactFilterPacketTexels(bytes, import.meta.env.VITE_DESIGN_LARGE_SHADOW_TENT === '1' ? 4096 : 2048)
    const layout = limit !== undefined && logicalTexels !== undefined ? exactFilterPacketLayout(logicalTexels, limit) : undefined
    if (!layout || logicalTexels! <= limit! || layout.height < 2 || layout.width !== width || layout.height !== height)
      throw new Error('Invalid exact filter packet row layout')
    // Parse the original packet only. Padding cannot grant or repair a proof.
    const box=(this.gaussianAutoEnabled||import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX==='1')?uniformBoxRadius(bytes):undefined
    const packet = import.meta.env.VITE_DESIGN_PREFIX_TIGHT_BOUND === '1' ? certifyPrefixRationalBound(bytes) : undefined
    let physical = bytes
    if (layout.physicalTexels !== logicalTexels) {
      physical = new Uint8Array(layout.physicalTexels * 4)
      physical.set(bytes)
    }
    // Caller admitted layout.bytes before this first padding/f32 allocation.
    // Keep the existing managed byte/255 transport, not an RGBA8 shortcut.
    const texture = this.uploadLinear(unorm8ToFloat32(physical), width, height)
    if (packet) this.rationalKernelBounds.set(texture, { packet, resource: texture.resource, width, height })
    const wide = import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX === '1' && import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX_LARGE === '1'
      ? (import.meta.env.VITE_DESIGN_LARGE_SHADOW_TENT === '1' ? certifyShadowWidePrefix(bytes) : certifyLargeWidePrefix(bytes)) : undefined
    if (wide) this.wideKernelBounds.set(texture, { packet: wide, resource: texture.resource, width, height })
    return texture
  }
  uploadAtlasLinear(
    texture: Texture,
    x: number,
    y: number,
    width: number,
    height: number,
    values: Float32Array,
  ) {
    if (values.length !== width * height * 4) throw new Error('无效的浮点纹理写入')
    // A new slot on a page this encoder already samples is unordered with
    // those draws. Submit them first so the write cannot blank the page.
    this.flushUnsubmittedTextureWrite(texture)
    this.invalidateTextureCertificates(texture)
    this.device.queue.writeTexture(
      { texture: texture.resource as GPUTexture, origin: { x, y } },
      values,
      { bytesPerRow: width * 16 },
      [width, height],
    )
  }
  uploadAtlasRgba8(
    texture: Texture,
    x: number,
    y: number,
    width: number,
    height: number,
    bytes: Uint8Array,
  ) {
    if (this.managed) {
      this.uploadAtlasLinear(
        texture,
        x,
        y,
        width,
        height,
        unorm8ToFloat32(bytes),
      )
      return
    }
    if (bytes.length !== width * height * 4) throw new Error('无效的 RGBA8 数据纹理写入')
    this.flushUnsubmittedTextureWrite(texture)
    this.invalidateTextureCertificates(texture)
    this.device.queue.writeTexture(
      { texture: texture.resource as GPUTexture, origin: { x, y } },
      synchronousUploadView(bytes),
      { bytesPerRow: width * 4 },
      [width, height],
    )
  }
  uploadReplayParameters(values: Float32Array, width: number, height: number, target?: Texture) {
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > 1024 ||
      height > 1024 ||
      values.length !== width * height * 4 ||
      values.some((v) => !Number.isFinite(v))
    )
      throw new Error('无效的纹理重放参数')
    if (target) {
      if (!this.textures.has(target) || !this.replayParameterTextures.has(target))
        throw new Error('无效的纹理重放参数缓冲区')
      // Queue writes precede commands still in an encoder. Submit those reads
      // first; then overwrite the same allocation in queue order, without
      // destroying it or pretending its bytes have been released.
      this.submitCommands()
    } else {
      target = this.createFormat(1024, 1024, 'rgba32float')
      this.replayParameterTextures.add(target)
    }
    this.invalidateTextureCertificates(target)
    this.device.queue.writeTexture(
      { texture: target.resource as GPUTexture },
      values,
      { bytesPerRow: width * 16 },
      [width, height],
    )
    return target
  }
  clear(t: Texture) {
    this.drawWork?.clear()
    this.invalidateTextureCertificates(t)
    this.closeOver()
    this.noteUnsubmittedTexture(t.resource as GPUTexture)
    const pass = this.encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.bindingCache.view((t.resource as GPUTexture)),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: [0, 0, 0, 0],
        },
      ],
    })
    pass.end()
    if (this.managed && !t.scalarCoverage && !t.binaryCoverage) this.solidBinBases?.set(t, true)
  }
  private uniform(u: Float32Array) {
    if(!Number.isSafeInteger(this.uniformCommands+1))throw Error('GPU command sequence exhausted')
    this.uniformCommands++
    if (this.offset + 1024 > Math.min(this.uniformData.byteLength, this.rasterPacing ? RASTER_SLICE_COMMANDS * 1024 : Infinity)) this.submitCommands()
    const offset = this.offset
    this.offset += 1024
    this.uniformData.set(u, offset / 4)
    return { buffer: this.uniforms, offset, size: 1024 }
  }
  private uniformWords(words: Uint32Array) {
    if(!Number.isSafeInteger(this.uniformCommands+1))throw Error('GPU command sequence exhausted')
    this.uniformCommands++
    if(this.offset+1024>Math.min(this.uniformData.byteLength,this.rasterPacing?RASTER_SLICE_COMMANDS*1024:Infinity))this.submitCommands()
    const offset=this.offset;this.offset+=1024
    this.uniformDataU32.set(words, offset >>> 2)
    return {buffer:this.uniforms,offset,size:1024}
  }
  private submitCommands() {
    this.closeOver()
    this.uploadUniforms()
    this.submitEncoder()
    this.submittedDrawCalls = this.drawCalls
    this.submittedVariableFilterPasses = this.variableFilterPasses
    this.commandSubmissions++
    this.encoder = this.device.createCommandEncoder()
    // Queue writes and submissions execute in order. Reuse this bounded arena
    // only after submitting the commands that refer to its old contents.
    // Keep MSAA scratch alive: the caller may be about to bind one of those
    // textures in the next command (for example its downsample pass).
    this.offset = 0
    this.uploadedOffset = 0
  }
  async readSurface(source: Texture): Promise<Float32Array> {
    await this.checkpoint('readback')
    const width=source.width,height=source.height
    const format=(source.resource as GPUTexture|undefined)?.format
    const bpp=source.scalarCoverage?4:format?formatBytesPerPixel(format):source.bytes===width*height*16?16:source.bytes===width*height*8?8:4
    const stride=Math.ceil(width*bpp/256)*256
    const lease=this.readbackStaging.acquire(this.device,stride*height),buffer=lease.buffer
    let unmapped=false
    try {
      const encoder=this.device.createCommandEncoder()
      encoder.copyTextureToBuffer({texture:source.resource as GPUTexture},{buffer,bytesPerRow:stride},[width,height])
      this.submitQueue(encoder.finish());this.commandSubmissions++
      await buffer.mapAsync(GPUMapMode.READ)
      const raw=new Uint8Array(buffer.getMappedRange()),packed=packReadbackRows(raw,stride,width*bpp,height)
      buffer.unmap();unmapped=true
      if(source.scalarCoverage){const values=new Float32Array(packed.buffer);return Float32Array.from({length:values.length*4},(_,i)=>values[Math.floor(i/4)])}
      if(bpp===16)return new Float32Array(packed.buffer)
      if(bpp===8)return decodeFloat16ToFloat32(new Uint16Array(packed.buffer))
      return unorm8ToFloat32(packed)
    } finally { this.readbackStaging.release(lease,unmapped) }
  }
  /** Bit-preserving copy for completed, privately owned filter intermediates.
   * It introduces no sampler, float arithmetic, readback or completion claim. */
  copyRegion(target: Texture, source: Texture, sourceRegion: Rect, targetOrigin: [number, number]) {
    const from = source.resource as GPUTexture, to = target.resource as GPUTexture
    if (!this.managed || !this.textures.has(source) || !this.textures.has(target) ||
        from === to || from.format !== 'rgba32float' || to.format !== 'rgba32float' ||
        ![sourceRegion.x, sourceRegion.y, sourceRegion.w, sourceRegion.h, ...targetOrigin].every(Number.isSafeInteger) ||
        sourceRegion.x < 0 || sourceRegion.y < 0 || sourceRegion.w <= 0 || sourceRegion.h <= 0 ||
        sourceRegion.x + sourceRegion.w > source.width || sourceRegion.y + sourceRegion.h > source.height ||
        targetOrigin.length !== 2 || targetOrigin[0] < 0 || targetOrigin[1] < 0 ||
        targetOrigin[0] + sourceRegion.w > target.width || targetOrigin[1] + sourceRegion.h > target.height)
      throw Error('Invalid exact filter texture copy')
    this.closeOver()
    this.invalidateTextureCertificates(target)
    delete target.uniformColor
    delete target.transparentZero
    this.noteUnsubmittedTexture(source.resource as GPUTexture)
    this.noteUnsubmittedTexture(target.resource as GPUTexture)
    this.encoder.copyTextureToTexture(
      { texture: from, origin: [sourceRegion.x, sourceRegion.y] },
      { texture: to, origin: targetOrigin },
      [sourceRegion.w, sourceRegion.h],
    )
  }
  copyColorRegion(target: Texture, source: Texture, sourceRegion: Rect, targetOrigin: [number, number]) {
    const from=source.resource as GPUTexture,to=target.resource as GPUTexture
    if(!this.textures.has(source)||!this.textures.has(target)||from===to||
        !['rgba8unorm','rgba16float','rgba32float'].includes(from.format)||to.format!==from.format||
        source.binaryCoverage||source.scalarCoverage||target.binaryCoverage||target.scalarCoverage||
        source.width!==from.width||source.height!==from.height||target.width!==to.width||target.height!==to.height||
        ![sourceRegion.x,sourceRegion.y,sourceRegion.w,sourceRegion.h,...targetOrigin].every(Number.isSafeInteger)||
        sourceRegion.x<0||sourceRegion.y<0||sourceRegion.w<1||sourceRegion.h<1||
        sourceRegion.x+sourceRegion.w>source.width||sourceRegion.y+sourceRegion.h>source.height||
        targetOrigin.length!==2||targetOrigin[0]<0||targetOrigin[1]<0||
        targetOrigin[0]+sourceRegion.w>target.width||targetOrigin[1]+sourceRegion.h>target.height)
      throw Error('Invalid native painter color copy')
    this.closeOver();this.invalidateTextureCertificates(target)
    delete target.uniformColor;delete target.transparentZero
    this.noteUnsubmittedTexture(from)
    this.noteUnsubmittedTexture(to)
    this.encoder.copyTextureToTexture({texture:from,origin:[sourceRegion.x,sourceRegion.y]},
      {texture:to,origin:targetOrigin},[sourceRegion.w,sourceRegion.h])
  }
  captureAdmissionCompletion() {
    if (!this.rasterPacing || !this.frameScopeOpen || this.lost || this.disposed) return
    if (this.admissionCompletion && !this.admissionPrefixComplete(this.admissionCompletion)) return
    const prefix = this.admissionCompletion = {
      device: this.device, epoch: this.resourceEpoch, encoder: this.encoder,
    }
    // Do not issue a submission or fence. Only the captured encoder can
    // assign the sequence; an unrelated submit cannot cover unsubmitted reads.
    return () => this.admissionPrefixComplete(prefix)
  }
  private admissionPrefixComplete(prefix: NonNullable<WebGpuDriver['admissionCompletion']>) {
    return !this.lost && !this.disposed && prefix.device === this.device &&
      prefix.epoch === this.resourceEpoch && prefix.sequence !== undefined &&
      prefix.sequence <= this.completedSubmissionSequence
  }
  private async finishAdmissionCompletion(prefix: NonNullable<WebGpuDriver['admissionCompletion']>) {
    if (!this.admissionPrefixComplete(prefix)) {
      if (prefix.sequence === undefined || prefix.device !== this.device || prefix.epoch !== this.resourceEpoch)
        throw Error('GPU admission prefix was not submitted by the frame')
      const pacing = this.rasterPacer
      const covering = pacing?.device === prefix.device ? pacing.pacer.coveringCompletion(prefix.sequence) : undefined
      await (covering ?? this.waitForQueue('admission'))
      if (!this.admissionPrefixComplete(prefix)) throw Error('GPU admission prefix did not complete')
    }
    this.admissionCompletion = undefined
  }
  async checkpoint(reason: QueueWaitReason = 'checkpoint', admission?: GpuAdmissionDiagnostic, completedPoolEpoch?: number) {
    const retiredTables = this.retiredImageTableSnapshot()
    this.submitCommands()
    const byteTentSnapshot = this.byteTentSnapshot()
    // Do not advance completion here: the newly submitted commands may still
    // be running. This certificate covers only old, no-longer-used pool entries.
    if (reason === 'admission' && !this.lost && Number.isSafeInteger(completedPoolEpoch) && completedPoolEpoch! > 0 &&
        completedPoolEpoch! < this.resourceEpoch && completedPoolEpoch! <= this.completedResourceEpoch) return
    const epoch = this.resourceEpoch
    const coveredCompletion = this.waitForQueue(reason, admission)
    await coveredCompletion
    if (this.lost) throw new Error('GPU 设备已丢失')
    await this.retireByteTentSnapshot(byteTentSnapshot, coveredCompletion)
    // The current frame may encode more reads after this checkpoint. Only
    // earlier frames are eligible for immutable-resource eviction.
    this.completedResourceEpoch = Math.max(this.completedResourceEpoch, epoch - 1)
    this.collectRetiredImageTables(retiredTables)
  }
  /** A completed frame's encoder is already consumed by finish(). Asset
   * scope preparation runs before begin(), so it must never finish it again. */
  async waitForSubmittedWork() {
    const ready = () => !this.disposed && !this.lost && this.initialized && this.submittedBoundaryReady &&
      !this.frameScopeOpen && !this.activeOver
    if (!ready()) throw Error('Submitted GPU boundary requires an ended frame')
    const generation = this.submittedBoundaryGeneration, device = this.device
    const valid = () => ready() && this.submittedBoundaryGeneration === generation && this.device === device
    const retiredTables = this.retiredImageTableSnapshot(), byteTent = this.byteTentSnapshot()
    try {
      const completion = this.waitForQueue('admission')
      await completion
      if (!valid()) throw Error('Submitted GPU boundary owner changed')
      if (this.errors.length) throw Error(this.errors.join('\n'))
      await this.retireByteTentSnapshot(byteTent, completion)
      if (!valid()) throw Error('Submitted GPU boundary owner changed')
      this.collectRetiredImageTables(retiredTables)
    } catch (error) {
      if (this.submittedBoundaryGeneration === generation && this.device === device) this.submittedBoundaryReady = false
      throw error
    }
  }
  submitPending() {
    // Reuse exactly the uniform-arena overflow submission contract. No
    // transient/scratch lifetime ends here and no readback is introduced.
    if (this.offset > 0 || [...(this.byteTentLeases?.values() || [])].some(entry => entry.encoder === this.encoder && !entry.submitted)) this.submitCommands()
  }
  async yieldRasterQueue(sliceFull = true, checkCurrent?: () => void) {
    const device = this.device
    if (this.disposed || this.lost) throw Error('GPU 设备已丢失')
    // A CPU time slice can yield to camera messages while the GPU already
    // has raster work. Fill the bounded encoder before adding another short
    // submission. An idle queue and a full slice still submit immediately.
    if (sliceFull || !this.rasterPacing || (this.submissionSequence || 0) <= (this.completedSubmissionSequence || 0))
      this.submitPending()
    if ((this.submissionSequence || 0) <= (this.completedSubmissionSequence || 0)) return
    if (import.meta.env.VITE_DESIGN_RASTER_QUEUE_PACING === '0') await this.waitForQueue('raster-yield')
    else {
      if (this.rasterPacer?.device !== device) this.rasterPacer = { device, pacer: new RasterQueuePacer() }
      const { pacer } = this.rasterPacer
      const epoch = this.resourceEpoch, encoder = this.encoder, sequence = this.submissionSequence
      const observe = () => this.waitForQueue('raster-yield', undefined, true).catch(error => {
        // A low-water observer can reject after yield returned. Preserve it
        // for finish's existing error boundary as well as the next slice.
        if (!this.disposed && this.device === device) this.errors.push(String(error))
        throw error
      })
      await pacer.yield(sequence, this.completedSubmissionSequence, observe, this.queueWaitStats.timingEnabled
        ? wait=>this.queueWaitStats.wait('raster-yield',wait,()=>this.lost) : undefined)
      if (this.disposed || this.lost || this.device !== device) throw Error('GPU 设备已丢失')
      // The oldest wait may have drained the queue while we held a partial
      // encoder. Refill one slot so it can run while the next slice encodes.
      if (!sliceFull && this.rasterPacing && checkCurrent && this.resourceEpoch === epoch && this.encoder === encoder &&
          this.submissionSequence === sequence && sequence <= this.completedSubmissionSequence) {
        checkCurrent()
        this.submitPending()
        if (this.submissionSequence > sequence)
          await pacer.yield(this.submissionSequence, this.completedSubmissionSequence, observe)
      }
    }
    if (this.disposed || this.lost || this.device !== device) throw Error('GPU 设备已丢失')
  }
  private flush() {
    this.submitCommands()
    for (const t of this.transientTargets) this.destroy(t)
    this.transientTargets = []
    for (const t of this.transient) t.destroy()
    this.transient = []
    this.msaa.clear()
    this.transientBytes = 0
  }
  private uploadUniforms() {
    const resident = import.meta.env.VITE_DESIGN_RESIDENT_UNIFORMS !== '0'
    if (this.solidBuffer && this.solidOffset > this.solidUploaded) {
      const words = this.solidData.subarray(0, this.solidOffset)
      const update = resident ? this.solidMirror.update(words, this.solidUploaded) : {
        offset: this.solidUploaded * 4,
        data: new Uint32Array(words.buffer, words.byteOffset, words.length).subarray(this.solidUploaded),
      }
      if (update) {
        try { this.device.queue.writeBuffer(this.solidBuffer, update.offset, update.data) }
        catch (error) { this.solidMirror.reset(); throw error }
        this.solidUploadBytes += update.data.byteLength
      }
      this.solidUploaded = this.solidOffset
    }
    if (this.offset === this.uploadedOffset) return
    const words = this.uniformData.subarray(0, this.offset / 4)
    const update = resident ? this.uniformMirror.update(words, this.uploadedOffset / 4) : {
      offset: this.uploadedOffset,
      data: new Uint32Array(words.buffer, words.byteOffset, words.length).subarray(this.uploadedOffset / 4),
    }
    if (!update) { this.uploadedOffset = this.offset; return }
    try { this.device.queue.writeBuffer(this.uniforms, update.offset, update.data) }
    catch (error) { this.uniformMirror.reset(); throw error }
    this.uniformUploadBytes += update.data.byteLength
    this.uploadedOffset = this.offset
  }
  private maskBuffer(width: number, height: number, density = 2) {
    const key = `${density}:${width}:${height}`,
      existing = this.msaa.get(key)
    if (existing) return existing
    // 2x spatial resolution plus hardware 4x MSAA gives 16 coverage samples.
    // Byte accounting follows the actual layer format: the high/low resolve
    // textures and the 4x MSAA color target cost layerBpp per sample, the
    // depth24plus-stencil8 scratch 4 bytes per sample. rgba8unorm reduces to
    // the historical w·h·4·(d²·9+1); rgba32float is ~2.7× that, which the old
    // single-formula budget let through the 64 MiB gate.
    // Tiles keep all resolve/color/stencil scratch within the 64 MiB budget.
    const layerBpp = formatBytesPerPixel(this.layerFormat)
    const required =
      width * height *
      (layerBpp * (density * density + 1) + density * density * 4 * (layerBpp + 4))
    if (this.transientBytes + required > 64 * 1024 * 1024) this.flush()
    const high = this.create(width * density, height * density),
      low = this.create(width, height)
    const color = this.device.createTexture({
        size: [width * density, height * density],
        format: this.layerFormat,
        sampleCount: 4,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      }),
      depth = this.device.createTexture({
        size: [width * density, height * density],
        format: 'depth24plus-stencil8',
        sampleCount: 4,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      })
    this.transient.push(color, depth)
    this.transientTargets.push(high, low)
    this.transientBytes += required
    const buffer = { color, depth, high, low }
    this.msaa.set(key, buffer)
    return buffer
  }
  maskAll(path: PathMesh, targets: readonly Texture[], region = path.rect): boolean {
    if (!this.packedCoverageEnabled || !this.sampleOnlyRequested || !this.sampleOnlyCoverageEnabled ||
        !this.packedCoveragePipeline || !this.curves || this.disposed || this.lost || !path.area || !path.count ||
        targets.length !== 4 || new Set(targets).size !== 4 || new Set(targets.map(target => target.resource)).size !== 4) return false
    const first = this.programOffsets?.get(path.area.first)
    if (this.programOffsets && first === undefined) return false
    for (const target of targets) {
      const resource = target.resource as GPUTexture, creation = this.byteTentTextures.get(target)
      if (!this.textures.has(target) || !target.binaryCoverage || target.scalarCoverage || target.width !== region.w || target.height !== region.h ||
          target.bytes !== region.w * region.h * 4 || resource.format !== 'rgba8unorm' || resource.width !== region.w || resource.height !== region.h ||
          !creation || creation.resource !== resource || creation.width !== target.width || creation.height !== target.height || creation.format !== 'rgba8unorm') return false
    }
    for (let phase = 0; phase < 4; phase++)
      if (!this.sampleOnlyPrograms.accepts(path, phase, region, first, this.curves, this.resourceEpoch)) return false
    for (const target of targets) this.invalidateTextureCertificates(target)
    this.closeOver()
    const u = parameters(region)
    u[16] = 31
    u[36] = first ?? path.area.first
    u.set([region.x - path.rect.x, region.y - path.rect.y, path.rect.w, path.rect.h], 40)
    const bind = this.bind(u, [])
    const pass = this.encoder.beginRenderPass({ colorAttachments: targets.map(target => ({
      view: this.bindingCache.view(target.resource as GPUTexture), loadOp: 'clear' as const, storeOp: 'store' as const, clearValue: [0, 0, 0, 0],
    })) })
    pass.setPipeline(this.packedCoveragePipeline)
    pass.setBindGroup(0, bind.group, bind.offsets)
    pass.draw(3)
    pass.end()
    this.noteDraw(31, 1, region.w * region.h)
    this.triangles++
    this.packedCoveragePasses++; this.packedCoverageFramePasses++
    return true
  }
  maskRegion(path: PathMesh, target: Texture, sampleIndex: number, region: Rect) {
    if (!path.area) throw Error('Regional coverage requires an interval program')
    this.mask(path, target, sampleIndex, region)
  }
  private async prepareDensePaint(){
    if(this.densePaintReady||this.densePaintFailed||!this.managed||this.displayMath||this.hdr)return
      const device=this.device
      this.pipelines.register('dense-paint',async()=>{
        const module=device.createShaderModule({code:densePaintWgsl,label:'dense-paint'})
        const pipeline=await device.createRenderPipelineAsync({layout:device.createPipelineLayout({bindGroupLayouts:[this.layout]}),
          vertex:{module,entryPoint:'quad'},fragment:{module,entryPoint:'densePaint',targets:[{format:this.layerFormat}]},primitive:{topology:'triangle-list'}})
        this.assertPipelinePublicationOwner(device);this.modePipelines.set(DENSE_PAINT_MODE,pipeline);this.denseShader=module
      })
      try{await this.pipelines.prepare(['dense-paint'])}catch{this.assertPipelinePublicationOwner(device);this.densePaintFailed=true}
  }
  private denseShader?: GPUShaderModule
  private densePairPipeline?: GPURenderPipeline
  private densePairFailed = false
  get densePairsReady() { return !!this.densePairPipeline }

  private async prepareDensePairs() {
    if (import.meta.env.VITE_DESIGN_DENSE_PHASE_PAIRS === '0' || this.densePairPipeline || this.densePairFailed ||
        !this.denseShader || this.timingQueries || this.layerFormat !== 'rgba32float' ||
        this.device.limits.maxColorAttachments < 2 || this.device.limits.maxColorAttachmentBytesPerSample < 32) return
    const device = this.device, module = this.denseShader
    this.pipelines.register('dense-phase-pair',async () => {
      const pipeline = await device.createRenderPipelineAsync({
        layout:device.createPipelineLayout({bindGroupLayouts:[this.layout]}),
        vertex:{module,entryPoint:'quad'},
        fragment:{module,entryPoint:'denseSourcePair',targets:[{format:'rgba32float'},{format:'rgba32float'}]},
        primitive:{topology:'triangle-list'},
      })
      this.assertPipelinePublicationOwner(device)
      this.densePairPipeline = pipeline
    })
    try { await this.pipelines.prepare(['dense-phase-pair']) }
    catch { this.assertPipelinePublicationOwner(device); this.densePairFailed = true }
  }

  /** Same atlas instructions and two original sample phases. Only the walk
   * through the program is shared; each attachment keeps its own RGBA32F. */
  drawDensePair(targets: readonly [Texture,Texture], inputs: readonly [Texture,Texture], atlas: Texture, u: Float32Array) {
    if (!this.densePairPipeline || !this.curves || this.lost || this.disposed || !this.textures.has(atlas) ||
        targets[0].resource === targets[1].resource || u.length !== 256 ||
        u[16] !== DENSE_PAINT_MODE || !Number.isInteger(u[17]) || u[17] < 1 || u[17] > 32 ||
        (u[18] !== 0 && u[18] !== 2) || u[19] !== 0) return false
    for (let i=0;i<u[17];i++) {
      const pc=u[20+i]
      if (!Number.isSafeInteger(pc) || pc<0 || pc>=atlas.width*atlas.height) return false
    }
    for (const target of targets) {
      const texture=target.resource as GPUTexture, creation=this.byteTentTextures.get(target)
      if (!this.textures.has(target) || !creation || creation.resource!==texture || creation.format!=='rgba32float' ||
          target.binaryCoverage || target.scalarCoverage || target.width!==u[2] || target.height!==u[3] ||
          texture.width!==u[2] || texture.height!==u[3] || texture.format!=='rgba32float' ||
          texture===atlas.resource || inputs.some(input=>input.resource===texture)) return false
    }
    if (inputs.some(t=>!this.textures.has(t)||(t.resource as GPUTexture).format!=='rgba32float')) return false
    this.closeOver()
    for (const target of targets) this.invalidateTextureCertificates(target)
    const bind=this.bind(u,[inputs[0],atlas,inputs[1]])
    const pass=this.encoder.beginRenderPass({colorAttachments:targets.map(t=>({
      view:this.bindingCache.view(t.resource as GPUTexture),loadOp:'clear' as const,storeOp:'store' as const,clearValue:[0,0,0,0],
    }))})
    pass.setPipeline(this.densePairPipeline)
    pass.setBindGroup(0,bind.group,bind.offsets)
    pass.draw(3)
    pass.end()
    this.noteDraw(DENSE_PAINT_MODE,1,2*u[2]*u[3])
    this.triangles++
    return true
  }
  private densePaintFailed=false
  get densePaintReady(){return this.modePipelines.has(DENSE_PAINT_MODE)}
  densePathOffset(first:number){return this.programOffsets?this.programOffsets.get(first):first}
  get sourceLayersReady(){return this.modePipelines.has(SOURCE_LAYER_MODE)}
  private sourceLayersFailed=false
  private sourceLayerShader?: GPUShaderModule
  private sourceLayerPairPipeline?: GPURenderPipeline
  private sourceLayerPairFailed=false
  get sourceLayerPairsReady(){return !!this.sourceLayerPairPipeline}
  async prepareSourceLayers(){
    if(this.sourceLayersReady||this.sourceLayersFailed||!this.managed||this.displayMath||this.hdr)return
    const device=this.device
    for(const [key,mode,code,entryPoint] of [
      ['source-layer',SOURCE_LAYER_MODE,sourceLayerWgsl,'fragment'],
      ['source-image-layer',SOURCE_IMAGE_LAYER_MODE,sourceImageLayerWgsl,'imageLayer']
    ] as const){
      this.pipelines.register(key,async()=>{
        const module=device.createShaderModule({code,label:key})
        const pipeline=await device.createRenderPipelineAsync({layout:device.createPipelineLayout({bindGroupLayouts:[this.layout]}),
          vertex:{module,entryPoint:'quad'},fragment:{module,entryPoint,targets:[{format:this.layerFormat}]},primitive:{topology:'triangle-list'}})
        this.assertPipelinePublicationOwner(device);this.modePipelines.set(mode,pipeline)
        if(mode===SOURCE_LAYER_MODE)this.sourceLayerShader=module
      })
    }
    try{await this.pipelines.prepare(['source-layer','source-image-layer'])}catch(error){
      this.assertPipelinePublicationOwner(device);this.sourceLayersFailed=true
    }
    if(this.sourceLayersReady)await this.prepareSourceLayerPairs()
  }
  private async prepareSourceLayerPairs(){
    if(import.meta.env.VITE_DESIGN_SOURCE_LAYER_PHASE_PAIRS==='0'||this.sourceLayerPairPipeline||this.sourceLayerPairFailed||
      !this.sourceLayerShader||this.timingQueries||this.layerFormat!=='rgba32float'||
      this.device.limits.maxColorAttachments<2||this.device.limits.maxColorAttachmentBytesPerSample<32)return
    const device=this.device,module=this.sourceLayerShader
    this.pipelines.register('source-layer-pair',async()=>{
      const pipeline=await device.createRenderPipelineAsync({
        layout:device.createPipelineLayout({bindGroupLayouts:[this.layout]}),
        vertex:{module,entryPoint:'quad'},
        fragment:{module,entryPoint:'sourceLayerPair',targets:[{format:'rgba32float'},{format:'rgba32float'}]},
        primitive:{topology:'triangle-list'},
      })
      this.assertPipelinePublicationOwner(device)
      this.sourceLayerPairPipeline=pipeline
    })
    try{await this.pipelines.prepare(['source-layer-pair'])}
    catch{this.assertPipelinePublicationOwner(device);this.sourceLayerPairFailed=true}
  }
  /** Evaluate two consecutive sample phases of a phase-independent source-layer
   * batch in one MRT pass. Each attachment keeps its own exact RGBA32F output. */
  drawSourceLayerPair(targets: readonly [Texture,Texture], inputs: readonly [Texture,Texture], u: Float32Array) {
    if (!this.sourceLayerPairPipeline || !this.curves || !this.blank || this.lost || this.disposed ||
        targets[0].resource === targets[1].resource || u.length !== 256 ||
        u[16] !== SOURCE_LAYER_MODE || !Number.isInteger(u[17]) || u[17] < 1 || u[18] !== 0 ||
        (u[20] !== 0 && u[20] !== 2)) return false
    // Validate layer layout and ensure no soft-shadow texture reads (h.w > 0)
    // or non-solid gradient brushes enter the phase-paired pass.
    let base = 5
    for (let layer = 0; layer < u[17]; layer++) {
      const hdr = base * 4
      if (hdr + 4 > 224) return false
      const brushesEnd = u[hdr + 2], end = u[hdr + 3]
      if (!Number.isInteger(brushesEnd) || !Number.isInteger(end) || brushesEnd < 9 || end < brushesEnd ||
          (brushesEnd - 9) % 3 !== 0 || (end - brushesEnd) % 3 !== 0 || base + end - 5 > 56) return false
      for (let at = 9; at < brushesEnd; ) {
        const bh = (base + at - 5) * 4
        if (bh + 8 > 224 || u[bh + 6] !== 0) return false
        at += 3
      }
      for (let at = brushesEnd; at < end; at += 3) {
        const sh = (base + at - 5) * 4
        if (sh + 4 > 224 || u[sh + 3] > 0) return false
      }
      base += end - 5
    }
    for (const target of targets) {
      const texture = target.resource as GPUTexture, creation = this.byteTentTextures.get(target)
      if (!this.textures.has(target) || !creation || creation.resource !== texture || creation.format !== 'rgba32float' ||
          target.binaryCoverage || target.scalarCoverage || target.width !== u[2] || target.height !== u[3] ||
          texture.width !== u[2] || texture.height !== u[3] || texture.format !== 'rgba32float' ||
          inputs.some(input => input.resource === texture)) return false
    }
    if (inputs.some(t => !this.textures.has(t) || (t.resource as GPUTexture).format !== 'rgba32float')) return false
    this.closeOver()
    for (const target of targets) this.invalidateTextureCertificates(target)
    const bind = this.bind(u, [inputs[0], this.blank, inputs[1]])
    const pass = this.encoder.beginRenderPass({colorAttachments: targets.map(t => ({
      view: this.bindingCache.view(t.resource as GPUTexture), loadOp: 'clear' as const, storeOp: 'store' as const, clearValue: [0, 0, 0, 0],
    }))})
    pass.setPipeline(this.sourceLayerPairPipeline)
    pass.setBindGroup(0, bind.group, bind.offsets)
    pass.draw(3)
    pass.end()
    this.noteDraw(SOURCE_LAYER_MODE, 1, 2 * u[2] * u[3])
    this.triangles++
    return true
  }
  get sourceImageLayersReady(){return this.modePipelines.has(SOURCE_IMAGE_LAYER_MODE)}
  sourceProgramOffset(path:PathMesh){return path.area&&(this.programOffsets?this.programOffsets.get(path.area.first):path.area.first)}
  mask(path: PathMesh, target: Texture, sampleIndex?: number, region = path.rect) {
    this.invalidateTextureCertificates(target)
    if (path.area) {
      if (!this.areaPipeline) throw new Error('Coverage program unavailable')
      const u = parameters(region)
      u[16] = 31
      const first=this.programOffsets?.get(path.area.first)
      if(this.programOffsets&&first===undefined)throw new Error('Resident coverage program is missing')
      u[36] = first??path.area.first
      u[38] = sampleIndex === undefined ? 0 : sampleIndex + 1
      u.set([region.x - path.rect.x, region.y - path.rect.y, path.rect.w, path.rect.h], 40)
      const previous = this.sampleOnlyDispatch
      this.sampleOnlyDispatch = this.sampleOnlyRequested && this.sampleOnlyCoverageEnabled && this.curves &&
        target.width === region.w && target.height === region.h &&
        this.sampleOnlyPrograms.accepts(path, sampleIndex, region, first, this.curves, this.resourceEpoch)
        ? { target, uniform: u, buffer: this.curves, epoch: this.resourceEpoch } : undefined
      try { this.pass(target, u, []) }
      finally { this.sampleOnlyDispatch = previous }
      this.triangles++
      return
    }
    if (path.analytic) {
      const u = parameters(path.rect)
      u[16] = 20
      u.set(
        [
          path.analytic.first,
          path.analytic.count,
          path.rule === 'evenodd' ? 1 : 0,
          sampleIndex === undefined ? 0 : sampleIndex + 1,
        ],
        36,
      )
      if (path.analytic.bands !== undefined)
        u.set([path.analytic.bands, Math.ceil(path.rect.h / 16), 0, 0], 40)
      this.pass(target, u, [])
      this.triangles++
      return
    }

    if (path.analyticRect) {
      const u = parameters(path.rect),
        b = path.analyticRect
      u[16] = 17
      u.set([b[0] - path.rect.x, b[1] - path.rect.y, b[2] - path.rect.x, b[3] - path.rect.y], 36)
      this.pass(target, u, [])
      this.triangles++
      return
    }
    this.closeOver()
    const density = path.sampleCount === 4 ? 1 : 2
    for (let y = 0; y < target.height; y += 512)
      for (let x = 0; x < target.width; x += 512) {
        const w = Math.min(512, target.width - x),
          h = Math.min(512, target.height - y),
          { color, depth, high, low } = this.maskBuffer(w, h, density),
          u = parameters({ x: 0, y: 0, w, h })
        u.set([x, y], 4)
        const uniform = this.uniform(u)
        const create = () => this.device.createBindGroup({
          layout: this.maskLayout,
          entries: [{ binding: 0, resource: uniform }],
        })
        // Only descriptors are reused: every tile still writes its exact
        // uniforms. Fixed offsets remain part of the key even when the main
        // compositor uses dynamic bindings; maskLayout has no dynamic offset.
        let bind: GPUBindGroup
        if (import.meta.env.VITE_DESIGN_BINDING_CACHE === '0') {
          this.bindingCache.groupCreates++
          bind = create()
        } else {
          bind = this.bindingCache.group([this.maskLayout, uniform.buffer], uniform.offset, create)
        }
        const pass = this.encoder.beginRenderPass({
          colorAttachments: [
            {
              view: this.bindingCache.view(color),
              resolveTarget: this.bindingCache.view((high.resource as GPUTexture)),
              loadOp: 'clear',
              storeOp: 'discard',
              clearValue: [0, 0, 0, 0],
            },
          ],
          depthStencilAttachment: {
            view: this.bindingCache.view(depth),
            depthClearValue: 1,
            depthLoadOp: 'clear',
            depthStoreOp: 'discard',
            stencilClearValue: 0,
            stencilLoadOp: 'clear',
            stencilStoreOp: 'discard',
          },
        })
        pass.setBindGroup(0, bind)
        pass.setPipeline(this.maskPipelines.get(path.rule)!)
        pass.setVertexBuffer(0, this.vertices!, this.vertexMirror.offset)
        pass.setStencilReference(path.rule === 'union' ? 1 : 0)
        pass.draw(path.count, 1, path.first)
        this.noteDraw(63)
        this.triangles += path.count / 3
        pass.setPipeline(this.coverPipelines.get(path.rule)!)
        pass.setStencilReference(0)
        pass.draw(3)
        this.noteDraw(63)
        pass.end()
        const down = parameters(
          { x: 0, y: 0, w, h },
          { x: 0, y: 0, w: w * density, h: h * density },
        )
        down[16] = density === 2 ? 19 : 0
        const single = target.width <= 512 && target.height <= 512
        this.pass(single ? target : low, down, [high])
        if (!single) {
          this.noteUnsubmittedTexture(low.resource as GPUTexture)
          this.noteUnsubmittedTexture(target.resource as GPUTexture)
          this.encoder.copyTextureToTexture(
            { texture: low.resource as GPUTexture },
            { texture: target.resource as GPUTexture, origin: [x, y] },
            [w, h],
          )
        }
      }
  }
  private bind(u: Float32Array, inputs: Texture[]) {
    const straight = this.managed && inputs[1] && this.straightSources.has(inputs[1]) ? inputs[1] : undefined
    if (this.managed) {
      for (let i = 0; i < inputs.length; i++) {
        if (i !== 1 && inputs[i] && this.straightSources.has(inputs[i]!))
          throw Error('Straight RGBA byte image must be the hosted paint source')
      }
    }
    if (straight && u[207] !== 1) throw Error('Straight RGBA byte image requires hosted byte sampling')
    let i0: Texture | undefined, i1: Texture | undefined, i2: Texture | undefined, i3: Texture | undefined
    let byteImage: Texture | undefined
    if (straight) {
      const routed = hostedStraightFloatInputs(inputs, straight, this.blank)
      i0 = routed.inputs[0]; i1 = routed.inputs[1]; i2 = routed.inputs[2]; i3 = routed.inputs[3]
      byteImage = routed.byteImage
      if (!byteImage) throw Error('Hosted byte image sampler is unavailable')
    } else {
      i0 = inputs[0]; i1 = inputs[1]; i2 = inputs[2]; i3 = inputs[3]
      byteImage = this.byteBlank
    }
    let flags = 0
    if (i0) flags |= (i0.scalarCoverage ? 1 : 0) | (i0.transparentZero ? 16 : 0) | (i0.uniformColor ? 256 : 0)
    if (i1) flags |= (i1.scalarCoverage ? 2 : 0) | (i1.transparentZero ? 32 : 0) | (i1.uniformColor ? 512 : 0)
    if (i2) flags |= (i2.scalarCoverage ? 4 : 0) | (i2.transparentZero ? 64 : 0) | (i2.uniformColor ? 1024 : 0)
    if (i3) flags |= (i3.scalarCoverage ? 8 : 0) | (i3.transparentZero ? 128 : 0) | (i3.uniformColor ? 2048 : 0)
    u[SCALAR_COVERAGE_UNIFORM] = flags
    u[240] = this.managed ? 1 : 0
    u[253] = this.softwareRaster ? 1 : 0
    u[254] = 9
    u[255] = 19 // Exact sampler limb count; keep compiler loops bounded.
    const uniform = this.uniform(u)
    const blankRes = this.blank.resource as GPUTexture
    const t0 = i0 ? (i0.resource as GPUTexture) : blankRes
    const t1 = i1 ? (i1.resource as GPUTexture) : blankRes
    const t2 = i2 ? (i2.resource as GPUTexture) : blankRes
    const t3 = i3 ? (i3.resource as GPUTexture) : blankRes
    const byteResource = byteImage ? (byteImage.resource as GPUTexture) : undefined
    this.noteUnsubmittedTexture(t0)
    this.noteUnsubmittedTexture(t1)
    this.noteUnsubmittedTexture(t2)
    this.noteUnsubmittedTexture(t3)
    this.noteUnsubmittedTexture(byteResource)
    const offset = this.dynamicUniformBindings ? 0 : uniform.offset
    const create = () => {
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { ...uniform, offset } },
        { binding: 1, resource: this.bindingCache.view(t0) },
        { binding: 2, resource: this.bindingCache.view(t1) },
        { binding: 3, resource: this.bindingCache.view(t2) },
        { binding: 5, resource: this.bindingCache.view(t3) },
        { binding: 4, resource: { buffer: this.curves! } },
      ]
      if (byteResource) entries.push({ binding: 6, resource: this.bindingCache.view(byteResource) })
      return this.device.createBindGroup({ layout: this.layout, entries })
    }
    let group: GPUBindGroup
    if (import.meta.env.VITE_DESIGN_BINDING_CACHE === '0') {
      this.bindingCache.groupCreates++
      group = create()
    } else {
      const key = byteResource ? this.bindKey8 : this.bindKey7
      key[0] = this.layout
      key[1] = uniform.buffer
      key[2] = this.curves!
      key[3] = t0
      key[4] = t1
      key[5] = t2
      key[6] = t3
      if (byteResource) key[7] = byteResource
      group = this.bindingCache.group(key, offset, create)
    }
    const resources = this.renderBundlesEnabled
      ? (byteResource ? [t0, t1, t2, t3, byteResource] : [t0, t1, t2, t3])
      : WebGpuDriver.EMPTY_RESOURCES
    return { group, offsets: this.dynamicUniformBindings ? [uniform.offset] : WebGpuDriver.EMPTY_OFFSETS, resources }
  }
  solidBatchRemaining() {
    // Four sample planes share one data object. Only unique uploads consume
    // this frame arena; submission alone must not reopen or overwrite it.
    return Math.max(0, Math.floor((this.solidData.length - this.solidOffset) / SOLID_INSTANCE_FLOATS))
  }
  solidBinPrefix(siblings: readonly string[], base: Texture) {
    if (!this.solidBinPipeline || !this.solidBinBases?.has(base)) return
    return this.solidBinScene?.runs.get(siblings)?.end
  }
  drawSolidBins(siblings: readonly string[], output: Texture, base: Texture, target: Rect, available: number) {
    const scene = this.solidBinScene, pipeline = this.solidBinPipeline, run = scene?.runs.get(siblings)
    if (!scene || !pipeline || !run || !this.curves || !this.solidBinBases?.has(base) ||
        ![output, base].every(t => this.textures.has(t) && !t.binaryCoverage && !t.scalarCoverage &&
          (t.resource as GPUTexture).format === 'rgba32float') ||
        this.lost || this.disposed || output.resource === base.resource || output.width !== target.w || output.height !== target.h ||
        target.w < 1 || target.h < 1 || target.w > SOLID_BIN_MAX_SIDE || target.h > SOLID_BIN_MAX_SIDE ||
        !Object.values(target).every(v => Number.isInteger(v) && Math.abs(v) <= 1048576)) return false
    const compact = (base.uniformColor || base.transparentZero) && base.width === 1 && base.height === 1
    if (!compact && (base.width !== target.w || base.height !== target.h)) return false
    if (!pipeline.upload(scene, this.programOffsets, available)) return false
    this.closeOver()
    this.invalidateTextureCertificates(output)
    const columns = Math.ceil(target.w / SOLID_BIN_SIDE), rows = Math.ceil(target.h / SOLID_BIN_SIDE)
    const u = parameters(target)
    u.set([run.start, run.count, columns, rows, Number(this.solidBinBases.get(base))], 36)
    const uniform = this.uniform(u)
    pipeline.encode(this.encoder, uniform, this.curves, this.bindingCache.view(base.resource as GPUTexture),
      this.bindingCache.view(output.resource as GPUTexture), columns, rows)
    this.solidBinDispatches++
    this.solidBinNodes += run.count
    this.noteDraw(SOLID_BIN_DRAW_MODE, 1, target.w * target.h)
    this.triangles++
    return true
  }
  solidBatch(target: Texture, u: Float32Array, data: Float32Array, clip?: Texture) {
    this.drawSolidInstances(target,u,data,this.solidPipeline,clip)
  }
  prepareOpaqueSolids(nodes:readonly {path:PathMesh;bounds:Rect}[],target:Rect,color:readonly number[],scissor?:Rect):OpaqueSolidBatch|undefined {
    if(!this.opaqueSolidRequested||!this.opaqueSolidPipeline||!this.curves||this.lost||this.disposed||
      nodes.length<8||nodes.length>this.solidBatchRemaining()||color.length!==4||color[3]!==1||
      !color.every(v=>Number.isFinite(Math.fround(v)))||
      ![target.x,target.y,target.w,target.h].every(v=>Number.isSafeInteger(v)&&Math.fround(v)===v))return
    if(scissor&&(!Object.values(scissor).every(Number.isSafeInteger)||scissor.x<0||scissor.y<0||scissor.w<0||scissor.h<0||
      scissor.x+scissor.w>target.w||scissor.y+scissor.h>target.h))return
    const output=scissor?{x:target.x+scissor.x,y:target.y+scissor.y,w:scissor.w,h:scissor.h}:target
    const rows:number[]=[];let pixels=0
    for(const {path,bounds}of nodes){
      const region=intersect(intersect(path.rect,bounds),output),first=path.area&&this.programOffsets?.get(path.area.first)
      if(!region.w||!region.h)continue
      if(![region.x,region.y,region.w,region.h,path.rect.x,path.rect.y,path.rect.w,path.rect.h].every(v=>Number.isSafeInteger(v)&&Math.fround(v)===v)||
        !this.sampleOnlyPrograms.accepts(path,0,target,first,this.curves,this.resourceEpoch)||first!>=16777216)return
      rows.push(path.rect.x,path.rect.y,path.rect.w,path.rect.h,first!,0,0,0,0,0,0,0,
        ...color.map(v=>Math.fround(v)||0),region.x,region.y,region.w,region.h)
      pixels+=region.w*region.h
    }
    if(!rows.length)return
    const batch=Object.freeze({count:rows.length/SOLID_INSTANCE_FLOATS,pixels})
    this.opaqueSolidBatches.set(batch,{data:new Float32Array(rows),rect:{...target},buffer:this.curves,epoch:this.resourceEpoch})
    return batch
  }
  drawOpaqueSolids(batch:OpaqueSolidBatch,target:Texture,sample:number):boolean {
    const proof=this.opaqueSolidBatches.get(batch)
    if(!proof||!this.opaqueSolidPipeline||proof.buffer!==this.curves||proof.epoch!==this.resourceEpoch||
      this.lost||this.disposed||!Number.isInteger(sample)||sample<0||sample>3||
      target.width!==proof.rect.w||target.height!==proof.rect.h||target.binaryCoverage||target.scalarCoverage||
      !this.solidRanges.has(proof.data)&&batch.count>this.solidBatchRemaining())return false
    const u=parameters(proof.rect);u[37]=sample
    this.drawSolidInstances(target,u,proof.data,this.opaqueSolidPipeline)
    this.opaqueSolidDraws++
    recordGpuDiagnostic('cache',{opaqueSolidDraws:1,opaqueSolidInstances:batch.count,opaqueSolidPixels:batch.pixels})
    return true
  }
  private drawSolidInstances(target:Texture,u:Float32Array,data:Float32Array,pipeline:GPURenderPipeline,clip?:Texture){
    this.invalidateTextureCertificates(target)
    if (clip === target) throw new Error('GPU texture feedback loop')
    this.closeOver()
    if (!this.solidBuffer) {
      this.solidBuffer = this.device.createBuffer({
        size: this.solidData.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      })
      this.solidBind = this.device.createBindGroup({
        layout: this.solidLayout,
        entries: [{ binding: 0, resource: { buffer: this.solidBuffer } }],
      })
    }
    let base = this.solidRanges.get(data)
    if (base === undefined) {
      if (this.solidOffset + data.length > this.solidData.length)
        throw new Error('GPU solid instance budget exceeded')
      base = this.solidOffset / 4
      this.solidData.set(data, this.solidOffset)
      this.solidOffset += data.length
      this.solidRanges.set(data, base)
    }
    u[36] = base
    const bind = this.bind(u, clip ? [this.blank, this.blank, clip] : [])
    const pass = this.encoder.beginRenderPass({
      colorAttachments: [
        { view: this.bindingCache.view((target.resource as GPUTexture)), loadOp: 'load', storeOp: 'store' },
      ],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bind.group, bind.offsets)
    pass.setBindGroup(1, this.solidBind!)
    const count = data.length / SOLID_INSTANCE_FLOATS
    pass.draw(6, count)
    pass.end()
    this.noteDraw(64)
    this.triangles += count * 2
  }
  // Decided once per frame in begin() under Windows cold-start program deferral.
  private frameAnalyticSolidsReady = false
  get analyticSolidsReady(){return this.managed && this.coldStartPrograms ? this.frameAnalyticSolidsReady : !!this.analyticSolidPipeline}
  analyticSolidRemaining() {
    return Math.floor((this.solidData.length - this.solidOffset) / ANALYTIC_SOLID_FLOATS)
  }
  relocateCoverageProgram(first:number){
    if(!Number.isSafeInteger(first)||first<0||first>16_777_216)return
    if(!this.programOffsets)return first
    return this.programOffsets.get(first)
  }
  drawAnalyticSolids(output:Texture, source:Texture, sourceRect:Rect, clip:Texture|undefined, clipRect:Rect|undefined, data:Float32Array, count:number, fullPass:boolean, gradient=false){
    const constant=(source.uniformColor || source.transparentZero) && source.width===1 && source.height===1
    const grid=import.meta.env.VITE_DESIGN_VIEWPORT_SOLIDS==='1' && !gradient && !clip && (constant || source.width===sourceRect.w && source.height===sourceRect.h) ? viewportGrid(data,count,sourceRect) : 0
    if(!this.analyticSolidPipeline||!this.curves||!this.encoder||this.lost||this.disposed||!Number.isInteger(count)||count<1||(!grid&&count>ANALYTIC_SOLID_LIMIT))return false
    const stride=gradient?ANALYTIC_GRADIENT_FLOATS:ANALYTIC_SOLID_FLOATS
    if(!(data instanceof Float32Array)||output===source||output.resource===source.resource)return false
    if(!grid && (gradient?!acceptAnalyticGradientBatch(data,count):data.length!==count*stride))return false
    if(output.width!==sourceRect.w||output.height!==sourceRect.h||!grid&&(source.width!==sourceRect.w||source.height!==sourceRect.h))return false
    if(output.binaryCoverage||output.scalarCoverage||source.binaryCoverage||source.scalarCoverage)return false
    if(!this.textures.has(output)||!this.textures.has(source))return false
    if(clip&&(!clipRect||clip===output||clip.resource===output.resource||!this.textures.has(clip)))return false
    if (this.solidOffset + data.length > this.solidData.length) return false
    for (let index = 0; index < count; index++) {
      const at = index * stride
      if (data[at + 7] >= 2) continue
      if (this.relocateCoverageProgram(data[at + 4]) === undefined) return false
    }
    if (!this.solidBuffer) {
      this.solidBuffer = this.device.createBuffer({ size: this.solidData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
      this.solidBind = this.device.createBindGroup({ layout: this.solidLayout, entries: [{ binding: 0, resource: { buffer: this.solidBuffer } }] })
    }
    const baseOffset = this.solidOffset
    const base = baseOffset / 4
    this.solidData.set(data, baseOffset)
    if (this.programOffsets) {
      for (let index = 0; index < count; index++) {
        const at = index * stride
        if (data[at + 7] >= 2) continue
        this.solidData[baseOffset + at + 4] = this.programOffsets.get(data[at + 4])!
      }
    }
    this.solidOffset += data.length
    this.invalidateTextureCertificates(output)
    this.closeOver()
    const u=parameters(sourceRect,sourceRect,sourceRect,clipRect||sourceRect)
    u[16]=78;u[19]=clip?1:0;u[36]=base;u[37]=count;u[38]=fullPass?1:0;u[39]=grid?2:gradient?1:0;u[40]=grid
    const bind=this.bind(u,clip?[source,source,clip]:[source])
    const pass=this.encoder.beginRenderPass({colorAttachments:[{
      view:this.bindingCache.view(output.resource as GPUTexture),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0],
    }]})
    pass.setPipeline(this.analyticSolidPipeline)
    pass.setBindGroup(0,bind.group,bind.offsets)
    pass.setBindGroup(1,this.solidBind!)
    pass.draw(3);pass.end()
    this.noteDraw(78,1,sourceRect.w*sourceRect.h);this.triangles+=1
    return true
  }
  pass(target: Texture, u: Float32Array, inputs: Texture[], region?: Rect, channels = 15, filter?: {kind: 'tent'; radius: number}, clearOutside = false) {
    if((u[16]===2 || u[16]===IMAGE_RESOLVE_STEP_MODE) && u[28]===3){
      const range=this.sourceImageSampling&&inputs[1]&&this.immutableImageRange(inputs[1])
      const straight=!!inputs[1]&&this.straightSources?.has(inputs[1])===true
      noteHostedStraightImage(u,straight,this.sourceImageSampling,!!(range&&range.unitAlpha&&range.nonnegativeRgb&&range.maximum.every(v=>v<=127)))
    }
    if(u[16]===SOURCE_IMAGE_LAYER_MODE){
      const straight=!!inputs[1]&&this.straightSources?.has(inputs[1])===true
      noteHostedSourceImageLayer(u,straight)
    }
    const bases = this.solidBinBases
    const solidBase = bases && this.managed && !this.displayMath && !target.scalarCoverage && !target.binaryCoverage &&
      !region && channels === 15 &&
      (u[16] === 12 && u[47] === 0 && u[55] === 0 && u.subarray(48, 52).every(v => v >= 0 && v <= 1 && !Object.is(v, -0)) ||
      u[16] === 0 && u[242] === 0 && u.subarray(0, 16).every(v => Number.isInteger(v) && Math.abs(v) <= 1048576) &&
        inputs.length === 1 && bases.has(inputs[0]))
    this.encodePass(target,u,inputs,region,channels,filter,clearOutside)
    if (solidBase) bases.set(target, false)
  }
  passFilterWindow(target: Texture, uniforms: Float32Array, inputs: Texture[], physicalWindow: Readonly<Rect>,
    channels: number, filter: {kind: 'tent'; radius: number}, availableBytes: number): boolean {
    if(import.meta.env.VITE_DESIGN_FILTER_SOURCE_WINDOW!=='1' || !this.managed || this.displayMath || this.displayFilters ||
        this.disposed || this.lost || !(uniforms instanceof Float32Array) || !(uniforms.buffer instanceof ArrayBuffer) || uniforms.length!==256 ||
        !Array.isArray(inputs) || !inputs.length || !filter || filter.kind!=='tent' || !Number.isFinite(filter.radius) ||
        filter.radius<=0 || filter.radius>2048 || !Number.isSafeInteger(availableBytes) || availableBytes<0 ||
        !Number.isInteger(channels) || channels<1 || channels>15 || uniforms[16]!==22 ||
        (uniforms[37]!==0 && uniforms[37]!==1) || uniforms[36]!==Math.fround(filter.radius) || uniforms[242]!==0 ||
        !uniforms.subarray(0,4).every(Number.isSafeInteger) || Math.abs(uniforms[0])>1048576 || Math.abs(uniforms[1])>1048576 ||
        uniforms[2]<1 || uniforms[3]<1 || uniforms[2]>16384 || uniforms[3]>16384 ||
        !this.textures.has(target) || inputs.some(input=>!this.textures.has(input)) ||
        target.binaryCoverage || target.scalarCoverage || inputs[0].binaryCoverage || inputs[0].scalarCoverage ||
        inputs.some(input=>input===target || input.resource===target.resource))return false
    const source=inputs[0], physical=source.resource as GPUTexture, output=target.resource as GPUTexture
    if(!physical || !output || output.format!=='rgba32float' || output.width!==uniforms[2] || output.height!==uniforms[3] ||
        target.width!==output.width || target.height!==output.height ||
        source.width!==physical.width || source.height!==physical.height || !this.filterPipelines.length)return false
    const window=snapshotFilterSourceWindow(physical,uniforms,physicalWindow)
    if(!window)return false
    // All caller-owned metadata is captured before a uniform-arena rollover
    // can submit work. Geometry grants no finite/opaque certificate.
    const captured=filterSourceWindowUniforms(uniforms,window),sources=inputs.slice(),parameters={kind:'tent' as const,radius:filter.radius}
    this.prepareWindowFilterPass(target,captured,sources,channels,parameters,availableBytes,window)
    this.encodePass(target,captured,sources,undefined,channels,parameters,false,window)
    return true
  }
  private encodeVariableFilter(target: Texture, u: Float32Array, inputs: Texture[]) {
    const program = this.variableFilter, source = inputs[0], mode = u[16]
    if (!program || !this.variableFilterMode(mode) || !target.variableFilterStorage || !source ||
        inputs.length > 2 || (mode === 64 && u[49] > 1.5) ||
        !this.textures.has(target) || inputs.some(input =>
          !this.textures.has(input) || input.resource === target.resource || input.uniformColor ||
          input.transparentZero || input.binaryCoverage || input.scalarCoverage))
      return false
    // The workgroup contains one line of the same physical capture. The
    // legacy filter still computes its original world pixel and clamps taps.
    if (!u.subarray(0, 4).every((value, index) => value === u[4 + index]) ||
        !u.subarray(0, 4).every(value => Number.isFinite(value) && Math.abs(value) <= 1048576) ||
        source.width !== u[6] || source.height !== u[7] ||
        target.width !== source.width || target.height !== source.height)
      return false
    const radius = mode === 64 ? u[44] : Math.max(u[40], u[41])
    if (!(radius > 0 && radius <= VARIABLE_FILTER_REACH)) return false
    const horizontal = (mode === 64 ? u[45] : u[44]) < .5
    u[50] = Math.ceil(radius)
    const uniform = this.uniform(u)
    const secondary = (inputs[1] || this.blank).resource as GPUTexture
    const create = () => this.device.createBindGroup({ layout: program.layout, entries: [
      { binding: 0, resource: uniform },
      { binding: 1, resource: this.bindingCache.view(source.resource as GPUTexture) },
      { binding: 2, resource: this.bindingCache.view(secondary) },
      { binding: 7, resource: this.bindingCache.view(target.resource as GPUTexture) },
    ] })
    const group = import.meta.env.VITE_DESIGN_BINDING_CACHE === '0'
      ? (this.bindingCache.groupCreates++, create())
      : this.bindingCache.group(
          [program.layout, uniform.buffer, source.resource as GPUTexture, secondary, target.resource as GPUTexture],
          uniform.offset,
          create,
        )
    const pass = this.encoder.beginComputePass()
    pass.setPipeline(program.pipeline)
    pass.setBindGroup(0, group)
    pass.dispatchWorkgroups(Math.ceil((horizontal ? target.width : target.height) / VARIABLE_FILTER_LANES),
      horizontal ? target.height : target.width)
    pass.end()
    this.variableFilterPasses++
    return true
  }
  private encodePass(target: Texture, u: Float32Array, inputs: Texture[], region?: Rect, channels = 15,
    filter?: {kind: 'tent'; radius: number}, clearOutside = false, sourceWindow?: FilterSourceWindow) {
    if(u[16]===22)u=filterSourceWindowUniforms(u,sourceWindow)
    this.invalidateTextureCertificates(target)
    this.closeOver()
    if (inputs.includes(target)) throw new Error('GPU texture feedback loop')
    // Use the same command encoder, per-pass uniform accounting and texture
    // retirement as the fragment filter. Never scan a regional or masked write.
    if (!region && !sourceWindow && channels === 15 && target.variableFilterStorage && u[16] === 22 &&
        this.byteBoxScan && this.variableFilterMode(22) && inputs.length === 2 && this.textures.has(inputs[0]) &&
        this.textures.has(target) && canScanByteBox(u, inputs[0], target)) {
      const { pipeline, layout } = this.byteBoxScan
      const uniform = this.uniform(u)
      const srcRes = inputs[0].resource as GPUTexture
      const dstRes = target.resource as GPUTexture
      const create = () => this.device.createBindGroup({ layout, entries: [
        { binding: 0, resource: uniform },
        { binding: 1, resource: this.bindingCache.view(srcRes) },
        { binding: 2, resource: this.bindingCache.view(dstRes) },
      ] })
      let group: GPUBindGroup
      if (import.meta.env.VITE_DESIGN_BINDING_CACHE === '0') {
        this.bindingCache.groupCreates++
        group = create()
      } else {
        const key = this.byteBoxKey4
        key[0] = layout
        key[1] = uniform.buffer
        key[2] = srcRes
        key[3] = dstRes
        group = this.bindingCache.group(key, uniform.offset, create)
      }
      const pass = this.encoder.beginComputePass()
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      const horizontal = u[37] === 0
      pass.dispatchWorkgroups(Math.ceil((horizontal ? target.height : target.width) / 32),
        Math.ceil((horizontal ? target.width : target.height) / 32))
      pass.end()
      this.noteDraw(22, 1, target.width * target.height)
      return
    }
    if (!region && !sourceWindow && channels === 15 && target.variableFilterStorage && u[16] !== 22 &&
        this.encodeVariableFilter(target, u, inputs))
      return
    const wideBound=filter?this.wideKernelBoundBits(inputs[1],filter.radius):0,wideRational=wideBound>0
    const certifiedTent=!wideRational&&!!filter&&this.certifiedTentPair(inputs[1],inputs[2],filter.radius)
    const rationalBoundBits=wideBound|| (certifiedTent?this.nativeTentKernels.get(inputs[2])!.boundBits:filter?this.rationalKernelBoundBits(inputs[1],filter.radius):0)
    if (this.prefixPolicy(u, channels, filter, inputs[1],inputs[2],target) && filter && !region && channels===15 &&
        !this.displayMath && inputs[0]?.opaqueAlpha && import.meta.env.VITE_DESIGN_OPAQUE_TENT !== '0') {
      const complete=completeFilterAxisSupport({x:u[4],y:u[5],w:u[6],h:u[7]},
        {x:u[0],y:u[1],w:u[2],h:u[3]},u[37],filter.radius)
      if(complete && this.prefix!.encode(()=>this.encoder,target.resource as GPUTexture,
          [0,1,2].map(i=>(inputs[i]||this.blank).resource as GPUTexture),u,filter.radius,filter.kind,
          {x:u[0],y:u[1],w:u[2],h:u[3]},7,255,true,rationalBoundBits,sourceWindow,certifiedTent,wideRational)) {
        if(wideRational)recordGpuDiagnostic('prefix',{wideTentPasses:1,radius:filter.radius,width:target.width,height:target.height})
        if(certifiedTent){this.certifiedTentPasses++;recordGpuDiagnostic('prefix',{certifiedTentPasses:1,radius:filter.radius,width:target.width,height:target.height})}
        this.noteDraw(22,this.prefix!.lastRenderPasses);this.opaqueTentPasses++;target.opaqueAlpha=true;return
      }
    }
    if (this.prefixPolicy(u, channels, filter, inputs[1],inputs[2],target) && filter && !region && this.prefix!.encode(() => this.encoder, target.resource as GPUTexture,
      [0, 1, 2].map((i) => (inputs[i] || this.blank).resource as GPUTexture), u, filter.radius, filter.kind,
      {x:u[0],y:u[1],w:u[2],h:u[3]}, channels,255,false,rationalBoundBits,sourceWindow,certifiedTent,wideRational,this.shadowKernelProof(inputs[1],filter.radius))) {
        if(wideRational)recordGpuDiagnostic('prefix',{wideTentPasses:1,radius:filter.radius,width:target.width,height:target.height})
        if(certifiedTent){this.certifiedTentPasses++;recordGpuDiagnostic('prefix',{certifiedTentPasses:1,radius:filter.radius,width:target.width,height:target.height})}
        this.noteDraw(22,this.prefix!.lastRenderPasses); return }
    const regionalBox = !region && !sourceWindow && this.exactRegionalBoxPrefix(target, u, inputs, channels)
    if (regionalBox && regionalBox.scratchBytes && regionalBox.encode(() => this.encoder, target.resource as GPUTexture,
        [inputs[0], inputs[1], this.blank].map(t => t.resource as GPUTexture), u, u[36], 'box',
        { x:u[0], y:u[1], w:u[2], h:u[3] }, channels)) {
      this.noteDraw(22, regionalBox.lastRenderPasses)
      return
    }
    if(!region&&!sourceWindow&&this.boxPrefixEligible(target,u,inputs,channels)&&this.boxPrefix!.scratchBytes&&
        this.boxPrefix!.encode(()=>this.encoder,params=>this.uniform(params),target.resource as GPUTexture,
          inputs[0].resource as GPUTexture,inputs[1].resource as GPUTexture,this.blank.resource as GPUTexture,u)){
      this.noteDraw(22,this.boxPrefix!.lastPasses,target.width*target.height);this.canvasGaussianPrefixPasses++;return
    }
    // Managed float boxes above 512 stay on the prefix. A byte target may use
    // the compositor's existing integer uniform box through the regional cap.
    if(u[16]===22&&u[39]===2&&u[36]>512&&!unmanagedByteGaussianBox(this.managed,this.hdr,this.displayMath,channels,u[36],(target.resource as GPUTexture|undefined)?.format,target.scalarCoverage,target.binaryCoverage))
      throw Error('GPU surface budget exceeded (regional Gaussian prefix unavailable)')
    // With integer origins/sizes bounded by 2^20, pixel centres and every
    // subtraction/addition forming q/base are exactly representable binary32
    // integers or half-integers (<2^23). Thus the original sampler has k=0.
    // The corner helper also retains zero canonicalization and NaN neighbour order.
    const integerCentres = u.subarray(0, 16).every((v) => Number.isInteger(v) && Math.abs(v) <= 1048576) && u[242] === 0
    if (u[16] === IMAGE_RESOLVE_STEP_MODE && (!this.managed || this.displayMath || !integerCentres ||
        u[28] !== 3 || u[32] !== 1 || !Number.isInteger(u[17]) || u[17] < 0 || u[17] > 3 ||
        !inputs[0]?.binaryCoverage || inputs[1]?.finitePixels !== true || !inputs[3] ||
        channels !== 15 || !!region || !!target.binaryCoverage || !!target.scalarCoverage))
      throw new Error('精确图片累积缺少有效的有限输入证明')
    const displayImage = u[16] === IMAGE_RESOLVE_STEP_MODE && this.usesDisplayImageSource(inputs[1])
    if (target.binaryCoverage && ![12, 20, 31].includes(u[16]))
      throw new Error('Only binary coverage may write a binary mask texture')
    const displayFilter = this.managed && displayFilterPass(this.displayFilters, this.displayFilterRadiusLimit, !!this.displayFilterPipeline, u, channels, filter)
    if (displayFilter && this.displayFilterRadiusLimit !== undefined &&
        (target.scalarCoverage || target.binaryCoverage || sourceWindow || inputs[0]?.scalarCoverage || inputs[0]?.binaryCoverage))
      throw new Error('Bounded display filter requires ordinary RGBA source and target')
    const pairSource = inputs[0]
    // The paired pass reuses a read only inside the logical clamp. It
    // requires the full physical capture rather than a partial source window.
    if (displayFilter && this.pairDisplayTaps && this.pairedDisplay && u[40] === 0 &&
        channels === 15 && !region && !sourceWindow && pairSource && inputs[1] &&
        pairSource.width === u[6] && pairSource.height === u[7] && !pairSource.scalarCoverage && !pairSource.binaryCoverage) {
      const bounded = this.displayFilterRadiusLimit !== undefined && filter !== undefined
      const uniforms = u.slice()
      uniforms[45] = Number(bounded)
      if (bounded) writeBoundedDisplayCoefficients(uniforms, filter.radius)
      const bind = this.bind(uniforms, inputs)
      const pass = this.encoder.beginRenderPass({ colorAttachments: [{
        view: this.bindingCache.view((target.resource as GPUTexture)), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0],
      }] })
      const targetFormat = (target.resource as GPUTexture).format || this.layerFormat
      this.renderBundles.executeFullscreenQuad(pass, this.device, targetFormat, [this.pairedDisplay], bind.group, bind.offsets, bind.resources, this.renderBundlesEnabled)
      pass.end()
      this.noteDraw(u[16],1,target.width*target.height)
      this.pairedFilterPasses++
      if (this.displayFilterRadiusLimit !== undefined) this.boundedDisplayFilterPasses++
      return
    }
    const bind = this.bind(u, inputs)
    // Mode 6 composites a shadow from source + blurred alpha. The standalone
    // SDF/chrome shaders have different uniforms and cannot share this mode;
    // spare uniform lanes must never select them or require optional samplers.
    const sampleDispatch = this.sampleOnlyDispatch, resource = target.resource as GPUTexture
    const sampleFormat: GPUTextureFormat | undefined = this.managed === true
      ? target.scalarCoverage ? 'r32float' : target.binaryCoverage ? 'rgba8unorm' : this.layerFormat
      : this.managed === false && !target.scalarCoverage && !target.binaryCoverage ? 'rgba8unorm' : undefined
    // Reuse createFormat's private resource/format record. Normal byte masks
    // share the RGBA8 sample shader with binary masks, never the RGBA32 one.
    const sampleCreation = this.byteTentTextures?.get(target)
    const sampleFlagsKnown = [target.scalarCoverage, target.binaryCoverage].every(value => value === undefined || value === true) &&
      !(target.scalarCoverage && target.binaryCoverage)
    const sampleOnly = this.sampleOnlyCoverageEnabled && this.sampleOnlyRequested && u[16] === 31 &&
      sampleDispatch?.target === target && sampleDispatch.uniform === u && sampleDispatch.buffer === this.curves &&
      sampleDispatch.epoch === this.resourceEpoch && this.textures.has(target) &&
      sampleFlagsKnown && sampleFormat !== undefined && !!sampleCreation && sampleCreation.resource === resource &&
      sampleCreation.format === sampleFormat && sampleCreation.width === target.width && sampleCreation.height === target.height &&
      target.bytes === target.width * target.height * formatBytesPerPixel(sampleFormat) &&
      resource.format === sampleFormat && resource.width === target.width && resource.height === target.height
    const canvasBlur = !displayFilter && !sourceWindow && !target.binaryCoverage &&
      (!target.scalarCoverage || channels === 8 && !!this.canvasBlurScalarPipeline) &&
      ((filter?.radius ?? u[36]) <= 2048 || !!filter && !!this.shadowKernelProof(inputs[1], filter.radius)) &&
      canvasBlurPassEligible(this.canvasBlurRequested && (channels===8 ? !!this.canvasBlurAlphaPipeline :
        !!this.canvasBlurRgbaPipeline || this.canvasBlurPipelines.length===4), u, channels, filter)
    const canvasSpatial = this.canvasBlurRequested && !sourceWindow && !target.scalarCoverage && !target.binaryCoverage &&
      channels === 15 && canvasBlurGeometry(u) && this.canvasSpatialPipelines.has(u[16])
    const rgbaBlur=canvasBlur&&!target.scalarCoverage&&channels===15&&!!this.canvasBlurRgbaPipeline
    const uniformBox = rgbaBlur && this.canvasUniformBoxPipeline && this.canvasUniformBoxEligible(target, u, inputs)
    const rgbaPipeline = uniformBox ? this.canvasUniformBoxPipeline : this.canvasBlurRgbaPipeline
    const exactSmallBox = this.smallExactBoxRequested && this.smallExactBoxPipeline && u[16]===22 && u[36]<=8 &&
      channels===15 && !sourceWindow && !target.scalarCoverage && !target.binaryCoverage &&
      this.canvasUniformBoxEligible(target,u,inputs,true)
    const pipelines = exactSmallBox ? [this.smallExactBoxPipeline!] : canvasSpatial ? [this.canvasSpatialPipelines.get(u[16])!] : canvasBlur ? (target.scalarCoverage ? [this.canvasBlurScalarPipeline!] : rgbaBlur ? [rgbaPipeline!] : channels===8 ? [this.canvasBlurAlphaPipeline!] : this.canvasBlurPipelines) : target.scalarCoverage ? [u[16]===49?this.alphaResolvePipeline!:u[16]===22?this.scalarFilterPipeline!:u[16]===31?(sampleOnly?this.sampleOnlyScalarPipeline!:this.scalarAreaPipeline!):this.scalarPipelines.get(u[16])!] : displayFilter ? [this.displayFilterPipeline!] : target.binaryCoverage
      ? [u[16] === 31 ? (sampleOnly?this.sampleOnlyBytePipeline!:this.binaryAreaPipeline!) : this.binaryPipelines.get(u[16])!]
      : this.managed && u[16] === 22 ? this.filterPipelines : [
      u[16] === IMAGE_RESOLVE_STEP_MODE ? (displayImage ? this.displayImagePipeline! : this.imageResolveStepPipeline!) : u[16] === 50 ? this.shadowOverPipeline! : u[16] === 48 ? this.resolveStepPipeline! : u[16] === 47 ? this.solidPaintOverPipeline! : u[16] === 31 ? (sampleOnly?(this.managed===true?this.sampleOnlyColorPipeline!:this.sampleOnlyBytePipeline!):this.areaPipeline!) : this.managed && u[16] === 3 && u[17] === 0
        ? (integerCentres ? this.normalCornerPipeline! : this.normalPipeline!) :
      this.managed && u[16] === 0 ? (integerCentres ? this.copyCornerPipeline! : this.copyPipeline!) :
      (this.managed || u[16] === 61 || u[16] === 62 || u[16] === 64) ? this.modePipelines.get(u[16])! : this.bytePaintPipeline(u[16])]
    if (!pipelines.length || pipelines.some((pipeline) => !pipeline)) throw new Error(`Exact compositor pipeline ${u[16]} not prepared`)
    // Channel pipelines read only source textures, never this attachment,
    // and write disjoint channels without blending. Keep the selected four
    // reducers/draws in the original order, clearing/storing the attachment once.
    // Scissored/partial-channel work and per-channel timestamp probes retain
    // the established clear/load and query boundaries below.
    const targetFormat = resource.format || (target.scalarCoverage ? 'r32float' : target.binaryCoverage ? 'rgba8unorm' : this.layerFormat)
    if (this.managed && u[16] === 22 && !displayFilter && !target.scalarCoverage &&
        !target.binaryCoverage && (pipelines === this.filterPipelines || pipelines === this.canvasBlurPipelines) && pipelines.length === 4 &&
        channels === 15 && !region && !this.timingQueries) {
      const pass = this.encoder.beginRenderPass({ colorAttachments: [{
        view: this.bindingCache.view(target.resource as GPUTexture),
        loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0],
      }] })
      this.renderBundles.executeFullscreenQuad(pass, this.device, targetFormat, pipelines, bind.group, bind.offsets, bind.resources, this.renderBundlesEnabled)
      for (let i = 0; i < pipelines.length; i++) this.noteDraw(u[16],1,target.width*target.height)
      pass.end()
      if (canvasBlur) this.canvasBlurPasses++
      else this.mergedExactFilterPasses++
      return
    }
    let drawn = false
    for (let channel = 0; channel < pipelines.length; channel++) {
    const channelBit=canvasBlur&&channels===8&&!target.scalarCoverage?8:1<<channel
    if (this.managed && u[16] === 22 && !displayFilter && !target.scalarCoverage && !(channels & channelBit)) continue
    const timestampWrites = this.timingQueries ? this.timestampWrites({ mode: u[16], radius: u[36], width: region?.w || target.width, height: region?.h || target.height,
      ...(exactSmallBox ? { stage: 'small-exact-box' } : {}),
      ...(u[16] === 3 ? { blend: u[17], integerCentres } : {}), ...(u[16] === 2 ? { paint: u[28] } : {}) }) : undefined
    const pass = this.encoder.beginRenderPass({
      ...(timestampWrites ? { timestampWrites } : {}),
      colorAttachments: [
        {
          view: this.bindingCache.view((target.resource as GPUTexture)),
          loadOp: region && !clearOutside || drawn ? 'load' : 'clear',
          storeOp: 'store',
          clearValue: [0, 0, 0, 0],
        },
      ],
    })
    if (region) {
      pass.setPipeline(pipelines[channel])
      pass.setBindGroup(0, bind.group, bind.offsets)
      pass.setScissorRect(region.x, region.y, region.w, region.h)
      pass.draw(3)
    } else {
      this.renderBundles.executeFullscreenQuad(pass, this.device, targetFormat, [pipelines[channel]], bind.group, bind.offsets, bind.resources, this.renderBundlesEnabled)
    }
    pass.end()
    drawn = true
    this.noteDraw(u[16],1,(region?.w||target.width)*(region?.h||target.height))
    if (sampleOnly) {
      this.sampleOnlyCoveragePasses++; this.sampleOnlyCoveragePixels += target.width * target.height
      this.sampleOnlyCoverageLifetimePasses++; this.sampleOnlyCoverageLifetimePixels += target.width * target.height
    }
    if (canvasSpatial && u[16] === 61) this.canvasMotionBlurPasses++
    if (canvasSpatial && u[16] === 62) this.canvasZoomBlurPasses++
    if (canvasBlur) this.canvasBlurPasses++
    if (displayFilter && this.displayFilterRadiusLimit !== undefined) this.boundedDisplayFilterPasses++
    if (displayImage) {
      this.displayImageSourcePasses++
      recordGpuDiagnostic('cache', { displayImageSourcePasses: 1 })
    }
    }
  }
  private timestampWrites(row: typeof this.timingRows[number]): GPUComputePassTimestampWrites | undefined {
    if (!this.timingQueries) return
    const index = this.timingRows.length * 2
    if (index >= 4096) { this.timingSkipped++; return }
    this.timingRows.push(row)
    return { querySet: this.timingQueries, beginningOfPassWriteIndex: index, endOfPassWriteIndex: index + 1 }
  }
  canvasTexturePass(target: Texture, source: Texture, u: Float32Array) {
    if (!this.canvasTexturePipeline || !this.canvasTextureRequested || !this.managed || this.hdr || this.displayMath)
      throw Error('Canvas procedural texture pipeline unavailable')
    this.closeOver()
    this.invalidateTextureCertificates(target)
    delete target.uniformColor; delete target.transparentZero
    const bind = this.bind(u, [source])
    const targetFormat = (target.resource as GPUTexture).format || this.layerFormat
    const pass = this.encoder.beginRenderPass({ colorAttachments: [{
      view: this.bindingCache.view(target.resource as GPUTexture),
      loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0],
    }] })
    this.renderBundles.executeFullscreenQuad(pass, this.device, targetFormat, [this.canvasTexturePipeline], bind.group, bind.offsets, bind.resources, this.renderBundlesEnabled)
    pass.end()
    this.noteDraw(8, 1, target.width * target.height)
  }
  canvasGaussianPass(target: Texture, source: Texture, u: Float32Array, scalarTarget: boolean) {
    const pipeline = scalarTarget ? this.canvasGaussianScalarPipeline : this.canvasGaussianRgbaPipeline
    if (!pipeline || !this.canvasGaussianRequested || !this.managed || this.hdr || this.displayMath)
      throw Error('Canvas separable gaussian pipeline unavailable')
    this.closeOver()
    this.invalidateTextureCertificates(target)
    delete target.uniformColor; delete target.transparentZero
    const bind = this.bind(u, [source])
    const targetFormat = scalarTarget ? 'r32float' : ((target.resource as GPUTexture).format || this.layerFormat)
    const pass = this.encoder.beginRenderPass({ colorAttachments: [{
      view: this.bindingCache.view(target.resource as GPUTexture),
      loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0],
    }] })
    this.renderBundles.executeFullscreenQuad(pass, this.device, targetFormat, [pipeline], bind.group, bind.offsets, bind.resources, this.renderBundlesEnabled)
    pass.end()
    this.noteDraw(22, 1, target.width * target.height)
    this.canvasBlurPasses++
  }
  over(target: Texture, u: Float32Array, inputs: Texture[], region: Rect) {
    this.invalidateTextureCertificates(target)
    if (this.managed) throw new Error('RGBA32F 合成必须使用显式着色器混合')
    if (inputs.includes(target)) throw new Error('GPU texture feedback loop')
    if (this.activeTarget !== target) this.closeOver()
    const bind = this.bind(u, inputs)
    const pass =
      this.activeOver ||
      this.encoder.beginRenderPass({
        colorAttachments: [
          {
            view: this.bindingCache.view((target.resource as GPUTexture)),
            loadOp: 'load',
            storeOp: 'store',
          },
        ],
      })
    this.activeOver = pass
    this.activeTarget = target
    pass.setPipeline(this.overPipeline)
    pass.setBindGroup(0, bind.group, bind.offsets)
    pass.setScissorRect(region.x, region.y, region.w, region.h)
    pass.draw(3)
    this.noteDraw(3,1,region.w*region.h)
  }
  private closeOver() {
    this.activeOver?.end()
    this.activeOver = undefined
    this.activeTarget = undefined
  }
  private async popFrameScope() {
    const checked = this.device.popErrorScope()
    this.frameScopeOpen = false
    return checked
  }
  async finish(
    source: Texture,
    r: Rect,
    width: number,
    height: number,
    readback: boolean,
    preview?: PreviewPresentation,
    present = true,
    outputRect?: Rect,
    samples?:readonly {texture:Texture;rect:Rect}[],
  ) {
    if(samples&&(samples.length!==4||!this.retainedSampleCapture()||readback||!present||preview))throw Error('Invalid retained sample capture')
    let captured: { id: number; texture: GPUTexture } | undefined
    let transfer:ReturnType<ResidentPresenter['reserveBitmapImport']>|undefined
    try {
    this.collectCompletedImageTables()
    this.closeOver()
    const bytePreview = !!preview && this.managed && !this.linearLight
    // Peak transient bytes this finish call itself allocates (shown copy,
    // readback target, MAP_READ staging). Pure accounting.
    let finishTransient = 0
    if (present) {
    if (this.captureDisplay && this.presenter && !readback && !this.hdr) {
      const background=this.backgroundScene&&!preview&&!this.linearCapture?pageBackgroundProof(this.backgroundScene,outputRect||{x:0,y:0,w:width,h:height},width,height):undefined
      if(this.presentationDevice){
        transfer=withRenderFailureStage(10,()=>this.presenter!.reserveBitmapImport(width,height,background,this.contentScene))
        finishTransient+=width*height*4
      }else {
        const content=this.contentScene && this.tileCamera && !preview && !this.linearCapture && !samples &&
          outputRect?.w===width && outputRect.h===height
          ? {...this.contentScene,raster:{view:this.tileCamera,rect:{...outputRect}}} : this.contentScene
        captured=withRenderFailureStage(10,()=>this.presenter!.capture(width,height,background,content,this.linearCapture,samples?4:1,true))
      }
    }
    if (this.canvas.width !== width) this.canvas.width = width
    if (this.canvas.height !== height) this.canvas.height = height
    const u = parameters(outputRect || { x: 0, y: 0, w: width, h: height }, r)
    u[16] = 14
    u[242] = this.linearLight || this.encodedP3 ? 1 : 0
    u[243] = this.hdr ? 1 : 0
    u[244] = this.managed && !this.linearLight && !this.encodedP3 && !this.hdr ? 1 : 0
    u[245] = this.encodedP3 ? 1 : 0
    previewUniforms(u, preview, true)
    if (bytePreview) u[16] = 33
    let shown = source
    if (preview) {
      shown = this.create(width, height)
      const resolve = u.slice()
      resolve[242] = 0 // Convert display color exactly once, in exactPresent.
      this.pass(shown, resolve, [source])
      this.transientTargets.push(shown)
      this.transientBytes += shown.bytes
      finishTransient += shown.bytes
      u.set([0, 0, width, height], 0)
      u.set([0, 0, width, height], 4)
      u[16] = 14
    }
    const sources=samples||[{texture:shown,rect:r}]
    for(let sample=0;sample<sources.length;sample++){
    const item=sources[sample],uniform=samples?parameters(outputRect||{x:0,y:0,w:width,h:height},item.rect):u
    if(captured&&this.linearCapture)uniform[36]=item.texture.uniformColor?1:0
    const bind = this.bind(uniform, [item.texture])
    const pass = this.encoder.beginRenderPass({
      colorAttachments: [
        {
          view: samples?captured!.texture.createView({dimension:'2d',baseArrayLayer:sample,arrayLayerCount:1}):this.bindingCache.view((captured?.texture || withRenderFailureStage(10, () => this.context.getCurrentTexture()))),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: [0, 0, 0, 0],
        },
      ],
    })
    pass.setPipeline(captured&&this.linearCapture?this.linearCapturePipeline!:this.presentPipeline)
    pass.setBindGroup(0, bind.group, bind.offsets)
    pass.draw(3)
    pass.end()
    this.noteDraw(14)
    }
    }
    let buffer: GPUBuffer | undefined, output: Texture | undefined
    let timingRead: GPUBuffer | undefined, timingResolve: GPUBuffer | undefined
    // Pooled staging leases and temporary finish resources that must be retired
    // on every early throw or rejection path.
    let readbackLease: ReadbackStagingLease | undefined, timingLease: ReadbackStagingLease | undefined
    let readbackLeaseSettled = false, timingLeaseSettled = false
    let outputDestroyed = false, timingResolveDestroyed = false
    const releasePendingStaging = () => {
      if (readbackLease && !readbackLeaseSettled) {
        this.readbackStaging.release(readbackLease, false)
        readbackLeaseSettled = true
      }
      if (timingLease && !timingLeaseSettled) {
        this.readbackStaging.release(timingLease, false)
        timingLeaseSettled = true
      }
      if (timingResolve && !timingResolveDestroyed) {
        timingResolve.destroy()
        timingResolveDestroyed = true
      }
      if (output && !outputDestroyed) {
        this.destroy(output)
        outputDestroyed = true
      }
    }
    const bpp = formatBytesPerPixel(this.layerFormat)
    const stride = Math.ceil((width * bpp) / 256) * 256
    let rgba: Uint8Array | undefined,
      linear: Float32Array | undefined,
      straightRgba: Uint8Array | undefined
    let queuedPose = false
    try {
    if (readback) {
      output = this.create(width, height)
      const copy = parameters(outputRect || { x: 0, y: 0, w: width, h: height }, r)
      previewUniforms(copy, preview)
      if (bytePreview) copy[16] = 33
      this.pass(output, copy, [source])
      readbackLease = this.readbackStaging.acquire(this.device, stride * height)
      buffer = readbackLease.buffer
      finishTransient += output.bytes + stride * height
      this.encoder.copyTextureToBuffer(
        { texture: output.resource as GPUTexture },
        { buffer, bytesPerRow: stride },
        [width, height],
      )
    }
    // Finish-path transient accounting: the presentation copy, the readback
    // target and the MAP_READ staging buffer coexist at this peak. Pure
    // bookkeeping — no allocation or command changes.
    this.finishTransientBytes = Math.max(this.finishTransientBytes, finishTransient)
    if (this.timingQueries && this.timingRows.length) {
      const size = this.timingRows.length * 16
      timingResolve = this.device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
      timingLease = this.readbackStaging.acquire(this.device, size)
      timingRead = timingLease.buffer
      this.encoder.resolveQuerySet(this.timingQueries, 0, this.timingRows.length * 2, timingResolve, 0)
      this.encoder.copyBufferToBuffer(timingResolve, 0, timingRead, 0, size)
    }
    const retainFilterScratch = this.residentFilterScratch && !!captured && !readback && !timingRead
    const retiredTables = this.retiredImageTableSnapshot(true)
    // A captured texture is consumed on this same device/queue. Returning its
    // handle need not wait merely to destroy image-table buffers. It is NOT a
    // GPU-complete or physical-presentation acknowledgement.
    const deferImageScratch = !!captured && !readback && !timingRead &&
      !this.transientTargets.length && !this.transient.length && !this.transientBytes && this.canDeferImageTables()
// A native pose consumed by the same-device presenter is ordered by
    // that queue. The atomic display waits for completion before transfer.
    // Clipped motion uses the same bounded completion rule. Keep the periodic
    // fence and all scratch, readback and transfer fences.
    queuedPose = (this.queuedNativeInteractionPresentation || this.queuedInteractionPresentation) &&
      !!captured && !transfer && !preview &&
      !samples && !this.linearCapture && !this.transientTargets.length && !this.transient.length && !this.transientBytes
    // Keep the existing interaction/periodic backpressure. Only per-tile waits
    // whose purpose was scratch destruction or diagnostic counters disappear.
    if ((this.focusCaptureRequested && this.focusRasterCompleted > 0 && this.focusRasterCompleted === this.resourceEpoch - 1) ||
      (this.clippedViewport && this.completedResourceEpoch === this.resourceEpoch - 1)) {
      // The atomic compositor already waited on this same queue. Reuse that
      // completion for cadence only; resource lifetimes keep their own fences.
      this.presentationSubmissions = 0
    }
    const waitReason: QueueWaitReason | undefined = readback ? 'readback' : timingRead ? 'timing' : transfer ? 'presentation-transfer' :
      this.byteTentLeases?.size ? 'prefix-scratch' :
!retainFilterScratch && (this.prefix?.scratchBytes||this.boxPrefix?.scratchBytes) ? 'prefix-scratch' :
      !deferImageScratch && this.imageTables.size ? 'image-table-scratch' : this.interactionPresentation && !queuedPose &&
        (!this.nativeInteractionPresentation || import.meta.env.VITE_DESIGN_NATIVE_PIPELINE !== '1') ? 'interaction' :
        ++this.presentationSubmissions >= 4 ? 'periodic' : undefined
    // Counters do not authorize pixels: each GPU line already selects its
    // certified result or exact fallback. Both SDR and HDR read counters only
    // when GPU diagnostics are enabled, preserving the exact completion fence.
    const prefixCounterBoundary = !!this.prefix?.scratchBytes && !!waitReason
    const readPrefixCounters = prefixCounterBoundary && gpuDiagnosticsEnabled()
    if (readPrefixCounters) this.prefix!.encodeCountersReadback(this.encoder)
    this.uploadUniforms()
    this.submitEncoder()
    this.commandSubmissions++
    const byteTentSnapshot = this.byteTentSnapshot()
    // Presentation-only tiles stay on the GPU timeline. Submitted commands
    // retain their resources; subsequent uploads are ordered by the queue.
    // Readbacks/probes still fence before reading or reusing mapped storage.
    let pendingValidation: Promise<PromiseSettledResult<GPUError | null>> | undefined
    // The released capture and the resident compositor use this same queue.
    // Let the compositor enqueue its read while the periodically fenced work
    // drains. The next raster still waits, and no scratch is retired early.
    const deferRelease = queuedPose && this.releasePose && waitReason === 'periodic' &&
      !prefixCounterBoundary && !this.boxPrefix?.scratchBytes && !this.imageTables.size &&
      !byteTentSnapshot.length && !retiredTables.length
    // Pipeline ordinary periodic presentation backpressure one window behind
    // (await the previous 4-tile window before arming the next) instead of
    // hard-draining the GPU queue mid-viewport. Scratch/readback/exact fences
    // remain strictly synchronous.
    const pipelinedPeriodic = !deferRelease && waitReason === 'periodic' &&
      !prefixCounterBoundary && !this.boxPrefix?.scratchBytes && !this.imageTables.size &&
      !byteTentSnapshot.length && !retiredTables.length
    if (deferRelease) {
      this.periodicFence = undefined
      const completion = this.waitForQueue('periodic', undefined, true)
      this.releaseFence = { device: this.device, epoch: this.resourceEpoch, completion }
      // A rejected fence is consumed at the next raster boundary. The current
      // compositor also observes queue failure through its own completion.
      void completion.catch(() => {})
    } else if (pipelinedPeriodic) {
      const prior = this.periodicFence
      this.periodicFence = undefined
      if (prior && prior.device === this.device) {
        await prior.completion
        if (!this.lost) this.completedResourceEpoch = Math.max(this.completedResourceEpoch, prior.epoch)
        if (this.lost) { releasePendingStaging(); throw new Error('GPU 设备已丢失') }
      }
      const nextCompletion = this.waitForQueue('periodic', undefined, true)
      void nextCompletion.catch(() => {})
      this.periodicFence = { device: this.device, epoch: this.resourceEpoch, completion: nextCompletion }
      this.presentationSubmissions = 0
    } else if (waitReason) {
      this.periodicFence = undefined
      const epoch = this.resourceEpoch
      const coveredCompletion = this.waitForQueue(waitReason)
      if (waitReason === 'interaction' && !byteTentSnapshot.length && !retiredTables.length) {
        // All commands in this scope have been submitted. Observe validation
        // while the existing pose fence is in flight, and require both.
        pendingValidation = this.popFrameScope().then(
          value => ({status: 'fulfilled', value}),
          reason => ({status: 'rejected', reason}),
        )
      }
      await coveredCompletion
      if (!this.lost) this.completedResourceEpoch = Math.max(this.completedResourceEpoch, epoch)
      if (this.lost) { releasePendingStaging(); throw new Error('GPU 设备已丢失') }
      if (byteTentSnapshot.length) await this.retireByteTentSnapshot(byteTentSnapshot, coveredCompletion)
      this.collectRetiredImageTables(retiredTables)
      this.presentationSubmissions = 0
    } else if (retiredTables.length) {
      this.deferImageTables(retiredTables)
    }
    const validation = pendingValidation && await pendingValidation
    if (validation?.status === 'rejected') { releasePendingStaging(); throw validation.reason }
    const error = validation ? validation.value : await this.device.popErrorScope()
    this.frameScopeOpen = false
    if (error || this.errors.length) {
      releasePendingStaging()
      throw markRenderFailure(new Error([error?.message, ...this.errors].filter(Boolean).join('\n')), { failureStage: 7, failureCategory: error ? renderFailureFields(error).failureCategory : this.lost ? 4 : 0, failureCode: 201 })
    }
    if (this.admissionCompletion) await this.finishAdmissionCompletion(this.admissionCompletion)
    // Keep the existing submitted-geometry shrink policy. Filter storage above
    // is reclaimed only by the actual completed snapshot, never by this ACK.
    if (waitReason && !deferRelease && !pipelinedPeriodic || this.completedResourceEpoch >= this.resourceEpoch) this.shrinkCapacities()
    if (readPrefixCounters) {
      const counters=await this.prefix!.readCounters()
      this.prefixCounterSamples++
      recordGpuDiagnostic('prefix',counters)
      if (!retainFilterScratch) this.prefix!.releaseScratch()
    } else if (this.prefix?.scratchBytes) {
      if (!prefixCounterBoundary) this.prefixCounterDeferredFrames++
      else if (!retainFilterScratch) this.prefix.releaseScratch()
    }
    if(waitReason&&!retainFilterScratch&&!deferRelease)this.boxPrefix?.release()
    if (timingRead) {
      let unmapped = false
      try {
        await timingRead.mapAsync(GPUMapMode.READ)
        const values = new BigUint64Array(timingRead.getMappedRange())
        const totals = new Map<string, { mode: number; radius: number; width: number; height: number; count: number; ms: number }>()
        this.timingRows.forEach((row, i) => {
          const key = JSON.stringify(row), entry = totals.get(key) || { ...row, count: 0, ms: 0 }
          entry.count++; entry.ms += Number(values[i * 2 + 1] - values[i * 2]) / 1e6; totals.set(key, entry)
        })
        this.passTimings = [...totals.values()].sort((a, b) => b.ms - a.ms)
        console.debug('DESIGN_GPU_PROFILE ' + JSON.stringify(this.passTimings))
        if (this.timingSkipped) console.debug('DESIGN_GPU_PROFILE_SAMPLING ' + JSON.stringify({ recorded:this.timingRows.length,skipped:this.timingSkipped }))
        timingRead.unmap(); unmapped = true
      } finally {
        this.readbackStaging.release(timingLease!, unmapped)
        timingLeaseSettled = true
        if (timingResolve && !timingResolveDestroyed) {
          timingResolve.destroy()
          timingResolveDestroyed = true
        }
      }
    }
    if (buffer) {
      let unmapped = false
      try {
        await buffer.mapAsync(GPUMapMode.READ)
        this.rasterReadbackBytes += stride * height
        const data = new Uint8Array(buffer.getMappedRange())
        rgba = new Uint8Array(width * height * bpp)
        for (let y = 0; y < height; y++)
          rgba.set(data.subarray(y * stride, y * stride + width * bpp), y * width * bpp)
        if (this.managed) {
          linear = bpp === 8 ? decodeFloat16ToFloat32(new Uint16Array(rgba.buffer)) : new Float32Array(rgba.buffer)
          rgba = undefined
        }
        buffer.unmap(); unmapped = true
      } finally {
        this.readbackStaging.release(readbackLease!, unmapped)
        readbackLeaseSettled = true
      }
      if (output && !outputDestroyed) {
        this.destroy(output)
        outputDestroyed = true
      }
    }
    } finally {
      releasePendingStaging()
    }
    for (const t of this.transientTargets) this.destroy(t)
    this.transientTargets = []
    for (const t of this.transient) t.destroy()
    this.transient = []
    this.msaa.clear()
    this.transientBytes = 0
    if (bytePreview && linear) {
      straightRgba = linearToStraightRgba8(linear)
      linear = undefined
    }
    if (rgba && preview && preview.scale < 1) {
      straightRgba = import.meta.env.VITE_DESIGN_WASM_THREADS === '1' ? await resolvePreviewBytes(rgba) : minifiedPreviewRgba8(rgba)
      rgba = undefined
    }
    let bitmap = present && !captured ? withRenderFailureStage(10, () => this.canvas.transferToImageBitmap()) : undefined
    if (bitmap) this.crossDeviceBitmaps++
    if(transfer&&bitmap){
      const source=bitmap;bitmap=undefined
      const id=withRenderFailureStage(10,()=>transfer!.copy(source))
      captured={id,texture:transfer.texture}
    }
    if (captured) this.residentCaptures++
    this.focusRasterSubmitted = this.focusCaptureRequested && captured && !readback && !transfer ? this.resourceEpoch : 0
    if (this.clippedViewport && queuedPose)
      this.clippedRasterSubmitted = { epoch: this.resourceEpoch, sequence: this.submissionSequence }
    this.submittedBoundaryReady = true
    return { gpuTile: captured?.id, bitmap, rgba, linear, straightRgba }
    } catch (error) {
      transfer?.cancel()
      if (captured) this.presenter?.release([captured.id])
      if (isDisplayBudgetError(error)) await this.abortFrameAndReleaseFilterScratch()
      throw error
    }
  }
  /** Pass timings alone, without walking every live texture. */
  profilePassTimings() { return this.passTimings }
  /** Byte-level GPU memory accounting. Frame fields refer to the most recent
   * begin/finish cycle; capacity fields are current high-water allocations. */
  stats() {
    let textureBytes = 0
    for (const texture of this.textures) textureBytes += texture.bytes
    return {
      textureBytes:textureBytes+(this.presenter?.residentBytes||0),
      displayTextureBytes:this.presenter?.residentBytes||0,
      transientBytes: this.transientBytes,
      finishTransientBytes: this.finishTransientBytes,
      frameScratchBytes: this.frameScratchBytes,
      prefixCounterSamples: this.prefixCounterSamples,
      certifiedTentPasses:this.certifiedTentPasses,
      canvasBlurPasses:this.canvasBlurPasses,
      canvasMotionBlurPasses:this.canvasMotionBlurPasses,canvasZoomBlurPasses:this.canvasZoomBlurPasses,
      prefixCounterDeferredFrames: this.prefixCounterDeferredFrames,
      scratchBytes: this.scratchBytes,
      vertexBufferBytes: this.vertexCapacity,
      curveBufferBytes: this.curveCapacity,
      geometryUploadBytes: this.geometryUploadBytes,
      uniformUploadBytes: this.uniformUploadBytes,
      solidUploadBytes: this.solidUploadBytes,
      adapter: this.description,
      // Driver-lifetime raster transport only. Explicit picking/QA captures
      // in ResidentPresenter are separate from ordinary canvas presentation.
      rasterReadbackBytes:this.rasterReadbackBytes,
      crossDeviceBitmaps:this.crossDeviceBitmaps,residentCaptures:this.residentCaptures,
      separatePresentationDevice:Number(!!this.presentationDevice),
      geometryMirrorBytes: this.curveMirror.bytes + this.vertexMirror.bytes,
      residentProgramBytes:this.programArena.bytes,
      residentProgramHits:this.programHits,residentProgramHitBytes:this.programHitBytes,
      solidBufferBytes: this.solidBuffer?.size ?? 0,
      uniformBufferBytes: this.uniforms?.size ?? 0,
      deviceLost: this.lost,
      queueWaits: this.queueWaitStats.snapshot(this.resourceEpoch, this.completedResourceEpoch),
      pipelineBuilds: this.pipelines.builds, pipelineBuildMs: this.pipelines.buildMs, pipelineReady: this.pipelines.ready,
      passTimings: this.passTimings,
      textureViewCreates: this.bindingCache.viewCreates,
      bindGroupCreates: this.bindingCache.groupCreates,
      bindGroupHits: this.bindingCache.groupHits,
      bindGroupCacheSize: this.bindingCache.size,
      renderBundleRecords: this.renderBundles.records,
      renderBundleHits: this.renderBundles.hits,
      renderBundleCacheSize: this.renderBundles.size,
      layerFormat: this.layerFormat,
      dynamicUniformBindings: this.dynamicUniformBindings,
      mergedExactFilterPasses: this.mergedExactFilterPasses,
      displayImageSourcePasses: this.displayImageSourcePasses,
      boundedDisplayFilterPasses: this.boundedDisplayFilterPasses,
      byteTentAlphaPasses: this.byteTentAlphaPasses,
      sampleOnlyCoveragePasses: this.sampleOnlyCoveragePasses,
      opaqueSolidDraws:this.opaqueSolidDraws,
      sampleOnlyCoveragePixels: this.sampleOnlyCoveragePixels,
      sampleOnlyCoverageLifetimePasses: this.sampleOnlyCoverageLifetimePasses,
      sampleOnlyCoverageLifetimePixels: this.sampleOnlyCoverageLifetimePixels,
      sampleOnlyCoverageEligibleScenes: this.sampleOnlyCoverageEligibleScenes,
      byteTentScratchBytes: [...(this.byteTentLeases?.keys() || [])].reduce((sum, lease) => sum + lease.bytes, 0),
    }
  }
  async loseDeviceForTesting() {
    if (!import.meta.env.DEV) throw new Error('Development check only')
    this.terminal = true
    this.device.destroy()
    await this.device.lost
    if (!this.lost) throw new Error('WebGPU device loss was not observed')
  }
  dispose() {
    this.cancelPipelineWarmup()
    this.submittedBoundaryReady = false; this.submittedBoundaryGeneration++
    this.bindingCache.clear()
    this.renderBundles.clear()
    if (this.disposed) return
    this.disposed = true
    this.closeOver()
    if (this.initialized && !this.terminal && !this.lost && this.poolKey !== undefined) {
      // Park instead of destroying: non-device-lost teardown (budget-failure
      // recovery, preview tile splits) re-creates the GPU stack within
      // milliseconds and reuses this device and its compiled pipelines; only
      // renderer-level accounting is rebuilt around it. The reaper frees the
      // device when no matching create follows.
      if (WebGpuDriver.parkedDriver) {
        const previous = WebGpuDriver.parkedDriver
        WebGpuDriver.parkedDriver = undefined
        clearTimeout(previous.reaper)
        void previous.settled.then(
          () => previous.driver.destroyDeviceNow(),
          () => previous.driver.destroyDeviceNow(),
        )
      }
      this.parkedForReuse = true
      recordDeviceLifecycle(this, deviceLifecyclePhase.parked, this.lifecycleFields())
      const settled = this.reclaimForPark()
      // Observe immediately without replacing the rejected promise: revive
      // must still reject uncertain cleanup instead of inheriting its ledger.
      void settled.catch(() => {})
      const reaper = setTimeout(() => {
        if (WebGpuDriver.parkedDriver?.driver === this) {
          WebGpuDriver.parkedDriver = undefined
          console.debug(`DESIGN_GPU_PARK ${JSON.stringify({ event: 'reaped' })}`)
          this.destroyDeviceNow()
        }
      }, PARKED_REAP_MS)
      WebGpuDriver.parkedDriver = { driver: this, key: this.poolKey, settled, reaper }
      return
    }
    this.destroyDeviceNow()
  }
  /** Full synchronous teardown: reclaim every resource and destroy the device. */
  private destroyDeviceNow() {
    this.densePairPipeline=undefined;this.denseShader=undefined
    this.sourceLayerPairPipeline=undefined;this.sourceLayerShader=undefined
    this.terminal = true
    recordDeviceLifecycle(this, deviceLifecyclePhase.disposed, this.lifecycleFields())
    this.boxPrefix?.release();this.boxPrefix=undefined
    this.presenter?.dispose(); this.presenter = undefined
    this.presentationDevice?.destroy();this.presentationDevice=undefined
    this.parkedForReuse = false
    this.closeOver()
    // Explicit device destruction, unlike an ordinary rejected queue fence,
    // retires every submitted command and its byte-prefix lease.
    this.device?.destroy()
    this.readbackStaging.destroy()
    this.disposeByteTentLeases()
    this.releaseFrameResources(false)
    this.prefix?.destroy()
    this.prefix = undefined
    this.timingQueries?.destroy()
    this.timingQueries = undefined
    this.uniforms?.destroy()
  }
  /** Fence submitted commands, then reclaim frame resources while keeping the
   * device, pipelines and uniform arena for a matching future create. */
  private reclaimForPark(): Promise<void> {
    return (async () => {
      this.periodicFence = undefined
      this.abandonByteTentEncoder()
      const byteTentSnapshot = this.byteTentSnapshot()
      const coveredCompletion = this.waitForQueue('park')
      await coveredCompletion
      if (!this.parkedForReuse || this.lost) return
      await this.retireByteTentSnapshot(byteTentSnapshot, coveredCompletion)
      this.releaseIdleScratch()
      this.releaseFrameResources()
      // A failed frame can leave a validation scope open across revival.
      if (this.frameScopeOpen) {
        this.frameScopeOpen = false
        try {
          const stale = await this.device.popErrorScope()
          if (stale)
            console.debug(`DESIGN_GPU_PARK ${JSON.stringify({ event: 'stale-scope-dropped', message: stale.message })}`)
        } catch (error) {
          console.debug(`DESIGN_GPU_PARK ${JSON.stringify({ event: 'stale-scope-pop-failed', error: String(error) })}`)
        }
      }
      this.errors = []
    })()
  }
  reclaimIdle() {
    if (!this.disposed && !this.lost) this.releaseIdleScratch()
  }
  private releaseIdleScratch() {
    this.boxPrefix?.release(); this.boxPrefix = undefined
    this.readbackStaging.clearIdle()
    this.presenter?.reclaimIdle()
  }
  /** Restore a parked driver to its post-initialize state; only valid after
   * the park cleanup settled. */
  private async revive() {
    this.submittedBoundaryReady = false; this.submittedBoundaryGeneration++
    this.disposed = false
    this.parkedForReuse = false
    this.errors = []
    this.encoder = this.device.createCommandEncoder()
    this.blank = this.create(1, 1)
    this.ensureByteBlank()
    this.clear(this.blank)
    this.byteTentRecordingFailed = false
    this.submitEncoder()
    this.commandSubmissions = 1
    await this.waitForQueue('initialization')
    this.submittedBoundaryReady = true
  }
  /** Reclaim frame-scoped resources: textures, MSAA/transient scratch, geometry
   * and solid buffers, and per-frame counters. Call only after submitted
   * commands completed (park path) or after device loss (every destroy is then
   * a safe no-op). */
  private releaseFrameResources(recreateEncoder = true) {
    this.periodicFence = undefined
    this.admissionCompletion = undefined
    this.preparedGeometryOwner = undefined
    this.submittedBoundaryReady = false; this.submittedBoundaryGeneration++
    this.sampleOnlyPrograms.reset(); this.sampleOnlyDispatch = undefined; this.sampleOnlyRequested = false
    this.discardByteTentEncoder(this.encoder)
    this.displayImageRequested = false
    this.prefix?.releaseScratch()
    this.boxPrefix?.release()
    this.releaseImageTables()
    for (const t of [...this.textures]) this.destroy(t)
    this.byteBlank = undefined
    for (const t of this.transientTargets) this.destroy(t)
    this.transientTargets = []
    for (const t of this.transient) t.destroy()
    this.transient = []
    this.msaa.clear()
    this.transientBytes = 0
    this.vertices?.destroy()
    this.vertices = undefined
    this.vertexCapacity = 0
    this.curves?.destroy()
    this.renderBundles.clear()
    this.curveMirror.reset(); this.vertexMirror.reset()
    this.programArena.reset();this.programOffsets=undefined;this.programGpuValid=false;this.programArenaActive=false
    this.curves = undefined
    this.curveCapacity = 0
    this.solidBuffer?.destroy()
    this.solidMirror.reset()
    this.solidBinPipeline?.destroy()
    this.solidBinScene = undefined
    this.solidBuffer = undefined
    this.solidBind = undefined
    this.solidRanges.clear()
    this.solidOffset = 0
    this.solidUploaded = 0
    this.vertexShrink = { frames: 0, maxDemand: 0 }
    this.curveShrink = { frames: 0, maxDemand: 0 }
    this.offset = 0
    this.uploadedOffset = 0
    this.uniformCommands = 0
    this.frameScratchBytes = 0
    this.finishTransientBytes = 0
    this.timingRows = []
    this.softwareRaster = false
    this.activeTarget = undefined
    this.unsubmittedTextures?.clear()
    if (recreateEncoder && this.device && !this.lost) this.encoder = this.device.createCommandEncoder()
  }
  private noteUnsubmittedTexture(resource: GPUTexture | undefined) {
    if (resource) this.unsubmittedTextures?.add(resource)
  }
  /** Submit reads already recorded against this texture. A fresh page has no
   * such reads, so row uploads and the first slot stay on `writeTexture`.
   * Prototype fixtures used by certificate tests have no encoder set. */
  private flushUnsubmittedTextureWrite(texture: Texture) {
    const resource = texture.resource as GPUTexture | undefined
    if (resource && this.unsubmittedTextures?.has(resource)) this.submitCommands()
  }
  /** device.lost handler body: reclaim immediately instead of waiting for the
   * next request to dispose. */
  private releaseLostResources() {
    this.bindingCache.clear()
    this.renderBundles.clear()
    console.debug(
      `DESIGN_GPU_LOST ${JSON.stringify({ event: 'immediate-cleanup', textures: this.textures.size })}`,
    )
    this.readbackStaging.destroy()
    this.disposeByteTentLeases()
    this.releaseFrameResources()
  }
}
