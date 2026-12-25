import { GeometryCancelled, applyGeometry, flattenSelection } from './editor-geometry-actions'
import { materializeGroupContent, applyInferredFrame, applyInferredHierarchyToFrame, autoLayoutWrapperName, type InferredHierarchyNode } from './inferred-frame-layout'
import { utf8ByteLength } from './shared/encoding'; import { hasControlCharacters } from './shared/text'
import { freehandRecipe } from './freehand-placement'; import { resourceLimits } from './resource-budget'
import { serializeDocumentJson } from './document-compact-json'
import { pointNetworkPatch, withEditableCornerSource } from './vector-point-corners'
import { movePreviewPoseLimit } from './kernel/render-flag-policy'
import { transferNavigationInput } from './kernel/navigation-input'
import { CpuStage, measureCpuStage } from './cpu-stage-diagnostics'
import { compiledKernelModule } from './kernel/module'
import { executeBakePathOffset } from './engine-path-offset'
import type { CanvasSceneBorrow } from './canvas-scene-snapshots'
import { PreviewLayout } from './kernel/preview-layout'
import { PoseTopology, TranslationPreviewPlan, translationOnlyChanges } from './kernel/translation-preview'
import type { OperationStatus, MessagePresentation } from './operation-status-messages'
import { selectionErrorNotice } from './selection-error-messages'
import { prepareBooleanCreate, applyBooleanCreate, booleanOperationLabel } from './commands/boolean-command'
import { collectFlattenTargets } from './shape-builder'
import { copyFlattenStyleMetadata, flattenEditableNetworks, flattenMixedOperands, flattenOperandNode } from './commands/flatten-command'
import { runOutlineCommand } from './commands/outline-command'
import { bakePaintsForTarget, bakeStrokesForTarget } from './commands/paint-bake'
import { componentInstancePasteDelta, pastePlacementOffset } from './paste-placement'
import { applyDuplication, prepareDuplication, continueDuplication, duplicationCanvas, repeatMatches, type DuplicationRepeat } from './commands/duplication-command'
import { sameLiveGeometry, selectionLocalBounds, type LiveGeometry } from './canvas-view'
import { renameSketchVariantValue, sketchComponentAction, setVariantAxisOrder, variantAxisOrder } from './sketch-variants'
import { reorderVariantAxisInDoc, removeVariantAxisInDoc, reorderVariantValueInDoc, removeVariantValueInDoc } from './sketch-variant-draft'
import { SKETCH_SECTION_PADDING, canNestSketchRoots, tilePastedSketchSections, tileSketchSection } from './sketch-sections'
import { multiFramePasteTargets } from './multi-edit'
import { restoreSketchContainerFit, sketchReservesSpace } from './sketch-container-sizing'
import { prepareLayoutAdd, applyLayoutAdd, prepareLayoutRemove, applyLayoutRemove, layoutCommandAdmission } from './commands/layout-command'
import { reportPostcommitSubscriberError } from './postcommit-subscriber-error'
import { clipboardRenderSnapshot, type ClipboardRenderSnapshot } from './clipboard-render-snapshot'
import { SelectionCommandError, assertStructuralParent, directChildInParent, lowestCommonParent, prepareSelectionArrangement, prepareSelectionWrap, configureSelectionWrapper, applySelectionWrap, prepareSelectionUnwrap, applySelectionUnwrap, type SelectionArrangement } from './commands/selection-command'
import { absoluteSizing, clearNonLayoutSizing, restoreCanvasDropSizing } from './layout-sizing'
import { switchToGridLayout } from './layout-properties'
import { uprightTransformPatches } from './text-transform'
import { mirrorAutoLayoutNode } from './figma-flip'
import type { SketchDistributionRequest } from './sketch-distribution'
import { sketchLayerPreference } from './sketch-layer-preference'
import { layerExpanded } from './layer-tree'
import { bindVariantAxisVariable, unbindVariantAxisVariable } from './variant-bindings'
import { validVariantAxisName } from './variant-names'
import { permitsFigmaDevMutation, type FigmaDevMutationExemption } from './editor-mutation-policy'
export { strokeHasInk } from './stroke-ink'
import { applyTransformPlan } from './commands/apply-plan'
import { canvasActions } from './canvas-action-diagnostics'
import { validColor } from './color'
import { copyReferencedRasterAssets } from './raster-assets'; import { cleanupDeletedDocumentReferences } from './pattern-source-cleanup'; import { produceTextPathSyncedDraft } from './text-path-link'
import { sanitizeDocumentColorsForUnmanaged } from './unmanaged-colors'
import { clearWholeTextRunColor } from './text'
import type { PaintColorTarget, SolidFillDraft, PropertyPreviewLease, PropertyPreviewResult, PropertyPreviewBoundary } from './property-preview'
import { canEditSolidPaintOpacity } from './paint-opacity-edit'
import { beginEditorAction } from './editor-action-route'
import { CanvasAction, ActionSource, ActionOutcome, ActionReason, closeCanvasActions } from './canvas-action-diagnostics'
import { gestureCategory, patchCategory, type OperationCategory } from './canvas-operation-diagnostics'
import { createCanvasOperationDiagnostics } from './canvas-operation-terminal'
import { GRADIENT_SPREAD_SCHEMA, hasSchema15Features, hasSchema38Features, hasSchema41Features, hasSchema42Features, hasSchema43Features, hasSchema44Features, INDIVIDUAL_STROKE_SCHEMA, prototypeNeedsSchema38, SHADER_CODE_LAYER_SCHEMA, TEXT_BASELINE_OFFSET_SCHEMA, VERTEX_CORNER_SMOOTHING_SCHEMA } from './schema-features'
import { bakeRepeatsInDocument, expandRepeats, repeatAfterLocalTransform, repeatSourceId, transformRepeatPivot } from './repeat-transforms'
import * as ComponentSlots from './component-slots'
import { previewLayoutSuggestion, applyLayoutSuggestion, type LayoutSuggestionPreview } from './layout-suggestions'
import { syncCodeBlockHeight } from './board-tools'
import { applyIslandLayout, layoutFlowIsland, sameChildOrder } from './layout-reorder-island'
import { gridDragPreview } from './layout-grid-drag'
import { sameLiveRotation, syncRememberedFlipAxes, type LiveRotation } from './rotation-field'
import { sameLiveBlur, type LiveBlur } from './live-blur'
import { isPureRotation, repinSelectionPivot, sameSelectionPivot, selectionPivotForRotation, selectionPivotWorld, type SelectionPivot } from './selection-pivot'
import { selectedTopLevelFrameId } from './canvas-navigation'
import { canReparentRoots, pageMoveRoots } from './layer-drop'
import { isEffectivelyLocked } from './layer-lock'
import { currentNewDocumentColorProfile, interfacePreference, type UiMode } from './interface-preference'
import { sketchSourceDisabledFields, sketchSourcePropertyFilter } from './sketch-source-overrides'
import { CameraState, savedCamera } from './camera-state'
import { fitBounds, zoomAt } from './canvas-camera'
import {
  type AutoLayout, type ComponentProperty, type DesignDocument, type DesignNode, type Kind, type Matrix, type Network, type Point,
  blank, blankForLocale, container, copyName, defaultLayout, defaultSizing, defaultTextStyle, demo, duplicateName, hasExtendedPrototypeTriggers, hasGradientBlur,
  hasAnimatedSpatialPose, hasImageAdjusts, hasLayerExports, hasLocalTools, hasLocalVariableModes, hasPatternTiles, hasRulerGuides, hasSchema12FrameProperties,
  hasSchema17Features, hasSchema18Features, hasSchema19Features, hasSchema20Features, hasSchema21Features, hasSchema22Features,
  hasSchema27Features, hasSchema33Features, hasSchema37Features, hasStrokeMarkers, identity, maskChild, node,
  PROTOTYPE_FIXED_SCHEMA, PROTOTYPE_FLOW_SCHEMA, PROTOTYPE_STICKY_SCHEMA, PROTOTYPE_TRIGGER_SCHEMA, uid, validateDocument,
  validateMovedStructure, validateStructure,
} from './model'
import { canActivatePage, canDeletePage, firstRealPageId, pageCountWithoutDividers, pageDivider, realPages, userPages } from './fig-document'
import { inferred_hierarchy_json, inferred_layout_json } from './generated/design-kernel/design_kernel'
import { ResidentGeometryWorker } from './kernel/geometry-worker-client'
import { applyScaleNodePatch, prepareSelectionScaleBake } from './selection-scale'
import { autoLayoutInsertionParent, canvasDropFrame, canvasMoveKeepsContainer, containingFrame, createCanvasDropIndex, releaseDropIndex, type CanvasDropIndex } from './canvas-drop'
import { duplicateGraph, liftGeneratedCopyRoots, numberFigmaSiblingCopies, type GraphCopy } from './duplicate-graph'
import { copySketchNodeMetadata, readSketchNodeBinding, setSketchNodeBinding, sketchInheritedCopyBindings } from './sketch-node-bindings'
import { appendDocument } from './append-document'
import { commitPendingEdits } from './pending-edits'
import { pruneEmptyGroups } from './empty-group-cleanup'
import { cloneValue, produceDraft } from './draft'
import { rebasePausedSmartLayouts } from './sketch-smart-layout-baseline'
import { keepSketchLayerStyleEdit } from './sketch-layer-style'
import { keepSketchTextStyleEdit } from './sketch-text-style'
import { validStroke, validProfiles } from './stroke-profile'
import { isMotionVariable, MOTION_VARIABLE_SCHEMA, remapDesignDependencies } from './design-system'
import { assertUnlockedAnimationEdits, pruneAnimations, promoteLayoutSpacingSchema } from './animation'
import { hasInvalidMotionPathTrim } from './motion-tracks'
import { prunePrototypeReferences, prototypeNeedsSchema12, prototypeNeedsSchema39 } from './prototype'
import { invalidatedFlowStarts } from './prototype-flows'
import { applyClipboardSemantics, captureClipboardSemantics, clipboardDependencyNodes, dropUnavailableClipboardTargets, hasClipboardSemantics, remapPasteReplacePrototypeTarget } from './clipboard-semantics'
import { remapCopiedConnector } from './clipboard-core'
import { captureClipboardSourceParents, hasRestorableCutParent, restoreCutParentId } from './clipboard-cut-parents'
import { applyEditableNetwork, editableNetwork, editablePointNetwork } from './editable-network'
import { nextVectorEditLatch } from './figma-vector-edit'
import { filterPointHistoryEntries } from './vector-vertex-key'
import { defaultPencil, defaultBrush, defaultMarker, defaultTape, freehandToolActionLabel, DARK_PENCIL_COLOR, SKETCH_PENCIL_COLOR, type FreehandTool, type PencilSettings } from './freehand'
import { drawBrushPresetId, reconcileDrawBrush } from './draw-brush-style'
import { wrappedInsertion } from './layout-order'
import { previewParkedStackOrder, stackInsertionBefore, stackDropPreview as stackDropIndicator } from './stack-drag-preview'
import { sketchMaskScene } from './render-outline-mask'
import { breakOpenPageMaskChain, creationToolStaysArmed } from './shape-creation'
import { isEmptyLeafAlphaMask } from './mask-coverage'
import { applyMaskGroupTarget } from './sketch-mask-actions'
import { deeperSelectionHit, interactivePath, navigateSelection, shallowSelectionHit, sketchDeleteSuccessor } from './selection-hierarchy'
import * as Components from './components'
import { allParents, worldMatrix, multiply, inverse, translate, apply, clampConnectorPoint, scene, subtreeWorldBox, unionBounds, boxPoints, bounds, contours, contoursToNetwork, SpatialIndex, hiddenActiveMaskSelectionEntry, type SceneEntry, type ParentMap, contains, pointInContours } from './geometry'
import { restorePreservedMoveParents } from './canvas-preserved-parent'
import {
  kernelSpatialDocument,
  kernelBounds,
  kernelHitWorld,
  kernelFillWorld,
  kernelStrokeContours,
  kernelLayout,
  kernelPrepareVectorOffset,
  pageLimitedEditIds,
  booleanPoseUnchanged,
  invalidateGeometry,
  prepareDocumentForEditing,
  activateDocumentFonts,
  renewComponentResolution,
  pickingGeometryEpoch,
} from './kernel/picking'
import { proveLocalEdit } from './local-edit-proof'
import { stackOrder } from './layer-order'
import { sketchStackHistoryLabel } from './sketch-compat-messages'
import { appendedStrokeScope, documentForSchema, hasAutoCorners, independentStrokeAppend, pageEditScope, singlePageScope } from './page-edit-scope'
import { equalValue, shareDocument, documentPatch, documentTransitionNodeIds, inheritDocumentTransition, peekChangedNodes, produceDocumentDraft, produceNodeTransformsDraft, producePoseDocument as produceBoundedPose, type EditResult } from './document-patch'
import { documentCodeBlockIds, documentFreeConnectorIds, documentHasSpatial } from './document-derived'
import { createEditingHistory, redoHistoryDocument, undoHistoryDocument } from './kernel/graph-history'
import { ensurePreparedDocument, takePreparedDocument, preparedDocumentEncoding, forgetPreparedDocumentEncoding, validatedPreparedPublication } from './prepared-document'
import {captureImmutable,captureImmutableTransition,documentNodeValues,immutableDocument,projectedNode,projectedIds,tableIdentity} from './immutable-document'
import {poseDocumentSource,producePoseDocument,retirePoseDocument,scenePoseSource} from './pose-document'
import { rigidSelectionTranslation, rigidSiblingInterval } from './kernel/rigid-sibling-repair'
import { overrideFieldSnapshot, changedOverrideFields } from './override-field-snapshot'
import { disabledOverrideFields } from './disabled-override-fields'
import type { Tool, View, PickSnapshot, EditorState, CanvasMoveIntent } from './engine-types'
export type { Tool, View, PickSnapshot, EditorState } from './engine-types'
import type { CommittedEditReceipt } from './engine-types'
export type { CommittedEditReceipt } from './engine-types'
type PointSelection = Pick<EditorState, 'editingVertex' | 'editingVertices'>
type PointEditHistory = { layer: string; before: PointSelection; after: PointSelection; splitLayers?: string[] }
type History = { doc: DesignDocument; page: string; selection: string[]; label: string; exemption?: FigmaDevMutationExemption
  undoSelection?: string[]; pointEdit?: PointEditHistory; afterPage?: string; afterSelection?: string[]; created?: string[] }
type HistoryEntry = Omit<History, 'doc'>
export type EditorEditEvent = { documentId: string; session: number; revision: number; source: 'user' | 'automation'; kind: 'edit' | 'undo' | 'redo'; summary: string }
export class Editor {
  private mutationRestriction?:string
  private pasteRootContainer?:string
  private mutationReasons=new Map<string,string>()
  /** A navigation-only view may share camera/chrome without pretending that
   * its small UI document owns every cold source node. Reasons stack: a
   * file lock is not cleared by leaving Dev Mode. */
  setMutationRestriction(message?:string,reason='session'){
    if(message)this.mutationReasons.set(reason,message)
    else this.mutationReasons.delete(reason)
    this.mutationRestriction=undefined
    for(const key of ['file-readonly','workspace-observer','session','large-document','figma-dev']){
      const value=this.mutationReasons.get(key)
      if(value){this.mutationRestriction=value;return}
    }
    this.mutationRestriction=this.mutationReasons.values().next().value
  }
  /** Single-object source editing keeps page-root paste inside the edited container. */
  setPasteRootContainer(id?:string){this.pasteRootContainer=id}
  /** Any stacked host/session read-only restriction blocks creative tools. */
  get readOnly() { return !!this.mutationRestriction }; get readOnlyMessage() { return this.mutationRestriction }
  private restricted(label?:string,exemption?:FigmaDevMutationExemption){
    if(!this.mutationRestriction)return false
    const keys=[...this.mutationReasons.keys()]
    return !(keys.length===1&&keys[0]==='figma-dev'&&permitsFigmaDevMutation(exemption,label??''))
  }
  private publishedScene?: CanvasSceneBorrow
  /** Borrow Canvas's two existing slots; no extra geometry/history cache. */
  bindPublishedScene(borrow: CanvasSceneBorrow | undefined) {
    this.publishedScene = borrow
    return () => { if (this.publishedScene === borrow) this.publishedScene = undefined }
  }
  // Published documents are immutable snapshots. Keep topology and clip/mask
  // transforms with that snapshot, never with a mutable edit draft or a point.
  private pickContexts = new WeakMap<DesignDocument, { nodes: object; pages: DesignDocument['pages']; version?: number; parents: PoseTopology; matrices: Map<string, Matrix>; maskScene?: DesignDocument; ownedPose?: boolean }>()
  private pickContext(document: DesignDocument) {
    const version = document === this.state.doc ? this.state.version : undefined
    let context = this.pickContexts.get(document)
    if (!context || context.nodes !== tableIdentity(document) || context.pages !== document.pages ||
      (version !== undefined && context.version !== version)) {
      const ownedPose = context?.ownedPose && context.nodes === tableIdentity(document) && context.pages === document.pages && immutableDocument(document)
      context = { nodes: tableIdentity(document), pages: document.pages, version,
        parents: ownedPose ? context!.parents : new PoseTopology(document), matrices: new Map(), ownedPose }
      this.pickContexts.set(document, context)
    }
    return context
  }
  /** Published editor/panel snapshots only. Mutable edit drafts must use
   * allParents so in-place hierarchy edits cannot reuse an earlier index. */
  parentMap(document = this.state.doc): ParentMap { return this.pickContext(document).parents }
  readonly operationDiagnostics = createCanvasOperationDiagnostics()
  private diagnosticOperation: number | null = null
  observeCanvasPresentation(frame: { document: object; pageId: string; epoch: number; preview?: boolean } | null) {
    // A stale frame or an interaction reprojection cannot certify current authored state.
    if (!frame || frame.document !== this.state.doc || frame.epoch !== this.sessionGeneration || frame.pageId !== this.state.page || this.interactionActive) return
    this.operationDiagnostics.acknowledge(frame.epoch, this.state.version, frame.document, frame.pageId, !!frame.preview)
  }
  lastPreviewTiming = { prepareMs: 0, layoutMs: 0, publishMs: 0 }
  pointerLocation:Point|null=null
  pointerScreen:Point|null=null
  preservedViewSession=-1
  /** Host-owned initial viewport fit request for newly opened/imported files.
   * Never persisted or inferred from document contents. */
  initialFitSession=-1
  requestInitialFit(session = this.sessionGeneration) {
    if (this.preservedViewSession === session) return
    const { x, y, zoom } = this.state.view
    if (x === 40 && y === 40 && zoom === 1) this.initialFitSession = session
  }
  state: EditorState
  private listeners = new Set<() => void>()
  private revealListeners = new Set<() => void>()
  private revealSerial = 0
  private revealRequest: { ids: string[]; nonce: number; session: number; documentId: string; pageId: string } | null = null
  private undoStack: HistoryEntry[] = []
  private redoStack: HistoryEntry[] = []
  // Per-tab undo/redo histories. A shared Editor serves every workspace tab;
  // switching tabs must not erase the previous tab's undo stack.
  private tabHistories = new Map<string, { undo: HistoryEntry[]; redo: HistoryEntry[]; core: ReturnType<typeof createEditingHistory> }>()
  private historyCore: ReturnType<typeof createEditingHistory> | null = null
  private readonly validatedPublications=new WeakSet<DesignDocument>()
  private publicationValid(document:DesignDocument){
    return immutableDocument(document)&&(this.validatedPublications.has(document)||validatedPreparedPublication(document))
  }
  private validatePublication(document:DesignDocument,source:DesignDocument,scope?:import('./model').DocumentValidationScope):DesignDocument{
    if(this.publicationValid(document))return document
    // Validate the private copy itself before certifying it. A page-scoped
    // check never mints a whole-document validation receipt, while still
    // preserving immutable node sharing and producer transition witnesses.
    if (immutableDocument(source)) {
      const witnessed = documentTransitionNodeIds(source, document)
      const captured = immutableDocument(document) ? document : (witnessed ? captureImmutableTransition(source, document, [...witnessed]) : undefined)
        ?? (!scope ? captureImmutable(document) : undefined)
      if (captured) {
        if (document !== captured) inheritDocumentTransition(document, captured)
        let effectiveScope = scope
        let wholeDocPreserved = false
        if (witnessed && this.publicationValid(source) && source.pages === captured.pages) {
          const rootKeys = Object.keys(source) as (keyof DesignDocument)[]
          const sameRoots = rootKeys.length === Object.keys(captured).length &&
            rootKeys.every(k => k === 'nodes' || (Object.hasOwn(captured, k) && Object.is(source[k], captured[k])))
          if (sameRoots) {
            const scopeSet = scope ? new Set(scope.ids) : undefined
            let preservesWholeDoc = true
            let preservesRefsAndGuides = true
            for (const id of witnessed) {
              if (scopeSet && !scopeSet.has(id)) { preservesWholeDoc = false; break }
              const oldNode = projectedNode(source,id), nextNode = projectedNode(captured,id)
              if (!oldNode || !nextNode || oldNode.children.length !== nextNode.children.length) {
                preservesWholeDoc = false; break
              }
              if (oldNode.children !== nextNode.children) {
                const seen = new Set(oldNode.children)
                if (seen.size !== oldNode.children.length || nextNode.children.some(c => !seen.delete(c))) {
                  preservesWholeDoc = false; break
                }
              }
              if (oldNode.guides !== nextNode.guides || oldNode.component !== nextNode.component ||
                  oldNode.componentSet !== nextNode.componentSet || oldNode.instance !== nextNode.instance ||
                  oldNode.instanceOrigin !== nextNode.instanceOrigin || oldNode.connector !== nextNode.connector ||
                  oldNode.mask !== nextNode.mask || oldNode.maskChain !== nextNode.maskChain) {
                preservesRefsAndGuides = false
              }
            }
            wholeDocPreserved = preservesWholeDoc
            if (!scope && preservesWholeDoc && preservesRefsAndGuides && witnessed.size > 0 && source.pages.length > 0) {
              effectiveScope = { pageId: source.pages[0].id, ids: [...witnessed] }
            }
          }
        }
        validateDocument(captured, effectiveScope)
        if (!scope || wholeDocPreserved) {
          this.validatedPublications.add(captured)
        }
        return captured
      }
    }
    validateDocument(document,scope)
    return document
  }
  private posePublication(before:DesignDocument,patches:Record<string,Partial<DesignNode>>,reuseOwnedPose=false){
    // Shape masks keep the original live-document handoff; their coverage window
    // has a separate pixel receipt. A visible effect stays on the node, so a
    // transform-only pose is still that node's authored document.
    if (Object.keys(patches).some(id => !projectedNode(before,id) || projectedNode(before,id).mask)) return
    const next=producePoseDocument(before,patches,reuseOwnedPose,this.transaction ? this.state.doc : undefined)
    if(next&&this.publicationValid(before)&&immutableDocument(next))this.validatedPublications.add(next)
    const origin = next && next !== before
      ? (poseDocumentSource(before, next) ? before : (() => {
          const base = scenePoseSource(next)?.document
          return base && poseDocumentSource(base, next) ? base : undefined
        })())
      : undefined
    if (next && origin && (reuseOwnedPose || immutableDocument(next))) {
      this.pickContexts.set(next, { nodes: tableIdentity(next), pages: next.pages, version: this.state.version,
        parents: new PoseTopology(next, { document: origin, topology: this.pickContext(origin).parents }),
        matrices: new Map(), ownedPose: true })
    }
    return next
  }
  private transaction: (History & { placement?: CanvasMoveIntent & { document: DesignDocument }; movePreview?: {source:DesignDocument;document:DesignDocument;published:DesignDocument;key:string;parents:ParentMap;epoch:object;translation:TranslationPreviewPlan}; dropIndex?: CanvasDropIndex; placementSizing?: Map<string, DesignNode['sizing']>; flow?: { base: DesignDocument; sizing: Map<string, DesignNode['sizing']> }; previewBase?: DesignDocument; layoutPreview?: boolean; copy?: { document: DesignDocument; roots: string[]; originals: string[]; flowSizing: Map<string, DesignNode['sizing']> }; subscriberFailure?: { error: unknown } }) | null = null
  private propertyPreview: {
    lease: PropertyPreviewLease; history: History; session: number; revision: number
    targets: readonly PaintColorTarget[]; document: DesignDocument; draft: SolidFillDraft
    valid: boolean; trace: number
    settlement?: Readonly<{ document: DesignDocument; revision: number }>
  } | null = null
  // Internal reentrancy guard, not a capability exposed to UI callbacks.
  private propertyPreviewWrite = 0
  private transientPreview: {
    base: DesignDocument
    preview: DesignDocument
    session: number
    version: number
    page: string
    overPropertyPreview: boolean
  } | null = null
  private transientPreviewWrite = 0
  /** Persistence must use authored state, never an uncommitted property or hover preview. */
  get authoredDocument() {
    const owner = this.propertyPreview
    // A replaced document is never masked by a stale lease. A newer selection
    // alone does not promote our own uncommitted preview to authored content.
    if (owner && this.transaction === owner.history &&
      this.sessionGeneration === owner.session && this.state.version === owner.revision &&
      (this.state.doc === owner.document || (this.transientPreview?.overPropertyPreview &&
        this.transientPreview.base === owner.document && this.state.doc === this.transientPreview.preview))) {
      return owner.history.doc
    }
    const transient = this.transientPreview
    if (transient && this.sessionGeneration === transient.session &&
      this.state.version === transient.version && this.state.doc === transient.preview) {
      return transient.base
    }
    return this.state.doc
  }
  get propertyPreviewActive() { return this.propertyPreview !== null }
  get transientPreviewActive() { return this.transientPreview !== null }
  /** Render a live non-destructive canvas preview (e.g. while hovering inspector
   * dropdowns/swatches) without pushing undo history or dirtying save state. */
  setTransientPreview(patcher: (draft: DesignDocument) => void): boolean {
    if (this.disposed || this.state.busy) return false
    if (this.transaction && !this.propertyPreview) return false
    const current = this.transientPreview
    const base = current && current.session === this.sessionGeneration &&
      current.version === this.state.version && this.state.doc === current.preview
      ? current.base
      : (this.transientPreview = null, this.state.doc)
    const overPropertyPreview = this.propertyPreview !== null
    try {
      const authored = produceDocumentDraft(base, draft => { patcher(draft as DesignDocument) })
      if (authored === base) {
        if (this.transientPreview) this.clearTransientPreview()
        return true
      }
      if (authored.fonts !== base.fonts) activateDocumentFonts(authored)
      const paused = this.pausesSmartLayout
      const resolvedLayout = kernelLayout(authored, base, true, paused, this.state.page)
      const laid = paused ? rebasePausedSmartLayouts(base, resolvedLayout) : resolvedLayout
      const preview = shareDocument(base, laid)
      const changed = documentTransitionNodeIds(base, preview)
      if (changed) {
        for (const id of changed) {
          const n = preview.nodes[id]
          if (n && n !== base.nodes[id]) invalidateGeometry(n)
        }
      }
      this.transientPreview = {
        base,
        preview,
        session: this.sessionGeneration,
        version: this.state.version,
        page: this.state.page,
        overPropertyPreview,
      }
      this.transientPreviewWrite++
      try {
        this.setState({ doc: preview })
      } finally {
        this.transientPreviewWrite--
      }
      return true
    } catch {
      return false
    }
  }
  /** Restore the pre-hover document if a transient preview is currently active. */
  clearTransientPreview() {
    const active = this.transientPreview
    if (!active) return
    this.transientPreview = null
    if (this.disposed) return
    if (this.sessionGeneration === active.session && this.state.version === active.version && this.state.doc === active.preview) {
      if (active.preview.fonts !== active.base.fonts) activateDocumentFonts(active.base)
      const changed = documentTransitionNodeIds(active.base, active.preview)
      if (changed) {
        for (const id of changed) {
          const n = active.base.nodes[id]
          if (n) invalidateGeometry(n)
        }
      }
      this.transientPreviewWrite++
      try {
        this.setState({ doc: active.base })
      } finally {
        this.transientPreviewWrite--
      }
    }
  }
  private repeatedDuplicate: (DuplicationRepeat & { document: DesignDocument; session: number; revision: number; pageId: string }) | null = null
  private clipboard: {
    nodes: Record<string, DesignNode>
    roots: string[]
    document: DesignDocument
    selection?: string[]
    placements?: Record<string, { transform: Matrix; outsideX: boolean; outsideY: boolean }>
    /** Internal capability; never accepted from serialized clipboard payloads. */
    sourceSession?: number
    /** Same-session cut destination, recorded only after successful removal. */
    cutSource?: { parent: string; page: string }
    /** Root ids created by pasteUnderSourceParents() from this clipboard. */
    sourceParentPastedRoots?: Set<string>
    /** Root ids created by any paste from this clipboard, used to keep
     * repeated pastes as siblings instead of nesting into a pasted copy. */
    pastedRoots?: Set<string>
    /** Last packet serialized by exportClipboard() for this in-memory session copy. */
    exportedPacket?: string
    exportedSnapshot?: ClipboardRenderSnapshot
    cutParents?: Record<string, string> // Cut roots' same-document source parents, restored when live.
  } | null = null
  private readonly cameraState = new CameraState(undefined, () => interfacePreference.getSnapshot().rememberViewport)
  private readonly pageViews = new Map<string, View>()
  private pageViewsScope = ''
  private readonly pageSelections = new Map<string, string[]>()
  private pageSelectionsScope = ''
  private readonly layerDisclosures = new Map<string, Record<UiMode, Map<string, boolean>>>()
  private readonly layerDisclosureListeners = new Set<() => void>()
  private currentPageViewsScope(docId = this.state.doc.id) { return `${this.sessionEpoch}:${docId}` }
  private layerDisclosureStore(docId = this.state.doc.id) {
    let store = this.layerDisclosures.get(docId)
    if (!store) {
      store = { figma: new Map<string, boolean>(), sketch: new Map<string, boolean>() }
      this.layerDisclosures.set(docId, store)
      while (this.layerDisclosures.size > 16) {
        const oldest = this.layerDisclosures.keys().next().value
        if (oldest !== undefined) this.layerDisclosures.delete(oldest)
      }
    }
    return store
  }
  layerDisclosureOverrides(uiMode: UiMode = 'figma'): ReadonlyMap<string, boolean> {
    const doc = this.state.doc
    const raw = this.layerDisclosures.get(doc.id)?.[uiMode]
    if (!raw || !raw.size) return new Map()
    const pruned = new Map<string, boolean>()
    for (const [id, expanded] of raw) {
      if (doc.nodes[id]) pruned.set(id, expanded)
    }
    return pruned
  }
  isLayerExpanded(id: string, uiMode: UiMode = 'figma'): boolean {
    const doc = this.state.doc
    const target = doc.nodes[id]
    if (!target) return false
    const overrides = this.layerDisclosures.get(doc.id)?.[uiMode] ?? new Map<string, boolean>()
    let depth = 0
    const parents = this.parentMap(doc)
    for (let cur = parents.get(id); cur && doc.nodes[cur]; cur = parents.get(cur)) depth++
    return layerExpanded(target, depth, { rootFramesOpen: uiMode === 'sketch', overrides })
  }
  setLayerExpanded(id: string, expanded: boolean, uiMode: UiMode = 'figma'): void {
    const doc = this.state.doc
    if (!doc.nodes[id]) return
    const map = this.layerDisclosureStore(doc.id)[uiMode]
    if (map.get(id) === expanded) return
    map.set(id, expanded)
    for (const listener of this.layerDisclosureListeners) listener()
  }
  syncLayerDisclosures(byLayout: Record<UiMode, ReadonlyMap<string, boolean>>): void {
    const doc = this.state.doc
    const store = this.layerDisclosureStore(doc.id)
    let changed = false
    for (const mode of ['figma', 'sketch'] as const) {
      const incoming = byLayout[mode]
      const current = store[mode]
      let same = incoming.size === current.size
      if (same) {
        for (const [id, value] of incoming) {
          if (current.get(id) !== value) { same = false; break }
        }
      }
      if (!same) {
        store[mode] = new Map(incoming)
        changed = true
      }
    }
    if (changed) {
      for (const listener of this.layerDisclosureListeners) listener()
    }
  }
  subscribeLayerDisclosures(listener: () => void): () => void {
    this.layerDisclosureListeners.add(listener)
    return () => { this.layerDisclosureListeners.delete(listener) }
  }
  /** Session-scoped per-page camera (Figma parity). Returns a defensive copy. */
  pageView(pageId: string): View | undefined {
    if (this.pageViewsScope !== this.currentPageViewsScope() || !this.state.doc.pages.some(p => p.id === pageId)) return undefined
    const saved = this.pageViews.get(pageId)
    return saved ? { ...saved } : undefined
  }
  private releaseCameraLifecycle: (() => void) | undefined
  restoredCamera = false
  private saveCamera = () => {
    this.cameraState.remember(this.state.doc.id, this.state.page, this.temporaryZoom?.view ?? this.effectiveView())
    this.cameraState.flush()
  }
  private sessionEpoch = 0
  get sessionGeneration() { return this.sessionEpoch }
  get interactionActive() { return this.transaction !== null }
  /** Mac Figma paste steps 10px right and down. Duplicate (⌘D) stays on the repeat path. */
  private duplicateOffset = 10
  private disposed = false
  private geometryJob: ResidentGeometryWorker | null = new ResidentGeometryWorker(() => new GeometryCancelled())
  constructor(doc = demo()) {
    doc = kernelLayout(doc)
    this.state = {
      doc,
      page: firstRealPageId(doc),
      selection: [],
      hover: null,
      hoverSource: null,
      tool: 'select', commentSelection:undefined, commentDraft:undefined,
      view: { x: 30, y: 35, zoom: 1 },
      scrollWheelZoom: (() => {
        try { return typeof window !== 'undefined' && window.localStorage.getItem('forma-scroll-wheel-zoom') === 'true' }
        catch { return false }
      })(),
      grid: false,
      checkerboard: false,
      snap: true,
      snapPixels: true,
      pixelGrid: true,
      pixelPreview: 0,
      lastPixelPreview: 1,
      message: '就绪',
      messageSerial: 0,
      busy: false,
      widthStroke: 0,
      pencil: defaultPencil(interfacePreference.getSnapshot().uiMode !== 'sketch' && interfacePreference.getSnapshot().sketchAppearance === 'dark'),
      brush: defaultBrush(),marker:defaultMarker(),'washi-tape':defaultTape(),
      bucket: { color: '#000000' },
      editingVertex: null, editingVertices: [], editingHandle: null, vectorEditLatched: false,
      renamingLayer: null,
      version: 0,
    }
    this.pageViewsScope = this.currentPageViewsScope(doc.id)
    this.pageViews.set(this.state.page, { ...this.state.view })
    this.pageSelectionsScope = this.pageViewsScope
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' &&
        typeof window.removeEventListener === 'function') {
      const remove = window.removeEventListener.bind(window)
      window.addEventListener('pagehide', this.saveCamera)
      this.releaseCameraLifecycle = () => remove('pagehide', this.saveCamera)
    }
  }
  private committedEditReceipts = new WeakMap<object, CommittedEditReceipt>()
  private amendableHistoryEntries = new WeakMap<CommittedEditReceipt, HistoryEntry>()
  /** Result of the most recent change() call; used by deferred input fields to
   * distinguish a legal layout/clamp no-op from a rejected or blocked edit. */
  lastChangeOutcome: 'idle' | 'committed' | 'unchanged' | 'rejected' = 'idle'
  /** Only this editor's actual change/undo/redo result can resolve a receipt.
   * Copies/JSON never carry receipt authority; this grants no mutation permission. */
  committedEditReceipt(result: unknown): CommittedEditReceipt | undefined {
    return result !== null && typeof result === 'object' ? this.committedEditReceipts.get(result) : undefined
  }
  private editListeners = new Set<(event: EditorEditEvent) => void>()
  subscribeEdits = (fn: (event: EditorEditEvent) => void) => {
    this.editListeners.add(fn)
    return () => { this.editListeners.delete(fn) }
  }
  private publishEdit(kind: EditorEditEvent['kind'], summary: string, source: EditorEditEvent['source'] = 'user',
    identity?: Readonly<Pick<EditorEditEvent, 'documentId' | 'session' | 'revision'>>) {
    const owner = identity ?? { documentId: this.state.doc.id, session: this.sessionGeneration, revision: this.state.version }
    const event: EditorEditEvent = { ...owner, source, kind, summary: (source === 'automation' ? (kind === 'edit' ? 'API 文档修改' : kind === 'undo' ? 'API 撤销' : 'API 重做') : summary).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) || '编辑' }
    for (const listener of this.editListeners) { try { listener({ ...event }) } catch { /* An audit sink must never undo or reject an editor commit. */ } }
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  /** Zoom readout only. A parked wheel camera must not re-render the whole editor. */
  private cameraListeners = new Set<() => void>()
  subscribeCamera = (fn: () => void) => {
    this.cameraListeners.add(fn)
    return () => { this.cameraListeners.delete(fn) }
  }
  private publishCamera() {
    for (const fn of this.cameraListeners) {
      try { fn() } catch { /* A readout must not roll back the parked camera. */ }
    }
  }
  snapshot = () => this.state
  subscribeReveal = (fn: () => void) => {
    this.revealListeners.add(fn)
    return () => {
      this.revealListeners.delete(fn)
    }
  }
  revealSnapshot = () => this.revealRequest
  /** Canvas rotation while the GPU path has not published a document preview.
   * Panels read this directly so the angle field is not held back by the
   * 80ms panel snapshot. */
  liveRotation: LiveRotation | null = null
  private liveRotationListeners = new Set<() => void>()
  subscribeLiveRotation = (fn: () => void) => {
    this.liveRotationListeners.add(fn)
    return () => { this.liveRotationListeners.delete(fn) }
  }
  setLiveRotation(next: LiveRotation | null) {
    if (this.disposed || sameLiveRotation(this.liveRotation, next)) return
    this.liveRotation = next
    for (const fn of this.liveRotationListeners) {
      try { fn() } catch { /* Angle feedback must not reject the gesture. */ }
    }
  }
  /** Move/resize/scale pointer geometry while a canvas transaction holds the
   * inspector snapshot. X/Y/W/H read this instead of rebuilding the tree. */
  liveGeometry: LiveGeometry | null = null
  private liveGeometryListeners = new Set<() => void>()
  subscribeLiveGeometry = (fn: () => void) => {
    this.liveGeometryListeners.add(fn)
    return () => { this.liveGeometryListeners.delete(fn) }
  }
  setLiveGeometry(next: LiveGeometry | null) {
    if (this.disposed || sameLiveGeometry(this.liveGeometry, next)) return
    this.liveGeometry = next
    for (const fn of this.liveGeometryListeners) {
      try { fn() } catch { /* A readout must not reject the gesture. */ }
    }
  }
  liveArrangement: {
    document: DesignDocument
    page: string
    session: number
    selection: readonly string[]
    reference?: string
    patches: Readonly<Record<string, { transform: Matrix }>>
  } | null = null
  private liveArrangementListeners = new Set<() => void>()
  subscribeLiveArrangement = (fn: () => void) => {
    this.liveArrangementListeners.add(fn)
    return () => { this.liveArrangementListeners.delete(fn) }
  }
  setLiveArrangement(next: Editor['liveArrangement']) {
    if (this.disposed || this.liveArrangement === next) return
    this.liveArrangement = next
    for (const listener of this.liveArrangementListeners) {
      try { listener() } catch { /* Preview subscribers do not own document edits. */ }
    }
  }
  /** Blur endpoint and zoom-focus readout while a canvas transaction holds the
   * inspector snapshot. Cleared when that transaction ends. */
  liveBlur: LiveBlur | null = null
  private liveBlurListeners = new Set<() => void>()
  subscribeLiveBlur = (fn: () => void) => {
    this.liveBlurListeners.add(fn)
    return () => { this.liveBlurListeners.delete(fn) }
  }
  setLiveBlur(next: LiveBlur | null) {
    if (this.disposed || sameLiveBlur(this.liveBlur, next)) return
    this.liveBlur = next
    for (const fn of this.liveBlurListeners) {
      try { fn() } catch { /* Blur readout must not reject the gesture. */ }
    }
  }
  /** Custom rotation origin of the current selection. The canvas edits it and
   * resets it on selection changes; the panels and the transform commands read
   * it so canvas drags and typed angles turn around the same point. */
  selectionPivot: SelectionPivot | null = null
  private selectionPivotListeners = new Set<() => void>()
  subscribeSelectionPivot = (fn: () => void) => {
    this.selectionPivotListeners.add(fn)
    return () => { this.selectionPivotListeners.delete(fn) }
  }
  setSelectionPivot(next: SelectionPivot | null) {
    if (this.disposed || sameSelectionPivot(this.selectionPivot, next)) return
    this.selectionPivot = next
    for (const fn of this.selectionPivotListeners) {
      try { fn() } catch { /* Rotation origin is UI state, not document data. */ }
    }
  }
  private viewport: { width: number; height: number } = { width: 1000, height: 800 }
  setViewportSize(width: number, height: number) {
    if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
      this.viewport = { width, height }
    }
  }
  viewportSize(): { width: number; height: number } {
    return { ...this.viewport }
  }
  /** Panel-originated camera request: bring these ids into view. The canvas
   * owns the viewport size and applies the minimal pan; canvas clicks never
   * emit this, so selecting on-canvas keeps the camera perfectly still. */
  requestReveal(ids: string[]) {
    if (this.disposed) return
    const unique = [...new Set(ids)].filter((id) => !!this.state.doc.nodes[id])
    if (!unique.length) return
    this.revealRequest = {
      ids: unique, nonce: ++this.revealSerial, session: this.sessionGeneration,
      documentId: this.state.doc.id, pageId: this.state.page,
    }
    for (const fn of this.revealListeners) fn()
  }
  consumeReveal(nonce: number) {
    if (this.revealRequest?.nonce !== nonce) return false
    this.revealRequest = null
    for (const fn of this.revealListeners) fn()
    return true
  }
  private panelState: Omit<EditorState, 'view'> | undefined
  private panelStateSource: EditorState | undefined
  private clearDeferredPanelCommit() {}
  /** Compare a state to an existing view-free snapshot without allocating a
   * rest copy or Object.keys array for every subscriber on every frame. */
  private samePanelStateExceptView(cached: Omit<EditorState, 'view'>): boolean {
    const state = this.state
    let count = 0
    for (const key in state) {
      if (key === 'view') continue
      count++
      if ((state as unknown as Record<string, unknown>)[key] !== (cached as unknown as Record<string, unknown>)[key]) return false
    }
    let cachedCount = 0
    for (const key in cached) cachedCount++
    return count === cachedCount
  }
  /** The panel snapshot a canvas gesture release published, for panels that
   * adopt it one transition late (see usePanelSnapshot). Nothing else reads it. */
  private panelRelease: Omit<EditorState, 'view'> | undefined
  private panelReleaseState: EditorState | undefined
  isPanelRelease = (snapshot: Omit<EditorState, 'view'>) => this.panelRelease === snapshot
  /** Panels do not consume the camera. Preserve their immutable snapshot during
   * navigation so a pointer sample does not rebuild the layer tree/inspector. */
  panelSnapshot = () => {
    const state = this.state
    if (this.panelState && this.panelStateSource === state && this.panelReleaseState === undefined) return this.panelState
    // A canvas preview transaction or live property draft keeps the authored
    // Layers/Inspector tree; the color picker owns its draft, so panels do not re-render per sample.
    // Angle, blur endpoints, and zoom focus use their live readouts, not this snapshot.
    // Keep panel controls on the authored document while a transient hover preview
    // is active so inspector pickers never flicker or reset on pointer move.
    if (this.transientPreview && this.panelState &&
      state.page === this.panelState.page &&
      state.selection === this.panelState.selection && state.tool === this.panelState.tool &&
      state.renamingLayer === this.panelState.renamingLayer &&
      state.doc.id === this.panelState.doc.id) return this.panelState
    if (this.transaction && !this.transaction.layoutPreview && this.panelState &&
      state.page === this.panelState.page &&
      state.selection === this.panelState.selection && state.tool === this.panelState.tool &&
      state.renamingLayer === this.panelState.renamingLayer &&
      state.doc.id === this.panelState.doc.id) return this.panelState
    if (!this.panelState || !this.samePanelStateExceptView(this.panelState)) {
      const { view: _view, ...next } = state
      if (this.transientPreview) next.doc = this.authoredDocument
      this.panelState = next
    }
    this.panelStateSource = state
    // The first snapshot read after a gesture release is the released one
    // unless a newer change got there first; either way it is consumed.
    if (this.panelReleaseState !== undefined) {
      this.panelRelease = this.panelReleaseState === state ? this.panelState : undefined
      this.panelReleaseState = undefined
    }
    return this.panelState
  }
  private canvasState: Omit<EditorState, 'view'> | undefined
  private canvasStateSource: EditorState | undefined
  /** View-free snapshot for the canvas shell. Unlike panelSnapshot nothing is
   * held back during a canvas transaction: overlays must see drag previews, so
   * every committed change republishes and only camera-only writes keep the
   * previous identity. Camera readout goes through subscribeCamera, not here. */
  canvasSnapshot = () => {
    const state = this.state
    if (this.canvasState && this.canvasStateSource === state) return this.canvasState
    if (!this.canvasState || !this.samePanelStateExceptView(this.canvasState)) {
      const { view: _view, ...next } = state
      this.canvasState = next
    }
    this.canvasStateSource = state
    return this.canvasState
  }
  /** Committed camera for canvas children that follow every view write. The
   * identity changes with each camera commit, pan or zoom alike. */
  viewSnapshot = () => this.state.view
  private pencilAppearanceTuned = false
  private applyingPencilLayout = false
  set(patch: Partial<EditorState>) {
    if (patch.pencil && !this.applyingPencilLayout && this.pencilAppearanceEdited(this.state.pencil, patch.pencil))
      this.pencilAppearanceTuned = true
    if (this.transaction && !this.propertyPreview) {
      const transaction = this.transaction
      this.setState(patch, error => { transaction.subscriberFailure ??= { error } }, undefined, true)
      return
    }
    this.setState(patch)
  }
  private pencilAppearanceEdited(previous: PencilSettings, next: PencilSettings) {
    return previous.width !== next.width ||
      previous.color.toLowerCase() !== next.color.toLowerCase() || previous.cap !== next.cap || previous.join !== next.join
  }
  /** Untouched pencil width and color follow layout and canvas theme; hand-set or sampled appearance stays. */
  applyPencilLayout(uiMode: 'figma' | 'sketch', dark = false) {
    if (this.disposed || this.pencilAppearanceTuned) return
    const color = uiMode === 'sketch' ? SKETCH_PENCIL_COLOR : dark ? DARK_PENCIL_COLOR : '#000000'
    const width = uiMode === 'sketch' ? 1 : 3
    if (this.state.pencil.color.toLowerCase() === color.toLowerCase() && this.state.pencil.width === width) return
    this.applyingPencilLayout = true
    try { this.set({ pencil: { ...this.state.pencil, color, width } }) }
    finally { this.applyingPencilLayout = false }
  }
  /** Only accepted commit publications opt into this notification-error channel.
   * Public set and all failures before the listener loop retain throwing behavior. */
  private setState(
    patch: Partial<EditorState>,
    onSubscriberError?: (error: unknown) => void,
    cameraWrite?: 'command' | 'coalesced',
    continueAfterSubscriberError = false,
  ) {
    let propertyNavigationCurrent: (() => boolean) | undefined
    if (this.transientPreview && !this.transientPreviewWrite) {
      if (patch.doc && patch.doc !== this.state.doc) {
        // Real document writes supersede transient hover previews.
        this.transientPreview = null
      } else if ((patch.page !== undefined && patch.page !== this.state.page) ||
        (patch.selection !== undefined && JSON.stringify(patch.selection) !== JSON.stringify(this.state.selection)) ||
        (patch.tool !== undefined && patch.tool !== this.state.tool)) {
        this.clearTransientPreview()
      }
    }
    const sketchStickyColorSelection = this.propertyPreview !== null && interfacePreference.getSnapshot().uiMode === 'sketch' && patch.doc === undefined && patch.page === undefined && patch.tool === undefined && patch.selection !== undefined && JSON.stringify(patch.selection) !== JSON.stringify(this.state.selection)
    if (this.propertyPreview && !this.propertyPreviewWrite && !this.transientPreviewWrite && !sketchStickyColorSelection) {
      if (patch.doc && patch.doc !== this.state.doc) {
        // An externally adopted snapshot supersedes the lease. Never restore its
        // base over the newer document or selection, including a same-id load.
        this.retirePropertyPreview(ActionReason.superseded)
      } else if ((patch.page !== undefined && patch.page !== this.state.page) ||
        (patch.selection !== undefined && JSON.stringify(patch.selection) !== JSON.stringify(this.state.selection))) {
        const owner = this.propertyPreview, before = this.state, session = this.sessionGeneration
        const selection = JSON.stringify(before.selection)
        // A legitimate color commit replaces its preview root and may advance
        // one revision. Only that private settlement receipt can authorize the
        // old navigation intent; synchronous subscribers cannot substitute a
        // newer document/session, revision or navigation state.
        propertyNavigationCurrent = () => {
          const expected = owner.settlement ?? { document: before.doc, revision: before.version }
          return !this.disposed && !this.transaction && !this.propertyPreview && this.sessionGeneration === session &&
            this.state.doc === expected.document && this.state.version === expected.revision &&
            this.state.page === before.page && JSON.stringify(this.state.selection) === selection &&
            (patch.page === undefined || this.state.doc.pages.some(page => page.id === patch.page)) &&
            (patch.selection === undefined || patch.selection.every(id => !!this.state.doc.nodes[id])) &&
            // An explicitly supplied old root/version cannot undo the commit
            // while applying what was otherwise a navigation-only change.
            (patch.doc === undefined || patch.doc === expected.document) &&
            (patch.version === undefined || patch.version === expected.revision)
        }
        if (!this.settleOwnedPropertyPreview('navigation') || !propertyNavigationCurrent()) return
      }
    }
    if (patch.doc && this.propertyPreview && this.propertyPreviewWrite) this.propertyPreview.document = patch.doc
    // Pure navigation must not unmount an invalid or composing document input.
    // Document mutations have already updated history and are fenced at their UI boundary.
    if (!patch.doc && ((patch.page !== undefined && patch.page !== this.state.page) ||
      (patch.selection !== undefined && JSON.stringify(patch.selection) !== JSON.stringify(this.state.selection)))) {
      const before = this.state, session = this.sessionGeneration, transaction = this.transaction
      const selection = JSON.stringify(before.selection)
      if (!commitPendingEdits(this, sketchStickyColorSelection ? { deferNavigation: true } : undefined)) return
      // Ordinary text/property input may legitimately advance the authored root
      // and revision. It must not carry an older navigation intent into a load
      // or overwrite navigation performed by a synchronous commit subscriber.
      if (this.disposed || this.sessionGeneration !== session || this.state.doc.id !== before.doc.id ||
        this.state.page !== before.page || JSON.stringify(this.state.selection) !== selection ||
        this.transaction !== transaction ||
        (this.state.doc !== before.doc && ((patch.page !== undefined && !this.state.doc.pages.some(page => page.id === patch.page)) ||
          (patch.selection !== undefined && !patch.selection.every(id => !!this.state.doc.nodes[id]))))) return
    }
    if (propertyNavigationCurrent && !propertyNavigationCurrent()) return
    // A direct camera write supersedes any coalesced wheel write still parked
    // in this frame — otherwise the rAF commit would silently roll the caller's
    // zoom back to the pre-click wheel camera.
    const navigationChanged = (patch.page !== undefined && patch.page !== this.state.page) ||
      (patch.doc !== undefined && patch.doc.id !== this.state.doc.id)
    if (navigationChanged) {
      const outgoing = this.temporaryZoom?.view ?? this.effectiveView()
      this.cameraState.remember(this.state.doc.id, this.state.page, outgoing)
      const targetDoc = patch.doc || this.state.doc
      const targetScope = this.currentPageViewsScope(targetDoc.id)
      if (this.pageViewsScope !== targetScope) {
        this.pageViews.clear()
        this.pageViewsScope = targetScope
      } else {
        const normalizedOutgoing = savedCamera(outgoing) ?? this.state.view
        this.pageViews.set(this.state.page, { ...normalizedOutgoing })
      }
      this.temporaryZoom = null
      this.discardPendingView()
      if (patch.view === undefined) {
        const doc = targetDoc
        const page = patch.page || this.state.page
        const sessionView = this.pageViewsScope === targetScope && doc.pages.some(p => p.id === page)
          ? this.pageViews.get(page) : undefined
        const saved = sessionView ? { view: sessionView }
          : interfacePreference.getSnapshot().rememberViewport
            ? this.cameraState.recall(doc.id, doc.pages.map(p => p.id), page, true)
            : undefined
        patch = { ...patch, view: saved?.view ? { ...saved.view } : { x: 40, y: 40, zoom: 1 } }
      }
    }
    if (this.temporaryZoom && this.temporaryZoom.session !== this.sessionGeneration) this.temporaryZoom = null
    if (patch.view !== undefined) {
      this.discardPendingView()
      const view = savedCamera(patch.view)
      const accepted = view && (!this.temporaryZoom || view.zoom === 1) ? view : undefined
      if (accepted && cameraWrite === 'coalesced' && !navigationChanged)
        transferNavigationInput(this, patch.view, accepted)
      patch = { ...patch, view: accepted ?? this.state.view }
    }
    const next = { ...this.state, ...patch }; if (patch.tool !== undefined) next.vectorEditLatched = nextVectorEditLatch(patch.tool, patch.vectorEditLatched ?? this.state.vectorEditLatched)
    if (next.alignmentReference && (navigationChanged || next.selection.length < 2 ||
        !next.selection.includes(next.alignmentReference) ||
        !next.doc.nodes[next.alignmentReference]?.visible || next.doc.nodes[next.alignmentReference].locked ||
        (patch.selection && (next.selection.length !== this.state.selection.length ||
          next.selection.some((id, index) => id !== this.state.selection[index]))))) {
      next.alignmentReference = undefined
    }
    if (next.sketchFadeEdit && (navigationChanged || next.tool !== 'select' ||
        !next.doc.nodes[next.sketchFadeEdit.id]?.sketchFade)) next.sketchFadeEdit = undefined
    if (next.sketchColorHover && (navigationChanged || next.doc !== this.state.doc || patch.selection))
      next.sketchColorHover = undefined
    if (next.sketchWire && (navigationChanged || next.doc !== this.state.doc || next.tool !== 'select' ||
        !next.selection.length || !patch.sketchWire && patch.selection)) next.sketchWire = false
    if (next.frameCrop && (navigationChanged || next.tool !== 'select' ||
        next.selection.length !== 1 || next.selection[0] !== next.frameCrop ||
        next.doc.nodes[next.frameCrop]?.kind !== 'frame'))
      next.frameCrop = null
    // Explicit raw messages supersede presentation tags even when text is equal.
    // Selection/camera updates do not shorten the existing notification lifetime.
    if (Object.prototype.hasOwnProperty.call(patch, 'message') &&
        !Object.prototype.hasOwnProperty.call(patch, 'messagePresentation')) next.messagePresentation = undefined
    if (Object.prototype.hasOwnProperty.call(patch, 'message'))
      next.messageSerial = (this.state.messageSerial ?? 0) + 1
    if(next.page!==this.state.page||next.doc.id!==this.state.doc.id){this.pointerLocation=null;this.pointerScreen=null}
    if (next.page !== this.state.page || (next.hover && patch.doc &&
      !interactivePath(next.doc, next.page, next.hover, next.hoverSource === 'layers').length)) {
      next.hover = null
      next.hoverSource = null
    }
    if (next.doc !== this.state.doc || next.version !== this.state.version)
      forgetPreparedDocumentEncoding(this.state.doc)
    if (next.doc !== this.state.doc) syncRememberedFlipAxes(this.state.doc, next.doc, documentTransitionNodeIds(this.state.doc, next.doc))
    const nextPivot = next.doc !== this.state.doc ? selectionPivotForRotation(this, next.doc, next.page, next.selection) : null
    this.state = next
    if (nextPivot) this.setSelectionPivot(nextPivot)
    if (patch.view !== undefined) {
      this.commandView = cameraWrite === 'command' ? next.view : undefined
      if (!(next.view.x === 40 && next.view.y === 40 && next.view.zoom === 1)) this.initialFitSession = -1
    }
    const nextScope = this.currentPageViewsScope(next.doc.id)
    if (nextScope !== this.pageViewsScope) {
      this.pageViews.clear()
      this.pageViewsScope = nextScope
    } else if (patch.doc !== undefined) {
      const validPages = new Set(next.doc.pages.map(p => p.id))
      for (const id of this.pageViews.keys()) if (!validPages.has(id)) this.pageViews.delete(id)
    }
    if (nextScope !== this.pageSelectionsScope) {
      this.pageSelections.clear()
      this.pageSelectionsScope = nextScope
    } else if (patch.doc !== undefined) {
      const validPages = new Set(next.doc.pages.map(p => p.id))
      for (const id of this.pageSelections.keys()) if (!validPages.has(id)) this.pageSelections.delete(id)
    }
    if (patch.view !== undefined || navigationChanged) {
      const activeView = this.temporaryZoom?.view ?? next.view
      const normalizedActive = savedCamera(activeView) ?? next.view
      this.pageViews.set(next.page, { ...normalizedActive })
      this.cameraState.remember(next.doc.id, next.page, activeView)
    }
    if (patch.view !== undefined) this.publishCamera()
    // Notification callbacks do not inherit the internal preview capability.
    const propertyWrite = this.propertyPreviewWrite
    this.propertyPreviewWrite = 0
    let deferredFailure: { error: unknown } | undefined
    try {
      for (const fn of this.listeners) {
        try { fn() }
        catch (error) {
          if (!continueAfterSubscriberError) throw error
          deferredFailure ??= { error }
        }
      }
    } catch (error) { if (onSubscriberError) onSubscriberError(error); else throw error }
    finally { this.propertyPreviewWrite = propertyWrite }
    if (deferredFailure) onSubscriberError?.(deferredFailure.error)
  }
  private publishCommittedState(patch: Partial<EditorState>) {
    let failure: { error: unknown } | undefined
    this.setState(patch, error => { failure = { error } })
    return failure
  }
  /** A canvas gesture release. The state it publishes is the one the next
   * panel snapshot is tagged with, so panels that adopt a release late know
   * which snapshot that is without depending on when they read. */
  private publishCommittedRelease(patch: Partial<EditorState>) {
    const before = this.state
    let failure: { error: unknown } | undefined
    this.setState(patch, error => { failure = { error } }, undefined, true)
    this.panelReleaseState = this.state !== before ? this.state : undefined
    return failure
  }
  notify(message: string, status?: OperationStatus) {
    this.set({ message, messagePresentation: status ? { raw: message, status: { ...status } } : undefined })
  }
  notifyEmptyClipboard() {
    this.notify('剪贴板中没有可粘贴的图层、图片或文字', { key: 'emptyClipboard' })
  }
  setScrollWheelZoom(enabled: boolean) {
    this.set({ scrollWheelZoom: enabled })
    try { if (typeof window !== 'undefined') window.localStorage.setItem('forma-scroll-wheel-zoom', String(enabled)) }
    catch { /* Navigation still works when optional preference storage is unavailable. */ }
  }
  // ---- Coalesced camera writes -------------------------------------------
  // Wheel/trackpad streams exceed display rate and every editor.set re-renders
  // the whole canvas tree, so the camera parks one pending write per frame.
  // Every reader — zoom buttons, keyboard commands, reveal — must
  // see the same pending camera, or their writes race the rAF commit and get
  // silently rolled back. That is why the pending state lives on the editor
  // instead of one component.
  private pendingView: EditorState['view'] | null = null
  private commandView?: EditorState['view']
  /** Fit, typed zoom and zoom shortcuts publish a complete camera target. */
  setViewFromCommand(view: EditorState['view']) {
    this.setState({ view }, undefined, 'command')
  }
  isCommandView(view: EditorState['view']) {
    return this.commandView === view
  }
  private pendingFrame: number | null = null
  private temporaryZoom: { view: View; session: number } | null = null
  beginTemporaryZoom(anchor: Point) {
    if (this.disposed || this.temporaryZoom) return false
    const { doc, page } = this.state, session = this.sessionGeneration
    const view = this.flushPendingView()
    if (this.disposed || this.sessionGeneration !== session || this.state.doc.id !== doc.id || this.state.page !== page) return false
    const owner = { view, session }
    this.temporaryZoom = owner
    if (view.zoom !== 1) this.set({ view: zoomAt(view, 1, anchor) })
    return this.temporaryZoom === owner
  }
  endTemporaryZoom() {
    const owner = this.temporaryZoom
    this.temporaryZoom = null
    if (owner && !this.disposed && owner.session === this.sessionGeneration) this.set({ view: owner.view })
  }
  /** Effective camera: the pending write when one is parked, else committed. */
  effectiveView(): EditorState['view'] {
    return this.pendingView || this.state.view
  }
  /** Optionally publish the first pan input immediately, then retain only
   * one latest camera per animation frame until the burst becomes idle. */
  setViewCoalesced(next: EditorState['view'], leading = false) {
    if (this.disposed) return
    const normalized = savedCamera(next)
    const view = normalized ?? this.effectiveView()
    if (this.temporaryZoom && view.zoom !== 1) return
    if (normalized) transferNavigationInput(this, next, normalized)
    this.pendingView = view
    this.publishCamera()
    if (this.pendingFrame !== null) return
    const commit=(view:EditorState['view'])=>{
      const session=this.sessionGeneration,doc=this.state.doc,page=this.state.page
      this.setState({ view }, undefined, 'coalesced')
      // set() deliberately clears parked cameras. A synchronous subscriber
      // may also navigate/load/queue a newer view; never overwrite its owner.
      if(leading&&!this.disposed&&this.sessionGeneration===session&&this.state.doc===doc&&this.state.page===page&&
          this.pendingFrame===null&&this.pendingView===null&&this.state.view.x===view.x&&this.state.view.y===view.y&&this.state.view.zoom===view.zoom)
        this.pendingFrame=requestAnimationFrame(flush)
    }
    const flush=()=>{
      this.pendingFrame = null
      const pending = this.pendingView
      this.pendingView = null
      if(pending)commit(pending)
    }
    if(leading){const pending=this.pendingView;this.pendingView=null;commit(pending)}
    else this.pendingFrame=requestAnimationFrame(flush)
  }
  /** A parked wheel/zoom write has not landed. History must not stringify yet. */
  cameraCommitPending() { return this.pendingView !== null || this.pendingFrame !== null }
  /** Commit a parked camera write now; returns the committed view. */
  flushPendingView(): EditorState['view'] {
    if (this.pendingFrame !== null) {
      cancelAnimationFrame(this.pendingFrame)
      this.pendingFrame = null
    }
    const pending = this.pendingView
    this.pendingView = null
    if (pending) this.setState({ view: pending }, undefined, 'coalesced')
    return this.state.view
  }
  /** Drop a parked write without committing (document/page switch). */
  discardPendingView() {
    if (this.pendingFrame !== null) {
      cancelAnimationFrame(this.pendingFrame)
      this.pendingFrame = null
    }
    this.pendingView = null
  }
  get historyOperationMode(){return this.historyCore?.mode||'uninitialized'}
  get historyFrameBytes(){return this.historyCore?.frameBytes||0}
  get historyBackend() { return this.historyCore ? 'graph-api' : 'uninitialized' }
  /** Build the read-only initial graph after first display, so the first
   * pointer release only applies its op batch. Never adopt a stale session or
   * initialize from an in-progress transaction. */
  warmEditingHistory(document: DesignDocument, session: number) {
    if (this.disposed || this.transaction || this.historyCore || this.state.doc !== document || this.sessionEpoch !== session) return false
    this.historyCore = createEditingHistory(document)
    return true
  }
  get canUndo() {
    return this.propertyPreviewActive || this.undoStack.length > 0
  }
  get canRedo() {
    return this.redoStack.length > 0
  }
  get undoLabel() { return this.undoStack.at(-1)?.label }
  get redoLabel() { return this.redoStack.at(-1)?.label }
  /** Closed tabs must not retain a graph-history snapshot. */
  forgetDocumentHistory(id: string) {
    const cached = this.tabHistories.get(id)
    if (!cached) return
    this.tabHistories.delete(id)
    if (this.state.doc.id !== id) cached.core.free()
  }
  reclaimInactiveTabHistories() { for (const cached of this.tabHistories.values()) if (cached.core !== this.historyCore) cached.core.free(); this.tabHistories.clear() }
  private history(label: string, exemption?: FigmaDevMutationExemption): History {
    return {
      doc: this.state.doc,
      page: this.state.page,
      selection: [...this.state.selection],
      label, ...(exemption ? { exemption } : {}),
    }
  }
  private push(h: History, after: DesignDocument, source: EditorEditEvent['source'] = 'user', amendLast: boolean | CommittedEditReceipt = false): EditResult | undefined {
    if (!this.historyCore) this.historyCore = createEditingHistory(h.doc)
    const latest = this.undoStack.at(-1)
    // A trusted receipt can amend only the editor entry that issued it. A
    // different edit, undo/redo or document switch starts a new undo entry.
    const previous = amendLast === true || (amendLast && latest &&
      this.amendableHistoryEntries.get(amendLast) === latest &&
      amendLast.document === h.doc && amendLast.session === this.sessionGeneration &&
      amendLast.revision === this.state.version) ? latest : undefined
    const revision = this.historyCore.revision, amend = previous !== undefined
    // Provenance is supplied by the trusted editor route, never document data.
    // Rust calls the automation source "ai"; the UI/audit contract calls it
    // "automation". Do not change undo policy or grant authority from this tag.
    const result = amend
      ? this.historyCore.amend(revision, after, { source: source === 'automation' ? 'ai' : 'user' })
      : this.historyCore.apply(revision, after, { source: source === 'automation' ? 'ai' : 'user' })
    retirePoseDocument(result.document)
    renewComponentResolution(result.document)
    if (result.revision === revision) return
    if (amend) this.undoStack.pop()
    if (!amend || result.undoDepth > this.undoStack.length) this.undoStack.push({
      page: previous ? previous.page : h.page, selection: previous ? [...previous.selection] : h.undoSelection ?? h.selection,
      label: previous ? previous.label : h.label, pointEdit: previous ? previous.pointEdit : h.pointEdit,
      exemption: previous ? previous.exemption : h.exemption,
      afterPage: this.state.page, afterSelection: [...this.state.selection],
      created: previous ? previous.created : h.created })
    this.undoStack = result.undoDepth ? this.undoStack.slice(-result.undoDepth) : []
    this.redoStack = []
    const repeat = this.repeatedDuplicate
    const continued = repeat && repeat.document === h.doc && repeat.session === this.sessionGeneration && repeat.revision === this.state.version
      ? continueDuplication(h.doc, result.document, repeat) : null
    this.repeatedDuplicate = repeat && continued ? { ...repeat, ...continued, document: result.document, revision: this.state.version + 1 } : null
    return result
  }
  /** Scene queries are synchronous. Reject an invalid spatial publication
   * here instead of letting the next React render throw from picking. */
  private admitSpatial(document: DesignDocument) {
    if (document.schemaVersion < 24) return
    if (!documentHasSpatial(document)) return
    kernelSpatialDocument(document)
  }
  change(
    label: string,
    fn: (d: DesignDocument) => void,
    selection?: string[],
    draftIds?: string[],
    source: EditorEditEvent['source'] = 'user',
    diagnosticCategory: OperationCategory = 'other',
    // Trusted local admission after materialization, before history/publication.
    admitResolved?: (document: DesignDocument) => void,
    amendLast: boolean | CommittedEditReceipt = false,
    // Sketch records the selection its own undo should restore. Omitting it
    // keeps the existing pre-change selection for every other command.
    historySelection?: readonly string[],
    pointEdit?: PointEditHistory,
    exemption?: FigmaDevMutationExemption,
  ) {
    if(this.restricted(label,exemption)){this.lastChangeOutcome='rejected';this.notify(this.mutationRestriction||'');return {status:'rejected' as const,revision:this.state.version,message:this.mutationRestriction||''}}
    if (!this.transientPreviewWrite) this.clearTransientPreview()
    if (!this.propertyPreviewWrite && !this.settleOwnedPropertyPreview('edit')) {
      this.lastChangeOutcome = 'rejected'
      return { status: 'rejected' as const, revision: this.state.version, message: '请先完成颜色输入' }
    }
    const before = this.history(label, exemption)
    if (historySelection !== undefined) before.selection = [...historySelection]
    if (pointEdit) before.pointEdit = pointEdit
    // Rebuild each color draft from the immutable lease base. Reverting an edit
    // also restores text-run colors and instance overrides, with no hidden diff.
    if (this.propertyPreviewWrite && this.propertyPreview) before.doc = this.propertyPreview.history.doc
    const operation = this.diagnosticOperation ?? this.operationDiagnostics.begin(this.sessionGeneration, this.state.version, diagnosticCategory, draftIds?.length ?? selection?.length ?? this.state.selection.length)
    const finish = (outcome: 'committed' | 'unchanged' | 'rejected') => { if (!this.transaction) this.operationDiagnostics.finish(operation, outcome, this.sessionGeneration, this.state.version, this.state.doc, this.state.page) }
    try {
      // Finalize only the authored mutation before inspecting topology. This
      // keeps the check on plain structurally shared records and prevents any
      // component/connector/layout walk from observing an invalid tree.
      let authored = produceTextPathSyncedDraft(before.doc, fn)
      if (before.doc.schemaVersion < TEXT_BASELINE_OFFSET_SCHEMA && hasSchema43Features(authored)) authored = produceDocumentDraft(authored, draft => { draft.schemaVersion = TEXT_BASELINE_OFFSET_SCHEMA })
      if (before.doc.schemaVersion < SHADER_CODE_LAYER_SCHEMA && hasSchema44Features(authored)) authored = produceDocumentDraft(authored, draft => { draft.schemaVersion = SHADER_CODE_LAYER_SCHEMA })
      const local = proveLocalEdit(before.doc, authored)
      const flowInvalid = !local && invalidatedFlowStarts(before.doc, authored).length > 0
      const appendedScope = !local && !flowInvalid && selection?.length === 1
        ? appendedStrokeScope(before.doc, authored, selection[0]) : undefined
      const scope = local ? singlePageScope(before.doc, local.ids)
        : flowInvalid ? undefined
        : appendedScope ?? pageEditScope(before.doc, authored)
      let certifiedPose: DesignDocument | undefined
      let certifiedIds: string[] | undefined
      if (!this.pausesSmartLayout && before.doc.schemaVersion >= 2 && !!before.doc.rasterProfile &&
          before.doc !== authored && before.doc.pages === authored.pages) {
        const rootKeys = Object.keys(before.doc) as (keyof DesignDocument)[]
        const sameRoots = rootKeys.length === Object.keys(authored).length &&
          rootKeys.every(key => key === 'nodes' || Object.is(before.doc[key], authored[key]))
        if (sameRoots) {
          const changed = peekChangedNodes(before.doc, authored)
          const changedIds = Object.keys(changed)
          const posePatches: Record<string, Partial<DesignNode>> = {}
          let onlyTransform = changedIds.length > 0 && changedIds.length <= 256
          for (const id of changedIds) {
            const old = projectedNode(before.doc, id), next = changed[id]
            if (!onlyTransform || !old || !next || Object.keys(old).length !== Object.keys(next).length ||
                Object.keys(next).some(k => !Object.hasOwn(old, k) || (k !== 'transform' && !Object.is(old[k as keyof DesignNode], next[k as keyof DesignNode])))) {
              onlyTransform = false
              break
            }
            posePatches[id] = { transform: next.transform }
          }
          if (onlyTransform) {
            certifiedPose = this.certifiedGesturePose(before.doc, posePatches, true)
            if (certifiedPose) certifiedIds = changedIds
          }
        }
      }
      const authoredWitness = !local && !scope && !certifiedPose && this.publicationValid(before.doc) && before.doc.pages === authored.pages
        ? documentTransitionNodeIds(before.doc, authored) : undefined
      const authoredTopologyPreserved = !!authoredWitness && [...authoredWitness].every(id => {
        const oldNode = projectedNode(before.doc, id), nextNode = projectedNode(authored, id)
        return !!oldNode && !!nextNode && oldNode.children === nextNode.children
      })
      if (!local && !scope && !certifiedPose && !authoredTopologyPreserved) validateStructure(authored)
      let cachedFeatureNodes: DesignNode[] | undefined
      let cachedFeatureDoc: DesignDocument | undefined
      const featureScopeIds = scope?.ids ?? (authoredTopologyPreserved && authoredWitness ? [...authoredWitness] : undefined)
      const featureNodesOf = (_doc: DesignDocument) => cachedFeatureNodes ??= (featureScopeIds ? featureScopeIds.map(id => projectedNode(authored, id)).filter((n): n is DesignNode => !!n) : documentNodeValues(authored))
      const featureDocOf = (_doc: DesignDocument) => cachedFeatureDoc ??= (featureScopeIds ? documentForSchema(authored, featureScopeIds) : authored)
      let components = false
      if (!local && !scope && !certifiedPose) {
        for (const n of documentNodeValues(before.doc)) {
          if (n.component || n.instance || n.instanceOrigin || n.componentSet) { components = true; break }
        }
      }
      const componentScope = components ? Components.propertyEditScope(before.doc, authored) : undefined
      let detached = false
      const d = certifiedPose ?? (local ? authored : produceDocumentDraft(authored, (draft) => {
        draft.schemaVersion = Math.max(2, draft.schemaVersion) as 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
        if (draft.schemaVersion < 4 && featureNodesOf(authored).some(n => Object.keys(n.bindings || {}).length > 0)) draft.schemaVersion = 4
        if (draft.schemaVersion < 15 && hasSchema15Features(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = 15
        if(draft.schemaVersion < 16 && featureNodesOf(authored).some(n=>n.vectorGeometry ||
          n.booleanOperation === 'compoundEvenodd' || n.booleanOperation === 'compoundNonzero'))draft.schemaVersion=16
        if(draft.schemaVersion < 17 && hasSchema17Features(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=17
        if(draft.schemaVersion < 18 && hasSchema18Features(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=18
        if(draft.schemaVersion < 20 && hasSchema20Features(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=20
        if(draft.schemaVersion < 21 && hasSchema21Features(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=21
        if(draft.schemaVersion < 22 && hasSchema22Features(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=22
        if(draft.schemaVersion < 23 && featureNodesOf(authored).some(n => n.graphic)) draft.schemaVersion = 23
        if(draft.schemaVersion < 24 && (featureNodesOf(authored).some(n => n.spatial) || hasAnimatedSpatialPose(draft))) draft.schemaVersion = 24
        if(draft.schemaVersion < 25 && featureNodesOf(authored).some(n => n.spatial?.preserve3d)) draft.schemaVersion = 25
        if(draft.schemaVersion < 26 && featureNodesOf(authored).some(n => n.sketchLayerStyleOverridden || n.sketchTextStyleOverridden)) draft.schemaVersion = 26
        if(draft.schemaVersion < 27 && hasSchema27Features(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = 27
        if (draft.schemaVersion < 28 && featureNodesOf(authored).some(n => n.network?.curveModes || n.vectorGeometry?.cornerSource?.network.curveModes)) draft.schemaVersion = 28
        if (draft.schemaVersion < 29 && featureNodesOf(authored).some(n =>
          n.sizing?.widthRatio !== undefined || n.sizing?.heightRatio !== undefined)) draft.schemaVersion = 29
        if (draft.schemaVersion < 30 && featureNodesOf(authored).some(n => n.layout?.bordersAffectLayout)) draft.schemaVersion = 30
        if (draft.schemaVersion < 31 && featureNodesOf(authored).some(n => n.layout?.stackingOrder)) draft.schemaVersion = 31
        if (draft.schemaVersion < 32 && featureNodesOf(authored).some(n => n.sketchTemplate)) draft.schemaVersion = 32
        if (draft.schemaVersion < 33 && hasSchema33Features(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = 33
        if (draft.schemaVersion < 34 && featureNodesOf(authored).some(n =>
          [...(n.fills || []), ...(n.strokes || []).map(s => s.paint)].some(p => p?.video))) draft.schemaVersion = 34
        if (draft.schemaVersion < 37 && hasSchema37Features(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = 37
        if (draft.schemaVersion < 37 && featureNodesOf(authored).some(n => n.devStatus)) draft.schemaVersion = 37
        if (draft.schemaVersion < INDIVIDUAL_STROKE_SCHEMA && hasSchema38Features(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = INDIVIDUAL_STROKE_SCHEMA
        // Reuse the same complete feature scope for both gates. Enumerating
        // the full node table for each version adds work to every stroke.
        if (draft.schemaVersion < VERTEX_CORNER_SMOOTHING_SCHEMA && hasSchema41Features(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = VERTEX_CORNER_SMOOTHING_SCHEMA
        if (draft.schemaVersion < GRADIENT_SPREAD_SCHEMA && hasSchema42Features(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = GRADIENT_SPREAD_SCHEMA
        if (draft.schemaVersion < TEXT_BASELINE_OFFSET_SCHEMA && hasSchema43Features(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = TEXT_BASELINE_OFFSET_SCHEMA; if (draft.schemaVersion < SHADER_CODE_LAYER_SCHEMA && hasSchema44Features(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = SHADER_CODE_LAYER_SCHEMA
        if (draft.schemaVersion < PROTOTYPE_FLOW_SCHEMA && draft.prototype?.flows !== undefined)
          draft.schemaVersion = PROTOTYPE_FLOW_SCHEMA
        if (draft.schemaVersion < PROTOTYPE_FIXED_SCHEMA && featureNodesOf(authored).some(n => n.fixedToViewport !== undefined))
          draft.schemaVersion = PROTOTYPE_FIXED_SCHEMA
        if (draft.schemaVersion < PROTOTYPE_STICKY_SCHEMA && prototypeNeedsSchema39(authored))
          draft.schemaVersion = PROTOTYPE_STICKY_SCHEMA
        if (draft.schemaVersion < PROTOTYPE_TRIGGER_SCHEMA && hasExtendedPrototypeTriggers(draft))
          draft.schemaVersion = PROTOTYPE_TRIGGER_SCHEMA; if (draft.schemaVersion < 38 && prototypeNeedsSchema38(draft as DesignDocument)) draft.schemaVersion = 38
        if (draft.schemaVersion < MOTION_VARIABLE_SCHEMA && authored.designSystem !== before.doc.designSystem &&
            Object.values(authored.designSystem?.variables ?? {}).some(variable => isMotionVariable(variable.kind)))
          draft.schemaVersion = MOTION_VARIABLE_SCHEMA
        promoteLayoutSpacingSchema(draft as DesignDocument)
        if(draft.schemaVersion < 19 && hasSchema19Features(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=19
        // Schema 25 exists for preserve3d and 24 for the projected fields.
        // Removing the last spatial effect must not leave that band behind.
        // Later schemas carry other features and keep their declaration.
        if (draft.schemaVersion === 24 || draft.schemaVersion === 25) {
          const spatial = Object.values(draft.nodes).map(n => n.spatial).filter((s): s is NonNullable<typeof s> => !!s)
          if (!spatial.length && !hasAnimatedSpatialPose(draft)) draft.schemaVersion = 23
          else if (draft.schemaVersion === 25 && !spatial.some(s => s.preserve3d)) draft.schemaVersion = 24
        }
        draft.rasterProfile ??= before.doc.rasterProfile || (draft.colorManagement ? 'figma' : 'analytic')
        // Before component/dependency cleanup, only root schema/profile fields
        // have changed. Inspect finalized authored nodes here to avoid creating
        // Immer proxies for every untouched node during legacy admission.
        // Schema promotion is monotonic. Once a version is supported, scanning
        // every Immer node again cannot change it. Full validation still runs
        // after dependency cleanup and authoritative layout below.
        if (draft.schemaVersion < 4 && (
          draft.designSystem ||
          draft.prototype ||
          featureNodesOf(authored).some(
            (n) =>
              n.booleanOperation ||
              n.maskType || n.maskChain ||
              n.textRuns?.some((r) => r.color || r.link || r.underline || r.strikethrough) ||
              n.textStyle?.paragraphSpacing ||
              n.textStyle?.paragraphIndent ||
              n.textStyle?.align === 'justify' ||
              n.fills.some((p) => p.transform || p.kind === 'angular' || p.kind === 'diamond') ||
              n.strokes.some(
                (s) =>
                  s.paint.transform || s.paint.kind === 'angular' || s.paint.kind === 'diamond',
              ),
          )
        ))
          draft.schemaVersion = Math.max(draft.schemaVersion, 4) as 4 | 5 | 6 | 7 | 8 | 9 | 10
        if (draft.schemaVersion < 12 && prototypeNeedsSchema12(draft as DesignDocument))
          draft.schemaVersion = Math.max(draft.schemaVersion, 12) as DesignDocument['schemaVersion']
        if (draft.schemaVersion < 5 && (
          featureNodesOf(authored).some((n) => n.effects.some((e) => e.glass || e.texture)) ||
          draft.animations?.some((c) =>
            c.tracks.some((t) =>
              t.keyframes.some((k) => k.value.effects.some((e) => e.glass || e.texture)),
            ),
          ) ||
          Object.values(draft.designSystem?.styles || {}).some(
            (s) =>
              s.kind === 'effect' &&
              Array.isArray(s.value) &&
              s.value.some((e) => e?.glass || e?.texture),
          )
        ))
          draft.schemaVersion = Math.max(draft.schemaVersion, 5) as 5 | 6 | 7 | 8 | 9 | 10
        detached = !!(components && !componentScope && Components.detachMissing(before.doc, draft as DesignDocument))
        if (components) Components.captureOverrides(before.doc, draft as DesignDocument, componentScope)
        if (draft.schemaVersion < 6 && hasLocalVariableModes(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = Math.max(draft.schemaVersion, 6) as 6 | 7 | 8 | 9 | 10
        if (draft.schemaVersion < 7 && (featureNodesOf(authored).some(n => n.arc || n.cornerRadius || n.constrainProportions) ||
          draft.animations?.some(c => c.tracks.some(t => t.keyframes.some(k => k.value.arc || k.value.cornerRadius))))) draft.schemaVersion = Math.max(7, draft.schemaVersion) as 7 | 8 | 9 | 10
        if (draft.schemaVersion < 9 && hasGradientBlur(featureDocOf(authored), featureNodesOf(authored))) draft.schemaVersion = Math.max(9,draft.schemaVersion) as 9 | 10
        if(draft.schemaVersion < 10 && hasLocalTools(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=Math.max(10,draft.schemaVersion) as DesignDocument['schemaVersion'];if(draft.schemaVersion < 11 && hasRulerGuides(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=Math.max(11,draft.schemaVersion) as DesignDocument['schemaVersion'];if(draft.schemaVersion < 12 && hasSchema12FrameProperties(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=Math.max(12,draft.schemaVersion) as DesignDocument['schemaVersion'];if(draft.schemaVersion < 13 && hasImageAdjusts(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=Math.max(13,draft.schemaVersion) as DesignDocument['schemaVersion'];if(draft.schemaVersion < 14 && hasPatternTiles(featureDocOf(authored), featureNodesOf(authored)))draft.schemaVersion=Math.max(14,draft.schemaVersion) as DesignDocument['schemaVersion']
        // Synchronize free connector endpoints when a free connector or an
        // ancestor group/frame moves or transforms without explicitly editing
        // `connector`, so `connectors::resolve` never snaps it back.
        const syncConnectorIds: string[] = []
        if (!appendedScope) for (const id of documentFreeConnectorIds(before.doc)) {
          const cur = projectedNode(authored, id)
          const prev = projectedNode(before.doc, id)
          if (
            cur?.connector &&
            prev?.connector &&
            cur.connector === prev.connector &&
            (!cur.connector.from.nodeId || !cur.connector.to.nodeId)
          ) {
            syncConnectorIds.push(id)
          }
        }
        const syncCodeBlock = (id: string) => {
          const cur = projectedNode(authored, id)
          const prev = projectedNode(before.doc, id)
          const board = cur?.board
          if (!cur || board?.kind !== 'code-block') return
          let codeChanged = cur.width !== prev?.width
          for (const cid of cur.children) {
            const childCur = projectedNode(authored, cid)
            const childPrev = projectedNode(before.doc, cid)
            if (childCur?.kind === 'text' && childCur.text !== childPrev?.text) {
              codeChanged = true
              if (board.language && draft.nodes[cid]?.textRuns?.length) {
                draft.nodes[cid].textRuns = []
              }
            }
          }
          if (codeChanged) {
            syncCodeBlockHeight(draft as DesignDocument, id)
          }
        }
        // Unchanged code blocks can still need a height sync when only their
        // text child changed, so inspect cached code blocks plus the exact
        // changed-node witness; an absent witness keeps the full scan.
        if (!appendedScope) {
          const authoredChanged = documentTransitionNodeIds(before.doc, authored)
          if (authoredChanged) {
            const codeBlockCandidates = new Set(documentCodeBlockIds(before.doc))
            for (const id of authoredChanged) codeBlockCandidates.add(id)
            for (const id of codeBlockCandidates) syncCodeBlock(id)
          } else {
            for (const id of projectedIds(authored)) syncCodeBlock(id)
          }
        }
        if (syncConnectorIds.length) {
          const beforeParents = allParents(before.doc)
          const afterParents = allParents(draft as DesignDocument)
          for (const id of syncConnectorIds) {
            const beforeWorld = worldMatrix(before.doc, id, beforeParents)
            const afterWorld = worldMatrix(draft as DesignDocument, id, afterParents)
            if (beforeWorld.every((v, i) => Math.abs(v - afterWorld[i]) <= 1e-9)) continue
            const deltaWorld = multiply(afterWorld, inverse(beforeWorld))
            if (!deltaWorld.every(Number.isFinite)) continue
            const conn = draft.nodes[id].connector!
            for (const side of ['from', 'to'] as const) {
              if (!conn[side].nodeId) { const point = clampConnectorPoint(apply(deltaWorld, conn[side].point)); if (point) conn[side].point = point }
            }
          }
        }
        const skipDeletedScan = !!scope || (authoredTopologyPreserved && authored.animations === before.doc.animations && authored.prototype === before.doc.prototype)
        if (!skipDeletedScan) {
          for (const id of projectedIds(authored)) {
            const cn = projectedNode(authored, id)?.connector
            if (!cn) continue
            for (const side of ['from', 'to'] as const) {
              const ep = cn[side]
              if (ep.nodeId && !projectedNode(authored, ep.nodeId)) {
                const e = draft.nodes[id].connector![side]
                const old = projectedNode(before.doc, ep.nodeId)
                if (old && e.anchor) { const point = clampConnectorPoint(apply(worldMatrix(before.doc, ep.nodeId), { x: old.width * e.anchor.x, y: old.height * e.anchor.y })); if (point) e.point = point }
                delete e.nodeId
                delete e.anchor
              }
            }
          }
        }
        if(draft.reviews && !skipDeletedScan) {
          if (draft.reviews.some(r => r.nodeId && draft.nodes[r.nodeId])) {
            const ownerParents = allParents(draft as DesignDocument)
            const pageIds = new Set(draft.pages.map(p => p.id))
            for (const r of draft.reviews) {
              if (!r.nodeId || !draft.nodes[r.nodeId]) continue
              let cur: string | undefined = ownerParents.get(r.nodeId)
              while (cur && draft.nodes[cur]) cur = ownerParents.get(cur)
              if (cur && pageIds.has(cur) && r.pageId !== cur) r.pageId = cur
            }
          }
          draft.reviews=draft.reviews.filter(r=>draft.pages.some(p=>p.id===r.pageId))
          for(const r of draft.reviews)if(r.nodeId&&!draft.nodes[r.nodeId]){if(projectedNode(before.doc,r.nodeId))r.position=apply(worldMatrix(before.doc,r.nodeId),r.position);delete r.nodeId}
        }
        if (draft.schemaVersion < 8 && (hasStrokeMarkers(featureDocOf(authored), featureNodesOf(authored)) || hasLayerExports(featureDocOf(authored), featureNodesOf(authored)))) draft.schemaVersion = Math.max(8,draft.schemaVersion) as 8 | 9 | 10
        assertUnlockedAnimationEdits(before.doc, draft as DesignDocument); if (!skipDeletedScan || hasInvalidMotionPathTrim(draft as DesignDocument)) pruneAnimations(draft as DesignDocument); if (!skipDeletedScan) cleanupDeletedDocumentReferences(before.doc, authored, draft as DesignDocument)
        if (!skipDeletedScan) prunePrototypeReferences(before.doc, draft as DesignDocument)
      }))
      const paused = this.pausesSmartLayout
      const strokeAppend = !paused && !local && !scope && !certifiedPose && selection?.length === 1 &&
        this.publicationValid(before.doc) && independentStrokeAppend(before.doc, d, selection[0])
      const resolvedLayout = local || certifiedPose || strokeAppend || (scope && !scope.layout)
        ? d : kernelLayout(d, before.doc, false, paused, this.state.page)
      const laid = paused ? rebasePausedSmartLayouts(before.doc, resolvedLayout) : resolvedLayout
      const hinted = pageLimitedEditIds(laid)
      const validationIds = !scope ? undefined : hinted ?? (!scope.layout || local ? scope.ids : undefined)
      const laidWitness = !certifiedIds && !validationIds ? documentTransitionNodeIds(before.doc, laid) : undefined
      const inspectIds = certifiedIds ?? validationIds ?? (laidWitness ? [...laidWitness] : undefined)
      const inspect = inspectIds
        ? inspectIds.map(id => projectedNode(laid, id)).filter((n): n is DesignNode => !!n)
        : documentNodeValues(laid)
      for (const n of inspect)
        if (n !== projectedNode(before.doc, n.id)) invalidateGeometry(n)
      // Layout-independent edits still restore the correct native font owner.
      if (local || certifiedPose || strokeAppend || (scope && !scope.layout)) activateDocumentFonts(laid)
      let resolved = certifiedPose ?? shareDocument(before.doc, laid)
      for (const n of inspect)
        if ((n.pathOffset || n.vectorBrush) && n !== projectedNode(before.doc, n.id)) kernelBounds(n)
      const resolvedTopologyPreserved = !!laidWitness && authoredTopologyPreserved && before.doc.pages === resolved.pages &&
        [...laidWitness].every(id => {
          const oldNode = projectedNode(before.doc, id), nextNode = projectedNode(resolved, id)
          return !!oldNode && !!nextNode && oldNode.children === nextNode.children
        })
      if (!local && !validationIds && !certifiedIds && !resolvedTopologyPreserved && !this.publicationValid(resolved)) validateStructure(resolved)
      const pubScope = certifiedIds && scope
        ? { pageId: scope.pageId, ids: certifiedIds }
        : scope && validationIds ? { pageId: scope.pageId, ids: validationIds } : undefined
      resolved=this.validatePublication(resolved,before.doc, pubScope)
      if (resolved !== before.doc) this.admitSpatial(resolved)
      if (local) proveLocalEdit(before.doc,resolved)
      admitResolved?.(resolved)
      if (resolved === before.doc) { this.lastChangeOutcome = 'unchanged'; finish('unchanged'); return { status: 'unchanged' as const, revision: this.state.version } }
      if (this.transaction) {
        this.transaction.previewBase = resolved
        renewComponentResolution(resolved)
        this.lastChangeOutcome = 'committed'
        this.set({ doc: resolved, selection: selection ?? (this.state.selection.every(id => !!projectedNode(resolved, id)) ? this.state.selection : this.state.selection.filter(id => !!projectedNode(resolved, id))), message: label })
        return { status: 'preview' as const, revision: this.state.version }
      }
      const committedSelection = selection ?? this.state.selection.filter((id) => !!projectedNode(resolved, id))
      const created = committedSelection.filter(id => !projectedNode(before.doc, id) && !!projectedNode(resolved, id))
      if (created.length) before.created = created
      const committed = this.push(before, resolved, source, amendLast)
      if (!committed) { this.lastChangeOutcome = 'unchanged'; finish('unchanged'); return { status: 'unchanged' as const, revision: this.state.version } }
      this.lastChangeOutcome = 'committed'
      const editIdentity = { documentId: committed.document.id, session: this.sessionGeneration, revision: this.state.version + 1 }
      const committedPage = this.state.page
      const result = { status: 'committed' as const, revision: editIdentity.revision }
      const entry = this.undoStack.at(-1)
      if (entry) { entry.afterPage = committedPage; entry.afterSelection = [...committedSelection] }
      const receipt = Object.freeze({ ...editIdentity, document: committed.document, pageId: committedPage,
        selection: Object.freeze([...committedSelection]), canUndo: this.canUndo, canRedo: this.canRedo })
      this.committedEditReceipts.set(result, receipt)
      if (entry) this.amendableHistoryEntries.set(receipt, entry)
      const notificationFailure = this.publishCommittedState({
        doc: committed.document,
        selection: committedSelection,
        ...(pointEdit ? { tool: 'vector' as const, ...pointEdit.after } : {}),
        version: editIdentity.revision,
        message: detached ? `${label}（相关实例已分离）` : label,
      })
      this.operationDiagnostics.finish(operation, 'committed', editIdentity.session, editIdentity.revision, committed.document, committedPage)
      this.publishEdit('edit', label, source, editIdentity)
      if (notificationFailure) reportPostcommitSubscriberError(notificationFailure.error)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.lastChangeOutcome = 'rejected'
      this.notify(message)
      finish('rejected')
      return { status: 'rejected' as const, revision: this.state.version, message }
    }
  }
  /** Acquire only after earlier input drafts settle; never borrow a pointer tx. */
  acquirePropertyPreview(targets: readonly PaintColorTarget[]): PropertyPreviewLease | null {
    this.clearTransientPreview()
    if (this.disposed || this.state.busy || this.transaction || this.restricted() || !commitPendingEdits(this)) return null
    if (this.transaction || !targets.length || targets.length > 1000) return null
    const seen = new Set<string>(), parents = this.parentMap()
    for (const target of targets) {
      const index = target.kind === 'solid-fill' ? target.fillIndex : target.kind === 'solid-stroke' ? target.strokeIndex : -1
      if (!Number.isSafeInteger(index) || index < 0 || !this.state.selection.includes(target.nodeId)) return null
      const key = JSON.stringify([target.kind, target.nodeId, index])
      if (seen.has(key)) return null
      seen.add(key)
      let at = target.nodeId
      while (parents.has(at) && this.state.doc.nodes[at]) at = parents.get(at)!
      if (at !== this.state.page || !this.propertyTargetCurrent(this.state.doc, target)) return null
    }
    const strokeOnly = targets.every(target => target.kind === 'solid-stroke')
    const lease = Object.freeze({}) as PropertyPreviewLease
    const history = this.history(strokeOnly ? '修改描边颜色和不透明度' : '修改填充颜色和不透明度')
    const trace = canvasActions(this).begin(CanvasAction.propertyInput, ActionSource.properties,
      { fieldFamily: 9, inputPhase: 2, targetCount: targets.length, selectionBefore: this.state.selection.length })
    this.diagnosticOperation = this.operationDiagnostics.begin(this.sessionGeneration, this.state.version, 'other', targets.length)
    this.transaction = history
    this.propertyPreview = { lease, history, trace, session: this.sessionGeneration, revision: this.state.version,
      targets: targets.map(target => Object.freeze({ ...target })), document: this.state.doc, draft: {}, valid: true }
    return lease
  }
  canEditSolidFill(target: PaintColorTarget) {
    return this.propertyTargetCurrent(this.state.doc, target)
  }
  canEditSolidPaintOpacity(target: PaintColorTarget) {
    return canEditSolidPaintOpacity(this.state.doc, target)
  }
  private propertyTargetPaint(document: DesignDocument, target: PaintColorTarget) {
    const n = document.nodes[target.nodeId]
    if (!n) return undefined
    return target.kind === 'solid-fill' ? n.fills[target.fillIndex] : n.strokes[target.strokeIndex]?.paint
  }
  private propertyTargetCurrent(document: DesignDocument, target: PaintColorTarget) {
    const n = document.nodes[target.nodeId]
    if (!n || n.kind === 'slice') return false
    if (target.kind === 'solid-stroke') {
      const st = n.strokes[target.strokeIndex]
      return st?.id === target.strokeId && st.paint.kind === 'solid' &&
        !n.styleRefs?.strokes && !Object.keys(n.bindings ?? {}).some(path =>
          path === 'strokes' || path === `strokes.${target.strokeIndex}` || path.startsWith(`strokes.${target.strokeIndex}.paint`))
    }
    const p = n.fills[target.fillIndex]
    return p?.kind === 'solid' && p.id === target.fillId &&
      (!n.styleRefs?.fills || (interfacePreference.getSnapshot().uiMode==='sketch' &&
        !n.instance && !n.instanceOrigin && !n.locked &&
        document.designSystem?.styles[n.styleRefs.fills]?.kind==='paint')) &&
      !Object.keys(n.bindings ?? {}).some(path =>
        path === 'fills' || path === `fills.${target.fillIndex}` || path.startsWith(`fills.${target.fillIndex}.`))
  }
  isPropertyPreviewCurrent(lease: PropertyPreviewLease): boolean {
    const owner = this.propertyPreview
    const docMatches = !!owner && (this.state.doc === owner.document ||
      (!!this.transientPreview?.overPropertyPreview && this.transientPreview.base === owner.document && this.state.doc === this.transientPreview.preview))
    return !!owner && owner.lease === lease && !this.disposed && this.transaction === owner.history &&
      this.sessionGeneration === owner.session && this.state.version === owner.revision &&
      docMatches && this.state.page === owner.history.page &&
      (interfacePreference.getSnapshot().uiMode === 'sketch' || JSON.stringify(this.state.selection) === JSON.stringify(owner.history.selection)) &&
      owner.targets.every(target => this.propertyTargetCurrent(owner.document, target))
  }
  setPropertyPreviewValidity(lease: PropertyPreviewLease, valid: boolean): boolean {
    if (!this.isPropertyPreviewCurrent(lease)) return false
    this.propertyPreview!.valid = valid
    return true
  }
  previewProperty(lease: PropertyPreviewLease, patch: SolidFillDraft): PropertyPreviewResult {
    this.clearTransientPreview()
    if (!this.isPropertyPreviewCurrent(lease)) return 'stale'
    const owner = this.propertyPreview!
    if (Object.keys(patch).some(key => key !== 'color' && key !== 'opacity') ||
      (patch.color !== undefined && !validColor(patch.color, !!owner.history.doc.colorManagement)) ||
      (patch.opacity !== undefined && (!Number.isFinite(patch.opacity) || patch.opacity < 0 || patch.opacity > 1))) {
      owner.valid = false
      canvasActions(this).sample(owner.trace, { inputValid: false })
      return 'rejected'
    }
    const previousDraft = owner.draft, draft = { ...owner.draft, ...patch }
    owner.draft = draft
    owner.valid = true
    this.propertyPreviewWrite++
    try {
      const changed = owner.targets.some(target => {
        const p = this.propertyTargetPaint(owner.history.doc, target)!
        return (draft.color !== undefined && draft.color !== p.color) || (draft.opacity !== undefined && draft.opacity !== p.opacity)
      })
      let result: ReturnType<Editor['change']> | undefined
      if (!changed) {
        this.transaction!.previewBase = undefined
        if (this.state.doc !== owner.history.doc) this.set({ doc: owner.history.doc })
      } else result = this.change(owner.history.label, document => {
        for (const target of owner.targets) {
          const n = document.nodes[target.nodeId]
          const p = this.propertyTargetPaint(document, target)!
          if (draft.color !== undefined && p.color !== draft.color) {
            p.color = draft.color
            if (target.kind === 'solid-fill') clearWholeTextRunColor(n)
          }
          if (draft.opacity !== undefined) p.opacity = draft.opacity
          if (interfacePreference.getSnapshot().uiMode === 'sketch') {
            keepSketchLayerStyleEdit(document,n,owner.history.doc.nodes[n.id])
            keepSketchTextStyleEdit(document,n,owner.history.doc.nodes[n.id])
          }
        }
      })
      if (this.propertyPreview !== owner || !this.isPropertyPreviewCurrent(lease)) return 'stale'
      if (result?.status === 'rejected') { owner.draft = previousDraft; owner.valid = false; return 'rejected' }
      owner.draft = draft
      owner.valid = true
      canvasActions(this).sample(owner.trace, { inputValid: true, resolvedChanged: changed })
      if (this.diagnosticOperation !== null) this.operationDiagnostics.preview(this.diagnosticOperation, true)
      return changed ? 'preview' : 'unchanged'
    } finally { this.propertyPreviewWrite-- }
  }
  /** Settle only this narrow property lease; never commits arbitrary gestures. */
  settleOwnedPropertyPreview(_boundary: PropertyPreviewBoundary): boolean {
    const owner = this.propertyPreview
    if (!owner) return true
    const result = this.commitProperty(owner.lease)
    if (result === 'committed' || result === 'unchanged') return true
    if (result === 'stale') { this.cancelProperty(owner.lease); return !this.propertyPreview }
    this.notify('颜色输入尚未完成或已失效，请完成输入或取消后重试')
    return false
  }
  commitProperty(lease: PropertyPreviewLease): PropertyPreviewResult {
    this.clearTransientPreview()
    if (!this.isPropertyPreviewCurrent(lease)) return 'stale'
    const owner = this.propertyPreview!
    if (this.restricted(owner.history.label, owner.history.exemption)) { this.cancelProperty(owner.lease); this.notify(this.mutationRestriction || ''); return 'rejected' }; if (!owner.valid) return 'blocked'
    const matches = (document: DesignDocument) => owner.targets.every(target => {
      const n = document.nodes[target.nodeId], base = owner.history.doc.nodes[target.nodeId]
      const p = this.propertyTargetPaint(document, target), original = this.propertyTargetPaint(owner.history.doc, target)
      return !!p && !!original && this.propertyTargetCurrent(document, target) &&
        p.color === (owner.draft.color ?? original.color) && p.opacity === (owner.draft.opacity ?? original.opacity) &&
        n.opacity === base.opacity && JSON.stringify(n.bindings) === JSON.stringify(base.bindings) &&
        JSON.stringify(n.styleRefs) === JSON.stringify(base.styleRefs)
    })
    if (!matches(this.state.doc)) { owner.valid = false; return 'rejected' }
    // Validate/apply before retiring the capability. History failures keep a
    // recoverable draft open; they cannot masquerade as a successful commit.
    let committed: EditResult | undefined, document: DesignDocument
    try {
      document = shareDocument(owner.history.doc, this.validatePublication(this.state.doc,owner.history.doc))
      committed = document !== owner.history.doc ? this.push(owner.history, document) : undefined
    } catch {
      owner.valid = false
      this.notify('颜色提交失败，输入已保留，请重试或取消')
      return 'rejected'
    }
    const operation = this.diagnosticOperation
    this.propertyPreview = null
    this.transaction = null
    this.diagnosticOperation = null
    const finalDocument = committed?.document ?? document
    const verified = matches(finalDocument), changed = !!committed
    const finalRevision = owner.revision + Number(changed)
    owner.settlement = { document: finalDocument, revision: finalRevision }
    // State subscribers may synchronously load another session. Preserve the
    // committed edit's identity without changing notification/audit ordering.
    const editIdentity = { documentId: finalDocument.id, session: owner.session, revision: finalRevision }
    // Closing the picker without an edit still settles the lease, but must not
    // announce a fill/stroke change that never happened (#3408).
    const notificationFailure = this.publishCommittedState({
      doc: finalDocument,
      version: finalRevision,
      ...(changed ? { message: owner.history.label } : {}),
    })
    if (operation !== null) this.operationDiagnostics.finish(operation, changed ? 'committed' : 'unchanged',
      owner.session, owner.revision + Number(changed), finalDocument, owner.history.page)
    if (changed) this.publishEdit('edit', owner.history.label, 'user', editIdentity)
    canvasActions(this).finish(owner.trace, !verified ? ActionOutcome.rejected : changed ? ActionOutcome.committed : ActionOutcome.unchanged,
      verified ? ActionReason.none : ActionReason.validation,
      { fieldFamily: 9, inputPhase: 6, inputValid: verified, committedChanged: changed,
        intentResolvedComparison: verified ? 1 : 2, resolvedCommittedComparison: verified ? 1 : 2,
        selectionAfter: this.state.selection.length })
    if (notificationFailure) reportPostcommitSubscriberError(notificationFailure.error)
    return !verified ? 'rejected' : changed ? 'committed' : 'unchanged'
  }
  cancelProperty(lease: PropertyPreviewLease): PropertyPreviewResult {
    this.clearTransientPreview()
    const owner = this.propertyPreview
    if (!owner || owner.lease !== lease) return 'stale'
    // A stale capability must not roll back another transaction or a newer doc.
    if (!this.isPropertyPreviewCurrent(lease)) {
      const restoreOwnPreview = this.transaction === owner.history && this.state.doc === owner.document &&
        this.sessionGeneration === owner.session && this.state.version === owner.revision
      this.retirePropertyPreview(ActionReason.superseded)
      // Preserve a newer external selection/page; only remove our exact pixels.
      if (restoreOwnPreview) this.set({ doc: owner.history.doc,
        selection: this.state.selection.filter(id => !!owner.history.doc.nodes[id]) })
      return 'stale'
    }
    this.propertyPreview = null
    this.propertyPreviewWrite++
    try { this.cancel() } finally { this.propertyPreviewWrite-- }
    canvasActions(this).finish(owner.trace, ActionOutcome.cancelled, ActionReason.escape,
      { fieldFamily: 9, inputPhase: 7, committedChanged: false,
        resolvedCommittedComparison: this.state.doc === owner.history.doc ? 1 : 2 })
    return 'unchanged'
  }
  private retirePropertyPreview(reason: typeof ActionReason[keyof typeof ActionReason]) {
    const owner = this.propertyPreview
    if (!owner) return
    this.propertyPreview = null
    if (this.transaction === owner.history) {
      this.transaction = null
      if (this.diagnosticOperation !== null) this.operationDiagnostics.finish(this.diagnosticOperation, 'cancelled', this.sessionGeneration, this.state.version)
      this.diagnosticOperation = null
    }
    canvasActions(this).finish(owner.trace, ActionOutcome.cancelled, reason, { fieldFamily: 9, inputPhase: 7 })
  }
  /** Parent-preserving placement stays on the translation proof. Schema scans
   * and the full component/layout stringify run only when that proof declines. */
  private certifiedGesturePose(base: DesignDocument, patches: Record<string,Partial<DesignNode>>, reuseOwnedPose = false) {
    if (!this.publicationValid(base)) return
    const ids=Object.keys(patches)
    if (!ids.length || ids.length>movePreviewPoseLimit(import.meta.env?.VITE_DESIGN_WIDE_MOVE_PREVIEW) || ids.some(id=>!projectedNode(base,id) || projectedNode(base,id).mask || Object.keys(patches[id]).length!==1 || !Object.hasOwn(patches[id],'transform'))) return
    const key=JSON.stringify(ids),epoch=pickingGeometryEpoch()
    const reusePlan = this.posePreview && this.posePreview.epoch === epoch && this.posePreview.key === key &&
      (this.posePreview.base === base || (this.posePreview.allowed && poseDocumentSource(this.posePreview.base, base)))
    if(!reusePlan) {
      const parents = this.pickContext(base).parents
      this.posePreview={base,epoch,key,plan:new TranslationPreviewPlan(base,ids,parents,'document-pose'),
        allowed:parents.permitsPose && !hasAutoCorners(base)}
    }
    if(this.posePreview!.allowed && this.posePreview!.plan.acceptsAffine(patches) &&
        booleanPoseUnchanged(base,this.posePreview!.plan.booleanRoots,patches)) return this.posePublication(base,patches,reuseOwnedPose)
  }
  private rigidGroupMove(base: DesignDocument, patches: Record<string, Partial<DesignNode>>, move: CanvasMoveIntent) {
    const transaction = this.transaction
    if (import.meta.env.VITE_DESIGN_RIGID_SIBLING_SELECTION !== '1' || !transaction || transaction.copy ||
        transaction.flow || move.force || move.ids.length <= 16 || move.ids.length > 128 ||
        Object.keys(patches).length !== move.ids.length) return false
    const parents = this.parentMap(base)
    const groupId = parents.get(move.ids[0])
    const group = groupId ? base.nodes[groupId] : undefined
    if (!group || group.kind !== 'group' || this.state.doc.nodes[group.id] !== group ||
        (group.layout && group.layout.mode !== 'none') || group.instance || group.instanceOrigin ||
        !rigidSiblingInterval(group.children, move.ids)) return false
    const currentParents = this.parentMap()
    return move.ids.every(id => currentParents.get(id) === group.id && parents.get(id) === group.id &&
      patches[id] && Object.keys(patches[id]).length === 1) && rigidSelectionTranslation(base, move.ids, patches)
  }
  private publishTranslationPreview(base: DesignDocument, patches: Record<string, Partial<DesignNode>>, move: CanvasMoveIntent, previewOwner: Editor['transaction'], previewStarted: number, reuseOwnedPose = false) {
    const multiple = move.ids.length > 1
    if (!multiple && !this.canvasMovePreservesParents(move.ids, move.point, move.force, move.preserveParent, undefined, move.allowOversize, move.startPoint)) return false
    if (Object.entries(patches).some(([id, patch]) => !projectedNode(base,id) || Object.keys(patch).some(key => key !== 'transform'))) return false
    const rigid = multiple && this.rigidGroupMove(base, patches, move)
    const pose = this.certifiedGesturePose(base, patches, reuseOwnedPose || rigid)
    let candidate = pose
    if (!candidate) {
      candidate = produceBoundedPose(base, patches)
      if (!candidate) {
        const nodes = {...base.nodes}
        for (const [id,patch] of Object.entries(patches)) nodes[id]={...base.nodes[id],...patch}
        candidate={...base,nodes}
      }
      if (!translationOnlyChanges(base,candidate)) return false
    }
    // The cross-frame exception requires containment of the current pose.
    if (multiple && !rigid && !this.canvasMovePreservesParents(move.ids, move.point, move.force, move.preserveParent, candidate, move.allowOversize, move.startPoint)) return false
    const resolved=pose ?? kernelLayout(candidate,base,true,false,this.state.page)
    const published = performance.now()
    this.set({ doc: resolved })
    if (this.transaction === previewOwner && previewOwner && this.state.doc === resolved) {
      previewOwner.placement = { ...move, ids: [...move.ids], point: { ...move.point }, document: resolved }
      if (move.ids.length === 1 && Object.keys(patches).length === 1 && !previewOwner.copy && !previewOwner.flow) {
        const plan = this.movePlacement(candidate, move)
        const parents = this.pickContext(resolved).parents
        previewOwner.movePreview = { source: base, document: resolved, published: resolved, key: plan.key,
          parents, epoch: pickingGeometryEpoch(),
          translation: new TranslationPreviewPlan(resolved, move.ids, parents) }
      }
    }
    if (this.diagnosticOperation !== null) this.operationDiagnostics.preview(this.diagnosticOperation, true)
    this.lastPreviewTiming = { prepareMs: published - previewStarted, layoutMs: 0, publishMs: performance.now() - published }
    return true
  }
  begin(label: string, undoSelection?: readonly string[]) {
    if (this.restricted(label)) { this.lastChangeOutcome = 'rejected'; this.notify(this.mutationRestriction || ''); return false }
    this.clearTransientPreview(); if (!this.settleOwnedPropertyPreview('edit')) return false
    if (!this.transaction) {
      const history = this.history(label); if (undoSelection !== undefined) history.undoSelection = [...undoSelection]
      this.diagnosticOperation = this.operationDiagnostics.begin(this.sessionGeneration, this.state.version, gestureCategory(label), this.state.selection.length)
      this.transaction = history
    }
    return true
  }
  preview(patches: Record<string, Partial<DesignNode>>, move?: CanvasMoveIntent, reuseOwnedPose = false) {
    return canvasActions(this).cpu.run(CpuStage.preview, () => this.previewCore(patches, move, reuseOwnedPose))
  }
  private previewLayout?: PreviewLayout
  private posePreview?:{base:DesignDocument;epoch:object;key:string;plan:TranslationPreviewPlan;allowed:boolean}
  private previewCore(patches: Record<string, Partial<DesignNode>>, move?: CanvasMoveIntent, reuseOwnedPose = false) {
    if (this.restricted(this.transaction?.label, this.transaction?.exemption) || (this.propertyPreview && !this.propertyPreviewWrite)) return false
    const previewStarted = performance.now()
    const previewOwner=this.transaction
    const base = this.transaction?.previewBase || this.transaction?.doc || this.state.doc
    const paused = this.pausesSmartLayout
    if(move && !paused){
      const cached=this.cachedMovePreview(patches,move)
      if(cached){
        const document=this.posePublication(this.state.doc,cached.patches,reuseOwnedPose)||produceNodeTransformsDraft(this.state.doc,Object.fromEntries(move.ids.map(id=>[id,cached.patches[id].transform!])))
        const published=performance.now();this.set({doc:document})
        if(this.transaction===previewOwner&&previewOwner?.movePreview&&this.state.doc===document){
          previewOwner.movePreview.published=document
          previewOwner.placement={...move,ids:[...move.ids],point:{...move.point},document}
        }
        if(this.diagnosticOperation!==null)this.operationDiagnostics.preview(this.diagnosticOperation,true)
        this.lastPreviewTiming={prepareMs:published-previewStarted,layoutMs:0,publishMs:performance.now()-published}
        return true
      }
      if (this.publishTranslationPreview(base, patches, move, previewOwner, previewStarted, reuseOwnedPose)) return true
    }
    if (!move && this.transaction && !paused) {
      const pose=this.certifiedGesturePose(base,patches,reuseOwnedPose)
      if (pose) {
        const published=performance.now()
        this.set({doc:pose})
        if(this.diagnosticOperation!==null)this.operationDiagnostics.preview(this.diagnosticOperation,true)
        this.lastPreviewTiming={prepareMs:published-previewStarted,layoutMs:0,publishMs:performance.now()-published}
        return true
      }
      if (this.previewLayout?.base !== base) this.previewLayout = new PreviewLayout(base)
      try {
        const resolved = measureCpuStage(CpuStage.previewLayout, () => this.previewLayout!.prepare(patches))
        if (resolved) {
          for (const id of Object.keys(documentPatch(base, resolved).nodes)) {
            const n = resolved.nodes[id]
            if (n && (n.pathOffset || n.vectorBrush)) kernelBounds(n)
          }
          const published = performance.now()
          measureCpuStage(CpuStage.previewPublish, () => this.set({ doc: resolved }))
          if (this.diagnosticOperation !== null) this.operationDiagnostics.preview(this.diagnosticOperation, true)
          this.lastPreviewTiming = { prepareMs:0, layoutMs:published-previewStarted, publishMs:performance.now()-published }
          return true
        }
      } catch (error) {
        if (this.diagnosticOperation !== null) this.operationDiagnostics.preview(this.diagnosticOperation, false)
        this.notify(error instanceof Error ? error.message : String(error)); return false
      }
    }
    const nodes = { ...base.nodes }
    for (const [id, patch] of Object.entries(patches)) { const next = { ...nodes[id], ...patch }; if (Object.hasOwn(patch, 'bindings') && patch.bindings === undefined) delete next.bindings; nodes[id] = next }
    try {
      const visible = measureCpuStage(CpuStage.previewPrepare, () => {
        const candidate = { ...base, nodes }
        const editScope = pageEditScope(base, candidate)
        let cachedFeatureDoc: DesignDocument | undefined
        let cachedFeatureNodes: DesignNode[] | undefined
        const featureDocOf = () => cachedFeatureDoc ??= (editScope ? documentForSchema(candidate, editScope.ids) : candidate)
        const featureNodesOf = () => cachedFeatureNodes ??= (editScope ? editScope.ids.map(id => candidate.nodes[id]).filter((n): n is DesignNode => !!n) : Object.values(candidate.nodes))
        // Ordinary pointer patches preserve the published tree. Explicit
        // topology/ID edits must be checked before any dependency traversal.
        const patchEntries = Object.entries(patches)
        if (patchEntries.some(([id, patch]) => !base.nodes[id] ||
            Object.hasOwn(patch, 'children') || Object.hasOwn(patch, 'id')))
          validateStructure(candidate)
        if (!editScope) {
          const topologyKeys = ['id', 'kind', 'children', 'instance', 'instanceOrigin', 'component', 'componentSet', 'componentKey'] as const
          const topologyEdited = patchEntries.some(([id, patch]) => !base.nodes[id] ||
            topologyKeys.some(key => Object.hasOwn(patch, key) && patch[key] !== base.nodes[id][key]))
          if (topologyEdited || base.designSystem !== candidate.designSystem) {
            Components.captureOverrides(base, candidate)
          } else {
            const parents = this.pickContext(base).parents
            let touchesComponentOrInstance = false
            for (const [id] of patchEntries) {
              let at: string | undefined = id
              const seen = new Set<string>()
              while (at && !seen.has(at)) {
                seen.add(at)
                const n = base.nodes[at]
                if (n && (n.component || n.instance || n.instanceOrigin || n.componentSet)) {
                  touchesComponentOrInstance = true
                  break
                }
                at = parents.get(at)
              }
              if (touchesComponentOrInstance) break
            }
            if (touchesComponentOrInstance) {
              Components.captureOverrides(base, candidate, Components.propertyEditScope(base, candidate))
            }
          }
        }
        if (candidate.schemaVersion < 4 && featureNodesOf().some(n =>
          n.fills.some(p => p.transform || p.kind === 'angular' || p.kind === 'diamond') ||
          n.strokes.some(s => s.paint.transform || s.paint.kind === 'angular' || s.paint.kind === 'diamond')))
          candidate.schemaVersion = 4
        if (candidate.schemaVersion < 6 && hasLocalVariableModes(featureDocOf())) candidate.schemaVersion = Math.max(candidate.schemaVersion, 6) as 6 | 7 | 8 | 9 | 10
        if (candidate.schemaVersion < 7 && featureNodesOf().some(n => n.arc || n.cornerRadius || n.constrainProportions)) candidate.schemaVersion = Math.max(7, candidate.schemaVersion) as 7 | 8 | 9 | 10
        if (candidate.schemaVersion < 9 && hasGradientBlur(featureDocOf())) candidate.schemaVersion = Math.max(9,candidate.schemaVersion) as 9 | 10
        if(candidate.schemaVersion < 10 && hasLocalTools(featureDocOf()))candidate.schemaVersion=Math.max(10,candidate.schemaVersion) as DesignDocument['schemaVersion'];if(candidate.schemaVersion < 11 && hasRulerGuides(featureDocOf()))candidate.schemaVersion=Math.max(11,candidate.schemaVersion) as DesignDocument['schemaVersion'];if(candidate.schemaVersion < 12 && hasSchema12FrameProperties(featureDocOf()))candidate.schemaVersion=Math.max(12,candidate.schemaVersion) as DesignDocument['schemaVersion'];if(candidate.schemaVersion < 13 && hasImageAdjusts(featureDocOf()))candidate.schemaVersion=Math.max(13,candidate.schemaVersion) as DesignDocument['schemaVersion'];if(candidate.schemaVersion < 14 && hasPatternTiles(featureDocOf()))candidate.schemaVersion=Math.max(14,candidate.schemaVersion) as DesignDocument['schemaVersion'];if(candidate.schemaVersion < 15 && hasSchema15Features(featureDocOf()))candidate.schemaVersion=15;if(candidate.schemaVersion < 16 && featureNodesOf().some(n=>n.vectorGeometry||n.booleanOperation==='compoundEvenodd'||n.booleanOperation==='compoundNonzero'))candidate.schemaVersion=16;if(candidate.schemaVersion < 17 && hasSchema17Features(featureDocOf()))candidate.schemaVersion=17;if(candidate.schemaVersion < 18 && hasSchema18Features(featureDocOf()))candidate.schemaVersion=18;if(candidate.schemaVersion < 20 && hasSchema20Features(featureDocOf()))candidate.schemaVersion=20;if(candidate.schemaVersion < 21 && hasSchema21Features(featureDocOf()))candidate.schemaVersion=21;if(candidate.schemaVersion < 27 && hasSchema27Features(featureDocOf()))candidate.schemaVersion=27;if(candidate.schemaVersion < 19 && hasSchema19Features(featureDocOf()))candidate.schemaVersion=19;if(candidate.schemaVersion<28&&featureNodesOf().some(n=>n.network?.curveModes||n.vectorGeometry?.cornerSource?.network.curveModes))candidate.schemaVersion=28
        if (candidate.schemaVersion < 22 && hasSchema22Features(featureDocOf())) candidate.schemaVersion = 22
        if (candidate.schemaVersion < 8 && (hasStrokeMarkers(featureDocOf()) || hasLayerExports(featureDocOf()))) candidate.schemaVersion = Math.max(8,candidate.schemaVersion) as 8 | 9 | 10
        if (candidate.schemaVersion < TEXT_BASELINE_OFFSET_SCHEMA && hasSchema43Features(featureDocOf(), featureNodesOf())) candidate.schemaVersion = TEXT_BASELINE_OFFSET_SCHEMA; if (candidate.schemaVersion < SHADER_CODE_LAYER_SCHEMA && hasSchema44Features(featureDocOf(), featureNodesOf())) candidate.schemaVersion = SHADER_CODE_LAYER_SCHEMA
        return move ? this.movePreviewDocument(candidate, move, true) : candidate
      })
      const layoutStarted = performance.now()
      const resolvedLayout = measureCpuStage(CpuStage.previewLayout, () => kernelLayout(visible, this.state.doc, true, paused, this.state.page))
      const resolved = paused ? rebasePausedSmartLayouts(base, resolvedLayout) : resolvedLayout
      this.admitSpatial(resolved)
      const resolvedEpoch=pickingGeometryEpoch()
      // A failed derived offset must never become the React scene. Scene/hit
      // queries are synchronous: publishing it first can unmount the editor.
      measureCpuStage(CpuStage.previewBounds, () => {
        const ids = pageLimitedEditIds(resolved) ?? Object.keys(resolved.nodes)
        for (const id of ids) {
          const n = resolved.nodes[id]
          if (n && (n.pathOffset || n.vectorBrush) && n !== this.state.doc.nodes[id]) kernelBounds(n)
        }
      })
      const published = performance.now()
      measureCpuStage(CpuStage.previewPublish, () => this.set({ doc: resolved }))
      if(this.transaction===previewOwner&&previewOwner&&this.state.doc===resolved)
        previewOwner.placement=move?{...move,ids:[...move.ids],point:{...move.point},document:resolved}:undefined
      if(move&&this.transaction===previewOwner&&previewOwner&&this.state.doc===resolved&&resolvedEpoch===pickingGeometryEpoch()&&move.ids.length===1&&!previewOwner.copy&&!previewOwner.flow&&
          Object.keys(patches).length===1&&Object.keys(patches[move.ids[0]]||{}).every(key=>key==='transform')){
        const plan=this.movePlacement({ ...base,nodes }, move)
        previewOwner.movePreview={source:base,document:resolved,published:resolved,key:plan.key,parents:allParents(resolved),epoch:resolvedEpoch,translation:new TranslationPreviewPlan(resolved,move.ids)}
      }
      if (this.diagnosticOperation !== null) this.operationDiagnostics.preview(this.diagnosticOperation, true)
      this.lastPreviewTiming = { prepareMs: layoutStarted - previewStarted, layoutMs: published - layoutStarted, publishMs: performance.now() - published }
      return true
    } catch (error) {
      if (this.diagnosticOperation !== null) this.operationDiagnostics.preview(this.diagnosticOperation, false)
      this.notify(error instanceof Error ? error.message : String(error))
      return false
    }
  }
  commit(amendLast: boolean | CommittedEditReceipt = false) {
    this.previewLayout = undefined
    this.posePreview=undefined
    return canvasActions(this).cpu.run(CpuStage.commit, () => this.commitCore(amendLast))
  }
  private commitCore(amendLast: boolean | CommittedEditReceipt = false) {
    if (this.propertyPreview && !this.propertyPreviewWrite) return
    if (!this.transaction) return this.restricted() ? (this.lastChangeOutcome = 'rejected', { status: 'rejected' as const, revision: this.state.version, message: this.mutationRestriction || '' }) : undefined
    const before = this.transaction, previewFailure = before.subscriberFailure, operation = this.diagnosticOperation
    this.diagnosticOperation = null; this.transaction = null
    const finish = (outcome: 'committed' | 'unchanged' | 'rejected') => { if (operation !== null) this.operationDiagnostics.finish(operation, outcome, this.sessionGeneration, this.state.version, this.state.doc, this.state.page) }
    if (this.restricted(before.label, before.exemption)) {
      const message = this.mutationRestriction || ''; this.lastChangeOutcome = 'rejected'; finish('rejected'); this.set({ doc: before.doc, selection: before.selection, message }); return { status: 'rejected' as const, revision: this.state.version, message }
    }
    let checked:DesignDocument
    try {
      checked=measureCpuStage(CpuStage.commitValidate, () => this.publicationValid(this.state.doc) ? this.state.doc :
        this.validatePublication(this.state.doc,before.doc,pageEditScope(before.doc,this.state.doc)))
    } catch (error) {
      finish('rejected')
      this.set({ doc: before.doc, selection: before.selection, message: String(error) })
      return
    }
    try {
      this.admitSpatial(checked)
      const doc = measureCpuStage(CpuStage.commitShare, () => shareDocument(before.doc, checked))
      const committed = doc !== before.doc ? measureCpuStage(CpuStage.commitHistory, () => this.push(before, doc, 'user', amendLast)) : undefined
      if (committed) {
        const editIdentity = { documentId: committed.document.id, session: this.sessionGeneration, revision: this.state.version + 1 }
        const committedPage = this.state.page
        const result = { status: 'committed' as const, revision: editIdentity.revision }
        const receipt = Object.freeze({ ...editIdentity, document: committed.document, pageId: committedPage,
          selection: Object.freeze([...this.state.selection]), canUndo: this.canUndo, canRedo: this.canRedo })
        this.committedEditReceipts.set(result, receipt)
        const entry = this.undoStack.at(-1)
        if (entry) this.amendableHistoryEntries.set(receipt, entry)
        const notificationFailure = measureCpuStage(CpuStage.commitPublish, () => this.publishCommittedRelease({ doc: committed.document, version: editIdentity.revision, message: before.label }))
        if (operation !== null) this.operationDiagnostics.finish(operation, 'committed', editIdentity.session, editIdentity.revision, committed.document, committedPage)
        this.publishEdit('edit', before.label, 'user', editIdentity)
        if (notificationFailure ?? previewFailure) reportPostcommitSubscriberError((notificationFailure ?? previewFailure)?.error)
        return result
      } else { if (doc !== this.state.doc) this.set({ doc }); finish('unchanged') }
    } catch (error) {
      finish('rejected')
      this.set({ doc: before.doc, selection: before.selection, message: String(error) })
    }
  }
  cancel() {
    this.previewLayout = undefined; this.posePreview = undefined
    if (this.propertyPreview) { this.cancelProperty(this.propertyPreview.lease); return }
    if (this.transaction) {
      const h = this.transaction
      if (this.diagnosticOperation !== null) this.operationDiagnostics.finish(this.diagnosticOperation, 'cancelled', this.sessionGeneration, this.state.version)
      this.diagnosticOperation = null; this.transaction = null
      try { this.set({ doc: h.doc, selection: h.selection }) }
      finally { if (h.subscriberFailure) reportPostcommitSubscriberError(h.subscriberFailure.error) }
    }
  }
  previewFromTransactionBase(fn?: () => void) {
    if (!this.transaction || this.propertyPreview) { fn?.(); return }
    const prev = this.state.doc, base = this.transaction.doc
    if (!fn) { if (prev !== base) { this.transaction.previewBase = undefined; this.set({ doc: base }) }; return }
    this.state = { ...this.state, doc: base }; this.lastChangeOutcome = 'idle'
    let threw = false
    try { fn() } catch (error) { threw = true; throw error } finally {
      if (this.state.doc === base) {
        if (threw || (this.lastChangeOutcome as Editor['lastChangeOutcome']) === 'rejected') this.state = { ...this.state, doc: prev }
        else if (prev !== base && this.transaction) { this.transaction.previewBase = undefined; this.set({ doc: base }) }
      }
    }
  }
  private pointHistoryState(doc: DesignDocument, page: string, selection: string[], edit?: PointEditHistory, redo = false): Partial<EditorState> {
    const state = this.state
    const id = selection[0]
    const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
    const activeVectorTool: Tool | null =
      state.tool === 'vector' || state.tool === 'bend' || state.tool === 'paint-bucket' || state.tool === 'cut'
        ? state.tool : null
    const split = !sketch && redo ? edit?.splitLayers : undefined
    if (split && selection.length === split.length && split.every((id, index) =>
      selection[index] === id && doc.nodes[id]?.kind === 'vector' && doc.nodes[id].visible && !doc.nodes[id].locked))
      return { tool: activeVectorTool ?? 'vector', editingVertex: null, editingVertices: [] }
    const saved = !sketch && edit && edit.layer === id ? (redo ? edit.after : edit.before) : undefined
    const sameSelection = state.selection.length === selection.length && selection.every((item, i) => state.selection[i] === item)
    if ((!saved && !(activeVectorTool !== null && state.page === page && sameSelection)) || !selection.length) return {}
    const validByNode = new Map<string, Set<string>>()
    for (const nodeId of selection) {
      const target = doc.nodes[nodeId]
      if (!target?.visible || target.locked || !['vector','rectangle','ellipse','line','polygon','star'].includes(target.kind)) return {}
      try { validByNode.set(nodeId, new Set(editablePointNetwork(target, sketch).vertices.map(p => p.id))) }
      catch { return {} } // An unsupported source stays selected outside point edit.
    }
    return { tool: activeVectorTool ?? 'vector', ...filterPointHistoryEntries(validByNode, selection, edit && edit.layer === id ? (redo ? edit.after : edit.before) : state) }
  }
  private historyTool(source: EditorEditEvent['source']): Tool {
    const { tool } = this.state
    return source === 'user' && (tool === 'shape-builder' || creationToolStaysArmed(tool, interfacePreference.getSnapshot().uiMode))
      ? tool : 'select'
  }
  undo(source: EditorEditEvent['source'] = 'user') {
    this.clearTransientPreview()
    if(this.restricted(this.undoStack.at(-1)?.label,this.undoStack.at(-1)?.exemption)){this.notify(this.mutationRestriction||'');return}
    this.repeatedDuplicate = null
    // First Undo only cancels the owned draft or active drag transaction, not the preceding authored edit.
    if (this.propertyPreview) { this.cancelProperty(this.propertyPreview.lease); return }
    if (this.transaction) { this.cancel(); return }
    const action = beginEditorAction(this, CanvasAction.undo, ActionSource.unknown, 228)
    try {
    this.cancel()
    const h = this.undoStack.at(-1)
    if (!h) return
    const operation = this.operationDiagnostics.begin(this.sessionGeneration, this.state.version, 'undo', this.state.selection.length)
    let doc: DesignDocument
    try {
      doc = undoHistoryDocument(this.historyCore!)
    } catch (error) {
      this.operationDiagnostics.finish(operation, 'rejected', this.sessionGeneration, this.state.version)
      this.notify(String(error))
      return
    }
    this.undoStack.pop()
    this.redoStack.push({ ...h, afterPage: h.afterPage ?? this.state.page, afterSelection: h.afterSelection ?? [...this.state.selection] })
    retirePoseDocument(doc); renewComponentResolution(doc); activateDocumentFonts(doc)
    const editIdentity = { documentId: doc.id, session: this.sessionGeneration, revision: this.state.version + 1 }
    const result = { status: 'committed' as const, revision: editIdentity.revision }
    this.committedEditReceipts.set(result, Object.freeze({ ...editIdentity, document: doc, pageId: h.page,
      selection: Object.freeze([...h.selection]), canUndo: this.canUndo, canRedo: this.canRedo }))
    const notificationFailure = this.publishCommittedState({
      page: h.page, selection: h.selection,
      doc,
      tool: this.historyTool(source), commentSelection:undefined, commentDraft:undefined,
      editingVertex: null, editingVertices: [],
      ...(source === 'user' ? this.pointHistoryState(doc, h.page, h.selection, h.pointEdit) : {}),
      version: editIdentity.revision,
      message: `撤销：${h.label}`,
    })
    this.operationDiagnostics.finish(operation, 'committed', editIdentity.session, editIdentity.revision, doc, h.page)
    this.publishEdit('undo', h.label, source, editIdentity)
    if (notificationFailure) reportPostcommitSubscriberError(notificationFailure.error)
    return result
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  private rollbackHistoryEntry(latest: HistoryEntry): boolean {
    if (!this.historyCore) return false
    const rolled = this.historyCore.rollbackLast(this.historyCore.revision)
    if (!rolled) return false
    this.undoStack.pop(); this.redoStack = []; this.repeatedDuplicate = null
    activateDocumentFonts(rolled.document); retirePoseDocument(rolled.document); renewComponentResolution(rolled.document)
    const editIdentity = { documentId: rolled.document.id, session: this.sessionGeneration, revision: this.state.version + 1 }
    const notificationFailure = this.publishCommittedState({
      page: latest.page, selection: [...latest.selection], doc: rolled.document, tool: this.state.tool,
      commentSelection: undefined, commentDraft: undefined, editingVertex: null, editingVertices: [],
      version: editIdentity.revision, message: '',
    })
    this.publishEdit('undo', latest.label, 'user', editIdentity)
    if (notificationFailure) reportPostcommitSubscriberError(notificationFailure.error)
    return true
  }
  /** Roll back only the exact latest uncommitted turn entry issued by `receipt`. */
  rollbackCommittedEdit(receipt: CommittedEditReceipt): boolean {
    const latest = this.undoStack.at(-1)
    if (!latest || !this.historyCore || this.amendableHistoryEntries.get(receipt) !== latest ||
      receipt.document !== this.state.doc || receipt.session !== this.sessionGeneration ||
      receipt.revision !== this.state.version) return false
    return this.rollbackHistoryEntry(latest)
  }
  /** Atomically roll back this exact consecutive tail of committed entries
   * without adding an undo step or leaving redo entries behind. */
  rollbackCommittedEdits(receipts: readonly CommittedEditReceipt[]): boolean {
    if (!receipts.length || !this.historyCore) return false
    const entries = this.undoStack.slice(-receipts.length)
    const last = receipts[receipts.length - 1]
    if (entries.length !== receipts.length || !last ||
        last.document !== this.state.doc || last.session !== this.sessionGeneration || last.revision !== this.state.version ||
        receipts.some((receipt, index) => this.amendableHistoryEntries.get(receipt) !== entries[index] ||
          receipt.session !== this.sessionGeneration)) return false
    let rolled: ReturnType<typeof this.historyCore.rollbackLast> = null
    for (let index = 0; index < receipts.length; index++) {
      rolled = this.historyCore.rollbackLast(this.historyCore.revision)
      if (!rolled) return false
    }
    if (!rolled) return false
    this.undoStack.splice(this.undoStack.length - receipts.length)
    this.redoStack = []
    this.repeatedDuplicate = null
    activateDocumentFonts(rolled.document); retirePoseDocument(rolled.document); renewComponentResolution(rolled.document)
    const editIdentity = { documentId: rolled.document.id, session: this.sessionGeneration, revision: this.state.version + 1 }
    const notificationFailure = this.publishCommittedState({
      page: entries[0].page, selection: [...entries[0].selection], doc: rolled.document, tool: this.state.tool,
      commentSelection: undefined, commentDraft: undefined, editingVertex: null, editingVertices: [],
      version: editIdentity.revision, message: '',
    })
    this.publishEdit('undo', entries[entries.length - 1].label, 'user', editIdentity)
    if (notificationFailure) reportPostcommitSubscriberError(notificationFailure.error)
    return true
  }
  /** Cancel an untouched newly created layer without recording a delete step. */
  rollbackCreatedLayer(id: string): boolean {
    const latest = this.undoStack.at(-1), node = this.state.doc.nodes[id]
    if (!latest || !this.historyCore || !latest.created?.includes(id) || !node ||
        node.kind !== 'text' || node.text.trim() !== '') return false
    return this.rollbackHistoryEntry(latest)
  }
  redo(source: EditorEditEvent['source'] = 'user') {
    this.clearTransientPreview()
    if(this.restricted(this.redoStack.at(-1)?.label,this.redoStack.at(-1)?.exemption)){this.notify(this.mutationRestriction||'');return}
    this.repeatedDuplicate = null
    if (!this.settleOwnedPropertyPreview('edit')) return
    const action = beginEditorAction(this, CanvasAction.redo, ActionSource.unknown, 229)
    try {
    this.cancel()
    const h = this.redoStack.at(-1)
    if (!h) return
    const operation = this.operationDiagnostics.begin(this.sessionGeneration, this.state.version, 'redo', this.state.selection.length)
    let doc: DesignDocument
    try {
      doc = redoHistoryDocument(this.historyCore!)
    } catch (error) {
      this.operationDiagnostics.finish(operation, 'rejected', this.sessionGeneration, this.state.version)
      this.notify(String(error))
      return
    }
    this.redoStack.pop()
    const redoPage = h.afterPage ?? h.page
    const redoSelection = h.pointEdit?.splitLayers ?? h.afterSelection ?? h.selection
    this.undoStack.push({ ...h, page: h.page, selection: h.selection, afterPage: redoPage, afterSelection: redoSelection })
    retirePoseDocument(doc); renewComponentResolution(doc); activateDocumentFonts(doc)
    const editIdentity = { documentId: doc.id, session: this.sessionGeneration, revision: this.state.version + 1 }
    const result = { status: 'committed' as const, revision: editIdentity.revision }
    this.committedEditReceipts.set(result, Object.freeze({ ...editIdentity, document: doc, pageId: redoPage,
      selection: Object.freeze([...redoSelection]), canUndo: this.canUndo, canRedo: this.canRedo }))
    const notificationFailure = this.publishCommittedState({
      page: redoPage, selection: [...redoSelection],
      doc,
      tool: this.historyTool(source), commentSelection:undefined, commentDraft:undefined,
      editingVertex: null, editingVertices: [],
      ...(source === 'user' ? this.pointHistoryState(doc, redoPage, redoSelection, h.pointEdit, true) : {}),
      version: editIdentity.revision,
      message: `重做：${h.label}`,
    })
    this.operationDiagnostics.finish(operation, 'committed', editIdentity.session, editIdentity.revision, doc, redoPage)
    this.publishEdit('redo', h.label, source, editIdentity)
    if (notificationFailure) reportPostcommitSubscriberError(notificationFailure.error)
    return result
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  private readonly pausedSketchTabs = new Set<string>()
  toggleSketchSmartLayoutPause() {
    if (this.disposed || this.mutationRestriction || this.state.busy || this.interactionActive ||
      interfacePreference.getSnapshot().uiMode !== 'sketch') return
    const paused = !this.state.sketchSmartLayoutPaused
    if (paused) this.pausedSketchTabs.add(this.state.doc.id)
    else this.pausedSketchTabs.delete(this.state.doc.id)
    this.set({ sketchSmartLayoutPaused: paused })
  }
  forgetSketchSmartLayoutPause(id: string) {
    this.pausedSketchTabs.delete(id)
    if (id === this.state.doc.id && this.state.sketchSmartLayoutPaused) this.set({ sketchSmartLayoutPaused: false })
  }
  private get pausesSmartLayout() {
    return !!this.state.sketchSmartLayoutPaused && interfacePreference.getSnapshot().uiMode === 'sketch'
  }
  private readonly workspaceTabViews = new Map<string, { page: string; selection: string[]; view: View }>()
  forgetWorkspaceTabView(id: string) {
    this.workspaceTabViews.delete(id)
  }
  load(value: unknown, preserveView=false, restoreTabView=false, restoreHistory=false) {
    if (this.disposed) return false
    this.clearTransientPreview()
    this.clearDeferredPanelCommit()
    if (!this.settleOwnedPropertyPreview('navigation') || !commitPendingEdits(this)) return false
    this.pasteRootContainer = undefined
    const previous=this.state
    const previousView = this.temporaryZoom?.view ?? this.effectiveView()
    const prepared = ensurePreparedDocument(value), encoding = preparedDocumentEncoding(prepared)
    const doc = takePreparedDocument(prepared)!
    if (!restoreTabView && !(preserveView && previous.doc.id === doc.id)) this.pausedSketchTabs.clear()
    this.cameraState.remember(previous.doc.id, previous.page, previousView)
    if (restoreTabView && previous.doc.id !== doc.id) {
      this.workspaceTabViews.delete(previous.doc.id)
      this.workspaceTabViews.set(previous.doc.id, { page: previous.page, selection: [...previous.selection], view: previousView })
      if (this.workspaceTabViews.size > 16) {
        const oldest = this.workspaceTabViews.keys().next().value
        if (oldest !== undefined) this.workspaceTabViews.delete(oldest)
      }
    }
    const visiblePages = realPages(doc)
    const visiblePage = (id: unknown) =>
      typeof id === 'string' && visiblePages.some(page => page.id === id) ? id : undefined
    const tabView = restoreTabView && !preserveView ? this.workspaceTabViews.get(doc.id) : undefined
    const tabPage = visiblePage(tabView?.page)
    const tabParents = tabPage && tabView!.selection.length ? allParents(doc) : undefined
    const tabSelection = tabPage && tabParents
      ? tabView!.selection.filter(id => interactivePath(doc, tabPage, id, true, tabParents).length) : []
    const saved = !preserveView && interfacePreference.getSnapshot().rememberViewport
      ? this.cameraState.recall(doc.id, doc.pages.map(p => p.id)) : undefined
    const sketch = doc.designSystem?.sketchContainers
    const archivedIndex = sketch?.currentPageIndex
    const archivedPage = typeof sketch?.sketchCurrentPageId === 'string' ? sketch.sketchCurrentPageId
      : typeof archivedIndex === 'number' && Number.isSafeInteger(archivedIndex) ? doc.pages[archivedIndex]?.id : undefined
    this.restoredCamera = !!saved || !!tabView
    this.operationDiagnostics.endSession()
    this.diagnosticOperation = null
    if (doc.id === this.state.doc.id) this.layerDisclosures.delete(doc.id)
    this.sessionEpoch++
    this.repeatedDuplicate = null
    const adoptedSession = this.sessionEpoch, adoptedVersion = this.state.version + 1
    if (this.revealRequest) this.consumeReveal(this.revealRequest.nonce)
    this.preservedViewSession=(preserveView || saved || tabView)?this.sessionEpoch:-1
    this.initialFitSession=-1
    this.geometryJob?.cancel()
    // Cache the leaving tab's graph history. A shared Editor serves every
    // workspace tab, so clearing here made a tab switch permanently discard
    // Undo/Redo. Only workspace tab adoption asks to restore it; file opens,
    // reverts and recovery deliberately start a fresh history.
    const previousId = previous.doc.id
    let cachedCore: ReturnType<typeof createEditingHistory> | undefined
    if (previousId !== doc.id) {
      if (this.historyCore && (this.undoStack.length || this.redoStack.length)) {
        cachedCore = this.historyCore
        this.tabHistories.delete(previousId)
        this.tabHistories.set(previousId, { undo: this.undoStack, redo: this.redoStack, core: cachedCore })
        while (this.tabHistories.size > 8) {
          const oldest = this.tabHistories.keys().next().value
          if (oldest === undefined) break
          this.tabHistories.get(oldest)?.core.free()
          this.tabHistories.delete(oldest)
        }
      } else if (this.historyCore) {
        this.historyCore.free()
        this.historyCore = null
      }
    } else if (this.historyCore && !restoreHistory) {
      this.historyCore.free()
      this.historyCore = null
    }
    let cachedHistory = restoreHistory ? this.tabHistories.get(doc.id) : undefined
    if (cachedHistory && !equalValue(cachedHistory.core.document, doc)) { this.tabHistories.delete(doc.id); cachedHistory.core.free(); cachedHistory = undefined }
    if (cachedHistory) {
      this.tabHistories.delete(doc.id); this.undoStack = cachedHistory.undo; this.redoStack = cachedHistory.redo; this.historyCore = cachedHistory.core
    } else {
      if (!restoreHistory) { const stale = this.tabHistories.get(doc.id); if (stale) { this.tabHistories.delete(doc.id); if (stale.core !== this.historyCore) stale.core.free() } }
      if (this.historyCore && this.historyCore !== cachedCore) this.historyCore.free()
      this.undoStack = []; this.redoStack = []
      this.historyCore = null
    }
    this.transaction = null
    if (preserveView && previous.doc.id === doc.id) {
      this.pageViewsScope = this.currentPageViewsScope(doc.id)
    } else {
      this.pageViews.clear()
      this.pageSelections.clear()
    }
    this.set({
      doc,
      sketchSmartLayoutPaused: this.pausedSketchTabs.has(doc.id),
      page: tabPage ?? visiblePage(saved?.pageId) ?? (preserveView ? visiblePage(previous.page) : undefined)
        ?? visiblePage(archivedPage) ?? visiblePages[0]?.id ?? doc.pages[0].id,
      selection:preserveView?previous.selection.filter(id=>!!doc.nodes[id]):tabSelection,
      editingVertex: null, editingVertices: [], editingHandle: null, renamingLayer: null,
      alignmentReference: undefined,
      frameCrop: null,
      outlines: false,
      hover: null,
      hoverSource: null,
      tool: 'select', commentSelection:undefined, commentDraft:undefined,
      view:(tabPage && tabView?.view) || saved?.view || (preserveView?previousView:{x:40,y:40,zoom:1}),
      version: adoptedVersion,
      message: '设计已打开',
      busy: false,
    })
    encoding?.bindCurrent(doc, () => !this.disposed && this.state.doc === doc &&
      this.state.version === adoptedVersion && this.sessionEpoch === adoptedSession)
    return true
  }
  newDocument() {
    const action = beginEditorAction(this, CanvasAction.newDocument, ActionSource.unknown, 230)
    try {
    if (this.load(blankForLocale(interfacePreference.getSnapshot().locale, undefined, currentNewDocumentColorProfile()))) action.result(ActionOutcome.observed)
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  select(ids: string[]) {
    const action = beginEditorAction(this, CanvasAction.selection, ActionSource.unknown, 201)
    try {
    const next = [...new Set(ids)]
    this.set({ selection: next, editingVertex: null, editingVertices:[], editingHandle: null,
      ...(this.state.renamingLayer && !next.includes(this.state.renamingLayer) ? { renamingLayer: null } : {}),
      // Selection changes the entered hierarchy. The old canvas hit can now
      // refer to an ancestor; do not leave that outline behind a deeper select.
      ...(this.state.hoverSource === 'canvas' ? { hover: null, hoverSource: null } : {}),
    })
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  clearSelection() { this.select([]) }
  hoverLayer(id: string | null, source: 'canvas' | 'layers' = 'canvas', clearForeign = false) {
    // Canvas pointer movement may clear a stale hover published by the layer
    // tree (the row can unmount through collapse/filter/virtualization before
    // pointerleave fires). Pointerleave keeps the source guard to avoid
    // flicker when entering the panel.
    if (id === null && this.state.hoverSource !== source && !clearForeign) return
    if (id === this.state.hover && source === this.state.hoverSource) return
    if (id && !interactivePath(this.state.doc, this.state.page, id, source === 'layers', this.pickContext(this.state.doc).parents).length) id = null
    if (this.state.hover === id && this.state.hoverSource === (id ? source : null)) return
    this.set({ hover: id, hoverSource: id ? source : null })
  }
  private navigateSelection(action: 'children' | 'parent' | 'next' | 'previous') {
    const ids = navigateSelection(this.state.doc, this.state.page, this.state.selection, action, this.parentMap(),
      interfacePreference.getSnapshot().uiMode === 'sketch')
    if (!ids) return false
    this.select(ids)
    return ids.length === this.state.selection.length && ids.every((id, i) => id === this.state.selection[i])
  }
  selectChildren() { return this.navigateSelection('children') }
  selectParent() { return this.navigateSelection('parent') }
  selectSibling(direction: 1 | -1) { return this.navigateSelection(direction === 1 ? 'next' : 'previous') }
  selectDeeper(point: Point, index?: SpatialIndex, zoom = this.state.view.zoom, snapshot?: PickSnapshot): { id: string; changed: boolean } | null {
    const hit = this.hit(point, true, index, zoom, snapshot)
    if (!hit) return null
    const document = snapshot?.document || this.state.doc, page = snapshot?.pageId || this.state.page
    const parents = this.parentMap(document)
    const skipGroupLevels = interfacePreference.getSnapshot().uiMode === 'sketch'
    const candidate = deeperSelectionHit(document, this.state.selection, hit,
      interactivePath(document, page, hit, false, parents), parents, skipGroupLevels)
    const id = interactivePath(this.state.doc, this.state.page, candidate, false, this.parentMap()).length ? candidate : hit
    const changed = this.state.selection.length !== 1 || this.state.selection[0] !== id
    this.select([id])
    return this.state.selection.length === 1 && this.state.selection[0] === id ? { id, changed } : null
  }
  topSelection(allowLocked = false) {
    if (!this.state.selection.length) return []
    const parents = this.pickContext(this.state.doc).parents,
      ids = new Set(this.state.selection)
    return this.state.selection.filter((id) => {
      if (!this.state.doc.nodes[id] || (!allowLocked && this.state.doc.nodes[id].locked)) return false
      let p = parents.get(id)
      while (p) {
        if (!allowLocked && this.state.doc.nodes[p]?.locked) return false
        if (ids.has(p)) return false
        p = parents.get(p)
      }
      return true
    })
  }
  /** Locked and unlocked layers together must not be partly moved or deleted. */
  selectionSplitsLocked() {
    if (this.state.selection.length < 2) return false
    const doc = this.state.doc, parents = this.parentMap()
    let locked = false, open = false
    for (const id of this.state.selection) {
      if (!doc.nodes[id]) continue
      if (isEffectivelyLocked(doc, id, parents)) locked = true
      else open = true
      if (locked && open) return true
    }
    return false
  }
  entries() {
    const entries = this.publishedScene?.entriesFor(this.state.doc, this.state.page, this.sessionGeneration)
    return entries ? [...entries] : scene(this.state.doc, this.state.page)
  }
  selectionBounds() {
    const top = this.topSelection(true)
    if (!top.length) return { x: 0, y: 0, width: 0, height: 0 }
    const selected = this.publishedScene?.selectedFor?.(this.state.doc, this.state.page, this.sessionGeneration, top)
    if (selected) return unionBounds(selected.map(entry => entry.bounds))
    const ids = new Set(top)
    const list = this.publishedScene?.entriesFor(this.state.doc, this.state.page, this.sessionGeneration)
      ?? scene(this.state.doc, this.state.page)
    const boxes = []
    const found = new Set<string>()
    for (const entry of list) if (ids.has(entry.id)) { boxes.push(entry.bounds); found.add(entry.id) }
    for (const id of ids) {
      if (found.has(id)) continue
      const hidden = hiddenActiveMaskSelectionEntry(this.state.doc, this.state.page, id)
      if (hidden) boxes.push(hidden.bounds)
    }
    return unionBounds(boxes)
  }
  /** Canvas press and the hover outline use the Mac Figma rule. Child paint
   * inside a frame selects that child; empty frame area selects the frame.
   * A group or boolean group selects itself until a descendant is already
   * selected. Command/Ctrl returns that same leaf every time. Components and
   * instances still capture ordinary clicks. */
  selectionHit(p: Point, deep = false, index?: SpatialIndex, zoom = this.state.view.zoom, snapshot?: PickSnapshot, includeLocked = false): string | null {
    return this.hit(p, deep, index, zoom, snapshot, undefined, 'paint-order', includeLocked)
  }
  /** Smallest eligible object inside the front board. Canvas hover uses
   * selectionHit so the outline matches the click; this remains for callers
   * that need the leaf independently of the entered hierarchy. */
  hoverHit(p: Point, index?: SpatialIndex, viewZoom = this.state.view.zoom, snapshot?: PickSnapshot): string | null {
    return this.hit(p,true,index,viewZoom,snapshot,undefined,'smallest')
  }
  hit(p: Point, deep = false, index?: SpatialIndex, viewZoom = this.state.view.zoom, snapshot?: PickSnapshot, eligible?: (node:DesignNode)=>boolean, priority: 'paint-order' | 'smallest' = 'paint-order', includeLocked = false): string | null {
    const authored = snapshot?.document || this.state.doc,
      withRepeats = this.pickContext(authored).parents.hasRepeats ? expandRepeats(authored) : authored,
      d = kernelSpatialDocument(withRepeats),
      page = snapshot?.pageId || this.state.page,
      entries = (withRepeats === authored ? index : undefined) || new SpatialIndex(scene(d, page)),
      tol = 5 / viewZoom
    // Hit the pixels actually on screen while a later frame is rendering. The
    // visible target must still be editable in the current document and page.
    if (page !== this.state.page || d.id !== this.state.doc.id) return null
    const liveParents = d !== this.state.doc ? this.pickContext(this.state.doc).parents : undefined
    const live = (id: string) => !liveParents || !!interactivePath(this.state.doc, this.state.page, repeatSourceId(d, id), false, liveParents).length
    // Exclusions depend on the query point and density; topology and world
    // matrices depend only on the immutable document, not the camera.
    const context = this.pickContext(d), {parents} = context
    const currentParents = liveParents ?? this.parentMap()
    const liveLocked = (id: string) =>
      isEffectivelyLocked(this.state.doc, repeatSourceId(d, id), currentParents)
    const rendered = context.parents.hasSketchMasks ? (context.maskScene ??= sketchMaskScene(d)) : d
    const {parents: renderParents, matrices} = this.pickContext(rendered)
    const matrixFor = (id: string): Matrix => {
      const cached = matrices.get(id)
      if (cached) return cached
      const parent = renderParents.get(id),
        n = rendered.nodes[id]
      const matrix = n
        ? multiply(parent && rendered.nodes[parent] ? matrixFor(parent) : identity(), n.transform)
        : identity()
      matrices.set(id, matrix)
      return matrix
    }
    const excludedClip = new Map<string, boolean>()
    const excludedMask = new Map<string, boolean>()
    // Group/text constraints retain their existing bounding-shape proxy here;
    // full text/group mask alpha requires a separate compositing contract.
    const legacyShape = (n: DesignNode) => !n.network && (n.kind === 'group' || n.kind === 'text')
    const clippedByAncestor = (id: string): boolean => {
      const cached = excludedClip.get(id)
      if (cached !== undefined) return cached
      const a = rendered.nodes[id]
      const result =
        !!a?.clip &&
        (legacyShape(a)
          ? !contains(
              { x: 0, y: 0, width: a.width, height: a.height },
              apply(inverse(matrixFor(id)), p),
            )
          : !kernelFillWorld(a, p, matrixFor(id), viewZoom))
      excludedClip.set(id, result)
      return result
    }
    const maskedBySibling = (id: string): boolean => {
      const cached = excludedMask.get(id)
      if (cached !== undefined) return cached
      const a = rendered.nodes[id]
      if (!a || a.maskChain === 'break') {
        excludedMask.set(id, false)
        return false
      }
      const parentId = renderParents.get(id)
      const parent = parentId ? rendered.nodes[parentId] : undefined
      if (!parent || parent.booleanOperation) {
        excludedMask.set(id, false)
        return false
      }
      const at = parent.children.indexOf(id)
      let mask: DesignNode | undefined
      let maskAt = -1
      if (at >= 0) {
        if (a.mask && (a.visible || a.maskType === 'shape')) {
          mask = a
          maskAt = at
        } else {
          for (let i = at - 1; i >= 0; i--) {
            const sib = rendered.nodes[parent.children[i]]
            if (!sib) continue
            if (sib.mask && (sib.visible || sib.maskType === 'shape')) {
              mask = sib
              maskAt = i
              break
            }
            if (sib.maskChain === 'break') break
          }
        }
      }
      // A mask owns only the siblings above it until the next mask or `Ignore Underlying Mask`.
      if (!mask || maskAt < 0) {
        excludedMask.set(id, false)
        return false
      }
      const outline = mask.maskType === 'outline' || mask.maskType === 'shape'
      if (at === maskAt) {
        const emptySelf =
          !outline &&
          (deep || mask.locked || !!mask.instanceOrigin || mask.maskChain !== undefined) &&
          (mask.opacity <= 0 || isEmptyLeafAlphaMask(mask))
        excludedMask.set(id, emptySelf)
        return emptySelf
      }
      const maskedByParent = true
      const hitMaskGeometry = () => {
        if (legacyShape(mask)) {
          return pointInContours(apply(inverse(matrixFor(mask.id)), p), contours(mask))
        }
        const maskMatrix = matrixFor(mask.id)
        const hasVisibleFill = mask.fills.some(f => f.visible !== false && f.opacity > 0)
        const hasVisibleStroke = mask.strokes.some(s => s.visible && s.width > 0 && s.paint.visible && s.paint.opacity > 0)
        const shapeMask = mask.maskType === 'shape'
        const bareOutline = mask.maskType === 'outline' && !hasVisibleFill && !hasVisibleStroke
        const testFill = shapeMask || bareOutline || hasVisibleFill || (!hasVisibleStroke && (mask.children.length > 0 || !isEmptyLeafAlphaMask(mask)))
        const testStroke = !shapeMask && hasVisibleStroke
        if (testFill && kernelFillWorld(mask, p, maskMatrix, viewZoom)) return true
        if (testStroke) {
          const strokeContours = kernelStrokeContours(mask)
          if (strokeContours.length) {
            const localPt = apply(inverse(maskMatrix), p)
            if (strokeContours.some(group => pointInContours(localPt, group))) return true
          }
        }
        return false
      }
      const result =
        maskedByParent &&
        ((!outline && mask.opacity <= 0) ||
          (!outline && isEmptyLeafAlphaMask(mask)) ||
          !hitMaskGeometry())
      excludedMask.set(id, result)
      return result
    }
    let hovered: SceneEntry | undefined, hoverOwner: string | undefined, frameFallback: SceneEntry | undefined
    const owner = (entry: SceneEntry) => entry.ancestors.find(id => d.nodes[id].kind === 'frame') ||
      (d.nodes[entry.id].kind === 'frame' ? entry.id :
        entry.ancestors.find(id => d.nodes[id].kind === 'section') || entry.ancestors[0] || entry.id)
    const area = (entry: SceneEntry) => Math.max(0, entry.bounds.width) * Math.max(0, entry.bounds.height)
    for (const e of entries
      .query({ x: p.x - tol, y: p.y - tol, width: tol * 2, height: tol * 2 })
      .reverse()) {
      const n = d.nodes[e.id]
      if (((e.locked || liveLocked(e.id)) && !includeLocked) || n.kind === 'group' || !live(e.id) || (eligible&&!eligible(n))) continue
      if (!deep && e.ancestors.some(ancId => {
        const anc = d.nodes[ancId]
        if (!anc?.booleanOperation) return false
        const entered = this.state.selection.some(sid => {
          if (sid === ancId) return false
          for (let cur = parents.get(sid); cur; cur = parents.get(cur)) if (cur === ancId) return true
          return false
        })
        return !entered
      })) continue
      const renderedSelf = rendered.nodes[e.id] ?? n
      const shallowMaskGroup = !deep && !n.locked && !n.instanceOrigin && n.maskChain === undefined && d.nodes[parents.get(e.id) ?? '']?.kind === 'group'
      if (!shallowMaskGroup && renderedSelf.mask && renderedSelf.maskType !== 'shape' && renderedSelf.maskType !== 'outline' && (renderedSelf.opacity <= 0 || isEmptyLeafAlphaMask(renderedSelf))) continue
      if (priority === 'smallest' && hovered) {
        // Do not select through a foreground board. Within that board, a
        // descendant beats its parent; siblings use area, then paint order.
        if (owner(e) !== hoverOwner || hovered.ancestors.includes(e.id)) continue
        if (!e.ancestors.includes(hovered.id) && area(e) >= area(hovered)) continue
      }
      if (rendered === d) {
        if (maskedBySibling(e.id) || e.ancestors.some(anc => clippedByAncestor(anc) || maskedBySibling(anc))) continue
      } else {
        if (maskedBySibling(e.id)) continue
        let ancestor = renderParents.get(e.id)
        while (ancestor && rendered.nodes[ancestor] && !clippedByAncestor(ancestor) && !maskedBySibling(ancestor)) {
          ancestor = renderParents.get(ancestor)
        }
        if (ancestor && rendered.nodes[ancestor]) continue
      }
      let onTarget = kernelHitWorld(n, p, e.matrix, viewZoom)
      const localBoxHit = () => pointInContours(p, [boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(point => apply(e.matrix, point))])
      // Sketch interaction regions are intentionally paintless. Apply the same transformed box test after the standard lock, clip and mask gates.
      if (!onTarget && n.kind === 'rectangle' && readSketchNodeBinding(d, n, 'sketchSourceHotspot') === 'true' &&
          interfacePreference.getSnapshot().uiMode === 'sketch') onTarget = localBoxHit()
      if (!onTarget && n.kind === 'frame' && !n.fills.some(paint => paint.visible) && !n.strokes.some(stroke => stroke.visible) && !n.network && !n.vectorGeometry &&
          (n.radii.every(radius => radius === 0) && n.smoothing === 0 ? localBoxHit() : kernelFillWorld(n, p, e.matrix, viewZoom))) {
        frameFallback ??= e
        continue
      }
      if (!onTarget && shallowMaskGroup && n.mask && (n.opacity <= 0 || isEmptyLeafAlphaMask(n))) onTarget = localBoxHit()
      if (!onTarget) continue
      if (priority === 'smallest') { hovered = e; hoverOwner ??= owner(e); continue }
      if (deep) return repeatSourceId(d, e.id)
      const candidate = shallowSelectionHit(d, this.state.selection, e.id, [...e.ancestors, e.id], parents); return repeatSourceId(d, live(candidate) ? candidate : e.id)
    }
    if (hovered || !frameFallback) return hovered ? repeatSourceId(d, hovered.id) : null
    const fallback = deep ? frameFallback.id : shallowSelectionHit(d, this.state.selection, frameFallback.id, [...frameFallback.ancestors, frameFallback.id], parents); return repeatSourceId(d, live(fallback) ? fallback : frameFallback.id)
  }
  add(
    kind: Kind,
    b: { x: number; y: number; width: number; height: number },
    parent?: string,
    network?: Network,
  ) {
    const action = beginEditorAction(this, CanvasAction.create, ActionSource.unknown, 202)
    try {
    const n = node(kind, b.x, b.y, Math.max(1, b.width), Math.max(1, b.height))
    if (interfacePreference.getSnapshot().uiMode === 'figma' && container(n)) n.blend = 'pass-through'
    if (network) n.network = network
    this.change(
      `创建${n.name}`,
      (d) => {
        d.nodes[n.id] = n
        ;(parent && d.nodes[parent]
          ? d.nodes[parent].children
          : d.pages.find((p) => p.id === this.state.page)!.children
        ).push(n.id)
      },
      [n.id],
    )
    return n.id
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  addFreehand(n: DesignNode, tool?: FreehandTool) {
    const action = beginEditorAction(this, CanvasAction.create, ActionSource.unknown, 203)
    try {
      // A pending property edit can settle a different snapshot inside change().
      const source = this.propertyPreview || this.propertyPreviewWrite ? undefined : this.state.doc
      const recipe = freehandRecipe(n, this.state.page, source)
      this.change(freehandToolActionLabel(tool), recipe, [n.id])
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  updatePointNetwork(
    id: string,
    network: Network,
    selected: string[],
    label: string,
    after?: (draft: DesignDocument, node: DesignNode) => void,
  ) {
    const state = this.state
    const existing = state.doc.nodes[id]
    if (state.tool !== 'vector' || !state.selection.includes(id) ||
        !existing || !['vector', 'rectangle', 'ellipse', 'polygon', 'star', 'line'].includes(existing.kind) ||
        state.busy || this.interactionActive ||
        isEffectivelyLocked(state.doc, id, this.parentMap())) return false
    const primary = state.editingVertex && selected.includes(state.editingVertex) ? state.editingVertex : selected[0] ?? null
    const pointEdit: PointEditHistory = {
      layer: id,
      before: { editingVertex: state.editingVertex, editingVertices: [...(state.editingVertices ?? [])] },
      after: { editingVertex: primary, editingVertices: [...selected] },
    }
    return this.change(label, doc => {
      const target = doc.nodes[id]
      if (target.kind !== 'vector' || target.vectorGeometry) Object.assign(target, pointNetworkPatch(target, network))
      else target.network = network
      after?.(doc, target)
    },
      undefined, [id], 'user', patchCategory({ network }), undefined, false, undefined, pointEdit).status === 'committed'
  }
  update(
    ids: string[],
    patch: Partial<DesignNode> | ((n: DesignNode, document: DesignDocument) => void),
    label = '修改属性',
    source?: 'properties',
    amendLast = false,
    admitResolved?: (document: DesignDocument) => void,
  ) {
    // Pointer previews are aggregated by their gesture owner, not logged per update.
    const commandCode = typeof patch !== 'function' && Object.hasOwn(patch, 'locked') ? 241 : typeof patch !== 'function' && Object.hasOwn(patch, 'visible') ? 242 : 240
    const sketchProperties = source === 'properties' && interfacePreference.getSnapshot().uiMode === 'sketch'
    const exempt = label === '切换锁定' || label === '切换可见性' || label === '重命名图层'
    const checkLayerLock = !exempt && (source !== 'properties' || sketchProperties)
    const parents = checkLayerLock ? this.parentMap() : undefined
    const action = this.interactionActive ? undefined : beginEditorAction(this, CanvasAction.layer, source === 'properties' ? ActionSource.properties : ActionSource.unknown, commandCode)
    try {
    // Sketch treats a locked layer, including one under a locked parent, as
    // read-only in the inspector. Figma still edits that layer from the sidebar.
    if (sketchProperties && !exempt && ids.some(id => this.state.doc.nodes[id] && isEffectivelyLocked(this.state.doc, id, parents))) {
      const message = interfacePreference.getSnapshot().locale === 'en' ? 'Unlock selected layers and their parents before editing' : '请先解锁选中的图层及其父级'
      this.notify(message); action?.result(ActionOutcome.blocked, ActionReason.locked)
      return { status: 'rejected' as const, revision: this.state.version, message }
    }
    const result = this.change(
      label,
      (d) => {
        for (const id of ids) {
          const n = d.nodes[id]
          if (n) {
            if (checkLayerLock && isEffectivelyLocked(d, id, parents)) continue
            const disabledOverrides = interfacePreference.getSnapshot().uiMode === 'sketch'
              ? disabledOverrideFields(d, id) : null
            const overrideBefore = disabledOverrides ? overrideFieldSnapshot(n) : undefined
            const drawBrush = n.vectorBrush ? {
              strokeWidth: n.strokes[0]?.width,
              brushWidth: n.vectorBrush.width,
              fillColor: n.fills[0]?.kind === 'solid' ? n.fills[0].color : undefined,
              strokeColor: n.strokes[0]?.paint.kind === 'solid' ? n.strokes[0].paint.color : undefined,
              preset: drawBrushPresetId(n.vectorBrush),
            } : undefined
            if (typeof patch === 'function') patch(n, d); else Object.assign(n, patch); if (typeof n.name === 'string' && hasControlCharacters(n.name)) throw new Error('图层名称不能包含控制字符')
            if (disabledOverrides && overrideBefore) {
              const blocked = [...changedOverrideFields(n, overrideBefore)].filter(field => disabledOverrides.has(field))
              if (blocked.length) throw new Error(interfacePreference.getSnapshot().locale === 'en'
                ? 'This component property is disabled for overrides'
                : '此组件属性已禁用覆盖')
            }
            if (drawBrush) reconcileDrawBrush(n, drawBrush)
            if (interfacePreference.getSnapshot().uiMode === 'sketch') keepSketchLayerStyleEdit(d, n, this.state.doc.nodes[id])
            if (interfacePreference.getSnapshot().uiMode === 'sketch')
              keepSketchTextStyleEdit(d, n, this.state.doc.nodes[id])
            if (!n.strokes.every(validStroke) || !validProfiles(n))
              throw new Error('描边参数无效，请检查宽度控制点、虚线或闭合接缝')
          }
        }
      },
      undefined,
      ids,
      'user',
      (label === '编辑文字' || label === '编辑富文本') ? 'text' : patchCategory(patch),
      admitResolved,
      amendLast,
    )
    if (result?.status === 'rejected') {
      action?.result(ActionOutcome.rejected, ActionReason.validation)
      if (result.message && (result.message.includes('禁用覆盖') || result.message.includes('disabled for overrides') || this.state.message !== result.message)) this.notify(result.message)
    }
    return result
    } finally { action?.finish() }
  }
  /** Property panel edits an explicitly selected layer; canvas gestures keep update()'s lock protection. */
  updateProperties(ids: string[], patch: Partial<DesignNode> | ((n: DesignNode, document: DesignDocument) => void), label = '修改属性') {
    return this.update(ids, patch, label, 'properties')
  }
  remove(pruneEmpty = true) {
    const action = beginEditorAction(this, CanvasAction.delete, ActionSource.unknown, 204)
    try {
    if (this.selectionSplitsLocked()) return
    const ids = this.topSelection()
    // Figma clears the selection. Sketch stays on the next Layer List sibling.
    const selection = interfacePreference.getSnapshot().uiMode === 'sketch'
      ? sketchDeleteSuccessor(this.state.doc, this.state.page, ids, this.parentMap())
      : []
    this.removeNodes(ids, '删除图层', selection, pruneEmpty)
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  /** Explicit-id deletion for canvas tools (eraser). Locked layers and layers
   * under a locked ancestor are skipped, matching selection-based delete. */
  removeNodes(ids: string[], label = '删除图层', selection?: string[], pruneEmpty = true) {
    const action = beginEditorAction(this, CanvasAction.delete, ActionSource.unknown, 205)
    try {
    this.change(
      label,
      (d) => {
        const parents = allParents(d)
        const rawMetadata = d.designSystem?.sketchContainers?.nodeMetadata
        const nodeMetadata = rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)
          ? (rawMetadata as Record<string, unknown>) : undefined
        const del = (id: string) => {
          d.nodes[id]?.children.forEach(del)
          delete d.nodes[id]
          if (nodeMetadata && id in nodeMetadata) delete nodeMetadata[id]
        }
        const byParent = new Map<string, { list: string[]; drop: Set<string> }>()
        for (const id of ids) {
          let blocked = !d.nodes[id] || d.nodes[id].locked
          let current = parents.get(id)
          // Page ids appear as parents of root layers; they are not lockable nodes.
          while (!blocked && current && d.nodes[current]) {
            blocked = d.nodes[current].locked
            current = parents.get(current)
          }
          if (blocked) continue
          const p = parents.get(id)
          const list = d.nodes[p || '']?.children || d.pages.find((v) => v.id === p)?.children
          if (list && p) {
            const group = byParent.get(p)
            if (group) group.drop.add(id)
            else byParent.set(p, { list, drop: new Set([id]) })
          }
          del(id)
        }
        for (const { list, drop } of byParent.values()) list.splice(0, list.length, ...list.filter((id) => !drop.has(id)))
        if (pruneEmpty) pruneEmptyGroups(d, parents, byParent.keys())
      },
      selection,
    )
    if (this.state.tool === 'vector' || this.state.tool === 'bend' || this.state.tool === 'paint-bucket' || this.state.tool === 'cut') {
      const validVector = this.state.selection.length > 0 && this.state.selection.every(id => { const t = this.state.doc.nodes[id]; return !!t && t.visible && !t.locked && ['vector', 'rectangle', 'ellipse', 'line', 'polygon', 'star'].includes(t.kind) })
      if (!validVector) this.set({ tool: 'select', editingVertex: null, editingVertices: [] })
    }
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  previewSuggestedLayout(frameId = this.topSelection()[0]): LayoutSuggestionPreview {
    return { ...previewLayoutSuggestion(this.state.doc, frameId), revision: this.state.version }
  }
  applySuggestedLayout(preview: LayoutSuggestionPreview, suggestionId: string) {
    // Validate before opening history; the callback revalidates after pending edits.
    const current = this.previewSuggestedLayout(preview.frameId)
    if (current.revision !== preview.revision || current.fingerprint !== preview.fingerprint) throw new Error('Layout preview is stale; preview again before applying')
    if (!current.suggestions.some(s => s.id === suggestionId)) throw new Error('Unknown layout suggestion')
    const result = this.change('应用建议布局', doc => { applyLayoutSuggestion(doc, preview.frameId, preview.fingerprint, suggestionId) })
    if (result.status === 'rejected') throw new Error(result.message)
    return result
  }
  bakeSelectionRepeats(selected?: readonly string[]) {
    if (!commitPendingEdits(this) || !this.settleOwnedPropertyPreview('edit')) return
    const ids = [...(selected ?? this.topSelection())]
    if (!ids.length) return
    let nextSelection: string[] = []
    const probe = cloneValue(this.state.doc)
    nextSelection = bakeRepeatsInDocument(probe, ids)
    if (!nextSelection.length) return
    const seededIds = Object.keys(probe.nodes).filter(k => !this.state.doc.nodes[k])
    let cursor = 0
    const result = this.change(
      '烘焙重复变换',
      doc => {
        bakeRepeatsInDocument(doc, ids, () => seededIds[cursor++] ?? uid())
      },
      nextSelection,
    )
    if (result.status === 'rejected') throw new Error(result.message)
    return result
  }
  autoLayout(requestedMode?: AutoLayout['mode'], selected?: readonly string[]) {
    const originalDocument = this.state.doc.id, originalSession = this.sessionGeneration
    if (!commitPendingEdits(this) || !this.settleOwnedPropertyPreview('edit')) return
    if (this.state.doc.id !== originalDocument || this.sessionGeneration !== originalSession) throw new Error('Layout command document was superseded')
    const ids = [...(selected ?? this.state.selection)], state = { fresh: true }
    if (!ids.length) return
    const documentId = this.state.doc.id, session = this.sessionGeneration, revision = this.state.version
    const assertOwner = (doc: DesignDocument) => {
      if (doc.id !== documentId || this.sessionGeneration !== session || this.state.version !== revision) throw new Error('Layout command owner was superseded')
    }
    const pref = interfacePreference.getSnapshot()
    const sketch = pref.uiMode === 'sketch'
    const createdName = sketch
      ? (pref.locale === 'en' ? 'Stack' : '层叠')
      : (pref.locale === 'en' ? 'Auto layout' : '自动布局')
    const single = ids.length === 1 ? this.state.doc.nodes[ids[0]] : undefined
    const singleContainer = !!single && container(single)
    const singleSketchStack = sketch && !!single && !singleContainer && !single.booleanOperation && !single.mask &&
      requestedMode !== 'grid'
    if (!sketch && requestedMode !== 'none' && ids.some(id => this.state.doc.nodes[id]?.kind === 'section'))
      throw new SelectionCommandError('invalid_parent', 'Sections do not support Auto Layout')
    if (sketch && requestedMode !== 'none' && ids.length > 1 && ids.some(id => this.state.doc.nodes[id]?.kind === 'section'))
      throw new SelectionCommandError('invalid_parent', 'Sections cannot be nested in a frame')
    if (requestedMode === undefined && !singleSketchStack) {
      // Infer the layout from authored geometry. A new Figma wrapper has no
      // outset, so an aligned selection starts with zero inferred padding.
      const admitted = layoutCommandAdmission(this.state.doc, ids, 'add', sketch), roots = admitted.ids
      if (roots.some(id => this.state.doc.nodes[id].booleanOperation || this.state.doc.nodes[id].mask)) throw new Error('Boolean and mask containers require dedicated operations')
      if (roots.length === 1 && container(this.state.doc.nodes[roots[0]])) {
        const result = this.change(sketch ? sketchStackHistoryLabel('set', pref.locale) : '设置自动布局', doc => {
          assertOwner(doc); layoutCommandAdmission(doc, ids, 'add', sketch)
          const inferred = JSON.parse(inferred_layout_json(serializeDocumentJson(doc), roots[0]))
          const target = doc.nodes[roots[0]]
          const hugGroup = (inferred.direction === 'horizontal' || inferred.direction === 'vertical')
            && materializeGroupContent(doc, roots[0])
          if (hugGroup) inferred.padding = [0, 0, 0, 0]
          if (!sketch || target.kind !== 'section') target.kind = 'frame'
          target.layout = { ...defaultLayout(), ...target.layout, mode: 'horizontal', ...(sketch && (!target.layout || target.layout.mode === 'none') ? { stackingOrder: 'first-on-top' as const } : {}) }
          if (!applyInferredFrame(doc, target.id, inferred) && target.kind !== 'section' && target.children.length >= 2) {
            const tree = JSON.parse(
              inferred_hierarchy_json(
                serializeDocumentJson(doc),
                JSON.stringify(target.children),
                JSON.stringify([target.width, target.height]),
              ),
            ) as InferredHierarchyNode | null
            applyInferredHierarchyToFrame(doc, target.id, tree)
          }
          restoreSketchContainerFit(doc, target)
          if (hugGroup) target.sizing = { ...defaultSizing(), ...target.sizing, width: 'hug', height: 'hug' }
        })
        if (result.status === 'rejected') throw new Error(result.message)
        return result
      }
      const parent = lowestCommonParent(this.state.doc, roots, admitted.parents, admitted.pageId)
      const outset = interfacePreference.getSnapshot().uiMode === 'figma' ? 0 : 16
      const chosen = new Set(roots)
      const entryBoxes = this.entries().filter(entry => chosen.has(entry.id)).map(entry => entry.bounds)
      const box = entryBoxes.length === roots.length
        ? unionBounds(entryBoxes)
        : unionBounds(roots.map(id => {
            const n = this.state.doc.nodes[id]
            const wm = worldMatrix(this.state.doc, id, admitted.parents)
            return bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(point => apply(wm, point)))
          }))
      const pm = worldMatrix(this.state.doc, parent, admitted.parents), frame = node('frame', 0, 0, Math.max(1, box.width + 2 * outset), Math.max(1, box.height + 2 * outset))
      frame.name = roots.length === 1 ? autoLayoutWrapperName(this.state.doc.nodes[roots[0]], createdName) : createdName
      frame.fills = []
      frame.clip = false
      frame.layout = sketch ? { ...defaultLayout(), stackingOrder: 'first-on-top' } : defaultLayout(); frame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
      frame.transform = multiply(inverse(pm), translate(box.x - outset, box.y - outset))
      const result = this.change(sketch ? sketchStackHistoryLabel('create', pref.locale) : '创建自动布局', doc => {
        assertOwner(doc); layoutCommandAdmission(doc, ids, 'add', sketch)
        const docParents = allParents(doc)
        const worldById = new Map(roots.map(id => [id, worldMatrix(doc, id, docParents)]))
        const siblings = doc.nodes[parent]?.children || doc.pages.find(page => page.id === parent)!.children
        const siblingIndex = new Map(siblings.map((id, idx) => [id, idx]))
        const at = Math.min(...roots.map(id => siblingIndex.get(directChildInParent(id, parent, docParents)) ?? siblings.length)), world = multiply(pm, frame.transform)
        const invWorld = inverse(world)
        const localX = new Map(roots.map(id => [id, apply(invWorld, apply(worldById.get(id)!, { x: 0, y: 0 })).x]))
        frame.children = [...roots].sort((a, b) => localX.get(a)! - localX.get(b)!)
        doc.nodes[frame.id] = frame
        siblings.splice(at, 0, frame.id)
        for (const id of roots) {
          doc.nodes[id].transform = multiply(inverse(world), worldById.get(id)!)
          if (doc.nodes[id].constraints)
            doc.nodes[id].constraints = { ...doc.nodes[id].constraints!, referenceWidth: null, referenceHeight: null }
          const srcParent = docParents.get(id)!
          const srcList = doc.nodes[srcParent]?.children || doc.pages.find(page => page.id === srcParent)!.children
          const index = srcList.indexOf(id); if (index >= 0) srcList.splice(index, 1)
        }
        const inferred = JSON.parse(inferred_layout_json(serializeDocumentJson(doc), frame.id))
        if (!applyInferredFrame(doc, frame.id, inferred) && roots.length >= 2) {
          const tree = JSON.parse(
            inferred_hierarchy_json(
              serializeDocumentJson(doc),
              JSON.stringify(frame.children),
              outset > 0 ? JSON.stringify([frame.width, frame.height]) : undefined,
            ),
          ) as InferredHierarchyNode | null
          applyInferredHierarchyToFrame(doc, frame.id, tree)
        }
      }, [frame.id])
      if (result.status === 'rejected') throw new Error(result.message)
      return result
    }
    if (requestedMode === 'none') {
      prepareLayoutRemove(this.state.doc, ids, state, sketch)
      const result = this.change(sketch ? sketchStackHistoryLabel('remove', pref.locale) : '移除自动布局', doc => { assertOwner(doc); applyLayoutRemove(doc, prepareLayoutRemove(doc, ids, state, sketch)) }, ids)
      if (result.status === 'rejected') throw new Error(result.message)
      return result
    }
    const options = {
      mode: requestedMode === 'vertical' ? 'vertical' as const : 'horizontal' as const,
      ...(singleSketchStack ? { gap: 0, padding: { top: 0, right: 0, bottom: 0, left: 0 } } : {}),
    }
    const wrapperName = singleSketchStack ? createdName : autoLayoutWrapperName(single, createdName)
    const named = singleContainer ? options : { ...options, name: wrapperName }
    const initial = prepareLayoutAdd(this.state.doc, ids, named, state, sketch)
    const wrapperId = initial.wrapper?.id
    const result = this.change(sketch ? sketchStackHistoryLabel('set', pref.locale) : '设置自动布局', doc => {
      assertOwner(doc)
      const plan = prepareLayoutAdd(doc, ids, { ...named, ...(wrapperId ? { id: wrapperId } : {}) }, state, sketch)
      applyLayoutAdd(doc, plan, requestedMode !== 'grid')
      if (requestedMode === 'grid') {
        const target = doc.nodes[plan.target]
        switchToGridLayout(target.layout!, plan.wrapper ? undefined : single?.layout?.mode,
          target.children.map(id => doc.nodes[id]))
      }
    }, [initial.target])
    if (result.status === 'rejected') throw new Error(result.message)
    return result
  }
  previewLayoutOrder(id: string, point: Point): boolean {
    if (this.restricted(this.transaction?.label, this.transaction?.exemption)) return false; const tx=this.transaction,hasSaved=!!tx&&(tx.copy?.flowSizing.has(id)||tx.flow?.sizing.has(id)||tx.placementSizing?.has(id)),saved=tx?.copy?.flowSizing.get(id)??tx?.flow?.sizing.get(id)??tx?.placementSizing?.get(id)
    if(hasSaved){const parked=previewParkedStackOrder(this,id,point,saved);if(parked!==undefined)return parked}
    const base = tx?.previewBase || tx?.doc || this.state.doc,
      parents = this.parentMap(base), parent = parents.get(id),
      // Flow order comes from the live preview so dragging back still updates.
      p = this.state.doc.nodes[parent || ''] ?? base.nodes[parent || ''], n = base.nodes[id]
    if (!p?.layout || p.layout.mode === 'none' || n.sizing?.absolute || n.kind === 'slice') return false
    const cursor = apply(inverse(worldMatrix(base, p.id, parents)), point),
      axis = p.layout.mode === 'vertical' ? 1 : 0
    if(cursor.x<0||cursor.y<0||cursor.x>p.width||cursor.y>p.height)return false
    if (p.layout.mode === 'grid') {
      const preview = gridDragPreview(base, p.id, id, cursor)
      if (!preview) return false
      if (preview.doc) { if (this.transaction) this.transaction.layoutPreview = true; this.set({ doc: preview.doc }) }
      else if (this.state.doc !== base) this.set({ doc: base })
      return true
    }
    const reverse = stackOrder(p.layout) === 'first-on-top'
    const flow = p.children.filter(child => child !== id && (base.nodes[child].visible || sketchReservesSpace(base, base.nodes[child])) && !base.nodes[child].sizing?.absolute && base.nodes[child].kind !== 'slice')
    if (reverse) flow.reverse()
    let before: string | undefined
    if (p.layout.wrap) before = wrappedInsertion(this.state.doc.nodes, flow, cursor, axis)
    else before = stackInsertionBefore(this.state.doc.nodes, flow, cursor, axis)
    const children = p.children.filter((child) => child !== id)
    const at = before ? children.indexOf(before) + Number(!!reverse) : reverse ? 0 : children.length
    children.splice(at, 0, id)
    if (sameChildOrder(p.children, children)) return true
    try {
      const island = layoutFlowIsland(base, parents, p.id, children)
      if (island) {
        if (this.transaction) this.transaction.layoutPreview = true; this.set({ doc: applyIslandLayout(base, island, kernelLayout(island)) })
        return true
      }
    } catch {
      // A rejected subset keeps the original full-document solve below.
    }
    try {
      const candidate = { ...base, nodes: { ...base.nodes, [p.id]: { ...p, children } } }
      Components.captureOverrides(base, candidate)
      if (candidate.schemaVersion < 6 && hasLocalVariableModes(candidate)) candidate.schemaVersion = Math.max(candidate.schemaVersion, 6) as 6 | 7 | 8 | 9 | 10
      if (candidate.schemaVersion < 7 && Object.values(candidate.nodes).some(n => n.arc || n.cornerRadius || n.constrainProportions)) candidate.schemaVersion = Math.max(7, candidate.schemaVersion) as 7 | 8 | 9 | 10
      if (candidate.schemaVersion < 9 && hasGradientBlur(candidate)) candidate.schemaVersion = Math.max(9,candidate.schemaVersion) as 9 | 10
      if(candidate.schemaVersion < 10 && hasLocalTools(candidate))candidate.schemaVersion=Math.max(10,candidate.schemaVersion) as DesignDocument['schemaVersion'];if(candidate.schemaVersion < 11 && hasRulerGuides(candidate as DesignDocument))candidate.schemaVersion=Math.max(11,candidate.schemaVersion) as DesignDocument['schemaVersion'];if(candidate.schemaVersion < 12 && hasSchema12FrameProperties(candidate as DesignDocument))candidate.schemaVersion=Math.max(12,candidate.schemaVersion) as DesignDocument['schemaVersion'];if(candidate.schemaVersion < 13 && hasImageAdjusts(candidate as DesignDocument))candidate.schemaVersion=Math.max(13,candidate.schemaVersion) as DesignDocument['schemaVersion'];if(candidate.schemaVersion < 14 && hasPatternTiles(candidate as DesignDocument))candidate.schemaVersion=Math.max(14,candidate.schemaVersion) as DesignDocument['schemaVersion'];if(candidate.schemaVersion < 15 && hasSchema15Features(candidate))candidate.schemaVersion=15;if(candidate.schemaVersion < 16 && Object.values(candidate.nodes).some(n=>n.vectorGeometry||n.booleanOperation==='compoundEvenodd'||n.booleanOperation==='compoundNonzero'))candidate.schemaVersion=16;if(candidate.schemaVersion < 17 && hasSchema17Features(candidate))candidate.schemaVersion=17;if(candidate.schemaVersion < 18 && hasSchema18Features(candidate))candidate.schemaVersion=18;if(candidate.schemaVersion < 20 && hasSchema20Features(candidate))candidate.schemaVersion=20;if(candidate.schemaVersion < 21 && hasSchema21Features(candidate))candidate.schemaVersion=21;if(candidate.schemaVersion < 27 && hasSchema27Features(candidate))candidate.schemaVersion=27;if(candidate.schemaVersion < 19 && hasSchema19Features(candidate))candidate.schemaVersion=19
      if (candidate.schemaVersion < 22 && hasSchema22Features(candidate)) candidate.schemaVersion = 22
      if (candidate.schemaVersion < 8 && (hasStrokeMarkers(candidate) || hasLayerExports(candidate))) candidate.schemaVersion = Math.max(8,candidate.schemaVersion) as 8 | 9 | 10
      if (candidate.schemaVersion < TEXT_BASELINE_OFFSET_SCHEMA && hasSchema43Features(candidate)) candidate.schemaVersion = TEXT_BASELINE_OFFSET_SCHEMA; if (candidate.schemaVersion < SHADER_CODE_LAYER_SCHEMA && hasSchema44Features(candidate)) candidate.schemaVersion = SHADER_CODE_LAYER_SCHEMA
      if (this.transaction) this.transaction.layoutPreview = true; this.set({ doc: kernelLayout(candidate) })
    } catch (error) {
      this.notify(String(error))
    }
    return true
  }
  stackDropPreview(ids: readonly string[], point: Point) { return stackDropIndicator(this, ids, point) }
  createComponent() {
    const ids = this.topSelection()
    const figma = interfacePreference.getSnapshot().uiMode === 'figma'
    let root = ''
    const selected: string[] = []
    this.change('创建主组件', (d) => {
      root = Components.createMain(d, ids, this.state.page, figma)
      if (d.nodes[root]?.component) selected.push(root)
    }, selected)
    return root
  }
  createSelectedComponents(asSet: boolean) {
    const { doc, page, selection } = this.state
    const figma = interfacePreference.getSnapshot().uiMode === 'figma'
    const ids = this.topSelection(true)
    const parents = this.parentMap(doc)
    const selected: string[] = []
    const result = this.change(asSet ? '创建组件集' : '分别创建组件', draft => {
      if (ids.length < 2 || ids.length !== selection.length || ids.some(id => {
        const node = doc.nodes[id]
        // Figma wraps each selected ordinary layer (shape, group, text, frame)
        // in its own main component. Only live component/instance structure is
        // excluded; the wrapper is created by createMain (#2623).
        return !interactivePath(doc, page, id, false, parents).length || !node ||
          node.kind === 'section' || node.component || node.componentSet || node.instance || node.instanceOrigin
      }))
        throw new Error('请选择可编辑且未嵌套在组件中的普通图层')
      const roots = ids.map(id => Components.createMain(draft, [id], page, figma))
      if (!asSet) { selected.push(...roots); return }
      const set = Components.variantSet(draft, roots, page, undefined, { uiLocale: interfacePreference.getSnapshot().locale })
      const used = new Set<string>()
      for (const id of roots) {
        const name = draft.nodes[id].name.trim() || 'Variant'
        let value = name
        for (let i = 2; used.has(value); i++) value = `${name} ${i}`
        used.add(value)
        draft.nodes[id].component!.variants = { 'Property 1': value }
      }
      selected.push(set)
    }, selected)
    return result
  }
  insertComponent(componentId: string, position?: Point, parent?: string) {
    let id = ''
    const v = this.state.view,
      p = position || { x: (160 - v.x) / v.zoom, y: (140 - v.y) / v.zoom }
    const selected: string[] = []
    this.change('插入组件实例', (d) => {
      let targetParent = parent ?? autoLayoutInsertionParent(d, this.state.page, p, position ? undefined : this.state.selection)
      if (!targetParent && position) targetParent = Components.findComponentDropHost(d, this.state.page, p)
      id = Components.insertInstance(d, componentId, this.state.page, p, targetParent)
      const set = Components.family(d, componentId)
      if (set) d.nodes[id].name = set.name
      if (d.nodes[id]?.instance) selected.push(id)
    }, selected)
    return id
  }
  private isInstanceLocked(id: string | undefined, owner?: string, doc = this.state.doc) {
    if (!id) return false
    const parents = this.parentMap(doc), root = owner ?? Components.instanceOwner(doc, id)
    return isEffectivelyLocked(doc, id, parents) || (!!root && isEffectivelyLocked(doc, root, parents))
  }
  detachInstance(id = this.state.selection[0]) {
    const owner = Components.instanceOwner(this.state.doc, id)
    if (owner && !this.isInstanceLocked(id, owner)) this.change('分离实例', (d) => Components.detach(d, owner))
  }
  resetInstance(id = this.state.selection[0]) {
    if (!this.isInstanceLocked(id)) this.change('重置实例覆盖', (d) => Components.resetInstance(d, id))
  }
  swapInstance(id: string, target: string, keepSize?:boolean, reveal?: boolean) {
    const {uiMode,locale}=interfacePreference.getSnapshot()
    return this.change('替换组件实例', (d) => {
      if (this.isInstanceLocked(id, undefined, d)) throw new Error('图层已锁定')
      if (uiMode === 'sketch') {
        const node = d.nodes[id]
        const owner = node?.instanceOrigin ? d.nodes[node.instanceOrigin.owner] : undefined
        const source = owner?.instance ? d.nodes[owner.instance.componentId] : undefined
        const sourceChild = node?.instanceOrigin ? Components.instanceDescendantSource(d, id) : undefined
        if (source && sourceChild && sketchSourceDisabledFields(d, source, sourceChild.id).has('symbolID')) {
          throw new Error(locale === 'en' ? 'This symbol override is disabled' : '此嵌套组件已禁用覆盖')
        }
      }
      Components.swapInstance(d, id, target,
        uiMode==='sketch' ? locale : undefined, uiMode==='sketch' ? keepSize : undefined, reveal)
    })
  }
  declareComponentSlot(targetId: string, name: string) {
    this.change('声明内容插槽', d => { ComponentSlots.declareSlot(d, targetId, name) })
  }
  removeComponentSlot(componentId: string, slotId: string) {
    this.change('移除内容插槽', d => ComponentSlots.removeSlot(d, componentId, slotId))
  }
  assignComponentSlot(instanceId: string, slotId: string, roots: string[] | null) {
    if (!this.isInstanceLocked(instanceId)) this.change('设置插槽内容', d => ComponentSlots.assignSlot(d, instanceId, slotId, roots))
  }
  setComponentProperty(id: string, key: string, value: string | boolean) {
    if (this.isInstanceLocked(id)) return
    this.change('修改组件属性', (d) => {
      const instance = d.nodes[id]?.instance
      const source = instance && d.nodes[instance.componentId]
      const property = source ? Components.effectiveComponentProperties(d, source.id)[key] : undefined
      if (source && property && interfacePreference.getSnapshot().uiMode === 'sketch' &&
          !sketchSourcePropertyFilter(d, source)(property)) {
        throw new Error(interfacePreference.getSnapshot().locale === 'en'
          ? 'This component property is disabled for overrides'
          : '此组件属性已禁用覆盖')
      }
      Components.setProperty(d, id, key, value)
    })
  }
  exposeComponentProperty(target: string, kind: ComponentProperty['kind'], name: string) {
    if (!isEffectivelyLocked(this.state.doc, target, this.parentMap())) this.change('定义组件属性', (d) => Components.defineProperty(d, target, kind, name))
  }
  defineComponentSetProperty(
    setId: string,
    kind: ComponentProperty['kind'],
    name: string,
    defaultValue: string | boolean,
  ) {
    if (!isEffectivelyLocked(this.state.doc, setId, this.parentMap())) this.change('添加组件集属性', (d) => Components.defineComponentSetProperty(d, setId, kind, name, defaultValue))
  }
  defineComponentProperty(
    componentId: string,
    kind: ComponentProperty['kind'],
    name: string,
    defaultValue: string | boolean,
  ) {
    if (!isEffectivelyLocked(this.state.doc, componentId, this.parentMap())) this.change('添加组件属性', (d) => Components.defineComponentProperty(d, componentId, kind, name, defaultValue))
  }
  removeVariantAxis(setId: string, axis: string) {
    if (!isEffectivelyLocked(this.state.doc, setId, this.parentMap())) this.change('删除变体属性', d => { removeVariantAxisInDoc(d, setId, axis, interfacePreference.getSnapshot().uiMode === 'sketch') })
  }
  reorderVariantAxis(setId: string, axis: string, delta: -1 | 1) {
    if (!isEffectivelyLocked(this.state.doc, setId, this.parentMap())) this.change('调整变体属性顺序', d => { reorderVariantAxisInDoc(d, setId, axis, delta, interfacePreference.getSnapshot().uiMode === 'sketch') })
  }
  renameVariantValue(setId: string, axis: string, from: string, to: string) { return renameSketchVariantValue(this, setId, axis, from, to) }
  reorderVariantValue(setId: string, axis: string, value: string, delta: -1 | 1) {
    this.change('调整变体值顺序', d => { reorderVariantValueInDoc(d, setId, axis, value, delta) })
  }
  removeVariantValue(setId: string, axis: string, value: string) {
    this.change('删除变体值', d => { removeVariantValueInDoc(d, setId, axis, value) })
  }
  setSketchTextOverride(childId: string, value: string, options?: { explicitBlank?: boolean }) {
    if (this.isInstanceLocked(childId)) return
    const { uiMode, locale } = interfacePreference.getSnapshot()
    this.change(
      !options?.explicitBlank && value === '' ? '重置实例文字覆盖' : '覆盖实例文字',
      (d) => {
        if (uiMode === 'sketch') {
          const child = d.nodes[childId]
          const owner = child?.instanceOrigin ? d.nodes[child.instanceOrigin.owner] : undefined
          const source = owner?.instance ? d.nodes[owner.instance.componentId] : undefined
          const sourceChild = child?.instanceOrigin ? Components.instanceDescendantSource(d, childId) : undefined
          if (source && sourceChild && sketchSourceDisabledFields(d, source, sourceChild.id).has('stringValue')) {
            throw new Error(locale === 'en' ? 'This text override is disabled' : '此文本已禁用覆盖')
          }
        }
        Components.applySketchTextOverride(d, childId, value, options)
      },
    )
  }
  addVariant(id = this.state.selection[0]) {
    const { doc, page } = this.state, parents = this.parentMap(doc), sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
    if (!id || !doc.nodes[id]?.component || isEffectivelyLocked(doc, id, parents)) return ''
    if (sketch && (!interactivePath(doc, page, id, false, parents).length || !sketchComponentAction(doc, [id], parents).enabled)) return ''
    const first = sketch && !Components.family(this.state.doc, id)
    let created = ''
    this.change('添加组件变体', d => {
      const activeLocale = interfacePreference.getSnapshot().locale
      created = Components.addVariant(d, id, this.state.page, sketch ? activeLocale : undefined, sketch ? undefined : activeLocale)
    })
    if (this.state.doc.nodes[created]?.component)
      this.select([first ? this.parentMap().get(created)! : created])
    return created
  }
  combineVariants() {
    const ids = this.topSelection(), sketch = interfacePreference.getSnapshot().uiMode === 'sketch', parents = this.parentMap()
    if (!ids.length || ids.some(id => isEffectivelyLocked(this.state.doc, id, parents))) return
    if (sketch && (ids.length < 2 || ids.length !== this.topSelection(true).length ||
        !sketchComponentAction(this.state.doc, ids, parents).enabled)) return
    let id = ''
    this.change('创建组件集', d => {
      const activeLocale = interfacePreference.getSnapshot().locale
      id = Components.variantSet(d, ids, this.state.page, sketch ? activeLocale : undefined, sketch ? undefined : { uiLocale: activeLocale })
    })
    if (this.state.doc.nodes[id]?.componentSet) this.select([id])
  }
  switchVariant(id: string, axis: string, value: string) {
    if (this.isInstanceLocked(id)) return
    const { uiMode, locale, sketchPreserveInstanceSize } = interfacePreference.getSnapshot()
    this.change('切换组件变体', (d) => Components.switchVariant(d, id, axis, value,
      uiMode === 'sketch' ? locale : undefined, uiMode === 'sketch' ? sketchPreserveInstanceSize : undefined))
  }
  bindVariantAxis(id: string, axis: string, variableId: string) {
    if (this.isInstanceLocked(id)) return
    this.change('绑定变体变量', d => bindVariantAxisVariable(d, id, axis, variableId))
  }
  unbindVariantAxis(id: string, axis: string) {
    if (this.isInstanceLocked(id)) return
    this.change('解除变体变量绑定', d => { unbindVariantAxisVariable(d, id, axis) })
  }
  addVariantAxis(setId: string, name: string) {
    if (isEffectivelyLocked(this.state.doc, setId, this.parentMap())) return
    this.change('添加变体属性', (d) => {
      const set = d.nodes[setId]
      if (!set?.componentSet || !validVariantAxisName(name))
        throw new Error('变体属性名称无效')
      const members = Components.variantMembers(d, set)
      const figma = interfacePreference.getSnapshot().uiMode !== 'sketch'
      const firstVariants = members.length ? d.nodes[members[0]]?.component?.variants : undefined
      const order = firstVariants ? variantAxisOrder(d, set, firstVariants) : []
      for (const id of members) {
        const variants = d.nodes[id].component!.variants
        if (Object.hasOwn(variants, name)) throw new Error('变体属性已存在')
        const { uiMode, locale } = interfacePreference.getSnapshot()
        const defaultVal = { en: uiMode === 'sketch' ? 'Value 1' : 'Default', 'zh-CN': uiMode === 'sketch' ? '值 1' : '默认' }[locale]
        variants[name] = defaultVal
        if (uiMode === 'sketch') d.nodes[id].name = Object.values(variants).join('/')
      }
      if (figma) {
        const nextOrder = order.includes(name) ? order : [...new Set([...order, ...Object.keys(firstVariants ?? {}), name])]
        setVariantAxisOrder(d, d.nodes[setId]!, nextOrder)
      }
    })
  }
  goToMain(id = this.state.selection[0]) {
    const n = this.state.doc.nodes[id],
      owner = n?.instance
        ? n
        : this.state.doc.nodes[Components.instanceOwner(this.state.doc, id) || '']
    const target = owner?.instance?.componentId
    if (!target || !this.state.doc.nodes[target]) return
    const parents = this.parentMap()
    let page = target
    while (parents.has(page)) page = parents.get(page)!
    this.switchPage(page)
    this.select([target])
    const node = this.state.doc.nodes[target]
    const matrix = worldMatrix(this.state.doc, target)
    const box = bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(matrix, point)))
    this.set({ view: fitBounds(box, this.viewportSize(), { padding: 60, maxZoom: 1 }) })
  }
  /** Page topology must never be folded into a captured gesture's preview base.
   * Match PageList admission, and recheck after flushing recoverable input. */
  private admitPageMutation() {
    if (this.interactionActive || this.state.busy) return false
    const session = this.sessionGeneration, documentId = this.state.doc.id
    return commitPendingEdits(this) && !this.interactionActive && !this.state.busy && this.sessionGeneration === session && this.state.doc.id === documentId
  }
  addPage(options: { divider?: boolean; after?: string } = {}) {
    const action = beginEditorAction(this, CanvasAction.page, ActionSource.unknown, 210)
    try {
    const session = this.sessionGeneration, documentId = this.state.doc.id
    const ownsDocument = () => this.sessionGeneration === session && this.state.doc.id === documentId
    if (!this.admitPageMutation() || !ownsDocument()) { action.result(ActionOutcome.blocked, this.interactionActive || this.state.busy ? ActionReason.busy : ActionReason.validation); return false }
    const divider = !!options.divider, activePage = this.state.page
    const p = { id: uid(), name: divider ? '---' : interfacePreference.getSnapshot().locale === 'en'
      ? `Page ${pageCountWithoutDividers(this.state.doc) + 1}`
      : `页面 ${pageCountWithoutDividers(this.state.doc) + 1}`, children: [], background: '#eeeff3' }
    const at = options.after ? this.state.doc.pages.findIndex(page => page.id === options.after) : -1
    const result = this.change(divider ? '新建页面分隔线' : '新建页面', d => {
      d.pages.splice(at >= 0 ? at + 1 : d.pages.length, 0, p)
    }, divider ? [...this.state.selection] : [])
    if (result.status !== 'committed') return false
    if (!ownsDocument() || !this.state.doc.pages.some(page => page.id === p.id)) { action.result(ActionOutcome.cancelled, ActionReason.superseded); return false }
    if (divider) return this.state.page === activePage
    this.set({ page: p.id })
    if (!ownsDocument() || this.state.page !== p.id) return false
    const entry = this.undoStack.at(-1)
    if (entry) entry.afterPage = p.id
    return true
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  reorderPage(id: string, before?: string) {
    const action = beginEditorAction(this, CanvasAction.page, ActionSource.unknown, 211)
    try {
    const session = this.sessionGeneration, documentId = this.state.doc.id
    const ownsDocument = () => this.sessionGeneration === session && this.state.doc.id === documentId
    if (!this.admitPageMutation() || !ownsDocument()) { action.result(ActionOutcome.blocked, this.interactionActive || this.state.busy ? ActionReason.busy : ActionReason.validation); return false }
    if (!this.state.doc.pages.some(page => page.id === id) || id === before) return false
    const result = this.change('调整页面顺序', d => {
      const at = d.pages.findIndex(page => page.id === id), [page] = d.pages.splice(at, 1)
      const target = before ? d.pages.findIndex(page => page.id === before) : d.pages.length
      if (target < 0) throw new Error('目标页面已不存在')
      d.pages.splice(target, 0, page)
    })
    return result.status === 'committed' && ownsDocument()
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  duplicatePage(id = this.state.page, layout: UiMode = 'sketch') {
    const action = beginEditorAction(this, CanvasAction.page, ActionSource.unknown, 212)
    try {
    const session = this.sessionGeneration, documentId = this.state.doc.id
    const ownsDocument = () => this.sessionGeneration === session && this.state.doc.id === documentId
    if (!this.admitPageMutation() || !ownsDocument()) { action.result(ActionOutcome.blocked, this.interactionActive || this.state.busy ? ActionReason.busy : ActionReason.validation); return false }
    const source = this.state.doc, page = source.pages.find(value => value.id === id)
    if (!page) return false
    const divider = pageDivider(page)
    let name = divider ? '---' : duplicateName(page.name, interfacePreference.getSnapshot().locale)
    if (!divider && layout === 'figma') {
      const names = new Set(userPages(source).map(page => page.name))
      const numbered = /^(.*\S) (\d+)$/.exec(page.name)
      const suffix = Number(numbered?.[2])
      const useNumber = !!numbered && Number.isSafeInteger(suffix) && suffix < Number.MAX_SAFE_INTEGER - names.size - 1
      const base = useNumber ? numbered[1] : page.name
      let next = useNumber ? Math.max(2, suffix + 1) : 2
      name = copyName(base, ` ${next}`)
      while (names.has(name)) name = copyName(base, ` ${++next}`)
    }
    const content = this.copyGraph(page.children), copied = { ...cloneValue(page), id: uid(), name, children: [] as string[] }
    const activePage = this.state.page
    const target = divider || layout === 'figma' ? activePage : copied.id
    const nextSelection = target === activePage ? this.state.selection : []
    const result = this.change('复制页面', d => {
      d.pages.splice(d.pages.findIndex(value => value.id === id) + 1, 0, copied)
      duplicateGraph(d, content, { page: copied.id, sourcePageId: page.id })
    }, nextSelection)
    if (result.status !== 'committed') return false
    if (!ownsDocument() || !this.state.doc.pages.some(page => page.id === copied.id) ||
        !this.state.doc.pages.some(page => page.id === target)) { action.result(ActionOutcome.cancelled, ActionReason.superseded); return false }
    if (this.state.page !== target) this.set({ page: target })
    if (ownsDocument() && this.state.page === target) {
      const entry = this.undoStack.at(-1)
      if (entry) entry.afterPage = target
      return true
    }
    return false
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  removePage(page = this.state.page) {
    const action = beginEditorAction(this, CanvasAction.page, ActionSource.unknown, 213)
    try {
    const session = this.sessionGeneration, documentId = this.state.doc.id
    const ownsDocument = () => this.sessionGeneration === session && this.state.doc.id === documentId
    if (!this.admitPageMutation() || !ownsDocument()) { action.result(ActionOutcome.blocked, this.interactionActive || this.state.busy ? ActionReason.busy : ActionReason.validation); return false }
    if (!canDeletePage(this.state.doc, page)) {
      this.notify('至少保留一个页面')
      return false
    }
    const result = this.change('删除页面', d => {
      const p = d.pages.find((p) => p.id === page)!
      const del = (id: string) => { d.nodes[id].children.forEach(del); delete d.nodes[id] }
      p.children.forEach(del)
      d.pages = d.pages.filter((p) => p.id !== page)
    }, this.state.page === page ? [] : this.state.selection)
    if (result.status !== 'committed') return false
    if (!ownsDocument()) { action.result(ActionOutcome.cancelled, ActionReason.superseded); return false }
    if (this.state.page === page) {
      const nextPage = firstRealPageId(this.state.doc)
      this.set({ page: nextPage })
      if (ownsDocument() && this.state.page === nextPage) {
        const entry = this.undoStack.at(-1)
        if (entry) entry.afterPage = nextPage
      }
    }
    return ownsDocument()
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  /** Record the active page after the latest committed edit for redo restoration. */
  recordLastEditAfterPage(page: string) {
    if (!this.state.doc.pages.some(item => item.id === page)) return false
    const entry = this.undoStack.at(-1)
    if (!entry) return false
    entry.afterPage = page
    return true
  }
  /** Filter a selection to ids that still live under `pageId` in `doc`. */
  private selectionOnPage(doc: DesignDocument, pageId: string, ids: readonly string[]): string[] {
    if (!ids.length) return []
    const parents = this.parentMap(doc)
    const pageIds = new Set(doc.pages.map(item => item.id))
    const seen = new Set<string>()
    return ids.filter(id => {
      if (seen.has(id) || !doc.nodes[id]) return false
      let current = id
      for (let depth = 0; depth < 256; depth++) {
        const parent = parents.get(current)
        if (!parent) return false
        if (pageIds.has(parent)) {
          if (parent !== pageId) return false
          seen.add(id)
          return true
        }
        if (!doc.nodes[parent]) return false
        current = parent
      }
      return false
    })
  }
  switchPage(page: string) {
    const action = beginEditorAction(this, CanvasAction.page, ActionSource.unknown, 214)
    const en = interfacePreference.getSnapshot().locale === 'en'
    const fail = (reason: 'missing' | 'changed' | 'retained') => {
      action.result(reason === 'changed' ? ActionOutcome.cancelled : ActionOutcome.blocked,
        reason === 'missing' ? ActionReason.noTarget : reason === 'changed' ? ActionReason.superseded : ActionReason.validation)
      this.notify(en
        ? reason === 'missing' ? 'The page does not exist or cannot be activated'
          : reason === 'changed' ? 'The document changed before the page switch; try again'
            : 'The page could not be switched; finish the current input or operation and try again'
        : reason === 'missing' ? '页面不存在，无法切换'
          : reason === 'changed' ? '文档在切换页面时已变化，无法切换，请重试'
            : '无法切换页面；请完成当前输入或操作后重试')
      return false
    }
    try {
    const session = this.sessionGeneration, documentId = this.state.doc.id
    const ownsDocument = () => this.sessionGeneration === session && this.state.doc.id === documentId
    if (!canActivatePage(this.state.doc, page)) return fail('missing')
    if (!commitPendingEdits(this) || !this.settleOwnedPropertyPreview('navigation')) { action.result(ActionOutcome.blocked, ActionReason.validation); return false }
    // Draft commit callbacks may replace the document. Revalidate before rollback.
    if (!ownsDocument()) return fail('changed')
    if (!canActivatePage(this.state.doc, page)) return fail('missing')
    this.cancel()
    // Cancellation publishes synchronously; a subscriber can adopt a new session
    // or remove the target. Never carry the old navigation across that boundary.
    if (!ownsDocument() || !canActivatePage(this.state.doc, page)) return fail('changed')
    this.repeatedDuplicate = null
    if (page !== this.state.page) {
      const outgoing = savedCamera(this.temporaryZoom?.view ?? this.effectiveView()) ?? this.state.view
      const scope = this.currentPageViewsScope()
      if (this.pageViewsScope !== scope) { this.pageViews.clear(); this.pageViewsScope = scope }
      if (this.pageSelectionsScope !== scope) { this.pageSelections.clear(); this.pageSelectionsScope = scope }
      this.pageViews.set(this.state.page, { ...outgoing })
      const outgoingSelection = this.selectionOnPage(this.state.doc, this.state.page, this.state.selection)
      if (outgoingSelection.length) this.pageSelections.set(this.state.page, outgoingSelection)
      else this.pageSelections.delete(this.state.page)
      const restoredSelection = this.selectionOnPage(this.state.doc, page, this.pageSelections.get(page) ?? [])
      const restored = this.pageViews.get(page) ??
        (interfacePreference.getSnapshot().rememberViewport
          ? this.cameraState.recall(this.state.doc.id, this.state.doc.pages.map(p => p.id), page, true)?.view
          : undefined)
      const resetVector = this.state.tool === 'vector' || this.state.tool === 'bend' || this.state.tool === 'paint-bucket' || this.state.tool === 'cut'
      this.set({ page, selection: restoredSelection, editingVertex: null, editingVertices: [], editingHandle: null, commentSelection: undefined, commentDraft: undefined, renamingLayer: null, ...(resetVector ? { tool: 'select' as const } : {}), view: restored ? { ...restored } : { x: 40, y: 40, zoom: 1 } })
    } else {
      this.set({ page, selection: this.selectionOnPage(this.state.doc, page, this.state.selection), editingVertex: null, editingVertices: [], editingHandle: null })
    }
    if (!ownsDocument()) return fail('changed')
    // setState's navigation guard can retain an older page when a synchronous
    // commit callback changed state mid-flight. Report it instead of returning
    // a silent false that leaves the page-list row looking pending.
    if (this.state.page !== page) return fail('retained')
    return true
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  renamePage(name: string, pageId = this.state.page) {
    const action = beginEditorAction(this, CanvasAction.page, ActionSource.unknown, 215)
    try {
    if (!this.admitPageMutation()) { action.result(ActionOutcome.blocked, this.interactionActive || this.state.busy ? ActionReason.busy : ActionReason.validation); return }
    const trimmed = name.trim()
    if (!trimmed || hasControlCharacters(trimmed)) return
    const target = this.state.doc.pages.find(p => p.id === pageId)
    if (!target) return
    const becomesDivider = pageDivider({ ...target, name: trimmed })
    if (becomesDivider && !realPages(this.state.doc).some(p => p.id !== target.id)) { this.notify('至少保留一个页面'); return }
    const switchesActive = becomesDivider && target.id === this.state.page
    const result = this.change('重命名页面', d => {
      const intended = d.pages.find(p => p.id === pageId)
      if (!intended) throw new Error('重命名目标页面已不存在')
      intended.name = trimmed
    }, switchesActive ? [] : undefined)
    if (result.status !== 'committed' || !switchesActive) return
    const next = realPages(this.state.doc)[0]
    if (!next) return
    this.set({ page: next.id, selection: [], editingVertex: null, editingVertices: [], editingHandle: null, commentSelection: undefined, commentDraft: undefined, renamingLayer: null })
    const entry = this.undoStack.at(-1)
    if (entry) { entry.afterPage = next.id; entry.afterSelection = [] }
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  group(mask = false, booleanOperation?: DesignNode['booleanOperation'], kind: 'group' | 'frame' | 'graphic' | 'section' = 'group',
    options: { stack?: 'back' | 'front'; clipFrame?: boolean } = {}) {
    const action = beginEditorAction(this, CanvasAction.group, ActionSource.unknown, 220)
    try {
      if (this.state.busy || this.interactionActive || !commitPendingEdits(this)) return
      if (!this.state.selection.length) return
      const base = this.state.doc, session = this.sessionGeneration, revision = this.state.version
      const { uiMode, locale } = interfacePreference.getSnapshot()
      if (booleanOperation) {
        // Sketch's five combine commands all create a result container named
        // localized "Combined Shape", regardless of the boolean
        // operation. Figma keeps its operation-specific defaults.
        const name = uiMode === 'sketch' && !mask ? (locale === 'en' ? 'Combined Shape' : '形状结合') : undefined
        const plan = prepareBooleanCreate(base, this.state.selection, { operation: booleanOperation, ...(name ? { name } : {}) }, { fresh: true }, 'existing-fill')
        if (mask && plan.wrap.ids.length < 2) throw new SelectionCommandError('invalid_params', 'Mask grouping requires at least two nodes')
        const label = mask ? '创建蒙版' : booleanOperation ? booleanOperationLabel(booleanOperation, locale) : kind === 'frame' ? (uiMode === 'sketch' ? '编组画框' : '创建选区画板') : '编组'
        return this.change(label, draft => {
          if (this.state.doc !== base || this.sessionGeneration !== session || this.state.version !== revision)
            throw new SelectionCommandError('superseded', 'Selection owner changed before boolean grouping')
          if (mask) {
            const maskNode = draft.nodes[plan.wrap.ids[0]]
            maskNode.mask = true
            if (maskNode.maskChain === 'break') delete maskNode.maskChain
            if (interfacePreference.getSnapshot().uiMode === 'sketch') {
              maskNode.maskType ??= 'shape'
              if (draft.schemaVersion < 4) draft.schemaVersion = 4
            }
          }
          applyBooleanCreate(draft, plan)
        }, [plan.wrapper.id])
      }
      const section = kind === 'section'
      const plan = prepareSelectionWrap(base, this.state.selection, { fresh: true }, undefined, { stack: options.stack, section })
      if (section) {
        const padding = uiMode === 'sketch' ? SKETCH_SECTION_PADDING : 0
        plan.transform = multiply(plan.transform, translate(-padding, -padding))
        plan.width += 2 * padding
        plan.height += 2 * padding
        for (const child of plan.transforms) child.transform = multiply(translate(padding, padding), child.transform)
      }
      if (mask && plan.ids.length < 2) throw new SelectionCommandError('invalid_params', 'Mask grouping requires at least two nodes')
      const group = node(kind === 'graphic' ? 'frame' : kind, 0, 0, plan.width, plan.height)
      configureSelectionWrapper(group, plan)
      if (kind === 'frame' && options.clipFrame) group.clip = true
      if (kind === 'graphic') {
        group.graphic = true
        group.clip = true
      }
      group.name = section
        ? (locale === 'en' ? 'Section' : '分区')
        : mask
          ? (locale === 'en' ? 'Mask group' : '蒙版组')
          : kind === 'graphic'
            ? (locale === 'en' ? 'Graphic' : '图形')
            : kind === 'frame'
              ? (locale === 'en' ? 'Frame' : uiMode === 'sketch' ? '画框' : '画板')
              : (locale === 'en' ? 'Group' : '编组')
      return this.change(section ? '编组为分区' : mask ? '创建蒙版' : kind === 'graphic' ? '编组图形' : kind === 'frame' ? (uiMode === 'sketch' ? '编组画框' : '创建选区画板') : '编组', draft => {
        if (this.state.doc !== base || this.sessionGeneration !== session || this.state.version !== revision)
          throw new SelectionCommandError('superseded', 'Selection owner changed before grouping')
        const maskTarget = mask ? applyMaskGroupTarget(draft, plan.ids, interfacePreference.getSnapshot().uiMode) : undefined
        if (group.graphic && draft.schemaVersion < 23) draft.schemaVersion = 23
        applySelectionWrap(draft, plan, group)
        if (maskTarget?.promote) {
          const wrapper = draft.nodes[group.id]
          if (wrapper) wrapper.children = [maskTarget.maskId, ...wrapper.children.filter(id => id !== maskTarget.maskId)]
        }
      }, [group.id])
    } catch (error) {
      action.result(ActionOutcome.rejected, ActionReason.validation)
      if (error instanceof SelectionCommandError) { this.notify(selectionErrorNotice(error.message, interfacePreference.getSnapshot().locale)); return { status: 'rejected' as const, code: error.code, revision: this.state.version } }
      throw error
    } finally { action.finish() }
  }
  ungroup() {
    const action = beginEditorAction(this, CanvasAction.ungroup, ActionSource.unknown, 221)
    try {
      if (this.state.busy || this.interactionActive || !commitPendingEdits(this)) return
      if (!this.state.selection.length) return
      const base = this.state.doc, session = this.sessionGeneration, revision = this.state.version
      const plan = prepareSelectionUnwrap(base, this.state.selection, { fresh: true }), selection = plan.entries.flatMap(entry => entry.children)
      return this.change('解除编组', draft => {
        if (this.state.doc !== base || this.sessionGeneration !== session || this.state.version !== revision)
          throw new SelectionCommandError('superseded', 'Selection owner changed before ungrouping')
        applySelectionUnwrap(draft, plan)
      }, selection)
    } catch (error) {
      action.result(ActionOutcome.rejected, ActionReason.validation)
      if (error instanceof SelectionCommandError) { this.notify(selectionErrorNotice(error.message, interfacePreference.getSnapshot().locale)); return { status: 'rejected' as const, code: error.code, revision: this.state.version } }
      throw error
    } finally { action.finish() }
  }
  reparent(id: string, parent: string, before?: string) { this.reparentMany([id], parent, before) }
  moveLayersToPage(page: string, selected: readonly string[] = this.state.selection) {
    const { doc, page: source } = this.state, session = this.sessionGeneration
    if (source === page || this.interactionActive || this.state.busy || !commitPendingEdits(this) ||
        this.sessionGeneration !== session || this.state.page !== source || this.state.doc.id !== doc.id ||
        this.interactionActive || this.state.busy || !realPages(this.state.doc).some(p => p.id === page)) return false
    const roots = pageMoveRoots(this.state.doc, source, selected, this.parentMap(), true)
    if (!roots) return false
    const result = this.reparentMany(roots, page)
    const receipt = this.committedEditReceipt(result)
    if (!receipt || this.sessionGeneration !== receipt.session || this.state.doc !== receipt.document ||
        this.state.version !== receipt.revision || this.state.page !== source ||
        this.state.selection.length !== roots.length || this.state.selection.some((id, index) => id !== roots[index])) return false
    this.repeatedDuplicate = null
    this.set({ page, selection: roots, editingVertex: null, editingVertices: [] })
    const entry = this.state.page === page ? this.undoStack.at(-1) : undefined
    if (entry) { entry.afterPage = page; entry.afterSelection = [...roots] }
    return this.state.page === page
  }
  reparentMany(ids: string[], parent: string, before?: string, selectionAfter?: string[]) {
    const action = beginEditorAction(this, CanvasAction.layer, ActionSource.unknown, 222)
    try {
    ids = [...new Set(ids)]
    const d = this.state.doc, parents = this.parentMap(), selected = new Set(ids)
    const roots = ids.filter(id => {
      if (!d.nodes[id] || d.nodes[id].locked) return false
      let p = parents.get(id)
      while (p) { if (selected.has(p) || d.nodes[p]?.locked) return false; p = parents.get(p) }
      return true
    })
    if (!roots.length || (d.nodes[parent] ? !container(d.nodes[parent]) || isEffectivelyLocked(d, parent, parents) : !d.pages.some(p => p.id === parent))) return
    if (!canReparentRoots(d, parent, roots, parents)) return
    if (interfacePreference.getSnapshot().uiMode === 'sketch' && !canNestSketchRoots(d.nodes[parent], roots.map(id => d.nodes[id]))) return
    let ancestor: string | undefined = parent
    while (ancestor) {
      if (roots.includes(ancestor)) { this.notify('不能将图层放入自身的后代'); return }
      ancestor = parents.get(ancestor)
    }
    if (roots.every(id => parents.get(id) === parent)) {
      const current = d.nodes[parent]?.children || d.pages.find(p => p.id === parent)!.children
      const moved = new Set(roots)
      const after = current.filter(id => !moved.has(id))
      const insertAt = before ? after.indexOf(before) : -1
      after.splice(insertAt < 0 ? after.length : insertAt, 0, ...roots)
      if (after.length === current.length && after.every((id, index) => id === current[index])) return
    }
    const transforms = new Map(roots.map(id => [id, worldMatrix(d, id)])), pm = inverse(worldMatrix(d, parent))
    return this.change('移动图层层级', next => {
      for (const id of roots) {
        const old = parents.get(id)!
        const list = next.nodes[old]?.children || next.pages.find(p => p.id === old)!.children
        list.splice(list.indexOf(id), 1)
      }
      const list = next.nodes[parent]?.children || next.pages.find(p => p.id === parent)!.children
      const at = before ? list.indexOf(before) : -1
      list.splice(at < 0 ? list.length : at, 0, ...roots)
      pruneEmptyGroups(next, parents, roots.map(id => parents.get(id)))
      const targetNode = next.nodes[parent]
      const targetAutoLayout = !!targetNode?.layout && targetNode.layout.mode !== 'none'
      for (const id of roots) {
        const moved = next.nodes[id], old = parents.get(id)
        if (moved.repeat && old && old !== parent) moved.repeat = transformRepeatPivot(moved.repeat, multiply(pm, worldMatrix(d, old)))
        moved.transform = multiply(pm, transforms.get(id)!)
        if (moved.constraints) moved.constraints = { ...moved.constraints, referenceWidth: null, referenceHeight: null }
        if (!targetNode && moved.mask) {
          moved.mask = false
          delete moved.maskType
          if (moved.maskChain === 'start') delete moved.maskChain
        }
        if (moved.kind === 'slice' && targetAutoLayout) moved.sizing = absoluteSizing(moved.sizing)
        else if (!targetAutoLayout && moved.sizing) {
          const sizing = clearNonLayoutSizing(moved.sizing)
          if (sizing) moved.sizing = sizing
        }
      }
      // Detach connector endpoints that become cross-page after moving layers
      // between pages so a moved target never stretches a connector on another page.
      const pageOfNode = (doc: DesignDocument) => {
        const map = new Map<string, string>()
        const walk = (nodeId: string, pageId: string) => {
          if (map.has(nodeId)) return
          map.set(nodeId, pageId)
          for (const childId of doc.nodes[nodeId]?.children ?? []) walk(childId, pageId)
        }
        for (const pg of doc.pages) {
          for (const rootId of pg.children) walk(rootId, pg.id)
        }
        return map
      }
      const nextPages = pageOfNode(next)
      for (const cid in next.nodes) {
        const conn = next.nodes[cid]?.connector
        if (!conn) continue
        const connPage = nextPages.get(cid)
        for (const side of ['from', 'to'] as const) {
          const ep = conn[side]
          if (ep.nodeId && nextPages.get(ep.nodeId) !== connPage) {
            const oldTarget = d.nodes[ep.nodeId]
            if (oldTarget && ep.anchor) {
              const point = clampConnectorPoint(apply(worldMatrix(d, oldTarget.id, parents), { x: oldTarget.width * ep.anchor.x, y: oldTarget.height * ep.anchor.y })); if (point) ep.point = point
            }
            delete ep.nodeId
            delete ep.anchor
          }
        }
      }
      if (next.reviews?.length) {
        let targetPage: string | undefined = parent
        while (targetPage && next.nodes[targetPage]) targetPage = parents.get(targetPage)
        if (targetPage && next.pages.some(p => p.id === targetPage)) {
          const moved = new Set<string>()
          const collect = (id: string) => {
            if (moved.has(id)) return
            moved.add(id)
            for (const child of next.nodes[id]?.children || []) collect(child)
          }
          for (const id of roots) collect(id)
          for (const review of next.reviews) {
            if (review.nodeId && moved.has(review.nodeId)) review.pageId = targetPage
          }
        }
      }
    }, selectionAfter ?? roots)
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  reorder(direction: 'front' | 'back' | 'forward' | 'backward') {
    const action = beginEditorAction(this, CanvasAction.layer, ActionSource.unknown, 223)
    try {
    const ids = this.topSelection()
    const parents = this.parentMap()
    this.change('调整图层顺序', (d) => {
      for (const parent of new Set(ids.map((id) => parents.get(id)!))) {
        const list = d.nodes[parent]?.children || d.pages.find((p) => p.id === parent)!.children
        // layout.rs always paints children[last] on top (first-on-top reverses
        // flow placement rather than paint order), so visual front/back matches
        // storage order directly (#4945).
        const actual = direction
        const selected = list.filter((id) => ids.includes(id))
        if (actual === 'front' || actual === 'back') {
          const other = list.filter((id) => !ids.includes(id))
          list.splice(
            0,
            list.length,
            ...(actual === 'front' ? [...other, ...selected] : [...selected, ...other]),
          )
        } else {
          const order = actual === 'forward' ? [...list].reverse() : [...list]
          for (const id of order.filter((id) => ids.includes(id))) {
            const i = list.indexOf(id)
            const j = i + (actual === 'forward' ? 1 : -1)
            if (j >= 0 && j < list.length && !ids.includes(list[j]))
              [list[i], list[j]] = [list[j], list[i]]
          }
        }
      }
    })
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  private copyGraph(roots: string[], source = this.state.doc): GraphCopy {
    const nodes: Record<string, DesignNode> = {}
    const visit = (id: string) => {
      nodes[id] = cloneValue(source.nodes[id])
      nodes[id].children.forEach(visit)
    }
    roots.forEach(visit)
    roots.forEach((id) => {
      nodes[id].transform = worldMatrix(source, id)
    })
    liftGeneratedCopyRoots(nodes, roots, source)
    return { nodes, roots, document: source }
  }
  copy(notify = true) {
    if (!this.settleOwnedPropertyPreview('export')) return
    const graph = this.copyGraph(this.topSelection(true)), parents=allParents(graph.document)
    const placements=Object.fromEntries(graph.roots.map(id=> {
      const n=graph.document.nodes[id],parent=graph.document.nodes[parents.get(id)!]
      const b=bounds(boxPoints({x:0,y:0,width:n.width,height:n.height}).map(p=>apply(n.transform,p)))
      return [id,{transform:cloneValue(n.transform),outsideX:!!parent&&(b.x<0||b.x+b.width>parent.width),outsideY:!!parent&&(b.y<0||b.y+b.height>parent.height)}]
    }))
    this.clipboard = { ...graph, placements, sourceSession: this.sessionEpoch }
    this.duplicateOffset = 10
    if (notify) this.notify('已复制图层')
  }
  exportClipboard(cut = false): string | null {
    if (!this.settleOwnedPropertyPreview('export')) return null
    if (cut) {
      const unlockedTop = new Set(this.topSelection())
      if (this.topSelection(true).some(id => !unlockedTop.has(id)))
        throw new Error('锁定图层可复制；剪切前请先解锁')
    }
    this.copy(!cut)
    const content = this.clipboard; if (!content?.roots.length) return null; if (cut) content.cutParents = captureClipboardSourceParents(content.document, content.roots)
    // Ordinary copy keeps the layer and drops links to uncopied destinations.
    // Cut must reject because deleting the source would break that interaction.
    const semantics = dropUnavailableClipboardTargets(
      captureClipboardSemantics(content.document, Object.values(content.nodes), content.roots,
        { cut, rejectExternalTargets: cut }))
    // Export selected nodes plus reachable component/font/style dependencies,
    // never unrelated pages or the whole source document to the OS clipboard.
    const document = blank('剪贴板')
    document.id = content.document.id
    document.schemaVersion = content.document.schemaVersion
    document.colorManagement = cloneValue(content.document.colorManagement)
    document.rasterProfile = content.document.rasterProfile
    const includedIds = new Set(Object.keys(content.nodes))
    const ids = new Map(Object.keys(content.nodes).map(id => [id, id]))
    const dependencies = Components.importClipboardDependencies(document, content.document, clipboardDependencyNodes(Object.values(content.nodes), semantics), ids)
    copyReferencedRasterAssets(document, content.document, Object.values(content.nodes), [], semantics.animations)
    for (const [id, original] of Object.entries(content.nodes)) {
      const n = cloneValue(original)
      Components.remapReferences(n, dependencies.nodeIds, content.document)
      remapDesignDependencies(n, dependencies.designSystem)
      remapCopiedConnector(n, content.document, includedIds, dependencies.nodeIds)
      for (const key of sketchInheritedCopyBindings) {
        const binding = readSketchNodeBinding(content.document, original, key)
        if (binding !== undefined) setSketchNodeBinding(document, n, key, binding)
      } copySketchNodeMetadata(content.document, original, document, n)
      document.nodes[id] = n
    }
    document.pages[0].children = [...content.roots]
    const exportedRoots = applyClipboardSemantics(document, content.document, content.roots, dependencies.nodeIds, dependencies.designSystem, semantics, document.pages[0].id, 0)
    const packetRoots = content.roots.map(id => exportedRoots.get(id)!)
    try {
      const prepared = prepareDocumentForEditing(document)
      const packet = JSON.stringify({ format: 'forma-nodes', version: 1, document: prepared, roots: packetRoots, selection: content.roots, placements: Object.fromEntries(content.roots.map(id=>[exportedRoots.get(id)!,{...content.placements?.[id],transform:exportedRoots.get(id)===id?content.placements?.[id]?.transform:identity()}])) })
      if (this.clipboard?.sourceSession === this.sessionEpoch && this.clipboard.document.id === this.state.doc.id) {
        this.clipboard.exportedPacket = packet
        this.clipboard.exportedSnapshot = clipboardRenderSnapshot(content.document, document, dependencies.nodeIds, packetRoots)
      }
      return packet
    } finally { activateDocumentFonts(this.state.doc) }
  }
  /** Preserve a valid shared source container for an ordinary cut/paste.
   * The capability is never serialized or recovered from foreign packets. */
  removeClipboardCut(packet: string) {
    const content = this.clipboard
    const ids = this.topSelection(), parents = this.parentMap()
    const parent = ids.length && ids.every(id => parents.get(id) === parents.get(ids[0]))
      ? parents.get(ids[0]) : undefined
    const page = this.state.page
    const own = content && this.hasMatchingSessionClipboard(packet) && ids.length === content.roots.length &&
      ids.every(id => content.roots.includes(id))
    this.remove(false)
    if (own && this.clipboard === content && parent && this.state.doc.nodes[parent] &&
      ids.every(id => !this.state.doc.nodes[id])) content.cutSource = { parent, page }
  }
  clipboardExportSnapshot() {
    return this.clipboard?.exportedSnapshot && this.clipboard.sourceSession === this.sessionEpoch &&
      this.clipboard.document.id === this.state.doc.id ? this.clipboard.exportedSnapshot : undefined
  }
  /** True only when `packet` matches the current same-session in-memory clipboard. */
  hasMatchingSessionClipboard(packet: string): boolean {
    return !!this.clipboard &&
      this.clipboard.exportedPacket === packet &&
      this.clipboard.sourceSession === this.sessionEpoch &&
      this.clipboard.document.id === this.state.doc.id
  }
  importClipboard(source: string) {
    if (utf8ByteLength(source) > resourceLimits().maxClipboardPacketBytes) throw new Error(`剪贴板超过 ${Math.round(resourceLimits().maxClipboardPacketBytes / 1024 / 1024)} MiB`)
    const value = JSON.parse(source)
    if (value?.format !== 'forma-nodes' || value.version !== 1 || !Array.isArray(value.roots) ||
        !value.roots.length || value.roots.some((id: unknown) => typeof id !== 'string')) throw new Error('不支持的图层剪贴板')
    try {
      const document = prepareDocumentForEditing(value.document)
      const roots = [...new Set(value.roots as string[])]
      if (roots.some(id => !document.pages.some(p => p.children.includes(id)))) throw new Error('剪贴板根图层无效')
      const nodes: Record<string, DesignNode> = {}
      const visit = (id: string) => { nodes[id] = cloneValue(document.nodes[id]); nodes[id].children.forEach(visit) }
      roots.forEach(visit)
      if (value.selection !== undefined && (!Array.isArray(value.selection) || !value.selection.length || value.selection.some((id: unknown) => typeof id !== 'string' || !nodes[id]))) throw new Error('剪贴板选择图层无效')
      let placements: Record<string, { transform: Matrix; outsideX: boolean; outsideY: boolean }> | undefined
      if (value.placements !== undefined) {
        if (!value.placements || typeof value.placements!=='object' || Array.isArray(value.placements) || Object.keys(value.placements).some(id=>!roots.includes(id))) throw new Error('剪贴板位置无效')
        for (const placement of Object.values(value.placements) as any[]) {
          if(!placement || !Array.isArray(placement.transform) || placement.transform.length!==6 || placement.transform.some((v:unknown)=>typeof v!=='number'||!Number.isFinite(v)||Math.abs(v)>1e7) ||
            typeof placement.outsideX!=='boolean' || typeof placement.outsideY!=='boolean') throw new Error('剪贴板位置无效')
          inverse(placement.transform)
        }
        placements=cloneValue(value.placements)
      }
      const previous = this.clipboard
      const samePacket = previous && previous.document.id === document.id &&
        previous.roots.length === roots.length && previous.roots.every((id, index) => id === roots[index])
      const remembered = samePacket ? previous.sourceParentPastedRoots : undefined
      const pastedRoots = samePacket ? previous.pastedRoots : undefined
      this.clipboard = { nodes, roots, document, placements, selection: value.selection ? [...new Set(value.selection as string[])] : undefined, sourceParentPastedRoots: remembered, pastedRoots, cutParents: samePacket ? previous.cutParents : undefined }
      this.duplicateOffset = 10
    } finally { activateDocumentFonts(this.state.doc) }
  }
  /** Build a detached structural probe of the clipboard roots so paste targets
   * reuse canReparentRoots without mutating authored documents. A single main
   * component root is inserted as an instance (matching paste's component
   * branch), so a component set still rejects it as a non-component child. */
  private pasteStructureProbe(before: DesignDocument, content: {
    nodes: Record<string, DesignNode>
    roots: string[]
    document: DesignDocument
  }) {
    const firstRoot = content.roots.length === 1 ? content.nodes[content.roots[0]] : undefined
    const promoteComponent = !!firstRoot?.component && !firstRoot.componentSet
    const used = new Set<string>()
    let next = 0
    const fresh = (tag: string) => {
      let id = ''
      do { id = `__paste_probe_${tag}_${++next}` } while (Object.hasOwn(before.nodes, id) || used.has(id))
      used.add(id)
      return id
    }
    const nodes: Record<string, DesignNode> = { ...before.nodes }
    const build = (sourceId: string): string => {
      const source = content.nodes[sourceId] ?? content.document.nodes[sourceId]
      if (!source) return sourceId
      const id = fresh('n')
      const children = source.children.map(child => content.nodes[child] || content.document.nodes[child] ? build(child) : child)
      nodes[id] = { ...source, id, children }
      return id
    }
    const roots: string[] = []
    for (const root of content.roots) {
      const id = build(root)
      if (promoteComponent && root === content.roots[0]) {
        const definition = nodes[id]
        const instanceId = fresh('inst')
        nodes[instanceId] = {
          ...definition,
          id: instanceId,
          component: undefined,
          componentSet: undefined,
          componentKey: undefined,
          children: [],
          instance: { componentId: id, overrides: {}, propertyValues: {} },
        }
        roots.push(instanceId)
      } else roots.push(id)
    }
    const doc = { ...before, nodes } as DesignDocument
    return { doc, roots, parents: allParents(doc) }
  }
  pasteToSelection(replace = false, inPlace = false) {
    const action = beginEditorAction(this, CanvasAction.paste, ActionSource.unknown, 225)
    try {
    if (this.interactionActive) return
    if (!this.clipboard) {
      if (replace) this.notifyEmptyClipboard()
      return
    }
    const content=this.clipboard, before=this.state.doc, parents=this.parentMap(), selected=this.topSelection()
    if(this.topSelection(true).length!==selected.length) {this.notify('粘贴目标包含锁定图层，请先解锁');return}
    const shared = selected.length && selected.every(id => parents.get(id) === parents.get(selected[0])) ? parents.get(selected[0]) : undefined
    const sourceParentPasted = (id: string) => !!content.sourceParentPastedRoots?.has(id)
    const selectedContainers = !!selected.length && selected.every(id => {
      const n = before.nodes[id]
      return container(n) && !n.instance && !n.instanceOrigin && !content.roots.includes(id) &&
        !sourceParentPasted(id) && !content.pastedRoots?.has(id)
    })
    const copiedSelection = !!selected.length && selected.every(id => content.roots.includes(id) || !!content.selection?.includes(id) || sourceParentPasted(id))
    const multiFrames = !replace && !inPlace && !selectedContainers && !copiedSelection
      ? multiFramePasteTargets(before, selected, parents).filter(id => !content.roots.includes(id)) : []
    const cutParent = !replace && !inPlace && !selected.length && !(this.pasteRootContainer && this.activePasteContainer(content.roots, content.nodes, content.pastedRoots)) ? restoreCutParentId(content.cutParents, content.roots, before, parents, this.state.page) : undefined
    let targets=replace?selected:selectedContainers ? selected : multiFrames.length ? multiFrames : !inPlace && shared && before.nodes[shared] && !content.roots.includes(shared) ? [shared] : cutParent ? [cutParent] : []
    if(!targets.length){
      if(replace){this.notify('请选择要替换的图层');return}
      if (inPlace) { this.paste(true); return }
      if(this.pasteUnderSourceParents(content, before))return
      this.paste(false);return
    }
    const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
    for(const target of targets) {
      const parent = before.nodes[replace ? parents.get(target)! : target]
      if (sketch && !canNestSketchRoots(parent, content.roots.map(id => content.nodes[id]))) {
        this.notify(interfacePreference.getSnapshot().locale === 'en' ? 'These layers cannot be nested here.' : '此处无法嵌套这些图层。')
        return
      }
      for(let id:string|undefined=target;id && before.nodes[id];id=parents.get(id)) {
        const n=before.nodes[id]
        if(n.locked || n.instanceOrigin || (n.instance && (!replace || id!==target))){this.notify('不能向锁定图层或组件实例内部粘贴新结构');return}
      }
    }
    const structure = this.pasteStructureProbe(before, content)
    if (replace) {
      for (const target of targets) {
        const destination = parents.get(target)
        if (!destination || !canReparentRoots(structure.doc, destination, structure.roots, structure.parents)) {
          this.notify(interfacePreference.getSnapshot().locale === 'en' ? 'These layers cannot be nested here.' : '此处无法嵌套这些图层。')
          return
        }
      }
    } else {
      const allowed = targets.filter(target => !!before.nodes[target] && canReparentRoots(structure.doc, target, structure.roots, structure.parents))
      if (allowed.length !== targets.length) {
        if (!allowed.length) {
          if (inPlace) { this.paste(true, undefined, false); return }
          this.paste(false, undefined, false); return
        }
        targets = allowed
      }
    }
    const replaceRootTargets = new Set(replace && structure.roots.length === 1 ? targets.filter(id => before.nodes[id]?.kind === structure.doc.nodes[structure.roots[0]]?.kind) : [])
    if(replace) {
      const removed:DesignNode[]=[]
      const visit=(id:string)=>{removed.push(before.nodes[id]);before.nodes[id].children.forEach(visit)}
      targets.forEach(visit)
      try{captureClipboardSemantics(before,removed,targets,{cut:true,replaceRootTargets})}catch{this.notify('粘贴替换无法保留关联图层或原型引用，请检查替换目标');return}
    }
    this.begin(replace ? '粘贴替换' : inPlace ? '粘贴到原位' : '粘贴到选中容器')
    const selection:string[]=[]
    // Mac Figma steps the inspector X/Y by 10, then 20, then 30 from the
    // copied local position. Restore placement then add the step in parent space.
    // Sketch ordinary paste centers in each selected frame or group. In-place
    // paste keeps the copied container-local position and does not step it.
    const step = replace || inPlace ? 0 : this.duplicateOffset
    // Foreign clipboard roots lack source placement; center instead of subtracting the container origin.
    const externalContent = content.roots.some(id => !content.placements?.[id])
    const centerContainers = (sketch || externalContent) && !replace && !inPlace && selectedContainers
    try {
      for(const target of targets) {
        const page=this.state.doc.pages.find(p=>p.id===this.state.page)!,existing=new Set(page.children)
        this.paste(true, undefined, false, true)
        const roots=this.state.doc.pages.find(p=>p.id===this.state.page)!.children.filter(id=>!existing.has(id))
        if(!roots.length)throw new Error(this.state.message || '未能粘贴图层')
        const destination=replace?parents.get(target)!:target,box=before.nodes[target]
        this.change('放置粘贴图层',d=> {
          const currentPage=d.pages.find(p=>p.id===this.state.page)!
          currentPage.children=currentPage.children.filter(id=>!roots.includes(id))
          const list=d.nodes[destination]?.children || d.pages.find(p=>p.id===destination)!.children
          const anchor=!replace && selected.length===1 && parents.get(selected[0])===destination ? selected[0] : null
          const at=replace?list.indexOf(target):anchor?list.indexOf(anchor)+1:list.length
          list.splice(at<0?list.length:at,0,...roots)
          const parentWorld=d.nodes[destination]?worldMatrix(d,destination):[1,0,0,1,0,0] as Matrix
          const centerBox = centerContainers && (box.kind === 'group' || box.kind === 'frame' || (!sketch && box.kind === 'section'))
            ? selectionLocalBounds(before, box.id) : undefined
          for(const [i,id] of roots.entries()) {
            const source=content.roots[i],placement=content.placements?.[source]
            const placed = placement ? cloneValue(placement.transform)
              : d.nodes[destination] ? multiply(inverse(parentWorld), d.nodes[id].transform) : d.nodes[id].transform
            d.nodes[id].transform = replace && placement ? cloneValue(placement.transform)
              : multiply(translate(centerBox ? 0 : step, centerBox ? 0 : step), placed)
          }
          const measure=(id:string,parent:Matrix): import('./model').Bounds => {
            const n=d.nodes[id],matrix=multiply(parent,n.transform)
            if(n.kind==='group' && n.children.length) return unionBounds(n.children.map(id=>measure(id,matrix)))
            return (n.network?kernelBounds(n,matrix):null) || bounds(boxPoints({x:0,y:0,width:n.width,height:n.height}).map(p=>apply(matrix,p)))
          }
          const localBounds=unionBounds(roots.map(id=>measure(id,identity())))
          const targetBounds=replace?bounds(boxPoints({x:0,y:0,width:box.width,height:box.height}).map(p=>apply(box.transform,p))):null
          const outsideX=content.roots.some(id=>content.placements?.[id]?.outsideX),outsideY=content.roots.some(id=>content.placements?.[id]?.outsideY)
          const { dx, dy } = pastePlacementOffset({ centerBox, replace, targetBounds, outsideX, outsideY, localBounds, box, step })
          const destinationNode = before.nodes[destination]
          const destinationHasLayout = !!destinationNode?.layout && destinationNode.layout.mode !== 'none'
          for(const id of roots) {
            const n=d.nodes[id];n.transform[4]+=dx;n.transform[5]+=dy
            if (!replace && !destinationHasLayout && n.sizing) {
              const sizing = clearNonLayoutSizing(n.sizing)
              if (sizing) n.sizing = sizing
            }
            if(replace){
              n.constraints=cloneValue(box.constraints)
              const canHug=n.kind==='text'||!!(n.layout&&n.layout.mode!=='none')
              const prevWidth=n.sizing?.width??'fixed'
              if(box.sizing){
                const ns=cloneValue(box.sizing)
                if(!canHug){if(ns.width==='hug')ns.width='fixed';if(ns.height==='hug')ns.height='fixed'}
                else if(n.sizing){
                  if(ns.width==='fixed'&&n.sizing.width==='hug'){ns.width='hug';ns.minWidth=n.sizing.minWidth;ns.maxWidth=n.sizing.maxWidth}
                  if(ns.height==='fixed'&&n.sizing.height==='hug'){ns.height='hug';ns.minHeight=n.sizing.minHeight;ns.maxHeight=n.sizing.maxHeight}
                }
                n.sizing=ns
              } else if(canHug&&n.sizing&&(n.sizing.width==='hug'||n.sizing.height==='hug')){
                const ns=cloneValue(n.sizing)
                if(ns.width!=='hug'){ns.width='fixed';delete ns.widthRatio}
                if(ns.height!=='hug'){ns.height='fixed';delete ns.heightRatio}
                ns.absolute=false;ns.alignSelf=null;delete ns.justifySelf;ns.columnSpan=1;ns.rowSpan=1;delete ns.columnStart;delete ns.rowStart
                n.sizing=ns
              } else delete n.sizing
              if(n.kind==='text'){
                const nextWidth=n.sizing?.width??'fixed'
                if(nextWidth!==prevWidth||(nextWidth==='hug'&&n.textStyle?.wrap!==false)) n.textStyle={...defaultTextStyle(),...n.textStyle,wrap:nextWidth!=='hug'}
              }
            }
          }
          let insideComponent = false
          for (let at: string | undefined = destination; at && before.nodes[at]; at = parents.get(at))
            if (before.nodes[at].component) { insideComponent = true; break }
          if (insideComponent) Components.stripCopiedComponentKeys(d.nodes, roots)
          if (sketch && !replace && !inPlace) tileSketchSection(d, destination, roots, parents)
          if (!replace && !sketch) numberFigmaSiblingCopies(d, content.roots, roots)
          if (replaceRootTargets.has(target)) { if (roots.length !== 1 || d.nodes[target]?.kind !== d.nodes[roots[0]]?.kind) throw new Error('粘贴替换无法确认原型目标'); remapPasteReplacePrototypeTarget(d, target, roots[0]) }
        },roots)
        if(!roots.every(id=>this.parentMap().get(id)===destination))throw new Error(this.state.message)
        selection.push(...roots)
      }
      if(!replace && !inPlace) this.duplicateOffset += 10
      if(replace){this.select(targets);this.remove();if(targets.some(id=>this.state.doc.nodes[id]))throw new Error('粘贴替换无法删除目标；请检查关联图层或原型引用')}
      this.select(selection);this.commit()
    } catch(error){this.cancel();this.notify(error instanceof Error?error.message:String(error))}
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  appendDocument(source: DesignDocument) {
    const action = beginEditorAction(this, CanvasAction.import, ActionSource.unknown, 227)
    try {
    if (this.interactionActive) throw new Error('请结束当前操作后追加导入')
    const prepared = prepareDocumentForEditing(source)
    let roots: string[] = []
    this.change('追加导入文件', draft => { roots = appendDocument(draft, prepared, this.state.page) })
    if (!roots.length || roots.some(id => !this.state.doc.nodes[id])) throw new Error(this.state.message || '追加导入失败')
    this.select(roots)
    return roots
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  /** Multi-selection paste whose live sources sit under different parents.
   * Each copy stays in that source's parent. `step` is parent-space X/Y;
   * paste-in-place passes 0. A single shared parent, a chosen container, or a
   * foreign clipboard keeps the existing destination. */
  private pasteUnderSourceParents(content: { roots: string[]; placements?: Record<string, { transform: Matrix }>; sourceParentPastedRoots?: Set<string>; cutParents?: Record<string, string> }, before: DesignDocument, step = this.duplicateOffset, advanceStep = true): boolean {
    if (content.roots.length < 2 || (content.cutParents && this.topSelection().length)) return false
    const parents = allParents(before)
    const owningPage = (parentId: string): string | undefined => {
      let current: string | undefined = parentId
      const seen = new Set<string>()
      while (current && !seen.has(current)) {
        seen.add(current)
        if (before.pages.some(page => page.id === current)) return current
        current = parents.get(current)
      }
      return undefined
    }
    const located = content.roots.map(id => {
      const parent = before.nodes[id] ? parents.get(id) : content.cutParents?.[id]
      // Cross-page paste must land on the active destination page rather than
      // silently teleporting copies back onto the source page.
      if (!parent || !(before.nodes[parent] || before.pages.some(page => page.id === parent)) || owningPage(parent) !== this.state.page) return null
      return { id, parent }
    })
    if (located.some(item => !item)) return false
    const plan = located as { id: string; parent: string }[]
    if (plan.every(item => item.parent === plan[0].parent)) return false
    for (const item of plan) {
      for (let id: string | undefined = item.parent; id && before.nodes[id]; id = parents.get(id)) {
        const n = before.nodes[id]
        if (n.locked || n.instance || n.instanceOrigin) {
          this.notify('不能向锁定图层或组件实例内部粘贴新结构')
          return true
        }
      }
    }
    this.begin(step === 0 ? '粘贴到原位' : '粘贴到各自父级')
    try {
      const page = this.state.doc.pages.find(p => p.id === this.state.page)!
      const existing = new Set(page.children)
      this.paste(true, undefined, false, true)
      const created = this.state.doc.pages.find(p => p.id === this.state.page)!.children.filter(id => !existing.has(id))
      if (created.length !== content.roots.length) throw new Error(this.state.message || '未能粘贴图层')
      this.change('放置粘贴图层', d => {
        const currentPage = d.pages.find(p => p.id === this.state.page)!
        currentPage.children = currentPage.children.filter(id => !created.includes(id))
        for (const [i, id] of created.entries()) {
          const source = content.roots[i], parent = plan[i].parent
          const list = d.nodes[parent]?.children || d.pages.find(p => p.id === parent)!.children
          const at = list.indexOf(source)
          list.splice(at < 0 ? list.length : at + 1, 0, id)
          const placement = content.placements?.[source]
          const parentWorld = d.nodes[parent] ? worldMatrix(d, parent) : identity()
          const local = placement ? cloneValue(placement.transform) : multiply(inverse(parentWorld), d.nodes[id].transform)
          d.nodes[id].transform = multiply(translate(step, step), local)
          const destinationNode = d.nodes[parent]
          if (!(destinationNode?.layout && destinationNode.layout.mode !== 'none') && d.nodes[id].sizing) {
            const sizing = clearNonLayoutSizing(d.nodes[id].sizing)
            if (sizing) d.nodes[id].sizing = sizing
          }
        }
        if (interfacePreference.getSnapshot().uiMode === 'figma') numberFigmaSiblingCopies(d, content.roots, created); else if (advanceStep) tilePastedSketchSections(d, created, plan)
      }, created)
      const committed = this.commit()
      if (!committed) throw new Error(this.state.message || '未能粘贴图层')
      if (created.some((id, i) => this.parentMap().get(id) !== plan[i].parent)) {
        this.undo()
        throw new Error('粘贴父级无效')
      }
      const remembered = content.sourceParentPastedRoots ??= new Set<string>()
      for (const id of remembered) if (!this.state.doc.nodes[id]) remembered.delete(id)
      for (const id of created) remembered.add(id)
      if (advanceStep) this.duplicateOffset += 10
      this.select(created)
      return true
    } catch (error) {
      this.cancel()
      this.notify(error instanceof Error ? error.message : String(error))
      return true
    }
  }
  /** Remember every root created by this clipboard so a repeated paste never
   * nests the next copy inside a just-pasted group/frame (#5475). */
  private rememberPastedRoots(content: { pastedRoots?: Set<string> }, ids: readonly string[]) {
    if (!ids.length) return
    const remembered = content.pastedRoots ??= new Set<string>()
    for (const id of remembered) if (!this.state.doc.nodes[id]) remembered.delete(id)
    for (const id of ids) if (this.state.doc.nodes[id]) remembered.add(id)
  }
  /** A single unlocked frame, section, or group. Paste in place parents into it
   * and keeps world position. A selected shape stays a page-level paste. */
  private openContainerSelection(): string | undefined {
    const ids = this.topSelection()
    if (ids.length !== 1) return undefined
    const n = this.state.doc.nodes[ids[0]]
    if (!n || n.locked || n.instance || n.instanceOrigin || !container(n)) return undefined
    return ids[0]
  }
  private activePasteContainer(copiedRoots: readonly string[], copiedNodes: Record<string, DesignNode>,
    excludedRoots?: ReadonlySet<string>): string | undefined {
    const doc = this.state.doc, parents = this.parentMap(), selected = this.topSelection()
    const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
    const valid = (target: string | undefined): string | undefined => {
      if (!target || copiedRoots.includes(target) || excludedRoots?.has(target)) return undefined
      const node = doc.nodes[target]
      if (!node || !container(node)) return undefined
      if (sketch && !canNestSketchRoots(node, copiedRoots.map(id => copiedNodes[id]).filter(Boolean))) return undefined
      for (let id: string | undefined = target; id && doc.nodes[id]; id = parents.get(id)) {
        const n = doc.nodes[id]
        if (n.locked || n.instance || n.instanceOrigin) return undefined
      }
      return target
    }
    if (selected.length === 1) {
      const direct = valid(selected[0])
      if (direct) return direct
    }
    if (selected.length) {
      const shared = selected.every(id => parents.get(id) === parents.get(selected[0])) ? parents.get(selected[0]) : undefined
      const parent = valid(shared)
      if (parent) return parent
    }
    const explicit = valid(this.pasteRootContainer)
    if (explicit) return explicit
    const cut = this.clipboard?.cutSource
    if (!selected.length && cut?.page === this.state.page &&
        this.clipboard?.sourceSession === this.sessionEpoch) {
      // A moved/deleted source container must not receive an off-page paste.
      let at: string | undefined = cut.parent
      while (at && doc.nodes[at]) at = parents.get(at)
      if (at === this.state.page) return valid(cut.parent)
    }
    return undefined
  }
  private figmaPasteFrame(point: Point): string | undefined {
    const { doc, page } = this.state
    const frame = canvasDropFrame(doc, page, [], point)
    if (!frame) return undefined
    const parents = this.parentMap()
    const path = interactivePath(doc, page, frame, false, parents)
    const hit = this.hit(point, true)
    const paintedPath = hit && !path.includes(hit) ? interactivePath(doc, page, hit, false, parents) : null
    // The frame tool's geometric target includes transparent frames. A painted
    // layer in front can still cover that target. Paste above auto layout so the
    // pointer position survives the next layout pass.
    return path.reverse().find(id => {
      const n = doc.nodes[id]
      return (n.kind === 'frame' || n.kind === 'section') && (!n.layout || n.layout.mode === 'none') &&
        (!paintedPath || paintedPath.includes(id))
    })
  }
  paste(inPlace = false, position?: Point, nestInSelection = true, deferSizingCleanup = false) {
    const action = beginEditorAction(this, CanvasAction.paste, ActionSource.unknown, 226)
    try {
    if (!this.clipboard) {
      if (position) this.notifyEmptyClipboard()
      return
    }
    if (position && (!Number.isFinite(position.x) || !Number.isFinite(position.y))) {
      this.notify('粘贴位置无效'); return
    }
    const content = this.clipboard
    const pastedRoots = content.pastedRoots
    const openContainer = this.openContainerSelection()
    const placeIn = position && nestInSelection && interfacePreference.getSnapshot().uiMode === 'figma'
      ? this.figmaPasteFrame(position)
      : inPlace && !position && nestInSelection
        ? ((openContainer && !pastedRoots?.has(openContainer) ? openContainer : undefined) ??
          (this.pasteRootContainer ? this.activePasteContainer(content.roots, content.nodes, pastedRoots) : undefined))
        : !inPlace && !position && nestInSelection
          ? this.activePasteContainer(content.roots, content.nodes, pastedRoots)
          : undefined
    // Mac Paste Over Selection / paste-in-place keeps a multi-parent copy
    // under each source frame. A single selected container still receives it.
    if (inPlace && !position && nestInSelection && !placeIn && this.pasteUnderSourceParents(content, this.state.doc, 0, false)) return
    const offset = inPlace ? 0 : this.duplicateOffset
    let delta = { x: offset, y: offset }
    if (position) {
      // Copied roots already carry world transforms, and imported roots are
      // page children. Use the same transformed geometry bounds as selection.
      const box = unionBounds(content.roots.map((id) => {
        const n = content.nodes[id]
        return (n.network ? kernelBounds(n, n.transform) : null) ||
          bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map((point) => apply(n.transform, point)))
      }))
      delta = { x: position.x - box.x, y: position.y - box.y }
    }
    const internal = content.sourceSession === this.sessionEpoch && content.document.id === this.state.doc.id
    let semantics: ReturnType<typeof captureClipboardSemantics>
    try { semantics = captureClipboardSemantics(content.document, Object.values(content.nodes), content.roots, { external: !internal }) }
    catch (error) { this.notify(error instanceof Error ? error.message : String(error)); return }
    if (content.roots.length === 1 && content.nodes[content.roots[0]].component && !hasClipboardSemantics(semantics)) {
      const source = content.nodes[content.roots[0]], componentDelta = !placeIn && !position && !inPlace && content.document === this.state.doc ? componentInstancePasteDelta(content.document, source, delta) : delta
      let created = ''
      this.change('粘贴组件实例', (d) => {
        const componentId = Components.importDefinitions(d, content.document, source.id)
        copyReferencedRasterAssets(d, content.document, Object.values(content.nodes), [], semantics.animations)
        created = Components.insertInstance(d, componentId, this.state.page, {
          x: source.transform[4] + componentDelta.x,
          y: source.transform[5] + componentDelta.y,
        }, placeIn)
        // insertInstance writes translation only. Mac paste of a rotated
        // instance keeps the full affine, then steps ordinary paste by delta.
        const world = multiply(translate(componentDelta.x, componentDelta.y), source.transform)
        d.nodes[created].transform = placeIn && d.nodes[placeIn]
          ? multiply(inverse(worldMatrix(d, placeIn)), world)
          : world
        if (nestInSelection && !placeIn) {
          const page = d.pages.find(p => p.id === this.state.page)
          const placedNode = d.nodes[created]
          if (page && placedNode && !placedNode.mask && placedNode.maskChain === undefined) {
            breakOpenPageMaskChain(d, page.children, placedNode)
          }
        }
        if (!deferSizingCleanup) {
          const destinationNode = placeIn ? d.nodes[placeIn] : undefined
          if (!(destinationNode?.layout && destinationNode.layout.mode !== 'none') && d.nodes[created].sizing) {
            const sizing = clearNonLayoutSizing(d.nodes[created].sizing)
            if (sizing) d.nodes[created].sizing = sizing
          }
        }
        if (!d.colorManagement) sanitizeDocumentColorsForUnmanaged(d, false)
      })
      if (this.state.doc.nodes[created]?.instance) this.select([created])
      this.rememberPastedRoots(content, [created])
      if (!inPlace && !position) this.duplicateOffset += 10
      return
    }
    const includedIds = new Set(Object.keys(content.nodes))
    const ids = new Map(Object.keys(content.nodes).map((id) => [id, uid()]))
    const roots = content.roots.map((id) => ids.get(id)!)
    const pastedSelection: string[] = []
    this.change(
      '粘贴图层',
      (d) => {
        const dependencies = Components.importClipboardDependencies(
          d,
          content.document,
          clipboardDependencyNodes(Object.values(content.nodes), semantics),
          ids,
        )
        copyReferencedRasterAssets(d, content.document, Object.values(content.nodes), [], semantics.animations)
        for (const [id, source] of Object.entries(content.nodes)) {
          const n = cloneValue(source)
          Components.remapReferences(n, dependencies.nodeIds, content.document)
          remapDesignDependencies(n, dependencies.designSystem)
          remapCopiedConnector(n, content.document, includedIds, ids, delta)
          if (n.instanceOrigin && source.instanceOrigin)
            n.instanceOrigin.owner = ids.get(source.instanceOrigin.owner) || n.instanceOrigin.owner
          n.id = ids.get(id)!
          n.children = n.children.map((c) => ids.get(c)!)
          if (content.roots.includes(id))
            n.transform = multiply(
              translate(delta.x, delta.y),
              n.transform,
            )
          for (const key of sketchInheritedCopyBindings) {
            const binding = readSketchNodeBinding(content.document, source, key)
            if (binding !== undefined) setSketchNodeBinding(d, n, key, binding)
          } copySketchNodeMetadata(content.document, source, d, n)
          d.nodes[n.id] = n
        }
        const page = d.pages.find((p) => p.id === this.state.page)!
        const existing = new Set(page.children)
        page.children.push(...roots)
        const basis = placeIn && d.nodes[placeIn] ? inverse(worldMatrix(d, placeIn)) : undefined
        const wrapAnimatedRoots = !!basis && basis.some((value, i) => value !== identity()[i])
        const pastedRoots = applyClipboardSemantics(d, content.document, content.roots, dependencies.nodeIds, dependencies.designSystem,
          semantics, this.state.page, delta, { internal, wrapAnimatedRoots })
        pastedSelection.push(...(content.selection ?? content.roots).map(id => pastedRoots.get(id) ?? ids.get(id) ?? id))
        const placed = page.children.filter(id => !existing.has(id))
        if (placeIn && basis && placed.length && !placed.includes(placeIn)) {
          page.children = page.children.filter(id => !placed.includes(id))
          d.nodes[placeIn].children.push(...placed)
          for (const id of placed) d.nodes[id].transform = multiply(basis, d.nodes[id].transform)
        } else if (nestInSelection && placed.length) {
          const first = d.nodes[placed[0]]
          if (first && !first.mask && first.maskChain === undefined) {
            breakOpenPageMaskChain(d, page.children, first)
          }
        }
        if (!deferSizingCleanup) {
          const destinationNode = placeIn ? d.nodes[placeIn] : undefined
          const destinationHasLayout = !!destinationNode?.layout && destinationNode.layout.mode !== 'none'
          if (!destinationHasLayout) for (const id of placed) {
            const n = d.nodes[id]
            if (n?.sizing) {
              const sizing = clearNonLayoutSizing(n.sizing)
              if (sizing) n.sizing = sizing
            }
          }
          if (placeIn) {
            const draftParents = allParents(d as DesignDocument)
            let insideComponent = false
            for (let at: string | undefined = placeIn; at && d.nodes[at]; at = draftParents.get(at))
              if (d.nodes[at].component) { insideComponent = true; break }
            if (insideComponent) Components.stripCopiedComponentKeys(d.nodes, placed)
          }
        }
        if (nestInSelection && interfacePreference.getSnapshot().uiMode === 'figma') numberFigmaSiblingCopies(d, content.roots, roots)
        if (!d.colorManagement) sanitizeDocumentColorsForUnmanaged(d, false)
      },
      pastedSelection,
    )
    this.rememberPastedRoots(content, roots)
    if (!inPlace && !position) this.duplicateOffset += 10
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { action.finish() }
  }
  /** Figma pastes design layers at the visible viewport center when every
   * copied root lies outside the current viewport. Foreign payloads without
   * source placements keep their existing centering/placement behavior. */
  pasteAtViewportCenterIfOffscreen(size: { width: number; height: number }): boolean {
    const content = this.clipboard
    if (!content?.roots.length || !content.placements ||
        (content.cutParents && !this.topSelection().length && hasRestorableCutParent(content.cutParents, content.roots, this.state.doc, this.state.page)) || content.roots.some(id => !content.nodes[id] || !content.placements![id])) return false
    if (!(size.width > 0) || !(size.height > 0) || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return false
    const view = this.flushPendingView()
    const zoom = Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : 1
    if (!Number.isFinite(view.x) || !Number.isFinite(view.y)) return false
    const viewport = { x: -view.x / zoom, y: -view.y / zoom, width: size.width / zoom, height: size.height / zoom }
    const box = unionBounds(content.roots.map(id => {
      const n = content.nodes[id]
      return (n.network ? kernelBounds(n, n.transform) : null) ||
        bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(point => apply(n.transform, point)))
    }))
    const outside = box.x + box.width <= viewport.x || box.x >= viewport.x + viewport.width ||
      box.y + box.height <= viewport.y || box.y >= viewport.y + viewport.height
    if (!outside) return false
    const point = {
      x: viewport.x + viewport.width / 2 - box.width / 2,
      y: viewport.y + viewport.height / 2 - box.height / 2,
    }
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return false
    this.paste(false, point, false)
    return true
  }
  /** Re-evaluate Option during a move without publishing intermediate history. */
  moveDuplication(enabled: boolean, originals: string[]): string[] {
    const transaction = this.transaction
    if (!transaction || this.restricted(transaction.label, transaction.exemption)) return originals
    if (enabled) {
      const parents = allParents(transaction.doc)
      for (const id of originals) {
        const parent = parents.get(id)
        if (parent) assertStructuralParent(transaction.doc, parent, parents)
        if (transaction.doc.nodes[id]?.instanceOrigin)
          throw new SelectionCommandError('instance_structure', 'Duplicate the complete instance, not a generated internal node')
      }
    }
    if (enabled && !transaction.copy) {
      const content = this.copyGraph(originals, transaction.doc)
      let roots: string[] = []
      const flowSizing = new Map<string, DesignNode['sizing']>()
      const document = produceDraft(transaction.doc, draft => {
        roots = duplicateGraph(draft as DesignDocument, content, { wrapAnimated: true }).roots
        const parents = allParents(draft as DesignDocument)
        for (const id of roots) {
          const n = draft.nodes[id], parent = draft.nodes[parents.get(id)!]
          if (parent?.layout && parent.layout.mode !== 'none' && !n.sizing?.absolute) {
            flowSizing.set(id, cloneValue(n.sizing))
            // Keep the source flow stationary while its copy follows the
            // pointer. Restore the original sizing policy on release.
            n.sizing = { ...defaultSizing(), ...n.sizing, absolute: true, width: 'fixed', height: 'fixed' }
          }
        }
      })
      transaction.copy = { document: kernelLayout(document), roots, originals: [...originals], flowSizing }
    }
    transaction.flow = undefined
    transaction.dropIndex = undefined
    transaction.placementSizing = undefined
    transaction.previewBase = enabled ? transaction.copy!.document : undefined
    const roots = enabled ? transaction.copy!.roots : originals
    this.set({ doc: transaction.previewBase || transaction.doc, selection: [...roots] })
    return roots
  }
  previewFreeMove(ids: string[], free: boolean, reusePublishedParents = false) {
    const transaction = this.transaction
    if (!transaction || this.restricted(transaction.label, transaction.exemption)) return
    if (!free && transaction.flow) {
      transaction.previewBase = transaction.flow.base
      transaction.flow = undefined
      this.set({ doc: transaction.previewBase }); return
    }
    if (!free || transaction.flow) return
    const base = transaction.previewBase || transaction.doc
    // Checking auto-layout eligibility only needs parent links. Keep the
    // drop-frame walk off the first pointer sample until placement needs it.
    const parents = transaction.dropIndex?.parents ?? (reusePublishedParents && base === this.state.doc
      ? this.parentMap(base) : (transaction.dropIndex ??= createCanvasDropIndex(base,this.state.page)).parents)
    // Read-only eligibility must precede the Immer draft. Merely reading
    // draft.nodes prepares a shallow copy of the entire node dictionary,
    // even when a free-frame drag has no flow sizing to change.
    const eligible=ids.filter(id=>{
      const n=base.nodes[id],parent=base.nodes[parents.get(id)!]
      return parent?.layout&&parent.layout.mode!=='none'&&!n.sizing?.absolute
    })
    if(!eligible.length)return
    // Changing sizing can publish a new layout. Keep the gesture index bound
    // to the original hierarchy before that transition.
    transaction.dropIndex ??= createCanvasDropIndex(base, this.state.page, parents)
    const sizing = new Map<string, DesignNode['sizing']>()
    const document = produceDraft(base, draft => {
      for (const id of eligible) {
        const n = draft.nodes[id], parent = draft.nodes[parents.get(id)!]
        if (parent?.layout && parent.layout.mode !== 'none' && !n.sizing?.absolute) {
          sizing.set(id, cloneValue(n.sizing))
          n.sizing = { ...defaultSizing(), ...n.sizing, absolute: true, width: 'fixed', height: 'fixed' }
        }
      }
    })
    if (!sizing.size) return
    transaction.flow = { base, sizing }
    transaction.previewBase = kernelLayout(document)
    this.set({ doc: transaction.previewBase })
  }
  previewMoveParent(ids: string[], point: Point, force = false, preserveParent = false) {
    if (this.restricted(this.transaction?.label, this.transaction?.exemption)) return; const next=this.movePreviewDocument(this.state.doc, { ids, point, force, preserveParent })
    if(next!==this.state.doc)this.set({doc:kernelLayout(next)})
  }
  /** Retained pixels cannot represent a changed clipping/parent boundary.
   * Keep the transaction's hierarchy and evaluate containment in its proposed
   * pose when a multi-selection can span independent frames. */
  canvasMovePreservesParents(ids: string[], point: Point, force = false, preserveParent = false, pose?: DesignDocument, allowOversize = false, startPoint?: Point): boolean {
    const tx = this.transaction
    if (!tx) return true
    const base = tx.previewBase || tx.doc
    const index = tx.dropIndex ??= createCanvasDropIndex(base, this.state.page)
    const source = pose ?? base
    const plan = this.movePlacement(source, { ids, point, force, preserveParent, allowOversize, startPoint }, index)
    return plan.moving.length === 0 && (!plan.retained || plan.retained === source)
  }
  /** Read-only projection for a move query, never published, serialized or
   * admitted as a document. The fixed gesture index supplies complete topology. */
  private moveQuery(base:DesignDocument,patches:Record<string,Partial<DesignNode>>){
    const nodes=Object.create(base.nodes) as DesignDocument['nodes']
    for(const [id,patch] of Object.entries(patches))Object.defineProperty(nodes,id,{value:{...base.nodes[id],...patch},enumerable:true})
    return {...base,nodes}
  }
  private cachedMovePreview(patches:Record<string,Partial<DesignNode>>,move:CanvasMoveIntent,pruneClippedRoots=false){
    const tx=this.transaction,cache=tx?.movePreview,source=tx?.previewBase||tx?.doc
    if(!tx||!cache||source!==cache.source||cache.published!==this.state.doc||tx.page!==this.state.page||
        cache.epoch!==pickingGeometryEpoch()||tx.copy||tx.flow||move.ids.length!==1||
        Object.keys(patches).length!==move.ids.length||move.ids.some(id=>!source.nodes[id]||!patches[id]?.transform||Object.keys(patches[id]).some(key=>key!=='transform')))return
    const index=tx.dropIndex??=createCanvasDropIndex(source,this.state.page,pruneClippedRoots?this.parentMap(source):undefined)
    const query=this.moveQuery(source,patches)
    const plan=this.movePlacement(query, move, index, pruneClippedRoots, source)
    if(plan.key!==cache.key)return
    const poses:Record<string,Partial<DesignNode>>={}
    for(const id of move.ids){
      // Preserve the original inverse/parent/world multiplication order from
      // movePreviewDocument. Do not algebraically cancel matrices or use the
      // last pointer sample as the next base.
      const transform=plan.moving.includes(id)?multiply(inverse(worldMatrix(cache.document,cache.parents.get(id)!,cache.parents)),worldMatrix(query,id,index.parents)):patches[id].transform!
      poses[id]={transform}
    }
    if(!cache.translation.accepts(poses))return
    // A reparented preview is already published in target-local space. Panels
    // still receive the gesture's source-space patches, so name the target.
    return {patches:poses,...(plan.moving.length?{moveTarget:{target:plan.target,moving:plan.moving}}:{})}
  }
  canvasMovePreview(patches:Record<string,Partial<DesignNode>>,move:CanvasMoveIntent,pruneClippedRoots=false){
    const cached=this.cachedMovePreview(patches,move,pruneClippedRoots)
    if(cached)return {patches:cached.patches,retainsParents:true,
      ...(cached.moveTarget&&interfacePreference.getSnapshot().uiMode==='sketch'?{moveTarget:cached.moveTarget}:{})}
    const tx=this.transaction;if(!tx)return {patches,retainsParents:true}
    const base=tx.previewBase||tx.doc
    // Ordinary moves of stationary group members keep their container.
    // The certified pose path still owns snapshot and layout admission.
    if (this.rigidGroupMove(base, patches, move)) return { patches, retainsParents: true }
    const topology=pruneClippedRoots&&base===this.state.doc?this.pickContext(base).parents:undefined
    const index=tx.dropIndex??=createCanvasDropIndex(base,this.state.page,topology)
    const plan=this.movePlacement(this.moveQuery(base,patches), move, index, pruneClippedRoots, base)
    const current=topology??this.parentMap()
    const retainsParents=plan.moving.length===0&&move.ids.every(id=>current.get(id)===index.parents.get(id))
    if(retainsParents&&base===this.state.doc&&!tx.copy&&!tx.flow&&move.ids.length===1){
      // GPU-only movement has not published a preview document yet. Seed the
      // same validated translation plan from the already resolved source so
      // pointer-up need not resolve every component/layout island again.
      const translation=new TranslationPreviewPlan(base,move.ids,topology)
      if(translation.accepts(patches))tx.movePreview={source:base,document:base,published:base,key:plan.key,
        parents:current,epoch:pickingGeometryEpoch(),translation}
    }
    return {patches,retainsParents,moveTarget:plan.moving.length?{target:plan.target,moving:plan.moving}:undefined}
  }
  private movePlacement(source:DesignDocument,move:CanvasMoveIntent,index?:CanvasDropIndex,pruneClippedRoots=false, projectionBase?:DesignDocument){
    const { ids, point, force, preserveParent, allowOversize } = move
    const tx=this.transaction
    index??=tx?(tx.dropIndex??=createCanvasDropIndex(tx.previewBase||tx.doc,this.state.page)):createCanvasDropIndex(source,this.state.page)
    const parents=index.parents
    const retained=tx&&!preserveParent?this.retainContainedMoveParents(source, ids, point, force, allowOversize, projectionBase, index):null
    const frame=tx&&!preserveParent&&!retained?canvasDropFrame(source, this.state.page, ids, point, force, index, { pruneClippedRoots, allowOversize, retainMembership: true, moveStart: move.startPoint }):undefined,target=frame||this.state.page
    let moving=tx&&!preserveParent&&!retained?ids.filter(id=>!canvasMoveKeepsContainer(source,id,force,parents)&&(frame?containingFrame(source,id,parents)!==frame:!!containingFrame(source,id,parents))&&parents.get(id)!==target):[]
    if(frame&&!force&&ids.length>1&&moving.length&&interfacePreference.getSnapshot().uiMode==='sketch')moving=this.membersReachingFrame(source,frame,moving,parents)
    const animated=new Set(source.animations?.flatMap(c=>c.tracks.map(t=>t.nodeId))||[])
    if(moving.some(id=>{for(let at:string|undefined=id;at&&source.nodes[at];at=parents.get(at))if(animated.has(at)||source.nodes[at].instanceOrigin||(at!==id&&source.nodes[at].instance))return true;return false}))moving=[]
    return {parents,target,moving,retained,key:JSON.stringify(ids.map(id=>[id,moving.includes(id)?target:parents.get(id)]))}
  }
  /** Sketch: a multi-selection follows one pointer, but a member of another
   * container adopts the pointer's frame only when its own moved bounds reach
   * that frame. A distant page layer keeps its page root. */
  private membersReachingFrame(source: DesignDocument, frame: string, ids: readonly string[], parents: ParentMap): string[] {
    const target = source.nodes[frame]
    if (!target) return []
    const basis = inverse(worldMatrix(source, frame, parents))
    return ids.filter(id => {
      const n = source.nodes[id]
      if (!n) return false
      const box = subtreeWorldBox(source, id, parents, basis) ?? // #5833 stale group frames
        bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(corner => apply(multiply(basis, worldMatrix(source, id, parents)), corner)))
      // A non-finite pose proves nothing; such a member keeps its container.
      return [box.x, box.y, box.width, box.height].every(Number.isFinite) &&
        box.x <= target.width && box.x + box.width >= 0 && box.y <= target.height && box.y + box.height >= 0
    })
  }
  /** Narrow observed contract: separate free-frame leaves that remain wholly in
   * their own original frames must not all adopt the frame under one pointer.
   * Other placement intents (including groups, overlap and auto layout) retain
   * the existing drop path. A null result means this exception is inapplicable. */
  private retainContainedMoveParents(source: DesignDocument, ids: string[], point: Point, force: boolean, allowOversize = false, projectionBase?: DesignDocument, dropIndex?: CanvasDropIndex): DesignDocument | null {
    const tx = this.transaction
    if (!tx || force || tx.copy || ids.length < 2 || source.id !== tx.doc.id || this.state.page !== tx.page) return null
    const original = dropIndex?.document === tx.doc.id && dropIndex.page === tx.page && (!projectionBase || projectionBase === tx.doc)
      ? dropIndex.parents
      : this.parentMap(tx.doc)
    // Fast pre-check before constructing per-move maps or scanning all nodes:
    // every target must belong to a direct page frame, and at least two distinct frames must participate.
    let firstFrame: string | undefined
    let hasSecondFrame = false
    for (const id of ids) {
      const n = source.nodes[id], before = tx.doc.nodes[id], parent = original.get(id)
      const frame = parent ? source.nodes[parent] : undefined
      if (!n || !before || container(n) || n.children.length || !frame || frame.kind !== 'frame' ||
          original.get(frame.id) !== tx.page || (frame.layout && frame.layout.mode !== 'none') ||
          frame.instance || frame.instanceOrigin || n.instance || n.instanceOrigin) return null
      if (firstFrame === undefined) firstFrame = frame.id
      else if (frame.id !== firstFrame) hasSecondFrame = true
    }
    if (!hasSecondFrame) return null
    const current = projectionBase
      ? (projectionBase === tx.doc ? original : this.parentMap(projectionBase))
      : this.parentMap(source)
    const roots = new Set(ids)
    if (roots.size !== ids.length) return null
    const frames = new Set<string>(), worlds = new Map<string, Matrix>()
    const animated = new Set(source.animations?.flatMap(clip => clip.tracks.map(track => track.nodeId)) || [])
    for (const id of ids) {
      const n = source.nodes[id], parent = original.get(id)!
      const frame = source.nodes[parent]
      if (current.get(frame.id) !== tx.page || roots.has(frame.id) ||
          animated.has(id) || animated.has(frame.id) ||
          !interactivePath(source, tx.page, id, false, current).length ||
          !interactivePath(source, tx.page, frame.id, false, current).length) return null
      const world = worldMatrix(source, id, current), frameWorld = worldMatrix(source, frame.id, current)
      const local = multiply(inverse(frameWorld), world)
      // Absolute local-coordinate tolerance only absorbs affine roundoff; it is
      // not a center-only hit test or a screen-pixel containment expansion.
      const epsilon = 1e-7
      if (boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).some(corner => {
        const p = apply(local, corner)
        return !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < -epsilon || p.y < -epsilon ||
          p.x > frame.width + epsilon || p.y > frame.height + epsilon
      })) return null
      frames.add(frame.id); worlds.set(id, world)
    }
    if (frames.size < 2) return null
    const boxes = [...frames].map(id => {
      const frame = source.nodes[id], world = worldMatrix(source, id, current)
      return bounds(boxPoints({ x: 0, y: 0, width: frame.width, height: frame.height }).map(p => apply(world, p)))
    })
    // Conservative AABB separation deliberately leaves rotated-overlap intent
    // undecided, even where the exact frame polygons might be disjoint.
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j]
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) return null
    }
    const target = canvasDropFrame(source, tx.page, ids, point, false, projectionBase ? dropIndex : undefined, { allowOversize })
    if (!target || !frames.has(target)) return null
    const moving = ids.filter(id => current.get(id) !== original.get(id))
    // The projected transform view is query-only. A caller that commits a
    // visible reparented preview below needs the complete document.
    if (!moving.length || projectionBase) return source
    // A caller may supply a visible reparented preview. Restore the transaction's
    // original membership, not that transient parent map, while keeping world pose.
    return produceDraft(source, draft => {
      for (const id of moving) {
        const parent = current.get(id)!, list = draft.nodes[parent]?.children || draft.pages.find(p => p.id === parent)!.children
        list.splice(list.indexOf(id), 1)
      }
      for (const frameId of frames) {
        const order = tx.doc.nodes[frameId].children, list = draft.nodes[frameId].children
        for (const id of order.filter(id => moving.includes(id))) {
          const following = order.slice(order.indexOf(id) + 1).find(sibling => list.includes(sibling))
          list.splice(following === undefined ? list.length : list.indexOf(following), 0, id)
          draft.nodes[id].transform = multiply(inverse(worldMatrix(source, frameId, current)), worlds.get(id)!)
          const constraints = tx.doc.nodes[id].constraints
          if (constraints && draft.nodes[id].constraints) draft.nodes[id].constraints = {
            ...draft.nodes[id].constraints!, referenceWidth: constraints.referenceWidth, referenceHeight: constraints.referenceHeight,
          }
          const originalNode = tx.doc.nodes[id]
          const restoredNode = draft.nodes[id]
          restoredNode.mask = originalNode.mask
          if (originalNode.maskType === undefined) delete restoredNode.maskType
          else restoredNode.maskType = originalNode.maskType
          if (originalNode.maskChain === undefined) delete restoredNode.maskChain
          else restoredNode.maskChain = originalNode.maskChain
        }
      }
    })
  }
  private movePreviewDocument(source: DesignDocument, move: CanvasMoveIntent, validate = false): DesignDocument {
    const tx=this.transaction
    if(!tx || move.preserveParent)return source
    const plan=this.movePlacement(source, move)
    const retained = plan.retained
    if (retained) {
      if (validate && retained !== source) validateStructure(retained)
      return retained
    }
    const {parents,target,moving}=plan
    if(!moving.length)return source
    const worlds=new Map(moving.map(id=>[id,worldMatrix(source,id,parents)])),basis=inverse(worldMatrix(source,target,parents))
    const next=produceDraft(source,d=> {
      for(const id of moving) {
        const old=parents.get(id)!,list=d.nodes[old]?.children || d.pages.find(p=>p.id===old)!.children
        list.splice(list.indexOf(id),1)
        const destination=d.nodes[target]?.children || d.pages.find(p=>p.id===target)!.children
        const movedRepeat=d.nodes[id].repeat
        if(movedRepeat)d.nodes[id].repeat=transformRepeatPivot(movedRepeat,multiply(basis,worldMatrix(source,old,parents)))
        destination.push(id);d.nodes[id].transform=multiply(basis,worlds.get(id)!)
        if(d.nodes[id].constraints)d.nodes[id].constraints={...d.nodes[id].constraints!,referenceWidth:null,referenceHeight:null}
        if(!d.nodes[target] && d.nodes[id].mask){ d.nodes[id].mask=false; delete d.nodes[id].maskType; if(d.nodes[id].maskChain==='start')delete d.nodes[id].maskChain }
        if(d.nodes[target]?.layout && d.nodes[target].layout!.mode!=='none') {
          tx.placementSizing??=new Map();tx.layoutPreview=true
          if(!tx.placementSizing.has(id))tx.placementSizing.set(id,cloneValue(d.nodes[id].sizing))
          d.nodes[id].sizing = absoluteSizing(d.nodes[id].sizing)
        } else {
          // The release can reuse this preview without calling reparentMany.
          const clean = clearNonLayoutSizing(d.nodes[id].sizing)
          if (clean) d.nodes[id].sizing = clean
        }
      }
    })
    // Validate the relocation while this sample owns the source and parent map.
    // The next pointer sample starts from previewBase.
    if (validate) validateMovedStructure(source, next, moving, target, parents)
    return next
  }
  finishCanvasMove(point: Point, force = false, absolute = false, preserveParent = false, allowOversize = false, startPoint?: Point) {
    const transaction = this.transaction
    if (!transaction || this.restricted(transaction.label, transaction.exemption)) return
    const roots = this.topSelection(), session = this.sessionGeneration, page = this.state.page
    const originalParents = transaction.dropIndex?.parents || allParents(transaction.previewBase || transaction.doc)
    const retained = preserveParent ? null : this.retainContainedMoveParents(this.state.doc, roots, point, force, allowOversize)
    if (retained && retained !== this.state.doc) {
      this.set({ doc: retained })
      // Publication can synchronously load another document or start a new
      // gesture. Never feed this old drop point into that owner's layout/order.
      if (this.transaction !== transaction || this.sessionGeneration !== session ||
          this.state.page !== page || this.state.doc !== retained) return
    }
    let doc = this.state.doc
    if (preserveParent) {
      const restored = restorePreservedMoveParents(doc, roots, transaction.doc, originalParents, this.parentMap(doc))
      if (restored !== doc) {
        this.set({ doc: restored })
        if (this.transaction !== transaction || this.sessionGeneration !== session ||
            this.state.page !== page || this.state.doc !== restored) return
        doc = restored
      }
    }
    const parents = this.parentMap(doc)
    // Canvas flushes the release pose through preview before finishing. Commit
    // that exact placement, rather than hit-testing its already reparented tree
    // again (layout can resize targets and change which overlapping frame wins).
    const receipt=transaction.placement
    const previewed=receipt?.document===doc&&receipt.force===force&&receipt.preserveParent===preserveParent&&
      (receipt.allowOversize ?? false)===allowOversize&&
      receipt.point.x===point.x&&receipt.point.y===point.y&&receipt.ids.length===roots.length&&
      receipt.ids.every((id,i)=>id===roots[i])
    const frame = previewed ? undefined : canvasDropFrame(doc, this.state.page, roots, point, force,
      releaseDropIndex(transaction.dropIndex, doc, this.state.page), { allowOversize, retainMembership: true, moveStart: startPoint })
    const target = frame || this.state.page
    let relocating = previewed || preserveParent || retained ? [] : roots.filter(id => {
      const currentFrame = containingFrame(doc,id,parents)
      return !canvasMoveKeepsContainer(doc,id,force,parents)&&
        (frame ? currentFrame !== frame : !!currentFrame) && parents.get(id) !== target
    })
    if(frame&&!force&&roots.length>1&&relocating.length&&interfacePreference.getSnapshot().uiMode==='sketch')relocating=this.membersReachingFrame(doc,frame,relocating,parents)
    const placed=previewed?roots.filter(id=>originalParents.get(id)!==parents.get(id)):relocating
    const animated = new Set(doc.animations?.flatMap(c=>c.tracks.map(t=>t.nodeId)) || [])
    const blocked = relocating.some(id => {
      for (let at: string|undefined=id;at && doc.nodes[at];at=parents.get(at))
        if (animated.has(at) || doc.nodes[at].instanceOrigin || (at!==id && doc.nodes[at].instance)) return true
      return false
    })
    if (!blocked && relocating.length) this.reparentMany(relocating, target, undefined, roots)
    const restore = new Map([...(transaction.placementSizing || []), ...(transaction.flow?.sizing || []), ...(transaction.copy?.flowSizing || [])])
    const copy = transaction.copy && interfacePreference.getSnapshot().uiMode === 'figma' &&
      transaction.copy.roots.some(id => doc.nodes[id]) ? transaction.copy : undefined
    if (copy || restore.size || (absolute && placed.length)) this.change('完成图层放置', draft=> {
      if (copy) numberFigmaSiblingCopies(draft, copy.originals, copy.roots)
      restoreCanvasDropSizing(draft, restore, placed, absolute)
    })
    transaction.previewBase = this.state.doc
    transaction.flow = undefined
    transaction.placementSizing = undefined
    for (const id of [...roots].reverse()) {
      if (!absolute) this.previewLayoutOrder(id,point)
      transaction.previewBase = this.state.doc
    }
    if (!blocked && placed.length && interfacePreference.getSnapshot().uiMode === 'sketch') {
      const current = this.state.doc
      const currentParents = this.parentMap(current)
      const expanded = new Set<string>()
      for (const id of placed) {
        for (let at = currentParents.get(id); at && current.nodes[at] && !expanded.has(at); at = currentParents.get(at)) {
          if (this.state.doc !== current || this.sessionGeneration !== session || this.state.page !== page) return
          expanded.add(at)
          if (!this.isLayerExpanded(at, 'sketch')) this.setLayerExpanded(at, true, 'sketch')
        }
      }
    }
    return blocked ? '动画或实例内部图层的层级已保留；请选择完整的动画容器或实例移动' : undefined
  }
  finishMoveDuplication(point: Point) {
    const transaction = this.transaction, copy = transaction?.copy
    if (!transaction || !copy?.flowSizing.size || this.restricted(transaction.label, transaction.exemption)) return
    const document = produceDraft(this.state.doc, draft => restoreCanvasDropSizing(draft, copy.flowSizing, copy.roots, false))
    transaction.previewBase = kernelLayout(document)
    this.set({ doc: transaction.previewBase })
    for (const id of [...copy.flowSizing.keys()].reverse()) {
      this.previewLayoutOrder(id, point)
      transaction.previewBase = this.state.doc
    }
  }
  /** Read-only command facts for the shared Core planner, not request authority. */
  duplicationRepeat(): DuplicationRepeat | null {
    const repeat = this.repeatedDuplicate
    if (!repeat || repeat.document !== this.state.doc || repeat.session !== this.sessionGeneration ||
      repeat.revision !== this.state.version || repeat.pageId !== this.state.page) return null
    return { roots: [...repeat.roots], reference: new Map([...repeat.reference].map(([id, matrix]) => [id, [...matrix] as Matrix])),
      ...(repeat.referenceSizes ? { referenceSizes: new Map([...repeat.referenceSizes].map(([id, s]) => [id, { ...s }])) } : {}) }
  }
  /** Seed only from this Editor's actual accepted commit and current owner.
   * A copied/JSON/foreign receipt cannot publish context into a newer session. */
  rememberDuplication(result: unknown, roots: readonly string[], reference: ReadonlyMap<string, Matrix>, publishedPage?: string, referenceSizes?: ReadonlyMap<string, { width: number; height: number }>) {
    const receipt = this.committedEditReceipt(result), pageId = publishedPage ?? receipt?.pageId
    if (!receipt || this.state.doc !== receipt.document || this.sessionGeneration !== receipt.session ||
      this.state.version !== receipt.revision || this.state.page !== pageId || !roots.length ||
      roots.length !== this.state.selection.length || !roots.every((id, i) => this.state.selection[i] === id &&
        !!receipt.document.nodes[id] && reference.get(id)?.every(Number.isFinite))) return false
    const parents = allParents(receipt.document)
    if (!roots.every(id => { let at = id; while (parents.has(at)) at = parents.get(at)!; return at === pageId })) return false
    const sizes = new Map(roots.map(id => { const p = referenceSizes?.get(id), n = receipt.document.nodes[id]; return [id, p && Number.isFinite(p.width) && Number.isFinite(p.height) ? { ...p } : { width: n.width, height: n.height }] as const }))
    this.repeatedDuplicate = { document: receipt.document, session: receipt.session, revision: receipt.revision,
      pageId: pageId!, roots: [...roots], reference: new Map(roots.map(id => [id, [...reference.get(id)!] as Matrix])), referenceSizes: sizes }
    return true
  }
  duplicate(behindSource = false, omitInteractions = false) {
    const action = beginEditorAction(this, CanvasAction.duplicate, ActionSource.unknown, 224)
    try {
      if (this.state.busy || this.interactionActive || !commitPendingEdits(this) || !this.settleOwnedPropertyPreview('edit')) return
      if (this.state.busy || this.interactionActive || !this.state.selection.length) return
      const base = this.state.doc, session = this.sessionGeneration, revision = this.state.version
      const { uiMode, locale } = interfacePreference.getSnapshot()
      const sketch = uiMode === 'sketch'
      const duplicatePreference = sketchLayerPreference.getSnapshot()
      const activeRepeat = this.duplicationRepeat()
      const hasRepeat = repeatMatches(activeRepeat, this.state.selection)
      const plan = prepareDuplication(base, this.state.selection,
        sketch && duplicatePreference.duplicateOffset && !hasRepeat ? { kind: 'world-offset', x: 10, y: 10 } : { kind: 'default' },
        { fresh: true, singleStep: true, mutable: false, repeat: activeRepeat,
          canvas: duplicationCanvas(uiMode), copySuffix: locale === 'en' ? ' Copy' : '备份',
          renameCopies: !sketch || duplicatePreference.renameDuplicates, sketchOffset: sketch && duplicatePreference.duplicateOffset })
      const parents = this.parentMap(base)
      const selected: string[] = []
      let reference = new Map<string, Matrix>()
      let referenceSizes: Map<string, { width: number; height: number }> | undefined
      const label = omitInteractions ? '复制但不含交互' : behindSource ? '在原图层后面创建副本' : '创建副本'
      const result = this.change(label, draft => {
        if (this.state.doc !== base || this.sessionGeneration !== session || this.state.version !== revision)
          throw new SelectionCommandError('superseded', 'Duplicate owner changed before commit')
        const created = applyDuplication(draft, plan, behindSource, omitInteractions)
        for (const id of created.roots) selected.push(id)
        referenceSizes = created.referenceSizes
        if (interfacePreference.getSnapshot().uiMode === 'sketch') {
          const bySection = new Map<string, string[]>()
          const parents = allParents(draft)
          for (const id of created.roots) {
            const parent = parents.get(id)!
            if (draft.nodes[parent]?.kind !== 'section') continue
            if (!bySection.has(parent)) bySection.set(parent, [])
            bySection.get(parent)!.push(id)
          }
          for (const [id, roots] of bySection) tileSketchSection(draft, id, roots, parents)
        }
        reference = created.reference
      }, selected, undefined, 'user', 'other', undefined, false)
      this.rememberDuplication(result, selected, reference, undefined, referenceSizes)
      return result
    } catch (error) {
      action.result(ActionOutcome.rejected, ActionReason.validation)
      if (error instanceof SelectionCommandError) { this.notify(selectionErrorNotice(error.message, interfacePreference.getSnapshot().locale)); return { status: 'rejected' as const, code: error.code, revision: this.state.version } }
      throw error
    } finally { action.finish() }
  }
  scaleSelection(factor: number, anchor = 4): boolean {
    if (this.state.busy || this.interactionActive) return false
    const ids = this.state.selection
    if (!ids.length) return false
    try {
      const { patches } = prepareSelectionScaleBake(this.state.doc, this.state.page, ids, factor, anchor)
      if (factor === 1) return true
      const before = this.state.doc
      this.change('等比缩放图层', doc => {
        for (const [id, patch] of Object.entries(patches)) {
          const node = doc.nodes[id]
          if (node) applyScaleNodePatch(node, patch)
        }
      })
      return this.state.doc !== before
    } catch (error) { this.notify(String(error)); return false }
  }
  transformSelection(m: Matrix, label = '变换图层') {
    if (this.selectionSplitsLocked()) return
    const doc = this.state.doc, ids = this.topSelection(true), parents = this.parentMap(), pivotWorld = isPureRotation(m) ? selectionPivotWorld(this) : null
    const keepFramesUpright = (m[0] * m[3] - m[1] * m[2]) < 0
    const worlds = new Map(ids.map(id => [id, worldMatrix(doc, id, parents)]))
    const flips = new Map<string, import('./figma-flip').FlipAxis>()
    const patches = uprightTransformPatches(doc, ids.map(id => ({ id, world: multiply(m, worlds.get(id)!) })), parents, { keepFramesUpright, layoutFlips: flips })
    const targetIds = Object.keys(patches)
    if (!targetIds.length && !flips.size) return
    this.change(label, (d) => {
      for (const id of targetIds) {
        const target = d.nodes[id]
        if (!target) continue
        if (target.repeat) target.repeat = repeatAfterLocalTransform(target.transform, patches[id], target.repeat)
        target.transform = patches[id]
      }
      for (const [id, axis] of flips) {
        const target = d.nodes[id]
        if (target) mirrorAutoLayoutNode(target, axis, d)
      }
    })
    if (pivotWorld) repinSelectionPivot(this, pivotWorld)
  }
  selectionAlignmentPlan(axis: 'x' | 'y', mode: 'start' | 'center' | 'end' | 'distribute', toTopLevelFrame = false, fitPixels = false) {
    const { doc, selection, alignmentReference } = this.state
    const { uiMode, locale } = interfacePreference.getSnapshot()
    if (uiMode === 'sketch' && toTopLevelFrame && mode !== 'distribute') {
      const frame = selectedTopLevelFrameId(this, false)
      if (!frame) throw new SelectionCommandError('missing_top_level_frame',
        locale === 'en' ? 'The selection does not share a top-level frame.' : '选区不在同一个顶层画框内。')
      return prepareSelectionArrangement(doc, selection, axis, mode, { fresh: true }, { kind: 'frame', id: frame })
    }
    const target = uiMode === 'sketch' && alignmentReference
      ? { kind: 'layer' as const, id: alignmentReference } : undefined
    return prepareSelectionArrangement(doc, selection, axis, mode, { fresh: true }, target, fitPixels)
  }
  align(axis: 'x' | 'y', mode: 'start' | 'center' | 'end' | 'distribute', toTopLevelFrame = false,
    prompt?: (request: SketchDistributionRequest) => void) {
    if (this.state.busy || this.interactionActive || !commitPendingEdits(this)) return
    if (!this.state.selection.length) return
    try {
      const { doc: base, version: revision, page, selection } = this.state
      const session = this.sessionGeneration
      const sketchPixelFitting = () => this.state.snapPixels && interfacePreference.getSnapshot().uiMode === 'sketch'
      const fitPixels = mode === 'distribute' && !!prompt && sketchPixelFitting()
      const plan = this.selectionAlignmentPlan(axis, mode, toTopLevelFrame, fitPixels)
      const ownsDocument = () => this.state.doc === base && this.sessionGeneration === session && this.state.version === revision
      const commit = (patches: SelectionArrangement['patches'], current = ownsDocument) => {
        if (!patches.length) return { status: 'unchanged' as const, revision }
        return this.change(mode === 'distribute' ? '等距分布' : '对齐图层', draft => {
          if (!current()) throw new SelectionCommandError('superseded', 'Selection owner changed before alignment')
          applyTransformPlan(draft, patches)
        })
      }
      const pixels = plan.pixelPatches
      if (prompt && pixels) {
        // Settings > Layers owns the distribution policy; a document or caller
        // never supplies it. Only an explicit "Ask Every Time" opens the dialog.
        const policy = sketchLayerPreference.getSnapshot().distributionPolicy
        if (policy === 'subpixels') return commit(plan.patches)
        if (policy === 'pixels') return commit(pixels)
        const ids = [...selection]
        const current = () => !this.disposed && ownsDocument() && !this.state.busy && !this.interactionActive &&
          this.state.page === page && this.state.selection.length === ids.length &&
          this.state.selection.every((id, index) => id === ids[index]) && sketchPixelFitting()
        let settled = false
        prompt({
          isCurrent: () => !settled && current(),
          apply: (choice, remember) => {
            if (settled || !current()) return
            settled = true
            if (remember) sketchLayerPreference.set({ distributionPolicy: choice })
            commit(choice === 'pixels' ? pixels : plan.patches, current)
          },
          cancel: () => { settled = true },
        })
        return
      }
      return commit(plan.patches)
    } catch (error) {
      if (error instanceof SelectionCommandError) { this.notify(selectionErrorNotice(error.message, interfacePreference.getSnapshot().locale)); return { status: 'rejected' as const, code: error.code, revision: this.state.version } }
      throw error
    }
  }
  convert() {
    const ids = this.topSelection()
    this.update(
      ids,
      (n) => {
        if (!container(n) && n.kind !== 'text' && n.kind !== 'slice' && !n.instanceOrigin && readSketchNodeBinding(this.state.doc, n, 'sketchSourceHotspot') !== 'true') applyEditableNetwork(n, editableNetwork(n))
      },
      '转换为矢量',
    )
  }
  private geometryActions() { return { editor: this, disposed: () => this.disposed, runGeometry: (payload: unknown) => this.runGeometry(payload) } }
  flattenSelection(stack: 'back' | 'front' = 'back') { return flattenSelection(this.geometryActions(), stack) }
  geometry(operation: NonNullable<DesignNode['booleanOperation']> | 'outline' | 'divide') { return applyGeometry(this.geometryActions(), operation) }
  /** Save the same round offset geometry the kernel paints in a live preview. */
  bakePathOffset(id: string, offset: number, createNewLayer: boolean): boolean {
    const outcome = executeBakePathOffset({
      disposed: this.disposed, busy: this.state.busy, interactionActive: this.interactionActive,
      doc: this.state.doc, page: this.state.page, selection: this.state.selection,
      parentMap: doc => this.parentMap(doc), change: (label, fn, selection) => this.change(label, fn, selection),
      setSelectTool: () => this.set({ tool: 'select' }),
    }, id, offset, createNewLayer)
    if (!outcome.ok && outcome.notice) this.notify(outcome.notice)
    return outcome.ok
  }

  private runGeometry(payload: unknown): Promise<Point[][][]> {
    if (this.disposed) return Promise.reject(new GeometryCancelled())
    // One resident worker per engine: consecutive successful jobs reuse the
    // compiled kernel realm, while cancel, timeout and error terminate and
    // replace it. The 15s budget and GeometryCancelled contract are unchanged.
    const wasmModule = compiledKernelModule()
    return this.geometryJob!.run(wasmModule ? { payload, wasmModule } : payload)
  }
  dispose() {
    if (this.disposed) return
    forgetPreparedDocumentEncoding(this.state.doc)
    this.saveCamera()
    this.releaseCameraLifecycle?.()
    this.releaseCameraLifecycle = undefined
    this.clearTransientPreview()
    if (this.propertyPreview) this.cancelProperty(this.propertyPreview.lease)
    this.disposed = true
    this.reclaimInactiveTabHistories(); this.historyCore?.free()
    this.historyCore = null
    for (const { core } of this.tabHistories.values()) core.free()
    this.tabHistories.clear()
    this.clearDeferredPanelCommit(); closeCanvasActions(this)
    this.operationDiagnostics.close(); this.diagnosticOperation = null
    this.layerDisclosures.clear(); this.sessionEpoch++
    this.geometryJob?.cancel(); this.discardPendingView()
    this.listeners.clear(); this.cameraListeners.clear()
    this.editListeners.clear(); this.layerDisclosureListeners.clear()
    this.liveRotation = null; this.liveRotationListeners.clear()
    this.liveGeometry = null; this.liveGeometryListeners.clear()
    this.liveArrangement = null; this.liveArrangementListeners.clear()
    this.liveBlur = null; this.liveBlurListeners.clear()
    this.selectionPivot = null; this.selectionPivotListeners.clear()
    this.revealRequest = null; this.revealListeners.clear()
  }
}
