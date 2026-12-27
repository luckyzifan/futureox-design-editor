import { sanitizeFailureAllocation } from './render-failure-allocation.mjs'
import { sanitizeTextureFailure, textureFailureLimits } from './render-texture-failure.mjs'
import { drawWorkLimits } from './render-pass-work.mjs'
import { sanitizeRuntimeConfiguration } from './render-runtime-configuration.mjs'
import { producerIdentityFields, sanitizeProducerIdentity } from './render-diagnostic-identity.mjs'
// Strict scalar allowlist shared by worker, renderer and terminal. Never stringify a render payload.
const tileCostLimits = {imageUploadCount:1,imageMipLevel:32,imageUploadWallMs:600000,imageAxisFields:1e9,imageFieldBytes:1e12,displayImageSourcePasses:1e9,nestedPrefixHits:1e9,nestedPrefixBuilds:1e9,nestedPrefixBytes:67108864,staticImageBlurEligible:1e9,staticImageBlurHits:1e9,staticImageBlurPixels:1e12,staticImageBlurBytes:17825792,staticImageBlurEntries:1,wholeFilterAxes:1e9,opaqueTentPasses:1e9,imageXTableBuilds:1e6,imageXTablePixels:1e12,imageXTableBytes:41943040,tileCacheDecision:5,tileCostSamples:2048,costSamplesOmitted:1e9,tileCostUnavailable:63,tileCostCapped:1,outputPixelVisits:1e12,sourcePixelVisits:1e12,sourcePixelAreaMax:1e9,supportRectExpansionMax:1e7,packetNodeVisits:1e9,sampledPacketNodeVisits:1e9,effectBlurVisits:1e9,effectBackdropVisits:1e9,effectShadowVisits:1e9,effectOtherVisits:1e9,costScanOmittedNodes:1e9,costScanOmittedEffects:1e9,encodedPassPixels:1e15,fieldBuildElapsedMs:120000,graphNonCheckpointElapsedMs:120000,materialFieldBuilds:1e9,materialFieldHits:1e9,materialFieldUploadBytes:1e12,materialFieldRejectedOversize:1e9,materialFieldRejectedPinned:1e9,materialFieldRejectedBytes:1e12,tileDrawCalls:1e9,tileCommandSubmissions:1e9,horizontalFilterHits:1e9,horizontalFilterRows:1e12,horizontalFilterPixels:1e12}
export const PREFIX = '[render-diag] '
Object.assign(tileCostLimits, { scenePacketProtocol:2, scenePacketVersion:1, scenePacketBytes:1e12,
 sceneCurveBytes:134217728, sceneWireCurveBytes:134217728, frameResourceHits:1e12, frameResourceBytes:33554432,
 scenePacketMetadataBytes:1e12, scenePacketResourceBytes:1e12 })
Object.assign(tileCostLimits,drawWorkLimits)
Object.assign(tileCostLimits, { separatePresentationDevice:1,backgroundCoverage:1,backgroundDecline:5,backgroundDensitySources:4096,backgroundPhaseError:1,coverageDeferred:1, coverageDeferredDraws:4096 })
Object.assign(tileCostLimits, { alphaFrame:1e12, alphaSequence:1e12, alphaWidth:1e7, alphaHeight:1e7,
 alphaMinimum:255, alphaNonOpaquePixels:1e9, alphaZeroPixels:1e9, alphaPixelCount:1e9, alphaProbeCode:4, alphaSubmitted:1 })
// Maintenance residency decisions contain scalar accounting only, no document payload.
Object.assign(tileCostLimits, { maintenanceDecision:6, mandatoryReasonBits:63, maintenanceDeferredCount:8, maintenanceRetiredBytes:17179869184, maintenanceRetiredCount:256,
 maintenancePoolBytes:17179869184, maintenanceTransientBytes:17179869184,
 maintenanceWorkingBytes:17179869184, maintenanceBudgetBytes:17179869184,
 maintenanceRequiredBytes:17179869184 })
const tileOrderLimits = {tileSourceIndex:[0,255],tileOrderIndex:[0,255],tileColumnNextIndex:[-1,255],
 tileColumnReordered:[0,1],tileColumnDeltaY:[-1e7,1e7],filterColumnPlans:[0,256],filterColumnReorders:[0,256]}
const events = new Set(['cpu-stage','gpu-retirement','gpu-submit','handoff-trace','pose-lifecycle','canvas-action','grid-state','frame-window','operation','request','result','tile','camera-request','camera-submit','compile','hydrate','queue-start','queue-end','cancel','stale-drop','error','gpu-exit','renderer-exit','cache','summary','start','filter','prefix','fence','camera-input','queue-enqueue','compile-start','hydrate-start','prepare-wait','viewport-state','skip','cache-invalidate','preparation','load-stage','failure-summary','device-lifecycle','runtime-config','failure-origin'])
events.add('frame-alpha')
const failureLimits = {failureMaterialFieldBuilds:1e9,failureMaterialFieldUploadBytes:1e12,failureImageAxisFields:1e9,failureImageFieldBytes:1e12,failureOriginCode:7,failureBuildKind:9,failureBoundaryStage:13,failureThrownKind:10,lastFailureBoundaryStage:13,lastFailureThrownKind:10,lastFailureClassCode:7,diagnosticProducerVersion:1,failureDictionaryVersion:2,failureBudgetAvailable:1,failureRequestedBytes:17179869184,failureWorkingBytes:17179869184,failureBudgetBytes:17179869184,failureAllocationWidth:1e9,failureAllocationHeight:1e9,failureCoherent:1,failureCategory:6,lastFailureCategory:6,failureStage:13,lastFailureStage:13,
 failureCode:255,lastFailureCode:255,errorClassCode:7,rendererCode:3,compileAttempts:65535,hydrateAttempts:65535,graphAttempts:65535,fallbackAttempts:65535,failureAttempts:65535}
const qualityLimits = {qualitySequence: 0xffffffff, qualityRevision: 0xffffffff, documentRevision: 0xffffffff}
const poseLifecycleLimits = {failedCauseKnown:1,failedCauseSequence:1e9,failedCauseGeneration:1e9,failedCauseEpoch:1e9,failedCauseActionKnown:1,failedCauseActionOwner:1e12,failedCauseActionId:1e9,failedCauseActionSession:1e9,failedCauseActionStartRevision:1e9,failedCauseActionCode:73,causeRequestKnown:1,failedCausePhase:4,failedCauseAttempt:5,failedCauseBranch:3,observedCurrentSequence:1e9,observedCurrentGeneration:1e9,observedCurrentEpoch:1e9,poseActionKnown:1,poseActionEvicted:1e9,renderRouteCode:4,renderFallbackCount:1e9,poseSuppressedCount:1e9,poseSuppressedCapped:1,poseEpoch:1e9,poseSampleKind:3,posePendingCapped:1,poseStage:8,poseReason:13,poseSequence:1000000000.0,poseGesture:1000000000.0,poseDocumentGeneration:1000000000.0,poseActive:1,poseReady:1,poseDeferred:1,poseSubmittedCount:1000000000.0,poseSampledCount:1000000000.0,poseAckCount:1000000000.0,poseAcceptedCount:1000000000.0,poseRejectedCount:1000000000.0,poseEvictedCount:1000000000.0,posePendingCount:180,poseOldestAgeMs:600000}
const handoffLimits = {handoffOwner:1e9,handoffSequence:1e9,handoffDecision:8,handoffReason:8,handoffDropped:1e9,handoffRingDropped:1e9,handoffSourceOrder:1e9,handoffFloor:1e9,handoffSampleOrder:1e9,handoffSampleKnown:1,handoffOwnerKind:2,handoffPreviousOwnerKind:2,handoffGesture:4,handoffActive:1}
const diagnosticLimits = {renderResetCode:5,cpuSpanId:1e9,cpuParentSpanId:1e9,cpuStageCode:41,cpuPhase:2,cpuSkipped:1e9,cpuDurationCapped:1,cpuOutcome:1,...handoffLimits,...poseLifecycleLimits,originChannelId: 0xffffffffffff, backendCode: 2, boundaryCode: 16, boundaryDurationMs: 120000}
const resourceLimits = {importBytes:2**32,importFormat:11,importMode:2,poseSubmittedSequence:1e9,posePresentedSequence:1e9,poseFallbackReason:9,poseLatencyMs:600000,actionRingDropped:1e9,actionPendingEvicted:1e9,submitIntervalCount:1e9,constraintEnabled:1,inputPhase:9,fieldFamily:11,inputValid:1,expectedWidthComparison:3,expectedHeightComparison:3,aspectRatioComparison:3,layoutConstraintAccepted:1,proposalResolvedComparison:3,actionOwner:1000000000000.0,actionId:1000000000.0,actionCode:73,actionSource:7,actionSession:1000000000.0,actionStartRevision:1000000000.0,actionFinalRevision:1000000000.0,actionPhase:2,actionOutcome:7,actionReason:17,modifiers:15,toolCode:64,hitCount:1000000.0,hitDepth:1000000.0,selectionBefore:1000000.0,selectionAfter:1000000.0,lockedCount:1000000.0,commandCode:1024,inputSamples:1000000000.0,sampleUpdates:1000000000.0,coalescedSamples:1000000000.0,thresholdPassed:1,motionObserved:1,snapEnabled:1,snapChanged:1,constraintChanged:1,proposalChanged:1,resolvedChanged:1,committedChanged:1,intentResolvedComparison:3,resolvedCommittedComparison:3,selectionChanged:1,routeSupported:1,geometrySupported:1,operationOwner:1e12,operationPresentation:1,operationId:1e9,operationSession:1e9,operationPhase:4,operationCategory:6,operationOutcome:5,authoredRevision:1e9,startRevision:1e9,targetCount:1e9,previewAttempts:1e9,previewAccepted:1e9,fullPayloadBytes:32*1024*1024,derivationReasonCode:4,sourceCodeUnits:32*1024*1024,embeddedFontCount:32,embeddedFontCodeUnits:32*28*1024*1024}
// Reclaim-kind bits: pool=1, uploads=2, coordinates=4, images=8, retired image tables=16.
const surfaceCacheLimits = {surfaceProposedBytes:17179869184,surfaceBudgetBytes:536870912,surfaceSteadyBudgetBytes:536870912,
 surfaceTotalBudgetBytes:536870912,surfaceReserveBytes:536870912,surfaceHeldCount:4096,surfaceUsedCount:4096,
 surfacePinnedCount:4096,surfaceIncomingBytes:17179869184,surfaceRejected:1,surfaceTotalBytes:536870912,surfaceHighWaterBytes:536870912}
const admissionLimits = {...surfaceCacheLimits,admissionRetiredKinds:31,admissionRetiredUploadCount:1000000,admissionCoordinateCount:1000000,admissionKind: 1, admissionPressure: 1, admissionRequiredBytes: 17179869184, admissionWorkingBytes: 17179869184, admissionBudgetBytes: 17179869184, admissionReclaimableBytes: 17179869184, admissionPoolBytes: 17179869184, admissionPoolCount: 1000000, admissionUploadCount: 1000000, admissionImageCount: 1000000}
const scalarLimits = {cpuDurationMs:120000,cpuWaitMs:120000,bridgeBoundaryAt:1e15,bridgeDeliveryMs:120000,softwareRateValid:1,submitSpanCapped:1,windowCapped:1,uiIntervalCapped:1,submitIntervalCapped:1,inputPresentCapped:1,pendingInputAgeCapped:1,submitSampleSpanMs:120000,"uncorrelatedSubmits":1000000000,"pendingInputAgeMs":120000,"actionDurationMs": 1000000000.0, "windowMs": 120000, "uiFrames": 1000000000.0, "uiFps": 1000000000.0, "uiIntervalP95Ms": 120000, "uiIntervalMaxMs": 120000, "uiLongFrames": 1000000000.0, "uiStalls": 1000000000.0, "softwareSubmits": 1000000000.0, "softwareSubmitHz": 1000000000.0, "submitIntervalP95Ms": 120000, "submitIntervalMaxMs": 120000, "inputPresentCount": 1000000000.0, "inputPresentP95Ms": 120000, "inputPresentMaxMs": 120000, "staleCameraSubmits": 1000000000.0, "outOfOrderSubmits": 1000000000.0, "transformMismatch": 1000000000.0, "phaseChanges": 1000000000.0, "sameCameraSubmits": 1000000000.0, "changedCameraSubmits": 1000000000.0, "windowResetReason": 3, "gridKind": 5, "gridVisible": 1, "gridSpacingClass": 3, "gridPhaseMatch": 1, "gridAlignmentMatch": 1, "gridRedrawReason": 3, "gridStale": 1, "gridCount": 1000000000.0}
const deviceLimits = {deviceSubmitTraceSkipped:4294967295,deviceFenceTraceSkipped:4294967295,deviceRetirementTraceSkipped:4294967295,deviceFenceGeometryReason:7,deviceSubmitTableCount:1e6,deviceSubmitTableWidthMax:1e9,deviceSubmitTableHeightMax:1e9,
 deviceRetirementPhase:3,deviceRetirementTableCount:1e6,deviceRetirementReleasedBytes:17179869184,deviceSubmitSequence:4294967295,deviceCompletedSubmitSequence:4294967295,
 deviceFenceId:4294967295,deviceFenceSubmitFirst:4294967295,deviceFenceSubmitLast:4294967295,
 deviceFenceAsync:1,deviceFencePhase:2,deviceFenceOutcome:3,deviceGpuTimingEnabled:1,
 deviceRetirementBatchCount:3,deviceRetiringScratchBytes:17179869184,deviceRetiringSourceBytes:17179869184,"deviceWorkerScope":281474976710655,"deviceIncarnation":4294967295,"deviceCurrentIncarnation":4294967295,"deviceOwner":4294967295,"deviceScope":2,"devicePhase":14,"deviceLostReason":2,"deviceCallbackDisposition":4,"deviceRecoveryId":4294967295,"deviceRecoveryKind":4,"devicePreviousIncarnation":4294967295,"deviceCounterMask":15,"devicePendingCaptures":1000000,"devicePendingReadbacks":1000000,"devicePendingCapturePayloadBytes":17179869184,"deviceLogicalPayloadBytes":17179869184,"deviceRetiringPayloadBytes":17179869184,"deviceFenceResourceEpoch":4294967295,"deviceFenceCompletedResourceEpoch":4294967295,
 // Display transport only: 1=sdr8/2=float16, 8|16 canvas bits, 1=srgb/2=display-p3 tag, 0|1 fail-closed fallback.
 displayPresentationMode:2,displayPresentationBits:16,displaySurfaceSpace:2,displaySurfaceFallback:1}
const fields = new Set(('importBytes importFormat importMode poseSubmittedSequence posePresentedSequence poseFallbackReason poseLatencyMs actionRingDropped actionPendingEvicted softwareRateValid submitSpanCapped windowCapped uiIntervalCapped submitIntervalCapped inputPresentCapped pendingInputAgeCapped submitIntervalCount submitSampleSpanMs constraintEnabled uncorrelatedSubmits pendingInputAgeMs inputPhase fieldFamily inputValid expectedWidthComparison expectedHeightComparison aspectRatioComparison layoutConstraintAccepted proposalResolvedComparison actionOwner actionId actionCode actionSource actionSession actionStartRevision actionFinalRevision actionPhase actionOutcome actionReason modifiers toolCode hitCount hitDepth selectionBefore selectionAfter lockedCount commandCode inputSamples sampleUpdates coalescedSamples thresholdPassed motionObserved snapEnabled snapChanged constraintChanged proposalChanged resolvedChanged committedChanged intentResolvedComparison resolvedCommittedComparison selectionChanged routeSupported geometrySupported actionDurationMs windowMs uiFrames uiFps uiIntervalP95Ms uiIntervalMaxMs uiLongFrames uiStalls softwareSubmits softwareSubmitHz submitIntervalP95Ms submitIntervalMaxMs inputPresentCount inputPresentP95Ms inputPresentMaxMs staleCameraSubmits outOfOrderSubmits transformMismatch phaseChanges sameCameraSubmits changedCameraSubmits windowResetReason gridKind gridVisible gridSpacingClass gridPhaseMatch gridAlignmentMatch gridRedrawReason gridStale gridCount failureCategory lastFailureCategory failureStage lastFailureStage failureCode lastFailureCode errorClassCode rendererCode compileAttempts hydrateAttempts graphAttempts fallbackAttempts failureAttempts failureCountsCapped recovered admissionKind admissionPressure admissionRequiredBytes admissionWorkingBytes admissionBudgetBytes admissionReclaimableBytes admissionPoolBytes admissionPoolCount admissionUploadCount admissionImageCount retainNativePanPhase cameraDependent samplingMode dpr qualitySequence qualityRevision documentRevision qualityTerminal operationOwner operationPresentation operationId operationSession operationPhase operationCategory operationOutcome authoredRevision startRevision targetCount previewAttempts previewAccepted originChannelId backendCode boundaryCode boundaryDurationMs derivationAdmitted derivationFallback fullPayloadBytes derivationReasonCode sourceCodeUnits embeddedFontCount embeddedFontCodeUnits preparationId methodCode activePreparationId documentFork documentEnvelope retainInteractionGraph interactionNative interactionOwner interactionGeneration interactionBranch purpose commandCode renderIntent preview finalRequest readback png coverageTiles livePreview tileViewport requestId sequence x y zoom width height milliseconds compileMs graphMs finishMs checkpointMs loadMs renderMs pipelineWallMs preparationWaitMs overlappedPreparations previewTiles tileCacheHits certifiedTileHits tileCacheBytes tileCacheEvictions drawCalls triangles peakTextureBytes workingTextureBytes missingTextureCount compositorFrames compositorTiles compositorDraws durationMs waitMs count sampleCount suppressed cached cameraFallback reasonCode exitCode quitRequested permitClose resourceEpoch completedResourceEpoch radius mode ms oldConfig newConfig channel acceptedLines declinedLines acceptedPixels narrowLines availableBytes scratchBytes mapMs queueWaitMs coverage sharpCoverage nativePhaseCoverage maxUpscale pixelCoverageComplete nativeCoverageComplete inputSequence inputAt inputTimeOrigin inputAgeMs deltaX deltaY deltaMode inputKind generation fillGeneration pageToken state phase navigating targetDensity effectiveDensity finalComplete oldContentAgeMs queueDepth activeRequestId superseded skipped coverageMeasured coverageAt dropped phaseX phaseY sceneReady tileIndex').split(' '))
Object.assign(tileCostLimits, {certifiedTentPasses:1e9,retainedPhaseRejects:1e9,retainedPhaseSamples:1e9,retainedPhaseError:1,opaqueSolidDraws:1e9,opaqueSolidInstances:1e9,opaqueSolidPixels:1e12,imageXTablePrograms:4e6,imageXTableDuplicateBytesSaved:17179869184,
 backdropRegionBuilds:1e9,backdropRegionSourcePixels:1e12,backdropRegionResultPixels:1e12,
 displayTentRadiusPasses:1e9,displayTentRadiusPixels:1e12})
const pageCommitLimits={pageCommitStage:3,pageCommitChecks:255,pageCommitReason:10}
const frameStatsLimits = {
  frameStatsVersion: 2, acceptedNavigationInputs: 1e9, inputLinkedRequests: 1e9,
  uiRafHz: 1e9, uiIntervalCount: 1e9, inputToSubmitCount: 1e9, inputToSubmitP95Ms: 120000,
  inputToSubmitMaxMs: 120000, inputToSubmitCapped: 1,
}
for (const stage of ['inputToRequest','requestToSubmit','submitToQueueDone','queueDoneToCanvas','inputToCanvas']) {
  frameStatsLimits[stage+'Count'] = 1e9
  frameStatsLimits[stage+'P95Ms'] = 120000
  frameStatsLimits[stage+'MaxMs'] = 120000
}
Object.assign(scalarLimits, frameStatsLimits)
for (const key of Object.keys(frameStatsLimits)) fields.add(key)
tileCostLimits.wideTentPasses=1e9
for (const key of Object.keys(pageCommitLimits)) fields.add(key)
Object.assign(tileCostLimits, {refineCohort:4,refineTrace:14,refineBatch:8,refinePriority:3,refineRelease:0})
for (const key of [...Object.keys(tileCostLimits), ...Object.keys(admissionLimits)]) fields.add(key)
for (const key of Object.keys(failureLimits)) fields.add(key)
for (const key of Object.keys(textureFailureLimits)) fields.add(key)
for (const key of [...Object.keys(poseLifecycleLimits),...Object.keys(handoffLimits)]) fields.add(key)
for (const key of Object.keys(deviceLimits)) fields.add(key)
for (const key of ['nativeGeometryMs', 'nativeEncodeMs']) fields.add(key)
for (const key of ['renderResetCode','cpuSpanId','cpuParentSpanId','cpuStageCode','cpuPhase','cpuSkipped','cpuDurationCapped','cpuOutcome','cpuDurationMs','cpuWaitMs','bridgeBoundaryAt','bridgeDeliveryMs']) fields.add(key)
for (const key of Object.keys(tileOrderLimits)) fields.add(key)
const imageFieldRegionLimits = {imageFieldCallsite:7,imageFieldStage:5,imageFieldOutcome:3,imageFieldAxes:2,imageFieldSample:4,imageFieldLevel:32,
 imageFieldWidth:1e9,imageFieldHeight:1e9,imageFieldSourceWidth:1e9,imageFieldSourceHeight:1e9,imageFieldDenseBytes:1e16,
imageFieldRegionPath:2,imageFieldRegionOutcome:2,imageFieldRegionCount:1e9,
 imageFieldRegionBytes:1e12,imageFieldRegionMaxBytes:67108864,imageFieldRegionMaxWidth:16384,imageFieldRegionMaxHeight:256,imageFieldRegionSample:4,
 imageRowChunks:8192,imageRowPixels:16777216,imageRowMaxBytes:4194304,imageRowReason:2,imageRowOutcome:2}
for (const key of Object.keys(imageFieldRegionLimits)) fields.add(key)
const CPU_STAGE_CODES = new Set([1,2,3,4,5,10,11,12,13,14,20,21,22,23,24,30,31,32,33,34,35,36,37,40,41])
const TILE_COST_FLOAT_KEYS = new Set(['imageUploadWallMs','retainedPhaseError','backgroundPhaseError','supportRectExpansionMax','fieldBuildElapsedMs','graphNonCheckpointElapsedMs'])
const RESOURCE_MIN_ONE_KEYS = new Set(['operationId','operationPhase','actionId','actionPhase'])
const PROVENANCE_EVENTS = new Set(['error','failure-summary','start','summary'])
const REQUEST_COMMANDS = new Map([['display-read-pixel',2],['display-capture-content',3],['display-import',4],['gpu-memory',5],['park-gpu',6],['lose-device',7],['navigation-diagnostic',8]])

const safeIntRange = (min, max) => v => (Number.isSafeInteger(v) && v >= min && v <= max ? v : undefined)
const finiteRange = max => v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined)
const intRange = max => v => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined)
const boolOrBit = v => (typeof v === 'boolean' ? (v ? 1 : 0) : (v === 0 || v === 1 ? v : undefined))
const scalarOrBool = max => max === 1
  ? v => (typeof v === 'boolean' ? (v ? 1 : 0) : (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined))
  : finiteRange(max)
const defaultScalar = v => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e15 ? v : (typeof v === 'boolean' ? (v ? 1 : 0) : undefined))

// Precompiled O(1) per-key validator dispatch preserving exact original rule precedence.
const fieldValidators = new Map()
const registerValidator = (key, fn) => { if (!fieldValidators.has(key)) fieldValidators.set(key, fn) }
registerValidator('nativeGeometryMs', finiteRange(120000))
registerValidator('nativeEncodeMs', finiteRange(120000))
registerValidator('cpuStageCode', v => (CPU_STAGE_CODES.has(v) ? v : undefined))
for (const [key, max] of Object.entries(pageCommitLimits)) registerValidator(key, safeIntRange(0, max))
for (const [key, max] of Object.entries(imageFieldRegionLimits)) registerValidator(key, safeIntRange(0, max))
for (const [key, [min, max]] of Object.entries(tileOrderLimits)) registerValidator(key, safeIntRange(min, max))
registerValidator('tileCacheDecision', v => (v === 0 || v === 3 || v === 4 || v === 5 ? v : undefined))
for (const [key, max] of Object.entries(tileCostLimits)) {
  registerValidator(key, TILE_COST_FLOAT_KEYS.has(key) ? finiteRange(max) : safeIntRange(0, max))
}
for (const [key, max] of Object.entries(deviceLimits)) registerValidator(key, safeIntRange(0, max))
for (const [key, max] of Object.entries(admissionLimits)) registerValidator(key, safeIntRange(0, max))
for (const [key, max] of Object.entries(failureLimits)) registerValidator(key, safeIntRange(0, max))
registerValidator('recovered', boolOrBit)
registerValidator('failureCountsCapped', boolOrBit)
registerValidator('dpr', v => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 64 ? v : undefined))
for (const [key, max] of Object.entries(qualityLimits)) registerValidator(key, safeIntRange(0, max))
registerValidator('retainNativePanPhase', boolOrBit)
registerValidator('cameraDependent', boolOrBit)
registerValidator('samplingMode', v => (v === 1 || v === 2 ? v : undefined))
registerValidator('qualityTerminal', boolOrBit)
registerValidator('derivationAdmitted', boolOrBit)
registerValidator('derivationFallback', boolOrBit)
for (const [key, max] of Object.entries(diagnosticLimits)) {
  registerValidator(key, key === 'boundaryDurationMs' ? finiteRange(max) : intRange(max))
}
for (const [key, max] of Object.entries(scalarLimits)) registerValidator(key, scalarOrBool(max))
for (const [key, max] of Object.entries(resourceLimits)) {
  registerValidator(key, safeIntRange(RESOURCE_MIN_ONE_KEYS.has(key) ? 1 : 0, max))
}
for (const key of fields) {
  if (!Object.hasOwn(textureFailureLimits, key)) registerValidator(key, defaultScalar)
}

export function sanitizeFields(value) {
  const out = {}
  if (!value || typeof value !== 'object') return out
  let hasTextureField = false
  const keys = Object.keys(value)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    if (Object.hasOwn(textureFailureLimits, key)) { hasTextureField = true; continue }
    const validate = fieldValidators.get(key)
    if (!validate) continue
    const v = value[key]
    if (v === undefined) continue
    const sanitized = validate(v)
    if (sanitized !== undefined) out[key] = sanitized
  }
  if (Object.hasOwn(value, 'runtimeConfigVersion')) Object.assign(out, sanitizeRuntimeConfiguration(value))
  if (Object.hasOwn(value, 'failureAllocationSnapshotVersion')) Object.assign(out, sanitizeFailureAllocation(value))
  if (hasTextureField) Object.assign(out, sanitizeTextureFailure(value))
  return out
}
export function sanitizeRecord(value) {
  if (!value || value.v !== 1 || !events.has(value.event) || (value.source !== 'main' && value.source !== 'worker' && value.source !== 'host')) return null
  const { session, seq, at } = value
  if (!Number.isFinite(session) || session < 0 || session > 1e15 || !Number.isFinite(seq) || seq < 0 || seq > 1e15 || !Number.isFinite(at) || at < 0 || at > 1e15) return null
  return {v:1, session, source:value.source, seq, at, event:value.event, ...sanitizeFields(value), ...sanitizeProducerIdentity(value)}
}
export function createRenderDiagnostics({enabled=false, detail=false, session=0, source='main', sink=()=>{}, batchSink,  now=()=>Date.now(), schedule=setTimeout, cancel=clearTimeout}={}) {
  let seq=0, timer, emitted=0, suppressed=0, closed=false
  const aggregates=new Map()
  const provenance = event => seq === 0 || PROVENANCE_EVENTS.has(event) ? producerIdentityFields() : undefined
  const RING_CAP = 512
  const ring = detail ? new Array(RING_CAP) : []
  let ringHead = 0, ringCount = 0, dropped = 0
  function localRecord(event, values, identity) {
    const at=now(), next=++seq
    if (!Number.isFinite(session) || session < 0 || session > 1e15 || !Number.isFinite(next) || next < 0 || next > 1e15 || !Number.isFinite(at) || at < 0 || at > 1e15 || (source !== 'main' && source !== 'worker' && source !== 'host')) return null
    const base = {v:1,session,source,seq:next,at,event,...sanitizeFields(values)}
    if (identity) Object.assign(base, sanitizeFields(identity), sanitizeProducerIdentity(identity))
    return base
  }
  function output(event, values) { const identity=provenance(event); const record=localRecord(event,values,identity); if(record) {try{sink(record)}catch{}} }
  function flush() {
    timer=undefined
    if (closed) return
    if(detail) {
      const summaryRow = dropped ? sanitizeRecord({v:1,session,source,seq:++seq,at:now(),event:'summary',dropped,...producerIdentityFields()}) : null
      const total = ringCount + (summaryRow ? 1 : 0)
      for (let emittedIdx = 0; emittedIdx < total; emittedIdx += 64) {
        const batchLen = Math.min(64, total - emittedIdx)
        const batch = new Array(batchLen)
        for (let j = 0; j < batchLen; j++) {
          const idx = emittedIdx + j
          if (idx < ringCount) {
            const slot = (ringHead + idx) & (RING_CAP - 1)
            batch[j] = ring[slot]
            ring[slot] = undefined
          } else {
            batch[j] = summaryRow
          }
        }
        try { if (batchSink) batchSink(batch); else for (let j = 0; j < batch.length; j++) sink(batch[j]) } catch {}
      }
      ringHead = 0; ringCount = 0; dropped = 0; return
    }
    if (suppressed) output('summary',{suppressed})
    for (const [event, row] of aggregates) output(event,{...row.last,sampleCount:row.count})
    aggregates.clear(); emitted=0; suppressed=0
  }
  return {
    enabled, detail,
    record(event, values={}) {
      if (closed || !enabled || !events.has(event)) return
      if(detail) {
        const identity=provenance(event)
        const row=localRecord(event,values,identity)
        if (!row) return
        if (timer===undefined) timer=schedule(flush,250)
        if(ringCount>=RING_CAP){ring[ringHead]=undefined;ringHead=(ringHead+1)&(RING_CAP-1);ringCount--;dropped++}
        ring[(ringHead+ringCount)&(RING_CAP-1)]=row;ringCount++
        return
      }
      if (timer===undefined) timer=schedule(flush,1000)
      // At most 8 immediate records plus one latest/count per fixed event kind each second.
      if (emitted++ < 8) output(event,values)
      else {suppressed++;const row=aggregates.get(event);aggregates.set(event,{count:(row?.count||0)+1,last:sanitizeFields(values)})}
    },
    flush() {if(timer!==undefined){cancel(timer);timer=undefined} if(!closed) flush()},
    close() {closed=true;if(timer!==undefined)cancel(timer);timer=undefined;aggregates.clear();for(let i=0;i<ringCount;i++)ring[(ringHead+i)&(RING_CAP-1)]=undefined;ringHead=0;ringCount=0;dropped=0;emitted=0;suppressed=0},
  }
}
let gpuSink
let gpuSinkEpoch=0
export function setGpuDiagnosticSink(sink) { gpuSink=sink; gpuSinkEpoch=gpuSinkEpoch>=Number.MAX_SAFE_INTEGER?1:gpuSinkEpoch+1 }
export function gpuDiagnosticEpoch() { return gpuSinkEpoch }
export function recordGpuDiagnostic(event, fields) { if(gpuSink) gpuSink(event,fields) }
export function gpuDiagnosticsEnabled() { return !!gpuSink }

let gpuDetail=false
export function setGpuDiagnosticsDetail(value) {gpuDetail=value===true}
export function gpuDiagnosticsDetail() {return gpuDetail}
export function sanitizeBatch(value) {return Array.isArray(value)&&value.length<=64?value.map(sanitizeRecord).filter(Boolean):[]}

// Requested intent only, never infer completed pixels from these categories.
export function renderRequestCategories(payload) {
  const p=payload&&typeof payload==='object'?payload:{}
  const o=p.options&&typeof p.options==='object'?p.options:{}
  const commandCode=p.command===undefined?1:(REQUEST_COMMANDS.get(p.command)??0)
  const renderIntent=o.renderIntent==='preview'?1:o.renderIntent==='settled'?2:o.renderIntent==='canvas'?3:0
  const isRender=p.command===undefined && !!p.options
  return {documentEnvelope:p.document!==undefined?1:p.documentPatch!==undefined?2:0,retainInteractionGraph:o.retainInteractionGraph===true,interactionNative:o.interactionNative===true,interactionOwner:o.interactionOwner,interactionGeneration:o.interactionGeneration,interactionBranch:o.interactionBranch,commandCode,purpose:!isRender?5:p.png||o.exportRegion?4:renderIntent||0,
    channel:p.channel==='interaction'?1:isRender?0:2,renderIntent,
    preview:!!o.tileViewport||o.livePreview===true,finalRequest:renderIntent===2,
    readback:p.readback===true||p.png===true,png:p.png===true,
    coverageTiles:o.coverageTiles===true,livePreview:o.livePreview===true,tileViewport:!!o.tileViewport}
}
export function renderResultReason(error) { return error === 'PREVIEW_CANCELLED' ? 5 : error ? 1 : 0 }

// Call only in DETAIL mode, with the already-parsed authored snapshot. No
// resource names, payload bytes, node scan, JSON parse, or stringify is needed.
export function snapshotResourceFields(sourceCodeUnits, fonts) {
  const out=sanitizeFields({sourceCodeUnits})
  let count=0, units=0
  if(fonts!==undefined && (!fonts || typeof fonts!=='object' || Array.isArray(fonts))) return out
  for(const key in fonts) {
    if(!Object.hasOwn(fonts,key))continue
    if(++count>32)return out
    const data=fonts[key]?.data
    if(typeof data!=='string')return out
    units+=data.length
    if(units>resourceLimits.embeddedFontCodeUnits)return out
  }
  return {...out,embeddedFontCount:count,embeddedFontCodeUnits:units}
}
