import { omitUnchangedPreviewPages } from '../canvas-preview-document'
import { MAX_STRETCH_HINT_UNITS } from './render-work-queue'
import { rgba8ImageData } from './rgba8-image-data'
import { DIRECT_DOCUMENT_TEXT_UNITS } from '../document-text-transfer'
import { assertDocumentJson, documentCapacity } from '../document-capacity'
import { isKernelErrorCode, isPreviewCancelledError, KERNEL_ERROR_CODES } from './error-codes'
import { markRenderFailure, renderFailureFields } from './render-failure-telemetry'
import { HandledTileDeliveryError } from './tile-admission'
import { newWorkerCamera, publishWorkerPan } from './gpu/worker-offscreen-presenter'
import { FrameMeasurements } from './frame-measurements'
import { clearFrameHud, publishFrameHudWindow } from './frame-hud'
import { bindCanvasGrid, GridMeasurements } from './grid-measurements'
import { documentPatch } from '../document-patch'
import { boundedPatchWire, prepareAuthoredPatchTransition, supportsExactLeafAppendPatch, supportsExactTransformPatch } from './authored-patch-transition'
import { bitmapRotationPatch, compactTransformWire } from './interaction-patch-transforms'
import { MAX_LIVE_SELECTION } from './interaction-limit'
import { operationCorrelation } from '../canvas-operation-terminal'
import { AuthoredPreparationBinding } from './authored-preparation-binding'
import type { PreparationStateReceiptV1 } from './preparation-state'
import { bindNavigationInput, NavigationInputTrace } from './navigation-input'
import { createRenderDiagnostics, sanitizeRecord, sanitizeBatch, renderRequestCategories, renderResultReason, sanitizeFields as sanitizeRecordFields, PREFIX } from '../../../design-desktop/src/render-terminal-diagnostics.mjs'
import { NavigationJournal, validateNavigationJournalOptions } from './navigation-journal'
import { recordRenderDiagnostic, renderBudgetDiagnostic, renderErrorWithBudget } from './render-diagnostics'
import type { RasterTile } from './tile-cache'
import type { DesignDocument } from '../model'
import { immutableDocument, pagedDocument, projectedIds, projectedNode } from '../immutable-document'
import { serializeDocumentJson } from '../document-compact-json'
import type { BackendPreference } from './gpu/types'
import type { TextureAttribution } from './gpu/resource-ledger'
import { hostRenderPolicy, effectiveBackend, allowsResidentSdr } from './render-policy'
import { currentTileSchedulePolicy, subscribeTileSchedulePolicy } from './tile-schedule-source'
export { currentTileSchedulePolicy } from './tile-schedule-source'
import { hdrCompositingSetting as hostHdrCompositingSetting, imageAtlasSetting as hostImageAtlasSetting, imageMipsSetting as hostImageMipsSetting } from './host-display-policy'
import { PREVIEW_SILENCE_MS, gpuColdStartFallbackMs as launchGpuColdStartFallbackMs, gpuColdStartHoldMs as launchGpuColdStartHoldMs, gpuColdStartPrograms as launchGpuColdStartPrograms, gpuColdStartReference as launchGpuColdStartReference, previewSilenceMs } from './gpu-cold-start'
import { ResidentFrameSender } from './gpu/resident-frame-transport'
import { recordRenderProfile } from './render-profile'
import { connectNativePreparation, sanitizePreparationTransportError } from './native-preparation'
import { recordLocalError } from '../local-diagnostics'
import { currentPreparedDocumentJson } from '../prepared-document'
import { notifyMemoryReclaim, subscribeMemoryReclaim } from './memory-reclaim-bus'
import { figReceipt } from '../fig-document'
import { interactionDocumentSource, poseOrigin } from './interaction-document-source'
import { isZoomSourceHaloAdmission } from './zoom-source-preview'
import { sourceRenderSnapshot, type SourceRenderSnapshot } from './source-render-snapshot'
import { createDesktopHostFontSource, resolveHostFontPayload } from './host-font-resolver'
import { CpuTileWorkerPool, cpuTilePoolDocumentEligible, selectCpuTileWorkerCount } from './cpu-tile-worker-pool'
import { isOptInFlagEnabled } from './render-flag-policy'
import { compiledKernelModule, kernelModuleShareDescriptor } from './module'
import { subscribeDesktopMemoryPressure } from './memory-pressure'
import { clearVerifiedBundledFontCache } from '../bundled-import-fonts'
import { clearBundledKernelFontCache } from './kernel-resources'
import { certifiedKernelModuleSha256, postKernelModuleShare } from './module-sharing'
import { retireWorker } from './retired-worker'
import { GPU_CONTENTION_FALLBACK_MESSAGE, isSessionGpuUnavailable, markSessionGpuUnavailable } from './cpu-fallback'

function figmaExportPngProfile(
  document: DesignDocument,
  options: KernelOptions,
  png: boolean,
): 'figma' | undefined {
  if (
    !png ||
    options.exportFormat ||
    !options.exportRegion ||
    options.exportRegion.bitDepth === 16 ||
    options.rasterProfile ||
    document.colorManagement ||
    (document.rasterProfile && document.rasterProfile !== 'analytic')
  ) {
    return undefined
  }
  const receipt = figReceipt(document)
  if (receipt?.source !== 'figma' || receipt.sketchAnalyticPng === true) return undefined
  const scale = options.exportRegion.scale
  if (
    !(scale <= 64) ||
    options.width > 8192 ||
    options.height > 8192 ||
    options.width * options.height > 8_388_608
  ) {
    return undefined
  }
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, string> }>
    | undefined
  const hasSketchBinding = (id: string) => {
    const node = projectedNode(document, id)
    if (!node) return false
    return (
      Object.keys(node.bindings ?? {}).some((key) => key.startsWith('sketch')) ||
      Object.keys(metadata?.[id]?.bindings ?? {}).some((key) => key.startsWith('sketch'))
    )
  }
  const roots =
    options.exportRegion.nodeIds ??
    document.pages.find((page) => page.id === options.pageId)?.children ??
    []
  const pending = [...roots]
  const seen = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    if (hasSketchBinding(id)) return undefined
    const node = projectedNode(document, id)
    if (node) pending.push(...node.children)
  }
  return 'figma'
}

// The immutable preload bridge is installed before this module evaluates.
// Neither localStorage nor a render request can relax this launch policy.
const desktopHost = typeof window !== 'undefined' ? window.coreDesktop : undefined
/** Hand a committed compiled kernel module to a fresh worker before its first
 * request. A certified packaged digest uses the verified handshake; otherwise
 * the existing compiled module object skips a duplicate fetch and compile in
 * the new realm while an uninitialized realm keeps the ordinary byte path. */
function shareCompiledKernelWithWorker(worker: { postMessage(message: unknown): void }) {
  const certifiedSha = certifiedKernelModuleSha256()
  if (certifiedSha) postKernelModuleShare(worker, kernelModuleShareDescriptor(), certifiedSha)
  else {
    const precompiledWasm = compiledKernelModule()
    if (precompiledWasm) worker.postMessage({ command: 'wasm-module', wasmModule: precompiledWasm })
  }
}
/** Production WASM lanes (the CPU tile pool, a direct render worker and the
 * WASM preparation fallback when native preparation fails) read runtime host
 * faces through the same `DesktopBridge.fonts` catalog. Native-prepared lanes
 * keep their host-owned `host_fonts_v1` payload; see `wasmWorkerUsesLocalFonts`. */
export const wasmHostFontSource = () =>
  desktopHost?.fonts ? createDesktopHostFontSource(desktopHost.fonts) : undefined
/** Native preparation already transfers the document's host font payload over
 * `host_fonts_v1`. Resolve desktop catalog faces on the renderer only when the
 * main worker actually runs a WASM path. */
const wasmWorkerUsesLocalFonts = (nativePreparationFailed: boolean) =>
  !desktopHost?.preparation || nativePreparationFailed

/** HDR presentation is opt-in configuration, default off. Managed documents
 * retain linear computation for color correctness; this bit controls float
 * display payloads/presenters and optional unmanaged float composition. SDR
 * byte display payloads are the production default.
 *
 * Precedence, documented in `host-display-policy.ts`: the immutable desktop
 * preload bit (`renderPolicy.hdrDisplay`, host launch configuration) is
 * authoritative when present; only hosts that report no bit keep the explicit
 * dev override chain (build-time VITE_DESIGN_HDR=1 for owned checks, then the
 * `forma.render.hdr` localStorage toggle). The value is pinned once per page
 * load into the frozen render policy. */
function hdrCompositingSetting(): boolean {
  return hostHdrCompositingSetting({
    hostRenderPolicy: desktopHost?.renderPolicy,
    buildFlag: import.meta.env.VITE_DESIGN_HDR,
    storedFlag: desktopHost ? null : storedRenderFlag('forma.render.hdr'),
  })
}
function storedRenderFlag(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    /* Storage is optional; the documented default stays in effect. */
    return null
  }
}
/** Image mip-chain sampling and atlas packing are opt-in execution policy.
 * The desktop preload's immutable launch bits are authoritative; renderer
 * storage is only a dev/web fallback for hosts that report no bit. */
function storedSketchLayout(): boolean {
  try {
    const raw = localStorage.getItem('forma.interface-preferences.v1')
    return !!raw && JSON.parse(raw)?.uiMode === 'sketch'
  } catch {
    return false
  }
}
function legacyStoredRenderFlag(key: string): string | null {
  if (desktopHost || !storedSketchLayout()) return null
  return storedRenderFlag(key)
}
function imageMipsSetting(): boolean {
  return hostImageMipsSetting({
    hostRenderPolicy: desktopHost?.renderPolicy,
    buildFlag: import.meta.env.VITE_DESIGN_MIPS,
    storedFlag: legacyStoredRenderFlag('forma.render.mips'),
  })
}
function imageAtlasSetting(): boolean {
  return hostImageAtlasSetting({
    hostRenderPolicy: desktopHost?.renderPolicy,
    buildFlag: import.meta.env.VITE_DESIGN_IMAGE_ATLAS,
    storedFlag: legacyStoredRenderFlag('forma.render.atlas'),
  })
}
export const renderExecutionPolicy = hostRenderPolicy(
  !!desktopHost,
  desktopHost?.renderPolicy?.cpuOnly,
  hdrCompositingSetting(),
  imageMipsSetting(),
  imageAtlasSetting(),
  // Screen sampling is pinned at launch. It does not relax the
  // desktop effect/coverage contract or enable native display arithmetic.
  import.meta.env.VITE_DESIGN_DESKTOP_DISPLAY !== '0',
  desktopHost?.renderPolicy?.gpuWorkingBudgetMiB,
  // Presentation-only 8-bit dither, pinned from the immutable host bridge. Any
  // value other than `true` (absent on web/older bridges) stays off.
  desktopHost?.renderPolicy?.displayDither === true,
  desktopHost?.renderPolicy?.gpuAdapterPreference,
)
// Touch live display-frequency subscription on startup so cross-display moves
// keep `currentTileSchedulePolicy()` updated for both tile fills and idle maintenance.
void currentTileSchedulePolicy()
// Subscribe once to trusted host GPU crash-loop notifications. Monotonic
// narrowing only: once the host disables GPU for this session, new clients and
// canvases start directly on exact CPU instead of retrying a crash-looping GPU.
desktopHost?.onGpuProcessGone?.(event => {
  if (event.gpuDisabled) markSessionGpuUnavailable()
})
export function backendPreference(): BackendPreference {
  // One product renderer. Legacy per-browser choices must not silently put a
  // returning document on another backend. Trusted CPU-only hosts and explicit
  // internal reference/export requests keep their execution-policy contract.
  return effectiveBackend(renderExecutionPolicy, isSessionGpuUnavailable() ? 'cpu' : 'webgpu')
}

export function canWarmDesktopCanvas(): boolean {
  return !!desktopHost?.preparation && typeof Worker !== 'undefined' &&
    backendPreference() === 'webgpu' && allowsResidentSdr(renderExecutionPolicy)
}
// Pinned once per page load from the immutable bridge. It only bounds how long
// a preview waits for its first GPU programs; it never selects a renderer.
const gpuColdStartFallbackMs = launchGpuColdStartFallbackMs(desktopHost)
// Pinned once per page load from the immutable bridge. It only bounds how long
// a worker that is still building GPU programs may keep its first attempt.
const gpuColdStartHoldMs = launchGpuColdStartHoldMs(desktopHost)
// The worker needs the silence budget to schedule build pulses ahead of it.
const coldStartHoldFields = gpuColdStartHoldMs === undefined ? {} :
  { coldStartHold: true, ...(gpuColdStartFallbackMs === undefined ? {} : { coldStartFallbackMs: gpuColdStartFallbackMs }) }
// Pinned once per page load from the immutable bridge. It only lets an
// application surface show its exact CPU picture while its first GPU programs
// compile; the GPU takes over when its first frame is ready. It never selects
// the renderer of a request.
export const gpuColdStartReference = launchGpuColdStartReference(desktopHost)
export const gpuColdStartPrograms = launchGpuColdStartPrograms(desktopHost)

/** Page-wide GPU holder limit. Every KernelClient owns one render worker, and
 * that worker holds at most one GPU device (plus its pool budget) for its
 * lifetime, so at most MAX_ACTIVE_GPU_CLIENTS clients may actively drive the
 * GPU at once. A GPU-capable request from a client beyond the limit queues
 * (FIFO) until a holder disposes or its worker is reset by timeout/error;
 * CPU-only requests never queue. Every queue transition is traced at
 * console.debug level so starvation is observable. */
const MAX_ACTIVE_GPU_CLIENTS = 2
const GPU_PERMIT_QUEUE_TIMEOUT_MS = 30_000
type GpuPermitWaiter = {
  join: (signal?: AbortSignal) => Promise<void>
  resolve: () => void
  reject: (error: Error) => void
}
let activeGpuClients = 0
const gpuClientQueue: GpuPermitWaiter[] = []

/** Live KernelClient registry. Debug tooling (the GPU memory panel) queries
 * the worker that already owns the GPU device instead of spawning another. */
const activeClients = new Set<KernelClient>()
subscribeMemoryReclaim(() => {
  for (const client of activeClients) client.reclaimMemory()
})
export function activeKernelClients(): readonly KernelClient[] {
  return [...activeClients]
}
export function reclaimAllKernelMemory(): void {
  notifyMemoryReclaim()
}

/** Byte-level renderer memory fields observed on the most recent successful
 * render result. GPU frame fields are max-aggregates over the request's tiles
 * (the worker already aggregates them); CPU results carry none. */
export type RendererMemorySample = {
  at: number
  backend?: 'webgpu' | 'webgl2' | 'cpu'
  workingTextureBytes?: number
  peakTextureBytes?: number
  finishTransientBytes?: number
  tileCacheBytes?: number
}
let latestMemory: RendererMemorySample | undefined
const memoryListeners = new Set<() => void>()
function publishRendererMemory(sample: Omit<RendererMemorySample, 'at'>) {
  latestMemory = { ...sample, at: Date.now() }
  for (const listener of memoryListeners) listener()
}
export function latestRendererMemory(): RendererMemorySample | undefined {
  return latestMemory
}
export function subscribeRendererMemory(listener: () => void): () => void {
  memoryListeners.add(listener)
  return () => {
    memoryListeners.delete(listener)
  }
}

/** WebGPU driver ledger (Driver.stats in gpu/types.ts). The WebGL2 driver
 * implements no stats(); the field stays null there. */
export type GpuDriverMemoryStats = {
  textureBytes: number
  displayTextureBytes?:number
  transientBytes: number
  finishTransientBytes: number
  frameScratchBytes: number
  scratchBytes: number
  vertexBufferBytes: number
  curveBufferBytes: number
  solidBufferBytes: number
  uniformBufferBytes: number
  textureViewCreates?: number
  bindGroupCreates?: number
  bindGroupHits?: number
  bindGroupCacheSize?: number
  deviceLost: boolean
  adapter?: string
  rasterReadbackBytes?: number
  crossDeviceBitmaps?: number
  residentCaptures?: number
}
/** Debug snapshot from the worker that owns the live engine and GPU device. */
export type GpuMemorySnapshot = {
  rendererPolicy?: { workingBudgetBytes: number; interactionBudgetBytes: number } | null
  /** The renderer's charged texture classes and observed completion epochs. */
  rendererTextures?: TextureAttribution | null
  displayMath?: boolean
  /** VectorEngine.gpu_memory_breakdown() JSON; null until the worker engine
   * finished its one-time wasm/font load. Zeros on web — the kernel itself
   * allocates no GPU memory in the browser. */
  kernelBreakdown: string | null
  /** Active GPU backend; null when only CPU rendering has run. */
  backend: 'webgpu' | 'webgl2' | null
  driverStats: GpuDriverMemoryStats | null
  deviceLost: boolean
}
export type KernelOptions = {
  interactionBaseFill?: { x:number;y:number;width:number;height:number }
  gpuPageBackground?: boolean;
  gpuAnalyticRegions?: boolean;
  gpuCullEmptyGaussian?: boolean;
  zoomFocusCapture?: string;
  progressiveBlurRepair?: boolean;
  /** Optional stationary capture to prepare when the blur controls open. */
  progressiveBlurWarm?: { node: string; bounds: import('./paint-damage').PaintRect };
  /** Native render-only root visibility; authored document/receipts stay intact. */
  gpuRoots?: string[];
  /** Native render-only slice of one parent's children. Not document state. */
  gpuSiblingInterval?: import('./interaction-layers').SiblingInterval;
  /** Native render-only 3-layer painter-order split at any clean ancestor depth. */
  gpuNestedSplit?: import('./interaction-layers').NestedSplit;
  gpuNeutralPageGroup?: boolean;
  /** Overwritten by the worker's strict host experiment policy. */
  gpuGaussianRegions?: boolean
  sourceMaterialOverview?:boolean
  gpuDensePaint?:boolean
  gpuSourceFilterFields?:boolean
  gpuPainterSupport?: boolean
  /** Separately gated captured-source optimization; never document state. */
  gpuPainterCaptureReads?: boolean
  /** A separate document/geometry lane on the same display GPU worker. */
  interactionChannel?: boolean
  /** Numeric capture identity for diagnostics only, never a document certificate. */
  interactionOwner?: number
  interactionGeneration?: number
  interactionBranch?: number
  /** Presentation intent is independent of readback. Only transient previews
   * may reduce effects; settled frames and exports retain full computation. */
  renderIntent?: 'preview' | 'settled' | 'canvas'
  /** Worker-derived quality bit; overwritten from renderIntent on receipt. */
  interactiveEffects?: boolean
  checkerboard?: boolean
  exportFormat?: 'jpeg' | 'webp' | 'pdf' | 'tiff' | 'heic' | 'clipboard-png'
  exportQuality?: number
  /** Request a Blob instead of raw bytes for a finished CPU PNG region. */
  exportPngBlob?: true
  /** Exact interactive presentation may tile an oversized target without reducing density. */
  livePreview?: boolean
  /** Optional bounded four-sample viewport; unsupported scenes retain tiles. */
  sequentialViewport?: boolean
  /** Transient Web interaction graph reuse; never an exact/export option. */
  retainInteractionGraph?: boolean
  /** Recompile changed coverage at the real sample phase; retain exact sources only. */
  interactionNative?: boolean
  /** Full-viewport native affine capture; never a cached-pixel warp. */
  interactionAffine?: boolean
  /** Prioritize the last native pose of a verified clipped-board handoff. */
  interactionClippedBoard?: boolean
  interactionClippedIdleCapture?: boolean
  interactionRetainedBoardStandby?: boolean
  /** Verify that this fixed native window encloses a stationary Sketch mask. */
  interactionFixedMask?: boolean
  /** A local interaction capture may need different pixels at final tile boundaries. */
  interactionLocalFootprint?: boolean
  interactionLocalIdleCapture?: true
  interactionColdBootstrap?: true
  interactionFirstMovedCapture?: true
  /** The ordinary localized leaf proof owns the entire bounded capture. */
  interactionBoundedLeaf?: boolean
  /** Ancestors of a moving nested object must remain live compositions. */
  interactionSelection?: string[]
  /** Visible interior of a guarded transient capture, in capture pixels. */
  /** A proven stationary clipped root bounds every changed output pixel. */
  interactionWindowFixed?: boolean
  interactionWindow?: import('./gpu/types').Rect
  previewTileFallback?: boolean
  tileViewport?: RasterTile[]
  /** Candidate visible canonical tiles for single-round-trip pose repair during sync. */
  canonicalRepairTiles?: RasterTile[]
  /** Attempt an exact bounded selection repair during the final canvas sync. */
  selectionViewportCommit?: true
  /** Apply an empty canvas plan without producing a replacement viewport. */
  synchronizeCanvasOnly?: true
  /** Attempt a single exact whole-viewport resident capture before tiled fallback. */
  wholeViewportCommit?: boolean
  /** Physical camera origin (view.x * dpr, view.y * dpr) for canonical-camera whole-viewport commit. */
  wholeViewportOrigin?: { x: number; y: number }
  /** Optional bounded native display bands for one committed clipped drag. */
  clippedCommitTiles?: boolean
  /** Parallel original-index hints: holes, coarse coverage, sharp coverage. */
  tileFillPriorities?: import('./tile-cache').TileFillPriority[]
  /** Bounded native viewport capture on the same world sample lattice as tiles. */
  captureViewport?: import('./gpu/types').Rect
  /** Shared geometry preparation guard for a complete camera plan. */
  tilePrepareViewport?: import('./gpu/types').Rect
  /** Page coverage survives camera-plan cancellation; content cancellation still fences it. */
  coverageTiles?: boolean
  /** Transfer encoded SDR tile bytes after a float display surface rejects presentation. */
  sdrTilePresentation?: boolean
  /** Explicit displayed-document session owner for exact tile reuse. */
  tileOwner?: { documentId: string; sessionEpoch: number }
  exportRegion?: { bounds: import('../model').Bounds; scale: number; nodeIds?: string[]; trimTransparentPixels?: boolean; fitTrimmed?: import('../export-metadata').FitTrimmed; bitDepth?: 8 | 16; includePageBackground?: boolean; clipAncestors?: boolean }
  colorOutput?: import('../color').ColorOutput
  animation?: import('../animation').AnimationSample
  rasterProfile?: 'analytic' | 'figma' | 'figmaSubpixel' | 'figmaSoftware' | 'figmaBrowser' | 'figmaMcp'
  pixelPreview?: 1 | 2
  pageId: string
  width: number
  height: number
  view: { x: number; y: number; zoom: number }
  transparent: boolean
  grid: boolean
}
export type KernelStats = {
  backdropReads: number
  effectLayers: number
  nodes: number
  culled: number
  pathSegments: number
  shadedPixels: number
  peakLayerPixels: number
  allocatedLayerPixels: number
}
export type KernelResult = {
  exportSize?: { width: number; height: number }
  navigationToken?: number
  sourceHit?:import('../source-hover-detail').SourceHitReply|null
  contentPixel?:number[]
  contentFrame?:import('./resident-presentation').ResidentAcknowledgement
  gpuTile?: number
  residentInteraction?: boolean
  documentForks?: number
  retainedCommit?: boolean
  backgroundLinear?:[number,number,number,number]
  imageAxisFields?: number
  imageFieldBytes?: number
  displayMath?: boolean
  pairedFilterPasses?: number
  variableFilterPasses?: number
  bitmapExtended?: boolean
  linear?: Float32Array
  colorManagement?: import('../color').ColorSettings
  intermediateFormat?: string
  backdropReads?: number
  hybridEffects?: number
  materialFieldHits?: number
  materialFieldBuilds?: number
  materialFieldBuildMs?: number
  materialFieldUploadBytes?: number
  effectLayers?: number
  /** When present this owns the entire PNG and bytes is empty. */
  pngBlob?: Blob
  bytes: Uint8Array
  stats: KernelStats
  milliseconds: number
  bitmap?: ImageBitmap
  backend: 'webgpu' | 'webgl2' | 'cpu'
  drawCalls: number
  commandSubmissions?: number
  triangles: number
  reason?: string
  compileMs: number
  compileCacheHit?: boolean
  pipelineWallMs?: number
  preparationWaitMs?: number
  overlappedPreparations?: number
  frameResourceHits?: number
  frameResourceBytes?: number
  retainedPrefixHits?: number
  retainedGroupHits?: number
  retainedGroupBytes?: number
  renderMs: number
  description?: string
  serializeMs: number
  roundTripMs: number
  loadMs: number
  graphMs?: number
  checkpointMs?: number
  finishMs?: number
  passPixels?: number
  workingTextureBytes?: number
  peakTextureBytes?: number
  finishTransientBytes?: number
  previewTiles?: number
  previewLeaves?: number
  bitmapLeaves?: number
  injectedBudgetFailures?: number
  tileCacheHits?: number
  certifiedTileHits?: number
  tileCacheBytes?: number
  maskHits?: number
  maskRasterizations?: number
}
export type TileResult = RasterTile & {
  variableFilterPasses?: number
  cpuDivisor?: number
  cameraFallback?: boolean
  gpuTile?: number
  reason?: string
  passTimings?: import('./gpu/types').GpuPassTiming[]
  compileMs?: number
  graphMs?: number
  finishMs?: number
  checkpointMs?: number
  hybridEffects?: number
  materialFieldHits?: number
  materialFieldBuilds?: number
  materialFieldBuildMs?: number
  materialFieldUploadBytes?: number
  bytes: Uint8Array
  /** Worker-decoded display payload; drawn with drawImage instead of a
   * main-thread putImageData copy. Absent when decoding is unavailable. */
  bitmap?: ImageBitmap
  linear?: Float32Array
  backend: KernelResult['backend']
  description: string
  milliseconds: number
  workingTextureBytes?: number
  peakTextureBytes?: number
  finishTransientBytes?: number
  cached: boolean
}
/** World-space paint damage reported by the worker after it applies a
 * document patch. `full` demands complete invalidation; `bounds` is
 * [x, y, width, height] in page/world coordinates; `reason` names the
 * conservative kernel gate that rejected a bounded proof. */
export type TileDamage = import('./paint-damage').PaintDamage

type DamageLogEntry = TileDamage
declare global {
  interface Window {
    /** Ring buffer (max 50) of the most recent patch-damage reports, for
     * diagnosing which full-repaint gate an edit hit. Dev builds also print
     * each entry to the console. */
    __damageLog?: DamageLogEntry[]
  }
}
function damageDiagnosticsEnabled(): boolean {
  try {
    return (window as unknown as { coreDesktop?: { renderDiagnostics?: unknown } }).coreDesktop?.renderDiagnostics === true
  } catch {
    return false
  }
}
function recordDamage(damage: TileDamage) {
  // Opt-in only: default production builds must not allocate or populate a
  // global damage ring when render diagnostics are disabled.
  if (!damageDiagnosticsEnabled()) return
  const log = (window.__damageLog ??= [])
  log.push({ full: damage.full, reason: damage.reason, bounds: damage.bounds, rects: damage.rects })
  if (log.length > 50) log.splice(0, log.length - 50)
  if (import.meta.env.DEV)
    console.debug(`[damage] full=${damage.full} reason=${damage.reason ?? '-'} bounds=${JSON.stringify(damage.bounds ?? null)}`)
}
// Electron's contextBridge marshals deep-frozen object graphs property-by-property
// across the isolated world boundary, stalling the renderer main thread on
// large or font/image-heavy documents (vs milliseconds for direct JSON.stringify).
// Keep nativeSerializer for small font-free payloads and serialize larger or
// embedded-font documents directly with the exact same JSON.stringify codec.
const NATIVE_SERIALIZER_MAX_NODES = 512
function hasFewerOwnKeys(value: object, limit: number): boolean {
  let count = 0
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue
    if (++count >= limit) return false
  }
  return true
}
function hasAnyOwnKey(value: object): boolean {
  for (const key in value) if (Object.hasOwn(value, key)) return true
  return false
}
function allOwnKeys(value: object, predicate: (key: string) => boolean): boolean {
  for (const key in value) if (Object.hasOwn(value, key) && !predicate(key)) return false
  return true
}
function hasFewerDocumentNodes(document: DesignDocument, limit: number): boolean {
  if (pagedDocument(document)) return projectedIds(document).length < limit
  return hasFewerOwnKeys(document.nodes, limit)
}
function hasAnyDocumentNode(document: DesignDocument): boolean {
  if (pagedDocument(document)) return projectedIds(document).length > 0
  return hasAnyOwnKey(document.nodes)
}
function allDocumentNodeIds(document: DesignDocument, predicate: (key: string) => boolean): boolean {
  if (pagedDocument(document)) {
    for (const id of projectedIds(document)) if (!predicate(id)) return false
    return true
  }
  return allOwnKeys(document.nodes, predicate)
}
function serializeDocumentForWorker(
  document: DesignDocument,
  serializer?: (value: unknown) => Promise<string>,
): string | Promise<string> {
  const prepared = currentPreparedDocumentJson(document)
  if (prepared !== undefined) return prepared
  if (
    serializer &&
    hasFewerDocumentNodes(document, NATIVE_SERIALIZER_MAX_NODES) &&
    (!document.fonts || Object.keys(document.fonts).length === 0)
  ) {
    return serializer(document)
  }
  return serializeDocumentJson(document)
}
// Even a one-row removal can replace both imported metadata directories.
// Avoid transferring their complete object graphs through the isolated bridge
// when we already have an immutable, owned editor transition. Use the same
// compact patch codec as the host, including explicit property resets.
export function serializePatchForWorker(
  patch: ReturnType<typeof documentPatch>,
  serializer?: (value: unknown) => Promise<string>,
  source?: DesignDocument, target?: DesignDocument,
): string | Promise<string> {
  if (serializer && hasFewerOwnKeys(patch.nodes, NATIVE_SERIALIZER_MAX_NODES)) {
    const system = target?.designSystem
    const records = system?.sketchContainers
    if (source && target && records && source.id === target.id &&
        immutableDocument(source) && immutableDocument(target) &&
        patch.fields.designSystem === system && Object.keys(patch.fields).length === 1 &&
        [records.nodeMetadata, records.textSourceLayouts].some(rows =>
          rows && typeof rows === 'object' && !hasFewerOwnKeys(rows, NATIVE_SERIALIZER_MAX_NODES))) {
      const wire = serializeDocumentJson(patch)
      assertDocumentJson(wire)
      return wire
    }
    return serializer(patch)
  }
  return JSON.stringify(patch)
}

/** Home may keep the canvas mounted. After this idle, drop retained source copies. */
export const RETAINED_DOCUMENT_RELEASE_MS = 1500

type SynchronizationInput = {
  document: DesignDocument
  acknowledge?: (receipt?: PreparationStateReceiptV1 | null) => void
  settled?: () => void
}

export class KernelClient {
  private sourceCanvas = false
  private sourceSnapshotToken?: string
  private diagnosticSession = Math.floor(Math.random() * 1e12)
  private terminalDiagnostics = createRenderDiagnostics({
    enabled: typeof window !== 'undefined' && (window as unknown as {coreDesktop?:{renderDiagnostics?:boolean}}).coreDesktop?.renderDiagnostics === true,
    detail: typeof window !== 'undefined' && (window as unknown as {coreDesktop?:{renderDiagnosticsDetail?:boolean}}).coreDesktop?.renderDiagnosticsDetail === true,
    batchSink: batch=>console.log(PREFIX+JSON.stringify({batch})),
    session: this.diagnosticSession, source: 'main', sink: record => console.log(PREFIX + JSON.stringify(record)),
  })
  private gridMeasurements = new GridMeasurements((event,fields)=>this.terminalDiagnostics.record(event,fields))
  private frameMeasurements = new FrameMeasurements((event, fields) => {
    this.terminalDiagnostics.record(event, fields)
    // The opt-in HUD re-narrows each window record to three bounded numbers;
    // measurements only run while the host render-diagnostics switch is on.
    if (event === 'frame-window') publishFrameHudWindow(fields)
  })
  private frameObservers = 0
  private stopFrameObservers?: () => void
  private observeFrames() {
    if (!this.terminalDiagnostics.enabled || typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') return () => {}
    this.frameObservers++
    if (!this.stopFrameObservers) {
      let handle=0
      const frame=(at:number)=>{this.frameMeasurements.raf(at);handle=requestAnimationFrame(frame)}
      const visibility=()=>this.frameMeasurements.visibility(document.visibilityState!=='hidden')
      visibility();handle=requestAnimationFrame(frame)
      const timer=setInterval(()=>this.frameMeasurements.tick(),1000)
      document.addEventListener('visibilitychange',visibility)
      this.stopFrameObservers=()=>{cancelAnimationFrame(handle);clearInterval(timer);document.removeEventListener('visibilitychange',visibility);this.frameMeasurements.reset();clearFrameHud();this.stopFrameObservers=undefined}
    }
    return ()=>{if(--this.frameObservers===0)this.stopFrameObservers?.()}
  }
  private navigationJournal = new NavigationJournal()
  private inputTrace = new NavigationInputTrace(this.navigationJournal, this.terminalDiagnostics, undefined, undefined, (sequence,epoch)=>{if(this.terminalDiagnostics.enabled)this.frameMeasurements.input(sequence,epoch)})
  bindNavigationInput(owner: object) {
    const unbind = bindNavigationInput(owner, this.inputTrace)
    const stopFrames=this.observeFrames()
    const stopGrid=bindCanvasGrid(owner,fields=>{if(this.terminalDiagnostics.enabled)this.gridMeasurements.record(fields)})
    return () => { unbind(); stopGrid(); stopFrames(); this.inputTrace.reset() }
  }
  /** Explicit diagnostic control only. No per-frame IPC, readback or GPU
   * fence. Worker and main clocks must be aligned by their timeOrigin. */
  async navigationCapture(action: 'start' | 'stop' | 'snapshot', options?: { capacity?: number; durationMs?: number }) {
    if (action !== 'start' && action !== 'stop' && action !== 'snapshot') throw Error('Invalid navigation diagnostic action')
    const validated = action === 'start' ? validateNavigationJournalOptions(options === undefined ? {} : options) : undefined
    if (this.disposed) throw Error('Renderer disposed')
    this.startWorker()
    if (action === 'start') this.navigationJournal.start(validated)
    if (action === 'stop') this.navigationJournal.stop(1)
    try {
      const response = await this.request({ command: 'navigation-diagnostic', action, options: validated }) as KernelResult & { navigationDiagnostic?: ReturnType<NavigationJournal['report']> }
      return { main: this.navigationJournal.report(), worker: response.navigationDiagnostic,
        semantics: 'CPU events only; align timeOrigin + at. Stage 7 is immediately post-submit, not GPU completion/scanout. Compile sequence is independent of request IDs.' }
    } catch (error) { this.navigationJournal.stop(4); throw error }
  }

  recordViewportDiagnostic(fields: Record<string,number|boolean>) { if(this.terminalDiagnostics.detail)this.terminalDiagnostics.record('viewport-state',fields) }
  traceMainThread<T>(stage:number,work:()=>T):T {
    if(!this.terminalDiagnostics.detail)return work()
    const started=performance.now()
    try{return work()}finally{this.terminalDiagnostics.record('cpu-stage',{cpuStageCode:stage,cpuPhase:2,cpuDurationMs:Math.min(120000,performance.now()-started)})}
  }
  onPresentation?: (stats: Record<string, unknown>) => void
  presentationInputOwner?:string
  // Never create a worker, displace an existing render, or retain a request
  // for speculative work. Posting failure leaves normal validation in charge.
  prepareStretch(geometry: string) {
    if (!this.worker || this.disposed || this.terminalError || this.closeNativePreparation ||
        this.pending.size || geometry.length > MAX_STRETCH_HINT_UNITS) return
    // The outline cache belongs to the WASM instance that applies the patch.
    const target = this.preparationWorker ?? this.worker
    try { target.postMessage({ command: 'prepare-stretch', geometry }) } catch { /* worker retiring */ }
  }
  private readonly frameSender = new ResidentFrameSender()
  private workerCamera?: ReturnType<typeof newWorkerCamera>
  private presentationAttached = false
  private presentationElement?: WeakRef<HTMLCanvasElement>
  // Only the on-demand diagnostics poll may consult layout. Do not wake
  // a parked thumbnail worker to inspect the foreground canvas.
  get displaysActiveCanvas() {
    const element = this.presentationElement?.deref()
    return this.presentationAttached && !this.disposed && !!element?.isConnected &&
      !element.closest('[hidden],[aria-hidden="true"] .canvas') && (element.checkVisibility?.() ?? true)
  }
  attachPresentation(canvas: OffscreenCanvas, atomic=false, element?: HTMLCanvasElement) {
    if (this.disposed) return
    const blocked = this.ensureWorker()
    if (blocked || !this.worker) {
      this.onPresentation?.({ error: blocked?.message || 'GPU 显示线程不可用' })
      return
    }
    this.presentationAttached = true
    this.presentationElement = element && new WeakRef(element)
    this.frameSender.clear()
    this.workerCamera = newWorkerCamera(atomic, currentTileSchedulePolicy().displayFrequencyHz)
    this.worker.postMessage({ command: 'display-attach', canvas, atomic,
      ...(this.workerCamera ? { cameraBuffer: this.workerCamera.buffer } : {}), executionPolicy: renderExecutionPolicy, ...(gpuColdStartPrograms ? { coldStartPrograms: true } : {}), ...coldStartHoldFields, documentMemoryBytes: documentCapacity().memoryBytes }, [canvas])
  }
  acceptPresentation(token:number|undefined,accepted=true) {
    if (typeof token !== 'number' || !Number.isSafeInteger(token) || token <= 0) return
    if (this.terminalDiagnostics.enabled) this.frameMeasurements.canvas(token, accepted)
    this.worker?.postMessage({command:'display-accept',token,accepted})
  }
  presentationDiagnosticsEnabled() { return this.terminalDiagnostics.detail }
  present(frame: import('./gpu/resident-presenter').ResidentFrame) {
    if (frame.terminalQuality && this.terminalDiagnostics.detail) frame = { ...frame, terminalQuality: { ...frame.terminalQuality,
      documentRevision: this.documentRevision, generation: this.previewEpochs.canvas, fillGeneration: this.tileFillEpoch } }
    const sequence = ++this.displaySequence
    const input = this.inputTrace.correlation(frame.view)
    this.terminalDiagnostics.record('camera-request',{...input,sequence,x:frame.view.x,y:frame.view.y,zoom:frame.view.zoom,width:frame.width,height:frame.height})
    if (this.navigationJournal.recording) this.navigationJournal.record(2, { ...input, sequence, x: frame.view.x, y: frame.view.y, zoom: frame.view.zoom })
    if(this.terminalDiagnostics.enabled)this.frameMeasurements.request(sequence,frame.view,input)
    publishWorkerPan(this.workerCamera, frame)
    if (this.worker) this.frameSender.post(this.worker, sequence, {
      ...frame, diagnosticSequence: this.terminalDiagnostics.enabled ? sequence : undefined,
    })
  }
  async pickSource(token:string,query:import('../source-hover-detail').SourceHitQuery){
    const reply=await this.request({command:'source-hit',token,query})
    return reply.sourceHit??undefined
  }
  async readContentPixel(u:number,v:number,expected?:import('./resident-presentation').ResidentAcknowledgement){const result=await this.request({command:'display-read-pixel',u,v,expected});if(!result.contentPixel)throw Error('Missing document sample');return result.contentPixel}
  async copyNavigationTile(id: number, consume: (bitmap: ImageBitmap) => void) {
    const pending=this.request({command:'display-navigation-tile', tile:id}), owner=this.worker
    const result = await pending
    try {
      if (!result.bitmap || !result.navigationToken) throw Error('Missing navigation tile')
      consume(result.bitmap)
    } finally {
      result.bitmap?.close()
      if (result.navigationToken) owner?.postMessage({command:'display-navigation-release', token:result.navigationToken})
    }
  }
  async captureContentBitmap(){const result=await this.request({command:'display-capture-content'});if(!result.bitmap||!result.contentFrame)throw Error('Missing document snapshot');return{bitmap:result.bitmap,frame:result.contentFrame}}
  releasePresented(ids: number[]) {
    if (!ids.length) return
    this.frameSender.clear()
    this.worker?.postMessage({ command: 'display-release', ids })
  }
  moveResidentInteraction(slot:number,transforms:Record<string,import('../model').Matrix>,input:import('./interaction-layers').InteractionInput,terminal=false,promoteStandby=false) {
    // Resident interaction poses mutate transforms inside the worker's
    // interaction lane without changing `this.interactionSnapshot`. Mark the
    // lane dirty so a subsequent render with the same base snapshot resyncs.
    this.interactionPoseMutated = true
    this.worker?.postMessage({command:'interaction-pose',slot,transforms,input:{...input,owner:this.presentationInputOwner},...(terminal?{terminal:true}:{}),
      ...(promoteStandby ? { promoteStandby: true } : {})})
  }
  settleResidentInteraction(slot:number,sequence:number){this.worker?.postMessage({command:'interaction-settle',slot,sequence,owner:this.presentationInputOwner})}
  stopResidentInteraction(slot:number) {this.worker?.postMessage({command:'interaction-pose-stop',slot})}
  async importPresentation(tile: {bitmap?:ImageBitmap;bytes:Uint8Array;width:number;height:number}):Promise<number> {
    const ownedBitmap = !tile.bitmap
    const bitmap = tile.bitmap || await createImageBitmap(rgba8ImageData(tile.bytes, tile.width, tile.height))
    let transferred = false
    try {
      const request = this.request({ command: 'display-import', bitmap }, undefined, [bitmap])
      transferred = true
      const result = await request
      if (!result.gpuTile) throw Error('Missing imported display texture')
      tile.bitmap = undefined
      return result.gpuTile
    } catch (error) {
      if (ownedBitmap && !transferred) {
        try { bitmap.close() } catch { /* ignore */ }
      }
      throw error
    }
  }
  private worker?: Worker
  /** Set once this worker announced GPU program construction. From then on the
   * client never ends it abruptly on a cold-start host, only asks it to quiesce
   * and end itself once its builds settle (see reset). */
  private workerBuildsPrograms = false
  private preparationWorker?: Worker
  /** Lazily initialized ONLY when multi-tile CPU rendering runs on multi-core hosts.
   * Default WebGPU/WebGL2 sessions never instantiate pool workers. */
  private cpuTilePool?: CpuTileWorkerPool
  private closeNativePreparation?: () => void
  private nativePreparationFailed = false
  private serializeNative?: (value: unknown) => Promise<string>
  private nativeSubmission: Promise<void> = Promise.resolve()
  private nativeSubmissionIdle = true
  private previewEpochs = { canvas: 0, interaction: 0 }
  private tileFillEpoch = 0
  private next = 0
  private displaySequence = 0
  private disposed = false
  private resetTimestamps: number[] = []
  private consecutiveResets = 0
  private nextRestartAt = 0
  private terminalError?: Error
  private readonly maxConsecutiveResets: number
  private readonly resetWindowMs: number
  private readonly resetBackoffBaseMs: number
  private readonly resetBackoffMaxMs: number
  /** Auxiliary preview surfaces narrow scheduling: they never queue for a
   * GPU holder slot and instead fail fast to the exact CPU reference path.
   * This preserves the host-owned page limit and never widens it. */
  private readonly gpuContention: 'queue' | 'fallback'
  /** Fallback-mode auxiliary clients only start their worker once a GPU slot
   * is actually granted, so a busy page never pays for a throwaway worker. */
  private readonly deferWorker: boolean
  private readonly cpuOnly: boolean
  /** Patch-damage sink. Assigned by the surface that owns this client; fires
   * before any tile message of the same request so residents can be evicted
   * before replacements arrive. */
  onDamage?: (damage: TileDamage) => void
  private gpuPermit: 'none' | 'pending' | 'held' = 'none'
  private gpuPermitWaiter?: GpuPermitWaiter
  private unsubmittedGpuPermit?: { users: number }
  private parkingGpu?: Promise<void>
  private authoredPreparation = new AuthoredPreparationBinding<DesignDocument>()
  // Separate from cancellable presentation promises: accepted mutations still
  // need acknowledgments (and possibly fallback input) after preview cancellation.
  private synchronizationInputs = new Map<number, SynchronizationInput & { nativeSource?: string }>()
  private documentSnapshot?: DesignDocument
  private documentRevision = 0
  private interactionSnapshot?: DesignDocument
  private interactionPoseMutated = false
  private interactionScope = 0
  private interactionRevision = 0
  private cancelledPreviewIds = new Set<number>()
  private pending = new Map<
    number,
    {
      resolve: (v: KernelResult) => void
      reject: (e: Error) => void
      timer?: ReturnType<typeof setTimeout>
      sourceWork?: boolean
      nativeSource?: string
      started: number
      progress?: (tile: TileResult) => void
      preview: boolean
      rasterProgress?: number
      workProgress?: number
      /** Set while the worker is constructing this preview's GPU programs. */
      gpuBuild?: number
      gpuBuildDeadline?: number
      channel: 'canvas' | 'interaction'
    }
  >()
  private readonly hostFonts = wasmHostFontSource()
  private readonly stopMemoryPressure?: () => void
  private readonly stopTileSchedule?: () => void
  constructor(options?: {
    maxConsecutiveResets?: number
    resetWindowMs?: number
    resetBackoffBaseMs?: number
    resetBackoffMaxMs?: number
    gpuContention?: 'queue' | 'fallback'
    cpuOnly?: boolean
  }) {
    this.gpuContention = options?.gpuContention === 'fallback' ? 'fallback' : 'queue'
    this.deferWorker = this.gpuContention === 'fallback'
    this.cpuOnly = options?.cpuOnly === true
    const finite = (value: number | undefined, fallback: number) => value !== undefined && Number.isFinite(value) ? value : fallback
    this.maxConsecutiveResets = Math.max(1, Math.trunc(finite(options?.maxConsecutiveResets, 5)))
    this.resetWindowMs = Math.max(100, Math.trunc(finite(options?.resetWindowMs, 10_000)))
    this.resetBackoffBaseMs = Math.max(0, Math.trunc(finite(options?.resetBackoffBaseMs, 150)))
    this.resetBackoffMaxMs = Math.max(this.resetBackoffBaseMs, Math.trunc(finite(options?.resetBackoffMaxMs, 2_000)))
    activeClients.add(this)
    if (!this.deferWorker) this.startWorker()
    this.stopTileSchedule = subscribeTileSchedulePolicy(policy => {
      if (!this.disposed) this.worker?.postMessage({ command: 'display-frequency', hz: policy.displayFrequencyHz })
    })
    this.stopMemoryPressure = subscribeDesktopMemoryPressure(desktopHost?.memory, () => {
      this.releaseRetainedDocument()
      clearVerifiedBundledFontCache()
      clearBundledKernelFontCache()
    })
  }
  get fatalError(): Error | undefined {
    return this.terminalError
  }
  private ensureWorker(): Error | undefined {
    if (this.disposed) return new Error('渲染器已关闭')
    if (this.terminalError) return this.terminalError
    if (this.worker) return undefined
    const remainingMs = this.nextRestartAt - Date.now()
    if (remainingMs > 0) {
      return Object.assign(new Error('渲染线程恢复冷却中，请稍后重试'), {
        code: 'KERNEL_RESTART_BACKOFF',
        retryAfterMs: remainingMs,
      })
    }
    this.startWorker()
    if (!this.worker) {
      return this.terminalError ?? new Error('渲染线程未就绪')
    }
    return undefined
  }
  private startWorker() {
    if (this.worker || this.disposed || this.terminalError) return
    if (this.nextRestartAt > Date.now()) return
    let lastBuildPulse = 0
    const worker = new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' })
    this.worker = worker
    this.workerBuildsPrograms = false
    if (this.terminalDiagnostics.enabled) worker.postMessage({command:'terminal-diagnostics',session:this.diagnosticSession,detail:this.terminalDiagnostics.detail})
    const initialHz = currentTileSchedulePolicy().displayFrequencyHz
    if (initialHz !== undefined) worker.postMessage({ command: 'display-frequency', hz: initialHz })
    const certifiedSha = certifiedKernelModuleSha256()
    shareCompiledKernelWithWorker(worker)
    if (desktopHost?.preparation && !this.nativePreparationFailed) {
      const channel = new MessageChannel()
      const native = connectNativePreparation(desktopHost.preparation, channel.port1, error => {
        if (this.worker === worker) {
          this.nativePreparationFailed = true
          this.closeNativePreparation?.()
          this.closeNativePreparation = undefined
          this.serializeNative = undefined
          this.reset(error, 3)
        }
      }, fields => this.terminalDiagnostics.record('preparation', fields), {
        interactivePorts: !this.cpuOnly,
        takeDocumentSource: id => {
          if (this.worker !== worker) return
          const capture = this.synchronizationInputs.get(id)
          const owner = capture?.nativeSource !== undefined ? capture : this.pending.get(id)
          if (!owner) return
          const source = owner.nativeSource
          owner.nativeSource = undefined
          return source
        },
      })
      this.closeNativePreparation = native.close
      this.serializeNative = native.serialize
      worker.postMessage({ command: 'prepare-port', port: channel.port2, hostFonts: true, documentMemoryBytes: documentCapacity().memoryBytes }, [channel.port2])
    } else if (!this.cpuOnly && allowsResidentSdr(renderExecutionPolicy) &&
      typeof navigator !== 'undefined' && !!navigator.gpu && import.meta.env.VITE_DESIGN_PREPARATION_WORKER !== '0') {
      const preparation = new Worker(new URL('./preparation-worker.ts', import.meta.url), { type: 'module' })
      this.preparationWorker = preparation
      const channel = new MessageChannel()
      if (certifiedSha) postKernelModuleShare(preparation, kernelModuleShareDescriptor(), certifiedSha)
      const wasmModule = certifiedSha ? undefined : compiledKernelModule()
      preparation.postMessage({ port: channel.port1, memoryBytes: documentCapacity().memoryBytes, ...(wasmModule ? { wasmModule } : {}) }, [channel.port1])
      worker.postMessage({ command: 'prepare-port', port: channel.port2, documentMemoryBytes: documentCapacity().memoryBytes }, [channel.port2])
      preparation.onerror = event => { if (this.preparationWorker === preparation) this.reset(new Error(event.message || 'CPU 准备线程失败'), 3) }
      preparation.onmessageerror = () => { if (this.preparationWorker === preparation) this.reset(new Error('CPU 准备线程消息解码失败'), 3) }
    }
    worker.onmessage = (e) => {
      if(e.data.renderDiagnostics) {
        if(this.terminalDiagnostics.enabled && this.worker===worker) {
          const batch=sanitizeBatch(e.data.renderDiagnostics).filter(row=>row.session===this.diagnosticSession)
          if(batch.length)console.log(PREFIX+JSON.stringify({batch}))
        }
        return
      }
      if (e.data.renderDiagnostic) {
        if (this.terminalDiagnostics.enabled && this.worker === worker) {
          const record = sanitizeRecord(e.data.renderDiagnostic)
          if (record && record.session === this.diagnosticSession) console.log(PREFIX + JSON.stringify(record))
        }
        return
      }
      if (this.worker !== worker) {
        e.data.bitmap?.close()
        e.data.presentation?.bitmap?.close()
        return
      }
      if (e.data.documentFallback === true) {
        const captured = this.synchronizationInputs.get(e.data.id)
        const serializer = this.serializeNative
        const hostFonts = wasmWorkerUsesLocalFonts(this.nativePreparationFailed) ? this.hostFonts : undefined
        void (async () => {
          try {
            if (!captured) throw Error('DERIVATION_CAPTURE_RETIRED')
            const document = await serializeDocumentForWorker(captured.document, serializer)
            const localFonts = hostFonts ? await resolveHostFontPayload(document, hostFonts, captured.document) : undefined
            if (this.worker === worker) worker.postMessage({ command: 'document-fallback', id: e.data.id, document, ...(localFonts !== undefined ? { localFonts } : {}) })
          } catch (error) {
            if (this.worker === worker) worker.postMessage({ command: 'document-fallback', id: e.data.id, error: sanitizePreparationTransportError(error).message })
          }
        })()
        return
      }
      if (e.data.documentSynchronized === true) {
        // Actual completed native/WASM adoption is forward progress. Large
        // source parsing must not spend the subsequent raster watchdog too.
        this.renewPreviewWatchdogs()
        const captured = this.synchronizationInputs.get(e.data.id)
        captured?.acknowledge?.(e.data.stateReceipt)
        captured?.settled?.()
        this.synchronizationInputs.delete(e.data.id)
        return
      }
      if (e.data.error) {
        const captured = this.synchronizationInputs.get(e.data.id)
        // A cancelled visual promise no longer observes worker errors. A failed
        // accepted replica mutation must still invalidate its submission base.
        if (captured?.settled && this.documentSnapshot === captured.document) {
          this.documentSnapshot = undefined
          this.authoredPreparation.invalidate()
        }
        captured?.settled?.()
        this.synchronizationInputs.delete(e.data.id)
      }
      if (e.data.presentation) {
        const stats=e.data.presentation, presented=stats.presented
        if(this.terminalDiagnostics.enabled && presented?.view && Number.isSafeInteger(stats.diagnosticSequence) && typeof stats.submittedEpoch==='number')
          this.frameMeasurements.submit(stats.diagnosticSequence,presented.view,presented.dpr,stats.submittedEpoch,stats.queueDoneEpoch,presented.presentationToken)
        if (this.navigationJournal.recording && typeof e.data.presentation.compositorFrames === 'number')
          this.navigationJournal.record(9, { frames: e.data.presentation.compositorFrames })
        if (e.data.presentation.residentSample) recordRenderProfile('拖动中间帧', e.data.presentation.residentSample)
        if(this.onPresentation)this.onPresentation(e.data.presentation)
        else {stats.bitmap?.close();if(stats.bitmap)this.acceptPresentation(presented?.presentationToken,false)}
        return
      }
      if (e.data.damage !== undefined) {
        // Document-patch damage is posted before the request's tiles so the
        // owning surface can evict stale residents first.
        try {
          if (e.data.channel !== 'interaction') {
            recordDamage(e.data.damage as TileDamage)
            this.onDamage?.(e.data.damage as TileDamage)
          }
        } catch {
          /* A throwing sink must not take the worker down. */
        }
        return
      }
      // A live asynchronous build may belong to device startup or to a
      // later on-demand pipeline. Stale owners cannot extend a new request.
      if (e.data.gpuBuildPulse !== undefined) {
        const { id, gpuBuildPulse: pulse } = e.data
        const owner = this.pending.get(id)
        if (gpuColdStartHoldMs !== undefined && gpuColdStartFallbackMs !== undefined &&
            owner?.preview && !owner.sourceWork && Number.isSafeInteger(pulse) && pulse > lastBuildPulse) {
          lastBuildPulse = pulse
          owner.gpuBuildDeadline ??= performance.now() + gpuColdStartHoldMs
          this.renewPreviewWatchdogs(id)
        }
        return
      }
      // Announced before every device creation, for any request: the worker may
      // hold GPU programs from here on, whatever becomes of that request.
      if (e.data.gpuBuild !== undefined) this.workerBuildsPrograms = true
      const p = this.pending.get(e.data.id)
      if (!p) {
        this.terminalDiagnostics.record('stale-drop',{requestId:e.data.id,reasonCode:1})
        if(e.data.navigationToken)worker.postMessage({command:'display-navigation-release',token:e.data.navigationToken})
        if (e.data.gpuTile || e.data.tile?.gpuTile) this.releasePresented([e.data.gpuTile || e.data.tile.gpuTile])
        e.data.bitmap?.close()
        e.data.tileBitmap?.close()
        // One-shot liveness renewal when a client-cancelled predecessor exits
        // the serialized worker queue so the queued replacement keeps its full
        // silence window; duplicate or unknown IDs never renew.
        const terminalReply = !e.data.tile && e.data.gpuBuild === undefined &&
          e.data.rasterProgress === undefined && e.data.workProgress === undefined &&
          (e.data.error !== undefined || e.data.buffer !== undefined || e.data.backend !== undefined)
        if (terminalReply && this.cancelledPreviewIds.delete(e.data.id)) {
          this.renewPreviewWatchdogs()
        }
        return
      }
      if (e.data.gpuBuild !== undefined) {
        // The worker is about to construct this preview's GPU programs. A cold
        // program cache can take minutes on Windows, so a host launch budget
        // bounds that wait; it ends at the first proof below that the programs exist.
        const sequence=e.data.gpuBuild
        if(p.preview&&!p.sourceWork&&gpuColdStartFallbackMs!==undefined&&Number.isSafeInteger(sequence)&&sequence>(p.gpuBuild??0)){
          p.gpuBuild=sequence
          // Repeated announcements and pulses may renew silence, never the deadline.
          if (gpuColdStartHoldMs !== undefined) p.gpuBuildDeadline ??= performance.now() + gpuColdStartHoldMs
          this.renewPreviewWatchdogs()
        }
        return
      }
      if (e.data.rasterProgress !== undefined) {
        const sequence=e.data.rasterProgress
        if(p.preview && Number.isSafeInteger(sequence) && sequence>(p.rasterProgress||0) && sequence<=524288){
          p.rasterProgress=sequence
          p.gpuBuild=undefined
          this.renewPreviewWatchdogs()
        }
        return // Internal completed regions are not publishable viewport tiles.
      }
      if(e.data.workProgress!==undefined){
        const sequence=e.data.workProgress,stage=e.data.workStage,draws=e.data.drawCalls
        if(p.preview&&Number.isSafeInteger(sequence)&&sequence>(p.workProgress??0)&&
          (stage===1||stage===2&&Number.isSafeInteger(draws)&&draws>0)){
          p.workProgress=sequence;p.gpuBuild=undefined;this.renewPreviewWatchdogs()
        }
        return // Compiler completion / submitted work is liveness, not pixels.
      }
      if (this.navigationJournal.recording && (e.data.tile || e.data.gpuTile || (e.data.backend && typeof e.data.milliseconds === 'number')))
        this.navigationJournal.record(8, { requestId: e.data.id, compileMs: e.data.tile?.compileMs ?? e.data.compileMs,
          graphMs: e.data.tile?.graphMs ?? e.data.graphMs, finishMs: e.data.tile?.finishMs ?? e.data.finishMs })
      if (e.data.tile) {
        if (this.terminalDiagnostics.enabled) this.terminalDiagnostics.record('tile',{...sanitizeRecordFields(e.data.tile),requestId:e.data.id})
        recordRenderProfile(e.data.tile.prefetch ? '预取瓦片' : '可见瓦片', e.data.tile)
        p.gpuBuild=undefined
        this.renewPreviewWatchdogs()
        try {
          p.progress?.({
            ...e.data.tile,
            bytes: e.data.buffer ? new Uint8Array(e.data.buffer) : new Uint8Array(0),
            bitmap: e.data.tileBitmap,
            linear: e.data.linearBuffer ? new Float32Array(e.data.linearBuffer) : undefined,
          })
        } catch (error) {
          if (!(error instanceof HandledTileDeliveryError)) {
            e.data.tileBitmap?.close()
            if(e.data.tile?.gpuTile)this.releasePresented([e.data.tile.gpuTile])
          }
          clearTimeout(p.timer)
          this.pending.delete(e.data.id)
          p.reject(error instanceof Error ? error : new Error(String(error)))
          this.cancelPreview()
        }
        return
      }
      if (this.terminalDiagnostics.enabled) this.terminalDiagnostics.record(e.data.error ? 'error' : 'result',{...sanitizeRecordFields(e.data),requestId:e.data.id,reasonCode:renderResultReason(e.data.error),milliseconds:performance.now()-p.started})
      clearTimeout(p.timer)
      this.pending.delete(e.data.id)
      if (e.data.error) {
        const error = markRenderFailure(renderErrorWithBudget(e.data.error, undefined, e.data.budgetDiagnostic), {
          failureCategory: e.data.failureCategory, failureCode: e.data.failureCode, failureStage: e.data.failureStage,
        })
        const budget = renderBudgetDiagnostic(error)
        // Capture allocation rejection even if a caller recovers from it.
        // The journal itself stays opt-in and stores only validated scalars.
        if (budget) recordRenderDiagnostic({ kind: 'error', errorCode: 'budget', ...budget })
        p.reject(error)
      } else {
        // A successful round trip proves the current worker recovered; only
        // consecutive failures within the reset window can trip the breaker.
        this.consecutiveResets = 0
        this.resetTimestamps.length = 0
        this.nextRestartAt = 0
        if (e.data.gpuMemory === undefined && typeof e.data.compileMs === 'number')
          recordRenderProfile(p.channel === 'interaction' ? '交互准备' : '渲染请求', e.data, performance.now() - p.started)
        // Control-command replies (gpuMemory) carry no render accounting;
        // leave the last real sample in place for subscribers.
        if (!('sourceHit' in e.data) && e.data.gpuMemory === undefined && e.data.contentFrame === undefined)
          publishRendererMemory({
            backend: e.data.backend,
            workingTextureBytes: e.data.workingTextureBytes,
            peakTextureBytes: e.data.peakTextureBytes,
            finishTransientBytes: e.data.finishTransientBytes,
            tileCacheBytes: e.data.tileCacheBytes,
          })
        p.resolve({
          ...e.data,
          roundTripMs: performance.now() - p.started,
          bytes: new Uint8Array(e.data.buffer),
          linear: e.data.linearBuffer ? new Float32Array(e.data.linearBuffer) : undefined,
          stats: e.data.stats,
          milliseconds: e.data.milliseconds,
        })
      }
    }
    worker.onerror = (e) => {
      if (this.worker === worker) this.reset(new Error(e.message || '渲染线程失败'), 2)
    }
    worker.onmessageerror = () => {
      if (this.worker === worker) this.reset(new Error('渲染线程消息解码失败'), 2)
    }
  }
  private reset(error: Error, resetCode = 0) {
    this.frameMeasurements.reset();this.gridMeasurements.close()
    this.terminalDiagnostics.record('error',{reasonCode:this.disposed?3:2,renderResetCode:this.disposed?5:resetCode,...renderFailureFields(error)})
    this.navigationJournal.stop(/device lost|GPU device|设备已丢失/i.test(error.message) ? 5 : 4)
    let enteredResetLoop = false
    if (!this.disposed && !this.terminalError) {
      const now = Date.now()
      this.resetTimestamps = this.resetTimestamps.filter(ts => now - ts <= this.resetWindowMs)
      this.resetTimestamps.push(now)
      this.consecutiveResets++
      if (this.consecutiveResets >= this.maxConsecutiveResets && this.resetTimestamps.length >= this.maxConsecutiveResets) {
        this.terminalError = Object.assign(
          new Error('渲染线程连续异常重置，已停止自动重启，请重新加载页面'),
          { code: 'KERNEL_RESET_LOOP' },
        )
        enteredResetLoop = true
        this.nextRestartAt = Number.POSITIVE_INFINITY
      } else if (this.consecutiveResets >= 2 && this.resetBackoffBaseMs > 0) {
        const delayMs = Math.min(this.resetBackoffMaxMs, this.resetBackoffBaseMs * (2 ** (this.consecutiveResets - 2)))
        this.nextRestartAt = now + delayMs
      }
    }
    if (!this.disposed) {
      if (enteredResetLoop && this.terminalError) {
        recordLocalError('render', this.terminalError, 'KERNEL_RESET_LOOP')
      } else if (resetCode === 2 || resetCode === 3 ||
        /device lost|GPU device|设备已丢失|unreachable|out of memory|stack overflow/i.test(error.message)) {
        const fallbackCode = /device lost|GPU device|设备已丢失/i.test(error.message)
          ? 'DEVICE_LOST'
          : /out of memory/i.test(error.message)
            ? 'OUT_OF_MEMORY'
            : 'WORKER_CRASHED'
        recordLocalError('render', error, fallbackCode)
      }
    }
    const effectiveError = this.terminalError ?? error
    if(this.presentationAttached&&!this.disposed){
      this.presentationAttached=false
      const prefix = resetCode === 3 && !this.terminalError ? 'PREPARATION_RESET' : 'GPU 显示线程已重置'
      this.onPresentation?.({error:`${prefix}: ${effectiveError.message}`})
    }
    const retiringWorker = this.worker
    this.frameSender.clear()
    this.worker = undefined
    const shouldQuiesce = this.workerBuildsPrograms &&
      (gpuColdStartFallbackMs !== undefined || gpuColdStartPrograms || gpuColdStartReference)
    // A worker that started constructing GPU programs may still be doing so,
    // and a device dropped with builds in flight stalls every later frame on
    // Windows: ask it to finish and end itself, this client closing or not,
    // while retaining its GPU permit until it settles. Any other worker is
    // terminated immediately.
    if (retiringWorker && shouldQuiesce) {
      const release = this.detachGpuPermit(error)
      void retireWorker(retiringWorker, release)
    } else {
      retiringWorker?.terminate()
      this.releaseGpuPermit(error)
    }
    this.preparationWorker?.terminate()
    this.preparationWorker = undefined
    this.cpuTilePool?.reset(error)
    this.cpuTilePool = undefined
    this.closeNativePreparation?.()
    this.closeNativePreparation = undefined
    this.serializeNative = undefined
    this.nativeSubmission = Promise.resolve()
    this.nativeSubmissionIdle = true
    this.authoredPreparation.invalidate()
    for (const captured of this.synchronizationInputs.values()) captured.settled?.()
    this.synchronizationInputs.clear()
    this.documentSnapshot = undefined
    this.interactionSnapshot = undefined
    this.interactionPoseMutated = false
    this.sourceSnapshotToken = undefined
    this.cancelledPreviewIds.clear()
    this.fail(effectiveError)
  }
  private trackCancelledPreview(id: number) {
    if (this.cancelledPreviewIds.size >= 256) {
      const oldest = this.cancelledPreviewIds.values().next().value
      if (oldest !== undefined) this.cancelledPreviewIds.delete(oldest)
    }
    this.cancelledPreviewIds.add(id)
  }
  private renewPreviewWatchdogs(buildOwner?: number) {
    // One worker serializes viewport requests and can yield to interaction.
    // Completed GPU work proves it is alive; a newer queued preview must not
    // destroy its device merely because queue wait exceeded one idle timeout.
    // Silence still has the same 30-second bound. Duplicate/stale subregion
    // messages never renew it, and only complete tiles reach the UI callback.
    // A preview still constructing its GPU programs waits only for the launch
    // cold-start budget, when the host supplied one.
    for(const [id,pending] of this.pending)if(pending.preview&&!pending.sourceWork){
      clearTimeout(pending.timer)
      const silenceMs=previewSilenceMs(pending,gpuColdStartFallbackMs)
      // Use the existing timer so cancellation, completion and retirement
      // cannot leave a second timeout targeting a later request or worker.
      const delay = (pending.gpuBuild !== undefined || id === buildOwner) && pending.gpuBuildDeadline !== undefined
        ? Math.max(0, Math.min(silenceMs, pending.gpuBuildDeadline - performance.now()))
        : silenceMs
      pending.timer=setTimeout(()=>this.reset(new Error(silenceMs===PREVIEW_SILENCE_MS?'画布瓦片预览超时，请重试':'GPU 画布程序准备超时，请重试'), 1),delay)
    }
  }
  /** Acquire the page GPU slot, or return a promise that resolves once a
   * holder releases. Returns undefined when the slot is already held or was
   * granted immediately, so the common path stays fully synchronous. */
  private acquireGpuPermit(signal?: AbortSignal): Promise<void> | undefined {
    if (signal?.aborted) return Promise.reject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
    if (this.parkingGpu) return this.parkingGpu.then(() => this.acquireGpuPermit(signal))
    if (this.disposed) return Promise.reject(new Error('渲染器已关闭'))
    if (this.gpuPermit === 'held') return undefined
    if (this.gpuPermitWaiter) return this.gpuPermitWaiter.join(signal)
    if (activeGpuClients >= MAX_ACTIVE_GPU_CLIENTS) {
      if (this.gpuContention === 'fallback') {
        return Promise.reject(new Error(GPU_CONTENTION_FALLBACK_MESSAGE))
      }
      // Queue a client once, but cancel each request independently. The last
      // cancellation retires the slot immediately, including its timeout.
      const requests = new Set<(error?: Error) => void>()
      const settle = (error?: Error) => {
        if (this.gpuPermitWaiter !== waiter) return
        clearTimeout(timer)
        const index = gpuClientQueue.indexOf(waiter)
        if (index >= 0) gpuClientQueue.splice(index, 1)
        this.gpuPermitWaiter = undefined
        this.gpuPermit = error ? 'none' : 'held'
        if (!error) activeGpuClients++
        for (const finish of requests) finish(error)
        requests.clear()
      }
      const waiter: GpuPermitWaiter = {
        join: signal => new Promise<void>((resolve, reject) => {
          const finish = (error?: Error) => {
            signal?.removeEventListener('abort', onAbort)
            if (error) reject(error)
            else resolve()
          }
          const onAbort = () => {
            if (!requests.delete(finish)) return
            const error = new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
            finish(error)
            if (requests.size === 0) settle(error)
          }
          requests.add(finish)
          signal?.addEventListener('abort', onAbort, { once: true })
        }),
        resolve: () => settle(),
        reject: settle,
      }
      this.gpuPermit = 'pending'
      this.gpuPermitWaiter = waiter
      gpuClientQueue.push(waiter)
      const timer = setTimeout(() => settle(new Error('GPU 显示队列等待超时，请重试')), GPU_PERMIT_QUEUE_TIMEOUT_MS)
      timer.unref?.()
      const pending = waiter.join(signal)
      for (const owner of activeClients) if (owner !== this) {
        const parked = owner.parkIdleGpu()
        if (parked) {
          // A failed park resets its owner and releases that permit.
          void parked.catch(() => undefined)
          break
        }
      }
      return pending
    }
    activeGpuClients++
    if (this.deferWorker) this.unsubmittedGpuPermit = { users: 0 }
    this.gpuPermit = 'held'
    return undefined
  }
  // Auxiliary clients can fail during document preparation before their
  // first worker submission. Release only that generation and only when
  // every concurrent preparation has left without sending a GPU command.
  private submitGpu<T>(submit: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const wait = this.acquireGpuPermit(signal)
    if (!this.deferWorker) return wait ? wait.then(submit) : submit()
    const admitted = () => {
      const permit = this.unsubmittedGpuPermit
      if (!permit) return submit()
      const done = () => {
        if (--permit.users === 0 && permit === this.unsubmittedGpuPermit)
          this.releaseGpuPermit(new Error('GPU request was not submitted'))
      }
      permit.users++
      try { return submit().finally(done) }
      catch (error) { done(); return Promise.reject(error) }
    }
    return wait ? wait.then(admitted) : admitted()
  }
  private parkIdleGpu(): Promise<void> | undefined {
    if (this.unsubmittedGpuPermit?.users || this.presentationAttached || this.disposed || this.parkingGpu || this.gpuPermit !== 'held' || this.pending.size || !this.worker) return
    const operation = this.request({ command: 'park-gpu' }).then(() => {
      this.releaseGpuPermit(new Error('GPU device parked'))
    }, error => {
      this.reset(error instanceof Error ? error : new Error(String(error)))
      throw error
    })
    this.parkingGpu = operation.finally(() => { this.parkingGpu = undefined })
    return this.parkingGpu
  }
  /** Release the page GPU slot on worker reset/dispose and hand it to the next
   * queued client. An acquisition still waiting in the queue is rejected with
   * the reset reason instead. */
  private releaseGpuPermit(closedWith: Error) {
    this.detachGpuPermit(closedWith)?.()
  }
  private detachGpuPermit(closedWith: Error): (() => void) | undefined {
    this.unsubmittedGpuPermit = undefined
    const waiter = this.gpuPermitWaiter
    if (waiter) {
      waiter.reject(closedWith)
      return
    }
    if (this.gpuPermit !== 'held') {
      this.gpuPermit = 'none'
      return
    }
    this.gpuPermit = 'none'
    return () => {
      activeGpuClients--
      const next = gpuClientQueue.shift()
      if (next) {
        if (import.meta.env.DEV) console.debug('[kernel-client] GPU slot handed to the next queued client')
        next.resolve()
      }
    }
  }
  private fail(error: Error) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(error)
    }
    this.pending.clear()
  }
  render(
    document: DesignDocument,
    options: KernelOptions,
    png = false,
    backend: BackendPreference = backendPreference(),
    readback = false,
    referenceGpu = false,
    debug?: {
      disableSolidBatch?: boolean
      pairedDisplayFilters?: boolean
      displayMath?: boolean
      denseImageFields?: boolean
      disableSparseGlass?: boolean
      disableSceneCache?: boolean
      disableExactTileCache?: boolean
      disableCertifiedTileReuse?: boolean
      forceFirstTileBudgetFailure?: boolean
      forcePreviewTiles?: boolean
    },
    progress?: (tile: TileResult) => void,
    signal?: AbortSignal,
  ): Promise<KernelResult> {
    if (this.disposed) return Promise.reject(new Error('渲染器已关闭'))
    if(this.sourceCanvas)return Promise.reject(Error('Source canvas requires its native snapshot renderer'))
    // Owner cancellation is only a transient presentation contract. Never
    // change exact/export/readback lifetime because an optional signal fires.
    if (options.renderIntent !== 'preview' || (!options.livePreview && !options.tileViewport) || png || readback || options.exportFormat || options.exportRegion || options.pixelPreview) signal = undefined
    // File pixels must not depend on editor/backend preference or device DPR.
    backend = effectiveBackend(renderExecutionPolicy, backend, png)
    const diagnosticOperation = operationCorrelation(document)
    const channel = options.interactionChannel ? 'interaction' : 'canvas'
    const previewEpoch = this.previewEpochs[channel], tileEpoch = this.tileFillEpoch, interactionScope = this.interactionScope
    const cancelled = () => signal?.aborted || ((!!options.tileViewport || options.livePreview === true) && this.previewEpochs[channel] !== previewEpoch) ||
      (channel === 'canvas' && !!options.tileViewport && this.tileFillEpoch !== tileEpoch) ||
      (channel === 'interaction' && this.interactionScope !== interactionScope)
    // Check the experiment before inspecting the document. Exact output,
    // GPU and single-tile requests always use the primary worker.
    const cpuPoolWorkers =
      backend === 'cpu' &&
      !png &&
      !readback &&
      !options.exportFormat &&
      !options.exportRegion &&
      !options.pixelPreview &&
      !options.interactionChannel &&
      Array.isArray(options.tileViewport) &&
      options.tileViewport.length > 1 &&
      isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_CPU_TILE_POOL') &&
      cpuTilePoolDocumentEligible(document) &&
      typeof Worker !== 'undefined'
        ? selectCpuTileWorkerCount({
            hardwareConcurrency: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 1,
            hostCap: desktopHost?.renderPolicy?.cpuTileWorkers,
            enabled: true,
          })
        : 1
    const poolTiles = Array.isArray(options.tileViewport) ? options.tileViewport : undefined
    const wantsCpuPool = cpuPoolWorkers > 1 && poolTiles !== undefined
    const readyPoolWorkers = this.cpuTilePool?.readyWorkerCountFor(document) ?? 0
    // A warm primary worker already owns the first-frame pixels (startup
    // preview/whole-frame sync). Let it finish this batch at single-worker
    // latency while the pool warms in the background; subsequent pans reuse
    // the warmed pool once at least two workers are ready.
    const deferPoolToPrimary = wantsCpuPool &&
      this.worker !== undefined &&
      this.documentSnapshot === document &&
      this.pending.size === 0 &&
      readyPoolWorkers < Math.min(2, cpuPoolWorkers)
    if (wantsCpuPool && !deferPoolToPrimary && poolTiles) {
      const pool = this.ensureCpuTilePool(cpuPoolWorkers)
      const rasterProfile =
        options.rasterProfile ||
        figmaExportPngProfile(document, options, false) ||
        document.rasterProfile ||
        (document.colorManagement ? 'figma' : 'analytic')
      const hostFonts = this.hostFonts
      const serializer = this.serializeNative
      return pool.renderTiles({
        document,
        serializeDocument: async (doc) => serializeDocumentForWorker(doc, serializer),
        resolveLocalFonts: hostFonts ? (serialized, doc) => resolveHostFontPayload(serialized, hostFonts, doc) : undefined,
        options: { ...options, rasterProfile },
        tiles: poolTiles,
        progress,
        signal,
        cancelled,
      })
    }
    // A GPU-capable request may initialize a worker-held device; wait for a
    // page GPU slot first. CPU-only requests never queue, and the
    // immediately-granted path stays synchronous so message order (and thus
    // document revisions) is preserved exactly as before.
    const submit = (): Promise<KernelResult> => {
      if (this.disposed) return Promise.reject(new Error('渲染器已关闭'))
      if (cancelled()) return Promise.reject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
      this.startWorker()
      const worker = this.worker, nativeSerializer = this.serializeNative
      const prepare = async () => {
        if (this.disposed || this.worker !== worker) throw new Error('渲染器已关闭')
        if (cancelled()) throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
        // Editor documents are immutable snapshots. Camera changes reuse the same
        // snapshot; edits/undo replace it. Revision checks prevent stale worker reads.
        const start = performance.now()
        let serialized: string | undefined
        let localFonts: string | undefined
        let patch: string | undefined
        let bitmapRotation = false
        let transformOnly = false
        let deriveFrom: PreparationStateReceiptV1 | undefined
        let derivedTransforms:Record<string,import('../model').Matrix>|undefined
        let patchBaseReceipt: PreparationStateReceiptV1 | undefined
        let acknowledge: ((receipt?: PreparationStateReceiptV1 | null) => void) | undefined
        const interaction = options.interactionChannel === true
        const snapshot = interaction ? this.interactionSnapshot : this.documentSnapshot
        const baseDocumentRevision = interaction ? this.interactionRevision : this.documentRevision
        const interactionDirty = interaction && this.interactionPoseMutated
        if (document !== snapshot || interactionDirty) {
          // Capture predecessor authority before invalidating for this pending
          // mutation. No ACK from an older epoch may resurrect the old object.
          const beforeReceipt = !interaction && snapshot ? this.authoredPreparation.receiptFor(snapshot) : undefined
          if (!interaction) this.authoredPreparation.invalidate()
          deriveFrom = interaction ? this.authoredPreparation.receiptFor(document) : undefined
          if(interaction&&!deriveFrom){
            const source=interactionDocumentSource(document) ?? poseOrigin(document)
            if(source && Object.keys(source.transforms).length<=MAX_LIVE_SELECTION){
              deriveFrom=this.authoredPreparation.receiptFor(source.document)
              if(deriveFrom)derivedTransforms=source.transforms
            }
          }
          // Preserve synchronous submission for the local JSON codec. In
          // particular the next camera call must see the published revision.
          const encode = () => serializeDocumentForWorker(document, nativeSerializer)
          if (deriveFrom) { /* Empty derivation carries no authored JSON or patch. */ }
          else if (snapshot?.id === document.id && !interactionDirty) {
            const transition = beforeReceipt ? prepareAuthoredPatchTransition(snapshot, document) : { patch: documentPatch(snapshot, document), canAcknowledge: false }
            if (!interaction && !png && !readback && options.renderIntent === 'canvas' && !transition.canAcknowledge)
              omitUnchangedPreviewPages(snapshot, document, transition.patch)
            // Workset adoption/replacement already sends every node and new
            // page structure. A bulk patch cannot renew a property-patch
            // receipt, leaving later gestures to serialize this same graph.
            // Full synchronization establishes actual native source authority
            // once; any partial edit/append keeps the incremental path.
            const completeNativeWorkset = !!nativeSerializer && !interaction && Object.hasOwn(transition.patch.fields, 'pages') &&
              hasAnyDocumentNode(document) &&
              allDocumentNodeIds(snapshot, id => Object.hasOwn(transition.patch.nodes, id)) &&
              allDocumentNodeIds(document, id => !!transition.patch.nodes[id])
            if (completeNativeWorkset) {
              const encoded = encode()
              serialized = typeof encoded === 'string' ? encoded : await encoded
            }
            else {
              const bitmap = !interaction && options.renderIntent==='canvas' && options.tileViewport?.length===0 &&
                !png && !readback && bitmapRotationPatch(snapshot, transition.patch)
              bitmapRotation = !!bitmap
              const compact = !bitmap && !!beforeReceipt && transition.canAcknowledge &&
                !png && !readback && !options.exportFormat && !options.exportRegion && !options.pixelPreview &&
                (options.renderIntent === 'canvas' || options.synchronizeCanvasOnly === true) &&
                compactTransformWire(snapshot, transition.patch)
              transformOnly = !!compact
              // Small certified leaf writes use the same JSON codec without
              // waiting for the native serializer's separate IPC turn.
              const inlineHistory = import.meta.env.VITE_DESIGN_NATIVE_HISTORY_INLINE_PATCH !== '0' &&
                options.synchronizeCanvasOnly === true &&
                (transition.canAcknowledge ||
                  (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
                    supportsExactTransformPatch(snapshot, transition.patch)))
              const leafAppendPatch = supportsExactLeafAppendPatch(snapshot, transition.patch)
              const inlineRelease = import.meta.env.VITE_DESIGN_NATIVE_LEAF_RELEASE_INLINE_PATCH !== '0' &&
                !png && !readback && !options.exportFormat && !options.exportRegion && !options.pixelPreview &&
                (options.renderIntent === 'preview' || options.renderIntent === 'canvas') &&
                (supportsExactTransformPatch(snapshot,transition.patch) || leafAppendPatch)
              const patchEntries = Object.values(transition.patch.nodes)
              const smallInlineNodes = patchEntries.length >= 1 && patchEntries.length <= MAX_LIVE_SELECTION &&
                patchEntries.every(n => !!n && (!n.network || n.network.vertices.length <= 256) &&
                  (!n.vectorGeometry || (n.vectorGeometry.fill.length <= 256 &&
                    (!n.vectorGeometry.stroke || n.vectorGeometry.stroke.length <= 256))))
              const inline = !compact && !interaction && !!nativeSerializer &&
                ((smallInlineNodes && (inlineHistory || inlineRelease)) || (leafAppendPatch && inlineRelease))
                ? JSON.stringify(transition.patch) : undefined
              const encodedPatch = bitmap ? JSON.stringify(bitmap)
                : compact || (inline && boundedPatchWire(inline) ? inline
                  : serializePatchForWorker(transition.patch, nativeSerializer, snapshot,
                    !interaction && !png && !readback && options.renderIntent === 'canvas' &&
                      !options.exportFormat && !options.exportRegion && !options.pixelPreview ? document : undefined))
              patch = typeof encodedPatch === 'string' ? encodedPatch : await encodedPatch
              if (beforeReceipt && transition.canAcknowledge && boundedPatchWire(patch)) patchBaseReceipt = beforeReceipt
            }
          } else {
            const encoded = encode()
            serialized = typeof encoded === 'string' ? encoded : await encoded
          }
          if (serialized !== undefined && wasmWorkerUsesLocalFonts(this.nativePreparationFailed) && this.hostFonts)
            localFonts = await resolveHostFontPayload(serialized, this.hostFonts, document)
          if (this.disposed || this.worker !== worker) throw new Error('渲染器已关闭')
          if (cancelled()) throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
          if (interaction) { this.interactionSnapshot = document; this.interactionPoseMutated = false; this.interactionRevision++ }
          else { this.documentSnapshot = document; this.documentRevision++ }
        }
        if (!interaction && (serialized !== undefined || patchBaseReceipt)) acknowledge = this.authoredPreparation.capture(document)
        // Admission happens before dispatch, never by dropping accepted patches.
        // A cancelled queued preview can be omitted because the next immutable
        // snapshot is diffed from the last actually submitted snapshot. Hold the
        // submission fence until mutation ACK, not the cancellable pixel promise.
        // The surface first sends an empty canvas tile plan to synchronize
        // authored damage. It needs the same pre-dispatch admission fence:
        // cancelling pixels cannot drop a patch already accepted by the worker.
        const canvasSyncOnly = options.renderIntent === 'canvas' &&
          Array.isArray(options.tileViewport) && options.tileViewport.length === 0
        const fenceMutation = !!nativeSerializer && !interaction &&
          (canvasSyncOnly || options.renderIntent === 'preview' && (options.livePreview === true || !!options.tileViewport)) && !png && !readback &&
          !options.exportFormat && !options.exportRegion && !options.pixelPreview &&
          (serialized !== undefined || patch !== undefined)
        let releaseSynchronization: (() => void) | undefined
        let synchronizationTimer: ReturnType<typeof setTimeout> | undefined
        const synchronized = fenceMutation ? new Promise<void>(resolve => {
          releaseSynchronization = () => {
            if (synchronizationTimer !== undefined) { clearTimeout(synchronizationTimer); synchronizationTimer = undefined }
            resolve()
          }
          synchronizationTimer = setTimeout(() => {
            if (this.worker === worker && !this.disposed) this.reset(new Error('Document synchronization timed out'), 4)
            else releaseSynchronization?.()
          }, 30000)
        }) : undefined
        const synchronize = deriveFrom || acknowledge || fenceMutation ? { document, acknowledge, settled: releaseSynchronization } : undefined
        const serializeMs = performance.now() - start
        const revision = interaction ? this.interactionRevision : this.documentRevision
        const rejectSubmission = () => {
          // request() can refuse admission synchronously after prepare advanced
          // its optimistic snapshot. Invalidate before releasing the queue, not
          // in a later promise catch which can race the following preparation.
          if (this.worker !== worker) return
          if ((interaction ? this.interactionSnapshot : this.documentSnapshot) !== document ||
            (interaction ? this.interactionRevision : this.documentRevision) !== revision) return
          if (interaction) this.interactionSnapshot = undefined
          else { this.documentSnapshot = undefined; this.authoredPreparation.invalidate() }
        }
        return { synchronized, result: this.request(
          {
            document: serialized,
            ...(localFonts !== undefined ? { localFonts } : {}),
            deriveFrom,
            derivedTransforms,
            patchBaseReceipt,
            documentPatch: patch,
            ...(bitmapRotation ? { bitmapRotation: true } : {}),
            ...(transformOnly ? { transformOnly: true } : {}),
            baseDocumentRevision,
            documentRevision: revision,
            channel: interaction ? 'interaction' : 'canvas',
            options: {
              ...options,
              rasterProfile:
                options.rasterProfile ||
                figmaExportPngProfile(document, options, png) ||
                document.rasterProfile ||
                (document.colorManagement ? 'figma' : 'analytic'),
            },
            png,
            backend,
            readback,
            referenceGpu: import.meta.env.DEV && referenceGpu,
            debug: import.meta.env.DEV ? debug : undefined,
          },
          progress, [], signal, synchronize, diagnosticOperation, rejectSubmission,
        )
          .then((result) => ({ ...result, serializeMs }))
          .catch((error) => {
            // A declined optional screen operator happens after document
            // synchronization. Preserve only a real canvas receipt for this
            // exact authored object on the same worker; an unacknowledged
            // mutation must still force full synchronization on retry.
            const optionalDisplayDeclined = options.sequentialViewport === true && !interaction &&
              error instanceof Error && isKernelErrorCode(error, KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED) &&
              this.worker === worker && !!this.authoredPreparation.receiptFor(document)
            // The worker already loaded this interaction document before the
            // zoom-source halo rejection. Dropping the snapshot makes the next
            // preview resend the whole document and hold the exact canvas.
            const admittedZoomHalo = interaction && isZoomSourceHaloAdmission(error)
            if (
              !optionalDisplayDeclined &&
              !admittedZoomHalo &&
              !isPreviewCancelledError(error) &&
              !/PREVIEW_BUDGET|GPU.*(?:budget|预算)/i.test(String(error)) &&
              (interaction ? this.interactionSnapshot : this.documentSnapshot) === document &&
              (interaction ? this.interactionRevision : this.documentRevision) === revision
            )
              if (interaction) this.interactionSnapshot = undefined
              else this.documentSnapshot = undefined
            throw error
          }) }
      }
      // Serialize/submit in revision order. Transient and empty-plan canvas
      // mutations release on the real synchronization ACK, not pixel completion.
      if (nativeSerializer) {
        const runSync = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && this.nativeSubmissionIdle
        this.nativeSubmissionIdle = false
        const pending = runSync ? prepare() : this.nativeSubmission.then(prepare)
        const next = pending.then(({ synchronized }) => synchronized, () => undefined)
        const tracked = next.finally(() => {
          if (this.nativeSubmission === tracked) this.nativeSubmissionIdle = true
        })
        this.nativeSubmission = tracked
        return pending.then(({ result }) => result)
      }
      return prepare().then(({ result }) => result)
    }
    const result = backend === 'cpu' ? submit() : this.submitGpu(submit, signal)
    if (wantsCpuPool && deferPoolToPrimary) {
      const poolWorkers = cpuPoolWorkers
      result.then(() => {
        if (this.disposed) return
        const start = () => {
          if (this.disposed) return
          this.warmCpuTilePool(document, options, poolWorkers)
        }
        // Let the first painted batch settle before background document
        // serialization/bootstrap; use idle time when the host exposes it.
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(start, { timeout: 250 })
        } else {
          setTimeout(start, 0)
        }
      }, () => {})
    }
    return result
  }
  private ensureCpuTilePool(maxWorkers: number): CpuTileWorkerPool {
    if (!this.cpuTilePool) {
      this.cpuTilePool = new CpuTileWorkerPool({
        maxWorkers,
        executionPolicy: renderExecutionPolicy,
        documentMemoryBytes: documentCapacity().memoryBytes,
        createWorker: () => {
          const worker = new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' })
          shareCompiledKernelWithWorker(worker)
          return worker
        },
      })
    }
    return this.cpuTilePool
  }
  private warmCpuTilePool(document: DesignDocument, options: KernelOptions, maxWorkers: number): void {
    if (this.disposed) return
    const pool = this.ensureCpuTilePool(maxWorkers)
    const rasterProfile =
      options.rasterProfile ||
      figmaExportPngProfile(document, options, false) ||
      document.rasterProfile ||
      (document.colorManagement ? 'figma' : 'analytic')
    const hostFonts = this.hostFonts
    const serializer = this.serializeNative
    void pool.warmDocument({
      document,
      serializeDocument: async (doc) => serializeDocumentForWorker(doc, serializer),
      resolveLocalFonts: hostFonts ? (serialized, doc) => resolveHostFontPayload(serialized, hostFonts, doc) : undefined,
      options: { ...options, rasterProfile },
    })
  }
  /** Full source pixels use the same worker, compiler and GPU. The complete
   * source model stays native and never enters JSON.stringify/structuredClone. */
  async prepareSourceDisplay(){
    if(this.disposed||effectiveBackend(renderExecutionPolicy,backendPreference(),false)!=='webgpu'||renderExecutionPolicy.hdrCompositing)return
    await this.submitGpu(() => this.request({command:'prepare-source-display',backend:'webgpu',channel:'canvas'}))
  }
  async warmCanvasPreparation() {
    if (!canWarmDesktopCanvas() || this.disposed) return
    await this.submitGpu(() => this.request({ command: 'warm-canvas-preparation', backend: 'webgpu', channel: 'canvas' }))
  }
  /** Only a fresh local import owner may do speculative work. Do not set
   * documentSnapshot, advance the public revision, or publish an ACK here.
   * Adoption still supplies the complete authoritative wire and font scope. */
  async stageCanvasDocument(wire: string, pageId: string) {
    if (!canWarmDesktopCanvas() || !renderExecutionPolicy.desktopDisplay || !renderExecutionPolicy.desktopFullMath || this.disposed ||
        wasmWorkerUsesLocalFonts(this.nativePreparationFailed) || this.documentRevision || this.sourceCanvas) return
    await this.submitGpu(async () => {
      if (this.disposed || this.documentRevision || this.sourceCanvas || this.nativePreparationFailed) return
      await this.request({command: 'stage-canvas-document', channel: 'canvas', backend: 'webgpu',
        document: wire, pageId})
    })
  }
  renderSource(snapshot:SourceRenderSnapshot,options:KernelOptions,progress?:(tile:TileResult)=>void,signal?:AbortSignal,backendOverride?:BackendPreference):Promise<KernelResult> {
    if(this.disposed)return Promise.reject(Error('渲染器已关闭'))
    if(this.documentSnapshot||this.interactionSnapshot)return Promise.reject(Error('Use a separate native source render owner'))
    let source:SourceRenderSnapshot
    try{source=sourceRenderSnapshot(snapshot)}catch(error){return Promise.reject(error)}
    if(options.pageId!==source.pageId||options.interactionChannel)return Promise.reject(Error('Invalid source canvas render scope'))
    this.sourceCanvas=true
    const backend=effectiveBackend(renderExecutionPolicy,backendOverride ?? backendPreference(),false)
    if(options.renderIntent!=='preview'||!options.tileViewport)signal=undefined
    const submit=()=>{
      if(this.disposed)return Promise.reject(Error('渲染器已关闭'))
      if(signal?.aborted)return Promise.reject(Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
      this.startWorker()
      if(this.sourceSnapshotToken!==source.token){this.sourceSnapshotToken=source.token;this.documentRevision++}
      // Repeat the small capability envelope so cancellation before a previous
      // physical admission cannot leave a later camera request without a model.
      return this.request({sourceSnapshot:source,documentRevision:this.documentRevision,channel:'canvas',options,backend,png:false,readback:false},progress,[],signal)
    }
    return backend === 'cpu' ? submit() : this.submitGpu(submit, signal)
  }
  /** Debug snapshot from the worker that owns the live engine and GPU device:
   * the renderer texture ledger, kernel buckets and driver's byte accounting. Control
   * traffic only — no GPU permit is taken and no render state changes. */
  async gpuMemorySnapshot(): Promise<GpuMemorySnapshot> {
    const response = (await this.request({ command: 'gpu-memory' })) as KernelResult & {
      gpuMemory?: GpuMemorySnapshot
    }
    return (
      response.gpuMemory ?? { kernelBreakdown: null, backend: null, driverStats: null, deviceLost: false }
    )
  }
  async loseDeviceForTesting() {
    if (renderExecutionPolicy.cpuOnly) throw new Error('CPU-only execution forbids device tests')
    if (!import.meta.env.DEV) throw new Error('Development check only')
    await this.submitGpu(() => this.request({ command: 'lose-device' }))
  }
  cancelTileFill(abandonedDensity?: number, liveDensity?: number, reversing?: boolean) {
    this.tileFillEpoch++
    this.cpuTilePool?.cancelGeneration('tile-fill')
    // Let the running tile publish; stop the obsolete batch before its next
    // tile. Unlike content cancellation, useful same-document pixels survive.
    this.worker?.postMessage({ command: 'cancel-tile-fill', executionPolicy: renderExecutionPolicy,
      ...(abandonedDensity === undefined ? {} : { abandonedDensity }),
      ...(liveDensity === undefined ? {} : { liveDensity }),
      ...(reversing ? { reversing: true } : {}) })
  }
  cancelPreview(channel: 'canvas' | 'interaction' = 'canvas') {
    this.previewEpochs[channel]++
    if (channel === 'canvas') this.cpuTilePool?.cancelGeneration('preview')
    // The worker can already have messages in flight. Fence delivery locally at
    // the API cancellation point as well as sending the worker control message.
    for (const [id, pending] of this.pending) {
      if (!pending.preview || pending.channel !== channel) continue
      this.terminalDiagnostics.record('cancel',{requestId:id,reasonCode:2,channel:channel==='interaction'?1:0,generation:this.previewEpochs[channel],fillGeneration:this.tileFillEpoch})
      clearTimeout(pending.timer)
      this.pending.delete(id)
      this.trackCancelledPreview(id)
      pending.reject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
    }
    this.worker?.postMessage({ command: 'cancel-preview', channel, executionPolicy: renderExecutionPolicy })
  }
  retireInteractionDocument() {
    this.interactionScope++
    this.interactionSnapshot = undefined
    this.interactionPoseMutated = false
    this.cancelPreview('interaction')
    this.worker?.postMessage({ command: 'retire-interaction-document' })
  }
  private request(payload: object, progress?: (tile: TileResult) => void, transfer:Transferable[]=[], signal?: AbortSignal, synchronize?: SynchronizationInput, diagnosticOperation?: Record<string, number>, rejectSubmission?: () => void): Promise<KernelResult> {
    if (this.disposed) { rejectSubmission?.(); synchronize?.settled?.(); return Promise.reject(new Error('渲染器已关闭')) }
    if (signal?.aborted) { rejectSubmission?.(); synchronize?.settled?.(); return Promise.reject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) }
    if (synchronize && this.synchronizationInputs.size >= 128) { rejectSubmission?.(); synchronize.settled?.(); return Promise.reject(new Error('Document synchronization input budget exceeded')) }
    const workerBlocked = this.ensureWorker()
    if (workerBlocked || !this.worker) {
      rejectSubmission?.()
      synchronize?.settled?.()
      return Promise.reject(workerBlocked ?? new Error('渲染线程未就绪'))
    }
    const activeWorker = this.worker
    const id = ++this.next
    if (synchronize) this.synchronizationInputs.set(id, synchronize)
    let cleanup: (() => void) | undefined
    const result = new Promise<KernelResult>((resolve, reject) => {
      const options = (payload as { options?: KernelOptions }).options
      this.terminalDiagnostics.record('request',{...renderRequestCategories(payload),...diagnosticOperation,requestId:id,x:options?.view?.x,y:options?.view?.y,zoom:options?.view?.zoom,width:options?.width,height:options?.height})
      const preview = !!options?.tileViewport || options?.livePreview === true
      // Native source scenes are intentionally independent of source size and
      // compile duration. They remain cancellable, and native/worker/device
      // errors still reject them; elapsed time alone is not a failure receipt.
      const sourceWork = this.sourceCanvas && !!(payload as {sourceSnapshot?:unknown}).sourceSnapshot
      // Exact region exports run on their own cancellable worker. The kernel
      // bounds pixels, surfaces and total compositing work for the whole job.
      const regionExport = !preview && options?.exportRegion !== undefined && (payload as {png?: boolean}).png === true
      const timer = sourceWork || regionExport ? undefined : setTimeout(() => {
        // Reject this attempt. A subsequent user/render request starts a fresh
        // worker and resends the document; expensive work is not blindly retried.
        this.reset(new Error(preview
          ? '画布预览超时，请重试或切换渲染后端'
          : '导出渲染超时，请重试或检查导出内容'), 1)
      }, 30000)
      // Avoid cloning the full JSON back for native load_document. Pin at most
      // one source per client. An accepted empty-plan canvas sync outlives
      // cancelled pixels, so its wire belongs to the mutation until ACK/error
      // or reset. A page PNG still belongs to the pending export alone.
      const wire = (payload as { document?: string }).document
      const source = this.serializeNative && !this.pending.size && this.synchronizationInputs.size === 1 &&
        typeof wire === 'string' && wire.length > DIRECT_DOCUMENT_TEXT_UNITS ? wire : undefined
      const capture = this.synchronizationInputs.get(id)
      if (capture?.settled && options?.renderIntent === 'canvas') capture.nativeSource = source
      const pageSource = this.cpuOnly && regionExport && options?.exportPngBlob === true &&
        !options.exportFormat && !options.interactionChannel && !(payload as { readback?: boolean }).readback ? source : undefined
      this.pending.set(id, { resolve, reject, timer, sourceWork, nativeSource: pageSource, started: performance.now(), progress, preview,
        channel: (payload as {channel?:string}).channel === 'interaction' ? 'interaction' : 'canvas' })
      if (signal) {
        const abort = () => {
          const pending = this.pending.get(id)
          if (!pending) return
          clearTimeout(pending.timer); this.pending.delete(id)
          if (pending.preview) this.trackCancelledPreview(id)
          this.terminalDiagnostics.record('cancel', { requestId: id, reasonCode: 3 })
          this.worker?.postMessage({ command: 'cancel-request', requestId: id, executionPolicy: renderExecutionPolicy })
          reject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
        }
        signal.addEventListener('abort', abort, { once: true })
        cleanup = () => signal.removeEventListener('abort', abort)
      }
      try {
        if (this.navigationJournal.recording && options?.view) this.navigationJournal.record(1, {
          requestId: id, channel: (payload as {channel?:string}).channel === 'interaction' ? 1 : 0,
          x: options.view?.x, y: options.view?.y, zoom: options.view?.zoom, width: options.width, height: options.height })
        activeWorker.postMessage({ id, ...payload, ...(pageSource || capture?.nativeSource ? { nativeDocumentSource: true } : {}),
          executionPolicy: renderExecutionPolicy, ...(gpuColdStartPrograms ? { coldStartPrograms: true } : {}), ...coldStartHoldFields, documentMemoryBytes: documentCapacity().memoryBytes },transfer)
        if (this.unsubmittedGpuPermit && this.worker === activeWorker) {
          const { backend, command } = payload as { backend?: string; command?: string }
          if ((backend && backend !== 'cpu') || command === 'lose-device') this.unsubmittedGpuPermit = undefined
        }
      } catch (error) {
        rejectSubmission?.()
        this.reset(error instanceof Error ? error : new Error(String(error)))
      }
    })
    return result.finally(() => cleanup?.())
  }
  /** Drop retained document strings and the native source mirror. The worker and
   * its display stay mounted so the next frame can reload the open document. */
  releaseRetainedDocument() {
    if (this.disposed) return
    this.cancelPreview('canvas')
    this.cancelPreview('interaction')
    this.cancelTileFill()
    this.documentSnapshot = undefined
    this.interactionSnapshot = undefined
    this.authoredPreparation.invalidate()
    this.cpuTilePool?.releaseRetainedDocument()
    this.worker?.postMessage({ command: 'release-retained-document' })
  }
  /** Actively trim idle tile caches and transient GPU surfaces (e.g. on
   * Electron window minimize/hide/suspend or explicit memory cleanup). */
  reclaimMemory() {
    if (this.disposed) return
    this.worker?.postMessage({ command: 'reclaim-memory' })
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.stopTileSchedule?.()
    this.stopMemoryPressure?.()
    this.cpuTilePool?.dispose()
    this.cpuTilePool = undefined
    this.stopFrameObservers?.()
    this.gridMeasurements.flush();this.gridMeasurements.close()
    activeClients.delete(this)
    this.reset(new Error('渲染器已关闭'))
    this.terminalDiagnostics.flush(); this.terminalDiagnostics.close()
  }
}
