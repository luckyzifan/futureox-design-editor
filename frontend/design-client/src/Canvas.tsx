import { blurStopOffset, insertBlurStop } from './blur-settings'
import { ColorSwatchPicker } from './ColorInput'
import {SourceMaterialHover} from './SourceMaterialHover'
import {SourceOverviewImage} from './source-overview-image'
import {SourceOpeningSurface,sourcePageClip,type OpeningView,type SourceThumbnailCoverage} from './source-opening-preview'
import {acceptedSourceNativeRegions,visibleSourceNativeRegions,type SourceNativeCoverage} from './source-native-coverage'
import {MATERIAL_MARGIN} from './kernel/source-overview-window'
import {renderExecutionPolicy} from './kernel/client'
import { hoverRefreshDelayMs } from './kernel/power-policy'
import { currentPowerSnapshot } from './kernel/power-source'
import { CpuStage, measureCpuStage } from './cpu-stage-diagnostics'
import { recoverInteractionPreview } from './kernel/interaction-preview-recovery'
import { selectionSizeLabel, selectionSizePillLayout } from './selection-size-label'
import { sketchStackArrowPlan } from './sketch-stack-commands'
import { dragFade, type FadeHandle } from './sketch-fade-geometry'
import { SketchFadeHandles } from './SketchFadeHandles'
import { TextPathHandlesSvg } from './TextPathOverlay'
import { MakeGridCanvasPreview, OffsetPathOriginalPreview, RotateCopiesCanvasPreview, VectorEditBar, VectorPathHover, type VectorHoverProbe } from './VectorEditOverlay'
import { FigmaVectorOperationToolbar } from './FigmaVectorOperationToolbar'
import { commitVectorBranch, isVectorBranchArmed, isVectorEditableNode, vectorVertexDegrees } from './vector-editing-depth'
import { buildTextPathPolyline, projectPointOntoTextPathPolyline, sampleTextPathAtDistance, type TextPathPolyline } from './typography-advanced'
import { canUseSketchFade } from './SketchFadeSection'
import { useSketchAppearance, authoredPageDocument, paperDocument } from './sketch-appearance'
import { SketchCanvasGuides } from './SketchCanvasGuides'
import { sketchGridFor, sketchGridMap, sketchLayoutShown } from './sketch-canvas-grids'
import { HOVER_BLUE, HOVER_STROKE_PX, KEYBOARD_CURSOR_SIZE_PX, KEYBOARD_CURSOR_STROKE_PX, KEYBOARD_MARQUEE_DASH_PX, KEYBOARD_MARQUEE_FILL, KEYBOARD_SELECTION_PINK, MARQUEE_FILL, SELECTION_BLUE, SELECTION_HANDLE_PX, selectionStroke, SKETCH_HANDLE_BORDER, SELECTION_MEMBER_STROKE_PX, SELECTION_UNION_STROKE_PX, SIZE_PILL_TEXT } from './selection-blue'
import { COMPONENT_SET_PURPLE, MASK_OUTLINE_GREEN } from './page-frame-chrome'
import { SpatialCanvasControls, spatialPivotPoint, spatialPoseAfterDrag, type SpatialHandle } from './spatial-canvas-controls'
import { kernelSpatialPivotPlane, kernelSpatialSelectionCorners, type SpatialPivotPlane } from './kernel/picking'
import { rotationChromeHeldToTexture, rotationDocumentChromeSuppressed, rotationStartMemberCorners, rotationStartOutline } from './selection-chrome-pose'
import { selectionMemberCorners, selectionOutlineMembers, sharedRotationFrame } from './selection-outline'
import { referenceOverlayCamera } from './kernel/reference-zoom-frame'
import { canvasOverlayCommands, canvasGpuOverlayOwnsUi, selectionChromeChipWidth } from './canvas-overlay-commands'
import { ALIGNMENT_GUIDE, clipSegmentToViewport, clippedScreenEdgesPath, crispOutlinePath, crispScreenOutlinePath, crispSegmentPath } from './kernel/gpu/canvas-overlay'
import { anchorPlacementBox, diagramFromLines, guidePositionReadout, guideSpacingAvailable, measureAnchors, measureGuideSpacing, readoutAtPoint, spacingInteraction, DISTANCE_PILL_BASELINE_LEAD, DISTANCE_PILL_EXTRA_HEIGHT, DISTANCE_PILL_PAD_X, DISTANCE_PILL_RADIUS, measurementTicks, SPACING_RED, textMeasurementBounds, type Measurement, type SpacingPill } from './canvas-measurements'
import { canvasText } from './canvas-interface-messages'
import { sketchSectionCoversViewport } from './sketch-sections'
import { SketchVariantPills } from './SketchVariantPills'
import { sketchComponentAction, variantOwner } from './sketch-variants'
import { frameTitleShown } from './page-frame-chrome'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { editableInstancePath } from './sketch-instance-path'
import { figmaDevMode, setFigmaDevMode, useFigmaDevMode } from './figma-dev-mode'
import { figmaDrawMode } from './figma-toolbelt'
import { recordCanvasGrid } from './kernel/grid-measurements'
import { canvasActions, CanvasAction, ActionSource, ActionOutcome, ActionReason, modifierBits, type ActionReasonCode, type ActionOutcomeCode } from './canvas-action-diagnostics'
import { actionGeometry, compareActionGeometry } from './canvas-action-geometry'
import { recordNavigationInput } from './kernel/navigation-input'
import { desktopPet } from './desktop-pet'
import { nudgePreference } from './nudge-preference'
import { createKeyboardNudgeGesture, keyboardNudgeActive } from './keyboard-nudge-gesture'
import { deleteSketchInteriorAnchor, insertSketchSegmentMidpoint } from './sketch-path-commands'
import { canResizeKeepingContents, isDimensionNudgeCommand, nudgeSelectionDimensions, rotateSelectionShortcutEvent, rulersToggleEvent } from './canvas-workflow-shortcuts'
import { canvasMarqueeSelection, marqueeReleasePlan, marqueeUsesMatchingSelection, sketchMarqueeClick } from './canvas-selection-workflows'
import { deepSelectChord, doubleClickFollowUp, enterKeyEditsOutline, enterKeyEditsText } from './figma-basic-ops'
import { selectionHasMatchingLayers, shiftMatchingClickTarget } from './selection-queries'
import { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { StartupPreview } from './StartupPreview'
import type { StartupPreview as StartupPixels, PreviewPixels } from './startup-preview'
import { CanvasEditPreview, type RetainedMoveControl } from './CanvasEditPreview'
import { CanvasOverview } from './CanvasOverview'
import { CanvasScrollbars } from './CanvasScrollbars'
import { supportsEditPreview } from './edit-preview'
import { editableFrameCrop, frameCropPatches, resizedNode, resizeGestureAxes } from './selection-properties'
import {cancelToolActivation} from './tool-activation'
import {formatAngleDegrees, lineSelectionBody, selectionHandles, selectionRotation, smallSelectionInterior, transformCursor} from './selection-handles'
import { figmaRotationDegrees, formatFigmaAngle, panelRotationDegrees, panelRotationFromClockwise } from './rotation-field'
import { scaleSubtreePatches, selectionScaleFrame } from './selection-scale'
import {CanvasLayoutHandles} from './CanvasLayoutHandles'
import {CanvasSmartSelection} from './CanvasSmartSelection'
import {pixelGridPathData} from './pixel-grid'
import {CanvasGuides, type GuideMeasureState} from './CanvasGuides'
import { cancelComponentPlacement, takeComponentPlacement } from './component-placement'
import { isSpecification } from './specifications'
import {worldGuides} from './ruler-guides'
import {createSmartGuidesIndex, flatRects, placedSmartGuides, smartGuideTargets, type SmartGuideSegment, type SmartSnapResult, type SnapDistanceLine} from './canvas-smart-guides'
import {useCanvasColorPicker} from './canvas-color-picker'
import { captureContentPlane } from './kernel/content-plane'
import { useUtilityTools, translateVertices } from './utility-tools'
import { CommentDraftComposer, CommentThreadPopover } from './ReviewsPanel'
import { shortcutProfileForUiMode, shortcutPlatform } from './shortcut-profiles'
import { closeShortcutReference, recordShortcutUse, shortcutReferenceOpen } from './shortcut-reference-session'
import { isSketchBooleanCommand } from './sketch-boolean-commands'
import { requestCommandSearch } from './command-search-session'
import { closeLayerFind, layerFindSnapshot, requestLayerFind } from './layer-find-session'
import { dispatchEditorShortcut, resolveEditorShortcut, shortcutTargetOwnsKeyboard } from './editor-shortcuts'
import { createPortal, flushSync } from 'react-dom'
import { scheduleCanvasView } from './canvas-view-schedule'
import { gridOverlayCells, gridOverlayPlan, layoutGridRectangles } from './grid-overlay'
import { canvasDropFrame, insideParentFrame } from './canvas-drop'
import { clearSketchRoundedRectangleMode, dispatchEditorCommand, fitEditorCamera, isSketchRoundedRectangleMode } from './editor-commands'
import { opensDirectLayerPicker } from './layer-lock'
import { commitPendingEdits, pendingOperationEpoch, registerPendingEdit, pendingEditsChanged } from './pending-edits'
import { lockedSelectionIds } from './canvas-menu-model'
import { modalOwnsKeyboard } from './modal-keyboard'
import { MemoizedViewControls } from './ViewControls'
import { CanvasTextEditor } from './TextEditor'
import { createBox, localClockwiseAfter, resizeAnchorPoint, resizeBasisIsAxisAligned, resizeInBasis, resizeSnapEnd, SKETCH_POINT_SNAP_STEPS, snapLocalClockwise, snapMove, selectionLocalBounds, vectorPointSnaps, type LiveGeometryPatch, type ResizeDimensionMatch } from './canvas-view'
import { fitBounds, fitSelectedBounds, isNativePinch, revealInView, screenToWorld, worldToScreen, zoomAt, zoomStep, type CanvasCamera } from './canvas-camera'
import { WheelCameraGesture, WheelModifierHistory } from './wheel-camera-gesture'
import { PenPriority, TouchContacts, decidePointerDown, pairCentroid, pinchCamera, pointerKind } from './pointer-gestures'
import { desktopBridge, type LocalCursorChat, type LocalPeer } from './desktop'
import { CursorChat } from './CursorChat'
import {
  kernelLayout,
  kernelStrokeHandles,
  initializePicking,
  kernelBounds,
  kernelSnapPoint,
  kernelHitWorld,
  kernelFillWorld,
  kernelTextLayout,
  kernelTextVerticalMeasurement,
  pickingGeometryEpoch,
  type StrokeHandle,
} from './kernel/picking'
import { profileTopology, syncProfileSeamAt } from './stroke-profile'
import React, { lazy, Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor, EditorState, Tool, View } from './engine'
import { KernelSurface, type PresentedFrame } from './kernel/Surface'
import { PAN_RERENDER_MARGIN_PX, PanStableFrames, pannedGroupTransform, panSample } from './canvas-camera-free'
import { isOptInFlagEnabled } from './kernel/render-flag-policy'
import { NativeSourceSurface, type NativeSourceStatus } from './kernel/NativeSourceSurface'
import type { SourceCanvasSnapshot } from './desktop'
import type { GpuMoveControl, InteractionProps } from './kernel/interaction-layers'
import {
  type Point,
  type Bounds,
  type Matrix,
  type DesignDocument,
  type DesignNode,
  type Network,
  type CurveMode,
  uid,
  paint,
  node,
  identity,
  defaultSizing,
  defaultTextStyle,
} from './model'
import {
  apply,
  inverse,
  translate,
  multiply,
  worldMatrix,
  type ParentMap,
  scene,
  SpatialIndex,
  unionBounds,
  boxPoints,
  contains,
  bounds,
  matrixString,
  networkD,
  toNetwork,
  edgeD,
  vertexIndex,
  distance,
  pointInContours,
  segmentDistance,
} from './geometry'
import { splitEdge } from './vector'
import { imageData } from './persistence'
import { GIF_FIRST_FRAME_RULE } from './image-import'
import { currentPreparedDocumentJson } from './prepared-document'
import { cropImageNode, imageFrameSize, imageNaturalSize, materializedImageTransform } from './image-crop'
import {
  cancelImageCropEdit,
  cancelImageCropSession,
  clearPlaceImageQueue,
  finishImageCropEdit,
  imageCropEditOwned,
  imageCropSnapshot,
  isPlaceQueueCurrent,
  placeImageSnapshot,
  previewImageCrop,
  requestImageCrop,
  subscribeImageCrop,
  subscribePlaceImage,
} from './image-editing'
import { PencilInput, freehandNode, type PencilSettings, type FreehandTool } from './freehand'
import { brushPreviewSettings, DRAW_BRUSH_SCATTER_PRESETS, DRAW_BRUSH_STRETCH_PRESETS, isDrawBrushStyle } from './draw-brush-style'
import { NumberField } from './fields'
import { createShapeSeed, resolveShapeCreation, creationPointCount, creationToolStaysArmed, creationGhostNode, creationGhostWorldTransform, creationPreviewPoints, creationVisiblePaint, retainHeldCreation, translateCreationAnchor, breakOpenPageMaskChain, type ShapeCreationKind, type ShapeCreationSeed } from './shape-creation'
import { lastFigmaFrameSize, rememberFigmaFrameSize } from './figma-frame-size'
import { addAdjacentFigmaFrame, hoveredAdjacentFrame } from './figma-adjacent-frame'
import { insertKeyboardPlacedNode, keyboardPlacementPoint, keyboardPlacedNode, keyboardPlacesTool } from './keyboard-placement'
import { toggleSketchMaxRadius, sketchRadiiAfterDrag, cornerHandlePoint, cornerRadiiAfterDrag, canvasGradientEdit, firstGlass, glassHandleWorld, glassLightAngle, gradientAngleFromLocal, gradientAngleHandle, gradientCrossHandle, gradientCrossRadiusFromLocal, gradientEllipseTransform, gradientEndpoints, gradientStopOffset, gradientStopPoint, gradientSupportsCrossAxis, insertGradientStop, readGradientCrossRadius, rectangleCornerTarget, sketchGradientStopOffset, type CornerIndex } from './canvas-material-handles'
import { endGradientCanvasEdit, gradientCanvasEdit, gradientCanvasEditing, selectGradientCanvasStop, subscribeGradientCanvasEdit } from './gradient-canvas-edit'
import { beginArcDrag, cornerRadiusAfterScreenDrag, dragEllipseArc, ellipseArcClosed, ellipseHandlePoints, rectangleCornerIndices, shapeParameterCaption, showEllipseHandles, showPolygonStarHandles, type ArcDragState } from './shape-control-handles'
import { CanvasContextMenu, type CanvasContextMenuProps } from './CanvasContextMenu'
import { ArrangementPreview } from './ArrangementPreview'
import { enclosedSketchFrameLayers } from './sketch-frame-creation'
import { isAlignmentCommand } from './alignment-availability'
import { editablePointNetwork } from './editable-network'
import { selectAllVectorAnchors } from './figma-vector-edit'
import { pointNetworkPatch } from './vector-point-corners'
import {
  PEN_BLUE, PEN_HIT_PX, constrainToAngles, penAffordance, penCurvePath, penHandleMove, penHitsNetwork,
  penPointerDown, popPenPoint, dragBezierHandle, changeCurveModes, explicitCurveMode, pruneCurveModes, anchorModeLabels, SKETCH_CURVE_MODES, toggleAnchorSmoothing, type PenDraft,
} from './pen-geometry'
import { ERASER_SCREEN_PX } from './vector-eraser'
import { dragThresholdPassed, selectedGroupDragIntent, selectedChildDragIntent, selectedOwnedDragIntent, selectionPointerDown, frameTitleHit } from './canvas-pointer-intent'
import { isInnerShadowFill } from './kernel/interaction-patch-transforms'
import { moveCanvasFeedback, concealCanvasFeedback, restoreCanvasFeedbackVisibility } from './canvas-move-feedback'
import { clampRotationHintPosition, formatRotationHint, mountGestureFollow, isolatedGestureCrop, cpuLeafTranslationPlan, visibleFollowBox, screenWarp, type GestureFollowLayer } from './gesture-follow'
import { groupDragDeviceOffset, groupDragFits, groupDragPreviewPlan, isGroupDragLayer, mountGroupDragPreview, type GroupDragPreviewPlan } from './group-drag-preview'
import { isRotationCompositeLayer, mountRotationComposite, mountRotationSource, rotationCompositePlan, rotationSourceCandidateBox, rotationSourcePlan, type RotationCompositePlan } from './rotation-source-preview'
import { retainedBoardPlan } from './retained-board-preview'
import { interactivePath, navigateSelection, selectionFamilyIds } from './selection-hierarchy'
import { presentedPenVertex, remapPointerAnchor } from './canvas-published-input'
import { constrainAngle, penHandle } from './pen-constraints'
import { hitPrototypeHead, hitPrototypeLink, jumpToNode, prototypeArrowPoints, prototypeLinks } from './canvas-navigation'
import { PrototypeFlowBadges, PrototypeWire } from './PrototypeWire'
import { usePrototypeTab } from './prototype-chrome'
import { authorSketchHotspot, isSketchHotspot } from './sketch-hotspot'
import { canvasLayerFeedback } from './canvas-layer-feedback'
import { applyWholeTextStyle, inlineTextPreviewSchema } from './text'
import { presentChrome } from './english-chrome'
import { CanvasOutlines, createOutlineScene, outlineHits } from './CanvasOutlines'
import type { DesignCheckVisual } from './check-designs-request'
import { ShapeBuilderCanvasOverlay } from './ShapeBuilderCanvasOverlay'

const InteractiveCropBar = lazy(() => import('./ImageCropAndPlaceOverlay').then(({ InteractiveCropBar }) => ({ default: InteractiveCropBar })))
const InteractiveCropSvg = lazy(() => import('./ImageCropAndPlaceOverlay').then(({ InteractiveCropSvg }) => ({ default: InteractiveCropSvg })))
const PlaceImageStage = lazy(() => import('./ImageCropAndPlaceOverlay').then(({ PlaceImageStage }) => ({ default: PlaceImageStage })))

import {
  CAMERA_FREE_TOOLS,
  createShellSnapshotStore,
  DEFAULT_SELECTION_PIVOT,
  emptyBox,
  PresentedSignal,
  shapeParameters,
  type CanvasHandleTap,
  type CanvasPointerInput,
  type CanvasTitleTap,
  type Drag,
  type FrameTitleEditState,
  type GradientStopKeyboardTarget,
  type Pen,
  type TextEditEntry,
} from './canvas-types'
import {
  CanvasCameraLeaf,
  LockedSelectionChrome,
  MeasurementGuides,
  MoveDistanceGuides,
  MoveGapGuides,
  ResizeDimensionGuides,
  SelectionChromeChip,
  SelectionResizeHandle,
  SelectionScaleHandles,
} from './CanvasChromePrimitives'

export function Canvas({ editor, checkVisual, vectorToolbarDocked = false, peers = [], cursorChats, postCursorChat, zoomControlsTarget, compactChrome = false, startupPreview, loading = false, suppressLoadingPlaceholder = false, fitInitialSession, onOpeningStatus, onCapturePreview, prepareSourceDisplay, nativeSource, openingSource, openingPage, focusedMaterial, onSourceDetail, onSourceViewport, hideNative, parkNative, sourcePageBoxes, onSourcePresented, onNativeSourceStatus, onOpenSourcePoint, pickSourceMaterial, onSelectSourcePoint, onInteractSourcePoint, selectedMaterialBox, blurEffectIndex, blurStopIndex, onSelectBlurStop, onExitBlurEdit, editTextRef, onEditSpecification, onToggleUi, interfaceVisible, inspectorVisible = true, onPreviewFlow, sketchPrototype = false, renderPaused = false, releaseRetainedSource = false }: {
  sketchPrototype?: boolean
  renderPaused?: boolean
  releaseRetainedSource?: boolean
  checkVisual?: DesignCheckVisual
  editor: Editor; vectorToolbarDocked?: boolean; peers?:LocalPeer[]; zoomControlsTarget?: HTMLElement | null; compactChrome?: boolean
  fitInitialSession?: number
  cursorChats?: ReadonlyMap<string, LocalCursorChat>
  postCursorChat?: (text: string) => void
  blurEffectIndex?: number; blurStopIndex?: number; onSelectBlurStop?: (index: number) => void; onExitBlurEdit?: () => void
  editTextRef?: React.Ref<(id: string) => void>
  onEditSpecification?: (id: string) => void
  onToggleUi?: () => void
  interfaceVisible?: boolean
  inspectorVisible?: boolean
  onPreviewFlow?: (startNode: string) => void
  startupPreview?: StartupPixels; loading?: boolean; suppressLoadingPlaceholder?: boolean
  onOpeningStatus?: (status: 'ready' | 'failed') => void
  focusedMaterial?:number;onSourceDetail?:(roots:number[])=>void;onSourceViewport?:(box:import('./desktop').SourceCanvasBox,anchor?:Point,density?:number)=>void;hideNative?:boolean;parkNative?:boolean
  openingPage?:string
  sourcePageBoxes?:import('./desktop').SourceCanvasBox[]
  openingSource?:OpeningView
  onSourcePresented?:(view:{x:number;y:number;zoom:number})=>void
  prepareSourceDisplay?:boolean
  nativeSource?:SourceCanvasSnapshot
  onNativeSourceStatus?:(status:NativeSourceStatus)=>void
  pickSourceMaterial?:(point:Point)=>import('./desktop').SourceCanvasItem|undefined
  onSelectSourcePoint?:(point:Point)=>void
  onInteractSourcePoint?:(point:Point,options?:import('./LargeDocumentWorkspace').SourcePointInteraction)=>boolean
  selectedMaterialBox?:Bounds
  onOpenSourcePoint?:(point:Point)=>void
  onCapturePreview?: (document: import('./model').DesignDocument, version: number, pixels: PreviewPixels) => Promise<void>
}) {
  const canvasChromeSelector = 'button,input,select,textarea,[contenteditable="true"],.canvas-controls,.canvas-scrollbars,.canvas-overview,.pencil-controls,.rich-text-editor'
  // Camera-free shell (strict opt-in VITE_DESIGN_CANVAS_CAMERA_FREE). While it
  // is active the subscription excludes the camera: a same-zoom pan moves the
  // stage imperatively (syncCamera) and never renders this component, while a
  // zoom change still publishes through the committed zoom.
  const cameraFreeFlag = isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_CANVAS_CAMERA_FREE')
  // Decided at the end of each render; the subscription selectors read it.
  const cameraFreeActiveRef = useRef(false)
  // Stage groups opt in to the imperative pan only while the flag is on, so the
  // default DOM carries no extra attribute.
  const panMarker = cameraFreeFlag ? 'world' : undefined
  const shellStore = useMemo(() => createShellSnapshotStore(editor), [editor])
  const shell = useSyncExternalStore(editor.subscribe, shellStore.getSnapshot)
  // With the flag on the committed camera is read live, so a render from any
  // other cause lays out for the real view. `state.view` is then this view.
  const view = cameraFreeFlag ? editor.state.view : (shell.state as EditorState).view
  const state = cameraFreeFlag ? { ...shell.state, view } as EditorState : shell.state
  const { locale, uiMode, sketchOutlines, sketchHighlights, sketchGuides, sketchFrameOrder } = useInterfacePreferences()
  const { paper } = useSketchAppearance()
  const hideSelection = uiMode === 'sketch' && !sketchOutlines
  const selectionColor = selectionStroke(uiMode)
  const devMode = useFigmaDevMode()
  const devInspect = devMode && uiMode === 'figma'
  useEffect(() => {
    if (uiMode !== 'sketch' && editor.state.alignmentReference) editor.set({ alignmentReference: undefined })
  }, [editor, uiMode])
  const outlineAvailable = !nativeSource && !openingSource
  const outlines = uiMode === 'figma' && outlineAvailable && !!state.outlines
  const outlineScene = useMemo(() => outlines ? createOutlineScene(state.doc, state.page,
    state.outlineHiddenLayers !== false, !!state.outlineObjectBounds) : null,
  [outlines, state.doc, state.page, state.outlineHiddenLayers, state.outlineObjectBounds])
  const cropFrame = uiMode === 'sketch' ? state.frameCrop : null
  useEffect(() => {
    if (state.frameCrop && uiMode !== 'sketch') editor.set({ frameCrop: null })
  }, [editor, state.frameCrop, uiMode])
  useEffect(() => { editor.applyPencilLayout(uiMode) }, [editor, uiMode])
  useEffect(() => { if (state.tool !== 'rectangle') clearSketchRoundedRectangleMode(editor) }, [editor, state.tool])
  const chromeCopy = canvasText[locale]
  const blurEditActive = useRef(false)
  const exitBlurEditor = useRef(onExitBlurEdit)
  blurEditActive.current = blurEffectIndex !== undefined
  exitBlurEditor.current = onExitBlurEdit
  const retainedMove = useRef<RetainedMoveControl|null>(null)
  const thumbnailCoverage=useRef<SourceThumbnailCoverage['current']>(undefined)
  const [sourceNativeCoverage,setSourceNativeCoverage]=useState<SourceNativeCoverage>()
  const overviewAnchor=useRef<Point|undefined>(undefined)
  const sourceWheel = useRef<{token:string; view:CanvasCamera} | undefined>(undefined)
  const gpuMove = useRef<GpuMoveControl | null>(null)
  const interactionDocument = paperDocument(state.doc, state.page, paper)
  const endGpuMove = useCallback(() => {
    gpuMove.current?.end(paperDocument(editor.state.doc, editor.state.page, paper))
  }, [editor, paper])
  const drag = useRef<Drag | null>(null)
  const rotationShortcut = useRef(false)
  const [rotationShortcutActive, setRotationShortcutActive] = useState(false)
  const setRotationShortcut = (active: boolean) => {
    rotationShortcut.current = active
    setRotationShortcutActive(active)
  }
  useEffect(() => { setRotationShortcut(false) }, [editor, uiMode, state.page, state.selection, editor.sessionGeneration])
  const pendingSourceDrag = useRef<{
    pointerId: number
    startScreen: Point
    lastScreen: Point
    startLocalWorld: Point
    lastEvent: CanvasPointerInput
    moved: boolean
  } | null>(null)
  const sourceTransitionFromEpoch = useRef(-1)
  const sourceTransitionSession = useRef(-1)
  const gestureFollow = useRef<GestureFollowLayer | null>(null)
  const rotationHintRef = useRef<HTMLDivElement | null>(null)
  const updateRotationHint = (screen: Point, degrees: number) => {
    const hint = rotationHintRef.current
    if (!hint) return
    const clamped = clampRotationHintPosition(screen, {
      width: host.current?.clientWidth || size.width,
      height: host.current?.clientHeight || size.height,
    })
    hint.style.left = `${clamped.x}px`
    hint.style.top = `${clamped.y}px`
    hint.textContent = formatRotationHint(degrees)
  }
  const sourceRotation = useRef(false)
  const [sourceRotationPaint, setSourceRotationPaint] = useState(false)
  const noteSourceRotation = (active: boolean) => {
    if (sourceRotation.current === active) return
    sourceRotation.current = active
    setSourceRotationPaint(active)
  }
  const dropGestureFollow = () => {
    const layer = gestureFollow.current
    if (layer && isGroupDragLayer(layer) && drag.current?.groupFollow) drag.current.groupFollow = null
    if (host.current?.dataset.groupDragPreview) delete host.current.dataset.groupDragPreview
    if (layer) {
      gestureFollow.current = null
      layer.destroy()
      restoreGpuOverlays()
    }
    noteSourceRotation(false)
  }
  const keepGpuGesture = (gesture: Drag | null) => {
    if (gesture?.kind === 'rotate') { gesture.rotationSourceRejected = true; gesture.rotationCompositePlan = null }
    else if (gesture) { gesture.followPlan = null; gesture.leafFollow = null }
    dropGestureFollow()
  }
  const [gpuReadyRevision, gpuReadyChanged] = useState(0)
  const interactionReady = useMemo(() => () => gpuReadyChanged(value => value + 1), [])
  const gpuMovedOverlays = useRef(new Map<SVGElement, string>())
  const gpuMovedBaseDoc = useRef<typeof state.doc | null>(null)
  const shownPixelDocumentRef = useRef<typeof state.doc | null>(null)
  const heldGpuRelease = useRef<{ epoch: number; pageId: string; ids: string[]; target: typeof state.doc } | null>(null)
  const restoreGpuOverlays = () => {
    heldGpuRelease.current = null
    gpuMovedBaseDoc.current = null
    for (const [element, transform] of gpuMovedOverlays.current) element.style.transform = transform
    gpuMovedOverlays.current.clear()
  }
  const syncHeldGpuRelease = (frame: PresentedFrame | null = presentedSignal.getSnapshot().frame) => {
    const held = heldGpuRelease.current
    if (!held) return
    const shownDoc = frame ? (frame.interactionDocument ?? frame.document) : null
    const currentTarget = paperDocument(editor.state.doc, editor.state.page, paper)
    if (held.epoch !== editor.sessionGeneration || held.pageId !== editor.state.page ||
        (held.target !== editor.state.doc && held.target !== currentTarget) ||
        held.ids.length !== editor.state.selection.length || held.ids.some((id, index) => id !== editor.state.selection[index]) ||
        (frame && !frame.preview && frame.epoch === held.epoch && frame.pageId === held.pageId && shownDoc === held.target)) {
      restoreGpuOverlays()
    }
  }
  const fallbackMove = useRef<{ document: typeof state.doc; epoch: number; pageId: string; ids: string[] } | null>(null)
  const fallbackHiddenOverlays = useRef(new Map<SVGElement, string>())
  const clearFallbackMove = () => {
    fallbackMove.current = null
    restoreCanvasFeedbackVisibility(fallbackHiddenOverlays.current)
  }
  const presentedRef = useRef<PresentedSignal | null>(null)
  presentedRef.current ??= new PresentedSignal()
  const presentedSignal = presentedRef.current
  const syncFallbackMove = (frame: PresentedFrame | null = presentedSignal.getSnapshot().frame) => {
    const pending = fallbackMove.current
    if (!pending) return
    if (pending.epoch !== editor.sessionGeneration || pending.pageId !== editor.state.page ||
        pending.ids.length !== editor.state.selection.length || pending.ids.some((id, index) => id !== editor.state.selection[index])) {
      clearFallbackMove()
      return
    }
    if (frame && !frame.preview && frame.epoch === pending.epoch && frame.pageId === pending.pageId && frame.document === pending.document) {
      clearFallbackMove()
      return
    }
    if (host.current) concealCanvasFeedback(host.current, pending.ids, fallbackHiddenOverlays.current)
  }
  const awaitFallbackMove = () => {
    fallbackMove.current = { document: editor.state.doc, epoch: editor.sessionGeneration, pageId: editor.state.page, ids: [...editor.state.selection] }
    syncFallbackMove()
  }
  const recordPresentation = useCallback((frame: PresentedFrame | null) => {
    if (frame) {
      const document = authoredPageDocument(frame.document)
      const interaction = frame.interactionDocument && authoredPageDocument(frame.interactionDocument)
      if (document !== frame.document || interaction !== frame.interactionDocument)
        frame = { ...frame, document, interactionDocument: interaction }
    }
    shownPixelDocumentRef.current = frame && frame.epoch === editor.sessionGeneration &&
      frame.pageId === editor.state.page && frame.document.id === editor.state.doc.id
      ? (frame.interactionDocument ?? frame.document)
      : null
    editor.observeCanvasPresentation(frame)
    presentedSignal.set(frame)
    syncFallbackMove(frame)
    syncHeldGpuRelease(frame)
    gestureFollow.current?.releaseIfPresented(frame)
  }, [editor, presentedSignal])
  // While the camera-free shell is active, a presented frame that differs from
  // the published one only by a same-zoom pan keeps the published identity; the
  // shell then moves the stage itself. Inactive it publishes every frame,
  // because the legacy shell needs the pan frame. The default path reads the
  // signal itself, unchanged.
  const panStableFrames = useMemo(() => cameraFreeFlag
    ? new PanStableFrames(presentedSignal, () => cameraFreeActiveRef.current) : null, [cameraFreeFlag, presentedSignal])
  const presentedSource = panStableFrames ?? presentedSignal
  const presented = useSyncExternalStore(presentedSource.subscribe, presentedSource.getSnapshot).frame
  const presentationScopeMatches = presented?.epoch === editor.sessionGeneration &&
    presented.pageId === state.page && presented.document.id === state.doc.id
  const focusEffect = blurEffectIndex !== undefined && state.selection.length === 1
    ? state.doc.nodes[state.selection[0]]?.effects[blurEffectIndex]
    : undefined
  const zoomFocusCanvas = view.zoom >= 32 && state.doc.rasterProfile === 'analytic' &&
    !state.doc.colorManagement && !!focusEffect?.visible && (focusEffect.zoomBlur?.amount || 0) > 0
  const residentWebgpuEditSync = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
    renderExecutionPolicy.desktopDisplay && !renderExecutionPolicy.hdrCompositing &&
    presentationScopeMatches && presented.computeBackend === 'webgpu'
  const progressiveBlurCanvas = renderExecutionPolicy.desktopDisplay && !renderExecutionPolicy.hdrCompositing &&
    presentationScopeMatches && presented.computeBackend === 'webgpu' && state.doc.rasterProfile === 'analytic' &&
    !state.doc.colorManagement && !!focusEffect?.visible && !!focusEffect.gradientBlur?.sketch && focusEffect.kind === 'background-blur'
  const screenPaper = interactionDocument !== state.doc
  // Editing paint or points needs the native renderer through release.
  const canvasFilterEdit = zoomFocusCanvas || progressiveBlurCanvas ||
    (uiMode === 'sketch' && (!!state.sketchFadeEdit || state.tool === 'vector'))
  // Filter parameters change paint. The canvas planner supplies their native
  // footprint and avoids a concurrent transform capture of the same page.
  // Outline view must follow the authored preview; a captured colour image or
  // GPU pose would cover the wireframe with stale pixels.
  const gpuPreviewAvailable = !canvasFilterEdit && !outlines && !!gpuMove.current?.covers(interactionDocument, state.selection, view)
  const exactRotation = drag.current?.kind === 'rotate' && !!drag.current.renderRotationRaster
  const vectorPreviewSupport = useMemo(() => ({ document: state.doc, pageId: state.page,
    supported: !canvasFilterEdit && !screenPaper && !residentWebgpuEditSync && !gpuPreviewAvailable && !exactRotation && supportsEditPreview(state.doc, state.page) }),
    [state.doc, state.page, residentWebgpuEditSync, gpuPreviewAvailable, canvasFilterEdit, screenPaper, exactRotation])
  const vectorPreviewSupported = vectorPreviewSupport.supported
  const domEditPreviewSupported = !outlines && !canvasFilterEdit && !screenPaper && !residentWebgpuEditSync && !gpuPreviewAvailable &&
    (vectorPreviewSupported || !exactRotation && !!retainedMove.current?.covers(state.doc, state.selection, view))
  const editPreviewSupported = !canvasFilterEdit && (gpuPreviewAvailable || domEditPreviewSupported)
  const editPreviewVisible = presentationScopeMatches &&
    (gpuPreviewAvailable && !!gpuMove.current?.isActive() || domEditPreviewSupported && presented.document !== state.doc)
  const editInputAt = useRef(0)
  const [size, setSize] = useState({ width: 1000, height: 800 })
  const sizeRef = useRef(size)
  sizeRef.current = size
  // One derivation for the render and for the camera-free pan sync, so both
  // always agree on the overlay camera. referenceOverlayCamera is unchanged.
  const overlayInputs = useRef({ cpu: false, scopeMatches: false, editPreview: false })
  overlayInputs.current = {
    cpu: presented?.computeBackend === 'cpu',
    scopeMatches: presentationScopeMatches,
    editPreview: editPreviewVisible && !gpuPreviewAvailable,
  }
  const displayCameraFor = (live: View, presentedView: CanvasCamera | null) => referenceOverlayCamera({
    ...overlayInputs.current, live, presented: presentedView, viewport: sizeRef.current,
  })
  const overlayCamera = (live: View) => displayCameraFor(live,
    cameraFreeFlag ? presentedSignal.getSnapshot().frame?.view ?? null : presented?.view ?? null)
  const displayView = overlayCamera(view)
  const displayViewRef = useRef(displayView)
  displayViewRef.current = displayView
  // Camera-free pan. Stage groups marked data-canvas-camera-pan carry the
  // camera they were rendered with; between renders a same-zoom pan is added
  // to that camera directly, exactly like the compositor reprojection that
  // moves the whole stage, so the shell does not render (syncCamera below).
  const stage = useRef<SVGSVGElement>(null)
  const renderedDisplay = useRef(displayView)
  renderedDisplay.current = displayView
  const appliedPan = useRef({ dx: 0, dy: 0 })
  const [, renderForPan] = useState(0)
  const panSettleFrame = useRef<number | null>(null)
  const panSettlePending = useRef(false)
  const panPublications = useRef(0)
  const panSettleArmedAt = useRef(0)
  const applyStagePan = (dx: number, dy: number) => {
    appliedPan.current = { dx, dy }
    for (const group of stage.current?.querySelectorAll<SVGGElement>('[data-canvas-camera-pan]') ?? [])
      group.setAttribute('transform', pannedGroupTransform(group.dataset.canvasCameraPan === 'screen' ? 'screen' : 'world', renderedDisplay.current, dx, dy))
  }
  const syncCamera = () => {
    panPublications.current++
    const shown = displayCameraFor(editor.state.view, presentedSignal.getSnapshot().frame?.view ?? null)
    // Pointer handlers read the live overlay camera between renders.
    displayViewRef.current = shown
    const sample = panSample(renderedDisplay.current, shown)
    if (sample.kind === 'render') { renderForPan(value => value + 1); return }
    if (sample.dx === appliedPan.current.dx && sample.dy === appliedPan.current.dy) return
    if (sample.dx !== 0 || sample.dy !== 0) panSettlePending.current = true
    applyStagePan(sample.dx, sample.dy)
  }
  /** Render once more when the camera goes idle, so the settled stage is the
   * exact React render for the final view (culling, crisp chrome, closures)
   * and effects that compare the view run once with it unchanged. Only this
   * render clears the pending settle: an intermediate render must not. */
  const schedulePanSettle = () => {
    if (panSettleFrame.current !== null) return
    panSettleArmedAt.current = panPublications.current
    panSettleFrame.current = requestAnimationFrame(() => {
      panSettleFrame.current = null
      if (panSettleArmedAt.current !== panPublications.current) schedulePanSettle()
      else if (panSettlePending.current) { panSettlePending.current = false; renderForPan(value => value + 1) }
    })
  }
  useLayoutEffect(() => {
    if (!cameraFreeActiveRef.current) {
      // A React render already restored the world groups; the screen group has
      // no transform of its own to restore.
      if (appliedPan.current.dx !== 0 || appliedPan.current.dy !== 0) applyStagePan(0, 0)
      panSettlePending.current = false
      return
    }
    syncCamera()
    // This effect re-ran, so its cleanup cancelled an armed settle frame.
    if (panSettlePending.current) schedulePanSettle()
    const unsubscribeCamera = editor.subscribeCamera(() => { syncCamera(); schedulePanSettle() })
    const unsubscribeFrames = presentedSignal.subscribe(syncCamera)
    return () => {
      unsubscribeCamera(); unsubscribeFrames()
      if (panSettleFrame.current !== null) { cancelAnimationFrame(panSettleFrame.current); panSettleFrame.current = null }
    }
  })
  const vectorPlacementPoint = (point: Point) => uiMode === 'figma' && editor.state.snapPixels ? kernelSnapPoint(point) : point
  // Coalesced camera writes live on the editor (see Editor.setViewCoalesced)
  // so every entry point — wheel, zoom buttons, commands — observes
  // one consistent pending camera. Gestures flush synchronously on completion.
  const flushView = () => {
    editor.flushPendingView()
  }
  const discardPendingView = () => {
    editor.discardPendingView()
  }
  const scheduleView = (next: View) => {
    // A same-zoom pan commit renders nothing in the camera-free shell, so it
    // needs no synchronous React flush; the parked zoom before it still does.
    scheduleCanvasView(editor, next, flushSync, import.meta.env.VITE_DESIGN_LEADING_PAN_INPUT !== '0',
      cameraFreeActiveRef.current ? run => run() : flushSync)
  }
  /** Base camera for incremental wheel math: the pending write when one is
   * coalesced, otherwise the committed editor view. */
  const pendingBase = () => editor.effectiveView()
  useLayoutEffect(() => discardPendingView(), [editor, editor.sessionGeneration, state.page])
  const sourceHover=useRef<import('./source-hover-detail').SourceHoverHub>({}).current
  const host = useRef<HTMLDivElement>(null)
  const temporaryZoomKey = useRef<string | null>(null)
  const zoomToolHold = useRef<{ code: string; previousTool: Tool; used: boolean; session: number } | null>(null)
  const releaseTemporaryZoom = () => {
    if (temporaryZoomKey.current === null) return
    temporaryZoomKey.current = null
    editor.endTemporaryZoom()
  }
  const releaseZoomToolHold = () => {
    const hold = zoomToolHold.current
    if (!hold) return
    zoomToolHold.current = null
    if (!hold.used || editor.sessionGeneration !== hold.session || editor.state.tool !== 'zoom') return
    if (drag.current?.kind === 'zoom') drag.current.restoreToolAfterZoom = hold.previousTool
    else editor.set({ tool: hold.previousTool })
  }
  useEffect(() => () => releaseTemporaryZoom(), [editor])
  useLayoutEffect(() => {
    if (uiMode !== 'sketch') releaseTemporaryZoom()
  }, [editor, uiMode])
  const pendingBoardMove = useRef<Parameters<Editor['preview']>|null>(null)
  useLayoutEffect(() => {
    if (fallbackMove.current?.epoch === editor.sessionGeneration && fallbackMove.current.pageId === state.page)
      fallbackMove.current.document = state.doc
    syncFallbackMove()
    syncHeldGpuRelease()
  }, [state.doc, state.selection, state.page, editor.sessionGeneration, presented, paper])
  useLayoutEffect(() => {
    // A render can recreate selection nodes and drop the hidden flag. Keep the
    // stale outline from painting above the snapshot that is already following.
    if (gestureFollow.current && host.current)
      gestureFollow.current.reconceal(host.current)
  })
  useEffect(() => {
    let wasActive = editor.interactionActive
    return editor.subscribe(() => {
      const nowActive = editor.interactionActive
      if (!nowActive) {
        if (wasActive && drag.current && drag.current.kind !== 'pan' && drag.current.kind !== 'marquee' && drag.current.kind !== 'zoom') {
          cancelQueuedMove()
          clearMouseCaptureRecovery()
          drag.current = null
        }
        if (fallbackMove.current) {
          fallbackMove.current.document = editor.state.doc
          syncFallbackMove()
        } else clearFallbackMove()
        retainedMove.current?.restore(); endGpuMove()
        if (!heldGpuRelease.current) restoreGpuOverlays()
        else syncHeldGpuRelease()
        pendingBoardMove.current = null
        if (!gestureFollow.current?.holding) dropGestureFollow()
      }
      wasActive = nowActive
    })
  }, [editor, endGpuMove])
  useEffect(() => editor.subscribeEdits(event => {
    if ((event.kind === 'undo' || event.kind === 'redo') && event.session === editor.sessionGeneration) {
      restoreGpuOverlays()
      clearFallbackMove()
      if (gestureFollow.current) dropGestureFollow()
      gpuMove.current?.applyHistoryDocument?.(paperDocument(editor.state.doc, editor.state.page, paper))
      setRefineDocument(editor.state.doc)
    }
  }), [editor, paper])
  const subscribeHistoryChanges = useCallback((listener: () => void) => editor.subscribeEdits(event => {
    if (event.session === editor.sessionGeneration && (event.kind === 'undo' || event.kind === 'redo')) listener()
  }), [editor])
  const documentCommitListeners = useRef(new Set<(event: { kind: 'edit' | 'undo' | 'redo'; document: DesignDocument; pageId: string; session: number }) => void>())
  const preflightSurfaceEligible = useRef(false)
  const notifyDocumentCommit = (kind: 'edit' | 'undo' | 'redo') => {
    if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC === '0' ||
        !preflightSurfaceEligible.current || editor.interactionActive) return
    const event = { kind, document: editor.state.doc, pageId: editor.state.page, session: editor.sessionGeneration }
    for (const listener of documentCommitListeners.current) listener(event)
  }
  const subscribeDocumentCommits = useCallback((listener: (event: { kind: 'edit' | 'undo' | 'redo'; document: DesignDocument; pageId: string; session: number }) => void) => {
    documentCommitListeners.current.add(listener)
    const unsubscribe = editor.subscribeEdits(event => {
      if (event.session === editor.sessionGeneration && (event.kind === 'undo' || event.kind === 'redo') &&
          preflightSurfaceEligible.current && !editor.interactionActive) {
        listener({ kind: event.kind, document: editor.state.doc, pageId: editor.state.page, session: event.session })
      }
    })
    return () => {
      documentCommitListeners.current.delete(listener)
      unsubscribe()
    }
  }, [editor])
  useEffect(() => {
    if (!import.meta.env.DEV || !host.current) return
    const element = host.current
    let raf = 0, previous = 0, active = false, intervals: number[] = []
    let samples: { at: number; frames: number; uploads: number; samples: number; moves: number }[] = []
    const sample = (at: number) => {
      const data = element.querySelector<HTMLElement>('.kernel-compositor')?.dataset
      if (data && samples.length < 600) samples.push({ at, frames: Number(data.compositorFrames || 0),
        uploads: Number(data.compositorUploads || 0), samples: Number(data.interactionSamples || 0), moves: Number(data.interactionMoves || 0) })
    }
    const tick = (now: number) => {
      if (!active) return
      if (previous && intervals.length < 600) intervals.push(now - previous)
      sample(now); previous = now; raf = requestAnimationFrame(tick)
    }
    const start = () => {
      cancelAnimationFrame(raf); active = true; previous = 0; intervals = []; samples = []; sample(performance.now())
      raf = requestAnimationFrame(tick)
    }
    const finish = () => {
      if (!active) return
      active = false; cancelAnimationFrame(raf)
      const sorted = [...intervals].sort((a,b) => a-b)
      element.dataset.frameTrace = JSON.stringify({ kind: 'main-thread-rAF', visible: !window.document.hidden,
        frames: intervals.length, p50: sorted[Math.floor(sorted.length * .5)] || 0,
        p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * .95))] || 0,
        over25ms: intervals.filter(ms => ms > 25).length, intervals, compositor: samples })
    }
    element.addEventListener('pointerdown', start)
    window.addEventListener('pointerup', finish); window.addEventListener('pointercancel', finish)
    return () => {
      cancelAnimationFrame(raf); element.removeEventListener('pointerdown', start)
      window.removeEventListener('pointerup', finish); window.removeEventListener('pointercancel', finish)
    }
  }, [])
  const colorPick=useCanvasColorPicker(editor,host)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  // A saved preview may cover the untouched bootstrap document before restore,
  // but an edit, navigation or replacement immediately ends that exception.
  const startupOwner = useRef({ document: state.doc, pageId: state.page, session: editor.sessionGeneration })
  const startupDocument = useRef<{ document: import('./model').DesignDocument; session: number; preview: StartupPixels } | undefined>(undefined)
  const [startupConsumed, setStartupConsumed] = useState<StartupPixels>()
  const sameStartup = startupPreview?.documentId === state.doc.id && startupPreview.pageId === state.page
  if (!sameStartup) startupDocument.current = undefined
  if (sameStartup && startupDocument.current?.preview !== startupPreview) startupDocument.current = {
    document: state.doc, session: editor.sessionGeneration, preview: startupPreview!,
  }
  const exactCurrent = presentationScopeMatches && presented.document === state.doc && !presented.preview && !editPreviewVisible
  const openingFrame = onOpeningStatus && !loading && !nativeSource && !openingSource &&
    exactCurrent && !presented.interactionDocument ? presented : null
  useEffect(() => {
    if (!onOpeningStatus || !openingFrame) return
    const view = editor.effectiveView()
    if (openingFrame.view.x === view.x && openingFrame.view.y === view.y && openingFrame.view.zoom === view.zoom)
      onOpeningStatus('ready')
  }, [editor, onOpeningStatus, openingFrame])
  const openingThumbnailReady = useCallback(() => {
    if (onOpeningStatus && thumbnailCoverage.current?.(editor.effectiveView(), sizeRef.current.width, sizeRef.current.height, 'any'))
      onOpeningStatus('ready')
  }, [editor, onOpeningStatus])
  const openingPreviewView = openingSource && onOpeningStatus ? view : undefined
  useEffect(() => {
    if (openingPreviewView) openingThumbnailReady()
  }, [openingPreviewView, openingThumbnailReady])
  const openingRenderFailed = useCallback(() => onOpeningStatus?.('failed'), [onOpeningStatus])
  useEffect(() => {
    if (loading || editor.historyBackend !== 'uninitialized') return
    const document = state.doc, session = editor.sessionGeneration
    // A freshly adopted import already owns its serialized document. Open
    // history while the worker renders the first viewport, before a gesture
    // can retire those bytes and serialize the whole graph on pointer release.
    const preparedImport=renderExecutionPolicy.desktopDisplay&&!nativeSource&&!openingSource&&
      currentPreparedDocumentJson(document)!==undefined
    if (!exactCurrent && !preparedImport) return
    let cancelled = false
    let settled = editor.effectiveView()
    let timer: ReturnType<typeof setTimeout> | undefined
    // Viewport motion only changes the camera. Opening the editing graph
    // stringifies the document, so wait until one view stays current.
    const warm = () => {
      if (cancelled || editor.historyBackend !== 'uninitialized') return
      const live = editor.effectiveView()
      if (editor.cameraCommitPending() || live.x !== settled.x || live.y !== settled.y || live.zoom !== settled.zoom) {
        settled = live
        timer = setTimeout(warm, 200)
        return
      }
      try { editor.warmEditingHistory(document, session) }
      catch (error) { console.warn('[editing-history] 预热未完成', error) }
    }
    timer = setTimeout(warm, 200)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [exactCurrent, loading, !!nativeSource, !!openingSource, state.doc, editor, editor.sessionGeneration])
  useEffect(() => { if (sameStartup && exactCurrent) setStartupConsumed(startupPreview) }, [sameStartup, exactCurrent, startupPreview])
  const untouchedStartup = state.doc === startupOwner.current.document && state.page === startupOwner.current.pageId &&
    editor.sessionGeneration === startupOwner.current.session
  const showStartup = !screenPaper && !!startupPreview && startupConsumed !== startupPreview &&
    (loading && untouchedStartup || sameStartup && startupDocument.current?.document === state.doc &&
      startupDocument.current.session === editor.sessionGeneration && startupDocument.current.preview === startupPreview)
  const lastCapturedPreviewRef = useRef<{ docId: string; version: number; pageId: string } | null>(null)
  useEffect(() => {
    if (screenPaper || loading || !onCapturePreview || !exactCurrent || state.grid || state.checkerboard || state.pixelPreview || editor.interactionActive) return
    if (lastCapturedPreviewRef.current &&
        lastCapturedPreviewRef.current.docId === state.doc.id &&
        lastCapturedPreviewRef.current.version === state.version &&
        lastCapturedPreviewRef.current.pageId === state.page) return
    let cancelled = false
    const snapshot = state.doc, version = state.version, pageId = state.page
    const timer = setTimeout(async () => {
      const canvas = host.current?.querySelector<HTMLCanvasElement>('.kernel-compositor')
      if (!canvas || !canvas.width || !canvas.height || editor.state.doc !== snapshot || editor.interactionActive) return
      let captured:Awaited<ReturnType<typeof captureContentPlane>>
      try{captured=await captureContentPlane(canvas)}catch(error){console.debug('[startup-preview] content capture unavailable',error);return}
      if(cancelled||editor.state.doc!==snapshot||captured.frame&&(captured.frame.document!==snapshot||captured.frame.view.x!==view.x||captured.frame.view.y!==view.y||captured.frame.view.zoom!==view.zoom)){captured.bitmap.close();return}
      // Idle complete frames only: camera motion never performs a readback.
      const scratch = window.document.createElement('canvas')
      const scale = Math.min(1, 1024 / Math.max(canvas.width, canvas.height))
      scratch.width = Math.max(1, Math.round(canvas.width * scale)); scratch.height = Math.max(1, Math.round(canvas.height * scale))
      const context = scratch.getContext('2d')
      if (!context) {captured.bitmap.close();return}
      const background = snapshot.pages.find(p => p.id === pageId)?.background || '#eeeff3'
      context.fillStyle = background; context.fillRect(0, 0, scratch.width, scratch.height)
      context.drawImage(captured.bitmap, 0, 0, scratch.width, scratch.height);captured.bitmap.close()
      scratch.toBlob(image => {
        if (cancelled || !image || image.size > 1_048_576 || editor.state.doc !== snapshot) return
        lastCapturedPreviewRef.current = { docId: snapshot.id, version, pageId }
        void onCapturePreview(snapshot, version, { image, pageId, view: { ...view },
          width: size.width, height: size.height, background }).catch(error => console.warn('[startup-preview] 保存预览失败', error))
      }, 'image/webp', .85)
    }, 600)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [screenPaper, loading, onCapturePreview, exactCurrent, state.doc, state.version, state.page, view, state.grid, state.checkerboard, state.pixelPreview, size.width, size.height, editor])
  const [textEntry, setTextEntry] = useState<TextEditEntry | null>(null)
  const textEntryOwner = useRef<TextEditEntry | null>(null), textEntrySequence = useRef(0)
  const editSpecification = useRef(onEditSpecification)
  editSpecification.current = onEditSpecification
  const ownsTextEntry = useCallback((entry: TextEditEntry | null) => {
    return !!entry && textEntryOwner.current === entry &&
      entry.session === editor.sessionGeneration && entry.page === editor.state.page
  }, [editor])
  const setTextEdit = useCallback((id: string | null) => {
    if (id && isSpecification(editor.state.doc.nodes[id])) {
      editSpecification.current?.(id)
      return
    }
    // A bubbled double-click on the active rich-text surface re-enters the same
    // node. Keep its draft/DOM; a closed or different entry still gets a token.
    if (id && textEntryOwner.current?.id === id && ownsTextEntry(textEntryOwner.current)) return
    const entry = id ? { id, session: editor.sessionGeneration, page: editor.state.page, token: ++textEntrySequence.current } : null
    textEntryOwner.current = entry
    setTextEntry(entry)
  }, [editor, ownsTextEntry])
  const editSelectedText = useCallback((id: string) => {
    if (!commitPendingEdits(editor) || editor.interactionActive || editor.state.busy) return
    const { doc, page, selection } = editor.state
    if (selection.length !== 1 || selection[0] !== id || doc.nodes[id]?.kind !== 'text' ||
        !interactivePath(doc, page, id, false, editor.parentMap()).length) return
    setTextEdit(id)
  }, [editor, setTextEdit])
  useImperativeHandle(editTextRef, () => editSelectedText, [editSelectedText])
  // Reject a stale entry during render, before its textarea can mount/autofocus
  // in a replacement document. Passive cleanup alone is too late.
  const textEdit = ownsTextEntry(textEntry) ? textEntry!.id : null
  const [textPreview, setTextPreview] = useState<{ node: DesignNode; fonts?: DesignDocument['fonts'] } | null>(null)
  const previewText = useCallback((node: DesignNode | null, fonts?: DesignDocument['fonts']) =>
    setTextPreview(node ? { node, fonts } : null), [])
  const textAction = useRef<{ token: number; revision: number } | null>(null)
  useEffect(() => {
    const entry = textEntryOwner.current
    if (entry && !ownsTextEntry(entry)) setTextEdit(null)
  }, [editor.sessionGeneration, state.page])
  const [geometryReady, setGeometryReady] = useState(false)
  const geometryReadyRef = useRef(false)
  geometryReadyRef.current = geometryReady
  useEffect(() => {
    let alive = true
    initializePicking()
      .then(() => {
        if (alive) setGeometryReady(true)
      })
      .catch((error) => editor.notify(String(error)))
    return () => {
      alive = false
    }
  }, [editor])
  const [gradientKeyboardTarget, setGradientKeyboardTarget] = useState<GradientStopKeyboardTarget | null>(null)
  const gradientEdit = useSyncExternalStore(subscribeGradientCanvasEdit, gradientCanvasEdit, gradientCanvasEdit)
  useEffect(() => {
    const edit = gradientCanvasEdit()
    if (!edit) return
    const { selection, page } = editor.state
    if (edit.session !== editor.sessionGeneration || edit.page !== page || selection.length !== 1 || selection[0] !== edit.nodeId)
      endGradientCanvasEdit()
  }, [editor, editor.sessionGeneration, state.page, state.selection, gradientEdit])
  const handleTap = useRef<CanvasHandleTap | null>(null)
  const titleTap = useRef<CanvasTitleTap | null>(null)
  const [frameTitleEdit, setFrameTitleEdit] = useState<FrameTitleEditState | null>(null)
  const frameTitleEditRef = useRef<FrameTitleEditState | null>(null)
  frameTitleEditRef.current = frameTitleEdit
  const frameTitleInputRef = useRef<HTMLInputElement | null>(null)
  const ownsFrameTitleEdit = (edit: FrameTitleEditState | null): edit is FrameTitleEditState =>
    !!edit && edit.session === editor.sessionGeneration && edit.page === state.page &&
    !!state.doc.nodes[edit.id] && !state.doc.nodes[edit.id].locked
  const commitFrameTitleEdit = useCallback((restoreFocus = false) => {
    const current = frameTitleEditRef.current
    if (!current) return true
    frameTitleEditRef.current = null
    setFrameTitleEdit(null)
    if (current.session === editor.sessionGeneration && current.page === editor.state.page) {
      const live = editor.state.doc.nodes[current.id]
      const next = current.draft.trim()
      if (live && !live.locked && next && next !== live.name) {
        editor.update([current.id], { name: next }, '重命名图层')
      }
    }
    if (restoreFocus) host.current?.focus({ preventScroll: true })
    return true
  }, [editor])
  const cancelFrameTitleEdit = useCallback((restoreFocus = true) => {
    if (!frameTitleEditRef.current) return
    frameTitleEditRef.current = null
    setFrameTitleEdit(null)
    if (restoreFocus) host.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    const current = frameTitleEditRef.current
    if (current && (current.session !== editor.sessionGeneration || current.page !== state.page || !state.doc.nodes[current.id])) {
      frameTitleEditRef.current = null
      setFrameTitleEdit(null)
    }
  }, [editor.sessionGeneration, state.page, state.doc])
  useEffect(() => {
    if (!frameTitleEdit) return
    return registerPendingEdit(editor, {
      dirty: () => {
        const current = frameTitleEditRef.current
        return !!current && current.draft.trim() !== current.initial && current.draft.trim().length > 0
      },
      commit: () => commitFrameTitleEdit(false),
    })
  }, [editor, !!frameTitleEdit, commitFrameTitleEdit])
  useLayoutEffect(() => {
    if (!frameTitleEdit) return
    const input = frameTitleInputRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    input.select()
  }, [frameTitleEdit?.id, frameTitleEdit?.session])
  const guideIndex = useRef<{ drag: Drag; rulers: boolean | undefined; ids: readonly string[]; spacing: boolean; peerOnly: boolean;
    dimensionTargets?: readonly Bounds[];
    index: ReturnType<typeof createSmartGuidesIndex> } | null>(null)
  const releaseGuideIndex = () => { guideIndex.current?.index?.free(); guideIndex.current = null }
  useEffect(() => releaseGuideIndex, [])
  useEffect(() => { if (!editor.interactionActive) releaseGuideIndex() }, [editor.interactionActive, editor.sessionGeneration, state.page])
  const actionTrace = useMemo(() => canvasActions(editor), [editor])
  useEffect(() => {
    if (!textEdit || !actionTrace.enabled) return
    const record = { token: actionTrace.begin(CanvasAction.text, ActionSource.unknown, {targetCount: 1, routeSupported: true}), revision: editor.state.version }
    textAction.current = record
    return () => {
      actionTrace.finish(record.token, ActionOutcome.observed, ActionReason.unobserved, {routeSupported: true})
      if (textAction.current === record) textAction.current = null
    }
  }, [textEdit, actionTrace, editor])
  const beginDragTrace = (d: Drag, event: React.PointerEvent) => {
    if (!actionTrace.enabled) return
    const supported = ['move', 'resize', 'scale', 'rotate'].includes(d.kind)
    d.actionRevision = editor.state.version; d.actionSelection = editor.state.selection.length
    d.actionBefore = supported ? actionGeometry(editor.state.doc, d.ids) : undefined
    d.actionToken = actionTrace.begin(CanvasAction[d.kind], ActionSource.pointer, {
      modifiers: modifierBits(event), targetCount: d.ids.length, selectionBefore: editor.state.selection.length,
      lockedCount: d.ids.filter(id => editor.state.doc.nodes[id]?.locked).length,
      geometrySupported: !!d.actionBefore, snapEnabled: editor.state.snapPixels || editor.state.snap,
    })
  }
  const resizeWithTrace = (d: Drag, ...args: Parameters<typeof resizeInBasis>) => {
    const result = measureCpuStage(CpuStage.proposal, () => resizeInBasis(...args))
    if (d.actionToken) {
      const unsnapped = args[7] ? resizeInBasis(args[0], args[1], args[2], args[3], args[4], args[5], args[6], false) : result
      const unconstrained = args[5] || args[6] ? resizeInBasis(args[0], args[1], args[2], args[3], args[4], false, false, false) : unsnapped
      actionTrace.sample(d.actionToken, { snapChanged: compareActionGeometry(unsnapped, result) === 2, constraintEnabled: args[5] || args[6], constraintChanged: compareActionGeometry(unconstrained, unsnapped) === 2, intentResolvedComparison: compareActionGeometry(unsnapped, result) })
    }
    return result
  }
  const finishDragTrace = (d: Drag | null, outcome?: ActionOutcomeCode, reason: ActionReasonCode = ActionReason.none) => {
    if (!d?.actionToken) return
    const committed = editor.state.version !== d.actionRevision
    const geometry = d.actionBefore ? actionGeometry(editor.state.doc, d.ids) : undefined
    actionTrace.finish(d.actionToken, outcome ?? (committed ? ActionOutcome.committed : ActionOutcome.unchanged), reason, {
      committedChanged: committed, selectionAfter: editor.state.selection.length,
      selectionChanged: editor.state.selection.length !== d.actionSelection,
      proposalResolvedComparison: compareActionGeometry(d.actionProposal, d.actionResolved),
      resolvedCommittedComparison: compareActionGeometry(d.actionResolved, geometry),
      geometrySupported: !!geometry, thresholdPassed: !!d.moved,
    })
    d.actionToken = undefined
  }
  const queuedMove = useRef<{ event: React.PointerEvent; at: number } | null>(null)
  const moveFrame = useRef<number | null>(null)
  const moveCallback = useRef<(event: CanvasPointerInput) => void>(() => {})
  const endCallback = useRef<(event: CanvasPointerInput) => void>(() => {})
  const queuedInputAt = useRef(0)
  const recoveringMouseCapture = useRef<AbortController | undefined>(undefined)
  const clearMouseCaptureRecovery = () => {
    recoveringMouseCapture.current?.abort()
    recoveringMouseCapture.current = undefined
  }
  const cancelQueuedMove = () => {
    if (moveFrame.current !== null) cancelAnimationFrame(moveFrame.current)
    moveFrame.current = null; queuedMove.current = null; queuedInputAt.current = 0
  }
  useEffect(() => editor.subscribe(() => {
    if (!editor.interactionActive) {
      editor.setLiveRotation(null)
      editor.setLiveBlur(null)
      editor.setLiveGeometry(null)
      setActiveTransformKind(null)
    }
  }), [editor])
  useEffect(() => editor.subscribeEdits(event => {
    if ((event.kind === 'undo' || event.kind === 'redo') && gestureFollow.current && isGroupDragLayer(gestureFollow.current))
      dropGestureFollow()
  }), [editor])
  useLayoutEffect(() => {
    const previous = drag.current
    if (previous && (previous.session !== editor.sessionGeneration || previous.page !== state.page)) {
      // The replacement document owns its own transaction. Retire only the
      // obsolete pointer/preview owner, never cancel the new editor state.
      cancelQueuedMove(); if (previous.gestureCursor && host.current) host.current.style.cursor = ''; drag.current = null; pendingBoardMove.current = null
      dropGestureFollow(); restoreGpuOverlays(); retainedMove.current?.restore(); setPanning(false); setRubber(null); clearMoveGuides()
      if (host.current?.hasPointerCapture(previous.pointerId)) host.current.releasePointerCapture(previous.pointerId)
    }
    return () => { cancelQueuedMove(); clearMouseCaptureRecovery() }
  }, [editor, editor.sessionGeneration, state.page])
  const queuePointerMove = (event: React.PointerEvent) => actionTrace.cpu.run(CpuStage.pointerQueue, () => queuePointerMoveImpl(event), drag.current?.actionToken)
  const queuePointerMoveImpl = (event: React.PointerEvent) => {
    // The two finger camera is frame-exact: it must not be deferred behind
    // gesture frame batching.
    if (event.pointerType === 'touch' && gesturePointerMove(event)) return
    const active = drag.current
    const hover = !active && !pencil.current && !utility.active()
    // These previews are functions of the captured gesture baseline and latest
    // pointer. Pen construction (vertex without a node), freehand and utility
    // tools accumulate samples and must continue receiving every input event.
    // Rotate is applied in this event. A frame queue left the right-hand angle
    // on an older sample, then pointer-up snapped it to the pointer.
    const latestOnly = active && (['move','pan','resize','scale','parameter','handle','width','crop','marquee','zoom'].includes(active.kind) ||
      active.kind === 'vertex' && !!active.node)
    if (!hover && !latestOnly) { moveCallback.current(event); return }
    if (active && event.pointerId !== active.pointerId) return
    if (progressiveBlurCanvas && !active?.sampledMovement &&
        (active?.parameter === 'blurEndpoint' || active?.parameter === 'blurStop')) {
      cancelQueuedMove()
      moveCallback.current(event)
      return
    }
    // Show the latest pointer on the pixels already on screen before the
    // frame callback does snapping, guides and the exact renderer. That work
    // can miss the paint; the snapshot has to move in this event.
    const pageRootFollow = !!active && active.followPlan !== null && active.ids.length === 1 &&
      editor.parentMap().get(active.ids[0]) === editor.state.page &&
      ['move', 'rotate', 'scale', 'resize'].includes(active.kind)
    const leafPixels = !!active && active.kind === 'move' && active.ids.length === 1 && !!active.leafFollow
    if (active && !active.duplicating && (pageRootFollow || leafPixels)) {
      try {
        const screen = screenPoint(event)
        const at = screenToWorld(active.view, screen)
        const visual = gestureVisualMatrix(active, event, at, screen)
        if (visual) placeGestureFollow(active, visual.matrix, screen, visual.degrees)
      } catch { /* Follow is a preview. The gesture itself still runs below. */ }
    }
    if (active && !event.altKey && !active.duplicating && active.kind === 'move' && active.groupFollow) {
      try {
        const screen = screenPoint(event)
        const at = screenToWorld(active.view, screen)
        const visual = gestureVisualMatrix(active, event, at, screen)
        if (visual) placeGroupDrag(active, visual.matrix, screen)
      } catch { /* Follow is a preview. The gesture itself still runs below. */ }
    }
    // Start the first native capture as soon as this move passes the drag
    // threshold. It can run while the browser waits to paint the next frame.
    // Later inputs still share the bounded frame queue.
    if (active?.kind === 'move' && !active.moved && !event.altKey && active.ids.length === 1 &&
        residentWebgpuEditSync && !presented.preview && state.doc.rasterProfile === 'analytic') {
      const selected = editor.state.doc.nodes[active.ids[0]]
      const overviewVector = active.view.zoom < 1 && selected?.kind === 'vector' &&
        !selected.mask && !selected.children.length && !selected.effects.some(effect => effect.visible)
      if ((overviewVector || active.view.zoom >= 2 && isInnerShadowFill(selected)) &&
          dragThresholdPassed(active.screen, screenPoint(event), false)) {
        cancelQueuedMove()
        moveCallback.current(event)
        return
      }
    }
    const session = editor.sessionGeneration, page = editor.state.page
    queuedMove.current = { event, at: performance.now() }
    if (moveFrame.current === null) moveFrame.current = requestAnimationFrame(() => {
      moveFrame.current = null
      const next = queuedMove.current; queuedMove.current = null
      const valid = active ? drag.current === active && active.pointerId === next?.event.pointerId
        : !drag.current && !pencil.current && !utility.active()
      if (next && valid && session === editor.sessionGeneration && page === editor.state.page) {
        queuedInputAt.current = next.at; moveCallback.current(next.event); queuedInputAt.current = 0
      }
    })
  }
  /** The rotation origin is selection session state shared with the panels and
   * the 90° commands. The canvas edits it; a selection change resets it. */
  const storedPivot = useSyncExternalStore(editor.subscribeSelectionPivot, () => editor.selectionPivot)
  const origin = storedPivot ?? DEFAULT_SELECTION_PIVOT
  const setOrigin = (point: Point, visible = origin.visible) => {
    editor.setSelectionPivot({ point: { x: point.x, y: point.y }, visible })
  }
  useLayoutEffect(() => { editor.setSelectionPivot(null) }, [editor.sessionGeneration, state.page, state.selection.join(',')])
  const pencil = useRef<{
    actionToken?: number
    actionRevision?: number
    input: PencilInput
    id: string
    settings: PencilSettings
    tool: FreehandTool
    uiMode: 'figma' | 'sketch'
    session: number
    page: string
    zoom: number
    /** Pointer family that started the stroke. A pen retires a palm stroke. */
    pointerType: string
    map: (p: { clientX: number; clientY: number }) => Point
    /** Samples the current preview node was fitted from. */
    fitted?: { array: PencilInput['samples']; count: number; last?: PencilInput['samples'][number]; pressure?: number }
  } | null>(null)
  /** Recent stylus activity: finger contacts inside the window are palms. */
  const penPriority = useRef<PenPriority | null>(null)
  const penContact = useRef<number | null>(null)
  const touchContacts = useRef<TouchContacts | null>(null)
  const pinch = useRef<{
    ids: readonly [number, number]
    from: readonly [Point, Point]
    base: CanvasCamera
  } | null>(null)
  const pencilFrame = useRef<number | null>(null)
  const pencilFitTick = useRef(0)
  const [pencilPreview, setPencilPreview] = useState<DesignNode | null>(null)
  const [shapePreview, setShapePreview] = useState<DesignNode | null>(null)
  const [heldCreation, setHeldCreation] = useState<{ node: DesignNode; document: DesignDocument; session: number; page: string } | null>(null)
  const sketchSizes = useRef<Partial<Record<'frame' | 'graphic' | 'section', { width: number; height: number }>>>({})
  useLayoutEffect(() => { sketchSizes.current = {} }, [editor, editor.sessionGeneration])
  useLayoutEffect(() => {
    if (uiMode !== 'sketch' || state.selection.length !== 1) return
    const frame = state.doc.nodes[state.selection[0]]
    if (frame?.kind !== 'frame' || frame.component || frame.instance || frame.instanceOrigin) return
    const parent = state.doc.nodes[editor.parentMap(state.doc).get(frame.id)!]
    if (!parent || parent.kind === 'section')
      sketchSizes.current[frame.graphic ? 'graphic' : 'frame'] = { width: frame.width, height: frame.height }
  }, [editor, editor.sessionGeneration, uiMode, state.doc, state.selection])
  const lastPrimitive = useRef<{ session: number; polygon?: Pick<DesignNode, 'id' | 'points' | 'innerRadius'>;
    star?: Pick<DesignNode, 'id' | 'points' | 'innerRadius'> } | null>(null)
  const rememberCreatedPrimitive = (created: DesignNode) => {
    if (interfacePreference.getSnapshot().uiMode !== 'figma' || (created.kind !== 'polygon' && created.kind !== 'star')) return
    const session = editor.sessionGeneration
    if (lastPrimitive.current?.session !== session) lastPrimitive.current = { session }
    const { id, points, innerRadius } = created
    lastPrimitive.current[created.kind] = { id, points, innerRadius }
  }
  const seedForTool = (kind: ShapeCreationKind | 'graphic') => {
    const seed = createShapeSeed(kind)
    if (uiMode === 'figma' && (kind === 'frame' || kind === 'section')) seed.blend = 'pass-through'
    if (kind === 'section' && uiMode === 'sketch') {
      seed.fills = []
      seed.name = locale === 'en' ? 'Section' : '分区'
    }
    if (kind === 'rectangle' && interfacePreference.getSnapshot().uiMode === 'sketch' && isSketchRoundedRectangleMode(editor)) {
      seed.radii = [8, 8, 8, 8]
      seed.name = locale === 'en' ? 'Rounded Rectangle' : '圆角矩形'
    }
    if (kind === 'text' && interfacePreference.getSnapshot().uiMode === 'figma') {
      seed.fontSize = 12
      seed.fills[0].color = '#000000'
      seed.textStyle = { ...defaultTextStyle(), lineHeightAuto: true }
    }
    const remembered = lastPrimitive.current
    if (interfacePreference.getSnapshot().uiMode === 'figma' && remembered?.session === editor.sessionGeneration &&
        (kind === 'polygon' || kind === 'star')) {
      const previous = remembered[kind]
      if (previous) {
        const node = editor.state.doc.nodes[previous.id]
        const settings = node?.kind === kind ? node : previous
        seed.points = settings.points
        if (kind === 'star') seed.innerRadius = settings.innerRadius
      }
    }
    return seed
  }
  const drawingPreview = pencilPreview || shapePreview
  useLayoutEffect(() => {
    if (!heldCreation) return
    // Forget the ghost synchronously once its committed pixels are on screen
    // or the session/page changes. Keeping it across pre-presentation edits
    // to the same created node bridges the fill/style update until first paint.
    if (heldCreation.session !== editor.sessionGeneration ||
        heldCreation.page !== state.page ||
        !retainHeldCreation(!!state.doc.nodes[heldCreation.node.id], presentationScopeMatches && presented?.document === state.doc)) {
      setHeldCreation(null)
    }
  }, [heldCreation, editor.sessionGeneration, state.page, state.doc, presentationScopeMatches, presented?.document])
  function cancelPencil(recordCancellation = true, reason: ActionReasonCode = ActionReason.unobserved) {
    if (pencil.current?.actionToken && recordCancellation) actionTrace.finish(pencil.current.actionToken, ActionOutcome.cancelled, reason)
    if (pencil.current) editor.cancel()
    if (pencilFrame.current !== null) cancelAnimationFrame(pencilFrame.current)
    pencilFrame.current = null
    pencil.current = null
    setPencilPreview(null)
  }
  function pencilPreviewFrame() {
    pencilFrame.current = null
    const draft = pencil.current
    if (!draft) return
    const samples = draft.input.samples, last = samples.at(-1), fitted = draft.fitted
    // Coalesced moves can schedule a frame without appending a sample.
    if (fitted && fitted.array === samples && fitted.count === samples.length &&
        fitted.last === last && fitted.pressure === last?.pressure) return
    // Fitting a long stroke costs O(samples); refresh it on every other frame.
    // The released stroke is always fitted from the full samples, so the
    // committed geometry never depends on the throttled preview.
    if (samples.length > 1024 && pencilFitTick.current++ % 2 === 0) {
      pencilFrame.current = requestAnimationFrame(pencilPreviewFrame)
      return
    }
    try {
      const previewSettings = draft.tool === 'brush' ? brushPreviewSettings(draft.settings) : draft.settings
      draft.fitted = { array: samples, count: samples.length, last, pressure: last?.pressure }
      setPencilPreview(freehandNode(draft.id, samples, previewSettings, draft.zoom, draft.tool, draft.uiMode))
    } catch (error) {
      cancelPencil()
      editor.notify(String(error))
    }
  }
  useLayoutEffect(() => {
    const stroke=pencil.current
    if(!stroke || stroke.tool!==state.tool || stroke.session!==editor.sessionGeneration || stroke.page!==state.page)cancelPencil()
    const creation=drag.current
    if(!creation || creation.kind!=='create' || creation.creationTool!==state.tool || creation.session!==editor.sessionGeneration || creation.page!==state.page){
      setShapePreview(null)
      if(creation?.kind==='create'){editor.cancel();drag.current=null;setRubber(null)}
    }
  }, [state.page, state.doc.id, state.tool])
  useEffect(
    () => () => {
      if (pencilFrame.current !== null) cancelAnimationFrame(pencilFrame.current)
    },
    [],
  )
  const [cropRect, setCropRect] = useState<typeof emptyBox | null>(null)
  useEffect(() => setCropRect(null), [state.page, state.doc.id, state.tool])
  const cropTarget = useSyncExternalStore(subscribeImageCrop, imageCropSnapshot)
  const placeImageState = useSyncExternalStore(subscribePlaceImage, placeImageSnapshot)
  const activeCropNode = cropTarget && cropTarget.session === editor.sessionGeneration &&
    cropTarget.docId === state.doc.id && cropTarget.pageId === state.page &&
    state.selection.length === 1 && state.selection[0] === cropTarget.nodeId &&
    state.doc.nodes[cropTarget.nodeId]?.fills.some(f => f.id === cropTarget.paintId && f.kind === 'image' && f.visible && f.image)
    ? state.doc.nodes[cropTarget.nodeId] : undefined
  const cropSessionOpen = !!activeCropNode
  const cropFill = activeCropNode?.fills.find(fill => fill.id === cropTarget?.paintId && fill.kind === 'image' && fill.visible && !!fill.image)
  const [cropNatural, setCropNatural] = useState<{ width: number; height: number } | null>(null)
  const cropDragging = useRef(false)
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null)
  const [hoveredLinkId, setHoveredLinkId] = useState<string | null>(null)
  useEffect(() => {
    setSelectedLinkId(null)
    setHoveredLinkId(null)
  }, [editor.sessionGeneration, state.page, state.tool, uiMode])
  useEffect(() => {
    if (!selectedLinkId) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as Element | null)?.closest?.('input,select,textarea,[contenteditable="true"]')) return
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation()
        setSelectedLinkId(null)
        return
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        const parts = selectedLinkId.split(':')
        if (parts.length < 3) return
        const actionIdx = Number(parts.pop()), eventIdx = Number(parts.pop()), sourceId = parts.join(':')
        if (!Number.isInteger(eventIdx) || !Number.isInteger(actionIdx)) return
        event.preventDefault(); event.stopPropagation()
        editor.change('删除原型连线', draft => {
          const list = draft.prototype?.interactions[sourceId]
          const ev = list?.[eventIdx]
          if (!ev) return
          ev.actions.splice(actionIdx, 1)
          if (!ev.actions.length) list!.splice(eventIdx, 1)
          if (!list!.length) delete draft.prototype!.interactions[sourceId]
        })
        setSelectedLinkId(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [editor, selectedLinkId])
  useEffect(() => {
    if (cropSessionOpen) return
    cropDragging.current = false
    cancelImageCropEdit(editor)
  }, [cropSessionOpen, editor])
  useEffect(() => () => { cancelImageCropEdit(editor) }, [editor])
  useEffect(() => {
    if (!cropFill?.image || cropFill.transform || cropFill.fit === 'stretch') {
      setCropNatural(null)
      return
    }
    let cancelled = false
    const uri = cropFill.image
    setCropNatural(null)
    imageNaturalSize(uri).then(
      size => { if (!cancelled) setCropNatural(size) },
      error => { if (!cancelled) editor.notify(error instanceof Error ? error.message : String(error)) },
    )
    return () => { cancelled = true }
  }, [activeCropNode?.id, cropTarget?.paintId, cropFill?.image, cropFill?.fit, editor])
  const cropImageTransform = (() => {
    if (!activeCropNode || !cropFill || !(activeCropNode.width > 0) || !(activeCropNode.height > 0)) return null
    try {
      return materializedImageTransform(cropFill, activeCropNode.width, activeCropNode.height, cropNatural ?? undefined)
    } catch {
      return null
    }
  })()
  useEffect(() => {
    if (!activeCropNode) return
    const onKey = (event: KeyboardEvent) => {
      const field = (event.target as Element | null)?.closest?.('input,select,textarea')
      if (event.key === 'Escape') {
        if (field) return
        event.preventDefault()
        event.stopPropagation()
        cancelImageCropSession(editor)
        return
      }
      if (event.key === 'Enter' && !field && !(event.target as Element | null)?.closest?.('button')) {
        event.preventDefault()
        event.stopPropagation()
        finishImageCropEdit(editor)
        return
      }
      if (cropDragging.current && imageCropEditOwned() && !field) {
        if (event.code === 'Space' || event.key === ' ') return
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (!field && imageCropEditOwned() && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        event.stopPropagation()
        cancelImageCropEdit(editor)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [cropSessionOpen, editor])
  useEffect(() => {
    if (placeImageState.items.length && !isPlaceQueueCurrent(editor, placeImageState)) clearPlaceImageQueue()
  }, [editor, placeImageState, state.page, state.doc.id])
  const [rubber, setRubberBox] = useState<typeof emptyBox | null>(null)
  const [marqueePreview, setMarqueePreview] = useState<string[] | null>(null)
  const setRubber = (next: typeof emptyBox | null) => {
    setRubberBox(next)
    if (!next) setMarqueePreview(null)
  }
  const [activeTransformKind, setActiveTransformKind] = useState<'move' | 'rotate' | 'resize' | 'scale' | null>(null)
  type MoveGuides = {
    x?: SmartGuideSegment
    y?: SmartGuideSegment
    surface?: boolean
    gaps?: SmartSnapResult['gaps']
    distances?: readonly SnapDistanceLine[]
    dimensions?: readonly (ResizeDimensionMatch & { box: Bounds })[]
  }
  const [guides, setGuides] = useState<MoveGuides>({})
  const guidePoses = useRef(new Map<number, { drag: Drag; document: import('./model').DesignDocument; control:GpuMoveControl; guides: MoveGuides }>())
  const guideDocuments = useRef(new WeakMap<import('./model').DesignDocument, { drag: Drag; guides: MoveGuides }>())
  function showMoveGuides(next: MoveGuides) {
    const same = (a?: SmartGuideSegment, b?: SmartGuideSegment) => a === b || !!a && !!b &&
      a.axis === b.axis && a.position === b.position && a.start === b.start && a.end === b.end
    const sameGaps = (a: MoveGuides['gaps'], b: MoveGuides['gaps']) => a === b || !!a && !!b &&
      a.every((pair, axis) => {
        const other = b[axis]
        return pair === other || !!pair && !!other && pair.every((line, index) =>
          line.start === other[index].start && line.end === other[index].end && line.cross === other[index].cross)
      })
    const sameDistances = (a: MoveGuides['distances'], b: MoveGuides['distances']) => a === b || !!a && !!b &&
      a.length === b.length && a.every((line, index) => {
        const other = b[index]
        return line.axis === other.axis && line.start === other.start && line.end === other.end && line.cross === other.cross
      })
    const sameBox = (a: Bounds, b: Bounds) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
    const sameDimensions = (a: MoveGuides['dimensions'], b: MoveGuides['dimensions']) => a === b || !!a && !!b &&
      a.length === b.length && a.every((item, index) => {
        const other = b[index]
        return item.axis === other.axis && item.value === other.value && sameBox(item.box, other.box) && sameBox(item.target, other.target)
      })
    setGuides(old => old.surface === next.surface && same(old.x, next.x) && same(old.y, next.y) &&
      sameGaps(old.gaps, next.gaps) && sameDistances(old.distances, next.distances) &&
      sameDimensions(old.dimensions, next.dimensions) ? old : next)
  }
  function clearMoveGuides() {
    guidePoses.current.clear(); guideDocuments.current = new WeakMap(); showMoveGuides({})
  }
  useLayoutEffect(() => {
    const gesture = drag.current
    const guideGesture = gesture?.kind === 'move' || gesture?.kind === 'resize' || gesture?.kind === 'scale'
    if (!editor.interactionActive || !gesture || !guideGesture ||
        gesture.session !== editor.sessionGeneration || gesture.page !== state.page) clearMoveGuides()
  }, [editor, editor.interactionActive, editor.sessionGeneration, state.page, state.tool])
  useLayoutEffect(() => {
    if (!presented || pendingBoardMove.current) return
    const sample = guideDocuments.current.get(presented.document)
    if (sample && sample.drag === drag.current) showMoveGuides(sample.guides)
  }, [presented])
  function restoreCancelledMarqueeSelection(draft: Drag | null) {
    // Marquee has no document transaction: pointerdown may already have cleared
    // the selection, so Editor.cancel() alone cannot restore it. Never publish
    // the old selection into a replacement session or a different page.
    if (draft?.kind !== 'marquee' || draft.session !== editor.sessionGeneration ||
        draft.page !== editor.state.page) return
    const doc = editor.state.doc, parents = editor.parentMap(doc)
    editor.select(draft.originSelection.filter(id => {
      if (!doc.nodes[id]) return false
      let parent = parents.get(id)
      while (parent && doc.nodes[parent]) parent = parents.get(parent)
      return parent === draft.page
    }))
  }
  useLayoutEffect(() => {
    const previous = drag.current
    if (!previous || (previous.session === editor.sessionGeneration && previous.page === state.page)) return
    // Loading another document resets the engine transaction. Never restore the
    // old snapshot over that new document. A same-session page switch cancels it.
    if (previous.session === editor.sessionGeneration) editor.cancel()
    finishDragTrace(drag.current, ActionOutcome.cancelled, ActionReason.staleSession)
    if (previous.gestureCursor && host.current) host.current.style.cursor = ''
    drag.current = null
    setActiveTransformKind(null)
    dropGestureFollow()
    if (host.current?.hasPointerCapture(previous.pointerId)) host.current.releasePointerCapture(previous.pointerId)
    setRubber(null)
    clearMoveGuides()
    setShapePreview(null)
    setHeldCreation(null)
  }, [editor, editor.sessionGeneration, state.page])
  // Client coordinates survive sidebar resizing; convert against the current
  // canvas rectangle when a new presented snapshot becomes pickable.
  const hoverPoint = useRef<Point | null>(null)
  const navigationUntil = useRef(0)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshHover = useRef<() => void>(() => {})
  const suspendNavigationHover = () => {
    desktopPet.navigate()
    navigationUntil.current = performance.now() + 150
    editor.hoverLayer(null, 'canvas')
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null
      navigationUntil.current = 0
      // Another owner may have published a newer hit during the settle delay.
      if (editor.state.hover === null) refreshHover.current()
    }, 150)
  }
  useEffect(() => () => { if (hoverTimer.current !== null) clearTimeout(hoverTimer.current) }, [])
  const [contextMenu, setContextMenu] = useState<Pick<CanvasContextMenuProps, 'x' | 'y' | 'worldPoint' | 'origin' | 'candidates' | 'layerPickerOnly'> | null>(null)
  const [cursorChat, setCursorChat] = useState<Point | null>(null)
  const [layerMenuPreview, setLayerMenuPreview] = useState<string | null>(null)
  const hover = uiMode === 'sketch' && !sketchHighlights ? null : contextMenu && uiMode === 'sketch' ? layerMenuPreview : state.hover
  useEffect(() => setContextMenu(null), [state.page, editor.sessionGeneration])
  useEffect(() => setCursorChat(null), [uiMode, state.page, state.tool, editor.sessionGeneration, postCursorChat])
  const [pen, setPen] = useState<Pen | null>(null)
  const [penShift, setPenShift] = useState(false)
  const prototypeTab = usePrototypeTab()
  const figmaPrototype = uiMode === 'figma' && prototypeTab === 'prototype'
  const sketchInteraction = uiMode === 'sketch' && (sketchPrototype || state.sketchWire || state.tool === 'hotspot' ||
    state.selection.length === 1 && isSketchHotspot(state.doc, state.doc.nodes[state.selection[0]]))
  const penRef = useRef(pen)
  penRef.current = pen
  const finishPenRef = useRef<(mode?: 'select' | 'deselect') => void>(() => {})
  const penUiMode = useRef(uiMode)
  const [penKeys, setPenKeys] = useState({ shift: false, alt: false })
  const rememberPenKeys = (shift: boolean, alt: boolean) => {
    setPenKeys(previous => previous.shift === shift && previous.alt === alt ? previous : { shift, alt })
  }
  useEffect(() => registerPendingEdit(editor, {
    dirty: () => !!penRef.current?.network.vertices.length,
    commit: () => {
      if (drag.current || pencil.current || utility.active()) return false
      finishPen()
      return !penRef.current
    },
  }), [editor])
  useEffect(() => {
    const draft = penRef.current
    if (draft && (draft.session !== editor.sessionGeneration || draft.page !== state.page)) {
      penRef.current = null; setPen(null); drag.current = null; pendingEditsChanged(editor)
    }
  }, [editor, editor.sessionGeneration, state.page])
  useEffect(() => {
    if (penUiMode.current === uiMode) return
    penUiMode.current = uiMode
    // A layout switch must not keep a pen draft, the pen tool, or its hint.
    if (penRef.current) finishPenRef.current()
    if (editor.state.tool === 'pen') editor.set({ tool: 'select', editingVertex: null, editingVertices: [] })
  }, [uiMode, editor])
  const [cursor, setCursor] = useState<Point | null>(null)
  const cursorPoint = useRef<Point | null>(null)
  const [measureKeys,setMeasureKeys]=useState({alt:false,deep:false,text:false})
  const [guideChrome,setGuideChrome]=useState<GuideMeasureState>({selected:null,hover:null})
  const [vectorAnchorHover,setVectorAnchorHover]=useState<string|null>(null)
  const [measureAnnounce,setMeasureAnnounce]=useState('')
  const [announceNonce,setAnnounceNonce]=useState(0)
  const measureReadoutRef=useRef<{lines:Measurement[];pills:SpacingPill[];zoom:number}>({lines:[],pills:[],zoom:1})
  const altTargetRef=useRef<string|null>(null)
  const onGuideMeasure=useCallback((next:GuideMeasureState)=>{
    setGuideChrome(prev=>{
      const same=(a:GuideMeasureState['hover'],b:GuideMeasureState['hover'])=>a?.owner===b?.owner&&a?.id===b?.id&&a?.axis===b?.axis&&a?.position===b?.position&&a?.label===b?.label&&a?.at.x===b?.at.x&&a?.at.y===b?.at.y&&a?.from.x===b?.from.x&&a?.from.y===b?.from.y&&a?.to.x===b?.to.x&&a?.to.y===b?.to.y
      return same(prev.selected,next.selected)&&same(prev.hover,next.hover)?prev:next
    })
  },[])
  const [wheelModifiers] = useState(() => new WheelModifierHistory())
  const space = useRef(false)
  type KeyboardBox = { page: string; session: number; original: string[]; point: Point; anchor?: Point; parent?: string; mode: 'box' | 'pick'; pick?: string }
  const keyboardBox = useRef<KeyboardBox | null>(null)
  const [keyboardMark, setKeyboardMark] = useState<{ point: Point; area?: Bounds; pick?: string } | null>(null)
  const handleKeyboardBox = useRef<(event: KeyboardEvent) => boolean>(() => false)
  const closeKeyboardBox = () => {
    const open = keyboardBox.current
    if (!open) return
    keyboardBox.current = null
    setKeyboardMark(null)
    if (editor.sessionGeneration === open.session && editor.state.page === open.page) editor.select([...open.original])
  }
  const [spaceHeld, setSpaceHeld] = useState(false)
  const marqueeHeld = useRef(false)
  const marqueeTapCommand = useRef<'set-tool-marquee' | 'swap-fills-and-strokes' | null>(null)
  const [marqueeKeyHeld, setMarqueeKeyHeld] = useState(false)
  useLayoutEffect(() => {
    marqueeHeld.current = false; setMarqueeKeyHeld(false)
  }, [editor, editor.sessionGeneration, state.page])
  const [panning, setPanning] = useState(false)
  useEffect(() => { if (panning) desktopPet.navigate(true); return () => { if (panning) desktopPet.releaseNavigation() } }, [panning])
  useEffect(() => () => desktopPet.stopNavigation(), [])
  const sceneSnapshots = useRef<CanvasSceneSnapshots | null>(null)
  sceneSnapshots.current ??= new CanvasSceneSnapshots()
  const snapshots = sceneSnapshots.current
  snapshots.begin(editor, editor.sessionGeneration, state.page, geometryReady)
  const shownPixelDocument = presentationScopeMatches ? (presented.interactionDocument ?? presented.document) : null
  const currentScene = snapshots.currentScene(state.doc, state.page, shownPixelDocument)
  const entries = currentScene.entries
  const hotspots = useMemo(() => sketchInteraction
    ? entries.filter(entry => isSketchHotspot(state.doc, state.doc.nodes[entry.id])) : [],
  [sketchInteraction, entries, state.doc])
  const links = useMemo(() => {
    if (!figmaPrototype && !sketchInteraction) return []
    return prototypeLinks(state.doc, state.page, entries)
  }, [figmaPrototype, sketchInteraction, state.doc, state.page, entries, uiMode, sketchFrameOrder])
  const gridFrameId = state.selection.length === 1 && state.doc.nodes[state.selection[0]]?.kind === 'frame' &&
    state.doc.nodes[state.selection[0]].layout?.mode === 'grid' ? state.selection[0] : undefined
  const solvedGrid = useMemo(() => gridFrameId ? gridOverlayPlan(state.doc, gridFrameId) : undefined,
    [state.doc, gridFrameId])
  const solvedGridRectangles = useMemo(() => {
    const { x, y, zoom } = displayView
    // Cells outside the viewport are clipped, so the margin that keeps them
    // covering it between two camera-free renders is invisible.
    const margin = cameraFreeFlag ? PAN_RERENDER_MARGIN_PX : 0
    return gridOverlayCells(solvedGrid, { x: (-x - 1 - margin) / zoom, y: (-y - 1 - margin) / zoom,
      width: (size.width + 2 + margin * 2) / zoom, height: (size.height + 2 + margin * 2) / zoom })
  }, [solvedGrid, displayView.x, displayView.y, displayView.zoom, size.width, size.height])
  const interactionScene = useMemo(() => snapshots.borrowCurrentScene(state.doc, state.page, editor.sessionGeneration),
    [snapshots, currentScene, state.doc, state.page, editor, editor.sessionGeneration, geometryReady])
  useLayoutEffect(() => editor.bindPublishedScene(interactionScene), [editor, interactionScene])
  // The paper projection changes only the displayed page color. The render
  // lane uses that same snapshot while history retains the authored document.
  const gpuInteraction = useMemo<InteractionProps>(() => ({ document: interactionDocument, selection: state.selection,
    figmaBoardPreview: uiMode === 'figma',
    readinessRevision:gpuReadyRevision,
    active: editor.interactionActive && !outlines, gestureKind: drag.current?.kind, epoch: editor.sessionGeneration, control: gpuMove, onReady: interactionReady,
    onPreviewFailed: failure => {
      recoverInteractionPreview({ ...failure, document: authoredPageDocument(failure.document) }, { editor, pending: () => pendingBoardMove.current,
        gesture: () => drag.current as { kind: string; ids: string[]; duplicating?: boolean } | null,
        sequence: () => gpuMove.current?.inputSequence?.() || 0,
        clearPending: () => { pendingBoardMove.current = null },
        restoreRetained: () => retainedMove.current?.restore(), end: endGpuMove,
        restoreOverlays: restoreGpuOverlays })
    },
    onPosePresented: pose => {
      const gesture = drag.current
      if (!pendingBoardMove.current || !gesture || !['move', 'rotate', 'scale'].includes(gesture.kind) ||
          pose.epoch !== editor.sessionGeneration || authoredPageDocument(pose.document) !== editor.state.doc ||
          pose.control && pose.control !== gpuMove.current) return
      if (!gestureFollow.current && host.current) {
        const shownDoc = shownPixelDocumentRef.current
        // Live rotation feedback already tracks the latest pointer angle on
        // move; ignore stale older in-flight sequences so chrome never jitters back.
        const staleRotationPose = gesture.kind === 'rotate' &&
          pose.sequence < (gpuMove.current?.inputSequence?.() || 0)
        if (!staleRotationPose && (!shownDoc || shownDoc === editor.state.doc)) {
          gpuMovedBaseDoc.current = editor.state.doc
          moveCanvasFeedback(host.current, gesture.ids, pose.offset, gpuMovedOverlays.current)
        } else if (!heldGpuRelease.current && gpuMovedOverlays.current.size > 0 && shownDoc && shownDoc !== editor.state.doc) {
          restoreGpuOverlays()
        }
      }
      const guides = guidePoses.current.get(pose.sequence)
      showMoveGuides(guides?.drag === gesture && guides.document === editor.state.doc && guides.control === gpuMove.current ? guides.guides : {})
      for (const sequence of guidePoses.current.keys()) if (sequence <= pose.sequence) guidePoses.current.delete(sequence)
      if (gesture.actionToken) actionTrace.sample(gesture.actionToken, { posePresentedSequence: pose.sequence, poseLatencyMs: Math.round(pose.latencyMs) })
    },
    scene: screenPaper && interactionScene ? {
      entriesFor: (document, pageId, epoch) => interactionScene.entriesFor(authoredPageDocument(document), pageId, epoch),
    } : interactionScene }),
    [interactionDocument, state.selection, uiMode, editor.interactionActive, editor.sessionGeneration, interactionReady, interactionScene, drag.current?.kind,gpuReadyRevision, screenPaper, outlines, endGpuMove])
  const sliceEntries = useMemo(() => entries.filter(entry => state.doc.nodes[entry.id].kind === 'slice'),
    [entries, state.doc])
  const componentSetEntries = useMemo(() => uiMode === 'figma'
    ? entries.filter(entry => state.doc.nodes[entry.id]?.componentSet) : [], [uiMode, entries, state.doc])
  const maskEntries = useMemo(() => uiMode === 'figma'
    ? entries.filter(entry => state.doc.nodes[entry.id]?.mask) : [], [uiMode, entries, state.doc])
  const initialView = editor.state.view
  const isFreshDefaultCamera = initialView.x === 40 && initialView.y === 40 && initialView.zoom === 1
  const lastOpenedSession = useRef(
    (openingSource || nativeSource || editor.initialFitSession === editor.sessionGeneration ||
      (fitInitialSession !== undefined && fitInitialSession === editor.sessionGeneration)) &&
      editor.sessionGeneration > 0 &&
      editor.preservedViewSession !== editor.sessionGeneration && isFreshDefaultCamera
      ? -1
      : editor.sessionGeneration,
  )
  useLayoutEffect(() => {
    const session = editor.sessionGeneration
    if (renderPaused) return
    const requested = editor.initialFitSession === session || (fitInitialSession !== undefined && fitInitialSession === session)
    if (lastOpenedSession.current === session && !requested) return
    if (editor.preservedViewSession === session) {
      editor.initialFitSession = -1
      lastOpenedSession.current = session
      return
    }
    const currentView = editor.state.view
    if (!(currentView.x === 40 && currentView.y === 40 && currentView.zoom === 1)) {
      editor.initialFitSession = -1
      lastOpenedSession.current = session
      return
    }
    const roots = entries.filter((entry) => entry.depth === 0)
    if (!roots.length) {
      editor.initialFitSession = -1
      lastOpenedSession.current = session
      return
    }
    const width = host.current?.clientWidth || size.width
    const height = host.current?.clientHeight || size.height
    if (width <= 0 || height <= 0) return
    editor.initialFitSession = -1
    lastOpenedSession.current = session
    const box = unionBounds(roots.map((entry) => entry.bounds))
    editor.set({
      view: uiMode === 'sketch'
        ? fitSelectedBounds(box, { width, height }, 'sketch')
        : fitBounds(box, { width, height }, { maxZoom: 1 }),
    })
  }, [editor, editor.sessionGeneration, entries, size.width, size.height, uiMode, renderPaused])
  const reveal = useSyncExternalStore(editor.subscribeReveal, editor.revealSnapshot)
  useLayoutEffect(() => {
    if (!reveal) return
    if (reveal.session !== editor.sessionGeneration || reveal.documentId !== state.doc.id || reveal.pageId !== state.page ||
      !reveal.ids.some(id => state.selection.includes(id))) {
      editor.consumeReveal(reveal.nonce)
      return
    }
    const width = host.current?.clientWidth || 0
    const height = host.current?.clientHeight || 0
    if (width <= 0 || height <= 0) return
    const ids = new Set(reveal.ids)
    const matched = entries.filter((entry) => ids.has(entry.id))
    // Consume even hidden/missing targets: later edits must never replay an
    // old selection's camera request. A zero-sized viewport may retry above.
    editor.consumeReveal(reveal.nonce)
    // Apply the parked wheel camera first: dropping it here silently rolled
    // back the user's last zoom/pan when they clicked a layer-panel row.
    flushView()
    if (!matched.length) return
    const next = revealInView(
      editor.state.view,
      unionBounds(matched.map((entry) => entry.bounds)),
      { width, height },
    )
    if (next) editor.setViewFromCommand(next)
  }, [reveal, editor, entries, state.doc.id, state.page, state.selection, editor.sessionGeneration, size.width, size.height])
  const index = currentScene.index
  if (sourceTransitionFromEpoch.current !== -1 && !nativeSource && !openingSource && editor.sessionGeneration !== sourceTransitionFromEpoch.current) {
    sourceTransitionSession.current = editor.sessionGeneration
    sourceTransitionFromEpoch.current = -1
  }
  if (presentationScopeMatches) {
    sourceTransitionSession.current = -1
  }
  const sourceTransitionActive = !nativeSource && !openingSource && sourceTransitionSession.current === editor.sessionGeneration
  const displayedSnapshot = useMemo<PresentedFrame | null>(() => {
    if (presentationScopeMatches) {
      return editPreviewVisible ? { ...presented!, document: state.doc, view: displayView, preview: true } : presented
    }
    if (sourceTransitionActive) {
      return {
        document: state.doc,
        pageId: state.page,
        view: displayView,
        width: size.width,
        height: size.height,
        epoch: editor.sessionGeneration,
        pixelRatio: 1,
        managed: Boolean(state.doc.colorManagement),
        preview: true,
      }
    }
    return null
  }, [presentationScopeMatches, editPreviewVisible, presented, state.doc, state.page, displayView, size.width, size.height, editor.sessionGeneration, sourceTransitionActive])
  // Exact displayed ownership changes as frames arrive. Figma can defer
  // building the corresponding hit-test scene until an interaction needs it.
  const displayedScene = snapshots.displayedScene(displayedSnapshot?.document, displayedSnapshot?.pageId, uiMode !== 'figma')
  const eagerDisplayedIndex = uiMode !== 'figma' ? displayedScene?.index ?? null : null
  const getDisplayedScene = () => displayedScene ?? (displayedSnapshot
    ? snapshots.displayedScene(displayedSnapshot.document, displayedSnapshot.pageId) : null)
  const getDisplayedIndex = () => eagerDisplayedIndex ?? getDisplayedScene()?.index ?? null
  const hitOutline = (point: Point, eligible?: (node: DesignNode) => boolean) =>
    outlineScene && outlineHits(outlineScene, point, displayViewRef.current.zoom)
      .find(entry => !entry.locked && (!eligible || eligible(outlineScene.document.nodes[entry.id])))?.id
  const displayedHit = (point: Point, deep = false, eligible?: (node:DesignNode)=>boolean) => {
    const outlined = hitOutline(point, eligible)
    if (outlined || !displayedSnapshot) return outlined || null
    const index = getDisplayedIndex()
    return index ? editor.hit(point, deep, index, displayViewRef.current.zoom, displayedSnapshot, eligible) : null
  }
  // A viewport-filling Sketch section behaves as the page itself. Measure
  // the viewport corners against the presented layer, including nested poses.
  const sectionFillsView = (id: string) => {
    const doc = displayedSnapshot?.document
    return uiMode === 'sketch' && !!doc && sketchSectionCoversViewport(doc, id, editor.parentMap(doc), displayViewRef.current, size)
  }
  // Same target as the click: group until entered, frame child, or empty frame.
  const displayedHoverHit = (point: Point, deep = measureKeys.deep) => {
    const outlined = hitOutline(point)
    if (outlined || !displayedSnapshot) return outlined || null
    const index = getDisplayedIndex()
    const hit = index ? editor.selectionHit(point, deep, index, displayViewRef.current.zoom, displayedSnapshot) : null
    if (uiMode === 'sketch' && hit && displayedSnapshot.document.nodes[hit]?.kind === 'section' &&
        (!deep || sectionFillsView(hit))) return null
    return hit
  }
  const adjacentEdges = (id: string) => {
    const frame = state.doc.nodes[id], parents = editor.parentMap(state.doc)
    const matrix = worldMatrix(state.doc, id, parents)
    return ([-1, 1] as const).map(side => ({
      side, ...worldToScreen(displayViewRef.current, apply(matrix, { x: side < 0 ? 0 : frame.width, y: frame.height / 2 })),
    }))
  }
  const frameHover = (world: Point, screen: Point) => {
    const { doc, page, hover, hoverSource } = editor.state
    const parents = editor.parentMap(doc)
    if (hoverSource === 'canvas' && hover && state.doc.nodes[hover] &&
        hoveredAdjacentFrame(doc, page, hover, parents) === hover &&
        adjacentEdges(hover).some(edge => distance(edge, screen) <= 14)) return hover
    return hoveredAdjacentFrame(doc, page, displayedHoverHit(world, true), parents)
  }
  const frameHoverActive = () => uiMode === 'figma' && editor.state.tool === 'frame' && !space.current && !textEdit
  refreshHover.current = () => {
    // Camera publications can refresh hover throughout wheel momentum.
    // Skip the canvas layout read while Figma hover is suspended.
    const client = hoverPoint.current
    // A captured corner owns its handle through the release. Re-picking
    // during a preview can remove the very control receiving the gesture.
    if (drag.current?.kind === 'parameter' && drag.current.parameter === 'rectangleCorner') return
    if (!client || !displayedSnapshot || drag.current || pencil.current || textEdit ||
        performance.now() < navigationUntil.current || uiMode === 'figma' && space.current) {
      editor.hoverLayer(null, 'canvas')
      return
    }
    let rect = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' ? hostRect.current : null
    if (!rect || rect.width === 0 || rect.height === 0) {
      rect = host.current?.getBoundingClientRect() ?? null
      if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && rect && rect.width > 0 && rect.height > 0)
        hostRect.current = rect
    }
    const point = rect ? { x: client.x - rect.left, y: client.y - rect.top } : null
    if (point && rect && point.x >= 0 && point.y >= 0 && point.x < rect.width && point.y < rect.height &&
        frameHoverActive()) {
      editor.hoverLayer(frameHover(screenToWorld(displayedSnapshot.view, point), point), 'canvas')
      return
    }
    editor.hoverLayer(point && rect && point.x >= 0 && point.y >= 0 && point.x < rect.width && point.y < rect.height &&
      !space.current &&
      ['select', 'multiselect', 'scale', 'vector', 'width'].includes(editor.state.tool)
      ? displayedHoverHit(screenToWorld(displayedSnapshot.view, point), measureKeys.deep || (devInspect && state.tool === 'select')) : null, 'canvas')
  }
  // Navigation changes the content below a stationary pointer. Suppress hover
  // through wheel momentum, then pick once; do not churn between leaf/frame
  // targets or refresh the Layers panel on every presented camera sample.
  const hoverView = useRef(view)
  const figmaHandHoverSuspended = uiMode === 'figma' && spaceHeld
  useLayoutEffect(() => {
    const previous = hoverView.current; hoverView.current = view
    // Mid-pan renders of the camera-free shell are navigation too.
    if (cameraFreeActiveRef.current && panSettlePending.current ||
      previous.x !== view.x || previous.y !== view.y || previous.zoom !== view.zoom) suspendNavigationHover()
    else if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && presentationScopeMatches && presented) {
      if (presented.document !== state.doc) return
      // A delayed presentation must not clear a later explicit hover or
      // re-run a hit test for a pointer that has since moved.
      const pointer = hoverPoint.current
      const { hover, hoverSource } = editor.state
      const timer = setTimeout(() => {
        if (pointer === hoverPoint.current && hover === editor.state.hover && hoverSource === editor.state.hoverSource)
          refreshHover.current()
      }, hoverRefreshDelayMs(currentPowerSnapshot(), desktopBridge()?.displayFrequencyHz))
      return () => clearTimeout(timer)
    } else refreshHover.current()
  }, [editor, view, presented, eagerDisplayedIndex, displayedSnapshot?.document, textEdit, state.tool, measureKeys.deep, figmaHandHoverSuspended, devInspect])
  // A camera-free pan commit does not render, so it suspends navigation hover
  // from the camera publication itself and keeps the view the layout effect
  // compares against current. That effect picks the pointer again once the
  // settle render clears the pending pan.
  useLayoutEffect(() => {
    if (!cameraFreeActiveRef.current) return
    return editor.subscribeCamera(() => {
      const live = editor.state.view, previous = hoverView.current
      hoverView.current = live
      if (previous.x !== live.x || previous.y !== live.y || previous.zoom !== live.zoom) suspendNavigationHover()
    })
  })
  const selection = useMemo(() => new Set(state.selection), [state.selection])
  const selectionFeedback = useMemo(() => canvasLayerFeedback(state.doc, state.page, state.selection, editor.parentMap(state.doc)),
    [editor, state.doc, state.version, state.page, state.selection])
  const selected = useMemo(() => currentScene.selected(selectionFeedback.ids), [currentScene, selectionFeedback.ids])
  const looseSelectionBox = useMemo(() => unionBounds(selected.map(e => e.bounds)), [selected])
  const zoom = displayView.zoom
  const resizeNode = selected.length === 1 ? state.doc.nodes[selected[0].id] : null
  const hasSpatialSelection = useMemo(() => selected.some(entry => {
    const doc = state.doc
    return [entry.id, ...entry.ancestors].some(id => doc.nodes[id]?.spatial?.pose?.visible || doc.nodes[id]?.spatial?.preserve3d)
  }), [state.doc, selected])
  const canOrient = !!resizeNode && !hasSpatialSelection
  const localSelection = useMemo(() => canOrient ? selectionLocalBounds(state.doc, resizeNode!.id) : null,
    [state.doc, resizeNode?.id, canOrient, geometryReady])
  // Selected rows follow the snapshot's page and geometry epoch. Camera-only
  // updates project the same world corners at the new zoom.
  const selectionMembers = useMemo(() => selectionOutlineMembers(state.doc, selected), [state.doc, selected])
  const sharedOutline = useMemo(() => hasSpatialSelection ? null : sharedRotationFrame(selectionMembers),
    [selectionMembers, hasSpatialSelection])
  const selectionCorners = useMemo(() => localSelection
    ? boxPoints(localSelection).map((p) => apply(selected[0].matrix, p))
    : sharedOutline?.corners ?? boxPoints(looseSelectionBox), [localSelection, selected, looseSelectionBox, sharedOutline])
  // One object keeps its local geometry. Several objects that share a rotation
  // use that orientation; mixed rotations keep the scene's page-aligned union.
  const selectionBox = useMemo(() => bounds(selectionCorners), [selectionCorners])
  const selectionPivotFrame = () => sharedOutline
    ? { basis: sharedOutline.basis, box: sharedOutline.box }
    : selectionScaleFrame(editor.state.doc, editor.state.page, editor.topSelection(), editor.parentMap())
  const originWorld = () => {
    const frame = selectionPivotFrame()
    return apply(frame.basis, { x: frame.box.x + frame.box.width * origin.point.x, y: frame.box.y + frame.box.height * origin.point.y })
  }
  const originFromWorld = (p: Point) => {
    const frame = selectionPivotFrame()
    const local = apply(inverse(frame.basis), p)
    return { x: (local.x - frame.box.x) / Math.max(frame.box.width, 1e-10), y: (local.y - frame.box.y) / Math.max(frame.box.height, 1e-10) }
  }
  /** A dragged rotation origin snaps to the nine selection anchors. */
  const PIVOT_SNAP_PX = 6
  const snappedPivotPoint = (p: Point, zoomLevel: number) => {
    const frame = selectionPivotFrame()
    let best = p, bestDistance = Infinity
    for (const u of [0, .5, 1]) for (const v of [0, .5, 1]) {
      const anchor = apply(frame.basis, { x: frame.box.x + frame.box.width * u, y: frame.box.y + frame.box.height * v })
      const distance = Math.hypot(anchor.x - p.x, anchor.y - p.y) * zoomLevel
      if (distance < bestDistance) { bestDistance = distance; best = anchor }
    }
    return bestDistance <= PIVOT_SNAP_PX ? best : p
  }
  const blurWarmNode = progressiveBlurCanvas ? state.selection[0] : undefined
  const progressiveBlurWarm = useMemo(() => blurWarmNode && selectionBox.width > 0 && selectionBox.height > 0 ? {
    node: blurWarmNode, bounds: [selectionBox.x, selectionBox.y, selectionBox.width, selectionBox.height] as [number, number, number, number],
  } : undefined, [blurWarmNode,selectionBox.x,selectionBox.y,selectionBox.width,selectionBox.height])
  const pointerHover = (measureKeys.alt || devInspect) && !spaceHeld && !drag.current && state.tool === 'select' && selected.length
    ? (measureKeys.alt && cursor ? displayedHoverHit(cursor, measureKeys.deep || devInspect) : state.hoverSource === 'canvas' ? state.hover : null)
    : null
  const vectorId = state.tool === 'vector' && state.selection.length === 1 ? state.selection[0] : null
  const vectorNetwork = vectorId ? state.doc.nodes[vectorId]?.network : undefined
  const vectorFrom = vectorNetwork?.vertices.find(vertex => vertex.id === state.editingVertex)
  const vectorTo = vectorNetwork?.vertices.find(vertex => vertex.id === vectorAnchorHover)
  const guidePair = !!(guideChrome.selected && guideChrome.hover && (guideChrome.selected.owner !== guideChrome.hover.owner || guideChrome.selected.id !== guideChrome.hover.id))
  const liveHover = pointerHover && !state.selection.includes(pointerHover) ? pointerHover : null
  if (!measureKeys.alt) altTargetRef.current = null
  else if (liveHover) altTargetRef.current = liveHover
  else if (!pointerHover && altTargetRef.current) {
    // The gap itself remains measurable when the pointer crosses it.
    const lastTarget = getDisplayedScene()?.entry(altTargetRef.current)
    if (!cursor || !lastTarget || !contains(unionBounds([selectionBox, lastTarget.bounds]), cursor))
      altTargetRef.current = null
  }
  const measureHover = measureKeys.alt ? liveHover ?? altTargetRef.current : pointerHover
  const interaction = spacingInteraction({
    tool: state.tool, alt: measureKeys.alt, inspect: devInspect, dragging: !!drag.current, space: spaceHeld,
    selection: state.selection, hover: measureHover, pick: keyboardMark?.pick ?? null,
    guideHover: !!guideChrome.hover, guideMeasurable: guideSpacingAvailable(guideChrome.hover), guidePair,
    vectorAnchor: !!(vectorFrom && vectorTo && vectorTo.id !== vectorFrom.id),
    vectorPlace: !!(vectorFrom && !vectorAnchorHover && cursor && !measureKeys.deep && !measureKeys.text),
  })
  const measurementTarget = interaction?.kind === 'layers' ? interaction.id : null
  let directMeasurement: { lines: Measurement[]; pills: SpacingPill[] } | null = null
  if (interaction?.kind === 'guide' && guideChrome.hover) {
    directMeasurement = diagramFromLines(measureGuideSpacing(selectionBox, guideChrome.hover), zoom)
  } else if (interaction?.kind === 'guide-positions' && guideChrome.selected && guideChrome.hover) {
    directMeasurement = { lines: [], pills: guidePositionReadout([guideChrome.selected.label, guideChrome.hover.label], guideChrome.hover.at) }
  } else if (interaction?.kind === 'anchors' && vectorFrom && vectorTo && vectorId) {
    const matrix = worldMatrix(state.doc, vectorId)
    directMeasurement = diagramFromLines(measureAnchors(apply(matrix, vectorFrom), apply(matrix, vectorTo)), zoom)
  } else if (interaction?.kind === 'anchor-place' && vectorFrom && cursor && vectorId) {
    directMeasurement = anchorPlacementBox(apply(worldMatrix(state.doc, vectorId), vectorFrom), vectorPlacementPoint(cursor))
  }
  const measurementEntry = measurementTarget ? getDisplayedScene()?.entry(measurementTarget) : undefined
  const measurementDocument = displayedSnapshot?.document
  const measurementText = uiMode === 'sketch' && measureKeys.text && measurementEntry
    ? measurementDocument?.nodes[measurementEntry.id] : undefined
  const measurementFonts = measurementDocument?.fonts
  const measurementEpoch = pickingGeometryEpoch()
  const measurementBounds = useMemo(() => {
    if (!measurementEntry) return null
    if (measurementText?.kind !== 'text' || !geometryReady) return measurementEntry.bounds
    const metrics = kernelTextVerticalMeasurement(measurementText, measurementFonts)
    return metrics ? textMeasurementBounds(measurementEntry.bounds, measurementText.width, measurementEntry.matrix, metrics) : measurementEntry.bounds
  }, [measurementEntry, measurementText, measurementFonts, measurementEpoch, geometryReady])
  const transformHandles = useMemo(() => selectionHandles(selectionCorners, zoom), [selectionCorners, zoom])
  const ownedDrag = drag.current?.session === editor.sessionGeneration && drag.current.page === state.page
    ? drag.current : null
  shownPixelDocumentRef.current = shownPixelDocument
  const liveRotationChrome = ownedDrag?.kind === 'rotate'
  const domEditPreviewActive =
    editPreviewVisible && !gpuPreviewAvailable &&
    (vectorPreviewSupported || (!exactRotation && !!retainedMove.current?.covers(state.doc, state.selection, view)))
  const domPreviewShowsLiveDoc =
    domEditPreviewActive ||
    liveRotationChrome ||
    (!!gestureFollow.current && !gestureFollow.current.holding)
  const chromeDocument = !domPreviewShowsLiveDoc && shownPixelDocument !== null && shownPixelDocument !== state.doc &&
    shownPixelDocument.pages.some(page => page.id === state.page) &&
    selectionFeedback.ids.every(id => !!shownPixelDocument.nodes[id])
    ? shownPixelDocument
    : state.doc
  useLayoutEffect(() => {
    if (gpuMovedOverlays.current.size > 0 && gpuMovedBaseDoc.current &&
        chromeDocument !== gpuMovedBaseDoc.current) {
      restoreGpuOverlays()
    }
  }, [chromeDocument])
  const chromeScene = chromeDocument === state.doc ? currentScene : snapshots.displayedScene(chromeDocument, state.page)!
  const chromeSelected = useMemo(() => chromeScene === currentScene ? selected : chromeScene.selected(selectionFeedback.ids),
    [chromeScene, currentScene, selected, selectionFeedback.ids])
  const soleChrome = chromeSelected.length === 1 ? chromeDocument.nodes[chromeSelected[0].id] : undefined
  const componentSetSelection = uiMode === 'figma' && !!soleChrome?.componentSet
  const maskSelection = uiMode === 'figma' && !!soleChrome?.mask && !componentSetSelection
  const selectionAccent = componentSetSelection ? COMPONENT_SET_PURPLE : maskSelection ? MASK_OUTLINE_GREEN : selectionColor
  const selectionDash = componentSetSelection ? '6 4' : maskSelection ? '4 3' : undefined
  const selectionChromeKind = componentSetSelection ? 'component-set' : maskSelection ? 'mask' : undefined
  const chromeLooseSelectionBox = useMemo(() => chromeDocument === state.doc
    ? looseSelectionBox : unionBounds(chromeSelected.map(e => e.bounds)),
    [chromeDocument, state.doc, looseSelectionBox, chromeSelected])
  const chromeResizeNode = chromeSelected.length === 1 ? chromeDocument.nodes[chromeSelected[0].id] : null
  const chromeCanOrient = !!chromeResizeNode && !hasSpatialSelection
  const chromeLocalSelection = useMemo(() => chromeDocument === state.doc
    ? localSelection : (chromeCanOrient ? selectionLocalBounds(chromeDocument, chromeResizeNode!.id) : null),
    [chromeDocument, state.doc, localSelection, chromeCanOrient, chromeResizeNode?.id, geometryReady])
  const chromeSelectionMembers = useMemo(() => chromeDocument === state.doc ? selectionMembers
    : selectionOutlineMembers(chromeDocument, chromeSelected), [chromeDocument, state.doc, selectionMembers, chromeSelected])
  const chromeSharedOutline = useMemo(() => chromeSelectionMembers === selectionMembers ? sharedOutline
    : hasSpatialSelection ? null : sharedRotationFrame(chromeSelectionMembers),
    [chromeSelectionMembers, selectionMembers, sharedOutline, hasSpatialSelection])
  const chromeSelectionCorners = useMemo(() => {
    if (chromeDocument === state.doc) return selectionCorners
    return chromeLocalSelection
      ? boxPoints(chromeLocalSelection).map((p) => apply(chromeSelected[0].matrix, p))
      : chromeSharedOutline?.corners ?? boxPoints(chromeLooseSelectionBox)
  }, [chromeDocument, state.doc, selectionCorners, chromeLocalSelection, chromeSelected, chromeSharedOutline, chromeLooseSelectionBox])
  const chromeSelectionBox = useMemo(() => chromeDocument === state.doc
    ? selectionBox : bounds(chromeSelectionCorners),
    [chromeDocument, state.doc, selectionBox, chromeSelectionCorners])
  const chromeTransformHandles = useMemo(() => chromeDocument === state.doc
    ? transformHandles : selectionHandles(chromeSelectionCorners, zoom),
    [chromeDocument, state.doc, transformHandles, chromeSelectionCorners, zoom])
  const holdRotationChrome = rotationChromeHeldToTexture({
    kind: ownedDrag?.kind,
    liveDocument: state.doc,
    presentedDocument: shownPixelDocument ?? presented?.document,
    gestureFollow: !!gestureFollow.current && !gestureFollow.current.holding,
  })
  const heldRotationMembers = holdRotationChrome && ownedDrag && chromeDocument === state.doc
    ? rotationStartMemberCorners(chromeSelected.map(entry => {
      const source = ownedDrag.sourceDocument || state.doc
      const node = source.nodes[entry.id]
      return { id: entry.id, bounds: node ? selectionLocalBounds(source, entry.id) : { x: Number.NaN, y: Number.NaN, width: Number.NaN, height: Number.NaN } }
    }), ownedDrag.matrices)
    : null
  const drawnCorners = heldRotationMembers
    ? rotationStartOutline(heldRotationMembers, chromeSelected.map(entry => ownedDrag?.matrices[entry.id]))
    : chromeSelectionCorners
  const drawnHandles = heldRotationMembers ? selectionHandles(drawnCorners, zoom) : chromeTransformHandles
  const capturedTransform = !!ownedDrag && ['move', 'resize', 'scale', 'rotate', 'pivot', 'parameter'].includes(ownedDrag.kind)
  // New controls must describe the displayed document. Keep the existing
  // control DOM through its owned preview transaction so capture survives.
  // Pixels lagging an edit (refinement in flight) no longer block gestures:
  // hit-testing runs against the displayed snapshot, mutations against the
  // live document, so the user can keep working while tiles re-render.
  // Handles mount with the selection under Move/Scale. A missing display
  // snapshot must not hide them; starting a gesture still waits for that snapshot.
  const justCreatedPrimitive = uiMode === 'figma' && !ownedDrag && selected.length === 1 &&
    (state.tool === 'polygon' || state.tool === 'star') &&
    lastPrimitive.current?.session === editor.sessionGeneration &&
    lastPrimitive.current[state.tool]?.id === selected[0].id
  const canTransform = capturedTransform || (!devInspect && (['select','multiselect','scale'].includes(state.tool) || justCreatedPrimitive) && !spaceHeld && !textEdit &&
    !selectionFeedback.readOnly && state.selection.length > 0)
  const editingBlur = blurEffectIndex !== undefined
  const editingFade = uiMode === 'sketch' && !!state.sketchFadeEdit && !editingBlur
  const zoomFocusTarget = focusEffect?.zoomBlur && (zoomFocusCanvas || !editor.interactionActive)
    ? state.selection[0]
    : undefined
  const hidePanChrome = uiMode === 'sketch' && spaceHeld &&
    (ownedDrag?.kind === 'pan' || !ownedDrag && !editor.interactionActive)
  const liveTransformKind = ownedDrag
    ? (ownedDrag.kind === 'move' ? (ownedDrag.moved ? 'move' : undefined) : ownedDrag.kind)
    : activeTransformKind ?? undefined
  const sketchMoveHideChrome = uiMode === 'sketch' && liveTransformKind === 'move'
  const sketchRotateHideHandles = uiMode === 'sketch' && liveTransformKind === 'rotate'
  const showSelectionChrome = !hideSelection && !hidePanChrome && !sketchMoveHideChrome && (uiMode !== 'figma' || !editingBlur)
  const canRotateSelection = !state.selection.some(id => state.doc.nodes[id]?.kind === 'section')
  const spatialId = state.selection.length === 1 ? state.selection[0] : undefined
  const shownSpatialDocument = displayedSnapshot?.document
  const shownPose = spatialId && shownSpatialDocument?.nodes[spatialId]?.spatial?.pose
  const spatialOutline = spatialId && selected[0]?.id === spatialId && shownSpatialDocument && shownPose && shownPose.visible
    ? kernelSpatialSelectionCorners(shownSpatialDocument, spatialId) : undefined
  const spatialPlane = state.tool === 'select' && !selectionFeedback.readOnly &&
    !hideSelection && !hidePanChrome && !spaceHeld &&
    canTransform && !editingBlur && !nativeSource && !openingSource && (!ownedDrag || ownedDrag.spatial) &&
    spatialId && shownSpatialDocument && shownPose && shownPose.visible && state.doc.nodes[spatialId]?.visible
    ? kernelSpatialPivotPlane(shownSpatialDocument, spatialId) : undefined
  const spatialPivot = spatialPlane && shownPose ? spatialPivotPoint(spatialPlane, shownPose.origin) : null
  const showRotationOrigin = !hideSelection && !hidePanChrome && !sketchMoveHideChrome && canTransform && !editingBlur && !editingFade && !spatialPivot
  const showTransformHandles = showRotationOrigin && !sketchRotateHideHandles
  const showPixelGrid = !hidePanChrome && state.pixelGrid
  const frameTitles = useMemo(() => entries.filter(e => {
    const n = state.doc.nodes[e.id]
    return frameTitleShown(e, n, selection, e.depth ? state.doc.nodes[e.parent] : undefined, uiMode)
  }), [entries, state.doc, selection, uiMode])
  const activeGesture = !!ownedDrag
  const liveRotating = ownedDrag?.kind === 'rotate' && !!ownedDrag.sampledMovement
  const overlay = useMemo(() => canvasOverlayCommands({
    document:interactionDocument,pageId:state.page,epoch:editor.sessionGeneration,tool:state.tool,pixelGrid:showPixelGrid,
    canTransform:showTransformHandles,selected:showSelectionChrome ? selected : [],owners:selectionFeedback.ids,frameTitles,localSelection,
    selectionCorners:spatialOutline ?? selectionCorners,selectionBox,
    orientedFrame:sharedOutline,measurementTarget:measurementTarget&&measurementBounds?{id:measurementTarget,bounds:measurementBounds}:null,
    directMeasurement, zoom, uiMode, activeGesture, gestureKind: liveTransformKind, alignmentReference: state.alignmentReference,
  }, selectionMembers), [interactionDocument,state.page,state.tool,showPixelGrid,editor.sessionGeneration,frameTitles,showSelectionChrome,showTransformHandles,selected,selectionMembers,
    measurementTarget,measurementBounds,directMeasurement,spatialOutline,selectionCorners,selectionBox,localSelection,selectionFeedback,zoom,uiMode,sharedOutline,activeGesture,liveTransformKind,state.alignmentReference])
  const frameTitleLabels = useMemo(() => new Map(overlay.commands.labels.filter(label =>
    label.kind === 'frame-title' || label.kind === 'section-title').map(label => [label.owners?.at(-1), label])), [overlay])
  const measurements = overlay.commands.measurements || []
  measureReadoutRef.current = {
    lines: measurements,
    pills: (overlay.commands.labels ?? []).filter(label => label.kind === 'measurement').map(label => ({
      text: label.text, anchor: label.anchor, offset: label.offset,
    })),
    zoom,
  }
  const marqueeChrome = useMemo(() => {
    if (!marqueePreview?.length) return null
    const ids = new Set(marqueePreview)
    const chosen = entries.filter(entry => ids.has(entry.id))
    if (!chosen.length) return null
    const box = unionBounds(chosen.map(entry => entry.bounds))
    const memberPoints = chosen.length > 1
      ? chosen.map(entry => selectionMemberCorners(state.doc, entry.id, entry.matrix))
      : []
    const members = memberPoints.every((points): points is Point[] => !!points)
      ? chosen.map((entry, index) => ({ matrix: entry.matrix, corners: memberPoints[index]! }))
      : []
    const shared = members.length > 1 ? sharedRotationFrame(members) : null
    const corners = shared?.corners ?? boxPoints(box)
    const frameBox = shared ? bounds(corners) : box
    return {
      chosen, memberPoints, box: frameBox, corners, handles: selectionHandles(corners, zoom),
      size: selectionSizeLabel(shared?.box ?? null, box, shared?.basis),
    }
  }, [marqueePreview, entries, zoom, state.doc])
  const committedHeldCreation = heldCreation &&
    heldCreation.session === editor.sessionGeneration &&
    heldCreation.page === state.page
    ? state.doc.nodes[heldCreation.node.id] ?? null
    : null
  const creationGhost = creationGhostNode(shapePreview, committedHeldCreation,
    id => !!state.doc.nodes[id] && presentationScopeMatches && presented?.document === state.doc)
  const creationGhostTransform = creationGhost
    ? creationGhostWorldTransform(state.doc, creationGhost, shapePreview === creationGhost)
    : null
  const creationPolygonPoints = creationGhost && creationPreviewPoints(creationGhost)
  const gpuOverlay = canvasGpuOverlayOwnsUi(presented,overlay,presentationScopeMatches)
  // Angle, size and other chrome can change before the new pixels arrive.
  // Keep the acknowledged outline with its pixels while its selection and
  // handles are still current, except during geometry-mutating non-pose
  // gestures (such as resize).
  const nonPoseGesture = !!ownedDrag && (
    !['move', 'rotate', 'scale', 'pan', 'zoom', 'pivot'].includes(ownedDrag.kind) || liveRotating
  )
  const gpuBakedSelection = presentationScopeMatches &&
    overlay.selectionIdentity !== undefined &&
    presented.gpuSelectionIdentity === overlay.selectionIdentity
  const gpuSelectionOwnsOutline = !nonPoseGesture && gpuBakedSelection
  useLayoutEffect(() => {
    if (gpuSelectionOwnsOutline && gestureFollow.current) keepGpuGesture(ownedDrag)
  }, [gpuSelectionOwnsOutline, ownedDrag])
  const documentChromeOpacity = rotationDocumentChromeSuppressed({
    kind: ownedDrag?.kind, sourcePaint: sourceRotationPaint, holding: !!gestureFollow.current?.holding,
  }) || gpuSelectionOwnsOutline ? 0 : 1
  const pixelGridPath = useMemo(
    () => pixelGridPathData(displayView, size.width, size.height, showPixelGrid),
    [showPixelGrid, displayView.x, displayView.y, displayView.zoom, size.width, size.height],
  )
  useLayoutEffect(() => {
    if (!actionTrace.enabled) return
    // Count already-rendered overlays; never re-run layout or log their geometry.
    recordCanvasGrid(editor, {gridKind: 2, gridVisible: Number(!!pixelGridPath && (!gpuOverlay||presented?.gpuPixelGrid===false)), gridSpacingClass: displayView.zoom >= 4 ? 2 : 1,
      gridStale: Number(displayView.x !== view.x || displayView.y !== view.y || displayView.zoom !== view.zoom), gridRedrawReason: 0})
    if (editor.interactionActive) return
    const cells = host.current?.querySelectorAll('[data-testid="layout-grid-cell"]').length || 0
    const bands = host.current?.querySelectorAll('[data-testid="authored-layout-grid-band"]').length || 0
    recordCanvasGrid(editor, {gridKind: 3, gridVisible: Number(cells > 0), gridCount: cells, gridRedrawReason: 0})
    recordCanvasGrid(editor, {gridKind: 4, gridVisible: Number(bands > 0), gridCount: bands, gridRedrawReason: 0})
  }, [editor, actionTrace.enabled, pixelGridPath, gpuOverlay, displayView, view, state.doc, state.selection])
  const hostRect = useRef<DOMRect | null>(null)
  useEffect(() => {
    const invalidateRect = () => { hostRect.current = null }
    const observer = new ResizeObserver(([e]) => {
      hostRect.current = null
      const width = e.contentRect.width, height = e.contentRect.height
      setSize(prev => (prev.width === width && prev.height === height ? prev : { width, height }))
    })
    observer.observe(host.current!)
    window.addEventListener('resize', invalidateRect, { passive: true })
    window.addEventListener('scroll', invalidateRect, { passive: true, capture: true })
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', invalidateRect)
      window.removeEventListener('scroll', invalidateRect, true)
    }
  }, [])
  const screenPoint = (e: { clientX: number; clientY: number }) => {
    const reuseRect = drag.current || import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0'
    let b = reuseRect ? hostRect.current : null
    if (!b || b.width === 0 || b.height === 0) {
      b = host.current!.getBoundingClientRect()
      if (reuseRect && b.width > 0 && b.height > 0) hostRect.current = b
    }
    return { x: e.clientX - b.left, y: e.clientY - b.top }
  }
  const world = (e: { clientX: number; clientY: number }) => {
    return screenToWorld(displayViewRef.current, screenPoint(e))
  }
  const cutMatrix = (id: string) => displayedSnapshot?.document === editor.state.doc
    ? getDisplayedScene()?.entry(id)?.matrix ?? null : null
  const utility=useUtilityTools(editor,state.tool,displayedHit,displayView.zoom,cutMatrix)
  const previewFonts=useMemo(()=>utility.preview?.fonts?{...state.doc.fonts,...utility.preview.fonts}:state.doc.fonts,[state.doc.fonts,utility.preview?.fonts])
  const renderedDocument=useMemo(()=>{
    if (textEdit && textPreview?.node.id === textEdit && state.doc.nodes[textEdit]) {
      const { node, fonts } = textPreview
      return kernelLayout({ ...state.doc, schemaVersion: inlineTextPreviewSchema(state.doc.schemaVersion, node),
        fonts: fonts ?? state.doc.fonts, nodes: { ...state.doc.nodes, [node.id]: node } })
    }
    if(utility.preview){const preview=utility.preview;return kernelLayout({...state.doc,schemaVersion:Math.max(10,state.doc.schemaVersion) as typeof state.doc.schemaVersion,fonts:previewFonts,nodes:{...state.doc.nodes,...Object.fromEntries(preview.nodes.map(n=>[n.id,n]))},pages:state.doc.pages.map(p=>p.id===state.page?{...p,children:[...p.children,preview.root]}:p)})}
    return !drawingPreview?state.doc:{...state.doc,schemaVersion:drawingPreview.kind==='slice'?Math.max(10,state.doc.schemaVersion) as typeof state.doc.schemaVersion:state.doc.schemaVersion,nodes:{...state.doc.nodes,[drawingPreview.id]:drawingPreview},pages:state.doc.pages.map(p=>p.id===state.page?{...p,children:[...p.children,drawingPreview.id]}:p)}
  },[state.doc,state.page,drawingPreview,utility.preview,textEdit,textPreview,previewFonts])
  const exactOverlayMatches = editPreviewVisible || (presentationScopeMatches && presented.document === renderedDocument)
  const [refineDocument, setRefineDocument] = useState(renderedDocument)
  const filterGesture = progressiveBlurCanvas && editor.interactionActive &&
    (ownedDrag?.parameter === 'blurEndpoint' || ownedDrag?.parameter === 'blurStop')
  const refineScope = refineDocument.id === renderedDocument.id && refineDocument.pages.some(page => page.id === state.page)
  const immediateSurface = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
    !filterGesture && !editor.interactionActive && gpuPreviewAvailable
  const checkPreview = checkVisual?.base === state.doc ? checkVisual.preview : undefined
  const surfaceDocument = checkPreview ?? (!immediateSurface && (editPreviewSupported || filterGesture) && refineScope ? refineDocument : renderedDocument)
  const displayedSurface = useMemo(() => paperDocument(surfaceDocument, state.page, paper), [surfaceDocument, state.page, paper])
  preflightSurfaceEligible.current = !paper && !checkPreview && !textEdit && !drawingPreview && !utility.preview && !filterGesture &&
    (!editPreviewSupported || gpuPreviewAvailable)
  const refineOverview = snapshots.refineOverview(displayedSurface, state.page)
  const editBaseDocument = useRef(renderedDocument)
  if (ownedDrag?.sourceDocument) editBaseDocument.current = ownedDrag.sourceDocument
  else if (!editPreviewVisible) editBaseDocument.current = renderedDocument
  useLayoutEffect(() => {
    if (!filterGesture) return
    // Let the submitted native repair paint once. The authored controls
    // continue taking input and the next request uses their latest value.
    if (!refineScope || presentationScopeMatches && !presented.preview && presented.document === refineDocument)
      setRefineDocument(renderedDocument)
  }, [filterGesture, refineScope, refineDocument, renderedDocument, presentationScopeMatches, presented])
  useEffect(() => {
    if (filterGesture) return
    if (!editPreviewSupported) { setRefineDocument(renderedDocument); return }
    if (editor.interactionActive) return
    // A retained GPU surface already keeps the committed pose visible while
    // exact rendering is prepared. It needs no SVG paint/coalescing delay.
    if (gpuPreviewAvailable) { setRefineDocument(renderedDocument); return }
    // Give the current edit one paint opportunity before serializing a large
    // exact worker request. Rapid edits coalesce to the newest document.
    const timer = setTimeout(() => setRefineDocument(renderedDocument), 80)
    return () => clearTimeout(timer)
  }, [renderedDocument, editPreviewSupported, gpuPreviewAvailable, editor.interactionActive, filterGesture])
  function finishPen(mode: 'select' | 'deselect' = 'select') {
    const p = penRef.current
    if (!p) return
    if (drag.current?.kind === 'vertex' && !drag.current.node) {
      finishDragTrace(drag.current, ActionOutcome.observed, ActionReason.unobserved)
      drag.current = null
    }
    penRef.current = null
    setPen(null)
    pendingEditsChanged(editor)
    if (p.session !== editor.sessionGeneration || p.page !== editor.state.page) return
    let created: string | undefined
    if (p.network.edges.length) {
      if (p.id) {
        const source = editor.state.doc.nodes[p.id]
        if (source)
          editor.update([p.id], (n) => {
            n.kind = 'vector'
            n.network = structuredClone(p.network)
            delete n.vectorGeometry
            delete n.arc
            delete n.cornerRadius
            if (p.closed && !n.fills.some(fill => fill.visible)) n.fills = [paint()]
          }, '编辑矢量网络')
        created = p.id
      } else {
        const temp = node('vector', 0, 0, 1, 1)
        temp.network = p.network
        const b = kernelBounds(temp) || bounds(p.network.vertices)
        const g = structuredClone(p.network)
        g.vertices.forEach((v) => {
          v.x -= b.x
          v.y -= b.y
        })
        g.edges.forEach((e) => {
          for (const c of [e.c1, e.c2])
            if (c) {
              c.x -= b.x
              c.y -= b.y
            }
        })
        const createdNode = node('vector', b.x, b.y, Math.max(b.width, 1), Math.max(b.height, 1))
        createdNode.network = g
        if (p.closed) createdNode.fills = [paint()]
        editor.change(`创建${createdNode.name}`, (document) => {
          document.nodes[createdNode.id] = createdNode
          const page = document.pages.find(page => page.id === editor.state.page)!
          page.children.push(createdNode.id)
          breakOpenPageMaskChain(document, page.children, createdNode)
        }, [createdNode.id])
        created = createdNode.id
      }
    }
    if (mode === 'deselect') editor.set({ tool: 'pen', selection: [], editingVertex: null, editingVertices: [] })
    else editor.set({ tool: 'select', ...(created ? {} : { editingVertex: null }) })
  }
  finishPenRef.current = finishPen
  handleKeyboardBox.current = event => {
    const gesture = keyboardBox.current
    if (!gesture) return false
    if (interfacePreference.getSnapshot().uiMode !== 'figma' ||
        gesture.session !== editor.sessionGeneration || gesture.page !== editor.state.page ||
        event.target !== host.current) {
      closeKeyboardBox()
      return false
    }
    const mod = shortcutPlatform() === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const direction = step[event.key]
    if (event.key === 'Escape') {
      event.preventDefault()
      if (!event.repeat) closeKeyboardBox()
      return true
    }
    if (event.key === 'Alt' || event.key === 'Meta' || event.key === 'Control') return false
    const { doc, page, selection } = editor.state
    const view = editor.effectiveView()
    const area = gesture.anchor && createBox(gesture.anchor, gesture.point, false)
    const reveal = (extent: Bounds) => {
      const viewport = { width: host.current?.clientWidth || sizeRef.current.width, height: host.current?.clientHeight || sizeRef.current.height }
      if (viewport.width <= 48 || viewport.height <= 48) return
      const next = extent.width * view.zoom + 48 > viewport.width || extent.height * view.zoom + 48 > viewport.height
        ? fitBounds(extent, viewport, { padding: 24, maxZoom: view.zoom }) : revealInView(view, extent, viewport, 24)
      if (next) editor.setViewFromCommand(next)
    }
    const beginPick = () => {
      const eligible = (id: string) => interactivePath(doc, page, id, false).length > 0
      const selected = editor.state.selection.find(eligible) ?? gesture.original.find(eligible)
      const roots = [...(doc.pages.find(item => item.id === page)?.children ?? [])].reverse()
      const pick = selected ?? roots.find(eligible)
      gesture.mode = 'pick'
      gesture.pick = pick
      setKeyboardMark({ point: gesture.point, pick })
    }
    const movePick = (action: 'next' | 'previous' | 'children' | 'parent') => {
      if (!gesture.pick) return
      const next = navigateSelection(doc, page, [gesture.pick], action)
      const id = next?.[0]
      if (!id || (id === gesture.pick && next.length === 1)) return
      gesture.pick = id
      setKeyboardMark({ point: gesture.point, pick: id })
      const entry = currentScene.entry(id)
      if (entry) reveal(entry.bounds)
    }
    const optionChord = event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
    const controlChord = shortcutPlatform() !== 'mac' && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
    if ((event.key === ' ' || event.code === 'Space') && (optionChord || controlChord)) {
      event.preventDefault()
      if (!event.repeat) {
        if (gesture.mode === 'pick') {
          gesture.mode = 'box'
          gesture.pick = undefined
          setKeyboardMark({ point: gesture.point, area })
        } else beginPick()
      }
      return true
    }
    if (gesture.mode === 'pick') {
      event.preventDefault()
      if (event.repeat) return true
      if (event.key === 'Tab' && !event.altKey && !event.metaKey && !event.ctrlKey) movePick(event.shiftKey ? 'previous' : 'next')
      else if (event.key === 'Enter' && !event.altKey && !event.metaKey && !event.ctrlKey) movePick(event.shiftKey ? 'parent' : 'children')
      else if ((event.key === ' ' || event.code === 'Space') && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && gesture.pick) {
        editor.select([gesture.pick])
        gesture.original = [gesture.pick]
      }
      return true
    }
    if (direction && !event.altKey && (!event.metaKey && !event.ctrlKey || mod)) {
      event.preventDefault()
      gesture.parent = undefined
      gesture.anchor = mod ? gesture.anchor ?? { ...gesture.point } : undefined
      const distance = (event.shiftKey ? 50 : 10) / view.zoom
      gesture.point = { x: gesture.point.x + direction[0] * distance, y: gesture.point.y + direction[1] * distance }
      const nextArea = gesture.anchor && createBox(gesture.anchor, gesture.point, false)
      if (nextArea) editor.select(canvasMarqueeSelection(doc, page, [], index.query(nextArea), nextArea, {
        deep: false, contained: false, additive: false, toggle: false,
      }, editor.parentMap(doc)))
      setKeyboardMark({ point: gesture.point, area: nextArea })
      reveal(nextArea ?? { ...gesture.point, width: 0, height: 0 })
    } else if (event.key === 'Enter' && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault()
      if (!event.repeat && !area) {
        const hit = displayedHoverHit(gesture.point, false)
        gesture.parent = hit && doc.nodes[hit]?.children.length ? hit : undefined
        editor.select(hit ? [hit] : [])
      }
    } else if (event.key === 'Tab' && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault()
      if (!gesture.parent) {
        if (!event.repeat) beginPick()
        return true
      }
      const parent = doc.nodes[gesture.parent]
      if (!parent?.children.length) return true
      const children = parent.children.filter(id => doc.nodes[id]?.visible && !doc.nodes[id].locked)
      if (!children.length) return true
      const at = children.indexOf(selection[0])
      const next = at < 0 ? event.shiftKey ? children.length - 1 : 0 :
        (at + (event.shiftKey ? children.length - 1 : 1)) % children.length
      editor.select([children[next]])
      const entry = currentScene.entry(children[next])
      if (entry) reveal(entry.bounds)
    } else if (!['Shift', 'Alt', 'Meta', 'Control'].includes(event.key)) {
      event.preventDefault()
    }
    return true
  }
  useEffect(() => {
    if (keyboardBox.current && (uiMode !== 'figma' || keyboardBox.current.page !== state.page ||
        keyboardBox.current.session !== editor.sessionGeneration)) closeKeyboardBox()
  }, [editor, uiMode, state.page, editor.sessionGeneration])
  useEffect(() => () => { cancelComponentPlacement(editor) }, [editor, uiMode, state.page, editor.sessionGeneration])
  const openCursorChat = useCallback((point?: Point) => {
    const canvas = host.current
    if (!canvas || !postCursorChat || interfacePreference.getSnapshot().uiMode !== 'figma' ||
        editor.state.busy || editor.interactionActive || drag.current || penRef.current || pencil.current ||
        ownsTextEntry(textEntryOwner.current) || !commitPendingEdits(editor)) return false
    const box = canvas.getBoundingClientRect()
    const cursor = editor.pointerScreen ?? { x: box.width / 2, y: box.height / 2 }
    setContextMenu(null)
    setCursorChat(point ?? { x: box.left + cursor.x, y: box.top + cursor.y })
    return true
  }, [editor, ownsTextEntry, postCursorChat])
  useEffect(() => {
    const nudge = createKeyboardNudgeGesture(editor)
    const arrows = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']
    const down = (e: KeyboardEvent) => {
      if (marqueeHeld.current) marqueeTapCommand.current = null
      if (document.querySelector('.editor-shell[data-sketch-assets]')) return
      if (e.key === 'Shift') setPenShift(true)
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.getModifierState?.('AltGraph')) { nudge.finish(); return }
      if (e.key === 'Escape' && !drag.current && editor.state.sketchFadeEdit &&
          !shortcutTargetOwnsKeyboard(e.target)) {
        e.preventDefault()
        editor.set({ sketchFadeEdit: undefined })
        return
      }
      if (e.key === 'Escape' && editor.liveArrangement) {
        if (!shortcutTargetOwnsKeyboard(e.target)) e.preventDefault()
        editor.setLiveArrangement(null)
        return
      }
      if (shortcutTargetOwnsKeyboard(e.target)) { nudge.finish(); return }
      if (e.target === host.current && e.key === '/' && !e.altKey && !e.ctrlKey && !e.metaKey &&
          !e.repeat && openCursorChat()) { e.preventDefault(); return }
      if (e.code === 'KeyD' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !e.repeat &&
          interfacePreference.getSnapshot().uiMode === 'figma') {
        if (drag.current || pencil.current || penRef.current || editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) return
        e.preventDefault()
        if (!figmaDevMode()) cancelComponentPlacement(editor)
        setFigmaDevMode(!figmaDevMode())
        return
      }
      if ((e.key === ' ' || e.code === 'Space') && !e.repeat && !e.metaKey && !e.ctrlKey && !e.shiftKey && cursorPoint.current) {
        const readout = measureReadoutRef.current
        const text = readoutAtPoint(readout.lines, readout.pills, cursorPoint.current, readout.zoom)
        // Option+Space enters or switches keyboard selection. It repeats a
        // value only after pick select is already active.
        if (text && (!e.altKey || keyboardBox.current?.mode === 'pick')) {
          e.preventDefault()
          setMeasureAnnounce(text)
          setAnnounceNonce(nonce => nonce + 1)
          return
        }
      }
      if (e.key === 'Escape' && cancelComponentPlacement(editor)) { e.preventDefault(); return }
      if (handleKeyboardBox.current(e)) return
      if (figmaDevMode() && interfacePreference.getSnapshot().uiMode === 'figma' && !shortcutTargetOwnsKeyboard(e.target)) {
        if ((e.target === host.current || e.target === window) && e.code === 'Space' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          space.current = true
          setSpaceHeld(true)
          e.preventDefault()
        } else if ((e.target === host.current || e.target === window) && e.key === 'Escape' && !drag.current) {
          if (!e.repeat) editor.select([])
          e.preventDefault()
        }
        // Space/Escape are owned above. Zoom, hand, command search and other
        // canvas chords must keep working while inspecting a dev-mode frame.
      }
      if (nudge.active && e.key === 'Escape') { e.preventDefault(); if (!e.repeat) nudge.finish(true); return }
      if (nudge.active && !arrows.includes(e.key) && !['Shift', 'Alt', 'Control', 'Meta'].includes(e.key)) nudge.finish()
      if(e.key==='Escape')cancelToolActivation(editor)
      const mode = interfacePreference.getSnapshot().uiMode
      const shortcutContext = { profile: shortcutProfileForUiMode(mode), platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode: mode, figmaDraw: mode === 'figma' && figmaDrawMode() }
      if (e.key === 'Escape' && rotationShortcut.current && !drag.current) {
        e.preventDefault()
        setRotationShortcut(false)
        return
      }
      if (rotateSelectionShortcutEvent(e, shortcutContext)) {
        e.preventDefault()
        if (e.repeat || rotationShortcut.current) return
        const selection = editor.state.selection
        const readOnly = canvasLayerFeedback(editor.state.doc, editor.state.page, selection, editor.parentMap()).readOnly
        if (!drag.current && !pencil.current && !penRef.current && !editor.interactionActive && !editor.state.busy &&
            editor.state.tool === 'select' && selection.length > 0 && !readOnly && !editor.selectionSplitsLocked() &&
            !selection.some(id => editor.state.doc.nodes[id]?.kind === 'section') && commitPendingEdits(editor)) setRotationShortcut(true)
        return
      }
      if (shortcutContext.uiMode === 'sketch' && (e.key === '~' || e.key === '§') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (editor.state.busy || editor.interactionActive || drag.current || pencil.current ||
            penRef.current || ownsTextEntry(textEntryOwner.current)) return
        e.preventDefault()
        if (e.repeat || temporaryZoomKey.current !== null) return
        const width = host.current?.clientWidth || sizeRef.current.width
        const height = host.current?.clientHeight || sizeRef.current.height
        const point = editor.pointerScreen
        const anchor = point && point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height
          ? point : { x: width / 2, y: height / 2 }
        if (editor.beginTemporaryZoom(anchor)) temporaryZoomKey.current = e.code || e.key
        return
      }
      const shortcut = resolveEditorShortcut(editor, e, shortcutContext)
      if (shortcut?.command === 'keyboard-box-select') {
        const canvas = host.current
        if (!canvas || e.target !== canvas || e.repeat || drag.current || penRef.current || pencil.current || space.current ||
            ownsTextEntry(textEntryOwner.current) || editor.interactionActive || editor.state.busy) return
        const size = { width: canvas.clientWidth || sizeRef.current.width, height: canvas.clientHeight || sizeRef.current.height }
        if (size.width <= 0 || size.height <= 0) return
        e.preventDefault()
        const point = keyboardPlacementPoint(editor.effectiveView(), size)
        keyboardBox.current = { point, page: editor.state.page, session: editor.sessionGeneration, original: [...editor.state.selection], mode: 'box' }
        setKeyboardMark({ point })
        recordShortcutUse(shortcut)
        return
      }
      if (e.key === 'Escape' && shortcutReferenceOpen()) {
        e.preventDefault()
        if (!e.repeat) closeShortcutReference()
        return
      }
      if (e.key === 'Escape' && !e.repeat && !drag.current && gradientCanvasEdit()) endGradientCanvasEdit()
      if (shortcut?.command === 'open-shortcut-reference') {
        void dispatchEditorShortcut(editor, e, shortcutContext)
        return
      }
      if (shortcut?.command === 'select-parent') {
        // This is selection navigation. A live pen or vector edit owns input
        // and must not be committed just by pressing Backslash.
        if (e.target === host.current && !drag.current && !penRef.current && !pencil.current &&
            !ownsTextEntry(textEntryOwner.current) && editor.state.tool !== 'vector')
          void dispatchEditorShortcut(editor, e, shortcutContext)
        return
      }
      if (e.repeat && !shortcut?.repeat && !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)) { if (shortcut) e.preventDefault(); return }
      if(['Alt','Meta','Control'].includes(e.key)) {
        setMeasureKeys({alt:e.altKey,deep:deepSelectChord(e,shortcutPlatform()),text:e.altKey&&e.ctrlKey})
        if (e.altKey) setCursor(cursorPoint.current)
      }
      if (penRef.current || editor.state.tool === 'pen') rememberPenKeys(e.shiftKey, e.altKey)
      if (['Shift', 'Alt', 'Control', 'Meta'].includes(e.key) && replayDragModifiers(e)) return
      if(utility.active() && e.key!=='Escape'){e.preventDefault();return}
      // macOS Option can turn the digit into a symbol in KeyboardEvent.key.
      if (shortcutContext.uiMode === 'sketch' && shortcutContext.platform === 'mac' &&
          editor.state.tool === 'vector' && e.target === host.current && /^Digit[1-4]$/.test(e.code) &&
          e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !drag.current &&
          !editor.state.busy && !editor.interactionActive && !ownsTextEntry(textEntryOwner.current)) {
        e.preventDefault()
        if (commitPendingEdits(editor)) {
          editor.set({ sketchPointSnap: SKETCH_POINT_SNAP_STEPS[Number(e.code.slice(-1)) - 1] })
        }
        return
      }
      const curveMode = /^[1-4]$/.test(e.key) ? SKETCH_CURVE_MODES[Number(e.key) - 1] : undefined
      if (curveMode && shortcutContext.uiMode === 'sketch' && editor.state.tool === 'vector' &&
          !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault()
        if (!e.repeat) {
          const { editingVertices, editingVertex } = editor.state
          editSketchAnchors(editingVertices?.length ? editingVertices : editingVertex ? [editingVertex] : [], curveMode)
        }
        return
      }
      if (shortcutContext.uiMode === 'sketch' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
          /^[0-9=]$/.test(e.key) && !ownsTextEntry(textEntryOwner.current) &&
          !['vector', 'width', 'pen'].includes(editor.state.tool) && !penRef.current && !drag.current && !pencil.current &&
          !editor.state.busy && !editor.interactionActive) {
        const { doc, selection, version, page } = editor.state
        const target = gradientKeyboardTarget
        const currentStop = target && e.target === host.current && target.session === editor.sessionGeneration &&
          target.page === page && target.revision === version && selection.length === 1 && selection[0] === target.nodeId
          ? doc.nodes[target.nodeId]?.fills.find(fill => fill.id === target.paintId) : undefined
        if (target && currentStop) {
          e.preventDefault()
          if (!e.repeat) {
            const offset = sketchGradientStopOffset(currentStop.stops, target.index, e.key)
            if (offset !== undefined && offset !== currentStop.stops[target.index].offset) {
              let nextIndex = target.index
              editor.updateProperties([target.nodeId], node => {
                const fill = node.fills.find(fill => fill.id === target.paintId)
                const stop = fill?.stops[target.index]
                if (fill && stop) {
                  stop.offset = offset
                  fill.stops.sort((a, b) => a.offset - b.offset)
                  nextIndex = Math.max(0, fill.stops.indexOf(stop))
                }
              }, '调整渐变色标')
              setGradientKeyboardTarget({ ...target, index: nextIndex, revision: editor.state.version })
            }
          }
          return
        }
      }
      if (shortcut && (isSketchBooleanCommand(shortcut.command) || isAlignmentCommand(shortcut.command) || shortcut.command === 'tidy-selection')) {
        if (penRef.current || drag.current || pencil.current || editor.state.tool === 'vector') e.preventDefault()
        else void dispatchEditorShortcut(editor, e, shortcutContext)
        return
      }
      // A bare tap selects the Sketch Marquee tool. Holding the physical X
      // key also supports temporary marquee with Option or Shift held.
      if (shortcutContext.uiMode === 'sketch' && editor.state.tool !== 'vector' &&
          (e.code === 'KeyX' || e.key.toLowerCase() === 'x') &&
          !e.metaKey && !e.ctrlKey &&
          !drag.current && !pencil.current && !penRef.current && !editor.interactionActive && !editor.state.busy) {
        e.preventDefault()
        if (!marqueeHeld.current) {
          marqueeTapCommand.current = e.repeat || e.altKey ? null : e.shiftKey ? 'swap-fills-and-strokes' : 'set-tool-marquee'
        }
        marqueeHeld.current = true
        setMarqueeKeyHeld(true)
        return
      }
      if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && !e.metaKey && !e.ctrlKey && !e.altKey && e.target === host.current) {
        e.preventDefault()
        if (drag.current || pencil.current || editor.interactionActive || editor.state.busy) return
        const rect = host.current!.getBoundingClientRect(), view = editor.flushPendingView(), bounds = editor.selectionBounds()
        const center = bounds ? worldToScreen(view, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }) : { x: rect.width / 2, y: rect.height / 2 }
        const anchor = { x: Math.max(8, Math.min(center.x, rect.width - 8)), y: Math.max(8, Math.min(center.y, rect.height - 8)) }
        const parents = editor.parentMap()
        setContextMenu({ x: rect.left + anchor.x, y: rect.top + anchor.y, worldPoint: screenToWorld(view, anchor),
          origin: editor.state.selection.length ? 'canvas' : 'empty-canvas',
          candidates: editor.state.selection.map(id => ({ id, name: editor.state.doc.nodes[id].name, locked: !interactivePath(editor.state.doc, editor.state.page, id, false, parents).length })) })
        return
      }
      const mod = e.metaKey || e.ctrlKey
      if (shortcutContext.uiMode === 'sketch' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'KeyL' && !drag.current) {
        e.preventDefault()
        if (!e.repeat) editor.set({ showAuthoredLayout: !sketchLayoutShown(editor) })
        return
      }
      if (shortcutContext.uiMode === 'sketch' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'KeyM' && !drag.current) {
        e.preventDefault()
        if (!e.repeat) editor.set({ showOverview: !editor.state.showOverview })
        return
      }
      // View shortcuts must not commit an in-progress pen path.
      // Sketch shows the pixel grid with Control+X. Command+' is not that chord.
      if ((shortcut?.command === 'toggle-layout-guides' || shortcut?.command === 'toggle-pixel-grid' || shortcut?.command === 'toggle-pixel-preview' || shortcut?.command === 'toggle-pixel-snapping' || shortcut?.command === 'toggle-grid') && !drag.current && !pencil.current) {
        void dispatchEditorShortcut(editor, e, shortcutContext)
        return
      }
      if (!drag.current && rulersToggleEvent(e, shortcutContext)) {
        e.preventDefault()
        editor.set({ rulers: !editor.state.rulers })
        return
      }
      if(e.altKey&&!mod&&e.code==='KeyR'&&!drag.current&&editor.topSelection().length){e.preventDefault();setOrigin(origin.point,!origin.visible);return}
      const creation = drag.current
      if (creation?.kind === 'create' && creation.creationSeed) {
        if (['Shift', 'Alt'].includes(e.key)) {
          updateCreation(creation, { shift: e.shiftKey, alt: e.altKey })
          return
        }
        if (['polygon', 'star'].includes(creation.creationSeed.kind) && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault()
          creation.creationSeed.points = creationPointCount(creation.creationSeed.points, e.key === 'ArrowUp' ? 1 : -1)
          updateCreation(creation, creation.modifiers!)
          return
        }
        if (e.key !== 'Escape' && e.code !== 'Space') return
      }
      if ((drag.current || pencil.current) && !['Escape', 'Shift', 'Alt'].includes(e.key) && e.code !== 'Space' &&
          !(pencil.current && mod && e.key.toLowerCase() === 'z')) {
        e.preventDefault()
        return
      }
      if (pencil.current && mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        cancelPencil()
        return
      }
      if (e.code === 'Space' && !mod && (!e.altKey || drag.current?.kind === 'create')) {
        space.current = true
        if (!e.altKey) setSpaceHeld(true)
        // Space before the drag is the hand tool. Space after a shape drag
        // starts repositions that shape and, on release, skips parenting.
        if (!e.repeat && drag.current?.kind === 'create') {
          drag.current.spaceAnchor = { ...drag.current.start }
          drag.current.spacePointer = { ...(drag.current.pointer ?? drag.current.start) }
        }
        // Space during a marquee translates the rubber band by the pointer
        // delta while the button stays down. Releasing Space keeps the moved
        // origin and resumes resizing from there.
        if (!e.repeat && drag.current?.kind === 'marquee') {
          drag.current.spaceAnchor = { ...drag.current.start }
          drag.current.spacePointer = { ...(drag.current.pointer ?? drag.current.start) }
        }
        e.preventDefault()
      }
      if (e.key === 'Escape' && !drag.current && !pencil.current && !penRef.current && layerFindSnapshot()) {
        e.preventDefault()
        if (!e.repeat) closeLayerFind()
        return
      }
      if (e.key === 'Escape' && penRef.current?.network.edges.length && (!drag.current || (drag.current.kind === 'vertex' && !drag.current.node))) {
        e.preventDefault()
        // An open path stays on the pen. A closed path returns to the move tool.
        finishPen(penRef.current.closed ? 'select' : 'deselect')
        return
      }
      if (shortcut?.command === 'select-containing-symbol' && !drag.current && !pencil.current && !penRef.current) {
        void dispatchEditorShortcut(editor, e, shortcutContext)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        clearMouseCaptureRecovery()
        if (penRef.current?.network.edges.length) {
          cancelQueuedMove()
          marqueeHeld.current = false; setMarqueeKeyHeld(false)
          flushView()
          cancelPencil()
          setShapePreview(null)
          const cancelledDraft = drag.current
          editor.cancel()
          finishDragTrace(cancelledDraft, ActionOutcome.observed, ActionReason.none)
          drag.current = null
          setPanning(false)
          setRubber(null)
          clearMoveGuides()
          finishPen()
          return
        }
        cancelQueuedMove()
        pendingSourceDrag.current = null
        marqueeHeld.current = false; setMarqueeKeyHeld(false)
        if (editor.state.frameCrop && !drag.current) {
          editor.set({ frameCrop: null })
          return
        }
        if (mode === 'sketch' && editor.state.tool === 'vector' && !drag.current &&
            (editor.state.editingVertex || editor.state.editingVertices?.length) &&
            !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          editor.set({ editingVertex: null, editingVertices: [] })
          return
        }
        const cancelOnly = !!drag.current || !!pencil.current || !!penRef.current || editor.state.tool !== 'select'
          || blurEditActive.current
        flushView()
        cancelPencil()
        setShapePreview(null)
        if(drag.current?.kind==='pivot'&&drag.current.originalPivot)setOrigin(drag.current.originalPivot)
        const cancelledDraft = drag.current
        editor.cancel()
        if (blurEditActive.current) exitBlurEditor.current?.()
        finishDragTrace(cancelledDraft, ActionOutcome.cancelled, ActionReason.escape)
        if (cancelledDraft?.gestureCursor && host.current) host.current.style.cursor = ''
        drag.current = null
        if (cancelledDraft) { dropGestureFollow(); restoreGpuOverlays() }
        setActiveTransformKind(null)
        setPanning(false)
        setRubber(null)
        clearMoveGuides()
        setPen(null)
        penRef.current = null
        pendingEditsChanged(editor)
        editor.set({ tool: 'select', editingVertex: null })
        if (!cancelOnly && !(shortcutContext.uiMode === 'sketch' &&
            !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && editor.selectParent())) editor.clearSelection()
        editor.hoverLayer(null, 'canvas')
        // Restore last: select() publishes synchronously and may adopt a new
        // session or gesture. No old-owner cleanup may follow that notification.
        restoreCancelledMarqueeSelection(cancelledDraft)
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        if (shortcut?.command === 'edit-selection') {
          if (!e.repeat) void dispatchEditorCommand(editor, 'edit-selection')
          return
        }
        if (e.shiftKey) {
          if (penRef.current) finishPen()
          editor.set({ tool: 'select', editingVertex: null })
          editor.selectParent()
          return
        }
        if (editor.state.tool === 'vector') {
          editor.set({ tool: 'select', editingVertex: null })
          return
        }
        if (penRef.current) {
          finishPen()
          return
        }
        // Figma layout: an armed frame, shape, or text tool places one
        // click-sized object on Return, centered on the viewport. Lines and
        // the pen stay on the branches above and do not insert a new object.
        // Shift+Enter already selected the parent. Child entry and text or
        // vector edit still run when the move tool is active.
        const placeTool = editor.state.tool
        const placeTarget = e.target
        if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !drag.current && !pencil.current &&
            !editor.state.busy && !editor.interactionActive &&
            interfacePreference.getSnapshot().uiMode === 'figma' &&
            host.current && placeTarget instanceof Node && host.current.contains(placeTarget) &&
            keyboardPlacesTool(placeTool)) {
          const width = host.current.clientWidth || sizeRef.current.width
          const height = host.current.clientHeight || sizeRef.current.height
          if (width > 0 && height > 0) {
            const point = keyboardPlacementPoint(displayViewRef.current, { width, height },
              geometryReadyRef.current && (editor.state.snapPixels || placeTool === 'frame' || placeTool === 'section'))
            const placed = keyboardPlacedNode(placeTool, point, false, seedForTool(placeTool))
            if (placed.kind === 'text' && geometryReadyRef.current) {
              // Point text hugs its glyphs. Center the resolved box before
              // hit-testing the destination frame and publishing one edit.
              const metrics = kernelTextLayout(placed)
              placed.width = Math.max(0.01, metrics.width)
              placed.height = Math.max(0.01, metrics.height)
              placed.transform[4] = point.x - placed.width / 2
              placed.transform[5] = point.y - placed.height / 2
            }
            const pageId = editor.state.page
            const result = editor.change(`创建${placed.name}`, document => {
              insertKeyboardPlacedNode(document, pageId, placed)
            }, [placed.id])
            if (result?.status === 'committed') {
              rememberCreatedPrimitive(placed)
              if (placed.kind === 'frame') rememberFigmaFrameSize(editor, placed.id)
              if (placed.kind === 'text') setTextEdit(placed.id)
              if (!creationToolStaysArmed(placeTool)) editor.set({ tool: 'select' })
            }
            return
          }
        }
        if (editor.selectChildren()) return
        if (editor.state.selection.length === 1) {
          const selected = editor.state.doc.nodes[editor.state.selection[0]]
          const top = editor.topSelection()
          // Text and containers are handled above. A plain rectangle, ellipse,
          // polygon, star, line, or network path enters the existing outline
          // overlay. Enter and Escape do not write the document; the first
          // anchor edit is the one undo back to the original shape.
          if (enterKeyEditsText(selected, !top.includes(selected.id))) setTextEdit(selected.id)
          else if (enterKeyEditsOutline(editor.state.selection, top, selected) ||
              mode==='sketch' && top.includes(selected.id) && editableInstancePath(editor.state.doc,selected))
            editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] })
        }
        return
      }
      const tabTarget = e.target
      const allowsSiblingTab =
        !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') && (
          tabTarget === host.current ||
          tabTarget === document.body ||
          tabTarget === document.documentElement ||
          (tabTarget instanceof Element &&
            !tabTarget.closest('input, textarea, select, button, a[href], summary, [contenteditable], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"]') &&
            !!tabTarget.closest('.layer-row'))
        )
      if (e.key === 'Tab' && !mod && !e.altKey && allowsSiblingTab) {
        const hasSelection = editor.state.selection.length > 0
        // Figma starts Tab on the first visible, unlocked layer of the page.
        if (!hasSelection && ((mode !== 'figma' && mode !== 'sketch') || editor.state.tool !== 'select' ||
            drag.current || editor.state.busy)) return
        if (penRef.current) { e.preventDefault(); finishPen(); return }
        if (mode === 'sketch' && editor.state.tool === 'vector' && editor.state.selection.length === 1) {
          e.preventDefault()
          if (drag.current || editor.interactionActive || editor.state.busy) return
          const layer = editor.state.doc.nodes[editor.state.selection[0]]
          const points = layer && editablePointNetwork(layer, true).vertices
          if (!points?.length) return
          const index = points.findIndex(v => v.id === editor.state.editingVertex)
          const step = e.shiftKey ? -1 : 1
          const next = index < 0 ? (e.shiftKey ? points.length - 1 : 0) : (index + step + points.length) % points.length
          editor.set({ editingVertex: points[next].id, editingVertices: [points[next].id] })
          return
        }
        if (editor.selectSibling(e.shiftKey ? -1 : 1) || hasSelection) e.preventDefault()
        return
      }
      if (penRef.current && mod && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        const next = popPenPoint(penRef.current)
        if (!next.network.vertices.length) { penRef.current = null; setPen(null) }
        else { penRef.current = next; setPen(next) }
        if (drag.current?.kind === 'vertex' && !drag.current.node) drag.current = null
        pendingEditsChanged(editor)
        return
      }
      // Open command search before any pen commit. The chord itself must not edit the document.
      if (shortcut?.command === 'open-command-search' || shortcut?.command === 'open-quick-insert' || shortcut?.command === 'open-layer-find') {
        // textEntryOwner is current; this listener is not rebound on each text-edit render.
        if (shortcut.command === 'open-layer-find' && ownsTextEntry(textEntryOwner.current)) return
        e.preventDefault()
        if (!e.repeat && !editor.interactionActive && !drag.current && !pencil.current) {
          if (mode === 'figma') recordShortcutUse(shortcut)
          if (shortcut.command === 'open-command-search') requestCommandSearch(e.target)
          else if (shortcut.command === 'open-quick-insert') requestCommandSearch(e.target, 'components')
          else requestLayerFind(e.target)
        }
        return
      }
      if (penRef.current && !['Shift', 'Alt', 'Control', 'Meta'].includes(e.key) && e.code !== 'Space') finishPen()
      if (!editor.state.selection.length && !mod && !e.altKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault()
        if (editor.state.busy || editor.interactionActive) return
        const amount = mode === 'figma' && e.shiftKey ? 100 : 10, direction = mode === 'figma' ? -1 : 1
        const view = editor.flushPendingView()
        const dx = (e.key === 'ArrowLeft' ? -amount : e.key === 'ArrowRight' ? amount : 0) * direction
        const dy = (e.key === 'ArrowUp' ? -amount : e.key === 'ArrowDown' ? amount : 0) * direction
        editor.setViewFromCommand({ ...view, x: view.x + dx, y: view.y + dy })
        return
      }
      if (shortcut && isDimensionNudgeCommand(shortcut.command)) {
        const preserveFrameContents = !!shortcut.preserveFrameContents
        if (preserveFrameContents && !canResizeKeepingContents(editor, shortcut.command)) return
        e.preventDefault()
        if (['select', 'scale'].includes(editor.state.tool) && editor.topSelection().length) {
          if (mode === 'figma' && !e.repeat) recordShortcutUse(shortcut)
          const command = shortcut.command
          nudge.step(e, preserveFrameContents && editableFrameCrop(editor) ? '裁切画框' : '键盘调整图层尺寸',
            () => nudgeSelectionDimensions(editor, command, true, preserveFrameContents))
        }
        return
      }
      if (shortcut?.command === 'select-all' && mode === 'figma' && editor.state.tool === 'vector' && editor.state.selection.length === 1) {
        const anchors = selectAllVectorAnchors(editor.state.doc.nodes[editor.state.selection[0]])
        if (anchors) {
          e.preventDefault()
          if (editor.state.busy || editor.interactionActive) return
          editor.set({ editingVertex: anchors[0], editingVertices: anchors })
          return
        }
      }
      if (shortcut && !(shortcut.command === 'delete' && editor.state.tool === 'vector' && editor.state.editingVertex)) {
        if (shortcut.command.startsWith('set-tool-') && ownsTextEntry(textEntryOwner.current)) return
        if (shortcut.command === 'set-tool-zoom' && !e.repeat && editor.state.tool !== 'zoom' &&
            !drag.current && !pencil.current && !penRef.current && !editor.state.busy && !editor.interactionActive) {
          zoomToolHold.current = { code: e.code || e.key, previousTool: editor.state.tool, used: false, session: editor.sessionGeneration }
        }
        nudge.finish()
        void dispatchEditorShortcut(editor, e, shortcutContext)
        return
      }
      if (!mod && !e.altKey && !e.shiftKey && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault()
        if (editor.state.tool === 'vector' && editor.state.editingVertex) {
          if (mode === 'sketch' && deleteSketchInteriorAnchor(editor)) return
          const vertices = new Set(editor.state.editingVertices?.length?editor.state.editingVertices:[editor.state.editingVertex])
          const selected = editor.state.selection.length === 1 ? editor.state.doc.nodes[editor.state.selection[0]] : undefined
          const anchors = selectAllVectorAnchors(selected, uiMode === 'sketch')
          const removesEveryVertex = !!anchors && anchors.length > 0 && anchors.every(vertex => vertices.has(vertex))
          // Removing every anchor leaves no editable geometry. Delete the layer
          // in one step instead of committing a zero-vertex ghost vector.
          if (removesEveryVertex) {
            editor.set({ editingVertex: null, editingVertices: [] })
            void dispatchEditorCommand(editor, 'delete')
            return
          }
          editor.update(
            editor.state.selection,
            (n) => {
              const network = n.network ?? editablePointNetwork(n, uiMode === 'sketch')
              network.vertices = network.vertices.filter(p => !vertices.has(p.id))
              network.edges = network.edges.filter(e => !vertices.has(e.from) && !vertices.has(e.to))
              pruneCurveModes(network)
              if (network.filledFaces) {
                const edges = new Set(network.edges.map(edge => edge.id))
                network.filledFaces = network.filledFaces.filter(face => face.every(id => edges.has(id)))
              }
              if (!n.network) Object.assign(n, pointNetworkPatch(n, network))
            },
            '删除矢量节点',
          )
          editor.set({ editingVertex: null, editingVertices:[] })
        } else void dispatchEditorCommand(editor, 'delete')
      } else if (!mod && !e.altKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault()
        if (editor.state.busy || (editor.interactionActive && !nudge.active)) return
        const preference = nudgePreference.getSnapshot(), amount = e.shiftKey ? preference.big : preference.small
        const crop = editor.state.frameCrop
        if (crop && editableFrameCrop(editor) === crop) {
          nudge.step(e, '移动画框边界', () => {
            const doc = editor.state.doc
            const dx = e.key === 'ArrowLeft' ? -amount : e.key === 'ArrowRight' ? amount : 0
            const dy = e.key === 'ArrowUp' ? -amount : e.key === 'ArrowDown' ? amount : 0
            const parent = worldMatrix(doc, editor.parentMap(doc).get(crop)!)
            const transform = multiply(inverse(parent), multiply(translate(dx, dy), worldMatrix(doc, crop)))
            editor.change('移动画框边界', draft => {
              for (const [id, patch] of Object.entries(frameCropPatches(doc, crop, { transform }))) Object.assign(draft.nodes[id], patch)
            })
          })
        } else if (editor.state.tool === 'vector' && editor.state.editingVertex) {
          const vertices=editor.state.editingVertices?.length?editor.state.editingVertices:[editor.state.editingVertex]
          nudge.step(e, '微移矢量节点', () => editor.update(editor.topSelection(), n => {
            const inv = inverse(worldMatrix(editor.state.doc, n.id))
            const dx = e.key === 'ArrowLeft' ? -amount : e.key === 'ArrowRight' ? amount : 0
            const dy = e.key === 'ArrowUp' ? -amount : e.key === 'ArrowDown' ? amount : 0
            const delta = { x: inv[0] * dx + inv[2] * dy, y: inv[1] * dx + inv[3] * dy }
            if (n.network) n.network = translateVertices(n.network, vertices, delta)
            else {
              const network = translateVertices(editablePointNetwork(n, uiMode === 'sketch'), vertices, delta)
              Object.assign(n, pointNetworkPatch(n, network))
            }
          }, '微移矢量节点'))
        } else if (editor.selectionSplitsLocked()) {
          // A mixed locked selection stays put so unlocked layers do not leave the locked ones behind.
        } else if (editor.topSelection().length) {
          const stackMove = sketchStackArrowPlan(editor, e.key, e.shiftKey)
          if (stackMove) {
            if (stackMove.size) {
              const label = mode === 'sketch' ? '调整层叠顺序' : '调整自动布局顺序'
              nudge.step(e, label, () => editor.change(label, draft => {
                for (const [id, children] of stackMove) draft.nodes[id].children = children
              }))
            }
            return
          }
          nudge.step(e, '微移图层', () => editor.transformSelection(
            translate(
              e.key === 'ArrowLeft' ? -amount : e.key === 'ArrowRight' ? amount : 0,
              e.key === 'ArrowUp' ? -amount : e.key === 'ArrowDown' ? amount : 0,
            ),
            '微移图层',
          ))
        }
      }
    }
    const up = (e: KeyboardEvent) => {
      if (temporaryZoomKey.current === (e.code || e.key)) {
        e.preventDefault()
        releaseTemporaryZoom()
        return
      }
      if (zoomToolHold.current && zoomToolHold.current.code === (e.code || e.key)) {
        releaseZoomToolHold()
      }
      if (e.key === 'Shift') setPenShift(false)
      nudge.release(e.key)
      if (e.code === 'KeyX' || e.key.toLowerCase() === 'x') {
        const tapCommand = marqueeHeld.current ? marqueeTapCommand.current : null
        marqueeHeld.current = false
        marqueeTapCommand.current = null
        setMarqueeKeyHeld(false)
        if (tapCommand && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229 &&
            !e.altKey && !e.ctrlKey && !e.metaKey && (!e.shiftKey || tapCommand === 'swap-fills-and-strokes') &&
            !shortcutTargetOwnsKeyboard(e.target) && interfacePreference.getSnapshot().uiMode === 'sketch' &&
            !drag.current && !editor.state.busy && !editor.interactionActive) void dispatchEditorCommand(editor, tapCommand)
      }
      if(['Alt','Meta','Control'].includes(e.key))setMeasureKeys({alt:e.altKey,deep:deepSelectChord(e,shortcutPlatform()),text:e.altKey&&e.ctrlKey&&!e.getModifierState('AltGraph')})
      if (penRef.current || editor.state.tool === 'pen') rememberPenKeys(e.shiftKey, e.altKey)
      if (['Shift', 'Alt', 'Control', 'Meta'].includes(e.key) && replayDragModifiers(e)) return
      if (e.code === 'Space') {
        space.current = false
        setSpaceHeld(false)
        if (drag.current?.kind === 'create' || drag.current?.kind === 'marquee') {
          drag.current.spaceAnchor = undefined
          drag.current.spacePointer = undefined
        }
      }
      if (drag.current?.kind === 'create' && ['Shift', 'Alt'].includes(e.key))
        updateCreation(drag.current, { shift: e.shiftKey, alt: e.altKey })
    }
    const blur = () => {
      clearMouseCaptureRecovery()
      closeKeyboardBox()
      releaseTemporaryZoom()
      releaseZoomToolHold()
      setRotationShortcut(false)
      editor.setLiveArrangement(null)
      desktopPet.stopNavigation()
      nudge.finish()
      cancelQueuedMove()
      wheelModifiers.reset()
      setMeasureKeys({alt:false,deep:false,text:false})
      setPenShift(false)
      // A window that lost focus reports no pointer releases: forget every
      // contact so the next finger draws instead of pairing with a phantom.
      touchContacts.current?.clear(); pinch.current = null; penContact.current = null; penPriority.current?.reset()
      if(drag.current?.kind==='pivot'&&drag.current.originalPivot)setOrigin(drag.current.originalPivot)
      flushView()
      cancelPencil()
      setShapePreview(null)
      space.current = false
      marqueeHeld.current = false; setMarqueeKeyHeld(false)
      setSpaceHeld(false); setPanning(false)
      editor.cancel()
      finishDragTrace(drag.current, ActionOutcome.cancelled, ActionReason.sessionEnd)
      if (drag.current?.gestureCursor && host.current) host.current.style.cursor = ''
      drag.current = null
      setRubber(null)
      hoverPoint.current = null
      setGradientKeyboardTarget(null)
      editor.hoverLayer(null, 'canvas')
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    const releaseMarquee = () => { marqueeHeld.current = false; setMarqueeKeyHeld(false) }
    const visibility = () => {
      if (!document.hidden) return
      wheelModifiers.reset()
      // A hidden window reports no releases; drop every finger contact so the
      // next touch draws instead of pairing with a phantom.
      touchContacts.current?.clear(); pinch.current = null; penContact.current = null
      if (recoveringMouseCapture.current && drag.current) cancelCapturedDrag(drag.current, ActionReason.sessionEnd)
      closeKeyboardBox(); releaseTemporaryZoom(); releaseMarquee(); nudge.finish()
    }
    const focus = (e: FocusEvent) => {
      if (e.target !== host.current) { closeKeyboardBox(); nudge.finish(); setGradientKeyboardTarget(null) }
      if (shortcutTargetOwnsKeyboard(e.target)) { releaseTemporaryZoom(); releaseMarquee() }
    }
    const pointer = () => { nudge.finish() }
    const unsubscribeNudge = nudgePreference.subscribe(() => { nudge.finish() })
    let layout = interfacePreference.getSnapshot().uiMode
    const unsubscribeLayout = interfacePreference.subscribe(() => {
      const next = interfacePreference.getSnapshot().uiMode
      if (layout === next) return
      layout = next
      nudge.finish()
      if (layout !== 'sketch') releaseMarquee()
    })
    document.addEventListener('visibilitychange', visibility)
    document.addEventListener('focusin', focus)
    window.addEventListener('pointerdown', pointer, true)
    return () => {
      nudge.dispose()
      unsubscribeNudge()
      window.removeEventListener('pointerdown', pointer, true)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('focusin', focus)
      unsubscribeLayout()
    }
  }, [editor, gradientKeyboardTarget, openCursorChat])
  useEffect(() => {
    const el = host.current!
    const wheelGesture=new WheelCameraGesture()
    let wheelScope=''
    const wheel = (e: WheelEvent) => {
      if (pencil.current || (drag.current && drag.current.kind !== 'pan')) {
        e.preventDefault()
        return
      }
      if ((e.target as HTMLElement).closest('.canvas-controls')) return
      e.preventDefault()
      hoverPoint.current = { x: e.clientX, y: e.clientY }
      suspendNavigationHover()
      // Coalesced base: wheel deltas are incremental, so accumulate against
      // the pending write instead of the last committed editor view.
      const v = pendingBase()
      // A native Chromium pinch synthesizes ctrlKey without a physical Ctrl
      // keydown. Track keyboard modifiers separately so Ctrl/⌘+wheel keeps
      // its mouse-wheel step instead of being magnified as a pinch.
      const pinch = isNativePinch(e, wheelModifiers.at(e.timeStamp))
      const wheelSize = { width: el.clientWidth, height: el.clientHeight }
      const scope=`${editor.sessionGeneration}/${editor.state.page}`
      if(scope!==wheelScope){wheelGesture.reset();wheelScope=scope}
      const anchor = screenPoint(e)
      const next = wheelGesture.update(v, e, wheelSize, anchor, editor.state.scrollWheelZoom, pinch)
      if (drag.current?.kind === 'pan') {
        const d = drag.current
        // Retain the pointer displacement already consumed by this gesture.
        d.view = { ...next, x: d.view.x + (next.x - v.x), y: d.view.y + (next.y - v.y) }
      }
      if(next.zoom!==v.zoom){
        overviewAnchor.current={x:(anchor.x-v.x)/v.zoom,y:(anchor.y-v.y)/v.zoom}
      }
      if (nativeSource && next.zoom !== v.zoom) sourceWheel.current = {token:nativeSource.token, view:next}
      recordNavigationInput(editor, e, wheelSize, next, pinch)
      scheduleView(next)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    const modifiers = (e: KeyboardEvent) => wheelModifiers.record(e)
    window.addEventListener('keydown', modifiers, true)
    window.addEventListener('keyup', modifiers, true)
    return () => {
      el.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', modifiers, true)
      window.removeEventListener('keyup', modifiers, true)
    }
  }, [editor,nativeSource,presentedSignal])
  const fitViewImpl = useRef<(onlySelection?: boolean) => void>(() => {})
  fitViewImpl.current = (onlySelection = false) => {
    if (pencil.current || drag.current) return
    flushView()
    if(nativeSource||openingSource){editor.set({view:fitBounds((openingSource||nativeSource)!.bounds,size)});return}
    fitEditorCamera(editor, size, onlySelection, uiMode)
  }
  const fitView = useCallback((onlySelection = false) => { fitViewImpl.current(onlySelection) }, [])
  const interceptGuideRef = useRef<(e: React.PointerEvent) => boolean>(() => false)
  const interceptGuide = useCallback((e: React.PointerEvent) => interceptGuideRef.current(e), [])
  function creationPointer(d: Drag, p: Point) {
    if (space.current && d.spaceAnchor && d.spacePointer)
      d.start = translateCreationAnchor(d.spaceAnchor, d.spacePointer, p)
    d.pointer = p
  }
  function editSketchAnchors(vertices: readonly string[], mode?: CurveMode, expectedLayer?: string) {
    if (!vertices.length || !commitCurveModeAllowed()) return
    const { page, selection } = editor.state
    const id = selection[0], session = editor.sessionGeneration
    if (selection.length !== 1 || (expectedLayer !== undefined && id !== expectedLayer) ||
        editor.topSelection()[0] !== id || !commitPendingEdits(editor) ||
        editor.sessionGeneration !== session || editor.state.page !== page || editor.state.selection.length !== 1 ||
        editor.topSelection()[0] !== id || !commitCurveModeAllowed()) return
    try {
      const network = editablePointNetwork(editor.state.doc.nodes[id], true)
      if (changeCurveModes(network, vertices, mode))
        editor.update([id], node => Object.assign(node, pointNetworkPatch(node, network)), '修改矢量锚点类型')
    } catch (error) {
      editor.notify(String(error))
    }
  }
  function commitCurveModeAllowed() {
    return interfacePreference.getSnapshot().uiMode === 'sketch' && editor.state.tool === 'vector' &&
      !editor.state.busy && !editor.interactionActive && !drag.current && !pencil.current && !penRef.current
  }
  function updateCreation(d: Drag, modifiers: { shift: boolean; alt: boolean }, commit = false) {
    if (!d.creationSeed || !d.pointer) return
    d.modifiers = modifiers
    // Both the exact kernel preview and the committed object use this same
    // geometry. An in-progress drawing never enters the saved document.
    const result = resolveShapeCreation(d.creationSeed, {
      anchor: d.start, pointer: d.pointer, screenDistance: d.screenDistance || 0,
      ...modifiers, snap: editor.state.snapPixels || ['frame', 'section'].includes(d.creationSeed.kind),
      clickSize: uiMode === 'sketch' && (d.creationTool === 'frame' || d.creationTool === 'graphic' || d.creationTool === 'section')
        ? sketchSizes.current[d.creationTool] : d.figmaFrameClick?.size,
    })
    d.creationClick = result.click
    if (!commit && result.click) {
      setShapePreview(null)
      setRubber(null)
      return result.node
    }
    if (uiMode === 'sketch' && d.creationTool === 'frame') {
      result.node.name = locale === 'en' ? 'Frame' : '画框'
      if (result.click) result.node.clip = false
    }
    if (d.creationTool === 'hotspot') {
      const box = result.click && d.hotspotBounds ? d.hotspotBounds : result.bounds
      result.node.name = '热点'
      result.node.width = Math.max(.01, box.width)
      result.node.height = Math.max(.01, box.height)
      result.node.transform = [1, 0, 0, 1, box.x, box.y]
      setRubber(box)
    } else {
      setShapePreview(result.node)
      setRubber(result.bounds)
    }
    return result.node
  }
  /** Event clock shared with PenPriority. Synthetic events may omit timeStamp. */
  function pointerTime(e: { timeStamp?: number }) {
    const at = e.timeStamp
    return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : performance.now()
  }
  /** Palm/stylus ownership of the pointer stream. A true result means the
   * gesture layer consumed this pointerdown; it must not start a stroke/drag.
   * A pen is never consumed: the caller retires a palm stroke or drag first. */
  function gesturePointerDown(e: React.PointerEvent): boolean {
    const family = pointerKind(e.pointerType), at = pointerTime(e)
    if (family === 'pen') {
      penContact.current = e.pointerId
      const priority = (penPriority.current ??= new PenPriority())
      priority.note('pen', at)
      // The stylus always wins over an accidental palm contact: drop the
      // touch-owned stroke or drag instead of letting it block the pen.
      if (pointerKind(pencil.current?.pointerType) === 'touch') cancelPencil(true, ActionReason.superseded)
      const owner = drag.current
      if (owner && touchContacts.current?.has(owner.pointerId)) cancelCapturedDrag(owner, ActionReason.superseded)
      if (pinch.current) {
        flushView()
        pinch.current = null
      }
      touchContacts.current?.clear()
      return false
    }
    if (family !== 'touch') return false
    const contacts = (touchContacts.current ??= new TouchContacts())
    contacts.add(e.pointerId, screenPoint(e))
    const decision = decidePointerDown({
      pointerType: e.pointerType,
      isPrimary: e.isPrimary,
      hasOwner: !!(pencil.current || drag.current),
      touchCount: contacts.count(),
      penActive: penPriority.current?.active(at) ?? false,
      penContact: penContact.current !== null,
    })
    if (decision.action === 'stroke' || decision.action === 'ignore') return false
    e.preventDefault()
    // A second contact is a viewport gesture. Extra fingers keep the running
    // gesture; they are tracked only so their release cannot end it early.
    if (decision.action === 'pinch') { if (!pinch.current) beginPinch(contacts); return true }
    actionTrace.event(CanvasAction.pointer, ActionSource.pointer, ActionOutcome.blocked,
      decision.reason === 'palm' ? ActionReason.superseded : ActionReason.wrongOwner)
    return true
  }
  function beginPinch(contacts: TouchContacts) {
    // A pinch owns the camera. Neither a half-drawn finger stroke nor a palm
    // drag may commit from it; a mouse stroke is left to the mouse.
    if (pointerKind(pencil.current?.pointerType) === 'touch') cancelPencil(true, ActionReason.superseded)
    const owner = drag.current
    if (owner && contacts.has(owner.pointerId)) cancelCapturedDrag(owner, ActionReason.superseded)
    flushView()
    const pair = contacts.pair(), ids = contacts.ids()
    if (!pair || !ids) return
    pinch.current = { ids, from: pair, base: pendingBase() }
    for (const pointerId of ids) {
      try { host.current?.setPointerCapture(pointerId) }
      catch { /* A contact that has ended is cleaned up by its up or cancel event. */ }
    }
  }
  /** Returns true when this finger move drove the pinch camera. */
  function gesturePointerMove(e: React.PointerEvent): boolean {
    const contacts = touchContacts.current
    if (!contacts?.has(e.pointerId)) return false
    contacts.move(e.pointerId, screenPoint(e))
    const gesture = pinch.current
    if (!gesture || !gesture.ids.includes(e.pointerId)) return false
    const pair = contacts.pair()
    if (!pair) return false
    const next = pinchCamera(gesture.base, gesture.from, pair)
    if (next.zoom !== editor.effectiveView().zoom) {
      const anchor = pairCentroid(pair)
      overviewAnchor.current = { x: (anchor.x - next.x) / next.zoom, y: (anchor.y - next.y) / next.zoom }
    }
    scheduleView(next)
    return true
  }
  /** Remove a finger contact. A pinch that loses one of its pair continues with
   * the remaining fingers from their current positions, and ends once fewer
   * than two are down. */
  function gesturePointerEnd(pointerId: number): boolean {
    const contacts = touchContacts.current
    if (penContact.current === pointerId) {
      penContact.current = null
      contacts?.clear()
      return false
    }
    if (!contacts?.has(pointerId)) return false
    contacts.remove(pointerId)
    const gesture = pinch.current
    if (!gesture || !gesture.ids.includes(pointerId)) return false
    flushView()
    const pair = contacts.pair(), ids = contacts.ids()
    pinch.current = pair && ids ? { ids, from: pair, base: pendingBase() } : null
    return true
  }
  function start(
    e: React.PointerEvent,
    kind?: Drag['kind'],
    handle?: number,
    nodeId?: string,
    vertex?: string,
    edgeId?: string,
    control?: 'c1' | 'c2',
  ) {
    // React portals bubble through Canvas even when their DOM lives in a
    // sidebar. Only physical canvas targets can adopt the displayed camera.
    const target = e.target as Element
    if (!host.current?.contains(target) || target.closest('button,input,select,textarea,[contenteditable="true"],.canvas-controls,.canvas-scrollbars,.pencil-controls,.rich-text-editor')) return
    if (gradientKeyboardTarget) setGradientKeyboardTarget(null)
    if ((kind === 'resize' || kind === 'rotate') && state.tool === 'select' &&
        smallSelectionInterior(selectionCorners, displayViewRef.current.zoom,
          screenToWorld(displayViewRef.current, screenPoint(e)))) kind = 'move'
    if (kind !== 'resize' && kind !== 'vertex') handleTap.current = null
    if (textEdit) {
      actionTrace.event(CanvasAction.pointer, ActionSource.pointer, ActionOutcome.blocked, ActionReason.editingText)
      host.current?.focus({ preventScroll: true })
      return
    }
    if (e.button === 0 && e.ctrlKey && !rotationShortcut.current && /Mac|iPhone|iPad/.test(navigator.platform)) return
    const navigation = e.button === 1 || space.current || editor.state.tool === 'hand'
    if ((!navigation && (editor.state.busy || !geometryReady)) || (e.button !== 0 && e.button !== 1)) {
      actionTrace.event(CanvasAction.pointer, ActionSource.pointer, ActionOutcome.blocked, editor.state.busy ? ActionReason.busy : !geometryReady ? ActionReason.notReady : ActionReason.unsupported)
      return
    }
    // A pen is never blocked for being non-primary: on touch devices the first
    // finger owns the primary slot, and the stylus must still start its stroke.
    if (pencil.current || drag.current || (!e.isPrimary && pointerKind(e.pointerType) !== 'pen')) { actionTrace.event(CanvasAction.pointer, ActionSource.pointer, ActionOutcome.blocked, ActionReason.wrongOwner); return }
    if (kind && !displayedSnapshot) { actionTrace.event(CanvasAction.pointer, ActionSource.pointer, ActionOutcome.blocked, ActionReason.notReady); return }
    if (nodeId && !editor.topSelection().includes(nodeId)) { actionTrace.event(CanvasAction.pointer, ActionSource.pointer, ActionOutcome.blocked, editor.state.doc.nodes[nodeId]?.locked ? ActionReason.locked : ActionReason.noTarget); return }
    e.preventDefault()
    host.current!.focus({ preventScroll: true })
    if ((nativeSource || openingSource) && !kind && !navigation && e.button === 0 && editor.state.tool !== 'zoom') {
      cancelQueuedMove()
      const capturedView = editor.flushPendingView()
      const screen = screenPoint(e)
      const p = screenToWorld(capturedView, screen)
      if (onInteractSourcePoint) {
        sourceTransitionFromEpoch.current = editor.sessionGeneration
        const hitItem = pickSourceMaterial?.(p)
        if (hitItem) {
          try { host.current!.setPointerCapture(e.pointerId) } catch { /* synthetic events may lack active pointer id */ }
          const dx = hitItem.placed.x - hitItem.source.x
          const dy = hitItem.placed.y - hitItem.source.y
          pendingSourceDrag.current = {
            pointerId: e.pointerId,
            startScreen: screen,
            lastScreen: screen,
            startLocalWorld: { x: p.x - dx, y: p.y - dy },
            lastEvent: e,
            moved: false,
          }
        } else {
          pendingSourceDrag.current = null
        }
        onInteractSourcePoint(p, {
          deep: deepSelectChord(e, shortcutPlatform()) || editor.state.tool === 'vector',
          additive: e.shiftKey || editor.state.tool === 'multiselect',
          viewportSize: size,
        })
        return
      }
      onSelectSourcePoint?.(p)
      return
    }
    // A pending revision must not drop the next gesture. Creation uses the
    // displayed camera; selection uses the displayed snapshot and live IDs.
    // A different page/session is a separate loading boundary, never a target.
    if (!displayedSnapshot && !((nativeSource || openingSource) && editor.state.tool === 'zoom') && editor.state.tool !== 'hand' && !space.current && e.button !== 1) return
    const devReviewTool = ['annotate', 'comments', 'measure'].includes(editor.state.tool)
    if (devInspect && !navigation && !devReviewTool) {
      if (!kind && displayedSnapshot && e.button === 0) {
        const hit = displayedHoverHit(screenToWorld(displayViewRef.current, screenPoint(e)), true)
        const ids = editor.state.selection
        editor.select(e.shiftKey && hit ? (ids.includes(hit) ? ids.filter(id => id !== hit) : [...ids, hit]) : hit ? [hit] : [])
      }
      return
    }
    if (uiMode === 'figma' && !kind && !navigation && e.button === 0) {
      const component = takeComponentPlacement(editor)
      if (component) {
        const owner = { session: editor.sessionGeneration, document: editor.state.doc.id, page: editor.state.page }
        const point = screenToWorld(displayViewRef.current, screenPoint(e))
        if (commitPendingEdits(editor) && owner.session === editor.sessionGeneration &&
            owner.document === editor.state.doc.id && owner.page === editor.state.page &&
            editor.state.doc.nodes[component]?.component) editor.insertComponent(component, point)
        return
      }
    }
    // Handles stop propagation and bypass the host's pointerdown handler.
    // Retire the hover frame before its ownership is replaced by this drag.
    cancelQueuedMove()
    if (heldGpuRelease.current) restoreGpuOverlays()
    host.current!.setPointerCapture(e.pointerId)
    actionTrace.event(CanvasAction.grab, ActionSource.pointer, ActionOutcome.observed, ActionReason.none, { modifiers: modifierBits(e), lockedCount: actionTrace.enabled ? editor.state.selection.filter(id => editor.state.doc.nodes[id]?.locked).length : 0 })
    const capturedView = { ...displayViewRef.current }
    const screen = screenPoint(e),
      p = screenToWorld(capturedView, screen),
      s = editor.state
    if (rotationShortcut.current) {
      if (!kind && e.button === 0 && !space.current && s.tool === 'select' && editor.topSelection().length > 0 &&
          !pointInContours(p, [selectionCorners])) kind = 'rotate'
      setRotationShortcut(false)
    }
    if (!navigation && uiMode === 'sketch' && s.tool === 'select' && e.button === 0 &&
        !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !selectionFeedback.readOnly &&
        (!kind || kind === 'resize' || kind === 'rotate') && s.selection.length === 1 && displayedSnapshot) {
      const id = s.selection[0], document = displayedSnapshot.document
      const node = document.nodes[id], entry = displayedScene?.entry(id)
      if (entry && node && ['line', 'arrow', 'vector'].includes(node.kind) &&
          node.strokes.some(stroke => stroke.visible && stroke.paint.visible && stroke.width > 0)) {
        const corners = selectionMemberCorners(document, id, entry.matrix)
        if (corners && lineSelectionBody(corners, capturedView.zoom, p) &&
            kernelHitWorld(node, p, entry.matrix, capturedView.zoom, 0)) kind = 'move'
      }
    }
    if (navigation) {
      // Navigation needs no selection bounds, hierarchy walk or editable
      // snapshot. Keep it responsive while geometry/refinement is pending.
      drag.current = { pointerId: e.pointerId, pointerButton: e.button === 1 ? 1 : 0, session: editor.sessionGeneration, page: s.page,
        kind: 'pan', sourceTap:!!onSelectSourcePoint && e.button===0 && !space.current, start: p, screen, view: editor.flushPendingView(), ids: [], matrices: {}, box: emptyBox, originSelection: s.selection }
      beginDragTrace(drag.current, e)
      setPanning(true); editor.hoverLayer(null, 'canvas')
      return
    }
    if (!kind && s.tool === 'vector' && e.button === 0 && !space.current && !e.metaKey && !e.ctrlKey &&
        (e.altKey || isVectorBranchArmed(editor))) {
      const nodeId = s.selection.length === 1 ? s.selection[0] : null
      const vertexId = s.editingVertex
      if (nodeId && vertexId && commitVectorBranch(editor, nodeId, vertexId, vectorPlacementPoint(p), uiMode === 'sketch')) {
        if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId)
        return
      }
    }
    // Deliberately no camera pull-back: when the displayed camera lags the
    // committed one (refinement in flight), overwriting state.view with the
    // displayed camera silently rolled back the user's zoom. Gestures work in
    // displayed space; the surface catches the committed camera up on its own.
    if (!space.current && e.button===0 && !kind && utility.start(e,p,capturedView.zoom)) { if(!utility.active()&&host.current?.hasPointerCapture(e.pointerId))host.current.releasePointerCapture(e.pointerId); return }
    if (['pencil', 'brush', 'marker', 'washi-tape'].includes(s.tool) && !space.current && e.button === 0 && !kind) {
      const tool = s.tool as FreehandTool
      if (e.metaKey || e.ctrlKey) {
        const hit = displayedHit(p, true)
        const stroke = hit && displayedSnapshot?.document.nodes[hit]?.strokes.find(stroke => stroke.paint.visible)
        if (stroke && stroke.paint.kind === 'solid' && /^#[0-9a-f]{6}$/i.test(stroke.paint.color)) {
          const width = Math.max(0.5, Math.min(200, stroke.width))
          if (tool === 'pencil' && uiMode === 'sketch') {
            editor.set({ pencil: { ...s.pencil, width, color: stroke.paint.color, cap: stroke.cap, join: stroke.join } })
            editor.notify('已取样描边颜色、宽度、端点与连接')
          } else {
            editor.set({ [tool]: { ...s[tool], width, color: stroke.paint.color } })
            editor.notify('已取样描边颜色与宽度')
          }
        } else editor.notify('请点击带有纯色描边的图层取样')
        return
      }
      const rect = host.current!.getBoundingClientRect(),
        view = { ...displayViewRef.current }
      const map = (event: { clientX: number; clientY: number }) =>
        screenToWorld(view, { x: event.clientX - rect.left, y: event.clientY - rect.top })
      const input = new PencilInput(e.pointerId, s[tool].pressure)
      input.append([e.nativeEvent], map)
      editor.begin(tool === 'pencil' ? '绘制铅笔路径' : '绘制画笔路径')
      const settings = tool === 'brush' && uiMode === 'figma' ? { ...s[tool] } : brushPreviewSettings({ ...s[tool] })
      pencil.current = { actionToken: actionTrace.begin(CanvasAction.create, ActionSource.pointer, {routeSupported:true,geometrySupported:false}), actionRevision:editor.state.version, input, map, id: uid(), settings, tool, uiMode, zoom: view.zoom, pointerType: e.pointerType || '', session:editor.sessionGeneration, page:s.page }
      pencilFrame.current = requestAnimationFrame(pencilPreviewFrame)
      return
    }
    if (s.tool === 'pen' && !space.current && e.button === 0 && !kind) {
      let draft = penRef.current
      if (draft?.closed) {
        finishPen('select')
        return
      }
      const continuingDraft = !!draft
      const selectedNode = s.selection.length === 1 ? s.doc.nodes[s.selection[0]] : null
      const penEditable = !!selectedNode && ['line', 'vector', 'rectangle', 'ellipse', 'polygon', 'star'].includes(selectedNode.kind)
      if (!draft && penEditable && editor.topSelection().includes(selectedNode.id)) {
        try {
          const network = editablePointNetwork(selectedNode)
          const probe = apply(inverse(worldMatrix(s.doc, selectedNode.id)), vectorPointSnaps(s.snapPixels, e.ctrlKey, s.view.zoom) ? kernelSnapPoint(p) : p)
          const shown = displayedSnapshot?.document.nodes[selectedNode.id]
          const shownVertex = shown?.network && displayedSnapshot
            ? presentedPenVertex(network, shown.network, worldMatrix(displayedSnapshot.document, selectedNode.id), p, zoom) : undefined
          if (shownVertex || penHitsNetwork(network, probe, PEN_HIT_PX / zoom))
            draft = { session: editor.sessionGeneration, page: s.page, id: selectedNode.id, network, last: null, first: null }
        } catch { /* A shape that cannot be edited yet starts a new path. */ }
      }
      if (!draft)
        draft = { session: editor.sessionGeneration, page: s.page, network: { vertices: [], edges: [], fillRule: 'evenodd' }, last: null, first: null }
      const liveMatrix = draft.id ? worldMatrix(s.doc, draft.id) : identity()
      let worldPoint = p
      if (e.shiftKey && draft.last) {
        const from = draft.network.vertices.find(vertex => vertex.id === draft.last)
        if (from) worldPoint = constrainToAngles(apply(liveMatrix, from), p)
      } else if (vectorPointSnaps(s.snapPixels, e.ctrlKey, s.view.zoom)) worldPoint = kernelSnapPoint(p)
      let local = draft.id ? apply(inverse(liveMatrix), worldPoint) : worldPoint
      if (!continuingDraft && draft.id && displayedSnapshot?.document.nodes[draft.id]?.network) {
        const shownVertex = presentedPenVertex(draft.network, displayedSnapshot.document.nodes[draft.id].network!, worldMatrix(displayedSnapshot.document, draft.id), worldPoint, zoom)
        if (shownVertex) local = { x: shownVertex.x, y: shownVertex.y }
      }
      const placed = penPointerDown(draft, local, e.altKey, PEN_HIT_PX / zoom)
      if (placed.healed && draft.id) {
        const source = editor.state.doc.nodes[draft.id]
        if (source && !placed.draft.network.edges.length) editor.removeNodes([draft.id], '删除矢量节点')
        else if (source) editor.update([draft.id], (n) => {
          n.kind = 'vector'
          n.network = structuredClone(placed.draft.network)
          delete n.vectorGeometry
          delete n.arc
          delete n.cornerRadius
        }, '删除并愈合节点')
        penRef.current = null
        setPen(null)
        pendingEditsChanged(editor)
        return
      }
      const next: Pen = { ...draft, ...placed.draft }
      setPen(next)
      penRef.current = next
      pendingEditsChanged(editor)
      if (!placed.dragVertex) {
        if (next.closed) finishPen('select')
        return
      }
      drag.current = {
        pointerId: e.pointerId,
        session: editor.sessionGeneration, page: s.page,
        kind: 'vertex',
        start: local,
        screen,
        view: capturedView,
        ids: [],
        matrices: {},
        box: emptyBox,
        vertex: placed.dragVertex,
        originSelection: [],
      }
      beginDragTrace(drag.current, e)
      return
    }
    if (!kind && s.tool === 'select' && (figmaPrototype || sketchInteraction) && e.button === 0 && !space.current) {
      const link = hitPrototypeLink(links, p, zoom)
      if (link) {
        if (hitPrototypeHead(link, p, zoom)) {
          setSelectedLinkId(null)
          jumpToNode(editor, link.targetId, size)
        } else {
          editor.select([link.sourceId])
          setSelectedLinkId(link.id)
        }
        if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId)
        return
      }
      if (selectedLinkId) setSelectedLinkId(null)
    }
    if (e.button === 0 && !space.current && !kind && s.tool === 'crop') {
      const top = editor.topSelection()
      const target = top.length === 1 ? editor.state.doc.nodes[top[0]] : null
      if (!target || !target.fills.some((f) => f.kind === 'image' && f.visible && f.image)) {
        editor.notify('裁切需要选中一个包含图片填充的图层')
        return
      }
      if (target.network) {
        editor.notify('矢量图层请先转换为矩形图片后再裁切')
        return
      }
      drag.current = {
        pointerId: e.pointerId,
        session: editor.sessionGeneration, page: s.page,
        kind: 'crop',
        start: p,
        screen,
        view: capturedView,
        ids: [target.id],
        matrices: { [target.id]: worldMatrix(editor.state.doc, target.id) },
        box: emptyBox,
        node: structuredClone(target),
        originSelection: s.selection,
      }
      beginDragTrace(drag.current, e)
      setCropRect(null)
      return
    }
    let dragKind = kind === 'resize' && s.tool === 'scale' ? 'scale' as const : kind || 'move',
      ids = editor.topSelection()
    const moveFromAnywhere = !kind && uiMode === 'sketch' && shortcutPlatform() === 'mac' &&
      s.tool === 'select' && e.altKey && e.metaKey && ids.length > 0 && selected.length > 0 && !selectionFeedback.readOnly
    let clickSelection: string[] | null = null
    let alignmentReferenceClick: string | undefined
    let frameTitleHitId: string | undefined
    let containerMarquee = false
    let containerMarqueeHit: string | null = null
    let marqueeFrameScope: string | undefined
    if (e.button === 1 || space.current || s.tool === 'hand') { dragKind = 'pan'; setPanning(true); editor.hoverLayer(null, 'canvas') }
    else if (kind === 'marquee') {
      ids = []
      if (s.tool === 'marquee') {
        const pick = getDisplayedIndex()
        if (!pick) return
        const title = frameTitleHit(s.doc, s.page, target.closest('[data-frame-title]')?.getAttribute('data-frame-title'))
        const hit = title ?? displayedHit(p, true)
        editor.select(sketchMarqueeClick(s.doc, s.page, s.selection, hit, pick, e.shiftKey, editor.parentMap(s.doc)))
        if (editor.state.doc !== s.doc || editor.state.page !== s.page) return
      }
      setRubber({ ...p, width: 0, height: 0 })
    }
    else if(!kind&&s.tool==='zoom'){
      dragKind='zoom'
      if (zoomToolHold.current && zoomToolHold.current.session === editor.sessionGeneration) zoomToolHold.current.used = true
      setRubber(e.altKey ? null : {...p,width:0,height:0})
    }
    else if (!kind && !['select', 'multiselect', 'scale', 'vector', 'width', 'shape-builder'].includes(s.tool)) {
      dragKind = 'create'
      ids = []
      setRubber({ ...p, width: 0, height: 0 })
    } else if (!kind && !moveFromAnywhere) {
      const titleId = ['select','multiselect','scale'].includes(s.tool)
        ? target.closest('[data-frame-title]')?.getAttribute('data-frame-title') : null
      const title = frameTitleHit(s.doc,s.page,titleId)
      if(titleId&&!title){host.current?.releasePointerCapture(e.pointerId);return}
      frameTitleHitId = title ?? undefined
      const deepChord = deepSelectChord(e, shortcutPlatform()) || s.tool === 'vector'
      const hit = title || displayedHoverHit(p, deepChord)
      // Figma: ⌘/Ctrl-drag from a frame's own fill starts a marquee over its
      // children instead of moving the frame. Deep hit only yields a container
      // here when no deeper child owns the point; a plain ⌘-click still selects
      // the frame on pointerdown. Sketch reaches the same forced marquee.
      containerMarquee = !title && deepChord &&
        (s.tool === 'select' || s.tool === 'multiselect') && !!hit &&
        (s.doc.nodes[hit]?.kind === 'frame' || s.doc.nodes[hit]?.kind === 'section')
      if (containerMarquee) containerMarqueeHit = hit
      const selectedNode = s.selection.length === 1 && ids.length === 1 ? s.doc.nodes[ids[0]] : null
      const intentOptions = { inside: pointInContours(p, [selectionCorners]), deep: deepChord,
        additive: e.shiftKey || s.tool === 'multiselect',
        readOnly: selectionFeedback.readOnly || !['select', 'scale'].includes(s.tool) }
      const hitNode = hit ? s.doc.nodes[hit] : null
      const sectionIntent = uiMode === 'sketch' && selectedNode?.kind === 'section'
      const groupIntent = sectionIntent
        ? !title && !hit && intentOptions.inside && !intentOptions.readOnly && !deepChord &&
            !intentOptions.additive && !sectionFillsView(selectedNode.id)
          ? { selection: [selectedNode.id], clickSelection: [] } : null
        : selectedOwnedDragIntent(selectedNode, hit, hitNode?.kind ?? null, selectionCorners, p, capturedView.zoom, intentOptions) ||
        selectedGroupDragIntent(selectedNode, hit, intentOptions) ||
        selectedChildDragIntent(selectedNode, hit, selected.find(entry => entry.id === selectedNode?.id)?.ancestors || [], intentOptions)
      const containerHit=hit&&selected.length>1&&selected.every(entry=>entry.ancestors.includes(hit))
      const insideUnion = sharedOutline ? pointInContours(p, [selectionCorners]) : contains(selectionBox, p)
      const gap = (!hit||containerHit) && ids.length>1 && !e.metaKey && !e.ctrlKey && ['select','scale'].includes(s.tool) && insideUnion
      // An unselected top-level Figma frame's empty fill is a selection
      // background: dragging it selects its children instead of moving the
      // board. Once the frame itself is selected, the same drag moves it.
      const frameBackgroundMarquee = !groupIntent && !gap && !title && !deepChord && uiMode === 'figma' &&
        (s.tool === 'select' || s.tool === 'multiselect' || s.tool === 'scale') && !!hit &&
        (s.doc.nodes[hit]?.kind === 'frame' || s.doc.nodes[hit]?.kind === 'section') &&
        editor.parentMap(s.doc).get(hit) === s.page && !s.selection.includes(hit)
      if (frameBackgroundMarquee) marqueeFrameScope = hit ?? undefined
      let clickHit = hit
      if (!title && hit && e.shiftKey && !deepChord && uiMode === 'figma' &&
          (s.tool === 'select' || s.tool === 'multiselect' || s.tool === 'scale')) {
        const parents = editor.parentMap(s.doc)
        if (selectionHasMatchingLayers(s.doc, s.selection, parents)) {
          const leaf = displayedHoverHit(p, true)
          if (leaf && leaf !== hit) clickHit = shiftMatchingClickTarget(s.doc, s.page, s.selection, hit, leaf, parents)
        }
      }
      const family = clickHit && (e.shiftKey || s.tool === 'multiselect')
        ? selectionFamilyIds(s.doc, clickHit, editor.parentMap(s.doc)) : undefined
      const intent = groupIntent || selectionPointerDown(s.selection, gap?null:clickHit, e.shiftKey || s.tool==='multiselect',!!gap,family)
      const selectionChanged = actionTrace.enabled && (s.selection.length !== intent.selection.length || s.selection.some((id, i) => id !== intent.selection[i]))
      if (actionTrace.enabled) actionTrace.event(CanvasAction.hitTest, ActionSource.pointer, ActionOutcome.observed, ActionReason.none, {
        hitCount: hit ? 1 : 0, hitDepth: hit ? currentScene.entry(hit)?.ancestors.length || 0 : 0,
        modifiers: modifierBits(e), lockedCount: hit && s.doc.nodes[hit]?.locked ? 1 : 0,
      })
      editor.select(intent.selection)
      actionTrace.event(CanvasAction.selection, ActionSource.pointer, selectionChanged ? ActionOutcome.observed : ActionOutcome.unchanged, ActionReason.none, {
        selectionBefore: s.selection.length, selectionAfter: editor.state.selection.length, selectionChanged,
        resolvedCommittedComparison: editor.state.selection.length === intent.selection.length && editor.state.selection.every((id,i) => id === intent.selection[i]) ? 1 : 2,
      })
      clickSelection = intent.clickSelection
      if (uiMode === 'sketch' && s.tool === 'select' && ids.length > 1 &&
          clickSelection?.length === 1 && clickSelection[0] === hit && ids.includes(clickSelection[0]) &&
          !selectionFeedback.readOnly && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey)
        alignmentReferenceClick = clickSelection[0]
      if (hit || groupIntent || (gap&&!e.shiftKey)) {
        ids = editor.topSelection()
        if (containerMarquee || frameBackgroundMarquee) {
          dragKind = 'marquee'
          ids = []
          setRubber({ ...p, width: 0, height: 0 })
        }
      } else {
        dragKind = 'marquee'
        setRubber({ ...p, width: 0, height: 0 })
      }
    }
    if (['move', 'resize', 'scale', 'rotate'].includes(dragKind) && editor.selectionSplitsLocked()) {
      if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId)
      return
    }
    const sourceDocument=editor.state.doc,sourceParents=editor.parentMap(sourceDocument)
    const sourceEntries=sourceDocument===state.doc?entries:scene(sourceDocument,s.page)
    const matrices = Object.fromEntries(ids.map((id) => [id, worldMatrix(sourceDocument, id,sourceParents)]))
    const currentBox = ids.length === 0 ? emptyBox
      : sourceEntries === entries
        ? unionBounds(ids.map(id => currentScene.entry(id)?.bounds).filter((b): b is Bounds => !!b))
        : (() => {
            const selectedIds = new Set(ids)
            return unionBounds(sourceEntries.filter((v) => selectedIds.has(v.id)).map((v) => v.bounds))
          })()
    const hotspotTarget = dragKind === 'create' && s.tool === 'hotspot' ? displayedHit(p, true) : null
    const hotspotBounds = hotspotTarget ? currentScene.entry(hotspotTarget)?.bounds : undefined
    const explicitCrop = s.frameCrop && ids.length === 1 && ids[0] === s.frameCrop &&
      (dragKind === 'resize' || dragKind === 'move')
    const commandCrop = dragKind === 'resize' && uiMode === 'sketch' && shortcutPlatform() === 'mac' &&
      ids.length === 1 && sourceDocument.nodes[ids[0]]?.kind === 'frame'
    const croppable = explicitCrop || commandCrop ? editableFrameCrop(editor) : undefined
    const orientDrag = ['resize', 'scale', 'rotate'].includes(dragKind)
    const dragIds = orientDrag && ids.length === selected.length ? new Set(ids) : undefined
    const sameSelection = dragIds && selected.every(entry => dragIds.has(entry.id))
    const dragBasis = sameSelection && ids.length === 1 && canOrient ? matrices[ids[0]]
      : sameSelection && ids.length > 1 && sharedOutline ? sharedOutline.basis : undefined
    const dragLocal = sameSelection && ids.length === 1 && canOrient ? localSelection || undefined
      : sameSelection && ids.length > 1 && sharedOutline ? sharedOutline.box : undefined
    drag.current = {
      pointerId: e.pointerId,
      session: editor.sessionGeneration, page: s.page,
      kind: dragKind,
      moveFromAnywhere,
      cropFrame: explicitCrop ? croppable : undefined,
      commandCropFrame: commandCrop ? croppable ?? null : undefined,
      creationTool: s.tool,
      start: p,
      screen,
      view: dragKind === 'pan' ? editor.flushPendingView() : capturedView,
      ids,
      originalIds: [...ids], sourceDocument, sourceParents, sourceEntries,
      parentMatrices: Object.fromEntries(ids.map(id=>[id,worldMatrix(sourceDocument,sourceParents.get(id)!,sourceParents)])),
      matrices,
      sizes: Object.fromEntries(
        ids.map((id) => {
          const n = editor.state.doc.nodes[id]
          return [
            id,
            {
              width: n.width,
              height: n.height,
              transform: [...n.transform] as Matrix,
              sizing: n.sizing,
              network: n.network,
            },
          ]
        }),
      ),
      box: currentBox,
      basis: dragBasis,
      localBox: dragLocal,
      handle,
      ...(['rotate','pivot'].includes(dragKind)?{rotationCenter:originWorld(),originalPivot:{...origin.point}}:{}),
      ...(dragKind === 'rotate' && ids.length > 1 && dragBasis ? { initialRotation: figmaRotationDegrees(dragBasis) } : {}),
      node: nodeId ? { ...structuredClone(s.doc.nodes[nodeId]), ...(['vertex', 'handle'].includes(dragKind) ? { network: editablePointNetwork(s.doc.nodes[nodeId], uiMode === 'sketch') } : {}) } : undefined,
      vertex,
      vertices:vertex?(s.editingVertices?.includes(vertex)?[...s.editingVertices]:e.shiftKey?[...new Set([...(s.editingVertices||[]),vertex])]:[vertex]):undefined,
      edge: edgeId,
      control,
      additive: e.shiftKey || s.tool==='multiselect',
      ...(dragKind === 'marquee' ? {
        sketchMarquee: uiMode === 'sketch',
        shiftMarquee: uiMode === 'figma' && e.shiftKey,
        // The figma ⌘ container marquee stays deep for the whole gesture.
        forcedMarquee: (kind === 'marquee' && s.tool !== 'marquee') || containerMarquee,
        // Sketch's forced marquee ignores its starting layer and reaches
        // nested content without requiring an additional deep-select chord.
        marqueeIgnoreId: kind === 'marquee' && s.tool !== 'marquee' ? displayedHit(p, true) : containerMarquee ? containerMarqueeHit : null,
        marqueeFrameScope,
      } : {}),
      originSelection: [...s.selection],
      clickSelection, moved: false,
      alignmentReferenceClick,
      frameTitleHitId,
      lastScreen: screen,
      lastModifiers: { shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey },
      ...(dragKind === 'move' && !moveFromAnywhere && ids.length === 1 && displayedSnapshot?.document.nodes[ids[0]] ? {
        layoutPointerOrigin: remapPointerAnchor(worldMatrix(displayedSnapshot.document, ids[0]), matrices[ids[0]], p),
      } : {}),
      ...(dragKind === 'marquee' ? { pickIndex: getDisplayedIndex() ?? undefined } : {}),
      ...(dragKind === 'create' ? {
        creationSeed: seedForTool(s.tool === 'hotspot' ? 'rectangle' : s.tool as ShapeCreationKind | 'graphic'),
        creationTool:s.tool, pointer: p, hotspotBounds,
        screenDistance: 0, modifiers: { shift: e.shiftKey, alt: e.altKey },
      } : {}),
    }
    beginDragTrace(drag.current, e)
    // Pointer capture retargets the pointer to the host, so the handle's own
    // SVG cursor stops applying. Keep the grabbed direction on the host.
    if (dragKind === 'rotate' || dragKind === 'resize' || dragKind === 'scale') {
      setActiveTransformKind(dragKind)
      const grabbed = handle ?? 0
      const cursor = dragKind === 'rotate' ? transformHandles[grabbed]?.rotateCursor
        : grabbed >= 4 ? transformHandles[grabbed - 4]?.edgeCursor : transformHandles[grabbed]?.resizeCursor
      if (cursor && host.current) {
        drag.current.gestureCursor = cursor
        host.current.style.cursor = cursor
        // Option is not a duplicate gesture on a transform handle.
        host.current.classList.remove('canvas-alt-duplicate')
      }
    }
    if (dragKind === 'create') {
      if (uiMode === 'figma' && s.tool === 'frame') {
        const parent = canvasDropFrame(s.doc, s.page, [], p)
        drag.current.figmaFrameClick = { parent, size: parent ? undefined : lastFigmaFrameSize(editor) }
      }
      editor.begin('绘制形状')
      // The click default (including its fill) is visible on pointerdown.
      // A later move past the threshold replaces it with the drag span.
      updateCreation(drag.current, { shift: e.shiftKey, alt: e.altKey })
    }
    if (['move', 'resize', 'scale', 'rotate', 'vertex', 'handle'].includes(dragKind))
      editor.begin(
        {
          move: '移动图层',
          resize: drag.current.cropFrame ? '裁切画框' : '缩放图层',
          scale: '等比缩放图层',
          rotate: '旋转图层',
          vertex: '移动矢量节点',
          handle: '调整贝塞尔曲线',
        }[dragKind as 'move'],
        dragKind === 'move' ? drag.current.originSelection : undefined,
      )
    if (vertex) editor.set({ editingVertex: vertex, editingVertices:drag.current?.vertices||[vertex] })
  }
  function startSpatialGesture(event: React.PointerEvent<SVGGElement>, handle: SpatialHandle) {
    if (space.current || editor.state.tool === 'hand' || event.button !== 0) return
    event.stopPropagation()
    if (editor.interactionActive || !spatialId || !spatialPlane || !spatialPivot ||
        editor.state.doc !== shownSpatialDocument || !commitPendingEdits(editor) ||
        editor.state.doc !== shownSpatialDocument) return
    start(event, 'parameter', undefined, spatialId)
    const gesture = drag.current
    if (gesture?.kind !== 'parameter' || gesture.node?.id !== spatialId) return
    gesture.spatial = { handle, plane: spatialPlane, pivot: spatialPivot }
    editor.begin(handle === 'origin' ? '移动 3D 原点' : '旋转 3D 图层')
  }
  function resizeArgs(d: Drag, e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean }, p: Point): Parameters<typeof resizeInBasis> | null {
    if (d.kind !== 'resize' && d.kind !== 'scale') return null
    const snapPixels = d.kind !== 'scale' && editor.state.snapPixels
    if (d.basis && d.localBox) {
      const n = editor.state.doc.nodes[d.ids[0]]
      if (!n) return null
      return [d.basis, d.localBox, d.start, p, d.handle || 0,
        d.kind === 'scale' || (!e.ctrlKey && ((d.ids.length === 1 && !!n.constrainProportions) || e.shiftKey)),
        e.altKey,
        // Control suspends object snap and the aspect lock. Layer and frame
        // pixel snapping still follows the preference.
        snapPixels, undefined, d.view.zoom]
    }
    return [[1, 0, 0, 1, d.box.x, d.box.y], { x: 0, y: 0, width: d.box.width, height: d.box.height },
      d.start, p, d.handle || 0,
      d.kind === 'scale' || (e.shiftKey && !e.ctrlKey), e.altKey,
      snapPixels, undefined, d.view.zoom]
  }
  /** Screen-space direction of the handle a resize gesture grabbed. Local
   * corner diagonals and edge normals turn with the live gesture matrix, so a
   * drag across the opposite edge mirrors the double arrow like Figma. */
  function transformCursorFor(d: Drag, transform: Matrix, p: Point): string {
    if (d.kind === 'rotate') {
      const center = d.rotationCenter
      const angle = center ? Math.atan2(p.y - center.y, p.x - center.x) * 180 / Math.PI : 0
      return transformCursor('rotate', angle + 90)
    }
    const handle = d.handle ?? 0
    const basis = d.basis && d.localBox ? d.basis : ([1, 0, 0, 1, d.box.x, d.box.y] as Matrix)
    const [dx, dy] = handle >= 4
      ? ([[1, 0], [0, 1], [-1, 0], [0, -1]] as const)[handle - 4] ?? [1, 0]
      : ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const)[handle] ?? [1, 1]
    // Baseline world direction of this local axis, then the gesture's turn.
    const worldX = basis[0] * dx + basis[2] * dy, worldY = basis[1] * dx + basis[3] * dy
    const liveX = transform[0] * worldX + transform[2] * worldY,
      liveY = transform[1] * worldX + transform[3] * worldY
    const angle = Math.atan2(liveY, liveX) * 180 / Math.PI
    return transformCursor('resize', handle >= 4 ? angle + 90 : angle)
  }
  /** The pointer-captured host paints the gesture cursor, not the SVG handle
   * that the capture retargeted away from. */
  function publishGestureCursor(d: Drag, transform: Matrix, p: Point) {
    if (!['rotate', 'resize', 'scale'].includes(d.kind)) return
    const cursor = transformCursorFor(d, transform, p)
    if (cursor === d.gestureCursor) return
    d.gestureCursor = cursor
    if (host.current) host.current.style.cursor = cursor
  }
  function publishRotation(d: Drag, transform: Matrix) {
    const parents = editor.parentMap()
    const textById: Record<string, string> = {}
    for (const id of d.ids) {
      const parent = d.parentMatrices?.[id] || worldMatrix(editor.state.doc, parents.get(id)!, parents)
      try {
        textById[id] = formatFigmaAngle(panelRotationDegrees(multiply(inverse(parent), multiply(transform, d.matrices[id])), uiMode))
      } catch { /* A singular parent keeps the previous readout. */ }
    }
    const values = Object.values(textById)
    const shared = values.length > 0 && values.every(value => value === values[0]) ? Number(values[0]) : undefined
    d.rotationDegrees = shared ?? d.rotationDegrees
    editor.setLiveRotation({ session: d.session, page: d.page, documentId: editor.state.doc.id, textById })
  }
  /** Panels read live X/Y/W/H from the same pointer-sampled patches the canvas
   * is previewing, so the fields never wait for the transaction to commit. */
  function publishLiveGeometry(d: Drag, patches: Record<string, Partial<DesignNode>>) {
    const values: Record<string, LiveGeometryPatch> = {}
    for (const id of d.ids) {
      const patch = patches[id]
      if (!patch) continue
      const value: LiveGeometryPatch = {}
      if (patch.transform) value.transform = patch.transform
      if (typeof patch.width === 'number') value.width = patch.width
      if (typeof patch.height === 'number') value.height = patch.height
      values[id] = value
    }
    editor.setLiveGeometry({ session: d.session, page: d.page, documentId: editor.state.doc.id, patches: values })
  }
  function ensureGuideIndex(d: Drag) {
    const spacing = d.kind === 'move'
    const peerOnly = uiMode === 'sketch'
    if (!guideIndex.current || guideIndex.current.drag !== d ||
        guideIndex.current.rulers !== editor.state.rulers || guideIndex.current.ids !== d.ids ||
        guideIndex.current.spacing !== spacing || guideIndex.current.peerOnly !== peerOnly) {
      releaseGuideIndex()
      const targetEntries = d.sourceEntries || entries, targetDocument = d.sourceDocument || editor.state.doc
      const { parent, siblings, spacingTargets, excluded } = smartGuideTargets(targetEntries, d.ids, d.originalIds, spacing, peerOnly)
      const dimensionTargets = peerOnly ? [...siblings] : undefined
      if (editor.state.rulers) {
        for (const guide of worldGuides(targetDocument, editor.state.page, targetEntries)) {
          if (excluded.has(guide.owner)) continue
          if (Math.abs(guide.to.x - guide.from.x) < 1e-9) siblings.push({ x: guide.from.x, y: Math.min(guide.from.y, guide.to.y), width: 0, height: Math.abs(guide.to.y - guide.from.y) })
          if (Math.abs(guide.to.y - guide.from.y) < 1e-9) siblings.push({ x: Math.min(guide.from.x, guide.to.x), y: guide.from.y, width: Math.abs(guide.to.x - guide.from.x), height: 0 })
        }
      }
      guideIndex.current = {
        drag: d, rulers: editor.state.rulers, ids: d.ids, spacing, peerOnly, dimensionTargets,
        index: createSmartGuidesIndex(parent, siblings, spacingTargets),
      }
    }
    return guideIndex.current?.index
  }
  function snappedResizeArgs(d: Drag, e: { ctrlKey: boolean }, args: Parameters<typeof resizeInBasis>): {
    args: Parameters<typeof resizeInBasis>
    guides: MoveGuides
  } {
    const unchanged = { args, guides: {} as MoveGuides }
    const axisAligned = resizeBasisIsAxisAligned(args[0])
    if (!editor.state.snap || e.ctrlKey || (!axisAligned && uiMode === 'sketch')) return unchanged
    const index = ensureGuideIndex(d)
    if (!index) return unchanged
    const dimensionTargets = uiMode === 'sketch' && d.kind === 'resize' && axisAligned
      ? guideIndex.current?.dimensionTargets
      : undefined
    const snapped = resizeSnapEnd(args[0], args[1], args[2], args[3], args[4], args[5], args[6], 6 / d.view.zoom,
      (moving, threshold) => index.snap(moving, threshold), dimensionTargets)
    if (!snapped.snapped.x && !snapped.snapped.y) return unchanged
    // An axis that met another object keeps that exact coordinate; the pixel
    // grid does not pull it away again.
    const showX = snapped.snapped.x, showY = snapped.snapped.y
    const final = resizeInBasis(args[0], args[1], args[2], snapped.end, args[4], args[5], args[6], false)
    const finalBounds = bounds(boxPoints(args[1]).map(point => apply(final, apply(args[0], point))))
    const placed = placedSmartGuides({
      dx: snapped.end.x - args[3].x, dy: snapped.end.y - args[3].y,
      guides: snapped.guides, targetSpans: snapped.targetSpans,
    }, finalBounds, { x: showX, y: showY })
    return {
      args: [args[0], args[1], args[2], snapped.end, args[4], args[5], args[6], args[7], {
        // A rotated world guide can depend on both local dimensions.
        x: axisAligned && !snapped.snapped.x, y: axisAligned && !snapped.snapped.y,
      }, args[9]],
      guides: snapped.dimensions?.length
        ? { ...placed, dimensions: snapped.dimensions.map(item => ({ ...item, box: finalBounds })) }
        : placed,
    }
  }
  function gestureVisualMatrix(d: Drag, e: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean }, p: Point, screen: Point): {
    matrix: Matrix; guides: MoveGuides; degrees?: number; resizeArgs?: Parameters<typeof resizeInBasis>
    snapChanged?: boolean; constraintEnabled?: boolean; constraintChanged?: boolean; intentResolvedComparison?: 1 | 2
  } | null {
    if (d.kind === 'rotate') {
      const center = d.rotationCenter || (d.basis && d.localBox
        ? apply(d.basis, { x: d.localBox.x + d.localBox.width / 2, y: d.localBox.y + d.localBox.height / 2 })
        : { x: d.box.x + d.box.width / 2, y: d.box.y + d.box.height / 2 })
      // The matrix follows the hand: y-down atan2 increase is clockwise.
      // The number is the local angle the inspector will store, not a second
      // world readout and not the negated historical selectionRotation text.
      const single = d.ids.length === 1 ? d.ids[0] : undefined
      const parent = single ? d.parentMatrices?.[single] : undefined
      const worldStart = single ? d.matrices[single] : undefined
      const snapLocal = e.shiftKey && !!parent && !!worldStart
      // A shared multi-selection orientation snaps like a single layer: to the
      // absolute 15° grid, not to a relative delta from zero.
      const rotation = selectionRotation(center, d.start, p, d.initialRotation ?? 0, e.shiftKey && !snapLocal)
      let matrix = rotation.matrix
      if (snapLocal) matrix = snapLocalClockwise(parent, worldStart, matrix, center)
      const samples = d.ids.flatMap(id => {
        const owner = d.parentMatrices?.[id], base = d.matrices[id]
        if (!owner || !base) return []
        const local = localClockwiseAfter(owner, base, matrix)
        return local === null ? [] : [local]
      })
      const cwDegrees = samples.length === d.ids.length && samples.every(value => Math.abs(value - samples[0]) < 1e-4)
        ? samples[0]
        : rotation.degrees
      return { matrix, guides: {}, degrees: panelRotationFromClockwise(cwDegrees, uiMode) }
    }
    if (d.kind === 'resize' || d.kind === 'scale') {
      const args = resizeArgs(d, e, p)
      if (!args) return null
      const snapped = snappedResizeArgs(d, e, args)
      return { matrix: resizeInBasis(...snapped.args), guides: snapped.guides, resizeArgs: snapped.args }
    }
    if (d.kind !== 'move' || !dragThresholdPassed(d.screen, screen, !!d.moved)) return null
    let dx = p.x - d.start.x, dy = p.y - d.start.y
    const horizontal = Math.abs(dx) > Math.abs(dy)
    const moveAxes = { x: !e.shiftKey || horizontal, y: !e.shiftKey || !horizontal }
    if (!moveAxes.x) dx = 0
    if (!moveAxes.y) dy = 0
    let guidedX = false, guidedY = false
    let snapResult: SmartSnapResult | undefined
    if (editor.state.snap && !e.ctrlKey) {
      const index = ensureGuideIndex(d)
      const snap: SmartSnapResult = index?.snap(
        { x: d.box.x + dx, y: d.box.y + dy, width: d.box.width, height: d.box.height }, 6 / d.view.zoom,
      ) ?? { dx: 0, dy: 0, guides: [null, null] }
      snapResult = snap
      guidedX = moveAxes.x && !!(snap.guides[0] || snap.gaps?.[0])
      guidedY = moveAxes.y && !!(snap.guides[1] || snap.gaps?.[1])
      if (guidedX) dx += snap.dx
      if (guidedY) dy += snap.dy
    }
    const snapped = snapMove(d.box, { x: dx, y: dy }, editor.state.snapPixels,
      { x: moveAxes.x && !guidedX, y: moveAxes.y && !guidedY }, d.view.zoom)
    return {
      matrix: translate(snapped.x, snapped.y),
      guides: placedSmartGuides(snapResult, { x: d.box.x + snapped.x, y: d.box.y + snapped.y, width: d.box.width, height: d.box.height },
        { x: moveAxes.x && snapped.x === dx, y: moveAxes.y && snapped.y === dy }, uiMode === 'sketch'),
      snapChanged: snapped.x !== dx || snapped.y !== dy || guidedX || guidedY,
      constraintEnabled: e.shiftKey,
      constraintChanged: !moveAxes.x && p.x !== d.start.x || !moveAxes.y && p.y !== d.start.y,
      intentResolvedComparison: snapped.x === p.x - d.start.x && snapped.y === p.y - d.start.y ? 1 : 2,
    }
  }
  function placeRotationComposite(d: Drag, matrix: Matrix, screen: Point, degrees?: number): boolean {
    if (outlines || d.rotationCompositePlan === null || d.duplicating || !host.current) return false
    if (gestureFollow.current && !isRotationCompositeLayer(gestureFollow.current)) return false
    const source = d.sourceDocument || state.doc
    const listed = d.sourceEntries || entries
    if (d.rotationCompositePlan === undefined) {
      const plan = rotationCompositePlan({
        document: source, pageId: state.page, ids: d.ids, entries: listed,
      })
      if (!plan) {
        d.rotationCompositePlan = null
        return false
      }
      d.rotationCompositePlan = plan
    }
    let layer = gestureFollow.current
    if (!layer) {
      const entryById = new Map(listed.map(entry => [entry.id, entry]))
      const memberCorners = d.ids.length > 1
        ? d.ids.flatMap(id => {
          const entry = entryById.get(id)
          const corners = entry ? selectionMemberCorners(source, id, entry.matrix) : null
          return corners ? [corners] : []
        })
        : undefined
      const mounted = mountRotationComposite(host.current, {
        plan: d.rotationCompositePlan,
        view: d.view,
        viewport: {
          width: host.current.clientWidth || size.width,
          height: host.current.clientHeight || size.height,
        },
        corners: selectionCorners,
        memberCorners,
        drawSelection: true,
        selectionColor,
        sizeLabel: uiMode === 'figma' ? selectionSizeLabel(localSelection, selectionBox, selected[0]?.matrix) : undefined,
        sizePillFill: selectionAccent,
        ids: d.ids,
        onRotationHint: updateRotationHint,
        onDestroy: () => {
          if (gestureFollow.current === mounted) gestureFollow.current = null
          noteSourceRotation(false)
          restoreGpuOverlays()
        },
      })
      if (!mounted) {
        d.rotationCompositePlan = null
        return false
      }
      gestureFollow.current = layer = mounted
      noteSourceRotation(true)
    }
    layer.place(matrix, screen, degrees)
    return true
  }
  function placeRotationSource(d: Drag, matrix: Matrix, screen: Point, degrees?: number) {
    if (outlines || d.renderRotationRaster || d.duplicating || !host.current) {
      dropGestureFollow()
      return
    }
    if (gestureFollow.current?.holding) dropGestureFollow()
    if (isRotationCompositeLayer(gestureFollow.current)) {
      gestureFollow.current.place(matrix, screen, degrees)
      return
    }
    const trySource = !d.rotationSourceRejected && d.ids.length === 1
    if (trySource) {
      const id = d.ids[0]
      const source = d.sourceDocument || state.doc
      const node = source.nodes[id]
      const world = d.matrices[id]
      const documentSpace = source.colorManagement?.documentSpace ?? 'srgb'
      const candidateBox = rotationSourceCandidateBox(
        node, world, documentSpace, state.grid, state.checkerboard, state.pixelPreview !== 0,
      )
      const page = source.pages.find(item => item.id === state.page)
      if (!candidateBox || !node || !world || !page) {
        d.rotationSourceRejected = true
      } else {
        const center = d.rotationCenter || { x: d.box.x + d.box.width / 2, y: d.box.y + d.box.height / 2 }
        let ancestors = d.rotationSourceAncestors
        let others = d.rotationSourceOthers
        if (!ancestors || !others) {
          const listed = d.sourceEntries || entries
          const self = listed.find(entry => entry.id === id)
          if (!self) {
            d.rotationSourceRejected = true
          } else {
            ancestors = []
            for (const ancestorId of self.ancestors) {
              const item = listed.find(entry => entry.id === ancestorId)
              const ancestor = source.nodes[ancestorId]
              if (!item || !ancestor) { d.rotationSourceRejected = true; ancestors = undefined; break }
              ancestors.push({ node: ancestor, matrix: item.matrix })
            }
            if (ancestors) {
              const moving = new Set(d.ids)
              const ancestorIds = new Set(ancestors.map(ancestor => ancestor.node.id))
              const maxCornerRadius = Math.max(
                Math.hypot(candidateBox.x - center.x, candidateBox.y - center.y),
                Math.hypot(candidateBox.x + candidateBox.width - center.x, candidateBox.y - center.y),
                Math.hypot(candidateBox.x - center.x, candidateBox.y + candidateBox.height - center.y),
                Math.hypot(candidateBox.x + candidateBox.width - center.x, candidateBox.y + candidateBox.height - center.y),
              ) + 2
              const minX = center.x - maxCornerRadius, maxX = center.x + maxCornerRadius
              const minY = center.y - maxCornerRadius, maxY = center.y + maxCornerRadius
              others = []
              for (let i = 0; i < listed.length; i++) {
                const entry = listed[i]
                if (entry.id === id || ancestorIds.has(entry.id) || entry.ancestors.some(ancestor => moving.has(ancestor))) continue
                const b = entry.bounds
                if (b.x + b.width < minX || b.x > maxX || b.y + b.height < minY || b.y > maxY) continue
                others.push(b)
              }
              d.rotationSourceAncestors = ancestors
              d.rotationSourceOthers = others
            }
          }
        }
        if (!d.rotationSourceRejected && ancestors && others) {
          const parent = ancestors.at(-1)?.node ?? null
          const plan = rotationSourcePlan({
            node, world, others, center, degrees: degrees ?? 0, pageBackground: page.background, parent, ancestors,
            nodes: source.nodes,
            documentSpace,
            grid: state.grid, checkerboard: state.checkerboard, pixelPreview: state.pixelPreview !== 0,
          })
          if (plan) {
            // Live interactive rotation mounts own-paint preview across both
            // analytic/Sketch and Figma profiles; exact kernel/WebGPU rendering
            // settles immediately on pointer release.
            let layer = gestureFollow.current
            if (!layer) {
              const mounted = mountRotationSource(host.current, {
                plan, view: d.view, viewport: {
                  width: host.current.clientWidth || size.width,
                  height: host.current.clientHeight || size.height,
                },
                corners: selectionCorners, drawSelection: true, selectionColor,
                sizeLabel: uiMode === 'figma' ? selectionSizeLabel(localSelection, selectionBox, selected[0]?.matrix) : undefined,
                sizePillFill: selectionAccent,
                ids: d.ids,
                onRotationHint: updateRotationHint,
                onPaintError: () => { d.rotationSourceRejected = true },
                onDestroy: () => {
                  if (gestureFollow.current === mounted) gestureFollow.current = null
                  noteSourceRotation(false)
                  restoreGpuOverlays()
                },
              })
              if (!mounted) return
              gestureFollow.current = layer = mounted
              noteSourceRotation(true)
            }
            layer.place(matrix, screen, degrees)
            return
          }
          if (gestureFollow.current) {
            // Own-paint was active and rotated into a neighbor; release cleanly
            // to exact kernel/GPU rendering rather than capturing mid-gesture.
            d.rotationCompositePlan = null
            dropGestureFollow()
            return
          }
        }
      }
    }
    if (!placeRotationComposite(d, matrix, screen, degrees)) dropGestureFollow()
  }
  function placeGroupDrag(d: Drag, matrix: Matrix, _screen: Point) {
    if (outlines || !host.current || d.groupFollow === null || d.followPlan) return false
    if (gestureFollow.current && !isGroupDragLayer(gestureFollow.current)) { d.groupFollow = null; return false }
    const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1
    if (!groupDragDeviceOffset(matrix, d.view.zoom, dpr)) {
      dropGestureFollow()
      d.groupFollow = null
      return false
    }
    const margin = 2 / (d.view.zoom * dpr)
    if (d.groupFollow === undefined) {
      const frame = presentedSignal.getSnapshot().frame
      const source = d.sourceDocument || state.doc
      const listed = d.sourceEntries || entries
      const ready = frame?.computeBackend === 'cpu' && !frame.preview && !frame.gpuOverlay &&
        !frame.interactionDocument && frame.document === source && source === state.doc &&
        frame.pageId === state.page && frame.epoch === d.session &&
        frame.view.x === d.view.x && frame.view.y === d.view.y && frame.view.zoom === d.view.zoom &&
        !source.colorManagement && !state.grid && !state.checkerboard && !state.pixelPreview
      const plan = ready ? groupDragPreviewPlan(source, state.page, d.ids, listed) : null
      if (!ready || !plan || !groupDragFits(plan, matrix, margin) || !host.current) {
        d.groupFollow = null
        if (host.current) host.current.dataset.groupDragReject = !ready ? 'frame' : 'plan'
        return false
      }
      const mounted = mountGroupDragPreview(host.current, {
        plan, view: d.view, corners: selectionCorners, drawSelection: uiMode !== 'sketch', selectionColor, ids: d.ids,
        onDestroy: () => {
          if (gestureFollow.current === mounted) gestureFollow.current = null
          restoreGpuOverlays()
        },
      })
      if (!mounted) {
        d.groupFollow = null
        if (host.current) host.current.dataset.groupDragReject = host.current.dataset.boardCapture || 'capture'
        return false
      }
      d.groupFollow = plan
      gestureFollow.current = mounted
    }
    const layer = gestureFollow.current
    if (!layer || !isGroupDragLayer(layer)) { d.groupFollow = null; return false }
    if (!groupDragFits(d.groupFollow, matrix, margin)) { dropGestureFollow(); return false }
    layer.place(matrix, _screen)
    return true
  }
  function groupDragSkipsPreview(d: Drag, matrix: Matrix, screen: Point) {
    if (d.groupFollow === null) return false
    const source = d.sourceDocument || editor.state.doc
    const lone = d.ids.length === 1 ? source.nodes[d.ids[0]] : undefined
    if (!(d.ids.length > 1 || !!lone && lone.children.length > 0)) return false
    if (d.followPlan) return false
    return placeGroupDrag(d, matrix, screen)
  }
  function placeGestureFollow(d: Drag, matrix: Matrix, screen: Point, degrees?: number) {
    if (outlines) { dropGestureFollow(); return }
    if (gpuSelectionOwnsOutline || gpuBakedSelection) {
      // A local snapshot cannot erase the outline baked into the visible
      // bitmap. Keep the same renderer through this captured gesture.
      keepGpuGesture(d)
      return
    }
    // Rotation follows from the node's own paint. A framebuffer crop bakes
    // encoded alpha and drops pixels that sit outside the viewport.
    if (d.kind === 'rotate') { placeRotationSource(d, matrix, screen, degrees); return }
    if (d.duplicating || !host.current) { dropGestureFollow(); return }
    if (gestureFollow.current?.holding) dropGestureFollow()
    let layer = gestureFollow.current
    if (d.followPlan === undefined) {
      const isolatedRoot = d.ids.length === 1 && editor.parentMap().get(d.ids[0]) === state.page
      const frame = presentedSignal.getSnapshot().frame
      const page = state.doc.pages.find(page=>page.id === state.page)
      // A rectangular screen crop also contains everything behind a selection.
      // Nested, overlapping and optical content stays on its actual layer path.
      d.followPlan = isolatedRoot && page && /^#[a-f0-9]{6}(?:ff)?$/i.test(page.background) &&
        !state.grid && !state.checkerboard && !state.pixelPreview && frame && !frame.preview &&
        frame.document === state.doc && frame.pageId === state.page && frame.epoch === d.session &&
        frame.view.x === d.view.x && frame.view.y === d.view.y && frame.view.zoom === d.view.zoom
          ? retainedBoardPlan(state.doc,state.page,d.ids,{scene:interactionScene,epoch:d.session}) : null
    }
    const cpuFrame = presentedSignal.getSnapshot().frame?.computeBackend === 'cpu'
    const followHoldMs = cpuFrame ? 20_000 : 1_500
    const pureTranslation = matrix[0] === 1 && matrix[1] === 0 && matrix[2] === 0 && matrix[3] === 1 &&
      matrix.slice(0, 6).every(Number.isFinite)
    if (!d.followPlan && d.kind === 'move' && d.ids.length === 1 && pureTranslation && d.leafFollow !== null && cpuFrame) {
      const source = d.sourceDocument || state.doc
      const listed = d.sourceEntries || entries
      if (d.leafFollow === undefined) {
        const plan = cpuLeafTranslationPlan(source, state.page, d.ids[0], listed)
        if (!plan) d.leafFollow = null
        else d.leafFollow = plan
      }
      const plan = d.leafFollow
      const visible = plan && host.current && visibleFollowBox(plan.box, d.view, host.current.clientWidth, host.current.clientHeight)
      if (plan && !visible) d.leafFollow = null
      if (plan && visible && host.current) {
        if (!layer) {
          const mounted = mountGestureFollow(host.current, {
            box: visible, view: d.view, corners: selectionCorners, hole: 'border',
            fixedCovers: plan.covers, clip: plan.clip, leaf: true, holdMs: followHoldMs,
            drawSelection: !(uiMode === 'sketch' && d.kind === 'move'), selectionColor, ids: d.ids,
            onDestroy: () => {
              if (gestureFollow.current === mounted) gestureFollow.current = null
              restoreGpuOverlays()
            },
          })
          if (!mounted && host.current.dataset.boardCapture !== 'not-ready') d.leafFollow = null
          else if (mounted) gestureFollow.current = layer = mounted
        }
        if (layer && d.leafFollow) { layer.place(matrix, screen, degrees); return }
      }
    }
    if (!d.followPlan) return
    const fitted = isolatedGestureCrop(d.followPlan.box,d.followPlan.others,d.view,matrix,host.current.clientWidth,host.current.clientHeight)
    if (!fitted) { d.followPlan=null; dropGestureFollow(); return }
    if (!layer) {
      const mounted = mountGestureFollow(host.current, {
        box: fitted, view:d.view, corners:selectionCorners,
        hole:d.followPlan.source.pages.find(page=>page.id===state.page)!.background,
        drawSelection: !(uiMode === 'sketch' && d.kind === 'move'), selectionColor, ids: d.ids,
        onDestroy: () => {
          if (gestureFollow.current === mounted) gestureFollow.current = null
          restoreGpuOverlays()
        },
      })
      if (!mounted) return
      gestureFollow.current = layer = mounted
    }
    layer.place(matrix, screen, degrees)
  }
  function move(e: CanvasPointerInput) {
    // Pen hover and contact movement both hold the palm-suppression window open.
    if (e.pointerType === 'pen') (penPriority.current ??= new PenPriority()).note('pen', pointerTime(e))
    return actionTrace.cpu.run(CpuStage.pointerMove, () => moveImpl(e), drag.current?.actionToken, actionTrace.enabled && queuedInputAt.current ? performance.now() - queuedInputAt.current : undefined)
  }
  function moveImpl(e: CanvasPointerInput) {
    editInputAt.current = queuedInputAt.current || performance.now()
    if (!drag.current && !pencil.current && !utility.active() && e.target instanceof Element &&
      (!host.current?.contains(e.target) || e.target.closest(canvasChromeSelector))) {
      hoverPoint.current = null; editor.pointerLocation = null; editor.pointerScreen = null; editor.hoverLayer(null, 'canvas'); return
    }
    const pointerScreen = screenPoint(e)
    if (pendingSourceDrag.current && pendingSourceDrag.current.pointerId === e.pointerId) {
      const pending = pendingSourceDrag.current
      pending.lastScreen = pointerScreen
      pending.lastEvent = e
      if (dragThresholdPassed(pending.startScreen, pointerScreen, pending.moved)) pending.moved = true
      return
    }
    const pointerWorld = screenToWorld(displayViewRef.current, pointerScreen)
    editor.pointerScreen=pointerScreen
    editor.pointerLocation=pointerWorld
    if ('nativeEvent' in e && utility.move(e,pointerWorld)) return
    if (pencil.current) {
      const draft = pencil.current
      if (e.pointerId !== draft.input.pointerId) return
      try {
        const native = 'nativeEvent' in e ? e.nativeEvent : e
        const events = native.getCoalescedEvents?.() || []
        draft.input.append(events.length ? events : [native], draft.map, false, e.shiftKey)
        if (pencilFrame.current === null)
          pencilFrame.current = requestAnimationFrame(pencilPreviewFrame)
      } catch (error) {
        cancelPencil()
        editor.notify(String(error))
      }
      return
    }
    if (drag.current && drag.current.pointerId !== e.pointerId) return
    if (drag.current && (drag.current.session !== editor.sessionGeneration || drag.current.page !== editor.state.page)) return
    const p = drag.current && drag.current.kind !== 'pan' ? screenToWorld(drag.current.view, pointerScreen) : pointerWorld
    hoverPoint.current = { x: e.clientX, y: e.clientY }
    cursorPoint.current = p
    // Plain hover is represented by the editor's stable hit id. Only tools
    // that draw a pointer-position overlay need a React coordinate update.
    // Rotation used to republish the whole canvas on every sample so the degree
    // label could move. The follow layer writes that label directly.
    if (!gestureFollow.current && (penRef.current || editor.state.tool === 'pen' || editor.state.tool === 'eraser' || drag.current?.kind === 'rotate' || e.altKey && (editor.state.tool === 'select' || editor.state.tool === 'vector')))
      setCursor(previous => previous?.x === p.x && previous.y === p.y ? previous : p)
    if (editor.state.tool === 'pen' || penRef.current) rememberPenKeys(e.shiftKey, e.altKey)
    const d = drag.current
    if (!d) {
      const deep = deepSelectChord(e, shortcutPlatform())
      const text = e.altKey && e.ctrlKey && !e.getModifierState('AltGraph')
      setMeasureKeys(previous=>previous.alt===e.altKey&&previous.deep===deep&&previous.text===text?previous:{alt:e.altKey,deep,text})
      if (frameHoverActive() && performance.now() >= navigationUntil.current) {
        editor.hoverLayer(frameHover(p, pointerScreen), 'canvas')
        return
      }
      editor.hoverLayer(performance.now() >= navigationUntil.current && !textEdit && !space.current && ['select', 'multiselect', 'scale', 'vector', 'width'].includes(editor.state.tool)
        // Inspect and vector edit use the leaf. Design selection follows the
        // click unless Command or Ctrl is held.
        ? displayedHoverHit(p, deep || editor.state.tool === 'vector' || (devInspect && editor.state.tool === 'select')) : null, 'canvas')
      return
    }
    d.lastInput = e
    d.lastScreen = pointerScreen
    d.lastModifiers = { shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey }
    d.sampledMovement ||= d.lastScreen.x !== d.screen.x || d.lastScreen.y !== d.screen.y
    if (d.actionToken) actionTrace.sample(d.actionToken, { inputSamples: d.actionSamples = (d.actionSamples || 0) + 1, motionObserved: !!d.sampledMovement, modifiers: modifierBits(e) })
    const commandCropFrame = e.metaKey ? d.commandCropFrame : undefined
    const cropFrame = d.cropFrame ?? commandCropFrame
    if (commandCropFrame !== undefined && !d.cropFrame && d.followPlan !== null) {
      // A bitmap of the original subtree would resize the children as well.
      // Use document previews for the rest of this drag once Cmd is used.
      keepGpuGesture(d)
    }
    if (cropFrame === null) {
      if (editor.state.doc !== d.sourceDocument) editor.preview({})
      clearMoveGuides()
      return
    }
    if(d.kind==='pivot'){setOrigin(originFromWorld(snappedPivotPoint(p, d.view.zoom)),true);return}
    if (d.kind === 'parameter' && d.node) {
      if (!d.sampledMovement) return
      if (d.textPath && d.node.textPath) {
        if (p.x === d.start.x && p.y === d.start.y) { editor.preview({}); return }
        const gesture = d.textPath, binding = d.node.textPath
        const at = apply(gesture.inverse, p), from = apply(gesture.inverse, d.start)
        const dx = at.x - from.x, dy = at.y - from.y
        const projected = gesture.mode === 'offset' ? projectPointOntoTextPathPolyline(gesture.polyline, at) : null
        const next = gesture.mode === 'offset'
          ? projected && { ...binding, offset: Math.min(1e7, projected.offset) }
          : { ...binding, normal: Math.max(-1e7, Math.min(1e7, binding.normal + dx * gesture.normal.x + dy * gesture.normal.y)) }
        if (next) editor.preview({ [d.node.id]: { textPath: next } })
        return
      }
      if (d.spatial && d.node.spatial?.pose) {
        if (p.x === d.start.x && p.y === d.start.y) { editor.preview({}); return }
        const { handle, plane, pivot } = d.spatial
        const pose = spatialPoseAfterDrag(d.node.spatial.pose, handle, plane, pivot, d.start, p, d.view.zoom, e.shiftKey)
        if (pose) editor.preview({ [d.node.id]: { spatial: { ...d.node.spatial, pose } } })
        return
      }
      if (d.parameter?.startsWith('arc')) {
        const local = apply(inverse(d.matrices[d.node.id]), p)
        const origin = apply(inverse(d.matrices[d.node.id]), d.start)
        const base = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0, ...d.node.arc }
        if (d.parameter === 'arcInner') {
          const unit = (point: Point) => ({ x: (point.x - d.node!.width / 2) / (d.node!.width / 2), y: (point.y - d.node!.height / 2) / (d.node!.height / 2) })
          const at = unit(local), from = unit(origin)
          base.innerRadius = Math.max(0, Math.min(1, base.innerRadius + Math.hypot(at.x, at.y) - Math.hypot(from.x, from.y)))
          editor.preview({ [d.node.id]: { arc: base } })
          return
        }
        if (d.parameter === 'arcStart' || d.parameter === 'arcSweep') {
          const state = d.arcDrag ?? beginArcDrag(base, d.node.width, d.node.height, origin)
          const next = dragEllipseArc(state, d.node.width, d.node.height, local, d.parameter, e.shiftKey)
          d.arcDrag = next
          editor.preview({ [d.node.id]: { arc: next.arc } })
          return
        }
      }
      if (d.parameter === 'cornerRadius') {
        editor.preview({ [d.node.id]: { cornerRadius: cornerRadiusAfterScreenDrag(d.node.cornerRadius ?? 0, pointerScreen.y - d.screen.y, d.view.zoom) } }); return
      }
      if (d.node.sketchFade && (d.parameter === 'fade-from' || d.parameter === 'fade-to' ||
          d.parameter === 'fade-stop' || d.parameter === 'fade-aspect')) {
        const inv = inverse(d.matrices[d.node.id])
        const at = apply(inv, p), start = apply(inv, d.start)
        const sketchFade = dragFade(d.node.sketchFade, d.node, d.parameter, d.handle ?? 0,
          { x: at.x - start.x, y: at.y - start.y })
        editor.preview({ [d.node.id]: { sketchFade } })
        return
      }
      if (d.parameter === 'rectangleCorner' && d.handle !== undefined) {
        const local = apply(inverse(d.matrices[d.node.id]), p)
        const from = apply(inverse(d.matrices[d.node.id]), d.start)
        const radii = uiMode === 'sketch'
          ? sketchRadiiAfterDrag(d.node, d.handle as CornerIndex, local, from, e.metaKey || e.ctrlKey, e.altKey)
          : cornerRadiiAfterDrag(d.node.width, d.node.height, d.node.radii, d.handle as CornerIndex, local, !e.altKey, from)
        editor.preview({ [d.node.id]: { radii } }); return
      }
      if (d.parameter === 'glassLight' && d.handle !== undefined) {
        const origin = apply(d.matrices[d.node.id], { x: d.node.width / 2, y: d.node.height / 2 })
        const effects = structuredClone(d.node.effects)
        const glass = effects[d.handle]?.glass
        if (glass) {
          glass.lightAngle = glassLightAngle(p.x - origin.x, p.y - origin.y, e.shiftKey, glass.lightAngle)
          editor.preview({ [d.node.id]: { effects } })
        }
        return
      }
      if ((d.parameter === 'blurEndpoint' || d.parameter === 'blurStop' || d.parameter === 'zoomBlurCenter') && d.handle !== undefined) {
        const inverseMatrix = inverse(d.matrices[d.node.id])
        const at = apply(inverseMatrix, p), start = apply(inverseMatrix, d.start)
        const dx = at.x - start.x, dy = at.y - start.y
        const effects = structuredClone(d.node.effects)
        const effect = effects[d.handle]
        const bound = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value))
        if (d.parameter === 'blurEndpoint' && d.blurEndpoint && effect?.gradientBlur) {
          const [x, y] = effect.gradientBlur[d.blurEndpoint]
          effect.gradientBlur[d.blurEndpoint] = [bound(x + dx, 1e7), bound(y + dy, 1e7)]
          if (effect.gradientBlur.sketch?.shape === 'radial' && d.blurEndpoint === 'start') {
            const [endX, endY] = effect.gradientBlur.end
            effect.gradientBlur.end = [bound(endX + dx, 1e7), bound(endY + dy, 1e7)]
          }
        } else if (d.parameter === 'blurStop' && d.blurStop !== undefined && effect?.gradientBlur?.sketch) {
          const stops = effect.gradientBlur.sketch.stops
          const index = d.blurStop
          if (!stops[index]) return
          stops[index].offset = Math.max(stops[index - 1]?.offset ?? 0,
            Math.min(stops[index + 1]?.offset ?? 1, blurStopOffset(effect.gradientBlur, at)))
        } else if (d.parameter === 'zoomBlurCenter' && effect?.zoomBlur) {
          const [x, y] = effect.zoomBlur.center
          effect.zoomBlur.center = [bound(x + dx / d.node.width, 1e6), bound(y + dy / d.node.height, 1e6)]
        } else return
        if (editor.preview({ [d.node.id]: { effects } })) {
          const live = editor.state.doc.nodes[d.node.id]?.effects[d.handle]
          editor.setLiveBlur(live ? {
            session: d.session, page: d.page, documentId: editor.state.doc.id, nodeId: d.node.id, effectId: live.id,
            gradient: live.gradientBlur && {
              start: [live.gradientBlur.start[0], live.gradientBlur.start[1]],
              end: [live.gradientBlur.end[0], live.gradientBlur.end[1]],
            },
            blurStopOffsets: live.gradientBlur?.sketch?.stops.map(stop => stop.offset),
            zoomCenter: live.zoomBlur && [live.zoomBlur.center[0], live.zoomBlur.center[1]],
          } : null)
        }
        return
      }
      if ((d.parameter === 'gradientAngle' || d.parameter === 'gradientStop' || d.parameter === 'gradientCross' || d.parameter === 'meshPoint') && d.materialFill !== undefined) {
        const local = apply(inverse(d.matrices[d.node.id]), p)
        const isStroke = d.materialChannel === 'stroke'
        const fills = isStroke ? undefined : structuredClone(d.node.fills)
        const strokes = isStroke ? structuredClone(d.node.strokes) : undefined
        const fill = isStroke ? strokes?.[d.materialFill]?.paint : fills?.[d.materialFill]
        if (fill && d.parameter === 'gradientAngle') {
          const radius = gradientSupportsCrossAxis(fill.kind)
            ? readGradientCrossRadius(d.node.width, d.node.height, fill.angle, fill.transform) : undefined
          fill.angle = gradientAngleFromLocal(d.node.width, d.node.height, local, e.shiftKey, fill.angle)
          if (radius !== undefined) {
            const transform = gradientEllipseTransform(d.node.width, d.node.height, fill.angle, radius)
            if (transform) fill.transform = transform
            else delete fill.transform
          }
        }
        if (fill && d.parameter === 'gradientCross' && gradientSupportsCrossAxis(fill.kind)) {
          const transform = gradientEllipseTransform(d.node.width, d.node.height, fill.angle,
            gradientCrossRadiusFromLocal(d.node.width, d.node.height, fill.angle, local))
          if (transform) fill.transform = transform
          else delete fill.transform
        }
        if (fill && d.parameter === 'gradientStop' && d.materialStop !== undefined && fill.stops[d.materialStop]) {
          const ends = gradientEndpoints(d.node.width, d.node.height, fill.angle)
          fill.stops[d.materialStop].offset = gradientStopOffset(ends.start, ends.end, local)
        }
        if (fill?.mesh && d.parameter === 'meshPoint' && d.handle !== undefined && fill.mesh.points[d.handle] && d.node.width > 0 && d.node.height > 0) {
          const clamp = (value: number) => Math.max(-2, Math.min(3, Math.round(value * 1000) / 1000))
          fill.mesh.points[d.handle].x = clamp(local.x / d.node.width)
          fill.mesh.points[d.handle].y = clamp(local.y / d.node.height)
        }
        editor.preview({ [d.node.id]: isStroke ? { strokes } : { fills } }); return
      }
      if (d.parameter === 'points') {
        editor.preview({ [d.node.id]: { points: creationPointCount(d.node.points, Math.round((d.screen.y - pointerScreen.y) / 12)) } })
      } else {
        const local = apply(inverse(d.matrices[d.node.id]), p)
        const dx = (local.x - d.node.width / 2) / (d.node.width / 2)
        const dy = (local.y - d.node.height / 2) / (d.node.height / 2)
        editor.preview({ [d.node.id]: { innerRadius: Math.max(0, Math.min(1, Math.hypot(dx, dy))) } })
      }
      return
    }
    if (d.kind === 'width' && d.node && d.widthHandle && d.widthSide) {
      const local = apply(inverse(d.matrices[d.node.id]), p),
        origin = apply(inverse(d.matrices[d.node.id]), d.start),
        h = d.widthHandle
      const strokes = structuredClone(d.node.strokes),
        st = strokes[d.widthIndex!]
      const factor = (st.width / 2) * (st.align === 'center' ? 1 : 2)
      const value = Math.max(
        0,
        Math.min(
          4,
          st.widthProfile![h.index][d.widthSide] +
            (((local.x - origin.x) * h.normal.x + (local.y - origin.y) * h.normal.y) *
              (d.widthSide === 'left' ? 1 : -1)) /
              Math.max(0.0001, factor),
        ),
      )
      const point = st.widthProfile![h.index]
      point[d.widthSide] = value
      if (e.shiftKey) point[d.widthSide === 'left' ? 'right' : 'left'] = value
      const ps = st.widthProfile!
      // Both seam handles (index 0 and the last) edit the same authored point.
      if (profileTopology(d.node).closed) syncProfileSeamAt(ps, h.index)
      editor.preview({ [d.node.id]: { strokes } })
      return
    }
    if (penRef.current && d.kind === 'vertex' && !d.node) {
      const pen = penRef.current
      const matrix = pen.id ? worldMatrix(editor.state.doc, pen.id) : identity()
      let local = pen.id ? apply(inverse(matrix), p) : p
      const vertex = pen.network.vertices.find(item => item.id === d.vertex)
      if (e.shiftKey && vertex) local = apply(inverse(matrix), constrainToAngles(apply(matrix, vertex), p))
      const next = penHandleMove(pen, d.vertex!, d.start, local, e.altKey, false, 2 / zoom)
      if (next !== pen) { setPen(next); penRef.current = next }
      rememberPenKeys(e.shiftKey, e.altKey)
      return
    }
    if (d.kind === 'pan') {
      const now = pointerScreen
      if(d.sourceTap && distance(now,d.screen)>3)d.sourceTap=false
      // Subtract screen positions first. Adding an absolute pointer coordinate
      // to a fractional camera can discard the sampling phase of a whole-pixel pan.
      scheduleView({ ...d.view, x: d.view.x + (now.x - d.screen.x), y: d.view.y + (now.y - d.screen.y) })
      return
    }
    if (d.kind === 'crop' && d.node) {
      const live = editor.state.doc.nodes[d.node.id]
      if (!live) return
      const clampLocal = (point: Point) => {
        const local = apply(inverse(d.matrices[d.node!.id]), point)
        return { x: Math.max(0, Math.min(live.width, local.x)), y: Math.max(0, Math.min(live.height, local.y)) }
      }
      setCropRect(createBox(clampLocal(d.start), clampLocal(p), false))
      return
    }
    if (d.kind === 'create' || d.kind === 'marquee' || d.kind==='zoom') {
      if (d.kind === 'create') {
        creationPointer(d, p)
        d.screenDistance = Math.max(d.screenDistance || 0, distance(pointerScreen, d.screen))
        updateCreation(d, { shift: e.shiftKey, alt: e.altKey })
      } else {
        if (d.kind === 'marquee' && space.current && d.spaceAnchor && d.spacePointer)
          d.start = translateCreationAnchor(d.spaceAnchor, d.spacePointer, p)
        d.pointer = p
        const box = createBox(d.start, p, false)
        setRubber(d.kind === 'zoom' && e.altKey ? null : box)
        if (d.kind === 'marquee') {
          const passed = dragThresholdPassed(d.screen, pointerScreen, !!d.moved)
          if (passed) d.moved = true
          if (!passed) setMarqueePreview(null)
          else {
            const deep = d.forcedMarquee || deepSelectChord(e, shortcutPlatform())
            const plan = marqueeReleasePlan({
              sketch: !!d.sketchMarquee, shift: e.shiftKey, alt: e.altKey, deep: !!deep,
              multiselect: d.creationTool === 'multiselect', startedAdditive: !!d.additive,
              passedThreshold: true,
            })
            const { doc, page } = editor.state
            const ids = plan.apply ? canvasMarqueeSelection(doc, page, d.originSelection,
              (d.pickIndex || index).query(box), box, { deep: plan.deep, contained: plan.contained,
                additive: plan.additive, toggle: plan.toggle, ignoreId: d.marqueeIgnoreId, sketch: d.sketchMarquee, topLevel: d.creationTool === 'marquee',
                scope: d.marqueeFrameScope,
                matching: marqueeUsesMatchingSelection({ sketch: !!d.sketchMarquee, deep: plan.deep, shift: e.shiftKey, startedWithShift: !!d.shiftMarquee }) }, editor.parentMap(doc)) : []
            setMarqueePreview(previous => previous && previous.length === ids.length && previous.every((id, i) => id === ids[i]) ? previous : ids)
          }
        }
      }
      return
    }
    if (d.kind === 'vertex' || d.kind === 'handle') {
      if (!d.node?.network) return
      const screen = pointerScreen
      if (screen.x === d.screen.x && screen.y === d.screen.y) {
        const originalNetwork = d.sizes?.[d.node.id]?.network
        const live = editor.state.doc.nodes[d.node.id]
        if (live.network !== originalNetwork || d.sampledMovement && d.node.vectorGeometry?.cornerSource)
          editor.preview({ [d.node.id]: { ...d.node, network: originalNetwork } })
        return
      }
      const n = d.node,
        network = structuredClone(n.network)!
      const pointer =
        d.kind === 'vertex' && vectorPointSnaps(editor.state.snapPixels, e.ctrlKey, editor.state.view.zoom) ? kernelSnapPoint(p) : p
      const matrix = worldMatrix(editor.state.doc, n.id, editor.parentMap())
      const localFromWorld = inverse(matrix)
      const local = apply(localFromWorld, pointer)
      if (d.kind === 'vertex') {
        const start = apply(localFromWorld, d.start)
        const delta = { x: local.x - start.x, y: local.y - start.y }
        if (uiMode === 'sketch' && d.vertex) {
          const anchor = network.vertices.find(v => v.id === d.vertex)
          if (!anchor) return
          const origin = apply(matrix, anchor)
          let dx = p.x - d.start.x, dy = p.y - d.start.y
          if (e.shiftKey) {
            if (Math.abs(dx) > Math.abs(dy)) dy = 0
            else dx = 0
          }
          const step = editor.state.sketchPointSnap ?? (editor.state.snapPixels ? 1 : 0)
          const snap = (n:number) => !step || e.ctrlKey || e.shiftKey ? n : Math.round(n / step) * step
          const target = apply(localFromWorld, { x:snap(origin.x+dx), y:snap(origin.y+dy) })
          delta.x = target.x-anchor.x
          delta.y = target.y-anchor.y
        }
        if (delta.x === 0 && delta.y === 0) return
        Object.assign(network,translateVertices(network,d.vertices||[d.vertex!],delta))
      } else {
        const sourceEdge = n.network!.edges.find(edge => edge.id === d.edge)
        const anchorId = d.control === 'c1' ? sourceEdge?.from : sourceEdge?.to
        const anchor = n.network!.vertices.find(vertex => vertex.id === anchorId)
        let handle = local
        if (e.shiftKey && anchor) handle = apply(localFromWorld, constrainToAngles(apply(matrix, anchor), p))
        const independent = uiMode === 'sketch' ? e.metaKey : e.altKey
        const edited = dragBezierHandle(n.network!, d.edge!, d.control!, handle, independent)
        const previous = n.network!.edges.find(edge => edge.id === d.edge)?.[d.control!]
        const current = edited.edges.find(edge => edge.id === d.edge)?.[d.control!]
        if (previous && current && previous.x === current.x && previous.y === current.y && !independent && !e.shiftKey) return
        Object.assign(network, edited)
      }
      // The draft has one geometry authority. A rounded straight contour
      // rebuilds its curves from the moved anchors and retained radii.
      try {
        editor.preview({ [n.id]: pointNetworkPatch(n, network) })
      } catch {
        editor.notify('此位置无法保留矢量圆角')
      }
      return
    }
    const duplicateMove = d.kind === 'move' && !d.moveFromAnywhere && e.altKey
    let transform: Matrix = translate(p.x - d.start.x, p.y - d.start.y)
    let moveGuides: MoveGuides = {}
    if (d.kind !== 'move' && d.kind !== 'resize' && d.kind !== 'scale') clearMoveGuides()
    if (d.kind === 'move') {
      const wasMoved = !!d.moved
      d.moved = dragThresholdPassed(d.screen, pointerScreen, wasMoved)
      if (!wasMoved && d.moved) setActiveTransformKind('move')
      if (d.actionToken) actionTrace.sample(d.actionToken, { thresholdPassed: !!d.moved })
      if (!d.moved) return
      if (!d.cropFrame && duplicateMove !== !!d.duplicating) {
        dropGestureFollow()
        try {
          d.ids = editor.moveDuplication(duplicateMove, d.originalIds || d.ids)
          d.duplicating = duplicateMove
          // Duplication changes topology; share one fresh map for this sample.
          const parents = editor.parentMap()
          d.matrices = Object.fromEntries(d.ids.map(id => [id, worldMatrix(editor.state.doc, id, parents)]))
          d.parentMatrices = Object.fromEntries(d.ids.map(id=>[id,worldMatrix(editor.state.doc,parents.get(id)!,parents)]))
          d.layoutPointerOrigin = undefined
        } catch (error) {
          editor.notify(String(error)); editor.cancel(); finishDragTrace(drag.current, ActionOutcome.rejected, ActionReason.validation); drag.current = null; return
        }
      }
      // A grab far from the selection can start over an unrelated frame.
      // Use the snapped selection center for placement instead of the pointer.
      const remoteVisual = d.moveFromAnywhere ? gestureVisualMatrix(d, e, p, pointerScreen) : null
      d.movePlacementPoint = remoteVisual ? apply(remoteVisual.matrix, {
        x: d.box.x + d.box.width / 2, y: d.box.y + d.box.height / 2,
      }) : undefined
      const placementPoint = d.movePlacementPoint ?? p
      const layoutPointer = d.layoutPointerOrigin ? {
        x: d.layoutPointerOrigin.x + p.x - d.start.x,
        y: d.layoutPointerOrigin.y + p.y - d.start.y,
      } : placementPoint
      const free = !insideParentFrame(d.sourceDocument || editor.state.doc, d.ids, placementPoint, d.sourceParents)
      if (!d.duplicating) editor.previewFreeMove(d.ids, free, uiMode === 'figma')
      if (!free && !d.duplicating && d.ids.length === 1 && editor.previewLayoutOrder(d.ids[0], layoutPointer)) {
        dropGestureFollow()
        clearMoveGuides()
        return
      }
      const visual = remoteVisual ?? gestureVisualMatrix(d, e, p, pointerScreen)
      if (!visual) return
      moveGuides = visual.guides
      transform = visual.matrix
      if (d.actionToken) actionTrace.sample(d.actionToken, {
        snapChanged: !!visual.snapChanged, constraintEnabled: !!visual.constraintEnabled,
        constraintChanged: !!visual.constraintChanged, intentResolvedComparison: visual.intentResolvedComparison ?? 1,
      })
    } else if (d.kind === 'rotate' || d.kind === 'resize' || d.kind === 'scale') {
      const visual = gestureVisualMatrix(d, e, p, pointerScreen)
      if (!visual) return
      const traced = visual.resizeArgs ?? ((d.kind === 'resize' || d.kind === 'scale') ? resizeArgs(d, e, p) : null)
      transform = traced ? resizeWithTrace(d, ...traced) : visual.matrix
      if (d.kind === 'scale' && traced) {
        const det = transform[0] * transform[3] - transform[1] * transform[2]
        const factor = Math.sqrt(Math.abs(det))
        if (det > 0 && factor >= .01 && factor <= 1e4) {
          d.scaleFactor = factor
          d.scaleAnchorWorld = apply(traced[0], resizeAnchorPoint(traced[1], traced[4], traced[6]))
        } else { d.scaleFactor = undefined; d.scaleAnchorWorld = undefined }
      }
      if (d.kind === 'resize' || d.kind === 'scale') moveGuides = visual.guides
      if (d.kind === 'rotate') d.rotationDegrees = visual.degrees
      // Keep the direction cursor on the captured host for the whole gesture.
      publishGestureCursor(d, transform, p)
    }
    if (d.kind === 'rotate') publishRotation(d, transform)
    if (!cropFrame && ['move', 'rotate', 'scale', 'resize'].includes(d.kind))
      placeGestureFollow(d, transform, pointerScreen, d.rotationDegrees)
    const parents = d.kind === 'move' && d.sourceParents || editor.parentMap(),
      basePatches: Record<string, Partial<DesignNode>> = {}
    for (const id of d.ids) {
      const parent = d.kind === 'move' && d.parentMatrices?.[id] || worldMatrix(editor.state.doc, parents.get(id)!, parents)
      basePatches[id] = { transform: multiply(inverse(parent), multiply(transform, d.matrices[id])) }
      if (d.kind === 'resize') {
        const original = d.sourceDocument?.nodes[id]
        if (original) {
          const proportional = !e.ctrlKey && (e.shiftKey || (d.ids.length === 1 && !!d.basis && !!original.constrainProportions))
          const axes = resizeGestureAxes(d.handle ?? 0, proportional, d.basis ? undefined : d.matrices[id])
          basePatches[id] = resizedNode(original, basePatches[id].transform!, axes)
        }
      }
    }
    const patches = cropFrame && d.sourceDocument
      ? frameCropPatches(d.sourceDocument, cropFrame, basePatches[cropFrame]) : basePatches
    if (d.kind === 'move' || d.kind === 'resize' || d.kind === 'scale' || d.kind === 'rotate') {
      // K scale previews through the matrix on the canvas, but panels read the
      // baked root transform and factor-scaled box that the release will commit.
      let live = patches
      if (d.kind === 'scale' && d.scaleFactor && d.scaleFactor !== 1 && d.scaleAnchorWorld) {
        live = { ...patches }
        for (const id of d.ids) {
          const source = d.sourceDocument?.nodes[id], world = d.matrices[id]
          if (!source || !world) continue
          const local = apply(inverse(world), d.scaleAnchorWorld), k = 1 - d.scaleFactor, t = source.transform
          live[id] = { ...patches[id], width: source.width * d.scaleFactor, height: source.height * d.scaleFactor,
            transform: [t[0], t[1], t[2], t[3], t[4] + k * (t[0] * local.x + t[2] * local.y),
              t[5] + k * (t[1] * local.x + t[3] * local.y)] }
        }
      }
      publishLiveGeometry(d, live)
    }
    if (d.actionToken && d.actionBefore) {
      d.actionProposal = actionGeometry(editor.state.doc, d.ids, patches)
      actionTrace.sample(d.actionToken, { proposalChanged: compareActionGeometry(d.actionBefore, d.actionProposal) === 2 })
    }
    const placement = d.kind==='move'&&!d.cropFrame?{ids:d.ids,point:d.movePlacementPoint ?? p,
      force:!d.moveFromAnywhere&&deepSelectChord(e,shortcutPlatform()),preserveParent:space.current,
      allowOversize:uiMode==='figma'&&!d.duplicating}:undefined
    const movePreview=placement?editor.canvasMovePreview(patches,placement,uiMode==='figma'):undefined
    const retainsParents = !placement || movePreview!.retainsParents
    const deferReparent = import.meta.env.VITE_DESIGN_DEFER_DRAG_REPARENT !== '0' &&
      d.kind === 'move' && !d.cropFrame && !d.duplicating && !duplicateMove &&
      !placement?.force && editor.state.doc === d.sourceDocument &&
      !!gpuMove.current && !gpuMove.current.previewFailure?.()
    // Independent complete boards can follow the pointer on the compositor.
    // Keep one final authored mutation, using the same snapping/placement math.
    // During rapid cross-frame drags, keep feeding gpuMove in the starting parent
    // and commit the exact drop-target reparenting on release via pendingBoardMove.
    if (!outlines && !d.cropFrame && (d.kind === 'move' && (retainsParents || deferReparent) && !d.duplicating && !duplicateMove ||
        d.kind === 'rotate' || d.kind === 'scale') && patches) {
      // Own paint is already on the pointer. A native capture here would
      // convert, upload and redraw the same image on every sample.
      if (d.kind === 'rotate' && gestureFollow.current && !gestureFollow.current.holding) {
        clearFallbackMove()
        pendingBoardMove.current = [patches, placement]
        return
      }
      const offset = gpuMove.current?.apply(paperDocument(editor.state.doc, editor.state.page, paper), retainsParents ? (movePreview?.patches||patches) : patches, d.actionToken ? actionTrace.token(d.actionToken) : undefined,
        [moveGuides.x,moveGuides.y].filter((guide):guide is SmartGuideSegment=>!!guide), d.kind === 'rotate' ? transform : undefined)
      if (offset) {
        clearFallbackMove(); retainedMove.current?.restore()
        moveGuides = { ...moveGuides, surface:gpuMove.current?.guidesInSurface?.() === true }
        if (gpuMove.current?.feedbackPending?.()) {
          const sequence = gpuMove.current.inputSequence?.() || 0
          guidePoses.current.set(sequence, { drag:d, document:editor.state.doc, control:gpuMove.current, guides:moveGuides })
          while (guidePoses.current.size > 128) guidePoses.current.delete(guidePoses.current.keys().next().value!)
        } else { guidePoses.current.clear(); showMoveGuides(moveGuides) }
        if (!gestureFollow.current && (d.kind === 'rotate' || !gpuMove.current?.feedbackPending?.()) && host.current) {
          gpuMovedBaseDoc.current = editor.state.doc
          const feedbackOffset = d.kind === 'rotate'
            ? {
                ...offset,
                matrix: transform,
                rotationFromStart: transform,
                ...(d.view.zoom > 16 ? { screenMatrix: screenWarp(d.view, transform) ?? undefined } : {}),
              }
            : offset
          moveCanvasFeedback(host.current, d.ids, feedbackOffset, gpuMovedOverlays.current)
          if (d.kind === 'rotate' && d.rotationDegrees !== undefined) updateRotationHint(pointerScreen, d.rotationDegrees)
        }
        if (d.actionToken) actionTrace.sample(d.actionToken, { renderRouteCode: 1, poseSubmittedSequence: gpuMove.current?.inputSequence?.() || 0 })
        pendingBoardMove.current = [patches, placement]
        // The compositor may follow later. The angle field and blue border read
        // the document, so a rotate sample has to publish before the next paint.
        return
      }
      if(d.actionToken) actionTrace.sample(d.actionToken,{renderRouteCode:gpuMove.current?2:3,renderFallbackCount:d.renderFallbackCount=Math.min(1e9,(d.renderFallbackCount||0)+1)})
      if (d.actionToken && gpuMove.current?.previewFailure?.())
        actionTrace.sample(d.actionToken, { poseFallbackReason: gpuMove.current.previewFailure() })
    }
    if (!outlines && !residentWebgpuEditSync && !d.cropFrame && d.kind === 'move' && retainsParents && !d.duplicating && !duplicateMove && d.ids.length === 1 &&
      retainedMove.current?.apply(editor.state.doc, d.ids[0], (movePreview?.patches||patches)[d.ids[0]].transform!)) {
      endGpuMove(); restoreGpuOverlays()
      clearFallbackMove()
      guidePoses.current.clear(); showMoveGuides(moveGuides)
      if(d.actionToken)actionTrace.sample(d.actionToken,{renderRouteCode:4})
      pendingBoardMove.current = [patches, placement]
      return
    }
    // A document preview is still the same gesture. Its renderer adopts the
    // new topology while holding the last complete picture. Ending here would
    // briefly expose the old page, then start a second capture on the next move.
    if (d.kind === 'move' && gpuMove.current?.previewFailure?.()) endGpuMove()
    if (d.kind === 'move' && d.groupFollow && !retainsParents) dropGestureFollow()
    const followMove = !d.cropFrame && d.kind === 'move' && retainsParents && !d.duplicating && !duplicateMove
    if (followMove && (d.leafFollow || groupDragSkipsPreview(d, transform, pointerScreen))) {
      clearFallbackMove()
      guidePoses.current.clear()
      showMoveGuides(moveGuides)
      pendingBoardMove.current = [patches, placement]
      if (d.actionToken) actionTrace.sample(d.actionToken, { renderRouteCode: 5 })
      if (d.groupFollow && host.current) host.current.dataset.groupDragPreview = '1'
      return
    }
    if (d.leafFollow) { d.leafFollow = null; dropGestureFollow() }
    if (pendingBoardMove.current) { pendingBoardMove.current = null; retainedMove.current?.restore() }
    editor.preview(patches,placement)
    guidePoses.current.clear()
    guideDocuments.current.set(editor.state.doc, { drag:d, guides:moveGuides })
    if (d.kind === 'resize' || d.kind === 'scale' || (geometryReady && !gpuPreviewAvailable && vectorPreviewSupported)) showMoveGuides(moveGuides)
    if (!d.cropFrame && d.kind === 'move' && !residentWebgpuEditSync && !(geometryReady && !gpuPreviewAvailable && vectorPreviewSupported)) awaitFallbackMove()
    else clearFallbackMove()
    restoreGpuOverlays()
    if (host.current && (import.meta.env.DEV || actionTrace.enabled)) host.current.dataset.inputTiming = JSON.stringify(editor.lastPreviewTiming)
  }
  moveCallback.current = move
  endCallback.current = end
  function cancelCapturedDrag(draft: Drag, reason: ActionReasonCode) {
    clearMouseCaptureRecovery()
    desktopPet.stopNavigation()
    cancelQueuedMove()
    if (draft.kind === 'pivot' && draft.originalPivot) setOrigin(draft.originalPivot)
    flushView()
    editor.cancel()
    finishDragTrace(draft, ActionOutcome.cancelled, reason)
    if (draft.gestureCursor && host.current) host.current.style.cursor = ''
    drag.current = null
    dropGestureFollow()
    restoreGpuOverlays()
    setActiveTransformKind(null)
    setPanning(false); setShapePreview(null); setHeldCreation(null); setRubber(null); clearMoveGuides()
    restoreCancelledMarqueeSelection(draft)
  }
  function recoverMouseCapture(e: React.PointerEvent, draft: Drag) {
    const canvas = host.current
    const canvasWindow = canvas?.ownerDocument.defaultView
    const recoverable = draft.kind === 'move' || draft.kind === 'rotate' || draft.kind === 'resize' || draft.kind === 'pan'
    if (!canvas || !canvasWindow || e.target !== canvas || e.pointerType !== 'mouse' ||
        !recoverable ||
        draft.session !== editor.sessionGeneration || draft.page !== editor.state.page ||
        !canvas.isConnected || canvas.ownerDocument.hidden) return false
    clearMouseCaptureRecovery()
    const controller = new canvasWindow.AbortController()
    recoveringMouseCapture.current = controller
    const options = { capture: true, signal: controller.signal }
    const pointerId = draft.pointerId
    // Space and the hand tool press the left button. Middle-button pan uses bit 4.
    // Move, rotate and resize stay on the left button.
    const pressedButtons = draft.kind === 'pan' && draft.pointerButton === 1 ? 4 : 1
    const releaseButton = draft.pointerButton === 1 ? 1 : 0
    const current = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return false
      if (drag.current === draft && draft.session === editor.sessionGeneration && draft.page === editor.state.page &&
          host.current === canvas && canvas.isConnected && !canvas.ownerDocument.hidden) return true
      clearMouseCaptureRecovery()
      return false
    }
    const recapture = () => {
      try { canvas.setPointerCapture(pointerId) }
      catch { /* The browser may have released the button before its up event reaches the window. */ }
    }
    // A missing DOM capture does not end the editor transaction. Recover the
    // original pressed pointer, or route its real up/cancel from the window.
    recapture()
    canvasWindow.addEventListener('pointermove', event => {
      if (!current(event)) return
      if (!(event.buttons & pressedButtons)) {
        // Chromium can report zero buttons during capture loss before the
        // real pointer-up. Hold the pose without treating hover as movement.
        event.stopPropagation()
        return
      }
      if (event.target === canvas && canvas.hasPointerCapture(pointerId)) {
        clearMouseCaptureRecovery()
        return
      }
      recapture()
      event.stopPropagation()
      moveCallback.current(event)
    }, options)
    canvasWindow.addEventListener('pointerup', event => {
      if (!current(event)) return
      // Pan and resize finish on the release of the button that started them.
      if ((draft.kind === 'pan' || draft.kind === 'resize') && event.button !== releaseButton) return
      event.stopPropagation()
      endCallback.current(event)
    }, options)
    canvasWindow.addEventListener('pointercancel', event => {
      if (current(event)) cancelCapturedDrag(draft, ActionReason.pointerCancel)
    }, options)
    canvasWindow.addEventListener('pointerdown', event => {
      if (current(event)) cancelCapturedDrag(draft, ActionReason.lostCapture)
    }, options)
    return true
  }
  function end(e: CanvasPointerInput) {
    if (e.pointerType === 'pen') penPriority.current?.note('pen', pointerTime(e))
    // A finger that belonged to a pinch never commits a stroke on release.
    if ((e.pointerType === 'pen' || e.pointerType === 'touch') && gesturePointerEnd(e.pointerId)) return
    return actionTrace.cpu.run(CpuStage.pointerUp, () => endImpl(e), drag.current?.actionToken)
  }
  function endImpl(e: CanvasPointerInput) {
    if ('nativeEvent' in e && utility.end(e,world(e))) { if(host.current?.hasPointerCapture(e.pointerId))host.current.releasePointerCapture(e.pointerId); return }
    if (pencil.current) {
      const draft = pencil.current
      if (e.pointerId !== draft.input.pointerId) return
      try {
        draft.input.append(['nativeEvent' in e ? e.nativeEvent : e], draft.map, true, e.shiftKey)
        const n = freehandNode(draft.id, draft.input.samples, draft.settings, draft.zoom, draft.tool, draft.uiMode)
        cancelPencil(false)
        if (n.opacity > 0) editor.addFreehand(n)
        if (draft.actionToken) actionTrace.finish(draft.actionToken, editor.state.version !== draft.actionRevision ? ActionOutcome.committed : ActionOutcome.unchanged, ActionReason.none)
      } catch (error) {
        if (draft.actionToken) actionTrace.finish(draft.actionToken, ActionOutcome.rejected, ActionReason.validation)
        editor.notify(String(error))
      }
      cancelPencil()
      if (host.current?.hasPointerCapture(e.pointerId))
        host.current.releasePointerCapture(e.pointerId)
      return
    }
    const d = drag.current
    if (!d) {
      if (pendingSourceDrag.current && pendingSourceDrag.current.pointerId === e.pointerId) {
        pendingSourceDrag.current = null
        if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId)
      }
      return
    }
    if (e.pointerId !== d.pointerId) return
    clearMouseCaptureRecovery()
    if (d.session !== editor.sessionGeneration || d.page !== editor.state.page) {
      cancelQueuedMove(); if (d.gestureCursor && host.current) host.current.style.cursor = ''; drag.current = null; pendingBoardMove.current = null
      dropGestureFollow(); restoreGpuOverlays(); retainedMove.current?.restore(); setPanning(false); setRubber(null); clearMoveGuides()
      if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId)
      return
    }
    cancelQueuedMove()
    const release = screenPoint(e), last = d.lastScreen || d.screen, modifiers = d.lastModifiers
    const suppressReleaseRepaint = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && d.kind === 'move' && !!d.moved
    if (suppressReleaseRepaint) gpuMove.current?.setReleasingForCommit?.(true)
    let committedPointerEdit = false
    try {
    measureCpuStage(CpuStage.releaseFlush, () => {
      // Every gesture must consume the release position when a final move was
      // coalesced or absent. A no-motion handle click must remain a no-op.
      const changedModifiers = modifiers && (modifiers.shift !== e.shiftKey || modifiers.alt !== e.altKey ||
        modifiers.ctrl !== e.ctrlKey || modifiers.meta !== e.metaKey)
      const skipUnchangedMove = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
        d.kind === 'move' && !!d.moved && release.x === last.x && release.y === last.y && !changedModifiers
      if (d.kind !== 'create' && !skipUnchangedMove && (d.kind === 'move' || release.x !== last.x || release.y !== last.y ||
        (changedModifiers && d.sampledMovement))) move(e)
      if (d.kind==='move' && import.meta.env.VITE_DESIGN_CLIPPED_EARLY_RELEASE === '1')
        gpuMove.current?.prioritizeClippedRelease?.()
      const pending = pendingBoardMove.current
      if (pending) {
        const holdPoseUntilTarget = gpuMovedOverlays.current.size > 0
        pendingBoardMove.current = null; retainedMove.current?.restore()
        editor.preview(pending[0], pending[1], uiMode === 'figma' && d.kind === 'move')
        if (holdPoseUntilTarget) {
          heldGpuRelease.current = {
            epoch: editor.sessionGeneration,
            pageId: editor.state.page,
            ids: [...editor.state.selection],
            target: editor.state.doc,
          }
        }
      }
      // The K tool previews with a similarity matrix, then commits baked
      // geometry. Sketch export rejects scaled container transforms.
      if (d.kind === 'scale' && d.scaleFactor && d.scaleFactor !== 1 && d.scaleAnchorWorld) {
        try {
          const baked = scaleSubtreePatches(d.sourceDocument || editor.state.doc, d.ids, d.scaleFactor, d.scaleAnchorWorld)
          editor.preview(baked, undefined)
          publishLiveGeometry(d, baked)
        } catch (error) {
          editor.notify(error instanceof Error ? error.message : String(error))
        }
      }
    })
    if (d.actionToken && d.actionBefore) d.actionResolved = actionGeometry(editor.state.doc, d.ids)
    // Coalesced camera writes land synchronously before the gesture unwinds.
    flushView()
    if(d.sourceTap && distance(release,d.screen)<=3)onSelectSourcePoint?.(screenToWorld(d.view,release))
    if (d.gestureCursor && host.current) host.current.style.cursor = ''
    drag.current = null
    setActiveTransformKind(null)
    setPanning(false)
    if (host.current?.hasPointerCapture(e.pointerId))
      host.current.releasePointerCapture(e.pointerId)
    if (penRef.current && d.kind === 'vertex' && !d.node) {
      finishDragTrace(d, ActionOutcome.observed, ActionReason.unobserved)
      if (penRef.current.closed) finishPen('select')
      return
    }
    if (d.kind === 'create') {
      creationPointer(d, screenToWorld(d.view, release))
      d.screenDistance = Math.max(d.screenDistance || 0, distance(release, d.screen))
      const n = updateCreation(d, { shift: e.shiftKey, alt: e.altKey }, true)!
      editor.cancel()
      if (d.session !== editor.sessionGeneration || d.page !== editor.state.page) {
        setShapePreview(null)
        finishDragTrace(d, ActionOutcome.cancelled, ActionReason.staleSession)
        return
      }
      if (uiMode === 'sketch' && d.creationTool === 'hotspot' && d.creationClick) {
        const hit = displayedHit(d.start, true)
        if (hit && !['section', 'slice'].includes(editor.state.doc.nodes[hit]?.kind)) {
          setShapePreview(null)
          setRubber(null)
          editor.set({ tool: 'select', selection: [hit], sketchWire: true })
          finishDragTrace(d, ActionOutcome.observed, ActionReason.none)
          return
        }
      }
      const source = editor.state.doc
      const wrapEnclosed = uiMode === 'sketch' && (d.creationTool === 'frame' || d.creationTool === 'section') && !d.creationClick && !space.current
      const created = editor.change(`创建${n.name}`, document => {
        if (d.creationTool === 'text' && d.creationClick) {
          n.sizing = { ...defaultSizing(), ...n.sizing, width: 'hug', height: 'hug' }
          applyWholeTextStyle(n, { wrap: false })
        }
        if (d.creationTool === 'hotspot') authorSketchHotspot(document, n)
        if (n.graphic && document.schemaVersion < 23) document.schemaVersion = 23
        document.nodes[n.id] = n
        const page = document.pages.find(page => page.id === editor.state.page)!
        page.children.push(n.id)
        let containerId: string | undefined
        if (!space.current) {
          const center = apply(n.transform,{x:n.width/2,y:n.height/2})
          const sketchDrawnShape = uiMode === 'sketch' && !d.creationClick &&
            ['rectangle', 'ellipse', 'polygon', 'star', 'line', 'arrow', 'slice'].some(tool => tool === d.creationTool)
          const placementPoint = sketchDrawnShape ? d.start : center
          const parent = d.creationClick && d.figmaFrameClick ? d.figmaFrameClick.parent :
            canvasDropFrame(document,page.id,[n.id],placementPoint,e.metaKey || e.ctrlKey)
          if (parent) {
            containerId = parent
            page.children.splice(page.children.indexOf(n.id),1)
            document.nodes[parent].children.push(n.id)
            document.nodes[n.id].transform=multiply(inverse(worldMatrix(document,parent)),n.transform)
          }
        }
        if (wrapEnclosed) {
          const frame = document.nodes[n.id]
          const frameWorld = worldMatrix(document, n.id)
          const adopted = enclosedSketchFrameLayers(source, containerId ?? page.id, frameWorld, frame.width, frame.height, frame.kind === 'section')
          const siblings = containerId ? document.nodes[containerId].children : page.children
          for (const { id, transform } of adopted) {
            siblings.splice(siblings.indexOf(id), 1)
            frame.children.push(id)
            const child = document.nodes[id]
            child.transform = transform
            if (child.constraints) child.constraints = { ...child.constraints, referenceWidth: null, referenceHeight: null }
          }
        }
        if (!containerId) breakOpenPageMaskChain(document, page.children, document.nodes[n.id])
      }, [n.id])
      if (created.status === 'committed') {
        rememberCreatedPrimitive(n)
        if (uiMode === 'sketch' && d.creationTool === 'section')
          sketchSizes.current.section = { width: n.width, height: n.height }
        if (uiMode === 'figma' && d.creationTool === 'frame') rememberFigmaFrameSize(editor, n.id)
      }
      if (n.kind === 'text') {
        setTextEdit(n.id)
        // A held text ghost is a rectangle in the glyph color. Text preview
        // replaces the presented document, so that slab stayed up for the
        // whole inline edit and hid the characters.
        setHeldCreation(null)
      } else if (created.status === 'committed' && d.creationTool !== 'hotspot') {
        // Hold the filled ghost until this document is the presented frame.
        setHeldCreation({ node: n, document: editor.state.doc, session: editor.sessionGeneration, page: editor.state.page })
      }
      setShapePreview(null)
      if (created.status === 'committed' && d.session === editor.sessionGeneration && d.page === editor.state.page &&
          editor.state.tool === d.creationTool && !creationToolStaysArmed(d.creationTool, uiMode)) {
        editor.set({ tool: 'select' })
      }
    } else if(d.kind==='zoom') {
      const area=createBox(d.start,screenToWorld(d.view,release),false)
      const nextView = !e.altKey && area.width*d.view.zoom>=3 && area.height*d.view.zoom>=3
        ? fitBounds(area,{width:size.width,height:size.height},{padding:0})
        : zoomAt(d.view,zoomStep(d.view.zoom,e.altKey?-1:1,uiMode),release)
      const restoreTool = d.restoreToolAfterZoom
      editor.set(restoreTool && editor.state.tool === 'zoom' ? { view: nextView, tool: restoreTool } : { view: nextView })
    } else if (d.kind === 'marquee') {
      // A click on empty canvas already applied its selection on pointerdown.
      // Figma only commits a marquee after the same drag threshold as a move.
      const deep = d.forcedMarquee || deepSelectChord(e, shortcutPlatform())
      const plan = marqueeReleasePlan({
        sketch: !!d.sketchMarquee, shift: e.shiftKey, alt: e.altKey, deep: !!deep,
        multiselect: d.creationTool === 'multiselect', startedAdditive: !!d.additive,
        passedThreshold: dragThresholdPassed(d.screen, release, !!d.moved),
      })
      if (plan.apply) {
        // React's rubber-band state may still describe the previous move. The
        // committed selection uses the owner's actual final coordinates.
        const area = createBox(d.start, screenToWorld(d.view, release), false)
        const { doc, page } = editor.state
        editor.select(canvasMarqueeSelection(doc, page, d.originSelection,
          (d.pickIndex || index).query(area), area, { deep: plan.deep, contained: plan.contained,
            additive: plan.additive, toggle: plan.toggle, ignoreId: d.marqueeIgnoreId, sketch: d.sketchMarquee, topLevel: d.creationTool === 'marquee',
            scope: d.marqueeFrameScope,
            matching: marqueeUsesMatchingSelection({ sketch: !!d.sketchMarquee, deep: plan.deep, shift: e.shiftKey, startedWithShift: !!d.shiftMarquee }) }, editor.parentMap(doc)))
      }
    } else if(d.kind==='pivot') {
      // The origin is an editing handle, not document geometry or undo state.
    } else if ((d.kind === 'vertex' || d.kind === 'handle') &&
        release.x === d.screen.x && release.y === d.screen.y) {
      // Restoring a derived network can leave optional own-properties with
      // undefined values. The unchanged pointer gesture owns no authored edit;
      // restore its original snapshot and redo branch instead of committing
      // that representational difference as an empty history entry.
      editor.cancel()
      finishDragTrace(d, ActionOutcome.cancelled, ActionReason.none)
    } else if (d.kind === 'move' && !d.moved) {
      editor.cancel()
      finishDragTrace(d, ActionOutcome.cancelled, ActionReason.belowThreshold)
      if (uiMode === 'sketch' && d.alignmentReferenceClick) editor.set({ alignmentReference: d.alignmentReferenceClick })
      else if (d.clickSelection !== null && d.clickSelection !== undefined) editor.select(d.clickSelection)
    } else if (d.kind === 'crop') {
      const target = d.node
      const live = target && editor.state.doc.nodes[target.id]
      setCropRect(null)
      if (target && live) {
        const clampLocal = (point: Point) => {
          const local = apply(inverse(d.matrices[target.id]), point)
          return { x: Math.max(0, Math.min(live.width, local.x)), y: Math.max(0, Math.min(live.height, local.y)) }
        }
        const rect = createBox(clampLocal(d.start), clampLocal(screenToWorld(d.view, release)), false)
        if (rect.width >= 1 && rect.height >= 1) void applyCrop(target.id, rect)
        else editor.notify('裁切区域过小，未应用')
      }
    } else {
      // Keep the pointer preview up across the commit notification. Exact
      // pixels of this document replace it; cancel paths are not holding.
      gestureFollow.current?.holdForCommit()
      if (gpuMovedOverlays.current.size > 0 && !heldGpuRelease.current) {
        heldGpuRelease.current = {
          epoch: editor.sessionGeneration,
          pageId: editor.state.page,
          ids: [...editor.state.selection],
          target: editor.state.doc,
        }
      }
      if(d.kind==='move'||d.kind==='rotate')gpuMove.current?.releaseInput?.(d.kind)
      const releaseWorld = screenToWorld(d.view, release)
      if (d.kind === 'move' && d.duplicating) editor.finishMoveDuplication(releaseWorld)
      const notice = d.kind === 'move' ? editor.finishCanvasMove(d.movePlacementPoint ?? releaseWorld,
        !d.moveFromAnywhere && deepSelectChord(e, shortcutPlatform()), shortcutPlatform() === 'mac' && e.ctrlKey, space.current,
        uiMode === 'figma' && !d.duplicating) : undefined
      const commitResult = editor.commit()
      committedPointerEdit = commitResult?.status === 'committed'
      gestureFollow.current?.waitFor(editor.state.doc)
      if (heldGpuRelease.current) {
        heldGpuRelease.current = {
          epoch: editor.sessionGeneration,
          pageId: editor.state.page,
          ids: [...editor.state.selection],
          target: editor.state.doc,
        }
      }
      if (uiMode === 'sketch' && d.parameter === 'gradientStop' && d.node && d.materialFill !== undefined && d.materialStop !== undefined) {
        const paint = editor.state.doc.nodes[d.node.id]?.fills[d.materialFill]
        if (paint?.stops[d.materialStop]) setGradientKeyboardTarget({ nodeId: d.node.id, paintId: paint.id,
          index: d.materialStop, session: d.session, page: d.page, revision: editor.state.version })
      }
      if(d.kind==='rotate'&&d.rotationCenter)setOrigin(originFromWorld(d.rotationCenter))
      if (notice) editor.notify(notice)
      if (d.kind === 'move' && d.duplicating && d.ids.every(id => editor.state.doc.nodes[id]))
        editor.rememberDuplication(commitResult, d.ids, new Map(d.ids.map(id => [id, d.matrices[id]])))
    }
    endGpuMove()
    } finally {
      if (suppressReleaseRepaint) gpuMove.current?.setReleasingForCommit?.(false)
    }
    if (committedPointerEdit) notifyDocumentCommit('edit')
    if (heldGpuRelease.current && !['pan', 'zoom', 'pivot', 'marquee', 'crop', 'create'].includes(d.kind) && !(d.kind === 'move' && !d.moved))
      syncHeldGpuRelease()
    else
      restoreGpuOverlays()
    finishDragTrace(d, ['pan','zoom','pivot','marquee'].includes(d.kind) ? ActionOutcome.observed : d.kind === 'crop' ? ActionOutcome.unsupported : undefined, d.kind === 'crop' ? ActionReason.unobserved : ActionReason.none)
    const previousTap = handleTap.current
    handleTap.current = null
    const handle = d.kind === 'resize' && editor.state.tool === 'select' ? d.handle
      : d.kind === 'vertex' && editor.state.tool === 'vector' ? d.vertex : undefined
    // Figma also resets sizing from an edge double-click, so resize taps are
    // remembered in both modes; vector anchor taps stay Sketch-only.
    if ((uiMode === 'sketch' || d.kind === 'resize') && handle !== undefined && d.ids.length === 1 && d.originSelection.length === 1 && e.button === 0 &&
        !e.shiftKey && !e.metaKey && !e.ctrlKey && !d.sampledMovement &&
        release.x === d.screen.x && release.y === d.screen.y) {
      const id = d.ids[0], revision = editor.state.version
      // Pointer capture retargets click and dblclick to the canvas, so keep
      // the completed handle and its owner from the pointer gesture.
      const paired = previousTap?.id === id && previousTap.handle === handle && previousTap.alt === e.altKey &&
        previousTap.session === d.session && previousTap.page === d.page && previousTap.revision === revision
      handleTap.current = { id, handle, session: d.session, page: d.page, revision, screen: release, alt: e.altKey, paired }
    }
    const previousTitleTap = titleTap.current
    titleTap.current = null
    if (d.frameTitleHitId && e.button === 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
        !d.sampledMovement && release.x === d.screen.x && release.y === d.screen.y) {
      const id = d.frameTitleHitId, revision = editor.state.version
      const paired = previousTitleTap?.id === id && previousTitleTap.session === d.session &&
        previousTitleTap.page === d.page && previousTitleTap.revision === revision
      titleTap.current = { id, session: d.session, page: d.page, revision, screen: release, paired }
    }
    setRubber(null)
    clearMoveGuides()
  }
  async function applyCrop(id: string, rect: Bounds, paintId?: string) {
    const generation = editor.sessionGeneration
    const version = editor.state.version, page = editor.state.page, epoch = pendingOperationEpoch(editor)
    try {
      const source = editor.state.doc.nodes[id]
      const fill = source?.fills.find(f => f.kind === 'image' && f.visible && f.image && (paintId === undefined || f.id === paintId))
      if (!source || !fill?.image) return
      const natural = !fill.transform && fill.fit !== 'stretch' ? await imageNaturalSize(fill.image) : undefined
      if (!mounted.current || editor.sessionGeneration !== generation || editor.state.version !== version || editor.state.page !== page || pendingOperationEpoch(editor) !== epoch) return
      const live = editor.state.doc.nodes[id]
      const liveFill = live?.fills.find(f => f.id === fill.id && f.kind === 'image' && f.visible && f.image)
      if (!live || !liveFill) return
      const result = cropImageNode({ width: live.width, height: live.height, transform: live.transform }, liveFill, rect, natural)
      editor.update(
        [id],
        (n) => {
          n.transform = result.transform
          n.width = result.width
          n.height = result.height
          const target = n.fills.find(f => f.id === fill.id)
          if (target) {
            target.transform = result.fillTransform
            if (paintId !== undefined) delete target.tile
          }
        },
        '裁切图片',
      )
    } catch (error) {
      editor.notify(error instanceof Error ? error.message : String(error))
    }
  }
  const vectorNode = useMemo(() => {
    const n = state.tool === 'vector' && state.selection.length === 1 ? state.doc.nodes[state.selection[0]] : null
    try{return n && editor.topSelection().includes(n.id) && !['frame', 'section', 'group', 'text'].includes(n.kind) ? { ...n, network: editablePointNetwork(n,uiMode === 'sketch') } : null}catch{return null}
  }, [state.tool, state.selection, state.doc, uiMode])
  const vectorVertices = useMemo(() => vectorNode?.network ? vertexIndex(vectorNode.network) : undefined, [vectorNode?.network])
  const vectorDegrees = useMemo(() => vectorNode?.network ? vectorVertexDegrees(vectorNode.network) : undefined, [vectorNode?.network])
  const vectorBarNode = useMemo(() => {
    if (!['vector', 'bend', 'cut', 'paint-bucket'].includes(state.tool) || state.selection.length !== 1) return null
    const candidate = state.doc.nodes[state.selection[0]]
    return isVectorEditableNode(candidate) ? candidate : null
  }, [state.tool, state.selection, state.doc])
  const hoverProbe = useRef<VectorHoverProbe>({
    zoom: 1,
    worldFromClient: () => null,
    hit: () => null,
    node: () => undefined,
    matrix: () => null,
    cutMatrix: () => null,
  })
  useLayoutEffect(() => {
    if (nativeSource || openingSource || !geometryReady || !pendingSourceDrag.current || drag.current || pencil.current) return
    const pending = pendingSourceDrag.current
    pendingSourceDrag.current = null
    const s = editor.state
    const capturedView = { ...s.view }
    displayViewRef.current = capturedView
    const lastModifiers = {
      shift: pending.lastEvent.shiftKey,
      alt: pending.lastEvent.altKey,
      ctrl: pending.lastEvent.ctrlKey,
      meta: pending.lastEvent.metaKey,
    }
    if (['select', 'multiselect', 'scale'].includes(s.tool)) {
      const ids = editor.topSelection()
      if (ids.length > 0 && !editor.selectionSplitsLocked()) {
        const sourceDocument = s.doc
        const sourceParents = editor.parentMap(sourceDocument)
        const sourceEntries = scene(sourceDocument, s.page)
        const matrices = Object.fromEntries(ids.map((id) => [id, worldMatrix(sourceDocument, id, sourceParents)]))
        const selectedSet = new Set(ids)
        const currentBox = unionBounds(sourceEntries.filter((v) => selectedSet.has(v.id)).map((v) => v.bounds))
        drag.current = {
          pointerId: pending.pointerId,
          session: editor.sessionGeneration,
          page: s.page,
          kind: 'move',
          creationTool: s.tool,
          start: pending.startLocalWorld,
          screen: pending.startScreen,
          view: capturedView,
          ids,
          originalIds: [...ids],
          sourceDocument,
          sourceParents,
          sourceEntries,
          parentMatrices: Object.fromEntries(ids.map((id) => [id, worldMatrix(sourceDocument, sourceParents.get(id)!, sourceParents)])),
          matrices,
          sizes: Object.fromEntries(
            ids.map((id) => {
              const n = sourceDocument.nodes[id]
              return [
                id,
                {
                  width: n.width,
                  height: n.height,
                  transform: [...n.transform] as Matrix,
                  sizing: n.sizing,
                  network: n.network,
                },
              ]
            }),
          ),
          box: currentBox,
          originSelection: [...s.selection],
          clickSelection: null,
          moved: false,
          lastInput: pending.lastEvent,
          lastScreen: pending.lastScreen,
          lastModifiers,
        }
        editor.begin('移动图层')
        if (pending.moved) moveCallback.current(pending.lastEvent)
        return
      }
      if (ids.length === 0) {
        drag.current = {
          pointerId: pending.pointerId,
          session: editor.sessionGeneration,
          page: s.page,
          kind: 'marquee',
          creationTool: s.tool,
          start: pending.startLocalWorld,
          screen: pending.startScreen,
          view: capturedView,
          ids: [],
          matrices: {},
          box: emptyBox,
          additive: pending.lastEvent.shiftKey || s.tool === 'multiselect',
          sketchMarquee: uiMode === 'sketch',
          shiftMarquee: uiMode === 'figma' && pending.lastEvent.shiftKey,
          forcedMarquee: false,
          marqueeIgnoreId: null,
          originSelection: [...s.selection],
          moved: false,
          pickIndex: new SpatialIndex(scene(s.doc, s.page)),
          lastInput: pending.lastEvent,
          lastScreen: pending.lastScreen,
          lastModifiers,
        }
        setRubber({ ...pending.startLocalWorld, width: 0, height: 0 })
        if (pending.moved) moveCallback.current(pending.lastEvent)
      }
      return
    }
    if (!['vector', 'width', 'shape-builder', 'hand', 'zoom', 'pen', 'pencil', 'brush', 'marker', 'washi-tape', 'crop', 'eraser'].includes(s.tool)) {
      drag.current = {
        pointerId: pending.pointerId,
        session: editor.sessionGeneration,
        page: s.page,
        kind: 'create',
        creationTool: s.tool,
        creationSeed: seedForTool(s.tool === 'hotspot' ? 'rectangle' : s.tool as ShapeCreationKind | 'graphic'),
        start: pending.startLocalWorld,
        pointer: pending.startLocalWorld,
        screenDistance: 0,
        modifiers: { shift: pending.lastEvent.shiftKey, alt: pending.lastEvent.altKey },
        screen: pending.startScreen,
        view: capturedView,
        ids: [],
        matrices: {},
        box: emptyBox,
        originSelection: [...s.selection],
        moved: false,
        lastInput: pending.lastEvent,
        lastScreen: pending.lastScreen,
        lastModifiers,
      }
      if (uiMode === 'figma' && s.tool === 'frame') {
        const parent = canvasDropFrame(s.doc, s.page, [], pending.startLocalWorld)
        drag.current.figmaFrameClick = { parent, size: parent ? undefined : lastFigmaFrameSize(editor) }
      }
      setRubber({ ...pending.startLocalWorld, width: 0, height: 0 })
      editor.begin('绘制形状')
      updateCreation(drag.current, { shift: pending.lastEvent.shiftKey, alt: pending.lastEvent.altKey })
      if (pending.moved) moveCallback.current(pending.lastEvent)
    }
  }, [nativeSource, openingSource, geometryReady, state.doc, state.page, state.selection, editor, uiMode])
  useEffect(()=>{
    if(state.tool!=='vector'||state.selection.length!==1||vectorNode)return
    const n=state.doc.nodes[state.selection[0]]
    if(n?.vectorGeometry){try{editablePointNetwork(n)}catch(error){editor.set({tool:'select'});editor.notify(String(error))}}
  },[state.tool,state.selection,state.doc,vectorNode,editor])
  const widthNode =
    state.tool === 'width' && state.selection.length === 1
      ? state.doc.nodes[state.selection[0]]
      : null
  const widthHandles = useMemo(
    () =>
      widthNode?.strokes[state.widthStroke]?.widthProfile?.length
        ? kernelStrokeHandles(widthNode, state.widthStroke)
        : [],
    [widthNode, state.widthStroke],
  )
  function replayDragModifiers(event: KeyboardEvent) {
    const active = drag.current
    if (!active || !['move', 'resize', 'scale', 'rotate', 'parameter', 'width', 'handle', 'vertex', 'zoom'].includes(active.kind)) return false
    // A key can arrive before the first animation frame. Consume that latest
    // owner sample now, so an older queued modifier state cannot overwrite it.
    const input = queuedMove.current?.event || active.lastInput
    if (!input || input.pointerId !== active.pointerId) return false
    cancelQueuedMove()
    move({ ...input, shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey })
    return true
  }
  function startWidth(e: React.PointerEvent, h: StrokeHandle, side: 'left' | 'right') {
    if (!widthNode || !editor.topSelection().includes(widthNode.id) || e.button !== 0 || !e.isPrimary || drag.current || pencil.current) return
    if (!displayedSnapshot) return
    if (e.ctrlKey && /Mac|iPhone|iPad/.test(navigator.platform)) return
    cancelQueuedMove()
    e.stopPropagation()
    e.preventDefault()
    host.current!.setPointerCapture(e.pointerId)
    actionTrace.event(CanvasAction.grab, ActionSource.pointer, ActionOutcome.observed, ActionReason.none, { modifiers: modifierBits(e) })
    editor.begin('调整描边宽度')
    drag.current = {
      pointerId: e.pointerId,
      session: editor.sessionGeneration, page: state.page,
      kind: 'width',
      start: world(e),
      screen: screenPoint(e),
      view: { ...displayViewRef.current },
      ids: [widthNode.id],
      matrices: { [widthNode.id]: worldMatrix(state.doc, widthNode.id) },
      box: selectionBox,
      node: structuredClone(widthNode),
      originSelection: state.selection,
      widthHandle: h,
      widthSide: side,
      widthIndex: state.widthStroke,
    }
  }
  async function drop(e: React.DragEvent) {
    e.preventDefault()
    if (devInspect || !displayedSnapshot || !geometryReady) return
    const p = world(e)
    const generation = editor.sessionGeneration, page = editor.state.page, epoch = pendingOperationEpoch(editor)
    let pageChanged = false
    const unsubscribe = editor.subscribe(() => { if (editor.state.page !== page) pageChanged = true })
    const maxPixels = editor.state.doc.colorManagement ? 8_388_608 : 16_777_216
    const current = () => mounted.current && !pageChanged && pendingOperationEpoch(editor) === epoch && editor.sessionGeneration === generation && editor.state.page === page
    try {
      const componentId = e.dataTransfer.getData('application/x-forma-component')
      if (componentId) {
        editor.insertComponent(componentId, p)
        return
      }
      for (const file of e.dataTransfer.files) {
        if (!current()) return
        const image = await imageData(file, maxPixels, editor.state?.doc?.colorManagement)
        if (!current()) return
        if (image.resized)
          editor.notify(`图片超过 ${Math.floor(maxPixels / 1e4)} 万像素预算，已降采样至 ${image.width}×${image.height}`)
        const k = Math.min(1, 600 / image.width, 600 / image.height)
        const width = image.width * k, height = image.height * k
        const imageNode = node('rectangle', p.x, p.y, width, height)
        imageNode.name = file.name
        imageNode.fills = [{ ...paint('#ffffff'), kind: 'image', image: image.data }]
        const inserted = editor.change('导入图片', (doc) => {
          doc.nodes[imageNode.id] = imageNode
          doc.pages.find(page => page.id === editor.state.page)?.children.push(imageNode.id)
        }, [imageNode.id])
        if (inserted?.status === 'committed' && image.animation === 'first-frame') editor.notify(GIF_FIRST_FRAME_RULE)
      }
    } catch (error) {
      if (current()) editor.notify(String(error))
    } finally {
      unsubscribe()
    }
  }
  const penMatrix = pen?.id ? worldMatrix(state.doc, pen.id) : identity()
  const textPathNode = useMemo(() => {
    if (state.tool !== 'select' || state.selection.length !== 1 || textEdit || hidePanChrome || ownedDrag) return null
    const candidate = state.doc.nodes[state.selection[0]]
    return candidate && !candidate.locked && candidate.kind === 'text' && candidate.textPath ? candidate : null
  }, [state.tool, state.selection, state.doc, textEdit, hidePanChrome, ownedDrag])
  const startTextPathHandleDrag = (nodeId: string, mode: 'offset' | 'normal', event: React.PointerEvent<SVGElement>) => {
    if (event.button !== 0 || editor.interactionActive || !commitPendingEdits(editor)) return
    const initial = editor.state.doc.nodes[nodeId], binding = initial?.textPath
    if (!binding || initial.locked) return
    const matrix = worldMatrix(editor.state.doc, nodeId)
    if (Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) < 1e-12) return
    const nodeInv = inverse(matrix)
    if (!nodeInv.every(Number.isFinite)) return
    const polyline = buildTextPathPolyline(binding.network, binding.reverse)
    const sample = sampleTextPathAtDistance(binding.network, binding.offset, binding.normal, binding.reverse, polyline)
    if (!sample) return
    start(event, 'parameter', undefined, nodeId)
    const gesture = drag.current
    if (gesture?.kind !== 'parameter' || gesture.node?.id !== nodeId) return
    gesture.textPath = { mode, polyline, inverse: nodeInv, normal: sample.normalVec }
    editor.begin(mode === 'offset' ? '沿路径偏移' : '路径基线偏移')
  }
  const penLocalCursor = pen && cursor ? (pen.id ? apply(inverse(penMatrix), cursor) : cursor) : null
  const affordance = pen && penLocalCursor ? penAffordance(pen, penKeys.shift && pen.last ? (() => {
    const from = pen.network.vertices.find(vertex => vertex.id === pen.last)
    return from ? apply(inverse(penMatrix), constrainToAngles(apply(penMatrix, from), cursor!)) : penLocalCursor
  })() : penLocalCursor, PEN_HIT_PX / zoom, penKeys.alt) : null
  const selectionChromeOn = !hideSelection && !hidePanChrome && marqueePreview === null && !!selected.length && !['vector', 'width', 'pencil', 'brush', 'marker', 'washi-tape'].includes(state.tool)
  const measurementLabels = (overlay.commands.labels ?? []).filter(label => label.kind === 'measurement')
  const keyboardTarget = uiMode === 'figma' && keyboardPlacesTool(state.tool) && size.width > 0 && size.height > 0 &&
    !hidePanChrome && !keyboardMark && !ownedDrag && !textEdit && !editor.interactionActive && !state.busy
    ? worldToScreen(displayView, keyboardPlacementPoint(displayView, size,
      geometryReadyRef.current && (state.snapPixels || state.tool === 'frame' || state.tool === 'section')))
    : undefined
  const wasObjectDragging = useRef(false)
  const activeObjectDragging = ownedDrag?.kind === 'move' && ownedDrag.moved && !ownedDrag.duplicating
  const holdObjectDragging = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
    !activeObjectDragging && wasObjectDragging.current && !editor.interactionActive &&
    presentationScopeMatches && !!presented && !presented.preview && presented.document !== renderedDocument
  wasObjectDragging.current = activeObjectDragging || holdObjectDragging
  hoverProbe.current = {
    zoom,
    worldFromClient: (x, y) => {
      if (!host.current) return null
      return screenToWorld(displayViewRef.current, screenPoint({ clientX: x, clientY: y }))
    },
    hit: point => displayedHit(point, true),
    node: id => editor.state.doc.nodes[id],
    matrix: id => currentScene.entry(id)?.matrix ?? null,
    cutMatrix,
  }
  // The camera-free shell serves navigation tools only. Anything that places
  // itself from the camera in render scope — text and title editing, placing,
  // comments, keyboard placement, crop, prototype badges, source reading, the
  // startup preview, a rotation readout, the Sketch variant button — keeps the
  // legacy render on every camera frame.
  const sketchVariantNode = uiMode === 'sketch' && state.selection.length === 1 ? state.doc.nodes[state.selection[0]] : undefined
  const cameraFreeActive = cameraFreeFlag && CAMERA_FREE_TOOLS.includes(state.tool) &&
    !openingSource && !nativeSource && !prepareSourceDisplay && !showStartup &&
    !textEdit && !frameTitleEdit && !state.commentDraft && !(!inspectorVisible && state.commentSelection) && !isPlaceQueueCurrent(editor, placeImageState) &&
    !keyboardTarget && !keyboardMark && !editPreviewVisible && !activeCropNode && drag.current?.kind !== 'rotate' &&
    !figmaPrototype && !sketchInteraction && !selectedMaterialBox && !pickSourceMaterial &&
    !(sketchVariantNode && (sketchVariantNode.component || sketchVariantNode.componentSet))
  cameraFreeActiveRef.current = cameraFreeActive
  shellStore.active.current = cameraFreeActive
  // Camera-following leaves. With the flag off a leaf is an ordinary element of this
  // render, exactly as before the flag existed; with it on the leaf owns a camera
  // subscription (CanvasCameraLeaf) and follows the camera without a shell render.
  const cameraLeaf = cameraFreeFlag
    ? (children: (camera: View, display: CanvasCamera) => React.ReactNode) =>
        <CanvasCameraLeaf editor={editor} display={overlayCamera}>{children}</CanvasCameraLeaf>
    : (children: (camera: View, display: CanvasCamera) => React.ReactNode) => children(view, displayView)
  return (
    <div
      ref={host}
      id="design-canvas-view"
      tabIndex={-1}
      role="application"
      aria-label={chromeCopy.canvasEditor}
      className={`canvas canvas-${state.tool}${state.tool==='zoom'&&measureKeys.alt?' canvas-zoom-out':''}${(ownedDrag?.duplicating ||
        (measureKeys.alt && state.tool === 'select' && !spaceHeld && !ownedDrag?.moveFromAnywhere &&
          (!drag.current || drag.current.kind === 'move') &&
          !(uiMode === 'sketch' && shortcutPlatform() === 'mac' && measureKeys.deep && selected.length))) ? ' canvas-alt-duplicate' : ''}${spaceHeld ? ' canvas-space-held' : ''}${panning ? ' canvas-panning' : ''}${activeObjectDragging || holdObjectDragging ? ' canvas-object-dragging' : ''}`}
      data-testid="canvas" data-pen-affordance={affordance || undefined} aria-busy={state.busy}
      data-design-check-preview={!!checkPreview && checkPreview === presented?.document || undefined}
      data-dev-mode={devInspect ? 'on' : 'off'}
      data-creation-kind={shapePreview?.kind}
      data-frame-crop={cropFrame || undefined}
      data-transform-gesture={drag.current?.kind}
      data-rotation-shortcut={rotationShortcutActive ? 'armed' : undefined}
      style={marqueeKeyHeld || state.tool === 'marquee' ? { cursor: 'crosshair' }
        : drag.current?.gestureCursor && ['rotate', 'resize', 'scale'].includes(drag.current.kind) ? { cursor: drag.current.gestureCursor }
        : rotationShortcutActive ? { cursor: transformHandles[0]?.rotateCursor }
        : undefined}
      onPointerDownCapture={e => {
        // Pen priority and touch gestures claim the pointer before any handle,
        // chrome or ownership check on the canvas surface. Chrome keeps its own
        // input so a finger can still work the panels.
        if ((e.pointerType === 'pen' || e.pointerType === 'touch') &&
            e.target instanceof Element && !e.target.closest(canvasChromeSelector) &&
            gesturePointerDown(e)) { e.stopPropagation(); return }
        if (keyboardBox.current && e.target instanceof Node && host.current?.contains(e.target)) {
          closeKeyboardBox()
          e.preventDefault(); e.stopPropagation()
          return
        }
        // Capture before transform/layout handles, so held X cannot resize or
        // move an existing selection. Canvas controls keep their own input.
        if ((!marqueeHeld.current && editor.state.tool !== 'marquee') || uiMode !== 'sketch' ||
            drag.current || pencil.current || utility.active() || space.current || editor.state.tool === 'hand' ||
            e.button !== 0 || !(e.target instanceof Element) || !host.current?.contains(e.target) ||
            e.target.closest(canvasChromeSelector) || shortcutTargetOwnsKeyboard(e.target)) return
        marqueeTapCommand.current = null
        cancelQueuedMove(); start(e, 'marquee'); e.stopPropagation()
      }}
      onPointerDown={(e) => {
        // A handle that already claimed this pointer must keep its gesture.
        if (drag.current) return
        cancelQueuedMove()
        start(e)
      }}
      onPointerMoveCapture={e => {
        if ((e.target as Element).closest('[data-frame-adjacent]')) return
        // Scrollbar gestures stop propagation. Clear a previous canvas
        // target before that boundary, including any queued hover sample.
        if (!drag.current && !pencil.current && !utility.active() && e.target instanceof Element && e.target.closest(canvasChromeSelector)) {
          cancelQueuedMove(); hoverPoint.current = null; editor.pointerLocation = null; editor.pointerScreen = null; editor.hoverLayer(null, 'canvas')
        }
      }}
      onPointerMove={queuePointerMove}
      onPointerLeave={() => {
        if (!drag.current) { cancelQueuedMove(); cursorPoint.current = null; setCursor(null) }
        editor.pointerLocation = null; editor.pointerScreen = null; hoverPoint.current = null; editor.hoverLayer(null, 'canvas')
      }}
      onPointerUp={end}
      onPointerCancel={(e) => {
        if (e.pointerType === 'pen' || e.pointerType === 'touch') gesturePointerEnd(e.pointerId)
        utility.cancel(e.pointerId)
        if (pendingSourceDrag.current?.pointerId === e.pointerId) {
          pendingSourceDrag.current = null
          if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId)
        }
        // A late cancel from a retired pointer must not cancel a replacement
        // editor transaction after session/page cleanup has dropped its drag.
        if (!pencil.current && !drag.current) return
        if (pencil.current && e.pointerId !== pencil.current.input.pointerId) return
        if (drag.current && e.pointerId !== drag.current.pointerId) return
        clearMouseCaptureRecovery()
        desktopPet.stopNavigation()
        cancelQueuedMove()
        if(drag.current?.kind==='pivot'&&drag.current.originalPivot)setOrigin(drag.current.originalPivot)
        flushView()
        cancelPencil()
        setShapePreview(null)
        setHeldCreation(null)
        const cancelledDraft = drag.current
        editor.cancel()
        finishDragTrace(cancelledDraft, ActionOutcome.cancelled, ActionReason.pointerCancel)
        if (cancelledDraft?.gestureCursor && host.current) host.current.style.cursor = ''
        drag.current = null
        setActiveTransformKind(null)
        setPanning(false)
        setRubber(null)
        if (cancelledDraft?.kind === 'vertex' && !cancelledDraft.node && penRef.current?.closed) finishPen('select')
        restoreCancelledMarqueeSelection(cancelledDraft)
      }}
      onLostPointerCapture={(e) => {
        if (e.pointerType === 'touch' && pinch.current?.ids.includes(e.pointerId) &&
            host.current?.hasPointerCapture(e.pointerId)) return
        if(utility.active())utility.cancel(e.pointerId)
        // A captured finger that vanished must not stay in the gesture pair.
        if (e.pointerType === 'pen' || e.pointerType === 'touch') gesturePointerEnd(e.pointerId)
        if (pencil.current?.input.pointerId === e.pointerId) cancelPencil()
        const draft = drag.current
        if (draft?.pointerId === e.pointerId && !recoverMouseCapture(e, draft))
          cancelCapturedDrag(draft, ActionReason.lostCapture)
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={drop}
      onContextMenu={e => {
        if (!host.current?.contains(e.target as Node)) return
        if (shortcutTargetOwnsKeyboard(e.target)) return
        e.preventDefault()
        if (drag.current || pencil.current || editor.interactionActive || !geometryReady || !displayedSnapshot) return
        if (!commitPendingEdits(editor)) return
        const displayedIndex = getDisplayedIndex()
        if (!displayedIndex) {
          const point = world(e)
          if (uiMode === 'sketch' && editor.state.selection.length) editor.select([])
          host.current?.focus({ preventScroll: true })
          setContextMenu({ x: e.clientX, y: e.clientY, worldPoint: point, candidates: [], origin: 'empty-canvas' })
          return
        }
        if (document.activeElement instanceof HTMLElement && document.activeElement !== host.current) {
          document.activeElement.blur()
        }
        const point = world(e)
        const shown = displayedSnapshot.document, parents = editor.parentMap(), shownParents = editor.parentMap(shown)
        const outlinesAtPoint = outlineScene ? outlineHits(outlineScene, point, zoom) : []
        const rawCandidates = outlinesAtPoint.length ? outlinesAtPoint.map(entry => ({
          id: entry.id, name: state.doc.nodes[entry.id].name, locked: entry.locked, hidden: entry.hidden,
        })) : displayedIndex.query({ x: point.x - 3 / zoom, y: point.y - 3 / zoom, width: 6 / zoom, height: 6 / zoom }).reverse().filter(entry => {
          if (!interactivePath(editor.state.doc, editor.state.page, entry.id, true, parents).length) return false
          const n = shown.nodes[entry.id]
          return kernelHitWorld(n, point, entry.matrix, zoom) && !entry.ancestors.some(id => {
            const parent = shown.nodes[id]
            return parent.clip && !kernelFillWorld(parent, point, worldMatrix(shown, id, shownParents), zoom)
          })
        }).map(entry => ({ id: entry.id, name: editor.state.doc.nodes[entry.id].name,
          locked: entry.locked || !interactivePath(editor.state.doc, editor.state.page, entry.id, false, parents).length }))
        // Groups have no paint for kernelHitWorld, so the picker must add the
        // hit leaf's full authored ancestry. Rows read outermost first; equal
        // depths keep front-to-back stacking.
        const sceneRows = new Map(displayedIndex.entries.map((entry, rank) => [entry.id, { entry, rank }]))
        const layerRows = new Map<string, { id: string; name: string; locked: boolean; hidden?: boolean }>()
        for (const candidate of rawCandidates) {
          const row = sceneRows.get(candidate.id)
          if (!row) { layerRows.set(candidate.id, candidate); continue }
          for (const id of [...row.entry.ancestors, row.entry.id]) {
            if (layerRows.has(id)) continue
            const ancestor = sceneRows.get(id), node = editor.state.doc.nodes[id]
            if (!ancestor || !node) continue
            layerRows.set(id, { id, name: node.name,
              locked: ancestor.entry.locked || !interactivePath(editor.state.doc, editor.state.page, id, false, parents).length,
              hidden: ancestor.entry.hidden })
          }
        }
        const candidates = [...layerRows.values()].sort((left, right) => {
          const a = sceneRows.get(left.id), b = sceneRows.get(right.id)
          const depth = (a?.entry.depth ?? 0) - (b?.entry.depth ?? 0)
          return depth || (b?.rank ?? 0) - (a?.rank ?? 0)
        })
        if (!devInspect && opensDirectLayerPicker(uiMode, e, shortcutPlatform())) {
          setLayerMenuPreview(null)
          host.current?.focus({ preventScroll: true })
          setContextMenu(candidates.length ? {
            x: e.clientX, y: e.clientY, worldPoint: point, candidates, origin: 'canvas', layerPickerOnly: true,
          } : null)
          return
        }
        const hit = (candidates[0]?.locked ? candidates[0].id : displayedHit(point)) || candidates[0]?.id
        if (devInspect) {
          if (hit) return
          host.current?.focus({ preventScroll: true })
          setContextMenu({ x: e.clientX, y: e.clientY, worldPoint: point, candidates: [], origin: 'empty-canvas' })
          return
        }
        if (hit && !editor.state.selection.includes(hit)) editor.select([hit])
        else if (!hit && uiMode === 'sketch' && editor.state.selection.length) editor.select([])
        host.current?.focus({ preventScroll: true })
        setContextMenu({ x: e.clientX, y: e.clientY, worldPoint: point, candidates, origin: hit ? 'canvas' : 'empty-canvas' })
      }}
      onDoubleClick={(e) => {
        if(nativeSource||openingSource){
          if(e.target instanceof Element&&e.target.closest(canvasChromeSelector))return
          if(e.button===0){
            const pt=screenToWorld(editor.flushPendingView(),{x:e.clientX-e.currentTarget.getBoundingClientRect().left,y:e.clientY-e.currentTarget.getBoundingClientRect().top})
            if(onInteractSourcePoint&&editor.state.tool!=='hand'&&!space.current){
              sourceTransitionFromEpoch.current=editor.sessionGeneration
              onInteractSourcePoint(pt,{
                doubleClick:true,
                deep:deepSelectChord(e,shortcutPlatform()),
                additive:e.shiftKey,
                viewportSize:size,
                onEditText:id=>setTextEdit(id),
              })
            }else{
              onOpenSourcePoint?.(pt)
            }
          }
          return
        }
        const tTap = titleTap.current
        titleTap.current = null
        if (!devInspect && e.button === 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
            ['select', 'multiselect', 'scale'].includes(editor.state.tool) && !space.current && !penRef.current &&
            !drag.current && !editor.interactionActive && !editor.state.busy && host.current?.contains(e.target as Node)) {
          const directTitleId = e.target instanceof Element ? e.target.closest('[data-frame-title]')?.getAttribute('data-frame-title') : null
          const pt = screenPoint(e)
          const tapTitleId = tTap?.paired && tTap.session === editor.sessionGeneration && tTap.page === editor.state.page &&
            tTap.revision === editor.state.version && Math.abs(tTap.screen.x - pt.x) < 4 && Math.abs(tTap.screen.y - pt.y) < 4
            ? tTap.id : null
          const titleTarget = frameTitleHit(editor.state.doc, editor.state.page, directTitleId ?? tapTitleId)
          if (titleTarget && commitPendingEdits(editor)) {
            const targetNode = editor.state.doc.nodes[titleTarget]
            if (targetNode && !targetNode.locked) {
              e.preventDefault()
              editor.select([titleTarget])
              const nextEdit: FrameTitleEditState = {
                id: titleTarget,
                session: editor.sessionGeneration,
                page: editor.state.page,
                draft: targetNode.name,
                initial: targetNode.name,
              }
              frameTitleEditRef.current = nextEdit
              setFrameTitleEdit(nextEdit)
              return
            }
          }
        }
        if (devInspect || !displayedSnapshot || ['pencil', 'brush', 'marker', 'washi-tape', 'hand'].includes(editor.state.tool) || space.current) return
        const displayedIndex = getDisplayedIndex()
        if (!displayedIndex) return
        if (penRef.current) {
          finishPen()
          return
        }
        if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
          const hitId = displayedHit(world(e))
          if (hitId && requestImageCrop(editor, hitId)) {
            e.preventDefault()
            editor.select([hitId])
            return
          }
        }
        const tap = handleTap.current
        handleTap.current = null
        if (tap?.paired && tap.alt === e.altKey && (!e.altKey || (typeof tap.handle === 'number' && tap.handle >= 4)) && e.button === 0 &&
            !e.shiftKey && !e.metaKey && !e.ctrlKey && host.current?.contains(e.target as Node)) {
          const live = editor.state
          const matchesTap = () => !drag.current && !editor.interactionActive && !editor.state.busy &&
            editor.sessionGeneration === tap.session && editor.state.page === tap.page && editor.state.version === tap.revision &&
            editor.state.tool === (typeof tap.handle === 'number' ? 'select' : 'vector') &&
            editor.state.selection.length === 1 && editor.topSelection()[0] === tap.id
          const point = screenPoint(e)
          const child = live.doc.nodes[tap.id]
          const stack = child?.layout?.mode === 'horizontal' || child?.layout?.mode === 'vertical'
          // Chromium rounds dblclick coordinates to CSS pixels after the
          // pointer events have reported the fractional handle position.
          if ((typeof tap.handle === 'string' || e.altKey || child?.kind === 'frame' || child?.kind === 'text' || child?.kind === 'section') && matchesTap() &&
              Math.abs(tap.screen.x - point.x) < 1 && Math.abs(tap.screen.y - point.y) < 1) {
            e.preventDefault()
            if (typeof tap.handle === 'string') {
              editSketchAnchors([tap.handle], undefined, tap.id)
              return
            }
            const axes = resizeGestureAxes(tap.handle, false)
            if (!e.altKey) {
              // Figma hugs only auto layout containers and text. A free frame
              // keeps its bounds and never opens the text editor from its edge.
              if (uiMode === 'figma' && !stack && child?.kind !== 'text') return
              void dispatchEditorCommand(editor, 'fit-frame-content', { fitAxes: axes })
              return
            }
            if (uiMode !== 'sketch') return
            const [axis] = axes
            const parent = live.doc.nodes[editor.parentMap().get(tap.id) ?? '']
            if (!parent?.layout || !['horizontal', 'vertical'].includes(parent.layout.mode) ||
                child.sizing?.absolute || child.sizing?.[axis] === 'fill') return
            if (commitPendingEdits(editor) && matchesTap()) editor.updateProperties([tap.id], node => {
              node.sizing = { ...defaultSizing(), ...node.sizing, [axis]: 'fill' }
            }, '修改响应式尺寸')
            return
          }
        }
        const outlined = hitOutline(world(e))
        const changed = !!outlined && editor.state.selection[0] !== outlined
        if (outlined) editor.select([outlined])
        const result = outlined ? { id: outlined, changed } :
          editor.selectDeeper(world(e), displayedIndex, displayViewRef.current.zoom, displayedSnapshot)
        const id = result?.id
        const n = id ? editor.state.doc.nodes[id] : null
        const followUp = doubleClickFollowUp(result, n, !!id && editor.topSelection().includes(id))
        if (followUp === 'instance')
          editor.notify('实例内容由主组件派生：右键“分离实例”后即可编辑子元素', { key: 'instanceDetachHint' })
        else if (!result?.changed && n?.instance && n.children.length > 0) editor.selectChildren()
        else if (followUp === 'edit-text' && id) setTextEdit(id)
        else if (followUp === 'edit-vector') editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] })
      }}
    >
      {uiMode === 'sketch' && state.tool === 'select' && selected.length === 1 && state.selection.length === 1 &&
        !selected[0].locked && !state.busy && !editor.interactionActive && !hidePanChrome && !activeGesture &&
        !textEdit && !frameTitleEdit && (() => {
          const node = state.doc.nodes[selected[0].id]
          if (!node.component && !node.componentSet) return null
          const action = sketchComponentAction(state.doc, [node.id], editor.parentMap())
          if (!action.enabled || action.kind !== 'add') return null
          const corner = worldToScreen(displayView, apply(selected[0].matrix, { x: node.width, y: 0 }))
          const variantLeft = Math.max(8, Math.min(corner.x + 10, Math.max(8, size.width - 32)))
          const variantTop = Math.max(60, Math.min(corner.y, Math.max(60, size.height - 32)))
          const label = locale === 'en' ? 'Add Variant' : '添加变体'
          return <button type="button" aria-label={label} title={label + ' (⌘Y)'} className="sketch-add-variant"
            data-sketch-add-variant={node.id} style={{ left: variantLeft, top: variantTop }}
            onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
            onClick={() => {
              if (editor.state.selection.length === 1 && editor.state.selection[0] === node.id)
                void dispatchEditorCommand(editor, 'create-component')
              host.current?.focus({ preventScroll: true })
            }}>
            <svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
              <circle cx="6.5" cy="6.5" r="5.5" strokeDasharray="8 3.5" />
              <path d="M3.5 6.5h6M6.5 3.5v6" />
            </svg>
          </button>
        })()}
      {ownsFrameTitleEdit(frameTitleEdit) && (() => {
        const entry = currentScene.entry(frameTitleEdit.id)
        const label = frameTitleLabels.get(frameTitleEdit.id)
        const anchor = worldToScreen(displayView, apply(entry?.matrix ?? worldMatrix(state.doc, frameTitleEdit.id), { x: 0, y: 0 }))
        const inputWidth = Math.max(96, frameTitleEdit.draft.length * 8 + 24)
        const rulerInset = state.rulers ? 20 : 0
        const minLeft = 8 + rulerInset
        const minTop = (uiMode === 'sketch' ? 56 : 8) + rulerInset
        const left = Math.max(minLeft, Math.min(anchor.x + (label?.offset.x ?? 0), Math.max(minLeft, size.width - inputWidth - 8)))
        const top = Math.max(minTop, Math.min(anchor.y + (label?.offset.y ?? -12) - 14, Math.max(minTop, size.height - 28)))
        return (
          <input
            ref={frameTitleInputRef}
            type="text"
            className="canvas-frame-title-input"
            data-testid="canvas-frame-title-input"
            data-frame-title-input={frameTitleEdit.id}
            aria-label={locale === 'en' ? 'Rename frame' : '重命名画板'}
            value={frameTitleEdit.draft}
            style={{
              position: 'absolute',
              left,
              top,
              zIndex: 30,
              minWidth: 96,
              width: inputWidth,
              height: 20,
              padding: '0 4px',
              fontSize: 11,
              lineHeight: '18px',
              border: '1px solid var(--workspace-accent, #0d99ff)',
              borderRadius: 3,
              outline: 'none',
              background: 'var(--workspace-panel, #ffffff)',
              color: 'var(--workspace-text, #1f2329)',
            }}
            onPointerDown={event => event.stopPropagation()}
            onDoubleClick={event => event.stopPropagation()}
            onChange={event => {
              const value = event.currentTarget.value
              setFrameTitleEdit(prev => {
                if (!prev || prev.id !== frameTitleEdit.id) return prev
                const updated = { ...prev, draft: value }
                frameTitleEditRef.current = updated
                return updated
              })
            }}
            onKeyDown={event => {
              event.stopPropagation()
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter') {
                event.preventDefault()
                commitFrameTitleEdit(true)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                cancelFrameTitleEdit(true)
              }
            }}
            onBlur={() => commitFrameTitleEdit(false)}
          />
        )
      })()}
      {activeCropNode && (
        <Suspense fallback={null}>
          <InteractiveCropBar
            box={cropImageTransform
              ? { x: 0, y: 0, ...imageFrameSize(cropImageTransform, activeCropNode.width, activeCropNode.height) }
              : { x: 0, y: 0, width: activeCropNode.width, height: activeCropNode.height }}
            locale={locale}
            onApply={() => finishImageCropEdit(editor)}
            onCancel={() => cancelImageCropSession(editor)}
          />
        </Suspense>
      )}
      {isPlaceQueueCurrent(editor, placeImageState) && (
        <Suspense fallback={null}>
          <PlaceImageStage
            editor={editor}
            placeState={placeImageState}
            view={displayView}
            size={size}
            locale={locale}
            hitNodeAt={point => displayedHit(point) ?? undefined}
            hostRect={() => host.current?.getBoundingClientRect() ?? null}
            panActive={spaceHeld || state.tool === 'hand'}
          />
        </Suspense>
      )}
      {state.commentDraft && <CommentDraftComposer editor={editor} draft={state.commentDraft} view={displayView} viewport={size} />}
      {!state.commentDraft && !inspectorVisible && state.commentSelection && (() => {
        const selectedReview = state.doc.reviews?.find(r => r.id === state.commentSelection && r.pageId === state.page)
        return selectedReview ? <CommentThreadPopover editor={editor} review={selectedReview} view={displayView} viewport={size} /> : null
      })()}
      {state.tool==='eyedropper' && colorPick && <div className="canvas-color-loupe" role="status" data-testid="color-sample-loupe"
        style={{ left: colorPick.x, top: colorPick.y }}>
        <div className="canvas-color-grid" style={{ gridTemplateColumns: `repeat(${colorPick.span}, 1fr)`, gridTemplateRows: `repeat(${colorPick.span}, 1fr)` }}>
          {colorPick.cells.map((cell, index) => <i key={index} style={{ background: cell }} data-center={index === colorPick.center ? '' : undefined}
            data-testid={index === colorPick.center ? 'color-sample-point' : undefined} />)}
        </div>
        <p data-testid="color-sample-label">{colorPick.label}</p>
      </div>}
      {drag.current?.kind==='rotate' && drag.current.rotationDegrees!==undefined && (() => {
        const rawScreen = drag.current.lastScreen ?? (cursorPoint.current || cursor ? {
          x: (cursorPoint.current ?? cursor)!.x * zoom + displayView.x,
          y: (cursorPoint.current ?? cursor)!.y * zoom + displayView.y,
        } : null)
        if (!rawScreen) return null
        const pos = clampRotationHintPosition(rawScreen, {
          width: host.current?.clientWidth || size.width,
          height: host.current?.clientHeight || size.height,
        })
        return <div
          ref={rotationHintRef}
          className="canvas-rotation-hint" role="status" data-testid="rotation-feedback"
          style={{ left: pos.x, top: pos.y }}>
          {formatRotationHint(drag.current.rotationDegrees)}
        </div>
      })()}
      {contextMenu && <CanvasContextMenu key={`${contextMenu.origin ?? ''}:${contextMenu.layerPickerOnly ? 1 : 0}:${contextMenu.x}:${contextMenu.y}`} editor={editor} {...contextMenu} onEditText={editSelectedText}
        onLayerPreview={uiMode === 'sketch' ? setLayerMenuPreview : undefined}
        onToggleUi={onToggleUi} interfaceVisible={interfaceVisible} onOpenCursorChat={postCursorChat ? openCursorChat : undefined}
        onClose={() => { setContextMenu(null); setLayerMenuPreview(null) }} />}
      {uiMode === 'figma' && cursorChat && host.current && postCursorChat && <CursorChat canvas={host.current}
        point={cursorChat} label={canvasText[locale].cursorChat} placeholder={canvasText[locale].cursorChatPlaceholder}
        onText={postCursorChat} onClose={restore => {
          setCursorChat(null)
          if (restore) host.current?.focus({ preventScroll: true })
        }} />}
      {textEdit && state.doc.nodes[textEdit] && (
        <CanvasTextEditor
          viewport={size}
          onPreview={previewText}
          key={`${textEntry!.session}:${textEntry!.token}:${textEdit}`}
          isCurrent={() => ownsTextEntry(textEntry)}
          document={state.doc}
          node={state.doc.nodes[textEdit]}
          editor={editor}
          matrix={multiply(
            [displayView.zoom, 0, 0, displayView.zoom, displayView.x, displayView.y],
            worldMatrix(state.doc, textEdit),
          )}
          onClose={(restoreCanvasFocus = false) => {
            // Pending commits and external blur must not steal another field's
            // focus. An old text session also cannot close/focus a replacement.
            if (!ownsTextEntry(textEntry)) return
            const ownsFocus = host.current?.querySelector('.rich-text-editor')?.contains(document.activeElement)
            setTextEdit(null)
            if (restoreCanvasFocus && ownsFocus) host.current?.focus({ preventScroll: true })
          }}
        />
      )}
      {keyboardTarget && <div aria-hidden="true" data-testid="keyboard-placement-target" className="keyboard-placement-target"
        style={{ left: keyboardTarget.x, top: keyboardTarget.y }} />}
      {uiMode === 'figma' && keyboardMark && (() => {
        const screen = worldToScreen(displayView, keyboardMark.point)
        const box = keyboardMark.area
        const corner = box && worldToScreen(displayView, { x: box.x, y: box.y })
        const half = KEYBOARD_CURSOR_SIZE_PX / 2
        return <>
          <svg className="keyboard-box-selection-overlay" aria-hidden="true" data-selection-input="keyboard">
            {box && corner && <rect data-testid="keyboard-selection-box" x={corner.x} y={corner.y}
              width={box.width * displayView.zoom} height={box.height * displayView.zoom}
              fill={KEYBOARD_MARQUEE_FILL} stroke={KEYBOARD_SELECTION_PINK} strokeWidth={SELECTION_UNION_STROKE_PX}
              strokeDasharray={`${KEYBOARD_MARQUEE_DASH_PX} ${KEYBOARD_MARQUEE_DASH_PX}`} shapeRendering="crispEdges" />}
            {/* Figma's accessibility cursor is a hollow pink square, never the
                pointer's blue filled dot. Keep the existing test id so keyboard
                focus and screen-reader tests share one stable hook. */}
            <rect data-testid="keyboard-selection-cursor" data-cursor-shape="square"
              x={screen.x - half} y={screen.y - half} width={KEYBOARD_CURSOR_SIZE_PX} height={KEYBOARD_CURSOR_SIZE_PX}
              fill="none" stroke={KEYBOARD_SELECTION_PINK} strokeWidth={KEYBOARD_CURSOR_STROKE_PX} />
            {keyboardMark.pick && (() => {
              const entry = currentScene.entry(keyboardMark.pick)
              const corners = entry && selectionMemberCorners(state.doc, entry.id, entry.matrix)
              if (!corners) return null
              const points = corners.map(point => worldToScreen(displayView, point))
              return <polygon data-testid="keyboard-pick-outline" points={points.map(point => `${point.x},${point.y}`).join(' ')}
                fill="none" stroke={KEYBOARD_SELECTION_PINK} strokeWidth={HOVER_STROKE_PX} shapeRendering="crispEdges" />
            })()}
          </svg>
          <span className="sr-only" role="status">{keyboardMark.pick ? (locale === 'en' ? 'Keyboard pick selection' : '键盘点选') : (locale === 'en' ? 'Keyboard box selection' : '键盘框选')}</span>
        </>
      })()}
      {frameHoverActive() && !hidePanChrome && !keyboardMark && exactOverlayMatches && !ownedDrag && !editor.interactionActive &&
        state.hoverSource === 'canvas' && state.hover && state.doc.nodes[state.hover] &&
        hoveredAdjacentFrame(state.doc, state.page, state.hover, editor.parentMap(state.doc)) === state.hover &&
        adjacentEdges(state.hover).map(({ side, x, y }) => {
          const frame = state.hover!
          const label = locale === 'en' ? (side < 0 ? 'Add frame on the left' : 'Add frame on the right') :
            (side < 0 ? '在左侧添加画板' : '在右侧添加画板')
          return <button key={side} type="button" data-frame-adjacent={side < 0 ? 'left' : 'right'}
            className="frame-adjacent-button" aria-label={label} title={label} style={{ left: x, top: y }}
            onPointerDown={event => event.stopPropagation()} onPointerMove={event => event.stopPropagation()}
            onKeyDown={event => event.stopPropagation()} onClick={event => {
              event.stopPropagation()
              if (addAdjacentFigmaFrame(editor, frame, side, event.altKey)) {
                editor.hoverLayer(null, 'canvas')
                host.current?.focus({ preventScroll: true })
              }
            }}>＋</button>
        })}
      {cameraLeaf((camera, display) => <>
      <CanvasLayoutHandles editor={editor} view={display} size={size} visible={exactOverlayMatches && !hidePanChrome && !hideSelection} uiMode={uiMode}/>
      <CanvasSmartSelection editor={editor} view={display} size={size} entries={entries} visible={exactOverlayMatches && !hidePanChrome && !hideSelection}/>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="measurement-announcement">
        <span key={announceNonce}>{measureAnnounce}</span>
      </div>
      <CanvasGuides editor={editor} view={display} size={size} entries={entries} guidesHidden={hidePanChrome || (uiMode === 'sketch' && !sketchGuides)} onGuideMeasure={onGuideMeasure} intercept={(() => {
        interceptGuideRef.current = e => {
          if(!showTransformHandles||e.button!==0)return false
          const p=world(e)
          for(const h of transformHandles){
            if(pointInContours(p,[h.resizePoints])){start(e,'resize',h.index);return true}
            if(canRotateSelection&&state.tool!=='scale'&&pointInContours(p,[h.rotatePoints])){start(e,'rotate',h.index);return true}
            if(segmentDistance(p,h.point,h.next)*zoom<4){start(e,'resize',h.index+4);return true}
          }
          return false
        }
        return interceptGuide
      })()}/>
      </>)}
      {openingSource&&<SourceOpeningSurface coverage={thumbnailCoverage} onImageReady={onOpeningStatus ? openingThumbnailReady : undefined} nativeRegions={visibleSourceNativeRegions(sourceNativeCoverage,nativeSource,view,!!hideNative&&!renderExecutionPolicy.cpuOnly)} pageId={openingPage} focused={focusedMaterial} onDetail={onSourceDetail} onViewport={(box,density)=>onSourceViewport?.(box,overviewAnchor.current,density)} source={openingSource} view={view} width={size.width} height={size.height}/>}
      {openingSource&&focusedMaterial===undefined&&nativeSource?.materialKeys&&sourcePageBoxes&&
        <SourceOverviewImage source={nativeSource} materials={sourcePageBoxes} view={view} width={size.width} height={size.height}/>}
      {nativeSource||openingSource||prepareSourceDisplay?<NativeSourceSurface suppressStatusBadge={suppressLoadingPlaceholder} hover={pickSourceMaterial?sourceHover:undefined} overviewBoxes={openingSource&&focusedMaterial===undefined&&nativeSource?.materialKeys?sourcePageBoxes:undefined} contentFrames={openingSource?.items?.map(item=>item.placed)} panGestureActive={panning} parked={parkNative} underlay={openingSource&&nativeSource?.revision===0&&openingSource.owner.documentId===nativeSource.owner.documentId&&openingSource.owner.sessionEpoch===nativeSource.owner.sessionEpoch?thumbnailCoverage:undefined} wheelView={sourceWheel.current?.token===nativeSource?.token?sourceWheel.current?.view:undefined} warm={!!openingSource||prepareSourceDisplay} hidden={hideNative&&!renderExecutionPolicy.cpuOnly} clipPath={sourcePageClip(sourcePageBoxes,view,size.width,size.height)} source={nativeSource} view={view} width={size.width} height={size.height} onStatus={onNativeSourceStatus} onPresented={(frame,complete,regions)=>{
        if(nativeSource&&(complete||regions?.length)){
          const accepted=acceptedSourceNativeRegions(nativeSource,regions,openingSource?.items??[],openingPage,sourcePageBoxes)
          setSourceNativeCoverage({source:nativeSource,frame,regions:accepted.map(b=>({x:b.x-MATERIAL_MARGIN,y:b.y-MATERIAL_MARGIN,width:b.width+2*MATERIAL_MARGIN,height:b.height+2*MATERIAL_MARGIN}))})
        }
        if(complete||nativeSource?.materialKeys&&frame.ids.length&&(!frame.preview||frame.previewGaps)){
          onSourcePresented?.(frame.view)
          if (onOpeningStatus) {
            const view = editor.effectiveView()
            if (view.x === frame.view.x && view.y === frame.view.y && view.zoom === frame.view.zoom) onOpeningStatus('ready')
          }
        }
      }}/>:cameraLeaf((camera) => <KernelSurface
        suppressLoadingPlaceholder={Boolean(suppressLoadingPlaceholder || showStartup)}
        paused={renderPaused}
        releaseRetainedSource={releaseRetainedSource}
        navigationInputOwner={editor}
        subscribeHistoryChanges={subscribeHistoryChanges}
        subscribeDocumentCommits={import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' ? subscribeDocumentCommits : undefined}
        commandCamera={editor.isCommandView(camera)}
        panGestureActive={panning}
        livePanCamera={import.meta.env.VITE_DESIGN_LIVE_RESIDENT_PAN === '1' ? editor : undefined}
        overlay={overlay}
        // Nudges present the edited document through the canvas tile path.
        interaction={canvasFilterEdit || keyboardNudgeActive(editor) ? undefined : gpuInteraction}
        onPresentation={recordPresentation}
        onRenderFailure={onOpeningStatus ? openingRenderFailed : undefined}
        overview={refineOverview} overviewNodes={entries.length}
        presentationEpoch={editor.sessionGeneration}
        document={displayedSurface}
        interactionPreview={editPreviewVisible}
        zoomFocusCapture={zoomFocusTarget}
        progressiveBlurRepair={progressiveBlurCanvas}
        progressiveBlurWarm={progressiveBlurWarm}
        progressiveBlurDragActive={filterGesture}
        pageId={state.page}
        width={size.width}
        height={size.height}
        view={camera}
        grid={state.grid && !hidePanChrome && uiMode !== 'sketch'}
        checkerboard={state.checkerboard}
        pixelPreview={state.pixelPreview}
      />)}
      {selectedMaterialBox && (openingSource||nativeSource) && <div aria-hidden="true" className="source-selected-material" style={{
        position:'absolute',pointerEvents:'none',boxSizing:'border-box',zIndex:3,outline:`1px solid ${selectionColor}`,
        left:view.x+selectedMaterialBox.x*view.zoom,top:view.y+selectedMaterialBox.y*view.zoom,
        width:selectedMaterialBox.width*view.zoom,height:selectedMaterialBox.height*view.zoom
      }}/>}
      {pickSourceMaterial&&(openingSource||nativeSource)&&<SourceMaterialHover detail={sourceHover} host={host} view={view} panning={panning} chromeSelector={canvasChromeSelector} pick={pickSourceMaterial}/>}
      {!nativeSource&&!openingSource&&showStartup && <StartupPreview preview={startupPreview!} view={view} loading={loading} width={size.width} height={size.height}/>}
      {geometryReady && !gpuPreviewAvailable && cameraLeaf((camera, display) => <CanvasEditPreview document={renderedDocument} baseDocument={editBaseDocument.current} selection={state.selection} pageId={state.page}
        vectorSupport={vectorPreviewSupport} captureFrame={presented} epoch={editor.sessionGeneration} scene={interactionScene}
        vectorSupported={vectorPreviewSupported} sourceHost={host} control={retainedMove} canCapture={!residentWebgpuEditSync && !state.grid && !state.checkerboard && !!presentationScopeMatches && presented.document === state.doc && !presented.preview}
        view={display} requestedView={camera} size={size} visible={!!editPreviewVisible} inputAt={editInputAt.current}/>)}
      {domEditPreviewSupported && editPreviewVisible && <span className="canvas-edit-status" role="status">{chromeCopy.editPreviewRefining}</span>}
      {outlineScene && cameraLeaf((_, display) =>
        <CanvasOutlines source={outlineScene} view={display} size={size} selected={selection} />)}
      {outlines && (
        <div
          className="canvas-outlines-banner"
          data-testid="canvas-outlines-banner"
          role="status"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span>{locale === 'en' ? 'Outline mode' : '轮廓模式'}</span>
          <button
            type="button"
            onClick={() => editor.set({ outlines: false })}
          >
            {locale === 'en' ? 'Exit (Shift+O)' : '退出 (Shift+O)'}
          </button>
        </div>
      )}
      {state.tool === 'shape-builder' && !nativeSource && !openingSource && (
        cameraLeaf((_, display) =>
          <ShapeBuilderCanvasOverlay editor={editor} view={display} size={size} spaceHeld={spaceHeld || state.tool === 'hand' || panning} />)
      )}
      {['pencil', 'brush', 'marker', 'washi-tape'].includes(state.tool) && (
        <div
          className="pencil-controls"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {state.tool === 'brush' && uiMode === 'figma' && (
            <>
              <select
                aria-label={chromeCopy.brushStyle}
                value={state.brush.style ?? ''}
                onChange={(event) => {
                  const brush = { ...state.brush }
                  const value = event.target.value
                  if (isDrawBrushStyle(value)) brush.style = value
                  else delete brush.style
                  editor.set({ brush })
                }}
              >
                <option value="">{chromeCopy.brushStyleBasic}</option>
                <optgroup label={chromeCopy.brushStyleStretch}>
                  {DRAW_BRUSH_STRETCH_PRESETS.map(preset => (
                    <option key={preset.id} value={preset.id}>{preset.label}</option>
                  ))}
                </optgroup>
                <optgroup label={chromeCopy.brushStyleScatter}>
                  {DRAW_BRUSH_SCATTER_PRESETS.map(preset => (
                    <option key={preset.id} value={preset.id}>{preset.label}</option>
                  ))}
                </optgroup>
              </select>
              {state.brush.style && (
                <select
                  aria-label={chromeCopy.brushDirection}
                  value={state.brush.direction ?? 'forward'}
                  onChange={(event) => {
                    const brush = { ...state.brush }
                    const value = event.target.value
                    if (value === 'backward') brush.direction = 'backward'
                    else delete brush.direction
                    editor.set({ brush })
                  }}
                >
                  <option value="forward">{chromeCopy.brushDirectionForward}</option>
                  <option value="backward">{chromeCopy.brushDirectionBackward}</option>
                </select>
              )}
            </>
          )}
          <NumberField
            label={chromeCopy.brushWidth}
            historyLabel="笔宽"
            unit="length"
            value={state[(state.tool as FreehandTool)].width}
            min={0.5}
            max={200}
            step={0.5}
            onChange={(width) => { const tool = (state.tool as FreehandTool); editor.set({ [tool]: { ...state[tool], width } }) }}
          />
          <NumberField
            label={chromeCopy.brushSmoothing}
            historyLabel="平滑"
            value={state[(state.tool as FreehandTool)].smoothing}
            min={0.1}
            max={5}
            step={0.1}
            onChange={(smoothing) => { const tool = (state.tool as FreehandTool); editor.set({ [tool]: { ...state[tool], smoothing } }) }}
          />
          <ColorSwatchPicker
            label={chromeCopy.brushColor}
            value={state[(state.tool as FreehandTool)].color}
            onChange={(color) => { const tool = (state.tool as FreehandTool); editor.set({ [tool]: { ...state[tool], color } }) }}
          />
          <label>
            <input
              type="checkbox"
              aria-label={chromeCopy.brushPressure}
              checked={state[(state.tool as FreehandTool)].pressure}
              disabled={state.tool !== 'brush'}
              onChange={(e) =>
                editor.set({ brush: { ...state.brush, pressure: e.target.checked } })
              }
            />
            {chromeCopy.brushPressure}
          </label>
          <small>{chromeCopy.brushHelp}</small>
        </div>
      )}
      <svg
        ref={stage}
        className="stage"
        width={size.width}
        height={size.height}
        aria-label={chromeCopy.canvasSurface}
        style={{
          position: 'relative',
          zIndex: 3,
          background: 'transparent',
          '--canvas-chrome-x': `${displayView.x}px`,
          '--canvas-chrome-y': `${displayView.y}px`,
          '--canvas-chrome-zoom': displayView.zoom,
        } as React.CSSProperties}
      >
        {uiMode === 'sketch' && !hidePanChrome && !nativeSource && !openingSource &&
          (state.grid || state.showAuthoredLayout !== false && (state.showAuthoredLayout === true || !!sketchGridMap(state.doc))) &&
          <g data-canvas-camera-pan={panMarker} transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}>
            <SketchCanvasGuides doc={state.doc} pageId={state.page} parents={editor.parentMap(state.doc)}
              viewport={{ x: -displayView.x / zoom, y: -displayView.y / zoom, width: size.width / zoom, height: size.height / zoom }}
              zoom={zoom} dark={paper === '#121212'} squareVisible={state.grid}
              layoutVisible={state.showAuthoredLayout !== false} useDefaultLayout={state.showAuthoredLayout === true} />
          </g>}
        {pixelGridPath && (!gpuOverlay||presented?.gpuPixelGrid===false) && (
          <g data-canvas-camera-pan={panMarker} transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}>
            {/* Camera chrome, not presented-pixel content: the pixel grid
                stays visible while the rendered frame catches up with a
                zoom or pan, which is exactly when Figma's grid shows. */}
            <path
              d={pixelGridPath}
              fill="none"
              stroke="#5b5872"
              strokeOpacity={0.16}
              strokeWidth={1 / zoom}
              shapeRendering="crispEdges"
              pointerEvents="none"
              data-testid="pixel-grid"
            />
          </g>
        )}
        <g data-canvas-camera-pan={panMarker} transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}
          visibility={presentationScopeMatches ? 'visible' : 'hidden'}>
          {(size.width > 0 && size.height > 0 && sliceEntries.length > 64
            ? sliceEntries.filter(e => {
                if (selection.has(e.id) || hover === e.id) return true
                const minX = (-256 - displayView.x) / zoom, maxX = (size.width + 256 - displayView.x) / zoom
                const minY = (-256 - displayView.y) / zoom, maxY = (size.height + 256 - displayView.y) / zoom
                return e.bounds.x + e.bounds.width >= minX && e.bounds.x <= maxX &&
                  e.bounds.y + e.bounds.height >= minY && e.bounds.y <= maxY
              })
            : sliceEntries
          ).map(e=>{
            const sliceEntry = chromeScene === currentScene ? e : chromeScene.entry(e.id)
            if (!sliceEntry && !exactOverlayMatches) return null
            const slicePose = sliceEntry ?? e
            const sliceNode = chromeDocument.nodes[e.id] ?? state.doc.nodes[e.id]
            return <g key={e.id} pointerEvents="none" transform={matrixString(slicePose.matrix)}>
              <rect x={0} y={0} width={sliceNode.width} height={sliceNode.height} fill="none" stroke="#f09625" strokeWidth={1/zoom} strokeDasharray={`${4/zoom} ${4/zoom}`} />
              <text x={0} y={-5/zoom} fontSize={11/zoom} fill="#c56e00">{sliceNode.name}</text>
            </g>
          })}
          {componentSetEntries.map(entry => {
            if (componentSetSelection && entry.id === chromeSelected[0].id) return null
            const pose = chromeScene === currentScene ? entry : chromeScene.entry(entry.id) ?? entry
            const node = state.doc.nodes[entry.id]
            if (!node) return null
            return <g key={entry.id} pointerEvents="none" transform={matrixString(pose.matrix)}>
              <rect data-testid="component-set-outline" data-node-id={entry.id} width={node.width} height={node.height}
                fill="none" stroke={COMPONENT_SET_PURPLE} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
            </g>
          })}
          {maskEntries.map(entry => {
            if (maskSelection && entry.id === chromeSelected[0].id) return null
            const pose = chromeScene === currentScene ? entry : chromeScene.entry(entry.id) ?? entry
            const node = state.doc.nodes[entry.id]
            if (!node) return null
            return <g key={entry.id} pointerEvents="none" transform={matrixString(pose.matrix)}>
              <rect data-testid="mask-outline" data-node-id={entry.id} width={node.width} height={node.height}
                fill="none" stroke={MASK_OUTLINE_GREEN} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
            </g>
          })}
          {(size.width > 0 && size.height > 0 && frameTitles.length > 64
            ? frameTitles.filter(entry => {
                if (selection.has(entry.id) || hover === entry.id || frameTitleEdit?.id === entry.id) return true
                const minX = (-256 - displayView.x) / zoom, maxX = (size.width + 256 - displayView.x) / zoom
                const minY = (-256 - displayView.y) / zoom, maxY = (size.height + 256 - displayView.y) / zoom
                return entry.bounds.x + entry.bounds.width >= minX && entry.bounds.x <= maxX &&
                  entry.bounds.y + entry.bounds.height >= minY && entry.bounds.y <= maxY
              })
            : frameTitles
          ).map(entry => {
            const label = frameTitleLabels.get(entry.id)
            const matchedEntry = chromeScene === currentScene ? entry : chromeScene.entry(entry.id)
            if (!matchedEntry && !exactOverlayMatches) return null
            const chromeEntry = matchedEntry ?? entry
            if (!label) {
              const node = state.doc.nodes[entry.id], owner = variantOwner(state.doc, node.id, editor.parentMap())
              if (uiMode !== 'sketch' || !node.component || !owner) return null
              return <g key={entry.id} transform={matrixString(chromeEntry.matrix) + ' scale(' + (1 / zoom) + ')'}>
                <foreignObject x={0} y={-21} width={Math.min(Math.max(80, node.width * zoom), Math.max(80, size.width + 256))} height={17} overflow="visible">
                  <SketchVariantPills editor={editor} node={node} owner={owner} english={locale === 'en'}
                    selected={selection.has(node.id) && state.selection.length === 1}
                    editable={state.tool === 'select' && !entry.locked && !state.busy && !editor.interactionActive} />
                </foreignObject>
              </g>
            }
            const section = uiMode === 'sketch' && label.kind === 'section-title' ? state.doc.nodes[entry.id] : undefined
            const shown = gpuOverlay ? 0 : 1
            return (
              <g key={entry.id} data-frame-title-owner={entry.id}>
                <g transform={matrixString(chromeEntry.matrix)}>
                  {section && !section.fills.length && !section.strokes.length && !section.effects.length &&
                    <rect data-section-outline={section.id} width={section.width} height={section.height}
                      fill="none" stroke="#8e8e93" strokeWidth="1" strokeDasharray="4 4"
                      vectorEffect="non-scaling-stroke" pointerEvents="none" />}
                  {label.chip && <rect data-section-chip={entry.id} opacity={shown} pointerEvents="none"
                    x={(label.offset.x - 6) / zoom} y={(label.offset.y - 14) / zoom}
                    width={(Math.max(label.text.length, 1) * 11 + 12) / zoom} height={18 / zoom} rx={4 / zoom} fill={label.chip} />}
                  <text data-frame-title={entry.id} opacity={shown} x={label.offset.x / zoom} y={label.offset.y / zoom}
                    fontWeight={label.bold ? 'bold' : undefined} fontSize={label.size / zoom}
                    fill={state.doc.nodes[entry.id]?.componentSet && uiMode === 'figma' ? COMPONENT_SET_PURPLE
                      : !hidePanChrome && (selection.has(entry.id) || hover === entry.id) ? selectionColor : label.color} pointerEvents="all"
                    style={{cursor:entry.locked?'default':state.tool==='hand'||spaceHeld?'grab':'default'}}>
                    {label.text}
                  </text>
                </g>
              </g>
            )
          })}
        </g>
        <g data-canvas-camera-pan={panMarker} transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}
          visibility={exactOverlayMatches || ownedDrag?.kind === 'width' ? 'visible' : 'hidden'}>
          {utility.overlay}
          {state.tool === 'eraser' && cursor && !utility.overlay && (
            <circle data-testid="eraser-brush" cx={cursor.x} cy={cursor.y} r={ERASER_SCREEN_PX / zoom} fill="#0d99ff18" stroke={PEN_BLUE} strokeWidth={1 / zoom} pointerEvents="none" />
          )}
          {utility.pins}
          {peers.filter(p=>p.documentId===state.doc.id&&p.pageId===state.page&&p.selection.length>0).flatMap(p=>{
            const peerEntries = currentScene.selected(p.selection)
            return peerEntries.map(e=><rect key={`${p.id}:${e.id}`} data-peer-selection={e.id} x={e.bounds.x} y={e.bounds.y} width={e.bounds.width} height={e.bounds.height} fill="none" stroke="#a355e8" strokeWidth={1.5/zoom} pointerEvents="none"/>)
          })}
          {peers.filter(p=>p.documentId===state.doc.id&&p.pageId===state.page&&p.cursor).map(p=>{
            const chat = uiMode === 'figma' ? cursorChats?.get(p.id) : undefined
            return <g key={p.id} data-peer-id={p.id} pointerEvents="none"
              transform={`translate(${p.cursor![0]} ${p.cursor![1]}) scale(${1/zoom})`}>
              <path d="M0 0 L0 16 L5 11 L10 21 L14 19 L9 9 L16 8 Z" fill="#a355e8" stroke="white"/>
              <text x={16} y={24} fontSize={11} fill="#8b3ccd">{p.name}</text>
              {chat?.documentId === state.doc.id && chat.pageId === state.page && chat.expiresAt > Date.now() &&
                <foreignObject x={16} y={29} width={242} height={80}>
                <div className="canvas-peer-chat" data-testid="peer-cursor-chat">{chat.text}</div>
              </foreignObject>}
            </g>
          })}
          {!hidePanChrome && widthNode &&
            widthHandles.map((h) => {
              const st = widthNode.strokes[state.widthStroke],
                p = st.widthProfile![h.index]
              const m = worldMatrix(state.doc, widthNode.id),
                factor = (st.width / 2) * (st.align === 'center' ? 1 : 2)
              const center = apply(m, h.point)
              const ends = (['left', 'right'] as const).map((side) => {
                const sign = side === 'left' ? 1 : -1
                const normal = {
                  x: m[0] * h.normal.x + m[2] * h.normal.y,
                  y: m[1] * h.normal.x + m[3] * h.normal.y,
                }
                // Keep zero-width tips separately draggable at every zoom.
                const width =
                  Math.max(
                    p[side] * factor,
                    8 / zoom / Math.max(1e-9, Math.hypot(normal.x, normal.y)),
                  ) * sign
                return {
                  side,
                  ...apply(m, {
                    x: h.point.x + h.normal.x * width,
                    y: h.point.y + h.normal.y * width,
                  }),
                }
              })
              return (
                <g key={`${h.contour}-${h.index}`}>
                  <line
                    x1={ends[0].x}
                    y1={ends[0].y}
                    x2={ends[1].x}
                    y2={ends[1].y}
                    stroke="#c64186"
                    strokeWidth={1.5 / zoom}
                    pointerEvents="none"
                  />
                  <circle
                    cx={center.x}
                    cy={center.y}
                    r={2 / zoom}
                    fill="#c64186"
                    pointerEvents="none"
                  />
                  {ends.map((end) => (
                    <circle
                      key={end.side}
                      data-testid={`width-${h.contour}-${h.index}-${end.side}`}
                      cx={end.x}
                      cy={end.y}
                      r={5 / zoom}
                      fill="white"
                      stroke="#c64186"
                      strokeWidth={1.5 / zoom}
                      style={{ cursor: 'crosshair' }}
                      onPointerDown={(e) => startWidth(e, h, end.side)}
                    />
                  ))}
                </g>
              )
            })}
          {(() => {
            // Layout-grid section highlight: solved tracks through the
            // kernel's section predicate, drawn as alternating cells.
            if (hidePanChrome || selection.size !== 1) return null
            const frame = state.doc.nodes[[...selection][0]]
            if (!frame || frame.kind !== 'frame' || frame.layout?.mode !== 'grid') return null
            return solvedGridRectangles.map((r, i) => (
              <polygon key={`grid-cell-${i}`} points={r.points.map(p => `${p.x},${p.y}`).join(" ")}
                fill="#0d99ff14" stroke="#0d99ff55" strokeWidth={1} vectorEffect="non-scaling-stroke"
                pointerEvents="none" data-testid="layout-grid-cell" />
            ))
          })()}
          {(() => {
            // Authored layout grid overlay (Sketch grid/layout dicts, Figma
            // layoutGrids): lit bands packed by the same wasm section
            // predicate, tinted with the grid's own color and opacity.
            if (hidePanChrome || selection.size !== 1) return null
            const frame = state.doc.nodes[[...selection][0]]
            if (!frame || frame.kind !== 'frame' || state.showAuthoredLayout === false) return null
            if (uiMode === 'sketch' && sketchGridFor(sketchGridMap(state.doc), frame.id).layout) return null
            const grids = frame.layoutGrids ?? (frame.layoutGrid ? [frame.layoutGrid] : [])
            return grids.flatMap((grid, index) => {
              if (!grid.visible) return []
              return layoutGridRectangles(grid, frame.id, state.doc).map((r, i) => (
                <polygon key={`layout-grid-${index}-${i}`} points={r.points.map(p => `${p.x},${p.y}`).join(" ")}
                  fill={grid.color} fillOpacity={grid.opacity} pointerEvents="none" data-testid="authored-layout-grid-band" />
              ))
            })
          })()}
          {zoom <= 16 && !hidePanChrome && hover &&
            (!selection.has(hover) || contextMenu?.layerPickerOnly) &&
            hover !== measurementTarget &&
            !drag.current &&
            (() => {
              const e = currentScene.entry(hover)
              if (!e || !state.doc.nodes[hover]) return null
              const points = selectionMemberCorners(state.doc, hover, e.matrix)
              if (!points) return null
              const d = crispOutlinePath(points, displayView, HOVER_STROKE_PX)
              if (!d) return null
              return <path data-testid="canvas-hover-outline" data-chrome="hover" data-node-id={hover} d={d}
                fill={uiMode === 'sketch' ? selectionColor : HOVER_BLUE} stroke="none" shapeRendering="crispEdges" pointerEvents="none" />
            })()}
        </g>
        {zoom > 16 && !hidePanChrome && hover &&
          (!selection.has(hover) || contextMenu?.layerPickerOnly) &&
          hover !== measurementTarget &&
          !drag.current &&
          (exactOverlayMatches || ownedDrag?.kind === 'width') &&
          (() => {
            const e = currentScene.entry(hover)
            if (!e || !state.doc.nodes[hover]) return null
            const points = selectionMemberCorners(state.doc, hover, e.matrix)
            if (!points) return null
            const d = crispScreenOutlinePath(points, displayView, size.width, size.height, HOVER_STROKE_PX)
            if (!d) return null
            return <path data-testid="canvas-hover-outline" data-chrome="hover" data-node-id={hover} d={d}
              fill={uiMode === 'sketch' ? selectionColor : HOVER_BLUE} stroke="none" shapeRendering="crispEdges" pointerEvents="none" />
          })()}
        {/* Selection is document feedback, not part of the raster result.
            Keep it above tiles and responsive while that result refines. */}
        <g data-canvas-camera-pan={panMarker} transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}>
          <ArrangementPreview editor={editor} entries={entries} zoom={zoom} enabled={uiMode === 'sketch' && !hidePanChrome && !ownedDrag} />
          {checkVisual?.base === state.doc && [...checkVisual.ids].map(id => {
            const entry = chromeScene.entry(id)
            const corners = entry && selectionMemberCorners(chromeDocument, id, entry.matrix)
            return corners?.length ? <polygon key={id} data-design-check-highlight={id} pointerEvents="none"
              points={corners.map(p => `${p.x},${p.y}`).join(' ')}
              fill="none" stroke={HOVER_BLUE} strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null
          })}
          {selectionChromeOn && (
            <g className="selection" data-selection-readonly={selectionFeedback.readOnly} data-selection-locked={selectionFeedback.locked || undefined} data-selection-count={chromeSelected.length}>
              {uiMode === 'sketch' && chromeDocument === state.doc && state.sketchColorHover?.map(id => {
                const entry = chromeScene.entry(id)
                const corners = entry && selectionMemberCorners(chromeDocument, id, entry.matrix)
                return corners?.length ? <polygon key={id} data-testid="sketch-color-highlight" data-node-id={id}
                  points={corners.map(p => `${p.x},${p.y}`).join(' ')}
                  fill={selectionColor} fillOpacity={0.12} stroke={selectionColor} strokeWidth={2}
                  vectorEffect="non-scaling-stroke" pointerEvents="none"/> : null
              })}
              {uiMode === 'figma' && showSelectionChrome && chromeSelected.length === 1 && (() => {
                const entry = chromeSelected[0]
                const parents = editor.parentMap(chromeDocument)
                const parentId = parents.get(entry.id)
                const parent = parentId ? chromeDocument.nodes[parentId] : undefined
                if (!parent || parent.kind !== 'frame') return null
                const parentEntry = chromeScene.entry(parent.id)
                if (!parentEntry) return null
                const pMinX = parentEntry.bounds.x, pMaxX = parentEntry.bounds.x + parentEntry.bounds.width
                const pMinY = parentEntry.bounds.y, pMaxY = parentEntry.bounds.y + parentEntry.bounds.height
                const cMinX = entry.bounds.x, cMaxX = entry.bounds.x + entry.bounds.width
                const cMinY = entry.bounds.y, cMaxY = entry.bounds.y + entry.bounds.height
                const cMidX = (cMinX + cMaxX) / 2, cMidY = (cMinY + cMaxY) / 2
                const h = chromeDocument.nodes[entry.id]?.constraints?.horizontal || 'start'
                const v = chromeDocument.nodes[entry.id]?.constraints?.vertical || 'start'
                const segments: { key: string; x1: number; y1: number; x2: number; y2: number; axis: string }[] = []
                if (h === 'start' || h === 'stretch' || h === 'scale') segments.push({ key: 'h-left', x1: pMinX, y1: cMidY, x2: cMinX, y2: cMidY, axis: h })
                if (h === 'end' || h === 'stretch' || h === 'scale') segments.push({ key: 'h-right', x1: cMaxX, y1: cMidY, x2: pMaxX, y2: cMidY, axis: h })
                if (h === 'center') segments.push({ key: 'h-center', x1: (pMinX + pMaxX) / 2, y1: Math.min(pMinY, cMinY), x2: (pMinX + pMaxX) / 2, y2: Math.max(pMaxY, cMaxY), axis: h })
                if (v === 'start' || v === 'stretch' || v === 'scale') segments.push({ key: 'v-top', x1: cMidX, y1: pMinY, x2: cMidX, y2: cMinY, axis: v })
                if (v === 'end' || v === 'stretch' || v === 'scale') segments.push({ key: 'v-bottom', x1: cMidX, y1: cMaxY, x2: cMidX, y2: pMaxY, axis: v })
                if (v === 'center') segments.push({ key: 'v-center', x1: Math.min(pMinX, cMinX), y1: (pMinY + pMaxY) / 2, x2: Math.max(pMaxX, cMaxX), y2: (pMinY + pMaxY) / 2, axis: v })
                if (!segments.length) return null
                return <g data-testid="figma-constraint-guides" pointerEvents="none" fill="none">
                  {segments.map(seg => (
                    <line key={seg.key} data-testid="figma-constraint-guide" data-constraint-edge={seg.key} data-constraint-mode={seg.axis}
                      x1={seg.x1} y1={seg.y1} x2={seg.x2} y2={seg.y2}
                      stroke="#0d99ff" strokeDasharray="3 3" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  ))}
                </g>
              })()}
              {uiMode === 'sketch' && showSelectionChrome && (() => {
                const parents = editor.parentMap(chromeDocument)
                const ids = new Set(chromeSelected.map(entry => entry.id))
                const containers = new Set(chromeSelected.map(entry => parents.get(entry.id)))
                return [...containers].map(id => {
                  if (!id || ids.has(id) || !chromeDocument.nodes[id]) return null
                  const entry = chromeScene.entry(id)
                  const corners = entry && selectionMemberCorners(chromeDocument, id, entry.matrix)
                  if (!corners?.length) return null
                  const parent = chromeDocument.nodes[id]
                  const layout = parent.layout
                  const stack = layout?.mode === 'horizontal' || layout?.mode === 'vertical'
                  const [top, right, bottom, left] = layout?.padding ?? [0, 0, 0, 0]
                  return <g key={id} fill="none" strokeDasharray="3 3" pointerEvents="none">
                    <polygon data-testid="sketch-selection-parent" data-node-id={id}
                      points={corners.map(point => `${point.x},${point.y}`).join(' ')}
                      stroke={selectionColor} strokeDasharray="3 3" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                    {stack && !parent.spatial && layout.padding.some(v => v > 0) &&
                      <rect data-testid="sketch-stack-inset" x={left} y={top}
                        width={Math.max(0, parent.width-left-right)} height={Math.max(0, parent.height-top-bottom)}
                        transform={`matrix(${entry!.matrix.join(' ')})`} stroke="#e677bd" strokeWidth="0.6"
                        vectorEffect="non-scaling-stroke" />}
                  </g>
                })
              })()}
              {zoom <= 16 && showSelectionChrome && chromeSelected.length > 1 && chromeSelected.map((entry, index) => {
                const geometric = heldRotationMembers?.[index] ?? chromeSelectionMembers[index].corners
                if (!geometric?.length) return null
                const reference = uiMode === 'sketch' && state.alignmentReference === entry.id
                const points = geometric.map(point => `${point.x},${point.y}`).join(' ')
                return <polygon key={entry.id} data-testid="canvas-selection-member" data-node-id={entry.id} points={points}
                  opacity={documentChromeOpacity}
                  data-alignment-reference={reference || undefined} fill="none" stroke={selectionColor}
                  strokeWidth={reference ? 2 * SELECTION_MEMBER_STROKE_PX : SELECTION_MEMBER_STROKE_PX}
                  vectorEffect="non-scaling-stroke" shapeRendering={uiMode === 'figma' ? 'crispEdges' : undefined} pointerEvents="none" />
              })}
              {zoom <= 16 && showSelectionChrome && <polygon
                data-testid="canvas-selection-outline"
                data-selection-role={chromeSelected.length > 1 ? 'union' : 'object'}
                data-selection-chrome={selectionChromeKind}
                data-selection-held={heldRotationMembers ? 'texture' : undefined}
                opacity={cropFrame ? 1 : documentChromeOpacity}
                points={(spatialOutline ?? drawnCorners).map((p) => `${p.x},${p.y}`).join(' ')}
                fill="none"
                stroke={selectionAccent}
                strokeWidth={SELECTION_UNION_STROKE_PX}
                strokeDasharray={selectionDash ?? (cropFrame ? '5 3' : undefined)}
                strokeLinejoin="miter"
                vectorEffect="non-scaling-stroke"
                shapeRendering="crispEdges"
                pointerEvents="none"
              />}
              {zoom <= 16 && showSelectionChrome && selectionFeedback.locked && <LockedSelectionChrome mode={uiMode}
                corners={spatialOutline ?? drawnCorners} zoom={zoom} label={locale === 'en' ? 'Unlock' : '解锁图层'}
                onUnlock={() => {
                  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
                  void dispatchEditorCommand(editor, 'unlock-selection')
                }} />}
              <MeasurementGuides measurements={measurements} labels={measurementLabels} zoom={zoom} hidden={!!gpuOverlay} crisp={overlay.commands.crispMeasurements} />
              {zoom <= 16 && showTransformHandles && drawnHandles.map(h => <line key={`edge-${h.index}`} data-testid={`resize-edge-${h.index}`}
                x1={h.point.x} y1={h.point.y} x2={h.next.x} y2={h.next.y}
                stroke="transparent" strokeWidth={8/zoom} pointerEvents="stroke" style={{cursor:h.edgeCursor}}
                onPointerDown={e=>{e.stopPropagation();start(e,'resize',h.index+4)}} />)}
              {zoom <= 16 && showTransformHandles && canRotateSelection && state.tool!=='scale' && drawnHandles.map(h => <g key={`rotate-${h.index}`} className="selection-rotate">
                <polygon data-testid={`rotate-corner-${h.index}`} data-anchor-x={h.rotateAnchor.x} data-anchor-y={h.rotateAnchor.y}
                  points={h.rotatePoints.map(p=>`${p.x},${p.y}`).join(' ')} fill="transparent" pointerEvents="all"
                  style={{cursor:h.rotateCursor}} onPointerDown={e=>{e.stopPropagation();start(e,'rotate',h.index)}} />
              </g>)}
              {zoom <= 16 && showTransformHandles && <SelectionScaleHandles handles={drawnHandles}
                figma={uiMode === 'figma'} zoom={zoom} opacity={documentChromeOpacity} accent={selectionDash ? selectionAccent : undefined}
                onResize={(event, index) => {
                  event.stopPropagation()
                  start(event, 'resize', index)
                }} />}
              {zoom <= 16 && showRotationOrigin&&origin.visible&&(()=>{const p=drag.current?.kind==='rotate'?drag.current.rotationCenter!:originWorld();return <g
                data-testid="rotation-origin" style={{cursor:'move'}}
                onPointerDown={e=>{e.stopPropagation();start(e,'pivot')}} onDoubleClick={e=>{e.stopPropagation();setOrigin({x:.5,y:.5},true)}}>
                <g transform={`translate(${p.x} ${p.y}) scale(${1/zoom})`}>
                  <circle r={10} fill="transparent" pointerEvents="all"/><circle r={5} fill="white" stroke={SELECTION_BLUE} strokeWidth={1}/>
                  <path d="M-9 0H9 M0 -9V9" fill="none" stroke={SELECTION_BLUE} strokeWidth={1}/><title>{chromeCopy.rotateOrigin}</title>
                </g>
              </g>})()}
              {showTransformHandles && state.tool !== 'scale' && chromeSelected.length === 1 && ['ellipse', 'polygon', 'star'].includes(chromeDocument.nodes[chromeSelected[0].id].kind) && !chromeDocument.nodes[chromeSelected[0].id].network && (() => {
                const n = chromeDocument.nodes[chromeSelected[0].id]
                const angle = Math.PI / n.points - Math.PI / 2
                const liveDrag = drag.current
                const draggingShape = liveDrag?.kind === 'parameter' && liveDrag.node?.id === n.id &&
                  liveDrag.parameter !== undefined && shapeParameters.has(liveDrag.parameter)
                if (liveDrag && !draggingShape) return null
                const hovered = hover === n.id
                const handles: { field: NonNullable<Drag['parameter']>; point: Point; history: string; title: string }[] = []
                if (n.kind === 'ellipse') {
                  const closed = ellipseArcClosed(n.arc)
                  if (!showEllipseHandles(closed, hovered, draggingShape)) return null
                  const copy = {
                    arcStart: ['拖动调整圆弧起始角', chromeCopy.arcStart],
                    arcSweep: ['拖动调整圆弧扫过角', chromeCopy.arcSweep],
                    arcInner: ['拖动调整圆环内径', chromeCopy.arcInner],
                  } as const
                  for (const handle of ellipseHandlePoints(n.width, n.height, n.arc, closed, 14 / zoom))
                    handles.push({ field: handle.field, point: handle.point, history: copy[handle.field][0], title: copy[handle.field][1] })
                } else if (showPolygonStarHandles(hovered, draggingShape)) {
                  handles.push(
                    { field: 'cornerRadius', point: { x: n.width / 2, y: Math.min(n.height / 3, 12 + (n.cornerRadius ?? 0)) }, history: '拖动调整顶点圆角', title: chromeCopy.cornerRadiusHandle },
                    { field: 'points', point: { x: n.width, y: n.height / 2 }, history: '拖动调整顶点数量', title: chromeCopy.vertexCount },
                    ...(n.kind === 'star' ? [{ field: 'innerRadius' as const,
                      point: { x: n.width / 2 + Math.cos(angle) * n.width / 2 * n.innerRadius, y: n.height / 2 + Math.sin(angle) * n.height / 2 * n.innerRadius },
                      history: '拖动调整星形内半径', title: chromeCopy.starInner }] : []),
                  )
                }
                if (!handles.length) return null
                return handles.map(({ field, point, history, title }) => {
                  const p = apply(chromeSelected[0].matrix, point)
                  return <circle key={field} data-testid={`shape-${field}-handle`} data-node-id={n.id} cx={p.x} cy={p.y} r={5 / zoom}
                    fill="white" stroke={selectionColor} strokeWidth={1 / zoom} style={{ cursor: field === 'points' ? 'ns-resize' : 'crosshair' }}
                    onPointerDown={e => {
                      e.stopPropagation(); start(e, 'parameter', undefined, n.id)
                      if (drag.current?.kind === 'parameter') { drag.current.parameter = field; editor.begin(history) }
                    }}><title>{title}</title></circle>
                })
              })()}
              {canTransform && state.tool !== 'scale' && chromeSelected.length === 1 && (() => {
                const n = chromeDocument.nodes[chromeSelected[0].id]
                if (!n) return null
                const worldPoint = (local: { x: number; y: number }) => apply(chromeSelected[0].matrix, local)
                const beginMaterial = (event: React.PointerEvent, parameter: NonNullable<Drag['parameter']>, handle: number | undefined, history: string, fill?: number, stop?: number, channel?: 'fill' | 'stroke') => {
                  event.stopPropagation()
                  start(event, 'parameter', handle, n.id)
                  if (drag.current?.kind === 'parameter') {
                    drag.current.parameter = parameter
                    drag.current.materialFill = fill
                    drag.current.materialChannel = channel
                    drag.current.materialStop = stop
                    editor.begin(history)
                  }
                }
                if (editingFade && state.sketchFadeEdit?.id === n.id && n.sketchFade?.enabled && canUseSketchFade(n))
                  return <SketchFadeHandles editor={editor} matrix={chromeSelected[0].matrix} node={n} zoom={zoom}
                    selected={state.sketchFadeEdit.stop} world={world}
                    begin={(event,handle,index) => beginMaterial(event, handle, index, '调整淡化')}/>
                const activeBlur = blurEffectIndex === undefined ? undefined : n.effects[blurEffectIndex]
                if (activeBlur?.visible && (activeBlur.gradientBlur || activeBlur.zoomBlur)) {
                  const gradient = activeBlur.gradientBlur
                  if (gradient) {
                    const a = worldPoint({ x: gradient.start[0], y: gradient.start[1] })
                    const b = worldPoint({ x: gradient.end[0], y: gradient.end[1] })
                    // At low zoom or coincident anchors the end can cover the
                    // start entirely. Give the start an exposed ring without
                    // shifting either authored control point.
                    const overlap = Math.hypot(a.x - b.x, a.y - b.y) * zoom < 13
                    const stops = gradient.sketch?.stops
                    const addStop = (event: React.PointerEvent<SVGLineElement>) => {
                      if (event.button !== 0 || editor.interactionActive) return
                      event.stopPropagation()
                      const local = apply(inverse(selected[0].matrix), world(event))
                      let index: number | undefined
                      editor.updateProperties([n.id], node => {
                        const current = node.effects[blurEffectIndex!]
                        const ramp = current?.gradientBlur
                        if (current?.id === activeBlur.id && ramp?.sketch)
                          index = insertBlurStop(ramp.sketch.stops, blurStopOffset(ramp, local))
                      }, '添加模糊停靠点')
                      if (index !== undefined) onSelectBlurStop?.(index)
                    }
                    return <g data-testid="blur-edit-handles">
                      <line className="blur-axis" x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={1 / zoom} pointerEvents="none" />
                      {stops && <line data-testid="blur-stop-axis" x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                        stroke="transparent" strokeWidth={12 / zoom} pointerEvents="stroke"
                        style={{ cursor: 'crosshair' }} onPointerDown={addStop} />}
                      {stops?.map((stop, index) => {
                        if (stop.offset === 0 || stop.offset === 1) return null
                        return <circle key={index} className={`blur-anchor${index === blurStopIndex ? ' blur-stop-selected' : ''}`}
                          data-testid={`blur-stop-${index}`} cx={a.x + (b.x - a.x) * stop.offset}
                          cy={a.y + (b.y - a.y) * stop.offset} r={5 / zoom} strokeWidth={1 / zoom}
                          style={{ cursor: 'move' }} onPointerDown={event => {
                            onSelectBlurStop?.(index)
                            beginMaterial(event, 'blurStop', blurEffectIndex, '调整模糊停靠点')
                            if (drag.current?.kind === 'parameter') drag.current.blurStop = index
                          }} />
                      })}
                      {([['start', a], ['end', b]] as const).map(([endpoint, point]) =>
                        <circle key={endpoint} className="blur-anchor" data-testid={`blur-${endpoint}-handle`}
                          cx={point.x} cy={point.y} r={(endpoint === 'start' && overlap ? 11 : 6) / zoom} strokeWidth={1 / zoom}
                          style={{ cursor: 'crosshair' }} onPointerDown={(event) => {
                            const edge = stops?.findIndex(stop => stop.offset === (endpoint === 'start' ? 0 : 1)) ?? -1
                            if (edge >= 0) onSelectBlurStop?.(edge)
                            beginMaterial(event, 'blurEndpoint', blurEffectIndex, '调整模糊端点')
                            if (drag.current?.kind === 'parameter') drag.current.blurEndpoint = endpoint
                          }}>
                          <title>{locale === 'en' ? (endpoint === 'start' ? 'Blur start' : 'Blur end') : (endpoint === 'start' ? '模糊起点' : '模糊终点')}</title>
                        </circle>)}
                    </g>
                  }
                  const [x, y] = activeBlur.zoomBlur!.center
                  const origin = worldPoint({ x: x * n.width, y: y * n.height })
                  return <g data-testid="blur-edit-handles">
                    <circle className="blur-anchor zoom-blur-origin" data-testid="zoom-blur-origin-handle" cx={origin.x} cy={origin.y} r={7 / zoom}
                      strokeWidth={1 / zoom} style={{ cursor: 'crosshair' }}
                      onPointerDown={(event) => beginMaterial(event, 'zoomBlurCenter', blurEffectIndex, '调整缩放模糊焦点')}>
                      <title>{locale === 'en' ? 'Zoom blur origin' : '缩放模糊焦点'}</title>
                    </circle>
                    <path className="zoom-blur-crosshair" pointerEvents="none" strokeWidth={1 / zoom}
                      d={`M ${origin.x - 10 / zoom} ${origin.y} h ${20 / zoom}
                          M ${origin.x} ${origin.y - 10 / zoom} v ${20 / zoom}`} />
                  </g>
                }
                const marks: React.ReactNode[] = []
                // Zero-radius rectangles must still support direct corner rounding.
                if (rectangleCornerTarget(n) && !(uiMode === 'sketch' && n.autoCorners)) {
                  const cornerDrag = drag.current?.kind === 'parameter' && drag.current.parameter === 'rectangleCorner' && drag.current.node?.id === n.id
                  const corners = rectangleCornerIndices(uiMode, n.radii, hover === n.id, !!cornerDrag)
                  corners.forEach((index) => {
                    const p = worldPoint(cornerHandlePoint(n.width, n.height, n.radii, index, 14 / zoom))
                    marks.push(<circle key={`corner-${index}`}
                      className={uiMode === 'sketch' && hover !== n.id && drag.current?.parameter !== 'rectangleCorner'
                        ? 'sketch-inactive-corner' : undefined} data-testid={`corner-radius-${index}`} cx={p.x} cy={p.y} r={5 / zoom}
                      fill="white" stroke={selectionColor} strokeWidth={1 / zoom}
                      shapeRendering={uiMode === 'figma' ? 'crispEdges' : undefined} style={{ cursor: 'crosshair' }}
                      onDoubleClick={uiMode !== 'sketch' ? undefined : event => {
                        event.stopPropagation()
                        const single = event.metaKey || event.ctrlKey
                        editor.updateProperties([n.id], node => toggleSketchMaxRadius(node, single ? index : undefined), '最大圆角')
                      }}
                      onPointerDown={(event) => beginMaterial(event, 'rectangleCorner', index, '调整圆角')}>
                      <title>{chromeCopy.rectangleCorner}</title>
                    </circle>)
                  })
                }
                const glass = firstGlass(n)
                if (glass) {
                  const { origin, handle: p } = glassHandleWorld(chromeSelected[0].matrix, n.width, n.height, glass.angle, 22 / zoom)
                  marks.push(<g key="glass-light">
                    <line data-testid="glass-light-ray" x1={origin.x} y1={origin.y} x2={p.x} y2={p.y} stroke={selectionColor} strokeWidth={1 / zoom} pointerEvents="none" />
                    <circle data-testid="glass-light-handle" cx={p.x} cy={p.y} r={5 / zoom} fill="white" stroke={selectionColor} strokeWidth={1 / zoom} style={{ cursor: 'crosshair' }}
                      onPointerDown={(event) => beginMaterial(event, 'glassLight', glass.index, '调整玻璃光线')}>
                      <title>{chromeCopy.glassLight}</title>
                    </circle>
                  </g>)
                }
                const gradient = gradientEdit && gradientCanvasEditing(gradientEdit, n.id, gradientEdit.paintId, editor.sessionGeneration, state.page)
                  ? canvasGradientEdit(n, gradientEdit.paintId) : null
                if (gradient?.paint.kind === 'mesh' && gradient.paint.mesh) {
                  const mesh = gradient.paint.mesh
                  const meshPoint = (index: number) => worldPoint({ x: mesh.points[index].x * n.width, y: mesh.points[index].y * n.height })
                  const meshLines: React.ReactNode[] = []
                  for (let row = 0; row < mesh.rows; row++) for (let column = 0; column < mesh.columns; column++) {
                    const index = row * mesh.columns + column
                    if (column + 1 < mesh.columns) {
                      const a = meshPoint(index), b = meshPoint(index + 1)
                      meshLines.push(<line key={`mh-${row}-${column}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={selectionColor} strokeWidth={1 / zoom} pointerEvents="none" />)
                    }
                    if (row + 1 < mesh.rows) {
                      const a = meshPoint(index), b = meshPoint(index + mesh.columns)
                      meshLines.push(<line key={`mv-${row}-${column}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={selectionColor} strokeWidth={1 / zoom} pointerEvents="none" />)
                    }
                  }
                  marks.push(<g key="mesh" data-testid="mesh-gradient-canvas" data-canvas-gradient-handles="true">
                    {meshLines}
                    {mesh.points.map((point, index) => {
                      const p = meshPoint(index)
                      return <circle key={index} data-testid={`mesh-point-${index}`} cx={p.x} cy={p.y} r={5 / zoom}
                        fill={point.color} stroke={selectionColor} strokeWidth={1 / zoom} style={{ cursor: 'move' }}
                        onPointerDown={(event) => beginMaterial(event, 'meshPoint', index, '调整网格渐变', gradient.index, undefined, gradient.channel)}>
                        <title>{chromeCopy.meshPoint}</title>
                      </circle>
                    })}
                  </g>)
                } else if (gradient) {
                  const ends = gradientEndpoints(n.width, n.height, gradient.paint.angle)
                  const startPoint = worldPoint(ends.start)
                  const endPoint = worldPoint(ends.end)
                  const anglePoint = worldPoint(gradientAngleHandle(n.width, n.height, gradient.paint.angle, 14 / zoom))
                  const addStop = (event: React.PointerEvent<SVGLineElement>) => {
                    if (event.button !== 0 || editor.interactionActive) return
                    event.stopPropagation()
                    const local = apply(inverse(chromeSelected[0].matrix), world(event))
                    const offset = gradientStopOffset(ends.start, ends.end, local)
                    const currentPaint = gradient.channel === 'stroke'
                      ? editor.state.doc.nodes[n.id]?.strokes[gradient.index]?.paint
                      : editor.state.doc.nodes[n.id]?.fills[gradient.index]
                    const next = currentPaint && currentPaint.id === gradient.paint.id ? insertGradientStop(currentPaint.stops, offset) : null
                    if (!next) return
                    editor.updateProperties([n.id], node => {
                      const targetPaint = gradient.channel === 'stroke'
                        ? node.strokes[gradient.index]?.paint
                        : node.fills[gradient.index]
                      if (targetPaint && targetPaint.id === gradient.paint.id) targetPaint.stops = next
                    }, '添加渐变色标')
                  }
                  const cross = gradientSupportsCrossAxis(gradient.paint.kind)
                    ? gradientCrossHandle(n.width, n.height, gradient.paint.angle,
                      readGradientCrossRadius(n.width, n.height, gradient.paint.angle, gradient.paint.transform))
                    : null
                  const crossPoint = cross ? worldPoint(cross) : null
                  const origin = worldPoint({ x: n.width / 2, y: n.height / 2 })
                  marks.push(<g key="gradient" data-canvas-gradient-handles="true" data-gradient-channel={gradient.channel}>
                    <line data-testid="gradient-line" x1={startPoint.x} y1={startPoint.y} x2={endPoint.x} y2={endPoint.y} stroke={selectionColor} strokeWidth={1 / zoom} pointerEvents="none" />
                    <line data-testid="gradient-stop-axis" x1={startPoint.x} y1={startPoint.y} x2={endPoint.x} y2={endPoint.y}
                      stroke="transparent" strokeWidth={12 / zoom} pointerEvents="stroke" style={{ cursor: 'copy' }} onPointerDown={addStop}>
                      <title>{chromeCopy.gradientAddStop}</title>
                    </line>
                    {crossPoint && <line data-testid="gradient-cross-axis" x1={origin.x} y1={origin.y} x2={crossPoint.x} y2={crossPoint.y}
                      stroke={selectionColor} strokeWidth={1 / zoom} strokeDasharray={`${4 / zoom} ${3 / zoom}`} pointerEvents="none" />}
                    <circle data-testid="gradient-angle-handle" cx={anglePoint.x} cy={anglePoint.y} r={5 / zoom} fill="white" stroke={selectionColor} strokeWidth={1 / zoom} style={{ cursor: 'crosshair' }}
                      onPointerDown={(event) => beginMaterial(event, 'gradientAngle', undefined, '调整渐变', gradient.index, undefined, gradient.channel)}>
                      <title>{chromeCopy.gradientAngle}</title>
                    </circle>
                    {crossPoint && <circle data-testid="gradient-cross-handle" cx={crossPoint.x} cy={crossPoint.y} r={5 / zoom} fill="white" stroke={selectionColor} strokeWidth={1 / zoom} style={{ cursor: 'crosshair' }}
                      onPointerDown={(event) => beginMaterial(event, 'gradientCross', undefined, '调整渐变椭圆', gradient.index, undefined, gradient.channel)}>
                      <title>{chromeCopy.gradientCross}</title>
                    </circle>}
                    {gradient.paint.stops.map((stop, stopIndex) => {
                      const p = worldPoint(gradientStopPoint(n.width, n.height, gradient.paint.angle, stop.offset))
                      const active = (gradientEdit?.selectedStop === stopIndex) || (gradientKeyboardTarget?.nodeId === n.id && gradientKeyboardTarget.paintId === gradient.paint.id &&
                        gradientKeyboardTarget.index === stopIndex && gradientKeyboardTarget.session === editor.sessionGeneration &&
                        gradientKeyboardTarget.page === state.page && gradientKeyboardTarget.revision === state.version)
                      return <circle key={stopIndex} data-testid={`gradient-stop-${stopIndex}`} data-selected={active || undefined}
                        cx={p.x} cy={p.y} r={(active ? 5 : 3.5) / zoom} fill={stop.color} stroke={selectionColor} strokeWidth={1 / zoom} style={{ cursor: 'pointer' }}
                        onPointerDown={(event) => {
                          selectGradientCanvasStop(stopIndex)
                          beginMaterial(event, 'gradientStop', undefined, '调整渐变色标', gradient.index, stopIndex, gradient.channel)
                        }}>
                        <title>{chromeCopy.gradientStop}</title>
                      </circle>
                    })}
                  </g>)
                }
                return marks.length ? <g data-testid="material-handles">{marks}</g> : null
              })()}
              {showSelectionChrome && overlay.commands.labels.some(label => label.kind === 'selection-size') && (() => {
                const pill = uiMode === 'figma'
                  ? selectionSizePillLayout(spatialOutline ?? drawnCorners, chromeSelectionBox)
                  : { anchor: { x: chromeSelectionBox.x + chromeSelectionBox.width / 2, y: chromeSelectionBox.y + chromeSelectionBox.height }, basis: [1, 0, 0, 1] as [number, number, number, number], angle: 0, offsetY: 21 }
                return <SelectionChromeChip testId="canvas-selection-size" opacity={gpuOverlay ? 0 : 1} centered tone="accent" chipFill={selectionAccent}
                  x={pill.anchor.x}
                  y={pill.anchor.y + pill.offsetY / zoom}
                  rotateOrigin={pill.angle !== 0 ? pill.anchor : undefined}
                  rotateDeg={pill.angle !== 0 ? pill.angle : undefined}
                  text={selectionSizeLabel(chromeSharedOutline?.box ?? chromeLocalSelection, chromeSelectionBox, chromeSharedOutline?.basis ?? chromeSelected[0]?.matrix)}
                  size={10} zoom={zoom} fill={SIZE_PILL_TEXT} />
              })()}
              {(() => {
                const live = drag.current
                if (!live || live.kind !== 'parameter' || !live.sampledMovement || !live.node || !cursorPoint.current) return null
                const node = editor.state.doc.nodes[live.node.id]
                const text = node && shapeParameterCaption(live.parameter, node, live.handle, locale)
                if (!text) return null
                const viewW = host.current?.clientWidth || size.width
                const viewH = host.current?.clientHeight || size.height
                const rawScreen = worldToScreen(displayView, cursorPoint.current)
                const chipW = Math.max(48, text.length * 7 + 16), chipH = 22
                const sx = viewW > chipW + 16
                  ? Math.max(8, Math.min(rawScreen.x + 16, viewW - chipW - 8))
                  : rawScreen.x + 16
                const sy = viewH > chipH + 16
                  ? Math.max(24, Math.min(rawScreen.y - 18, viewH - chipH - 8))
                  : rawScreen.y - 18
                const clampedWorld = screenToWorld(displayView, { x: sx, y: sy })
                return <SelectionChromeChip testId="shape-parameter-readout" opacity={1} tone="accent" chipFill={selectionColor}
                  x={clampedWorld.x} y={clampedWorld.y}
                  text={text} size={11} zoom={zoom} fill={SIZE_PILL_TEXT} />
              })()}
              {(overlay.commands.labels ?? []).filter(label => label.kind === 'selection-name').map(label => (
                <SelectionChromeChip key="selection-name" testId="canvas-selection-name" opacity={gpuOverlay ? 0 : 1}
                  x={label.anchor.x} y={label.anchor.y + label.offset.y / zoom}
                  text={label.text} size={label.size} zoom={zoom} fill={label.color} />
              ))}
            </g>
          )}
          {!selectionChromeOn && <MeasurementGuides measurements={measurements} labels={measurementLabels} zoom={zoom}
            hidden={!!gpuOverlay} crisp={overlay.commands.crispMeasurements} />}
        </g>
        {zoom > 16 && selectionChromeOn && (() => {
          const toScreen = (p: Point): Point => ({ x: p.x * zoom + displayView.x, y: p.y * zoom + displayView.y })
          const outlineCorners = spatialOutline ?? drawnCorners
          const dashedOutline = selectionDash ?? (cropFrame ? '5 3' : undefined)
          return (
            <g
              data-canvas-camera-pan={cameraFreeFlag ? 'screen' : undefined}
              className="selection selection-screen-chrome"
              data-screen-zoom={zoom}
              data-screen-vx={displayView.x}
              data-screen-vy={displayView.y}
              data-selection-readonly={selectionFeedback.readOnly}
              data-selection-locked={selectionFeedback.locked || undefined}
              data-selection-count={chromeSelected.length}>
              {showSelectionChrome && chromeSelected.length > 1 && chromeSelected.map((entry, index) => {
                const geometric = heldRotationMembers?.[index] ?? chromeSelectionMembers[index].corners
                if (!geometric?.length) return null
                const reference = uiMode === 'sketch' && state.alignmentReference === entry.id
                const strokePx = reference ? 2 * SELECTION_MEMBER_STROKE_PX : SELECTION_MEMBER_STROKE_PX
                const d = crispScreenOutlinePath(geometric, displayView, size.width, size.height, strokePx)
                return <path key={entry.id} data-testid="canvas-selection-member" data-node-id={entry.id} d={d}
                  opacity={documentChromeOpacity}
                  data-alignment-reference={reference || undefined} fill={selectionColor} stroke="none"
                  shapeRendering={uiMode === 'figma' ? 'crispEdges' : undefined} pointerEvents="none" />
              })}
              {showSelectionChrome && (dashedOutline ? (
                <path
                  data-testid="canvas-selection-outline"
                  data-selection-role={chromeSelected.length > 1 ? 'union' : 'object'}
                  data-selection-chrome={selectionChromeKind}
                  data-selection-held={heldRotationMembers ? 'texture' : undefined}
                  opacity={cropFrame ? 1 : documentChromeOpacity}
                  d={clippedScreenEdgesPath(outlineCorners, displayView, size.width, size.height)}
                  fill="none"
                  stroke={selectionAccent}
                  strokeWidth={SELECTION_UNION_STROKE_PX}
                  strokeDasharray={dashedOutline}
                  strokeLinejoin="miter"
                  shapeRendering="crispEdges"
                  pointerEvents="none"
                />
              ) : (
                <path
                  data-testid="canvas-selection-outline"
                  data-selection-role={chromeSelected.length > 1 ? 'union' : 'object'}
                  data-selection-chrome={selectionChromeKind}
                  data-selection-held={heldRotationMembers ? 'texture' : undefined}
                  opacity={cropFrame ? 1 : documentChromeOpacity}
                  d={crispScreenOutlinePath(outlineCorners, displayView, size.width, size.height, SELECTION_UNION_STROKE_PX)}
                  fill={selectionAccent}
                  stroke="none"
                  shapeRendering="crispEdges"
                  pointerEvents="none"
                />
              ))}
              {showSelectionChrome && selectionFeedback.locked && <LockedSelectionChrome mode={uiMode}
                corners={outlineCorners} zoom={zoom} project={toScreen}
                label={locale === 'en' ? 'Unlock' : '解锁图层'}
                onUnlock={() => {
                  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
                  void dispatchEditorCommand(editor, 'unlock-selection')
                }} />}
              {showTransformHandles && drawnHandles.map(h => {
                const a = toScreen(h.point), b = toScreen(h.next)
                const clipped = clipSegmentToViewport(a, b, size.width, size.height, 24)
                if (!clipped) return null
                return <line key={`edge-${h.index}`} data-testid={`resize-edge-${h.index}`}
                  x1={clipped.a.x} y1={clipped.a.y} x2={clipped.b.x} y2={clipped.b.y}
                  stroke="transparent" strokeWidth={8} pointerEvents="stroke" style={{cursor:h.edgeCursor}}
                  onPointerDown={e=>{e.stopPropagation();start(e,'resize',h.index+4)}} />
              })}
              {showTransformHandles && canRotateSelection && state.tool!=='scale' && drawnHandles.map(h => <g key={`rotate-${h.index}`} className="selection-rotate">
                <polygon data-testid={`rotate-corner-${h.index}`} data-anchor-x={h.rotateAnchor.x} data-anchor-y={h.rotateAnchor.y}
                  points={h.rotatePoints.map(p=>{ const s = toScreen(p); return `${s.x},${s.y}` }).join(' ')} fill="transparent" pointerEvents="all"
                  style={{cursor:h.rotateCursor}} onPointerDown={e=>{e.stopPropagation();start(e,'rotate',h.index)}} />
              </g>)}
              {showTransformHandles && <SelectionScaleHandles handles={drawnHandles}
                figma={uiMode === 'figma'} zoom={zoom} opacity={documentChromeOpacity} project={toScreen} accent={selectionDash ? selectionAccent : undefined}
                onResize={(event, index) => {
                  event.stopPropagation()
                  start(event, 'resize', index)
                }} />}
              {showRotationOrigin&&origin.visible&&(()=>{const p=toScreen(drag.current?.kind==='rotate'?drag.current.rotationCenter!:originWorld());return <g
                data-testid="rotation-origin" style={{cursor:'move'}}
                onPointerDown={e=>{e.stopPropagation();start(e,'pivot')}} onDoubleClick={e=>{e.stopPropagation();setOrigin({x:.5,y:.5},true)}}>
                <g transform={`translate(${p.x} ${p.y})`}>
                  <circle r={10} fill="transparent" pointerEvents="all"/><circle r={5} fill="white" stroke={SELECTION_BLUE} strokeWidth={1}/>
                  <path d="M-9 0H9 M0 -9V9" fill="none" stroke={SELECTION_BLUE} strokeWidth={1}/><title>{chromeCopy.rotateOrigin}</title>
                </g>
              </g>})()}
            </g>
          )
        })()}
        {spatialPivot && (cameraFreeFlag
          ? <g data-canvas-camera-pan="screen"><SpatialCanvasControls pivot={spatialPivot} screen={worldToScreen(displayView, spatialPivot)}
              zoom={zoom} locale={locale} onStart={startSpatialGesture} /></g>
          : <SpatialCanvasControls pivot={spatialPivot} screen={worldToScreen(displayView, spatialPivot)}
              zoom={zoom} locale={locale} onStart={startSpatialGesture} />)}
        <g data-canvas-camera-pan={panMarker} transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}
          visibility={exactOverlayMatches || !!ownedDrag ? 'visible' : 'hidden'}>
          {!hidePanChrome && vectorNode?.network && (
            <g transform={matrixString(worldMatrix(state.doc, vectorNode.id))}>
              {vectorNode.network.edges.map((edge) => (
                <React.Fragment key={edge.id}>
                  <path
                    d={edgeD(vectorNode.network!, edge, false, true, vectorVertices)}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={12 / zoom}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      if (!displayedSnapshot ||
                          e.button !== 0 || !e.isPrimary || drag.current || pencil.current ||
                          (e.ctrlKey && /Mac|iPhone|iPad/.test(navigator.platform))) return
                      if (uiMode === 'sketch' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
                        if (exactOverlayMatches && !space.current &&
                            insertSketchSegmentMidpoint(editor, state.doc.nodes[vectorNode.id], edge.id)) {
                          e.preventDefault()
                          host.current?.focus({ preventScroll: true })
                        }
                        return
                      }
                      if (e.altKey)
                        editor.update(
                          [vectorNode.id],
                          (n) => {
                            const network = n.network ?? editablePointNetwork(n, uiMode === 'sketch')
                            splitEdge(network, edge.id)
                            if (!n.network) Object.assign(n, pointNetworkPatch(n, network))
                          },
                          '分割路径段',
                        )
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      if (!displayedSnapshot ||
                          e.button !== 0 || drag.current || pencil.current || !editor.topSelection().includes(vectorNode.id)) return
                      editor.update(
                        [vectorNode.id],
                        (n) => {
                          const network = n.network ?? editablePointNetwork(n, uiMode === 'sketch')
                          splitEdge(network, edge.id)
                          if (!n.network) Object.assign(n, pointNetworkPatch(n, network))
                        },
                        '分割路径段',
                      )
                    }}
                  />
                  {(['c1', 'c2'] as const).map((control) => {
                    const anchorId = control === 'c1' ? edge.from : edge.to
                    const selectedVertices = state.editingVertices?.length ? state.editingVertices : state.editingVertex ? [state.editingVertex] : null
                    if (selectedVertices && !selectedVertices.includes(anchorId) && !(uiMode === 'sketch' && measureKeys.alt)) return null
                    const p = edge[control],
                      v = vectorNode.network!.vertices.find((v) => v.id === anchorId)!
                    return (
                      p && (
                        <g key={control}>
                          <line
                            x1={v.x}
                            y1={v.y}
                            x2={p.x}
                            y2={p.y}
                            stroke="#99ceff"
                            strokeWidth={1 / zoom}
                          />
                          <circle
                            data-testid="vector-control"
                            cx={p.x}
                            cy={p.y}
                            r={3.5 / zoom}
                            fill="white"
                            stroke={uiMode === 'sketch' ? selectionColor : '#0d99ff'}
                            strokeWidth={1 / zoom}
                            onPointerDown={(e) => {
                              e.stopPropagation()
                              start(
                                e,
                                'handle',
                                undefined,
                                vectorNode.id,
                                undefined,
                                edge.id,
                                control,
                              )
                            }}
                          />
                        </g>
                      )
                    )
                  })}
                </React.Fragment>
              ))}
              {vectorNode.network.vertices.map((v) => {
                const mode = explicitCurveMode(vectorNode.network!, v.id)
                const degree = vectorDegrees?.get(v.id) ?? 0
                const accent = selectionColor
                return (
                <React.Fragment key={v.id}>
                {degree >= 3 && (
                  <circle
                    data-testid="vector-hub-ring"
                    data-vertex-id={v.id}
                    cx={v.x}
                    cy={v.y}
                    r={6.5 / zoom}
                    fill="none"
                    stroke={accent}
                    strokeWidth={1 / zoom}
                    strokeDasharray={`${2 / zoom} ${1.5 / zoom}`}
                    pointerEvents="none"
                  />
                )}
                <rect
                  data-testid="vector-anchor"
                  data-node-id={vectorNode.id}
                  data-vertex-id={v.id}
                  data-vertex-degree={degree}
                  data-curve-mode={mode}
                  x={v.x - 4 / zoom}
                  y={v.y - 4 / zoom}
                  width={8 / zoom}
                  height={8 / zoom}
                  fill={(state.editingVertices?.includes(v.id) || state.editingVertex === v.id) ? accent : 'white'}
                  stroke={accent}
                  strokeWidth={1 / zoom}
                  shapeRendering={uiMode === 'figma' ? 'crispEdges' : undefined}
                  onPointerEnter={() => setVectorAnchorHover(v.id)}
                  onPointerLeave={() => setVectorAnchorHover(current => current === v.id ? null : current)}
                  onPointerDown={(e) => {
                    e.stopPropagation()
                    start(e, 'vertex', undefined, vectorNode.id, v.id)
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    if (!displayedSnapshot ||
                        e.button !== 0 || drag.current || pencil.current || !editor.topSelection().includes(vectorNode.id)) return
                    if (uiMode === 'sketch') {
                      if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) editSketchAnchors([v.id], undefined, vectorNode.id)
                      return
                    }
                    editor.update(
                      [vectorNode.id],
                      (n) => {
                        const network = n.network ?? editablePointNetwork(n)
                        toggleAnchorSmoothing(network, v.id)
                        if (!n.network) Object.assign(n, pointNetworkPatch(n, network))
                      },
                      '切换矢量锚点',
                    )
                  }}
                >{mode && <title>{anchorModeLabels[mode][locale === 'en' ? 1 : 0]}</title>}</rect>
                </React.Fragment>
                )
              })}
            </g>
          )}
          {activeCropNode && cropFill?.image && cropImageTransform && (
            <Suspense fallback={null}>
              <InteractiveCropSvg
                node={activeCropNode}
                world={worldMatrix(state.doc, activeCropNode.id)}
                zoom={zoom}
                imageHref={cropFill.image}
                transform={cropImageTransform}
                viewport={{
                  x: -displayView.x / zoom,
                  y: -displayView.y / zoom,
                  width: size.width / zoom,
                  height: size.height / zoom,
                }}
                panActive={spaceHeld || state.tool === 'hand' || panning}
                onTransform={next => { previewImageCrop(editor, activeCropNode.id, cropFill.id, next) }}
                onGestureStart={() => { cropDragging.current = true }}
                // Crop stays one live preview until Apply/outside-click; each
                // pointer release must not become its own history entry.
                onGestureEnd={() => { cropDragging.current = false }}
                onApply={() => finishImageCropEdit(editor)}
                screenToWorldPoint={(clientX, clientY) => {
                  const r = host.current?.getBoundingClientRect()
                  return screenToWorld(displayView, { x: clientX - (r?.left ?? 0), y: clientY - (r?.top ?? 0) })
                }}
              />
            </Suspense>
          )}
          {cropRect && drag.current?.kind === 'crop' && drag.current.node && state.doc.nodes[drag.current.node.id] && (
            <g
              data-testid="crop-overlay"
              transform={matrixString(worldMatrix(state.doc, drag.current.node.id))}
              pointerEvents="none"
            >
              <path
                d={`M0 0H${state.doc.nodes[drag.current.node.id].width}V${state.doc.nodes[drag.current.node.id].height}H0Z M${cropRect.x} ${cropRect.y}h${cropRect.width}v${cropRect.height}h${-cropRect.width}Z`}
                fillRule="evenodd"
                fill="#00000066"
              />
              <rect {...cropRect} fill="none" stroke="#ffffff" strokeWidth={1 / zoom} />
            </g>
          )}
          {marqueeChrome && <g data-testid="canvas-marquee-selection" pointerEvents="none">
            {marqueeChrome.chosen.length > 1 && marqueeChrome.chosen.map((entry, index) => {
              const corners = marqueeChrome.memberPoints[index]
              if (!corners?.length) return null
              const points = corners.map(point => `${point.x},${point.y}`).join(' ')
              return <polygon key={entry.id} data-testid="canvas-selection-member" data-node-id={entry.id} points={points}
                fill="none" stroke={selectionColor} strokeWidth={SELECTION_MEMBER_STROKE_PX} vectorEffect="non-scaling-stroke"
                shapeRendering={uiMode === 'figma' ? 'crispEdges' : undefined} />
            })}
            <polygon data-testid="canvas-selection-outline" data-selection-role={marqueeChrome.chosen.length > 1 ? 'union' : 'object'}
              points={marqueeChrome.corners.map(point => `${point.x},${point.y}`).join(' ')}
              fill="none" stroke={selectionColor} strokeWidth={SELECTION_UNION_STROKE_PX} strokeLinejoin="miter"
              vectorEffect="non-scaling-stroke" shapeRendering="crispEdges" />
            {marqueeChrome.handles.map(handle => <SelectionResizeHandle key={handle.index} handle={handle}
              zoom={zoom} figma={uiMode === 'figma'} />)}
            <SelectionChromeChip testId="canvas-selection-size" centered tone="accent" opacity={1}
              x={marqueeChrome.box.x + marqueeChrome.box.width / 2}
              y={marqueeChrome.box.y + marqueeChrome.box.height + 21 / zoom}
              text={marqueeChrome.size} size={10} zoom={zoom} fill={SIZE_PILL_TEXT} />
          </g>}
          {rubber && (
            <g>{creationGhost ? null : <>
              <rect
                {...rubber}
                data-testid={drag.current?.kind === 'marquee' ? 'canvas-marquee' : undefined}
                fill={drag.current?.kind === 'marquee' ? MARQUEE_FILL : 'none'}
                stroke={drag.current?.kind === 'marquee' ? 'none' : SELECTION_BLUE}
                strokeWidth={drag.current?.kind === 'marquee' ? undefined : 1 / zoom}
                strokeDasharray={
                  drag.current?.kind === 'marquee' || drag.current?.kind === 'create' ? undefined : `${4 / zoom} ${3 / zoom}`
                }
                pointerEvents="none"
              />
              {drag.current?.kind === 'marquee' && <path data-testid="canvas-marquee-border"
                d={crispOutlinePath(boxPoints(rubber), displayView, SELECTION_UNION_STROKE_PX)}
                fill={SELECTION_BLUE} stroke="none" shapeRendering="crispEdges" pointerEvents="none" />}
            </>}{drag.current?.kind === 'create' && (() => {
              const labelText = `${Number(rubber.width.toFixed(2))} × ${Number(rubber.height.toFixed(2))}`
              const pillW = (labelText.length * 6.8 + 14) / zoom
              const pillH = 20 / zoom
              const viewMinX = (-displayView.x + 8) / zoom
              const viewMaxX = (size.width - displayView.x - 8) / zoom
              const viewMinY = (-displayView.y + 8) / zoom
              const viewMaxY = (size.height - displayView.y - 8) / zoom
              const rawCx = rubber.x + rubber.width / 2
              const cx = viewMaxX - viewMinX > pillW ? Math.max(viewMinX + pillW / 2, Math.min(rawCx, viewMaxX - pillW / 2)) : rawCx
              const belowY = rubber.y + rubber.height + 18 / zoom
              const topY = belowY + 5 / zoom > viewMaxY
                ? Math.max(viewMinY + pillH / 2, rubber.y - 10 / zoom)
                : belowY
              return <g pointerEvents="none">
                <rect x={cx - pillW / 2} y={topY - pillH * 0.72} width={pillW} height={pillH} rx={4 / zoom} fill={selectionColor} />
                <text x={cx} y={topY}
                  textAnchor="middle" fontSize={11 / zoom} fill={SIZE_PILL_TEXT} pointerEvents="none" data-testid="creation-dimensions" data-width={rubber.width} data-height={rubber.height}>
                  {labelText}
                </text>
              </g>
            })()}</g>
          )}
          {!guides.surface && (['x', 'y'] as const).map(axis => {
            const guide = guides[axis]
            if (!guide) return null
            const d = crispSegmentPath(
              axis === 'x' ? { x: guide.position, y: guide.start } : { x: guide.start, y: guide.position },
              axis === 'x' ? { x: guide.position, y: guide.end } : { x: guide.end, y: guide.position },
              displayView, 1)
            if (!d) return null
            return <path key={axis} data-testid="canvas-alignment-guide" data-axis={axis} data-position={guide.position}
              d={d} fill={ALIGNMENT_GUIDE} stroke="none" shapeRendering="crispEdges" pointerEvents="none" />
          })}
          {guides.gaps && <MoveGapGuides gaps={guides.gaps} zoom={zoom} crisp={uiMode === 'figma'} color={uiMode === 'sketch' ? ALIGNMENT_GUIDE : SPACING_RED} />}
          {guides.distances && <MoveDistanceGuides distances={guides.distances} zoom={zoom} crisp={uiMode === 'figma'} color={ALIGNMENT_GUIDE} />}
          {guides.dimensions && <ResizeDimensionGuides dimensions={guides.dimensions} zoom={zoom} crisp={uiMode === 'figma'} color={ALIGNMENT_GUIDE} />}
          {pen && (
            <g
              transform={pen.id ? matrixString(worldMatrix(state.doc, pen.id)) : undefined}
              pointerEvents="none"
              data-testid="pen-overlay"
            >
              <path d={networkD(pen.network)} fill="none" stroke={PEN_BLUE} strokeWidth={1.5 / zoom} />
              {pen.network.vertices.map((v) => (
                <rect
                  key={v.id}
                  data-testid="pen-anchor"
                  data-pen-active={v.id === pen.last ? 'true' : undefined}
                  x={v.x - 3.5 / zoom}
                  y={v.y - 3.5 / zoom}
                  width={7 / zoom}
                  height={7 / zoom}
                  fill={v.id === pen.last ? PEN_BLUE : 'white'}
                  stroke={PEN_BLUE}
                  strokeWidth={1 / zoom}
                />
              ))}
              {affordance === 'close' && penLocalCursor && (
                <circle cx={penLocalCursor.x} cy={penLocalCursor.y} r={7 / zoom} fill="none" stroke={PEN_BLUE} strokeWidth={1 / zoom} />
              )}
              {pen.outgoing && pen.last && (() => {
                const from = pen.network.vertices.find(vertex => vertex.id === pen.last)
                if (!from) return null
                return (
                  <g data-testid="pen-handle">
                    <line x1={from.x} y1={from.y} x2={pen.outgoing.x} y2={pen.outgoing.y} stroke={PEN_BLUE} strokeWidth={1 / zoom} />
                    <circle cx={pen.outgoing.x} cy={pen.outgoing.y} r={3.5 / zoom} fill="white" stroke={PEN_BLUE} strokeWidth={1 / zoom} />
                  </g>
                )
              })()}
              {pen.last && penLocalCursor && (() => {
                const from = pen.network.vertices.find((v) => v.id === pen.last)!
                const aim = penKeys.shift ? apply(inverse(penMatrix), constrainToAngles(apply(penMatrix, from), cursor!)) : penLocalCursor
                return <path d={penCurvePath(from, pen.outgoing, aim)} fill="none" stroke={PEN_BLUE} strokeWidth={1 / zoom} />
              })()}
            </g>
          )}
          {textPathNode && (
            <TextPathHandlesSvg
              node={textPathNode}
              matrix={worldMatrix(state.doc, textPathNode.id)}
              zoom={zoom}
              locale={locale}
              onDragStartOffset={e => startTextPathHandleDrag(textPathNode.id, 'offset', e)}
              onDragNormalOffset={e => startTextPathHandleDrag(textPathNode.id, 'normal', e)}
              onFlipDirection={() => {
                if (editor.interactionActive || !commitPendingEdits(editor)) return
                editor.update([textPathNode.id], target => {
                  if (target.textPath) target.textPath.reverse = !target.textPath.reverse
                }, '翻转路径文字方向')
              }}
            />
          )}
          {hotspots.map(entry => <rect key={entry.id} data-testid="prototype-hotspot" transform={matrixString(entry.matrix)}
              width={state.doc.nodes[entry.id].width} height={state.doc.nodes[entry.id].height} fill="none"
              stroke="#0d99ff" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" pointerEvents="none" />)}
          {links.map(link => {
            const interactiveLink = !spaceHeld && state.tool === 'select' && (figmaPrototype || sketchInteraction)
            const activeLink = selectedLinkId === link.id || hoveredLinkId === link.id
            const pathD = `M${link.from.x} ${link.from.y} C${link.c1.x} ${link.c1.y} ${link.c2.x} ${link.c2.y} ${link.to.x} ${link.to.y}`
            return <g key={link.id} data-testid="prototype-link" data-link-id={link.id} data-off-page={link.offPage ? 'true' : 'false'}
              data-selected={selectedLinkId === link.id ? 'true' : undefined} data-hovered={hoveredLinkId === link.id ? 'true' : undefined}>
              {interactiveLink && <path d={pathD} fill="none" stroke="transparent" strokeWidth={12 / zoom}
                pointerEvents="stroke" style={{ cursor: 'pointer' }}
                onPointerEnter={() => setHoveredLinkId(link.id)}
                onPointerLeave={() => setHoveredLinkId(prev => prev === link.id ? null : prev)}
                onPointerDown={event => {
                  if (event.button !== 0) return
                  event.stopPropagation()
                  const pt = world(event)
                  if (hitPrototypeHead(link, pt, zoom)) {
                    setSelectedLinkId(null)
                    jumpToNode(editor, link.targetId, size)
                  } else {
                    editor.select([link.sourceId])
                    setSelectedLinkId(link.id)
                  }
                }} />}
              <path d={pathD} fill="none" stroke={selectionColor} strokeWidth={(activeLink ? 3 : 2) / zoom} pointerEvents="none" />
              <polygon data-testid="prototype-link-arrow" points={prototypeArrowPoints(link.to, link.c2, zoom).map(point => `${point.x},${point.y}`).join(' ')} fill={selectionColor} pointerEvents="none" />
              {link.label && <text x={link.to.x + 8 / zoom} y={link.to.y - 8 / zoom} fontSize={11 / zoom} fill={selectionColor} pointerEvents="none">{link.label}</text>}
            </g>
          })}
        </g>
        <g data-canvas-camera-pan={panMarker} transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}>
          <VectorPathHover editor={editor} hostRef={host} probeRef={hoverProbe} zoom={zoom} />
          <RotateCopiesCanvasPreview editor={editor} zoom={zoom} locale={locale}
            worldFromEvent={event => screenToWorld(displayViewRef.current, screenPoint(event))} />
          <MakeGridCanvasPreview editor={editor} zoom={zoom} locale={locale} />
          <OffsetPathOriginalPreview editor={editor} zoom={zoom} />
        </g>
        {creationGhost && <g data-canvas-camera-pan={panMarker} transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`} pointerEvents="none">
          <g data-testid="creation-fill" data-fill={creationVisiblePaint(creationGhost)} transform={matrixString(creationGhostTransform!)}>
            {creationGhost.kind === 'ellipse' ? <ellipse cx={creationGhost.width / 2} cy={creationGhost.height / 2} rx={Math.max(creationGhost.width, 0.01) / 2} ry={Math.max(creationGhost.height, 0.01) / 2} fill={creationVisiblePaint(creationGhost)} stroke="#0d99ff" strokeWidth={1 / zoom} />
              : creationGhost.kind === 'line' && creationGhost.network?.vertices.length === 2 ? <line x1={creationGhost.network.vertices[0].x} y1={creationGhost.network.vertices[0].y} x2={creationGhost.network.vertices[1].x} y2={creationGhost.network.vertices[1].y} stroke={creationVisiblePaint(creationGhost)} strokeWidth={Math.max(creationGhost.strokes[0]?.width || 1, 1)} strokeLinecap="round" />
              : creationPolygonPoints ? <polygon points={creationPolygonPoints} fill={creationVisiblePaint(creationGhost)}
                stroke={uiMode === 'sketch' ? '#0d99ff' : undefined} strokeWidth={uiMode === 'sketch' ? 1 / zoom : undefined} />
              : <rect width={creationGhost.width} height={creationGhost.height} rx={creationGhost.radii?.[0] || 0} fill={creationVisiblePaint(creationGhost)} stroke="#0d99ff" strokeWidth={1 / zoom} />}
          </g>
        </g>}
      </svg>
      {uiMode === 'figma' && !devMode && cameraLeaf((_, display) =>
        <FigmaVectorOperationToolbar editor={editor} view={display} locale={locale}
          focusCanvas={() => host.current?.focus({ preventScroll: true })} />)}
      {selectedLinkId && (figmaPrototype || sketchInteraction) && (() => {
        const link = links.find(item => item.id === selectedLinkId)
        if (!link) return null
        const parts = link.id.split(':')
        const actionIdx = Number(parts.pop()), eventIdx = Number(parts.pop()), sourceId = parts.join(':')
        const interaction = state.doc.prototype?.interactions[sourceId]?.[eventIdx]
        const action = interaction?.actions[actionIdx]
        if (!interaction || !action) return null
        const midWorld = { x: (link.from.x + link.to.x) / 2, y: (link.from.y + link.to.y) / 2 }
        const midScreen = worldToScreen(displayView, midWorld)
        const popW = 228, popH = 152
        const minTop = uiMode === 'sketch' ? 60 : 8
        const left = Math.max(8, Math.min(midScreen.x - popW / 2, Math.max(8, size.width - popW - 8)))
        const top = Math.max(minTop, Math.min(midScreen.y + 12, Math.max(minTop, size.height - popH - 16)))
        const en = locale === 'en'
        const targetName = action.target ? (state.doc.nodes[action.target]?.name ?? action.target) : ''
        return <div
          className="prototype-interaction-popover"
          data-testid="prototype-interaction-popover"
          role="dialog"
          aria-label={en ? 'Interaction details' : '交互详情'}
          style={{ left, top }}
          onPointerDown={event => event.stopPropagation()}
          onDoubleClick={event => event.stopPropagation()}
          onKeyDown={event => {
            event.stopPropagation()
            if (event.key === 'Escape') { event.preventDefault(); setSelectedLinkId(null) }
          }}
        >
          <header>
            <strong>{en ? 'Interaction Details' : '交互详情'}</strong>
            <button type="button" aria-label={en ? 'Close' : '关闭'} onClick={() => setSelectedLinkId(null)}>×</button>
          </header>
          <div className="prototype-interaction-fields">
            <label><span>{en ? 'Trigger' : '触发'}</span><span>{interaction.trigger}</span></label>
            <label><span>{en ? 'Action' : '动作'}</span><span>{action.kind}{targetName ? ` → ${targetName}` : ''}</span></label>
            <label>
              <span>{en ? 'Animation' : '过渡动画'}</span>
              <select aria-label={en ? 'Transition' : '过渡动画'} value={action.transitionStyle ?? 'none'} onChange={event => {
                const nextStyle = event.currentTarget.value as NonNullable<typeof action.transitionStyle>
                editor.change('修改原型过渡动画', draft => {
                  const targetAction = draft.prototype?.interactions[sourceId]?.[eventIdx]?.actions[actionIdx]
                  if (targetAction) targetAction.transitionStyle = nextStyle
                })
              }}>
                <option value="none">{en ? 'Instant' : '即时'}</option>
                <option value="dissolve">{en ? 'Dissolve' : '溶解'}</option>
                <option value="smart-animate">{en ? 'Smart animate' : '智能动画'}</option>
                <option value="move-in">{en ? 'Move in' : '移入'}</option>
                <option value="push">{en ? 'Push' : '推入'}</option>
                <option value="slide-in">{en ? 'Slide in' : '滑入'}</option>
              </select>
            </label>
          </div>
          <div className="prototype-interaction-actions">
            <button type="button" data-testid="prototype-interaction-delete" onClick={() => {
              editor.change('删除原型连线', draft => {
                const list = draft.prototype?.interactions[sourceId]
                const ev = list?.[eventIdx]
                if (!ev) return
                ev.actions.splice(actionIdx, 1)
                if (!ev.actions.length) list!.splice(eventIdx, 1)
                if (!list!.length) delete draft.prototype!.interactions[sourceId]
              })
              setSelectedLinkId(null)
            }}>{en ? 'Remove interaction' : '删除交互'}</button>
          </div>
        </div>
      })()}
      {(figmaPrototype || sketchInteraction) && state.tool === 'select' && !drag.current && !textEdit && !devInspect &&
        displayedSnapshot?.document === state.doc && <>
          {figmaPrototype && onPreviewFlow && <PrototypeFlowBadges document={state.doc} page={state.page} entries={entries}
            view={displayView} size={size} locale={locale} onPreview={onPreviewFlow} />}
          <PrototypeWire sketch={uiMode === 'sketch'} overlayPreview={sketchPrototype} editor={editor} entries={entries} view={displayView} locale={locale} />
        </>}
      {selectionFeedback.message && <div role="status" data-testid="canvas-selection-reason"
        style={{
          position: 'absolute',
          left: state.rulers ? 28 : 12,
          top: (uiMode === 'sketch' ? 56 : 12) + (state.rulers ? 20 : 0),
          zIndex: 14,
          pointerEvents: 'none',
          padding: '5px 8px',
          borderRadius: 4,
          background: 'var(--workspace-panel, #ffffffeb)',
          color: 'var(--workspace-muted, #616675)',
          border: '1px solid var(--workspace-border, rgba(0, 0, 0, 0.08))',
          fontSize: 11,
        }}>
        {presentChrome(selectionFeedback.message, locale)}
      </div>}
      <div className="canvas-caption">
        <span className="status-dot" />
        {chromeCopy.freeCanvas}<span>{chromeCopy.freeCanvasHint}</span>
      </div>
      {vectorBarNode && !pen && !vectorToolbarDocked && (
        <VectorEditBar mode={uiMode} editor={editor} node={vectorBarNode} tool={state.tool} locale={locale} />
      )}
      {pen && (
        <div className="pen-hint" data-testid="pen-hint" data-pen-closed={pen.closed ? 'true' : 'false'}>
          {pen.closed ? chromeCopy.penClosedHint : chromeCopy.penHint}
          <button
            type="button"
            data-testid="pen-done"
            onClick={(e) => {
              e.stopPropagation()
              finishPen()
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {chromeCopy.penDone}
          </button>
        </div>
      )}
      {cameraLeaf((camera) => <>
      {uiMode === 'sketch' && state.showOverview && <CanvasOverview editor={editor} entries={entries} view={camera}
        size={size} contentBounds={openingSource?.bounds ?? nativeSource?.bounds} label={locale === 'en' ? 'Canvas minimap' : '画布迷你地图'} />}
      <CanvasScrollbars editor={editor} entries={entries} view={camera} size={size} onPanGestureChange={setPanning} contentBounds={openingSource?.bounds??nativeSource?.bounds}/>
      </>)}
      {zoomControlsTarget ? createPortal(<MemoizedViewControls editor={editor} size={size} fit={fitView} compact outlineAvailable={outlineAvailable} />, zoomControlsTarget) :
        <MemoizedViewControls editor={editor} size={size} fit={fitView} compact={compactChrome} outlineAvailable={outlineAvailable} />}
    </div>
  )
}
