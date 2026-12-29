import { viewportCamera, captureRegions } from './gpu/viewport-camera'
import { serializeDocumentJson } from '../document-compact-json'
import { ownedTileBuffer, transferableTileBuffer } from './tile-readback-transfer'
import { rgba8ImageData } from './rgba8-image-data'
import { desktopClippedViewportReuse, sameBoardViewport } from './clipped-board-drag'
import { includesKernelErrorCode, isKernelErrorCode, isPreviewCancelledError, KERNEL_ERROR_CODES } from './error-codes'
import { settledPoseDamage, type PoseDamage } from './interaction-pose-damage'
import { admitAction, admitPreparedTile, type PreparedTileReversal } from './zoom-refine-schedule'
import { scaleSpaceBlurDisplay, blurBudgetRetryFailure } from './regional-gaussian-display'
import {MATERIAL_BAND,sourceBandDefersWholePresent} from './source-display-band'
import { ResidentPoseReuse, samePoseTransforms, newerPoseDisposition, terminalPoseDisposition } from './resident-pose-reuse'
import { MAX_LIVE_SELECTION } from './interaction-limit'
import { MAX_CANVAS_RASTER_SCALE } from '../canvas-camera'
import { documentCapacity, pinDocumentCapacity } from '../document-capacity'
import { initializeKernelModule, offerKernelModuleShare } from './module'
import { prepareStretchOutline } from './prepare-stretch-outline'
import { KERNEL_MODULE_SHARE_COMMAND } from './module-sharing'
import { createTileCostDiagnostics } from './tile-cost-diagnostics'
import { setDeviceDiagnosticRequestContext, beginDeviceRecovery, deviceDiagnosticFields, deviceLifecyclePhase, type DeviceDiagnosticFields } from './gpu/device-lifecycle-diagnostics'
import { coldStartProgramsEnabled, enableColdStartHold, enableColdStartPrograms, programBuildsSettled } from './gpu/program-builds'
import { GridMeasurements } from './grid-measurements'
import { RenderFailureAttempts, renderFailureFields, withRenderFailureStage } from './render-failure-telemetry'
import { boundedPatchWire, supportsAcknowledgedPropertyPatch } from './authored-patch-transition'
import type { PreparationStateReceiptV1 } from './preparation-state'
import { displayRasterBackpressure } from './display-raster-scheduling'
import { cpuTileFrameOptions, sampleCpuTile } from './cpu-tile-frame'
import { samePreparationReceipt } from './authored-preparation-binding'
import { allowsReducedSampling, LOW_ZOOM_SAMPLING_LIMIT, renderQualityContract } from './render-quality'
import { usesPainterCaptureReads, usesPainterSupport } from './painter-support-policy'
import { stampDisplayTentRadius, usesDisplayTentRadiusIntent } from './display-tent-radius-intent'
import { usesNativePreviewTiles } from './native-preview-tiles-policy'
import { createRenderDiagnostics, snapshotResourceFields, setGpuDiagnosticSink, setGpuDiagnosticsDetail } from '../../../design-desktop/src/render-terminal-diagnostics.mjs'
import { NavigationJournal, validateNavigationJournalOptions } from './navigation-journal'
import { renderFailureEnvelope, renderErrorWithBudget } from './render-diagnostics'
import { readAuthoredPatch, readAuthoredSnapshot } from './authored-snapshot'
import {
  transcode_export_png as raw_transcode_export_png,
  transcode_export_png_with_quality as raw_transcode_export_png_with_quality,
  VectorEngine,
  encode_png_rgba as raw_encode_png_rgba,
  encode_float_rgba8 as raw_encode_float_rgba8,
  color_encode_rgba8 as raw_color_encode_rgba8,
  color_encode_png as raw_color_encode_png,
} from '../generated/design-kernel/design_kernel'
import {
  allowsColorPresentation,
  allowsResidentSdr,
  allowsInteractionWindow,
  effectiveBackend,
  pinRenderPolicy,
  rasterCandidates,
  requiresFloatCompositing,
  usesCanvasDisplayFilters,
  usesTransientDisplayFilters,
  usesDisplayArithmetic,
  usesDesktopDisplay,
  type RenderPolicy,
} from './render-policy'
import type { GpuRenderer } from './gpu/renderer'
import { decodeScenePacket, scenePacketTransport, scenePacketWitness, CompiledScenePacket, createCurveArenaSlot, type CurveArenaSlot, type ScenePacket } from './gpu/scene-packet'
import { sceneIndex, rebindSceneIndex } from './gpu/scene-index'
import { bindSourcePrograms } from './gpu/source-identity'
import { backdropEffect } from './render-dependency'
import type {CompilationWitness} from './compilation-witness'
import type { ColorSettings } from '../color'
import { intersect, type BackendPreference, type Driver, type GpuNode, type GpuScene, type PathMesh, type Rect } from './gpu/types'
import { localPoseDemand, guardedPixelWindow } from './gpu/effect-region'
import { profilePassTimings } from './gpu/pass-timings'
import type { KernelOptions } from './client'
import { TILE_SIDE, type RasterTile } from './tile-cache'
import { validDisplayFrequencyHz } from './tile-scheduler'
import { capturedDocumentFallback, documentFallbacks } from './captured-document-fallback'
import { displayTiming } from './display-timing'
import { imageCacheKey, readCachedImage, writeCachedImage } from './image-mip-cache'
import { DecodedImageCache, createDecodedImageOwner, decodedImageScope } from './decoded-image-cache'
import { managedSceneImageLoader, SceneImageHydration, type ImageContext } from './scene-image-hydration'
import { coordinateSlot } from './exact-tile-cache'
import { exactTilePayloadBytes, OwnerTileCache, ownsExactTileBytes } from './owner-tile-cache'
import { tileComputationDependsOnCamera } from './tile-computation-key'
import { recoverFailedTileRenderer } from './tile-failure'
import { recoverPreviewBudget, isRecoverablePreviewBudget } from './preview-budget-recovery'
import { MAX_PREVIEW_TILE_SIDE, PreviewAdmission, isCompilerSpatialBudget, isSamplingFieldBudget, prepareWindowRetriable } from './preview-tiles'
import { isDisplayBudgetError, isFloatImageBudgetError } from './gpu/display-budget'
import { equalValue, applyDocumentPatch, documentPatch, type DocumentPatch } from '../document-patch'
import { stageCanvasSource, takeCanvasSource } from './import-canvas-stage'
import { documentNodeCount, createSceneNodeTally } from '../document-node-count'
import { sceneNodeCount } from './gpu/scene-node-count'
import type { DesignDocument, Matrix } from '../model'
import { preparePreviewSelection, previewTranslationDelta, translatePreviewScene } from './gpu/translated-scene'
import { FrozenResidentOverlayPoses, resolveResidentOverlayFrame, stickyPresentedAffines, residentContentAffines, type RenderedRootPose } from './gpu/resident-affine-pose'
import { ClippedPhaseReplay } from './gpu/clipped-phase-replay'
import { expandBitmapRotationPatch, expandTransformOnlyPatch, interactionPatchTransforms, isBitmapPoseLayer, isBitmapTranslationPatch, isInnerShadowFill, isInnerShadowPosePatch, isProgressiveBlurEditPatch, parseCompactTransformWire } from './interaction-patch-transforms'
import { capturePoseOrigins, captureTranslationBasis, residentPoseShift } from './gpu/resident-pose-origin'
import { affineContentRoot, affineContentRoots, MotionAffineQuietWindow, motionAffineEligible, motionTranslationEligible } from './motion-affine-preview'
import { tilePrepareViewport, localDisplayPrepareScope, tileLocalPrepareViewport } from './tile-prepare-viewport'
import { compiledFilterColumnSupport, FilterTileOrder, validTileFillPriorities } from './filter-tile-order'
import { GPU_PRIORITY_BURST, RenderWorkQueue } from './render-work-queue'
import { analyticDisplayDamage, disjointNativeRepair, paintDamageIntersects, strokeDisplayDamage, tileRepairRects, viewportDamage, type NativeDisplayProof, type PaintDamage, type PaintRect } from './paint-damage'
import { rigidSiblingRepair } from './rigid-sibling-repair'
import { effectRepairBounds, pageHasFilteredContent, pageHasSketchBackdrop } from './canvas-effect-sampling'
import {residentFrameSignature, sameResidentFrame} from './gpu/resident-frame'
import { canCommitResidentFrame, isOffAxisText, matchesResidentFrame, rotatesTextPreview } from './gpu/retained-commit'
import { pageTranslationCommit } from './gpu/page-translation-commit'
import { bindContentOwner, pixelSourceContract } from './gpu/page-background'
import { CameraSeqlockMailbox, deferWorkerPan, sameDisplayViewport, workerOffscreenPresentEnabled } from './gpu/worker-offscreen-presenter'
import { PreparationChannel } from './preparation-channel'
import { RenderKernel, type ScenePacketTransport } from './render-kernel'
import { sourceRenderSnapshot } from './source-render-snapshot'
import { RenderLaneStates, type RenderLaneName } from './render-lane-state'
import { loadKernelResources } from './kernel-resources'
import { preparedTileCanFill, preparedTileContinuation } from './prepared-tile-fallback'
import { reuseExactSceneSources } from './gpu/exact-scene-reuse'
import { PrepareAhead } from './prepare-ahead'
import { fixedSketchMaskWindow } from './interaction-scene-bounds'
import { withResidentPose } from './gpu/resident-pose-frame'
import { TranslationPatchSession } from './gpu/translation-patch-session'
import { DisplayCommandOrder } from './display-command-order'
import { ResidentFrameReceiver } from './gpu/resident-frame-transport'
import { boundedErrorCode, createBoundedFailureReporter } from '../bounded-error'
let terminalDiagnostics = createRenderDiagnostics()
const reportResidentCaptureFailure = createBoundedFailureReporter({ label: '[resident-interaction] rebuilding capture', record: error => { terminalDiagnostics.record('error', renderFailureFields(error)) } })
const reportInteractionRetirementFailure = createBoundedFailureReporter({ label: '[render-worker] Interaction document retirement failed', record: error => { terminalDiagnostics.record('error', renderFailureFields(error)) } })
let diagnosticRequestId = 0
setDeviceDiagnosticRequestContext(() => diagnosticRequestId)
let diagnosticFailureAttempts: RenderFailureAttempts | undefined
function failureAttempt<T>(stage: number, work: () => T): T {
  const scope = diagnosticFailureAttempts
  return scope ? scope.run(stage, work) : withRenderFailureStage(stage, work)
}
// A request announces the start of its GPU program construction before it
// awaits one. A cold program cache takes minutes on Windows, so the owner
// bounds that wait by its launch cold-start budget and hands the canvas to
// exact CPU presentation. Only the request id and a counter leave the worker.
let gpuBuildSequence = 0
function announceGpuBuild(): void {
  if (diagnosticRequestId) self.postMessage({ id: diagnosticRequestId, gpuBuild: ++gpuBuildSequence })
}
const transcode_export_png = (...args: Parameters<typeof raw_transcode_export_png>) => failureAttempt(7, () => raw_transcode_export_png(...args))
const transcode_export_png_with_quality = (...args: Parameters<typeof raw_transcode_export_png_with_quality>) => failureAttempt(7, () => raw_transcode_export_png_with_quality(...args))
const encode_png_rgba = (...args: Parameters<typeof raw_encode_png_rgba>) => failureAttempt(7, () => raw_encode_png_rgba(...args))
const encode_float_rgba8 = (...args: Parameters<typeof raw_encode_float_rgba8>) => failureAttempt(7, () => raw_encode_float_rgba8(...args))
const color_encode_rgba8 = (...args: Parameters<typeof raw_color_encode_rgba8>) => failureAttempt(7, () => raw_color_encode_rgba8(...args))
const color_encode_png = (...args: Parameters<typeof raw_color_encode_png>) => failureAttempt(7, () => raw_color_encode_png(...args))
let diagnosticQueueDepth=0
let executionPolicy: RenderPolicy | undefined
let preparation: PreparationChannel | undefined
// Actual acknowledged preparation state paired with the corresponding worker
// authored object. Unlike authoredSnapshot, this does not require/full-encode
// a JSON string after edits. Revisions and deferred poses cannot mint it.
type SynchronizedAuthoredProof = { document: DesignDocument; receipt: PreparationStateReceiptV1 }
const synchronizedAuthored = new Map<RenderLaneName, SynchronizedAuthoredProof>()
const gridMeasurements = new GridMeasurements((event,fields)=>terminalDiagnostics.record(event,fields))
let colorKey = ''
let floatingKey: string | undefined
let referenceGpu = false
let solidBatchGpu = true
let gpu: GpuRenderer | undefined
let hostTiming = displayTiming()
let previousDeviceDiagnostic: DeviceDiagnosticFields = {}
function noteRetiredDevice(renderer: GpuRenderer | undefined) {
  const identity = deviceDiagnosticFields(renderer?.driver)
  if (identity.deviceIncarnation) previousDeviceDiagnostic = { devicePreviousIncarnation: identity.deviceIncarnation }
}
let displayCanvas: OffscreenCanvas | undefined
let atomicDisplay = false
let workerCamera: CameraSeqlockMailbox | undefined
let displayFrame: import('./gpu/resident-presenter').ResidentFrame | undefined
// Overlay-only updates preserve the prepared coverage proof.
let displayCoverageVersion = {}
let displayFramePending = false
let displayBurstActive = false
let displayOrderSequence = 0, displayZoomDirection: 'in' | 'out' | undefined
const displayOrder = new DisplayCommandOrder()
const frameReceiver = new ResidentFrameReceiver()
const displayTasks = new MessageChannel()
// Route to the parked presenter even while raster recovery clears gpu.
let displayAttachment: { driver: Driver; canvas: OffscreenCanvas } | undefined
function scheduleDisplayFrame() {
  if (!displayFrame || displayFramePending) return
  displayFramePending = true
  // Coalesce at a task boundary without adding a second animation clock.
  if (!displayBurstActive) displayTasks.port2.postMessage(0)
}
displayTasks.port1.onmessage=()=>{
  displayBurstActive=false
  if (!displayFramePending) return
  displayFramePending=false
  const attachment = displayAttachment
  try {
    if (displayFrame && attachment && attachment.canvas === displayCanvas && !obsoleteBitmapFrame(displayFrame) &&
        !(heldBitmapViewport?.frame === displayFrame && heldBitmapViewport.driver === attachment.driver))
      attachment.driver.presentFrame?.(displayFrame)
  } catch (error) { reportDisplay({ error: String(error) }) }
}
const navigationJournal = new NavigationJournal()
let navigationCompileSequence = 0, navigationCaptureGeneration = 0
let navigationTextureSet: number[] = [], navigationTextureSequence = 0
// Observe queue.submit, not GPU completion or physical scanout.
const reportDisplay = (presentation: Record<string, unknown>) => {
  if(terminalDiagnostics.enabled && presentation.gridVisible !== undefined)gridMeasurements.record({gridKind:5,gridVisible:Number(presentation.gridVisible),gridSpacingClass:Number(presentation.gridVisible)?2:1,gridRedrawReason:0,dpr:Number(presentation.dpr)})
  if (terminalDiagnostics.enabled) {
    const presented = presentation.presented as {view?:{x:number;y:number;zoom:number};width?:number;height?:number;dpr?:number} | undefined
    terminalDiagnostics.record(presentation.error ? 'error' : presentation.pageCommitStage ? 'cache' : presentation.alphaFrame ? 'frame-alpha' : presentation.coverageDeferred ? 'skip' : 'camera-submit',{...(presentation.error ? { ...renderFailureFields(presentation.error), failureStage:10 } : {}),...presentation,...presented?.view,width:presented?.width,height:presented?.height,dpr:presented?.dpr,sequence:displayOrderSequence,reasonCode:presentation.error?4:0})
    if (presentation.qualityTerminal === true) terminalDiagnostics.flush()
  }
  if (navigationJournal.recording) {
    if (typeof presentation.compositorFrames === 'number') {
      const ids = (presentation.presented as {ids?:unknown} | undefined)?.ids
      // Keep only a bounded numeric identity list. Its change marks a new
      // submitted texture set, not proof of new pixels or physical scanout.
      const valid = Array.isArray(ids) && ids.length <= 4096 && ids.every(id => Number.isSafeInteger(id) && id >= 0)
      if (valid && (ids.length !== navigationTextureSet.length || ids.some((id, i) => id !== navigationTextureSet[i]))) {
        navigationTextureSet = ids.slice(); navigationTextureSequence++
      }
      navigationJournal.record(7, { frames: presentation.compositorFrames,
        ...(valid ? {sequence:navigationTextureSequence,tiles:ids.length} : {}) })
    }
    if (presentation.error && gpu?.driver.lost) navigationJournal.stop(5)
  }
  self.postMessage({ presentation }, {transfer:presentation.bitmap ? [presentation.bitmap as ImageBitmap] : []})
}
function journalCompile<T>(work: () => Promise<T>): Promise<T> {
  const compile = work; work = () => failureAttempt(5, compile)
  if (terminalDiagnostics.enabled) {
    const original=work, started=performance.now(), requestId=diagnosticRequestId
    terminalDiagnostics.record('compile-start',{requestId})
    work=async()=>{
      let packet: Record<string, number> | undefined
      try {
        const result = await original()
        if (result instanceof CompiledScenePacket || (result instanceof Uint8Array && result.byteLength >= 8)) {
          const scene = result instanceof CompiledScenePacket ? result.scene : decodeScenePacket(result)
          const transport = result instanceof CompiledScenePacket ? result.transport : scenePacketTransport(result)
          packet = { ...transport, width: scene.extent.w, height: scene.extent.h, count: sceneNodeCount(scene.nodes) }
        }
        return result
      } finally { terminalDiagnostics.record('compile',{requestId,durationMs:performance.now()-started,...packet}) }
    }
  }
  if (!navigationJournal.recording) return work()
  const generation = navigationCaptureGeneration, sequence = ++navigationCompileSequence
  navigationJournal.record(4, { sequence })
  return work().finally(() => { if (generation === navigationCaptureGeneration) navigationJournal.record(5, { sequence }) })
}
const poseCurveArenas: CurveArenaSlot[] = []
const sceneUsesArena = (scene: GpuScene | undefined, buffer: ArrayBuffer) =>
  !!scene && scene.curves instanceof Float32Array && scene.curves.buffer === buffer
const poseArenaReferenced = (slot: CurveArenaSlot, activeAdvance?: { arena?: CurveArenaSlot }): boolean => {
  const buf = slot.buffer.buffer
  if (activeAdvance?.arena === slot) return true
  if (poseSession && (sceneUsesArena(poseSession.scene, buf) || poseSession.poseLeafBaseCurves?.buffer === buf)) return true
  if (sceneUsesArena(lanes.get('interaction').compiledScene?.scene, buf)) return true
  if (sceneUsesArena(lanes.get('canvas').compiledScene?.scene, buf)) return true
  return false
}
const acquirePoseArena = (activeAdvance?: { arena?: CurveArenaSlot }) => {
  for (let i = poseCurveArenas.length - 1; i >= 0; i--) {
    const candidate = poseCurveArenas[i]!
    if (!poseArenaReferenced(candidate, activeAdvance)) {
      poseCurveArenas.splice(i, 1)
      return candidate
    }
  }
  return createCurveArenaSlot()
}
const releasePoseArena = (slot: CurveArenaSlot | undefined, activeAdvance?: { arena?: CurveArenaSlot }) => {
  if (!slot || poseCurveArenas.length >= 3 || poseCurveArenas.includes(slot)) return
  if (poseArenaReferenced(slot, activeAdvance)) return
  poseCurveArenas.push(slot)
}
const sameRect = (a?: Rect, b?: Rect) => !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
function poseLeafCandidate(scene: GpuScene, leafId: string): boolean {
  if (scene.vertices.length !== 0 || !(scene.curves instanceof Float32Array) || (scene.curves.length & 3) !== 0) return false
  const leaf = scene.nodes[leafId]
  if (!leaf || leaf.mask || leaf.maskId) return false
  const stack = [leafId], seen = new Set<string>()
  while (stack.length) {
    const subId = stack.pop()!
    if (seen.has(subId) || seen.size >= 512) return false
    seen.add(subId)
    const sub = scene.nodes[subId]
    if (!sub) continue
    if (backdropEffect(sub.effects) || sub.captureReplay || sub.textureReplay ||
        sub.analyticRegion || sub.sourceFilterField) return false
    stack.push(...sub.children)
    if (sub.maskId && !sub.children.includes(sub.maskId)) stack.push(sub.maskId)
  }
  const parents = sceneIndex(scene).parents
  let cur = parents.get(leafId), depth = 0
  while (cur) {
    if (++depth > 16) return false
    const anc = scene.nodes[cur]
    if (!anc || anc.mask || anc.maskId || anc.effects.some(e => e.visible) ||
        anc.captureReplay || anc.textureReplay || anc.analyticRegion) return false
    cur = parents.get(cur)
  }
  return true
}
function splicePoseLeafScene(
  base: GpuScene,
  leafScene: GpuScene,
  leafId: string,
  arena: CurveArenaSlot,
  baseCurves?: Float32Array<ArrayBuffer>,
): GpuScene | undefined {
  const ancestors = leafScene.poseLeafAncestors
  const rustLeaf = leafScene.nodes[leafId]
  const rawAnchor = baseCurves ?? (base.curves instanceof Float32Array ? base.curves : undefined)
  const anchorCurves = rawAnchor && rawAnchor.buffer instanceof ArrayBuffer ? (rawAnchor as Float32Array<ArrayBuffer>) : undefined
  if (!ancestors || !rustLeaf || !anchorCurves ||
      leafScene.vertices.length !== 0 || !(leafScene.curves instanceof Float32Array) ||
      (anchorCurves.length & 3) !== 0 ||
      !sameRect(leafScene.extent, base.extent) || (base.output ? !sameRect(leafScene.output, base.output) : !!leafScene.output) ||
      leafScene.shadowSpreadPaths && Object.keys(leafScene.shadowSpreadPaths).length > 0) return undefined
  const leafEntries = Object.entries(leafScene.nodes)
  if (!leafEntries.length || leafEntries.length > 512) return undefined
  for (const [, sub] of leafEntries) {
    if (sub.sourceFilterField || sub.captureReplay || sub.textureReplay || sub.analyticRegion) return undefined
  }
  const oldSubtree = new Set<string>()
  const walk = [leafId]
  while (walk.length) {
    const id = walk.pop()!
    if (oldSubtree.has(id)) continue
    oldSubtree.add(id)
    const node = base.nodes[id]
    if (!node) continue
    walk.push(...node.children)
    if (node.maskId && !node.children.includes(node.maskId)) walk.push(node.maskId)
  }
  // If a previously culled descendant appeared, fall back to full compile so
  // sceneIndex parents/images/features stay authoritative.
  for (const [subId] of leafEntries) {
    if (!oldSubtree.has(subId) || !base.nodes[subId]) return undefined
  }
  const baseWords = anchorCurves.length, leafWords = leafScene.curves.length
  const baseBytes = baseWords * 4, leafBytes = leafWords * 4, totalBytes = baseBytes + leafBytes
  if (totalBytes > 24 * 1024 * 1024) return undefined
  if (arena.baseCurves !== anchorCurves || arena.buffer.byteLength < totalBytes) {
    arena.buffer = new Uint8Array(Math.min(24 * 1024 * 1024, Math.max(totalBytes, totalBytes + 65536)))
    arena.buffer.set(new Uint8Array(anchorCurves.buffer, anchorCurves.byteOffset, baseBytes), 0)
    arena.baseCurves = anchorCurves
    arena.scope = ''
  }
  if (leafBytes > 0) {
    arena.buffer.set(new Uint8Array(leafScene.curves.buffer, leafScene.curves.byteOffset, leafBytes), baseBytes)
  }
  const deltaVec4 = baseWords >>> 2
  const shiftPath = (p: PathMesh): PathMesh => {
    if (p.area) return { ...p, area: { ...p.area, first: p.area.first + deltaVec4 } }
    if (p.analytic) return { ...p, analytic: { ...p.analytic, first: p.analytic.first + deltaVec4 } }
    return p
  }
  const nodes: Record<string, GpuNode> = { ...base.nodes }
  for (const oldId of oldSubtree) delete nodes[oldId]
  const restoreImage = (paint: GpuNode['fills'][number], prior?: GpuNode['fills'][number]) => {
    if (paint.image !== '__pose_leaf_img__') return paint
    if (!prior?.image || prior.image === '__pose_leaf_img__') return undefined
    return { ...paint, image: prior.image }
  }
  for (const [subId, subNode] of leafEntries) {
    const prior = base.nodes[subId]
    const fills = subNode.fills.map((p, idx) => restoreImage(p, prior?.fills[idx]))
    if (fills.some(p => !p)) return undefined
    const strokes: GpuNode['strokes'] = []
    for (let idx = 0; idx < subNode.strokes.length; idx++) {
      const s = subNode.strokes[idx]
      const paint = restoreImage(s.paint, prior?.strokes[idx]?.paint)
      if (!paint) return undefined
      strokes.push({ ...s, paint, path: shiftPath(s.path) })
    }
    nodes[subId] = {
      ...subNode,
      fills: fills as GpuNode['fills'],
      fill: shiftPath(subNode.fill),
      strokes,
      previewDynamic: true,
      previewSource: undefined,
    }
  }
  for (const [ancId, ancRect] of ancestors) {
    const anc = base.nodes[ancId]
    if (!anc) return undefined
    nodes[ancId] = { ...anc, rect: ancRect, previewDynamic: true, previewSource: undefined }
  }
  let colors = base.colors
  if (leafScene.colors) {
    for (const [key, value] of Object.entries(leafScene.colors)) {
      if (!colors?.[key]) {
        if (colors === base.colors) colors = { ...(base.colors || {}) }
        colors![key] = value
      }
    }
  }
  const spliced: GpuScene = {
    ...base,
    nodes,
    colors,
    vertices: new Float32Array(0),
    curves: new Float32Array(arena.buffer.buffer, 0, baseWords + leafWords),
    poseLeafAncestors: undefined,
  }
  rebindSceneIndex(base, spliced)
  bindSourcePrograms(spliced)
  return spliced
}
function withPoseLeafOption(options: string, leafId: string): string {
  return JSON.stringify({ ...JSON.parse(options), gpuPoseLeaf: leafId })
}
function compilePacket(kernel: RenderKernel, options: string, signal?: AbortSignal, transport: boolean | ScenePacketTransport = false, arena?: CurveArenaSlot, parsedOptions?: Record<string, unknown>) {
  return journalCompile(async () => (await kernel.prepare_gpu_scene(options, signal, transport, arena, parsedOptions)).consume())
}
let reportedResidentAttachment = ''
function prepareDisplay(capture = true) {
  if (!gpu) return
  if (displayCanvas) {
    const driver = gpu.driver
    const previous = displayAttachment
    driver.attachPresenter?.(displayCanvas, reportDisplay, atomicDisplay)
    if (!driver.attachPresenter) displayAttachment = undefined
    else if (previous?.driver !== driver || previous.canvas !== displayCanvas) {
      displayAttachment = { driver, canvas: displayCanvas }
      // The current frame may have arrived before the presenter was attached.
      scheduleDisplayFrame()
    }
    const reason = driver.attachPresenter ? 'attached' : 'driver-unavailable'
    if (reportedResidentAttachment !== reason) {
      reportedResidentAttachment = reason
      reportDisplay({residentAttached:reason === 'attached',residentAttachmentReason:reason})
    }
  }
  gpu.driver.captureDisplay = !!displayCanvas && capture
}
async function recoverTileFailure(error:unknown) {
  const owner = gpu?.driver, observation = beginDeviceRecovery(owner, 2, diagnosticRequestId)
  try {
    if(!await recoverFailedTileRenderer(error,gpu,invalidateTileCache,!!displayCanvas)) {
      previousDeviceDiagnostic = { devicePreviousIncarnation: deviceDiagnosticFields(owner).deviceIncarnation || 0 }
      gpu=undefined
      observation.end(deviceLifecyclePhase.recoveryRetired)
    } else observation.end(deviceLifecyclePhase.recoveryReady, gpu?.driver)
  } catch(failure){noteRetiredDevice(gpu);gpu=undefined;observation.end(deviceLifecyclePhase.recoveryFailed);throw failure}
}
let preference: BackendPreference | undefined
const unavailable = new Map<string, string>()
let tiledPreviewMode = false
const previewGenerations = {canvas:0,interaction:0}
let tileFillGeneration = 0
// Cancellation is restricted to CPU-only packet waits before any encoder owns
// resources. Ordered document synchronization and exact outputs always finish.
const packetWaits = new Set<{ requestId: number; channel: string; tiled: boolean; controller: AbortController }>()
const canvasTilePreparations = new Set<{ requestId: number; density: number; prefetch?: boolean; controller: AbortController }>()
let unusedCanvasPacket: {
  owner: object; namespace: string; options: string; packet: CompiledScenePacket; expiry: ReturnType<typeof setTimeout>
} | undefined
type ProgressiveRepairBasis = {
  owner: object; options: string; contract: string; node: string; lease: object; driver: Driver; scene: GpuScene
}
let progressiveRepairBasis: ProgressiveRepairBasis | undefined
let rigidViewportDamage: {
  before: object; owner: object; pageId: string; damage: PaintDamage
  previous: Record<string, { transform: Matrix }>
} | undefined
function reclaimIdleResources() {
  diskImageCache.clear()
  tileCaches.clear()
  regionAdmissions.clear()
  discardUnusedCanvasPacket()
  gpu?.driver.reclaimIdle?.()
  displayAttachment?.driver.reclaimIdle?.()
}
function discardUnusedCanvasPacket() {
  clearTimeout(unusedCanvasPacket?.expiry)
  unusedCanvasPacket = undefined
}
function retainedPacketAllowance(kernel: RenderKernel) {
  const { memoryBytes, documentBytes } = documentCapacity()
  return Math.min(64 * 1024 ** 2, documentBytes, memoryBytes - kernel.frameResourceBytes)
}
function progressiveBasis(kernel: RenderKernel, packet: CompiledScenePacket, driver: Driver,
  owner: object, options: string, contract: string, node: string): ProgressiveRepairBasis | undefined {
  const scene = decodeScenePacket(packet), focus = scene.nodes[node]
  if (!focus || packet.retainedBytes > retainedPacketAllowance(kernel) || scene.coherentSamples || scene.colorManagement ||
      scene.softwareRaster || scene.resolve || scene.presentation || focus.effects.length !== 1 ||
      focus.effects[0].kind !== 'background-blur' || !focus.effects[0].gradientBlur?.sketch) return
  return {owner,options,contract,node,lease:{},driver,scene}
}
const regionAdmissions = new Map<string, PreviewAdmission>()
const wholeViewportBudgetRejected = new Set<string>()
let fullDensityGaussianWindow = ''
type TileRender = Awaited<ReturnType<typeof renderTiledPreview>>
function backgroundTileResult(gpuTile:number,color:ColorSettings|undefined):TileRender {
  return {gpuTile,tileCost:undefined,bitmap:undefined,buffer:new ArrayBuffer(0),backend:'webgpu',description:'WebGPU',reason:'',colorManagement:color,
    intermediateFormat:'rgba8unorm',hybridEffects:0,materialFieldHits:0,materialFieldBuilds:0,materialFieldBuildMs:0,materialFieldUploadBytes:0,
    wholeFilterAxes:0,opaqueTentPasses:0,imageXTableBuilds:0,imageXTablePixels:0,imageXTableBytes:0,
    displayTentRadiusPasses:0,displayTentRadiusPixels:0,variableFilterPasses:0,retainedPrefixHits:0,staticImageBlurEligible:0,staticImageBlurHits:0,staticImageBlurPixels:0,staticImageBlurBytes:0,staticImageBlurEntries:0,
    horizontalFilterHits:0,horizontalFilterPixels:0,horizontalFilterRows:0,
    compileMs:0,renderMs:0,milliseconds:0,graphMs:0,finishMs:0,checkpointMs:0,previewTiles:0,bitmapLeaves:0,injectedBudgetFailures:0,
    solidBinDispatches:0,solidBinNodes:0,
    workingTextureBytes:0,peakTextureBytes:0,finishTransientBytes:0,drawCalls:0,triangles:0,
    stats:{nodes:0,culled:0,effectLayers:0,backdropReads:0,pathSegments:0,shadedPixels:0,peakLayerPixels:0,allocatedLayerPixels:0}}
}
const tileCaches = new OwnerTileCache<TileRender & {worldBounds: [number,number,number,number]}>(undefined,(reasonCode,tileCacheBytes)=>{if(terminalDiagnostics.detail)terminalDiagnostics.record('cache',{requestId:diagnosticRequestId,reasonCode,tileCacheBytes})})
let tileCache = tileCaches.owner('canvas')
let cacheGeneration = 0
function invalidateTileCache() {
  terminalDiagnostics.record('cache-invalidate',{requestId:diagnosticRequestId,generation:cacheGeneration,reasonCode:0,tileCacheBytes:tileCaches.bytes})
  tileCaches.clear()
  discardUnusedCanvasPacket()
  progressiveRepairBasis = undefined
  rigidViewportDamage = undefined
  disposeRecentClippedPhases()
  regionAdmissions.clear()
  wholeViewportBudgetRejected.clear()
  fullDensityGaussianWindow = ''
  cacheGeneration++
}
function invalidateOwnerTileCache() {
  terminalDiagnostics.record('cache-invalidate',{requestId:diagnosticRequestId,generation:cacheGeneration,reasonCode:1,tileCacheBytes:tileCaches.bytes})
  tileCache.clear()
  if (activeLane === 'canvas') {
    discardUnusedCanvasPacket()
    progressiveRepairBasis = undefined
    rigidViewportDamage = undefined
  }
  fullDensityGaussianWindow = ''
  // Admission heuristics are bounded separately and carry explicit owner keys.
  for (const key of regionAdmissions.keys()) if (key.startsWith(JSON.stringify(activeLane) + '/')) regionAdmissions.delete(key)
  if (activeLane === 'canvas') wholeViewportBudgetRejected.clear()
  cacheGeneration++
}

// Stable lane objects replace swapping mutable document fields. GPU state
// remains on the single render queue; receipts certify CPU packet admission.
const lanes = new RenderLaneStates()
let laneState = lanes.get('canvas')
let activeLane: RenderLaneName = 'canvas'
function selectLane(name: RenderLaneName) {
  if (name === activeLane) return
  laneState = lanes.get(name)
  activeLane = name
  tileCache = tileCaches.owner(name)
}

let sharedWasmModule: WebAssembly.Module | undefined

async function engine(state = laneState) {
  if (!state.enginePromise) {
    let attempt: Promise<RenderKernel> | undefined
    const pending = (async () => {
      try {
        const boot = () => initializeKernelModule(sharedWasmModule)
        // Warm only after a real request owns the render queue/GPU permit. Merely
        // constructing idle clients must not boot unlimited WASM/font workers.
        const font = preparation ? (await Promise.all([boot(), preparation.request(state.name, 'warm_resources')]), undefined) : await loadKernelResources(boot)
        const engine = new RenderKernel(new VectorEngine(), state.name, preparation)
        // The execution policy is pinned by the first envelope before any task
        // reaches this point and can never change afterwards.
        await engine.initialize(executionPolicy?.imageMips === true, font)
        return engine
      } catch (error) {
        // A failed initialization must not poison the lane: the next admitted
        // request starts a fresh promise instead of reusing the rejection.
        if (attempt && state.enginePromise === attempt) state.enginePromise = undefined
        throw error
      }
    })()
    attempt = pending
    state.enginePromise = pending
  }
  return state.enginePromise
}
/** Deterministic asset access through the wasm engine: base decode for level
 * 0, the shared mip chain above it. Level surfaces come from the same cached
 * // decode, so reloads reproduce identical bytes. Level-0 decodes first
 * consult the persistent image cache (frozen kernel outputs; Electron keeps
 * the store on disk, browsers in IndexedDB) and write back on miss, so a
 * reopened document skips re-decoding its imported bitmaps. */
const diskImageCache = new DecodedImageCache()
const imagePersistence = { key: imageCacheKey, read: readCachedImage, write: writeCachedImage }
let renderingImages: ImageContext | undefined
const managedImageLoader = managedSceneImageLoader(diskImageCache, () => {
  if (!renderingImages) throw Error('Image decoder has no render owner')
  return renderingImages
}, imagePersistence)
/** Capture after ordered synchronization. Only a proven same-document fork
 * shares residency; request/lane ownership and async cancellation stay separate. */
function sceneImageHydration(kernel: RenderKernel, current: () => boolean) {
  const lane = activeLane, state = laneState, generation = state.documentGeneration, resources = state.resourceGeneration, promise = state.enginePromise
  const owner = laneState.decodedImageOwner
  const settings = kernel.color_settings()
  const context: ImageContext = { kernel, resourceOwner: owner, settings, imageMips: executionPolicy?.imageMips, scope: decodedImageScope(owner, settings) }
  const ownerCurrent = () => lanes.get(lane) === state && state.documentGeneration === generation &&
    state.resourceGeneration === resources && state.enginePromise === promise && state.decodedImageOwner === owner &&
    kernel.color_settings() === context.settings
  context.ownerCurrent = ownerCurrent
  const hydration = new SceneImageHydration(diskImageCache, context, imagePersistence, ownerCurrent, current)
  return async (scene: GpuScene, isCurrent = current) => {
    const requestCurrent=()=>activeLane===lane&&laneState===state&&ownerCurrent()&&isCurrent()
    if(!requestCurrent())throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
    const hydrationStarted=terminalDiagnostics.enabled?performance.now():0
    terminalDiagnostics.record('hydrate-start',{requestId:diagnosticRequestId})
    // This render owns the GPU queue across hydration. Bind its exact source
    // before consulting the optional upload hint; a previous lane's owner must
    // never suppress this lane's resource preparation.
    renderingImages = { ...context, current: requestCurrent }
    await failureAttempt(6, () => hydration.hydrate(scene, requestCurrent, (uri, level) => gpu?.hasUploadedImageSource(scene, uri, level) === true))
    terminalDiagnostics.record('hydrate',{requestId:diagnosticRequestId,durationMs:performance.now()-hydrationStarted})
    // RenderWorkQueue owns the entire gpu.render promise. Its only priority
    // yield is after completed tile delivery, so another lane cannot rebind
    // this decoder while a GPU render is awaiting driver work.
    if(!requestCurrent())throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
    renderingImages = { ...context, current: requestCurrent }
  }
}
type HydrateSceneImages = ReturnType<typeof sceneImageHydration>
// A message task yields to control messages without clamped per-tile timers.
// The worker queue has one active render, so there is only one pending waiter.
const previewTaskChannel = new MessageChannel()
let previewTaskWaiter: (() => void) | undefined
previewTaskChannel.port1.onmessage = () => {
  const resolve = previewTaskWaiter
  previewTaskWaiter = undefined
  resolve?.()
}
function yieldPreviewTask() {
  return new Promise<void>((resolve) => {
    previewTaskWaiter = resolve
    previewTaskChannel.port2.postMessage(0)
  })
}
const queue = new RenderWorkQueue()
type ResidentPose={terminal?:boolean;promoteStandby?:boolean;committed?:boolean;forceExact?:boolean;slot:number;transforms:Record<string,Matrix>;input:import('./interaction-layers').InteractionInput & {owner?:string}}
type CapturedClippedRelease = {
  slot:number; texture:object; driver:Driver; frame:NonNullable<typeof displayFrame>;
  document:DesignDocument; contract:string; input: ResidentPose['input'];
}
type PoseSession={pageId:string;firstInputWithoutCache?:boolean;retainedBoardStandby?:boolean;capturedRelease?:CapturedClippedRelease;phasePixels?:ClippedPhaseReplay;phaseStarted?:boolean;phaseInputClosed?:boolean;phaseAnchorsDisabled?:boolean;phaseCommit?:{ transform: Matrix; texture: object };renderedRoot?:RenderedRootPose;canvasOwner?:object;baseFill?:{x:number;y:number;width:number;height:number};softEffectPreview?: boolean;bitmapPreviewOnly?:boolean;reuse?:ResidentPoseReuse;nativePosePending?:boolean;controller:AbortController;slot:number;document:DesignDocument;baseDocument:DesignDocument;scene:GpuScene;poseLeafBaseCurves?:Float32Array<ArrayBuffer>;retainedPoseArena?:CurveArenaSlot;
  origins:ReadonlyMap<string,readonly[number,number]>;
  vectorTranslationBasis?: ReturnType<typeof captureTranslationBasis>;
  patch?:TranslationPatchSession;native?:boolean;affine?:boolean;fixedWindow?:boolean;clippedBoard?:boolean;boundedLeaf?:boolean;window:import('./gpu/types').Rect;options:string;terminalOptions?:string;stopped:boolean;input?:ResidentPose['input'] & {owner?:string};bounds?:{x:number;y:number;width:number;height:number};
  /** Transforms of the last motion-affine-preview pose. While set, incoming
   * main-thread display frames are reprojected with the same content affine so
   * a React repaint cannot snap the cached texture back to its base pose. */
  affineContentRoot?:string;affineContentRoots?:readonly string[];affinePreview?:Record<string,Matrix>}
let poseSession:PoseSession|undefined,pendingPose:ResidentPose|undefined,poseQueued=false
let canonicalTileRepair: { before:object; after:object; pageId:string; node:string; damage:NonNullable<PaintDamage['nativeDisplay']> } | undefined
let canonicalTileHistory: { document:DesignDocument; owner:object; after:object;
  damage: NonNullable<PaintDamage['nativeDisplay']>; driver:Driver;
  epoch:number; pageId:string; localFonts?:string } | undefined
let recentClippedPhases: {
  phase: ClippedPhaseReplay; document: DesignDocument; pageId: string; contract: string;
  timer: ReturnType<typeof setTimeout>; release?: CapturedClippedRelease;
} | undefined

function disposeRecentClippedPhases() {
  const recent = recentClippedPhases
  if (!recent) return
  recentClippedPhases = undefined
  clearTimeout(recent.timer)
  recent.phase.dispose()
}

function retainClippedPhases(session: PoseSession, release: CapturedClippedRelease) {
  const phase = session.phasePixels
  if (!phase?.populated || !desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_PHASE_RETAIN)) return
  disposeRecentClippedPhases()
  session.phasePixels = undefined
  phase.bindSession()
  // Keep one bounded atlas through an immediate Undo and repeated gesture.
  recentClippedPhases = {
    phase, document: session.baseDocument, pageId: session.pageId, contract: release.contract,
    release, timer: setTimeout(disposeRecentClippedPhases, 5000),
  }
}

function recordAcceptedClippedRelease(frame: NonNullable<typeof displayFrame>) {
  const recent = recentClippedPhases, release = recent?.release
  if (!recent || !release || frame.interaction || !recent.phase.sameViewport(frame) ||
    !frame.items.some(item => item.active && item.tile.gpuTile === release.slot)) return
  recent.release = undefined
  if (gpu?.driver !== release.driver || release.driver.lost ||
    release.driver.presentedContentToken?.(release.slot) !== release.texture) return
  try { recent.phase.record(release.slot, release.document.nodes[recent.phase.id].transform) }
  catch { disposeRecentClippedPhases() }
}

function takeClippedPhases(session: PoseSession, driver: Driver, id: string) {
  const recent = recentClippedPhases
  if (!recent) return
  if (recent.phase.id !== id || recent.pageId !== session.pageId || !recent.phase.ownsDevice(driver) ||
    !recent.phase.sameViewport(displayFrame) ||
    recent.contract !== clippedReleaseContract(JSON.parse(session.options)) ||
    !equalValue(recent.document, session.baseDocument)) {
    disposeRecentClippedPhases()
    return
  }
  recentClippedPhases = undefined
  clearTimeout(recent.timer)
  recent.phase.bindSession(session.controller.signal)
  return recent.phase
}
/** Motion-time content preview (default on; set VITE_DESIGN_MOTION_AFFINE_PREVIEW=0
 * to disable). During a rotate/scale gesture, or a pure translation of an isolated
 * full-viewport capture, the cached native pose texture is reprojection-transformed
 * on the GPU instead of re-rasterized per pointer sample. A quiet window then
 * renders the exact frame, and terminal/release always renders exact. */
const MOTION_AFFINE_PREVIEW = import.meta.env.VITE_DESIGN_MOTION_AFFINE_PREVIEW !== '0'
const MOTION_AFFINE_QUIET_MS = 64
const affinePreviewQuiet = new MotionAffineQuietWindow<PoseSession, ResidentPose>(MOTION_AFFINE_QUIET_MS,
  (session, pose) => {
    if (poseSession !== session || session.stopped || session.controller.signal.aborted) return
    // Re-queue the latest previewed pose forcing the exact native render. A
    // newer pending pose (if any) supersedes it through the normal queue; a
    // terminal pending pose already owns the exact path and must not be replaced.
    if (!pendingPose || pendingPose.slot !== session.slot ||
        (!pendingPose.terminal && (pendingPose.input?.sequence ?? 0) <= (pose.input?.sequence ?? 0))) {
      pendingPose = { ...pose, forceExact: true }
    }
    schedulePose()
  })
/** Coverage of the texture that is already on the slot. A window grown for a
 * pose that has not been rasterized is not part of this proof. */
function captureCoversDisplay(session: PoseSession) {
  const frame = displayFrame
  if (!frame || !(frame.view.zoom > 0)) return false
  const scale = session.scene.view.zoom, base = session.window, view = frame.view, camera = session.scene.view
  const left = -view.x / view.zoom * scale + camera.x, top = -view.y / view.zoom * scale + camera.y
  const displayRight = left + frame.width / view.zoom * scale, displayBottom = top + frame.height / view.zoom * scale
  const epsilon = 1e-7
  return scale === view.zoom * frame.dpr &&
    base.x <= left + epsilon && base.y <= top + epsilon &&
    base.x + base.w >= displayRight - epsilon && base.y + base.h >= displayBottom - epsilon
}
function pureContentTranslation(session: PoseSession, pose: ResidentPose) {
  const ids = Object.keys(pose.transforms)
  if (ids.length !== 1 || ids[0] !== session.affineContentRoot) return false
  const base = session.baseDocument.nodes[ids[0]]?.transform, next = pose.transforms[ids[0]]
  return !!base && base.length === 6 && next.length === 6 &&
    next.slice(0, 4).every((value, index) => Object.is(value, base[index]))
}
function contentMotionEligible(session: PoseSession, pose: ResidentPose, compileInFlight = false) {
  const coversDisplay = captureCoversDisplay(session)
  const admission = { enabled: MOTION_AFFINE_PREVIEW, terminal: pose.terminal, forceExact: pose.forceExact,
    coversDisplay, compileInFlight, transforms: pose.transforms, session, scene: session.scene }
  if (session.affine) return motionAffineEligible(admission)
  return motionTranslationEligible({ ...admission, pureTranslation: pureContentTranslation(session, pose) })
}
function offerMotionPreview(session: PoseSession, pose: ResidentPose, compileInFlight = false) {
  if (session.stopped || session.slot !== pose.slot || pose.terminal || pose.forceExact) return false
  if (!contentMotionEligible(session, pose, compileInFlight)) return false
  if (!presentAffinePreview(session, pose)) return false
  affinePreviewQuiet.arm(session, pose)
  return true
}
function restoreNewerMotionPreview(session: PoseSession) {
  const pending = pendingPose
  if (!pending || pending.slot !== session.slot || pending.terminal || pending.forceExact) return
  if ((pending.input?.sequence ?? 0) <= (session.input?.sequence ?? 0)) return
  offerMotionPreview(session, pending, true)
}
type BitmapCommit = {
  id: number; transforms: Record<string, Matrix>; view: KernelOptions['view']; width: number; height: number
  source: SynchronizedAuthoredProof; baseRevision: number; wire: string; patch: DocumentPatch
  prepared?: Promise<{ kernel: RenderKernel; priorPixelOwner: object; damage: PromiseSettledResult<string> } | undefined>
}
type CanvasCommit = {
  id: number; source: SynchronizedAuthoredProof; baseRevision: number; wire: string; analyticZoom: number | undefined
  prepared?: Promise<{ kernel: RenderKernel; priorPixelOwner: object; damage: PromiseSettledResult<string> } | undefined>
}
let pendingBitmapCommit: BitmapCommit | undefined
let pendingCanvasCommit: CanvasCommit | undefined
let renderingBitmapRelease: ResidentPose | undefined

function prepareCanvasCommit() {
  const commit = pendingCanvasCommit, canvas = lanes.get('canvas'), engine = canvas.enginePromise
  if (!commit || commit.prepared || !engine) return
  commit.prepared = (async () => {
    const kernel = await engine
    if (!await kernel.supportsAcknowledgedPatches() || pendingCanvasCommit !== commit || synchronizedAuthored.get('canvas') !== commit.source ||
        canvas.loadedRevision !== commit.baseRevision || canvas.synchronizedInteractionDocument !== commit.source.document ||
        canvas.deferredInteractionDocument || !samePreparationReceipt(kernel.preparationStateReceipt, commit.source.receipt)) return
    const priorPixelOwner = kernel.contentIdentity
    try {
      const value = await kernel.apply_document_patch_with_damage(commit.wire, commit.source.receipt, undefined, commit.analyticZoom)
      return { kernel, priorPixelOwner, damage: { status: 'fulfilled' as const, value } }
    } catch (reason) {
      return { kernel, priorPixelOwner, damage: { status: 'rejected' as const, reason } }
    }
  })().catch(() => undefined)
}

function prepareBitmapCommit() {
  const commit = pendingBitmapCommit, pose = renderingBitmapRelease, frame = displayFrame, canvas = lanes.get('canvas')
  const engine = canvas.enginePromise
  if (!commit || commit.prepared || !pose || !frame || !engine || !samePoseTransforms(commit.transforms,pose.transforms) ||
      !frame.items.some(item => item.active && item.tile.gpuTile === pose.slot) ||
      frame.view.x*frame.dpr !== commit.view.x || frame.view.y*frame.dpr !== commit.view.y ||
      frame.view.zoom*frame.dpr !== commit.view.zoom || Math.ceil(frame.width*frame.dpr) !== commit.width ||
      Math.ceil(frame.height*frame.dpr) !== commit.height) return
  // The compact edit is already first in the canvas queue. Its receipt is
  // independent of the interaction engine, so it can apply while that engine
  // is encoding the released pose. The usual canvas task publishes the result.
  commit.prepared = (async () => {
    const kernel = await engine
    if (!await kernel.supportsAcknowledgedPatches() || pendingBitmapCommit !== commit || synchronizedAuthored.get('canvas') !== commit.source ||
        canvas.loadedRevision !== commit.baseRevision || canvas.synchronizedInteractionDocument !== commit.source.document ||
        canvas.deferredInteractionDocument || !samePreparationReceipt(kernel.preparationStateReceipt,commit.source.receipt)) return
    const priorPixelOwner = kernel.contentIdentity
    try {
      const value = await kernel.apply_document_patch_with_damage(commit.wire, commit.source.receipt, commit.patch)
      return { kernel, priorPixelOwner, damage: { status: 'fulfilled' as const, value } }
    } catch (reason) {
      return { kernel, priorPixelOwner, damage: { status: 'rejected' as const, reason } }
    }
  })().catch(() => undefined)
}
let bitmapRelease: {
  session: PoseSession; driver: Driver; input: ResidentPose['input']; viewport: NonNullable<typeof displayFrame>
} | undefined

function obsoleteBitmapFrame(frame: NonNullable<typeof displayFrame>) {
  const release = bitmapRelease
  return !!release && release.session === poseSession && release.driver === gpu?.driver && !release.session.stopped &&
    frame.interaction && frame.input?.owner === release.input.owner &&
    (frame.input?.sequence ?? Infinity) < release.input.sequence &&
    sameDisplayViewport(frame,release.viewport) && frame.items.some(item => item.active && item.tile.gpuTile === release.session.slot)
}

let heldBitmapViewport: {
  commit: BitmapCommit; session: PoseSession; frame: NonNullable<typeof displayFrame>; driver: Driver; published?: boolean
  sample?: Record<string, unknown>
} | undefined
let heldCanvasViewport: {
  commitId?: number; session: PoseSession; frame: NonNullable<typeof displayFrame>; driver: Driver; published?: boolean
  timer?: ReturnType<typeof setTimeout>
} | undefined
function releaseHeldCanvasViewport(present = false) {
  const held = heldCanvasViewport
  if (!held) return
  heldCanvasViewport = undefined
  if (held.timer !== undefined) clearTimeout(held.timer)
  if (present && !held.published && !held.driver.lost && gpu?.driver === held.driver &&
      poseSession === held.session && !held.session.stopped && displayFrame === held.frame) {
    held.driver.presentFrame?.(held.frame)
  }
}

function resumeBitmapViewport() {
  const previous = heldBitmapViewport
  heldBitmapViewport = undefined
  if (!previous || gpu?.driver !== previous.driver) return
  if (!previous.published && previous.sample && poseSession === previous.session && !previous.session.stopped)
    reportDisplay(previous.sample)
  if (displayFrame === previous.frame) scheduleDisplayFrame()
}
function reportPoseSample(session: PoseSession, publication: Record<string, unknown>) {
  const held = heldBitmapViewport
  if (held?.session === session && held.frame === displayFrame) held.sample = publication
  else reportDisplay(publication)
}

/** Message handlers can replace this queue while native preparation awaits. */
function latestPendingPose():ResidentPose|undefined{return pendingPose}
const frozenOverlayPoses=new FrozenResidentOverlayPoses()
/** Borrow only a completed full-quality native pose on the canonical
 * pixel lattice. Its retained texture is authoritative inside the declared
 * window only. The canvas kernel independently supplies the damage. */
function localRepairSource(session: PoseSession | undefined, next:DesignDocument | undefined, driver:Driver,
  view:KernelOptions['view'], contract:string, damage:Rect, canvasOwner:object, overviewBitmap=false,
  rejected?:(reason:number)=>void) {
  if (!session?.native || session.bitmapPreviewOnly || !session.input || !session.reuse || !next) { rejected?.(1); return }
  if (session.canvasOwner!==canvasOwner) { rejected?.(2); return }
  const scene=session.scene, window=scene.interactionWindow, output=scene.output, ids=scene.interactionSelection
  const boundedLeaf = import.meta.env.VITE_DESIGN_ANALYTIC_POSE_DEMAND !== '0' && session.boundedLeaf &&
    !session.affine && scene.coherentSamples === false && !scene.integratedBlur && !scene.colorManagement
  const content=scene.interactionContentWindow??window
  if ((!overviewBitmap && !scene.interactionLocalFootprint && !boundedLeaf) || scene.gestureSoftEffects || scene.displayFilters || scene.displayMaterialSource ||
      scene.displayImageSource || scene.displayTentRadius || scene.linearRetainedCapture || scene.resolve || scene.presentation ||
      scene.softwareRaster || !window || !output || ids?.length!==1 ||
      (!overviewBitmap && !boundedLeaf && !isInnerShadowFill(next.nodes[ids[0]])) ||
      scene.view.x!==view.x || scene.view.y!==view.y || scene.view.zoom!==view.zoom) { rejected?.(3); return }
  if (!content || content.x>damage.x || content.y>damage.y ||
      content.x+content.w<damage.x+damage.w || content.y+content.h<damage.y+damage.h) { rejected?.(4); return }
  // gpuPageBackground only asks the compiler for support metadata.
  if (pixelSourceContract({...JSON.parse(session.options),gpuPageBackground:true})!==contract) { rejected?.(5); return }
  const doc=session.patch?.snapshot()??session.document, texture=driver.presentedContentToken?.(session.slot)
  if (!texture) { rejected?.(6); return }
  if (!equalValue(doc,next)) { rejected?.(9); return }
  if (!session.reuse.matches({scene,driver,texture,window,transforms:{[ids[0]]:next.nodes[ids[0]].transform}})) {
    rejected?.(10); return
  }
  return {id:session.slot,texture,rect:output}
}

/** A finished pose is visible only inside the union of its initial and current
 * fill. Keep this pixel-space contract on the scene for both display and repair. */
function innerShadowContentWindow(session:PoseSession, scene:GpuScene, window:Rect, ids:string[]):Rect|undefined {
  const original=session.baseFill, fill=ids.length===1 && scene.nodes[ids[0]]?.fill.rect
  if(!original || !fill || !scene.nativeInteraction || !scene.interactionLocalFootprint ||
      scene.gestureSoftEffects || session.softEffectPreview || !isInnerShadowFill(session.baseDocument.nodes[ids[0]]) ||
      ![original.x,original.y,original.width,original.height].every(Number.isFinite) || original.width<=0 || original.height<=0)return
  const {x,y,zoom}=scene.view
  // The analytic damage certificate includes two design units around the
  // path and the canvas repair rounds it outward on the device lattice.
  const pad = import.meta.env.VITE_DESIGN_ANALYTIC_POSE_DEMAND !== '0' && scene.coherentSamples === false
    ? Math.ceil(2 * zoom) + 4 : 2
  const left=Math.max(window.x,Math.min(original.x*zoom+x,fill.x)-pad)
  const top=Math.max(window.y,Math.min(original.y*zoom+y,fill.y)-pad)
  const right=Math.min(window.x+window.w,Math.max((original.x+original.width)*zoom+x,fill.x+fill.w)+pad)
  const bottom=Math.min(window.y+window.h,Math.max((original.y+original.height)*zoom+y,fill.y+fill.h)+pad)
  if(right>left && bottom>top)return {x:left,y:top,w:right-left,h:bottom-top}
}

function terminalVectorWindow(scene:GpuScene, window:Rect, id:string):Rect {
  const node=scene.nodes[id], output=scene.output
  if (!node || !output) return window
  const ink = guardedPixelWindow(guardedPixelWindow(node.rect))
  const left = Math.min(window.x,ink.x), top = Math.min(window.y,ink.y)
  const right = Math.max(window.x+window.w,ink.x+ink.w)
  const bottom = Math.max(window.y+window.h,ink.y+ink.h)
  if (left < output.x || top < output.y || right > output.x+output.w || bottom > output.y+output.h ||
      left === window.x && top === window.y && right === window.x+window.w && bottom === window.y+window.h) return window
  return {x:left,y:top,w:right-left,h:bottom-top}
}

function displayedOverlayAffines(frame:import('./gpu/resident-presenter').ResidentFrame) {
  const affines=gpu?resolveResidentOverlayFrame(frame,gpu.driver,poseSession,frozenOverlayPoses):undefined
  if(!gpu&&frame.overlayPoseSlot!==undefined)frame.overlay=undefined
  // A stopped session is the affine rebase gap: the texture is still the
  // previous pose, so chrome must not take the new rotation alone.
  return stickyPresentedAffines(affines,poseSession?.stopped===true)
}
function rebasePose(pose:ResidentPose,expandCapture=false){
  if (bitmapRelease?.session.slot === pose.slot) bitmapRelease = undefined
  if (affinePreviewQuiet.session?.slot === pose.slot) affinePreviewQuiet.cancel()
  if(poseSession?.slot===pose.slot){
    poseSession.stopped=true;poseSession.controller.abort()
    if(gpu)frozenOverlayPoses.freeze(gpu.driver,poseSession.slot,poseSession.scene,poseSession.renderedRoot)
  }
  if(pendingPose?.slot===pose.slot)pendingPose=undefined
  reportDisplay({residentSample:{slot:pose.slot,...pose.input,needsRebase:true,expandCapture}})
}
function presentSampledPose(session:PoseSession,pose:ResidentPose,bounds:{x:number;y:number;width:number;height:number}) {
  if (bitmapRelease?.session === session && pose.input.sequence >= bitmapRelease.input.sequence) bitmapRelease = undefined
  // An exact native pose replaces the cached texture; retire the motion preview.
  session.affinePreview=undefined
  session.input=pose.input;session.bounds=bounds
  if(displayFrame&&displayFrame.items.some(item=>item.active&&item.tile.gpuTile===session.slot)){
    const view=displayFrame.view
    displayFrame={...displayFrame,interaction:true,affinePreview:undefined,input:pose.input,items:displayFrame.items.map(item=>item.tile.gpuTile===session.slot
      ?{...item,affine:undefined,clip:{left:bounds.x*view.zoom+view.x,top:bounds.y*view.zoom+view.y,width:bounds.width*view.zoom,height:bounds.height*view.zoom}}:item)}
    displayCoverageVersion={};displayFrame.overlayAffines=displayedOverlayAffines(displayFrame)
    const commit = pendingBitmapCommit, driver = gpu?.driver
    const { width, height, dpr } = displayFrame
    if (commit && driver?.captureInteractionViewport && atomicDisplay && pose.terminal && session.native &&
        session.affine && session.scene.interactionFixedMask && !session.scene.gestureSoftEffects && !session.bitmapPreviewOnly &&
        samePoseTransforms(commit.transforms, pose.transforms) && Math.ceil(width * dpr) === commit.width &&
        Math.ceil(height * dpr) === commit.height && view.x*dpr === commit.view.x && view.y*dpr === commit.view.y &&
        view.zoom*dpr === commit.view.zoom) {
      heldBitmapViewport = { commit, session, frame: displayFrame, driver }
      releaseHeldCanvasViewport(false)
    } else if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
        driver && atomicDisplay && (pose.terminal || !!pendingCanvasCommit) && session.native &&
        !session.scene.gestureSoftEffects && !session.bitmapPreviewOnly &&
        (pendingCanvasCommit || (session.boundedLeaf && !session.scene.interactionLocalFootprint))) {
      heldBitmapViewport = undefined
      releaseHeldCanvasViewport(false)
      const entry: NonNullable<typeof heldCanvasViewport> = {
        commitId: pendingCanvasCommit?.id,
        session,
        frame: displayFrame,
        driver,
      }
      if (entry.commitId === undefined) {
        entry.timer = setTimeout(() => {
          if (heldCanvasViewport === entry) releaseHeldCanvasViewport(true)
        }, hostTiming.releaseMs)
      }
      heldCanvasViewport = entry
    } else {
      heldBitmapViewport = undefined
      releaseHeldCanvasViewport(false)
      if (!obsoleteBitmapFrame(displayFrame)) driver?.presentFrame?.(displayFrame)
    }
  }
  // The raster that just landed can be older than the pointer. Put the cached
  // texture back on the latest pose before the browser samples this turn.
  // A held terminal bitmap is the release handoff; leave that frame in place.
  if (heldBitmapViewport?.session !== session) restoreNewerMotionPreview(session)
}
/** Independent resident copies can display a newer hit while a miss prepares
 * its native graph. The compiled scene and ordered native mutations stay in
 * the render queue; only produced pixels and their chrome advance here. */
function replayClippedPose(session: PoseSession, pose: ResidentPose, started=performance.now(),
  allowTerminal=false, work?: {compileMs:number;sceneUpdateBytes:number;graphMs:number;finishMs:number;posePrepareMs:number;drawCalls:number}) {
  const phase = session.phasePixels, driver = gpu?.driver, frame = displayFrame
  const output = session.scene.output
  const committing = allowTerminal && pose.terminal && desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_PHASE_COMMIT)
  if (!phase || !driver?.replacePresented || driver.lost || !phase.ownsDevice(driver) || !output || session.stopped ||
      session.controller.signal.aborted || (session.phaseInputClosed || pose.terminal) && !committing ||
      !session.input?.owner || pose.input.owner !== session.input.owner ||
      pose.input.sequence <= (session.input?.sequence ?? -1) || Object.keys(pose.transforms).length !== 1 ||
      !phase.sameViewport(frame) || !frame?.items.some(item=>item.active&&item.tile.gpuTile===session.slot)) return false
  const transform = pose.transforms[phase.id]
  if (!Array.isArray(transform) || transform.length !== 6 || !transform.every(Number.isFinite)) return false
  const replay = phase.find(transform)
  const next = replay && phase.show(replay, pose.terminal ? undefined : session.slot)
  if (next === undefined) return false
  if (committing && pose.committed &&
    desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_DIRECT_RELEASE) &&
    nativeClippedViewport(session.scene, frame) &&
    storeClippedRelease(session, driver, frame, next, phase.id, pose)) {
    // The canvas consumes this exact cached pose after the authored commit.
    // Leave the current bitmap up until that revision reaches the window.
    terminalDiagnostics.record('cache', { pageCommitStage: 3, pageCommitReason: 8, inputSequence: pose.input.sequence })
    return true
  }
  driver.replacePresented(session.slot, next)
  const texture = committing ? driver.presentedContentToken?.(session.slot) : undefined
  session.phaseCommit = texture ? { transform: [...transform] as Matrix, texture } : undefined
  const { x, y, zoom } = session.scene.view
  session.renderedRoot = { id: phase.id, matrix: [zoom, 0, 0, zoom, transform[4] * zoom + x, transform[5] * zoom + y] }
  session.scene.queuedClippedMotion = !!driver.waitForSubmittedWork
  const bounds = { x: (output.x - x) / zoom, y: (output.y - y) / zoom, width: output.w / zoom, height: output.h / zoom }
  presentSampledPose(session, pose, bounds)
  reportDisplay({residentSample:{slot:session.slot,...pose.input,bounds,total:performance.now()-started,
    phaseReplay:true,nativePose:true,compileMs:0,graphMs:0,finishMs:0,posePrepareMs:0,translationMs:0,
    sceneUpdateBytes:0,geometryUploadBytes:0,fieldUploadBytes:0,...work,
    signature:displayFrame?residentFrameSignature(displayFrame):undefined}})
  return true
}

function clippedReleaseContract(options:Record<string,unknown>) {
  // Curve packing and the request for background metadata do not enter the
  // painter. Normalize the disabled checkerboard spelling across callers.
  const {clippedPoseEncoding:_encoding,gpuPageBackground:_background,...render}=options
  return pixelSourceContract({...render,checkerboard:render.checkerboard??false})
}
function nativeClippedViewport(scene:GpuScene,frame:NonNullable<typeof displayFrame>) {
  const output=scene.output
  return !!output && !scene.resolve && !scene.presentation && !scene.colorManagement &&
    !scene.transparent && !scene.checkerboard && !scene.grid && !scene.softwareRaster &&
    !scene.displayFilters && !scene.displayImageSource && !scene.displayMaterialSource &&
    !scene.displayTentRadius && !scene.linearRetainedCapture && !scene.gestureSoftEffects &&
    !scene.interactionLocalFootprint && !scene.interactionFixedMask &&
    frame.view.zoom*frame.dpr===scene.view.zoom &&
    scene.view.x-frame.view.x*frame.dpr===output.x && scene.view.y-frame.view.y*frame.dpr===output.y &&
    frame.width*frame.dpr===output.w && frame.height*frame.dpr===output.h
}
function clippedReleaseViewport(session: PoseSession, pose: ResidentPose, scene: GpuScene, driver: Driver) {
  const frame = displayFrame
  return frame && pose.terminal && pose.committed && session.patch &&
    driver.presentedContentToken && !driver.displayMath && !driver.lost &&
    desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_DIRECT_RELEASE) &&
    nativeClippedViewport(scene, frame) ? frame : undefined
}
function retireCapturedClippedRelease(session:PoseSession) {
  const capture=session.capturedRelease
  session.capturedRelease=undefined
  if(capture)capture.driver.releasePresented?.([capture.slot])
}
function storeClippedRelease(session: PoseSession, driver: Driver, frame: NonNullable<typeof displayFrame>, slot: number, id: string, pose: ResidentPose) {
  const texture = driver.presentedContentToken?.(slot)
  if (!texture) return false
  const root = session.baseDocument.nodes[id]
  if (!root) return false
  const document = applyDocumentPatch(session.baseDocument, {
    fields: {}, nodes: { [id]: { ...root, transform: [...pose.transforms[id]] } },
  })
  const capture: CapturedClippedRelease = {
    slot, texture, driver, frame, document,
    contract: clippedReleaseContract(JSON.parse(session.options)), input: pose.input,
  }
  retireCapturedClippedRelease(session)
  session.capturedRelease = capture
  session.controller.signal.addEventListener('abort', () => {
    if (session.capturedRelease === capture) retireCapturedClippedRelease(session)
  }, { once: true })
  return true
}
function capturedClippedPose(session: PoseSession | undefined, pose: ResidentPose | undefined) {
  return !!pose?.terminal && session?.capturedRelease?.input === pose.input
}

/** Reproject a display frame's cached resident slot onto the session's last
 * motion-preview pose. Chrome is authored at the current pose, so the overlay
 * affine correction is cleared. Returns undefined when no affine applies. */
function affinePreviewFrame(frame: import('./gpu/resident-presenter').ResidentFrame, session: PoseSession) {
  const transforms = session.affinePreview
  if (!transforms || !frame.interaction || session.stopped) return undefined
  if (!frame.items.some(item => item.active && item.tile.gpuTile === session.slot)) return undefined
  const content = residentContentAffines(session.scene, transforms)
  const ids = Object.keys(transforms)
  if (!ids.length) return undefined
  const affine = content[ids[0]]
  if (!affine) return undefined
  // Multi-select motion reprojection requires every moving root to share one
  // screen-space affine (always true for group/multi-select rotation or scale
  // around a shared pivot).
  for (let index = 1; index < ids.length; index += 1) {
    const other = content[ids[index]]
    if (!other || other.some((value, i) => Math.abs(value - affine[i]) > 1e-4)) return undefined
  }
  const bounds = session.bounds ?? { x: (session.window.x - session.scene.view.x) / session.scene.view.zoom,
    y: (session.window.y - session.scene.view.y) / session.scene.view.zoom,
    width: session.window.w / session.scene.view.zoom, height: session.window.h / session.scene.view.zoom }
  const view = frame.view
  return { ...frame, affinePreview: true, overlayAffines: undefined, overlayPoseSlot: undefined,
    items: frame.items.map(item => item.tile.gpuTile === session.slot
      ? { ...item, affine, clip: { left: bounds.x * view.zoom + view.x, top: bounds.y * view.zoom + view.y,
          width: bounds.width * view.zoom, height: bounds.height * view.zoom } }
      : item) }
}
/** Present the cached native pose texture with a GPU content affine instead of
 * re-rasterizing. The compiled session scene stays at the base pose; the affine
 * maps it onto the authored current pose. This is a transient preview frame
 * (affinePreview), never an exact/terminal certificate. */
function presentAffinePreview(session: PoseSession, pose: ResidentPose) {
  const driver = gpu?.driver
  if (!driver?.presentFrame || !displayFrame || session.stopped || session.controller.signal.aborted) return false
  session.affinePreview = pose.transforms
  const next = affinePreviewFrame(displayFrame, session)
  if (!next) { session.affinePreview = undefined; return false }
  session.input = pose.input
  displayFrame = { ...next, interaction: true, input: pose.input }
  displayCoverageVersion = {}
  heldBitmapViewport = undefined
  if (!obsoleteBitmapFrame(displayFrame)) driver.presentFrame(displayFrame)
  reportPoseSample(session, { residentSample: { slot: session.slot, ...pose.input, bounds: session.bounds,
    total: 0, nativePose: true, affinePreview: true, translationPreview: session.affine !== true,
    compileMs: 0, graphMs: 0, finishMs: 0, posePrepareMs: 0,
    translationMs: 0, sceneUpdateBytes: 0, geometryUploadBytes: 0, fieldUploadBytes: 0,
    signature: residentFrameSignature(displayFrame) } })
  return true
}
// While an old pose prepares or uses the GPU, the release input can revoke
// obsolete preparation or use the idle CPU lane to prepare one fresh packet.
let prioritizeTerminalPose: ((next: ResidentPose) => void) | undefined
let preparePendingMotion: ((next: ResidentPose) => void) | undefined
let checkPreparedPoseDisplay: (() => void) | undefined
function waitingForPoseSubmission(pose:ResidentPose) {
  return !pose.terminal && poseSession?.slot === pose.slot && poseSession.native === true &&
    gpu?.driver.hasDeferredPosePresentation?.(pose.slot) === true
}
function waitForPreparedPoseDisplay(pose: ResidentPose, signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    const finish = (ready: boolean) => {
      clearTimeout(limit)
      if (checkPreparedPoseDisplay === check) checkPreparedPoseDisplay = undefined
      signal.removeEventListener('abort', check)
      resolve(ready)
    }
    const check = () => {
      if (signal.aborted || pendingPose?.terminal || !waitingForPoseSubmission(pose)) finish(true)
    }
    // The presenter acknowledges a transferred bitmap outside the render
    // queue. Give it one display interval before abandoning CPU work.
    const limit = setTimeout(() => finish(false), hostTiming.poseWaitMs)
    checkPreparedPoseDisplay = check
    signal.addEventListener('abort', check, { once: true })
    check()
  })
}
function schedulePose(){
  if(poseQueued||!pendingPose||waitingForPoseSubmission(pendingPose))return
  poseQueued=true
  void queue.run(async()=>{
    let runningPose: ResidentPose | undefined
    type Advance={pose:ResidentPose; transforms:ResidentPose['transforms']; sequence:number; session:PoseSession; kernel:RenderKernel; previous:Record<string,Matrix>; mutated:boolean; motion?:AbortController; arena?:CurveArenaSlot}
    let advance:Advance|undefined, displacedAbsolutePose:Advance|undefined
    const ahead=new PrepareAhead<{packet:Awaited<ReturnType<RenderKernel['prepare_gpu_scene']>>|undefined; compileMs:number}>()
    const motionOvertaken = (old: Advance, next: ResidentPose) => {
      const { session } = old, shown = session.input, phase = session.phasePixels
      const transform = phase && next.transforms[phase.id]
      return !!shown && !!session.renderedRoot && shown.owner === old.pose.input.owner &&
        shown.owner === next.input.owner && shown.sequence > old.pose.input.sequence &&
        next.input.sequence > shown.sequence && !!phase && Array.isArray(transform) && !phase.find(transform)
    }
    const deferAdvanceRestore = (old: Advance) => {
      const lane=lanes.get('interaction')
      const last=old.session.patch?.snapshot()??old.session.document
      lane.interactionDocument=lane.deferredInteractionDocument=last
      lane.synchronizedInteractionDocument=undefined; lane.compiledScene=undefined
      synchronizedAuthored.delete('interaction')
      old.session.nativePosePending=true
    }
    const restoreAdvance=async(old:Advance)=>{
      // No other CPU mutation can enter this queue until the abandoned move
      // is drained. Restore the pre-advance state, including on stop/rebase.
      try { if (await old.kernel.apply_interaction_transforms(JSON.stringify(old.previous))) return } catch { /* reload the last published state */ }
      deferAdvanceRestore(old)
      if (poseSession===old.session) rebasePose(old.pose)
    }
    const discardAdvance=async(replacement?:ResidentPose)=>{
      if (!advance) return
      const old=advance;advance=undefined
      old.motion?.abort()
      await ahead.drain()
      releasePoseArena(old.arena); old.arena = undefined
      if (!old.mutated) return
      if (old.session === poseSession && capturedClippedPose(old.session, replacement)) {
        deferAdvanceRestore(old)
        return
      }
      const id=old.session.scene.interactionSelection?.[0], transform=id&&replacement?.transforms[id]
      if (desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_ABSOLUTE_RELEASE) &&
          replacement && old.motion && (replacement.terminal || motionOvertaken(old, replacement)) &&
          !displacedAbsolutePose && old.session===poseSession && !old.session.stopped &&
          old.session.clippedBoard && old.session.native && old.session.fixedWindow && old.session.patch &&
          newerPoseDisposition(old.pose,replacement)!=='none' && id && Object.keys(replacement.transforms).length===1 &&
          Array.isArray(transform) && transform.length===6 && transform.every(Number.isFinite) &&
          transform.slice(0,4).every((value,i)=>value===old.session.baseDocument.nodes[id]?.transform[i]) &&
          !old.session.phasePixels?.find(transform)) {
        // The next request overwrites the entire absolute pose. Keep a
        // rollback receipt until that mutation has really been accepted.
        displacedAbsolutePose=old
        old.session.nativePosePending=true
        return
      }
      await restoreAdvance(old)
    }
    // One admitted motion can finish while the mailbox accepts input. Once a
    // replay has overtaken it, give the first newer miss the raster turn.
    const nextPose = () => {
      const motion = advance?.motion
      if (advance && motion && !motion.signal.aborted && advance.session === poseSession &&
          !advance.session.stopped && pendingPose && pendingPose.slot === advance.pose.slot &&
          pendingPose.input.owner === advance.pose.input.owner && !pendingPose.terminal &&
          !motionOvertaken(advance, pendingPose)) return advance.pose
      return pendingPose
    }
    try{
      // Keep the next raster behind a pose whose display copy has not yet
      // reached this queue. A submitted copy can finish during preparation.
      for (let pose = nextPose(); pose; pose = nextPose()) {
        if (waitingForPoseSubmission(pose)) {
          if (!advance?.motion || !await waitForPreparedPoseDisplay(pose, advance.session.controller.signal)) break
          continue
        }
        if (pendingPose === pose) pendingPose = undefined
        runningPose=pose
        const session=poseSession
        if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
            advance && advance.session === session && !session?.stopped &&
            advance.pose !== pose && pose.terminal && !advance.motion?.signal.aborted &&
            terminalPoseDisposition(advance.pose, pose) === 'same' &&
            samePoseTransforms(advance.transforms, pose.transforms)) {
          advance.pose = pose
        }
        if (advance && (advance.pose!==pose || advance.session!==session || session?.stopped || capturedClippedPose(session, pose))) await discardAdvance(pose)
        if (capturedClippedPose(session, pose)) continue
        if(!session||session!==poseSession||session.stopped||session.slot!==pose.slot||!gpu?.driver.replacePresented)continue
        if (session.retainedBoardStandby && !clippedReleaseViewport(session, pose, session.scene, gpu.driver)) continue
        let terminalMaySupersede=!!session.scene.interactionLocalFootprint
        const current=()=>poseSession===session&&!session.stopped&&!session.controller.signal.aborted &&
          !(session.native && terminalMaySupersede && latestPendingPose()?.terminal &&
            (capturedClippedPose(session, latestPendingPose()) ||
              terminalPoseDisposition(pose,latestPendingPose())==='changed'))
        const started=performance.now()
        selectLane('interaction')
        const ids=Object.keys(pose.transforms)
        const invalidPose=!ids.length||ids.length>MAX_LIVE_SELECTION||ids.some(id=>{const m=pose.transforms[id];if(!session.scene.nodes[id]||!session.document.nodes[id]||!Array.isArray(m)||m.length!==6)return true;for(let i=0;i<6;i++)if(!Number.isFinite(m[i]))return true;return false})
        if(invalidPose){rebasePose(pose);break}
        const documentStarted=performance.now()
        const authoredPose = () => ({
          ...session.document,
          nodes: {
            ...session.document.nodes,
            ...Object.fromEntries(ids.map(id => [
              id, { ...session.document.nodes[id], transform: pose.transforms[id] },
            ])),
          },
        })
        const nativePreview = session.native && !pose.terminal && !session.scene.interactionFixedMask
        let document = session.patch || nativePreview ? undefined : authoredPose()
        const documentMs=performance.now()-documentStarted
        const scale=session.scene.view.zoom,base=session.window
        let affine=false;for(const id of ids){const m=pose.transforms[id],p=session.baseDocument.nodes[id]?.transform;for(let i=0;i<4;i++)if(m[i]!==p?.[i]){affine=true;break}}
        // Translation-localized captures cannot prove rotated paint/support.
        // Rebase once into a full-viewport, compiler-owned affine capture.
        if (affine && (!session.native || !session.affine)) { rebasePose(pose); break }
        const deltas = ids.map(id => previewTranslationDelta(session.scene, id, pose.transforms[id]))
        if (deltas.some(delta => !delta)) { rebasePose(pose); break }
        // session.window belongs to the initial capture. Native recompilation
        // replaces moved nodes, so their current previewSource cannot anchor a
        // cumulative displacement (a same-pose pointerup has delta zero).
        let minShiftX=0,minShiftY=0,maxShiftX=0,maxShiftY=0,invalidShift=false
        if(!(session.affine||session.fixedWindow))for(let index=0;index<ids.length;index++){
          const id=ids[index],shift=ids.length===1&&session.vectorTranslationBasis?session.vectorTranslationBasis(pose.transforms[id]):(()=>{const origin=session.origins.get(id);return origin&&residentPoseShift(origin,session.scene.nodes[id].matrix,deltas[index]!)})()
          if(!shift){invalidShift=true;continue}
          minShiftX=Math.min(minShiftX,shift.x);minShiftY=Math.min(minShiftY,shift.y);maxShiftX=Math.max(maxShiftX,shift.x);maxShiftY=Math.max(maxShiftY,shift.y)
        }
        if(invalidShift){rebasePose(pose);break}
        let x=base.x+minShiftX,y=base.y+minShiftY
        let right=base.x+base.w+maxShiftX,bottom=base.y+base.h+maxShiftY
        let coversDisplay=false
        if(displayFrame){
          const view=displayFrame.view,camera=session.scene.view
          const left=-view.x/view.zoom*scale+camera.x,top=-view.y/view.zoom*scale+camera.y
          const displayRight=left+displayFrame.width/view.zoom*scale,displayBottom=top+displayFrame.height/view.zoom*scale
          // Window coordinates use the same lattice, but converting to
          // world space and back can introduce a rounding error.
          const epsilon=1e-7
          coversDisplay=scale===view.zoom*displayFrame.dpr&&
            x<=left+epsilon&&y<=top+epsilon&&right>=displayRight-epsilon&&bottom>=displayBottom-epsilon
          x=Math.max(x,left);y=Math.max(y,top)
          right=Math.min(right,displayRight);bottom=Math.min(bottom,displayBottom)
        }
        if(right<=x||bottom<=y){rebasePose(pose);break}
        // Move the cached capture with this pointer sample. The quiet window
        // and the terminal/release pose still render exact.
        if (offerMotionPreview(session, pose)) continue
        // An exact native render (terminal, quiet-window, or ineligible pose)
        // supersedes any armed preview quiet window for this session.
        if (affinePreviewQuiet.session === session) affinePreviewQuiet.cancel()
        const ownsSelection = ids.length===session.origins.size&&ids.every(id=>session.origins.has(id))
const fullNativeViewport = session.native === true && coversDisplay && ownsSelection && !session.scene.interactionLocalFootprint
        const fullNativePose = fullNativeViewport
        const fullNativeAffine = fullNativeViewport && session.affine === true
        const clippedTranslation = fullNativeViewport && session.clippedBoard === true && !session.affine
        const terminalTransport = session.native && (!session.affine || fullNativeAffine) && ownsSelection && !session.scene.interactionLocalFootprint
          ? 'confirmed-curves' : 'inline-lz4'
        const terminalOptions = fullNativeViewport && !session.affine ? session.terminalOptions : undefined
        const boundedTextPatch = session.boundedLeaf && !session.affine && ids.length === 1 &&
          session.baseDocument.nodes[ids[0]]?.kind === 'text'
        const boundedVectorQueue = import.meta.env.VITE_DESIGN_CANONICAL_VECTOR_POSE_QUEUE !== '0' &&
          session.boundedLeaf && session.patch && !session.affine && ids.length === 1 &&
          session.baseDocument.nodes[ids[0]]?.kind === 'vector' && session.scene.view.zoom < 2
        const leafOutput = session.scene.output
        const boundedInnerShadow = session.boundedLeaf && !!session.patch && ids.length === 1 &&
          session.scene.interactionLocalFootprint === true && !!leafOutput && leafOutput.w * leafOutput.h <= 262144 &&
          isInnerShadowFill(session.baseDocument.nodes[ids[0]])
        const queuedLeaf = import.meta.env.VITE_DESIGN_QUEUED_NATIVE_LEAF !== '0' && session.native &&
          (boundedTextPatch || boundedVectorQueue || boundedInnerShadow) && ownsSelection && !session.affine && !session.softEffectPreview &&
          !session.bitmapPreviewOnly && !session.scene.softwareRaster && !session.scene.colorManagement &&
          !session.scene.displayFilters && !session.scene.displayMaterialSource && !session.scene.displayImageSource &&
          !session.scene.displayTentRadius && session.scene.coherentSamples === false &&
          !!leafOutput && leafOutput.w * leafOutput.h <= 524288
        const prepareMotionAhead = import.meta.env.VITE_DESIGN_CLIPPED_POSE_AHEAD !== '0' &&
          (!!terminalOptions && !!session.patch || queuedLeaf && !!session.patch)
        const viewportPatch=session.native===true&&(!session.patch||boundedTextPatch)&&(coversDisplay||session.scene.interactionFixedMask===true||boundedTextPatch)&&
          !session.scene.interactionLocalFootprint&&ownsSelection
        const bitmapTerminal = (fullNativePose || viewportPatch && session.scene.interactionFixedMask) && session.affine && ids.length===1 &&
          isBitmapPoseLayer(session.baseDocument.nodes[ids[0]])
        // A native absolute pose can replace queued work while the previous
        // accepted viewport remains visible. Submitted GPU work still fences.
terminalMaySupersede ||= fullNativePose || viewportPatch || clippedTranslation
        let window={x,y,w:right-x,h:bottom-y}
        const displayGeometry=displayFrame?[displayFrame.view.x,displayFrame.view.y,displayFrame.view.zoom,
          displayFrame.width,displayFrame.height,displayFrame.dpr]:undefined
        if (desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_PHASE_REPLAY) && clippedTranslation &&
            !session.phaseStarted && session.patch && displayFrame && current() && !pose.terminal) {
          session.phaseStarted = true
          const frame = displayFrame
          session.phasePixels = takeClippedPhases(session, gpu.driver, ids[0]) ??
            ClippedPhaseReplay.create(gpu.driver, session.scene, session.baseDocument, session.pageId, ids[0],
              { ...frame.view, width: frame.width, height: frame.height, dpr: frame.dpr }, session.controller.signal)
          // Only a completed native render below owns both a texture and
          // the matching authored transform. A startup slot has no per-pose receipt.
        }
        const phasePixels = clippedTranslation && session.phasePixels?.ownsDevice(gpu.driver) && session.phasePixels.sameViewport(displayFrame) ? session.phasePixels : undefined
        if (phasePixels && !advance && current()) {
          if (replayClippedPose(session, pose, started, true)) {
            if (pose.terminal && !session.capturedRelease) await gpu.driver.waitForSubmittedWork?.()
            continue
          }
          if (!pose.terminal && session.input?.owner === pose.input.owner &&
              (session.input?.sequence ?? 0) > pose.input.sequence && phasePixels.find(pose.transforms[ids[0]])) continue
        }
        const texture=gpu.driver.presentedContentToken?.(session.slot)
        const growTerminalVector = import.meta.env.VITE_DESIGN_CANONICAL_VECTOR_TERMINAL_WINDOW !== '0' && boundedVectorQueue
        const reuseWindow = growTerminalVector && import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0'
          ? terminalVectorWindow(session.scene, window, ids[0]) : window
        // A terminal receipt can reuse a full-quality frame. A soft preview
        // of that same transform still owes the canvas its full filter.
        if((!pose.terminal || !session.scene.gestureSoftEffects && !session.bitmapPreviewOnly &&
            (!growTerminalVector || terminalVectorWindow(session.scene, window, ids[0]) === reuseWindow)) && session.native&&!session.nativePosePending&&
            session.bounds&&session.reuse?.matches({scene:session.scene,driver:gpu.driver,texture,window:reuseWindow,transforms:pose.transforms})){
          // This newer input requests the exact already-rendered pixels. Only
          // advance its presentation cohort; no new native mutation, packet,
          // upload or raster is necessary. Resource completion fences remain.
          if(advance?.pose===pose){
            const prepared=await ahead.take(advance.sequence)
            if(!prepared?.packet&&advance.mutated){rebasePose(pose);break}
            prepared?.packet?.discard()
            if(!current())continue
            advance=undefined
          }
// A nonterminal native pose may only have updated the kernel.
          // The matching terminal texture also needs its authored snapshot
          // for the canvas commit's document equality check.
          if (pose.terminal && document && ids.some(id =>
            pose.transforms[id].some((value, index) => !Object.is(value, session.document.nodes[id].transform[index])))) {
            session.document = laneState.interactionDocument = document
            laneState.deferredInteractionDocument = document
          }
          const frame = clippedTranslation && clippedReleaseViewport(session, pose, session.scene, gpu.driver)
          if (frame && session.scene.output) {
            // The matching native draw already finished encoding before this
            // copy. Canvas consumes its own slot on the same ordered queue.
            const { w, h } = session.scene.output
            const release = gpu.driver.saveClippedRegion?.(session.slot, { x: 0, y: 0, w, h })
            if (release !== undefined) {
              if (storeClippedRelease(session, gpu.driver, frame, release, ids[0], pose)) {
                terminalDiagnostics.record('cache', { pageCommitStage: 3, pageCommitReason: 8, inputSequence: pose.input.sequence })
                continue
              }
              gpu.driver.releasePresented?.([release])
            }
          }
          if (pose.terminal && session.scene.queuedClippedMotion &&
              !(import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
                (queuedLeaf || pendingCanvasCommit !== undefined))) {
            // The repeated position owns the same texture, but a motion
            // submission may still be in flight. Keep the terminal fence.
            await gpu.driver.waitForSubmittedWork!()
            if (!current()) continue
            session.scene.queuedClippedMotion = false
          }
          const bounds=session.bounds
          presentSampledPose(session,pose,bounds)
          reportPoseSample(session,{residentSample:{slot:session.slot,...pose.input,bounds,total:performance.now()-started,
            nativePose:true,samePoseReuse:true,compileMs:0,graphMs:0,finishMs:0,posePrepareMs:0,translationMs:0,
            sceneUpdateBytes:0,geometryUploadBytes:0,fieldUploadBytes:0,
            signature:displayFrame?residentFrameSignature(displayFrame):undefined}})
          continue
        }
        const chooseTransforms = (requested: ResidentPose) => {
          if (phasePixels && desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_PHASE_ANCHOR) &&
              !requested.terminal && !session.phaseAnchorsDisabled && session.input?.owner === requested.input.owner) {
            const transform = phasePixels.representative(requested.transforms[ids[0]])
            if (transform) return { [ids[0]]: transform }
          }
          return requested.transforms
        }
        const renderTransforms = advance?.transforms ?? chooseTransforms(pose)
        const movedForCoverage = !samePoseTransforms(renderTransforms, pose.transforms)
        const translationStarted=performance.now()
        let poseCompileMs=0, sceneUpdateBytes=0
        let sceneMetadataBytes=0, sceneResourceBytes=0, preparedDuringRaster=false
        let patchedPose=false, clippedBitmapPose=false, splicedLeaf=false
        let poseArena: CurveArenaSlot | undefined
        let bitmapRepairScene: GpuScene | undefined
        const selectedPoseNode = session.baseDocument.nodes[ids[0]]
        // Text and vector leaves use the established bounded queue. Expanding
        // when that queue has no capture would delay their first moving frame.
        const hasNativePoseSource = selectedPoseNode &&
          selectedPoseNode.kind !== 'text' && selectedPoseNode.kind !== 'vector'
        const poseSubtreeEligible = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
          (queuedLeaf || hasNativePoseSource) &&
          session.native && ownsSelection && !session.affine && !session.bitmapPreviewOnly &&
          ids.length === 1 && !session.scene.softwareRaster && !session.scene.colorManagement &&
          !session.scene.displayFilters && !session.scene.displayMaterialSource && !session.scene.displayImageSource &&
          !session.scene.displayTentRadius && session.scene.coherentSamples === false
        const poseLeafId = poseSubtreeEligible && poseLeafCandidate(session.scene, ids[0]) ? ids[0] : undefined
        const canReusePoseArena = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
          !session.bitmapPreviewOnly && (queuedLeaf || fullNativePose || !!poseLeafId)
        try {
        let compileStats:Record<string,unknown>|undefined
        let next: GpuScene | null, poseKernel: RenderKernel | undefined
        if(session.native){
          const capture=session.scene.output||{x:0,y:0,w:session.scene.width,h:session.scene.height}
          if(x<capture.x||y<capture.y||right>capture.x+capture.w||bottom>capture.y+capture.h){rebasePose(pose,true);break}
          const kernel=poseKernel=await engine()
          // The compiler can be ahead of the last accepted texture when a
          // terminal pose preempts this sample. Reapply the absolute pose
          // before reusing displayed pixels from a different compiler state.
          session.nativePosePending = true
          let packet:CompiledScenePacket | undefined
          if (advance?.pose===pose && advance.session===session) {
            const currentAdvance = advance
            const motion = currentAdvance.motion
            if (motion) prioritizeTerminalPose = terminal => {
              if (capturedClippedPose(session, terminal) || terminalPoseDisposition(pose,terminal) === 'changed') motion.abort()
            }
            let prepared
            try { prepared=await ahead.take(currentAdvance.sequence) }
            catch(error) {
              releasePoseArena(currentAdvance.arena); currentAdvance.arena = undefined
              if (motion?.signal.aborted && !session.controller.signal.aborted &&
                  String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) continue
              throw error
            } finally {
              if (motion) prioritizeTerminalPose = undefined
            }
            if(!prepared?.packet){
              releasePoseArena(currentAdvance.arena); currentAdvance.arena = undefined
              if(currentAdvance.mutated)await restoreAdvance(currentAdvance)
              advance=undefined
            }
            if(!current()){
              releasePoseArena(currentAdvance.arena); currentAdvance.arena = undefined
              continue
            }
            if(prepared?.packet){
              packet=prepared.packet.consume()
              poseCompileMs=prepared.compileMs
              preparedDuringRaster=true
              poseArena = currentAdvance.arena; currentAdvance.arena = undefined
            }
            advance=undefined
          }
          if(!packet){
            // A real in-flight motion can become the terminal input before its native reply.
const direct = clippedTranslation || queuedLeaf && boundedVectorQueue &&
              import.meta.env.VITE_DESIGN_CANONICAL_VECTOR_DIRECT_PREPARATION !== '0' ||
              queuedLeaf && boundedTextPatch &&
              import.meta.env.VITE_DESIGN_NATIVE_TEXT_DIRECT_PREPARATION !== '0' ||
              session.affine && session.canvasOwner && session.scene.interactionLocalFootprint &&
              !session.softEffectPreview && ids.length === 1 && isInnerShadowFill(session.baseDocument.nodes[ids[0]])
              ? preparation : undefined
const apply=()=>kernel.apply_interaction_transforms(JSON.stringify(renderTransforms))
            // Pointer motion uses the preparation port that goes straight
            // to the existing worker. Returning the entire packet through
            // the editor event loop delays the next visible pose.
            const transport = direct ?? preparation
            const applied=await (transport ? transport.withPoseTransport(apply) : apply())
            if(applied && displacedAbsolutePose?.kernel===kernel && displacedAbsolutePose.session===session) {
              displacedAbsolutePose=undefined
              terminalDiagnostics.record('cache',{pageCommitStage:3,pageCommitReason:9,inputSequence:pose.input.sequence})
            }
            if(!applied){
              if(!viewportPatch){rebasePose(pose);break}
              if(!current())continue
              // A Sketch mask or derived ancestor can reject the transform
              // fast path for a move or a rotation. Rebuild through the normal
              // validated patch in the full viewport or the proven mask window.
              const patch:DocumentPatch={fields:{},nodes:Object.fromEntries(ids.map(id=>
                [id,{...session.document.nodes[id],transform:pose.transforms[id]}]))}
              // If compilation or GPU work fails, the next capture must
              // resynchronize from the last displayed document.
              laneState.deferredInteractionDocument=session.document
              laneState.synchronizedInteractionDocument=undefined
              laneState.compiledScene=undefined
              const applyPatch = () => kernel.apply_document_patch_with_damage(JSON.stringify(patch))
              await (preparation ? preparation.withPoseTransport(applyPatch) : applyPatch())
              patchedPose=true
              document=applyDocumentPatch(session.document,patch)
              clippedBitmapPose=coversDisplay&&session.fixedWindow===true&&!session.affine&&!!displayFrame&&
                allowsReducedSampling(displayFrame.view.zoom)&&isBitmapTranslationPatch(session.document,document,patch)
            }
            if(!current())continue
const compileStarted=performance.now()
            // A distinct release pose can own this absolute or clipped
            // translation while its compile is still walking nodes.
            // Same-transform release keeps the in-flight packet. The native
            // channel stays ordered: cancel drains, then the terminal pose is
            // applied and compiled once.
            const nativeViewportPose = fullNativePose || viewportPatch
            const superseded = !pose.terminal && (bitmapTerminal || nativeViewportPose || clippedTranslation ||
              (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && queuedLeaf))
              ? new AbortController() : undefined
            const signal = superseded ? AbortSignal.any([session.controller.signal, superseded.signal]) : session.controller.signal
            if (superseded) prioritizeTerminalPose = terminal => {
              if (capturedClippedPose(session, terminal) || terminalPoseDisposition(pose,terminal)==='changed')superseded.abort()
            }
const terminal = pose.terminal && terminalOptions
            const poseOptions = pose.terminal || prepareMotionAhead ? terminalOptions ?? session.options : session.options
            // A queued small leaf can finish in its existing capture when no
            // separate terminal view is required. Subtree packets stay motion-only.
            const usePoseLeaf = !!poseLeafId && !clippedBitmapPose && !terminal && (queuedLeaf || !pose.terminal)
            // Never back terminal scenes with a reusable pose arena: terminal
            // scenes outlive the gesture in session/compiled caches.
            if (canReusePoseArena && !clippedBitmapPose && !pose.terminal) poseArena = acquirePoseArena(advance)
            const compile = async () => {
              if (usePoseLeaf) {
                try {
                  return await compilePacket(kernel, withPoseLeafOption(poseOptions, poseLeafId!), signal, false)
                } catch (err) {
                  if (!includesKernelErrorCode(err, KERNEL_ERROR_CODES.POSE_LEAF_UNAVAILABLE)) throw err
                }
              }
              return await compilePacket(kernel, poseOptions, signal,
                terminal ? false : pose.terminal ? terminalTransport : 'curves', poseArena)
            }
            try {
              packet=await (direct ? direct.withPoseTransport(compile) : compile())
            } catch(error) {
              // The native channel still fences the cancelled call before the
              // terminal mutation. No authored or interaction mutation is cancelled.
              if(superseded?.signal.aborted && !session.controller.signal.aborted &&
                  isPreviewCancelledError(error))continue
              throw error
            } finally { prioritizeTerminalPose=undefined }
            if(!current())continue
            poseCompileMs=performance.now()-compileStarted
          }
          sceneUpdateBytes=packet.transport.scenePacketBytes
          sceneMetadataBytes=packet.transport.scenePacketMetadataBytes
          sceneResourceBytes=packet.transport.scenePacketResourceBytes
          let compiled=decodeScenePacket(packet)
          if (compiled.poseLeafAncestors !== undefined) {
            const spliced = poseLeafId && poseArena
              ? splicePoseLeafScene(session.scene, compiled, poseLeafId, poseArena, session.poseLeafBaseCurves)
              : undefined
            if (spliced) {
              compiled = spliced
              splicedLeaf = true
            } else {
              const fallbackOptions = pose.terminal || prepareMotionAhead ? terminalOptions ?? session.options : session.options
              const fallback = await compilePacket(kernel, fallbackOptions, session.controller.signal,
                pose.terminal ? terminalTransport : 'curves', poseArena)
              if (!current()) continue
              compiled = decodeScenePacket(fallback)
            }
          }
          if(clippedBitmapPose||session.bitmapPreviewOnly)bitmapRepairScene=compiled
          compileStats=kernel.compileStats
          next={...(splicedLeaf ? compiled : preparePreviewSelection(compiled,session.scene.interactionSelection||[])),
            interactionLocalFootprint:session.scene.interactionLocalFootprint,
            interactionFixedMask:session.scene.interactionFixedMask,
            gestureSoftEffects:session.softEffectPreview === true && !pose.terminal,
            interactionSelection:session.scene.interactionSelection,interactionRetained:true,nativeInteraction:true,
            interactionLease:session.scene.interactionLease,interactionWindow:window,
            floatCompositing:session.scene.floatCompositing,pairedDisplayFilters:session.scene.pairedDisplayFilters,
            compactImageFields:session.scene.compactImageFields,displayFilters:session.scene.displayFilters,
            displayFilterRadiusLimit:session.scene.displayFilterRadiusLimit,
            displayImageSource:session.scene.displayImageSource,displayMaterialSource:session.scene.displayMaterialSource,
            disableSparseGlass:session.scene.disableSparseGlass,linearRetainedCapture:session.scene.linearRetainedCapture,
            sequentialDisplay:session.scene.sequentialDisplay,
            displayTentRadius:session.scene.displayTentRadius}
          if (!splicedLeaf) next=reuseExactSceneSources(session.scene,next,session.patch?.changedNodes)
        }else next=session.patch?session.patch.prepare(session.scene,pose.transforms,window):
          translatePreviewScene({...session.scene,interactionWindow:window},session.document,document!)
        const sameDisplay=displayGeometry?!!displayFrame&&[displayFrame.view.x,displayFrame.view.y,displayFrame.view.zoom,
          displayFrame.width,displayFrame.height,displayFrame.dpr].every((value,i)=>Object.is(value,displayGeometry[i])):!displayFrame
        if(session.native&&(!session.affine||terminalMaySupersede)&&current()&&sameDisplay){
          const ending=latestPendingPose(),disposition=terminalPoseDisposition(pose,ending)
          // Only a release hint can discard an obsolete preparation; moving
          // pointers keep normal sampling progress and cannot starve rendering.
          if(disposition==='changed')continue
          if(disposition==='same'&&ending){
pose.input=ending.input;pose.terminal=true;pose.committed=ending.committed;pendingPose=undefined
            // A pose that began as a native preview acquires its document
            // when the matching pointer-up turns it into the terminal pose.
            if (!session.patch && !document) document = authoredPose()
          }
        }
        const translationMs=performance.now()-translationStarted,posePrepareMs=performance.now()-started
        if(!next){rebasePose(pose);break}
        if (growTerminalVector && (pose.terminal || import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0')) {
          // The last pose can land outside the estimated gesture window.
          // Its compiled ink supplies the true extent before drawing. Keep
          // the original capture and GPU lattice, and expose only owned texels.
          window = terminalVectorWindow(next,window,ids[0])
          next.interactionWindow = window
        }
        // The fast moving preview can differ at mask edges. Only the final
        // canonical raster can supply exact texels to the canvas damage lane.
        if(bitmapRepairScene && pose.terminal) next={...next,nodes:bitmapRepairScene.nodes,
          interactionRetained:false,nativeInteraction:false,repairOutput:true}
        next.gestureSoftEffects = session.softEffectPreview === true && !pose.terminal
        const movingBackdrop = !!terminalOptions && !clippedTranslation && coldStartProgramsEnabled()
        next.skipInteractionCacheFill = !pose.terminal && (movingBackdrop ||
          session.firstInputWithoutCache && next.nativeInteraction && next.interactionLocalFootprint && !next.gestureSoftEffects)
        const releaseFrame = clippedTranslation && !movedForCoverage && sameDisplay
          ? clippedReleaseViewport(session, pose, next, gpu.driver) : undefined
        const renderedViewport = clippedTranslation ? displayFrame : undefined
        // The raw terminal texture is consumed by the same device queue.
        // The normal transient/scratch/periodic fences and the actual window
        // presentation fence still apply. No intermediate live bitmap is owed.
        next.queuedClippedMotion = (queuedLeaf && (!pose.terminal ||
          import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0') ||
          (clippedTranslation || !!terminalOptions) && (!pose.terminal || !!releaseFrame)) &&
          !next.gestureSoftEffects && !!gpu.driver.waitForSubmittedWork
        const visible=innerShadowContentWindow(session,next,window,ids)
        // Canvas repair rounds damage outwards and samples integer neighbours.
        next.interactionContentWindow=visible && intersect(window,guardedPixelWindow(visible))
        try{
          const hydrateImages = sceneImageHydration(await engine(), current)
          await hydrateImages(next)
          if(!current())continue
          prepareDisplay()
          const localTerminal = session.canvasOwner && next.interactionLocalFootprint && !next.gestureSoftEffects &&
            ids.length===1 && isInnerShadowFill(session.baseDocument.nodes[ids[0]])
          // A clipped backdrop can prepare the exact release during motion.
          // Only the settled pose fills caches for the next gesture.
          const prepareTerminal = poseKernel && !pose.terminal &&
            (bitmapTerminal || session.affine && localTerminal || (fullNativePose || queuedLeaf) && session.patch ||
              queuedLeaf && boundedTextPatch || (fullNativeAffine || clippedTranslation) && session.patch)
            ? () => {
              const kernel=poseKernel!
              const start = (nextPose: ResidentPose, motion?: AbortController, superseded?: Advance) => {
                if(advance !== superseded || session!==poseSession || session.stopped || session.controller.signal.aborted ||
                    newerPoseDisposition(pose,nextPose)!=='changed' || Object.keys(nextPose.transforms).length!==1 ||
                    !Object.hasOwn(nextPose.transforms,ids[0]) || !Array.isArray(nextPose.transforms[ids[0]]) ||
                    nextPose.transforms[ids[0]].length!==6 || !nextPose.transforms[ids[0]].every(Number.isFinite))return
                // A moving packet is admitted only for the same linear
                // transform as the already validated clipped translation.
                if (motion && (nextPose.transforms[ids[0]].slice(0,4).some((value,i) => value !== pose.transforms[ids[0]][i]) ||
                    phasePixels?.find(nextPose.transforms[ids[0]]))) return
                if (nextPose.terminal && desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_PHASE_COMMIT) &&
                    phasePixels?.find(nextPose.transforms[ids[0]])) return
                const retired = superseded && ahead.drain()
                const transforms = chooseTransforms(nextPose)
                const work:Advance={pose:nextPose,transforms,sequence:nextPose.input.sequence,session,kernel,
                  previous:superseded?.previous ?? renderTransforms,mutated:false,motion,
                  arena: canReusePoseArena && !nextPose.terminal ? acquirePoseArena(superseded) : undefined}
                advance=work
                const signal=motion ? AbortSignal.any([session.controller.signal,motion.signal]) : session.controller.signal
                const prepare=async()=>{
                  if (superseded) {
                    // Both moves belong to this absolute translation lease.
                    // Let the release overwrite the abandoned motion directly.
                    // The preparation channel still owns the physical pipe job.
                    await retired
                    releasePoseArena(superseded.arena); superseded.arena = undefined
                    work.mutated = superseded.mutated
                  }
                  if(session!==poseSession || session.stopped || signal.aborted)return {packet:undefined,compileMs:0}
                  work.mutated=true
                  if(!await kernel.apply_interaction_transforms(JSON.stringify(work.transforms))){
                    work.mutated = superseded?.mutated ?? false
                    return {packet:undefined,compileMs:0}
                  }
                  const at=performance.now()
                  const aheadOptions = terminalOptions ?? session.options
                  const packet = await journalCompile(async () => {
                    if (poseLeafId && (queuedLeaf ? !terminalOptions : !work.pose.terminal)) {
                      try {
                        return await kernel.prepare_gpu_scene(withPoseLeafOption(aheadOptions, poseLeafId), signal, false)
                      } catch (err) {
                        if (!includesKernelErrorCode(err, KERNEL_ERROR_CODES.POSE_LEAF_UNAVAILABLE)) throw err
                      }
                    }
                    return await kernel.prepare_gpu_scene(aheadOptions,
                      signal, terminalOptions ? false : terminalTransport, work.arena)
                  })
                  return {packet,compileMs:performance.now()-at}
                }
                ahead.start(work.sequence,()=>preparation?preparation.withPoseTransport(prepare):prepare())
              }
              prioritizeTerminalPose=terminal=>{
                if (capturedClippedPose(session, terminal)) { advance?.motion?.abort(); return }
                if (advance?.motion) {
                  const relation = terminalPoseDisposition(advance.pose, terminal)
                  if (relation === 'same' && !advance.motion.signal.aborted &&
                    samePoseTransforms(advance.transforms, terminal.transforms)) advance.pose = terminal
                  else if (relation === 'changed' || relation === 'same') {
                    const displaced = advance
                    displaced.motion!.abort()
                    start(terminal, undefined, displaced)
                  }
                  return
                }
                start(terminal)
              }
              preparePendingMotion = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
                queuedLeaf && prepareMotionAhead && next.queuedClippedMotion
                ? (nextPose => { if (!advance) start(nextPose, new AbortController()) })
                : undefined
              const last=latestPendingPose()
              if(last?.terminal)prioritizeTerminalPose(last)
              else if(last && prepareMotionAhead && next.queuedClippedMotion) start(last,new AbortController())
            } : undefined
          const earlyTerminal = bitmapTerminal || clippedTranslation || movingBackdrop || queuedLeaf
          if (earlyTerminal) prepareTerminal?.()
          if (bitmapTerminal && pose.terminal && next.interactionFixedMask) {
            next.interactionRelease = true
            renderingBitmapRelease = pose
            prepareBitmapCommit()
          }
          const paceClippedRaster = clippedTranslation && next.queuedClippedMotion &&
            desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_RASTER_PACING)
          const result=await failureAttempt(12, () => gpu!.render(next,false,true,current,undefined,paceClippedRaster,
            earlyTerminal ? undefined : prepareTerminal))
            .finally(()=>{prioritizeTerminalPose=undefined;preparePendingMotion=undefined;renderingBitmapRelease=undefined})
          if(!result.gpuTile)throw Error('Resident movement did not produce a GPU texture')
          if(!current()){gpu.driver.releasePresented?.([result.gpuTile]);continue}
          // A newer phase hit can cross the display queue while the native
          // raster is pending. Its slot and chrome remain the published pose.
          const supersededByReplay = !!session.renderedRoot && !pose.terminal && session.input?.owner === pose.input.owner &&
            (session.input?.sequence ?? 0) > pose.input.sequence
          next.gestureSoftEffects = result.gestureBlurPixels > 0
          const ending=latestPendingPose()
          // Pointer-up can match the exact draw already on the GPU. Hand
          // that texture to the authored revision before presenting it again.
          const matchedRelease = ending && !pose.terminal && !movedForCoverage &&
            terminalPoseDisposition(pose, ending) === 'same' ? ending : undefined
          const completedRelease = releaseFrame ??
            (matchedRelease && renderedViewport && clippedReleaseViewport(session, matchedRelease, next, gpu.driver))
          if (completedRelease && displayFrame && renderedViewport && nativeClippedViewport(next,displayFrame) &&
              sameBoardViewport(renderedViewport,displayFrame) &&
              storeClippedRelease(session, gpu.driver, completedRelease, result.gpuTile, ids[0], matchedRelease ?? pose)) {
            if (matchedRelease) pendingPose = undefined
            terminalDiagnostics.record('cache',{pageCommitStage:3,pageCommitReason:8,inputSequence:(matchedRelease ?? pose).input.sequence,
              compileMs:poseCompileMs,graphMs:result.graphMs,finishMs:result.finishMs,scenePacketBytes:sceneUpdateBytes})
            // Leave the visible slot and its chrome basis on the last
            // accepted pose until the canvas lane adopts this exact texture.
            continue
          }
          if (session.retainedBoardStandby) {
            // A standby slot never owns live presentation. A mismatching
            // completion leaves the ordinary canvas repair authoritative.
            gpu.driver.releasePresented?.([result.gpuTile])
            continue
          }
          if (phasePixels && (!session.phaseInputClosed && !pose.terminal || movedForCoverage) &&
              !next.gestureSoftEffects && phasePixels.sameViewport(displayFrame))
            phasePixels.record(result.gpuTile,renderTransforms[ids[0]])
          if (supersededByReplay || movedForCoverage) gpu.driver.releasePresented?.([result.gpuTile])
          else {
            gpu.driver.replacePresented(session.slot,result.gpuTile)
            session.renderedRoot=undefined
            session.phaseCommit=undefined
          }
          // If release repeated the pose while it was rasterizing, the first
          // exact presentation can already carry the terminal input identity.
          if(session.native && (!session.affine || terminalMaySupersede) && !pose.terminal && !movedForCoverage &&
              !next.gestureSoftEffects && !bitmapRepairScene && ending && terminalPoseDisposition(pose,ending)==='same'){
            pose.input=ending.input;pose.terminal=true;pendingPose=undefined
            if(!session.patch&&!document)document=authoredPose()
          }
          session.scene=next
          if (session.native && !splicedLeaf && next.curves instanceof Float32Array && next.curves.buffer instanceof ArrayBuffer) {
            const arenaBacked = !!poseArena && next.curves.buffer === poseArena.buffer.buffer
            session.poseLeafBaseCurves = arenaBacked
              ? (next.curves.slice() as Float32Array<ArrayBuffer>)
              : (next.curves as Float32Array<ArrayBuffer>)
          }
          if (poseArena && next.curves instanceof Float32Array && next.curves.buffer === poseArena.buffer.buffer) {
            // Transfer arena ownership to the active scene so the finally block
            // never recycles a buffer still referenced by session.scene / reuse.
            const previousArena = session.retainedPoseArena
            session.retainedPoseArena = poseArena
            poseArena = undefined
            if (previousArena && previousArena !== session.retainedPoseArena &&
                previousArena.buffer.buffer !== session.poseLeafBaseCurves?.buffer) {
              releasePoseArena(previousArena, advance)
            }
          }
          session.firstInputWithoutCache = false
session.bitmapPreviewOnly=!!bitmapRepairScene&&!pose.terminal
          if (session.native) session.nativePosePending = !!advance?.motion
if(session.patch)session.patch.accept(next,renderTransforms)
          else if(document){
            session.document=laneState.interactionDocument=document
            if(patchedPose)laneState.synchronizedInteractionDocument=document
            laneState.deferredInteractionDocument=patchedPose?undefined:document
          }
          laneState.compiledScene={revision:laneState.loadedRevision,options:session.options,scene:next}
          if (supersededByReplay || movedForCoverage) {
            session.reuse=undefined
            if (!supersededByReplay && current()) {
              if (replayClippedPose(session,pose,started,true,{compileMs:poseCompileMs,sceneUpdateBytes,
                  graphMs:result.graphMs,finishMs:result.finishMs,posePrepareMs,drawCalls:result.drawCalls})) {
                if (pose.terminal && !session.capturedRelease) await gpu.driver.waitForSubmittedWork?.()
              } else {
                // Optional storage may decline under pressure. The alternate
                // capture never becomes visible at the requested position.
                session.phaseAnchorsDisabled=true
                if (!latestPendingPose()) pendingPose=pose
              }
            }
            continue
          }
          const content=visible??window
          const bounds={x:(content.x-next.view.x)/scale,y:(content.y-next.view.y)/scale,width:content.w/scale,height:content.h/scale}
          if(session.native){session.reuse??=new ResidentPoseReuse();session.reuse.record({scene:next,driver:gpu.driver,
            texture:gpu.driver.presentedContentToken?.(session.slot),window,transforms:pose.transforms})}
          presentSampledPose(session,pose,bounds)
          const poseStats=gpu.driver.stats?.()
          reportPoseSample(session,{residentSample:{slot:session.slot,...pose.input,bounds,total:performance.now()-started,
            nativePose:session.native===true,compileMs:poseCompileMs,
            compileStats,fieldUploadBytes:result.materialFieldUploadBytes,gestureBlurPixels:result.gestureBlurPixels,
            sceneUpdateBytes:session.native?sceneUpdateBytes:undefined,
            sceneMetadataBytes:session.native?sceneMetadataBytes:undefined,
            sceneResourceBytes:session.native?sceneResourceBytes:undefined,preparedDuringRaster,
            geometryUploadBytes:poseStats?.geometryUploadBytes,
            uniformUploadBytes:poseStats?.uniformUploadBytes,
            solidUploadBytes:poseStats?.solidUploadBytes,
            residentProgramHits:poseStats?.residentProgramHits,residentProgramHitBytes:poseStats?.residentProgramHitBytes,
            graphMs:result.graphMs,finishMs:result.finishMs,groupHits:result.retainedGroupHits,
            displayTentRadiusPasses:result.displayTentRadiusPasses,displayTentRadiusPixels:result.displayTentRadiusPixels,
            posePrepareMs,documentMs,translationMs,patchSession:!!session.patch,affectedNodes:session.patch?.affectedNodes,
            passTimings:poseStats?.passTimings,
            groupBytes:result.retainedGroupBytes,prefixHits:result.retainedPrefixHits,fieldHits:result.materialFieldHits,checkpointMs:result.checkpointMs,fieldMs:result.materialFieldBuildMs,
            drawCalls:result.drawCalls,passPixels:result.passPixels,textureBytes:result.textureBytes,
            signature:displayFrame?residentFrameSignature(displayFrame):undefined}})
        }catch(error){
          const ending = latestPendingPose()
          if (poseSession === session && !session.stopped && String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED) &&
              (advance && ending === advance.pose || clippedTranslation &&
                (capturedClippedPose(session, ending) || terminalPoseDisposition(pose, ending) === 'changed')))
            continue
          if(current()){reportResidentCaptureFailure(error);rebasePose(pose)}break}
        } finally {
          if (poseArena && !bitmapRepairScene) releasePoseArena(poseArena, advance)
        }
      }
    }catch(error){
      // Retire failed preparations too. No ACK can arrive.
      if(runningPose && poseSession?.slot === runningPose.slot && !poseSession.stopped)rebasePose(runningPose)
      if(import.meta.env.DEV)console.warn('DESIGN_POSE',boundedErrorCode(error))
    }finally{
      prioritizeTerminalPose=undefined
      preparePendingMotion=undefined
      await discardAdvance()
      if(displacedAbsolutePose)await restoreAdvance(displacedAbsolutePose)
      poseQueued=false
      if(pendingPose)schedulePose()
    }
  },1)
}
let workerQuiesced = false
self.onmessage = (e) => {
  const request = e.data
  if (request?.command === 'quiesce') {
    if (workerQuiesced) return
    workerQuiesced = true
    previewGenerations.canvas++
    previewGenerations.interaction++
    for (const wait of packetWaits) wait.controller.abort()
    for (const wait of canvasTilePreparations) wait.controller.abort()
    if (poseSession) {
      poseSession.stopped = true
      poseSession.controller.abort()
    }
    pendingPose = undefined
    // Drain all pending builds before dropping the device to avoid blocking
    // Chromium's GPU compositor thread.
    void queue.run(async () => {
      await programBuildsSettled()
      try { self.postMessage({ quiesced: true }) } catch {}
      self.close()
    }, -1).catch(() => {})
    return
  }
  if (workerQuiesced) return
  if (request.command === 'prepare-stretch') {
    if (queue.idle && !preparation) prepareStretchOutline(request.geometry)
    return
  }
  if (request.command === 'display-frequency') {
    if (request.hz !== undefined && !validDisplayFrequencyHz(request.hz)) return
    hostTiming = displayTiming(request.hz)
    gpu?.setDisplayFrequencyHz?.(hostTiming.hz)
    return
  }
  if (request.coldStartPrograms === true) enableColdStartPrograms()
  if (request.coldStartHold === true) enableColdStartHold(() => diagnosticRequestId, request.coldStartFallbackMs)
  if (request.documentMemoryBytes !== undefined) {
    try { pinDocumentCapacity(request.documentMemoryBytes, 'trusted-worker-bootstrap') }
    catch (error) { self.postMessage({ id: request.id, error: String(error) }); return }
  }
  if (request.command === 'document-fallback') {
    const pending = documentFallbacks.get(request.id)
    if (pending) {
      documentFallbacks.delete(request.id); clearTimeout(pending.timer)
      if (typeof request.document === 'string')
        pending.resolve({ document: request.document, ...(typeof request.localFonts === 'string' ? { localFonts: request.localFonts } : {}) })
      else pending.reject(Error(request.error || 'DERIVATION_FALLBACK_INVALID'))
    }
    return
  }
  if (request.command === KERNEL_MODULE_SHARE_COMMAND) {
    // A late or unproven module is ignored; this realm's boot then fetches and
    // compiles the same bytes exactly as before.
    offerKernelModuleShare(request)
    return
  }
  if(request.command==='terminal-diagnostics') {
    if(Number.isSafeInteger(request.session)&&request.session>=0&&request.session<1e12) {
      terminalDiagnostics.close()
      terminalDiagnostics=createRenderDiagnostics({enabled:true,detail:request.detail===true,batchSink:batch=>self.postMessage({renderDiagnostics:batch}),session:request.session,source:'worker',sink:record=>self.postMessage({renderDiagnostic:record})})
      setGpuDiagnosticsDetail(request.detail===true)
      setGpuDiagnosticSink((event,fields)=>terminalDiagnostics.record(event,{requestId:diagnosticRequestId,...fields as object}))
      terminalDiagnostics.record('start')
    }
    return
  }
  if (request.command === 'navigation-diagnostic') {
    try {
      if (request.action === 'start') {
        const options = validateNavigationJournalOptions(request.options === undefined ? {} : request.options)
        navigationJournal.start(options); navigationCompileSequence = 0; navigationCaptureGeneration++
        navigationTextureSet = []; navigationTextureSequence = 0
      } else if (request.action === 'stop') navigationJournal.stop(1)
      else if (request.action !== 'snapshot') throw Error('Invalid navigation diagnostic action')
      self.postMessage({ id: request.id, navigationDiagnostic: navigationJournal.report() })
    } catch { self.postMessage({ id: request.id, error: 'Invalid navigation diagnostic command' }) }
    return
  }
  if (request.command === 'wasm-module') {
    if (!sharedWasmModule && typeof WebAssembly !== 'undefined' && request.wasmModule instanceof WebAssembly.Module) {
      sharedWasmModule = request.wasmModule as WebAssembly.Module
    }
    return
  }
  if (request.command === 'prepare-port') {
    if (!preparation && !laneState.enginePromise && request.port instanceof MessagePort) preparation = new PreparationChannel(request.port, { enabled: () => terminalDiagnostics.enabled, owner: () => diagnosticRequestId, record: (event, fields) => terminalDiagnostics.record(event, fields) }, request.hostFonts === true)
    return
  }
  const channel = request.channel === 'interaction' ? 'interaction' : 'canvas'
  if(request.command==='source-hit'){
    const canvas=lanes.get('canvas'),token=request.token
    void (async()=>{
      let sourceHit:unknown
      try{
        if(token&&canvas.sourceSnapshotToken===token&&preparation?.idle){
          const reply=await preparation.request('canvas','source_hit',[request.query])
          if(canvas.sourceSnapshotToken===token)sourceHit=reply.value
        }
      }catch{ /* An unavailable pick never changes the raster owner. */ }
      self.postMessage({id:request.id,sourceHit})
    })()
    return
  }
  if (request.command === 'display-attach') {
    frameReceiver.clear()
    try {
      if (displayCanvas !== request.canvas) {
        disposeRecentClippedPhases()
        heldBitmapViewport = undefined
        releaseHeldCanvasViewport(false)
        bitmapRelease = undefined
      }
      executionPolicy=pinRenderPolicy(executionPolicy,request.executionPolicy)
      if(!allowsResidentSdr(executionPolicy))throw Error('Resident SDR display is not allowed by this host policy')
      workerCamera = (request.atomic ? import.meta.env.VITE_DESIGN_CANVAS_CAMERA_FREE === '1' && import.meta.env.VITE_DESIGN_CAMERA_CADENCE !== '0' : workerOffscreenPresentEnabled(import.meta.env ?? {})) &&
        typeof SharedArrayBuffer !== 'undefined' && request.cameraBuffer instanceof SharedArrayBuffer
        ? new CameraSeqlockMailbox(request.cameraBuffer) : undefined
      displayCanvas=request.canvas;atomicDisplay=request.atomic===true;reportedResidentAttachment='';displayZoomDirection=undefined;prepareDisplay()
      if(!gpu)reportDisplay({residentAttached:false,residentAttachmentReason:'pending-gpu'})
    }catch(error){reportDisplay({residentAttached:false,residentAttachmentReason:String(error),error:String(error)})}
    return
  }
  if(request.command==='display-accept'){
    try{
      if(Number.isSafeInteger(request.token)&&request.token>0){
        const frame = displayAttachment?.driver.acceptPresentation?.(request.token,request.accepted===true)
        if (frame) recordAcceptedClippedRelease(frame)
      }
    }catch(error){reportDisplay({error:String(error)})}
    const pending = pendingPose, session = poseSession
    if (session && pending && pending.slot === session.slot && !waitingForPoseSubmission(pending)) {
      try {
        if (replayClippedPose(session, pending)) pendingPose=undefined
      } catch { rebasePose(pending) }
    }
    checkPreparedPoseDisplay?.()
    schedulePose()
    return
  }
  if (request.command === 'display-frame') {
    if (navigationJournal.recording) navigationJournal.record(6, { sequence: request.sequence })
    if(!displayOrder.accept(request.sequence)){
      terminalDiagnostics.record('stale-drop',{sequence:request.sequence,reasonCode:2})
      reportDisplay({displayCommandsDropped:displayOrder.dropped});return
    }
    const decoded = frameReceiver.receive(request)
    if (!decoded) { reportDisplay({ error: 'Invalid display tile sequence' }); return }
    displayOrderSequence=request.sequence
    const previous=displayFrame
    displayFrame=decoded; if (previous && displayFrame && !previous.interaction && !displayFrame.interaction && previous.view.zoom !== displayFrame.view.zoom) displayZoomDirection = displayFrame.view.zoom < previous.view.zoom ? 'out' : 'in'
    if (heldCanvasViewport && (!displayFrame || !displayFrame.interaction)) releaseHeldCanvasViewport(false)
    // Cancel out-of-band raster work before the settled plan changes.
    if (previous && displayFrame && !displayFrame.interaction && displayFrame.view.zoom !== previous.view.zoom) {
      const density = displayFrame.view.zoom * displayFrame.dpr
      if (Number.isFinite(density) && density > 0) {
        for (const wait of canvasTilePreparations) {
          const outOfBand = displayFrame.view.zoom < previous.view.zoom
            ? wait.density > density * 1.15
            : wait.density * 1.5 < density || wait.prefetch === true
          if (wait.controller.signal.aborted || !outOfBand) continue
          terminalDiagnostics.record('cancel', { requestId: wait.requestId, reasonCode: 3, channel: 0,
            generation: previewGenerations.canvas, fillGeneration: tileFillGeneration })
          wait.controller.abort()
        }
      }
    }
    if(displayFrame&&poseSession?.input&&poseSession.bounds)
      displayFrame=withResidentPose(displayFrame,{slot:poseSession.slot,input:poseSession.input,bounds:poseSession.bounds})
    if(displayFrame)displayFrame.overlayAffines=displayedOverlayAffines(displayFrame)
    // A React repaint during a motion affine preview must keep the cached pose
    // reprojected; otherwise the slot would snap back to its base texture pose.
    if(displayFrame&&poseSession?.affinePreview){
      const reprojected=affinePreviewFrame(displayFrame,poseSession)
      if(reprojected)displayFrame=reprojected
    }
    if (bitmapRelease && (!displayFrame || !sameDisplayViewport(displayFrame,bitmapRelease.viewport) || !displayFrame.interaction))
      bitmapRelease = undefined
    if (displayFrame && obsoleteBitmapFrame(displayFrame)) return
    if (heldBitmapViewport) {
      const held = heldBitmapViewport
      if (displayFrame?.interaction && gpu?.driver === held.driver && sameDisplayViewport(held.frame,displayFrame) &&
          displayFrame.input?.sequence === held.frame.input?.sequence && displayFrame.input?.owner === held.frame.input?.owner &&
          (equalValue(displayFrame.items, held.frame.items) || held.published &&
            displayFrame.items.some(item => item.active && item.tile.gpuTile === held.session.slot))) {
        held.frame = displayFrame
        return
      }
      resumeBitmapViewport()
    }
    // Do not resubmit an immutable pose already shown before the UI reflected it.
    if (poseSession && (poseSession.native || poseSession.scene.interactionFixedMask || poseSession.renderedRoot) && !poseSession.stopped &&
        previous?.interaction && previous.input?.sequence && displayFrame?.interaction &&
        previous.input.sequence === displayFrame.input?.sequence &&
        displayFrame.items.some(item => item.active && item.tile.gpuTile === poseSession?.slot) &&
        displayAttachment && displayAttachment.driver === gpu?.driver && !displayAttachment.driver.lost &&
        sameResidentFrame(previous, displayFrame) &&
        equalValue(previous.overlayAffines,displayFrame.overlayAffines) &&
        equalValue(previous.overlayPose,displayFrame.overlayPose)) return
    displayCoverageVersion = {}
    if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
        displayFrame && !displayFrame.interaction && !displayFramePending && !displayBurstActive &&
        !deferWorkerPan(workerCamera, displayFrame)) {
      const attachment = displayAttachment
      if (attachment && attachment.canvas === displayCanvas && !obsoleteBitmapFrame(displayFrame) &&
          !(heldBitmapViewport?.frame === displayFrame && heldBitmapViewport.driver === attachment.driver)) {
        displayBurstActive = true
        displayTasks.port2.postMessage(0)
        try { attachment.driver.presentFrame?.(displayFrame); return }
        catch (error) { reportDisplay({ error: String(error) }); return }
      }
    }
    scheduleDisplayFrame()
    return
  }
  if (request.command === 'display-navigation-release') {
    displayAttachment?.driver.releaseNavigationTransfer?.(request.token)
    return
  }
  if(request.command==='display-read-pixel'||request.command==='display-capture-content'||request.command==='display-navigation-tile'){
    const attachment = displayAttachment
    const driver = attachment?.canvas === displayCanvas ? attachment?.driver : undefined
    void (async()=>{
      try{
        const result=request.command==='display-navigation-tile'?await driver?.captureNavigationTile?.(request.tile,request.id):
          request.command==='display-read-pixel'?await driver?.readContentPixel?.(request.u,request.v,request.expected):await driver?.captureContentBitmap?.()
        if(!result)throw Error('No displayed document content')
        try { self.postMessage({id:request.id,...result},{transfer:'bitmap' in result?[result.bitmap]:[]}) }
        catch (error) { if ('bitmap' in result) result.bitmap.close(); if ('navigationToken' in result) driver?.releaseNavigationTransfer?.(result.navigationToken); throw error }
      }catch(error){self.postMessage({id:request.id,error:String(error)})}
    })()
    return
  }
  if(request.command==='interaction-settle'){
    if(Number.isSafeInteger(request.sequence)&&poseSession&&!poseSession.stopped&&poseSession.slot===request.slot&&
      pendingPose&&pendingPose.slot===request.slot&&pendingPose.input.sequence===request.sequence&&pendingPose.input.owner===request.owner){
      poseSession.phaseInputClosed=true
      // Settle promotes an in-flight preview into the terminal exact render;
      // retire the quiet window so it cannot re-queue the older nonterminal pose.
      if (affinePreviewQuiet.session === poseSession) affinePreviewQuiet.cancel()
      pendingPose.terminal=true;prioritizeTerminalPose?.(pendingPose);schedulePose()
      checkPreparedPoseDisplay?.()
    }
    return
  }
  if(request.command==='interaction-pose'){
    if(!request.input||!Number.isSafeInteger(request.input.sequence)||!Number.isFinite(request.input.at)||
        !request.transforms||typeof request.transforms!=='object')return
    if(poseSession&&poseSession.slot===request.slot&&!poseSession.stopped){
      if (poseSession.retainedBoardStandby && !request.terminal) {
        if (!request.promoteStandby || !displayFrame || !nativeClippedViewport(poseSession.scene, displayFrame)) return
        poseSession.retainedBoardStandby = false
      }
      const driver = gpu?.driver
      // A terminal/release pose renders exact immediately; retire any armed
      // motion-preview quiet window so it cannot re-queue an older pose.
      if (request.terminal && affinePreviewQuiet.session === poseSession) affinePreviewQuiet.cancel()
      if (request.terminal && atomicDisplay && driver && poseSession.native && displayFrame?.interaction &&
          ((poseSession.affine && poseSession.scene.interactionFixedMask) ||
            (poseSession.clippedBoard &&
              desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_DIRECT_RELEASE) &&
              nativeClippedViewport(poseSession.scene, displayFrame))) &&
          displayFrame.input?.owner === request.input.owner && displayFrame.items.some(item=>item.active && item.tile.gpuTile===request.slot)) {
        bitmapRelease = { session: poseSession, driver, input: request.input, viewport: displayFrame }
        driver.cancelQueuedPoseRepaint?.(displayFrame,request.slot,request.input.owner,request.input.sequence)
      } else if (bitmapRelease && bitmapRelease.session === poseSession && request.input.sequence >= bitmapRelease.input.sequence) {
        bitmapRelease = undefined
      }
      if (heldBitmapViewport?.session === poseSession &&
          request.input.sequence > (heldBitmapViewport.frame.input?.sequence ?? 0)) resumeBitmapViewport()
      const session=poseSession
      if (session.capturedRelease)retireCapturedClippedRelease(session)
      if (request.terminal) {
        session.phaseInputClosed = true
        request.committed=true
        if (driver && clippedReleaseViewport(session, request, session.scene, driver)) {
          try { replayClippedPose(session, request, undefined, true) }
          catch { /* The ordinary release still prepares the exact pose. */ }
        }
      }
      else if (!pendingPose?.terminal && !waitingForPoseSubmission(request)) {
        try {
          // Leave one queued miss available to warm that phase. It may
          // populate the atlas but cannot replace these newer pixels.
          if (replayClippedPose(session,request)) return
        } catch {
          rebasePose(request)
          return
        }
      }
      if(pendingPose?.terminal && terminalPoseDisposition(pendingPose,request)==='same'){
        pendingPose.input=request.input;pendingPose.committed ||= request.committed
      }
      else pendingPose=request
      if(pendingPose!.terminal){
        prioritizeTerminalPose?.(pendingPose!)
        checkPreparedPoseDisplay?.()
      } else {
        preparePendingMotion?.(pendingPose!)
        offerMotionPreview(session, pendingPose!, true)
      }
      schedulePose()
    }
    else rebasePose(request)
    return
  }
  if(request.command==='interaction-pose-stop'){
    if (bitmapRelease?.session.slot === request.slot) bitmapRelease = undefined
    if (affinePreviewQuiet.session?.slot === request.slot) affinePreviewQuiet.cancel()
    if (heldBitmapViewport?.session.slot === request.slot) resumeBitmapViewport()
    if (heldCanvasViewport?.session.slot === request.slot) releaseHeldCanvasViewport(false)
    if(poseSession&&poseSession.slot===request.slot){
      poseSession.stopped=true;poseSession.controller.abort()
      if(gpu)frozenOverlayPoses.freeze(gpu.driver,poseSession.slot,poseSession.scene,poseSession.renderedRoot)
    }
    if(pendingPose?.slot===request.slot)pendingPose=undefined
    return
  }
  if (request.command === 'display-release') {
    frameReceiver.clear()
    if (bitmapRelease && request.ids.includes(bitmapRelease.session.slot)) bitmapRelease = undefined
    if (affinePreviewQuiet.session && request.ids.includes(affinePreviewQuiet.session.slot)) affinePreviewQuiet.cancel()
    if (heldBitmapViewport && request.ids.includes(heldBitmapViewport.session.slot)) heldBitmapViewport = undefined
    if (heldCanvasViewport && request.ids.includes(heldCanvasViewport.session.slot)) releaseHeldCanvasViewport(false)
    frozenOverlayPoses.release(request.ids)
    if(poseSession&&request.ids.includes(poseSession.slot)){poseSession?.controller.abort();poseSession=undefined;pendingPose=undefined}
    displayAttachment?.driver.releasePresented?.(request.ids); return
  }
  if (request.command === 'cancel-request') {
    if (!Number.isSafeInteger(request.requestId)) return
    try {
      executionPolicy = pinRenderPolicy(executionPolicy, request.executionPolicy)
      for (const wait of packetWaits) if (wait.requestId === request.requestId) wait.controller.abort()
    } catch { /* malformed control envelope has no effect */ }
    return
  }
  if (request.command === 'release-retained-document') {
    const stub = '{"schemaVersion":2,"rasterProfile":"analytic","id":"released-layout","name":"released","pages":[{"id":"released-page","name":"page","children":[],"background":"#ffffff"}],"nodes":{}}'
    void queue.run(async () => {
      const kernels = lanes.releaseRetainedSources()
      synchronizedAuthored.clear()
      reclaimIdleResources()
      for (const pending of kernels) {
        const kernel = await pending
        if (!kernel) continue
        try { await kernel.load_document(stub) } catch { /* The next admitted document replaces this lane. */ }
      }
    }, 0)
    return
  }
  if (request.command === 'reclaim-memory') {
    void queue.run(async () => reclaimIdleResources(), 0)
    return
  }
  if (request.command === 'cancel-preview') {
    terminalDiagnostics.record('cancel',{channel:channel==='interaction'?1:0,reasonCode:1,generation:previewGenerations[channel],fillGeneration:tileFillGeneration,activeRequestId:diagnosticRequestId,queueDepth:diagnosticQueueDepth})
    if (navigationJournal.recording) navigationJournal.record(10, { channel: channel === 'interaction' ? 1 : 0 })
    try {
      executionPolicy = pinRenderPolicy(executionPolicy, request.executionPolicy)
      previewGenerations[channel]++
      if (channel === 'canvas') {
        discardUnusedCanvasPacket()
        for (const wait of canvasTilePreparations) if (!wait.controller.signal.aborted) wait.controller.abort()
      }
      for (const wait of packetWaits) if (wait.channel === channel) wait.controller.abort()
    } catch {
      /* malformed control envelope has no effect */
    }
    return
  }
  if (request.command === 'retire-interaction-document') {
    poseSession?.controller.abort()
    void queue.run(async () => {
      const retired = lanes.retireInteraction()
      if (activeLane === 'interaction') laneState = lanes.get('interaction')
      synchronizedAuthored.delete('interaction')
      tileCaches.owner('interaction').clear()
      for (const key of regionAdmissions.keys()) if (key.startsWith('"interaction"/')) regionAdmissions.delete(key)
      const kernel = await retired?.enginePromise?.catch(() => undefined)
      if (kernel) {
        if (renderingImages?.kernel === kernel) renderingImages = undefined
        kernel.dispose()
      }
      if (retired?.enginePromise) await preparation?.request('interaction', 'reset_interaction_document')
    }, 1).catch(reportInteractionRetirementFailure)
    return
  }
  if (request.command === 'cancel-tile-fill') {
    tileFillGeneration++
    for (const wait of packetWaits) if (wait.channel === 'canvas' && wait.tiled) wait.controller.abort()
    const density = request.abandonedDensity
    if (Number.isFinite(density) && density! > 0) {
      for (const wait of canvasTilePreparations) if (wait.density === density && !wait.controller.signal.aborted) {
        terminalDiagnostics.record('cancel', { requestId: wait.requestId, reasonCode: 3, channel: 0,
          generation: previewGenerations.canvas, fillGeneration: tileFillGeneration })
        wait.controller.abort()
      }
    } else if (density === undefined) {
      const explicitLive = typeof request.liveDensity === 'number' && Number.isFinite(request.liveDensity) && request.liveDensity > 0
        ? request.liveDensity : 0
      const liveDensity = explicitLive || (displayFrame && !displayFrame.interaction ? displayFrame.view.zoom * displayFrame.dpr : 0)
      const reversing = request.reversing === true
      for (const wait of canvasTilePreparations) {
        if (wait.controller.signal.aborted) continue
        const samePanDensity = Number.isFinite(liveDensity) && liveDensity > 0 && Math.abs(wait.density - liveDensity) <= 1e-6
        const keepLowZoom = !reversing && wait.density <= LOW_ZOOM_SAMPLING_LIMIT &&
          !(liveDensity > 0 && (wait.density > liveDensity * 1.15 || wait.density * 1.5 < liveDensity))
        // A same-zoom pan keeps the leading-edge compile. Zoom and reversal
        // still abort it; those densities are no longer the picture being shown.
        if (wait.prefetch && samePanDensity && !reversing) continue
        if (!wait.prefetch && (keepLowZoom || samePanDensity)) continue
        terminalDiagnostics.record('cancel', { requestId: wait.requestId, reasonCode: 3, channel: 0,
          generation: previewGenerations.canvas, fillGeneration: tileFillGeneration })
        wait.controller.abort()
      }
    }
    return
  }
  if (channel === 'canvas' && request.command === undefined &&
      (request.document !== undefined || request.documentPatch !== undefined ||
        request.deriveFrom !== undefined || request.sourceSnapshot !== undefined)) {
    for (const wait of canvasTilePreparations) if (!wait.controller.signal.aborted) wait.controller.abort()
    for (const wait of packetWaits) if (wait.channel === 'interaction' || (wait.channel === 'canvas' && wait.tiled)) wait.controller.abort()
  }
  const generation = previewGenerations[channel]
  const fillGeneration = tileFillGeneration
  const focusCaptureRequest = request.options?.renderIntent === 'canvas' && request.options.tileViewport?.length === 0 &&
    (typeof request.options.zoomFocusCapture === 'string' || request.options.progressiveBlurRepair === true || !!request.options.progressiveBlurWarm)
  const cancellablePacket = (focusCaptureRequest || request.options?.renderIntent === 'preview' &&
    (request.options.livePreview === true || !!request.options.tileViewport) || request.options?.livePreview === true && request.options?.renderIntent === undefined) &&
    !request.png && !request.readback && !request.options?.exportFormat && !request.options?.exportRegion && !request.options?.pixelPreview
  const packetWait = cancellablePacket ? { requestId: request.id, channel, tiled: !!request.options.tileViewport, controller: new AbortController() } : undefined
  if (packetWait) packetWaits.add(packetWait)
  let completedRegions=0
  const reportRasterProgress=()=>self.postMessage({id:request.id,rasterProgress:++completedRegions})
  let workProgress=0
  const reportWorkProgress=(stage:1|2,drawCalls=0)=>self.postMessage({id:request.id,workProgress:++workProgress,workStage:stage,drawCalls})
  // Defer the intermediate gesture image only if the matching compact
  // authored edit is first in line while this native pose owns the queue.
  if (channel === 'canvas' && poseQueued && diagnosticQueueDepth === 0 && diagnosticRequestId === 0 &&
      request.command === undefined && request.document === undefined && request.deriveFrom === undefined &&
      request.sourceSnapshot === undefined && !request.png && !request.readback && !request.options?.captureViewport &&
      !request.options?.sequentialViewport && !request.options?.pixelPreview && !request.options?.exportFormat &&
      !request.options?.exportRegion && !request.options?.grid && !request.options?.checkerboard &&
      request.bitmapRotation === true && request.options?.renderIntent === 'canvas' && request.options.tileViewport?.length === 0 &&
      request.options.rasterProfile === 'analytic' && typeof request.documentPatch === 'string' &&
      boundedPatchWire(request.documentPatch) && request.patchBaseReceipt) {
    const state = lanes.get('canvas'), proof = synchronizedAuthored.get('canvas')
    if (proof && proof.document === state.interactionDocument &&
        proof.document === state.synchronizedInteractionDocument && !state.deferredInteractionDocument &&
        request.baseDocumentRevision === state.loadedRevision && samePreparationReceipt(request.patchBaseReceipt, proof.receipt)) {
      try {
        const policy = pinRenderPolicy(executionPolicy, request.executionPolicy)
        const transforms = JSON.parse(request.documentPatch)
        const patch = expandBitmapRotationPatch(proof.document,transforms)
        const { view, width, height } = request.options
        if (allowsResidentSdr(policy) && view && [view.x,view.y,view.zoom,width,height].every(Number.isFinite)) {
          pendingBitmapCommit = { id: request.id, transforms, view, width, height, patch, source: proof,
            wire: request.documentPatch, baseRevision: request.baseDocumentRevision }
          prepareBitmapCommit()
        }
      } catch { /* The ordinary worker queue still validates and handles the edit. */ }
    }
  }
  const bitmapCommit = pendingBitmapCommit?.id === request.id ? pendingBitmapCommit : undefined
  if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && !bitmapCommit && !pendingCanvasCommit &&
      channel === 'canvas' && poseQueued && diagnosticQueueDepth === 0 && diagnosticRequestId === 0 &&
      request.command === undefined && request.document === undefined && request.deriveFrom === undefined &&
      request.sourceSnapshot === undefined && !request.png && !request.readback && !request.options?.captureViewport &&
      !request.options?.sequentialViewport && !request.options?.pixelPreview && !request.options?.exportFormat &&
      !request.options?.exportRegion && !request.options?.grid && !request.options?.checkerboard &&
      !request.options?.animation && !request.options?.synchronizeCanvasOnly &&
      request.bitmapRotation !== true && request.options?.renderIntent === 'canvas' &&
      request.options.tileViewport?.length === 0 && typeof request.documentPatch === 'string' &&
      boundedPatchWire(request.documentPatch) && request.patchBaseReceipt) {
    const state = lanes.get('canvas'), proof = synchronizedAuthored.get('canvas')
    if (proof && state.enginePromise && proof.document === state.interactionDocument &&
        proof.document === state.synchronizedInteractionDocument && !state.deferredInteractionDocument &&
        request.baseDocumentRevision === state.loadedRevision && samePreparationReceipt(request.patchBaseReceipt, proof.receipt)) {
      try {
        const policy = pinRenderPolicy(executionPolicy, request.executionPolicy)
        const reqBackend = effectiveBackend(policy, request.backend, request.png)
        const zoom = request.options.view?.zoom
        const analytic = import.meta.env.VITE_DESIGN_TIGHT_OPTICAL_TILE_DAMAGE !== '0' &&
          request.options.rasterProfile === 'analytic' && typeof zoom === 'number' && zoom >= .5 && zoom <= 2 &&
          policy?.desktopFullMath === true && reqBackend === 'webgpu' && !policy.hdrCompositing && !request.referenceGpu
        pendingCanvasCommit = {
          id: request.id, source: proof,
          wire: request.documentPatch,
          baseRevision: request.baseDocumentRevision,
          analyticZoom: analytic ? zoom : undefined,
        }
        prepareCanvasCommit()
      } catch { /* The ordinary worker queue still validates and handles the edit. */ }
    }
  }
  const canvasCommit = pendingCanvasCommit?.id === request.id ? pendingCanvasCommit : undefined
  if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && channel === 'canvas' &&
      request.command === undefined && typeof request.documentPatch === 'string' &&
      heldCanvasViewport && heldCanvasViewport.commitId === undefined) {
    heldCanvasViewport.commitId = request.id
    if (heldCanvasViewport.timer !== undefined) {
      clearTimeout(heldCanvasViewport.timer)
      heldCanvasViewport.timer = undefined
    }
  }
  let bitmapCommitInstalled = false
  diagnosticQueueDepth++
  terminalDiagnostics.record('queue-enqueue',{requestId:request.id,queueDepth:diagnosticQueueDepth,activeRequestId:diagnosticRequestId,generation,fillGeneration})
  const diagnosticQueuedAt=terminalDiagnostics.enabled?performance.now():0
  void queue.run(async () => {
    diagnosticQueueDepth--
    const previousDiagnosticRequestId=diagnosticRequestId
    const previousFailureAttempts=diagnosticFailureAttempts
    const failureAttempts=terminalDiagnostics.enabled ? new RenderFailureAttempts() : undefined
    diagnosticFailureAttempts=failureAttempts
    let diagnosticFailed=false, rendererCode=0
    diagnosticRequestId=request.id
    const diagnosticStarted=terminalDiagnostics.enabled?performance.now():0
    terminalDiagnostics.record('queue-start',{requestId:request.id,waitMs:diagnosticStarted-diagnosticQueuedAt,queueDepth:diagnosticQueueDepth,generation,fillGeneration,superseded:generation!==previewGenerations[channel]})
    if (navigationJournal.recording && request.options?.view) navigationJournal.record(3, { requestId: request.id, channel: channel === 'interaction' ? 1 : 0 })
    try {
      if (workerQuiesced) return
      executionPolicy = pinRenderPolicy(executionPolicy, request.executionPolicy)
      const backend = effectiveBackend(executionPolicy, request.backend, request.png)
      const rasterProfile = request.options?.rasterProfile
      if ((rasterProfile === 'figmaBrowser' || rasterProfile === 'figmaMcp') && backend !== 'cpu') {
        const endpoint = rasterProfile === 'figmaBrowser' ? 'browser' : 'MCP'
        throw Error(`The Figma ${endpoint} PNG reference requires the CPU export renderer`)
      }
      if (executionPolicy.cpuOnly && request.command === 'lose-device')
        throw new Error('CPU-only execution forbids device tests')
      if (import.meta.env.DEV && request.command === 'lose-device') {
        if (!gpu) throw new Error('No active GPU to test')
        invalidateTileCache()
        navigationJournal.stop(5)
        await gpu.driver.loseDeviceForTesting()
        self.postMessage({ id: request.id })
        return
      }
      if (request.command === 'stage-canvas-document') {
        const lane = lanes.get('canvas'), at = performance.now()
        if (channel === 'canvas' && preparation && lane.loadedRevision < 0 && backend === 'webgpu' &&
            allowsResidentSdr(executionPolicy) && executionPolicy.desktopFullMath && executionPolicy.desktopDisplay)
          await stageCanvasSource(await engine(lane), request.document, request.pageId)
        self.postMessage({ id: request.id, backend, milliseconds: performance.now() - at })
        return
      }
      if (request.command === 'warm-canvas-preparation' || request.command === 'prepare-source-display') {
        const canvas = request.command === 'warm-canvas-preparation'
        // A Windows import must not queue document staging and the CPU picture behind shader creation.
        if (canvas && coldStartProgramsEnabled()) {
          if (preparation && backend === 'webgpu' && allowsResidentSdr(executionPolicy)) await engine(lanes.get('canvas'))
          self.postMessage({ id: request.id }); return
        }
        if (!gpu && preparation && backend === 'webgpu' && allowsResidentSdr(executionPolicy)) {
          const {createGpu}=await import('./gpu/factory')
          const color = canvas ? undefined : {documentSpace:'srgb' as const,referenceWhiteNits:203,peakLuminanceNits:1000}
          const [renderer,kernelReady]=await Promise.allSettled([createGpu('webgpu',true,canvas,color,
            managedImageLoader,false,true,!!executionPolicy.imageMips,!!executionPolicy.imageAtlas,false,
            executionPolicy.gpuWorkingBudgetMiB,false,executionPolicy.gpuAdapterPreference),engine(canvas ? lanes.get('canvas') : laneState)])
          if(renderer.status==='rejected')throw renderer.reason
          if(kernelReady.status==='rejected'){renderer.value.dispose();throw kernelReady.reason}
          try { await renderer.value.driver.prepareSourceDisplay?.() }
          catch (error) { renderer.value.dispose(); throw error }
          gpu = renderer.value
          colorKey = canvas ? 'null' : '{"documentSpace":"srgb","referenceWhiteNits":203.0,"peakLuminanceNits":1000.0}'
          preference = backend
          referenceGpu = false
          solidBatchGpu = true
        }
        self.postMessage({id:request.id});return
      }
      if (request.command === 'park-gpu') {
        // The serialized queue is idle at this boundary. Retain the document,
        // fonts, decoded assets and CPU cache, but relinquish the device lease.
        poseCurveArenas.length = 0
        noteRetiredDevice(gpu); gpu?.dispose(); gpu = undefined
        self.postMessage({ id: request.id })
        return
      }
      if (request.command === 'gpu-memory') {
        // Debug snapshot: the texture ledger plus kernel and driver accounting. A
        // worker whose engine never finished loading reports a null breakdown
        // rather than triggering the wasm/font load for a poll.
        const kernel = laneState.enginePromise ? await engine() : undefined
        const driverStats = gpu?.driver.stats?.() ?? null
        self.postMessage({
          id: request.id,
          gpuMemory: {
            kernelBreakdown: kernel ? await kernel.gpu_memory_breakdown() : null,
            rendererPolicy: gpu?.memoryPolicy() ?? null,
            rendererTextures: gpu?.texturePeakAttribution() ?? null,
            backend: gpu?.driver.name ?? null,
          displayMath: gpu?.driver.displayMath === true,
            driverStats,
            deviceLost: driverStats?.deviceLost ?? gpu?.driver.lost ?? false,
          },
        })
        return
      }
      if (request.command === 'display-import') {
        let handedOff = false
        try {
          prepareDisplay(false)
          if(!gpu?.driver.importPresented) throw Error('No WebGPU device for display handoff')
          handedOff = true // importPresented owns closure, including failures.
          const gpuTile=gpu.driver.importPresented(request.bitmap)
          self.postMessage({id:request.id,gpuTile})
        } finally {
          if (!handedOff) request.bitmap?.close()
        }
        return
      }
      // A camera-only request carries no revision transition for its successor.
      // Reject it before lane initialization/deferred synchronization. Envelopes
      // must still be applied in order even when their requested pixels are old.
      if (packetWait?.controller.signal.aborted && request.document === undefined && request.documentPatch === undefined && request.deriveFrom === undefined && request.sourceSnapshot===undefined) {
        terminalDiagnostics.record('skip', { requestId: request.id, reasonCode: 1, skipped: 1, generation, fillGeneration })
        throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
      }
      selectLane(request.channel === 'interaction' ? 'interaction' : 'canvas')
      if(channel==='interaction'){
        if(poseSession?.patch && request.document===undefined && request.deriveFrom===undefined){
          laneState.interactionDocument=poseSession.document=poseSession.patch.snapshot()
          laneState.deferredInteractionDocument=laneState.interactionDocument
        }
        poseSession?.controller.abort();poseSession=undefined;pendingPose=undefined
      }
      const kernel = await engine(), start = performance.now()
      if (backend === 'cpu' && !request.png && !request.readback && (request.options?.livePreview === true || !!request.options?.tileViewport)) reportWorkProgress(1)
      const retainInteraction = request.options?.retainInteractionGraph === true && request.options?.renderIntent === 'preview' && request.options?.livePreview === true &&
        !request.options?.tileViewport && allowsResidentSdr(executionPolicy) && !request.png &&
        !request.options?.exportFormat && !request.options?.exportRegion && !request.options?.pixelPreview
const { interactionOwner: _interactionOwner, interactionGeneration: _interactionGeneration, interactionBranch: _interactionBranch, interactionChannel: _interactionChannel, livePreview, sequentialViewport, retainInteractionGraph: _retainInteractionGraph, interactionNative, interactionAffine, interactionClippedBoard, interactionClippedIdleCapture, interactionRetainedBoardStandby, interactionFixedMask, interactionLocalFootprint, interactionLocalIdleCapture, interactionColdBootstrap, interactionFirstMovedCapture, interactionBoundedLeaf, interactionBaseFill, interactionSelection, interactionWindow, interactionWindowFixed, previewTileFallback, tileViewport, canonicalRepairTiles, selectionViewportCommit,
tilePrepareViewport: requestedPrepareViewport, sourceMaterialOverview, tileFillPriorities, coverageTiles, tileOwner, exportFormat, exportPngBlob, exportQuality: _exportQuality, renderIntent, zoomFocusCapture, clippedCommitTiles, synchronizeCanvasOnly, wholeViewportCommit, wholeViewportOrigin,
        progressiveBlurRepair: _progressiveBlurRepair, progressiveBlurWarm, sdrTilePresentation, ...renderOptions } = request.options
      if (synchronizeCanvasOnly !== undefined &&
          (synchronizeCanvasOnly !== true || channel !== 'canvas' || renderIntent !== 'canvas' ||
            !Array.isArray(tileViewport) || tileViewport.length || livePreview || sequentialViewport ||
            !usesDesktopDisplay(executionPolicy, { ...renderOptions, renderIntent, png: request.png, readback: request.readback, exportFormat }) ||
            renderOptions.grid || renderOptions.checkerboard || renderOptions.transparent ||
            renderOptions.animation || sourceMaterialOverview || canonicalRepairTiles !== undefined ||
            zoomFocusCapture || progressiveBlurWarm || clippedCommitTiles))
        throw Error('Invalid canvas-only synchronization request')
      const clippedCommitDisplay = clippedCommitTiles === true && channel === 'canvas' && renderIntent === 'canvas' &&
        renderOptions.rasterProfile === 'analytic' && !request.sourceSnapshot && !request.referenceGpu &&
        !renderOptions.grid && !renderOptions.checkerboard && !renderOptions.animation &&
        usesDesktopDisplay(executionPolicy, { ...renderOptions, renderIntent, png: request.png, readback: request.readback, exportFormat })
      const displayBackpressure=displayRasterBackpressure(request.options,{channel,png:request.png,readback:request.readback,hdr:executionPolicy.hdrCompositing})
      // Never accept display arithmetic authority from caller or document fields.
      delete (renderOptions as { displayTentRadius?: unknown }).displayTentRadius
      renderOptions.gpuDensePaint=import.meta.env.VITE_DESIGN_DENSE_PAINT!=='0' && sourceMaterialOverview===true && !!request.sourceSnapshot && channel==='canvas' &&
        renderIntent==='preview' && !!tileOwner && renderOptions.view.zoom<=1 && backend==='webgpu' &&
        renderOptions.rasterProfile==='figmaSubpixel'&&!executionPolicy.hdrCompositing&&!request.referenceGpu&&!request.png&&!request.readback&&
        !exportFormat&&!renderOptions.exportRegion&&!renderOptions.pixelPreview&&!renderOptions.animation || undefined
      // Native local poses can repair the authored canvas only when both
      // compilers sample the same surrounding paint and backdrop fields.
      const localPoseCanvasSampling = channel === 'interaction' && retainInteraction &&
        executionPolicy.desktopFullMath && interactionNative === true && interactionLocalFootprint === true &&
        interactionBoundedLeaf === true && !interactionAffine && renderOptions.rasterProfile === 'analytic' &&
        !!renderOptions.captureViewport && renderOptions.width * renderOptions.height <= 262144
      const sourceFilterFields=import.meta.env.VITE_DESIGN_SOURCE_FILTER_LOD!=='0' && import.meta.env.VITE_DESIGN_GAUSSIAN_REGIONS!=='0' &&
        import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX!=='0' &&
        (channel==='canvas' || localPoseCanvasSampling) && (renderIntent==='preview' || renderIntent==='canvas') &&
        (!!request.sourceSnapshot ? (!!tileOwner && renderOptions.view.zoom>=2) : renderOptions.view.zoom>=1) &&
        backend==='webgpu' && !executionPolicy.hdrCompositing && !request.referenceGpu &&
        !request.png && !request.readback && !exportFormat && !renderOptions.exportRegion &&
        !renderOptions.pixelPreview && !renderOptions.animation
      renderOptions.gpuGaussianRegions = (sourceFilterFields && (renderOptions.rasterProfile==='figmaSubpixel' || renderOptions.rasterProfile==='analytic') ||
        import.meta.env.VITE_DESIGN_GAUSSIAN_REGIONS==='1'&&import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX==='1'&&renderOptions.rasterProfile==='figmaSubpixel')&&
        !executionPolicy.hdrCompositing&&backend==='webgpu'&&!request.png&&!request.readback&&!exportFormat&&
        !renderOptions.exportRegion&&!renderOptions.pixelPreview
      const gaussianReduction=Number(import.meta.env.VITE_DESIGN_GAUSSIAN_REDUCTION)
      renderOptions.gpuSourceFilterFields=!!renderOptions.gpuGaussianRegions && sourceFilterFields && !wholeViewportCommit
      renderOptions.gpuGaussianReduction=renderOptions.gpuGaussianRegions&&[2,4,8].includes(gaussianReduction)?gaussianReduction:0
      renderOptions.gpuNeutralPageGroup=import.meta.env.VITE_DESIGN_NEUTRAL_PAGE_GROUP==='1'&&!!renderOptions.gpuRoots&&
        renderOptions.rasterProfile==='figmaSubpixel'&&backend==='webgpu'&&!executionPolicy.hdrCompositing&&!request.png&&!request.readback&&
        !exportFormat&&!renderOptions.exportRegion&&!renderOptions.pixelPreview
      renderOptions.gpuPageBackground = channel === 'canvas' && !request.png && !request.readback
      const canvasTiles = channel === 'canvas' && !!tileViewport
      const canvasPreview = channel === 'canvas' && livePreview === true
      const regionalInterval = channel === 'interaction' && renderIntent === 'preview' && livePreview === true &&
        backend === 'webgpu' && allowsResidentSdr(executionPolicy) &&
        (!!renderOptions.gpuSiblingInterval || !!renderOptions.gpuRoots) &&
        !tileViewport && !renderOptions.captureViewport &&
        !executionPolicy.hdrCompositing && !request.referenceGpu && !request.png && !request.readback &&
        !exportFormat && !renderOptions.exportRegion && !renderOptions.pixelPreview &&
        renderOptions.rasterProfile === 'analytic' && renderOptions.view.zoom >= 0.25 &&
        renderOptions.width > 0 && renderOptions.height > 0 &&
        renderOptions.width <= 8192 && renderOptions.height <= 8192 &&
        renderOptions.width * renderOptions.height <= 8_388_608
      if (regionalInterval) {
        renderOptions.captureViewport = {
          x: 0, y: 0, w: renderOptions.width, h: renderOptions.height,
        }
      }
      const regionalGesture = channel === 'interaction' && renderIntent === 'preview' && livePreview === true &&
        allowsResidentSdr(executionPolicy) && (!!tileViewport || regionalInterval ||
          retainInteraction && interactionNative === true && !!renderOptions.captureViewport)
      const regionalAnalytic = canvasTiles && renderOptions.view.zoom >= 32 ||
        import.meta.env.VITE_DESIGN_RR_ANALYTIC_BOUNDS !== '0' &&
        ((canvasTiles || regionalGesture) && renderOptions.view.zoom >= 0.25 ||
          canvasPreview && renderOptions.view.zoom >= 2)
      renderOptions.gpuAnalyticRegions = (import.meta.env.VITE_DESIGN_ANALYTIC_REGIONS !== '0' && backend === 'webgpu' &&
        regionalAnalytic && renderOptions.rasterProfile === 'analytic' &&
        !executionPolicy.hdrCompositing && !request.referenceGpu && !request.png && !request.readback &&
        !exportFormat && !renderOptions.exportRegion && !renderOptions.pixelPreview) || undefined
      if (import.meta.env.VITE_DESIGN_CULL_EMPTY_LOCAL_GAUSSIAN !== '0' && regionalGesture &&
          interactionLocalFootprint && renderOptions.gpuAnalyticRegions && executionPolicy.desktopFullMath &&
          backend === 'webgpu' && !request.readback && !request.png && !exportFormat && !request.referenceGpu)
        renderOptions.gpuCullEmptyGaussian = true
      renderOptions.gpuPainterSupport = usesPainterSupport(import.meta.env.VITE_DESIGN_EXACT_CLAMP_PREFIX,
        { backend, renderIntent, livePreview, tileViewport, png: request.png, exportFormat,
          exportRegion: renderOptions.exportRegion, pixelPreview: renderOptions.pixelPreview,
          rasterProfile: renderOptions.rasterProfile, interaction: channel === 'interaction' || retainInteraction,
          grid: renderOptions.grid, checkerboard: renderOptions.checkerboard })
      renderOptions.gpuPainterCaptureReads = usesPainterCaptureReads(import.meta.env.VITE_DESIGN_PAINTER_CAPTURE_READS,
        renderOptions.gpuPainterSupport)
      if(terminalDiagnostics.enabled && renderIntent==='canvas')gridMeasurements.record({gridKind:1,gridVisible:Number(!!renderOptions.grid&&!renderOptions.transparent&&renderOptions.view.zoom>0.13),gridSpacingClass:3,gridRedrawReason:2})
      // One admission word. Fill is enforced only for a canvas tile batch.
      // Repeated checks of the same facts hit the kernel memo, not a second policy.
      const liveFlags = (enforceFill: boolean, allowGap = false, canFill = false) =>
        (packetWait?.controller.signal.aborted ? 1 : 0)
        | (generation === previewGenerations[channel] ? 2 : 0)
        | (fillGeneration === tileFillGeneration ? 4 : 0)
        | (enforceFill ? 8 : 0)
        | (channel === 'canvas' ? 16 : 0)
        | (allowGap ? 32 : 0)
        | (canFill ? 64 : 0)
      const tileReversal = (tile: RasterTile): PreparedTileReversal | undefined => !request.readback && !request.png && !request.referenceGpu && !exportFormat && !renderOptions.exportRegion && !renderOptions.pixelPreview && !renderOptions.animation && displayFrame && !displayFrame.interaction && displayZoomDirection === 'out'
        ? { tileDensity: tile.zoom, targetDensity: displayFrame.view.zoom * displayFrame.dpr, zoomingOut: true } : undefined
      const liveChoice = (enforceFill: boolean, allowGap = false, canFill = false, reversal?: PreparedTileReversal) => admitPreparedTile(liveFlags(enforceFill, allowGap, canFill), reversal)
      const previewCurrent = () => admitAction(liveChoice(!!tileViewport && channel === 'canvas')) !== 'cancel'
      const retainCoverage = channel === 'canvas' && coverageTiles === true && !!tileViewport && renderIntent === 'preview'
      if(renderOptions.captureViewport&&(request.png||request.readback||tileViewport||renderOptions.pixelPreview||exportFormat||renderOptions.exportRegion))
        throw Error('Native viewport capture is only available for canvas presentation')
      // Readback is transport, not quality. Only an explicitly transient
      // preview may simplify effects; settled frames and exports never do.
      renderOptions.interactiveEffects = renderQualityContract({ renderIntent, png: request.png, exportFormat,
        exportRegion: renderOptions.exportRegion, desktopFullMath: executionPolicy.desktopFullMath }).existingInteractiveEffectsPolicy
      const boundedDisplayLimit = import.meta.env.VITE_DESIGN_BOUNDED_DISPLAY_FILTER === '1' && backend === 'webgpu' &&
        usesDesktopDisplay(executionPolicy, { renderIntent, rasterProfile: renderOptions.rasterProfile,
          png: request.png, readback: request.readback, exportFormat, exportRegion: renderOptions.exportRegion,
          pixelPreview: renderOptions.pixelPreview }) ? 32 : undefined
      const canvasDisplayFilters = boundedDisplayLimit !== undefined || usesCanvasDisplayFilters(executionPolicy, {
        renderIntent, png: request.png, readback: request.readback, exportFormat,
        exportRegion: renderOptions.exportRegion, pixelPreview: renderOptions.pixelPreview,
      })
      // Regional recovery preserves the caller's arithmetic contract; only
      // transport changes when a whole preview exceeds its allocation budget.
      const previewDisplayFilters = canvasDisplayFilters || usesTransientDisplayFilters(executionPolicy, {
        renderIntent, png: request.png, readback: request.readback, exportFormat,
        exportRegion: renderOptions.exportRegion, pixelPreview: renderOptions.pixelPreview,
      })
      const previewPresentOnly = !request.png && !request.readback && !exportFormat && !renderOptions.exportRegion
      const canvasMath = import.meta.env.VITE_DESIGN_DISPLAY_MATH !== '0' && request.debug?.displayMath !== false &&
        (!executionPolicy.desktopFullMath || import.meta.env.VITE_DESIGN_DESKTOP_NATIVE_MATH === '1') &&
        usesDisplayArithmetic(executionPolicy, { renderIntent, rasterProfile: renderOptions.rasterProfile,
          png: request.png, readback: request.readback, exportFormat, exportRegion: renderOptions.exportRegion,
          pixelPreview: renderOptions.pixelPreview })
      const canvasImageSource = import.meta.env.VITE_DESIGN_DESKTOP_IMAGE_SOURCE === '1' &&
        usesDesktopDisplay(executionPolicy, { renderIntent, rasterProfile: renderOptions.rasterProfile,
          png: request.png, readback: request.readback, exportFormat, exportRegion: renderOptions.exportRegion,
          pixelPreview: renderOptions.pixelPreview })
      const canvasTentRadius = usesDisplayTentRadiusIntent(import.meta.env.VITE_DESIGN_DISPLAY_TENT_RADIUS,
        import.meta.env.VITE_DESIGN_EXACT_CLAMP_PREFIX, executionPolicy, { renderIntent, rasterProfile: renderOptions.rasterProfile,
          png: request.png, readback: request.readback, exportFormat, exportRegion: renderOptions.exportRegion,
          pixelPreview: renderOptions.pixelPreview })
      const canvasMaterialSource = import.meta.env.VITE_DESIGN_DISPLAY_MATERIAL_SOURCE === '1' &&
        usesDesktopDisplay(executionPolicy, { renderIntent, rasterProfile: renderOptions.rasterProfile,
          png: request.png, readback: request.readback, exportFormat, exportRegion: renderOptions.exportRegion,
          pixelPreview: renderOptions.pixelPreview })
      const canvasViewportCapture = sequentialViewport === true &&
        (import.meta.env.VITE_DESIGN_SEQUENTIAL_DISPLAY === '1' || import.meta.env.VITE_DESIGN_ORIGINAL_VIEWPORT_CAPTURE === '1') &&
        backend !== 'cpu' && !tileViewport && !retainInteraction &&
        usesDesktopDisplay(executionPolicy, { renderIntent, rasterProfile: renderOptions.rasterProfile,
          png: request.png, readback: request.readback, exportFormat, exportRegion: renderOptions.exportRegion,
          pixelPreview: renderOptions.pixelPreview })
      // The original graph supports analytic sampling and every admitted
      // effect. This separate experiment keeps that graph instead of repeatedly
      // compiling captures which the narrower sequential graph cannot render.
      const canvasSequentialDisplay = canvasViewportCapture && import.meta.env.VITE_DESIGN_ORIGINAL_VIEWPORT_CAPTURE !== '1'
      if (sequentialViewport) {
        if (!canvasViewportCapture) throw Error(KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED)
        // Reuse the existing bounded capture compiler. A whole nonregional
        // compile admits irrelevant offscreen effect halos at high zoom.
        renderOptions.captureViewport = { x: 0, y: 0, w: renderOptions.width, h: renderOptions.height }
      }
      // Canvas chrome is never authored/exported content.
      if (request.png || exportFormat || renderOptions.exportRegion) renderOptions.checkerboard = false
      const pixelContract = pixelSourceContract(renderOptions), disableExactCache = request.debug?.disableExactTileCache === true
      const poseTransportSetting = import.meta.env.VITE_DESIGN_CLIPPED_POSE_CURVE_RESOURCES
      const warmBackdrop = interactionClippedIdleCapture && !interactionClippedBoard && coldStartProgramsEnabled()
      const reuseCurvePrograms = (poseTransportSetting === undefined || poseTransportSetting === '1') &&
        channel === 'interaction' && retainInteraction && interactionNative === true &&
        (interactionClippedBoard === true || warmBackdrop && interactionSelection?.length === 1) && !interactionAffine && !interactionLocalFootprint &&
        interactionWindowFixed === true && !!renderOptions.captureViewport &&
        backend === 'webgpu' && renderOptions.rasterProfile === 'analytic' &&
        usesDesktopDisplay(executionPolicy, {...renderOptions, renderIntent, png:request.png, readback:request.readback, exportFormat})
      const captureOptions = {...renderOptions,
        ...(renderOptions.captureViewport && requestedPrepareViewport ? {prepareViewport:requestedPrepareViewport} : {}),
      }
      const options = JSON.stringify(reuseCurvePrograms ? {...captureOptions, clippedPoseEncoding:'resources'} : captureOptions)
      const boundedAnalyticLeaf = import.meta.env.VITE_DESIGN_BOUNDED_ANALYTIC_LEAF !== '0' &&
        channel === 'interaction' && retainInteraction && interactionNative === true && interactionBoundedLeaf === true &&
        backend === 'webgpu' && !!renderOptions.captureViewport && renderOptions.rasterProfile === 'analytic'
      // Motion and release share only acknowledged curves. Always send changed coverage.
      const terminalOptions = reuseCurvePrograms && !interactionRetainedBoardStandby
        ? options : undefined
      const synchronizeDeferred = async () => {
        if (!laneState.deferredInteractionDocument) return
        if(laneState.synchronizedInteractionDocument?.id===laneState.deferredInteractionDocument.id)
          await kernel.apply_document_patch_with_damage(serializeDocumentJson(documentPatch(laneState.synchronizedInteractionDocument,laneState.deferredInteractionDocument)))
        else await kernel.load_document(serializeDocumentJson(laneState.deferredInteractionDocument), laneState.loadedLocalFonts)
        laneState.synchronizedInteractionDocument=laneState.deferredInteractionDocument
        laneState.deferredInteractionDocument = undefined
      }
      const loadStage = (phase: number, at: number, fields = {}) => terminalDiagnostics.record('load-stage', { requestId: request.id, phase, durationMs: performance.now() - at, ...fields })
      if (!retainInteraction && !request.deriveFrom) { const at = performance.now(); await synchronizeDeferred(); loadStage(1, at) }
      let translated: { options: string; scene: GpuScene } | undefined
      // Keep the immutable authored snapshot in both lanes. It also proves
      // whether the last displayed pose is exactly the patch being committed.
      let paintDamage: PaintDamage | undefined
      let priorRepairOwner: object | undefined
      let canonicalOpticalDamage = false, filteredEdit = false, offAxisTextEdit = false, rotatingPreview = false
      let inverseTileHistory: typeof canonicalTileHistory

      let bitmapViewportCommit = false
      let progressiveBlurCommit = false
      let progressiveRepairNode: string | undefined
      let translatedPageCommit:{sourceOwner:object;targetOwner:object;offset:{x:number;y:number}}|undefined
      let derived = false
      let derivedSource: { document: DesignDocument; json?: string } | undefined
      let derivedImageOwner:ReturnType<typeof createDecodedImageOwner>|undefined
      let acknowledgedSource = false
      if(request.sourceSnapshot!==undefined&&(request.document!==undefined||request.documentPatch!==undefined||request.deriveFrom!==undefined||channel!=='canvas'))throw Error('Invalid source canvas synchronization envelope')
      if (request.deriveFrom !== undefined) {
        const deriveAt = performance.now()
        try {
          if (channel !== 'interaction' || request.document !== undefined || request.documentPatch !== undefined) throw Error('DERIVATION_INVALID_ENVELOPE')
          const source = lanes.get('canvas'), sourceKernel = await source.enginePromise
          const proof = synchronizedAuthored.get('canvas')
          if (!proof || source.deferredInteractionDocument || source.synchronizedInteractionDocument !== proof.document ||
            !samePreparationReceipt(request.deriveFrom, proof.receipt) ||
            !samePreparationReceipt(request.deriveFrom, sourceKernel?.preparationStateReceipt)) throw Error('DERIVATION_STALE_SOURCE')
          let pose:Record<string,import('../model').Matrix>|undefined
          if(request.derivedTransforms!==undefined){
            const rows=Object.entries(request.derivedTransforms)
            if(!request.derivedTransforms||Array.isArray(request.derivedTransforms)||rows.length===0||rows.length>MAX_LIVE_SELECTION||
              rows.some(([id,m])=>!Object.hasOwn(proof.document.nodes,id)||!Array.isArray(m)||m.length!==6||!m.every(Number.isFinite)))
              throw Error('DERIVATION_INVALID_POSE')
            pose=request.derivedTransforms
          }
          await kernel.derive_document_v1(request.deriveFrom)
          // Reuse the acknowledged authored object directly. A postpatch source
          // deliberately has no freshly serialized full JSON envelope.
          derivedSource = { document: proof.document, json: source.authoredSnapshot?.document === proof.document ? source.authoredSnapshot.json : undefined }
          if(pose){
            const patch:DocumentPatch={fields:{},nodes:Object.fromEntries(Object.entries(pose).map(([id,transform])=>[id,{...proof.document.nodes[id],transform}]))}
            const next=applyDocumentPatch(proof.document,patch)
            if(!await kernel.apply_interaction_transforms(JSON.stringify(pose)))
              await kernel.apply_document_patch_with_damage(JSON.stringify(patch))
            derivedSource={document:next}
          }
          derived = true
          derivedImageOwner=source.decodedImageOwner
          loadStage(5, deriveAt, { derivationAdmitted: true, fullPayloadBytes: 0 })
        } catch (error) {
          derivedSource=undefined;derivedImageOwner=undefined;derived=false
          failureAttempts?.observe(error,3)
          loadStage(6, deriveAt, { derivationAdmitted: false, derivationFallback: true, derivationReasonCode: /STALE_SOURCE|STALE_BASE/.test(String(error)) ? 1 : /STALE_TARGET/.test(String(error)) ? 2 : /UNSUPPORTED/.test(String(error)) ? 3 : 4 })
          const fallback = await failureAttempt(11, () => capturedDocumentFallback(request.id))
          request.document = fallback.document
          request.localFonts = fallback.localFonts
        }
      }
      if(request.sourceSnapshot!==undefined){
        const source=sourceRenderSnapshot(request.sourceSnapshot)
        if(source.pageId!==renderOptions.pageId)throw Error('Source canvas page changed')
        if(laneState.sourceSnapshotToken!==source.token||!kernel.preparationStateReceipt){
          synchronizedAuthored.delete(channel)
          laneState.sourceSnapshotToken=undefined;laneState.authoredSnapshot=undefined
          laneState.interactionDocument=undefined;laneState.synchronizedInteractionDocument=undefined;laneState.deferredInteractionDocument=undefined
          const at=performance.now(),actual=await kernel.load_source_snapshot(source.token)
          if(actual.documentId!==source.owner.documentId||actual.pageId!==source.pageId||actual.stageId!==source.stageId||actual.nodes!==source.nodes)throw Error('Native source canvas identity mismatch')
          laneState.sourceSnapshotToken=source.token;laneState.loadedDocument='';laneState.loadedLocalFonts=undefined
          laneState.loadedDocumentId=actual.documentId;laneState.loadedNodeCount=actual.nodes
          laneState.documentGeneration++;laneState.decodedImageOwner=createDecodedImageOwner()
          invalidateOwnerTileCache();laneState.compiledScene=undefined;paintDamage=undefined
          loadStage(3,at,{fullPayloadBytes:0,count:actual.nodes})
        }
        laneState.loadedRevision=request.documentRevision;acknowledgedSource=true
      } else if (derivedSource || request.document !== undefined) {
        let nativeImageDecoderFork = false
        laneState.sourceSnapshotToken=undefined
        synchronizedAuthored.delete(channel)
        // A full resynchronization is a new owner even if its authored id repeats.
        laneState.deferredInteractionDocument = undefined
        laneState.documentGeneration++
        laneState.decodedImageOwner = createDecodedImageOwner()
        invalidateOwnerTileCache()
        const staged = channel === 'canvas' && laneState.loadedRevision < 0 ? takeCanvasSource(kernel, request.document, request.localFonts) : undefined
        laneState.authoredSnapshot = undefined
        const snapshotAt = performance.now()
        laneState.interactionDocument = derivedSource?.document ?? failureAttempt(2, () => readAuthoredSnapshot(request.document,
          channel === 'interaction' ? lanes.get('canvas')?.authoredSnapshot : staged))
        loadStage(2, snapshotAt, terminalDiagnostics.detail
          ? snapshotResourceFields(derivedSource ? 0 : request.document.length, laneState.interactionDocument.fonts) : {})
        const replacedDocumentId = laneState.loadedDocumentId !== '' && laneState.loadedDocumentId !== laneState.interactionDocument.id
          ? laneState.loadedDocumentId : undefined
        laneState.loadedDocumentId = laneState.interactionDocument.id
        laneState.loadedNodeCount = documentNodeCount(laneState.interactionDocument.nodes)
        laneState.synchronizedInteractionDocument=laneState.interactionDocument

        if (derived || request.document !== laneState.loadedDocument || request.documentRevision !== laneState.loadedRevision) {
          const loadAt = performance.now(), forks = kernel.documentForks
          if (!derived && !staged) {
            if (replacedDocumentId !== undefined) {
              // The new document is already parsed. Drop the outgoing lane's
              // JS mirrors before the asynchronous native load so both full
              // payloads are not retained together at the switch peak.
              laneState.loadedDocument = ''
              laneState.loadedLocalFonts = undefined
              laneState.compiledScene = undefined
            }
            await kernel.load_document(request.document, typeof request.localFonts === 'string' ? request.localFonts : undefined)
            nativeImageDecoderFork = kernel.lastDocumentLoadWasForked
          }
          loadStage(3, loadAt, { documentFork: kernel.documentForks > forks })
          laneState.loadedDocument = derivedSource?.json ?? request.document ?? ''
          laneState.loadedLocalFonts = derived ? lanes.get('canvas').loadedLocalFonts : (typeof request.localFonts === 'string' ? request.localFonts : undefined)
          laneState.compiledScene = undefined
          paintDamage = undefined
        }
        laneState.loadedRevision = request.documentRevision
        const canvasSource = channel === 'interaction' ? lanes.get('canvas') : undefined
        // Reuse requires complete JSON equality or confirmed native derivation.
        // Image entries retain their full URI and working-color scope.
        if (canvasSource && !canvasSource.deferredInteractionDocument &&
            (nativeImageDecoderFork || canvasSource.interactionDocument === laneState.interactionDocument &&
            canvasSource.synchronizedInteractionDocument === laneState.interactionDocument))
          laneState.decodedImageOwner = canvasSource.decodedImageOwner
        else if(derivedImageOwner)laneState.decodedImageOwner=derivedImageOwner
        // Native full-byte snapshot matching can prove the fork even when
        // the UI no longer retains the old serialized snapshot after edits.
        // The receipt is emitted only for native lane 0 -> lane 1 equality.
        // Image assets may share their immutable owner; document/pose and
        // geometry/resource receipts remain separate.
        if (canvasSource?.enginePromise && (canvasSource.decodedImageOwner === laneState.decodedImageOwner ||
            nativeImageDecoderFork))
          kernel.shareImageDecoder(await canvasSource.enginePromise)
        // Publish only after successful kernel synchronization. A failed load
        // or any later patch must never leave a reusable source certificate.
        const sourceJson = derivedSource?.json ?? request.document
        laneState.authoredSnapshot = sourceJson === undefined ? undefined : { json: sourceJson, document: laneState.interactionDocument }
        acknowledgedSource = true
      } else if (request.documentPatch !== undefined) {
        if(laneState.sourceSnapshotToken)throw Error('Native source edits require their source scope')
        const patchAt = performance.now()
        const predecessor = synchronizedAuthored.get(channel)
        synchronizedAuthored.delete(channel)
        const actualBefore = laneState.synchronizedInteractionDocument, priorAuthoredDocument = laneState.interactionDocument
        const wasDeferred = !!laneState.deferredInteractionDocument
        laneState.authoredSnapshot = undefined
        if (request.baseDocumentRevision !== laneState.loadedRevision)
          throw new Error('文档补丁版本未同步，请重试当前画布')
        const bitmapRotation = channel==='canvas' && request.bitmapRotation === true
        const transformOnly = channel==='canvas' && !bitmapRotation && request.transformOnly === true
        const prepared = bitmapRotation ? await bitmapCommit?.prepared : await canvasCommit?.prepared
        const preparedSource = bitmapRotation ? bitmapCommit?.source : canvasCommit?.source
        if (prepared && (prepared.kernel !== kernel || predecessor !== preparedSource ||
            actualBefore !== preparedSource?.document)) throw Error('STALE_AUTHORED_PATCH_BASE')
        const patch = (bitmapRotation ? bitmapCommit?.patch : undefined) ?? failureAttempt(4, () => {
          if (bitmapRotation) return expandBitmapRotationPatch(laneState.interactionDocument, JSON.parse(request.documentPatch))
          if (transformOnly) return expandTransformOnlyPatch(laneState.interactionDocument, parseCompactTransformWire(request.documentPatch))
          return readAuthoredPatch(request.documentPatch)
        })
        if (laneState.interactionDocument) {
          const next = failureAttempt(4, () => applyDocumentPatch(laneState.interactionDocument!, patch))
          if (retainInteraction && !interactionNative && laneState.compiledScene?.revision === laneState.loadedRevision) {
            const moved = translatePreviewScene(laneState.compiledScene.scene, laneState.interactionDocument, next)
            if (moved) translated = { options: laneState.compiledScene.options, scene: moved }
          }
          laneState.interactionDocument = next
          laneState.loadedNodeCount = documentNodeCount(next.nodes)
        }
        // Translation already passed geometry/clipping/resource validation and
        // uses the identical compile options. Avoid re-running Rust document
        // layout/damage on every pointer event. Any other request synchronizes
        // the latest authored snapshot before touching the CPU kernel again.
        const defer = translated?.options === options && request.debug?.disableSceneCache !== true
        if (!defer) await synchronizeDeferred()
        // Old preparation backends may ignore extra arguments. Only the
        // explicit guarded-patch capability certifies authoritative native CAS.
        const guardedPatchSupported = request.patchBaseReceipt !== undefined && await kernel.supportsAcknowledgedPatches()
        // Check the acknowledged source immediately before synchronous enqueue;
        // the backend repeats this CAS against its actual state before mutation.
        // Deferred translation and an incomplete proof chain are ordinary
        // optimization misses, not rejected edits. Keep legacy synchronization
        // semantics and never renew authored authority in those cases.
        const guardCandidate = guardedPatchSupported && channel === 'canvas' && !defer && !wasDeferred &&
          !!predecessor && !!actualBefore && predecessor.document === actualBefore
        const canGuard = guardCandidate &&
          samePreparationReceipt(request.patchBaseReceipt, predecessor.receipt) &&
          (!!prepared || samePreparationReceipt(request.patchBaseReceipt, kernel.preparationStateReceipt))
        if ((guardCandidate || transformOnly) && !canGuard) { laneState.interactionDocument = priorAuthoredDocument; throw Error('STALE_AUTHORED_PATCH_BASE') }
        // The worker's rendering projection can omit authored optional nulls.
        // A conservative subset mismatch must not reject an otherwise valid
        // edit: keep backend CAS but withhold renewal of authored authority.
        const canAcknowledge = canGuard && boundedPatchWire(request.documentPatch) && supportsAcknowledgedPropertyPatch(actualBefore!, patch)
        const transforms = channel === 'interaction' && retainInteraction && interactionNative &&
          laneState.synchronizedInteractionDocument && interactionPatchTransforms(laneState.synchronizedInteractionDocument, patch, interactionSelection || [])
        const priorPixelOwner=prepared?.priorPixelOwner??kernel.contentIdentity
        let localPose: Parameters<typeof settledPoseDamage>[0]
        if (transforms) {
          try { localPose = JSON.parse(await kernel.interaction_pose_damage(JSON.stringify(transforms))) }
          catch { localPose = undefined }
        }
        const nativePose = !!transforms && await kernel.apply_interaction_transforms(JSON.stringify(transforms))
        const savedHistory = canonicalTileHistory
        if (import.meta.env.VITE_DESIGN_NATIVE_HISTORY_INVERSE_DAMAGE !== '0' &&
            synchronizeCanvasOnly && savedHistory && savedHistory.after === priorPixelOwner &&
            savedHistory.driver === gpu?.driver && !wasDeferred && actualBefore === priorAuthoredDocument &&
            tileOwner?.documentId === savedHistory.document.id && tileOwner.sessionEpoch === savedHistory.epoch &&
            renderOptions.pageId === savedHistory.pageId && laneState.loadedLocalFonts === savedHistory.localFonts &&
            savedHistory.damage.x === renderOptions.view.x && savedHistory.damage.y === renderOptions.view.y &&
            savedHistory.damage.zoom === renderOptions.view.zoom &&
            equalValue(savedHistory.document,laneState.interactionDocument)) inverseTileHistory = savedHistory
        const requestAnalyticDamage = import.meta.env.VITE_DESIGN_TIGHT_OPTICAL_TILE_DAMAGE !== '0' &&
          channel === 'canvas' && !bitmapRotation && !inverseTileHistory && renderIntent === 'canvas' &&
          renderOptions.rasterProfile === 'analytic' && renderOptions.view.zoom >= .5 && renderOptions.view.zoom <= 64 &&
          executionPolicy?.desktopFullMath === true && backend === 'webgpu' && !executionPolicy.hdrCompositing &&
          !request.referenceGpu && !request.png && !request.readback && !request.sourceSnapshot && !exportFormat &&
          !renderOptions.grid && !renderOptions.checkerboard && !renderOptions.pixelPreview &&
          !renderOptions.exportRegion && !renderOptions.animation
        const applyPatch = async () => {
          if (prepared?.damage.status === 'rejected') throw prepared.damage.reason
          return prepared?.damage.value ?? kernel.apply_document_patch_with_damage(
            request.documentPatch,
            canGuard ? request.patchBaseReceipt : undefined, bitmapRotation ? patch : undefined,
            requestAnalyticDamage ? renderOptions.view.zoom : undefined)
        }
        const damage: PoseDamage & { analyticDisplayDamage?: NativeDisplayProof } =
          nativePose ? settledPoseDamage(localPose) : defer ? { full: true, bounds: null, reason: 'transient-translation' } :
            JSON.parse(await applyPatch().catch(error => {
              if (canGuard) laneState.interactionDocument = priorAuthoredDocument
              throw error
            }))
        if(!defer)laneState.synchronizedInteractionDocument=laneState.interactionDocument
        acknowledgedSource = canAcknowledge
        if (defer) laneState.deferredInteractionDocument = laneState.interactionDocument
        // Kernel-tiled frames consume the same damage: full repaint, bounded
        // world rects, or no paint change.
        paintDamage = {full:damage.full,translationOnly:damage.translationOnly,bounds:damage.bounds??undefined,rects:damage.rects,reason:damage.reason}
        // Reuse the certified footprints only for the exact inverse move.
        if (inverseTileHistory && !damage.full && damage.translationOnly) paintDamage.nativeDisplay = inverseTileHistory.damage
        if (channel === 'interaction' && retainInteraction && interactionSelection?.length === 1) {
          const id = interactionSelection[0]
          rotatingPreview = rotatesTextPreview(actualBefore?.nodes[id], laneState.synchronizedInteractionDocument?.nodes[id])
        }
        if(channel==='canvas'){
          // Only narrow text damage when the kernel proved both ink footprints.
          const edited = Object.values(patch.nodes)
          offAxisTextEdit = edited.some(isOffAxisText)
          filteredEdit = edited.some(node => node?.effects.some(fx => fx.visible))
          if (import.meta.env.VITE_DESIGN_CANONICAL_OPTICAL_DAMAGE !== '0' &&
            renderOptions.rasterProfile === 'analytic' && !damage.full && (damage.rects?.length ?? 0) > 2 && edited.length === 1 &&
            edited[0] && !edited[0].children.length && edited[0].effects.every(effect => !effect.visible) &&
            (edited[0].kind === 'text' && !!damage.analyticDisplayDamage ||
              edited[0].kind === 'vector' && (damage.translationOnly === true ||
                coldStartProgramsEnabled() && Array.isArray(damage.analyticDisplayDamage?.repairBlockers))))
            canonicalOpticalDamage = true
          const offset=actualBefore&&laneState.interactionDocument&&pageTranslationCommit(actualBefore,laneState.interactionDocument,renderOptions.pageId,patch,paintDamage)
          // Display reuse requires synchronized pixels and the native pose proof.
          // An affine edit also needs both expanded stroke outlines.
          const synchronizedPixels=!wasDeferred&&!!actualBefore&&actualBefore===priorAuthoredDocument
          const nativeDamage = damage.analyticDisplayDamage
          if (canonicalOpticalDamage && requestAnalyticDamage && synchronizedPixels &&
              Array.isArray(nativeDamage?.direct) && Array.isArray(nativeDamage.reads)) {
            paintDamage.nativeDisplay = analyticDisplayDamage(nativeDamage.direct, nativeDamage.reads, renderOptions.view)
            const scoped = paintDamage.nativeDisplay
            canonicalTileRepair = undefined
            if (import.meta.env.VITE_DESIGN_CANONICAL_TILE_SCISSOR !== '0' && scoped && disjointNativeRepair(scoped, nativeDamage.repairBlockers)) {
              const damage = coldStartProgramsEnabled() ? strokeDisplayDamage(scoped, nativeDamage.strokeParts) : scoped
              paintDamage.nativeDisplay = damage
              canonicalTileRepair = { before:priorPixelOwner, after:kernel.contentIdentity, pageId:renderOptions.pageId, node:edited[0]!.id, damage }
            }
            if (damage.translationOnly && import.meta.env.VITE_DESIGN_CANONICAL_TILE_HISTORY !== '0' && canonicalTileRepair &&
                actualBefore && tileOwner?.documentId === actualBefore.id &&
                Number.isSafeInteger(tileOwner.sessionEpoch) && gpu?.driver.restoreExactRasterOwner) {
              const prior = canonicalTileHistory
              if (!prior || prior.driver !== gpu.driver || prior.epoch !== tileOwner.sessionEpoch ||
                  prior.document.id !== actualBefore.id || prior.pageId !== renderOptions.pageId) {
                canonicalTileHistory = { document:actualBefore,owner:priorPixelOwner,
                  after:canonicalTileRepair.after,damage:canonicalTileRepair.damage,driver:gpu.driver,
                  epoch:tileOwner.sessionEpoch,pageId:renderOptions.pageId,localFonts:laneState.loadedLocalFonts }
              }
            }
          }
          if (synchronizedPixels && !damage.full) {
            priorRepairOwner = priorPixelOwner
            gpu?.driver.forwardPaintDamage?.(priorPixelOwner, kernel.contentIdentity, paintDamage)
          }
          // Keep just the bounded native proof across a final no-op sync.
          // Defer the page and sibling walk until the exact release request.
          if (import.meta.env.VITE_DESIGN_RIGID_SIBLING_SELECTION === '1') {
            rigidViewportDamage = undefined
            if (synchronizedPixels && requestAnalyticDamage && !damage.full && damage.translationOnly === true &&
                edited.length > 16 && edited.length <= 128 && damage.rects && damage.rects.length > 32 &&
                damage.rects.length <= 256 && !Object.keys(patch.fields).length) {
              const previous: Record<string, { transform: Matrix }> = Object.create(null)
              for (const id of Object.keys(patch.nodes)) {
                const transform = actualBefore.nodes[id]?.transform
                if (transform) previous[id] = { transform }
              }
              if (Object.keys(previous).length === edited.length)
                rigidViewportDamage = { before: priorPixelOwner, owner: kernel.contentIdentity,
                  pageId: renderOptions.pageId, damage: paintDamage, previous }
            }
          }
          bitmapViewportCommit = synchronizedPixels && !!laneState.interactionDocument &&
            renderOptions.rasterProfile === 'analytic' &&
            isBitmapTranslationPatch(actualBefore, laneState.interactionDocument, patch)
          if (bitmapViewportCommit && !damage.full) {
            const session = poseSession
            if (session?.native && session.canvasOwner === priorPixelOwner && session.scene.interactionSelection?.length === 1 &&
                Object.hasOwn(patch.nodes, session.scene.interactionSelection[0])) session.canvasOwner = kernel.contentIdentity
          }
          if (synchronizedPixels && !damage.full && laneState.interactionDocument &&
              isProgressiveBlurEditPatch(actualBefore, laneState.interactionDocument, patch)) {
            priorRepairOwner = priorPixelOwner
            progressiveBlurCommit = true
            if (damage.reason === 'sketch-backdrop-ramp' && import.meta.env.VITE_DESIGN_PROGRESSIVE_REPAIR_REUSE !== '0')
              progressiveRepairNode = Object.keys(patch.nodes)[0]
          }
          const savedRepair = progressiveRepairBasis
          // The native material admission has preserved layout, support and
          // resource identity. Change the selected ramp's anchors in the
          // prepared packet and bind it to the newly acknowledged pixel owner.
          if (savedRepair && savedRepair.owner === priorPixelOwner && savedRepair.node === progressiveRepairNode &&
              actualBefore && laneState.interactionDocument && savedRepair.driver === gpu?.driver) {
            const id = savedRepair.node, compiled = savedRepair.scene.nodes[id]
            const before = actualBefore.nodes[id]?.effects[0], after = laneState.interactionDocument.nodes[id]?.effects[0]
            const effect = compiled?.effects[0]
            if (before?.gradientBlur && after?.gradientBlur && effect?.gradientBlur && compiled.effects.length === 1 &&
                before.id === effect.id && equalValue(before.gradientBlur, effect.gradientBlur)) {
              const scene = {...savedRepair.scene, nodes: {...savedRepair.scene.nodes,
                [id]: {...compiled, effects: [{...effect, gradientBlur: after.gradientBlur}]} }}
              const owner = kernel.contentIdentity
              bindContentOwner(scene, owner, savedRepair.contract)
              progressiveRepairBasis = {...savedRepair, owner, scene}
            } else progressiveRepairBasis = undefined
          } else progressiveRepairBasis = undefined
          const session = poseSession, ids = session?.scene.interactionSelection
          const boundedPosePatch = import.meta.env.VITE_DESIGN_ANALYTIC_POSE_DEMAND !== '0' && session?.boundedLeaf &&
            !session.affine && ids?.length === 1 && Object.keys(patch.nodes).length === 1 &&
            Object.hasOwn(patch.nodes, ids[0]) && damage.translationOnly === true
          if (synchronizedPixels && !damage.full && laneState.interactionDocument &&
              (boundedPosePatch || isInnerShadowPosePatch(actualBefore,laneState.interactionDocument,patch))) {
            // This accepted one-layer transform (including Undo) advances the
            // same native pose lease. A reload or a different layer breaks it.
            if (session?.native && session.canvasOwner === priorPixelOwner && ids?.length === 1 &&
                Object.hasOwn(patch.nodes, ids[0])) session.canvasOwner = kernel.contentIdentity
          }
          if(synchronizedPixels&&priorPixelOwner&&offset)translatedPageCommit={sourceOwner:priorPixelOwner,targetOwner:kernel.contentIdentity,offset}
          if(terminalDiagnostics.detail)terminalDiagnostics.record('cache',{requestId:request.id,pageCommitStage:1,
            pageCommitChecks:Number(synchronizedPixels)|Number(damage.translationOnly===true)<<1|Number(!!actualBefore)<<2|
              Number(!!laneState.interactionDocument)<<3|Number(!!priorPixelOwner)<<4|Number(!!offset)<<5|Number(canAcknowledge)<<6})
        }
        // Report paint damage before any tile of this request so the surface
        // can evict stale residents before replacements arrive.
        self.postMessage({
          id: request.id,
          channel: request.channel,
          damage: paintDamage,
        })
        tileCache.revoke(entry => paintDamageIntersects(paintDamage!,entry.worldBounds))
        // Default font/runtime bytes are fixed for this worker's lifetime.
        // Any embedded-font update conservatively changes the resource envelope.
        if (Object.hasOwn(patch.fields || {}, 'fonts')) {
          laneState.resourceGeneration++
          invalidateOwnerTileCache()
        }
        laneState.loadedDocument = ''
        laneState.loadedRevision = request.documentRevision
        laneState.compiledScene = undefined
        bitmapCommitInstalled = !!prepared
        loadStage(4, patchAt)
      }
      if (request.documentRevision !== laneState.loadedRevision) throw new Error('渲染文档版本未同步')
      const synchronizedReceipt = acknowledgedSource && !laneState.deferredInteractionDocument ? kernel.preparationStateReceipt : undefined
      if (synchronizedReceipt && laneState.synchronizedInteractionDocument)
        synchronizedAuthored.set(channel, { document: laneState.synchronizedInteractionDocument, receipt: synchronizedReceipt })
      if (request.document !== undefined || request.documentPatch !== undefined || request.deriveFrom !== undefined || request.sourceSnapshot!==undefined) {
        const receipt = channel === 'canvas' && acknowledgedSource && !laneState.deferredInteractionDocument &&
          await kernel.supportsDocumentDerivation() ? kernel.preparationStateReceipt : undefined
        self.postMessage({ id: request.id, documentSynchronized: true, stateReceipt: receipt ?? null })
      }
      // Apply the versioned document envelope even when its pixels were
      // superseded; the following request may legitimately patch this revision.
      // Camera-only cancellation must still apply the ordered document above,
      // but need not initialize GPU pipelines or hydrate a stale raster batch.
      // Page coverage is useful across cameras and keeps its explicit exemption.
      if ((livePreview || tileViewport) && !previewCurrent()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
      if (laneState.deferredInteractionDocument && translated?.options !== options && laneState.compiledScene?.options !== options) await synchronizeDeferred()
      const hydrateImages = sceneImageHydration(kernel, () => !(livePreview || tileViewport) || previewCurrent())
      const settingsJson = kernel.color_settings()
      const color: ColorSettings | undefined = JSON.parse(settingsJson) || undefined
      if (tileOwner !== undefined && (!tileOwner || typeof tileOwner !== 'object' ||
          tileOwner.documentId !== laneState.loadedDocumentId || !Number.isSafeInteger(tileOwner.sessionEpoch) ||
          tileOwner.sessionEpoch < 0)) throw new Error('Invalid tile session owner')
      // Explicit UI session ownership is required for cross-revision reuse.
      const tileOwnerKey = tileOwner === undefined ? ['revision', laneState.loadedRevision] :
        ['session', tileOwner.documentId, tileOwner.sessionEpoch]
      if (channel === 'canvas' && canonicalTileHistory &&
          (canonicalTileHistory.document.id !== laneState.loadedDocumentId ||
            tileOwner && (canonicalTileHistory.epoch !== tileOwner.sessionEpoch ||
              canonicalTileHistory.pageId !== renderOptions.pageId))) canonicalTileHistory = undefined
      const loadMs = performance.now() - start
      const wantsReference = import.meta.env.DEV && request.referenceGpu === true
      const wantsBatch = !(import.meta.env.DEV && request.debug?.disableSolidBatch)
      const cacheScene = !(import.meta.env.DEV && request.debug?.disableSceneCache)
      if (cacheScene && translated?.options === options)
        laneState.compiledScene = { revision: laneState.loadedRevision, options, scene: translated.scene }
      if (
        settingsJson !== colorKey ||
        preference !== backend ||
        wantsReference !== referenceGpu ||
        wantsBatch !== solidBatchGpu
      ) {
        noteRetiredDevice(gpu)
        invalidateTileCache()
        gpu?.dispose()
        gpu = undefined
        unavailable.clear()
        colorKey = settingsJson
        preference = backend
        referenceGpu = wantsReference
        solidBatchGpu = wantsBatch
        tiledPreviewMode = false
      }
      if (gpu?.driver.lost) {
        const observation = beginDeviceRecovery(gpu.driver, 4, diagnosticRequestId)
        previousDeviceDiagnostic = { devicePreviousIncarnation: deviceDiagnosticFields(gpu.driver).deviceIncarnation || 0 }
        navigationJournal.stop(5)
        noteRetiredDevice(gpu)
        invalidateTileCache()
        gpu.dispose(); gpu = undefined; unavailable.clear()
        observation.end(deviceLifecyclePhase.recoveryRetired)
      }
      if (synchronizeCanvasOnly === true) {
        const history = canonicalTileHistory
        canonicalTileHistory = undefined
        if (history && history.driver === gpu?.driver && tileOwner?.documentId === history.document.id &&
            tileOwner.sessionEpoch === history.epoch && renderOptions.pageId === history.pageId &&
            laneState.loadedLocalFonts === history.localFonts && !laneState.deferredInteractionDocument &&
            (inverseTileHistory === history || equalValue(history.document,laneState.synchronizedInteractionDocument))) {
          const restored = history.driver.restoreExactRasterOwner?.(history.owner,kernel.contentIdentity)
          if (restored) terminalDiagnostics.record('cache',{requestId:request.id,reasonCode:978,restored})
        }
        self.postMessage({ id: request.id, backend, milliseconds: performance.now() - start, loadMs })
        return
      }
      const candidates = rasterCandidates(executionPolicy, preference, request.png)
      let scene: GpuScene | undefined
      let compileMs = 0
      let compileCacheHit = false
      const failures = new Map(unavailable)
      for (const backend of candidates) {
        rendererCode = backend === 'webgpu' ? 2 : backend === 'webgl2' ? 3 : 0
        try {
          if (tileViewport) {
            const sourceBand=channel==='canvas'&&!!request.sourceSnapshot&&!!tileOwner&&renderOptions.view.zoom>=8&&renderIntent==='preview'&&renderOptions.rasterProfile==='figmaSubpixel'&&backend==='webgpu'&&!executionPolicy.hdrCompositing&&!request.referenceGpu&&!renderOptions.exportRegion&&!renderOptions.pixelPreview&&!renderOptions.animation&&!request.png&&!request.readback&&!exportFormat
            const commitBand = clippedCommitDisplay && backend === 'webgpu'
            const tileSide = (sourceBand || commitBand ? MATERIAL_BAND : TILE_SIDE) + 2
            if (
              !Array.isArray(tileViewport) ||
              tileViewport.length > 256 ||
              tileViewport.some(
                (t) =>
                  ![t.x, t.y, t.width, t.height].every(Number.isSafeInteger) ||
                  t.width < 1 ||
                  t.height < 1 ||
                  t.width > tileSide ||
                  t.height > tileSide ||
                  (commitBand && t.gutter !== 1) ||
                  !Number.isFinite(t.zoom) ||
                  t.zoom < 0.001 ||
                  t.zoom > MAX_CANVAS_RASTER_SCALE ||
                  ![t.phaseX ?? 0, t.phaseY ?? 0].every((p) => Number.isFinite(p) && p >= 0 && p < 1) ||
                  typeof t.key !== 'string' ||
                  t.key.length > 256,
              )
            )
              throw new Error('Invalid tile request')
            if (tileFillPriorities !== undefined && !validTileFillPriorities(tileFillPriorities, tileViewport.length))
              throw new Error('Invalid tile priority hints')
            if(channel==='canvas'&&translatedPageCommit&&!tileViewport.length&&renderIntent==='canvas'&&
              !request.readback&&!request.png&&!exportFormat&&!renderOptions.exportRegion&&
              !renderOptions.grid&&!renderOptions.checkerboard&&!renderOptions.pixelPreview&&allowsResidentSdr(executionPolicy)&&
              executionPolicy.desktopFullMath&&!canvasDisplayFilters&&!previewDisplayFilters&&!canvasMath&&!canvasTentRadius&&
              !canvasImageSource&&!canvasMaterialSource&&gpu?.driver.snapshotPageTranslation){
              // Give the already queued final display command its ordinary
              // task boundary. Only the presenter's actual accepted backing,
              // never that requested frame, may certify the following copy.
              await yieldPreviewTask()
              if (admitAction(liveChoice(false)) === 'cancel') throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
              let snapshot:ReturnType<NonNullable<typeof gpu.driver.snapshotPageTranslation>>
              try{snapshot=gpu.driver.snapshotPageTranslation(translatedPageCommit.sourceOwner,translatedPageCommit.targetOwner,
                translatedPageCommit.offset,renderOptions.width,renderOptions.height,renderOptions.view.zoom,pixelContract)}
              catch(error){if(!isDisplayBudgetError(error))throw error}
              if(snapshot){
                const {view,dpr,width,height}=snapshot.frame
                self.postMessage({id:request.id,tile:{key:`commit:${laneState.loadedRevision}:${snapshot.gpuTile}`,
                  x:-view.x*dpr,y:-view.y*dpr,width:Math.ceil(width*dpr),height:Math.ceil(height*dpr),zoom:view.zoom*dpr,
                  gutter:0,committedViewport:true,viewportPreview:true,gpuTile:snapshot.gpuTile,backend,description:'retained native page translation',cached:false}})
                self.postMessage({id:request.id,backend,milliseconds:performance.now()-start,compileMs:0,loadMs,retainedCommit:true})
                return
              }
            }
            if (channel === 'canvas' && request.documentPatch && !tileViewport.length && poseQueued) {
              // The final pointer pose may arrive while the CPU worker applies
              // this patch. Complete that higher-priority GPU job before proving
              // whether the already-rendered native frame can be committed.
              // Otherwise a harmless scheduling race triggers a full tile refill.
              await queue.yieldToHigherPriority(0)
              selectLane('canvas')
              if (admitAction(liveChoice(false)) === 'cancel') throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
            }
            const settledPose = poseSession
const overviewBitmapCommit = bitmapViewportCommit && !!displayFrame && allowsReducedSampling(displayFrame.view.zoom)
            // For clipped bitmap translation, repair on the existing canvas
            // lattice. The native pose can supply the changed texels directly;
            // avoid making the composited preview the backing for the viewport.
            const clippedBitmapRepair = overviewBitmapCommit && settledPose?.fixedWindow && !settledPose.affine &&
              !!priorRepairOwner && !!gpu?.driver.beginViewportRepair && paintDamage &&
              viewportDamage(paintDamage,renderOptions.view,renderOptions.width,renderOptions.height)
            const release=settledPose?.capturedRelease
            if (release && settledPose && channel==='canvas' && request.documentPatch && !tileViewport.length &&
                renderIntent==='canvas' && backend==='webgpu' && executionPolicy.desktopFullMath &&
                !request.readback && !request.png && !exportFormat && !renderOptions.exportRegion && !renderOptions.animation &&
                !renderOptions.grid && !renderOptions.checkerboard && !renderOptions.pixelPreview &&
                !canvasDisplayFilters && !canvasMath && !canvasTentRadius && !canvasImageSource && !canvasMaterialSource &&
                laneState.interactionDocument && displayFrame && sameBoardViewport(release.frame,displayFrame) &&
                renderOptions.view.zoom===release.frame.view.zoom*release.frame.dpr &&
                Number.isSafeInteger(renderOptions.view.x-release.frame.view.x*release.frame.dpr) &&
                Number.isSafeInteger(renderOptions.view.y-release.frame.view.y*release.frame.dpr) &&
                renderOptions.width===release.frame.width*release.frame.dpr && renderOptions.height===release.frame.height*release.frame.dpr &&
                release.contract===clippedReleaseContract(renderOptions) &&
                gpu?.driver===release.driver && !release.driver.lost &&
                release.texture===release.driver.presentedContentToken?.(release.slot) &&
                equalValue(laneState.interactionDocument,release.document)) {
              settledPose.capturedRelease=undefined
              retainClippedPhases(settledPose, release)
              const {view,dpr}=release.frame
              self.postMessage({id:request.id,tile:{key:`clipped-release:${laneState.loadedRevision}:${release.slot}`,
                x:-view.x*dpr,y:-view.y*dpr,width:renderOptions.width,height:renderOptions.height,zoom:view.zoom*dpr,
                gutter:0,committedViewport:true,viewportPreview:true,gpuTile:release.slot,backend,
                description:'native clipped release viewport',cached:false}})
              terminalDiagnostics.record('cache',{pageCommitStage:3,pageCommitReason:10,requestId:request.id})
              self.postMessage({id:request.id,backend,milliseconds:performance.now()-start,compileMs:0,loadMs,retainedCommit:true})
              return
            }
            const exactPhaseCommit = settledPose?.phaseCommit &&
              settledPose.phaseCommit.texture === gpu?.driver.presentedContentToken?.(settledPose.slot) &&
              settledPose.phasePixels?.sameViewport(displayFrame) ? settledPose.phaseCommit : undefined
            const priorDisplayedPose = (pose: PoseSession) => {
              const id = exactPhaseCommit && pose.phasePixels?.id
              if (!id) return pose.patch?.snapshot() ?? pose.document
              const root = pose.baseDocument.nodes[id]
              return applyDocumentPatch(pose.baseDocument, { fields: {}, nodes: { [id]: { ...root, transform: exactPhaseCommit!.transform } } })
            }
            const settledPoseOptions = settledPose ? JSON.parse(settledPose.options) : undefined
            if (channel === 'canvas' && request.documentPatch && !tileViewport.length && !canonicalOpticalDamage &&
                !clippedBitmapRepair && !offAxisTextEdit &&
                renderIntent === 'canvas' && !request.readback && !renderOptions.grid && !renderOptions.checkerboard &&
                !renderOptions.pixelPreview && allowsResidentSdr(executionPolicy) &&
                laneState.interactionDocument && settledPose?.input && !settledPose.bitmapPreviewOnly && displayFrame && gpu?.driver.snapshotPresented &&
                renderOptions.view.zoom === settledPose.scene.view.zoom &&
                renderOptions.width === Math.ceil(displayFrame.width * displayFrame.dpr) &&
                renderOptions.height === Math.ceil(displayFrame.height * displayFrame.dpr) &&
                settledPoseOptions?.pageId === renderOptions.pageId &&
                settledPoseOptions?.rasterProfile === renderOptions.rasterProfile &&
                (!settledPose.renderedRoot || exactPhaseCommit) &&
                canCommitResidentFrame(settledPose.scene, () => priorDisplayedPose(settledPose),
                  laneState.interactionDocument, displayFrame, settledPose.input)) {
              const driver = gpu.driver
              const frame = displayFrame, input = settledPose.input
              let snapshot: ReturnType<NonNullable<Driver['snapshotPresented']>>
              const held = heldBitmapViewport
              if (held && held.commit.id === request.id && held.session === settledPose &&
                  held.frame === frame && held.driver === driver) {
                try { snapshot = driver.captureInteractionViewport?.(frame) }
                catch (error) { if (!isDisplayBudgetError(error)) throw error }
                if (!snapshot) {
                  heldBitmapViewport = undefined
                  if (held.sample) reportDisplay(held.sample)
                  driver.presentFrame?.(frame)
                }
              } else if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
                  settledPose.native && atomicDisplay && driver.captureInteractionViewport) {
                try { snapshot = driver.captureInteractionViewport(frame) }
                catch (error) { if (!isDisplayBudgetError(error)) throw error }
                if (snapshot && heldCanvasViewport && heldCanvasViewport.commitId === request.id) heldCanvasViewport.published = true
              }
              const composed = !!snapshot
              if (!snapshot) {
                // The terminal pose can be queued behind the previous atomic
                // bitmap. Wait for its draw before validating the snapshot.
                const waiting = settledPose.native &&
                  driver.waitForQueuedFrame?.(frame, packetWait?.controller.signal ?? settledPose.controller.signal)
                if (waiting) {
                  await waiting
                  if (admitAction(liveChoice(false)) === 'cancel') throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                }
                if (gpu?.driver === driver && poseSession === settledPose && !settledPose.stopped && settledPose.input === input) {
                  try { snapshot = driver.snapshotPresented?.() }
                  catch (error) { if (!isDisplayBudgetError(error)) throw error }
                }
              }
              if (snapshot && equalValue(snapshot.frame.view, frame.view) && snapshot.frame.width === frame.width &&
                  snapshot.frame.height === frame.height && snapshot.frame.dpr === frame.dpr &&
                  matchesResidentFrame(settledPose.scene, snapshot.frame, input)) {
                const { view, dpr, width, height } = snapshot.frame
                self.postMessage({ id: request.id, tile: { key: `commit:${laneState.loadedRevision}:${snapshot.gpuTile}`,
                  x: -view.x * dpr, y: -view.y * dpr, width: Math.ceil(width * dpr), height: Math.ceil(height * dpr),
                  zoom: view.zoom * dpr, gutter: 0, committedViewport: true, viewportPreview: true,
                  gpuTile: snapshot.gpuTile, backend, description: composed ? 'retained native viewport composed at commit' : 'retained native viewport', cached: false } })
                self.postMessage({ id: request.id, backend, milliseconds: performance.now() - start,
                  compileMs: 0, loadMs, retainedCommit: true })
                // The window can reflect one more gesture submission as the
                // tile arrives. Wait for its settled frame or a changed owner.
                if (composed && held && heldBitmapViewport === held) held.published = true
                return
              }
              if (snapshot) driver.releasePresented?.([snapshot.gpuTile])
            }
            if (progressiveBlurWarm && channel === 'canvas' && !paintDamage && !tileViewport.length && displayFrame &&
                renderIntent === 'canvas' && backend === 'webgpu' && gpu?.driver.beginViewportRepair && allowsResidentSdr(executionPolicy) &&
                !request.readback && !request.png && !request.sourceSnapshot && !wantsReference && !exportFormat && !renderOptions.animation &&
                !renderOptions.pixelPreview && !renderOptions.exportRegion && !renderOptions.grid && !renderOptions.checkerboard &&
                !canvasDisplayFilters && !previewDisplayFilters && !canvasMath && !canvasTentRadius && !canvasImageSource &&
                !canvasMaterialSource && import.meta.env.VITE_DESIGN_PROGRESSIVE_REPAIR_REUSE !== '0') {
              const {node,bounds}=progressiveBlurWarm, frame=displayFrame, driver=gpu.driver, owner=kernel.contentIdentity
              const {width,height,view}=renderOptions
              const origin={x:view.x-frame.view.x*frame.dpr,y:view.y-frame.view.y*frame.dpr}
              const windowCamera={...view,x:view.x-origin.x,y:view.y-origin.y}
              if (typeof node === 'string' && Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isFinite) &&
                  bounds[2]>0 && bounds[3]>0 && [origin.x,origin.y].every(Number.isSafeInteger) &&
                  view.zoom===frame.view.zoom*frame.dpr && width===frame.width*frame.dpr && height===frame.height*frame.dpr) {
                const [x,y,w,h]=bounds
                // This is an idle prediction from the selection's geometry.
                // A real repair still has to match its native damage and crop.
                const predicted=viewportDamage({full:false,bounds:[x-2,y-2,w+4,h+4]},windowCamera,width,height)
                if (predicted && predicted.w*predicted.h<=262144) {
                  const captureViewport={...predicted,x:predicted.x+origin.x,y:predicted.y+origin.y}
                  const options=JSON.stringify({...renderOptions,captureViewport}),contract=pixelContract
                  const currentWarm=()=>previewCurrent() && owner===kernel.contentIdentity && gpu?.driver===driver &&
                    !!displayFrame && sameDisplayViewport(frame,displayFrame)
                  let captured:TileRender|undefined
                  try {
                    const packet=await compilePacket(kernel,options,packetWait?.controller.signal)
                    const basis=progressiveBasis(kernel,packet,driver,owner,options,contract,node)
                    if (basis && currentWarm()) {
                      captured=await renderTiledPreview(kernel,renderOptions,backend,color,settingsJson,Math.max(predicted.w,predicted.h),
                        {x:captureViewport.x,y:captureViewport.y,width:predicted.w,height:predicted.h},
                        {...basis.scene,repairOutput:true,progressiveBlurRepair:{node,lease:basis.lease,prepared:false}},false,undefined,true,
                        false,false,undefined,currentWarm,hydrateImages,undefined,false,undefined,false,false,undefined,displayBackpressure)
                      if (captured.gpuTile && currentWarm()) {
                        discardUnusedCanvasPacket()
                        progressiveRepairBasis=basis
                      }
                    }
                  } catch(error) {
                    if (!isDisplayBudgetError(error) && !isCompilerSpatialBudget(error) && !isSamplingFieldBudget(error) &&
                        !/GPU surface budget exceeded|GPU.*预算超限/.test(String(error))) throw error
                  } finally {
                    if (captured?.gpuTile) driver.releasePresented?.([captured.gpuTile])
                    captured?.bitmap?.close()
                  }
                }
              }
            }
            const rigidRepair = import.meta.env.VITE_DESIGN_RIGID_SIBLING_SELECTION === '1' &&
              import.meta.env.VITE_DESIGN_WHOLE_VIEWPORT_REFINE !== '0' &&
              (wholeViewportCommit === true || selectionViewportCommit === true) &&
              rigidViewportDamage?.owner === kernel.contentIdentity && rigidViewportDamage.pageId === renderOptions.pageId &&
              !request.referenceGpu && !request.debug && zoomFocusCapture === undefined &&
              renderOptions.rasterProfile === 'analytic' && !color && displayFrame &&
              (wholeViewportOrigin?.x ?? renderOptions.view.x) === displayFrame.view.x * displayFrame.dpr &&
              (wholeViewportOrigin?.y ?? renderOptions.view.y) === displayFrame.view.y * displayFrame.dpr &&
              laneState.synchronizedInteractionDocument &&
              rigidSiblingRepair(laneState.synchronizedInteractionDocument, renderOptions.pageId, rigidViewportDamage.previous) &&
              !pageHasFilteredContent(laneState.synchronizedInteractionDocument, renderOptions.pageId)
              ? rigidViewportDamage : undefined
            const repairOwner = rigidRepair?.before ?? priorRepairOwner
            const repairDamage = rigidRepair?.damage ?? paintDamage
            if (repairOwner && repairDamage && !tileViewport.length && !canonicalOpticalDamage &&
                displayFrame && renderIntent==='canvas' &&
                (renderOptions.rasterProfile==='figmaSubpixel' || renderOptions.rasterProfile==='analytic' || overviewBitmapCommit || progressiveBlurCommit) &&
                backend==='webgpu' && allowsResidentSdr(executionPolicy) &&
                !request.png && !request.readback && !exportFormat && !request.sourceSnapshot && !renderOptions.animation &&
                !renderOptions.grid && !renderOptions.checkerboard && !renderOptions.exportRegion && !renderOptions.pixelPreview &&
                !canvasDisplayFilters && !previewDisplayFilters && !canvasMath && !canvasTentRadius &&
                !canvasImageSource && !canvasMaterialSource && gpu?.driver.beginViewportRepair &&
                !(filteredEdit && renderOptions.rasterProfile === 'analytic' && laneState.synchronizedInteractionDocument && pageHasSketchBackdrop(laneState.synchronizedInteractionDocument, renderOptions.pageId))) {
              const {width,height,view}=renderOptions, frame=displayFrame, driver=gpu.driver
              const contract=pixelContract, owner=kernel.contentIdentity
              const sameView=()=>displayFrame?.view.x===frame.view.x && displayFrame?.view.y===frame.view.y &&
                displayFrame?.view.zoom===frame.view.zoom && displayFrame?.width===frame.width &&
                displayFrame?.height===frame.height && displayFrame?.dpr===frame.dpr
              const origin = { x: view.x - frame.view.x * frame.dpr, y: view.y - frame.view.y * frame.dpr }
              const windowCamera = { ...view, x: view.x - origin.x, y: view.y - origin.y }
              // Preserve the initial sampling domain without expanding ordinary text repairs.
              const damageRegion = effectRepairBounds(viewportDamage(repairDamage, windowCamera, width, height, rigidRepair ? 256 : undefined),
                width, height, !!wholeViewportCommit && !rigidRepair && sourceFilterFields)
              const aligned = Number.isSafeInteger(origin.x) && Number.isSafeInteger(origin.y)
              if (damageRegion && view.zoom===frame.view.zoom*frame.dpr && aligned &&
                  width===Math.ceil(frame.width*frame.dpr) && height===Math.ceil(frame.height*frame.dpr)) {
                let repair:ReturnType<NonNullable<Driver['beginViewportRepair']>>, captured:TileRender|undefined, output:number|undefined
                let compileMs=0
                const repairWait = packetWait ?? { requestId: request.id, channel, tiled: true, controller: new AbortController() }
                if (repairWait !== packetWait) packetWaits.add(repairWait)
                try {
                  repair=driver.beginViewportRepair!(repairOwner,owner,contract,view,width,height,
                    damageRegion,origin,undefined,false,!!rigidRepair)
                  const region = repair?.region ?? damageRegion
                  if(repair){
                    const captureViewport = { ...region, x: region.x + origin.x, y: region.y + origin.y }
                    const rejected = terminalDiagnostics.detail ? (pageCommitReason:number) =>
                      terminalDiagnostics.record('cache',{reasonCode:976,pageCommitStage:2,pageCommitReason,requestId:request.id}) : undefined
                    const pose=localRepairSource(settledPose,laneState.interactionDocument,driver,view,contract,captureViewport,owner,overviewBitmapCommit,rejected)
                    if (pose) output=repair.finish(pose.id,pose)
                    if (!output) {
                      const at=performance.now()
                      // The compiler verifies the Gaussian halo for translated damage.
                      const cullEmptyGaussian = import.meta.env.VITE_DESIGN_CULL_RELEASE_GAUSSIAN !== '0' &&
                        repairDamage.translationOnly === true && renderOptions.rasterProfile === 'analytic' &&
                        renderOptions.gpuAnalyticRegions && executionPolicy.desktopFullMath &&
                        view.zoom >= 2 && region.w*region.h <= 262144
                      const options = JSON.stringify({...renderOptions,captureViewport,
                        ...(cullEmptyGaussian ? { gpuCullEmptyGaussian:true } : {})})
                      let basis = progressiveRepairBasis
                      if (!progressiveRepairNode || basis?.owner !== owner || basis.options !== options || basis.driver !== driver)
                        basis = undefined
                      const prepared = !!basis
                      let scene: GpuScene
                      if (basis) scene = basis.scene
                      else {
                        const reuse = kernel.canPrepareConcurrently && !request.referenceGpu && !request.debug && !progressiveBlurCommit
                        const packet = await compilePacket(kernel,options,repairWait.controller.signal, reuse && repairDamage.translationOnly && region.w * region.h >= 262144 ? 'confirmed-curves' : 'exact')
                        scene = decodeScenePacket(packet)
                        if (progressiveRepairNode) basis=progressiveBasis(kernel,packet,driver,owner,options,contract,progressiveRepairNode)
                        if (basis) {
                          discardUnusedCanvasPacket()
                          progressiveRepairBasis = basis
                        }
                      }
                      compileMs=performance.now()-at
                      if(!previewCurrent())throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                      captured=await renderTiledPreview(kernel,renderOptions,backend,color,settingsJson,Math.max(region.w,region.h),
                        {x:captureViewport.x,y:captureViewport.y,width:region.w,height:region.h},
                        {...scene, repairOutput:true, ...(basis && {progressiveBlurRepair:{node:basis.node,lease:basis.lease,prepared}})},false,undefined,true,
                        false,false,reportRasterProgress,previewCurrent,hydrateImages,undefined,false,undefined,false,false,undefined,displayBackpressure,
                        false, false, rigidRepair ? repairWait.controller.signal : undefined, { singlePassResidentOnly: !!rigidRepair })
                      if(!previewCurrent())throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                      if(captured.gpuTile && gpu?.driver===driver && owner===kernel.contentIdentity && sameView()){
                        driver.tagExactTile?.(captured.gpuTile,owner,contract,0)
                        output=repair.finish(captured.gpuTile)
                      }
                    }
                    if(output){
                      self.postMessage({id:request.id,tile:{key:`repair:${laneState.loadedRevision}:${output}`,x:-frame.view.x*frame.dpr,y:-frame.view.y*frame.dpr,width,height,
                        zoom:view.zoom,gutter:0,committedViewport:true,viewportPreview:true,gpuTile:output,backend,
                        variableFilterPasses:captured?.variableFilterPasses,description:rigidRepair ? 'exact rigid selection repair' : 'exact local repair',cached:false}})
                      output=undefined // ownership transferred to the surface
                      self.postMessage({id:request.id,backend,milliseconds:performance.now()-start,compileMs:compileMs+(captured?.compileMs??0),
                        graphMs:captured?.graphMs??0,finishMs:captured?.finishMs??0,drawCalls:captured?.drawCalls??0,
                        retainedPrefixHits:captured?.retainedPrefixHits??0,retainedCommit:true})
                      return
                    }
                  }
                } catch(error) {
                  if(!isDisplayBudgetError(error)&&!isCompilerSpatialBudget(error)&&!isSamplingFieldBudget(error)&&
                    !/GPU surface budget exceeded|GPU.*预算超限/.test(String(error)))throw error
                } finally {
                  if (repairWait !== packetWait) packetWaits.delete(repairWait)
                  repair?.cancel()
                  if(output)driver.releasePresented?.([output])
                  if(captured?.gpuTile)driver.releasePresented?.([captured.gpuTile])
                  captured?.bitmap?.close()
                }
              }
            }
            // A focus edit can repaint the viewport with a few larger
            // native-density captures. Publish the group only when every
            // region belongs to the same current revision and device.
            const target = typeof zoomFocusCapture === 'string' && laneState.synchronizedInteractionDocument?.nodes[zoomFocusCapture]
            const focusCapture = renderOptions.gpuAnalyticRegions === true && !request.sourceSnapshot &&
              !!target && target.effects.some(effect => effect.visible && effect.zoomBlur && effect.zoomBlur.amount > 0) &&
              Math.max(renderOptions.width, renderOptions.height) <= 2048
            const wholeViewportBudgetKey = wholeViewportCommit === true
              ? JSON.stringify([laneState.documentGeneration, laneState.resourceGeneration, renderOptions.pageId,
                  renderOptions.view.zoom, renderOptions.width, renderOptions.height, renderOptions.rasterProfile])
              : ''
            const wholeViewportOriginValid = wholeViewportOrigin === undefined ||
              (Number.isFinite(wholeViewportOrigin.x) && Number.isFinite(wholeViewportOrigin.y))
            const wholeViewportCapture = import.meta.env.VITE_DESIGN_WHOLE_VIEWPORT_REFINE !== '0' &&
              wholeViewportCommit === true && wholeViewportOriginValid && !request.sourceSnapshot && !focusCapture &&
              !wholeViewportBudgetRejected.has(wholeViewportBudgetKey) &&
              Number.isSafeInteger(renderOptions.width) && Number.isSafeInteger(renderOptions.height) &&
              renderOptions.width >= 1 && renderOptions.height >= 1 &&
              renderOptions.width <= 4096 && renderOptions.height <= 4096 &&
              Number.isFinite(renderOptions.view.x) && Number.isFinite(renderOptions.view.y) &&
              Number.isFinite(renderOptions.view.zoom) && renderOptions.view.zoom > 0
            if ((wholeViewportCapture || focusCapture || overviewBitmapCommit || import.meta.env.VITE_DESIGN_COMMIT_CAPTURE === '1' && translatedPageCommit) &&
                channel === 'canvas' && !tileViewport.length && renderIntent === 'canvas' && backend === 'webgpu' &&
                (wholeViewportCapture || !!displayFrame) && !request.readback && !request.png && !exportFormat && !renderOptions.exportRegion &&
                !renderOptions.grid && !renderOptions.checkerboard && !renderOptions.pixelPreview &&
                allowsResidentSdr(executionPolicy) && !canvasDisplayFilters && !previewDisplayFilters && !canvasMath &&
                !canvasTentRadius && !canvasImageSource && !canvasMaterialSource && renderOptions.width * renderOptions.height <= 16_777_216) {
              const frame = displayFrame
              const physical = wholeViewportCapture
                ? { x: wholeViewportOrigin?.x ?? renderOptions.view.x, y: wholeViewportOrigin?.y ?? renderOptions.view.y, zoom: renderOptions.view.zoom }
                : { x: frame!.view.x * frame!.dpr, y: frame!.view.y * frame!.dpr, zoom: frame!.view.zoom * frame!.dpr }
              const { width, height, view } = renderOptions
              const x = view.x - physical.x, y = view.y - physical.y
              const crop = { x: Math.round(x), y: Math.round(y), width, height }
              if ((wholeViewportCapture && Math.abs(crop.x - x) <= 1e-7 && Math.abs(crop.y - y) <= 1e-7 &&
                    Number.isSafeInteger(crop.x) && Number.isSafeInteger(crop.y)) ||
                  (!wholeViewportCapture && view.zoom === physical.zoom && Math.abs(crop.x - x) <= 1e-7 && Math.abs(crop.y - y) <= 1e-7 &&
                  Number.isSafeInteger(crop.x) && Number.isSafeInteger(crop.y) &&
                  width === Math.ceil(frame!.width * frame!.dpr) && height === Math.ceil(frame!.height * frame!.dpr))) {
                const rendered: { region: typeof crop; result: TileRender; driver?: Driver }[] = []
                const owner = kernel.contentIdentity, current = () => previewCurrent() && owner === kernel.contentIdentity
                const camera = import.meta.env.VITE_DESIGN_VIEWPORT_SOLIDS === '1' && wholeViewportCapture &&
                  !request.referenceGpu && !executionPolicy.hdrCompositing && !color && !laneState.deferredInteractionDocument
                  ? viewportCamera(owner, laneState.interactionDocument, renderOptions) : undefined
                const regions = captureRegions(crop,!!focusCapture,camera?.strokeBands())
                const ahead = new PrepareAhead<({ packet:ScenePacket; scene?:never } | { scene:GpuScene; packet?:never }) & {compileMs:number}>()
                const prepare = async (region: typeof crop) => {
                  if (!current()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                  const at = performance.now()
                  const scene = camera?.at(region)
                  if (scene) return { scene, compileMs:performance.now()-at }
                  const packet = await compilePacket(kernel, JSON.stringify({
                    ...renderOptions,
                    captureViewport: { x: region.x, y: region.y, w: region.width, h: region.height },
                    ...(focusCapture && { prepareViewport: { x: crop.x, y: crop.y, w: width, h: height } }),
                    gpuAnalyticRegions: (focusCapture || wholeViewportCapture) && renderOptions.gpuAnalyticRegions,
                  }), packetWait?.controller.signal, wholeViewportCapture && kernel.canPrepareConcurrently && !request.referenceGpu ? 'confirmed-curves' : 'exact')
                  return { packet, compileMs: performance.now() - at }
                }
                let compileMs = 0, graphMs = 0, finishMs = 0, checkpointMs = 0, drawCalls = 0, peakTextureBytes = 0
                try {
                  for (let index = 0; index < regions.length; index++) {
                    const region = regions[index]
                    const prepared = await ahead.take(index) ?? await prepare(region)
                    compileMs += prepared.compileMs
                    if (!current()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                    reportWorkProgress(1)
                    const next = regions[index + 1]
                    if (next && kernel.canPrepareConcurrently) ahead.start(index + 1, () => prepare(next))
                    const scene = prepared.scene ?? decodeScenePacket(prepared.packet)
                    if (!prepared.scene && regions.length===1) camera?.observe(scene)
                    if (focusCapture) scene.zoomFocusNode = zoomFocusCapture
                    const result = await renderTiledPreview(kernel, renderOptions, backend, color, settingsJson,
                      Math.max(region.width, region.height), region, scene, false, undefined, true, false, false,
                      reportRasterProgress, previewCurrent, hydrateImages, undefined, false, undefined, false, false, undefined, displayBackpressure,
                      false, false, packetWait?.controller.signal, { singlePassResidentOnly: wholeViewportCapture })
                    camera?.completed(scene); rendered.push({ region, result, driver: gpu?.driver })
                    if (!current()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                    if (!result.gpuTile || rendered[0].driver !== gpu?.driver) throw Error('Exact commit capture unavailable')
                    graphMs += result.graphMs ?? 0
                    finishMs += result.finishMs ?? 0
                    checkpointMs += result.checkpointMs ?? 0
                    drawCalls += result.drawCalls ?? 0
                    peakTextureBytes = Math.max(peakTextureBytes, result.peakTextureBytes ?? 0)
                  }
                  for (const { region, result, driver } of rendered) {
                    driver?.tagExactTile?.(result.gpuTile!, owner, pixelContract, 0)
                    self.postMessage({ id: request.id, tile: { key: `commit-capture:${request.id}:${result.gpuTile}`,
                      x: wholeViewportCapture ? region.x - view.x : region.x - physical.x,
                      y: wholeViewportCapture ? region.y - view.y : region.y - physical.y,
                      width: region.width, height: region.height, ...(regions.length===1 && camera?.learned() && drawCalls <= 64 && graphMs <= 64 ? { viewportReplay:true } : {}),
                      ...(wholeViewportCapture && regions.length>1 ? {viewportBand:{group:String(request.id),count:regions.length,offset:region.y-crop.y,top:crop.y-view.y}} : {}),
                      zoom: physical.zoom, gutter: 0, committedViewport: true, viewportPreview: true, gpuTile: result.gpuTile, backend,
                      description: focusCapture ? 'exact zoom focus viewport' : wholeViewportCapture ? 'exact whole viewport' : 'native commit viewport', cached: false } })
                  }
                  rendered.length = 0
                  self.postMessage({ id: request.id, backend, milliseconds: performance.now() - start, compileMs, loadMs,
                    retainedCommit: true, graphMs, finishMs, checkpointMs, drawCalls, peakTextureBytes })
                  return
                } catch (error) {
                  if (!previewCurrent() || String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) throw error
                  const budgetFallback = isDisplayBudgetError(error) || isCompilerSpatialBudget(error) || isSamplingFieldBudget(error) ||
                    /GPU surface budget exceeded|GPU.*预算超限|Invalid GPU tile viewport|Exact commit capture unavailable|Invalid native capture/.test(String(error))
                  if (!budgetFallback) throw error
                  if (wholeViewportCapture && wholeViewportBudgetKey) {
                    wholeViewportBudgetRejected.add(wholeViewportBudgetKey)
                    if (wholeViewportBudgetRejected.size > 32) {
                      wholeViewportBudgetRejected.delete(wholeViewportBudgetRejected.values().next().value!)
                    }
                  }
                } finally {
                  await ahead.drain()
                  for (const { result, driver } of rendered) {
                    result.bitmap?.close()
                    if (result.gpuTile !== undefined) driver?.releasePresented?.([result.gpuTile])
                  }
                }
              }
            }
            if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
                import.meta.env.VITE_DESIGN_CANONICAL_TILE_POSE_SOURCE !== '0' &&
                !tileViewport.length && Array.isArray(canonicalRepairTiles) && canonicalRepairTiles.length > 0 && canonicalRepairTiles.length <= 64 &&
                channel === 'canvas' && renderIntent === 'canvas' && backend === 'webgpu' &&
                renderOptions.rasterProfile === 'analytic' && !request.debug && !request.sourceSnapshot &&
                !request.readback && !request.png && !exportFormat && !canvasDisplayFilters && !canvasMath &&
                !canvasImageSource && !canvasMaterialSource && !canvasTentRadius && !renderOptions.pixelPreview &&
                !renderOptions.grid && !renderOptions.checkerboard && !renderOptions.animation && !executionPolicy.hdrCompositing &&
                canonicalTileRepair && canonicalTileRepair.pageId === renderOptions.pageId &&
                canonicalTileRepair.after === kernel.contentIdentity &&
                gpu?.driver?.beginViewportRepair && poseSession?.boundedLeaf &&
                poseSession.scene.interactionSelection?.[0] === canonicalTileRepair.node &&
                canonicalTileRepair.damage.zoom === renderOptions.view.zoom &&
                canonicalTileRepair.damage.x === renderOptions.view.x &&
                canonicalTileRepair.damage.y === renderOptions.view.y &&
                canonicalRepairTiles.every(t =>
                  [t.x, t.y, t.width, t.height].every(Number.isSafeInteger) &&
                  t.width >= 1 && t.height >= 1 && t.width <= tileSide && t.height <= tileSide &&
                  Number.isFinite(t.zoom) && t.zoom === renderOptions.view.zoom &&
                  [t.phaseX ?? 0, t.phaseY ?? 0].every(p => Number.isFinite(p) && p >= 0 && p < 1) &&
                  typeof t.key === 'string' && t.key.length <= 256)) {
              const repairPlan = canonicalTileRepair, repairDriver = gpu.driver
              for (let tileIndex = 0; tileIndex < canonicalRepairTiles.length; tileIndex++) {
                if (admitAction(liveChoice(false)) === 'cancel') throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                const tile = canonicalRepairTiles[tileIndex]
                const tileOptions = { ...renderOptions, view: { ...renderOptions.view, zoom: tile.zoom } }
                const crop = { x: tile.x + Math.floor(renderOptions.view.x), y: tile.y + Math.floor(renderOptions.view.y), width: tile.width, height: tile.height }
                const origin = { x: crop.x, y: crop.y }
                const repairCamera = { ...tileOptions.view, x: tileOptions.view.x - crop.x, y: tileOptions.view.y - crop.y }
                const rects = tileRepairRects(repairPlan.damage,repairCamera,crop.width,crop.height)
                const repairRegion = viewportDamage({ full:false,rects },repairCamera,crop.width,crop.height)
                if (!repairRegion) continue
                const repairParts = rects.flatMap(rect => {
                  const part = viewportDamage({ full: false, rects: [rect] }, repairCamera, crop.width, crop.height)
                  return part ? [part] : []
                })
                if (!repairParts.length) continue
                const repairDemand = { ...repairRegion, x: repairRegion.x + crop.x, y: repairRegion.y + crop.y }
                const repairContract = pixelContract
                const pose = localRepairSource(poseSession, laneState.interactionDocument, repairDriver,
                  tileOptions.view, repairContract, repairDemand, repairPlan.after, false)
                if (!pose) continue
                let lease: ReturnType<NonNullable<Driver['beginViewportRepair']>>
                try {
                  lease = repairDriver.beginViewportRepair?.(repairPlan.before, repairPlan.after, repairContract,
                    tileOptions.view, crop.width, crop.height, repairRegion, origin, repairParts, true)
                  const id = lease?.finish(pose.id, pose)
                  if (id) {
                    if (heldCanvasViewport && heldCanvasViewport.commitId === request.id) heldCanvasViewport.published = true
                    terminalDiagnostics.record('cache', { reasonCode: 975, requestId: request.id, tileIndex })
                    self.postMessage({
                      id: request.id,
                      tile: {
                        ...tile,
                        gpuTile: id,
                        backend,
                        description: 'native pose canonical tile repair',
                        cached: false,
                        bytes: new Uint8Array(0),
                      },
                    })
                  }
                } catch (error) {
                  if (!isDisplayBudgetError(error)) throw error
                } finally {
                  lease?.cancel()
                }
              }
            }
            // Native source tiles use preview intent through the last tile
            // at the requested density. Keep their display pixels in their own cache namespace.
            const sourcePreviewTile = renderIntent === 'preview' && !!request.sourceSnapshot && !!tileOwner
            const sourceDetailDisplay = sourcePreviewTile && channel==='canvas' && renderOptions.rasterProfile==='figmaSubpixel' &&
              !request.referenceGpu && !request.png && !request.readback && !exportFormat &&
              !renderOptions.exportRegion && !renderOptions.pixelPreview && !renderOptions.animation
            const namespace = JSON.stringify([
              laneState.documentGeneration, laneState.resourceGeneration, tileOwnerKey,
              renderOptions.pageId,
              renderOptions.rasterProfile,
              renderOptions.interactiveEffects,
              renderOptions.gpuGaussianRegions,renderOptions.gpuGaussianReduction,renderOptions.gpuSourceFilterFields,renderOptions.gpuDensePaint,sourceDetailDisplay,
              canvasDisplayFilters,
              boundedDisplayLimit,
              canvasMath,
              canvasImageSource, canvasMaterialSource, canvasTentRadius,
              renderOptions.grid,
              renderOptions.checkerboard,
              renderOptions.pixelPreview,
              renderOptions.animation,
              renderOptions.transparent,
              renderOptions.exportRegion,
              renderOptions.colorOutput,
              settingsJson,
              backend,
              wantsReference,
              wantsBatch,
            ])
            // One prepare guard shared by every tile of this request: the
            // kernel caches the flattened-geometry phase per camera, so the
            // whole-document walk happens once instead of once per tile.
            let prepareViewport = tilePrepareViewport(tileViewport, renderOptions.view, requestedPrepareViewport)
            const sharedSourcePrepare=renderOptions.gpuDensePaint===true&&laneState.loadedNodeCount<=32768&&
              !!requestedPrepareViewport&&requestedPrepareViewport.w*requestedPrepareViewport.h<=8_388_608
            const singleVisibleTile=tileViewport.length===1&&tileViewport[0].prefetch!==true
            const localPrepare=!sharedSourcePrepare&&localDisplayPrepareScope(laneState.loadedNodeCount,renderOptions.view.zoom,displayBackpressure,singleVisibleTile)
            const prepareForTile=(tile:RasterTile)=>tileLocalPrepareViewport(tile,renderOptions.view,prepareViewport,localPrepare)
            let hits = 0, certifiedHits = 0,
              rendered = 0,
              milliseconds = 0, tileCompileMs = 0, tileGraphMs = 0, tileFinishMs = 0, tileCheckpointMs = 0,
              tileFieldMs = 0, tileFieldBytes = 0, tileFieldBuilds = 0,
              tilePeakTextureBytes = 0, tileFinishTransientBytes = 0, tileWorkingTextureBytes = 0, tileDrawCalls = 0, tileTriangles = 0,
              tileLeaves = 0, tileBitmapLeaves = 0, tileBudgetInjections = 0,
              tileSolidBinDispatches = 0, tileSolidBinNodes = 0,
              tileDisplayTentRadiusPasses = 0, tileDisplayTentRadiusPixels = 0
            const cameraDependent = tileComputationDependsOnCamera(renderOptions, !!color)
            const requestPreference: BackendPreference | undefined = preference
            const batchStarted = performance.now(), resourceHitsBefore = kernel.frameResourceHits
            // Private identity covers only this synchronized lane/document/
            // resource/camera/prepare batch. Never taken from the request or
            // serialized native packet, and never shared with another job.
            const filterBatchLease = {}
            const order = new FilterTileOrder(tileViewport, tileFillPriorities, {
              x: -renderOptions.view.x / renderOptions.view.zoom, y: -renderOptions.view.y / renderOptions.view.zoom,
              width: renderOptions.width / renderOptions.view.zoom, height: renderOptions.height / renderOptions.view.zoom,
            })
            const allowFilterOrder = channel === 'canvas' && renderIntent === 'canvas' && !coverageTiles &&
              !request.png && !request.readback && !exportFormat && !renderOptions.exportRegion && !renderOptions.pixelPreview &&
              backend === 'webgpu' && !wantsReference && !executionPolicy.imageMips &&
              (!canvasDisplayFilters || boundedDisplayLimit !== undefined) && !canvasMath &&
              import.meta.env.VITE_DESIGN_FILTER_COLUMN_ORDER !== '0' &&
              import.meta.env.VITE_DESIGN_HORIZONTAL_FILTER_REUSE !== '0' &&
              import.meta.env.VITE_DESIGN_IMAGE_RESOLVE_FUSION !== '0'
            let filterColumnPlans = 0, filterColumnReorders = 0
            const ahead = new PrepareAhead<{ bytes: CompiledScenePacket; ms: number; tile: RasterTile; packetOptions?: string; demand?: Rect; parts?: Rect[] }>()
            // Strict opt-in second speculation slot. Both preparation backends
            // execute one compile at a time, so the flag never runs two compiles
            // in parallel: it only lets a second compile_gpu_packet wait inside
            // the serial compiler while the consumer digests the previous packet.
            const parallelTileCompile = import.meta.env.VITE_DESIGN_PARALLEL_TILE_COMPILE === '1'
            const aheadFar = parallelTileCompile ? new PrepareAhead<{ bytes: CompiledScenePacket; ms: number; tile: RasterTile; packetOptions?: string; demand?: Rect; parts?: Rect[] }>() : undefined
            let preparationWaitMs = 0, overlappedPreparations = 0
            const cancelOversampledTile = displayBackpressure && renderIntent === 'canvas' && !!tileOwner &&
              !!displayCanvas && !request.referenceGpu && !cameraDependent && !renderOptions.animation && backend === 'webgpu'
            const tileFence = (enforceFill: boolean, allowGapFill = false, canFillGap = false, reversal?: PreparedTileReversal) => admitAction(liveChoice(enforceFill, allowGapFill, canFillGap, reversal))
            const current = () => tileFence(channel === 'canvas') !== 'cancel'
            // A pan bumps the fill generation before the queued edge tiles
            // compile. Abort and a new document still stop the batch. A tile
            // that still paints an uncovered part of the live camera does not:
            // dropping it is the blank strip, and the next request only
            // repeats the same world tile.
            const abandonStaleBatch = (tile: RasterTile | undefined) => {
              if (tileFence(true, false, false, tile ? tileReversal(tile) : undefined) !== 'cancel') return false
              return !(tile && !retainCoverage && !cameraDependent && preparedTileCanFill(tile, displayFrame) && tileFence(true, true, true, tile ? tileReversal(tile) : undefined) === 'cover-gap')
            }
            const canStreamGaussian = scaleSpaceBlurDisplay({backend,channel,profile:renderOptions.rasterProfile,colorSpace:color?.documentSpace,
              displayOnly:!request.readback&&!request.png&&!request.referenceGpu&&!exportFormat&&(renderIntent==='preview'||renderIntent==='canvas'),
              regional:renderOptions.gpuGaussianRegions,hdr:executionPolicy.hdrCompositing,pixelPreview:renderOptions.pixelPreview,
              animation:renderOptions.animation,exportRegion:renderOptions.exportRegion},
              {auto:import.meta.env.VITE_DESIGN_GAUSSIAN_AUTO,prefix:import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX,regions:import.meta.env.VITE_DESIGN_GAUSSIAN_REGIONS})
            // Only the ordinary, exactly keyed packet can be reused. Availability
            // of a Gaussian retry does not change the ordinary compile.
            const reuseUnusedPacket = cancelOversampledTile && !request.debug
            const slot = (tile: RasterTile) => namespace + '/' + coordinateSlot([
              tile.x, tile.y, tile.width, tile.height, tile.zoom, tile.phaseX ?? 0, tile.phaseY ?? 0,
              ...(cameraDependent ? [renderOptions.view.x, renderOptions.view.y, tile.zoom] : [])])
            const copyParts = (rects: PaintRect[], camera:KernelOptions['view'], width:number, height:number) =>
              rects.flatMap(rect => {
                const part = viewportDamage({full:false,rects:[rect]},camera,width,height)
                return part ? [part] : []
              })
            const compileParts = (parts:Rect[] | undefined, origin:{x:number;y:number}) =>
              import.meta.env.VITE_DESIGN_CANONICAL_TILE_COMPILE_PARTS !== '0' && parts?.length === 2
                ? parts.map(part=>guardedPixelWindow({...part,x:part.x+origin.x,y:part.y+origin.y})) : undefined
            const compileTile = async (tile: RasterTile, demand?: Rect, parts?: Rect[]) => {
              if (abandonStaleBatch(tile)) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
              const at = performance.now()
              // Only the CPU packet preparation can be interrupted. The
              // batch still owns synchronization and previously drawn tiles.
              // Ordinary opening-zoom tiles keep their existing Fit handoff.
              const tilePreparation = cancelOversampledTile && kernel.canPrepareConcurrently &&
                (tile.prefetch === true || retainCoverage || tile.zoom > LOW_ZOOM_SAMPLING_LIMIT)
                ? { requestId: request.id, density: tile.zoom, prefetch: tile.prefetch === true, controller: new AbortController() } : undefined
              if (tilePreparation) canvasTilePreparations.add(tilePreparation)
              let packetOptions: string | undefined
              const compile = async () => {
                const retainTileFragments = !demand && import.meta.env.VITE_DESIGN_TILE_FRAGMENT_CACHE !== '0' &&
                  channel === 'canvas' && renderIntent === 'canvas' && !tile.prefetch && !sourceBand && !commitBand &&
                  tile.zoom < 2 && renderOptions.rasterProfile === 'analytic' && backend === 'webgpu' &&
                  executionPolicy?.desktopFullMath && !executionPolicy.hdrCompositing && !canvasMath &&
                  !request.referenceGpu && !request.png && !request.readback && !request.sourceSnapshot &&
                  !exportFormat && !renderOptions.exportRegion && !renderOptions.pixelPreview &&
                  !renderOptions.grid && !renderOptions.checkerboard && !renderOptions.animation
                const tileRect = {x:tile.x+Math.floor(renderOptions.view.x),y:tile.y+Math.floor(renderOptions.view.y),w:tile.width,h:tile.height}
                const effectivePrepare = prepareViewport ? prepareForTile(tile) : undefined
                const options = {...renderOptions,view:{...renderOptions.view,zoom:tile.zoom},width:tile.width,height:tile.height,
                  ...(retainTileFragments ? { gpuRetainTileFragments: true } : {}),
                  ...(demand ? { gpuCanonicalTileDemand: demand } : {}),
                  ...(parts ? { gpuCanonicalTileParts: parts } : {}),
                  [(sourceBand || commitBand) && Math.max(tile.width,tile.height) > TILE_SIDE+2 ? 'captureViewport' : 'gpuViewport']:tileRect,
                  ...(effectivePrepare ? {prepareViewport:effectivePrepare} : {})}
                const signal = tilePreparation?.controller.signal ?? packetWait?.controller.signal
                // Foreground neighboring crops can share the receiver's
                // acknowledged curve blocks on the same preparation scope.
                const reuseTileCurves = kernel.canPrepareConcurrently && !tile.prefetch &&
                  tileViewport.length > 1 &&
                  channel === 'canvas' && backend === 'webgpu' && executionPolicy?.desktopDisplay &&
                  !request.readback && !request.png && !request.referenceGpu && !exportFormat && !renderOptions.exportRegion
                const ordinary = () => {
                  const serialized = JSON.stringify(options)
                  if (!demand && reuseUnusedPacket && !tile.prefetch && tile.zoom <= LOW_ZOOM_SAMPLING_LIMIT && serialized.length <= 65536) {
                    packetOptions = serialized
                    const unused = unusedCanvasPacket
                    if (unused?.owner === kernel.contentIdentity && unused.namespace === namespace && unused.options === serialized) {
                      discardUnusedCanvasPacket()
                      terminalDiagnostics.record('cache', { requestId: request.id, channel: 0, reasonCode: 6, cached: true })
                      return Promise.resolve(unused.packet)
                    }
                  }
                  return compilePacket(kernel, serialized, signal, reuseTileCurves ? 'curves' : 'exact', undefined, options)
                }
                const allowSourceFilterRetry = import.meta.env.VITE_DESIGN_SOURCE_FILTER_LOD !== '0'
                const inBands=()=>{const bandOptions={...options,gpuGaussianRegions:true,...(allowSourceFilterRetry?{gpuSourceFilterFields:true}:{}),gpuGaussianReduction:0};return compilePacket(kernel,JSON.stringify(bandOptions),signal,false,undefined,bandOptions)}
                // One admission hint for this owner, revision, scale and visible
                // window. Every tile is still compiled and validated independently.
                const windowKey=canStreamGaussian && sourcePreviewTile && prepareViewport
                  ? JSON.stringify([namespace,tile.zoom,prepareViewport]) : ''
                if(windowKey && fullDensityGaussianWindow===windowKey){
                  try { return await inBands() }
                  catch(error){
                    if(!current() || !blurBudgetRetryFailure(error))throw error
                    fullDensityGaussianWindow=''
                    return ordinary()
                  }
                }
                try { return await ordinary() }
                catch (error) {
                  if(!current() || !canStreamGaussian || !blurBudgetRetryFailure(error))throw error
                  const packet=await inBands()
                  // The retry uses distinct regional options and must never
                  // be retained under the failed ordinary packet's key.
                  packetOptions = undefined
                  if(windowKey && current())fullDensityGaussianWindow=windowKey
                  return packet
                }
              }
              let bytes: CompiledScenePacket
              try { bytes = await compile() }
              catch (error) {
                const tileRect = {x:tile.x+Math.floor(renderOptions.view.x),y:tile.y+Math.floor(renderOptions.view.y),w:tile.width,h:tile.height}
                const effectivePrepare = prepareViewport ? prepareForTile(tile) : undefined
                if (!effectivePrepare || sameRect(effectivePrepare, tileRect) || !prepareWindowRetriable(error)) throw error
                // A camera-wide preparation window is optional reuse, not
                // admission for a bounded tile. Retry this exact crop once.
                prepareViewport = undefined
                if (abandonStaleBatch(tile)) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                bytes = await compile()
              }
              finally { if (tilePreparation) canvasTilePreparations.delete(tilePreparation) }
              return { bytes, ms: performance.now() - at, tile, packetOptions, demand, parts }
            }
            try { for (let tileOrderIndex = 0; tileOrderIndex < tileViewport.length; tileOrderIndex++) {
              const tileIndex = order.indexAt(tileOrderIndex)
              const tile = tileViewport[tileIndex] as RasterTile
              let undelivered: { bitmap?: ImageBitmap; gpuTile?: number } | undefined
              let nextColumnPlan: { index: number | undefined; changed: boolean; deltaY: number } | undefined
              let repair: ReturnType<NonNullable<Driver['beginViewportRepair']>>
              try {
              if (abandonStaleBatch(tile)) throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
              // World slots retain the computation camera for measured byte
              // dithering, grids and pixel preview. Those established paths
              // cannot certify a translated hit from world address alone.
              // Preview and settled work alternate during zoom. Both contracts
              // keep their own bounded entries instead of clearing each other's
              // cache whenever the quality tier changes.
              const cacheKey = slot(tile)
              const cacheOwner = tileCache, cacheTicket = cacheOwner.capture(), tileOptions = {
                ...renderOptions, view: { ...renderOptions.view, zoom: tile.zoom },
              }, crop = { x: tile.x + Math.floor(renderOptions.view.x),
                y: tile.y + Math.floor(renderOptions.view.y), width: tile.width, height: tile.height }
              const compileStarted = performance.now()
              let speculativeSavedMs = 0
              let result: TileRender | undefined = disableExactCache || request.debug?.disableCertifiedTileReuse ? undefined : tileCache.certified(cacheKey)
              let witness:(()=>CompilationWitness)|undefined, preparedScene: GpuScene | undefined
              const pendingRepair = canonicalTileRepair
              const repairDriver = gpu?.driver
              const repairContract = pixelContract
              const origin = {x:crop.x,y:crop.y}
              const repairPlan = pendingRepair && pendingRepair.pageId === renderOptions.pageId &&
                pendingRepair.after === kernel.contentIdentity && repairDriver?.beginViewportRepair &&
                channel === 'canvas' && renderIntent === 'canvas' && backend === 'webgpu' && !tile.prefetch &&
                renderOptions.rasterProfile === 'analytic' && !request.debug && !request.sourceSnapshot &&
                !request.readback && !request.png && !exportFormat && !canvasDisplayFilters && !canvasMath &&
                !canvasImageSource && !canvasMaterialSource && !canvasTentRadius && !renderOptions.pixelPreview &&
                !renderOptions.grid && !renderOptions.checkerboard && !renderOptions.animation && !executionPolicy.hdrCompositing &&
                pendingRepair.damage.zoom === tileOptions.view.zoom && pendingRepair.damage.x === tileOptions.view.x &&
                pendingRepair.damage.y === tileOptions.view.y ? pendingRepair : undefined
              const repairCamera = {...tileOptions.view,x:tileOptions.view.x-crop.x,y:tileOptions.view.y-crop.y}
              const rects = repairPlan && tileRepairRects(repairPlan.damage,repairCamera,crop.width,crop.height)
              const repairRegion = rects && viewportDamage({full:false,rects},repairCamera,crop.width,crop.height)
              const repairParts = repairRegion && rects && copyParts(rects,repairCamera,crop.width,crop.height)
              const repairDemand = repairRegion && {...repairRegion,x:repairRegion.x+crop.x,y:repairRegion.y+crop.y}
              const beginRepair = () => {
                if (!repairRegion || !repairParts?.length || !repairPlan || gpu?.driver !== repairDriver) return
                try {
                  return repairDriver?.beginViewportRepair?.(repairPlan.before,repairPlan.after,repairContract,
                    tileOptions.view,crop.width,crop.height,repairRegion,origin,repairParts,true)
                } catch (error) {
                  if (!isDisplayBudgetError(error)) throw error
                }
              }
              let prunedTile = false
              const prepareTile = async () => {
                const prefetched = (await ahead.take(tileIndex)) ?? (aheadFar ? await aheadFar.take(tileIndex) : undefined)
                if (prefetched && !prefetched.demand) return prefetched
                if (repairDemand && kernel.canPrepareConcurrently &&
                    import.meta.env.VITE_DESIGN_CANONICAL_TILE_COMPILE !== '0') repair = beginRepair()
                if (repair && repairDemand) {
                  try {
                    const demand = guardedPixelWindow(repairDemand)
                    const parts = compileParts(repairParts,origin)
                    const scoped = prefetched?.demand && equalValue(prefetched.demand,demand) &&
                      equalValue(prefetched.parts,parts) ? prefetched : await compileTile(tile,demand,parts)
                    prunedTile = true
                    return scoped
                  } catch (error) {
                    repair.cancel()
                    repair = undefined
                    if (!String(error).includes('CANONICAL_TILE_DEMAND_UNAVAILABLE') &&
                        !isDisplayBudgetError(error) && !isCompilerSpatialBudget(error) && !isSamplingFieldBudget(error) &&
                        !/GPU surface budget exceeded|GPU.*预算超限/.test(String(error))) throw error
                  }
                }
                return compileTile(tile)
              }
              // Filter-column reordering depends on the decoded scene, so
              // early and two-ahead calls are skipped when it is allowed.
              const speculate = (position: number) => {
                const index = order.indexAt(position)
                const target = index === undefined ? undefined : tileViewport[index] as RasterTile
                if (!target || ahead.pendingIndex === index || aheadFar?.pendingIndex === index ||
                    target.prefetch || !current() || !kernel.canPrepareConcurrently ||
                    import.meta.env.VITE_DESIGN_PREPARE_PIPELINE === '0' ||
                    // The next iteration consumes a certified hit directly.
                    // Prepare only a miss while the GPU draws this tile.
                    (!disableExactCache && !request.debug?.disableCertifiedTileReuse && tileCache.certified(slot(target)))) return
                let work: () => Promise<{ bytes: CompiledScenePacket; ms: number; tile: RasterTile; packetOptions?: string; demand?: Rect; parts?: Rect[] }>
                if (!repairPlan || import.meta.env.VITE_DESIGN_CANONICAL_TILE_COMPILE === '0') work = () => compileTile(target)
                else if (target.zoom === repairPlan.damage.zoom &&
                    import.meta.env.VITE_DESIGN_CANONICAL_TILE_COMPILE_AHEAD !== '0') {
                  const x = target.x+Math.floor(renderOptions.view.x), y = target.y+Math.floor(renderOptions.view.y)
                  const camera = {x:renderOptions.view.x-x,y:renderOptions.view.y-y,zoom:target.zoom}
                  const rects = tileRepairRects(repairPlan.damage,camera,target.width,target.height)
                  const part = viewportDamage({full:false,rects},camera,target.width,target.height)
                  if (!part) return
                  const demand = guardedPixelWindow({...part,x:part.x+x,y:part.y+y})
                  const parts = compileParts(copyParts(rects,camera,target.width,target.height),{x,y})
                  work = () => compileTile(target,demand,parts).catch(error => {
                    if (!String(error).includes('CANONICAL_TILE_DEMAND_UNAVAILABLE') &&
                        !isDisplayBudgetError(error) && !isCompilerSpatialBudget(error) && !isSamplingFieldBudget(error) &&
                        !/GPU surface budget exceeded|GPU.*预算超限/.test(String(error))) throw error
                    return compileTile(target)
                  })
                } else return
                if (ahead.pendingIndex === undefined) { ahead.start(index, work); overlappedPreparations++ }
                else if (aheadFar && aheadFar.pendingIndex === undefined) { aheadFar.start(index, work); overlappedPreparations++ }
              }
              if (!result && repairPlan && repairDemand && repairDriver && current() &&
                  import.meta.env.VITE_DESIGN_CANONICAL_TILE_POSE_SOURCE !== '0' &&
                  poseSession?.boundedLeaf && poseSession.scene.interactionSelection?.[0] === repairPlan.node) {
                // The native damage proof excludes filtered output from the
                // copied rectangles. Their final pose can fill both exact
                // tile holes without rerendering the stationary painter.
                const rejected = terminalDiagnostics.detail ? (pageCommitReason:number) =>
                  terminalDiagnostics.record('cache',{reasonCode:976,pageCommitReason,requestId:request.id,tileIndex}) : undefined
                const pose = localRepairSource(poseSession,laneState.interactionDocument,repairDriver,
                  tileOptions.view,repairContract,repairDemand,repairPlan.after,false,rejected)
                if (pose) {
                  const lease = beginRepair()
                  try {
                    const id = lease?.finish(pose.id,pose)
                    if (id) {
                      result = {...backgroundTileResult(id,color), description:'native pose canonical tile repair'}
                      undelivered = result
                      terminalDiagnostics.record('cache',{reasonCode:975,requestId:request.id,tileIndex})
                    } else rejected?.(lease ? 7 : 8)
                  } finally { lease?.cancel() }
                }
              }
              // Blank space is not a giant scene. A private complete-page
              // proof plus an actual resident texel can answer this tile with
              // a one-pixel GPU copy before compilation or resource hydration.
              if(!result&&current()&&import.meta.env.VITE_DESIGN_SPARSE_BACKGROUND!=='0'&&channel==='canvas'&&backend==='webgpu'&&
                  !request.readback&&!request.png&&!exportFormat&&!renderOptions.transparent&&!renderOptions.grid&&!renderOptions.checkerboard&&
                  !renderOptions.pixelPreview&&!canvasImageSource&&!canvasMaterialSource&&!disableExactCache&&!request.debug?.disableCertifiedTileReuse&&
                  !request.debug?.forceFirstTileBudgetFailure&&!executionPolicy.hdrCompositing){
                const id=gpu?.driver.backgroundTile?.(kernel.contentIdentity,pixelContract,tileOptions.view,
                  {x:crop.x,y:crop.y,w:crop.width,h:crop.height})
                if(id){result=backgroundTileResult(id,color);undelivered=result;reportRasterProgress()}
              }
              let cameraFallback = false
              let wholeCompileFailure: unknown
              if (result) { await ahead.drain(); if (aheadFar) await aheadFar.drainThrough(tileIndex); certifiedHits++ }
              else try {
                const waiting = performance.now()
                const prepared = await prepareTile()
                reportWorkProgress(1)
                if (prepared.tile !== tile) throw Error('Prepared tile owner mismatch')
                const waited = performance.now() - waiting
                preparationWaitMs += waited
                terminalDiagnostics.record('prepare-wait',{requestId:request.id,tileIndex,waitMs:waited,compileMs:prepared.ms,generation,fillGeneration})
                // Compilation work can overlap the previous tile's GPU work.
                // Keep both CPU work time and exposed wait time in telemetry.
                speculativeSavedMs = Math.max(0, prepared.ms - waited)
                const rawScene = prepared.bytes
                const preparedChoice = tileFence(true, !retainCoverage && !cameraDependent, preparedTileCanFill(tile, displayFrame), tileReversal(tile))
                if (preparedChoice === 'cancel') {
                  // Hold one unused scene for a short reversal, charged by
                  // materialized bytes including acknowledged dependencies.
                  // Its eventual consumer still renders and presents the tile.
                  if (!prunedTile && prepared.packetOptions && generation === previewGenerations.canvas && fillGeneration !== tileFillGeneration) {
                    if (rawScene.retainedBytes <= retainedPacketAllowance(kernel)) {
                      discardUnusedCanvasPacket()
                      progressiveRepairBasis = undefined
                      unusedCanvasPacket = { owner: kernel.contentIdentity, namespace, options: prepared.packetOptions,
                        packet: rawScene, expiry: setTimeout(() => { unusedCanvasPacket = undefined }, 1000) }
                    }
                  }
                  throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                }
                // Optional page backing yields to a new viewport. Only an
                // already prepared visible tile may supply useful pixels.
                cameraFallback = preparedChoice === 'cover-gap'
                // Flag-gated early issue: request the next packet before this
                // tile's decode so the serial compiler never idles behind
                // consumer-side reply processing. Reorderable filter-column
                // orders keep their existing post-decode timing instead.
                if (parallelTileCompile && !allowFilterOrder) speculate(tileOrderIndex + 1)
                if (!prunedTile) witness = () => scenePacketWitness(rawScene)
                result = !witness || disableExactCache ? undefined : tileCache.get(cacheKey, witness)
                preparedScene = result ? undefined : decodeScenePacket(rawScene)
                if(preparedScene){preparedScene.sourceImageDisplay=sourceDetailDisplay;preparedScene.sourceDetailTile=sourceDetailDisplay && tile.zoom>=2}
              } catch (error) {
                // A whole tile may exceed the working-surface budget. Let the
                // regional renderer subdivide it; a compiler admission error
                // must not bypass the same recovery as a GPU allocation error.
                if (!/GPU surface budget exceeded|GPU 表面内存预算超限|GPU 浮点图片内存预算超限|GPU 图片总内存预算超限|GPU 原图采样区域超出可用内存|Invalid GPU viewport/.test(String(error)) &&
                    !isCompilerSpatialBudget(error) && !isSamplingFieldBudget(error)) throw error
                wholeCompileFailure = error
              }
              const verifyMs = performance.now() - compileStarted + speculativeSavedMs, cached = !!result
              // A cached witness owns its payload; a fresh tile inserted into
              // the exact cache does too. Only a tile that leaves no cache
              // entry may transfer its buffers without a defensive copy.
              let exactCacheRetained = cached
              terminalDiagnostics.record('cache',{requestId:request.id,tileIndex,cached,reasonCode:cached?0:disableExactCache?3:request.debug?.disableCertifiedTileReuse?4:5,generation,fillGeneration})
              tileCompileMs += verifyMs
              milliseconds += verifyMs
              if (result) {
                hits++
                // Current-request verification cost replaces historical render timings.
                result = { ...result, milliseconds: verifyMs, compileMs: verifyMs,
                  renderMs: 0, graphMs: 0, finishMs: 0, checkpointMs: 0, drawCalls: 0, triangles: 0 }
              } else {
                const support = allowFilterOrder && current() && preparedScene && gpu?.driver.copyRegion &&
                  tileFillPriorities ? compiledFilterColumnSupport(preparedScene, tile) : undefined
                if (support) filterColumnPlans++
                // Freeze the next original index before speculation starts.
                // No packet is ever consumed using a mutable order position.
                nextColumnPlan = order.chooseNext(tileOrderIndex, support || undefined)
                if (nextColumnPlan.changed) filterColumnReorders++
                speculate(tileOrderIndex + 1)
                // Two positions ahead only when the order cannot be mutated by
                // the decoded scene's filter-column support (see speculate).
                if (parallelTileCompile && !allowFilterOrder) speculate(tileOrderIndex + 2)
                const preparedCameraFallback=cameraFallback
                // A pan may arrive AFTER the first draw, not just during
                // compilation. Finish this one native-density world tile if
                // it still fills a real current gap; never continue its batch.
                // Content/request cancellation remains the outer hard fence.
                const panContinuation=import.meta.env.VITE_DESIGN_PAN_TILE_CONTINUATION!=='0'&&
                  channel==='canvas'&&!retainCoverage&&!cameraDependent&&!request.readback&&!request.png&&!exportFormat
                const tileCurrent = preparedTileContinuation(tile, current, ()=>preparedCameraFallback||
                  panContinuation&&!!displayFrame&&tile.zoom===displayFrame.view.zoom*displayFrame.dpr,
                  () => displayFrame, () => displayCoverageVersion,()=>{cameraFallback=true})
                const rasterize = (scene:GpuScene | undefined) => renderTiledPreview(kernel, tileOptions, backend, color,
                  settingsJson, tileSide, crop, scene,
                  import.meta.env.DEV && request.debug?.forceFirstTileBudgetFailure === true,
                  prepareForTile(tile), !request.readback, canvasDisplayFilters, canvasMath, reportRasterProgress,
                  () => tileFence(false, false, false, tileReversal(tile)) !== 'cancel' && tileCurrent(), hydrateImages, filterBatchLease, canvasImageSource, boundedDisplayLimit, canvasMaterialSource, canvasTentRadius,
                    draws=>reportWorkProgress(2,draws),displayBackpressure && retainCoverage ? 'coverage' : displayBackpressure,sourceDetailDisplay && tile.zoom>=2,sourceDetailDisplay,
                    packetWait?.controller.signal, { wholeCompileFailure: scene ? undefined : wholeCompileFailure, readback: request.readback === true })
                if (repairPlan && repairDemand && repairDriver && preparedScene && !cameraFallback &&
                    !preparedScene.rootInputBox && preparedScene.output && preparedScene.output.x === crop.x &&
                    preparedScene.output.y === crop.y && preparedScene.output.w === crop.width && preparedScene.output.h === crop.height) {
                  let partial:TileRender | undefined
                  try {
                    const scoped = {...preparedScene,repairOutput:true,pagePaintRects:undefined,canonicalTileDemand:repairDemand}
                    if (localPoseDemand(scoped,true)) {
                      repair ??= beginRepair()
                      if (repair) {
                        partial = await rasterize(scoped)
                        if (partial.gpuTile && partial.previewTiles === 0 && gpu?.driver === repairDriver &&
                            repairPlan.after === kernel.contentIdentity && tileCurrent()) {
                          repairDriver.tagExactTile?.(partial.gpuTile,repairPlan.after,repairContract,0)
                          const id = repair.finish(partial.gpuTile)
                          if (id) {
                            terminalDiagnostics.record('cache',{reasonCode:974,requestId:request.id,tileIndex})
                            result = {...partial,gpuTile:id,bitmap:undefined,description:'exact canonical tile repair'}
                          }
                        }
                      }
                    }
                  } catch (error) {
                    if (!isDisplayBudgetError(error) && !isCompilerSpatialBudget(error) && !isSamplingFieldBudget(error) &&
                        !/GPU surface budget exceeded|GPU.*预算超限/.test(String(error))) throw error
                  } finally {
                    repair?.cancel()
                    if (partial?.gpuTile) repairDriver.releasePresented?.([partial.gpuTile])
                    partial?.bitmap?.close()
                  }
                }
                if (!result && prunedTile) {
                  repair?.cancel()
                  preparedScene = decodeScenePacket((await compileTile(tile)).bytes)
                }
                result ??= await rasterize(preparedScene)
                if (result.gpuTile && preparedScene && renderIntent==='canvas' && channel==='canvas' && !request.sourceSnapshot &&
                    !request.png && !request.readback && !exportFormat && !canvasDisplayFilters && !canvasMath && !canvasTentRadius &&
                    !canvasImageSource && !canvasMaterialSource && !renderOptions.animation && !renderOptions.grid && !renderOptions.checkerboard && !renderOptions.pixelPreview)
                  gpu?.driver.tagExactTile?.(result.gpuTile,kernel.contentIdentity,pixelContract,tile.gutter??1)
                undelivered = result
                if (tileFence(false, false, false, tileReversal(tile)) === 'cancel') throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                // Only the exact scene actually rendered once certifies these pixels.
                // Budget-subdivided assemblies have no accepted single-scene witness.
                if (!disableExactCache && witness && result.previewTiles === 1 && ownsExactTileBytes(result) && cacheOwner.current(cacheTicket)) {
                  cacheOwner.set(cacheKey, witness(), {...result,tileCost:undefined,worldBounds:[
                    (crop.x-renderOptions.view.x-2)/tile.zoom,(crop.y-renderOptions.view.y-2)/tile.zoom,
                    (tile.width+4)/tile.zoom,(tile.height+4)/tile.zoom,
                  ]}, exactTilePayloadBytes(result), cacheTicket)
                  exactCacheRetained = true
                }
                rendered++
                tileLeaves += result.previewTiles
                tileBitmapLeaves += result.bitmapLeaves
                tileBudgetInjections += result.injectedBudgetFailures
                milliseconds += result.milliseconds
                tileCompileMs += result.compileMs
                tileGraphMs += result.graphMs
                tileFinishMs += result.finishMs
                tileCheckpointMs += result.checkpointMs
                tileSolidBinDispatches += result.solidBinDispatches
                tileSolidBinNodes += result.solidBinNodes
                tileFieldMs += result.materialFieldBuildMs
                tileFieldBytes += result.materialFieldUploadBytes
                tileFieldBuilds += result.materialFieldBuilds
                tilePeakTextureBytes = Math.max(tilePeakTextureBytes, result.peakTextureBytes)
                tileFinishTransientBytes = Math.max(tileFinishTransientBytes, result.finishTransientBytes ?? 0)
                tileWorkingTextureBytes = Math.max(tileWorkingTextureBytes, result.workingTextureBytes)
                tileDisplayTentRadiusPasses += 'displayTentRadiusPasses' in result ? result.displayTentRadiusPasses : 0
                tileDisplayTentRadiusPixels += 'displayTentRadiusPixels' in result ? result.displayTentRadiusPixels : 0
                tileDrawCalls += result.drawCalls
                tileTriangles += result.triangles
              }
              if (tileFence(false, false, false, tileReversal(tile)) === 'cancel') throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
              // Cached or fresh, the tile posts back: the surface rebuilds its
              // resident map from deliveries, so a cached hit must still arrive
              // (the historical resident-skip here was unreachable dead code —
              // no caller ever sent residentTiles, and a future caller that
              // evicted on damage would hang its plan on skipped keys).
              // Worker-side decode keeps the main thread to a drawImage; the
              // byte fallback only fires when ImageBitmap decoding is absent.
              // Display transport only. The managed graph above still
              // computes the original float result and its exact SDR encoding.
              const readback = request.readback === true,
                sendSdr = sdrTilePresentation === true && !!color && executionPolicy.hdrCompositing &&
                  renderIntent === 'canvas' && !request.png && !readback && !exportFormat && !renderOptions.exportRegion
              if (sendSdr && result.buffer.byteLength !== tile.width * tile.height * 4)
                throw Error('SDR_TILE_BYTES_UNAVAILABLE')
              const linearBuffer = sendSdr ? undefined : transferableTileBuffer(result.linearBuffer, exactCacheRetained)
              const transfer: Transferable[] = []
              // GPU-present tiles arrive as a transferred bitmap with no CPU
              // payload: nothing to decode and nothing to copy.
              if (sendSdr || readback) { result.bitmap?.close(); result.bitmap = undefined }
              let bitmap: ImageBitmap | undefined = sendSdr || readback ? undefined : result.bitmap, buffer: ArrayBuffer | undefined
              if (linearBuffer) transfer.push(linearBuffer)
              else if (!readback && !bitmap && typeof createImageBitmap === 'function' && result.buffer.byteLength) {
                try {
                  bitmap = await createImageBitmap(
                    rgba8ImageData(new Uint8Array(result.buffer as ArrayBuffer), tile.width, tile.height),
                  )
                } catch {
                  bitmap = undefined
                }
                if (tileFence(false, false, false, tileReversal(tile)) === 'cancel') {
                  bitmap?.close()
                  throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
                }
              }
              if (bitmap && displayCanvas && gpu?.driver.importPresented && !linearBuffer && !sendSdr) {
                prepareDisplay()
                result.gpuTile = gpu.driver.importPresented(bitmap)
                bitmap = undefined
              }
              undelivered = { ...result, bitmap }
              if (bitmap) transfer.push(bitmap)
              if (readback) { const owned = result.buffer.byteLength ? transferableTileBuffer(result.buffer, exactCacheRetained) : undefined; if (owned) { buffer = owned; transfer.push(owned) } }
              else if (!linearBuffer && !bitmap && result.buffer.byteLength) {
                const owned = transferableTileBuffer(result.buffer, exactCacheRetained)
                if (owned) {
                  buffer = owned
                  transfer.push(owned)
                }
              }
              self.postMessage(
                {
                  id: request.id,
                  tile: {
                    ...tile,
                    tileSourceIndex: tileIndex, tileOrderIndex,
                    ...(nextColumnPlan ? { tileColumnNextIndex: nextColumnPlan.index ?? -1,
                      tileColumnReordered: Number(nextColumnPlan.changed), tileColumnDeltaY: nextColumnPlan.deltaY } : {}),
                    ...(terminalDiagnostics.enabled ? { tileCacheDecision: cached ? 0 : disableExactCache ? 3 : request.debug?.disableCertifiedTileReuse ? 4 : 5 } : undefined),
                    ...(terminalDiagnostics.enabled ? (cached ? { tileCostUnavailable: 63 } : ('tileCost' in result ? result.tileCost : undefined)) : undefined),
                    cameraFallback: cameraFallback || undefined,
                    gpuTile: result.gpuTile,
                    backend,
                    description: result.description,
                    reason: result.reason,
                    hybridEffects: result.hybridEffects,
                    materialFieldHits: result.materialFieldHits,
                    materialFieldBuilds: result.materialFieldBuilds,
                    materialFieldBuildMs: result.materialFieldBuildMs,
                    materialFieldUploadBytes: result.materialFieldUploadBytes,
                    variableFilterPasses: cached ? 0 : result.variableFilterPasses,
                    displayTentRadiusPasses: 'displayTentRadiusPasses' in result ? result.displayTentRadiusPasses : 0,
                    displayTentRadiusPixels: 'displayTentRadiusPixels' in result ? result.displayTentRadiusPixels : 0,
                    ...('imageXTableBuilds' in result ? {wholeFilterAxes:result.wholeFilterAxes,opaqueTentPasses:result.opaqueTentPasses,imageXTableBuilds:result.imageXTableBuilds,imageXTablePixels:result.imageXTablePixels,imageXTableBytes:result.imageXTableBytes} : {}),
                    ...('staticImageBlurHits' in result ? {staticImageBlurEligible:result.staticImageBlurEligible,staticImageBlurHits:result.staticImageBlurHits,
                      staticImageBlurPixels:result.staticImageBlurPixels,staticImageBlurBytes:result.staticImageBlurBytes,staticImageBlurEntries:result.staticImageBlurEntries} : {}),
                    ...('horizontalFilterHits' in result ? {
                      horizontalFilterHits: result.horizontalFilterHits,
                      horizontalFilterPixels: result.horizontalFilterPixels,
                      horizontalFilterRows: result.horizontalFilterRows,
                    } : {}),
                    milliseconds: result.milliseconds + (cached ? 0 : verifyMs),
                    compileMs: result.compileMs + (cached ? 0 : verifyMs),
                    graphMs: result.graphMs,
                    finishMs: result.finishMs,
                    checkpointMs: result.checkpointMs,
                    solidBinDispatches: cached ? 0 : result.solidBinDispatches,
                    solidBinNodes: cached ? 0 : result.solidBinNodes,
                    passTimings: profilePassTimings(gpu?.driver),
                    peakTextureBytes: result.peakTextureBytes,
                    workingTextureBytes: result.workingTextureBytes,
                    cached,
                  },
                  ...(buffer ? { buffer } : {}),
                  tileBitmap: bitmap,
                  linearBuffer,
                },
                { transfer },
              )
              undelivered = undefined // Ownership transfers only after successful delivery.
              // One protocol request, but one interruptible GPU job per tile.
              // Allow input/control messages and higher-priority interaction
              // work through without interleaving command encoders.
              await yieldPreviewTask()
              await queue.yieldToHigherPriority(channel === 'interaction' ? 1 : 0, GPU_PRIORITY_BURST)
              // A canceled returning lane must not retire the interaction's
              // current resources merely to restore an obsolete canvas owner.
              // The next queued tile may still be the uncovered pan strip.
              const following = order.indexAt(tileOrderIndex + 1)
              if (abandonStaleBatch(following === undefined ? undefined : tileViewport[following] as RasterTile))
                throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
              selectLane(channel)
              if (settingsJson !== colorKey || preference !== requestPreference || referenceGpu !== wantsReference || solidBatchGpu !== wantsBatch) {
                noteRetiredDevice(gpu); gpu?.dispose(); gpu = undefined; invalidateTileCache(); unavailable.clear()
                colorKey = settingsJson
                preference = requestPreference; referenceGpu = wantsReference; solidBatchGpu = wantsBatch
              }
              } finally {
                repair?.cancel()
                undelivered?.bitmap?.close()
                if (undelivered?.gpuTile) gpu?.driver.releasePresented?.([undelivered.gpuTile])
              }
            } } finally {
              try { await ahead.drain(); if (aheadFar) await aheadFar.drain() }
              finally { gpu?.releaseFilterBatch(filterBatchLease) }
            }
            self.postMessage({
              id: request.id,
              backend,
              milliseconds,
              pipelineWallMs: performance.now() - batchStarted,
              preparationWaitMs, overlappedPreparations,
              filterColumnPlans, filterColumnReorders,
              frameResourceHits: kernel.frameResourceHits - resourceHitsBefore,
              frameResourceBytes: kernel.frameResourceBytes,
              renderMs: milliseconds,
              compileMs: tileCompileMs,
              graphMs: tileGraphMs,
              materialFieldBuildMs: tileFieldMs, materialFieldUploadBytes: tileFieldBytes, materialFieldBuilds: tileFieldBuilds,
              finishMs: tileFinishMs,
              checkpointMs: tileCheckpointMs,
              solidBinDispatches: tileSolidBinDispatches,
              solidBinNodes: tileSolidBinNodes,
              loadMs,
              previewTiles: rendered,
              previewLeaves: tileLeaves,
              bitmapLeaves: tileBitmapLeaves,
              injectedBudgetFailures: tileBudgetInjections,
              tileCacheHits: hits,
              certifiedTileHits: certifiedHits,
              tileCacheBytes: tileCaches.bytes,
              tileCacheEvictions: tileCaches.evictions,
              drawCalls: tileDrawCalls,
              displayTentRadiusPasses: tileDisplayTentRadiusPasses,
              displayTentRadiusPixels: tileDisplayTentRadiusPixels,
              triangles: tileTriangles,
              peakTextureBytes: tilePeakTextureBytes,
              finishTransientBytes: tileFinishTransientBytes,
              workingTextureBytes: tileWorkingTextureBytes,
              // Counting diagnostics must not reparse a multi-megabyte source
              // after every tile. This also stays correct after patches clear
              // the lane's full-sync string.
              stats: { nodes: laneState.loadedNodeCount },
            })
            return
          }
          if (
            (livePreview || (previewTileFallback && tiledPreviewMode)) && !canvasViewportCapture &&
            (tiledPreviewMode || (import.meta.env.DEV && request.debug?.forcePreviewTiles) ||
              usesNativePreviewTiles({ tiles: import.meta.env.VITE_DESIGN_NATIVE_PREVIEW_TILES,
                navigation: import.meta.env.VITE_DESIGN_NATIVE_NAVIGATION,
                exactClamp: import.meta.env.VITE_DESIGN_EXACT_CLAMP_PREFIX }, executionPolicy, {
                ...renderOptions, backend, renderIntent, livePreview, previewTileFallback, tileViewport,
                interaction: channel === 'interaction' || retainInteraction || !!_retainInteractionGraph || !!_interactionChannel,
                png: request.png, readback: request.readback, exportFormat,
              }))
          ) {
            await synchronizeDeferred()
            const result = await renderTiledPreview(
              kernel,
              renderOptions,
              backend,
              color,
              settingsJson,
              256, undefined, undefined, false, undefined, previewPresentOnly, previewDisplayFilters, canvasMath, undefined, previewCurrent, hydrateImages, undefined, canvasImageSource, boundedDisplayLimit, canvasMaterialSource, canvasTentRadius, undefined, displayBackpressure, false, false, packetWait?.controller.signal,
            )
            self.postMessage(
              { id: request.id, ...result, loadMs, previewLane: 'regional-fallback', previewReadback: !result.bitmap && !result.gpuTile, residentAttached: !!displayCanvas },
              { transfer: [result.buffer, ...(result.linearBuffer ? [result.linearBuffer] : []), ...(result.bitmap ? [result.bitmap] : [])] },
            )
            return
          }
          // CPU-only runs never even load the graphics drivers.
          const { createGpu, straightAlpha } = await import('./gpu/factory')
          if (!scene) {
            if (
              cacheScene &&
              laneState.compiledScene?.revision === laneState.loadedRevision &&
              laneState.compiledScene.options === options
            ) {
              scene = laneState.compiledScene.scene
              compileCacheHit = true
            } else {
              const t = performance.now()
              await synchronizeDeferred()
              const compile = () => compilePacket(kernel, options, packetWait?.controller.signal)
              const direct = import.meta.env.VITE_DESIGN_COLD_FIRST_DIRECT_PREPARATION !== '0' &&
                interactionFirstMovedCapture === true && boundedAnalyticLeaf ? preparation : undefined
              scene = decodeScenePacket(await (direct ? direct.withPoseTransport(compile) : compile()))
              compileMs = performance.now() - t
              if (cacheScene) laneState.compiledScene = { revision: laneState.loadedRevision, options, scene: scene! }
            }
          }
          // Do not encode a graph superseded during compilation.
          if ((livePreview || tileViewport) && !previewCurrent()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
          if (retainInteraction && interactionSelection !== undefined) {
            if (!Array.isArray(interactionSelection) || interactionSelection.length > MAX_LIVE_SELECTION ||
                interactionSelection.some(id => typeof id !== 'string')) throw Error('Invalid interaction selection')
            scene = { ...preparePreviewSelection(scene!, interactionSelection), interactionSelection: [...interactionSelection] }
            if (cacheScene) laneState.compiledScene = { revision: laneState.loadedRevision, options, scene }
          }
          // Color-managed inputs retain linear computation even for SDR output.
          // The HDR preference controls presentation, never the document model.
          scene!.floatCompositing = requiresFloatCompositing(executionPolicy, scene!)
          // HQ resolve/pixel-preview coordinates differ from the input window.
          // They keep the exact ordinary graph until that mapping is supported.
          const retainedScene = allowsInteractionWindow(retainInteraction,scene!)
          scene!.interactionRetained = retainedScene
          scene!.nativeInteraction = retainedScene && interactionNative === true
          scene!.gestureSoftEffects = import.meta.env.VITE_DESIGN_GESTURE_SOFT_EFFECTS !== '0' &&
            scene!.nativeInteraction && !(interactionLocalFootprint && interactionSelection?.length===1 &&
              isInnerShadowFill(laneState.interactionDocument?.nodes[interactionSelection[0]])) &&
            channel === 'interaction' && _interactionBranch === 3 &&
            livePreview === true && renderIntent === 'preview' && backend === 'webgpu' &&
            !executionPolicy.hdrCompositing && !request.readback && !request.png && !exportFormat &&
            !renderOptions.exportRegion && !renderOptions.pixelPreview && !scene!.softwareRaster &&
            !!scene!.interactionSelection?.some(id => scene!.nodes[id]?.effects.some(fx =>
              fx.visible && !fx.gradientBlur && ['inner-shadow', 'shadow', 'blur', 'gaussian-blur'].includes(fx.kind)))
          scene!.interactionLocalFootprint = retainedScene && interactionLocalFootprint === true
          scene!.interactionFixedMask = retainedScene && channel === 'interaction' && interactionFixedMask === true &&
            interactionNative === true && interactionAffine === true && interactionWindowFixed === true &&
            !!interactionWindow && interactionSelection?.length === 1 && !!laneState.interactionDocument &&
            fixedSketchMaskWindow(laneState.interactionDocument, renderOptions.pageId, interactionSelection[0], scene!.view, interactionWindow)
          scene!.interactionLease = retainedScene ? {} : undefined
          scene!.interactionWindow = retainedScene ? interactionWindow : undefined
          scene!.pairedDisplayFilters = request.debug?.pairedDisplayFilters
          scene!.compactImageFields = request.debug?.denseImageFields !== true
          scene!.disableSparseGlass = request.debug?.disableSparseGlass === true
          scene!.displayFilters = previewDisplayFilters
          scene!.displayFilterRadiusLimit = boundedDisplayLimit
          scene!.displayImageSource = canvasImageSource
          scene!.displayMaterialSource = canvasMaterialSource
          scene!.linearRetainedCapture=import.meta.env.VITE_DESIGN_LINEAR_RETAINED_CAPTURE==='1'&&channel==='interaction'&&
            _interactionBranch===1&&(!!renderOptions.gpuRoots||!!renderOptions.gpuSiblingInterval||!!renderOptions.gpuNestedSplit)&&!request.png&&!request.readback&&!exportFormat&&!renderOptions.exportRegion&&!renderOptions.pixelPreview
          stampDisplayTentRadius(scene!, canvasTentRadius, backend)
          scene!.sequentialDisplay = canvasSequentialDisplay && backend === 'webgpu'
          if (canvasViewportCapture && backend !== 'webgpu') throw Error(KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED)
          const floating = scene!.floatCompositing
          const displayMath = canvasMath && backend === 'webgpu' && floating && !scene!.softwareRaster
          const arithmeticKey = JSON.stringify([floating, displayMath])
          if (arithmeticKey !== floatingKey) {
            unavailable.clear()
            failures.clear()
            floatingKey = arithmeticKey
          }
          if (failures.has(backend)) continue
          if (
            gpu &&
            (gpu.driver.name !== backend || !!gpu.driver.managed !== floating || !!gpu.driver.displayMath !== displayMath)
          ) {
            noteRetiredDevice(gpu)
            invalidateTileCache()
            gpu.dispose()
            gpu = undefined
          }
          if (!gpu) {
            const observation = beginDeviceRecovery(undefined, 1, diagnosticRequestId, previousDeviceDiagnostic)
            try {
              announceGpuBuild()
              gpu = await createGpu(
                backend,
                !referenceGpu,
                solidBatchGpu,
                color,
                managedImageLoader,
                executionPolicy.hdrCompositing && !!color,
                floating,
                !!executionPolicy?.imageMips,
                !!executionPolicy?.imageAtlas,
                displayMath,
                executionPolicy.gpuWorkingBudgetMiB,
                executionPolicy.displayDither === true,
                executionPolicy.gpuAdapterPreference,
              )
              observation.end(deviceLifecyclePhase.recoveryReady, gpu.driver)
            previousDeviceDiagnostic = {}
            } catch (error) {
              observation.end(deviceLifecyclePhase.recoveryFailed)
              const reason = `${backend}: ${error instanceof Error ? error.message : String(error)}`
              if (!/device lost|has been lost|设备已丢失|上下文已丢失|WebGL 2 不可用|WebGL 离屏缓冲创建失败/i.test(reason)) unavailable.set(backend, reason)
              throw error
            }
          }
          if ((livePreview || tileViewport) && !previewCurrent()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
          const poseDriver = gpu.driver
          const registerPoseSlot = (slot: number | undefined, gestureBlurPixels: number, canvasOwner?: object) => {
            if(channel==='interaction'&&retainInteraction&&laneState.interactionDocument&&slot&&interactionWindow&&
                !scene!.resolve&&!scene!.presentation&&import.meta.env.VITE_DESIGN_WORKER_POSES!=='0'){
              // Cached coverage is reused only for integer device-pixel moves.
              // Fractional poses request a fresh capture through the normal rebase
              // path; warming their former bilinear approximation is unnecessary.
              let origins=capturePoseOrigins(scene!,interactionSelection||[])
              if (origins && firstMovedCapture && interactionSelection?.length === 1) {
                // The first raster already moved the leaf. Subsequent swept
                // windows still measure travel from the settled canvas pose.
                const id = interactionSelection[0]
                const source = lanes.get('canvas').synchronizedInteractionDocument
                const base = source?.id === laneState.interactionDocument.id ? source.nodes[id]?.transform : undefined
                const origin = origins.get(id)
                const delta = base && previewTranslationDelta(scene!,id,base)
                if (origin && delta) origins = new Map([[id,[origin[0]+delta[0],origin[1]+delta[1]] as const]])
              }
              if(origins){
                if(poseSession){poseSession.controller.abort();frozenOverlayPoses.freeze(poseDriver,poseSession.slot,poseSession.scene,poseSession.renderedRoot)}
                const softEffectPreview = scene!.gestureSoftEffects
                scene!.gestureSoftEffects = gestureBlurPixels > 0
                const clippedBoard = interactionClippedBoard === true && executionPolicy?.desktopDisplay === true && backend === 'webgpu' &&
                  renderOptions.rasterProfile === 'analytic' && interactionNative === true &&
                  !interactionAffine && !interactionLocalFootprint && interactionSelection?.length === 1
                const vectorId = interactionSelection?.length === 1 ? interactionSelection[0] : undefined
                const vector = vectorId && laneState.interactionDocument.nodes[vectorId]
                const vectorTranslationBasis = import.meta.env.VITE_DESIGN_CANONICAL_VECTOR_CAPTURE_BASIS !== '0' &&
                  boundedAnalyticLeaf && !interactionAffine && renderOptions.view.zoom < 2 &&
                  vectorId && vector && (vector.kind === 'vector' ||
                    (import.meta.env.VITE_DESIGN_NATIVE_TEXT_DIRECT_PREPARATION !== '0' && vector.kind === 'text'))
                  ? captureTranslationBasis(scene!,vectorId,vector.transform) : undefined
                poseSession={pageId:renderOptions.pageId,canvasOwner,controller:new AbortController(),slot,document:laneState.interactionDocument,baseDocument:laneState.interactionDocument,origins,clippedBoard,
                vectorTranslationBasis,
                affineContentRoot: MOTION_AFFINE_PREVIEW && interactionNative
                  ? affineContentRoot(laneState.interactionDocument, renderOptions.pageId, interactionSelection ?? []) : undefined,
                affineContentRoots: MOTION_AFFINE_PREVIEW && interactionNative
                  ? affineContentRoots(laneState.interactionDocument, renderOptions.pageId, interactionSelection ?? []) : undefined,
                retainedBoardStandby:interactionRetainedBoardStandby === true,
                firstInputWithoutCache:import.meta.env.VITE_DESIGN_FIRST_INPUT_NATIVE_RASTER !== '0' && interactionColdBootstrap === true,
                baseFill:interactionBaseFill,softEffectPreview,scene:scene!,
                poseLeafBaseCurves:scene!.curves instanceof Float32Array && scene!.curves.buffer instanceof ArrayBuffer
                  ? (scene!.curves as Float32Array<ArrayBuffer>) : undefined,
                native:interactionNative===true,affine:interactionAffine===true,window:interactionWindow,fixedWindow:interactionWindowFixed===true,options,terminalOptions,stopped:false,
                boundedLeaf:boundedAnalyticLeaf,
                 patch:boundedAnalyticLeaf && interactionSelection?.length === 1 &&
                    laneState.interactionDocument.nodes[interactionSelection[0]]?.kind === 'text' &&
                    import.meta.env.VITE_DESIGN_NATIVE_TEXT_DIRECT_PREPARATION === '0' ? undefined :
                   interactionNative||import.meta.env.VITE_DESIGN_POSE_PATCHES!=='0'?TranslationPatchSession.create(scene!,laneState.interactionDocument,interactionSelection||[],interactionNative===true)||undefined:undefined}
              }
            }
            return !!slot && poseSession?.slot===slot
          }
          prepareDisplay(!request.png && !request.readback)
          const localBootstrap = import.meta.env.VITE_DESIGN_ANALYTIC_POSE_DEMAND !== '0' && executionPolicy.desktopDisplay &&
            channel === 'interaction' && scene!.nativeInteraction && scene!.interactionLocalFootprint &&
            !interactionAffine && !!renderOptions.captureViewport && interactionSelection?.length === 1 &&
            isInnerShadowFill(laneState.interactionDocument?.nodes[interactionSelection[0]])
          const clippedBootstrap = desktopClippedViewportReuse(executionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_BOOTSTRAP) &&
              interactionClippedIdleCapture === true && interactionClippedBoard === true && interactionWindowFixed === true &&
              interactionNative === true && !interactionAffine && !interactionLocalFootprint
          const firstMovedCapture = import.meta.env.VITE_DESIGN_COLD_FIRST_MOVED_CAPTURE !== '0' &&
            localBootstrap && interactionFirstMovedCapture === true && boundedAnalyticLeaf &&
            !scene!.gestureSoftEffects && !scene!.softwareRaster && !scene!.colorManagement &&
            !previewDisplayFilters && !canvasMath && !canvasImageSource && !canvasMaterialSource && !canvasTentRadius
          if ((localBootstrap && !interactionLocalIdleCapture && !firstMovedCapture || clippedBootstrap) && channel==='interaction' && backend==='webgpu' &&
              renderOptions.rasterProfile==='analytic' && !request.readback && !request.png && !exportFormat &&
              !scene!.gestureSoftEffects && !scene!.softwareRaster && !scene!.colorManagement &&
              !previewDisplayFilters && !canvasMath && !canvasImageSource && !canvasMaterialSource && !canvasTentRadius &&
              scene!.output && (interactionRetainedBoardStandby ? gpu.driver.reserveRetainedPoseSlot : gpu.driver.snapshotExactClippedViewport)) {
            const source=lanes.get('canvas')
            const synced = source.synchronizedInteractionDocument
            const authored = laneState.interactionDocument
            const sameSource = synced && authored && !source.deferredInteractionDocument &&
              (synced === authored || (interactionRetainedBoardStandby || localBootstrap) && equalValue(synced, authored))
            const owner = sameSource ? (await source.enginePromise)?.contentIdentity : undefined
            let slot:number|undefined
            if (owner && previewCurrent() && source.synchronizedInteractionDocument === synced && !source.deferredInteractionDocument) {
              try {
                if (interactionRetainedBoardStandby) {
                  // Only geometry is prepared. The handle owns the lease;
                  // its texture is never sampled or submitted for display.
                  if (displayFrame && nativeClippedViewport(scene!, displayFrame))
                    slot = gpu.driver.reserveRetainedPoseSlot?.(scene!.output.w, scene!.output.h)
                } else {
                  slot = gpu.driver.snapshotExactClippedViewport?.(owner,
                    pixelSourceContract({...renderOptions,checkerboard:false,gpuPageBackground:true}),scene!.view,scene!.output,localBootstrap)
                }
              }
              catch(error){if(!isDisplayBudgetError(error))throw error}
            }
            if (slot) {
              if (registerPoseSlot(slot,0,localBootstrap ? owner : undefined)) {
                self.postMessage({id:request.id,gpuTile:slot,backend,compileMs,loadMs,graphMs:0,finishMs:0,
                  compileCacheHit,milliseconds:performance.now()-start,residentInteraction:true,residentAttached:true,
                  previewLane:'whole-scene',documentForks:kernel.documentForks,backgroundLinear:scene!.colors?.[scene!.background]})
                return
              }
              gpu.driver.releasePresented?.([slot])
            }
          }
          // A first-input bootstrap may borrow only existing exact pixels.
          // Claiming this lease must never enqueue another authored raster.
          if (interactionColdBootstrap) throw Error('LOCAL_BOOTSTRAP_UNAVAILABLE')
          if (interactionRetainedBoardStandby) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
          // First input and Windows backdrop warmup must not block release on speculative cache fills.
          if (firstMovedCapture || warmBackdrop && scene?.nativeInteraction && executionPolicy.desktopDisplay) scene!.skipInteractionCacheFill = true
          await hydrateImages(scene!)
          const previewReadback = !!(request.png || request.readback || (!!color && !gpu.driver.hdr && !((retainInteraction || displayCanvas) && backend === 'webgpu')))
          // Let the control channel retire a released transform before the GPU draw.
          if (rotatingPreview && !previewReadback && packetWait) await yieldPreviewTask()
          const canvasOwner=retainInteraction && (scene!.interactionLocalFootprint ||
            (scene!.nativeInteraction && renderOptions.rasterProfile==='analytic' && !!renderOptions.captureViewport))
            ? (await lanes.get('canvas').enginePromise)?.contentIdentity : undefined
          if (retainInteraction && !previewCurrent()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
          gpu?.setDisplayFrequencyHz?.(hostTiming.hz)
          const t = performance.now(),
            result = await failureAttempt(12, () => gpu!.render(scene!, previewReadback, true, (livePreview || tileViewport) ? previewCurrent : undefined,
              (livePreview||tileViewport)?draws=>reportWorkProgress(2,draws):undefined,displayBackpressure))
          const renderMs = performance.now() - t
          if ((livePreview || tileViewport) && !previewCurrent()) {
            result.bitmap?.close()
            if (result.gpuTile) gpu.driver.releasePresented?.([result.gpuTile])
            throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
          }
          const rgba =
            result.straightRgba ??
            (result.linear
              ? color
                ? color_encode_rgba8(result.linear, settingsJson)
                : encode_float_rgba8(result.linear)
              : result.rgba
                ? straightAlpha(result.rgba, !!scene?.softwareRaster)
                : undefined)
          const bytes = request.png
            ? result.linear && color
              ? color_encode_png(
                  request.options.width,
                  request.options.height,
                  result.linear,
                  settingsJson,
                  JSON.stringify(request.options.colorOutput || { space: 'srgb', toneMap: 'clip' }),
                )
              : encode_png_rgba(request.options.width, request.options.height, rgba!)
            : rgba
          if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_TRACE_PASSES === 'final')
            console.debug(
              'DESIGN_PASS',
              JSON.stringify({
                backend,
                encoded: true,
                float: result.linear ? Array.from(result.linear.slice(0, 8)) : undefined,
                rgba: rgba ? Array.from(rgba.slice(0, 8)) : undefined,
              }),
            )
          if (request.png) result.bitmap?.close()
          registerPoseSlot(result.gpuTile,result.gestureBlurPixels,canvasOwner)
          const bitmap = request.png ? undefined : result.bitmap
          const transfer: Transferable[] = []
          if (bytes) transfer.push(bytes.buffer)
          if (result.linear && color) transfer.push(result.linear.buffer)
          if (bitmap) transfer.push(bitmap)
          self.postMessage(
            {
              id: request.id,
              gpuTile: result.gpuTile,
              previewLane: livePreview ? 'whole-scene' : undefined,
              previewReadback: livePreview ? previewReadback : undefined,
              residentAttached: !!displayCanvas,
              residentInteraction:poseSession?.slot===result.gpuTile&&!!result.gpuTile,
              documentForks:kernel.documentForks,
              backgroundLinear:scene!.colors?.[scene!.background],
              bitmap,
              bitmapExtended: !!color && !!gpu.driver.hdr,
              buffer: bytes?.buffer,
              linearBuffer: color ? result.linear?.buffer : undefined,
              colorManagement: color,
              intermediateFormat: gpu.driver.managed ? 'rgba32float' : 'rgba8unorm',
              backend,
              drawCalls: result.drawCalls,
              commandSubmissions: result.commandSubmissions,
              geometryUploadBytes: result.geometryUploadBytes,
              uniformUploadBytes: result.uniformUploadBytes,
              solidUploadBytes: result.solidUploadBytes,
              triangles: result.triangles,
              description: result.description,
              compileMs,
              compileCacheHit,
              retainedGroupHits: result.retainedGroupHits,
              pairedFilterPasses: result.pairedFilterPasses,
              variableFilterPasses: result.variableFilterPasses,
              displayTentRadiusPasses: result.displayTentRadiusPasses,
              displayTentRadiusPixels: result.displayTentRadiusPixels,
              displayMath: gpu.driver.displayMath === true,
              imageAxisFields: result.imageAxisFields,
              imageFieldBytes: result.imageFieldBytes,
              retainedGroupBytes: result.retainedGroupBytes,
              loadMs,
              graphMs: result.graphMs,
              finishMs: result.finishMs,
              checkpointMs: result.checkpointMs,
              solidBinDispatches: result.solidBinDispatches,
              solidBinNodes: result.solidBinNodes,
              passPixels: result.passPixels,
              workingTextureBytes: result.workingTextureBytes,
              maskHits: result.maskHits,
              maskRasterizations: result.maskRasterizations,
              effectLayers: result.effectLayers,
              hybridEffects: result.hybridEffects,
              materialFieldHits: result.materialFieldHits,
              materialFieldBuilds: result.materialFieldBuilds,
              materialFieldBuildMs: result.materialFieldBuildMs,
              materialFieldUploadBytes: result.materialFieldUploadBytes,
              backdropReads: result.backdropReads,
              renderMs,
              milliseconds: performance.now() - start,
              reason: [...failures.values()].join('; '),
              stats: {
                effectLayers: result.effectLayers,
              hybridEffects: result.hybridEffects,
              materialFieldHits: result.materialFieldHits,
              materialFieldBuilds: result.materialFieldBuilds,
              materialFieldBuildMs: result.materialFieldBuildMs,
              materialFieldUploadBytes: result.materialFieldUploadBytes,
                backdropReads: result.backdropReads,
                nodes: sceneNodeCount(scene!.nodes),
                culled: 0,
                pathSegments: result.triangles,
                shadedPixels: 0,
                peakLayerPixels: result.peakTextureBytes / (gpu.driver.managed ? 16 : 4),
                allocatedLayerPixels: result.textureBytes / (gpu.driver.managed ? 16 : 4),
              },
            },
            { transfer },
          )
          return
        } catch (error) {
          if (isPreviewCancelledError(error)) throw error
          if (clippedCommitDisplay && backend === 'webgpu' && tileViewport?.length &&
              await recoverPreviewBudget(error, gpu, invalidateTileCache)) throw error
          if (canvasSequentialDisplay) {
            if (isKernelErrorCode(error, KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED)) throw error
            if (isRecoverablePreviewBudget(error, gpu?.driver.lost) || isFloatImageBudgetError(error)) {
              if (gpu && isRecoverablePreviewBudget(error, gpu.driver.lost)) await recoverPreviewBudget(error, gpu, invalidateTileCache)
              throw Error(KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED, { cause: error })
            }
            throw error
          }
          if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_TRACE_PASSES === 'tile')
            console.debug('DESIGN_RENDER_FAILURE ' + JSON.stringify({backend,error:String(error),tile:tileViewport}))
          // Display-cache pressure belongs to the surface owner. Destroying
          // this device would also destroy the last visible frame's textures.
          if (isDisplayBudgetError(error) || isFloatImageBudgetError(error)) throw error
          // Optional navigation/interaction captures share the displayed
          // device. Allocation rejection must retire only their failed encoder
          // and scratch, rather than erasing the last complete viewport.
          const previewBudget = isRecoverablePreviewBudget(error, gpu?.driver.lost)
          let preservedPreview = false
          if (!tileViewport && (livePreview || renderOptions.captureViewport)) {
            const observation = beginDeviceRecovery(gpu?.driver, 3, diagnosticRequestId)
            try {
              preservedPreview = await failureAttempt(11, () => recoverPreviewBudget(error, gpu, invalidateTileCache))
              observation.end(preservedPreview ? deviceLifecyclePhase.recoveryReady : deviceLifecyclePhase.recoveryNotHandled, preservedPreview ? gpu?.driver : undefined)
            } catch (recoveryError) { noteRetiredDevice(gpu); gpu = undefined; observation.end(deviceLifecyclePhase.recoveryFailed); throw recoveryError }
          }
          if (regionalInterval && previewBudget && preservedPreview && !executionPolicy.hdrCompositing &&
              !renderOptions.pixelPreview && renderOptions.width * renderOptions.height <= 8_388_608) {
            try {
              await synchronizeDeferred()
              const tiledOptions = { ...renderOptions }
              delete tiledOptions.captureViewport
              const result = await renderTiledPreview(
                kernel,
                tiledOptions,
                backend,
                color,
                settingsJson,
                TILE_SIDE, undefined, undefined, false, undefined, previewPresentOnly, previewDisplayFilters, canvasMath, undefined, previewCurrent, hydrateImages, undefined, canvasImageSource, boundedDisplayLimit, canvasMaterialSource, canvasTentRadius, undefined, displayBackpressure, false, false, packetWait?.controller.signal,
              )
              self.postMessage(
                { id: request.id, ...result, loadMs, previewLane: 'regional-fallback', previewReadback: !result.bitmap && !result.gpuTile, residentAttached: !!displayCanvas },
                {
                  transfer: [result.buffer, ...(result.linearBuffer ? [result.linearBuffer] : []), ...(result.bitmap ? [result.bitmap] : [])],
                },
              )
              return
            } catch (tileError) {
              if (!isRecoverablePreviewBudget(tileError)) throw tileError
              throw renderErrorWithBudget(tileError, 'PREVIEW_BUDGET: Regional interaction tile exceeds GPU working memory')
            }
          }
          if (preservedPreview && (renderOptions.captureViewport || _retainInteractionGraph ||
              !previewTileFallback || tiledPreviewMode)) {
            throw renderErrorWithBudget(error, `PREVIEW_BUDGET: ${String(error)}`)
          }
          if (tileViewport) {
            if (gpu?.driver.lost || /上下文已丢失|CONTEXT_LOST_WEBGL/i.test(String(error))) { noteRetiredDevice(gpu); invalidateTileCache(); gpu?.dispose(); gpu = undefined; unavailable.clear() }
            if (
              backend === 'webgpu' &&
              preference === 'auto' &&
              !String(error).includes('Invalid tile request')
            ) {
              noteRetiredDevice(gpu)
              invalidateTileCache()
              gpu?.dispose()
              gpu = undefined
              failures.set(backend, String(error))
              continue
            }
            if (preference === 'auto' && !String(error).includes('Invalid tile request'))
              throw renderErrorWithBudget(error, `PREVIEW_CPU_FALLBACK: ${String(error)}`)
            throw error
          }
          if (!preservedPreview) {
            noteRetiredDevice(gpu)
            invalidateTileCache()
            gpu?.dispose()
            gpu = undefined
          }
          const message = `${backend}: ${error instanceof Error ? error.message : String(error)}`
          if ((livePreview || previewTileFallback) && previewBudget) {
            if (!previewTileFallback || tiledPreviewMode)
              throw renderErrorWithBudget(error, `PREVIEW_BUDGET: ${message}`)
            tiledPreviewMode = true
            try {
              await synchronizeDeferred()
              const result = await renderTiledPreview(
                kernel,
                renderOptions,
                backend,
                color,
                settingsJson,
                256, undefined, undefined, false, undefined, previewPresentOnly, previewDisplayFilters, canvasMath, undefined, previewCurrent, hydrateImages, undefined, canvasImageSource, boundedDisplayLimit, canvasMaterialSource, canvasTentRadius, undefined, displayBackpressure,
              )
              self.postMessage(
                { id: request.id, ...result, loadMs, previewLane: 'regional-fallback', previewReadback: !result.bitmap && !result.gpuTile, residentAttached: !!displayCanvas },
                {
                  transfer: [result.buffer, ...(result.linearBuffer ? [result.linearBuffer] : []), ...(result.bitmap ? [result.bitmap] : [])],
                },
              )
              return
            } catch (tileError) {
              if (String(tileError).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) throw tileError
              throw renderErrorWithBudget(tileError, `PREVIEW_BUDGET: ${String(tileError)}`)
            }
          }
          if (displayCanvas || preference !== 'auto') throw renderErrorWithBudget(error, message)
          failures.set(backend, message)
        }
      }
      if (preference !== 'auto' && preference !== 'cpu' && !executionPolicy.cpuOnly)
        throw new Error(failures.get(preference) || `${preference}: GPU unavailable`)
      // CPU has no GPU candidate. A source overview must paint screen tiles,
      // not one viewport-sized composite, and an empty tile list is only the
      // snapshot admission that precedes those tiles.
      if ((executionPolicy.cpuOnly || preference === 'cpu') && Array.isArray(tileViewport) && !request.png && !request.readback) {
        if (tileViewport.length > 256) throw new Error('Invalid tile request')
        if (tileViewport.length === 0 && request.sourceSnapshot !== undefined) {
          self.postMessage({
            id: request.id,
            backend: 'cpu',
            buffer: new ArrayBuffer(0),
            milliseconds: performance.now() - start,
            drawCalls: 0,
            triangles: 0,
            compileMs: 0,
            renderMs: 0,
            reason: 'cpu-source-admission',
          })
          return
        }
        if (tileViewport.length > 0) {
          await synchronizeDeferred()
          const tileStarted = performance.now()
          for (let index = 0; index < tileViewport.length; index++) {
            if (admitAction(liveChoice(false)) === 'cancel') throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
            const tile = tileViewport[index]
            if (!tile || typeof tile.key !== 'string' || tile.key.length > 256 ||
                ![tile.x, tile.y, tile.width, tile.height].every(Number.isSafeInteger) ||
                tile.width < 1 || tile.height < 1 || tile.width > 8192 || tile.height > 8192 ||
                !Number.isFinite(tile.zoom) || tile.zoom <= 0 || tile.zoom > MAX_CANVAS_RASTER_SCALE)
              throw new Error('Invalid tile request')
            const {bytes,width,height,divisor,reason} = await sampleCpuTile(cpuTileFrameOptions(renderOptions,tile),
              options=>kernel.render_cpu_frame(JSON.stringify(options), undefined, packetWait?.controller.signal),
              ()=>admitAction(liveChoice(false)) !== 'cancel',
              !!request.sourceSnapshot && renderIntent==='preview' && !exportFormat && !renderOptions.exportRegion &&
                !renderOptions.pixelPreview && !executionPolicy.hdrCompositing)
            let bitmap: ImageBitmap | undefined
            if (divisor && typeof createImageBitmap === 'function') try {
              bitmap = await createImageBitmap(rgba8ImageData(bytes, width, height))
            } catch { bitmap = undefined }
            if (admitAction(liveChoice(false)) === 'cancel') {
              bitmap?.close()
              throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
            }
            const transfer: Transferable[] = []
            let buffer: ArrayBuffer | undefined
            if (bitmap) transfer.push(bitmap)
            else {
              buffer = ownedTileBuffer(bytes)
              transfer.push(buffer)
            }
            self.postMessage({
              id: request.id,
              tile: {
                ...tile,
                backend: 'cpu',
                description: divisor===1 ? 'cpu tile' : 'cpu navigation preview',
                cpuDivisor:divisor,
                reason,
                cached: false,
                milliseconds: 0,
                compileMs: 0,
                graphMs: 0,
                finishMs: 0,
                checkpointMs: 0,
              },
              ...(buffer ? { buffer } : {}),
              tileBitmap: bitmap,
            }, { transfer })
            await yieldPreviewTask()
          }
          self.postMessage({
            id: request.id,
            backend: 'cpu',
            buffer: new ArrayBuffer(0),
            milliseconds: performance.now() - start,
            renderMs: performance.now() - tileStarted,
            drawCalls: 0,
            triangles: 0,
            compileMs: 0,
            previewTiles: tileViewport.length,
            reason: 'cpu-tiles',
          })
          return
        }
      }
      rendererCode=1; const t = performance.now()
      await synchronizeDeferred()
      if (!request.png && !request.readback && livePreview) reportWorkProgress(1)
      // PNG uses the standalone CPU API, including tagged 16-bit color output.
      // Do not materialize and transfer an unused full linear framebuffer.
      const linear = color && !request.png && (request.readback || executionPolicy.hdrCompositing)
        ? await kernel.render_linear(options) : undefined
      let bytes = request.png
        ? request.options.exportRegion
          ? await kernel.render_region_png(
              JSON.stringify({
                pageId: request.options.pageId,
                ...request.options.exportRegion,
                rasterProfile: request.options.rasterProfile,
                colorOutput: request.options.colorOutput,
              }),
            )
          : color
            ? await kernel.render_color_png(
                options,
                JSON.stringify(request.options.colorOutput || { space: 'srgb', toneMap: 'clip' }),
              )
            : await kernel.render_png(options)
        : linear
          ? color_encode_rgba8(linear, settingsJson)
          : await kernel.render_cpu_frame(options, paintDamage, packetWait?.controller.signal)
      // Record the actual raster dimensions before any alternate encoder
      // consumes the tagged PNG. The original plan still governs admission.
      const header = request.png && request.options.exportRegion?.trimTransparentPixels
        ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : undefined
      const exportSize = header && { width: header.getUint32(16), height: header.getUint32(20) }
      if (request.png && exportFormat) {
        const exportScale = request.options.exportRegion?.scale ?? request.options.view.zoom
        bytes = typeof request.options.exportQuality === 'number'
          ? transcode_export_png_with_quality(bytes, exportFormat, exportScale, request.options.exportQuality)
          : transcode_export_png(bytes, exportFormat, exportScale)
      }
      // Color encoding above is CPU sRGB SDR (clip). Explicit readback keeps
      // the original float buffer even when GPU presentation is disabled.
      const displayLinear = request.readback || (executionPolicy.hdrCompositing && allowsColorPresentation(executionPolicy, preference!))
        ? linear : undefined
      // Snapshot in the producing worker. Structured cloning the immutable Blob
      // keeps the full PNG ArrayBuffer out of the editor's heap on each page.
      const pngBlob = exportPngBlob === true && request.png && !request.readback && !exportFormat && renderOptions.exportRegion
        ? new Blob([ownedTileBuffer(bytes)], { type: 'image/png' }) : undefined
      if (pngBlob) bytes = new Uint8Array(0) // Keep the byte field for the common KernelResult transport.
      const transfer: Transferable[] = [bytes.buffer]
      if (displayLinear) transfer.push(displayLinear.buffer)
      self.postMessage(
        {
          id: request.id,
          buffer: bytes.buffer,
          exportSize,
          linearBuffer: displayLinear?.buffer,
          colorManagement: color,
          intermediateFormat: color ? 'rgba32float' : 'rgba8unorm',
          stats: JSON.parse(await kernel.stats()),
          milliseconds: performance.now() - start,
          ...(pngBlob ? { pngBlob } : {}),
          backend: 'cpu', drawCalls: 0, triangles: 0,
          compileMs, renderMs: performance.now() - t,
          reason: [...failures.values()].join('; '),
        },
        { transfer },
      )
    } catch (error) {
      diagnosticFailed=true
      const fields={...renderFailureFields(error),...failureAttempts?.fields(),backendCode:preparation?.diagnosticBackendCode ?? 0,
        rendererCode,channel:channel==='interaction'?1:0,documentRevision:request.documentRevision ?? laneState.loadedRevision ?? 0,generation,fillGeneration}
      terminalDiagnostics.record('error',{...fields,requestId:request.id,reasonCode:fields.failureCategory===1?5:1,superseded:generation!==previewGenerations[channel]})
      terminalDiagnostics.flush()
      self.postMessage({id:request.id,...renderFailureEnvelope(error),...fields})
    } finally {
      const overlappedPrepared = bitmapCommit?.prepared ?? canvasCommit?.prepared
      if (overlappedPrepared && !bitmapCommitInstalled) {
        const prepared = await overlappedPrepared
        if (prepared?.damage.status === 'fulfilled') {
          // A valid ordered mutation can finish before an unexpected render
          // failure. Require a fresh snapshot before this lane accepts a delta.
          const canvas = lanes.get('canvas')
          canvas.loadedRevision = -1
          canvas.loadedDocument = ''
          canvas.authoredSnapshot = undefined
          canvas.interactionDocument = canvas.synchronizedInteractionDocument = undefined
          canvas.compiledScene = undefined
          synchronizedAuthored.delete('canvas')
        }
      }
      if (pendingBitmapCommit?.id === request.id) pendingBitmapCommit = undefined
      if (pendingCanvasCommit?.id === request.id) pendingCanvasCommit = undefined
      if (heldBitmapViewport?.commit.id === request.id && !heldBitmapViewport?.published) resumeBitmapViewport()
      if (heldCanvasViewport?.commitId === request.id) releaseHeldCanvasViewport(true)
      if (packetWait) packetWaits.delete(packetWait)
      terminalDiagnostics.record('queue-end',{requestId:request.id,durationMs:performance.now()-diagnosticStarted,resourceEpoch:gpu?.driver.resourceEpoch,completedResourceEpoch:gpu?.driver.completedResourceEpoch})
      if(terminalDiagnostics.enabled) for(const pass of gpu?.driver.stats?.().passTimings?.slice(0,16)||[]) terminalDiagnostics.record('filter',pass)
      const recovered=failureAttempts?.fields()
      if (!diagnosticFailed && recovered?.failureAttempts) {
        terminalDiagnostics.record('failure-summary',{...recovered,requestId:request.id,recovered:true,rendererCode,
          backendCode:preparation?.diagnosticBackendCode ?? 0,channel:channel==='interaction'?1:0,generation,fillGeneration})
        terminalDiagnostics.flush()
      }
      diagnosticFailureAttempts=previousFailureAttempts
      diagnosticRequestId=previousDiagnosticRequestId
    }
  }, channel === 'interaction' ? 1 : 0)
}

/** Render a bounded GPU region. Display-only WebGPU tiles transfer a bitmap;
 * readback and budget-split paths assemble the same requested region. */
async function renderTiledPreview(
  kernel: RenderKernel,
  options: KernelOptions,
  backend: 'webgpu' | 'webgl2',
  color: ColorSettings | undefined,
  settingsJson: string,
  tileSide = 256,
  crop?: { x: number; y: number; width: number; height: number },
  preparedScene?: GpuScene,
  forceFirstTileBudgetFailure = false,
  prepareViewport?: { x: number; y: number; w: number; h: number },
  presentOnly = false,
  canvasDisplayFilters = false,
  canvasMath = false,
  onRegionComplete?: () => void,
  isCurrent?: () => boolean,
  hydrateImages: HydrateSceneImages = sceneImageHydration(kernel, isCurrent ?? (() => true)),
  filterBatchLease?: object,
  canvasImageSource = false,
  boundedDisplayLimit?: number,
  canvasMaterialSource = false,
  canvasTentRadius = false,
  onEncodingProgress?: (drawCalls:number)=>void,
  displayBackpressure: boolean | 'coverage' = false,
  sourceDetailTile=false,
  sourceImageDisplay=false,
  abortSignal?: AbortSignal,
  { singlePassResidentOnly = false, wholeCompileFailure, readback = false }: { singlePassResidentOnly?: boolean; wholeCompileFailure?: unknown; readback?: boolean } = {},
) {
  const regionChannel=activeLane
  const tileCost = createTileCostDiagnostics(terminalDiagnostics.enabled)
  const checkCurrent = () => {
    if (isCurrent && !isCurrent()) throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
  }
  const checkpoint = isCurrent ? async () => {
    checkCurrent()
    // Let cancel-preview/cancel-tile-fill messages reach this worker between
    // completed subdivision attempts, without yielding renderer ownership.
    await yieldPreviewTask()
    checkCurrent()
  } : undefined
  checkCurrent()
  const { createGpu, straightAlpha } = await import('./gpu/factory')
  const { renderPreviewTiles, renderBitmapPreviewTiles } = await import('./preview-tiles')
  let hybridEffects = 0, materialFieldHits = 0, materialFieldBuilds = 0, materialFieldBuildMs = 0, materialFieldUploadBytes = 0
  let displayTentRadiusPasses = 0, displayTentRadiusPixels = 0
  let wholeFilterAxes = 0, opaqueTentPasses = 0, imageXTableBuilds = 0, imageXTablePixels = 0, imageXTableBytes = 0
  let staticImageBlurEligible = 0, staticImageBlurHits = 0, staticImageBlurPixels = 0, staticImageBlurBytes = 0, staticImageBlurEntries = 0
  let horizontalFilterHits = 0, horizontalFilterPixels = 0, horizontalFilterRows = 0
  let variableFilterPasses = 0, retainedPrefixHits = 0, linearAssembly: boolean | undefined
  const managedOutput = !!(executionPolicy?.hdrCompositing && color)
  const admissionKey=JSON.stringify(activeLane) + "/" + JSON.stringify([laneState.documentGeneration,laneState.resourceGeneration,options.pageId,options.view.zoom,
    options.rasterProfile,options.interactiveEffects,backend,managedOutput,canvasDisplayFilters,boundedDisplayLimit,canvasMaterialSource,canvasMath,canvasTentRadius,referenceGpu,
    !!preparedScene?.zoomFocusNode,crop?[crop.x,crop.y,crop.width,crop.height]:null])
  // A successful crop has no sizing information to retain. Frequent camera
  // changes must not evict the learned split for a genuinely oversized crop.
  const admission = regionAdmissions.get(admissionKey) ?? new PreviewAdmission(failed => {
    if (abortSignal?.aborted || isCurrent?.() === false || regionAdmissions.has(admissionKey)) return
    regionAdmissions.set(admissionKey, failed)
    if (regionAdmissions.size > 64) regionAdmissions.delete(regionAdmissions.keys().next().value!)
  })
  const start = performance.now(), nodeTally = createSceneNodeTally()
  let compileMs = 0,
    graphMs = 0,
    finishMs = 0,
    checkpointMs = 0,
    solidBinDispatches = 0,
    solidBinNodes = 0,
    drawCalls = 0,
    triangles = 0,
    workingTextureBytes = 0,
    peakTextureBytes = 0,
    finishTransientBytes = 0,
    floatingFrame = false,
    description = backend as string,
    injectedBudgetFailures = 0
  // GPU-present fast path (no readback): a whole-tile SDR WebGPU render can
  // go straight from the driver's presentation canvas to a transferred
  // bitmap — copyTextureToBuffer/mapAsync never run for the display path.
  // HDR payloads, pixel-preview and dev fault-injection cases keep
  // the byte path below. SDR managed scenes encode display color on GPU. ExactTileCache certification requires bytes, so
  // presented tiles are not stored: the surface's resident map is the display
  // cache and bucket keys make re-render misses rare. Budget or capability
  // failures fall back to the byte path, whose recursive split handles them.
  let presented: ImageBitmap | undefined, residentTile: number | undefined
  let presentationFailure = ''
  if (
    presentOnly && preparedScene && backend === 'webgpu' && !managedOutput && crop &&
    !options.pixelPreview && tileSide >= Math.max(crop.width, crop.height) &&
    !(import.meta.env.DEV && forceFirstTileBudgetFailure) && (singlePassResidentOnly || !admission.shouldSplit(crop)) &&
    !sourceBandDefersWholePresent(sourceImageDisplay, crop.width, crop.height)
  ) {
    if (preparedScene.progressiveBlurRepair?.prepared) checkCurrent()
    else await checkpoint?.()
    const scene = preparedScene
    preparedScene = undefined
    scene.filterBatchLease = filterBatchLease
    scene.floatCompositing = requiresFloatCompositing(executionPolicy!, scene)
    const displayMath = canvasMath && backend === 'webgpu' && scene.floatCompositing && !scene.softwareRaster
    scene.displayFilters = canvasDisplayFilters || (options.interactiveEffects === true && !executionPolicy?.desktopFullMath)
    scene.displayFilterRadiusLimit = boundedDisplayLimit
    scene.displayImageSource = canvasImageSource
    scene.displayMaterialSource = canvasMaterialSource
    stampDisplayTentRadius(scene, canvasTentRadius, backend)
    {
      try {
        if (gpu && (gpu.driver.lost || gpu.driver.name !== backend || !!gpu.driver.managed !== scene.floatCompositing || !!gpu.driver.displayMath !== displayMath)) {
          noteRetiredDevice(gpu)
          invalidateTileCache()
          gpu.dispose()
          gpu = undefined
        }
        if (!gpu) {
          const observation = beginDeviceRecovery(undefined, 1, diagnosticRequestId, previousDeviceDiagnostic)
          try {
            announceGpuBuild()
            gpu = await createGpu(
              backend,
              !referenceGpu,
              solidBatchGpu,
              color,
              managedImageLoader,
              managedOutput,
              scene.floatCompositing,
              !!executionPolicy?.imageMips,
              !!executionPolicy?.imageAtlas,
              displayMath,
              executionPolicy?.gpuWorkingBudgetMiB,
              executionPolicy?.displayDither === true,
              executionPolicy?.gpuAdapterPreference,
            )
            observation.end(deviceLifecyclePhase.recoveryReady, gpu.driver)
            previousDeviceDiagnostic = {}
          } catch (error) { observation.end(deviceLifecyclePhase.recoveryFailed); throw error }
        }
        if (gpu.driver.name !== 'webgpu') throw new Error('present fast path unavailable')
        checkCurrent()
        await hydrateImages(scene, isCurrent)
        prepareDisplay()
        const result = await failureAttempt(12, () => gpu!.render(scene, false, true, isCurrent,onEncodingProgress,displayBackpressure))
        tileCost?.observe(scene, result)
        presented = result.bitmap
        residentTile = result.gpuTile
        checkCurrent()
        onRegionComplete?.()
        if (!result.bitmap && !result.gpuTile) throw new Error('present fast path unavailable')
        nodeTally.add(scene.nodes)
        description = result.description
        hybridEffects += result.hybridEffects
        materialFieldHits += result.materialFieldHits
        materialFieldBuilds += result.materialFieldBuilds
        materialFieldBuildMs += result.materialFieldBuildMs
        materialFieldUploadBytes += result.materialFieldUploadBytes
        horizontalFilterHits += result.horizontalFilterHits
        horizontalFilterPixels += result.horizontalFilterPixels
        horizontalFilterRows += result.horizontalFilterRows
        displayTentRadiusPasses += result.displayTentRadiusPasses ?? 0
        displayTentRadiusPixels += result.displayTentRadiusPixels ?? 0
        wholeFilterAxes += result.wholeFilterAxes
        opaqueTentPasses += result.opaqueTentPasses
        imageXTableBuilds += result.imageXTableBuilds
        imageXTablePixels += result.imageXTablePixels
        imageXTableBytes = Math.max(imageXTableBytes, result.imageXTableBytes)
        staticImageBlurEligible += result.staticImageBlurEligible
        staticImageBlurHits += result.staticImageBlurHits
        staticImageBlurPixels += result.staticImageBlurPixels
        staticImageBlurBytes = Math.max(staticImageBlurBytes, result.staticImageBlurBytes)
        staticImageBlurEntries = Math.max(staticImageBlurEntries, result.staticImageBlurEntries)
        drawCalls += result.drawCalls
        variableFilterPasses += result.variableFilterPasses
        retainedPrefixHits += result.retainedPrefixHits
        triangles += result.triangles
        graphMs += result.graphMs
        finishMs += result.finishMs
        checkpointMs += result.checkpointMs
        solidBinDispatches += result.solidBinDispatches
        solidBinNodes += result.solidBinNodes
        workingTextureBytes = Math.max(workingTextureBytes, result.workingTextureBytes)
        peakTextureBytes = Math.max(peakTextureBytes, result.peakTextureBytes)
        finishTransientBytes = Math.max(finishTransientBytes, result.finishTransientBytes ?? 0)
      } catch (error) {
        presented?.close()
        presented = undefined
        if (residentTile) gpu?.driver.releasePresented?.([residentTile])
        residentTile = undefined
        if (String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED) || isDisplayBudgetError(error)) throw error
        const deviceLost = gpu?.driver.lost || /device lost|GPU device|has been lost|设备已丢失|上下文已丢失/i.test(String(error))
        if (singlePassResidentOnly) {
          if (deviceLost) await recoverTileFailure(error)
          throw error
        }
        presentationFailure = `GPU bitmap presentation fallback: ${String(error)}`
        if (!String(error).includes('(PNG source window)')) admission.observe(error,crop)
        await recoverTileFailure(error)
        if (deviceLost) throw error
      }
    }
  }
  const bitmapAssembly = presentOnly && backend === 'webgpu' && !managedOutput && !options.pixelPreview && !options.transparent
  // A whole capture can exceed the ordinary tile limit. Subdivide its
  // recovery using admissible dimensions on the original screen lattice.
  const recoverySide = Math.min(tileSide, sourceImageDisplay ? TILE_SIDE + 2 : MAX_PREVIEW_TILE_SIDE)
  const width = crop?.width ?? options.width, height = crop?.height ?? options.height
  if (wholeCompileFailure !== undefined && crop) admission.observe(wholeCompileFailure, { x: 0, y: 0, width: crop.width, height: crop.height })
  if (wholeCompileFailure !== undefined && prepareWindowRetriable(wholeCompileFailure)) prepareViewport = undefined
  let skipFailedRegion = (recoverySide === tileSide || width <= recoverySide && height <= recoverySide) &&
    (wholeCompileFailure !== undefined || /GPU surface budget exceeded|GPU 表面内存预算超限|GPU 浮点图片内存预算超限|GPU 图片总内存预算超限|GPU 原图采样区域超出可用内存|Invalid GPU viewport/.test(presentationFailure) || isSamplingFieldBudget(presentationFailure))
  const rasterize = async (tile: import('./preview-tiles').PreviewTile) => {
      let bitmap: ImageBitmap | undefined
      let compiled = false
      try {
        checkCurrent()
        if (skipFailedRegion) {
          skipFailedRegion = false
          // The identical whole region has already exceeded the budget above.
          // Split it without compiling and executing the failed work twice.
          if(tile.width===crop?.width&&tile.height===crop?.height)
            throw wholeCompileFailure ?? new Error('GPU 表面内存预算超限 (previous whole-region attempt)')
        }
        // Explicit development fault injection exercises real sub-tile compilation,
        // GPU rendering and assembly; no replacement pixels are ever supplied.
        if (forceFirstTileBudgetFailure) {
          forceFirstTileBudgetFailure = false
          injectedBudgetFailures++
          preparedScene = undefined
          throw new Error('GPU 表面内存预算超限 (explicit first-attempt test injection)')
        }
        const t = performance.now()
        const prepared = tile.x === 0 && tile.y === 0 &&
          tile.width === crop?.width && tile.height === crop?.height ? preparedScene : undefined
        preparedScene = undefined
        const regionRect = { x: (crop?.x || 0) + tile.x, y: (crop?.y || 0) + tile.y, w: tile.width, h: tile.height }
        const compileRegion = async () => {
          const { captureViewport: _ignoredCaptureViewport, ...baseOptions } = options
          const regionOptions = { ...baseOptions, width: tile.width, height: tile.height,
          view: options.view, gpuViewport: regionRect,
          ...(prepareViewport ? { prepareViewport } : {}) }
          try { return await compilePacket(kernel,JSON.stringify(regionOptions),abortSignal) }
          catch(error){
            const allowed=scaleSpaceBlurDisplay({backend,channel:regionChannel,profile:options.rasterProfile,colorSpace:color?.documentSpace,
              displayOnly:presentOnly&&!managedOutput,regional:options.gpuGaussianRegions,hdr:executionPolicy?.hdrCompositing,
              pixelPreview:options.pixelPreview,animation:options.animation,exportRegion:options.exportRegion},
              {auto:import.meta.env.VITE_DESIGN_GAUSSIAN_AUTO,prefix:import.meta.env.VITE_DESIGN_GAUSSIAN_PREFIX,regions:import.meta.env.VITE_DESIGN_GAUSSIAN_REGIONS})
            if(!allowed||!blurBudgetRetryFailure(error))throw error
            checkCurrent()
            const allowSourceFilterRetry = import.meta.env.VITE_DESIGN_SOURCE_FILTER_LOD !== '0'
            return compilePacket(kernel,JSON.stringify({...regionOptions,gpuGaussianRegions:true,...(allowSourceFilterRetry?{gpuSourceFilterFields:true}:{}),gpuGaussianReduction:0}),abortSignal)
          }
        }
        let scene = prepared
        if (!scene) {
          let packet: ScenePacket
          try { packet = await compileRegion() }
          catch (error) {
            if (!prepareViewport || sameRect(prepareViewport, regionRect) || !prepareWindowRetriable(error)) throw error
            prepareViewport = undefined
            checkCurrent()
            packet = await compileRegion()
          }
          scene = decodeScenePacket(packet) as GpuScene
        }
        compiled = true
        scene.sourceDetailTile=sourceDetailTile
        scene.sourceImageDisplay=sourceImageDisplay
        scene.filterBatchLease = filterBatchLease
        checkCurrent()
        compileMs += performance.now() - t
        nodeTally.add(scene.nodes)
        scene.floatCompositing = requiresFloatCompositing(executionPolicy!, scene)
        // Budget splitting changes transport, not the caller's canvas intent.
        // Keep the same filter contract on every child region.
        scene.displayFilters = canvasDisplayFilters
        scene.displayFilterRadiusLimit = boundedDisplayLimit
        scene.displayImageSource = canvasImageSource
        scene.displayMaterialSource = canvasMaterialSource
        stampDisplayTentRadius(scene, canvasTentRadius, backend)
        const floating = scene.floatCompositing
        const displayMath = canvasMath && backend === 'webgpu' && floating && !scene.softwareRaster
        floatingFrame ||= floating
        if (
          gpu &&
          (gpu.driver.lost ||
            gpu.driver.name !== backend ||
            !!gpu.driver.managed !== floating || !!gpu.driver.displayMath !== displayMath)
        ) {
          noteRetiredDevice(gpu)
          invalidateTileCache()
          gpu.dispose()
          gpu = undefined
        }
        if (!gpu) {
          const observation = beginDeviceRecovery(undefined, 1, diagnosticRequestId, previousDeviceDiagnostic)
          try {
            announceGpuBuild()
            gpu = await createGpu(
              backend,
              !referenceGpu,
              solidBatchGpu,
              color,
              managedImageLoader,
              managedOutput,
              floating,
              !!executionPolicy?.imageMips,
              !!executionPolicy?.imageAtlas,
              displayMath,
              executionPolicy?.gpuWorkingBudgetMiB,
              executionPolicy?.displayDither === true,
              executionPolicy?.gpuAdapterPreference,
            )
            observation.end(deviceLifecyclePhase.recoveryReady, gpu.driver)
            previousDeviceDiagnostic = {}
          } catch (error) { observation.end(deviceLifecyclePhase.recoveryFailed); throw error }
        }
        // Assembly needs a bitmap per leaf, but the attached presenter and its
        // previous textures remain alive on this same device during the retry.
        checkCurrent()
        await hydrateImages(scene, isCurrent)
        prepareDisplay(false)
        const result = await failureAttempt(12, () => gpu!.render(scene, !bitmapAssembly, bitmapAssembly, isCurrent,onEncodingProgress))
        const tileLinear = managedOutput || (readback && !!color && floating && !!result.linear)
        if (linearAssembly === undefined) linearAssembly = tileLinear; else if (linearAssembly !== tileLinear) throw new Error('Preview tile precision changed')
        tileCost?.observe(scene, result)
        bitmap = result.bitmap
        checkCurrent()
        onRegionComplete?.()
        description = result.description
        hybridEffects += result.hybridEffects
        materialFieldHits += result.materialFieldHits
        materialFieldBuilds += result.materialFieldBuilds
        materialFieldBuildMs += result.materialFieldBuildMs
        materialFieldUploadBytes += result.materialFieldUploadBytes
        horizontalFilterHits += result.horizontalFilterHits
        horizontalFilterPixels += result.horizontalFilterPixels
        horizontalFilterRows += result.horizontalFilterRows
        displayTentRadiusPasses += result.displayTentRadiusPasses ?? 0
        displayTentRadiusPixels += result.displayTentRadiusPixels ?? 0
        wholeFilterAxes += result.wholeFilterAxes
        opaqueTentPasses += result.opaqueTentPasses
        imageXTableBuilds += result.imageXTableBuilds
        imageXTablePixels += result.imageXTablePixels
        imageXTableBytes = Math.max(imageXTableBytes, result.imageXTableBytes)
        staticImageBlurEligible += result.staticImageBlurEligible
        staticImageBlurHits += result.staticImageBlurHits
        staticImageBlurPixels += result.staticImageBlurPixels
        staticImageBlurBytes = Math.max(staticImageBlurBytes, result.staticImageBlurBytes)
        staticImageBlurEntries = Math.max(staticImageBlurEntries, result.staticImageBlurEntries)
        drawCalls += result.drawCalls
        variableFilterPasses += result.variableFilterPasses
        retainedPrefixHits += result.retainedPrefixHits
        triangles += result.triangles
        graphMs += result.graphMs
        finishMs += result.finishMs
        checkpointMs += result.checkpointMs
        solidBinDispatches += result.solidBinDispatches
        solidBinNodes += result.solidBinNodes
        workingTextureBytes = Math.max(workingTextureBytes, result.workingTextureBytes)
        peakTextureBytes = Math.max(peakTextureBytes, result.peakTextureBytes)
        finishTransientBytes = Math.max(finishTransientBytes, result.finishTransientBytes ?? 0)
        if (bitmapAssembly) {
          if (!bitmap) throw new Error('Missing display tile bitmap')
          const transferred = bitmap
          bitmap = undefined // The assembler owns and closes every leaf.
          return transferred
        }
        if (tileLinear) {
          if (!result.linear) throw new Error('Missing float preview tile readback')
          return result.linear
        }
        const rgba =
          result.straightRgba ??
          (result.linear
            ? color ? color_encode_rgba8(result.linear, settingsJson) : encode_float_rgba8(result.linear)
            : result.rgba
              ? straightAlpha(result.rgba, !!scene?.softwareRaster)
              : undefined)
        if (!rgba) throw new Error('Missing preview tile readback')
        return rgba
      } catch (error) {
        // Cancellation is not an allocation failure. A finished stale frame
        // can be discarded without destroying the displayed GPU resources.
        if (String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) throw error
        // A pure CPU compiler admission failure never touched the GPU device
        // or command encoder; keep the live device, resident textures, and cache.
        if (!compiled && !gpu?.driver.lost && isCompilerSpatialBudget(error)) throw error
        if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_TRACE_PASSES === 'tile')
          console.debug(
            'DESIGN_TILE_BUDGET',
            JSON.stringify({
              options,
              tile,
              error: error instanceof Error ? error.stack : String(error),
            }),
          )
        await recoverTileFailure(error)
        throw error
      } finally {
        bitmap?.close()
      }
    }
  let assembled: Awaited<ReturnType<typeof renderPreviewTiles>> | undefined
  let bitmapLeaves = 0
  if (!presented && !residentTile) {
    if (bitmapAssembly) {
      const result = await renderBitmapPreviewTiles(width, height, async tile => {
        const pixels = await rasterize(tile)
        if (ArrayBuffer.isView(pixels)) throw new Error('Expected GPU display tile')
        return pixels
      }, recoverySide, admission, checkpoint)
      presented = result.bitmap
      bitmapLeaves = result.tiles
    } else assembled = await renderPreviewTiles(width, height, async tile => {
      const pixels = await rasterize(tile)
      if (!ArrayBuffer.isView(pixels)) { pixels.close(); throw new Error('Expected exact tile readback') }
      return pixels
    }, recoverySide, admission, checkpoint)
  }
  if (presented || residentTile)
    return {
      tileCost: tileCost?.snapshot(),
      bitmap: presented,
      gpuTile: residentTile,
      buffer: new ArrayBuffer(0),
      backend,
      description,
      hybridEffects, materialFieldHits, materialFieldBuilds, materialFieldBuildMs, materialFieldUploadBytes,
      wholeFilterAxes, opaqueTentPasses, imageXTableBuilds, imageXTablePixels, imageXTableBytes,
      displayTentRadiusPasses, displayTentRadiusPixels,
      variableFilterPasses, retainedPrefixHits,
      staticImageBlurEligible, staticImageBlurHits, staticImageBlurPixels, staticImageBlurBytes, staticImageBlurEntries,
      horizontalFilterHits, horizontalFilterPixels, horizontalFilterRows,
      compileMs,
      renderMs: performance.now() - start - compileMs,
      milliseconds: performance.now() - start,
      graphMs,
      finishMs,
      checkpointMs,
      solidBinDispatches, solidBinNodes,
      // Zero byte-assembled subtiles: presented pixels cannot certify an
      // exact-cache witness (and need none — nothing was read back).
      previewTiles: 0,
      bitmapLeaves,
      injectedBudgetFailures,
      workingTextureBytes,
      peakTextureBytes,
      finishTransientBytes,
      drawCalls,
      triangles,
      reason: '',
      colorManagement: color,
      intermediateFormat: 'rgba8unorm',
      stats: {
        nodes: nodeTally.count(),
        culled: 0,
        effectLayers: 0,
        backdropReads: 0,
        pathSegments: triangles,
        shadedPixels: 0,
        peakLayerPixels: 0,
        allocatedLayerPixels: 0,
      },
    }
  const linear = linearAssembly ? (assembled!.pixels as Float32Array) : undefined
  const bytes = linear ? color_encode_rgba8(linear, settingsJson) : (assembled!.pixels as Uint8Array)
  return {
    tileCost: tileCost?.snapshot(),
    buffer: bytes.buffer,
    bitmapLeaves: 0,
    linearBuffer: linear?.buffer,
    backend,
    description,
    hybridEffects, materialFieldHits, materialFieldBuilds, materialFieldBuildMs, materialFieldUploadBytes,
    wholeFilterAxes, opaqueTentPasses, imageXTableBuilds, imageXTablePixels, imageXTableBytes,
    displayTentRadiusPasses, displayTentRadiusPixels,
    variableFilterPasses, retainedPrefixHits,
    staticImageBlurEligible, staticImageBlurHits, staticImageBlurPixels, staticImageBlurBytes, staticImageBlurEntries,
    horizontalFilterHits, horizontalFilterPixels, horizontalFilterRows,
    compileMs,
    renderMs: performance.now() - start - compileMs,
    milliseconds: performance.now() - start,
    graphMs,
    finishMs,
    checkpointMs,
    solidBinDispatches, solidBinNodes,
    previewTiles: assembled!.tiles,
    injectedBudgetFailures,
    workingTextureBytes,
    peakTextureBytes,
    finishTransientBytes,
    drawCalls,
    triangles,
    reason: presentationFailure,
    colorManagement: color,
    intermediateFormat: floatingFrame ? 'rgba32float' : 'rgba8unorm',
    stats: {
      nodes: nodeTally.count(),
      culled: 0,
      effectLayers: 0,
      backdropReads: 0,
      pathSegments: triangles,
      shadedPixels: 0,
      peakLayerPixels: 0,
      allocatedLayerPixels: 0,
    },
  }
}
