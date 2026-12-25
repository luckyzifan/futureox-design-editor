import { ownsCanvasTextEntry } from './canvas-text-entry-owner'
import { useCreationSeeds } from './use-creation-seeds'
import type { CanvasProps } from './canvas-props'
import { createCanvasEdgeAutoScroll, edgeAutoScrollDelta, EDGE_SCROLL_DRAG_KINDS, panCameraByDelta } from './canvas-edge-autoscroll'
import { removePrototypeCanvasAction } from './prototype'
import { canEditCanvasWidthStroke, remapMovePreviewPatchesForTarget, startCanvasWidthToolDrag } from './width-tool-hit'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { useLazyRef } from './use-lazy-ref'
import { isLiveAnimationActive } from './live-animation-preview'
import { blocksLockedSelectionPointer, isEffectivelyLocked, lockedFlowMove } from './layer-lock'
import { blurStopOffset } from './blur-settings'
import { documentNodeCount as countDocumentNodes } from './document-node-count'
import { SourceMaterialHover } from './SourceMaterialHover'
import { SourceOverviewImage } from './source-overview-image'
import { SourceOpeningSurface, sourcePageClip, type SourceThumbnailCoverage } from './source-opening-preview'
import { acceptedSourceNativeRegions, visibleSourceNativeRegions, type SourceNativeCoverage } from './source-native-coverage'
import { MATERIAL_MARGIN } from './kernel/source-overview-window'
import { currentTileSchedulePolicy, renderExecutionPolicy } from './kernel/client'
import { hoverRefreshDelayMs } from './kernel/power-policy'
import { currentPowerSnapshot } from './kernel/power-source'
import { CpuStage, measureCpuStage } from './cpu-stage-diagnostics'
import { recoverInteractionPreview } from './kernel/interaction-preview-recovery'
import { avoidSelectionSizePillText, selectionSizeLabel, selectionSizePillLayout, pillTextQuery } from './selection-size-label'
import { sketchStackArrowPlan } from './sketch-stack-commands'
import { sameStackDrop, type StackDropIndicator } from './stack-drag-preview'
import { dragFade } from './sketch-fade-geometry'
import { MakeGridCanvasPreview, OffsetPathOriginalPreview, RotateCopiesCanvasPreview, VectorEditBar, VectorPathHover, type VectorHoverProbe } from './VectorEditOverlay'
import { FigmaVectorOperationToolbar } from './FigmaVectorOperationToolbar'
import { commitVectorBranch, isVectorBranchArmed, isVectorEditableNode } from './vector-editing-depth'
import { buildTextPathPolyline, projectPointOntoTextPathPolyline, sampleTextPathAtDistance } from './typography-advanced'
import { useSketchAppearance, authoredPageDocument, paperDocument } from './sketch-appearance'
import { nextUniqueSketchFrameName } from './sketch-container-commands'
import { sketchLayoutShown } from './sketch-canvas-grids'
import { COMPONENT_PURPLE, HOVER_BLUE, HOVER_STROKE_PX, KEYBOARD_CURSOR_SIZE_PX, KEYBOARD_CURSOR_STROKE_PX, KEYBOARD_MARQUEE_DASH_PX, KEYBOARD_MARQUEE_FILL, KEYBOARD_SELECTION_PINK, SELECTION_BLUE, selectionStroke, SELECTION_MEMBER_STROKE_PX, SELECTION_UNION_STROKE_PX, SIZE_PILL_TEXT } from './selection-blue'
import { COMPONENT_SET_PURPLE, MASK_OUTLINE_GREEN } from './page-frame-chrome'
import { componentChromeSelection } from './component-chrome'
import { componentDragSnapshot, endComponentDrag, moveComponentDrag, subscribeComponentDrag } from './component-drag'
import { SpatialCanvasControls, spatialPoseAfterDrag, beginSpatialZRotation, type SpatialHandle } from './spatial-canvas-controls'
import { perspectiveDragSpatial, perspectiveGestureState, spatialSelectionState } from './spatial-canvas-interaction'
import { publishLiveGeometry as publishGeometry, publishLiveRotation } from './canvas-transform-gestures'
import { kernelSpatialDocument } from './kernel/picking'
import { rotationChromeHeldToTexture, rotationDocumentChromeSuppressed, rotationPresentationMatchesSource, rotationStartMemberCorners, rotationStartOutline } from './selection-chrome-pose'
import { cpuGestureChromeHoldsLiveDocument, type CpuGestureChromeHold } from './cpu-gesture-chrome'
import { selectionMemberCorners, selectionOutlineMembers, sharedRotationFrame, sketchSelectionParentOutlineVisible } from './selection-outline'
import { normalizedPivotPoint, selectionPivotWorld, selectionRotationCenterWorld, selectionRotationFrame } from './selection-pivot'
import { referenceOverlayCamera } from './kernel/reference-zoom-frame'
import { canvasOverlayCommands, canvasGpuOverlayOwnsUi } from './canvas-overlay-commands'
import { devUnitPreference, useDevUnit } from './ruler-units'
import { anchorPlacementBox, diagramFromLines, findCommonMeasurementFrame, guidePositionReadout, guideSpacingAvailable, measureAnchors, measureGuideSpacing, measurementHoverTarget, readoutAtPoint, spacingInteraction, SPACING_RED, textMeasurementBounds, type Measurement, type SpacingPill } from './canvas-measurements'
import { clippedEntryBounds, localMeasurementSpace } from './canvas-measurement-space'
import { canvasText } from './canvas-interface-messages'
import { sketchSectionCoversViewport } from './sketch-sections'
import { SKETCH_RULER_SIZE, sketchRevealTopMargin, sketchStatusOffset, sketchToolbarBottom } from './sketch-layout-metrics'
import { largeCameraRebase, rebaseMatrix, rebasePoint } from './canvas-rebase'
import { sketchComponentAction } from './sketch-variants'
import { frameTitleRenameLabel, frameTitleShown, visibleTitleEntries } from './page-frame-chrome'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { editableInstancePath } from './sketch-instance-path'
import { figmaDevMode, useFigmaDevMode } from './figma-dev-mode'
import { figmaDrawMode } from './figma-toolbelt'
import { recordCanvasGrid } from './kernel/grid-measurements'
import { canvasActions, CanvasAction, ActionSource, ActionOutcome, ActionReason, modifierBits, type ActionReasonCode, type ActionOutcomeCode } from './canvas-action-diagnostics'
import { actionGeometry, compareActionGeometry } from './canvas-action-geometry'
import { recordNavigationInput } from './kernel/navigation-input'
import { desktopPet } from './desktop-pet'
import { nudgePreference } from './nudge-preference'
import { createKeyboardNudgeGesture, keyboardNudgeActive } from './keyboard-nudge-gesture'
import { deleteSketchInteriorAnchor, sketchDeletionLeavesNoEdge } from './sketch-path-commands'
import { canResizeKeepingContents, isDimensionNudgeCommand, nudgeSelectionDimensions, rotateSelectionShortcutEvent, rulersToggleEvent } from './canvas-workflow-shortcuts'
import { canvasMarqueeSelection, marqueeReleasePlan, marqueeUsesMatchingSelection, sketchMarqueeClick } from './canvas-selection-workflows'
import { deepSelectChord, doubleClickFollowUp, enterKeyEditsOutline, enterKeyEditsText } from './figma-basic-ops'
import { selectionHasMatchingLayers, shiftMatchingClickTarget } from './selection-queries'
import { CanvasSceneSnapshots, sourceScene } from './canvas-scene-snapshots'
import { subscribeMemoryReclaim } from './kernel/memory-reclaim-bus'
import { StartupPreview } from './StartupPreview'
import type { StartupPreview as StartupPixels, PreviewPixels } from './startup-preview'
import { reportEditingHistoryWarmFailure, reportStartupPreviewSaveError } from './local-diagnostics'
import { CanvasEditPreview, type RetainedMoveControl } from './CanvasEditPreview'
import { CanvasOverview } from './CanvasOverview'
import { CanvasScrollbars } from './CanvasScrollbars'
import { supportsEditPreview } from './edit-preview'
import { editableFrameCrop, frameCropPatches, resizeGestureAxes } from './selection-properties'
import { sketchFrameAdjustsContent, sketchFrameContentPatches } from './sketch-frame-resize'
import { fillFlowAxis } from './layout-sizing'
import { selectionGesturePatches } from './selection-transform'
import { cancelToolActivation } from './tool-activation'
import { selectionHandles, selectionRotateHandleAtPoint, selectionRotation, smallSelectionInterior } from './selection-handles'
import { sketchStrokeBodyMove } from './canvas-selection-boundary'
import { LINE_ENDPOINT_CURSOR, lineEndpointDragPatch, lineEndpointHit, lineEndpointVertices } from './line-endpoint-handles'
import { figmaRotationDegrees, formatFigmaAngle, panelRotationAfterDrag, panelRotationDragSample } from './rotation-field'
import { scaleSubtreePatches, selectionScaleFrame } from './selection-scale'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { CanvasSmartSelection } from './CanvasSmartSelection'
import { pixelGridPathData } from './pixel-grid'
import { CanvasGuides, type GuideMeasureState } from './CanvasGuides'
import { cancelComponentPlacement, takeComponentPlacement } from './component-placement'
import { isSpecification } from './specifications'
import { createSmartGuidesIndex, placedSmartGuides, type SmartGuideSegment, type SmartSnapResult, type SnapDistanceLine } from './canvas-smart-guides'
import { useCanvasColorPicker } from './canvas-color-picker'
import { cancelPatternSourcePick, completePatternSourcePick, patternSourcePickSession } from './pattern-source-picker'
import { captureContentPlane, previewContentCanvas } from './kernel/content-plane'
import { useUtilityTools, translateVertices, type BoardPlacement } from './utility-tools'
import { SelectionCommandError } from './commands/selection-command'
import { selectionErrorNotice } from './selection-error-messages'
import { boardTextEntryTarget, nextStickyNoteObjects, stickyNoteRootForText } from './board-tools'
import { CommentDraftComposer, CommentThreadPopover } from './ReviewsPanel'
import { formatShortcutCombo, shortcutLabels, shortcutPlatform } from './shortcut-profiles'
import { getShortcutProfile, isShortcutProfileExplicit, useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import { shortcutReferenceChord } from './shortcut-reference-chord'
import { closeShortcutReference, recordShortcutUse, shortcutReferenceOpen } from './shortcut-reference-session'
import { isSketchBooleanCommand } from './sketch-boolean-commands'
import { requestCommandSearch } from './command-search-session'
import { closeLayerFind, layerFindSnapshot, requestLayerFind } from './layer-find-session'
import { dispatchEditorShortcut, dispatchOwnedKeyboardDeselect, resolveEditorShortcut, shortcutTargetOwnsKeyboard, nativeFormControlOwnsKeyboard, observeFocusModality } from './editor-shortcuts'
import { createPortal, flushSync } from 'react-dom'
import { scheduleCanvasView } from './canvas-view-schedule'
import { gridOverlayCells, gridOverlayPlan } from './grid-overlay'
import { canvasDropFrame, insideParentFrame, moveStructureChanged } from './canvas-drop'; import { autoLayoutDropPreview } from './auto-layout-drop'
import { cancelCanvasCameraAnimation, clearSketchRoundedRectangleMode, clearSketchTriangleMode, dispatchEditorCommand, fitEditorCamera, isSketchRoundedRectangleMode, isSketchTriangleMode } from './editor-commands'
import { opensDirectLayerPicker } from './layer-lock'
import { commitPendingEdits, pendingOperationEpoch, registerPendingEdit, pendingEditsChanged } from './pending-edits'
import { MemoizedViewControls } from './ViewControls'
import { CanvasTextEditor } from './TextEditor'
import { clearLiveTextGeometry, setLiveTextGeometry } from './live-text-geometry'
import { createBox, localClockwiseAfter, resizeAnchorPoint, resizeBasisIsAxisAligned, resizeInBasis, resizeSnapEnd, SKETCH_POINT_SNAP_STEPS, snapLocalClockwise, snapMove, selectionLocalBounds, selectionParentBounds, selectionChromeLocalBounds, vectorPointSnaps, type LiveGeometryPatch, type ResizeDimensionMatch } from './canvas-view'
import { figmaConstraintGuideSegments } from './figma-constraint-guides'
import { fitBounds, fitSelectedBounds, isNativePinch, revealInView, screenToWorld, worldToScreen, zoomAt, zoomStep, type CanvasCamera } from './canvas-camera'
import { WheelCameraGesture, WheelModifierHistory } from './wheel-camera-gesture'
import { PenPriority, TouchContacts, capturePointerIds, decidePointerDown, pairCentroid, pinchCamera, pointerKind } from './pointer-gestures'
import { desktopBridge } from './desktop'
import { stretchPreparationInput, kernelLayout, kernelStrokeHandles, initializePicking, kernelBounds, kernelSnapPoint, kernelFillWorld, kernelHitWorld, kernelTextLayout, kernelTextVerticalMeasurement, pickingGeometryEpoch, type StrokeHandle } from './kernel/picking'
import { profileTopology, syncProfileSeamAt } from './stroke-profile'
import React, { lazy, memo, Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor, EditorState, Tool, View } from './engine'
import { offerLocalPngDrop } from './plugins/local-png-drop'
import { KernelSurface, type PresentedFrame } from './kernel/Surface'
import { PAN_RERENDER_MARGIN_PX, PanStableFrames, pannedGroupTransform, panSample } from './canvas-camera-free'
import { isOptInFlagEnabled } from './kernel/render-flag-policy'
import { NativeSourceSurface } from './kernel/NativeSourceSurface'
import type { GpuMoveControl, InteractionProps } from './kernel/interaction-layers'
import { needsDocumentRotation } from './kernel/interaction-limit'
import { type Point, type Bounds, type Matrix, type DesignDocument, type DesignNode, type Network, type CurveMode, uid, node, identity, defaultSizing, defaultTextStyle, defaultNodeName, isDefaultNodeName } from './model'
import { apply, inverse, translate, multiply, around, rotate, worldMatrix, scene, SpatialIndex, unionBounds, boxPoints, contains, bounds, matrixString, vertexIndex, distance, pointInContours, segmentDistance, regularShapeCornerRadiusLimit } from './geometry'
import { importDroppedImages } from './canvas-drop-images'
import { trySwitchTextEdit } from './canvas-text-click'
import { currentPreparedDocumentJson } from './prepared-document'
import { cropImageNode, flipImageTransform, imageFrameSize, imageNaturalSize, materializedImageTransform, rotateImageTransform } from './image-crop'
import { cancelImageCropEdit, cancelImageCropSession, clearPlaceImageQueue, commitImageCropEdit, finishImageCropEdit, imageCropEditOwned, imageCropSnapshot, isPlaceQueueCurrent, placeImageSnapshot, previewImageCrop, requestImageCrop, subscribeImageCrop, subscribePlaceImage } from './image-editing'
import { BitmapEditOverlay } from './BitmapEditOverlay'
import { embeddedRasterUri } from './raster-assets'
import { bitmapEditSnapshot, closeBitmapEdit, isBitmapLayer, primaryImageFill, requestBitmapEdit, subscribeBitmapEdit } from './bitmap-pixel-edit'
import { PencilInput, freehandNode, freehandToolActionLabel, isFreehandColor, type PencilSettings, type FreehandTool } from './freehand'
import { FreehandPreview, type FreehandPreviewHandle } from './FreehandPreview'
import { brushPreviewSettings } from './draw-brush-style'
import { figmaDrawDocksFreehandOptions } from './app-tool-catalog'
import { createShapeSeed, resolveShapeCreation, creationPointCount, creationToolStaysArmed, creationGhostNode, creationGhostWorldTransform, creationPreviewPoints, creationVisiblePaint, retainHeldCreation, translateCreationAnchor, breakOpenPageMaskChain, applyNewPenStyle, type ShapeCreationKind } from './shape-creation'
import { lastFigmaFrameSize, rememberFigmaFrameSize } from './figma-frame-size'
import { hoveredAdjacentFrame } from './figma-adjacent-frame'
import { insertKeyboardPlacedNode, keyboardPlacementPoint, keyboardPlacedNode, keyboardPlacesTool } from './keyboard-placement'
import { sketchRadiiAfterDrag, cornerRadiiAfterDrag, glassLightAngle, gradientAngleFromLocal, gradientCenterPoint, gradientCrossRadiusFromLocal, gradientEllipseTransform, gradientEndpoints, gradientHandleTransform, gradientOffsetAtLocal, gradientSupportsCrossAxis, lockVectorAngle, dragBlurEffectParameter, maxCornerRadius as maxRectCornerRadius, rectangleCornerTarget, setGradientAngle, sketchGradientStopOffset, type CornerIndex } from './canvas-material-handles'
import { endGradientCanvasEdit, gradientCanvasEdit, handleGradientCanvasKey, selectGradientCanvasStop, subscribeGradientCanvasEdit, tryDeleteActiveGradientStop } from './gradient-canvas-edit'
import { applyRememberedColorVariableToNewText } from './last-color-variable'
import { tryDeleteActiveMaterialStop } from './canvas-material-stop-delete'
import { reconcilePaintRowBindings, reconcileStopPreviewPatch } from './paint-row-clipboard'
import { clampMeshCoordinate, localToMeshPoint } from './mesh-gradient'
import { beginArcDrag, cornerRadiusAfterDrag, dragEllipseArc, ellipseArcClosed, ellipseArcInnerRadius, ellipseHandleHit, shapeParameterCaption, starInnerRadiusAfterDrag } from './shape-control-handles'
import { CanvasCreationGhostSvg } from './CanvasCreationGhostSvg'
import { applySketchNestedFrameFill, applySketchPreviewFrameTint } from './sketch-frame-defaults'
import { ConstraintGuidesOverlay } from './constraint-guides-overlay'
import { SketchCreationAssist, isSketchCreationHoverTool } from './sketch-creation-assist'
import { beginVectorEdgeInsert, createDragSlot, previewVectorVertexDrag, vectorEdgeBendParameter, vectorEdgeBendPatch } from './vector-edit-gestures'
import { applySketchAnchorMode, applyVectorMarqueeRelease, enterVectorEditForSelection, finishVectorInsertDrag, openPathMarqueeKey, previewVectorInsertStart, retractSelectedVectorHandle, selectAllVectorAnchorIds, setVectorStartSelection } from './vector-multi-edit'
import { useVectorEditState } from './vector-edit-state'
import { CanvasContextMenu, type CanvasContextMenuProps } from './CanvasContextMenu'
import { ArrangementPreview } from './ArrangementPreview'
import { enclosedSketchFrameLayers } from './sketch-frame-creation'
import { isAlignmentCommand } from './alignment-availability'
import { editablePointNetwork } from './editable-network'
import { selectAllVectorAnchors, vectorEditChrome } from './figma-vector-edit'
import { pointNetworkPatch } from './vector-point-corners'
import { useSketchPenResume, resumePenAtBlank, prepareCommittedPenNetwork, penPresentation } from './canvas-sketch-pen-resume'
import { PEN_HIT_PX, constrainToAngles, penHandleMove, penHitsNetwork, penPointerDown, recordPenStep, redoPenDraft, translatePenAnchor, undoPenDraft, pruneCurveModes, SKETCH_CURVE_MODES } from './pen-geometry'
import { dragThresholdPassed, multiSelectionContains, selectedGroupDragIntent, selectedGroupHoverHit, selectedChildDragIntent, selectedOwnedDragIntent, selectedHitBehind, selectionPointerDown, frameTitleHit, frameTitleTargetId } from './canvas-pointer-intent'
import { isInnerShadowFill } from './kernel/interaction-patch-transforms'
import { moveCanvasFeedback } from './canvas-move-feedback'
import { clampRotationHintPosition, formatRotationHint, gestureFollowCoversIds, mountGestureFollow, gestureHoldSuperseded, isolatedGestureCrop, cpuLeafTranslationPlan, visibleFollowBox, screenWarp, type GestureFollowLayer } from './gesture-follow'
import { groupDragDeviceOffset, groupDragFits, groupDragPreviewPlan, isGroupDragLayer, mountGroupDragPreview } from './group-drag-preview'
import { collectRotationGestureObstacles, isRotationCompositeLayer, mountRotationComposite, mountRotationSource, prepareRotationGesturePlan, rotationCompositePlan, rotationSourceCandidateBox } from './rotation-source-preview'
import { retainedBoardPlan } from './retained-board-preview'
import { interactivePath, navigateSelection, selectionFamilyIds, sketchCanvasEscapeClearsSelection } from './selection-hierarchy'
import { canvasLayerCandidates } from './canvas-layer-candidates'
import { presentedPenVertex, remapPointerAnchor } from './canvas-published-input'
import { hitPrototypeHead, hitPrototypeLink, jumpToNode, parsePrototypeLinkId, prototypeLinks, resolveSelectedPrototypeInteraction } from './canvas-navigation'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { PrototypeFlowBadges } from './PrototypeWire'
import { CanvasAdjacentFrameButtons, CanvasMaterialAndShapeHandlesSvgLive, CanvasSceneAnnotationsSvgLive, LayerFindHighlightOverlay, PrototypeWireLive } from './CanvasHoverLeaves'
import { usePrototypeTab } from './prototype-chrome'
import { authorSketchHotspot, isSketchHotspot } from './sketch-hotspot'
import { createSliceFromLayer } from './slice-from-layer'
import { sketchNavigationIndex, sketchPrimaryInteraction } from './sketch-prototype-actions'
import { canvasLayerFeedback } from './canvas-layer-feedback'
import { applyWholeTextStyle } from './text'
import { createTextPresentationDocument } from './canvas-text-presentation'
import { withPreviewNode } from './canvas-preview-document'
import { presentChrome } from './english-chrome'
import { CanvasOutlines, createOutlineScene, outlineHits } from './CanvasOutlines'
import { hitOutlineTarget } from './canvas-outline-hits'
import { createCanvasGuideIndex, canvasLayoutGuidesVisible } from './canvas-guide-index'
import { resizeGestureArgs, resizeTransformCursor, scaleGestureFactor } from './canvas-gesture-resize'
import { ShapeBuilderCanvasOverlay } from './ShapeBuilderCanvasOverlay'

const InteractiveCropBar = lazy(() => import('./ImageCropAndPlaceOverlay').then(({ InteractiveCropBar }) => ({ default: InteractiveCropBar })))
const PlaceImageStage = lazy(() => import('./ImageCropAndPlaceOverlay').then(({ PlaceImageStage }) => ({ default: PlaceImageStage })))

import { CAMERA_FREE_TOOLS, createShellSnapshotStore, DEFAULT_SELECTION_PIVOT, dragButtonOwner, dragOwnerButtonReleased, dragPointerButtonMask, emptyBox, noteDragPointerButtons, pointerButtonFromEvent, PresentedSignal, type CanvasHandleTap, type CanvasPointerInput, type CanvasTitleTap, type Drag, type FrameTitleEditState, type GradientStopKeyboardTarget, type Pen, type TextEditEntry } from './canvas-types'
import { CanvasCameraLeaf, LockedSelectionChrome, MeasurementGuides, SelectionChromeChip, SelectionScaleHandles, SKETCH_MEASURE_RED } from './CanvasChromePrimitives'

import { CanvasFreehandToolbar } from './CanvasFreehandToolbar'
import { CanvasHighZoomSelectionChrome } from './CanvasHighZoomSelectionChrome'
import { CanvasVectorAndPenSvg } from './CanvasVectorAndPenSvg'
import { CanvasQuadTransform } from './CanvasQuadTransform'
import { quadTransformSnapshot, subscribeQuadTransform } from './quad-transform-session'
import {
  LATEST_ONLY_DRAGS, TRANSFORM_DRAGS, CAPTURED_TRANSFORMS, NON_POSE_DRAGS, ROTATE_RESIZE_SCALE,
  SELECTION_TOOLS, HOVER_TOOLS, SMART_HANDLE_KINDS, SELECTION_CHROME_EXCLUDED, CANVAS_POINTER_EXCLUDED,
} from './canvas-interaction-kinds'
export function Canvas({ editor, checkVisual, vectorToolbarDocked = false, zoomControlsTarget, compactChrome = false, startupPreview, loading = false, suppressLoadingPlaceholder = false, fitInitialSession, onOpeningStatus, onCapturePreview, prepareSourceDisplay, nativeSource, openingSource, openingPage, focusedMaterial, onSourceDetail, onSourceViewport, hideNative, parkNative, sourcePageBoxes, onSourcePresented, onNativeSourceStatus, onOpenSourcePoint, pickSourceMaterial, onSelectSourcePoint, onInteractSourcePoint, selectedMaterialBox, blurEffectIndex, blurStopIndex, onSelectBlurStop, onExitBlurEdit, editTextRef, onEditSpecification, onToggleUi, interfaceVisible, inspectorVisible = true, onPreviewFlow, sketchPrototype = false, renderPaused = false, releaseRetainedSource = false, animation }: CanvasProps) {
  const canvasChromeSelector = 'button,input,select,textarea,[contenteditable="true"],.canvas-controls,.canvas-scrollbars,.canvas-overview,.pencil-controls,.rich-text-editor'
  // Opt-in pans move the stage imperatively. Zoom still publishes through the committed camera.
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
  const { locale, uiMode, interfaceScale, sketchOutlines, sketchHighlights, sketchGuides, sketchFrameOrder, sketchMeasureColor, figmaMaskOutlines } = useInterfacePreferences()
  const shortcutProfile = useShortcutProfile(), shortcutProfileMode = useShortcutProfileMode()
  const outlineExitKey = shortcutLabels('toggle-outlines', { profile: shortcutProfile, platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode, profileExplicit: shortcutProfileMode !== 'follow-layout' })
  const { paper } = useSketchAppearance()
  const hideSelection = uiMode === 'sketch' && !sketchOutlines, sketchSquareGrid = uiMode === 'sketch' && state.grid
  const componentDrag = useSyncExternalStore(subscribeComponentDrag, componentDragSnapshot, componentDragSnapshot)
  const componentSelection = componentChromeSelection(uiMode, state.selection.map(id => state.doc.nodes[id]))
  const selectionColor = componentSelection ? COMPONENT_PURPLE : selectionStroke(uiMode)
  const devMode = useFigmaDevMode(), devUnit = useDevUnit()
  const devInspect = devMode && uiMode === 'figma'
  const devInspectHover = useSyncExternalStore(editor.subscribe, () =>
    devInspect && editor.state.hoverSource === 'canvas' ? editor.state.hover : null)
  useEffect(() => {
    if (editor.state.alignmentReference && editor.state.selection.length < 2)
      editor.set({ alignmentReference: undefined })
  }, [editor, editor.state.selection.length])
  const outlineAvailable = !nativeSource && !openingSource
  const outlines = outlineAvailable && !!state.outlines
  const documentNodeCount = useMemo(() => countDocumentNodes(state.doc.nodes), [state.doc.nodes])
  const outlineScene = useMemo(() => outlines ? createOutlineScene(state.doc, state.page,
    state.outlineHiddenLayers !== false, !!state.outlineObjectBounds) : null,
  [outlines, state.doc, state.page, state.outlineHiddenLayers, state.outlineObjectBounds])
  const cropFrame = uiMode === 'sketch' ? state.frameCrop : null
  useEffect(() => {
    if (state.frameCrop && uiMode !== 'sketch') editor.set({ frameCrop: null })
  }, [editor, state.frameCrop, uiMode])
  useEffect(() => { editor.applyPencilLayout(uiMode) }, [editor, uiMode])
  useEffect(() => {
    if (state.tool !== 'rectangle') clearSketchRoundedRectangleMode(editor)
    if (state.tool !== 'polygon') clearSketchTriangleMode(editor)
  }, [editor, state.tool])
  const chromeCopy = canvasText[locale]
  const [textEntry, setTextEntry] = useState<TextEditEntry | null>(null)
  const textEntryOwner = useRef<TextEditEntry | null>(null), textEntrySequence = useRef(0)
  const textCreatedFor = useRef<string | null>(null)
  // A placed whiteboard object (Figma sticky) edits its text child in place.
  // The child already has authored placeholder content, so it must not share
  // the text tool's "remove an empty new layer" contract.
  const boardTextCreatedFor = useRef<string | null>(null)
  const editSpecification = useRef(onEditSpecification)
  editSpecification.current = onEditSpecification
  const ownsTextEntry = useCallback((entry: TextEditEntry | null) =>
    ownsCanvasTextEntry(editor, entry, textEntryOwner.current), [editor])
  const setTextEdit = useCallback((id: string | null, caret?: number) => {
    if (id && isSpecification(editor.state.doc.nodes[id])) {
      editSpecification.current?.(id)
      return
    }
    // A bubbled double-click on the active rich-text surface re-enters the same
    // node. Keep its draft/DOM; a closed or different entry still gets a token.
    if (id && textEntryOwner.current?.id === id && ownsTextEntry(textEntryOwner.current)) return
    const entry = id ? { id, session: editor.sessionGeneration, page: editor.state.page, token: ++textEntrySequence.current, ...(caret !== undefined ? { caret } : {}) } : null
    textEntryOwner.current = entry
    setTextEntry(entry)
  }, [editor, ownsTextEntry])
  const editSelectedText = useCallback((id: string) => {
    if (!commitPendingEdits(editor) || editor.interactionActive || editor.state.busy) return
    const { doc, page, selection } = editor.state
    const editableText = doc.nodes[id]?.kind === 'text' || !!doc.nodes[id]?.connector
    if (selection.length !== 1 || selection[0] !== id || !editableText ||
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
    if (entry && !ownsTextEntry(entry)) {
      textCreatedFor.current = null; boardTextCreatedFor.current = null; setTextEdit(null)
    }
  }, [editor.sessionGeneration, state.page, state.doc, ownsTextEntry, setTextEdit])
  // Any path that drops the active editor (page switch, session replacement,
  // undo removing the node) must also drop the "newly placed note" history
  // amendment, or a later edit of the same note could amend an unrelated undo.
  useEffect(() => {
    if (!textEdit) boardTextCreatedFor.current = null
  }, [textEdit])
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
  const [drag] = useState(createDragSlot)
  useEffect(() => () => { drag.current = null }, [drag])
  const suppressContextMenuUntil = useRef(0)
  const allowRightClickMenu = useRef(false)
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
  const cpuGestureChrome = useRef<CpuGestureChromeHold | null>(null)
  const rotationHintRef = useRef<HTMLDivElement | null>(null)
  const updateRotationHint = (screen: Point, degrees: number) => {
    const hint = rotationHintRef.current
    if (!hint) return
    const clamped = clampRotationHintPosition(screen, {
      width: host.current?.clientWidth || size.width,
      height: host.current?.clientHeight || size.height,
    })
    hint.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0)`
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
  const gpuMovedOverlays = useLazyRef(() => new Map<SVGElement, string>())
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
  const presentedRef = useRef<PresentedSignal | null>(null)
  presentedRef.current ??= new PresentedSignal()
  const presentedSignal = presentedRef.current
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
  const rotationDomFallbackActive = drag.current?.kind === 'rotate' && !gestureFollow.current &&
    drag.current.session === editor.sessionGeneration && drag.current.page === state.page
  const residentWebgpuEditSync = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
    renderExecutionPolicy.desktopDisplay && !renderExecutionPolicy.hdrCompositing &&
    presentationScopeMatches && presented.computeBackend === 'webgpu' && !rotationDomFallbackActive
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
  const vectorPreviewSupport = useMemo(() => ({ document: interactionDocument, pageId: state.page,
    supported: !canvasFilterEdit && !residentWebgpuEditSync && !gpuPreviewAvailable && !exactRotation && !(interactionDocument.colorManagement && renderExecutionPolicy.hdrCompositing) && supportsEditPreview(interactionDocument, state.page) }),
    [interactionDocument, state.page, residentWebgpuEditSync, gpuPreviewAvailable, canvasFilterEdit, exactRotation])
  const vectorPreviewSupported = vectorPreviewSupport.supported
  const domEditPreviewSupported = !outlines && !canvasFilterEdit && !residentWebgpuEditSync && !gpuPreviewAvailable &&
    (vectorPreviewSupported || !screenPaper && !exactRotation && !!retainedMove.current?.covers(state.doc, state.selection, view))
  const editPreviewSupported = !canvasFilterEdit && (gpuPreviewAvailable || domEditPreviewSupported)
  const textPresentationDocument = useMemo(() => createTextPresentationDocument(state.doc, textEdit, textPreview), [state.doc, textEdit, textPreview])
  const editPreviewVisible = presentationScopeMatches &&
    (gpuPreviewAvailable && !!gpuMove.current?.isActive() || domEditPreviewSupported && presented.document !== (textPresentationDocument ?? state.doc))
  const editInputAt = useRef(0)
  const [size, setSize] = useState({ width: 1000, height: 800 })
  const sizeRef = useRef(size)
  sizeRef.current = size
  useEffect(() => { editor.setViewportSize(size.width, size.height) }, [editor, size.width, size.height])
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
    for (const group of stage.current?.querySelectorAll<SVGGElement>('[data-canvas-camera-pan]') ?? []) {
      const ox = Number(group.dataset.canvasPanOx || 0)
      const oy = Number(group.dataset.canvasPanOy || 0)
      const camera = ox || oy
        ? {
            x: renderedDisplay.current.x + ox * renderedDisplay.current.zoom,
            y: renderedDisplay.current.y + oy * renderedDisplay.current.zoom,
            zoom: renderedDisplay.current.zoom,
          }
        : renderedDisplay.current
      group.setAttribute('transform', pannedGroupTransform(group.dataset.canvasCameraPan === 'screen' ? 'screen' : 'world', camera, dx, dy))
    }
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
  const focusCanvasHost = useCallback(() => host.current?.focus({ preventScroll: true }), [])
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
    if (event.session !== editor.sessionGeneration) return
    if (event.kind === 'edit') { if (gestureHoldSuperseded(gestureFollow.current, event, editor.state)) dropGestureFollow(); return }
    restoreGpuOverlays(); editor.hoverLayer(null, 'canvas')
    if (gestureFollow.current) dropGestureFollow()
    gpuMove.current?.applyHistoryDocument?.(paperDocument(editor.state.doc, editor.state.page, paper))
    setRefineDocument(editor.state.doc)
  }), [editor, paper])
  const subscribeHistoryChanges = useCallback((listener: (document?: DesignDocument) => void) => editor.subscribeEdits(event => {
    if (event.session === editor.sessionGeneration && (event.kind === 'undo' || event.kind === 'redo')) listener(editor.state.doc)
  }), [editor])
  const prepareStroke = useRef<((geometry: string) => void) | null>(null)
  const documentCommitListeners = useLazyRef(() => new Set<(event: { kind: 'edit' | 'undo' | 'redo'; document: DesignDocument; pageId: string; session: number }) => void>())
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
  const currentPresentation = presentationScopeMatches && presented.document === state.doc && !editPreviewVisible, exactCurrent = currentPresentation && !presented.preview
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
      catch (error) { reportEditingHistoryWarmFailure(error) }
    }
    timer = setTimeout(warm, 200)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [exactCurrent, loading, !!nativeSource, !!openingSource, state.doc, editor, editor.sessionGeneration])
  useEffect(() => { if (sameStartup && currentPresentation) setStartupConsumed(startupPreview) }, [sameStartup, currentPresentation, startupPreview])
  const untouchedStartup = state.doc === startupOwner.current.document && state.page === startupOwner.current.pageId &&
    editor.sessionGeneration === startupOwner.current.session
  const showStartup = !screenPaper && !!startupPreview && startupConsumed !== startupPreview &&
    (loading && untouchedStartup || sameStartup && startupDocument.current?.document === state.doc &&
      startupDocument.current.session === editor.sessionGeneration && startupDocument.current.preview === startupPreview)
  const lastCapturedPreviewRef = useRef<{ docId: string; version: number; pageId: string } | null>(null)
  useEffect(() => {
    if (screenPaper || loading || !onCapturePreview || !exactCurrent || sketchSquareGrid || state.checkerboard || state.pixelPreview || editor.interactionActive) return
    if (lastCapturedPreviewRef.current &&
        lastCapturedPreviewRef.current.docId === state.doc.id &&
        lastCapturedPreviewRef.current.version === state.version &&
        lastCapturedPreviewRef.current.pageId === state.page) return
    let cancelled = false
    const snapshot = state.doc, version = state.version, pageId = state.page
    const timer = setTimeout(async () => {
      const canvas = previewContentCanvas(host.current)
      if (!canvas || !canvas.width || !canvas.height || editor.state.doc !== snapshot || editor.interactionActive) return
      let captured:Awaited<ReturnType<typeof captureContentPlane>>
      try{captured=await captureContentPlane(canvas)}catch(error){if(import.meta.env.DEV)console.debug('[startup-preview] content capture unavailable',error);return}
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
          width: size.width, height: size.height, background }).catch(error => reportStartupPreviewSaveError(error))
      }, 'image/webp', .85)
    }, 600)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [screenPaper, loading, onCapturePreview, exactCurrent, state.doc, state.version, state.page, view, sketchSquareGrid, state.checkerboard, state.pixelPreview, size.width, size.height, editor])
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
  const guideIndex = useRef<{ drag: Drag; rulers: boolean | undefined; ids: readonly string[]; spacing: boolean; peerOnly: boolean; layoutGuides: boolean;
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
    d.actionToken = actionTrace.begin(d.kind === 'insert' ? CanvasAction.create : CanvasAction[d.kind], ActionSource.pointer, {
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
  const canvasUiMode = useRef(uiMode)
  useLayoutEffect(() => {
    const previous = drag.current
    const layoutChanged = canvasUiMode.current !== uiMode
    canvasUiMode.current = uiMode
    if (previous && (previous.session !== editor.sessionGeneration || previous.page !== state.page || layoutChanged)) {
      // The replacement document/layout owns its own transaction. Retire only
      // the obsolete pointer/preview owner, never cancel a newer editor state.
      // Cancel the old gesture only if the document session still owns it.
      if (previous.session === editor.sessionGeneration) editor.cancel()
      cancelQueuedMove(); if (previous.gestureCursor && host.current?.style) host.current.style.cursor = ''
      finishDragTrace(previous, ActionOutcome.cancelled, layoutChanged ? ActionReason.none : ActionReason.staleSession)
      drag.current = null; pendingBoardMove.current = null; pendingSourceDrag.current = null
      setActiveTransformKind(null); setShapePreview(null); setHeldCreation(null)
      dropGestureFollow(); restoreGpuOverlays(); retainedMove.current?.restore(); setPanning(false); setRubber(null); clearMoveGuides(); setStackDrop(null)
      if (host.current?.hasPointerCapture(previous.pointerId)) host.current.releasePointerCapture(previous.pointerId)
    }
    return () => { cancelQueuedMove(); clearMouseCaptureRecovery() }
  }, [editor, editor.sessionGeneration, state.page, uiMode])
  const queuePointerMove = (event: React.PointerEvent) => actionTrace.cpu.run(CpuStage.pointerQueue, () => queuePointerMoveImpl(event), drag.current?.actionToken)
  const queuePointerMoveImpl = (event: React.PointerEvent) => {
    // The two finger camera is frame-exact: it must not be deferred behind
    // gesture frame batching.
    if (event.pointerType === 'touch' && gesturePointerMove(event)) return
    const active = drag.current
    if (active?.pointerId === event.pointerId) { if (active.ownerButtonReleased) return; if (((event.buttons ?? 0) & 2) !== 0 && dragButtonOwner(active) !== 2) active.secondaryRight = true; if (dragOwnerButtonReleased(active, event.buttons ?? 0)) { cancelQueuedMove(); moveCallback.current(event); return } }
    const hover = !active && !pencil.current && !utility.active()
    // These previews are functions of the captured gesture baseline and latest
    // pointer. Pen construction (vertex without a node), freehand and utility
    // tools accumulate samples and must continue receiving every input event.
    // Rotate is applied in this event. A frame queue left the right-hand angle
    // on an older sample, then pointer-up snapped it to the pointer.
    const latestOnly = active && (LATEST_ONLY_DRAGS.has(active.kind) ||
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
      TRANSFORM_DRAGS.has(active.kind)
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
    localPreview: boolean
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
  const hasLiveStroke = useCallback(() => pencil.current?.localPreview === true, [])
  const penContact = useRef<number | null>(null)
  const touchContacts = useRef<TouchContacts | null>(null)
  const pinch = useRef<{
    ids: readonly [number, number]
    from: readonly [Point, Point]
    base: CanvasCamera
  } | null>(null)
  const pencilFrame = useRef<number | null>(null)
  const pencilFitTick = useRef(0)
  const freehandPreview = useRef<FreehandPreviewHandle>(null)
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
  const { lastPrimitive, rememberCreatedPrimitive, seedForTool } = useCreationSeeds(editor, uiMode, locale)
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
    freehandPreview.current?.draw(null)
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
      const preview = freehandNode(draft.id, samples, previewSettings, draft.zoom, draft.tool, draft.uiMode, locale)
      if (draft.localPreview) freehandPreview.current?.draw(preview)
      else setPencilPreview(preview)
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
  }, [state.page, state.doc.id, state.tool, editor.sessionGeneration])
  useEffect(
    () => () => {
      if (pencilFrame.current !== null) cancelAnimationFrame(pencilFrame.current)
    },
    [],
  )
  const [cropRect, setCropRect] = useState<typeof emptyBox | null>(null)
  useEffect(() => setCropRect(null), [state.page, state.doc.id, state.tool])
  const cropTarget = useSyncExternalStore(subscribeImageCrop, imageCropSnapshot)
  const bitmapEditTarget = useSyncExternalStore(subscribeBitmapEdit, bitmapEditSnapshot)
  const activeBitmapEditNode = bitmapEditTarget &&
    bitmapEditTarget.session === editor.sessionGeneration &&
    bitmapEditTarget.docId === state.doc.id &&
    bitmapEditTarget.pageId === state.page &&
    state.doc.nodes[bitmapEditTarget.nodeId] &&
    !!primaryImageFill(state.doc.nodes[bitmapEditTarget.nodeId], bitmapEditTarget.paintId)
    ? state.doc.nodes[bitmapEditTarget.nodeId]
    : undefined
  const activeBitmapEditFill = activeBitmapEditNode
    ? primaryImageFill(activeBitmapEditNode, bitmapEditTarget?.paintId)
    : undefined
  useEffect(() => {
    if (bitmapEditTarget && !activeBitmapEditNode) closeBitmapEdit()
  }, [bitmapEditTarget, activeBitmapEditNode])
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
  const prototypeTab = usePrototypeTab()
  const figmaPrototype = uiMode === 'figma' && prototypeTab === 'prototype'
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null)
  const [hoveredLinkId, setHoveredLinkId] = useState<string | null>(null)
  useEffect(() => {
    setSelectedLinkId(null)
    setHoveredLinkId(null)
  }, [editor.sessionGeneration, state.page, state.tool, uiMode, figmaPrototype])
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
    const resolved = embeddedRasterUri(state.doc, cropFill.image)
    setCropNatural(null)
    if (!resolved) {
      editor.notify('缺少文档内嵌图片')
      return () => { cancelled = true }
    }
    imageNaturalSize(resolved).then(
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
  const applyCropPlacement = (next: Matrix | null) => {
    if (!activeCropNode || !cropTarget || !next) return
    if (!previewImageCrop(editor, activeCropNode.id, cropTarget.paintId, next)) return
    // One history entry per rotation/flip while the crop session stays open.
    commitImageCropEdit(editor)
  }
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
  const [stackDrop, setStackDrop] = useState<StackDropIndicator | null>(null)
  type MoveGuides = {
    x?: SmartGuideSegment
    y?: SmartGuideSegment
    surface?: boolean
    gaps?: SmartSnapResult['gaps']
    distances?: readonly SnapDistanceLine[]
    dimensions?: readonly (ResizeDimensionMatch & { box: Bounds })[]
  }
  const [guides, setGuides] = useState<MoveGuides>({})
  const guidePoses = useLazyRef(() => new Map<number, { drag: Drag; document: import('./model').DesignDocument; control:GpuMoveControl; guides: MoveGuides }>())
  const guideDocuments = useLazyRef(() => new WeakMap<import('./model').DesignDocument, { drag: Drag; guides: MoveGuides }>())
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
    if (previous.gestureCursor && host.current?.style) host.current.style.cursor = ''
    drag.current = null
    setActiveTransformKind(null)
    dropGestureFollow()
    if (host.current?.hasPointerCapture(previous.pointerId)) host.current.releasePointerCapture(previous.pointerId)
    edgeAutoScroll.current.stop()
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
  const [contextMenu, setContextMenu] = useState<Pick<CanvasContextMenuProps, 'x' | 'y' | 'worldPoint' | 'origin' | 'candidates' | 'layerPickerOnly' | 'vectorTarget'> | null>(null)
  const [layerMenuPreview, setLayerMenuPreview] = useState<string | null>(null)
  const hoverSuppressed = uiMode === 'sketch' && !sketchHighlights
  const hoverOverride = contextMenu ? layerMenuPreview : state.commentDraft?.nodeId
  const previousCanvasUiMode = useRef(uiMode)
  useLayoutEffect(() => { const changed = previousCanvasUiMode.current !== uiMode; previousCanvasUiMode.current = uiMode; setContextMenu(null); setLayerMenuPreview(null); if (changed && (editor.state.commentDraft || editor.state.commentSelection)) editor.set({ commentDraft: undefined, commentSelection: undefined }) }, [editor, uiMode, state.page, editor.sessionGeneration])
  const [pen, setPen] = useState<Pen | null>(null)
  const resume = useSketchPenResume(editor, state, uiMode)
  const sketchInteraction = uiMode === 'sketch' && (sketchPrototype || state.sketchWire || state.tool === 'hotspot' ||
    state.selection.length === 1 && isSketchHotspot(state.doc, state.doc.nodes[state.selection[0]]))
  const sketchSelected = state.selection.length === 1 ? state.selection[0] : undefined
  const sketchDesignWire = uiMode === 'sketch' && !sketchInteraction && state.tool === 'select' && !!sketchSelected &&
    sketchNavigationIndex(sketchPrimaryInteraction(state.doc.prototype?.interactions[sketchSelected], sketchSelected)) >= 0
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
  const vectorMarqueeHeld = useRef(false)
  const marqueeTapCommand = useRef<'set-tool-marquee' | 'swap-fills-and-strokes' | null>(null)
  const [marqueeKeyHeld, setMarqueeKeyHeld] = useState(false)
  useLayoutEffect(() => {
    marqueeHeld.current = false; vectorMarqueeHeld.current = false; setMarqueeKeyHeld(false)
  }, [editor, editor.sessionGeneration, state.page])
  const [panning, setPanning] = useState(false)
  const [wheelPanning, setWheelPanning] = useState(false)
  const wheelPanTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clearWheelPan = () => {
    if (wheelPanTimer.current !== undefined) {
      clearTimeout(wheelPanTimer.current)
      wheelPanTimer.current = undefined
    }
    setWheelPanning(false)
  }
  useEffect(() => () => { if (wheelPanTimer.current !== undefined) clearTimeout(wheelPanTimer.current) }, [])
  useLayoutEffect(() => { clearWheelPan() }, [editor, editor.sessionGeneration, state.page])
  useEffect(() => { if (panning) desktopPet.navigate(true); return () => { if (panning) desktopPet.releaseNavigation() } }, [panning])
  useEffect(() => () => desktopPet.stopNavigation(), [])
  const sceneSnapshots = useRef<CanvasSceneSnapshots | null>(null)
  sceneSnapshots.current ??= new CanvasSceneSnapshots()
  const snapshots = sceneSnapshots.current
  useEffect(() => subscribeMemoryReclaim(() => { sceneSnapshots.current?.clearInactivePages() }), [])
  snapshots.begin(editor, editor.sessionGeneration, state.page, geometryReady)
  const shownPixelDocument = presentationScopeMatches ? (presented.interactionDocument ?? presented.document) : null
  const currentScene = snapshots.currentScene(state.doc, state.page, shownPixelDocument)
  const entries = currentScene.entries
  const entryById = useMemo(() => new Map(entries.map(entry => [entry.id, entry])), [entries])
  const hotspots = useMemo(() => sketchInteraction
    ? entries.filter(entry => isSketchHotspot(state.doc, state.doc.nodes[entry.id])) : [],
  [sketchInteraction, entries, state.doc])
  const links = useMemo(() => {
    if (!figmaPrototype && !sketchInteraction && !sketchDesignWire) return []
    return prototypeLinks(state.doc, state.page, entries, figmaPrototype)
  }, [figmaPrototype, sketchInteraction, sketchDesignWire, state.doc, state.page, entries, uiMode, sketchFrameOrder])
  const selectedPrototypeInteraction = useMemo(() => (
    selectedLinkId && (figmaPrototype || sketchInteraction)
      ? resolveSelectedPrototypeInteraction(state.doc, entries, links, selectedLinkId, figmaPrototype)
      : null
  ), [selectedLinkId, figmaPrototype, sketchInteraction, state.doc, entries, links])
  useEffect(() => {
    if (selectedLinkId && !selectedPrototypeInteraction) setSelectedLinkId(null)
  }, [selectedLinkId, selectedPrototypeInteraction])
  useEffect(() => {
    if (!selectedLinkId || !selectedPrototypeInteraction || !figmaPrototype) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as Element | null)?.closest?.('input,select,textarea,[contenteditable="true"],[role="combobox"],.app-select-menu')) return
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setSelectedLinkId(null); return }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        const parsed = parsePrototypeLinkId(selectedLinkId)
        if (!parsed) return
        event.preventDefault(); event.stopPropagation()
        editor.change(interfacePreference.getSnapshot().locale === 'en' ? 'Remove prototype link' : '删除原型连线', draft => {
          removePrototypeCanvasAction(draft, parsed.sourceId, parsed.eventIdx, parsed.actionIdx, true)
        })
        setSelectedLinkId(null)
      }
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.('[data-testid="prototype-interaction-popover"], .app-select-menu')) setSelectedLinkId(null)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onPointerDown, true) }
  }, [editor, selectedLinkId, selectedPrototypeInteraction, figmaPrototype])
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
    scene: screenPaper && interactionScene ? sourceScene(interactionScene, authoredPageDocument) : interactionScene }),
    [interactionDocument, state.selection, uiMode, editor.interactionActive, editor.sessionGeneration, interactionReady, interactionScene, drag.current?.kind,gpuReadyRevision, screenPaper, outlines, endGpuMove])
  const openingContentFrames = useMemo(() => openingSource?.items?.map(item => item.placed), [openingSource?.items])
  const sliceEntries = useMemo(() => entries.filter(entry => state.doc.nodes[entry.id].kind === 'slice'),
    [entries, state.doc])
  const componentSetEntries = useMemo(() => uiMode === 'figma'
    ? entries.filter(entry => state.doc.nodes[entry.id]?.componentSet) : [], [uiMode, entries, state.doc])
  const maskEntries = useMemo(() => uiMode === 'figma' && figmaMaskOutlines
    ? entries.filter(entry => state.doc.nodes[entry.id]?.mask) : [], [uiMode, figmaMaskOutlines, entries, state.doc])
  const initialView = editor.state.view
  const isFreshDefaultCamera = initialView.x === 40 && initialView.y === 40 && initialView.zoom === 1
  // Mount the renderer only after an opening fit has measured this canvas.
  // Otherwise both the placeholder 1000×800 camera and the real viewport
  // can enqueue a complete preview before the first native-density pass.
  // This gate is consumed once. A later page or session retains its renderer.
  const [awaitingInitialFit, setAwaitingInitialFit] = useState(() =>
    !openingSource && !nativeSource && !prepareSourceDisplay && isFreshDefaultCamera &&
    editor.preservedViewSession !== editor.sessionGeneration &&
    (editor.initialFitSession === editor.sessionGeneration || fitInitialSession === editor.sessionGeneration))
  const consumedFitSession = useRef(-1)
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
    if (awaitingInitialFit) {
      const width = host.current?.clientWidth, height = host.current?.clientHeight
      if (width && height) setSize(previous => previous.width === width && previous.height === height
        ? previous : { width, height })
      setAwaitingInitialFit(false)
    }
    // The Home session prop can outlive this Canvas while a blank document gets
    // its first root. Consume it once so the first shape never triggers a fit.
    const requested = editor.initialFitSession === session ||
      (fitInitialSession !== undefined && fitInitialSession === session && consumedFitSession.current !== session)
    if (lastOpenedSession.current === session && !requested) return
    if (editor.preservedViewSession === session) {
      editor.initialFitSession = -1
      consumedFitSession.current = session
      lastOpenedSession.current = session
      return
    }
    const currentView = editor.state.view
    if (!(currentView.x === 40 && currentView.y === 40 && currentView.zoom === 1)) {
      editor.initialFitSession = -1
      consumedFitSession.current = session
      lastOpenedSession.current = session
      return
    }
    const roots = entries.filter((entry) => entry.depth === 0)
    if (!roots.length) {
      editor.initialFitSession = -1
      consumedFitSession.current = session
      lastOpenedSession.current = session
      return
    }
    const width = host.current?.clientWidth || size.width
    const height = host.current?.clientHeight || size.height
    if (width <= 0 || height <= 0) return
    editor.initialFitSession = -1
    consumedFitSession.current = session
    lastOpenedSession.current = session
    const box = unionBounds(roots.map((entry) => entry.bounds))
    if (uiMode === 'sketch') {
      const top = sketchRevealTopMargin(interfaceScale, sketchStatusOffset(host.current))
      const fitted = fitSelectedBounds(box, { width, height: Math.max(1, height - top) }, 'sketch')
      editor.set({ view: { ...fitted, y: fitted.y + top } })
    } else {
      editor.set({ view: fitBounds(box, { width, height }, { maxZoom: 1 }) })
    }
  }, [editor, editor.sessionGeneration, entries, size.width, size.height, uiMode, interfaceScale, renderPaused, fitInitialSession, awaitingInitialFit])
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
      48,
      uiMode === 'sketch' ? sketchRevealTopMargin(interfaceScale, sketchStatusOffset(host.current)) : 48,
    )
    if (next) editor.setViewFromCommand(next)
  }, [reveal, editor, entries, state.doc.id, state.page, state.selection, editor.sessionGeneration, size.width, size.height, uiMode, interfaceScale])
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
  // Exact displayed ownership changes as frames arrive. Both layouts defer
  // building the corresponding hit-test scene/index until an interaction needs
  // it, so presenting a Sketch frame does not synchronously index the page.
  const displayedScene = snapshots.displayedScene(displayedSnapshot?.document, displayedSnapshot?.pageId, false)
  const getDisplayedScene = () => displayedScene ?? (displayedSnapshot
    ? snapshots.displayedScene(displayedSnapshot.document, displayedSnapshot.pageId) : null)
  const getDisplayedIndex = () => getDisplayedScene()?.index ?? null
  const hitOutline = (point: Point, deep = false, eligible?: (node: DesignNode) => boolean, includeLocked = false) =>
    hitOutlineTarget(outlineScene, point, displayViewRef.current.zoom, editor.state.selection,
      editor.parentMap(), deep, eligible, includeLocked)
  const displayedHit = (point: Point, deep = false, eligible?: (node:DesignNode)=>boolean, includeLocked = false) => {
    if (outlineScene) return hitOutline(point, deep, eligible, includeLocked) || null
    if (!displayedSnapshot) return null
    const index = getDisplayedIndex()
    return index ? editor.hit(point, deep, index, displayViewRef.current.zoom, displayedSnapshot, eligible, 'paint-order', includeLocked) : null
  }
  // A viewport-filling Sketch section behaves as the page itself. Measure
  // the viewport corners against the presented layer, including nested poses.
  const sectionFillsView = (id: string) => {
    const doc = displayedSnapshot?.document
    return uiMode === 'sketch' && !!doc && sketchSectionCoversViewport(doc, id, editor.parentMap(doc), displayViewRef.current, size)
  }
  // Same target as the click: group until entered, frame child, or empty frame.
  const displayedHoverHit = (point: Point, deep = measureKeys.deep, includeLocked = false, hover = false) => {
    if (outlineScene) return hitOutline(point, deep, undefined, includeLocked) || null
    if (!displayedSnapshot) return null
    const index = getDisplayedIndex()
    const hit = index ? editor.selectionHit(point, deep, index, displayViewRef.current.zoom, displayedSnapshot, includeLocked) : null
    if (uiMode === 'sketch' && hit && displayedSnapshot.document.nodes[hit]?.kind === 'section' &&
        (!deep || sectionFillsView(hit))) return null
    return hover ? selectedGroupHoverHit(state.selection.length === 1 ? state.doc.nodes[state.selection[0]] : null, hit,
      { inside: pointInContours(point, [selectionChromeCorners]), deep }) : hit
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
  // The smart handles sit on or just outside a shape contour. While the
  // selected layer is being approached, retain hover inside a small buffer so
  // crossing the contour or a transparent fill does not unmount the handle.
  const smartHandleHoverBuffer = (world: Point): { id: string; force: boolean } | null => {
    if (state.selection.length !== 1) return null
    const id = state.selection[0], node = state.doc.nodes[id]
    if (!node || !SMART_HANDLE_KINDS.has(node.kind)) return null
    const entry = getDisplayedScene()?.entry(id)
    if (!entry) return null
    const local = apply(inverse(entry.matrix), world), pad = 18 / displayViewRef.current.zoom
    if (local.x < -pad || local.y < -pad || local.x > node.width + pad || local.y > node.height + pad) return null
    if (node.kind !== 'frame') return { id, force: false }
    const nearCorner = [[0, 0], [node.width, 0], [node.width, node.height], [0, node.height]]
      .some(([x, y]) => Math.hypot(local.x - x, local.y - y) <= pad * 1.25)
    return nearCorner ? { id, force: true } : null
  }
  // The line endpoint and closed-ellipse arc dots are smaller than the layer
  // body. Resolve their authored hit targets directly so a real pointer walk
  // cannot clear hover and unmount the control before the press lands.
  const selectedHandleHover = (world: Point): string | null => {
    if (state.selection.length !== 1 || !SELECTION_TOOLS.has(state.tool)) return null
    const id = state.selection[0], node = state.doc.nodes[id]
    const line = lineEndpointVertices(node)
    if (!line && node?.kind !== 'ellipse') return null
    const entry = getDisplayedScene()?.entry(id)
    if (!node || !entry) return null
    const local = apply(inverse(entry.matrix), world), radius = 11 / displayViewRef.current.zoom
    if (lineEndpointHit(node, local, radius)) return id
    if (node.kind === 'ellipse' &&
        ellipseHandleHit(node.width, node.height, node.arc, ellipseArcClosed(node.arc), local, radius, 14 / displayViewRef.current.zoom)) return id
    return null
  }
  // Pointer moves used to hit-test only the contour, so walking toward a
  // handle that sits on or just outside it cleared hover and unmounted the
  // handle mid-approach. Keep the selected layer hovered through the same
  // buffer for plain moves, not just camera refreshes.
  const retainSmartHandleHover = (hit: string | null, world: Point): string | null => {
    const buffer = smartHandleHoverBuffer(world)
    return buffer && (buffer.force || !hit || hit === buffer.id) ? buffer.id : hit
  }
  refreshHover.current = () => {
    // Camera publications can refresh hover throughout wheel momentum.
    // Skip the canvas layout read while Figma hover is suspended.
    const client = hoverPoint.current
    // A captured corner owns its handle through the release. Re-picking
    // during a preview can remove the very control receiving the gesture.
    if (drag.current?.kind === 'parameter' && drag.current.parameter === 'rectangleCorner') return
    if (!client || !displayedSnapshot || drag.current || pencil.current || textEdit ||
        performance.now() < navigationUntil.current || uiMode === 'figma' && space.current) {
      editor.hoverLayer(null, 'canvas', !!client) // without a canvas pointer, keep a layer-tree hover (#4761)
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
      editor.hoverLayer(frameHover(screenToWorld(displayedSnapshot.view, point), point), 'canvas', true)
      return
    }
    editor.hoverLayer(point && rect && point.x >= 0 && point.y >= 0 && point.x < rect.width && point.y < rect.height &&
      !space.current &&
      HOVER_TOOLS.has(editor.state.tool)
      ? (() => {
          const world = screenToWorld(displayedSnapshot.view, point)
          let hit = displayedHoverHit(world, measureKeys.deep || (devInspect && state.tool === 'select') || state.tool === 'comments' || state.tool === 'annotate', false, true)
          if (!hit && typeof document !== 'undefined') {
            const titleEl = document.elementFromPoint?.(client.x, client.y) ?? null
            hit = frameTitleHit(state.doc, state.page, frameTitleTargetId(titleEl)) ?? null
          }
          const handle = selectedHandleHover(world)
          if (handle) return handle
          return retainSmartHandleHover(hit, world)
        })() : null, 'canvas', true)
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
      }, hoverRefreshDelayMs(currentPowerSnapshot(), currentTileSchedulePolicy().displayFrequencyHz))
      return () => clearTimeout(timer)
    } else refreshHover.current()
  }, [editor, view, presented, displayedSnapshot?.document, textEdit, state.tool, measureKeys.deep, figmaHandHoverSuspended, devInspect])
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
  const selected = useMemo(() => {
    const resolved = currentScene.selected(selectionFeedback.ids)
    if (!selectionFeedback.ids.length || resolved.length >= selectionFeedback.ids.length) return resolved
    // Undo/redo can restore a snapshot whose published scene has not caught up
    // with the authored selection yet. Keep chrome on the live document rows
    // instead of letting a stale scene make the selection disappear.
    const live = scene(state.doc, state.page, new Set(selectionFeedback.ids))
    return live.length > resolved.length ? live : resolved
  }, [currentScene, selectionFeedback.ids, state.doc, state.page])
  const looseSelectionBox = useMemo(() => unionBounds(selected.map(e => e.bounds)), [selected])
  const zoom = displayView.zoom, rebase = largeCameraRebase(displayView), rebaseOrigin = rebase.ox || rebase.oy ? { x: rebase.ox, y: rebase.oy } : undefined
  const resizeNode = selected.length === 1 ? state.doc.nodes[selected[0].id] : null
  const hasSpatialSelection = useMemo(() => selected.some(entry => {
    const doc = state.doc
    return [entry.id, ...entry.ancestors].some(id => doc.nodes[id]?.spatial?.pose?.visible || doc.nodes[id]?.spatial?.preserve3d)
  }), [state.doc, selected])
  const canOrient = !!resizeNode && !hasSpatialSelection
  const localSelection = useMemo(() => canOrient ? selectionLocalBounds(state.doc, resizeNode!.id) : null,
    [state.doc, resizeNode?.id, canOrient, geometryReady])
  // Chrome ink union for text selection outline, transform handles, hit targets
  // and size-chip anchor. Keeping handles on the exact chrome corners ensures
  // GPU-drawn handle vertices, SVG handles, and pointer hit areas never drift.
  // Resize basis, size badge text, inspector W/H and export keep `localSelection`.
  const selectionChromeLocal = useMemo(() => canOrient ? selectionChromeLocalBounds(state.doc, resizeNode!.id) : null,
    [state.doc, resizeNode?.id, canOrient, geometryReady])
  // Selected rows follow the snapshot's page and geometry epoch. Camera-only
  // updates project the same world corners at the new zoom.
  const selectionMembers = useMemo(() => selectionOutlineMembers(state.doc, selected), [state.doc, selected])
  const sharedOutline = useMemo(() => hasSpatialSelection ? null : sharedRotationFrame(selectionMembers),
    [selectionMembers, hasSpatialSelection])
  const selectionCorners = useMemo(() => localSelection
    ? boxPoints(localSelection).map((p) => apply(selected[0].matrix, p))
    : sharedOutline?.corners ?? boxPoints(looseSelectionBox), [localSelection, selected, looseSelectionBox, sharedOutline])
  const selectionChromeCorners = useMemo(() => selectionChromeLocal
    ? boxPoints(selectionChromeLocal).map((p) => apply(selected[0].matrix, p))
    : selectionCorners, [selectionChromeLocal, selectionCorners, selected])
  // One object keeps its local geometry. Several objects that share a rotation
  // use that orientation; mixed rotations keep the scene's page-aligned union.
  const selectionBox = useMemo(() => bounds(selectionCorners), [selectionCorners])
  const selectionChromeBox = useMemo(() => bounds(selectionChromeCorners), [selectionChromeCorners])
  const selectionPivotFrame = () => sharedOutline
    ? { basis: sharedOutline.basis, box: sharedOutline.box }
    : selectionScaleFrame(editor.state.doc, editor.state.page, editor.topSelection(true), editor.parentMap())
  /** World orbit point: the visible custom origin, else the selection centre. A hidden origin is inactive. */
  const originWorld = () => {
    const frame = selectionPivotFrame()
    return apply(frame.basis, { x: frame.box.x + frame.box.width * (origin.visible ? origin.point.x : DEFAULT_SELECTION_PIVOT.point.x), y: frame.box.y + frame.box.height * (origin.visible ? origin.point.y : DEFAULT_SELECTION_PIVOT.point.y) })
  }
  const originFromWorld = (p: Point) => normalizedPivotPoint(selectionPivotFrame(), p)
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
    ? (measureKeys.alt && cursor
      ? (() => {
        const shallow = displayedHit(cursor, measureKeys.deep || devInspect, undefined, true)
        if (!shallow || measureKeys.deep || devInspect || !state.selection.includes(shallow)) return shallow
        // Option inside the selected frame resolves to the child under the
        // pointer so the redlines show that child's padding to the frame.
        return measurementHoverTarget(
          state.selection,
          shallow,
          displayedHit(cursor, true, undefined, true),
          editor.parentMap(state.doc),
        )
      })()
      : devInspect ? devInspectHover : editor.state.hoverSource === 'canvas' ? editor.state.hover : null)
    : null
  const vectorId = state.tool === 'vector' && state.selection.length === 1 ? state.selection[0] : null
  const vectorNetwork = vectorId ? state.doc.nodes[vectorId]?.network : undefined
  const vectorFrom = vectorNetwork?.vertices.find(vertex => vertex.id === state.editingVertex)
  const vectorTo = vectorNetwork?.vertices.find(vertex => vertex.id === vectorAnchorHover)
  const guidePair = !!(guideChrome.selected && guideChrome.hover && (guideChrome.selected.owner !== guideChrome.hover.owner || guideChrome.selected.id !== guideChrome.hover.id))
  const liveHover = pointerHover && !state.selection.includes(pointerHover) ? pointerHover : null
  const measurementParent = measureKeys.alt ? findCommonMeasurementFrame(state.doc, state.selection, editor.parentMap(state.doc)) : undefined
  if (!measureKeys.alt) altTargetRef.current = null
  else if (liveHover) altTargetRef.current = liveHover
  else if (pointerHover && state.selection.includes(pointerHover)) altTargetRef.current = null
  else if (!pointerHover && altTargetRef.current) {
    // The gap itself remains measurable when the pointer crosses it.
    const lastTarget = getDisplayedScene()?.entry(altTargetRef.current)
    if (!cursor || !lastTarget || !contains(unionBounds([selectionBox, lastTarget.bounds]), cursor))
      altTargetRef.current = null
  }
  const measureHover = measureKeys.alt
    ? liveHover ?? altTargetRef.current ?? (measurementParent ? measurementParent.id : null)
    : pointerHover
  const interaction = spacingInteraction({
    tool: state.tool, alt: measureKeys.alt, inspect: devInspect, dragging: !!drag.current, space: spaceHeld,
    selection: state.selection, hover: measureHover, pick: keyboardMark?.pick ?? null,
    guideHover: !!guideChrome.hover, guideMeasurable: guideSpacingAvailable(guideChrome.hover), guidePair,
    vectorAnchor: !!(vectorFrom && vectorTo && vectorTo.id !== vectorFrom.id),
    vectorPlace: !!(vectorFrom && !vectorAnchorHover && cursor && !measureKeys.deep && !measureKeys.text),
  })
  const measurementTarget = interaction?.kind === 'layers' ? interaction.id : null
  const measurementEntry = measurementTarget ? getDisplayedScene()?.entry(measurementTarget) : undefined
  const measurementDocument = displayedSnapshot?.document
  const measurementText = uiMode === 'sketch' && measureKeys.text && measurementEntry
    ? measurementDocument?.nodes[measurementEntry.id] : undefined
  const measurementFonts = measurementDocument?.fonts
  const selectionMeasurementBounds = useMemo(() => {
    const sceneRef = getDisplayedScene()
    let entry = selectionBox && state.selection.length === 1 ? sceneRef?.entry(state.selection[0]) : undefined
    if (entry && uiMode === 'sketch' && measureKeys.text && state.selection.length === 1) {
      const node = state.doc.nodes[state.selection[0]]
      if (node?.kind === 'text' && geometryReady) {
        const metrics = kernelTextVerticalMeasurement(node, state.doc.fonts)
        if (metrics) entry = { ...entry, bounds: textMeasurementBounds(entry.bounds, node.width, worldMatrix(state.doc, node.id), metrics) }
      }
    }
    return entry
      ? clippedEntryBounds(measurementDocument, entry, id => sceneRef?.entry(id)) ?? selectionBox
      : selectionBox
  }, [uiMode, measureKeys.text, state.selection, state.doc, selectionBox, measurementDocument, geometryReady])
  let directMeasurement: { lines: Measurement[]; pills: SpacingPill[] } | null = null
  if (interaction?.kind === 'guide' && guideChrome.hover) {
    directMeasurement = diagramFromLines(measureGuideSpacing(selectionMeasurementBounds ?? selectionBox, guideChrome.hover), zoom, devUnit)
  } else if (interaction?.kind === 'guide-positions' && guideChrome.selected && guideChrome.hover) {
    directMeasurement = { lines: [], pills: guidePositionReadout([guideChrome.selected.label, guideChrome.hover.label], guideChrome.hover.at, devUnit) }
  } else if (interaction?.kind === 'anchors' && vectorFrom && vectorTo && vectorId) {
    const matrix = worldMatrix(state.doc, vectorId)
    directMeasurement = diagramFromLines(measureAnchors(apply(matrix, vectorFrom), apply(matrix, vectorTo)), zoom, devUnit)
  } else if (interaction?.kind === 'anchor-place' && vectorFrom && cursor && vectorId) {
    directMeasurement = anchorPlacementBox(apply(worldMatrix(state.doc, vectorId), vectorFrom), vectorPlacementPoint(cursor), devUnit)
  }
  const measurementEpoch = pickingGeometryEpoch()
  const measurementBounds = useMemo(() => {
    const sceneRef = getDisplayedScene()
    let entry = measurementEntry
    if (entry && measurementText?.kind === 'text' && geometryReady) {
      const metrics = kernelTextVerticalMeasurement(measurementText, measurementFonts)
      if (metrics) entry = { ...entry, bounds: textMeasurementBounds(entry.bounds, measurementText.width, entry.matrix, metrics) }
    }
    return clippedEntryBounds(measurementDocument, entry, id => sceneRef?.entry(id))
  }, [measurementEntry, measurementText, measurementFonts, measurementDocument, measurementEpoch, geometryReady])
  /** Rotated frames measure in their own axes. The world AABB path stays for
   * page roots and unrelated layers where it is already exact. */
  const measurementSpace = useMemo(() => {
    if (!measurementTarget || measurementDocument !== state.doc || !state.selection.length) return null
    const textMetrics = uiMode === 'sketch' && measureKeys.text && geometryReady
      ? (node: DesignNode) => kernelTextVerticalMeasurement(node, state.doc.fonts) : undefined
    return localMeasurementSpace(state.doc, editor.parentMap(state.doc), state.selection, measurementTarget, textMetrics)
  }, [editor, state.doc, state.selection, measurementTarget, measurementDocument, uiMode, measureKeys.text, geometryReady])
  // Transform handles and guide intercepts share the exact selection chrome
  // corners used by both the SVG outline and GPU overlay vertices (#2964).
  const transformHandles = useMemo(() => selectionHandles(selectionChromeCorners, zoom), [selectionChromeCorners, zoom])
  const ownedDrag = drag.current?.session === editor.sessionGeneration && drag.current.page === state.page
    ? drag.current : null
  shownPixelDocumentRef.current = shownPixelDocument
  const cpuGestureLive = cpuGestureChromeHoldsLiveDocument({
    presented, liveDocument: state.doc, page: state.page, session: editor.sessionGeneration,
    selection: state.selection, ownedDrag, hold: cpuGestureChrome.current,
  })
  const liveRotationChrome = ownedDrag?.kind === 'rotate' || (ownedDrag?.kind === 'move' && shownPixelDocument !== null && moveStructureChanged(shownPixelDocument, state.doc, state.page, selectionFeedback.ids))
  const domEditPreviewActive =
    editPreviewVisible && !gpuPreviewAvailable &&
    (vectorPreviewSupported || (!exactRotation && !!retainedMove.current?.covers(state.doc, state.selection, view)))
  const domPreviewShowsLiveDoc =
    domEditPreviewActive ||
    liveRotationChrome ||
    cpuGestureLive ||
    (!!gestureFollow.current && !gestureFollow.current.holding)
  // A slow CPU reference frame can describe an earlier revision after a command
  // or undo. Unless an interaction holds that legacy chrome, selection bounds
  // and the size label must follow the live authored document immediately.
  const staleCpuCommitFrame = presented?.computeBackend === 'cpu' && shownPixelDocument !== null && shownPixelDocument !== state.doc &&
    !ownedDrag && !editor.interactionActive && !heldGpuRelease.current && !(gestureFollow.current && !gestureFollow.current.holding)
  const chromeDocument = textPresentationDocument ?? (!domPreviewShowsLiveDoc && !staleCpuCommitFrame && shownPixelDocument !== null && shownPixelDocument !== state.doc &&
    shownPixelDocument.pages.some(page => page.id === state.page) &&
    selectionFeedback.ids.every(id => !!shownPixelDocument.nodes[id])
    ? shownPixelDocument
    : state.doc)
  useLayoutEffect(() => {
    if (gpuMovedOverlays.current.size > 0 && gpuMovedBaseDoc.current &&
        chromeDocument !== gpuMovedBaseDoc.current) {
      restoreGpuOverlays()
    }
  }, [chromeDocument])
  const chromeScene = chromeDocument === state.doc ? currentScene : snapshots.displayedScene(chromeDocument, state.page)!
  const chromeSelected = useMemo(() => {
    if (chromeScene === currentScene) return selected
    const resolved = chromeScene.selected(selectionFeedback.ids)
    return resolved.length >= selectionFeedback.ids.length ? resolved : selected
  }, [chromeScene, currentScene, selected, selectionFeedback.ids])
  const chromeParents = useMemo(() => editor.parentMap(chromeDocument), [editor, chromeDocument])
  const soleChrome = chromeSelected.length === 1 ? chromeDocument.nodes[chromeSelected[0].id] : undefined
  const chromeComponentSelection = componentChromeSelection(uiMode, chromeSelected.map(entry => chromeDocument.nodes[entry.id]))
  const componentSetSelection = uiMode === 'figma' && !!soleChrome?.componentSet
  const maskSelection = uiMode === 'figma' && !!soleChrome?.mask && !componentSetSelection && !chromeComponentSelection
  const selectionAccent = componentSetSelection || componentSelection ? COMPONENT_SET_PURPLE : maskSelection ? MASK_OUTLINE_GREEN : selectionColor
  const selectionDash = componentSetSelection ? '6 4' : maskSelection ? '4 3' : undefined
  const selectionChromeKind = componentSetSelection ? 'component-set' : maskSelection ? 'mask' : undefined
  const componentDrop = !devInspect && componentDrag?.point && componentDrag.session === editor.sessionGeneration &&
    componentDrag.documentId === state.doc.id && componentDrag.page === state.page &&
    state.doc.nodes[componentDrag.componentId]?.component
    ? state.doc.nodes[componentDrag.componentId] : undefined
  const chromeLooseSelectionBox = useMemo(() => chromeDocument === state.doc
    ? looseSelectionBox : unionBounds(chromeSelected.map(e => e.bounds)),
    [chromeDocument, state.doc, looseSelectionBox, chromeSelected])
  const chromeResizeNode = chromeSelected.length === 1 ? chromeDocument.nodes[chromeSelected[0].id] : null
  const chromeCanOrient = !!chromeResizeNode && !hasSpatialSelection
  const chromeLocalSelection = useMemo(() => chromeDocument === state.doc
    ? localSelection : (chromeCanOrient ? selectionLocalBounds(chromeDocument, chromeResizeNode!.id) : null),
    [chromeDocument, state.doc, localSelection, chromeCanOrient, chromeResizeNode?.id, geometryReady])
  const chromeInkSelection = useMemo(() => chromeDocument === state.doc
    ? selectionChromeLocal : (chromeCanOrient ? selectionChromeLocalBounds(chromeDocument, chromeResizeNode!.id) : null),
    [chromeDocument, state.doc, selectionChromeLocal, chromeCanOrient, chromeResizeNode?.id, geometryReady])
  const chromeSelectionMembers = useMemo(() => chromeDocument === state.doc ? selectionMembers
    : selectionOutlineMembers(chromeDocument, chromeSelected), [chromeDocument, state.doc, selectionMembers, chromeSelected])
  const chromeSharedOutline = useMemo(() => chromeSelectionMembers === selectionMembers ? sharedOutline
    : hasSpatialSelection ? null : sharedRotationFrame(chromeSelectionMembers),
    [chromeSelectionMembers, selectionMembers, sharedOutline, hasSpatialSelection])
  const chromeAuthoredCorners = useMemo(() => {
    if (chromeDocument === state.doc) return selectionCorners
    return chromeLocalSelection
      ? boxPoints(chromeLocalSelection).map((p) => apply(chromeSelected[0].matrix, p))
      : chromeSharedOutline?.corners ?? boxPoints(chromeLooseSelectionBox)
  }, [chromeDocument, state.doc, selectionCorners, chromeLocalSelection, chromeSelected, chromeSharedOutline, chromeLooseSelectionBox])
  // Snapshot chrome outline and handles both share the same text ink union as
  // the live chrome so GPU vertices and interactive handle hits stay aligned.
  const chromeOutlineCorners = useMemo(() => chromeInkSelection
    ? boxPoints(chromeInkSelection).map((p) => apply(chromeSelected[0].matrix, p))
    : chromeAuthoredCorners,
    [chromeInkSelection, chromeAuthoredCorners, chromeSelected])
  const chromeOutlineBox = useMemo(() => chromeDocument === state.doc
    ? selectionChromeBox : bounds(chromeOutlineCorners),
    [chromeDocument, state.doc, selectionChromeBox, chromeOutlineCorners])
  const chromeTransformHandles = useMemo(() => chromeDocument === state.doc
    ? transformHandles : selectionHandles(chromeOutlineCorners, zoom),
    [chromeDocument, state.doc, transformHandles, chromeOutlineCorners, zoom])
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
      const box = node
        ? (chromeSelected.length === 1 ? selectionChromeLocalBounds(source, entry.id) : selectionLocalBounds(source, entry.id))
        : { x: Number.NaN, y: Number.NaN, width: Number.NaN, height: Number.NaN }
      return { id: entry.id, bounds: box }
    }), ownedDrag.matrices)
    : null
  const drawnCorners = heldRotationMembers
    ? rotationStartOutline(heldRotationMembers, chromeSelected.map(entry => ownedDrag?.matrices[entry.id]))
    : chromeOutlineCorners
  const drawnHandles = heldRotationMembers ? selectionHandles(drawnCorners, zoom) : chromeTransformHandles
  const capturedTransform = !!ownedDrag && CAPTURED_TRANSFORMS.has(ownedDrag.kind)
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
  const canTransform = capturedTransform || (!devInspect && (SELECTION_TOOLS.has(state.tool) || justCreatedPrimitive) && !spaceHeld && !textEdit &&
    !selectionFeedback.readOnly && state.selection.length > 0)
  const editingBlur = blurEffectIndex !== undefined
  const editingFade = uiMode === 'sketch' && !!state.sketchFadeEdit && !editingBlur
  const zoomFocusTarget = focusEffect?.zoomBlur && (zoomFocusCanvas || !editor.interactionActive)
    ? state.selection[0]
    : undefined
  // Space+drag is a canvas gesture in both layouts; every overlay that can
  // capture the pointer hides for the duration so the hand cursor and pan win.
  const hidePanChrome = spaceHeld &&
    (ownedDrag?.kind === 'pan' || !ownedDrag && !editor.interactionActive)
  const liveTransformKind = ownedDrag
    ? (ownedDrag.kind === 'move' ? (ownedDrag.moved ? 'move' : undefined) : ownedDrag.kind)
    : activeTransformKind ?? undefined
  const sketchMoveHideChrome = uiMode === 'sketch' && liveTransformKind === 'move'
  const sketchRotateHideHandles = uiMode === 'sketch' && liveTransformKind === 'rotate'
  const quadState = useSyncExternalStore(subscribeQuadTransform, quadTransformSnapshot, quadTransformSnapshot)
  const quadTransformOpen = uiMode === 'sketch' && !!quadState && quadState.session === editor.sessionGeneration &&
    quadState.document === state.doc.id && quadState.page === state.page
  const showSelectionChrome = !quadTransformOpen && !hideSelection && !sketchMoveHideChrome && (uiMode !== 'figma' || !editingBlur)
  const canRotateSelection = !state.selection.some(id => state.doc.nodes[id]?.kind === 'section')
  const spatialId = state.selection.length === 1 ? state.selection[0] : undefined
  const shownSpatialDocument = displayedSnapshot?.document
  const spatialControlsVisible = state.tool === 'select' && !selectionFeedback.readOnly &&
    !hideSelection && !hidePanChrome && !spaceHeld &&
    canTransform && !editingBlur && !nativeSource && !openingSource &&
    (!ownedDrag || !!(ownedDrag.spatial || ownedDrag.perspective))
  const { spatialOutline, spatialPlane, spatialPivot, perspectiveFrame, vanishingPointScreen } = spatialSelectionState({
    shownDocument: shownSpatialDocument,
    authoringDocument: state.doc,
    spatialId,
    selectedTop: selected[0]?.id === spatialId,
    spatialContext: hasSpatialSelection,
    controlsVisible: spatialControlsVisible,
    parentsFor: document => editor.parentMap(document),
  })
  const spatialVanishingPoint = perspectiveFrame && vanishingPointScreen ? {
    origin: perspectiveFrame.origin,
    screen: worldToScreen(displayView, vanishingPointScreen),
    onStart: startPerspectiveGesture,
  } : undefined
  // A single two-point line or arrow owns two free endpoint controls in Figma
  // and Sketch. Its collapsed box cannot express a diagonal drag, so the 2D
  // resize/rotate frame would swallow the vertical component and can mirror
  // the node across its start. The endpoint handles replace that frame.
  const lineEndpointControl = !devInspect && canTransform && state.tool !== 'scale' && chromeSelected.length === 1 &&
    !!lineEndpointVertices(chromeDocument.nodes[chromeSelected[0].id])
  const showRotationOrigin = !quadTransformOpen && !hideSelection && !hidePanChrome && !sketchMoveHideChrome && canTransform && !editingBlur && !editingFade && !spatialPivot && !spatialOutline && !lineEndpointControl
  const showTransformHandles = showRotationOrigin && !sketchRotateHideHandles
  const showLineEndpoints = lineEndpointControl && showSelectionChrome && !sketchRotateHideHandles
  const showPixelGrid = !hidePanChrome && state.pixelGrid
  const titleEntries = useMemo(() => entries.filter(e => {
    const n = state.doc.nodes[e.id]
    return frameTitleShown(e, n, selection, e.depth ? state.doc.nodes[e.parent] : undefined, uiMode)
  }), [entries, state.doc, selection, uiMode])
  const frameTitles = useMemo(() => visibleTitleEntries(titleEntries, state.doc.nodes, selection, undefined, frameTitleEdit?.id,
    displayView, size, cameraFreeFlag ? PAN_RERENDER_MARGIN_PX : 0), [titleEntries, state.doc, selection, frameTitleEdit?.id, displayView.x, displayView.y, zoom, size, cameraFreeFlag])
  const sizePillTextBounds = useMemo(() => pillTextQuery(state.doc, index, selected.map(e => e.id)), [state.doc, index, selected])
  const activeGesture = !!ownedDrag
  const liveRotating = ownedDrag?.kind === 'rotate' && !!ownedDrag.sampledMovement
  const overlay = useMemo(() => canvasOverlayCommands({
    document:interactionDocument,pageId:state.page,epoch:editor.sessionGeneration,tool:state.tool,pixelGrid:showPixelGrid,
    canTransform:showTransformHandles,selected:showSelectionChrome ? selected : [],owners:selectionFeedback.ids,frameTitles,localSelection,
    selectionCorners:spatialOutline ?? selectionChromeCorners,selectionBox:selectionChromeBox,measurementSelectionBounds:measurementSpace?.selection ?? selectionMeasurementBounds,
    orientedFrame:sharedOutline,measurementTarget:measurementTarget&&(measurementSpace||measurementBounds)?{id:measurementTarget,bounds:measurementSpace?.target ?? measurementBounds!}:null,
    measurementTransform:measurementSpace?.transform,
    directMeasurement, zoom, uiMode, devUnit, activeGesture, gestureKind: liveTransformKind, alignmentReference: state.alignmentReference,
    nearbyText: sizePillTextBounds, measureColor: uiMode === 'sketch' ? sketchMeasureColor : undefined,
  }, selectionMembers), [sizePillTextBounds,interactionDocument,state.page,state.tool,showPixelGrid,editor.sessionGeneration,frameTitles,showSelectionChrome,showTransformHandles,selected,selectionMembers,
    measurementTarget,measurementBounds,measurementSpace,directMeasurement,spatialOutline,selectionChromeCorners,selectionChromeBox,selectionMeasurementBounds,localSelection,selectionFeedback,zoom,uiMode,devUnit,sharedOutline,activeGesture,liveTransformKind,state.alignmentReference,sketchMeasureColor])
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
    const chosen = currentScene.selected(marqueePreview)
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
  }, [marqueePreview, currentScene, zoom, state.doc])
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
  const rotationCssFeedback = ownedDrag?.kind === 'rotate' && !!ownedDrag.sampledMovement && !gestureFollow.current && gpuMovedOverlays.current.size > 0
  // CPU reference frames never own DOM selection chrome. Ignore stale GPU
  // ownership metadata that can survive a presentation timeout/fallback.
  const gpuPresentation = presented?.computeBackend !== 'cpu'
  const gpuOverlay = !rotationCssFeedback && gpuPresentation && canvasGpuOverlayOwnsUi(presented,overlay,presentationScopeMatches)
  // Angle, size and other chrome can change before the new pixels arrive.
  // Keep the acknowledged outline with its pixels while its selection and
  // handles are still current, except during geometry-mutating non-pose
  // gestures (such as resize).
  const nonPoseGesture = !!ownedDrag && (
    !NON_POSE_DRAGS.has(ownedDrag.kind) || liveRotating
  )
  const gpuBakedSelection = presentationScopeMatches && gpuPresentation &&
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
    () => pixelGridPathData(displayView, size.width, size.height, showPixelGrid, rebaseOrigin),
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
  // Figma places a sticky note or a composite board object and immediately
  // edits its body text: the note/code body, or the table's first cell. The
  // board root stays selected so Escape-then-typing still targets the board.
  const beginBoardTextEdit = useCallback((placement: BoardPlacement) => {
    const text = boardTextEntryTarget(placement.tool, placement.created.root, editor.state.doc)
    if (!text) return
    boardTextCreatedFor.current = text.id
    setTextEdit(text.id)
  }, [editor, setTextEdit])
  // FigJam's Cmd/Ctrl+Enter commits the note being edited and starts the next
  // sticky immediately to its right. Creation is a fresh undo step; typing in
  // the new note amends it exactly like a newly placed sticky.
  const createNextSticky = useCallback((textId: string) => {
    const doc = editor.state.doc
    const root = stickyNoteRootForText(doc, textId)
    if (!root) return false
    const created = nextStickyNoteObjects(root, locale)
    const parentId = editor.parentMap(doc).get(root.id) ?? editor.state.page
    const committed = editor.change(
      locale === 'en' ? 'Create sticky note' : '创建便签',
      (draft) => {
        for (const n of created.nodes) draft.nodes[n.id] = n
        const page = draft.pages.find(p => p.id === parentId)
        if (page) {
          const at = page.children.indexOf(root.id)
          page.children.splice(at < 0 ? page.children.length : at + 1, 0, created.root)
          return
        }
        const parent = draft.nodes[parentId]
        if (!parent) throw new Error(locale === 'en' ? 'The original sticky note has no parent.' : '找不到原便签的父级')
        const at = parent.children.indexOf(root.id)
        parent.children.splice(at < 0 ? parent.children.length : at + 1, 0, created.root)
      },
      [created.root],
    )
    if (committed.status !== 'committed') return false
    beginBoardTextEdit({ tool: 'sticky', created })
    return true
  }, [beginBoardTextEdit, editor, locale])
  const utility=useUtilityTools(editor,state.tool,displayedHit,displayView.zoom,cutMatrix,beginBoardTextEdit,editSelectedText,rebaseOrigin)
  const previewFonts=useMemo(()=>utility.preview?.fonts?{...state.doc.fonts,...utility.preview.fonts}:state.doc.fonts,[state.doc.fonts,utility.preview?.fonts])
  const renderedDocument=useMemo(()=>{
    if (textPresentationDocument) return textPresentationDocument
    if(utility.preview){const preview=utility.preview;return kernelLayout({...state.doc,schemaVersion:Math.max(10,state.doc.schemaVersion) as typeof state.doc.schemaVersion,fonts:previewFonts,nodes:{...state.doc.nodes,...Object.fromEntries(preview.nodes.map(n=>[n.id,n]))},pages:state.doc.pages.map(p=>p.id===state.page?{...p,children:[...p.children,preview.root]}:p)})}
    return !drawingPreview?state.doc:withPreviewNode(state.doc,state.page,drawingPreview,drawingPreview.kind==='slice'?10:2)
  },[state.doc,state.page,drawingPreview,utility.preview,textPresentationDocument,previewFonts])
  useLayoutEffect(() => {
    if (!textEdit || textPreview?.node.id !== textEdit) {
      clearLiveTextGeometry(editor)
      return
    }
    const resolved = renderedDocument.nodes[textEdit]
    if (!resolved) return
    setLiveTextGeometry(editor, {
      nodeId: textEdit,
      session: editor.sessionGeneration,
      page: state.page,
      documentId: state.doc.id,
      width: resolved.width,
      height: resolved.height,
      transform: resolved.transform,
    })
  }, [editor, textEdit, textPreview, renderedDocument, state.page, state.doc.id])
  const exactOverlayMatches = editPreviewVisible || (presentationScopeMatches && presented.document === renderedDocument)
  // Small SDR pages can show the committed node through CanvasEditPreview
  // before the raster handoff. Painting it twice would darken markers.
  const inkBacking = editPreviewVisible && vectorPreviewSupported
    ? renderedDocument
    : presentationScopeMatches ? presented.interactionDocument ?? presented.document : undefined
  const [refineDocument, setRefineDocument] = useState(renderedDocument)
  const filterGesture = progressiveBlurCanvas && editor.interactionActive &&
    (ownedDrag?.parameter === 'blurEndpoint' || ownedDrag?.parameter === 'blurStop')
  const refineScope = refineDocument.id === renderedDocument.id && refineDocument.pages.some(page => page.id === state.page)
  const immediateSurface = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
    !filterGesture && !editor.interactionActive && gpuPreviewAvailable
  const checkPreview = checkVisual?.base === state.doc ? checkVisual.preview : undefined
  const surfaceDocument = checkPreview ?? (!immediateSurface && (editPreviewSupported || filterGesture) && refineScope ? refineDocument : renderedDocument)
  const displayedSurface = useMemo(() => paperDocument(surfaceDocument, state.page, paper), [surfaceDocument, state.page, paper, uiMode])
  preflightSurfaceEligible.current = !paper && !checkPreview && !textEdit && !drawingPreview && !utility.preview && !filterGesture &&
    (!editPreviewSupported || gpuPreviewAvailable)
  const refineOverview = snapshots.refineOverview(displayedSurface, state.page)
  const editBaseDocument = useRef(renderedDocument)
  if (ownedDrag?.sourceDocument) editBaseDocument.current = ownedDrag.sourceDocument
  else if (!editPreviewVisible) editBaseDocument.current = renderedDocument
  // Preview the paper-projected display document so a Figma/Sketch page-background
  // projection does not force committed edits to wait for the exact frame.
  const editPreviewDocument = paperDocument(renderedDocument, state.page, paper)
  const editPreviewBaseDocument = paperDocument(editBaseDocument.current, state.page, paper)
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
        if (source && (!p.resumeExisting || p.undo?.length))
          editor.update([p.id], (n, document) => {
            n.kind = 'vector'
            n.network = prepareCommittedPenNetwork(p, document, n, source)
            delete n.vectorGeometry
            delete n.arc
            delete n.cornerRadius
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
        applyNewPenStyle(createdNode, !!p.closed, interfacePreference.getSnapshot().uiMode)
        editor.change(`创建${createdNode.name}`, (document) => {
          document.nodes[createdNode.id] = createdNode
          const page = document.pages.find(page => page.id === editor.state.page)!
          page.children.push(createdNode.id)
          const center = apply(createdNode.transform, { x: createdNode.width / 2, y: createdNode.height / 2 })
          const parent = canvasDropFrame(document, page.id, [createdNode.id], center)
          if (parent) {
            page.children.splice(page.children.indexOf(createdNode.id), 1)
            document.nodes[parent].children.push(createdNode.id)
            document.nodes[createdNode.id].transform = multiply(inverse(worldMatrix(document, parent)), createdNode.transform)
          } else breakOpenPageMaskChain(document, page.children, createdNode)
        }, [createdNode.id])
        created = createdNode.id
      }
    }
    if (mode === 'deselect') editor.set({ tool: 'pen', selection: created && editor.state.doc.nodes[created] ? [created] : [], editingVertex: null, editingVertices: [], vectorEditLatched: !!(created && editor.state.doc.nodes[created]) })
    else if (creationToolStaysArmed('pen', uiMode)) editor.set({ tool: 'pen', ...(created ? {} : { editingVertex: null }) })
    else if (uiMode === 'figma' && p.closed && created) editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] })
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
  useEffect(() => {
    const nudge = createKeyboardNudgeGesture(editor)
    const arrows = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']
    const down = (e: KeyboardEvent) => {
      if (marqueeHeld.current) marqueeTapCommand.current = null
      if (document.querySelector('.editor-shell[data-sketch-assets]')) return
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
      if (shortcutTargetOwnsKeyboard(e.target, e) || nativeFormControlOwnsKeyboard(e.target, e)) { nudge.finish(); dispatchOwnedKeyboardDeselect(editor, e, !!desktopBridge()); return }
      if (!['Shift', 'Alt', 'Control', 'Meta'].includes(e.key) && e.code !== 'Space') resume.clear()
      const devModeActive = figmaDevMode() && interfacePreference.getSnapshot().uiMode === 'figma'
      if ((e.key === ' ' || e.code === 'Space') && !e.repeat && !e.metaKey && !e.ctrlKey && !e.shiftKey && cursorPoint.current && (!devModeActive || e.altKey || keyboardBox.current?.mode === 'pick')) {
        const readout = measureReadoutRef.current
        const text = readoutAtPoint(readout.lines, readout.pills, cursorPoint.current, readout.zoom, undefined, devUnitPreference.getSnapshot())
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
      if (devModeActive && !shortcutTargetOwnsKeyboard(e.target)) {
        if ((e.target === host.current || e.target === window) && e.code === 'Space' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          space.current = true; setSpaceHeld(true); e.preventDefault()
        } else if ((e.target === host.current || e.target === window) && e.key === 'Escape' && !drag.current && !shortcutReferenceOpen() && !layerFindSnapshot()) {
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
      const shortcutContext = { profile: getShortcutProfile(), platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode: mode, figmaDraw: mode === 'figma' && figmaDrawMode(), figmaDev: mode === 'figma' && figmaDevMode(), profileExplicit: isShortcutProfileExplicit() }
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
      if (shortcut?.command === 'keyboard-box-select' && !(drag.current && e.altKey)) {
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
      if (shortcutReferenceChord(editor, e, shortcut, shortcutContext)) return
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
      if (shortcutContext.uiMode === 'sketch' && e.target === host.current && handleGradientCanvasKey(editor, e)) { e.preventDefault(); return }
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
        const targetNode = target && e.target === host.current && target.session === editor.sessionGeneration &&
          target.page === page && target.revision === version && selection.length === 1 && selection[0] === target.nodeId
          ? doc.nodes[target.nodeId] : undefined
        const currentStop = !target || !targetNode ? undefined
          : target.channel === 'stroke'
            ? targetNode.strokes.find(stroke => stroke.paint.id === target.paintId)?.paint
            : targetNode.fills.find(fill => fill.id === target.paintId)
        if (target && currentStop) {
          e.preventDefault()
          if (!e.repeat) {
            const offset = sketchGradientStopOffset(currentStop.stops, target.index, e.key)
            if (offset !== undefined && offset !== currentStop.stops[target.index].offset) {
              let nextIndex = target.index
              editor.updateProperties([target.nodeId], (node, document) => {
                const field = target.channel === 'stroke' ? 'strokes' : 'fills'
                const paintIndex = target.channel === 'stroke'
                  ? node.strokes.findIndex(stroke => stroke.paint.id === target.paintId)
                  : node.fills.findIndex(fill => fill.id === target.paintId)
                const paint = target.channel === 'stroke'
                  ? node.strokes[paintIndex]?.paint
                  : node.fills[paintIndex]
                const stop = paint?.stops[target.index]
                if (paint && paintIndex >= 0 && stop) {
                  const previousStops = paint.stops.map(entry => ({ ...entry }))
                  stop.offset = offset
                  paint.stops.sort((a, b) => a.offset - b.offset)
                  nextIndex = Math.max(0, paint.stops.indexOf(stop))
                  reconcilePaintRowBindings(node, field, paintIndex, previousStops, document)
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
      if (openPathMarqueeKey(editor, e, shortcutContext.uiMode, !drag.current)) {
        e.preventDefault(); vectorMarqueeHeld.current = true; setMarqueeKeyHeld(true)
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
      if(e.altKey&&!mod&&e.code==='KeyR'&&!drag.current&&editor.topSelection(true).length){e.preventDefault();setOrigin(origin.point,!origin.visible);return}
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
          !(pencil.current && mod && e.key.toLowerCase() === 'z') &&
          !(penRef.current && mod && e.key.toLowerCase() === 'z')) {
        e.preventDefault()
        return
      }
      if (pencil.current && mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        cancelPencil()
        return
      }
      if (e.code === 'Space' && !mod && (!e.altKey || drag.current?.kind === 'create' || drag.current?.kind === 'move' || drag.current?.kind === 'marquee')) {
        space.current = true
        if (!e.altKey && (!drag.current || drag.current.kind === 'pan')) setSpaceHeld(true)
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
        e.preventDefault(); if (!e.repeat) replayDragModifiers(e)
      }
      if (e.key === 'Escape' && !drag.current && !pencil.current && !penRef.current && layerFindSnapshot()) {
        e.preventDefault()
        if (!e.repeat) closeLayerFind()
        return
      }
      if (e.key === 'Escape' && penRef.current?.network.edges.length && (!drag.current || (drag.current.kind === 'vertex' && !drag.current.node))) {
        e.preventDefault()
        // An open path stays on the pen. A closed path enters its selection/vector edit state.
        finishPen(penRef.current.closed ? 'select' : 'deselect')
        return
      }
      if (shortcut?.command === 'select-containing-symbol' && !drag.current && !pencil.current && !penRef.current) {
        void dispatchEditorShortcut(editor, e, shortcutContext)
        return
      }
      if (e.key === 'Escape' && pencil.current && shortcutContext.figmaDraw) {
        // Figma Draw cancels the in-flight stroke but keeps the draw tool armed.
        // A second Escape (with no stroke) exits to the move tool below.
        e.preventDefault()
        cancelQueuedMove()
        flushView()
        const pointerId = pencil.current.input.pointerId
        cancelPencil(true, ActionReason.escape)
        if (host.current?.hasPointerCapture(pointerId)) host.current.releasePointerCapture(pointerId)
        pendingEditsChanged(editor)
        editor.hoverLayer(null, 'canvas')
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        // Holding Escape in Figma Draw cancels the stroke once; exiting the tool needs a new press.
        if (shortcutContext.figmaDraw && e.repeat) return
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
        if (editor.state.tool === 'vector' && !drag.current &&
            (editor.state.editingVertex || editor.state.editingVertices?.length) &&
            !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          editor.set({ editingVertex: null, editingVertices: [] })
          return
        }
        const cancelOnly = !!drag.current || !!pencil.current || !!penRef.current || editor.state.tool !== 'select'
          || blurEditActive.current
        const cancelledDraft = drag.current, cancelledPencilPointerId = pencil.current?.input.pointerId
        const cancellingBlurHandle = cancelledDraft?.kind === 'parameter' && (cancelledDraft.parameter === 'blurEndpoint' || cancelledDraft.parameter === 'blurStop' || cancelledDraft.parameter === 'zoomBlurCenter')
        edgeAutoScroll.current.stop(); flushView()
        cancelPencil(true, ActionReason.escape)
        if (cancelledPencilPointerId !== undefined && host.current?.hasPointerCapture(cancelledPencilPointerId)) host.current.releasePointerCapture(cancelledPencilPointerId)
        if (cancelledDraft && host.current?.hasPointerCapture(cancelledDraft.pointerId)) host.current.releasePointerCapture(cancelledDraft.pointerId)
        setShapePreview(null); setCropRect(null); setHeldCreation(null); if(drag.current?.kind==='pivot'&&drag.current.originalPivot)setOrigin(drag.current.originalPivot)
        editor.cancel()
        if (blurEditActive.current && !cancellingBlurHandle) exitBlurEditor.current?.()
        finishDragTrace(cancelledDraft, ActionOutcome.cancelled, ActionReason.escape)
        if (cancelledDraft?.gestureCursor && host.current?.style) host.current.style.cursor = ''
        drag.current = null
        if (cancelledDraft) { dropGestureFollow(); restoreGpuOverlays() }
        setActiveTransformKind(null)
        setPanning(false)
        setRubber(null)
        clearMoveGuides()
        setPen(null)
        penRef.current = null
        pendingEditsChanged(editor)
        editor.set({ ...(creationToolStaysArmed(editor.state.tool, uiMode) ? {} : { tool: 'select' }), editingVertex: null, editingVertices: [] })
        const selectParentOnEscape = shortcutContext.uiMode === 'sketch' &&
          !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey &&
          !sketchCanvasEscapeClearsSelection(editor.state.doc, editor.state.page, editor.state.selection, editor.parentMap())
        if (!cancelOnly && !(selectParentOnEscape && editor.selectParent())) editor.clearSelection()
        editor.hoverLayer(null, 'canvas')
        // Restore last: select() publishes synchronously and may adopt a new
        // session or gesture. No old-owner cleanup may follow that notification.
        restoreCancelledMarqueeSelection(cancelledDraft)
        return
      }
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        if (shortcut?.command === 'edit-selection' || shortcut?.command === 'edit-parent-component') {
          if (!e.repeat) void dispatchEditorCommand(editor, shortcut.command)
          return
        }
        if (e.shiftKey) {
          if (penRef.current) finishPen()
          editor.set({ ...(creationToolStaysArmed(editor.state.tool, uiMode) ? {} : { tool: 'select' }), editingVertex: null, editingVertices: [] })
          editor.selectParent()
          return
        }
        if (penRef.current) {
          finishPen()
          return
        }
        if (editor.state.tool === 'vector' || vectorEditChrome(editor.state.tool, editor.state.vectorEditLatched ?? false).active || ['bend', 'cut', 'paint-bucket'].includes(editor.state.tool)) {
          editor.set({ ...(creationToolStaysArmed(editor.state.tool, uiMode) ? {} : { tool: 'select' }), editingVertex: null, editingVertices: [] })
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
              if (!creationToolStaysArmed(placeTool, uiMode)) editor.set({ tool: 'select' })
            }
            return
          }
        }
        if (editor.selectChildren()) return
        if (enterVectorEditForSelection(editor)) return
        if (editor.state.selection.length === 1) {
          const selected = editor.state.doc.nodes[editor.state.selection[0]]
          const top = editor.topSelection()
          // Text and containers are handled above. A plain rectangle, ellipse,
          // polygon, star, line, or network path enters the existing outline
          // overlay. Enter and Escape do not write the document; the first
          // anchor edit is the one undo back to the original shape.
          if (enterKeyEditsText(selected, !top.includes(selected.id))) setTextEdit(selected.id)
          else if (enterKeyEditsOutline(editor.state.selection, top, selected, editor.state.doc) ||
              mode==='sketch' && top.includes(selected.id) && editableInstancePath(editor.state.doc,selected))
            editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] })
        }
        return
      }
      const tabTarget = e.target
      const allowsSiblingTab =
        !document.querySelector('[role="dialog"], [role="alertdialog"]') &&
        ![...document.querySelectorAll('[role="menu"]')].some(el => !el.closest('details:not([open])')) && (
          tabTarget === host.current ||
          tabTarget === document.body ||
          tabTarget === document.documentElement ||
          (typeof Element !== 'undefined' && tabTarget instanceof Element &&
            !tabTarget.closest('input, textarea, select, button, a[href], summary, [contenteditable], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"]') &&
            !!tabTarget.closest('.layer-row'))
        )
      if (e.key === 'Tab' && !mod && !e.altKey && allowsSiblingTab) {
        const hasSelection = editor.state.selection.length > 0
        // Figma starts Tab on the first visible, unlocked layer of the page.
        if (!hasSelection && ((mode !== 'figma' && mode !== 'sketch') || editor.state.tool !== 'select' ||
            drag.current || editor.state.busy)) return
        if (penRef.current) { e.preventDefault(); finishPen(); return }
        if (editor.state.tool === 'vector' && editor.state.selection.length > 0) {
          e.preventDefault()
          if (drag.current || editor.interactionActive || editor.state.busy) return
          const pointIds = selectAllVectorAnchorIds(editor.state.doc, editor.state.selection, mode === 'sketch')
          if (!pointIds.length) return
          const index = pointIds.indexOf(editor.state.editingVertex ?? '')
          const step = e.shiftKey ? -1 : 1
          const next = index < 0 ? (e.shiftKey ? pointIds.length - 1 : 0) : (index + step + pointIds.length) % pointIds.length
          editor.set({ editingVertex: pointIds[next], editingVertices: [pointIds[next]] })
          return
        }
        if (editor.selectSibling(e.shiftKey ? -1 : 1) || hasSelection) e.preventDefault()
        return
      }
      if (penRef.current && (mod && e.key.toLowerCase() === 'z' || mode === 'sketch' && !penRef.current.id && !mod && !e.altKey && !e.shiftKey && e.key === 'Backspace')) {
        e.preventDefault()
        if (drag.current?.kind === 'vertex' && !drag.current.node) drag.current = null
        const next = mod && e.shiftKey ? redoPenDraft(penRef.current) : undoPenDraft(penRef.current)
        if (next) {
          // Keep the empty draft alive so ⌘⇧Z can replay the first point.
          penRef.current = next
          setPen(next)
          pendingEditsChanged(editor)
        }
        return
      }
      // Open command search before any pen commit. The chord itself must not edit the document.
      if (shortcut?.command === 'open-command-search' || shortcut?.command === 'open-quick-insert' || shortcut?.command === 'open-layer-find' || shortcut?.command === 'open-layer-find-replace') {
        // textEntryOwner is current; this listener is not rebound on each text-edit render.
        if ((shortcut.command === 'open-layer-find' || shortcut.command === 'open-layer-find-replace') && ownsTextEntry(textEntryOwner.current)) return
        e.preventDefault()
        if (!e.repeat && !editor.interactionActive && !drag.current && !pencil.current) {
          if (mode === 'figma') recordShortcutUse(shortcut)
          if (shortcut.command === 'open-command-search') requestCommandSearch(e.target)
          else if (shortcut.command === 'open-quick-insert') requestCommandSearch(e.target, 'components')
          else requestLayerFind(e.target, shortcut.command === 'open-layer-find-replace' ? 'replace' : 'find')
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
      if (mode === 'figma' && e.altKey &&
          (shortcutContext.platform === 'mac' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) &&
          (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        if (editor.state.busy || (editor.interactionActive && !nudge.active) || !editor.topSelection(true).length ||
            !['select', 'scale'].includes(editor.state.tool)) return
        const feedback = canvasLayerFeedback(editor.state.doc, editor.state.page, editor.state.selection, editor.parentMap())
        if (feedback.readOnly || editor.selectionSplitsLocked() ||
            editor.state.selection.some(id => editor.state.doc.nodes[id]?.kind === 'section') || (!nudge.active && !commitPendingEdits(editor))) return
        const box = editor.selectionBounds()
        if (!box) return
        const center = selectionPivotWorld(editor) ?? selectionRotationCenterWorld(editor) ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        // Up increases the panel angle (positive is counterclockwise; Down
        // goes clockwise). Shift uses the documented 15° increment.
        const degrees = (e.key === 'ArrowDown' ? 1 : -1) * (e.shiftKey ? 15 : 1)
        nudge.step(e, '键盘旋转图层', () => editor.transformSelection(around(center, rotate(degrees)), '键盘旋转图层'))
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
      if (shortcut?.command === 'select-all' && (mode === 'figma' || mode === 'sketch') && editor.state.tool === 'vector' && editor.state.selection.length) {
        const anchors = selectAllVectorAnchorIds(editor.state.doc, editor.state.selection, mode === 'sketch')
        if (anchors.length) {
          e.preventDefault()
          if (editor.state.busy || editor.interactionActive) return
          editor.set({ editingVertex: anchors[0], editingVertices: anchors, editingHandle: null })
          return
        }
      }
      if ((shortcut?.command === 'delete' || (!mod && !e.altKey && !e.shiftKey && (e.key === 'Delete' || e.key === 'Backspace'))) &&
          tryDeleteActiveMaterialStop(editor, blurEffectIndex, blurStopIndex, onSelectBlurStop)) {
        e.preventDefault()
        return
      }
      if (shortcut && !(shortcut.command === 'delete' && editor.state.tool === 'vector' && (editor.state.editingVertex || editor.state.editingHandle))) {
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
        if (editor.state.tool === 'vector' && editor.state.editingHandle) { retractSelectedVectorHandle(editor); return }
        if (editor.state.tool === 'vector' && editor.state.editingVertex) {
          if (mode === 'sketch' && deleteSketchInteriorAnchor(editor)) return
          const vertices = new Set(editor.state.editingVertices?.length?editor.state.editingVertices:[editor.state.editingVertex])
          const selected = editor.state.selection.length === 1 ? editor.state.doc.nodes[editor.state.selection[0]] : undefined
          const anchors = selectAllVectorAnchors(selected, uiMode === 'sketch')
          const removesEveryVertex = (!!anchors && anchors.length > 0 && anchors.every(vertex => vertices.has(vertex))) || (mode === 'sketch' && sketchDeletionLeavesNoEdge(selected, vertices))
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
        } else if (editor.topSelection(true).length) {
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
      nudge.release(e.key)
      if (e.code === 'KeyX' || e.key.toLowerCase() === 'x') {
        const tapCommand = marqueeHeld.current ? marqueeTapCommand.current : null
        marqueeHeld.current = false; vectorMarqueeHeld.current = false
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
          drag.current.spaceAnchor = undefined; drag.current.spacePointer = undefined
        }
        replayDragModifiers(e)
      }
      if (drag.current?.kind === 'create' && ['Shift', 'Alt'].includes(e.key))
        updateCreation(drag.current, { shift: e.shiftKey, alt: e.altKey })
    }
    const blur = () => {
      clearMouseCaptureRecovery()
      edgeAutoScroll.current.stop()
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
      rememberPenKeys(false, false)
      // A window that lost focus reports no pointer releases: forget every
      // contact so the next finger draws instead of pairing with a phantom.
      touchContacts.current?.clear(); pinch.current = null; penContact.current = null; penPriority.current?.reset()
      const cancelledDraft = drag.current
      if(cancelledDraft?.kind==='pivot'&&cancelledDraft.originalPivot)setOrigin(cancelledDraft.originalPivot)
      if (cancelledDraft && host.current?.hasPointerCapture(cancelledDraft.pointerId)) host.current.releasePointerCapture(cancelledDraft.pointerId)
      flushView()
      cancelPencil()
      setShapePreview(null); setCropRect(null)
      space.current = false
      marqueeHeld.current = false; setMarqueeKeyHeld(false)
      setSpaceHeld(false); setPanning(false)
      editor.cancel()
      finishDragTrace(cancelledDraft, ActionOutcome.cancelled, ActionReason.sessionEnd)
      if (cancelledDraft?.gestureCursor && host.current?.style) host.current.style.cursor = ''
      drag.current = null
      setRubber(null); clearMoveGuides()
      hoverPoint.current = null
      setGradientKeyboardTarget(null)
      editor.hoverLayer(null, 'canvas')
      restoreCancelledMarqueeSelection(cancelledDraft)
    }
    observeFocusModality(); window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    const pointerRelease = (event: PointerEvent) => { if ((event.pointerType === 'pen' || event.pointerType === 'touch') && !host.current?.hasPointerCapture?.(event.pointerId)) gesturePointerEnd(event.pointerId) }
    window.addEventListener('pointerup', pointerRelease, true); window.addEventListener('pointercancel', pointerRelease, true)
    const releaseMarquee = () => { marqueeHeld.current = false; vectorMarqueeHeld.current = false; setMarqueeKeyHeld(false) }
    const visibility = () => {
      if (!document.hidden) return
      wheelModifiers.reset()
      // A hidden window reports no releases; drop every finger contact so the
      // next touch draws instead of pairing with a phantom.
      touchContacts.current?.clear(); pinch.current = null; penContact.current = null
      if (recoveringMouseCapture.current && drag.current) cancelCapturedDrag(drag.current, ActionReason.sessionEnd)
      space.current = false; setSpaceHeld(false); closeKeyboardBox(); releaseTemporaryZoom(); releaseMarquee(); nudge.finish()
    }
    const focus = (e: FocusEvent) => {
      if (e.target !== host.current) { closeKeyboardBox(); nudge.finish(); setGradientKeyboardTarget(null) }
      if (shortcutTargetOwnsKeyboard(e.target) || nativeFormControlOwnsKeyboard(e.target, { key: ' ' })) { space.current = false; setSpaceHeld(false); releaseTemporaryZoom(); releaseMarquee() }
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
      window.removeEventListener('pointerdown', pointer, true); window.removeEventListener('pointerup', pointerRelease, true); window.removeEventListener('pointercancel', pointerRelease, true)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('focusin', focus)
      unsubscribeLayout()
    }
  }, [editor, gradientKeyboardTarget])
  useEffect(() => {
    const el = host.current!
    const wheelGesture=new WheelCameraGesture()
    let wheelScope = '', measured: { rect: DOMRect | null; size: typeof size } | undefined
    const wheel = (e: WheelEvent) => {
      if (pencil.current || (drag.current && drag.current.kind !== 'pan')) {
        e.preventDefault()
        return
      }
      if ((e.target as Element | null)?.closest?.('.canvas-controls,.comment-popover,.prototype-interaction-popover,.figma-vector-operation-tools,.bitmap-edit-overlay,.rich-text-toolbar,.rich-text-editor')) return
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
      const rect = hostRect.current
      if (!rect || measured?.rect !== rect || e.deltaMode === 2) measured = { rect, size: { width: el.clientWidth, height: el.clientHeight } }
      const wheelSize = measured.size
      const scope=`${editor.sessionGeneration}/${editor.state.page}`
      if(scope!==wheelScope){wheelGesture.reset();wheelScope=scope}
      const anchor = screenPoint(e)
      const zoomPrefs = interfacePreference.getSnapshot()
      const invertZoom = zoomPrefs.uiMode === 'sketch' && zoomPrefs.sketchInvertScroll
      const next = wheelGesture.update(v, e, wheelSize, anchor, editor.state.scrollWheelZoom, pinch, invertZoom)
      if (drag.current?.kind === 'pan') {
        const d = drag.current
        // Retain the pointer displacement already consumed by this gesture.
        d.view = { ...next, x: d.view.x + (next.x - v.x), y: d.view.y + (next.y - v.y) }
      }
      if(next.zoom!==v.zoom){
        clearWheelPan()
        overviewAnchor.current={x:(anchor.x-v.x)/v.zoom,y:(anchor.y-v.y)/v.zoom}
      } else if (next.x !== v.x || next.y !== v.y) {
        // Trackpad/wheel pan activates the same surface pan fast paths
        // (wide nativePanBacking, rAF-coalesced ACKs, double-buffered present,
        // GPU layer promotion) without altering pointer-drag cursor chrome.
        setWheelPanning(true)
        if (wheelPanTimer.current !== undefined) clearTimeout(wheelPanTimer.current)
        const hz = currentTileSchedulePolicy().displayFrequencyHz
        const quietMs = hz !== undefined && hz > 60 ? Math.max(48, Math.min(120, Math.round(9600 / hz))) : 120
        wheelPanTimer.current = setTimeout(() => {
          wheelPanTimer.current = undefined
          setWheelPanning(false)
        }, quietMs)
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
    const prefs = interfacePreference.getSnapshot()
    fitEditorCamera(editor, size, onlySelection, uiMode,
      uiMode === 'sketch' && prefs.sketchAnimateZoom && !prefs.reducedMotion)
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
    applySketchAnchorMode(editor, vertices, mode, expectedLayer, !!drag.current || !!pencil.current || !!penRef.current)
  }
  function updateCreation(d: Drag, modifiers: { shift: boolean; alt: boolean }, commit = false) {
    if (!d.creationSeed || !d.pointer) return
    d.modifiers = modifiers
    // Both the exact kernel preview and the committed object use this same
    // geometry. An in-progress drawing never enters the saved document.
    const result = resolveShapeCreation(d.creationSeed, {
      anchor: d.start, pointer: d.pointer, screenDistance: d.screenDistance || 0,
      ...modifiers, snap: editor.state.snapPixels || ['frame', 'section'].includes(d.creationSeed.kind), centerClick: uiMode === 'figma' && d.creationTool === 'rectangle',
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
      const baseName = locale === 'en' ? 'Frame' : '画框'
      result.node.name = nextUniqueSketchFrameName(editor.state.doc, editor.state.page, baseName)
      if (result.click) result.node.clip = false
      if (!result.click) applySketchPreviewFrameTint(editor.state.doc, editor.state.page, result.node, result.bounds)
    }
    if (d.creationTool === 'hotspot') {
      const box = result.click && d.hotspotBounds ? d.hotspotBounds : result.bounds
      result.node.name = presentChrome('热区', locale)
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
    capturePointerIds(host.current, ids)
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
    recordNavigationInput(editor, { deltaX: -(next.x - gesture.base.x), deltaY: -(next.y - gesture.base.y), deltaMode: 0 }, size, next, true)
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
    if (ids) capturePointerIds(host.current, ids)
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
        smallSelectionInterior(selectionChromeCorners, displayViewRef.current.zoom,
          screenToWorld(displayViewRef.current, screenPoint(e)))) kind = 'move'
    // Native Sketch ignores the rotation hotspot while the platform modifier
    // is held. Fall through to the ordinary press so the pointer picks and
    // moves the layer beneath in one gesture. Figma keeps the handle.
    if (kind === 'rotate' && uiMode === 'sketch' && deepSelectChord(e, shortcutPlatform())) kind = undefined
    if (kind !== 'resize' && kind !== 'vertex') handleTap.current = null
    const offeredResume = resume.take(e, !kind)
    if (textEdit) {
      const switched = e.button === 0 && !e.ctrlKey && !e.metaKey && !e.altKey && trySwitchTextEdit(editor, textEdit, world(e), p => displayedHit(p, true)); if (switched && commitPendingEdits(editor)) { editor.select([switched.id]); setTextEdit(switched.id, switched.caret); e.preventDefault(); return }
      actionTrace.event(CanvasAction.pointer, ActionSource.pointer, ActionOutcome.blocked, ActionReason.editingText); host.current?.focus({ preventScroll: true })
      return
    }
    if (e.button === 0 && e.ctrlKey && !rotationShortcut.current && /Mac|iPhone|iPad/.test(navigator.platform)) return
    const rightClickPan = e.button === 2 && uiMode === 'figma' && interfacePreference.getSnapshot().figmaRightClickDragToPan
    const navigation = e.button === 1 || rightClickPan || space.current || editor.state.tool === 'hand'
    if (!kind && !navigation && e.button === 0 && !space.current && state.tool === 'select' && displayViewRef.current.zoom > 16 && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && (target === host.current || target === stage.current) && !(uiMode === 'sketch' && deepSelectChord(e, shortcutPlatform()))) {
      const rotateHandle = selectionRotateHandleAtPoint(selectionHandles(selectionChromeCorners, displayViewRef.current.zoom), screenToWorld(displayViewRef.current, screenPoint(e)), canRotateSelection, state.tool)
      if (rotateHandle !== null) { kind = 'rotate'; handle = rotateHandle }
    }
    if ((!navigation && (editor.state.busy || !geometryReady)) || (e.button !== 0 && e.button !== 1 && !rightClickPan)) {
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
    if (!displayedSnapshot && !((nativeSource || openingSource) && editor.state.tool === 'zoom') && editor.state.tool !== 'hand' && !space.current && e.button !== 1 && !rightClickPan) return
    const devReviewTool = ['annotate', 'comments', 'measure', 'zoom'].includes(editor.state.tool)
    if (devInspect && !navigation && !devReviewTool) {
      if (!kind && displayedSnapshot && e.button === 0) {
        const directTitle = e.target instanceof Element ? frameTitleHit(editor.state.doc, editor.state.page, frameTitleTargetId(e.target)) : null
        const hit = directTitle ?? displayedHoverHit(screenToWorld(displayViewRef.current, screenPoint(e)), true)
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
    const releaseCapture = () => { if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId) }
    actionTrace.event(CanvasAction.grab, ActionSource.pointer, ActionOutcome.observed, ActionReason.none, { modifiers: modifierBits(e), lockedCount: actionTrace.enabled ? editor.state.selection.filter(id => editor.state.doc.nodes[id]?.locked).length : 0 })
    cancelCanvasCameraAnimation(editor); const capturedView = { ...displayViewRef.current }
    const screen = screenPoint(e), p = screenToWorld(capturedView, screen), s = editor.state
    if (!kind && !navigation && e.button === 0 && selectionFeedback.locked && (s.tool === 'select' || s.tool === 'multiselect' || s.tool === 'scale') && blocksLockedSelectionPointer(s.doc, s.selection, p, selectionChromeCorners, displayedHoverHit(p, true, true), editor.parentMap(s.doc))) { if (selectionFeedback.readOnly) { releaseCapture(); return } else kind = 'move' }
    if (rotationShortcut.current) {
      if (!kind && e.button === 0 && !space.current && s.tool === 'select' && editor.topSelection(true).length > 0 &&
          !pointInContours(p, [selectionChromeCorners])) kind = 'rotate'
      setRotationShortcut(false)
    }
    if (!navigation && uiMode === 'sketch' && s.tool === 'select' && e.button === 0 &&
        !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !selectionFeedback.readOnly &&
        (!kind || kind === 'resize' || kind === 'rotate') && s.selection.length === 1 && displayedSnapshot) {
      const id = s.selection[0], entry = getDisplayedScene()?.entry(id)
      if (entry && sketchStrokeBodyMove(displayedSnapshot.document, id, entry.matrix, p, capturedView.zoom, kind, handle)) kind = 'move'
    }
    if (navigation) {
      // Navigation needs no selection bounds, hierarchy walk or editable
      // snapshot. Keep it responsive while geometry/refinement is pending.
      if (rightClickPan) allowRightClickMenu.current = false
      drag.current = { pointerId: e.pointerId, pointerButton: pointerButtonFromEvent(e.button), rightClickPan: rightClickPan || undefined, session: editor.sessionGeneration, page: s.page,
        kind: 'pan', sourceTap:!!onSelectSourcePoint && e.button===0 && !space.current, start: p, screen, view: editor.flushPendingView(), ids: [], matrices: {}, box: emptyBox, originSelection: s.selection }
      beginDragTrace(drag.current, e)
      if (!rightClickPan) setPanning(true)
      editor.hoverLayer(null, 'canvas')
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
        if (stroke && stroke.paint.kind === 'solid' && isFreehandColor(stroke.paint.color)) {
          const width = Math.max(0.5, Math.min(200, stroke.width))
          const color = stroke.paint.color
          if (tool === 'pencil' && uiMode === 'sketch') {
            editor.set({ pencil: { ...s.pencil, width, color, cap: stroke.cap, join: stroke.join } })
            editor.notify('已取样描边颜色、宽度、端点与连接')
          } else {
            editor.set({ [tool]: { ...s[tool], width, color } })
            editor.notify('已取样描边颜色与宽度')
          }
        } else editor.notify('请点击带有纯色描边的图层取样')
        releaseCapture()
        return
      }
      const rect = host.current!.getBoundingClientRect(),
        view = { ...displayViewRef.current }
      const map = (event: { clientX: number; clientY: number }) =>
        screenToWorld(view, { x: event.clientX - rect.left, y: event.clientY - rect.top })
      const input = new PencilInput(e.pointerId, s[tool].pressure)
      input.append([e.nativeEvent], map)
      editor.begin(freehandToolActionLabel(tool))
      const settings = tool === 'brush' && uiMode === 'figma' ? { ...s[tool] } : brushPreviewSettings({ ...s[tool] })
      // Sample stretch ink on the fitted guide while the pointer is down.
      // Tape's noise effect and managed pixels still need the kernel.
      const localPreview = !s.doc.colorManagement && !s.pixelPreview && !outlines && !animation &&
        !isLiveAnimationActive(editor) && tool !== 'washi-tape'
      pencil.current = {
        actionToken: actionTrace.begin(CanvasAction.create, ActionSource.pointer, { routeSupported: true, geometrySupported: false }),
        actionRevision: s.version, input, map, id: uid(), settings, tool, uiMode, localPreview,
        zoom: view.zoom, pointerType: e.pointerType || '', session: editor.sessionGeneration, page: s.page,
      }
      pencilFrame.current = requestAnimationFrame(pencilPreviewFrame)
      return
    }
    const resumeOnBlank = resumePenAtBlank(offeredResume, s, p, zoom)
    if ((s.tool === 'pen' || resumeOnBlank) && !space.current && e.button === 0 && !kind) {
      if (resumeOnBlank) editor.set({ tool: 'pen' })
      let draft = penRef.current ?? resumeOnBlank
      if (draft?.closed) {
        finishPen('select')
        releaseCapture()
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
        else if (source) editor.update([draft.id], n => Object.assign(n, pointNetworkPatch(n, placed.draft.network)), '删除并愈合节点')
        penRef.current = null
        setPen(null)
        pendingEditsChanged(editor)
        releaseCapture()
        return
      }
      const next: Pen = recordPenStep(draft, { ...draft, ...placed.draft })
      setPen(next)
      penRef.current = next
      pendingEditsChanged(editor)
      if (!placed.dragVertex) {
        if (next.closed) finishPen('select')
        releaseCapture()
        return
      }
      drag.current = {
        pointerId: e.pointerId, pointerButton: pointerButtonFromEvent(e.button),
        session: editor.sessionGeneration, page: s.page,
        kind: 'vertex',
        start: local,
        screen,
        view: capturedView,
        ids: [],
        matrices: {},
        box: emptyBox,
        vertex: placed.dragVertex,
        // Space pressed mid-gesture translates the anchor by whole pointer
        // deltas; the last local sample is the delta origin.
        pointer: local,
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
        releaseCapture()
        return
      }
      if (target.network) {
        editor.notify('矢量图层请先转换为矩形图片后再裁切')
        releaseCapture()
        return
      }
      drag.current = {
        pointerId: e.pointerId, pointerButton: pointerButtonFromEvent(e.button),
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
    if (e.button === 0 && !space.current && !kind && s.tool === 'width') {
      const widthDrag = startCanvasWidthToolDrag({ editor, p, screen, pointerId: e.pointerId, capturedView, selectionBox, hitId: displayedHoverHit(p, true) })
      if (widthDrag) { drag.current = widthDrag; beginDragTrace(drag.current, e); return }
      if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId)
      return
    }
    let dragKind = kind === 'resize' && s.tool === 'scale' ? 'scale' as const : kind || 'move',
      ids = editor.topSelection(true)
    const moveFromAnywhere = !kind && uiMode === 'sketch' && shortcutPlatform() === 'mac' &&
      s.tool === 'select' && e.altKey && e.metaKey && ids.length > 0 && selected.length > 0 && !selectionFeedback.readOnly
    let clickSelection: string[] | null = null
    let alignmentReferenceClick: string | undefined
    let frameTitleHitId: string | undefined
    let containerMarquee = false
    let containerMarqueeHit: string | null = null
    let marqueeFrameScope: string | undefined
    let vectorMarquee = false
    if (e.button === 1 || space.current || s.tool === 'hand') { dragKind = 'pan'; setPanning(true); editor.hoverLayer(null, 'canvas') }
    else if (kind === 'marquee') {
      ids = []
      if (s.tool === 'marquee') {
        const pick = getDisplayedIndex()
        if (!pick) return
        const title = frameTitleHit(s.doc, s.page, frameTitleTargetId(target))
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
    } else if (!kind && s.tool === 'vector' && s.selection.some(id => isVectorEditableNode(s.doc.nodes[id])) &&
        (vectorMarqueeHeld.current || !displayedHoverHit(p, true))) {
      dragKind = 'marquee'; ids = []; vectorMarquee = true; setRubber({ ...p, width: 0, height: 0 })
    } else if (!kind && !moveFromAnywhere) {
      const titleId = ['select','multiselect','scale'].includes(s.tool)
        ? frameTitleTargetId(target) : null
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
      const insideSelectionChrome = pointInContours(p, [selectionChromeCorners])
      const intentOptions = { inside: insideSelectionChrome, deep: deepChord, additive: e.shiftKey || s.tool === 'multiselect', readOnly: selectionFeedback.readOnly || !['select', 'scale'].includes(s.tool), hitBehind: selectedHitBehind(getDisplayedIndex()?.entries, selectedNode?.id, hit), paintedHit: uiMode === 'sketch' && !insideSelectionChrome && !!selectedNode && !!hit && hit !== selectedNode.id && !['group', 'frame', 'section', 'slice'].includes(selectedNode.kind) && kernelHitWorld(selectedNode, p, selected.find(entry => entry.id === selectedNode.id)?.matrix ?? worldMatrix(s.doc, selectedNode.id, editor.parentMap(s.doc)), capturedView.zoom, 0) }
      const hitNode = hit ? s.doc.nodes[hit] : null
      const sectionIntent = uiMode === 'sketch' && selectedNode?.kind === 'section'
      const groupIntent = sectionIntent
        ? !title && !hit && intentOptions.inside && !intentOptions.readOnly && !deepChord &&
            !intentOptions.additive && !sectionFillsView(selectedNode.id)
          ? { selection: [selectedNode.id], clickSelection: [] } : null
        : selectedOwnedDragIntent(selectedNode, hit, hitNode?.kind ?? null, selectionChromeCorners, p, capturedView.zoom, intentOptions) ||
        selectedGroupDragIntent(selectedNode, hit, intentOptions) ||
        selectedChildDragIntent(selectedNode, hit, selected.find(entry => entry.id === selectedNode?.id)?.ancestors || [], intentOptions)
      const containerHit=hit&&selected.length>1&&selected.every(entry=>entry.ancestors.includes(hit))
      const insideUnion = sharedOutline ? pointInContours(p, [selectionCorners]) : contains(selectionBox, p)
      const gap = (!hit||containerHit) && ids.length>1 && !e.metaKey && !e.ctrlKey && ['select','scale'].includes(s.tool) && insideUnion
      // An unselected top-level Figma frame's empty fill is a selection
      // background: dragging it selects its children instead of moving the
      // board. Once the frame itself is selected, the same drag moves it.
      const frameBackgroundMarquee = !groupIntent && !gap && !title && !deepChord && (uiMode === 'figma' || uiMode === 'sketch') &&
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
      // Sketch makes a clicked member the alignment reference; Figma narrows on release.
      if (uiMode === 'sketch' && s.tool === 'select' && ids.length > 1 &&
          clickSelection?.length === 1 && clickSelection[0] === hit && ids.includes(clickSelection[0]) &&
          !selectionFeedback.readOnly && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey)
        alignmentReferenceClick = clickSelection[0]
      if (hit || groupIntent || (gap&&!e.shiftKey)) {
        ids = editor.topSelection(true)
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
    const sourceDocument = editor.state.doc, sourceParents = editor.parentMap(sourceDocument)
    if (['move', 'resize', 'scale', 'rotate'].includes(dragKind) && (!ids.length || editor.selectionSplitsLocked() || (ids.some(id => isEffectivelyLocked(sourceDocument, id, sourceParents)) && !ids.every(id => isEffectivelyLocked(sourceDocument, id, sourceParents))) || dragKind === 'move' && lockedFlowMove(sourceDocument, ids, sourceParents))) {
      if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId)
      return
    }
    const sourceEntries=sourceDocument===state.doc?entries:scene(sourceDocument,s.page)
    const matrices = Object.fromEntries(ids.map((id) => [id, worldMatrix(sourceDocument, id,sourceParents)]))
    const insertSetup = dragKind === 'insert' && nodeId && edgeId && matrices[nodeId] && s.doc.nodes[nodeId]
      ? beginVectorEdgeInsert(s.doc.nodes[nodeId], edgeId, apply(inverse(matrices[nodeId]), p), uiMode === 'sketch')
      : null
    const currentBox = ids.length === 0 ? emptyBox
      : sourceEntries === entries
        ? unionBounds(ids.map(id => currentScene.entry(id)?.bounds).filter((b): b is Bounds => !!b))
        : (() => {
            const selectedIds = new Set(ids)
            return unionBounds(sourceEntries.filter((v) => selectedIds.has(v.id)).map((v) => v.bounds))
          })()
    const hotspotTarget = dragKind === 'create' && s.tool === 'hotspot' ? displayedHit(p, true) : null
    const hotspotBounds = hotspotTarget ? currentScene.entry(hotspotTarget)?.bounds : undefined
    const singleResizeKind = dragKind === 'resize' && ids.length === 1 ? sourceDocument.nodes[ids[0]]?.kind : undefined
    const explicitCrop = (s.frameCrop && ids.length === 1 && ids[0] === s.frameCrop &&
      (dragKind === 'resize' || dragKind === 'move')) || singleResizeKind === 'section'
    // Figma and Sketch both crop a frame with Cmd/Ctrl while resizing on every
    // platform; sections always keep direct children at their world coordinates.
    const commandCrop = singleResizeKind === 'frame' || singleResizeKind === 'section'
    const croppable = explicitCrop || commandCrop ? editableFrameCrop(editor) : undefined
    const orientDrag = ['resize', 'scale', 'rotate'].includes(dragKind)
    const dragIds = orientDrag && ids.length === selected.length ? new Set(ids) : undefined
    const sameSelection = dragIds && selected.every(entry => dragIds.has(entry.id))
    const dragBasis = sameSelection && ids.length === 1 && canOrient ? matrices[ids[0]]
      : sameSelection && ids.length > 1 && sharedOutline ? sharedOutline.basis : undefined
    const dragLocal = sameSelection && ids.length === 1 && canOrient ? localSelection || undefined
      : sameSelection && ids.length > 1 && sharedOutline ? sharedOutline.box : undefined
    drag.current = {
      pointerId: e.pointerId, pointerButton: pointerButtonFromEvent(e.button),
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
      node: nodeId ? { ...structuredClone(s.doc.nodes[nodeId]), ...(['vertex', 'handle', 'insert'].includes(dragKind) ? { network: editablePointNetwork(s.doc.nodes[nodeId], uiMode === 'sketch') } : {}) } : undefined,
      ...(insertSetup ? { insertSplit: insertSetup.network, insertNetwork: insertSetup.network, insertVertex: insertSetup.vertexId } : {}),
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
        vectorMarquee, vertexOrigin: vectorMarquee ? [...(s.editingVertices?.length ? s.editingVertices : s.editingVertex ? [s.editingVertex] : [])] : undefined,
      } : {}),
      originSelection: [...s.selection],
      clickSelection, moved: false, lastSpace: space.current,
      ...(dragKind === 'rotate' ? { rotateHotspotClickThrough: !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey } : {}),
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
      if (cursor && host.current?.style) {
        drag.current.gestureCursor = cursor
        host.current.style.cursor = cursor
        // Option is not a duplicate gesture on a transform handle.
        host.current.classList?.remove('canvas-alt-duplicate')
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
    if (['move', 'resize', 'scale', 'rotate', 'vertex', 'handle', 'insert', 'bend'].includes(dragKind))
      editor.begin(
        {
          move: '移动图层',
          resize: drag.current.cropFrame && drag.current.sourceDocument?.nodes[drag.current.cropFrame]?.kind !== 'section' ? '裁切画框' : '缩放图层',
          scale: '等比缩放图层',
          rotate: '旋转图层',
          vertex: '移动矢量节点',
          handle: '调整贝塞尔曲线',
          insert: '插入矢量节点',
          bend: '弯折路径线段',
        }[dragKind as 'move'],
        dragKind === 'move' ? drag.current.originSelection : undefined,
      )
    previewVectorInsertStart(editor, drag.current, nodeId)
    setVectorStartSelection(editor, kind, vertex, drag.current?.vertices, nodeId, edgeId, control)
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
    gesture.spatial = { handle, plane: spatialPlane, pivot: spatialPivot,
      zRotation: handle === 'rotateZ' ? beginSpatialZRotation(spatialPivot, gesture.start, gesture.view.zoom) : undefined }
    editor.begin(handle === 'origin' ? '移动 3D 原点' : '旋转 3D 图层')
  }
  function startPerspectiveGesture(event: React.PointerEvent<SVGGElement>) {
    if (space.current || editor.state.tool === 'hand' || event.button !== 0) return
    event.stopPropagation()
    if (editor.interactionActive || !spatialId || !shownSpatialDocument || !perspectiveFrame ||
        editor.state.doc !== shownSpatialDocument || !commitPendingEdits(editor) || editor.state.doc !== shownSpatialDocument) return
    start(event, 'parameter', undefined, spatialId)
    const gesture = drag.current
    if (gesture?.kind !== 'parameter' || gesture.node?.id !== spatialId) return
    gesture.perspective = perspectiveGestureState(perspectiveFrame, gesture.start)
    editor.begin('移动透视灭点')
  }
  /** The pointer-captured host paints the gesture cursor, not the SVG handle
   * that the capture retargeted away from. */
  function publishGestureCursor(d: Drag, transform: Matrix, p: Point) {
    if (!['rotate', 'resize', 'scale'].includes(d.kind)) return
    const cursor = resizeTransformCursor(d, transform, p)
    if (cursor === d.gestureCursor) return
    d.gestureCursor = cursor
    if (host.current?.style) host.current.style.cursor = cursor
  }
  function ensureGuideIndex(d: Drag) {
    const spacing = d.kind === 'move' || d.kind === 'resize' || d.kind === 'scale', peerOnly = uiMode === 'sketch'
    const layoutGuides = canvasLayoutGuidesVisible(editor, uiMode)
    if (!guideIndex.current || guideIndex.current.drag !== d ||
        guideIndex.current.rulers !== editor.state.rulers || guideIndex.current.ids !== d.ids ||
        guideIndex.current.spacing !== spacing || guideIndex.current.peerOnly !== peerOnly ||
        guideIndex.current.layoutGuides !== layoutGuides) {
      releaseGuideIndex()
      guideIndex.current = { drag: d, ...createCanvasGuideIndex(editor, entries, d, uiMode) }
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
      if (snapLocal) matrix = snapLocalClockwise(parent, worldStart, matrix, center, single)
      const samples = d.ids.flatMap(id => {
        const owner = d.parentMatrices?.[id], base = d.matrices[id]
        const sample = owner && base ? panelRotationDragSample(id, owner, base, matrix, uiMode) : null
        return sample ? [sample] : []
      })
      const shared = (key: 'clockwise' | 'panel') => samples.length === d.ids.length &&
        samples.every(sample => Math.abs(sample[key] - samples[0][key]) < 1e-4) ? samples[0][key] : undefined
      const cwDegrees = shared('clockwise') ?? rotation.degrees
      return { matrix, guides: {}, degrees: shared('panel') ?? panelRotationAfterDrag(cwDegrees, uiMode, matrix, parent, worldStart, single) }
    }
    if (d.kind === 'resize' || d.kind === 'scale') {
      const args = resizeGestureArgs(editor, d, e, p)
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
        document: paperDocument(source, state.page, paper), pageId: state.page, ids: d.ids, entries: listed,
      })
      if (!plan) {
        d.rotationCompositePlan = null
        return false
      }
      d.rotationCompositePlan = plan
    }
    let layer = gestureFollow.current
    if (!layer) {
      const sourceById = d.ids.length > 1 && listed !== entries ? new Map(listed.map(entry => [entry.id, entry])) : undefined
      const memberCorners = d.ids.length > 1
        ? d.ids.flatMap(id => {
          const entry = (sourceById ?? entryById).get(id)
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
        corners: selectionChromeCorners,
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
    const source = d.sourceDocument || state.doc, held = gestureFollow.current
    const presentedRotationSource = rotationPresentationMatchesSource(presentedSignal.getSnapshot().frame, source, editor.sessionGeneration, state.page)
    if (held?.rotatable && !held.rotationSource && gestureFollowCoversIds(held, d.ids)) { held.reclaim?.(); held.place(matrix, screen, degrees); return }
    if (held?.holding) {
      if (held.rotationSource && gestureFollowCoversIds(held, d.ids)) held.reclaim?.()
      else { if (!presentedRotationSource && gestureFollowCoversIds(held, d.ids)) return; dropGestureFollow() }
    }
    if (!presentedRotationSource && !(gestureFollow.current?.rotationSource && gestureFollowCoversIds(gestureFollow.current, d.ids))) { d.rotationSourceRejected = true; d.rotationCompositePlan = null; return }
    const trySource = !d.rotationSourceRejected && d.ids.length === 1
    if (trySource) {
      const id = d.ids[0]
      const node = source.nodes[id]
      const world = d.matrices[id]
      const documentSpace = source.colorManagement?.documentSpace ?? 'srgb'
      const candidateBox = rotationSourceCandidateBox(
        node, world, documentSpace, sketchSquareGrid, state.checkerboard, state.pixelPreview !== 0,
      )
      const page = paperDocument(source, state.page, paper).pages.find(item => item.id === state.page)
      if (!candidateBox || !node || !world || !page) {
        d.rotationSourceRejected = true
      } else {
        const center = d.rotationCenter || { x: d.box.x + d.box.width / 2, y: d.box.y + d.box.height / 2 }
        let ancestors = d.rotationSourceAncestors
        let others = d.rotationSourceOthers
        if (!ancestors || !others) {
          const listed = d.sourceEntries || entries
          const collected = collectRotationGestureObstacles(
            source.nodes, listed, d.ids, candidateBox, center, listed === entries ? entryById : undefined,
          )
          if (!collected) d.rotationSourceRejected = true
          else {
            ancestors = d.rotationSourceAncestors = collected.ancestors
            others = d.rotationSourceOthers = collected.others
          }
        }
        if (!d.rotationSourceRejected && ancestors && others) {
          const parent = ancestors.at(-1)?.node ?? null
          if (d.rotationGesturePlan === undefined) {
            d.rotationGesturePlan = prepareRotationGesturePlan({
              node, world, others, center, degrees: 0, pageBackground: page.background, parent, ancestors,
              nodes: source.nodes, documentSpace, grid: sketchSquareGrid, checkerboard: state.checkerboard,
              pixelPreview: state.pixelPreview !== 0,
            })
          }
          const plan = d.rotationGesturePlan?.plan(degrees ?? 0) ?? null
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
                corners: selectionChromeCorners, drawSelection: true, selectionColor,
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
        !source.colorManagement && !sketchSquareGrid && !state.checkerboard && !state.pixelPreview
      const plan = ready ? groupDragPreviewPlan(source, state.page, d.ids, listed) : null
      if (!ready || !plan || !groupDragFits(plan, matrix, margin) || !host.current) {
        d.groupFollow = null
        if (host.current) host.current.dataset.groupDragReject = !ready ? 'frame' : 'plan'
        return false
      }
      const mounted = mountGroupDragPreview(host.current, {
        plan, view: d.view, corners: selectionChromeCorners, drawSelection: uiMode !== 'sketch', selectionColor, ids: d.ids,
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
    if (d.kind === 'rotate') {
      // A page-level frame is a composition of its children, not an opaque
      // leaf. Its captured tile certifies only the pixels that existed when
      // the gesture began: a platform whose compositor does not replay the
      // tile's new transform leaves the frame itself upright while the
      // selection polygon follows. Keep the CPU vector presentation
      // authoritative during the whole gesture so the painted scene carries
      // the same published transform the inspector and release commit use.
      const source = d.sourceDocument || state.doc
      const node = d.ids.length === 1 ? source.nodes[d.ids[0]] : undefined
      if (uiMode === 'figma' && !gpuPreviewAvailable && vectorPreviewSupported &&
          node?.kind === 'frame' && node.children.length > 0) {
        dropGestureFollow()
        return
      }
      placeRotationSource(d, matrix, screen, degrees)
      return
    }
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
        !sketchSquareGrid && !state.checkerboard && !state.pixelPreview && frame && !frame.preview &&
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
            box: visible, view: d.view, corners: selectionChromeCorners, hole: 'border',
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
        box: fitted, view:d.view, corners:selectionChromeCorners,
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
    if (!drag.current && !pencil.current && !utility.active() && typeof Element !== 'undefined' && e.target instanceof Element &&
      (!host.current?.contains(e.target) || e.target.closest(canvasChromeSelector))) {
      hoverPoint.current = null; editor.pointerLocation = null; editor.pointerScreen = null; editor.hoverLayer(null, 'canvas'); return
    }
    const pointerScreen = screenPoint(e)
    // Frame titles are authored chrome, not node geometry; hit the owning
    // frame directly so the title lights up and the hover outline tracks it.
    const titleId = typeof Element !== 'undefined' && e.target instanceof Element ? frameTitleTargetId(e.target) : null
    if (titleId && !drag.current && !pencil.current && !pendingSourceDrag.current && !utility.active()) {
      const title = frameTitleHit(state.doc, state.page, titleId)
      if (title) {
        hoverPoint.current = { x: e.clientX, y: e.clientY }
        editor.pointerScreen = pointerScreen
        editor.pointerLocation = screenToWorld(displayViewRef.current, pointerScreen)
        editor.hoverLayer(title, 'canvas', true)
        return
      }
    }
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
    if (drag.current?.ownerButtonReleased) return; if (drag.current) noteDragPointerButtons(drag.current, e.buttons ?? 0)
    const p = drag.current && drag.current.kind !== 'pan' ? screenToWorld(drag.current.view, pointerScreen) : pointerWorld
    hoverPoint.current = { x: e.clientX, y: e.clientY }
    cursorPoint.current = p
    // Plain hover is represented by the editor's stable hit id. Only tools
    // that draw a pointer-position overlay need a React coordinate update.
    // Rotation used to republish the whole canvas on every sample so the degree
    // label could move. The follow layer writes that label directly.
    if (!gestureFollow.current && (penRef.current || resume.draft || editor.state.tool === 'pen' || editor.state.tool === 'eraser' || drag.current?.kind === 'rotate' || (uiMode === 'sketch' && !drag.current && isSketchCreationHoverTool(editor.state.tool)) || e.altKey && (editor.state.tool === 'select' || editor.state.tool === 'vector')))
      setCursor(previous => previous?.x === p.x && previous.y === p.y ? previous : p)
    if (editor.state.tool === 'pen' || penRef.current || resume.draft) rememberPenKeys(e.shiftKey, e.altKey)
    const d = drag.current
    if (!d) {
      const deep = deepSelectChord(e, shortcutPlatform())
      const text = e.altKey && e.ctrlKey && !e.getModifierState('AltGraph')
      setMeasureKeys(previous=>previous.alt===e.altKey&&previous.deep===deep&&previous.text===text?previous:{alt:e.altKey,deep,text})
      if (frameHoverActive() && performance.now() >= navigationUntil.current) {
        editor.hoverLayer(frameHover(p, pointerScreen), 'canvas')
        return
      }
      editor.hoverLayer(performance.now() >= navigationUntil.current && !textEdit && !space.current && HOVER_TOOLS.has(editor.state.tool)
        // Inspect and vector edit use the leaf. Design selection follows the
        // click unless Command or Ctrl is held.
        ? selectedHandleHover(p) ?? retainSmartHandleHover(displayedHoverHit(p, deep || editor.state.tool === 'vector' || (devInspect && editor.state.tool === 'select') || editor.state.tool === 'comments' || editor.state.tool === 'annotate', false, true), p) : null, 'canvas')
      return
    }
    d.lastInput = e
    d.lastScreen = pointerScreen
    d.lastModifiers = { shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey }; d.lastSpace = space.current
    d.sampledMovement ||= d.lastScreen.x !== d.screen.x || d.lastScreen.y !== d.screen.y
    edgeAutoScroll.current.sync(EDGE_SCROLL_DRAG_KINDS.has(d.kind) && (d.kind !== 'move' && d.kind !== 'marquee' || !!d.moved || dragThresholdPassed(d.screen, pointerScreen, !!d.moved)) && !!edgeAutoScrollDelta(pointerScreen, size))
    if (d.actionToken) actionTrace.sample(d.actionToken, { inputSamples: d.actionSamples = (d.actionSamples || 0) + 1, motionObserved: !!d.sampledMovement, modifiers: modifierBits(e) })
    const commandCropFrame = (shortcutPlatform() === 'mac' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) ? d.commandCropFrame : undefined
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
        const { handle, plane, pivot, zRotation } = d.spatial
        if (handle !== 'rotateZ' && p.x === d.start.x && p.y === d.start.y) { editor.preview({}); return }
        const pose = spatialPoseAfterDrag(d.node.spatial.pose, handle, plane, pivot, d.start, p, d.view.zoom, e.shiftKey, zRotation)
        if (pose) editor.preview({ [d.node.id]: { spatial: { ...d.node.spatial, pose } } })
        return
      }
      if (d.perspective && d.node.spatial?.perspective) {
        const spatial = perspectiveDragSpatial(d.node, d.perspective, d.start, p, e.shiftKey)
        editor.preview(spatial ? { [d.node.id]: { spatial } } : {})
        return
      }
      if (d.parameter === 'lineStart' || d.parameter === 'lineEnd') {
        // Pointer capture retargets the pointer to the host, so keep the
        // endpoint's free-direction cursor for the whole drag.
        if (host.current?.style) host.current.style.cursor = LINE_ENDPOINT_CURSOR
        const patch = lineEndpointDragPatch(d.node, d.matrices[d.node.id],
          d.parameter === 'lineStart' ? 'start' : 'end', p, e.shiftKey)
        if (patch) editor.preview({ [d.node.id]: patch })
        return
      }
      if (d.parameter?.startsWith('arc')) {
        const local = apply(inverse(d.matrices[d.node.id]), p)
        const origin = apply(inverse(d.matrices[d.node.id]), d.start)
        const base = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0, ...d.node.arc }
        if (d.parameter === 'arcInner') {
          base.innerRadius = ellipseArcInnerRadius(d.node.width, d.node.height, base, local)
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
        const inverseMatrix = inverse(d.matrices[d.node.id])
        const local = apply(inverseMatrix, p), origin = apply(inverseMatrix, d.start)
        const limit = regularShapeCornerRadiusLimit(d.node.width, d.node.height, d.node.points,
          d.node.kind === 'star' ? 'star' : 'polygon', d.node.innerRadius, d.node.smoothing)
        editor.preview({ [d.node.id]: { cornerRadius: cornerRadiusAfterDrag(d.node.cornerRadius ?? 0, local.y - origin.y, limit) } }); return
      }
      if (d.node.sketchFade && (d.parameter === 'fade-from' || d.parameter === 'fade-to' ||
          d.parameter === 'fade-stop' || d.parameter === 'fade-aspect')) {
        const inv = inverse(d.matrices[d.node.id])
        const at = apply(inv, p), start = apply(inv, d.start)
        const sketchFade = dragFade(d.node.sketchFade, d.node, d.parameter, d.handle ?? 0,
          { x: at.x - start.x, y: at.y - start.y }, e.shiftKey)
        editor.preview({ [d.node.id]: { sketchFade } })
        return
      }
      if (d.parameter === 'rectangleCorner' && d.handle !== undefined) {
        const local = apply(inverse(d.matrices[d.node.id]), p)
        const from = apply(inverse(d.matrices[d.node.id]), d.start)
        const primaryRadii = d.node.booleanOperation ? cornerRadiiAfterDrag(d.node.width, d.node.height, d.node.radii, d.handle as CornerIndex, local, true, from)
          : uiMode === 'sketch' ? sketchRadiiAfterDrag(d.node, d.handle as CornerIndex, local, from, e.metaKey || e.ctrlKey, e.altKey)
          : cornerRadiiAfterDrag(d.node.width, d.node.height, d.node.radii, d.handle as CornerIndex, local, !e.altKey, from)
        const patches: Record<string, Partial<DesignNode>> = { [d.node.id]: { radii: primaryRadii, ...(uiMode !== 'sketch' && d.node.autoCorners ? { autoCorners: undefined } : {}) } }
        if (d.ids.length > 1) {
          const handleIndex = d.handle as CornerIndex
          const delta = primaryRadii[handleIndex] - (d.node.radii[handleIndex] ?? 0)
          const uniform = uiMode === 'sketch' ? !(e.metaKey || e.ctrlKey) : !e.altKey
          for (const peerId of d.ids) {
            if (peerId === d.node.id) continue
            const peer = d.sourceDocument?.nodes[peerId] ?? editor.authoredDocument.nodes[peerId]
            if (!peer || peer.locked || !rectangleCornerTarget(peer) || (uiMode === 'sketch' && peer.autoCorners)) continue
            const limit = maxRectCornerRadius(peer.width, peer.height), detach = uiMode !== 'sketch' && peer.autoCorners ? { autoCorners: undefined } : {}
            if (uniform || peer.booleanOperation || d.node.booleanOperation) {
              const nextVal = Math.max(0, Math.min(limit, primaryRadii[handleIndex]))
              patches[peerId] = { radii: [nextVal, nextVal, nextVal, nextVal], ...detach }
            } else {
              const nextRadii: [number, number, number, number] = [
                peer.radii[0] ?? 0, peer.radii[1] ?? 0, peer.radii[2] ?? 0, peer.radii[3] ?? 0,
              ]
              nextRadii[handleIndex] = Math.max(0, Math.min(limit, nextRadii[handleIndex] + delta))
              patches[peerId] = { radii: nextRadii, ...detach }
            }
          }
        }
        editor.preview(patches); return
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
      if ((d.parameter === 'blurEndpoint' || d.parameter === 'blurStop' || d.parameter === 'blurAspect' || d.parameter === 'zoomBlurCenter') && d.handle !== undefined) {
        const inverseMatrix = inverse(d.matrices[d.node.id])
        const at = apply(inverseMatrix, p), start = apply(inverseMatrix, d.start)
        const effects = structuredClone(d.node.effects)
        if (!dragBlurEffectParameter(effects, d.node.effects, d.handle,
            d.parameter as 'blurEndpoint' | 'blurStop' | 'blurAspect' | 'zoomBlurCenter',
            { blurEndpoint: d.blurEndpoint, blurStop: d.blurStop }, d.node, at,
            at.x - start.x, at.y - start.y, e.shiftKey)) return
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
      if ((d.parameter === 'gradientAngle' || d.parameter === 'gradientStart' || d.parameter === 'gradientCenter' || d.parameter === 'gradientEnd' || d.parameter === 'gradientStop' || d.parameter === 'gradientCross' || d.parameter === 'meshPoint') && d.materialFill !== undefined) {
        const local = apply(inverse(d.matrices[d.node.id]), p)
        const isStroke = d.materialChannel === 'stroke'
        const fills = isStroke ? undefined : structuredClone(d.node.fills)
        const strokes = isStroke ? structuredClone(d.node.strokes) : undefined
        const fill = isStroke ? strokes?.[d.materialFill]?.paint : fills?.[d.materialFill]
        if (fill && (d.parameter === 'gradientStart' || d.parameter === 'gradientCenter' || d.parameter === 'gradientEnd')) {
          const localStart = apply(inverse(d.matrices[d.node.id]), d.start)
          const delta = { x: local.x - localStart.x, y: local.y - localStart.y }
          const handle = d.parameter === 'gradientStart' ? 'start' : d.parameter === 'gradientCenter' ? 'center' : 'end'
          if (e.shiftKey && fill.kind === 'linear' && handle !== 'center') {
            const ends = gradientEndpoints(d.node.width, d.node.height, fill.angle, fill.kind, fill.transform)
            const originalPoint = handle === 'end' ? ends.end : ends.start
            const anchor = handle === 'end' ? ends.start : ends.end
            const locked = lockVectorAngle(anchor, { x: originalPoint.x + delta.x, y: originalPoint.y + delta.y }, 15)
            delta.x = locked.x - originalPoint.x
            delta.y = locked.y - originalPoint.y
          }
          const transform = gradientHandleTransform(fill, d.node.width, d.node.height, handle, delta)
          if (transform) fill.transform = transform
          else delete fill.transform
        }
        if (fill && d.parameter === 'gradientAngle') {
          const center = gradientCenterPoint(d.node.width, d.node.height, fill.transform)
          const relative = {
            x: d.node.width / 2 + (local.x - center.x),
            y: d.node.height / 2 + (local.y - center.y),
          }
          const nextAngle = gradientAngleFromLocal(d.node.width, d.node.height, relative, e.shiftKey, fill.angle, fill.kind)
          const next = setGradientAngle(fill, nextAngle, { width: d.node.width, height: d.node.height })
          fill.angle = next.angle
          if (next.transform) fill.transform = next.transform
          else delete fill.transform
        }
        if (fill && d.parameter === 'gradientCross' && gradientSupportsCrossAxis(fill.kind)) {
          const transform = gradientEllipseTransform(d.node.width, d.node.height, fill.angle,
            gradientCrossRadiusFromLocal(d.node.width, d.node.height, fill.angle, local, fill.transform), fill.transform)
          if (transform) fill.transform = transform
          else delete fill.transform
        }
        if (fill && d.parameter === 'gradientStop' && d.materialStop !== undefined && fill.stops[d.materialStop]) {
          const stop = fill.stops[d.materialStop]
          stop.offset = gradientOffsetAtLocal(
            d.node.width, d.node.height, fill.angle, fill.kind, fill.transform, local,
          )
          fill.stops.sort((a, b) => a.offset - b.offset)
          const current = Math.max(0, fill.stops.indexOf(stop))
          if (d.materialStopCurrent !== current) {
            d.materialStopCurrent = current
            selectGradientCanvasStop(current)
          }
        }
        if (fill?.mesh && d.parameter === 'meshPoint' && d.handle !== undefined && fill.mesh.points[d.handle] && d.node.width > 0 && d.node.height > 0) {
          const nextPt = localToMeshPoint(local, d.node.width, d.node.height, fill.transform)
          fill.mesh.points[d.handle].x = nextPt.x
          fill.mesh.points[d.handle].y = nextPt.y
        }
        const patch: Partial<DesignNode> = isStroke ? { strokes } : { fills }
        editor.preview({ [d.node.id]: d.parameter === 'gradientStop'
          ? reconcileStopPreviewPatch(d.node, isStroke ? 'strokes' : 'fills', d.materialFill, patch)
          : patch }); return
      }
      if (d.parameter === 'points') {
        const inverseMatrix = inverse(d.matrices[d.node.id])
        const local = apply(inverseMatrix, p), origin = apply(inverseMatrix, d.start)
        editor.preview({ [d.node.id]: { points: creationPointCount(d.node.points, Math.round((origin.y - local.y) * d.view.zoom / 12)) } })
      } else {
        const local = apply(inverse(d.matrices[d.node.id]), p)
        editor.preview({ [d.node.id]: { innerRadius: starInnerRadiusAfterDrag(d.node.width, d.node.height, d.node.points, local) } })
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
      if (!e.altKey) point[d.widthSide === 'left' ? 'right' : 'left'] = value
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
      if (space.current) {
        // Figma/Sketch: hold Space while dragging a handle to move the anchor
        // instead. Handles travel rigidly with the point. The pointer delta is
        // accumulated in local units, so rotated/scaled frames stay exact.
        const previous = d.pointer ?? local
        const delta = { x: local.x - previous.x, y: local.y - previous.y }
        d.pointer = local
        if (d.vertex && (delta.x !== 0 || delta.y !== 0)) {
          const moved = translatePenAnchor(pen, d.vertex, delta)
          if (moved !== pen) {
            d.start = { x: d.start.x + delta.x, y: d.start.y + delta.y }
            setPen(moved)
            penRef.current = moved
          }
        }
        rememberPenKeys(e.shiftKey, e.altKey)
        return
      }
      const vertex = pen.network.vertices.find(item => item.id === d.vertex)
      const movedPast = distance(local, d.start) > 2 / zoom
      if (e.shiftKey && vertex) local = apply(inverse(matrix), constrainToAngles(apply(matrix, vertex), p))
      // Releasing Alt inside the same gesture must not re-mirror the handle
      // that Alt just broke.
      if (e.altKey) d.penAltBreak = true
      const next = movedPast ? penHandleMove(pen, d.vertex!, e.shiftKey && vertex ? vertex : d.start, local, e.altKey || !!d.penAltBreak, false, 0) : pen
      d.pointer = local
      if (next !== pen) { setPen(next); penRef.current = next }
      rememberPenKeys(e.shiftKey, e.altKey)
      return
    }
    if (d.kind === 'pan') {
      const now = pointerScreen
      if(d.sourceTap && distance(now,d.screen)>3)d.sourceTap=false
      if (d.rightClickPan) {
        if (!d.moved) {
          if (distance(now, d.screen) < 3) return
          d.moved = true
          setPanning(true)
        }
      }
      // Subtract screen positions first. Adding an absolute pointer coordinate
      // to a fractional camera can discard the sampling phase of a whole-pixel pan.
      const dx = now.x - d.screen.x, dy = now.y - d.screen.y
      const next = { ...d.view, x: d.view.x + dx, y: d.view.y + dy }
      recordNavigationInput(editor, { deltaX: -dx, deltaY: -dy, deltaMode: 0 }, size, next, false)
      scheduleView(next)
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
          else if (!d.vectorMarquee) {
            const deep = d.forcedMarquee || deepSelectChord(e, shortcutPlatform())
            const plan = marqueeReleasePlan({
              sketch: !!d.sketchMarquee, shift: e.shiftKey, alt: e.altKey, deep: !!deep,
              multiselect: d.creationTool === 'multiselect', startedAdditive: !!d.additive,
              passedThreshold: true,
              containByDefault: interfacePreference.getSnapshot().marqueeContainMode === 'contain',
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
    if (d.kind === 'bend' && d.node && d.edge) {
      const transform = inverse(d.matrices[d.node.id])
      const startLocal = apply(transform, d.start), local = apply(transform, p)
      d.bendParameter ??= vectorEdgeBendParameter(d.node, d.edge, startLocal, uiMode === 'sketch') ?? undefined
      if (d.bendParameter === undefined) return
      const patch = vectorEdgeBendPatch(d.node, d.edge, d.bendParameter, startLocal, local, uiMode === 'sketch')
      if (patch) editor.preview({ [d.node.id]: patch })
      return
    }
    if (previewVectorVertexDrag(editor, d, p, pointerScreen, e, uiMode)) return
    const duplicateMove = d.kind === 'move' && !d.moveFromAnywhere && e.altKey
    let transform: Matrix = translate(p.x - d.start.x, p.y - d.start.y)
    let moveGuides: MoveGuides = {}
    if (d.kind !== 'move' && d.kind !== 'resize' && d.kind !== 'scale') clearMoveGuides()
    if (d.kind === 'move') {
      const wasMoved = !!d.moved
      d.moved = dragThresholdPassed(d.screen, pointerScreen, wasMoved)
      if (!wasMoved && d.moved) setActiveTransformKind('move')
      if (d.actionToken) actionTrace.sample(d.actionToken, { thresholdPassed: !!d.moved }); d.autoLayoutDrop = null
      if (!d.moved) return
      if (!d.cropFrame && duplicateMove !== !!d.duplicating) {
        dropGestureFollow(); pendingBoardMove.current = null; retainedMove.current?.restore(); endGpuMove()
        try {
          d.ids = editor.moveDuplication(duplicateMove, d.originalIds || d.ids)
          d.duplicating = duplicateMove
          // Duplication swaps the gesture between original ids and fresh
          // copies in another document. Rebind every source lookup to that
          // owning scene so placement, live geometry and repeat bases agree.
          const sourceDocument = editor.state.doc
          const parents = editor.parentMap(sourceDocument)
          d.sourceDocument = sourceDocument
          d.sourceParents = parents
          d.matrices = Object.fromEntries(d.ids.map(id => [id, worldMatrix(sourceDocument, id, parents)]))
          d.parentMatrices = Object.fromEntries(d.ids.map(id=>[id,worldMatrix(sourceDocument,parents.get(id)!,parents)]))
          d.sizes = Object.fromEntries(d.ids.map(id => {
            const n = sourceDocument.nodes[id]
            return [id, {
              width: n.width,
              height: n.height,
              transform: [...n.transform] as Matrix,
              sizing: n.sizing,
              network: n.network,
            }]
          }))
          d.layoutPointerOrigin = undefined
        } catch (error) {
          const notice = error instanceof SelectionCommandError ? selectionErrorNotice(error.message, interfacePreference.getSnapshot().locale) : String(error)
          editor.notify(notice); editor.cancel(); finishDragTrace(drag.current, ActionOutcome.rejected, ActionReason.validation)
          edgeAutoScroll.current.stop(); clearMoveGuides(); cancelQueuedMove(); clearMouseCaptureRecovery(); flushView(); setActiveTransformKind(null); setStackDrop(null)
          if (d.gestureCursor && host.current?.style) host.current.style.cursor = ''; if (host.current?.hasPointerCapture(d.pointerId)) host.current.releasePointerCapture(d.pointerId)
          drag.current = null; dropGestureFollow(); restoreGpuOverlays(); return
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
      const stackPreview = !space.current && !free && !d.duplicating && d.ids.length === 1 ? editor.stackDropPreview(d.ids, layoutPointer) ?? null : null
      setStackDrop(previous => sameStackDrop(previous, stackPreview) ? previous : stackPreview)
      if (!space.current && !free && !d.duplicating && d.ids.length === 1 && editor.previewLayoutOrder(d.ids[0], layoutPointer)) {
        d.autoLayoutDrop = uiMode === 'figma' ? autoLayoutDropPreview(editor.state.doc, d.ids[0], layoutPointer) : null
        dropGestureFollow(); clearMoveGuides(); return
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
      if (d.kind === 'rotate') d.moved = dragThresholdPassed(d.screen, pointerScreen, !!d.moved); const visual = gestureVisualMatrix(d, e, p, pointerScreen)
      if (!visual) return
      const traced = visual.resizeArgs ?? ((d.kind === 'resize' || d.kind === 'scale') ? resizeGestureArgs(editor, d, e, p) : null)
      transform = traced ? resizeWithTrace(d, ...traced) : visual.matrix
      if (d.kind === 'scale' && traced) {
        const rawFactor = Math.sqrt(Math.abs(transform[0] * transform[3] - transform[1] * transform[2]))
        if (Number.isFinite(rawFactor) && rawFactor > 0) {
          const factor = scaleGestureFactor(traced[0], transform, rawFactor)
          const anchorWorld = apply(traced[0], resizeAnchorPoint(traced[1], traced[4], traced[6]))
          d.scaleFactor = factor; d.scaleAnchorWorld = anchorWorld
          transform = around(anchorWorld, [factor, 0, 0, factor, 0, 0])
        } else { d.scaleFactor = undefined; d.scaleAnchorWorld = undefined }
      }
      if (d.kind === 'resize' || d.kind === 'scale') moveGuides = visual.guides
      if (d.kind === 'rotate') {
        d.moved = dragThresholdPassed(d.screen, pointerScreen, !!d.moved)
        d.rotationDegrees = visual.degrees
      }
      // Keep the direction cursor on the captured host for the whole gesture.
      publishGestureCursor(d, transform, p)
    }
    if (d.kind === 'rotate') publishLiveRotation(editor, d, transform, uiMode)
    if (presented?.computeBackend === 'cpu' && ['move', 'rotate', 'scale', 'resize'].includes(d.kind))
      cpuGestureChrome.current = { session: d.session, page: d.page, selection: [...editor.state.selection] }
    if (!cropFrame && ['move', 'rotate', 'scale', 'resize'].includes(d.kind))
      placeGestureFollow(d, transform, pointerScreen, d.rotationDegrees)
    const parents = d.kind === 'move' && d.sourceParents || editor.parentMap()
    const basePatches = selectionGesturePatches(d, transform, editor.state.doc, parents, e)
    const contentFrameNode = !cropFrame && d.kind === 'resize' && d.ids.length === 1 && d.sourceDocument
      ? d.sourceDocument.nodes[d.ids[0]] : undefined
    const contentFrame = uiMode === 'sketch' && d.sourceDocument && contentFrameNode?.kind === 'frame' &&
      !contentFrameNode.graphic && !contentFrameNode.instance && !contentFrameNode.instanceOrigin &&
      !sketchFrameAdjustsContent(d.sourceDocument, contentFrameNode) ? contentFrameNode.id : undefined
    const patches = cropFrame && d.sourceDocument
      ? frameCropPatches(d.sourceDocument, cropFrame, basePatches[cropFrame])
      : contentFrame && d.sourceDocument && basePatches[contentFrame]
        ? sketchFrameContentPatches(d.sourceDocument, contentFrame, basePatches[contentFrame]) ?? basePatches
        : basePatches
    const placement = d.kind==='move'&&!d.cropFrame?{ids:d.ids,point:d.movePlacementPoint ?? p,
      force:!d.moveFromAnywhere&&deepSelectChord(e,shortcutPlatform()),preserveParent:space.current,
      allowOversize:uiMode==='figma',startPoint:d.moveFromAnywhere?undefined:d.start}:undefined
    const movePreview=placement?editor.canvasMovePreview(patches,placement,uiMode==='figma'):undefined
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
      } else if (d.kind === 'move' && movePreview?.moveTarget && d.sourceDocument) {
        live = remapMovePreviewPatchesForTarget(d.sourceDocument, parents, patches, movePreview.moveTarget)
      }
      publishGeometry(editor, d, live, d.kind === 'scale' ? d.scaleFactor : undefined)
    }
    if (d.actionToken && d.actionBefore) {
      d.actionProposal = actionGeometry(editor.state.doc, d.ids, patches)
      actionTrace.sample(d.actionToken, { proposalChanged: compareActionGeometry(d.actionBefore, d.actionProposal) === 2 })
    }
    const retainsParents = !placement || movePreview!.retainsParents
    const deferReparent = isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_DEFER_DRAG_REPARENT') &&
      d.kind === 'move' && !d.cropFrame && !d.duplicating && !duplicateMove &&
      !placement?.force && editor.state.doc === d.sourceDocument &&
      !!gpuMove.current && !gpuMove.current.previewFailure?.()
    // Independent complete boards can follow the pointer on the compositor.
    // Keep one final authored mutation, using the same snapping/placement math.
    // During rapid cross-frame drags, keep feeding gpuMove in the starting parent
    // and commit the exact drop-target reparenting on release via pendingBoardMove.
    if (!outlines && !d.cropFrame && !needsDocumentRotation(d.kind, d.ids.length) &&
        (d.kind === 'move' && (retainsParents || deferReparent) && !d.duplicating && !duplicateMove ||
        d.kind === 'rotate' || d.kind === 'scale') && patches) {
      // Own paint is already on the pointer. A native capture here would
      // convert, upload and redraw the same image on every sample.
      if (d.kind === 'rotate' && gestureFollow.current && !gestureFollow.current.holding) {
        pendingBoardMove.current = [patches, placement]
        return
      }
      const offset = gpuMove.current?.apply(paperDocument(editor.state.doc, editor.state.page, paper), retainsParents ? (movePreview?.patches||patches) : patches, d.actionToken ? actionTrace.token(d.actionToken) : undefined,
        [moveGuides.x,moveGuides.y].filter((guide):guide is SmartGuideSegment=>!!guide), d.kind === 'rotate' ? transform : undefined)
      if (offset) {
        retainedMove.current?.restore()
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
        if (d.kind === 'move' && uiMode === 'figma' && !d.duplicating && !space.current && d.ids.length === 1 && placement && movePreview?.moveTarget) d.autoLayoutDrop = autoLayoutDropPreview(editor.state.doc, d.ids[0], placement.point, movePreview.moveTarget.target)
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
      if (!gestureFollow.current && d.leafFollow) editor.preview(patches, placement)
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
    if (d.kind === 'move' && placement && uiMode === 'figma' && !space.current && !d.duplicating && d.ids.length === 1) d.autoLayoutDrop = autoLayoutDropPreview(editor.state.doc, d.ids[0], placement.point); guidePoses.current.clear()
    guideDocuments.current.set(editor.state.doc, { drag:d, guides:moveGuides })
    if (d.kind === 'resize' || d.kind === 'scale' || (geometryReady && !gpuPreviewAvailable && vectorPreviewSupported)) showMoveGuides(moveGuides)
    restoreGpuOverlays()
    if (host.current && (import.meta.env.DEV || actionTrace.enabled)) host.current.dataset.inputTiming = JSON.stringify(editor.lastPreviewTiming)
  }
  moveCallback.current = move
  endCallback.current = end
  const edgeAutoScroll = useRef(createCanvasEdgeAutoScroll(() => {
    const active = drag.current, delta = active && EDGE_SCROLL_DRAG_KINDS.has(active.kind) && active.lastScreen && active.lastInput ? edgeAutoScrollDelta(active.lastScreen, sizeRef.current) : null
    if (!active || !delta || !active.lastInput) return false
    const nextView = panCameraByDelta(displayViewRef.current, delta), i = active.lastInput
    active.view = nextView; displayViewRef.current = nextView; scheduleView(nextView)
    moveCallback.current({ pointerId: i.pointerId, clientX: i.clientX, clientY: i.clientY, button: i.button, buttons: i.buttons, pointerType: i.pointerType, shiftKey: i.shiftKey, altKey: i.altKey, ctrlKey: i.ctrlKey, metaKey: i.metaKey } as React.PointerEvent); return true
  }))
  useEffect(() => () => edgeAutoScroll.current.stop(), [])
  function cancelCapturedDrag(draft: Drag, reason: ActionReasonCode) {
    clearMouseCaptureRecovery(); edgeAutoScroll.current.stop(); desktopPet.stopNavigation(); cancelQueuedMove()
    if (draft.kind === 'pivot' && draft.originalPivot) setOrigin(draft.originalPivot)
    flushView()
    editor.cancel()
    finishDragTrace(draft, ActionOutcome.cancelled, reason)
    if (draft.gestureCursor && host.current?.style) host.current.style.cursor = ''
    drag.current = null
    dropGestureFollow()
    restoreGpuOverlays()
    setActiveTransformKind(null)
    setPanning(false); setShapePreview(null); setHeldCreation(null); setRubber(null); clearMoveGuides(); setStackDrop(null)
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
    const pressedButtons = dragPointerButtonMask(draft), releaseButton = dragButtonOwner(draft)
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
        const n = draft.tool === 'pencil' && draft.uiMode === 'figma' && !draft.input.moved ? null : freehandNode(draft.id, draft.input.samples, draft.settings, draft.zoom, draft.tool, draft.uiMode, locale)
        cancelPencil(false)
        if (n && n.opacity > 0) {
          if (draft.localPreview && preflightSurfaceEligible.current && !editor.interactionActive && prepareStroke.current) {
            const geometry = stretchPreparationInput(n)
            if (geometry) prepareStroke.current(geometry)
          }
          editor.addFreehand(n, draft.tool)
          if (draft.localPreview && editor.state.doc.nodes[n.id]) {
            freehandPreview.current?.commit(editor.state.doc.nodes[n.id])
            notifyDocumentCommit('edit')
          }
        }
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
    const ownerButton = dragButtonOwner(d), buttons = e.buttons ?? 0; if (e.button !== ownerButton && (buttons & dragPointerButtonMask(d)) !== 0) return
    clearMouseCaptureRecovery()
    if (d.session !== editor.sessionGeneration || d.page !== editor.state.page) {
      cancelQueuedMove(); if (d.gestureCursor && host.current?.style) host.current.style.cursor = ''; drag.current = null; pendingBoardMove.current = null
      dropGestureFollow(); restoreGpuOverlays(); retainedMove.current?.restore(); setPanning(false); setRubber(null); clearMoveGuides()
      if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId)
      return
    }
    cancelQueuedMove()
    const release = d.ownerButtonReleased ? (d.lastScreen || d.screen) : screenPoint(e), last = d.lastScreen || d.screen, modifiers = d.lastModifiers
    const suppressReleaseRepaint = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && d.kind === 'move' && !!d.moved
    if (suppressReleaseRepaint) gpuMove.current?.setReleasingForCommit?.(true)
    let committedPointerEdit = false
    try {
    measureCpuStage(CpuStage.releaseFlush, () => {
      // Every gesture must consume the release position when a final move was
      // coalesced or absent. A no-motion handle click must remain a no-op.
      const changedModifiers = !d.ownerButtonReleased && ((modifiers && (modifiers.shift !== e.shiftKey || modifiers.alt !== e.altKey ||
        modifiers.ctrl !== e.ctrlKey || modifiers.meta !== e.metaKey)) || d.kind === 'move' && (!!d.lastSpace) !== space.current)
      const skipUnchangedMove = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
        d.kind === 'move' && !!d.moved && release.x === last.x && release.y === last.y && !changedModifiers
      if (d.kind !== 'create' && !d.ownerButtonReleased && !skipUnchangedMove && (d.kind === 'move' || release.x !== last.x || release.y !== last.y ||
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
          publishGeometry(editor, d, baked)
        } catch (error) {
          editor.notify(error instanceof Error ? error.message : String(error)); editor.cancel() // #5833: never commit the illegal similarity preview
        }
      }
    })
    if (d.actionToken && d.actionBefore) d.actionResolved = actionGeometry(editor.state.doc, d.ids)
    // Coalesced camera writes land synchronously before the gesture unwinds.
    flushView()
    if(d.sourceTap && distance(release,d.screen)<=3)onSelectSourcePoint?.(screenToWorld(d.view,release))
    if (d.gestureCursor && host.current?.style) host.current.style.cursor = ''
    drag.current = null
    setActiveTransformKind(null); setStackDrop(null)
    setPanning(false)
    if (host.current?.hasPointerCapture(e.pointerId))
      host.current.releasePointerCapture(e.pointerId)
    if (d.rightClickPan || d.secondaryRight || e.button === 2) { suppressContextMenuUntil.current = performance.now() + 250; allowRightClickMenu.current = false }
    if (penRef.current && d.kind === 'vertex' && !d.node) {
      finishDragTrace(d, ActionOutcome.observed, ActionReason.unobserved)
      if (penRef.current.closed) finishPen('select')
      return
    }
    if (d.kind === 'pan' && d.rightClickPan) {
      finishDragTrace(d, ActionOutcome.observed, ActionReason.none)
      if (!d.moved && host.current) {
        allowRightClickMenu.current = true
        const targetEl = e.target instanceof Element && host.current.contains(e.target) ? e.target : host.current
        targetEl.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true,
          clientX: e.clientX, clientY: e.clientY,
          metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey,
        }))
        allowRightClickMenu.current = false
      }
      return
    }
    if (d.kind === 'create') {
      creationPointer(d, screenToWorld(d.view, release))
      d.screenDistance = Math.max(d.screenDistance || 0, distance(release, d.screen))
      const n = updateCreation(d, { shift: e.shiftKey, alt: e.altKey }, true)!
      if (d.creationTool === 'graphic') n.name = locale === 'en' ? 'Graphic' : '图形'
      // A preset tool may name its layer before the drag (Triangle, Rounded
      // Rectangle); only replace the generated kind name with the locale form.
      else if (isDefaultNodeName(n.kind, n.name)) n.name = defaultNodeName(n.kind, locale)
      // The text tool opens an empty editing surface. A placeholder would commit as a visible ghost when Escape cancels the edit.
      if (d.creationTool === 'text') n.text = ''
      editor.cancel()
      if (d.session !== editor.sessionGeneration || d.page !== editor.state.page) {
        setShapePreview(null)
        finishDragTrace(d, ActionOutcome.cancelled, ActionReason.staleSession)
        return
      }
      if (uiMode === 'sketch' && d.creationTool === 'hotspot' && d.creationClick) {
        const hit = displayedHit(d.start, true)
        if (hit && !['section', 'slice'].includes(editor.state.doc.nodes[hit]?.kind)) {
          setShapePreview(null); setRubber(null); editor.set({ tool: 'select', selection: [hit], sketchWire: true })
          finishDragTrace(d, ActionOutcome.observed, ActionReason.none); return
        }
      }
      if (d.creationTool === 'slice' && d.creationClick) {
        const hit = displayedHit(d.start, true)
        if (hit && !['section', 'slice'].includes(editor.state.doc.nodes[hit]?.kind) && createSliceFromLayer(editor, hit)) {
          setShapePreview(null); setRubber(null); editor.set({ tool: 'select' })
          finishDragTrace(d, ActionOutcome.observed, ActionReason.none); return
        }
      }
      const source = editor.state.doc
      // Figma's Section tool also wraps every layer enclosed by the drawn box.
      const wrapEnclosed = (d.creationTool === 'section' || (uiMode === 'sketch' && (d.creationTool === 'frame' || d.creationTool === 'graphic'))) &&
        !d.creationClick && !space.current
      const created = editor.change(`创建${n.name}`, document => {
        if (n.kind === 'text') applyRememberedColorVariableToNewText(document, n)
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
          const textClick = d.creationTool === 'text' && d.creationClick
          const placementPoint = sketchDrawnShape || textClick ? d.start : center
          const parent = d.creationClick && d.figmaFrameClick ? d.figmaFrameClick.parent :
            canvasDropFrame(document, page.id, [n.id], placementPoint, e.metaKey || e.ctrlKey, undefined, textClick ? { allowOversize: true } : undefined)
          if (parent) {
            containerId = parent
            page.children.splice(page.children.indexOf(n.id),1)
            document.nodes[parent].children.push(n.id)
            document.nodes[n.id].transform=multiply(inverse(worldMatrix(document,parent)),n.transform)
            if (uiMode === 'sketch' && n.kind === 'frame' && !n.graphic && document.nodes[parent]?.kind === 'frame') applySketchNestedFrameFill(document, n.id, parent)
            const parentLayout = document.nodes[parent].layout
            if (n.kind === 'slice' && parentLayout && parentLayout.mode !== 'none') {
              document.nodes[n.id].sizing = { ...defaultSizing(), ...document.nodes[n.id].sizing, absolute: true }
            }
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
        textCreatedFor.current = n.id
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
      if (d.vectorMarquee) {
        const area = createBox(d.start, screenToWorld(d.view, release), false)
        applyVectorMarqueeRelease(editor, area, { sketch: uiMode === 'sketch', toggle: e.shiftKey, origin: d.vertexOrigin ?? [], passed: dragThresholdPassed(d.screen, release, !!d.moved) })
      } else {
        // A click on empty canvas already applied its selection on pointerdown.
        // Figma only commits a marquee after the same drag threshold as a move.
        const deep = d.forcedMarquee || deepSelectChord(e, shortcutPlatform())
        const plan = marqueeReleasePlan({
          sketch: !!d.sketchMarquee, shift: e.shiftKey, alt: e.altKey, deep: !!deep,
          multiselect: d.creationTool === 'multiselect', startedAdditive: !!d.additive,
          passedThreshold: dragThresholdPassed(d.screen, release, !!d.moved),
          containByDefault: interfacePreference.getSnapshot().marqueeContainMode === 'contain',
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
      }
    } else if(d.kind==='pivot') {
      // The origin is an editing handle, not document geometry or undo state.
    } else if ((d.kind === 'vertex' || d.kind === 'handle' || d.kind === 'bend') &&
        ((release.x === d.screen.x && release.y === d.screen.y) || d.vertexZeroOffset)) {
      // Restoring a derived network can leave optional own-properties with
      // undefined values. The unchanged pointer gesture (or a snap back to its
      // authored pose) owns no authored edit; restore its original snapshot
      // and redo branch instead of committing that representational difference
      // as an empty history entry.
      editor.cancel()
      finishDragTrace(d, ActionOutcome.cancelled, ActionReason.none)
    } else if (d.kind === 'rotate' && d.rotateHotspotClickThrough &&
        !dragThresholdPassed(d.screen, release, !!d.moved) && e.button === 0) {
      // Sketch selects the layer under the pointer; Figma keeps the selection
      // on any hit and only clears it on a blank click.
      editor.cancel()
      finishDragTrace(d, ActionOutcome.cancelled, ActionReason.belowThreshold)
      const behind = displayedHoverHit(screenToWorld(d.view, release))
      if (uiMode === 'sketch') editor.select(behind ? [behind] : []); else if (!behind) editor.select([])
    } else if (d.kind === 'move' && !d.moved) {
      editor.cancel(); setStackDrop(null)
      finishDragTrace(d, ActionOutcome.cancelled, ActionReason.belowThreshold)
      if (uiMode === 'sketch' && d.alignmentReferenceClick) editor.set({
        alignmentReference: editor.state.alignmentReference === d.alignmentReferenceClick
          ? undefined : d.alignmentReferenceClick,
      })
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
    } else if (d.kind === 'insert' && d.node) {
      committedPointerEdit = finishVectorInsertDrag(editor, d)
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
      const deepSelect = !d.moveFromAnywhere && deepSelectChord(e, shortcutPlatform())
      const notice = d.kind === 'move' ? editor.finishCanvasMove(d.movePlacementPoint ?? releaseWorld,
        deepSelect, deepSelect, space.current,
        uiMode === 'figma', d.moveFromAnywhere ? undefined : d.start) : undefined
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
        const node = editor.state.doc.nodes[d.node.id]
        const isStroke = d.materialChannel === 'stroke'
        const paint = isStroke ? node?.strokes?.[d.materialFill]?.paint : node?.fills[d.materialFill]
        const index = d.materialStopCurrent ?? d.materialStop
        if (paint?.stops[index]) setGradientKeyboardTarget({ nodeId: d.node.id, paintId: paint.id,
          index, channel: d.materialChannel ?? 'fill', session: d.session, page: d.page, revision: editor.state.version })
      }
      if(d.kind==='rotate'&&d.rotationCenter&&origin.visible)setOrigin(normalizedPivotPoint(selectionRotationFrame(editor.state.doc, editor.state.page, editor.topSelection(), editor.parentMap()), d.rotationCenter)) // Only the visible custom origin is re-pinned to its world point (#5378)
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
      if (resume.arm(handleTap.current)) setCursor(screenToWorld(d.view, release))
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
    edgeAutoScroll.current.stop()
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
      const resolvedImage = embeddedRasterUri(editor.state.doc, fill.image)
      if (!resolvedImage) throw new Error('缺少文档内嵌图片')
      const natural = !fill.transform && fill.fit !== 'stretch' ? await imageNaturalSize(resolvedImage) : undefined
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
            delete target.tile
          }
        },
        '裁切图片',
      )
    } catch (error) {
      editor.notify(error instanceof Error ? error.message : String(error))
    }
  }
  const { overlays: vectorOverlays, node: vectorNode, vertices: vectorVertices, degrees: vectorDegrees, barNode: vectorBarNode } = useVectorEditState(editor, state, pen, uiMode)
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
          pointerId: pending.pointerId, pointerButton: 0,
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
          pointerId: pending.pointerId, pointerButton: 0,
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
        pointerId: pending.pointerId, pointerButton: 0,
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
  const selectedWidthNode = state.tool === 'width' && state.selection.length === 1 ? state.doc.nodes[state.selection[0]] : null
  const widthNode = selectedWidthNode && !selectionFeedback.readOnly && canEditCanvasWidthStroke(state.doc, selectedWidthNode) ? selectedWidthNode : null
  const safeWidthStroke = widthNode && widthNode.strokes[state.widthStroke] ? state.widthStroke : 0
  useEffect(() => {
    if (state.widthStroke !== 0 && (!widthNode || !widthNode.strokes[state.widthStroke])) {
      editor.set({ widthStroke: 0 })
    }
  }, [state.selection, state.widthStroke, widthNode, editor])
  const widthHandles = useMemo(
    () =>
      widthNode?.strokes[safeWidthStroke]?.widthProfile?.length
        ? kernelStrokeHandles(widthNode, safeWidthStroke)
        : [],
    [widthNode, safeWidthStroke],
  )
  function replayDragModifiers(event: KeyboardEvent) {
    const active = drag.current
    if (!active || active.ownerButtonReleased || !['move', 'resize', 'scale', 'rotate', 'parameter', 'width', 'handle', 'vertex', 'bend', 'zoom', 'marquee'].includes(active.kind)) return false
    // A key can arrive before the first animation frame. Consume that latest
    // owner sample now, so an older queued modifier state cannot overwrite it.
    const input = queuedMove.current?.event || active.lastInput
    if (!input || input.pointerId !== active.pointerId) return false
    cancelQueuedMove()
    move({ pointerId: input.pointerId, clientX: input.clientX, clientY: input.clientY, button: input.button, buttons: input.buttons, pointerType: input.pointerType, shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey } as React.PointerEvent)
    return true
  }
  function startWidth(e: React.PointerEvent, h: StrokeHandle, side: 'left' | 'right') {
    if (!widthNode || !editor.topSelection().includes(widthNode.id) || e.button !== 0 || !e.isPrimary || drag.current || pencil.current) return
    const liveWidthNode = editor.state.doc.nodes[widthNode.id]
    if (!liveWidthNode || !canEditCanvasWidthStroke(editor.state.doc, liveWidthNode)) return
    if (!displayedSnapshot) return
    if (e.ctrlKey && /Mac|iPhone|iPad/.test(navigator.platform)) return
    cancelQueuedMove()
    e.stopPropagation()
    e.preventDefault()
    host.current!.setPointerCapture(e.pointerId)
    const releaseCapture = () => { if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId) }
    actionTrace.event(CanvasAction.grab, ActionSource.pointer, ActionOutcome.observed, ActionReason.none, { modifiers: modifierBits(e) })
    editor.begin('调整描边宽度')
    drag.current = {
      pointerId: e.pointerId, pointerButton: pointerButtonFromEvent(e.button),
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
      const files = Array.from(e.dataTransfer.files)
      const offered = offerLocalPngDrop(editor, files, p, current)
      if (offered && await offered) return
      await importDroppedImages(editor, files, p, maxPixels, current, { dropOntoExisting: e.metaKey })
    } catch (error) {
      if (current()) editor.notify(String(error))
    } finally {
      unsubscribe()
      endComponentDrag()
    }
  }
  const displayedPen = pen ?? resume.draft
  const { penMatrix, penLocalCursor, affordance } = penPresentation(displayedPen, state.doc, cursor, penKeys.shift, penKeys.alt, zoom)
  const textPathNode = useMemo(() => {
    if (state.tool !== 'select' || state.selection.length !== 1 || textEdit || hidePanChrome || ownedDrag) return null
    const candidate = state.doc.nodes[state.selection[0]]
    return candidate && !isEffectivelyLocked(state.doc, candidate.id, editor.parentMap(state.doc)) && candidate.kind === 'text' && candidate.textPath ? candidate : null
  }, [state.tool, state.selection, state.doc, textEdit, hidePanChrome, ownedDrag, editor])
  const startTextPathHandleDrag = (nodeId: string, mode: 'offset' | 'normal', event: React.PointerEvent<SVGElement>) => {
    if (event.button !== 0 || editor.interactionActive || !commitPendingEdits(editor)) return
    const initial = editor.state.doc.nodes[nodeId], binding = initial?.textPath
    if (!binding || isEffectivelyLocked(editor.state.doc, nodeId, editor.parentMap(editor.state.doc))) return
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
  const selectionChromeOn = !hideSelection && !hidePanChrome && marqueePreview === null && !!selected.length && !SELECTION_CHROME_EXCLUDED.has(state.tool)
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
          !(uiMode === 'sketch' && shortcutPlatform() === 'mac' && measureKeys.deep && selected.length))) ? ' canvas-alt-duplicate' : ''}${spaceHeld && !pen ? ' canvas-space-held' : ''}${panning ? ' canvas-panning' : ''}${activeObjectDragging || holdObjectDragging ? ' canvas-object-dragging' : ''}`}
      data-testid="canvas" data-pen-affordance={affordance || undefined} aria-busy={state.busy}
      data-design-check-preview={!!checkPreview && checkPreview === presented?.document || undefined}
      data-document-id={state.doc.id}
      data-document-name={state.doc.name}
      data-document-nodes={documentNodeCount}
      data-document-pages={state.doc.pages.length}
      data-dev-mode={devInspect ? 'on' : 'off'}
      data-creation-kind={shapePreview?.kind}
      data-frame-crop={cropFrame || undefined}
      data-transform-gesture={drag.current?.kind}
      data-rotation-shortcut={rotationShortcutActive ? 'armed' : undefined}
      style={marqueeKeyHeld || state.tool === 'marquee' ? { cursor: 'crosshair' }
        : drag.current?.gestureCursor && ROTATE_RESIZE_SCALE.has(drag.current.kind) ? { cursor: drag.current.gestureCursor }
        : rotationShortcutActive ? { cursor: transformHandles[0]?.rotateCursor }
        : undefined}
      onPointerDownCapture={e => {
        // Pen priority and touch gestures claim the pointer before any handle,
        // chrome or ownership check on the canvas surface. Chrome keeps its own
        // input so a finger can still work the panels.
        if ((e.pointerType === 'pen' || e.pointerType === 'touch') &&
            typeof Element !== 'undefined' && e.target instanceof Element && !e.target.closest(canvasChromeSelector) &&
            gesturePointerDown(e)) { e.stopPropagation(); return }
        if (keyboardBox.current && typeof Node !== 'undefined' && e.target instanceof Node && host.current?.contains(e.target)) {
          closeKeyboardBox()
          e.preventDefault(); e.stopPropagation()
          return
        }
        // Capture before transform/layout handles, so held X cannot resize or
        // move an existing selection. Canvas controls keep their own input.
        if ((!marqueeHeld.current && editor.state.tool !== 'marquee') || uiMode !== 'sketch' ||
            drag.current || pencil.current || utility.active() || space.current || editor.state.tool === 'hand' ||
            e.button !== 0 || typeof Element === 'undefined' || !(e.target instanceof Element) || !host.current?.contains(e.target) ||
            e.target.closest(canvasChromeSelector) || shortcutTargetOwnsKeyboard(e.target)) return
        marqueeTapCommand.current = null
        cancelQueuedMove(); start(e, 'marquee'); e.stopPropagation()
      }}
      onPointerDown={(e) => {
        const patternPick = patternSourcePickSession()
        if (patternPick && patternPick.editor === editor && e.button === 0) {
          e.preventDefault()
          e.stopPropagation()
          const hitId = displayedHit(world(e))
          if (!hitId || !completePatternSourcePick(hitId)) cancelPatternSourcePick()
          return
        }
        // A handle that already claimed this pointer must keep its gesture.
        if (drag.current) return
        cancelQueuedMove()
        start(e)
      }}
      onPointerMoveCapture={e => {
        if ((e.target as Element).closest('[data-frame-adjacent]')) return
        // Scrollbar gestures stop propagation. Clear a previous canvas
        // target before that boundary, including any queued hover sample.
        if (!drag.current && !pencil.current && !utility.active() && typeof Element !== 'undefined' && e.target instanceof Element && e.target.closest(canvasChromeSelector)) {
          cancelQueuedMove(); hoverPoint.current = null; editor.pointerLocation = null; editor.pointerScreen = null; editor.hoverLayer(null, 'canvas')
        }
      }}
      onPointerMove={queuePointerMove}
      onPointerLeave={() => {
        if (!drag.current) { cancelQueuedMove(); cursorPoint.current = null; setCursor(null); utility.leave() }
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
        clearMouseCaptureRecovery(); edgeAutoScroll.current.stop()
        desktopPet.stopNavigation()
        cancelQueuedMove()
        if(drag.current?.kind==='pivot'&&drag.current.originalPivot)setOrigin(drag.current.originalPivot)
        flushView()
        cancelPencil()
        setShapePreview(null); setCropRect(null)
        setHeldCreation(null)
        const cancelledDraft = drag.current
        editor.cancel()
        finishDragTrace(cancelledDraft, ActionOutcome.cancelled, ActionReason.pointerCancel)
        if (cancelledDraft?.gestureCursor && host.current?.style) host.current.style.cursor = ''
        hoverPoint.current = null
        editor.pointerLocation = null
        editor.pointerScreen = null
        editor.hoverLayer(null, 'canvas', true)
        drag.current = null
        setActiveTransformKind(null); dropGestureFollow(); restoreGpuOverlays()
        setPanning(false)
        setRubber(null); clearMoveGuides()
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
      onDragOver={(e) => {
        e.preventDefault()
        if (devInspect || !e.dataTransfer.types.includes('application/x-forma-component')) return
        moveComponentDrag(world(e))
      }}
      onDragLeave={(e) => {
        const next = e.relatedTarget
        if (next instanceof Node && e.currentTarget.contains(next)) return
        moveComponentDrag(null)
      }}
      onDrop={drop}
      onContextMenu={e => {
        if (!host.current?.contains(e.target as Node)) return
        if (shortcutTargetOwnsKeyboard(e.target)) return
        e.preventDefault()
        if (drag.current?.rightClickPan) return
        if (performance.now() < suppressContextMenuUntil.current && !allowRightClickMenu.current) return
        allowRightClickMenu.current = false
        if (drag.current || pencil.current || editor.interactionActive || space.current || editor.state.tool === 'hand' || !geometryReady || !displayedSnapshot) return
        if (!commitPendingEdits(editor)) return
        if (editor.state.tool === 'vector' && vectorNode && !devInspect) {
          host.current?.focus({ preventScroll: true })
          setContextMenu({
            x: e.clientX,
            y: e.clientY,
            worldPoint: world(e),
            candidates: [],
            origin: 'canvas',
            vectorTarget: { nodeId: vectorNode.id, vertexId: editor.state.editingVertex ?? undefined },
          })
          return
        }
        const displayedIndex = getDisplayedIndex()
        if (!displayedIndex) {
          const point = world(e)
          if (uiMode === 'sketch' && editor.state.selection.length) editor.select([])
          host.current?.focus({ preventScroll: true })
          setContextMenu({ x: e.clientX, y: e.clientY, worldPoint: point, candidates: [], origin: 'empty-canvas' })
          return
        }
        if (typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== host.current) {
          document.activeElement.blur()
        }
        const point = world(e)
        const shown = kernelSpatialDocument(displayedSnapshot.document), parents = editor.parentMap(),
          shownParents = editor.parentMap(shown)
        const outlinesAtPoint = outlineScene ? outlineHits(outlineScene, point, zoom) : []
        const candidates = canvasLayerCandidates({
          document: editor.state.doc, page: editor.state.page, orderDocument: state.doc, orderPage: state.page,
          shown, shownParents, parents, displayedIndex, point, zoom, outlinesAtPoint,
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
          host.current?.focus({ preventScroll: true })
          if (hit) {
            if (!editor.state.selection.includes(hit)) editor.select([hit])
            setContextMenu({ x: e.clientX, y: e.clientY, worldPoint: point, candidates, origin: 'canvas' })
          } else {
            setContextMenu({ x: e.clientX, y: e.clientY, worldPoint: point, candidates: [], origin: 'empty-canvas' })
          }
          return
        }
        if (multiSelectionContains(point, editor.state.selection, selectionCorners, selectionBox, !!sharedOutline)) {
          host.current?.focus({ preventScroll: true }); setContextMenu({ x: e.clientX, y: e.clientY, worldPoint: point, candidates, origin: 'canvas' }); return
        }
        if (hit && !editor.state.selection.includes(hit)) editor.select([hit])
        else if (!hit && uiMode === 'sketch' && editor.state.selection.length) editor.select([])
        host.current?.focus({ preventScroll: true })
        setContextMenu({ x: e.clientX, y: e.clientY, worldPoint: point, candidates, origin: hit ? 'canvas' : 'empty-canvas' })
      }}
      onDoubleClick={(e) => {
        if(nativeSource||openingSource){
          if(typeof Element !== 'undefined' && e.target instanceof Element&&e.target.closest(canvasChromeSelector))return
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
            SELECTION_TOOLS.has(editor.state.tool) && !space.current && !penRef.current &&
            !drag.current && !editor.interactionActive && !editor.state.busy && host.current?.contains(e.target as Node)) {
          const directTitleId = typeof Element !== 'undefined' && e.target instanceof Element ? frameTitleTargetId(e.target) ?? e.target.closest('[data-frame-title]')?.getAttribute('data-frame-title') : null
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
        if (devInspect || !displayedSnapshot || CANVAS_POINTER_EXCLUDED.has(editor.state.tool) || space.current) return
        const displayedIndex = getDisplayedIndex()
        if (!displayedIndex) return
        if (penRef.current) {
          finishPen()
          return
        }
        const tap = handleTap.current
        handleTap.current = null
        if (tap?.paired && tap.alt === e.altKey && (!e.altKey || (typeof tap.handle === 'number' && tap.handle >= 4)) && e.button === 0 &&
            !e.shiftKey && !e.metaKey && !e.ctrlKey && host.current?.contains(e.target as Node)) {
          const live = editor.state, point = screenPoint(e), child = live.doc.nodes[tap.id]
          const matchesTap = () => !drag.current && !editor.interactionActive && !editor.state.busy &&
            editor.sessionGeneration === tap.session && editor.state.page === tap.page && editor.state.version === tap.revision &&
            editor.state.tool === (typeof tap.handle === 'number' ? 'select' : 'vector') &&
            editor.state.selection.length === 1 && editor.topSelection()[0] === tap.id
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
            const [axis] = axes, parent = live.doc.nodes[editor.parentMap().get(tap.id) ?? '']
            if (!parent?.layout || !['horizontal', 'vertical'].includes(parent.layout.mode) ||
                child.sizing?.absolute || child.sizing?.[axis] === 'fill') return
            if (commitPendingEdits(editor) && matchesTap()) fillFlowAxis(editor, tap.id, parent.id, axis, uiMode === 'figma')
            return
          }
        }
        if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
          const hitId = displayedHit(world(e))
          if (hitId && requestImageCrop(editor, hitId)) {
            e.preventDefault()
            editor.select([hitId])
            return
          }
        }
        const outlined = hitOutline(world(e), true)
        const changed = !!outlined && editor.state.selection[0] !== outlined
        if (outlined) editor.select([outlined])
        const result = outlined ? { id: outlined, changed } : outlineScene ? null :
          editor.selectDeeper(world(e), displayedIndex, displayViewRef.current.zoom, displayedSnapshot)
        const id = result?.id
        const n = id ? editor.state.doc.nodes[id] : null
        const followUp = doubleClickFollowUp(result, n, !!id && editor.topSelection().includes(id), editor.state.doc)
        if (followUp === 'instance')
          editor.notify('实例内容由主组件派生：右键“分离实例”后即可编辑子元素', { key: 'instanceDetachHint' })
        else if (!result?.changed && n?.instance && n.children.length > 0) editor.selectChildren()
        else if (followUp === 'edit-text' && id) setTextEdit(id)
        else if (followUp === 'edit-vector' && id && n && isBitmapLayer(n) && !n.network && requestBitmapEdit(editor, id)) return
        else if (followUp === 'edit-vector') editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] })
      }}
    >
      {(uiMode === 'sketch' || uiMode === 'figma') && state.tool === 'select' && selected.length === 1 && state.selection.length === 1 &&
        !selected[0].locked && !state.busy && !editor.interactionActive && !hidePanChrome && !activeGesture &&
        !textEdit && !frameTitleEdit && state.doc.nodes[selected[0].id] && (
          <CanvasSelectionFloatingActions
            editor={editor}
            node={state.doc.nodes[selected[0].id]}
            matrix={selected[0].matrix}
            uiMode={uiMode}
            locale={locale}
            displayView={displayView}
            size={size}
            onRestoreFocus={focusCanvasHost}
          />
        )}
      {ownsFrameTitleEdit(frameTitleEdit) && (() => {
        const entry = currentScene.entry(frameTitleEdit.id)
        const label = frameTitleLabels.get(frameTitleEdit.id)
        const anchor = worldToScreen(displayView, apply(entry?.matrix ?? worldMatrix(state.doc, frameTitleEdit.id), { x: 0, y: 0 }))
        const inputWidth = Math.max(96, frameTitleEdit.draft.length * 8 + 24)
        const rulerInset = state.rulers ? SKETCH_RULER_SIZE : 0
        const minLeft = 8 + rulerInset
        const minTop = (uiMode === 'sketch' ? sketchToolbarBottom(interfaceScale, sketchStatusOffset(host.current)) + 4 : 8) + rulerInset
        const left = Math.max(minLeft, Math.min(anchor.x + (label?.offset.x ?? 0), Math.max(minLeft, size.width - inputWidth - 8)))
        const top = Math.max(minTop, Math.min(anchor.y + (label?.offset.y ?? -12) - 14, Math.max(minTop, size.height - 28)))
        return (
          <input
            ref={frameTitleInputRef}
            type="text"
            className="canvas-frame-title-input"
            data-testid="canvas-frame-title-input"
            data-frame-title-input={frameTitleEdit.id}
            aria-label={frameTitleRenameLabel(state.doc.nodes[frameTitleEdit.id], locale)}
            value={frameTitleEdit.draft}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              transform: `translate3d(${left}px, ${top}px, 0)`,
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
            onRotate={clockwise => applyCropPlacement(cropImageTransform && activeCropNode
              ? rotateImageTransform(cropImageTransform, activeCropNode.width, activeCropNode.height, clockwise, cropFill?.fit)
              : null)}
            onFlip={axis => applyCropPlacement(cropImageTransform && activeCropNode
              ? flipImageTransform(cropImageTransform, activeCropNode.width, activeCropNode.height, axis)
              : null)}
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
      {state.commentDraft && !(uiMode === 'sketch' && state.commentDraft.kind === 'annotation') && (!state.commentDraft.pageId || state.commentDraft.pageId === state.page) && <CommentDraftComposer editor={editor} draft={state.commentDraft} view={displayView} viewport={size} />}
      {!state.commentDraft && !inspectorVisible && state.commentSelection && (() => {
        const selectedReview = state.doc.reviews?.find(r => r.id === state.commentSelection && r.pageId === state.page && (uiMode !== 'sketch' || r.kind === 'comment'))
        return selectedReview ? <CommentThreadPopover editor={editor} review={selectedReview} view={displayView} viewport={size} /> : null
      })()}
      {state.tool==='eyedropper' && colorPick && <div className="canvas-color-loupe" role="status" data-testid="color-sample-loupe"
        style={{ left: 0, top: 0, transform: `translate3d(${colorPick.x}px, ${colorPick.y}px, 0) translate(-50%, -50%)` }}>
        <div className="canvas-color-grid" style={{ gridTemplateColumns: `repeat(${colorPick.span}, 1fr)`, gridTemplateRows: `repeat(${colorPick.span}, 1fr)` }}>
          {colorPick.cells.map((cell, index) => <i key={index} style={{ background: cell }} data-center={index === colorPick.center ? '' : undefined}
            data-testid={index === colorPick.center ? 'color-sample-point' : undefined} />)}
        </div>
        <p data-testid="color-sample-label">{colorPick.label}</p>
        <p className="color-sample-secondary" data-testid="color-sample-values">{colorPick.hex} · {colorPick.rgb}</p>{colorPick.variable && <p className="color-sample-secondary" data-testid="color-sample-variable">{colorPick.variable.library ? `${colorPick.variable.library} / ${colorPick.variable.name}` : colorPick.variable.name}</p>}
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
        }, { top: (uiMode === 'sketch' ? sketchToolbarBottom(interfaceScale, sketchStatusOffset(host.current)) : 8) + (state.rulers ? SKETCH_RULER_SIZE : 0), bottom: uiMode === 'figma' ? 64 : 8 })
        return <div
          ref={rotationHintRef}
          className="canvas-rotation-hint" role="status" data-testid="rotation-feedback"
          style={{ left: 0, top: 0, transform: `translate3d(${pos.x}px, ${pos.y}px, 0)` }}>
          {formatRotationHint(drag.current.rotationDegrees)}
        </div>
      })()}
      {contextMenu && <CanvasContextMenu key={`${contextMenu.origin ?? ''}:${contextMenu.layerPickerOnly ? 1 : 0}:${contextMenu.x}:${contextMenu.y}`} editor={editor} {...contextMenu} onEditText={editSelectedText}
        onLayerPreview={setLayerMenuPreview}
        onToggleUi={onToggleUi} interfaceVisible={interfaceVisible}
        onClose={() => { setContextMenu(null); setLayerMenuPreview(null) }} />}
      {textEdit && state.doc.nodes[textEdit] && (
        <CanvasTextEditor
          viewport={size} initialCaret={textEntry!.caret}
          onPreview={previewText}
          key={`${textEntry!.session}:${textEntry!.token}:${textEdit}`}
          isCurrent={() => ownsTextEntry(textEntry)}
          document={state.doc}
          node={state.doc.nodes[textEdit]}
          editor={editor}
          matrix={multiply(
            [displayView.zoom, 0, 0, displayView.zoom, displayView.x, displayView.y],
            worldMatrix(renderedDocument, textEdit),
          )}
          onClose={(restoreCanvasFocus = false) => {
            // Pending commits and external blur must not steal another field's
            // focus. An old text session also cannot close/focus a replacement.
            if (!ownsTextEntry(textEntry)) return
            const ownsFocus = host.current?.querySelector('.rich-text-editor')?.contains(document.activeElement)
            textCreatedFor.current = null
            boardTextCreatedFor.current = null
            setTextEdit(null)
            if (restoreCanvasFocus && ownsFocus) host.current?.focus({ preventScroll: true })
          }}
          onNavigateCell={(nextTextId) => {
            if (!ownsTextEntry(textEntry)) return
            textCreatedFor.current = null
            boardTextCreatedFor.current = null
            editor.select([nextTextId])
            setTextEdit(nextTextId)
          }}
          discardIfEmpty={textCreatedFor.current === textEdit}
          newLayer={textCreatedFor.current === textEdit || boardTextCreatedFor.current === textEdit}
          onPrimaryEnter={() => { createNextSticky(textEdit) }}
        />
      )}
      {keyboardTarget && <div aria-hidden="true" data-testid="keyboard-placement-target" className="keyboard-placement-target"
        style={{ left: 0, top: 0, transform: `translate3d(${keyboardTarget.x}px, ${keyboardTarget.y}px, 0) translate(-50%, -50%)` }} />}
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
      <CanvasAdjacentFrameButtons editor={editor} displayView={displayView} locale={locale}
        enabled={frameHoverActive() && !hidePanChrome && !keyboardMark && exactOverlayMatches && !ownedDrag && !editor.interactionActive}
        onFocusCanvas={focusCanvasHost} />
      {cameraLeaf((camera, display) => <>
      <CanvasLayoutHandles editor={editor} view={display} size={size} visible={exactOverlayMatches && !hidePanChrome && !hideSelection} uiMode={uiMode} stackDrop={stackDrop}/>
      <CanvasQuadTransform editor={editor} view={display}/>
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
      {activeBitmapEditNode && activeBitmapEditFill?.image && (
        <BitmapEditOverlay
          editor={editor}
          node={activeBitmapEditNode}
          paintId={activeBitmapEditFill.id}
          imageUri={embeddedRasterUri(state.doc, activeBitmapEditFill.image) ?? activeBitmapEditFill.image}
          onClose={() => host.current?.focus({ preventScroll: true })}
        />
      )}
      {openingSource&&<SourceOpeningSurface coverage={thumbnailCoverage} onImageReady={onOpeningStatus ? openingThumbnailReady : undefined} nativeRegions={visibleSourceNativeRegions(sourceNativeCoverage,nativeSource,view,!!hideNative&&!renderExecutionPolicy.cpuOnly)} pageId={openingPage} focused={focusedMaterial} onDetail={onSourceDetail} onViewport={(box,density)=>onSourceViewport?.(box,overviewAnchor.current,density)} source={openingSource} view={view} width={size.width} height={size.height}/>}
      {openingSource&&focusedMaterial===undefined&&nativeSource?.materialKeys&&sourcePageBoxes&&
        <SourceOverviewImage source={nativeSource} materials={sourcePageBoxes} view={view} width={size.width} height={size.height}/>}
      {nativeSource||openingSource||prepareSourceDisplay?<NativeSourceSurface navigationInputOwner={editor} suppressStatusBadge={suppressLoadingPlaceholder} hover={pickSourceMaterial?sourceHover:undefined} overviewBoxes={openingSource&&focusedMaterial===undefined&&nativeSource?.materialKeys?sourcePageBoxes:undefined} contentFrames={openingContentFrames} panGestureActive={panning || wheelPanning} parked={parkNative} underlay={openingSource&&nativeSource?.revision===0&&openingSource.owner.documentId===nativeSource.owner.documentId&&openingSource.owner.sessionEpoch===nativeSource.owner.sessionEpoch?thumbnailCoverage:undefined} wheelView={sourceWheel.current?.token===nativeSource?.token?sourceWheel.current?.view:undefined} warm={!!openingSource||prepareSourceDisplay} hidden={hideNative&&!renderExecutionPolicy.cpuOnly} clipPath={sourcePageClip(sourcePageBoxes,view,size.width,size.height)} source={nativeSource} view={view} width={size.width} height={size.height} onStatus={onNativeSourceStatus} onPresented={(frame,complete,regions)=>{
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
      }}/>:!awaitingInitialFit && cameraLeaf((camera) => <KernelSurface
        suppressLoadingPlaceholder={Boolean(suppressLoadingPlaceholder || showStartup)}
        paused={renderPaused}
        releaseRetainedSource={releaseRetainedSource}
        navigationInputOwner={editor}
        subscribeHistoryChanges={subscribeHistoryChanges}
        hasLiveStroke={hasLiveStroke}
        prepareStroke={prepareStroke}
        subscribeDocumentCommits={import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' ? subscribeDocumentCommits : undefined}
        commandCamera={editor.isCommandView(camera)}
        panGestureActive={panning || wheelPanning}
        livePanCamera={import.meta.env.VITE_DESIGN_LIVE_RESIDENT_PAN === '1' ? editor : undefined}
        overlay={rotationCssFeedback ? undefined : overlay}
        // Nudges present the edited document through the canvas tile path.
        interaction={canvasFilterEdit || keyboardNudgeActive(editor) ||
          needsDocumentRotation(activeTransformKind ?? undefined, state.selection.length) ? undefined : gpuInteraction}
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
        grid={false}
        checkerboard={state.checkerboard}
        pixelPreview={state.pixelPreview}
        animation={animation} animationSource={editor}
      />)}
      {selectedMaterialBox && (openingSource||nativeSource) && <div aria-hidden="true" className="source-selected-material" style={{
        position:'absolute',pointerEvents:'none',boxSizing:'border-box',zIndex:3,outline:`1px solid ${selectionColor}`,
        left:0,top:0,transform:`translate3d(${view.x+selectedMaterialBox.x*view.zoom}px, ${view.y+selectedMaterialBox.y*view.zoom}px, 0)`,
        width:selectedMaterialBox.width*view.zoom,height:selectedMaterialBox.height*view.zoom
      }}/>}
      {pickSourceMaterial&&(openingSource||nativeSource)&&<SourceMaterialHover detail={sourceHover} host={host} view={view} panning={panning} chromeSelector={canvasChromeSelector} pick={pickSourceMaterial}/>}
      {!nativeSource&&!openingSource&&showStartup && <StartupPreview preview={startupPreview!} view={view} loading={loading} width={size.width} height={size.height}/>}
      {geometryReady && !gpuPreviewAvailable && cameraLeaf((camera, display) => <CanvasEditPreview document={editPreviewDocument} baseDocument={editPreviewBaseDocument} selection={state.selection} pageId={state.page}
        vectorSupport={vectorPreviewSupport} captureFrame={presented} epoch={editor.sessionGeneration} scene={interactionScene}
        vectorSupported={vectorPreviewSupported} sourceHost={host} control={retainedMove} canCapture={!residentWebgpuEditSync && !sketchSquareGrid && !state.checkerboard && !!presentationScopeMatches && presented.document === state.doc && !presented.preview}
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
            {locale === 'en' ? 'Exit' : '退出'}{outlineExitKey ? ` (${outlineExitKey})` : ''}
          </button>
        </div>
      )}
      {state.tool === 'shape-builder' && !nativeSource && !openingSource && (
        cameraLeaf((_, display) =>
          <ShapeBuilderCanvasOverlay editor={editor} view={display} size={size} spaceHeld={spaceHeld || state.tool === 'hand' || panning} />)
      )}
      {!figmaDrawDocksFreehandOptions(uiMode, figmaDrawMode(), state.tool) &&
        <CanvasFreehandToolbar editor={editor} state={state} uiMode={uiMode} chromeCopy={chromeCopy} />}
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
        <CanvasSceneAnnotationsSvgLive
          uiMode={uiMode}
          hidePanChrome={hidePanChrome}
          hasSourceSurface={!!(nativeSource || openingSource)}
          state={state}
          panMarker={panMarker}
          displayView={displayView}
          zoom={zoom}
          size={size}
          paper={paper}
          pixelGridPath={pixelGridPath}
          gpuOverlay={!!gpuOverlay}
          presentedGpuPixelGrid={presented?.gpuPixelGrid}
          presentationScopeMatches={presentationScopeMatches}
          sliceEntries={sliceEntries}
          selection={selection}
          editor={editor}
          hoverSuppressed={hoverSuppressed}
          hoverOverride={hoverOverride}
          chromeScene={chromeScene}
          currentScene={currentScene}
          exactOverlayMatches={exactOverlayMatches}
          chromeDocument={chromeDocument}
          componentSetEntries={componentSetEntries}
          componentSetSelection={componentSetSelection}
          chromeSelected={chromeSelected}
          maskEntries={maskEntries}
          maskSelection={maskSelection}
          frameTitles={frameTitles}
          frameTitleEdit={frameTitleEdit}
          frameTitleLabels={frameTitleLabels}
          locale={locale}
          selectionColor={selectionColor}
          spaceHeld={spaceHeld}
          ownedDrag={ownedDrag}
          utilityOverlay={utility.overlay}
          utilityPins={utility.pins} utilityRebased
          cursor={cursor}
          widthNode={widthNode}
          widthHandles={widthHandles}
          onStartWidth={startWidth}
          solvedGridRectangles={solvedGridRectangles}
          layerPickerOnly={contextMenu?.layerPickerOnly || !!layerMenuPreview}
          measurementTarget={measurementTarget}
          dragRef={drag}
        />
        {/* Selection is document feedback, not part of the raster result.
            Keep it above tiles and responsive while that result refines. */}
        <g data-canvas-camera-pan={panMarker} data-canvas-pan-ox={rebase.ox || undefined} data-canvas-pan-oy={rebase.oy || undefined} transform={`translate(${rebase.viewX} ${rebase.viewY}) scale(${zoom})`}>
          <ArrangementPreview editor={editor} entries={entries} zoom={zoom} enabled={uiMode === 'sketch' && !hidePanChrome && !ownedDrag} origin={rebaseOrigin} />
          <SketchCreationAssist uiMode={uiMode} doc={state.doc} page={state.page} tool={state.tool} drag={drag.current} shapePreview={shapePreview} cursor={cursor} space={space.current} textEdit={!!textEdit} lastFrame={sketchSizes.current.frame} hidePanChrome={hidePanChrome} selectionColor={selectionColor} zoom={zoom} origin={rebaseOrigin} />
          {componentDrop && componentDrag?.point && <g data-testid="component-drop-preview" pointerEvents="none" transform={`translate(${componentDrag.point.x - rebase.ox} ${componentDrag.point.y - rebase.oy})`}>
            <rect width={componentDrop.width} height={componentDrop.height} fill={`color-mix(in srgb, ${COMPONENT_PURPLE} 10%, transparent)`}
              stroke={COMPONENT_PURPLE} strokeWidth={1 / zoom} strokeDasharray={`${4 / zoom} ${3 / zoom}`} vectorEffect="non-scaling-stroke" />
          </g>}
          {checkVisual?.base === state.doc && [...checkVisual.ids].map(id => {
            const entry = chromeScene.entry(id)
            const corners = entry && selectionMemberCorners(chromeDocument, id, entry.matrix)
            return corners?.length ? <polygon key={id} data-design-check-highlight={id} pointerEvents="none"
              points={corners.map(p => `${p.x - rebase.ox},${p.y - rebase.oy}`).join(' ')}
              fill="none" stroke={HOVER_BLUE} strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null
          })}
          {selectionChromeOn && (
            <g className="selection" data-selection-readonly={selectionFeedback.readOnly} data-selection-locked={selectionFeedback.locked || undefined}
              data-selection-count={chromeSelected.length} data-selection-accent={chromeComponentSelection ? 'component' : undefined} data-selection-graphic={uiMode === 'sketch' && !!soleChrome?.graphic ? 'true' : undefined}>
              {chromeDocument === state.doc && state.sketchColorHover?.map(id => {
                const entry = chromeScene.entry(id)
                const corners = entry && selectionMemberCorners(chromeDocument, id, entry.matrix)
                return corners?.length ? <polygon key={id} data-testid="sketch-color-highlight" data-color-hover-highlight="true" data-node-id={id}
                  points={corners.map(p => `${p.x - rebase.ox},${p.y - rebase.oy}`).join(' ')}
                  fill={selectionColor} fillOpacity={0.12} stroke={selectionColor} strokeWidth={2}
                  vectorEffect="non-scaling-stroke" pointerEvents="none"/> : null
              })}
              <ConstraintGuidesOverlay uiMode={uiMode} visible={showSelectionChrome} selected={chromeSelected} parents={chromeParents} document={chromeDocument} selectionColor={selectionColor} origin={rebaseOrigin} />
              {uiMode === 'sketch' && showSelectionChrome && (() => {
                const parents = chromeParents
                const ids = new Set(chromeSelected.map(entry => entry.id))
                const containers = new Set(chromeSelected.map(entry => parents.get(entry.id)))
                return [...containers].map(id => {
                  const parent = id ? chromeDocument.nodes[id] : undefined
                  if (!id || !parent || ids.has(id) || !sketchSelectionParentOutlineVisible(chromeDocument, parent)) return null
                  const entry = chromeScene.entry(id)
                  const corners = entry && selectionMemberCorners(chromeDocument, id, entry.matrix)
                  if (!corners?.length) return null
                  const layout = parent.layout
                  const stack = layout?.mode === 'horizontal' || layout?.mode === 'vertical'
                  const [top, right, bottom, left] = layout?.padding ?? [0, 0, 0, 0]
                  return <g key={id} fill="none" strokeDasharray="3 3" pointerEvents="none">
                    <polygon data-testid="sketch-selection-parent" data-node-id={id}
                      points={corners.map(point => `${point.x - rebase.ox},${point.y - rebase.oy}`).join(' ')}
                      stroke={selectionColor} strokeDasharray="3 3" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                    {stack && !parent.spatial && layout.padding.some(v => v > 0) &&
                      <rect data-testid="sketch-stack-inset" x={left} y={top}
                        width={Math.max(0, parent.width-left-right)} height={Math.max(0, parent.height-top-bottom)}
                        transform={`matrix(${rebaseMatrix(entry!.matrix, rebase.ox, rebase.oy).join(' ')})`} stroke="#e677bd" strokeWidth="0.6"
                        vectorEffect="non-scaling-stroke" />}
                  </g>
                })
              })()}
              {zoom <= 16 && showSelectionChrome && chromeSelected.length > 1 && chromeSelected.map((entry, index) => {
                const geometric = heldRotationMembers?.[index] ?? chromeSelectionMembers[index].corners
                if (!geometric?.length) return null
                const reference = uiMode === 'sketch' && state.alignmentReference === entry.id
                const points = geometric.map(point => `${point.x - rebase.ox},${point.y - rebase.oy}`).join(' ')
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
                points={(spatialOutline ?? drawnCorners).map((p) => `${p.x - rebase.ox},${p.y - rebase.oy}`).join(' ')}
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
                corners={spatialOutline ?? drawnCorners} zoom={zoom} origin={rebaseOrigin} label={locale === 'en' ? 'Unlock' : '解锁图层'}
                onUnlock={() => {
                  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
                  void dispatchEditorCommand(editor, 'unlock-selection')
                }} />}
              <MeasurementGuides measurements={measurements} labels={measurementLabels} zoom={zoom} hidden={!!gpuOverlay} crisp={overlay.commands.crispMeasurements} color={uiMode === 'sketch' ? sketchMeasureColor : SPACING_RED} origin={rebaseOrigin} />
              {zoom <= 16 && showTransformHandles && drawnHandles.map(h => <line key={`edge-${h.index}`} data-testid={`resize-edge-${h.index}`}
                x1={h.point.x - rebase.ox} y1={h.point.y - rebase.oy} x2={h.next.x - rebase.ox} y2={h.next.y - rebase.oy}
                stroke="transparent" strokeWidth={8/zoom} pointerEvents="stroke" style={{cursor:h.edgeCursor}}
                onPointerDown={e=>{e.stopPropagation();start(e,'resize',h.index+4)}} />)}
              {zoom <= 16 && showTransformHandles && canRotateSelection && state.tool!=='scale' && drawnHandles.map(h => <g key={`rotate-${h.index}`} className="selection-rotate">
                <polygon data-testid={`rotate-corner-${h.index}`} data-anchor-x={h.rotateAnchor.x} data-anchor-y={h.rotateAnchor.y}
                  points={h.rotatePoints.map(p=>`${p.x - rebase.ox},${p.y - rebase.oy}`).join(' ')} fill="transparent" pointerEvents="all"
                  style={{cursor:h.rotateCursor}} onPointerDown={e=>{e.stopPropagation();start(e,'rotate',h.index)}} />
              </g>)}
              {zoom <= 16 && showTransformHandles && <SelectionScaleHandles handles={drawnHandles}
                figma={uiMode === 'figma'} zoom={zoom} origin={rebaseOrigin} opacity={documentChromeOpacity} graphic={uiMode === 'sketch' && !!soleChrome?.graphic}
                accent={selectionDash || chromeComponentSelection ? selectionAccent : undefined}
                onResize={(event, index) => {
                  event.stopPropagation()
                  start(event, 'resize', index)
                }} />}
              {zoom <= 16 && showRotationOrigin&&origin.visible&&(()=>{const p=drag.current?.kind==='rotate'?drag.current.rotationCenter!:originWorld();return <g
                data-testid="rotation-origin" style={{cursor:'move'}}
                onPointerDown={e=>{e.stopPropagation();start(e,'pivot')}} onDoubleClick={e=>{e.stopPropagation();setOrigin({x:.5,y:.5},true)}}>
                <g transform={`translate(${p.x - rebase.ox} ${p.y - rebase.oy}) scale(${1/zoom})`}>
                  <circle r={10} fill="transparent" pointerEvents="all"/><circle r={5} fill="white" stroke={SELECTION_BLUE} strokeWidth={1}/>
                  <path d="M-9 0H9 M0 -9V9" fill="none" stroke={SELECTION_BLUE} strokeWidth={1}/><title>{chromeCopy.rotateOrigin}</title>
                </g>
              </g>})()}
              <CanvasMaterialAndShapeHandlesSvgLive
                showTransformHandles={showTransformHandles}
                showLineEndpoints={showLineEndpoints}
                canTransform={canTransform}
                state={state}
                chromeSelected={chromeSelected}
                selected={selected}
                chromeDocument={chromeDocument}
                dragRef={drag}
                hoverSuppressed={hoverSuppressed}
                hoverOverride={hoverOverride}
                armedShapeId={justCreatedPrimitive && chromeDocument.nodes[selected[0].id]?.kind === state.tool ? selected[0].id : undefined}
                zoom={zoom}
                selectionColor={selectionColor}
                chromeCopy={chromeCopy}
                editor={editor}
                editingFade={editingFade}
                blurEffectIndex={blurEffectIndex}
                blurStopIndex={blurStopIndex}
                onSelectBlurStop={onSelectBlurStop}
                locale={locale}
                uiMode={uiMode}
                gradientEdit={gradientEdit}
                gradientKeyboardTarget={gradientKeyboardTarget}
                world={world} origin={rebaseOrigin}
                onStartParameter={(e, handle, nodeId) => start(e, 'parameter', handle, nodeId)}
              />
              {showSelectionChrome && overlay.commands.labels.some(label => label.kind === 'selection-size') && (() => {
                const sizeText = selectionSizeLabel(chromeSharedOutline?.box ?? chromeLocalSelection, chromeOutlineBox, chromeSharedOutline?.basis ?? chromeSelected[0]?.matrix)
                const base = uiMode === 'figma'
                  ? selectionSizePillLayout(spatialOutline ?? drawnCorners, chromeOutlineBox)
                  : { anchor: { x: chromeOutlineBox.x + chromeOutlineBox.width / 2, y: chromeOutlineBox.y + chromeOutlineBox.height }, basis: [1, 0, 0, 1] as [number, number, number, number], angle: 0, offsetY: 21 }
                const pill = activeGesture ? base : avoidSelectionSizePillText(base, chromeOutlineBox, { zoom, text: sizeText, textBounds: sizePillTextBounds })
                return <SelectionChromeChip testId="canvas-selection-size" opacity={gpuOverlay ? 0 : 1} centered
                  tone={chromeComponentSelection ? 'component' : 'accent'} chipFill={selectionAccent}
                  x={pill.anchor.x - rebase.ox}
                  y={pill.anchor.y - rebase.oy + pill.offsetY / zoom}
                  rotateOrigin={pill.angle !== 0 ? rebasePoint(pill.anchor, rebase.ox, rebase.oy) : undefined}
                  rotateDeg={pill.angle !== 0 ? pill.angle : undefined}
                  text={sizeText}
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
                  x={clampedWorld.x - rebase.ox} y={clampedWorld.y - rebase.oy}
                  text={text} size={11} zoom={zoom} fill={SIZE_PILL_TEXT} />
              })()}
              {(overlay.commands.labels ?? []).filter(label => label.kind === 'selection-name').map(label => (
                <SelectionChromeChip key="selection-name" testId="canvas-selection-name" opacity={gpuOverlay ? 0 : 1}
                  x={label.anchor.x - rebase.ox} y={label.anchor.y - rebase.oy + label.offset.y / zoom}
                  text={label.text} size={label.size} zoom={zoom} fill={label.color} />
              ))}
            </g>
          )}
          {!selectionChromeOn && <MeasurementGuides measurements={measurements} labels={measurementLabels} zoom={zoom}
            hidden={!!gpuOverlay} crisp={overlay.commands.crispMeasurements} color={uiMode === 'sketch' ? sketchMeasureColor : SPACING_RED} origin={rebaseOrigin} />}<LayerFindHighlightOverlay editor={editor} doc={state.doc} pageId={state.page} scene={currentScene} zoom={zoom} origin={rebaseOrigin} />
        </g>
        <CanvasHighZoomSelectionChrome
          zoom={zoom}
          selectionChromeOn={selectionChromeOn}
          displayView={displayView}
          spatialOutline={spatialOutline}
          drawnCorners={drawnCorners}
          selectionDash={selectionDash}
          cropFrame={!!cropFrame}
          cameraFreeFlag={cameraFreeFlag}
          selectionFeedback={selectionFeedback}
          chromeSelected={chromeSelected}
          showSelectionChrome={showSelectionChrome}
          heldRotationMembers={heldRotationMembers}
          chromeSelectionMembers={chromeSelectionMembers}
          uiMode={uiMode} graphicSelection={uiMode === 'sketch' && !!soleChrome?.graphic}
          state={state}
          size={size}
          documentChromeOpacity={documentChromeOpacity}
          selectionColor={selectionColor}
          selectionChromeKind={selectionChromeKind}
          selectionAccent={selectionAccent}
          locale={locale}
          editor={editor}
          showTransformHandles={showTransformHandles}
          drawnHandles={drawnHandles}
          canRotateSelection={canRotateSelection}
          showRotationOrigin={showRotationOrigin}
          originVisible={origin.visible}
          dragRef={drag}
          originWorld={originWorld}
          setOrigin={setOrigin}
          chromeCopy={chromeCopy}
          onStart={(e, kind, handle) => start(e, kind, handle)}
        />
        {(spatialPivot || spatialVanishingPoint) && (cameraFreeFlag
          ? <g data-canvas-camera-pan="screen"><SpatialCanvasControls pivot={spatialPivot ?? undefined}
              screen={spatialPivot ? worldToScreen(displayView, spatialPivot) : undefined}
              zoom={zoom} locale={locale} onStart={startSpatialGesture} vanishingPoint={spatialVanishingPoint} /></g>
          : <SpatialCanvasControls pivot={spatialPivot ?? undefined}
              screen={spatialPivot ? worldToScreen(displayView, spatialPivot) : undefined}
              zoom={zoom} locale={locale} onStart={startSpatialGesture} vanishingPoint={spatialVanishingPoint} />)}
        <CanvasVectorAndPenSvg
          panMarker={panMarker}
          displayView={displayView}
          zoom={zoom}
          exactOverlayMatches={exactOverlayMatches}
          ownedDrag={ownedDrag}
          hidePanChrome={hidePanChrome}
          vectorNode={vectorNode?.network ? (vectorNode as DesignNode & { network: Network }) : null}
          vectorVertices={vectorVertices}
          vectorDegrees={vectorDegrees}
          vectorNodes={vectorOverlays}
          displayedSnapshotPresent={!!displayedSnapshot}
          dragRef={drag}
          pencilActive={!!pencil.current}
          uiMode={uiMode}
          spaceHeldRef={space}
          editor={editor}
          state={state}
          hostRef={host}
          measureAlt={measureKeys.alt}
          selectionColor={selectionColor}
          locale={locale}
          vectorAnchorHover={vectorAnchorHover}
          onSetVectorAnchorHover={setVectorAnchorHover}
          onVectorContextMenu={(e, target) => {
            e.preventDefault()
            e.stopPropagation()
            if (drag.current || pencil.current || editor.interactionActive || space.current || editor.state.tool === 'hand' || !commitPendingEdits(editor)) return
            if (target.vertexId && !(editor.state.editingVertices?.includes(target.vertexId) || editor.state.editingVertex === target.vertexId)) {
              editor.set({ editingVertex: target.vertexId, editingVertices: [target.vertexId] })
            }
            host.current?.focus({ preventScroll: true })
            setContextMenu({ x: e.clientX, y: e.clientY, worldPoint: world(e), candidates: [], origin: 'canvas', vectorTarget: target })
          }}
          onEditSketchAnchors={editSketchAnchors}
          onStartHandleOrVertex={(e, kind, nodeId, vertex, edge, control) =>
            start(e, kind, undefined, nodeId, vertex, edge, control)
          }
          onStartEdgeBend={(e, nodeId, edgeId) => start(e, 'bend', undefined, nodeId, undefined, edgeId)}
          onStartEdgeInsert={(e, nodeId, edgeId) => start(e, 'insert', undefined, nodeId, undefined, edgeId)}
          activeCropNode={activeCropNode}
          cropFill={cropFill}
          cropImageTransform={cropImageTransform}
          cropDraggingRef={cropDragging}
          panActive={spaceHeld || state.tool === 'hand' || panning}
          size={size}
          cropRect={cropRect}
          marqueeChrome={marqueeChrome}
          rubber={rubber}
          creationGhost={creationGhost}
          guides={guides}
          pen={displayedPen}
          affordance={affordance}
          penLocalCursor={penLocalCursor}
          penShift={penKeys.shift}
          penMatrix={penMatrix}
          cursor={cursor}
          textPathNode={textPathNode}
          onStartTextPathHandleDrag={startTextPathHandleDrag}
          hotspots={hotspots}
          links={links}
          spaceHeld={spaceHeld}
          figmaPrototype={figmaPrototype}
          sketchInteraction={sketchInteraction}
          selectedLinkId={selectedLinkId}
          hoveredLinkId={hoveredLinkId}
          onSetSelectedLinkId={setSelectedLinkId}
          onSetHoveredLinkId={setHoveredLinkId}
          world={world}
        />
        <g data-canvas-camera-pan={panMarker} data-canvas-pan-ox={rebase.ox || undefined} data-canvas-pan-oy={rebase.oy || undefined} transform={`translate(${rebase.viewX} ${rebase.viewY}) scale(${zoom})`}>
          <VectorPathHover editor={editor} hostRef={host} probeRef={hoverProbe} zoom={zoom} origin={rebaseOrigin} />
          <RotateCopiesCanvasPreview editor={editor} zoom={zoom} locale={locale} origin={rebaseOrigin}
            worldFromEvent={event => screenToWorld(displayViewRef.current, screenPoint(event))} />
          <MakeGridCanvasPreview editor={editor} zoom={zoom} locale={locale} origin={rebaseOrigin} />
          <OffsetPathOriginalPreview editor={editor} zoom={zoom} origin={rebaseOrigin} />
        </g>
        <g data-canvas-camera-pan={panMarker} data-canvas-pan-ox={rebase.ox || undefined} data-canvas-pan-oy={rebase.oy || undefined} transform={`translate(${rebase.viewX} ${rebase.viewY}) scale(${zoom})`}>
          <FreehandPreview key={`${editor.sessionGeneration}:${state.page}`} ref={freehandPreview}
            document={state.doc} presented={inkBacking} zoom={zoom} origin={rebaseOrigin} />
        </g>
        {creationGhost && creationGhostTransform && <CanvasCreationGhostSvg
          creationGhost={creationGhost}
          creationGhostTransform={creationGhostTransform}
          creationPolygonPoints={creationPolygonPoints}
          displayView={displayView}
          zoom={zoom}
          panMarker={panMarker}
          uiMode={uiMode}
        />}
      </svg>
      {uiMode === 'figma' && !devMode && cameraLeaf((_, display) =>
        <FigmaVectorOperationToolbar editor={editor} view={display} locale={locale}
          focusCanvas={() => host.current?.focus({ preventScroll: true })} />)}
      {selectedPrototypeInteraction && (
        <CanvasPrototypeInteractionPopover
          editor={editor}
          link={selectedPrototypeInteraction.link}
          interaction={selectedPrototypeInteraction.interaction}
          action={selectedPrototypeInteraction.action}
          sourceId={selectedPrototypeInteraction.sourceId}
          eventIdx={selectedPrototypeInteraction.eventIdx}
          actionIdx={selectedPrototypeInteraction.actionIdx}
          document={state.doc}
          displayView={displayView}
          size={size}
          uiMode={uiMode}
          rulers={state.rulers === true}
          locale={locale}
          onClose={() => setSelectedLinkId(null)}
        />
      )}
      {(figmaPrototype || sketchInteraction || sketchDesignWire) && state.tool === 'select' && !drag.current && !textEdit && !devInspect &&
        displayedSnapshot?.document === state.doc && <>
          {((figmaPrototype) || (uiMode === 'sketch' && sketchPrototype && !state.selection.length)) && onPreviewFlow &&
            <PrototypeFlowBadges document={state.doc} page={state.page} entries={entries} entryById={entryById}
              view={displayView} size={size} locale={locale} onPreview={onPreviewFlow} sketch={uiMode === 'sketch'} />}
          <PrototypeWireLive sketch={uiMode === 'sketch'} overlayPreview={sketchPrototype} editor={editor} entries={entries}
            entryById={entryById} view={displayView} locale={locale} hoverSuppressed={hoverSuppressed} hoverOverride={hoverOverride}
            selection={state.selection} sketchWire={!!state.sketchWire}
            onWireLinked={(sourceId, eventIndex, actionIndex) => setSelectedLinkId(`${sourceId}:${eventIndex}:${actionIndex}`)} />
        </>}
      {selectionFeedback.message && !renderPaused && <div role="status" data-testid="canvas-selection-reason"
        style={{
          position: 'absolute',
          left: state.rulers ? 28 : 12,
          top: (uiMode === 'sketch' ? sketchToolbarBottom(interfaceScale, sketchStatusOffset(host.current)) + 4 : 12) + (state.rulers ? SKETCH_RULER_SIZE : 0),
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
      {state.showOverview && <CanvasOverview editor={editor} entries={entries} view={camera}
        size={size} contentBounds={openingSource?.bounds ?? nativeSource?.bounds} label={locale === 'en' ? 'Canvas minimap' : '画布迷你地图'} />}
      <CanvasScrollbars editor={editor} entries={entries} view={camera} size={size} onPanGestureChange={setPanning} contentBounds={openingSource?.bounds??nativeSource?.bounds}/>
      </>)}
      {zoomControlsTarget ? createPortal(<MemoizedViewControls editor={editor} size={size} fit={fitView} compact outlineAvailable={outlineAvailable} />, zoomControlsTarget) :
        <MemoizedViewControls editor={editor} size={size} fit={fitView} compact={compactChrome} outlineAvailable={outlineAvailable} />}
    </div>
  )
}
export const MemoizedCanvas = memo(Canvas)
