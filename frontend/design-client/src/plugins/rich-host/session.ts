import type { PluginCodegenPreference } from './manifest'
import type { PluginCodegenPreferences, PluginCodegenUnit } from './session-jobs'
import { createSketchDateFormat } from './sketch-date-format'
import { collectParents, createSnapshotParentFinder } from './document-tree'
import { sketchTextFragments } from './sketch-text-fragments'
import { readSketchBoundTextStyle, readSketchLegacyTextStyles } from './sketch-legacy-text-styles'
import type { PluginPromptRequest, PluginPromptResult, PluginPromptJob, PluginSystemFontFace, PluginSystemFonts, PluginFontJob, PluginExportJob, PluginUiState, PluginCodegenSection, PluginCodegenOutput, PluginCodegenTarget } from './session-jobs'
export type { PluginPromptRequest, PluginPromptResult, PluginPromptJob, PluginSystemFontFace, PluginSystemFonts, PluginFontJob, PluginExportJob, PluginUiState, PluginCodegenSection, PluginCodegenOutput, PluginCodegenTarget } from './session-jobs'
import { requireSketchTextSpacing, sketchTextSpacing, sketchTextSpacingExtension, sketchTextSpacingStyle } from './sketch-text-spacing'
import { parseEllipseArc, relativeMatrix, rotationOf, withRotation } from './figma-geometry'
import { parameterValues, type PluginParameterValue } from './parameter-values'
import { createEditorDesignAutomation } from '../../automation'
import { captureNewInstanceOverrides, captureOverrides } from '../../components'
import { produceDocumentDraft } from '../../document-patch'
import { planSystemFont } from './system-font-import'
import { capturePluginRegion, nodeInspectorCss } from '../../automation/export'
import { AutomationError } from '../../automation/types'
import { emptySystem, variableValue as resolveVariableValue } from '../../design-system'
import { allParents, apply, bounds, boxPoints, inverse, multiply, translate, unionBounds, worldMatrix } from '../../geometry'
import { fitBounds } from '../../canvas-camera'
import { readSketchNodeBinding, sketchOrdinaryGroupBinding } from '../../sketch-node-bindings'
import { sketchGroupFitPatches, sketchOrdinaryGroupExtension } from './sketch-ordinary-group'
import { prepareSelectionScaleBake, SelectionScaleError } from '../../selection-scale'
import type { CommittedEditReceipt, Editor } from '../../engine'
import { hasSchema38Features } from '../../schema-features'
import { kernelLayout } from '../../kernel/picking'
import {
  defaultLayout, defaultSizing, defaultTextStyle, stroke, uid, LAYOUT_GAP_LIMIT,
  type AutoLayout, type Constraints, type DesignDocument, type DesignNode, type Effect, type Kind, type LayoutGrid, type Matrix, type Paint, type Sizing, type Stroke, type TextRun, type TextStyle,
} from '../../model'
import {
  FIGMA_ARROW_STROKE_CAPS, applyLineHeightStyle, clampSize, figmaLineHeight, letterSpacingOf, lineHeightOf,
  parseFigmaGridTracks, parseFigmaTextCase, resizeTrackList, solveConstrainedAxis, toFigmaGridTracks, toFigmaStrokeCap,
  toFigmaTextCase, type StrokeStylePrefs,
} from './figma-session-values'
import { styleTextRange } from '../../text'
import {
  clientStorageDelete, clientStorageGet, clientStorageKeys, clientStorageSet, createClientStorageWriter, defaultPluginStorage,
  encodedStorageKey, memoryPluginStorage, pluginStorageResult, storageKey,
  type ClientStorageWrite, type PluginStorage, type PluginStorageOperation, type PluginStorageRequest,
} from './client-storage'
import { bytesFromDataUrl, dataUrlForImage, imageContentId, imageMime, imageSize } from './images'
import { PLUGIN_FETCH_METHODS, matchNetworkAccess, pluginFetchHeaders, type PluginFetch } from './network'
import { figmaColorToDocumentColor, hexToFigmaColor } from './colors'
import { color_project_bounded_sdr } from '../../generated/design-kernel/design_kernel'
import { figmaDocumentColorProfile, figmaDocumentColorSpace } from './document-color-profile'
import { boolean, finite, record, shortText } from './value-guards'
import {
  BLEND_TO_FIGMA, FIGMA_TO_BLEND, blankStroke, mapEffects, mapFills, mapNodeFills, mapStrokePaint,
  toFigmaEffects, toFigmaFills, type PluginImage,
} from './figma-paints'
import { PluginApiError, PluginClosed, PluginPromptSuspend, textReviewUnavailable } from './errors'
import { readPluginSelfLockedIds, syncPluginSelfLockedIds } from './plugin-self-locked'
import { createSketchHostSupport } from './sketch-host'
import { handleSketchSessionVariable } from './sketch-session-variables'
import type { SketchProcessRunner } from './sketch-process'
import { unpackHostBinaryMessage } from './plugin-binary-message'
import { decodePluginBase64, encodePluginBase64 } from './plugin-base64'
import { matchSystemFont, parseFontStyle, styleName } from './system-font-style'
import { figmaType, supportsBackgrounds } from './node-type'
import { PLUGIN_LIMITS, resolvePluginHostLimits, type PluginHostLimitOverrides } from './limits'
import { pluginEditorType, type PluginLaunchMode } from './manifest'
import { mixedTextProperties, type TextSegmentHelpers } from './text-segments'
import { readNavigationReactions } from './prototype-reactions'
import { fitVectorNetwork, readVectorNetwork, type FittedVectorNetwork } from './vector-network'
import { fitVectorPaths, readVectorPaths } from './vector-paths'
import type { PluginEditorEvent } from './ui-document'
import {
  pluginDataEmpty, pluginDataGet, pluginDataKeys, pluginDataSet, readPluginData, sharedPluginDataGet, sharedPluginDataKeys, sharedPluginDataSet,
  relaunchDataGet, relaunchDataSet,
  gridStyleGet, nodeGridStyleGet, nodeGridStyleSet,
  styleDescriptionDelete, styleDescriptionGet, styleDescriptionSet,
  textStyleMetaDelete, textStyleMetaGet, textStyleMetaSet,
  counterAxisSpacingLinked, setCounterAxisSpacingLinked,
  pluginDataExtension, type PluginDataScope, type PluginDataStore, type StoredFigmaLayoutGrid,
  recordVariableModeAlias, resolveVariableModeAlias,
} from './plugin-data'
import { documentLayoutGridsToFigma, figmaLayoutGridsToDocument } from './layout-grids'
import { appendPluginMoveManyOps, appendPluginRemoveOps, figmaPluginGroupExtension, runFigmaPluginGroupOp } from './figma-plugin-group'
import { appendInsertChildMove, createFigmaChildOrder, validateQueuedInsertChild } from './figma-insert-child'
import { figmaPluginCloneExtension, runPluginCloneOp } from './figma-clone'
import { availableFontEntries } from './figma-font-catalog'
import { replaceTextStyleFont, stripRunFontOverrides, textNodeFontName } from './figma-text-fonts'
import { handleFigmaTextHostOp } from './figma-text-host'
import {
  figmaPluginExportSettingsExtension,
  parseFigmaExportSettings,
  toFigmaExportSettings,
  type ParsedFigmaExportRow,
} from './figma-export-settings'
import { resolvePageInsert } from './figma-page-order'
import { listSketchSourceOverrides, sketchSourceOverrideExtension, sketchSourceOverrideParams } from './sketch-source-override-plugin'
import { handleSketchMaskHostOp, sketchMaskExtension, sketchMaskWithShapeActionExtension } from './sketch-masking'
import { SKETCH_STYLE_VALUE_KEY, applySketchStyleValueAssignment, handleSketchStyleValueHostOp } from './sketch-style-value'
import { SKETCH_FILL_ENABLED_KEY, applySketchFillEnabledAssignment, handleSketchFillHostOp } from './sketch-fills'
import { handleSketchPathHostOp } from './sketch-path-compat'
import { gridStyleView, handleGridStyleHostOp, legacyGridView } from './grid-style-host'
import { applyFigmaMaskAssignment, figmaMaskType } from './figma-masks'
import { fillBindingWrites, variableBindPath, attachFillBindings, colorVariableAlphas } from './figma-variable-bind'
type PluginDraft = {
  base: DesignDocument
  document: DesignDocument
  pageId: string
  selection: string[]
  dirty: boolean
  newInstanceOverrides: Map<string, Map<string, Set<string>>>
}
type Assignment = { key: string; value: unknown }
type GroupFitPatch = Pick<Partial<DesignNode>, 'transform' | 'width' | 'height' | 'constraints'>
type Command =
  | { type: 'sketchSection'; id: string; parentId: string; name: string; box: { x: number; y: number; width: number; height: number }; childTransforms: Map<string, Matrix> }
  | { type: 'create'; id: string; kind: Kind; assignments: Assignment[]; sketchOrdinary?: true }
  | { type: 'update'; id: string; assignments: Assignment[] }
  | { type: 'exportSettings'; id: string; rows: ParsedFigmaExportRow[] }
  | { type: 'sketchTextSpacing'; id: string; mode: ReturnType<typeof requireSketchTextSpacing> }
  | { type: 'sketchSourceOverride'; params: ReturnType<typeof sketchSourceOverrideParams> }
  | { type: 'sketchMask'; params: Record<string, unknown> }
  | { type: 'sketchFitGeometry'; id: string; patch: GroupFitPatch }
  | { type: 'constraintGeometry'; id: string; patch: GroupFitPatch }
  | { type: 'rescaleGeometry'; id: string; patch: Partial<DesignNode>; working: Working }
  | { type: 'textRange'; id: string; text: string; fontSize: number; textStyle: TextStyle | null; textStyleChanged?: boolean; textRuns: TextRun[] }
  | ({ type: 'vectorNetwork'; id: string } & FittedVectorNetwork)
  | { type: 'remove'; id: string }
  | { type: 'move'; id: string; parentId: string; index?: number; indexMode?: 'final' }
  | { type: 'selection'; ids: string[]; pageId?: string }
  | { type: 'setPage'; id: string }
  | { type: 'createPage'; id: string; name?: string; makeCurrent: boolean }
  | { type: 'renamePage'; id: string; name: string }
  | { type: 'reorderPage'; id: string; index: number }
  | { type: 'styleCreate'; id: string; kind: 'paint' | 'text' | 'effect' | 'grid'; name: string; value: unknown; strokes?: Stroke[] }
  | { type: 'styleUpdate'; id: string; name?: string; value?: unknown; strokes?: Stroke[] }
  | { type: 'styleApply'; nodeId: string; field: 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids'; styleId: string | null; materializeStrokes?: Stroke[] }
  | { type: 'styleDelete'; id: string }
  | { type: 'collectionCreate'; id: string; name: string; modes: string[] }
  | { type: 'collectionAddMode'; id: string; mode: string }
  | { type: 'collectionRenameMode'; id: string; mode: string; name: string }
  | { type: 'collectionRemoveMode'; id: string; mode: string }
  | { type: 'variableCreate'; id: string; name: string; collectionId: string; kind: 'color' | 'number' | 'boolean' | 'string'; values: Record<string, unknown> }
  | { type: 'variableUpdateMeta'; id: string; description?: string; scopes?: string[]; codeSyntax?: Record<string, string | null> }
  | { type: 'variableSet'; id: string; mode: string; value: unknown }
  | { type: 'variableBind'; nodeId: string; path: string; variableId: string | null }
type Working = {
  kind: Kind
  transform: Matrix
  width: number
  height: number
  radii: [number, number, number, number]
  strokes: Stroke[]
  fills: Paint[]
  effects: Effect[]
  strokePrefs: StrokeStylePrefs
  layout: AutoLayout | null
  counterAxisLinked: boolean
  sizing: Sizing | null
  pendingPrimaryAxisSizing?: 'fixed' | 'hug'
  pendingCounterAxisSizing?: 'fixed' | 'hug'
  explicitSize?: boolean
  handleMirroring?: 'NONE' | 'ANGLE' | 'ANGLE_AND_LENGTH'
  constraints: Constraints | null
  textStyle: TextStyle | null
  fontSize: number
  text: string
  italic: boolean
  textDecoration: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH'
  mask: boolean; maskType?: DesignNode['maskType']
  textRuns?: TextRun[]
}
type AutomationOp = { method: string; params?: Record<string, unknown> }
type Hooks = {
  onNotify?: (message: string) => void
  onUi?: (ui: PluginUiState) => void
  onPostMessage?: (message: unknown) => void
  /** The guest finished itself with closePlugin. Host-initiated stop does not fire it. */
  onClose?: (message: string) => void
  /** Sections from the latest codegen generate event, or the reason it failed. */
  onCodegen?: (output: PluginCodegenOutput) => void
}
export type PluginSessionOptions = {
  name: string
  pluginId: string
  sketchCompatibility?: boolean
  sketchResources?: ReadonlyMap<string, Uint8Array>
  /** Isolated storage namespace for Web clientStorage (host-derived, never raw manifest.id alone). */
  storageScope?: string
  command?: string
  mode?: PluginLaunchMode
  /** Manifest codegen language values. The first one becomes the event language. */
  codegenLanguages?: readonly string[]
  codegenPreferences?: readonly PluginCodegenPreference[]
  isModeCurrent?: () => boolean
  uiHtml: string | null
  storage?: PluginStorage
  storageRequest?: PluginStorageRequest
  networkDomains?: readonly string[]
  /** Manifest permission names. They are recorded, and only teamlibrary reads an empty local catalog. */
  permissions?: readonly string[]
  /** Values supplied by the host for a quick-action run. No parameter prompt is opened. */
  parameters?: Readonly<Record<string, PluginParameterValue>> | null
  /** Open-document file key for a use_figma run. The Plugins panel leaves this unset. */
  fileKey?: string | null; locale?: string
  fetch?: PluginFetch
  hooks?: Hooks
  systemFonts?: PluginSystemFonts
  /** Host-owned viewport dimensions (or live getter) used for figma.viewport.center / zoom / scrollAndZoomIntoView. */
  viewport?: { width: number; height: number } | (() => { width: number; height: number })
  /** Optional host-only narrowing overrides for image / export / fetch byte caps. Never widens beyond PLUGIN_LIMITS. */
  limits?: PluginHostLimitOverrides
  /** Optional host-owned interactive prompt handler (e.g. Sketch UI.getInputFromUser). Absent fails closed. */
  onPromptInput?: (request: PluginPromptRequest) => Promise<PluginPromptResult> | PluginPromptResult
  /** Host-internal recorded outcomes replayed synchronously for Sketch UI.getInputFromUser passes. */
  resolvedPrompts?: readonly PluginPromptOutcome[]
  /** Optional host-owned synchronous process bridge for Sketch package resource executables. */
  runSketchCommand?: SketchProcessRunner
  /** Optional serializable Sketch action context for an action-launched command. */
  sketchActionContext?: Record<string, unknown>
  sketchSelection?: { oldIds: readonly string[] }
}
type PendingFontImport = NonNullable<ReturnType<typeof planSystemFont>['pending']>
const KINDS = new Set<Kind>(['slice', 'frame', 'section', 'group', 'rectangle', 'ellipse', 'polygon', 'star', 'line', 'vector', 'text'])
const TRANSFORM_KEYS = new Set(['x', 'y', 'rotation'])
const CREATE_SIZE: Partial<Record<Kind, [number, number]>> = {
  text: [100, 40], line: [100, 0.01],
}
const ALIGN_TO_FIGMA: Record<string, string> = {
  start: 'MIN', center: 'CENTER', end: 'MAX', stretch: 'STRETCH', scale: 'SCALE',
  'space-between': 'SPACE_BETWEEN', 'space-around': 'SPACE_AROUND', 'space-evenly': 'SPACE_EVENLY',
  'unsafe-center': 'CENTER', 'unsafe-end': 'MAX',
}
const FIGMA_TO_ALIGN: Record<string, Constraints['horizontal']> = { MIN: 'start', CENTER: 'center', MAX: 'end', STRETCH: 'stretch', SCALE: 'scale' }
/** There is no account or collaboration session; the plugin still sees a stable local identity. */
const LOCAL_USER = Object.freeze({ id: 'local', name: 'Local user', color: '#0D99FF', photoUrl: null })

export type PluginPromptOutcome =
  | { ok: true; value: string }
  | { ok: false; code: string; message: string }

const IRREVERSIBLE_REPLAY_OPS = new Set([
  'postMessage', 'showUI', 'uiResize', 'uiShow', 'uiHide', 'uiClose',
  'viewportZoom', 'sketchCanvasZoom', 'viewportCenter', 'viewportReveal',
  'fetch', 'sketchProcessExec', 'sketchTextSupplyApply',
  'clientStorageSet', 'clientStorageDelete',
  'sketchSessionVariableSet', 'sketchSessionVariableDelete',
  'timerSchedule', 'export', 'loadFont',
])

export type PluginSession = ReturnType<typeof createPluginSession>

export function createPluginSession(editor: Editor, options: PluginSessionOptions) {
  const formatSketchDate = options.sketchCompatibility ? createSketchDateFormat(options.locale ?? 'en-US') : null
  // Host-owned undo grouping: one plugin run merges its committed mutations
  // into one editor undo entry until commitUndo/closePlugin/visible UI turn boundary.
  let undoGroupTail: CommittedEditReceipt | undefined
  let turnRollbackTail: CommittedEditReceipt | undefined
  const amendLastForMutation = () => undoGroupTail
  const noteMutationCommitted = (receipt: CommittedEditReceipt | undefined) => {
    const continuingCompletedTurn = undoGroupTail !== undefined && turnRollbackTail === undefined
    undoGroupTail = receipt
    if (!continuingCompletedTurn) turnRollbackTail = receipt
  }
  const pluginName = options.name
  const pluginId = options.pluginId
  const storageScope = options.storageScope ?? pluginId
  // Host-owned tracking of nodes that THIS plugin identity itself locked
  // (e.g. Figma Easing Gradients #4628, Sketch Toggle Greyscale #4928).
  // Pre-existing user-locked nodes and other plugins' locked nodes are never
  // admitted here and still fail closed with locked_node.
  const selfLockedIds = readPluginSelfLockedIds(editor, storageScope)
  const turnSelfLockedAdds = new Set<string>()
  const syncSelfLockedIds = (commitAdds: boolean) => {
    syncPluginSelfLockedIds(editor, storageScope, selfLockedIds, turnSelfLockedAdds, commitAdds)
  }
  const api = createEditorDesignAutomation(editor, undefined, [
    pluginDataExtension, figmaPluginGroupExtension, figmaPluginCloneExtension, figmaPluginExportSettingsExtension,
    ...(options.sketchCompatibility ? [sketchOrdinaryGroupExtension, sketchTextSpacingExtension, sketchSourceOverrideExtension, sketchMaskExtension, sketchMaskWithShapeActionExtension] : []),
  ], {
    amendLast: amendLastForMutation,
    onMutationCommitted: noteMutationCommitted,
    allowLockedIds: () => {
      if (!turnSelfLockedAdds.size) return selfLockedIds
      const combined = new Set(selfLockedIds)
      for (const id of turnSelfLockedAdds) combined.add(id)
      return combined
    },
  })
  const mode = options.mode ?? 'default'
  const codegenLanguage = options.codegenLanguages?.[0] ?? 'plaintext'
  const codegenUnit = mode === 'codegen' ? options.codegenPreferences?.find((pref): pref is Extract<PluginCodegenPreference, { itemType: 'unit' }> =>
    pref.itemType === 'unit' && (!pref.includedLanguages || pref.includedLanguages.includes(codegenLanguage))) : undefined
  let useScaledUnit = codegenUnit?.default === true
  function currentCodegenPreferences(): PluginCodegenPreferences {
    return codegenUnit && useScaledUnit
      ? { unit: 'SCALED', scaleFactor: codegenUnit.defaultScaleFactor, customSettings: {} }
      : { unit: 'PIXEL', customSettings: {} }
  }
  const storage = options.storage ?? (options.storageRequest ? memoryPluginStorage() : defaultPluginStorage())
  const storageWriter = createClientStorageWriter()
  const storageJobs: { id: number; operation: PluginStorageOperation; bytes: number }[] = []
  let storageBytes = 0
  let storageSerial = 0
  const networkDomains = options.networkDomains ?? []
  const permissions = [...(options.permissions ?? [])]
  const parameters = parameterValues(options.parameters)
  const images = new Map<string, PluginImage>()
  const imageUrls = new Map<string, string>()
  const hostLimits = resolvePluginHostLimits(options.limits)
  const networkJobs: { id: number; url: string; method: string; headers: Record<string, string>; body: string | null }[] = []
  const fontJobs: PluginFontJob[] = []
  const fontCatalogJobs: { id: string }[] = []
  const exportJobs: PluginExportJob[] = []
  const promptJobs: PluginPromptJob[] = []
  const resolvedPrompts = options.resolvedPrompts ?? []
  let promptReplayCursor = 0
  let suspendedPrompt: PluginPromptRequest | null = null
  let irreversibleSideEffect = false
  const timers = new Map<number, { due: number; period: number | null }>()
  const systemFonts = options.systemFonts
  const systemFontAliases = new Map<string, string>()
  const systemFaceImports = new Map<string, string>()
  /** A preload is available to staged layout across read-only turns. Only
   * flush imports with authored operations. A preload alone must not change
   * the document, create an undo entry or split a later text edit. */
  const pendingFonts = new Map<string, PendingFontImport>()
  let fontJobSerial = 0
  let fontCatalogJobSerial = 0
  let exportJobSerial = 0
  let promptJobSerial = 0
  let timerSerial = 0
  let intervalCallbacks = 0
  const documentId = editor.state.doc.id
  const sessionId = editor.sessionGeneration
  const commands: Command[] = []
  const notifications: string[] = []
  const pendingNotifications: string[] = []
  const logs: string[] = []
  let ui: PluginUiState | null = null
  let uiShown = false
  const listeners = new Set<PluginEditorEvent | 'drop'>()
  let runListening = false
  let codegenListening = false
  const codegenOutputs: PluginCodegenOutput[] = []
  let codegenRefresh = false
  let closed = false
  let closeMessage = ''
  let flushing = false
  let flushes = 0
  let calls = 0
  let applying = 0
  const sketchHost = createSketchHostSupport({
    editor, mode, command: options.command, sketchCompatibility: options.sketchCompatibility === true,
    sketchResources: options.sketchResources, hostLimits,
    commandCount: () => pendingOpCount() + Number(pluginStoreDirty),
    apply: work => { applying += 1; try { work() } finally { applying -= 1 } },
    hasImage: hash => images.has(hash),
    putImage: (hash, mime, bytes, base64) => { images.set(hash, { mime, bytes, base64 }); imageUrls.set(dataUrlForImage(mime, base64), hash) },
    runSketchCommand: options.runSketchCommand,
  })
  let pluginStore: PluginDataStore = {}
  let pluginStoreDirty = false
  let fontFamilies: Record<string, { family: string }> | null = null
  let draft: PluginDraft | null = null
  let draftNeedsLayout = false
  let laidOutDraft: DesignDocument | null = null
  let syncingDraft = false
  const workingPreview = new Map<string, Working>()
  const pageSelections = new Map<string, string[]>()
  const committedStrokePrefs = new Map<string, StrokeStylePrefs>()
  const committedHandleMirroring = new Map<string, 'NONE' | 'ANGLE' | 'ANGLE_AND_LENGTH'>()
  const modeAliases = new Map<string, Map<string, string>>()
  const pendingExpanded = new Map<string, boolean>()
  const flushedGroupPrecompensated = new Set<string>()
  function textSegmentHelpers(node: DesignNode): TextSegmentHelpers {
    const colorSpace = figmaDocumentColorSpace(stagedView().document)
    return {
      familyOf,
      styleNameOf: styleName,
      nodeFills: () => toFigmaFills(node.fills, images, imageUrls, undefined, colorSpace),
      colorSpace,
    }
  }
  function markCommandsDirty() {
    // Drafted plugin reads always inspect the synchronized draft; no preview
    // cache is maintained here.
  }
  function resolveModeName(collectionId: string, rawMode: string): string {
    return resolveVariableModeAlias(modeAliases, collectionId, rawMode)
  }
  function recordModeRename(collectionId: string, oldMode: string, newMode: string) {
    recordVariableModeAlias(modeAliases, collectionId, oldMode, newMode)
  }
  function pendingFontImportOps(): { method: string; params: Record<string, unknown> }[] {
    return [...pendingFonts.values()].map(font => ({ method: 'font.import', params: font.params }))
  }
  function dropPendingFontState(fontIds: Iterable<string>) {
    const dropped = new Set(fontIds)
    if (!dropped.size) return
    for (const [faceId, fontId] of [...systemFaceImports]) {
      if (dropped.has(fontId)) systemFaceImports.delete(faceId)
    }
    for (const [alias, fontId] of [...systemFontAliases]) {
      if (dropped.has(fontId)) systemFontAliases.delete(alias)
    }
    fontFamilies = null
  }
  function documentNeedsDerivedLayout(doc: DesignDocument): boolean {
    if (Object.keys(doc.designSystem?.variables ?? {}).length) return true
    for (const node of Object.values(doc.nodes)) {
      if (node.kind === 'text') return true
      if (node.layout && node.layout.mode !== 'none') return true
      if (node.sizing && (node.sizing.width === 'hug' || node.sizing.height === 'hug' ||
        node.sizing.width === 'fill' || node.sizing.height === 'fill')) return true
      if (node.bindings && Object.keys(node.bindings).length) return true
      if (node.styleRefs && Object.keys(node.styleRefs).length) return true
    }
    return false
  }
  const LAYOUT_PATCH_KEYS = ['layout', 'sizing', 'text', 'textRuns', 'textStyle', 'fontSize', 'width', 'height', 'textAutoResize']
  function patchNeedsLayout(patch: Record<string, unknown> | undefined): boolean {
    return !!patch && LAYOUT_PATCH_KEYS.some(key => Object.hasOwn(patch, key))
  }
  function operationsMayNeedLayout(operations: readonly { method: string; params?: Record<string, unknown> }[]): boolean {
    for (const operation of operations) {
      if (operation.method === 'node.create') {
        if (operation.params?.kind === 'text') return true
        const patch = operation.params?.patch as Record<string, unknown> | undefined
        if (patchNeedsLayout(patch)) return true
      }
      if (operation.method === 'node.update') {
        const patch = operation.params?.patch as Record<string, unknown> | undefined
        if (patchNeedsLayout(patch) || (patch && (Object.hasOwn(patch, 'fills') || Object.hasOwn(patch, 'strokes') ||
          Object.hasOwn(patch, 'bindings')))) return true
      }
      if (operation.method === 'variable.bind' || operation.method === 'variable.unbind' ||
          operation.method === 'style.apply' || operation.method === 'style.unapply' ||
          operation.method === 'style.update') return true
      if (operation.method.startsWith('layout.') ||
          (operation.method.startsWith('component.') && operation.method !== 'component.instantiate') ||
          operation.method === 'plugin.figma.clone' || operation.method === 'node.group' || operation.method === 'node.ungroup') return true
    }
    return false
  }
  function currentDoc(): DesignDocument {
    return draft ? draft.document : editor.authoredDocument
  }
  function currentPageId(): string {
    return draft ? draft.pageId : editor.state.page
  }
  function ensureDraft(): PluginDraft {
    if (draft) return draft
    draftNeedsLayout = documentNeedsDerivedLayout(editor.authoredDocument)
    draft = {
      base: editor.authoredDocument,
      document: editor.authoredDocument,
      pageId: editor.state.page,
      selection: [...editor.state.selection],
      dirty: false,
      newInstanceOverrides: new Map(),
    }
    return draft
  }
  function resolveDraftLayout(force = false) {
    if (!draft || (!draftNeedsLayout && !force)) return
    if (laidOutDraft === draft.document) return
    try {
      let staged = produceDocumentDraft(draft.document, document => {
        if (draft!.newInstanceOverrides.size)
          captureNewInstanceOverrides(draft!.base, document as DesignDocument, draft!.newInstanceOverrides)
        captureOverrides(draft!.base, document as DesignDocument)
      })
      if (staged.schemaVersion < 38 && hasSchema38Features(staged))
        staged = { ...staged, schemaVersion: 38 as const }
      const resolved = kernelLayout(staged)
      laidOutDraft = resolved
      draft = { ...draft, document: resolved }
    } catch {
      // Fall back to staged authored geometry if kernel layout is unavailable.
      laidOutDraft = draft.document
    }
  }
  function applyDraftOperations(operations: { method: string; params?: Record<string, unknown> }[]): unknown {
    if (!operations.length) return null
    const state = ensureDraft()
    if (operationsMayNeedLayout(operations)) draftNeedsLayout = true
    let current = state
    const results: { method: string; result: unknown }[] = []
    for (let index = 0; index < operations.length; index += 400) {
      const chunk = operations.slice(index, index + 400)
      try {
        const applied = api.pluginDraftApply(current, chunk)
        current = { base: state.base, document: applied.document, pageId: applied.pageId, selection: applied.selection, dirty: true, newInstanceOverrides: state.newInstanceOverrides }
        results.push(...applied.results)
      } catch (error) {
        // The mutable draft may have been partially advanced by earlier hot
        // operations in this batch. Discard it so a caught failure can never
        // publish half-applied structural state.
        draft = null
        laidOutDraft = null
        draftNeedsLayout = false
        if (error instanceof AutomationError) throw new PluginApiError(error.code, error.message)
        throw error
      }
    }
    draft = current
    if (draftNeedsLayout) laidOutDraft = null
    return { operations: results }
  }
  function previewDraftOps(operations: { method: string; params?: Record<string, unknown> }[]): { document: DesignDocument; pageId: string; selection: string[] } {
    const state = ensureDraft()
    const copy = structuredClone(state.document)
    try {
      const applied = api.pluginDraftApply({ base: state.base, document: copy, pageId: state.pageId, selection: state.selection, newInstanceOverrides: new Map() }, operations)
      return { document: applied.document, pageId: applied.pageId, selection: applied.selection }
    } catch (error) {
      if (error instanceof AutomationError) throw new PluginApiError(error.code, error.message)
      throw error
    }
  }
  function syncQueued() {
    failIfReplaced()
    if (syncingDraft) return
    if (!draft && !commands.length && !pluginStoreDirty) return
    syncingDraft = true
    const list = commands.splice(0)
    const dirty = pluginStoreDirty
    const nextPageSelections = new Map(pageSelections)
    const nextPrecompensated = new Set(flushedGroupPrecompensated)
    const state = ensureDraft()
    try {
      const ops: AutomationOp[] = compile(list, state.pageId, nextPageSelections, nextPrecompensated, state.document)
      if (dirty) ops.push({ method: 'plugin.data.replace', params: { json: JSON.stringify(pluginStore) } })
      if (ops.length) applyDraftOperations(ops)
      flushedGroupPrecompensated.clear()
      for (const id of nextPrecompensated) flushedGroupPrecompensated.add(id)
      pageSelections.clear()
      for (const [pageId, selected] of nextPageSelections) pageSelections.set(pageId, selected)
      pluginStoreDirty = false
      if (dirty && pluginDataEmpty(pluginStore)) pluginStore = {}
      for (const [id, w] of workingPreview) {
        if (Object.keys(w.strokePrefs).length) committedStrokePrefs.set(id, { ...w.strokePrefs })
      }
      workingPreview.clear()
    } catch (error) {
      syncSelfLockedIds(false)
      pendingNotifications.length = 0
      pendingExpanded.clear()
      pluginStoreDirty = false
      workingPreview.clear()
      draft = null
      laidOutDraft = null
      draftNeedsLayout = false
      markCommandsDirty()
      throw error
    } finally { syncingDraft = false }
  }
  function stagedView(): { document: DesignDocument; pageId: string; selection: string[] } {
    failIfReplaced()
    syncQueued()
    if (!draft) {
      return { document: editor.authoredDocument, pageId: editor.state.page, selection: editor.state.selection }
    }
    if (draftNeedsLayout) resolveDraftLayout()
    return { document: draft.document, pageId: draft.pageId, selection: draft.selection }
  }
  // The guest reads serialized snapshots derived from the current draft/editor state.
  const findParentInDoc = createSnapshotParentFinder()

  function failIfReplaced() {
    if (editor.state.doc.id !== documentId || editor.sessionGeneration !== sessionId)
      throw new PluginApiError('document_changed', 'The open document changed while the plugin was running')
    if (options.isModeCurrent && !options.isModeCurrent())
      throw new PluginApiError('editor_mode_changed', 'The editor mode changed while the plugin was running')
  }
  function assertCallable() {
    if (closed) throw new PluginClosed(closeMessage)
    if (suspendedPrompt) throw new PluginPromptSuspend()
    failIfReplaced()
  }
  function enterHostCall(op: string) {
    assertCallable()
    calls += 1
    if (calls > PLUGIN_LIMITS.hostCalls) throw new PluginApiError('plugin_limit', `Plugin exceeded ${PLUGIN_LIMITS.hostCalls} host calls`)
    if (IRREVERSIBLE_REPLAY_OPS.has(op)) irreversibleSideEffect = true
  }
  function admitImageBytes(bytes: Uint8Array, base64: string): string {
    const hash = imageContentId(bytes)
    const mime = imageMime(bytes)
    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp')
      throw new PluginApiError('unsupported_api', 'createImage accepts PNG, JPEG, or WebP. The document does not admit a GIF data URL.')
    images.set(hash, { mime, bytes, base64 })
    imageUrls.set(dataUrlForImage(mime, base64), hash)
    return hash
  }
  function requireDesignWrite(message = 'Dev inspection and codegen plugins cannot edit the design') {
    if (mode === 'inspect' || mode === 'codegen')
      throw new PluginApiError('permission_denied', message)
  }
  function execute(method: string, params: Record<string, unknown>, mutate: boolean) {
    failIfReplaced()
    if (mutate && method !== 'batch.apply') requireDesignWrite()
    if (mutate) applying += 1
    try {
      const response = api.execute({
        method, params,
        ...(mutate ? { documentId, session: sessionId, expectedRevision: editor.state.version } : {}),
      })
      if (!response.ok) throw new PluginApiError(response.error.code, response.error.message)
      const result = response.result as { completion?: { superseded?: boolean } } | null
      if (result && typeof result === 'object' && result.completion?.superseded)
        throw new PluginApiError('document_changed', 'The document changed while the plugin was running')
      return response.result
    } finally { if (mutate) applying -= 1 }
  }
  function batch(operations: AutomationOp[]) {
    if (!operations.length) return null
    if (mode === 'inspect' || mode === 'codegen') {
      if (operations.some(operation => operation.method !== 'plugin.data.replace')) requireDesignWrite()
    }
    return applyDraftOperations(operations)
  }
  function operationResult(result: unknown): Record<string, unknown> {
    const operations = (result as { operations?: { result?: Record<string, unknown> }[] } | null)?.operations
    return operations?.[0]?.result ?? (result && typeof result === 'object' ? result as Record<string, unknown> : {})
  }
  function resultId(result: unknown): string {
    const id = operationResult(result).id
    if (typeof id !== 'string' || !id) throw new PluginApiError('plugin_failed', 'The editor did not return a new node id')
    return id
  }
  function pendingOpCount() {
    return pendingFonts.size + commands.length + (options.sketchCompatibility
      ? commands.filter(command => command.type === 'sketchSection' ? command.childTransforms.size > 0 : command.type === 'create' && command.sketchOrdinary).length
      : 0)
  }
  function ensureRoom(cost = 1) {
    requireDesignWrite()
    if (pendingOpCount() + cost > PLUGIN_LIMITS.batchOps) syncQueued()
  }
  function hasMove(id: string) {
    return commands.some(command => command.type === 'move' && command.id === id)
  }
  function bucket(id: string): { assignments: Assignment[] } {
    for (let index = commands.length - 1; index >= 0; index--) {
      const command = commands[index]
      if (command.type !== 'create' && command.type !== 'update') break
      if ((command.type === 'create' || command.type === 'update') && command.id === id) return command
    }
    const update: Command = { type: 'update', id, assignments: [] }
    commands.push(update)
    return update
  }
  function cloneWorking(w: Working): Working {
    return {
      ...w,
      transform: [...w.transform] as Matrix,
      radii: [...w.radii] as Working['radii'],
      strokes: structuredClone(w.strokes),
      strokePrefs: { ...w.strokePrefs },
      layout: w.layout ? structuredClone(w.layout) : null,
      sizing: w.sizing ? structuredClone(w.sizing) : null,
      constraints: w.constraints ? structuredClone(w.constraints) : null,
      textStyle: w.textStyle ? structuredClone(w.textStyle) : null,
      textRuns: w.textRuns ? structuredClone(w.textRuns) : undefined,
    }
  }
  function workingForValidation(id: string): Working {
    if (commands.some(c => c.type === 'remove' && c.id === id)) throw new PluginApiError('not_found', 'Node does not exist')
    const existing = workingPreview.get(id)
    if (existing) return existing
    const node = currentDoc().nodes[id]
    if (!node) throw new PluginApiError('not_found', 'Node does not exist')
    const built = workingFromNode(id, node)
    workingPreview.set(id, built)
    return built
  }
  function write(id: string, key: string, value: unknown) {
    requireDesignWrite()
    // Eagerly validate the setter against a working copy before enqueuing so an
    // invalid write throws immediately and never poisons commands[].
    const current = workingForValidation(id)
    const candidate = cloneWorking(current)
    applyAssignment(candidate, { key, value }, {}, id, true, null, commands)
    // A fills write carries paint-level variable bindings on the paints (#4723).
    // They are validated before anything is queued, like the setter above, so an
    // invalid alias throws immediately and never poisons commands[].
    const bindings = key === 'fills' && Array.isArray(value)
      ? fillBindingWrites(value, currentDoc().nodes[id]?.bindings) : undefined
    workingPreview.set(id, candidate)
    if (key === 'locked' && value === true) {
      const authored = currentDoc().nodes[id]
      if (!authored || !authored.locked || selfLockedIds.has(id)) {
        turnSelfLockedAdds.add(id)
      }
    }
    ensureRoom()
    bucket(id).assignments.push({ key, value })
    if (current.counterAxisLinked !== candidate.counterAxisLinked) {
      loadPluginStore()
      setCounterAxisSpacingLinked(pluginStore, id, candidate.counterAxisLinked)
      pluginStoreDirty = true
    }
    // Queued binds and unbinds land in the document bindings, so they survive
    // flush, undo/redo and a cold re-read of the saved file (#4723).
    for (const binding of bindings ?? []) {
      ensureRoom()
      commands.push({ type: 'variableBind', nodeId: id, path: binding.path, variableId: binding.variableId })
    }
    markCommandsDirty()
  }
  function queueTextResult(id: string, docNode: DesignNode, styleChanged: boolean) {
    let latestQueued: Extract<Command, { type: 'textRange' }> | undefined
    for (let i = commands.length - 1; i >= 0; i--) {
      const cmd = commands[i]
      if ('id' in cmd && cmd.id === id) {
        if (cmd.type === 'textRange') latestQueued = cmd
        break
      }
    }
    if (latestQueued) {
      latestQueued.text = docNode.text
      latestQueued.textRuns = docNode.textRuns ?? []
      latestQueued.textStyle = docNode.textStyle ? structuredClone(docNode.textStyle) : null
      latestQueued.textStyleChanged = Boolean(latestQueued.textStyleChanged || styleChanged)
    } else {
      commands.push({
        type: 'textRange',
        id,
        text: docNode.text,
        fontSize: docNode.fontSize,
        textStyle: docNode.textStyle ? structuredClone(docNode.textStyle) : null,
        ...(styleChanged ? { textStyleChanged: true } : {}),
        textRuns: docNode.textRuns ?? [],
      })
    }
    workingPreview.set(id, workingFromNode(id, docNode))
    markCommandsDirty()
  }
  function applyNodeStyleId(id: string, key: 'fillStyleId' | 'strokeStyleId' | 'textStyleId' | 'effectStyleId', value: unknown) {
    const field = key === 'fillStyleId' ? 'fills' : key === 'strokeStyleId' ? 'strokes' : key === 'textStyleId' ? 'textStyle' : 'effects'
    const styleId = value === null || value === '' ? null : shortText(value, key, 128)
    if (key === 'fillStyleId' && styleId) {
      const style = styleRecord(styleId)
      if (!style || style.kind !== 'paint') throw new PluginApiError('invalid_value', 'fillStyleId must reference a paint style')
    }
    let materializeStrokes: Stroke[] | undefined
    if (key === 'strokeStyleId') {
      if (styleId) {
        const style = styleRecord(styleId)
        if (!style || style.kind !== 'paint') throw new PluginApiError('invalid_value', 'strokeStyleId must reference a paint style')
      } else {
        const resolved = stagedView().document.nodes[id]
        if (resolved?.styleRefs?.strokes) materializeStrokes = structuredClone(resolved.strokes)
      }
    }
    if (key === 'textStyleId' && styleId) {
      const style = styleRecord(styleId)
      if (!style || style.kind !== 'text') throw new PluginApiError('invalid_value', 'textStyleId must reference a text style')
      const stored = pluginStoreDirty ? pluginStore : readPluginData(currentDoc())
      const metaSize = textStyleMetaGet(stored, styleId)?.fontSize
      if (metaSize !== undefined) write(id, 'fontSize', metaSize)
    }
    ensureRoom()
    commands.push({ type: 'styleApply', nodeId: id, field, styleId, ...(materializeStrokes ? { materializeStrokes } : {}) })
    markCommandsDirty()
  }
  function families() {
    if (!fontFamilies) {
      const doc = execute('document.get', {}, false) as { fonts?: Record<string, { family: string }> }
      fontFamilies = doc.fonts || {}
    }
    if (!pendingFonts.size) return fontFamilies
    const merged: Record<string, { family: string }> = { ...fontFamilies }
    for (const font of pendingFonts.values()) merged[font.id] = { family: font.family }
    return merged
  }
  function familyOf(fontId: string) { return fontId === 'default' ? 'Noto Sans SC' : families()[fontId]?.family || 'Noto Sans SC' }
  function resolveFamilyDoc(family: string): string | null {
    const wanted = family.trim()
    const lower = wanted.toLowerCase()
    if (lower === 'noto sans sc') return 'default'
    const entries = Object.entries(families())
    for (const [id, font] of entries) {
      if (font.family === wanted || font.family.toLowerCase() === lower) return id
    }
    // Embedded document fonts imported via planFontImport may carry a trailing
    // style token (e.g. "Roboto Mono Regular"). Match only when the suffix is a
    // recognized font style so distinct families like "Inter Display" never match.
    const prefix = `${lower} `
    for (const [id, font] of entries) {
      const candidate = font.family.trim().toLowerCase()
      if (candidate.startsWith(prefix) && parseFontStyle(candidate.slice(prefix.length))) return id
    }
    return null
  }
  /** Session imports alias per family+weight+italic so static families keep separate
   * faces per weight/slant while variable families share one embedded face. */
  function exactAliasFor(family: string, weight: number, italic = false): string | null {
    const key = family.trim().toLowerCase()
    return systemFontAliases.get(`${key}|${weight}|${italic ? 'i' : 'n'}`) ?? null
  }
  function aliasFor(family: string, weight: number, italic = false): string | null {
    const key = family.trim().toLowerCase()
    return (
      systemFontAliases.get(`${key}|${weight}|${italic ? 'i' : 'n'}`) ??
      systemFontAliases.get(`${key}|${weight}`) ??
      null
    )
  }
  /** Reuse a variable font face already imported in this session when a second
   * weight/style of the same family is requested (#4667), without re-reading
   * bytes from disk. */
  function reuseImportedSystemFont(job: PluginFontJob, face: PluginSystemFontFace): boolean {
    const fontId = systemFaceImports.get(face.id)
    if (!fontId) return false
    const parsed = parseFontStyle(job.style) ?? { weight: 400, italic: false }
    const key = job.family.trim().toLowerCase()
    systemFontAliases.set(`${key}|${parsed.weight}|${parsed.italic ? 'i' : 'n'}`, fontId)
    if (!parsed.italic) systemFontAliases.set(`${key}|${parsed.weight}`, fontId)
    return true
  }
  /** Registers catalog bytes through the same `font.import` admission as any
   * other caller: face parsing, embedding rights, and the 24 MiB document
   * budget. Rejections surface to the plugin's loadFontAsync promise. */
  function importSystemFont(job: PluginFontJob, data: string, face: PluginSystemFontFace, faceIndex?: number) {
    const parsed = parseFontStyle(job.style) ?? { weight: 400, italic: false }
    // One catalog face imports once; later weights of the same variable face
    // reuse it (the text weight field drives the wght axis at render time).
    let fontId = systemFaceImports.get(face.id)
    if (!fontId) {
      if (pendingOpCount() >= PLUGIN_LIMITS.batchOps) flushQueued()
      const plan = planSystemFont(currentDoc().fonts, pendingFonts.values(), job, data, faceIndex ?? face.index ?? 0)
      fontId = plan.id
      if (plan.pending) {
        pendingFonts.set(fontId, plan.pending)
        fontFamilies = null
        markCommandsDirty()
      }
      systemFaceImports.set(face.id, fontId)
    }
    const key = job.family.trim().toLowerCase()
    systemFontAliases.set(`${key}|${parsed.weight}|${parsed.italic ? 'i' : 'n'}`, fontId)
    if (!parsed.italic) systemFontAliases.set(`${key}|${parsed.weight}`, fontId)
    return { id: fontId }
  }
  /** Product CPU raster export (the same path as the export panel preview).
   * Uses the host-owned bounded export base64 transfer cap (never caller-widened). */
  async function captureRasterExport(job: PluginExportJob, signal: AbortSignal) {
    failIfReplaced()
    const result = await capturePluginRegion(editor.state.doc, {
      pageId: job.pageId, nodeIds: [job.nodeId], format: job.format, scale: job.scale, signal,
    }, hostLimits.exportBase64Chars)
    failIfReplaced()
    return result
  }
  function requireFont(family: string, style: string) {
    const parsed = parseFontStyle(style)
    if (!parsed) throw new PluginApiError('font_unavailable', `Font style ${style} is not available`)
    const fontId = aliasFor(family, parsed.weight, parsed.italic) ?? resolveFamilyDoc(family)
    if (!fontId) throw new PluginApiError('font_unavailable', `Font ${family} is not loaded in this document`)
    return { fontId, weight: parsed.weight, italic: parsed.italic }
  }
  function ensureText(working: Working) {
    if (working.kind !== 'text') throw new PluginApiError('invalid_kind', 'This property is only available on text')
    working.textStyle = { ...(working.textStyle ?? defaultTextStyle()) }
    return working.textStyle
  }
  function decorationRuns(working: Working): TextRun[] {
    const existing = working.textRuns ? structuredClone(working.textRuns) : []
    if (!working.text.length) return []
    if (working.textDecoration === 'NONE' && !working.italic) {
      const cleaned: TextRun[] = []
      for (const run of existing) {
        const copy = { ...run }
        delete copy.underline
        delete copy.strikethrough
        delete copy.italic
        const styleKeys = Object.keys(copy).filter(k => k !== 'start' && k !== 'end')
        if (styleKeys.length > 0) cleaned.push(copy)
      }
      return cleaned
    }
    const patch: Partial<Omit<TextRun, 'start' | 'end'>> = {
      italic: working.italic ? true : undefined,
      underline: working.textDecoration === 'UNDERLINE' ? true : undefined,
      strikethrough: working.textDecoration === 'STRIKETHROUGH' ? true : undefined,
    }
    if (!existing.length) {
      return [{
        start: 0,
        end: working.text.length,
        ...(working.italic ? { italic: true } : {}),
        ...(working.textDecoration === 'UNDERLINE' ? { underline: true } : {}),
        ...(working.textDecoration === 'STRIKETHROUGH' ? { strikethrough: true } : {}),
      }]
    }
    const tempNode = { kind: 'text', text: working.text, textRuns: existing } as DesignNode
    styleTextRange(tempNode, 0, working.text.length, patch)
    return (tempNode.textRuns ?? []).map(run => {
      const cleaned = { ...run }
      for (const [k, v] of Object.entries(cleaned)) {
        if (v === undefined) delete (cleaned as Record<string, unknown>)[k]
      }
      return cleaned
    })
  }
  function applyTextAutoResize(working: Working, value: string) {
    const style = ensureText(working)
    working.sizing = { ...(working.sizing ?? defaultSizing()) }
    if (value === 'WIDTH_AND_HEIGHT') { style.wrap = false; working.sizing.width = 'hug'; working.sizing.height = 'hug' }
    else if (value === 'HEIGHT') { style.wrap = true; working.sizing.width = 'fixed'; working.sizing.height = 'hug' }
    else if (value === 'NONE') { style.wrap = true; working.sizing.width = 'fixed'; working.sizing.height = 'fixed' }
    else if (value === 'TRUNCATE') { style.wrap = false; working.sizing.width = 'fixed'; working.sizing.height = 'fixed' }
    else throw new PluginApiError('unsupported_api', `textAutoResize ${value} is not available`)
  }
  function textAutoResizeOf(style: TextStyle | null | undefined, sizing: Sizing | null | undefined) {
    const wrap = style?.wrap !== false
    const width = sizing?.width || 'fixed'
    const height = sizing?.height || 'fixed'
    if (width === 'hug' && height === 'hug') return 'WIDTH_AND_HEIGHT'
    if (height === 'hug') return 'HEIGHT'
    if (!wrap) return 'TRUNCATE'
    return 'NONE'
  }
  function axisSizing(layout: AutoLayout | null | undefined, sizing: Sizing | null | undefined, axis: 'primary' | 'counter') {
    if (!layout || layout.mode === 'none' || layout.mode === 'grid') return 'FIXED'
    const horizontal = layout.mode === 'horizontal'
    const key = axis === 'primary' ? (horizontal ? 'width' : 'height') : (horizontal ? 'height' : 'width')
    return (sizing?.[key] || 'fixed') === 'hug' ? 'AUTO' : 'FIXED'
  }
  function loadPluginStore() {
    if (!pluginStoreDirty) pluginStore = readPluginData(currentDoc())
  }
  function dataScope(value: unknown): Exclude<PluginDataScope, 'paintStyle'> {
    if (value === 'node' || value === 'page' || value === 'root') return value
    throw new PluginApiError('invalid_value', 'Plugin data scope is invalid')
  }
  function assertDataTarget(scope: PluginDataScope, id: string) {
    if (commands.some(command => command.type === 'remove' && command.id === id))
      throw new PluginApiError('not_found', 'Node has been removed')
    if (scope === 'root') {
      if (id !== documentId && id !== editor.state.doc.id) throw new PluginApiError('not_found', 'Document does not exist')
      return
    }
    if (scope === 'page') {
      if (commands.some(command => command.type === 'createPage' && command.id === id) || currentDoc().pages.some(page => page.id === id)) return
      throw new PluginApiError('not_found', 'Page does not exist')
    }
    if (commands.some(command => command.type === 'create' && command.id === id) || currentDoc().nodes[id]) return
    throw new PluginApiError('not_found', 'Node does not exist')
  }
  function isVectorNode(id: string) {
    // A proxy method lookup must not commit pending edits or a new vector.
    const creation = commands.find(command => command.type === 'create' && command.id === id)
    if (creation?.type === 'create') return creation.kind === 'vector'
    const target = currentDoc().nodes[id]
    return !!target && figmaType(target) === 'VECTOR'
  }
  function defaults(kind: Kind, id?: string): Working {
    const [width, height] = CREATE_SIZE[kind] ?? [100, 100]
    const autoTextSizing = kind === 'text' && !options.sketchCompatibility
      ? { ...defaultSizing(), width: 'hug' as const, height: 'hug' as const }
      : null
    const defaultStrokes = kind === 'line' || kind === 'vector' ? [stroke()] : []
    return {
      kind, mask: false, transform: [1, 0, 0, 1, 0, 0], width, height, radii: [0, 0, 0, 0], strokes: defaultStrokes, fills: [], effects: [],
      strokePrefs: id ? { ...(committedStrokePrefs.get(id) ?? {}) } : {},
      layout: null, counterAxisLinked: false, sizing: autoTextSizing, constraints: null, textStyle: kind === 'text' ? defaultTextStyle() : null,
      fontSize: 28, text: '', italic: false, textDecoration: 'NONE',
      ...(kind === 'vector' ? { handleMirroring: id ? (committedHandleMirroring.get(id) ?? 'NONE') : 'NONE' } : {}),
    }
  }
  function workingFromNode(id: string, node: DesignNode): Working {
    const saved = committedStrokePrefs.get(id)
    const first = node.strokes[0]
    const strokePrefs: StrokeStylePrefs = {
      ...(saved ?? {}),
      ...(first
        ? {
            weight: first.width,
            align: first.align,
            cap: first.cap,
            endMarker: first.endMarker,
            ...(saved?.figmaCap && saved.endMarker === first.endMarker ? { figmaCap: saved.figmaCap } : {}),
            join: first.join,
            dash: first.dash,
          }
        : {}),
    }
    return {
      kind: node.kind, mask: node.mask, maskType: node.maskType,
      transform: [...node.transform] as Matrix,
      width: node.width,
      height: node.height,
      radii: [...node.radii] as Working['radii'],
      strokes: structuredClone(node.strokes),
      fills: node.fills,
      effects: node.effects,
      strokePrefs,
      layout: node.layout ? structuredClone(node.layout) : null,
      counterAxisLinked: counterAxisSpacingLinked(pluginStoreDirty ? pluginStore : readPluginData(currentDoc()), id),
      sizing: node.sizing ? structuredClone(node.sizing) : null,
      explicitSize: true,
      ...(node.kind === 'vector' ? { handleMirroring: committedHandleMirroring.get(id) ?? 'NONE' } : {}),
      constraints: node.constraints ? structuredClone(node.constraints) : null,
      textStyle: node.textStyle ? structuredClone(node.textStyle) : null,
      fontSize: node.fontSize,
      text: node.text,
      italic: node.textRuns?.length ? node.textRuns.every(run => run.italic ?? node.textStyle?.italic ?? false) : Boolean(node.textStyle?.italic),
      textDecoration: node.textRuns?.some(run => run.strikethrough) ? 'STRIKETHROUGH' : node.textRuns?.some(run => run.underline) ? 'UNDERLINE' : 'NONE',
      textRuns: node.textRuns ? structuredClone(node.textRuns) : undefined,
    }
  }
  function fromDocument(id: string, doc: DesignDocument = currentDoc()): Working {
    const node = doc.nodes[id]
    if (!node) throw new PluginApiError('not_found', 'Node does not exist')
    return workingFromNode(id, node)
  }
  function applyAssignment(
    working: Working,
    assignment: Assignment,
    patch: Record<string, unknown>,
    nodeId?: string,
    _dryRun = false,
    parentLayoutMode: AutoLayout['mode'] | null = null, variableCommands?: Command[],
  ) {
    const { key, value } = assignment
    if (key === 'name') patch.name = shortText(value, 'name', 200)
    else if (key === 'x') working.transform[4] = finite(value, 'x', -1e7, 1e7)
    else if (key === 'y') working.transform[5] = finite(value, 'y', -1e7, 1e7)
    else if (key === 'rotation') working.transform = withRotation(working.transform, finite(value, 'rotation', -1e6, 1e6))
    else if (key === 'width') { working.width = finite(value, 'width', 0.01, 1e7); working.explicitSize = true }
    else if (key === 'height') {
      if (working.kind === 'line') {
        const h = finite(value, 'height', 0, 1e7)
        working.height = h === 0 ? 0.01 : h
      } else {
        working.height = finite(value, 'height', 0.01, 1e7)
      }
      working.explicitSize = true
    } else if (key === 'visible') patch.visible = boolean(value, 'visible')
    else if (key === 'locked') patch.locked = boolean(value, 'locked')
    else if (key === 'opacity') patch.opacity = finite(value, 'opacity', 0, 1)
    else if (key === 'clipsContent') patch.clip = boolean(value, 'clipsContent')
    else if (key === 'blendMode') {
      const blend = FIGMA_TO_BLEND[String(value)]
      if (!blend) throw new PluginApiError('unsupported_api', `Blend mode ${String(value)} is not available`)
      patch.blend = blend
    } else if (key === 'fills') {
      working.fills = mapNodeFills(value, images, nodeId, working.fills, figmaDocumentColorSpace(currentDoc()), variableId => colorVariableAlphas(currentDoc(), variableCommands ?? commands, variableId, nodeId, figmaDocumentColorSpace(currentDoc())), nodeId ? currentDoc().nodes[nodeId]?.bindings : undefined)
      patch.fills = working.fills
    } else if (key === SKETCH_FILL_ENABLED_KEY) {
      applySketchFillEnabledAssignment(working, value, patch)
    } else if (key === SKETCH_STYLE_VALUE_KEY) {
      if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
      applySketchStyleValueAssignment(working, value, patch)
    }
    else if (key === 'strokes') {
      if (!Array.isArray(value) || value.length > 16) throw new PluginApiError('invalid_value', 'strokes must be an array of at most 16 strokes')
      const prev = working.strokes[0]
      const prefs = working.strokePrefs
      const baseWeight = prev?.width ?? prefs.weight ?? 1
      const baseAlign = prev?.align ?? prefs.align ?? 'center'
      const baseCap = prev?.cap ?? prefs.cap ?? 'butt'
      const baseEndMarker = prev?.endMarker ?? prefs.endMarker
      const baseJoin = prev?.join ?? prefs.join ?? 'miter'
      const baseDash = prev?.dash ?? prefs.dash ?? ''
      working.strokes = value.map(item => {
        const rec = record(item, 'stroke')
        const explicitWeight = rec.strokeWeight ?? rec.weight
        const made = blankStroke(explicitWeight === undefined ? baseWeight : finite(explicitWeight, 'strokeWeight', 0, 10000))
        made.align = baseAlign
        made.cap = baseCap
        if (baseEndMarker && baseEndMarker !== 'none') made.endMarker = baseEndMarker
        made.join = baseJoin
        made.dash = baseDash
        made.paint = mapStrokePaint(item, figmaDocumentColorSpace(currentDoc()))
        return made
      })
      patch.strokes = working.strokes
    } else if (key === 'strokeWeight' || key === 'strokeAlign' || key === 'strokeCap' || key === 'strokeJoin' || key === 'dashPattern') {
      if (key === 'strokeWeight') {
        const w = finite(value, 'strokeWeight', 0, 10000)
        working.strokePrefs.weight = w
        for (const item of working.strokes) item.width = w
      }
      if (key === 'strokeAlign') {
        const align = String(value)
        if (!['CENTER', 'INSIDE', 'OUTSIDE'].includes(align)) throw new PluginApiError('invalid_value', 'strokeAlign must be CENTER, INSIDE, or OUTSIDE')
        const mapped = align.toLowerCase() as Stroke['align']
        working.strokePrefs.align = mapped
        for (const item of working.strokes) item.align = mapped
      }
      if (key === 'strokeCap') {
        const mapped = FIGMA_ARROW_STROKE_CAPS[String(value)]
        if (!mapped) throw new PluginApiError('unsupported_api', `Stroke cap ${String(value)} is not available`)
        working.strokePrefs.cap = mapped.cap
        working.strokePrefs.endMarker = mapped.endMarker
        working.strokePrefs.figmaCap = mapped.figmaCap
        if (working.strokes[0]) {
          working.strokes[0].cap = mapped.cap
          if (mapped.endMarker === 'none') delete working.strokes[0].endMarker
          else working.strokes[0].endMarker = mapped.endMarker
        }
      }
      if (key === 'strokeJoin') {
        const joins: Record<string, Stroke['join']> = { MITER: 'miter', BEVEL: 'bevel', ROUND: 'round' }
        const join = joins[String(value)]
        if (!join) throw new PluginApiError('unsupported_api', `Stroke join ${String(value)} is not available`)
        working.strokePrefs.join = join
        if (working.strokes[0]) working.strokes[0].join = join
      }
      if (key === 'dashPattern') {
        if (!Array.isArray(value) || value.length > 32) throw new PluginApiError('invalid_value', 'dashPattern must be an array of lengths')
        const dash = value.map(item => finite(item, 'dashPattern', 0, 1e7)).join(',')
        working.strokePrefs.dash = dash
        if (working.strokes[0]) working.strokes[0].dash = dash
      }
      // Never inject a synthetic black stroke when a node has no strokes.
      if (working.strokes.length > 0) patch.strokes = working.strokes
    } else if (key === 'cornerRadius') {
      const radius = finite(value, 'cornerRadius', 0, 1e7)
      working.radii = [radius, radius, radius, radius]
      patch.radii = [...working.radii]
    } else if (key === 'topLeftRadius' || key === 'topRightRadius' || key === 'bottomRightRadius' || key === 'bottomLeftRadius') {
      const index = { topLeftRadius: 0, topRightRadius: 1, bottomRightRadius: 2, bottomLeftRadius: 3 }[key]
      working.radii[index] = finite(value, key, 0, 1e7)
      patch.radii = [...working.radii]
    } else if (key === 'effects') {
      working.effects = mapEffects(value, figmaDocumentColorSpace(currentDoc()))
      patch.effects = working.effects
    } else if (key === 'characters') {
      if (working.kind !== 'text') throw new PluginApiError('invalid_kind', 'characters is only available on text')
      working.text = shortText(value, 'characters', 100_000)
      working.textRuns = undefined
      patch.text = working.text
      patch.textRuns = decorationRuns(working)
    } else if (key === 'textCase' || key === 'textDecoration' || key === 'paragraphSpacing' || key === 'paragraphIndent' || key === 'textAutoResize') {
      const style = ensureText(working)
      if (key === 'textCase') {
        style.textCase = parseFigmaTextCase(value)
      } else if (key === 'textDecoration') {
        if (value !== 'NONE' && value !== 'UNDERLINE' && value !== 'STRIKETHROUGH')
          throw new PluginApiError('unsupported_api', `textDecoration ${String(value)} is not available`)
        working.textDecoration = value as Working['textDecoration']
        const nextRuns = decorationRuns(working)
        working.textRuns = nextRuns
        patch.textRuns = nextRuns
      } else if (key === 'paragraphSpacing') style.paragraphSpacing = finite(value, 'paragraphSpacing', 0, 10000)
      else if (key === 'paragraphIndent') style.paragraphIndent = finite(value, 'paragraphIndent', -10000, 10000)
      else applyTextAutoResize(working, String(value))
      patch.textStyle = style
      if (working.sizing) patch.sizing = { ...working.sizing }
    } else if (key === 'fontSize') {
      if (working.kind !== 'text') throw new PluginApiError('invalid_kind', 'fontSize is only available on text')
      working.fontSize = finite(value, 'fontSize', 1, 4096)
      patch.fontSize = working.fontSize
    } else if (key === 'textAlignHorizontal' || key === 'textAlignVertical' || key === 'lineHeight' || key === 'letterSpacing') {
      const style = ensureText(working)
      if (key === 'textAlignHorizontal') {
        const modes: Record<string, TextStyle['align']> = { LEFT: 'start', CENTER: 'center', RIGHT: 'end', JUSTIFIED: 'justify' }
        const align = modes[String(value)]
        if (!align) throw new PluginApiError('unsupported_api', `textAlignHorizontal ${String(value)} is not available`)
        style.align = align
      } else if (key === 'textAlignVertical') {
        const modes: Record<string, NonNullable<TextStyle['verticalAlign']>> = { TOP: 'top', CENTER: 'center', BOTTOM: 'bottom' }
        const align = modes[String(value)]
        if (!align) throw new PluginApiError('unsupported_api', `textAlignVertical ${String(value)} is not available`)
        style.verticalAlign = align
      } else if (key === 'lineHeight') applyLineHeightStyle(style, value, working.fontSize || 28)
      else style.letterSpacing = letterSpacingOf(value, working.fontSize || 28)
      patch.textStyle = style
    } else if (key === 'fontName') {
      if (working.kind !== 'text') throw new PluginApiError('invalid_kind', 'fontName is only available on text')
      const font = record(value, 'fontName')
      const resolved = requireFont(shortText(font.family, 'fontName.family', 200), shortText(font.style ?? 'Regular', 'fontName.style', 80))
      working.textStyle = replaceTextStyleFont(working.textStyle, resolved)
      working.italic = resolved.italic
      working.textRuns = stripRunFontOverrides(working.textRuns)
      patch.textStyle = working.textStyle
      working.textRuns = decorationRuns(working)
      patch.textRuns = working.textRuns
    } else if (key === 'arcData') {
      if (working.kind !== 'ellipse') throw new PluginApiError('invalid_kind', 'arcData is only available on ellipses')
      patch.arc = parseEllipseArc(value)
    } else if (key === 'pointCount') patch.points = finite(value, 'pointCount', 3, 128)
    else if (key === 'innerRadius') patch.innerRadius = finite(value, 'innerRadius', 0, 1)
    else if (
      key === 'layoutMode' || key === 'itemSpacing' || key === 'paddingTop' || key === 'paddingRight' ||
      key === 'paddingBottom' || key === 'paddingLeft' || key === 'horizontalPadding' || key === 'verticalPadding' ||
      key === 'primaryAxisAlignItems' || key === 'counterAxisAlignItems' ||
      key === 'gridColumnCount' || key === 'gridRowCount' || key === 'gridColumns' || key === 'gridRows'
    ) {
      if ((key === 'horizontalPadding' || key === 'verticalPadding') && working.kind !== 'frame') {
        throw new PluginApiError('invalid_kind', `${key} is only available on frames`)
      }
      if (!working.layout) {
        working.layout = key === 'layoutMode'
          ? defaultLayout()
          : { ...defaultLayout(), mode: 'none', padding: [0, 0, 0, 0], gap: 0, lineGap: 0 }
      }
      if (key === 'layoutMode') {
        const modes: Record<string, AutoLayout['mode']> = { NONE: 'none', HORIZONTAL: 'horizontal', VERTICAL: 'vertical', GRID: 'grid' }
        const mode = modes[String(value)]
        if (!mode) throw new PluginApiError('unsupported_api', `layoutMode ${String(value)} is not available`)
        const prevMode = working.layout.mode
        working.layout.mode = mode
        if (mode !== 'horizontal' && working.layout.align === 'baseline') working.layout.align = 'start'
        if (mode === 'horizontal' || mode === 'vertical') {
          const horizontal = mode === 'horizontal'
          const primaryKey = horizontal ? 'width' : 'height'
          const counterKey = horizontal ? 'height' : 'width'
          const pendingPrimary = working.pendingPrimaryAxisSizing
          const pendingCounter = working.pendingCounterAxisSizing
          const defaultPrimaryHug = prevMode !== 'horizontal' && prevMode !== 'vertical' &&
            pendingPrimary === undefined && !working.explicitSize && !working.sizing
          if (pendingPrimary || pendingCounter || defaultPrimaryHug) {
            working.sizing = { ...(working.sizing ?? defaultSizing()) }
            if (pendingPrimary) working.sizing[primaryKey] = pendingPrimary
            else if (defaultPrimaryHug) working.sizing[primaryKey] = 'hug'
            if (pendingCounter) working.sizing[counterKey] = pendingCounter
            delete working.pendingPrimaryAxisSizing
            delete working.pendingCounterAxisSizing
            patch.sizing = { ...working.sizing }
          }
        } else if (mode === 'none' && working.kind !== 'text' && working.sizing && (working.sizing.width === 'hug' || working.sizing.height === 'hug')) {
          working.sizing = {
            ...working.sizing,
            width: working.sizing.width === 'hug' ? 'fixed' : working.sizing.width,
            height: working.sizing.height === 'hug' ? 'fixed' : working.sizing.height,
          }
          patch.sizing = { ...working.sizing }
        }
      } else if (key === 'gridColumnCount' || key === 'gridRowCount' || key === 'gridColumns' || key === 'gridRows') {
        if (working.layout.mode !== 'grid') {
          throw new PluginApiError('invalid_value', 'Set layoutMode to GRID before editing grid track properties')
        }
        if (key === 'gridColumnCount') {
          if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 64) {
            throw new PluginApiError('invalid_value', 'gridColumnCount must be an integer between 1 and 64')
          }
          working.layout.columns = value
          if (working.layout.gridColumns) {
            working.layout.gridColumns = resizeTrackList(working.layout.gridColumns, value)
          }
        } else if (key === 'gridRowCount') {
          if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 64) {
            throw new PluginApiError('invalid_value', 'gridRowCount must be an integer between 1 and 64')
          }
          working.layout.gridRows = resizeTrackList(working.layout.gridRows, value)
        } else if (key === 'gridColumns') {
          const parsed = parseFigmaGridTracks(value, 'gridColumns')
          if (parsed) {
            working.layout.gridColumns = parsed
            working.layout.columns = parsed.length
          } else {
            delete working.layout.gridColumns
          }
        } else {
          const parsed = parseFigmaGridTracks(value, 'gridRows')
          if (parsed) working.layout.gridRows = parsed
          else delete working.layout.gridRows
        }
      } else if (key === 'itemSpacing') {
        const gap = finite(value, 'itemSpacing', -LAYOUT_GAP_LIMIT, LAYOUT_GAP_LIMIT)
        working.layout.gap = gap
        if (working.counterAxisLinked) working.layout.lineGap = gap
      }
      else if (key === 'paddingTop') working.layout.padding[0] = finite(value, key, 0, 1e5)
      else if (key === 'paddingRight') working.layout.padding[1] = finite(value, key, 0, 1e5)
      else if (key === 'paddingBottom') working.layout.padding[2] = finite(value, key, 0, 1e5)
      else if (key === 'paddingLeft') working.layout.padding[3] = finite(value, key, 0, 1e5)
      else if (key === 'horizontalPadding') {
        const p = finite(value, key, 0, 1e5)
        working.layout.padding[1] = p
        working.layout.padding[3] = p
      } else if (key === 'verticalPadding') {
        const p = finite(value, key, 0, 1e5)
        working.layout.padding[0] = p
        working.layout.padding[2] = p
      }
      else if (key === 'primaryAxisAlignItems') {
        const modes: Record<string, AutoLayout['justify']> = {
          MIN: 'start', CENTER: 'center', MAX: 'end',
          SPACE_BETWEEN: 'space-between', SPACE_AROUND: 'space-around', SPACE_EVENLY: 'space-evenly',
        }
        const mode = modes[String(value)]
        if (!mode) throw new PluginApiError('unsupported_api', `primaryAxisAlignItems ${String(value)} is not available`)
        working.layout.justify = mode
      } else {
        const modes: Record<string, AutoLayout['align']> = { MIN: 'start', CENTER: 'center', MAX: 'end' }
        if (working.layout.mode === 'horizontal') modes.BASELINE = 'baseline'
        const mode = modes[String(value)]
        if (!mode) throw new PluginApiError('unsupported_api', `counterAxisAlignItems ${String(value)} is not available`)
        working.layout.align = mode
      }
      patch.layout = {
        ...working.layout,
        padding: [...working.layout.padding] as AutoLayout['padding'],
        ...(working.layout.gridColumns ? { gridColumns: working.layout.gridColumns.map(t => ({ ...t })) } : {}),
        ...(working.layout.gridRows ? { gridRows: working.layout.gridRows.map(t => ({ ...t })) } : {}),
      }
    } else if (key === 'relativeTransform') working.transform = relativeMatrix(value)
    else if (key === 'primaryAxisSizingMode' || key === 'counterAxisSizingMode') {
      const mode = String(value) === 'AUTO' ? 'hug' : String(value) === 'FIXED' ? 'fixed' : ''
      if (!mode) throw new PluginApiError('unsupported_api', `${key} ${String(value)} is not available`)
      if (!working.layout || working.layout.mode === 'none' || working.layout.mode === 'grid') {
        if (key === 'primaryAxisSizingMode') working.pendingPrimaryAxisSizing = mode
        else working.pendingCounterAxisSizing = mode
      } else {
        const horizontal = working.layout.mode === 'horizontal'
        const widthAxis = key === 'primaryAxisSizingMode' ? horizontal : !horizontal
        working.sizing = { ...(working.sizing ?? defaultSizing()) }
        if (widthAxis) working.sizing.width = mode
        else working.sizing.height = mode
        patch.sizing = { ...working.sizing }
      }
    } else if (key === 'handleMirroring') {
      if (working.kind !== 'vector') throw new PluginApiError('invalid_kind', 'handleMirroring is only available on vectors')
      const mirroring = String(value)
      if (mirroring !== 'NONE' && mirroring !== 'ANGLE' && mirroring !== 'ANGLE_AND_LENGTH') {
        throw new PluginApiError('invalid_value', `handleMirroring ${mirroring} is not valid`)
      }
      working.handleMirroring = mirroring
      if (nodeId && !_dryRun) committedHandleMirroring.set(nodeId, mirroring)
    } else if (key === 'layoutWrap' || key === 'counterAxisSpacing' || key === 'counterAxisAlignContent') {
      if (!working.layout || working.layout.mode === 'none') throw new PluginApiError('invalid_value', 'Set layoutMode before wrap or counter-axis properties')
      if (key === 'layoutWrap') {
        if (value !== 'NO_WRAP' && value !== 'NONE' && value !== 'WRAP') throw new PluginApiError('unsupported_api', `layoutWrap ${String(value)} is not available`)
        working.layout.wrap = value === 'WRAP'
        if (!working.layout.wrap) delete working.layout.alignContent
      } else if (key === 'counterAxisSpacing') {
        if (value === null) {
          working.layout.lineGap = working.layout.gap
          working.counterAxisLinked = true
        } else {
          working.layout.lineGap = finite(value, 'counterAxisSpacing', 0, LAYOUT_GAP_LIMIT)
          working.counterAxisLinked = false
        }
      } else {
        if (!working.layout.wrap) throw new PluginApiError('invalid_value', 'Set layoutWrap to WRAP before counterAxisAlignContent')
        if (value !== 'AUTO' && value !== 'SPACE_BETWEEN') throw new PluginApiError('unsupported_api', `counterAxisAlignContent ${String(value)} is not available`)
        if (value === 'AUTO') delete working.layout.alignContent
        else working.layout.alignContent = 'space-between'
      }
      patch.layout = {
        ...working.layout,
        padding: [...working.layout.padding] as AutoLayout['padding'],
        ...(working.layout.gridColumns ? { gridColumns: working.layout.gridColumns.map(t => ({ ...t })) } : {}),
        ...(working.layout.gridRows ? { gridRows: working.layout.gridRows.map(t => ({ ...t })) } : {}),
      }
    } else if (key === 'layoutPositioning') {
      if (value !== 'AUTO' && value !== 'ABSOLUTE') throw new PluginApiError('unsupported_api', `layoutPositioning ${String(value)} is not available`)
      working.sizing = { ...(working.sizing ?? defaultSizing()), absolute: value === 'ABSOLUTE' }
      patch.sizing = { ...working.sizing }
    } else if (key === 'minWidth' || key === 'maxWidth' || key === 'minHeight' || key === 'maxHeight') {
      working.sizing = { ...(working.sizing ?? defaultSizing()) }
      const limit = value === null ? (key.startsWith('min') ? 0.01 : 1e7) : finite(value, key, key.startsWith('min') ? 0.01 : 0.01, 1e7)
      working.sizing[key] = limit
      patch.sizing = { ...working.sizing }
    } else if (key === 'layoutAlign' || key === 'layoutGrow') {
      working.sizing = { ...(working.sizing ?? defaultSizing()) }
      if (key === 'layoutGrow') {
        const grow = finite(value, 'layoutGrow', 0, 1)
        const modeValue = grow > 0 ? 'fill' : 'fixed'
        if (parentLayoutMode === 'vertical') working.sizing.height = modeValue
        else working.sizing.width = modeValue
      } else {
        const modes: Record<string, Sizing['alignSelf']> = { MIN: 'start', CENTER: 'center', MAX: 'end', STRETCH: 'stretch', INHERIT: null }
        if (!Object.prototype.hasOwnProperty.call(modes, String(value)))
          throw new PluginApiError('unsupported_api', `layoutAlign ${String(value)} is not available`)
        working.sizing.alignSelf = modes[String(value)]
      }
      patch.sizing = { ...working.sizing }
    } else if (key === 'layoutSizingHorizontal' || key === 'layoutSizingVertical') {
      working.sizing = { ...(working.sizing ?? defaultSizing()) }
      const modes: Record<string, Sizing['width']> = { FIXED: 'fixed', HUG: 'hug', FILL: 'fill' }
      const mode = modes[String(value)]
      if (!mode) throw new PluginApiError('unsupported_api', `${key} ${String(value)} is not available`)
      if (key === 'layoutSizingHorizontal') working.sizing.width = mode
      else working.sizing.height = mode
      patch.sizing = { ...working.sizing }
    } else if (key === 'constraints') {
      const spec = record(value, 'constraints')
      const horizontal = FIGMA_TO_ALIGN[String(spec.horizontal)]
      const vertical = FIGMA_TO_ALIGN[String(spec.vertical)]
      if (!horizontal || !vertical) throw new PluginApiError('unsupported_api', 'constraints must use MIN, CENTER, MAX, STRETCH, or SCALE')
      working.constraints = { horizontal, vertical, referenceWidth: null, referenceHeight: null }
      patch.constraints = working.constraints
    } else if (!applyFigmaMaskAssignment(working, key, value, patch)) throw new PluginApiError('unsupported_api', `${key} is not available on this plugin host`)
    if (key === 'x' || key === 'y' || key === 'rotation' || key === 'relativeTransform') patch.transform = [...working.transform]
    if (key === 'width') patch.width = working.width
    if (key === 'height') patch.height = working.height
  }
  function compileAssignments(working: Working, assignments: Assignment[], nodeId?: string, parentLayoutMode: AutoLayout['mode'] | null = null, variableCommands?: Command[]) {
    const patch: Record<string, unknown> = {}
    for (const assignment of assignments) applyAssignment(working, assignment, patch, nodeId, false, parentLayoutMode, variableCommands)
    return patch
  }
  function compile(
    list: Command[],
    pageId: string,
    selections: Map<string, string[]> = new Map(pageSelections),
    groupPositionPrecompensated: Set<string> = new Set(flushedGroupPrecompensated),
    doc: DesignDocument = currentDoc(),
  ): AutomationOp[] {
    const ops: AutomationOp[] = []
    const synthetic = new Map<string, Working>()
    const parentById = collectParents(doc)
    const childOrder = createFigmaChildOrder(doc, id => synthetic.has(id))
    const groupRemaining = new Map<string, Set<string>>()
    const kindOf = (nodeId: string): Kind | undefined => synthetic.get(nodeId)?.kind ?? doc.nodes[nodeId]?.kind
    const parentLayoutModeOf = (nodeId: string): AutoLayout['mode'] | null => {
      const parentId = parentById.get(nodeId)
      if (!parentId) return null
      const pendingParent = synthetic.get(parentId)
      if (pendingParent) return pendingParent.layout?.mode ?? null
      return doc.nodes[parentId]?.layout?.mode ?? null
    }
    let page = pageId
    for (let listIndex = 0; listIndex < list.length; listIndex++) {
      const command = list[listIndex]
      if (command.type === 'create') {
        const working = defaults(command.kind, command.id)
        const listAssignments = command.kind === 'text'
          ? [
              { key: 'characters', value: '' },
              ...(!options.sketchCompatibility ? [{ key: 'textAutoResize', value: 'WIDTH_AND_HEIGHT' }] : []),
              ...command.assignments,
            ]
          : command.assignments
        parentById.set(command.id, page)
        const patch = compileAssignments(working, listAssignments, command.id, parentLayoutModeOf(command.id), list)
        if (command.kind === 'vector') patch.network = { vertices: [], edges: [], fillRule: 'nonzero' }
        synthetic.set(command.id, working); childOrder.create(command.id, page)
        ops.push({
          method: 'node.create',
          params: { id: command.id, kind: command.kind, parentId: page, x: working.transform[4], y: working.transform[5], width: working.width, height: working.height, ...(Object.keys(patch).length ? { patch } : {}) },
        })
        if (command.sketchOrdinary) ops.push({ method: 'plugin.sketch.markOrdinaryGroup', params: { id: command.id } })
      } else if (command.type === 'sketchSection') {
        const { id, parentId, name, box, childTransforms } = command
        parentById.set(id, parentId)
        const section = defaults('section', id)
        section.transform = translate(box.x, box.y)
        section.width = box.width
        section.height = box.height
        synthetic.set(id, section); childOrder.create(id, parentId)
        ops.push({ method: 'node.create', params: { id, kind: 'section', parentId, ...box, patch: { name } } })
        if (childTransforms.size) {
          ops.push({ method: 'node.move', params: { ids: [...childTransforms.keys()], parentId: id, preserveWorld: true } })
          for (const [childId, transform] of childTransforms) {
            childOrder.move(childId, parentById.get(childId), id, undefined); parentById.set(childId, id)
            const working = synthetic.get(childId) ?? fromDocument(childId)
            working.transform = [...transform] as Matrix
            synthetic.set(childId, working)
          }
        }
      } else if (command.type === 'update') {
        const working = synthetic.get(command.id) ?? fromDocument(command.id)
        const patch = compileAssignments(working, command.assignments, command.id, parentLayoutModeOf(command.id), list)
        synthetic.set(command.id, working)
        const currentParent = parentById.get(command.id)
        if (
          currentParent &&
          kindOf(currentParent) === 'group' &&
          command.assignments.some(a => a.key === 'x' || a.key === 'y' || a.key === 'relativeTransform')
        ) {
          groupPositionPrecompensated.add(command.id)
        }
        if (Object.keys(patch).length) {
          // If a guest unlocked a node and edited other fields in the same turn
          // (e.g. `node.locked = false; node.visible = true`), unlock first so
          // automation's single-key unlock rule accepts the subsequent write (#4628).
          const unlockedFirst = patch.locked === false && Object.keys(patch).length > 1 &&
            command.assignments.some(a => a.key === 'locked' && a.value === false)
          if (unlockedFirst) {
            const { locked: _unlocked, ...rest } = patch
            ops.push({ method: 'node.update', params: { ids: [command.id], patch: { locked: false } } })
            ops.push({ method: 'node.update', params: { ids: [command.id], patch: rest } })
          } else {
            ops.push({ method: 'node.update', params: { ids: [command.id], patch } })
          }
        }
      } else if (command.type === 'exportSettings') {
        ops.push({ method: 'plugin.figma.setExportSettings', params: { id: command.id, rows: command.rows } })
      } else if (command.type === 'rescaleGeometry') {
        synthetic.set(command.id, cloneWorking(command.working))
        ops.push({ method: 'node.update', params: { ids: [command.id], patch: command.patch } })
      } else if (command.type === 'sketchTextSpacing') {
        const working = synthetic.get(command.id) ?? fromDocument(command.id)
        working.textStyle = sketchTextSpacingStyle(working, command.mode) ?? null
        synthetic.set(command.id, working)
        ops.push({ method: 'plugin.sketch.textSpacing', params: { id: command.id, mode: command.mode } })
      } else if (command.type === 'sketchSourceOverride') {
        ops.push({ method: sketchSourceOverrideExtension.name, params: command.params })
      } else if (command.type === 'sketchMask') {
        ops.push({ method: 'plugin.sketch.setMask', params: command.params })
      } else if (command.type === 'sketchFitGeometry') {
        const working = synthetic.get(command.id) ?? fromDocument(command.id)
        Object.assign(working, command.patch)
        synthetic.set(command.id, working)
        ops.push({ method: 'node.update', params: { ids: [command.id], patch: command.patch } })
      } else if (command.type === 'constraintGeometry') {
        const working = synthetic.get(command.id) ?? fromDocument(command.id)
        Object.assign(working, command.patch)
        synthetic.set(command.id, working)
        ops.push({ method: 'node.update', params: { ids: [command.id], patch: command.patch } })
      } else if (command.type === 'textRange') {
        const working = synthetic.get(command.id) ?? fromDocument(command.id)
        working.text = command.text
        working.textRuns = structuredClone(command.textRuns)
        if (command.textStyleChanged) working.textStyle = command.textStyle ? structuredClone(command.textStyle) : null
        synthetic.set(command.id, working)
        const patch: Record<string, unknown> = { text: command.text, textRuns: command.textRuns }
        if (command.textStyleChanged) patch.textStyle = command.textStyle
        ops.push({
          method: 'node.update',
          params: { ids: [command.id], patch },
        })
      } else if (command.type === 'vectorNetwork') {
        const patch: Record<string, unknown> = { network: command.network, vectorGeometry: null }
        if (command.box) {
          const working = synthetic.get(command.id) ?? fromDocument(command.id)
          const { x, y, width, height } = command.box
          working.transform = multiply(working.transform, translate(x, y))
          working.width = Math.max(1e-6, width)
          working.height = Math.max(1e-6, height)
          synthetic.set(command.id, working)
          Object.assign(patch, { transform: working.transform, width: working.width, height: working.height })
        }
        ops.push({ method: 'node.update', params: { ids: [command.id], patch } })
      } else if (command.type === 'remove') {
        groupPositionPrecompensated.delete(command.id)
        const owners = new Map<string, string>()
        for (let cur: string | undefined = command.id; cur; cur = parentById.get(cur)) {
          const owner = parentById.get(cur)
          if (owner) owners.set(cur, owner)
        }
        const deleteStart = ops.length
        appendPluginRemoveOps(ops, doc, parentById, groupRemaining, command.id, kindOf)
        for (let i = deleteStart; i < ops.length; i++) {
          const ids = ops[i].method === 'node.delete' ? (ops[i].params?.ids as string[] | undefined) : undefined
          if (ids) for (const deletedId of ids) childOrder.remove(deletedId, owners.get(deletedId))
        }
      } else if (command.type === 'move') {
        // Coalesce consecutive append-to-same-parent moves from one source
        // parent (for example clearing a transient plugin group) into a single
        // atomic node.move instead of paying per-child document traversal.
        const source = parentById.get(command.id)
        const coalescible = command.index === undefined && command.indexMode !== 'final' &&
          !groupPositionPrecompensated.has(command.id) && source !== undefined && source !== command.parentId
        if (coalescible) {
          const ids = [command.id]
          const seen = new Set(ids)
          let end = listIndex
          while (end + 1 < list.length) {
            const next = list[end + 1]
            if (next.type !== 'move' || next.index !== undefined || next.indexMode === 'final' ||
                next.parentId !== command.parentId || parentById.get(next.id) !== source ||
                seen.has(next.id) || groupPositionPrecompensated.has(next.id)) break
            seen.add(next.id)
            ids.push(next.id)
            end += 1
          }
          if (ids.length > 1) {
            const owners = new Map<string, string>()
            for (let cur: string | undefined = source; cur; cur = parentById.get(cur)) {
              const owner = parentById.get(cur)
              if (owner) owners.set(cur, owner)
            }
            for (const id of ids) childOrder.move(id, source, command.parentId, undefined)
            const opStart = ops.length
            appendPluginMoveManyOps(ops, doc, parentById, groupRemaining, { ids, parentId: command.parentId }, kindOf)
            for (let i = opStart; i < ops.length; i++) {
              const deletedIds = ops[i].method === 'node.delete' ? (ops[i].params?.ids as string[] | undefined) : undefined
              if (deletedIds) for (const deletedId of deletedIds) childOrder.remove(deletedId, owners.get(deletedId))
            }
            listIndex = end
            continue
          }
        }
        const precompensated = groupPositionPrecompensated.delete(command.id)
        appendInsertChildMove(
          ops,
          doc,
          parentById,
          groupRemaining,
          command,
          kindOf,
          childOrder,
          precompensated ? false : undefined,
        )
      }
      else if (command.type === 'selection') {
        if (command.pageId && command.pageId !== page) selections.set(command.pageId, [...command.ids])
        else ops.push({ method: 'selection.set', params: { ids: command.ids } })
      }
      else if (command.type === 'setPage') {
        ops.push({ method: 'page.setCurrent', params: { id: command.id } })
        page = command.id
        const pending = selections.get(command.id)
        if (pending) {
          selections.delete(command.id)
          ops.push({ method: 'selection.set', params: { ids: pending } })
        }
      }
      else if (command.type === 'createPage') {
        ops.push({ method: 'page.create', params: { id: command.id, ...(command.name ? { name: command.name } : {}), makeCurrent: command.makeCurrent } })
        childOrder.createEmpty(command.id); if (command.makeCurrent) page = command.id
      } else if (command.type === 'renamePage') ops.push({ method: 'page.update', params: { id: command.id, patch: { name: command.name } } })
      else if (command.type === 'reorderPage') ops.push({ method: 'page.reorder', params: { id: command.id, index: command.index } })
      else if (command.type === 'styleCreate') ops.push({ method: 'style.create', params: { id: command.id, name: command.name, kind: command.kind, value: command.value, ...(command.strokes ? { strokes: command.strokes } : {}) } })
      else if (command.type === 'styleUpdate') {
        const params: Record<string, unknown> = { styleId: command.id }
        if (command.name !== undefined) params.name = command.name
        if (command.value !== undefined) params.value = command.value
        if (command.strokes !== undefined) params.strokes = command.strokes
        ops.push({ method: 'style.update', params })
      } else if (command.type === 'styleApply') {
        if (!command.styleId && command.materializeStrokes) {
          ops.push({ method: 'node.update', params: { ids: [command.nodeId], patch: { strokes: command.materializeStrokes } } })
        }
        ops.push(command.styleId
          ? { method: 'style.apply', params: { nodeId: command.nodeId, field: command.field, styleId: command.styleId } }
          : { method: 'style.unapply', params: { nodeId: command.nodeId, field: command.field } })
      } else if (command.type === 'styleDelete') ops.push({ method: 'style.delete', params: { styleId: command.id } })
      else if (command.type === 'collectionCreate') ops.push({ method: 'collection.create', params: { id: command.id, name: command.name, modes: command.modes, defaultMode: command.modes[0] } })
      else if (command.type === 'collectionAddMode') ops.push({ method: 'collection.addMode', params: { collectionId: command.id, mode: command.mode } })
      else if (command.type === 'collectionRenameMode') ops.push({ method: 'collection.renameMode', params: { collectionId: command.id, mode: command.mode, name: command.name } })
      else if (command.type === 'collectionRemoveMode') ops.push({ method: 'collection.deleteMode', params: { collectionId: command.id, mode: command.mode } })
      else if (command.type === 'variableCreate') ops.push({ method: 'variable.create', params: { id: command.id, name: command.name, collectionId: command.collectionId, kind: command.kind, values: command.values } })
      else if (command.type === 'variableUpdateMeta') {
        const params: Record<string, unknown> = { variableId: command.id }
        if (command.description !== undefined) params.description = command.description
        if (command.scopes !== undefined) params.scopes = command.scopes
        if (command.codeSyntax !== undefined) params.codeSyntax = command.codeSyntax
        ops.push({ method: 'variable.update', params })
      }
      else if (command.type === 'variableSet') ops.push({ method: 'variable.setValue', params: { variableId: command.id, mode: command.mode, value: command.value } })
      else if (command.type === 'variableBind') ops.push(command.variableId
        ? { method: 'variable.bind', params: { nodeId: command.nodeId, path: command.path, variableId: command.variableId } }
        : { method: 'variable.unbind', params: { nodeId: command.nodeId, path: command.path } })
    }
    return ops
  }
  function flushQueued() {
    if (flushing) return
    if (!commands.length && !pluginStoreDirty && !pendingNotifications.length &&
        !pendingExpanded.size && !(draft && draft.dirty)) return
    flushing = true
    const queuedNotices = pendingNotifications.splice(0)
    // Only flush preloaded fonts alongside authored document mutations (#4664).
    // Pure selection / page-switch / viewport-reveal flushes must not embed
    // unused fonts into the document or create font-only undo entries.
    const list = [...commands]
    const dirty = pluginStoreDirty
    const hasAuthoredMutation = dirty || list.some(command => command.type !== 'selection' && command.type !== 'setPage') || Boolean(draft && draft.dirty)
    const pending = hasAuthoredMutation ? [...pendingFonts.values()] : []
    try {
      if (pending.length) applyDraftOperations(pending.map(font => ({ method: 'font.import', params: font.params })))
      syncQueued()
      if (draft && draft.dirty) {
        const label = `Plugin: ${pluginName}`.replace(/[\u0000-\u001f]/g, ' ').slice(0, 200)
        try {
          api.pluginDraftCommit(draft, label)
        } catch (error) {
          if (error instanceof AutomationError) throw new PluginApiError(error.code, error.message)
          throw error
        }
        flushes += 1
        draft = null
        laidOutDraft = null
        draftNeedsLayout = false
      }
      syncSelfLockedIds(true)
      for (const message of queuedNotices) {
        notifications.push(message)
        editor.notify(message)
        options.hooks?.onNotify?.(message)
      }
      if (pendingExpanded.size) {
        const expandedUiMode = options.sketchCompatibility ? 'sketch' : 'figma'
        for (const [id, expanded] of pendingExpanded) editor.setLayerExpanded(id, expanded, expandedUiMode)
        pendingExpanded.clear()
      }
      for (const [id, w] of workingPreview) {
        if (Object.keys(w.strokePrefs).length) committedStrokePrefs.set(id, { ...w.strokePrefs })
      }
      workingPreview.clear()
      markCommandsDirty()
      for (const font of pending) pendingFonts.delete(font.id)
      if (pending.length) fontFamilies = null
    } catch (error) {
      // The batch is atomic: none of this turn's deferred fonts were written.
      const droppedFonts = [...pendingFonts.keys()]
      pendingFonts.clear()
      dropPendingFontState(droppedFonts)
      syncSelfLockedIds(false)
      // Never re-queue a failed batch onto commands[]; clear transient preview so
      // subsequent valid writes in a try/catch block can proceed cleanly.
      pendingNotifications.length = 0
      pendingExpanded.clear()
      pluginStoreDirty = false
      workingPreview.clear()
      draft = null
      laidOutDraft = null
      draftNeedsLayout = false
      markCommandsDirty()
      throw error
    } finally { flushing = false }
  }
  /** Flush the current turn. Visible UI turns close their undo group so each
   * user-initiated panel interaction is its own undo step; hidden worker UIs
   * (`visible: false` or collapsed zero-height) keep the undo group open across
   * message handshakes until `commitUndo()`, `closePlugin()`, or an intervening
   * editor edit (#4540). */
  function flush() {
    try { flushQueued() } finally {
      turnRollbackTail = undefined
      if (!ui || (ui.visible && ui.height > 0)) undoGroupTail = undefined
    }
  }
  /** Flush queued edits and explicitly seal the current undo group. */
  function commitUndo() {
    try { flushQueued() } finally {
      turnRollbackTail = undefined
      undoGroupTail = undefined
    }
  }
  /** Direct plugin document edits (annotations) share the same host undo group. */
  function changeDocument(label: string, change: (draft: DesignDocument) => void) {
    const result = editor.change(label, change, undefined, undefined, 'user', 'other', undefined, amendLastForMutation() ?? false)
    if (result.status === 'committed') noteMutationCommitted(editor.committedEditReceipt(result))
    return result
  }
  function panelHeight(value: unknown) {
    const height = finite(value, 'height', 0, 10000)
    return height === 0 ? 0 : clampSize(height, 40, 800)
  }
  function publishUi(next: PluginUiState) {
    ui = next
    uiShown = true
    options.hooks?.onUi?.(ui)
  }
  function camera() { return editor.effectiveView() }
  function viewportSize(): { width: number; height: number } {
    const raw = typeof options.viewport === 'function' ? options.viewport() : options.viewport ?? editor.viewportSize()
    const width = Number.isFinite(raw.width) && raw.width > 0 ? raw.width : 1000
    const height = Number.isFinite(raw.height) && raw.height > 0 ? raw.height : 800
    return { width, height }
  }
  function worldCenter() {
    const view = camera()
    const vp = viewportSize()
    const zoom = view.zoom || 1
    return { x: (vp.width / 2 - view.x) / zoom, y: (vp.height / 2 - view.y) / zoom }
  }
  function toTransform(matrix: Matrix) {
    return [[matrix[0], matrix[2], matrix[4]], [matrix[1], matrix[3], matrix[5]]]
  }
  function absoluteBox(id: string, node: DesignNode, doc: DesignDocument, matrix = worldMatrix(doc, id)) {
    return bounds([
      apply(matrix, { x: 0, y: 0 }),
      apply(matrix, { x: node.width, y: 0 }),
      apply(matrix, { x: node.width, y: node.height }),
      apply(matrix, { x: 0, y: node.height }),
    ])
  }
  function fixedChildCount(node: DesignNode, doc: DesignDocument) {
    if (!node.prototypeOverflow || node.prototypeOverflow === 'none') return 0
    const source = doc.designSystem?.sketchContainers?.nodeMetadata as
      Record<string, { bindings?: Record<string, string> }> | undefined
    if (!source) return 0
    // Children are in back-to-front painter order, including reversed auto-layout stacks.
    let count = 0
    for (let index = node.children.length - 1; index >= 0; index--) {
      const child = source[node.children[index]]
      if (child?.bindings?.figScrollBehavior !== 'FIXED_WHEN_CHILD_OF_SCROLLING_FRAME') break
      count++
    }
    return count
  }
  function nodeView(id: string) {
    failIfReplaced()
    syncQueued()
    let doc = draft ? draft.document : editor.authoredDocument
    const initial = doc.nodes[id]
    if (!initial) return null
    if (draft && (initial.instance || initial.instanceOrigin) && laidOutDraft !== draft.document) {
      resolveDraftLayout(true)
      doc = draft.document
    } else if (draft && draftNeedsLayout) {
      resolveDraftLayout()
      doc = draft.document
    }
    const node = doc.nodes[id]
    if (!node) return null
    const { parentId, pageId, parents } = findParentInDoc(doc, id)
    const absolute = worldMatrix(doc, id, parents)
    const type = figmaType(node)
    const same = node.radii.every(radius => radius === node.radii[0])
    const layout = node.layout
    const sizing = node.sizing
    const textFont = node.kind === 'text' ? textNodeFontName(node, { familyOf }) : null
    const align = (value: string | undefined, fallback: string) => ALIGN_TO_FIGMA[value || ''] || fallback
    const prefs = workingPreview.get(id)?.strokePrefs ?? committedStrokePrefs.get(id)
    const firstStroke = node.strokes[0]
    const parentNode = parentId && parentId !== pageId ? doc.nodes[parentId] : undefined
    const parentVertical = parentNode?.layout?.mode === 'vertical'
    const storedPluginData = pluginStoreDirty ? pluginStore : readPluginData(doc)
    const counterAxisIsLinked = workingPreview.get(id)?.counterAxisLinked ?? counterAxisSpacingLinked(storedPluginData, id)
    const boundVariables: Record<string, unknown> = {}
    const fillAliases: Array<{ index: number; id: string }> = []
    const strokeAliases: Array<{ index: number; id: string }> = []
    for (const [path, varId] of Object.entries(node.bindings ?? {})) {
      const mapped =
        path === 'text' ? 'characters'
          : path === 'layout.gap' ? 'itemSpacing'
            : path === 'layout.lineGap' ? 'counterAxisSpacing'
              : path === 'layout.padding.0' ? 'paddingTop'
                : path === 'layout.padding.1' ? 'paddingRight'
                  : path === 'layout.padding.2' ? 'paddingBottom'
                    : path === 'layout.padding.3' ? 'paddingLeft'
                      : path === 'radii.0' ? 'topLeftRadius'
                        : path === 'radii.1' ? 'topRightRadius'
                          : path === 'radii.2' ? 'bottomRightRadius'
                            : path === 'radii.3' ? 'bottomLeftRadius'
                              : path
      const fillMatch = /^fills\.(\d+)\.(?:color|opacity)$/.exec(path)
      if (fillMatch) {
        fillAliases.push({ index: Number(fillMatch[1]), id: varId })
      }
      const strokeMatch = /^strokes\.(\d+)\.(?:paint\.color|width)$/.exec(path)
      if (strokeMatch) {
        strokeAliases.push({ index: Number(strokeMatch[1]), id: varId })
      }
      boundVariables[mapped] = { type: 'VARIABLE_ALIAS', id: varId }
    }
    if (fillAliases.length) {
      fillAliases.sort((a, b) => a.index - b.index)
      boundVariables.fills = fillAliases.map(item => ({ type: 'VARIABLE_ALIAS', id: item.id }))
    }
    if (strokeAliases.length) {
      strokeAliases.sort((a, b) => a.index - b.index)
      boundVariables.strokes = strokeAliases.map(item => ({ type: 'VARIABLE_ALIAS', id: item.id }))
    }
    const boundGridStyleId = node.styleRefs?.layoutGrids ?? nodeGridStyleGet(storedPluginData, node.id)
    const sharedGridStyle = boundGridStyleId ? doc.designSystem?.styles?.[boundGridStyleId] : undefined
    const legacyGridStyle = boundGridStyleId && sharedGridStyle?.kind !== 'grid' ? gridStyleGet(storedPluginData, boundGridStyleId) : null
    const rawLayoutGrids = node.layoutGrid ? [node.layoutGrid] : (node.layoutGrids ?? [])
    const layoutGrids = sharedGridStyle?.kind === 'grid' && Array.isArray(sharedGridStyle.value)
      ? documentLayoutGridsToFigma(sharedGridStyle.value as LayoutGrid[], figmaDocumentColorSpace(doc))
      : legacyGridStyle
        ? legacyGridStyle.layoutGrids
        : documentLayoutGridsToFigma(rawLayoutGrids, figmaDocumentColorSpace(doc))
    const expandedUiMode = options.sketchCompatibility ? 'sketch' : 'figma'
    const isContainer = type === 'FRAME' || type === 'GROUP' || type === 'SECTION' || type === 'COMPONENT' || type === 'COMPONENT_SET' || type === 'INSTANCE' || type === 'BOOLEAN_OPERATION'
    const expanded = isContainer
      ? (pendingExpanded.has(id) ? pendingExpanded.get(id)! : editor.isLayerExpanded(id, expandedUiMode))
      : undefined
    return {
      id: node.id, type, name: node.name, x: node.transform[4], y: node.transform[5],
      ...(expanded !== undefined ? { expanded } : {}),
      ...(options.sketchCompatibility && type === 'FRAME' && readSketchNodeBinding(doc, node, sketchOrdinaryGroupBinding) === 'true'
        ? { sketchOrdinaryGroup: true } : {}),
      ...(type === 'FRAME' || type === 'COMPONENT' || type === 'INSTANCE'
        ? { numberOfFixedChildren: fixedChildCount(node, doc), layoutGrids } : {}),
      width: node.width,
      height: node.kind === 'line' && node.height <= 0.01 ? 0 : node.height,
      rotation: rotationOf(node.transform),
      relativeTransform: toTransform(node.transform),
      absoluteTransform: toTransform(absolute),
      absoluteBoundingBox: absoluteBox(id, node, doc, absolute),
      visible: node.visible, locked: node.locked, opacity: node.opacity, blendMode: BLEND_TO_FIGMA[node.blend] || 'NORMAL', isMask: node.mask, maskType: figmaMaskType(node),
      fills: attachFillBindings(toFigmaFills(node.fills, images, imageUrls, id, figmaDocumentColorSpace(doc)), node.bindings), ...(supportsBackgrounds(type) ? { backgrounds: attachFillBindings(toFigmaFills(node.fills, images, imageUrls, id, figmaDocumentColorSpace(doc)), node.bindings) } : {}),
      strokes: node.strokes.map(item => ({ ...toFigmaFills([item.paint], images, imageUrls, undefined, figmaDocumentColorSpace(doc))[0], strokeWeight: item.width })),
      strokeWeight: firstStroke?.width ?? prefs?.weight ?? 1,
      strokeAlign: (firstStroke?.align ?? prefs?.align ?? 'center').toUpperCase(),
      strokeCap: toFigmaStrokeCap(firstStroke, prefs),
      strokeJoin: (firstStroke?.join ?? prefs?.join ?? 'miter').toUpperCase(),
      dashPattern: (firstStroke?.dash ?? prefs?.dash ?? '').split(/[\s,]+/).filter(Boolean).map(Number),
      cornerRadius: same ? node.radii[0] : null,
      topLeftRadius: node.radii[0], topRightRadius: node.radii[1], bottomRightRadius: node.radii[2], bottomLeftRadius: node.radii[3],
      clipsContent: node.clip, effects: toFigmaEffects(node.effects, figmaDocumentColorSpace(doc)),
      exportSettings: toFigmaExportSettings(doc, node),
      constraints: {
        horizontal: align(node.constraints?.horizontal, 'MIN'),
        vertical: align(node.constraints?.vertical, 'MIN'),
      },
      layoutMode: !layout || layout.mode === 'none' ? 'NONE' : layout.mode === 'horizontal' ? 'HORIZONTAL' : layout.mode === 'vertical' ? 'VERTICAL' : 'GRID',
      gridColumnCount: layout?.mode === 'grid' ? (layout.gridColumns?.length ?? layout.columns ?? 0) : 0,
      gridRowCount: layout?.mode === 'grid' ? (layout.gridRows?.length ?? 0) : 0,
      gridColumns: layout?.mode === 'grid' ? toFigmaGridTracks(layout.gridColumns) : [],
      gridRows: layout?.mode === 'grid' ? toFigmaGridTracks(layout.gridRows) : [],
      itemSpacing: layout && layout.mode !== 'none' ? layout.gap : 0,
      paddingTop: layout?.padding[0] ?? 0, paddingRight: layout?.padding[1] ?? 0, paddingBottom: layout?.padding[2] ?? 0, paddingLeft: layout?.padding[3] ?? 0,
      horizontalPadding: layout?.padding[3] ?? 0, verticalPadding: layout?.padding[0] ?? 0,
      primaryAxisAlignItems: align(layout?.justify, 'MIN'),
      counterAxisAlignItems: layout?.align === 'baseline' ? 'BASELINE' : align(layout?.align, 'MIN'),
      layoutSizingHorizontal: (sizing?.width || 'fixed').toUpperCase(),
      layoutSizingVertical: (sizing?.height || 'fixed').toUpperCase(),
      layoutAlign: sizing?.alignSelf ? (ALIGN_TO_FIGMA[sizing.alignSelf] || 'INHERIT') : 'INHERIT',
      layoutGrow: parentVertical ? (sizing?.height === 'fill' ? 1 : 0) : (sizing?.width === 'fill' ? 1 : 0),
      layoutPositioning: sizing?.absolute ? 'ABSOLUTE' : 'AUTO',
      primaryAxisSizingMode: !layout || layout.mode === 'none' || layout.mode === 'grid'
        ? (workingPreview.get(id)?.pendingPrimaryAxisSizing === 'hug' ? 'AUTO' : 'FIXED')
        : axisSizing(layout, sizing, 'primary'),
      counterAxisSizingMode: !layout || layout.mode === 'none' || layout.mode === 'grid'
        ? (workingPreview.get(id)?.pendingCounterAxisSizing === 'hug' ? 'AUTO' : 'FIXED')
        : axisSizing(layout, sizing, 'counter'),
      ...(node.kind === 'vector' ? { handleMirroring: workingPreview.get(id)?.handleMirroring ?? committedHandleMirroring.get(id) ?? 'NONE' } : {}),
      layoutWrap: layout?.wrap ? 'WRAP' : 'NO_WRAP',
      counterAxisSpacing: counterAxisIsLinked ? null : layout?.lineGap ?? 0,
      counterAxisAlignContent: layout?.alignContent === 'space-between' ? 'SPACE_BETWEEN' : 'AUTO',
      minWidth: sizing && sizing.minWidth !== undefined && sizing.minWidth > 0.01 ? sizing.minWidth : null,
      maxWidth: sizing && sizing.maxWidth !== undefined && sizing.maxWidth < 1e7 ? sizing.maxWidth : null,
      minHeight: sizing && sizing.minHeight !== undefined && sizing.minHeight > 0.01 ? sizing.minHeight : null,
      maxHeight: sizing && sizing.maxHeight !== undefined && sizing.maxHeight < 1e7 ? sizing.maxHeight : null,
      fillStyleId: node.styleRefs?.fills ?? '',
      strokeStyleId: node.styleRefs?.strokes ?? '',
      gridStyleId: node.styleRefs?.layoutGrids ?? nodeGridStyleGet(storedPluginData, node.id) ?? '',
      textStyleId: node.kind === 'text' ? (node.styleRefs?.textStyle ?? '') : '',
      effectStyleId: node.styleRefs?.effects ?? '',
      boundVariables,
      characters: node.kind === 'text' ? node.text : '',
      fontSize: node.fontSize,
      fontName: textFont?.fontName ?? null,
      textAlignHorizontal: node.kind === 'text' ? ({ start: 'LEFT', center: 'CENTER', end: 'RIGHT', justify: 'JUSTIFIED' } as Record<string, string>)[node.textStyle?.align || 'start'] || 'LEFT' : null,
      textAlignVertical: node.kind === 'text' ? ({ top: 'TOP', center: 'CENTER', bottom: 'BOTTOM' } as Record<string, string>)[node.textStyle?.verticalAlign || 'top'] || 'TOP' : null,
      lineHeight: node.kind === 'text' ? figmaLineHeight(node.textStyle) : null,
      letterSpacing: node.kind === 'text' ? { unit: 'PIXELS', value: node.textStyle?.letterSpacing ?? 0 } : null,
      textCase: node.kind === 'text' ? toFigmaTextCase(node.textStyle?.textCase) : null,
      textDecoration: node.kind === 'text' ? (node.textRuns?.some(run => run.strikethrough) ? 'STRIKETHROUGH' : node.textRuns?.some(run => run.underline) ? 'UNDERLINE' : 'NONE') : null,
      textAutoResize: node.kind === 'text' ? textAutoResizeOf(node.textStyle, sizing) : null,
      paragraphSpacing: node.kind === 'text' ? node.textStyle?.paragraphSpacing ?? 0 : null,
      paragraphIndent: node.kind === 'text' ? node.textStyle?.paragraphIndent ?? 0 : null,
      pointCount: node.points, innerRadius: node.innerRadius,
      ...(node.kind === 'ellipse' ? { arcData: node.arc
        ? { startingAngle: node.arc.startAngle, endingAngle: node.arc.startAngle + node.arc.sweepAngle, innerRadius: node.arc.innerRadius }
        : { startingAngle: 0, endingAngle: 2 * Math.PI, innerRadius: 0 } } : {}),
      parentId: parentId ?? null, parentIsPage: parentId === pageId,
      childIds: node.children, mainComponentId: node.instance?.componentId ?? null,
      ...(node.kind === 'text' ? { mixedTextProperties: mixedTextProperties(node, textSegmentHelpers(node)) } : {}),
    }
  }
  function pendingStyle(id: string) {
    for (let index = commands.length - 1; index >= 0; index--) {
      const command = commands[index]
      if ((command.type === 'styleCreate' || command.type === 'styleUpdate') && command.id === id) return command
    }
    return undefined
  }
  function styleRecord(id: string) {
    const styles = stagedView().document.designSystem?.styles
    if (!styles || !Object.hasOwn(styles, id)) return null
    const found = styles[id]
    return { id, name: found.name, kind: found.kind as 'paint' | 'text' | 'effect' | 'grid', value: found.value, strokes: found.strokes, bindings: found.bindings }
  }
  function resolveTextStyleFontSize(styleId: string): number {
    const stored = pluginStoreDirty ? pluginStore : readPluginData(currentDoc())
    const metaSize = textStyleMetaGet(stored, styleId)?.fontSize
    if (typeof metaSize === 'number' && Number.isFinite(metaSize) && metaSize >= 1 && metaSize <= 4096) return metaSize
    const fidelity = (currentDoc().designSystem?.sketchContainers?.sharedStyleFidelity as Record<string, { fontSize?: number }> | undefined)?.[styleId]
    if (typeof fidelity?.fontSize === 'number' && Number.isFinite(fidelity.fontSize) && fidelity.fontSize >= 1 && fidelity.fontSize <= 4096) return fidelity.fontSize
    for (const node of Object.values(currentDoc().nodes)) {
      if (node.kind === 'text' && node.styleRefs?.textStyle === styleId && Number.isFinite(node.fontSize) && node.fontSize >= 1) {
        return node.fontSize
      }
    }
    return 16
  }
  function validateLayoutGrids(value: unknown): StoredFigmaLayoutGrid[] {
    if (!Array.isArray(value) || value.length > 32) throw new PluginApiError('invalid_value', 'layoutGrids must be an array of at most 32 layout grids')
    return value.map(item => {
      const grid = record(item, 'layoutGrid')
      const pattern = String(grid.pattern || 'GRID')
      if (pattern !== 'GRID' && pattern !== 'COLUMNS' && pattern !== 'ROWS')
        throw new PluginApiError('invalid_value', `Unsupported layoutGrid pattern ${pattern}`)
      const sectionSize = grid.sectionSize === undefined ? 10 : finite(grid.sectionSize, 'sectionSize', 0.01, 1e5)
      const out: StoredFigmaLayoutGrid = { pattern, sectionSize }
      if (grid.visible !== undefined) out.visible = boolean(grid.visible, 'visible')
      if (grid.alignment !== undefined) {
        const alignment = String(grid.alignment)
        if (!['MIN', 'MAX', 'CENTER', 'STRETCH'].includes(alignment))
          throw new PluginApiError('invalid_value', `Unsupported layoutGrid alignment ${alignment}`)
        out.alignment = alignment as StoredFigmaLayoutGrid['alignment']
      }
      if (grid.gutterSize !== undefined) out.gutterSize = finite(grid.gutterSize, 'gutterSize', 0, 1e5)
      if (grid.offset !== undefined) out.offset = finite(grid.offset, 'offset', 0, 1e5)
      if (grid.count !== undefined) out.count = Math.round(finite(grid.count, 'count', 0, 64))
      if (grid.color !== undefined) {
        const c = record(grid.color, 'color')
        out.color = {
          r: finite(c.r, 'color.r', 0, 1),
          g: finite(c.g, 'color.g', 0, 1),
          b: finite(c.b, 'color.b', 0, 1),
          a: c.a === undefined ? 0.1 : finite(c.a, 'color.a', 0, 1),
        }
      }
      return out
    })
  }
  function styleView(id: string) {
    const style = styleRecord(id)
    const stored = pluginStoreDirty ? pluginStore : readPluginData(stagedView().document)
    if (!style) {
      const grid = gridStyleGet(stored, id)
      return grid ? legacyGridView(grid, styleDescriptionGet(stored, id) || grid.description) : null
    }
    const description = styleDescriptionGet(stored, style.id)
    if (style.kind === 'grid') return gridStyleView(style.id, style, description, figmaDocumentColorSpace(stagedView().document))
    const text = style.kind === 'text' ? { ...defaultTextStyle(), ...(style.value as TextStyle) } : null
    const family = text ? familyOf(text.fontId) : ''
    const paintList =
      style.kind === 'paint'
        ? Array.isArray(style.value) && style.value.length > 0
          ? toFigmaFills(style.value as Paint[], images, imageUrls, undefined, figmaDocumentColorSpace(stagedView().document))
          : Array.isArray(style.strokes) && style.strokes.length > 0
            ? toFigmaFills(style.strokes.map(s => s.paint), images, imageUrls, undefined, figmaDocumentColorSpace(stagedView().document))
            : []
        : []
    const textMeta = style.kind === 'text' ? textStyleMetaGet(stored, style.id) : undefined
    return {
      id: style.id,
      type: style.kind === 'paint' ? 'PAINT' : style.kind === 'text' ? 'TEXT' : 'EFFECT',
      name: style.name,
      description,
      paints: paintList,
      effects: style.kind === 'effect' && Array.isArray(style.value) ? toFigmaEffects(style.value as Effect[], figmaDocumentColorSpace(stagedView().document)) : [],
      fontName: text ? { family, style: styleName(text.weight) } : null,
      fontSize: text ? resolveTextStyleFontSize(style.id) : 16,
      letterSpacing: text ? { unit: 'PIXELS', value: text.letterSpacing } : null,
      lineHeight: text ? figmaLineHeight(text) : null,
      textCase: text ? toFigmaTextCase(text.textCase) : null,
      textDecoration: textMeta?.textDecoration ?? 'NONE',
      textAlignHorizontal: text ? ({ start: 'LEFT', center: 'CENTER', end: 'RIGHT', justify: 'JUSTIFIED' } as Record<string, string>)[text.align] || 'LEFT' : null,
      textAlignVertical: text ? ({ top: 'TOP', center: 'CENTER', bottom: 'BOTTOM' } as Record<string, string>)[text.verticalAlign || 'top'] || 'TOP' : null,
      textAutoResize: text ? (text.wrap ? 'HEIGHT' : 'WIDTH_AND_HEIGHT') : null,
      paragraphSpacing: text?.paragraphSpacing ?? 0,
      paragraphIndent: text?.paragraphIndent ?? 0,
    }
  }
  function writeStyle(id: string, patch: { name?: string; value?: unknown; strokes?: Stroke[] }) {
    const pending = pendingStyle(id)
    if (pending) {
      if (patch.name !== undefined) pending.name = patch.name
      if (patch.value !== undefined) pending.value = patch.value
      if (patch.strokes !== undefined) pending.strokes = patch.strokes
      markCommandsDirty()
      return
    }
    ensureRoom()
    commands.push({ type: 'styleUpdate', id, ...patch })
    markCommandsDirty()
  }
  function patchStyle(id: string, body: Record<string, unknown>) {
    const current = styleRecord(id)
    if (!current) throw new PluginApiError('not_found', 'Style does not exist')
    if (typeof body.name === 'string') writeStyle(id, { name: shortText(body.name, 'name', 200) })
    if (body.description !== undefined) {
      loadPluginStore()
      styleDescriptionSet(pluginStore, id, shortText(body.description, 'description', 1000))
      pluginStoreDirty = true
      markCommandsDirty()
    }
    if (current.kind === 'grid') {
      if (body.layoutGrids !== undefined) {
        writeStyle(id, { value: figmaLayoutGridsToDocument(validateLayoutGrids(body.layoutGrids), figmaDocumentColorSpace(stagedView().document)) })
      }
      return null
    }
    if (current.kind === 'paint' && body.paints !== undefined) {
      const mapped = mapFills(body.paints, images, figmaDocumentColorSpace(stagedView().document))
      const existingStrokes = Array.isArray(current.strokes) && current.strokes.length > 0 ? current.strokes : null
      writeStyle(id, {
        value: mapped,
        ...(existingStrokes ? {
          strokes: mapped.map((item, index) => {
            const prev = existingStrokes[index]
            return prev
              ? { ...structuredClone(prev), paint: item }
              : { ...blankStroke(existingStrokes[0]?.width ?? 1), paint: item }
          }),
        } : {}),
      })
    }
    if (current.kind === 'effect' && body.effects !== undefined) writeStyle(id, { value: mapEffects(body.effects, figmaDocumentColorSpace(stagedView().document)) })
    if (current.kind === 'text') {
      const text = { ...defaultTextStyle(), ...(typeof current.value === 'object' && current.value ? current.value as TextStyle : {}) }
      let changed = false
      let currentFontSize = resolveTextStyleFontSize(id)
      if (body.fontSize !== undefined) {
        currentFontSize = finite(body.fontSize, 'fontSize', 1, 4096)
        loadPluginStore()
        textStyleMetaSet(pluginStore, id, { fontSize: currentFontSize })
        pluginStoreDirty = true
        markCommandsDirty()
      }
      if (body.textDecoration !== undefined) {
        if (body.textDecoration !== 'NONE' && body.textDecoration !== 'UNDERLINE' && body.textDecoration !== 'STRIKETHROUGH')
          throw new PluginApiError('unsupported_api', `textDecoration ${String(body.textDecoration)} is not available`)
        loadPluginStore()
        textStyleMetaSet(pluginStore, id, { textDecoration: body.textDecoration })
        pluginStoreDirty = true
        markCommandsDirty()
      }
      if (body.fontName !== undefined) {
        const font = record(body.fontName, 'fontName')
        const resolved = requireFont(shortText(font.family, 'fontName.family', 200), shortText(String(font.style ?? 'Regular'), 'fontName.style', 80))
        text.fontId = resolved.fontId
        text.weight = resolved.weight
        changed = true
      }
      if (body.letterSpacing !== undefined) { text.letterSpacing = letterSpacingOf(body.letterSpacing, currentFontSize); changed = true }
      if (body.lineHeight !== undefined) { applyLineHeightStyle(text, body.lineHeight, currentFontSize); changed = true }
      if (body.paragraphSpacing !== undefined) { text.paragraphSpacing = finite(body.paragraphSpacing, 'paragraphSpacing', 0, 10000); changed = true }
      if (body.paragraphIndent !== undefined) { text.paragraphIndent = finite(body.paragraphIndent, 'paragraphIndent', -10000, 10000); changed = true }
      if (body.textCase !== undefined) {
        text.textCase = parseFigmaTextCase(body.textCase)
        changed = true
      }
      if (changed) writeStyle(id, { value: text })
    }
    return null
  }
  function variableKind(value: unknown) {
    const kind = ({ COLOR: 'color', FLOAT: 'number', NUMBER: 'number', BOOLEAN: 'boolean', STRING: 'string' } as Record<string, 'color' | 'number' | 'boolean' | 'string'>)[String(value)]
    if (!kind) throw new PluginApiError('unsupported_api', `Variable type ${String(value)} is not available`)
    return kind
  }
  function variableDefault(kind: 'color' | 'number' | 'boolean' | 'string') {
    if (kind === 'color') return '#000000'
    if (kind === 'number') return 0
    if (kind === 'boolean') return false
    return ''
  }
  function variableValue(value: unknown, kind: 'color' | 'number' | 'boolean' | 'string') {
    if (value && typeof value === 'object' && 'type' in value && value.type === 'VARIABLE_ALIAS') {
      return { alias: shortText('id' in value ? value.id : null, 'alias id', 128) }
    }
    if (kind === 'color') return typeof value === 'string' ? shortText(value, 'color', 256) : figmaColorToDocumentColor(value, figmaDocumentColorSpace(currentDoc()))
    if (kind === 'number') return finite(value, 'value', -1e7, 1e7)
    if (kind === 'boolean') return boolean(value, 'value')
    return shortText(value, 'value', 100_000)
  }
  function collectionModes(id: string) {
    const collections = stagedView().document.designSystem?.collections
    const found = collections && Object.hasOwn(collections, id) ? collections[id] : undefined
    if (!found) throw new PluginApiError('not_found', 'Variable collection does not exist')
    return found.modes
  }
  function variableInfoOf(id: string): { kind: 'color' | 'number' | 'boolean' | 'string'; collectionId: string } {
    const variables = stagedView().document.designSystem?.variables
    const found = variables && Object.hasOwn(variables, id) ? variables[id] : undefined
    if (!found || !exposedVariableKind(found.kind)) throw new PluginApiError('not_found', 'Variable does not exist')
    return { kind: found.kind, collectionId: found.collection }
  }
  const pluginVariableType = { color: 'COLOR', number: 'FLOAT', boolean: 'BOOLEAN', string: 'STRING' } as const
  function exposedVariableKind(kind: string): kind is keyof typeof pluginVariableType {
    return Object.hasOwn(pluginVariableType, kind)
  }
  // FD canonicalizes map keys on reload, so enumeration cannot follow the
  // transient insertion order. Names give meaningful, locale-independent order.
  function compareNamedEntry([leftId, left]: [string, { name: string }], [rightId, right]: [string, { name: string }]) {
    if (left.name !== right.name) return left.name < right.name ? -1 : 1
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0
  }
  function collectionView(id: string) {
    const ds = stagedView().document.designSystem
    const found = ds?.collections && Object.hasOwn(ds.collections, id) ? ds.collections[id] : undefined
    if (!found) return null
    const variableIds = Object.entries(ds?.variables ?? {})
      .filter(([, item]) => item.collection === id && exposedVariableKind(item.kind))
      .sort(compareNamedEntry)
      .map(([vid]) => vid)
    return {
      id,
      name: found.name,
      defaultModeId: found.defaultMode,
      modes: found.modes.map(name => ({ modeId: name, name })),
      variableIds,
    }
  }
  function variableView(id: string, includeValues: boolean) {
    const variables = stagedView().document.designSystem?.variables
    if (!variables || !Object.hasOwn(variables, id)) return null
    const found = variables[id]
    if (!exposedVariableKind(found.kind)) return null
    const resolvedType = pluginVariableType[found.kind]
    const info = {
      id,
      name: found.name,
      description: found.description ?? '',
      scopes: found.scopes ? [...found.scopes] : ['ALL_SCOPES'],
      codeSyntax: found.codeSyntax ? { ...found.codeSyntax } : {},
      collectionId: found.collection,
      resolvedType,
    }
    if (!includeValues) return info
    const valuesByMode = Object.fromEntries(Object.entries(found.values).map(([modeName, value]) => {
      if (typeof value === 'object') return [modeName, { type: 'VARIABLE_ALIAS', id: value.alias }]
      if (found.kind === 'color' && typeof value === 'string') return [modeName, hexToFigmaColor(value, figmaDocumentColorSpace(stagedView().document))]
      return [modeName, value]
    }))
    return { ...info, valuesByMode }
  }
  function variableForConsumer(id: string, nodeId: string) {
    const { document: doc } = stagedView()
    const system = doc.designSystem
    if (!system || !Object.hasOwn(system.variables, id))
      throw new PluginApiError('not_found', 'Variable does not exist')
    if (!Object.hasOwn(doc.nodes, nodeId)) throw new PluginApiError('not_found', 'Consumer node does not exist')
    const variable = system.variables[id]
    if (!exposedVariableKind(variable.kind)) throw new PluginApiError('not_found', 'Variable does not exist')
    // Use one witnessed hierarchy for both page ownership and ancestor
    // modes. A truncated path could silently substitute the default mode.
    const parents = allParents(doc)
    const chain: string[] = []
    const seen = new Set<string>()
    let current: string | undefined = nodeId
    while (current && Object.hasOwn(doc.nodes, current)) {
      if (seen.has(current)) throw new PluginApiError('invalid_value', 'Invalid consumer hierarchy')
      seen.add(current)
      chain.push(current)
      current = parents.get(current)
    }
    const page = doc.pages.find(item => item.id === current)
    if (!page) throw new PluginApiError('not_found', 'Consumer page does not exist')
    const modes: Record<string, string> = { ...system.activeModes, ...page.variableModes }
    chain.reverse()
    for (const currentId of chain) {
      const item = doc.nodes[currentId]
      const root = item.instance?.overrides.$root
      if (root && Object.hasOwn(root, 'variableModes')) {
        Object.assign(modes, root.variableModes as Record<string, string>)
        continue
      }
      if (item.instance) {
        const template = doc.nodes[item.instance.componentId]
        if (template?.variableModes) Object.assign(modes, template.variableModes)
      }
      if (item.variableModes) Object.assign(modes, item.variableModes)
    }
    const resolved = resolveVariableValue(system, id, modes)
    return {
      resolvedType: pluginVariableType[variable.kind],
      value: variable.kind === 'color' && typeof resolved === 'string' ? hexToFigmaColor(resolved, figmaDocumentColorSpace(doc)) : resolved,
    }
  }
  function documentView() {
    const { document: doc, pageId, selection } = stagedView()
    return { id: doc.id, name: doc.name, currentPageId: pageId, selection, documentColorProfile: figmaDocumentColorProfile(doc),
      pages: doc.pages.map(page => ({ id: page.id, name: page.name, childIds: page.children })) }
  }
  function ids(value: unknown, label: string): string[] {
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string'))
      throw new PluginApiError('invalid_value', `${label} must be an array of node ids`)
    return value as string[]
  }

  function nextTimer(repeating: boolean) {
    let next: { id: number; due: number } | null = null
    for (const [id, { due, period }] of timers) {
      if ((period !== null) === repeating && (!next || due < next.due)) next = { id, due }
    }
    return next
  }

  function queueStorage(operation: PluginStorageOperation) {
    let bytes = 256
    if (operation.kind === 'set') {
      if (operation.value.kind === 'json') bytes += new TextEncoder().encode(operation.value.json).byteLength
      if (operation.value.kind === 'bytes') bytes += operation.value.parts.reduce((sum, part) => sum + part.length, 0)
    }
    if (storageJobs.length >= 64 || storageBytes + bytes > 8 * 1024 * 1024)
      throw new PluginApiError('plugin_limit', 'Too much pending clientStorage work')
    const id = ++storageSerial
    storageJobs.push({ id, operation, bytes })
    storageBytes += bytes
    return { storageJob: id }
  }

  function clientStorageOperation(op: string, body: Record<string, unknown>) {
    const native = options.storageRequest
    if (op === 'clientStorageKeys') return native ? queueStorage({ kind: 'keys' }) : clientStorageKeys(storage, storageScope)
    const name = storageKey(body.key)
    if (op === 'clientStorageGet') return native
      ? queueStorage({ kind: 'get', key: encodedStorageKey(name) }) : clientStorageGet(storage, storageScope, name)
    if (op === 'clientStorageDelete') {
      if (native) {
        storageWriter.cancel(name)
        return queueStorage({ kind: 'delete', key: encodedStorageKey(name) })
      }
      clientStorageDelete(storage, storageScope, name)
      return null
    }
    let write: string | ClientStorageWrite
    if (body.kind === 'undefined') write = { kind: 'undefined' }
    else if (body.kind === 'bytes') {
      if (typeof body.part !== 'number' || typeof body.parts !== 'number' || typeof body.rawBytes !== 'number')
        throw new PluginApiError('invalid_value', 'clientStorage bytes are incomplete')
      write = { kind: 'bytes', part: body.part, parts: body.parts, rawBytes: body.rawBytes, base64: shortText(body.base64, 'clientStorage', 200_000) }
    } else {
      if (typeof body.json !== 'string') throw new PluginApiError('invalid_value', 'clientStorage value must be JSON')
      write = body.json
    }
    if (native) {
      const value = storageWriter.prepare(name, write)
      return value ? queueStorage({ kind: 'set', key: encodedStorageKey(name), value }) : null
    }
    clientStorageSet(storage, storageScope, name, write)
    return null
  }

  /** The selected node for a generate event, or null when nothing is selected. */
  function currentCodegenTarget(): PluginCodegenTarget | null {
    if (mode !== 'codegen') return null
    const nodeId = editor.state.selection[0]
    if (!nodeId || !nodeView(nodeId)) return null
    return {
      nodeId,
      language: codegenLanguage,
      preferences: currentCodegenPreferences(),
    }
  }

  return {
    notifications, logs,
    get ui() { return ui }, get uiShown() { return uiShown }, get listening() { return listeners.size > 0 || codegenListening }, get applying() { return applying > 0 },
    watches: (type: PluginEditorEvent | 'drop' | 'run') => type === 'run' ? runListening : listeners.has(type),
    get launchMode() { return mode }, listensToRun: () => runListening,
    get codegenOutputs() { return codegenOutputs },
    takeCodegenRefresh() { const wanted = codegenRefresh; codegenRefresh = false; return wanted },
    codegenTarget: currentCodegenTarget,
    get codegenUnitOption() { return codegenUnit },
    get codegenUnit() { return currentCodegenPreferences().unit },
    chooseCodegenUnit(unit: PluginCodegenUnit) {
      if (!codegenUnit || (unit !== 'PIXEL' && unit !== 'SCALED'))
        throw new PluginApiError('invalid_value', 'This codegen unit is not available')
      useScaledUnit = unit === 'SCALED'
    },
    get closed() { return closed }, get closeMessage() { return closeMessage }, get flushes() { return flushes },     get pluginId() { return pluginId },
    flush,
    /** The guest finished without calling closePlugin; release the run as a normal close. */
    complete() {
      if (closed) return
      closed = true
      closeMessage = ''
      draft = null
      laidOutDraft = null
      draftNeedsLayout = false
      turnRollbackTail = undefined
      undoGroupTail = undefined
      timers.clear()
      options.hooks?.onClose?.('')
    },
    /** Drop the queued turn after a failed run. Already flushed history stays. */
    abandonTurn() {
      commands.splice(0)
      draft = null
      laidOutDraft = null
      draftNeedsLayout = false
      const droppedFonts = [...pendingFonts.keys()]
      pendingFonts.clear()
      dropPendingFontState(droppedFonts)
      if (turnRollbackTail) editor.rollbackCommittedEdit(turnRollbackTail)
      turnRollbackTail = undefined
      undoGroupTail = undefined
      pendingNotifications.length = 0
      pendingExpanded.clear()
      flushedGroupPrecompensated.clear()
      syncSelfLockedIds(false)
      pluginStoreDirty = false
      workingPreview.clear()
      markCommandsDirty()
      timers.clear()
      storageJobs.splice(0)
      storageBytes = 0
      storageWriter.clear()
    },
    hasStorageJobs: () => storageJobs.length > 0,
    takeStorageJob() {
      const job = storageJobs.shift()
      if (job) storageBytes -= job.bytes
      return job
    },
    async performStorage(operation: PluginStorageOperation) {
      if (!options.storageRequest) throw new PluginApiError('storage_failed', 'Client storage is unavailable')
      return pluginStorageResult(operation, await options.storageRequest(operation))
    },
    assertCurrent: failIfReplaced,
    hasTimers: () => nextTimer(false) !== null,
    nextTimer: () => nextTimer(false),
    nextInterval: () => nextTimer(true),
    advanceInterval(id: number) {
      const timer = timers.get(id)
      if (!timer || timer.period === null || timer.due > performance.now()) return false
      failIfReplaced()
      if (++intervalCallbacks > PLUGIN_LIMITS.intervalCallbacksPerRun)
        throw new PluginApiError('plugin_limit', 'Plugin intervals exceeded the callback limit')
      timer.due = performance.now() + timer.period
      return true
    },
    consumeTimer: (id: number) => timers.delete(id),
    hasNetwork: () => networkJobs.length > 0,
    takeNetwork: () => networkJobs.shift() ?? null,
    hasFontJobs: () => fontJobs.length > 0,
    takeFontJobs: () => fontJobs.shift() ?? null,
    hasFontCatalogJobs: () => fontCatalogJobs.length > 0,
    takeFontCatalogJob: () => fontCatalogJobs.shift() ?? null,
    availableFonts: (systemFaces: readonly PluginSystemFontFace[] | null) => availableFontEntries(families(), systemFaces),
    hasExportJobs: () => exportJobs.length > 0,
    takeExportJobs: () => exportJobs.shift() ?? null,
    hasPromptJobs: () => promptJobs.length > 0,
    takePromptJob: () => promptJobs.shift() ?? null,
    hasSuspendedPrompt: () => suspendedPrompt !== null,
    takeSuspendedPrompt: () => {
      const request = suspendedPrompt
      suspendedPrompt = null
      return request
    },
    limits: hostLimits, beginParameterSuggestion() { calls = 0 },
    base64EncodeBytes(bytes: Uint8Array): string {
      assertCallable()
      if (bytes.byteLength > hostLimits.base64Bytes) throw new PluginApiError('plugin_limit', 'base64Encode input is too large')
      return encodePluginBase64(bytes)
    },
    base64DecodeText(text: string): Uint8Array {
      assertCallable()
      if (text.length > hostLimits.base64Chars) throw new PluginApiError('plugin_limit', 'base64Decode input is too large')
      return decodePluginBase64(text)
    },
    createImageBytes(bytes: Uint8Array): string {
      enterHostCall('imageCreate')
      if (!bytes.length) throw new PluginApiError('invalid_value', 'createImage expects image bytes')
      if (bytes.length > hostLimits.imageBytes) throw new PluginApiError('plugin_limit', `Plugin images are limited to ${Math.round(hostLimits.imageBytes / 1024)} KiB`)
      return admitImageBytes(bytes, encodePluginBase64(bytes))
    },
    matchSystemFont,
    reuseImportedSystemFont,
    hasDocumentFamily: (family: string) => resolveFamilyDoc(family) !== null,
    importSystemFont,
    captureRasterExport,
    call(op: string, payload: unknown): unknown {
      enterHostCall(op)
      const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
      if (op === 'sketchFormatDate') {
        if (!formatSketchDate) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        return formatSketchDate(body)
      }
      const sketch = sketchHost.handle(op, body)
      if (sketch.handled) return sketch.value
      if (op === 'sketchSessionVariableGet' || op === 'sketchSessionVariableSet' || op === 'sketchSessionVariableDelete')
        return handleSketchSessionVariable(editor, storageScope, op, body, options.sketchCompatibility === true)
      if (op === 'readReactions') {
        const id = shortText(body.id, 'id', 80)
        const doc = stagedView().document
        if (!doc.nodes[id]) throw new PluginApiError('not_found', 'Node does not exist')
        // Figma exposes reactions on every scene node; a node without authored
        // interactions has an empty list, not a missing property.
        return readNavigationReactions(doc.prototype?.interactions[id] ?? [])
      }
      const textHost = handleFigmaTextHostOp(op, body, {
        stagedDocument: () => stagedView().document,
        textHelpers: textSegmentHelpers,
        ensureRoom,
        queueTextResult,
        requireFont,
        mapRangeFills: value => mapFills(value, images, figmaDocumentColorSpace(currentDoc())),
        lineHeightOf,
        letterSpacingOf,
        applyStyleId: (id, field, styleId) => applyNodeStyleId(id, field, styleId),
      })
      if (textHost.handled) return textHost.value
      if (op === 'log') {
        const message = String(body.message ?? '').slice(0, PLUGIN_LIMITS.logChars)
        if (logs.length < PLUGIN_LIMITS.logLines) logs.push(message)
        return null
      }
      if (op === 'logClear') {
        logs.length = 0
        return null
      }
      if (op === 'timerSchedule') {
        failIfReplaced()
        const delay = finite(body.delay, 'Timer delay', 0, PLUGIN_LIMITS.timerDelayMs)
        if (timers.size >= PLUGIN_LIMITS.pendingTimers) throw new PluginApiError('plugin_limit', 'Too many pending plugin timers')
        const id = ++timerSerial
        const period = body.repeat === true ? Math.max(delay, PLUGIN_LIMITS.minIntervalMs) : null
        timers.set(id, { due: performance.now() + (period ?? delay), period })
        return id
      }
      if (op === 'timerCancel') {
        if (typeof body.id === 'number') timers.delete(body.id)
        return null
      }
      if (op === 'notify') {
        const message = shortText(body.message ?? '', 'notify', PLUGIN_LIMITS.notifyChars)
        if (options.sketchCompatibility) {
          // Defer Sketch command notifications until the turn commits so a
          // later failure/rollback never shows a premature success toast (#4565).
          pendingNotifications.push(message)
        } else {
          notifications.push(message)
          editor.notify(message)
          options.hooks?.onNotify?.(message)
        }
        return null
      }
      if (op === 'close') {
        commitUndo()
        closed = true
        timers.clear()
        closeMessage = shortText(body.message ?? '', 'closePlugin', PLUGIN_LIMITS.notifyChars)
        options.hooks?.onClose?.(closeMessage)
        throw new PluginClosed(closeMessage)
      }
      if (op === 'meta') return {
        pluginId, command: options.command ?? null, editorType: pluginEditorType(mode), mode, fileKey: options.fileKey ?? null,
        currentUser: LOCAL_USER, permissions, parameters, locale: options.locale ?? 'en-US',
        ...(options.sketchCompatibility ? { sketchCompatibility: true } : {}),
        ...(options.sketchActionContext ? { actionContext: options.sketchActionContext } : {}),
        ...(options.sketchSelection ? { sketchSelection: options.sketchSelection } : {}),
        limits: {
          imageBytes: hostLimits.imageBytes,
          exportBase64Chars: hostLimits.exportBase64Chars,
          base64Bytes: hostLimits.base64Bytes,
          base64Chars: hostLimits.base64Chars,
          findNodes: hostLimits.findNodes,
        },
      }
      if (op === 'listen') {
        const type = body.type
        if (type === 'run') {
          runListening = body.active !== false
          return null
        }
        if (type === 'codegen') {
          codegenListening = body.active !== false
          return null
        }
        if (type === 'drop' && (mode !== 'default' || options.sketchCompatibility))
          throw new PluginApiError('unsupported_api', 'PNG drop listeners are available to Figma design plugins only')
        if (type !== 'drop' && type !== 'documentchange' && type !== 'currentpagechange' && type !== 'selectionchange')
          throw type === 'textreview' ? textReviewUnavailable() : new PluginApiError('invalid_value', 'Unknown plugin editor event')
        if (body.active === false) listeners.delete(type)
        else listeners.add(type)
        return null
      }
      if (op === 'codegenPreferences') return currentCodegenPreferences()
      if (op === 'codegenTarget') {
        if (mode !== 'codegen') throw new PluginApiError('unsupported_codegen', 'Codegen events only run in codegen mode')
        return currentCodegenTarget()
      }
      if (op === 'codegenResult') {
        if (mode !== 'codegen') throw new PluginApiError('unsupported_codegen', 'Codegen events only run in codegen mode')
        const error = body.error === undefined ? undefined : shortText(body.error, 'codegen error', 500)
        const raw = body.sections
        let sections: PluginCodegenSection[] = []
        if (!error) {
          if (!Array.isArray(raw) || raw.length > PLUGIN_LIMITS.codegenSections)
            throw new PluginApiError('invalid_value', `A generate handler must return at most ${PLUGIN_LIMITS.codegenSections} sections`)
          sections = raw.map(item => {
            const section = record(item, 'codegen section')
            const language = shortText(section.language, 'codegen section language', 80)
            const code = typeof section.code === 'string' ? section.code : ''
            if (code.length > PLUGIN_LIMITS.codegenCodeChars)
              throw new PluginApiError('plugin_limit', 'A codegen section is too long')
            const title = section.title === undefined ? undefined : shortText(section.title, 'codegen section title', 80)
            return { language, code, ...(title === undefined ? {} : { title }) }
          })
        }
        const output: PluginCodegenOutput = error ? { sections, error } : { sections }
        codegenOutputs.splice(0, codegenOutputs.length, output)
        options.hooks?.onCodegen?.(output)
        return null
      }
      if (op === 'codegenRefresh') {
        if (mode !== 'codegen') throw new PluginApiError('unsupported_codegen', 'Codegen events only run in codegen mode')
        codegenRefresh = true
        return null
      }
      if (op === 'commitUndo') { commitUndo(); return null }
      if (op === 'showUI') {
        const html = typeof body.html === 'string' ? body.html : options.uiHtml
        if (!html) throw new PluginApiError('missing_ui', 'showUI needs HTML or a manifest ui file')
        const uiBytes = new TextEncoder().encode(html).byteLength
        if (uiBytes > PLUGIN_LIMITS.uiBytes)
          throw new PluginApiError('plugin_too_large', `Plugin UI is too large (${uiBytes} bytes; the local plugin UI panel limit is ${PLUGIN_LIMITS.uiBytes} bytes)`)
        const visible = body.visible === undefined ? true : boolean(body.visible, 'visible')
        const themeColors = body.themeColors === undefined ? false : boolean(body.themeColors, 'themeColors')
        publishUi({
          html,
          title: body.title === undefined ? pluginName : shortText(body.title, 'title', 80),
          visible,
          ...(themeColors ? { themeColors: true } : {}),
          width: clampSize(finite(body.width ?? ui?.width ?? 300, 'width', 1, 10000), 80, 800),
          height: panelHeight(body.height ?? ui?.height ?? 200),
        })
        return null
      }
      if (op === 'uiResize' || op === 'uiShow' || op === 'uiHide' || op === 'uiClose') {
        if (!ui) throw new PluginApiError('missing_ui', 'showUI has not been called')
        const next = { ...ui }
        if (op === 'uiResize') {
          next.height = panelHeight(body.height)
          // Legacy plugins use resize(0, 0) to collapse a panel without closing it.
          next.width = clampSize(finite(body.width, 'width', next.height === 0 ? 0 : 1, 10000), 80, 800)
        } else {
          next.visible = op === 'uiShow'
          if (op === 'uiClose') next.closed = true
          else delete next.closed
        }
        publishUi(next)
        return null
      }
      if (op === 'postMessage') { options.hooks?.onPostMessage?.(unpackHostBinaryMessage(body.message)); return null }
      if (op === 'viewportRead') {
        const center = worldCenter()
        const zoom = camera().zoom
        const vp = viewportSize()
        return {
          zoom,
          center,
          bounds: {
            x: center.x - vp.width / (2 * zoom),
            y: center.y - vp.height / (2 * zoom),
            width: vp.width / zoom,
            height: vp.height / zoom,
          },
        }
      }
      if (op === 'viewportZoom') {
        const zoom = finite(body.zoom, 'zoom', 0.02, 256)
        const center = worldCenter()
        const vp = viewportSize()
        editor.set({ view: { x: vp.width / 2 - center.x * zoom, y: vp.height / 2 - center.y * zoom, zoom } })
        return null
      }
      if (op === 'sketchCanvasZoom') {
        if (!options.sketchCompatibility) {
          throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        }
        const zoom = finite(body.zoom, 'zoom', 0.01, 256)
        const center = worldCenter()
        const vp = viewportSize()
        editor.set({ view: { x: vp.width / 2 - center.x * zoom, y: vp.height / 2 - center.y * zoom, zoom } })
        return null
      }
      if (op === 'viewportCenter') {
        const x = finite(body.x, 'center.x', -1e7, 1e7)
        const y = finite(body.y, 'center.y', -1e7, 1e7)
        const zoom = camera().zoom || 1
        const vp = viewportSize()
        editor.set({ view: { x: vp.width / 2 - x * zoom, y: vp.height / 2 - y * zoom, zoom } })
        return null
      }
      if (op === 'viewportReveal') {
        flushQueued()
        const targetIds = ids(body.ids, 'scrollAndZoomIntoView')
        const boxes = targetIds
          .map(nodeId => {
            const target = currentDoc().nodes[nodeId]
            return target ? absoluteBox(nodeId, target, currentDoc()) : null
          })
          .filter((box): box is NonNullable<typeof box> => !!box)
        if (boxes.length) {
          const fitted = fitBounds(unionBounds(boxes), viewportSize(), { padding: 48, maxZoom: 256 })
          editor.set({ view: fitted })
        }
        editor.requestReveal(targetIds)
        return null
      }
      if (op === 'promptInputBegin' || op === 'promptInputSync') {
        if (op === 'promptInputSync' && !options.sketchCompatibility) {
          throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        }
        if (!options.onPromptInput) {
          throw new PluginApiError('ui_input_unavailable', 'Interactive input prompt is not available in this host')
        }
        const message = shortText(body.message ?? '', 'message', 500)
        const opts = body.options && typeof body.options === 'object' ? body.options as Record<string, unknown> : {}
        const request: PluginPromptRequest = {
          message,
          ...(typeof opts.initialValue === 'string' ? { initialValue: opts.initialValue.slice(0, 2000) } : {}),
          ...(opts.type === 'selection' ? { type: 'selection' as const } : { type: 'string' as const }),
          ...(Array.isArray(opts.possibleValues)
            ? { possibleValues: opts.possibleValues.slice(0, 100).map(v => String(v)) }
            : {}),
        }
        if (op === 'promptInputSync') {
          if (promptReplayCursor < resolvedPrompts.length) {
            const outcome = resolvedPrompts[promptReplayCursor]
            promptReplayCursor += 1
            return { resolved: true, outcome }
          }
          if (flushes === 0 && !irreversibleSideEffect && resolvedPrompts.length < 16) {
            suspendedPrompt = request
            throw new PluginPromptSuspend()
          }
          return { resolved: false, fallbackAsync: true }
        }
        promptJobSerial += 1
        const id = `prompt-${promptJobSerial}`
        promptJobs.push({ id, request })
        return { pending: id }
      }
      if (op === 'clientStorageGet' || op === 'clientStorageKeys' || op === 'clientStorageSet' || op === 'clientStorageDelete')
        return clientStorageOperation(op, body)
      if (op === 'pluginDataGet' || op === 'pluginDataKeys' || op === 'pluginDataSet' || op === 'sharedPluginDataGet' || op === 'sharedPluginDataKeys' || op === 'sharedPluginDataSet') {
        const scope = body.scope === 'paintStyle' && op.startsWith('pluginData') ? 'paintStyle' : dataScope(body.scope)
        const id = shortText(body.id, 'id', 80)
        if (scope === 'paintStyle') {
          const styles = stagedView().document.designSystem?.styles ?? {}
          if (!Object.hasOwn(styles, id) || styles[id].kind !== 'paint')
            throw new PluginApiError('not_found', 'Paint style does not exist')
        } else assertDataTarget(scope, id)
        if (op === 'pluginDataSet' || op === 'sharedPluginDataSet') {
          loadPluginStore()
          if (op === 'pluginDataSet') pluginDataSet(pluginStore, scope, id, pluginId, body.key, body.value)
          else sharedPluginDataSet(pluginStore, scope, id, body.namespace, body.key, body.value)
          pluginStoreDirty = true
          markCommandsDirty()
          return null
        }
        const stored = pluginStoreDirty ? pluginStore : readPluginData(currentDoc())
        if (op === 'pluginDataGet') return pluginDataGet(stored, scope, id, pluginId, body.key)
        if (op === 'pluginDataKeys') return pluginDataKeys(stored, scope, id, pluginId)
        if (op === 'sharedPluginDataGet') return sharedPluginDataGet(stored, scope, id, body.namespace, body.key)
        return sharedPluginDataKeys(stored, scope, id, body.namespace)
      }
      if (op === 'annotationsRead') {
        flushQueued()
        const id = shortText(body.id, 'id', 80)
        assertDataTarget('node', id)
        return (currentDoc().reviews ?? [])
          .filter(r => r.kind === 'annotation' && r.nodeId === id)
          .map(r => {
            const label = r.messages.map(m => m.text).join('\n\n')
            return {
              label,
              labelMarkdown: label,
              ...(r.category ? { categoryId: typeof r.category === 'string' ? r.category : r.category.id } : {}),
              properties: (r.properties ?? r.pinnedProperties ?? []).map(type => ({ type })),
            }
          })
      }
      if (op === 'annotationsWrite') {
        requireDesignWrite('Node annotations are read-only in Inspect and Codegen. To add annotations, use a Design-mode plugin with edit access.')
        flushQueued()
        const id = shortText(body.id, 'id', 80)
        assertDataTarget('node', id)
        if (!Array.isArray(body.annotations) || body.annotations.length > 100)
          throw new PluginApiError('invalid_value', 'annotations must be an array of at most 100 items')
        const doc = currentDoc()
        const parentMap = allParents(doc)
        let pageId: string | undefined = parentMap.get(id)
        while (pageId && doc.nodes[pageId]) pageId = parentMap.get(pageId)
        if (!pageId || !doc.pages.some(p => p.id === pageId)) pageId = editor.state.page
        const categories = new Map((doc.designSystem?.annotationCategories ?? []).map(c => [c.id, c]))
        const created = body.annotations.map((item: any) => {
          if (!item || typeof item !== 'object') throw new PluginApiError('invalid_value', 'annotation must be an object')
          const raw = typeof item.labelMarkdown === 'string' && item.labelMarkdown.trim()
            ? item.labelMarkdown
            : typeof item.label === 'string' ? item.label : ''
          const text = raw.trim()
          if (!text || text.length > 10000) throw new PluginApiError('invalid_value', 'annotation label is required')
          const category = typeof item.categoryId === 'string' ? categories.get(item.categoryId) : undefined
          const properties = Array.isArray(item.properties)
            ? item.properties
                .map((p: any) => typeof p === 'string' ? p.trim() : typeof p?.type === 'string' ? p.type.trim() : '')
                .filter((p: string) => p.length > 0 && p.length <= 128)
                .slice(0, 64)
            : []
          return {
            id: uid(),
            pageId: pageId!,
            nodeId: id,
            position: { x: 0, y: 0 },
            kind: 'annotation' as const,
            resolved: false,
            messages: [{ id: uid(), author: 'Plugin', text, createdAt: Date.now() }],
            ...(category ? { category } : {}),
            ...(properties.length ? { properties } : {}),
          }
        })
        const result = changeDocument('插件更新标注', draft => {
          if (created.length && draft.schemaVersion < 10) draft.schemaVersion = 10
          const kept = (draft.reviews ?? []).filter(r => !(r.kind === 'annotation' && r.nodeId === id))
          draft.reviews = [...kept, ...created]
        })
        if (result.status === 'rejected') throw new PluginApiError('invalid_value', 'Failed to update annotations')
        return null
      }
      if (op === 'annotationCategoriesGet') {
        flushQueued()
        return (currentDoc().designSystem?.annotationCategories ?? []).map(c => ({ ...c, isPreset: false }))
      }
      if (op === 'annotationCategoryGet') {
        flushQueued()
        const id = shortText(body.id, 'id', 128)
        const found = (currentDoc().designSystem?.annotationCategories ?? []).find(c => c.id === id)
        return found ? { ...found, isPreset: false } : null
      }
      if (op === 'annotationCategoryAdd') {
        requireDesignWrite()
        flushQueued()
        const input = body.category as { label?: unknown; color?: unknown } | undefined
        if (!input || typeof input !== 'object') throw new PluginApiError('invalid_value', 'annotation category must be an object')
        const label = typeof input.label === 'string' ? input.label.trim() : ''
        const color = typeof input.color === 'string' ? input.color.trim() : ''
        if (!label || label.length > 200 || !color || color.length > 64)
          throw new PluginApiError('invalid_value', 'annotation category requires valid label and color')
        const created = { id: uid(), label, color }
        const result = changeDocument('添加标注分类', draft => {
          if (draft.schemaVersion < 10) draft.schemaVersion = 10
          draft.designSystem ??= emptySystem()
          const list = draft.designSystem.annotationCategories ??= []
          if (list.length >= 200) throw new Error('Too many annotation categories')
          list.push(created)
        })
        if (result.status === 'rejected') throw new PluginApiError('invalid_value', 'Failed to add annotation category')
        return { ...created, isPreset: false }
      }
      if (op === 'relaunchDataGet' || op === 'relaunchDataSet') {
        const scope = dataScope(body.scope)
        const id = shortText(body.id, 'id', 80)
        assertDataTarget(scope, id)
        if (op === 'relaunchDataSet') {
          loadPluginStore()
          relaunchDataSet(pluginStore, scope, id, pluginId, body.data)
          pluginStoreDirty = true
          markCommandsDirty()
          return null
        }
        const stored = pluginStoreDirty ? pluginStore : readPluginData(currentDoc())
        return relaunchDataGet(stored, scope, id, pluginId)
      }
      if (op === 'readPageBackgrounds') {
        const id = shortText(body.id, 'id', 80)
        const { document } = stagedView()
        const page = document.pages.find(candidate => candidate.id === id)
        if (!page) throw new PluginApiError('not_found', 'Page does not exist')
        const target = figmaDocumentColorSpace(document)
        const settings = document.colorManagement
        const background = page.background.trim()
        if (!settings || !/^color\(\s*rec2020\s/.test(background)) {
          const { r, g, b, a = 1 } = hexToFigmaColor(page.background, target)
          return [{ type: 'SOLID', color: { r, g, b }, opacity: a, visible: true, blendMode: 'NORMAL' }]
        }
        const [r, g, b, a] = color_project_bounded_sdr(
          background,
          JSON.stringify(settings),
          target,
        )
        return [{ type: 'SOLID', color: { r, g, b }, opacity: a, visible: true, blendMode: 'NORMAL' }]
      }
      if (op === 'readDocument') { return documentView() }
      if (op === 'readNode') {
        const id = shortText(body.id, 'id', 80)
        const doc = documentView()
        const page = doc.pages.find(item => item.id === id)
        if (page) return { type: 'PAGE', id: page.id, name: page.name, childIds: page.childIds }
        return nodeView(id)
      }
      if (op === 'readNodeCss') {
        const id = shortText(body.id, 'id', 80)
        const { document } = stagedView()
        const node = document.nodes[id]
        const { pageId } = findParentInDoc(document, id)
        if (!node || !pageId) throw new PluginApiError('not_found', 'Node does not exist')
        return nodeInspectorCss(document, pageId, id)
      }
      if (op === 'readVectorNetwork' || op === 'readVectorPaths') {
        const id = shortText(body.id, 'id', 80)
        const node = stagedView().document.nodes[id]
        if (!node) throw new PluginApiError('not_found', 'Node does not exist')
        return op === 'readVectorPaths' ? readVectorPaths(node) : readVectorNetwork(node)
      }
      if (op === 'isVectorNode') return isVectorNode(shortText(body.id, 'id', 80))
      if (op === 'writeVectorNetwork' || op === 'writeVectorPaths') {
        requireDesignWrite()
        const id = shortText(body.id, 'id', 80)
        assertDataTarget('node', id)
        const target = stagedView().document.nodes[id]
        if (!isVectorNode(id) || target?.connector || target?.vectorBrush)
          throw new PluginApiError('unsupported_api', 'Vector network writes require a directly editable vector')
        const fitted = op === 'writeVectorPaths' ? fitVectorPaths(body.paths) : fitVectorNetwork(body.network)
        if (hasMove(id)) flushQueued()
        ensureRoom()
        const command: Command = { type: 'vectorNetwork', id, ...fitted }
        const candidate = op === 'writeVectorPaths' ? cloneWorking(workingForValidation(id)) : null
        if (candidate && fitted.box) {
          const { x, y, width, height } = fitted.box
          candidate.transform = multiply(candidate.transform, translate(x, y))
          candidate.width = Math.max(1e-6, width)
          candidate.height = Math.max(1e-6, height)
        }
        commands.push(command)
        markCommandsDirty()
        if (candidate) {
          try { stagedView() }
          catch (error) {
            commands.pop()
            markCommandsDirty()
            throw error
          }
          workingPreview.set(id, candidate)
        } else flushQueued()
        return null
      }
      if (op === 'children') {
        const id = shortText(body.id, 'id', 80)
        const { document } = stagedView()
        const page = document.pages.find(item => item.id === id)
        if (page) return { ids: page.children }
        const node = document.nodes[id]
        if (!node) return { ids: [] }
        // For text and image-backed nodes keep the full node view's font and
        // image-admission behavior. Structural reads of ordinary nodes need
        // only the current staged child IDs, in their existing order.
        if (!Object.hasOwn(document.nodes, id) || node.kind === 'text' ||
            node.fills.some(fill => fill.kind === 'image') ||
            node.strokes.some(stroke => stroke.paint.kind === 'image')) {
          return { ids: nodeView(id)?.childIds ?? [] }
        }
        return { ids: node.children ?? [] }
      }
      if (op === 'fonts') {
        if (!systemFonts) return availableFontEntries(families(), null)
        if (fontCatalogJobs.length >= PLUGIN_LIMITS.pendingFontCatalogJobs)
          throw new PluginApiError('plugin_limit', 'Too many pending font catalog requests')
        fontCatalogJobSerial += 1
        const id = `font-catalog-${fontCatalogJobSerial}`
        fontCatalogJobs.push({ id })
        return { pending: id }
      }
      if (op === 'getSelectionColors') {
        const { document: doc, selection } = stagedView()
        const colorSpace = figmaDocumentColorSpace(doc)
        const docStyles = doc.designSystem?.styles ?? {}
        const visited = new Set<string>()
        const paintKeys = new Set<string>()
        const paints: unknown[] = []
        const styleIds: string[] = []
        const seenStyles = new Set<string>()
        const stack = [...selection].reverse()
        let examined = 0
        while (stack.length > 0) {
          const nodeId = stack.pop()!
          if (visited.has(nodeId)) continue
          const node = doc.nodes[nodeId]
          if (!node) continue
          visited.add(nodeId)
          examined += 1
          if (examined > hostLimits.findNodes) return null
          const fillStyleId = node.styleRefs?.fills
          if (fillStyleId && Object.hasOwn(docStyles, fillStyleId) && docStyles[fillStyleId].kind === 'paint') {
            if (!seenStyles.has(fillStyleId)) {
              seenStyles.add(fillStyleId)
              styleIds.push(fillStyleId)
            }
          } else if (node.fills.length) {
            const visibleFills = node.fills.filter(item => item.visible !== false)
            for (const mapped of toFigmaFills(visibleFills, images, imageUrls, undefined, colorSpace)) {
              const key = JSON.stringify(mapped)
              if (!paintKeys.has(key)) {
                paintKeys.add(key)
                paints.push(mapped)
              }
            }
          }
          const strokeStyleId = node.styleRefs?.strokes
          if (strokeStyleId && Object.hasOwn(docStyles, strokeStyleId) && docStyles[strokeStyleId].kind === 'paint') {
            if (!seenStyles.has(strokeStyleId)) {
              seenStyles.add(strokeStyleId)
              styleIds.push(strokeStyleId)
            }
          } else if (node.strokes.length) {
            const visibleStrokes = node.strokes.filter(item => item.paint.visible !== false).map(item => item.paint)
            for (const mapped of toFigmaFills(visibleStrokes, images, imageUrls, undefined, colorSpace)) {
              const key = JSON.stringify(mapped)
              if (!paintKeys.has(key)) {
                paintKeys.add(key)
                paints.push(mapped)
              }
            }
          }
          for (let i = node.children.length - 1; i >= 0; i--) {
            stack.push(node.children[i])
          }
        }
        return { paints, styleIds }
      }
      if (op === 'loadFont') {
        const family = shortText(body.family, 'family', 200)
        const style = shortText(body.style ?? 'Regular', 'style', 80)
        const parsed = parseFontStyle(style)
        if (!parsed) throw new PluginApiError('font_unavailable', `Font style ${style} is not available`)
        if (family.trim().toLowerCase() === 'noto sans sc' || exactAliasFor(family, parsed.weight, parsed.italic)) {
          return { loaded: true }
        }
        if (systemFonts) {
          fontJobSerial += 1
          const id = `font-${fontJobSerial}`
          fontJobs.push({ id, family, style })
          return { pending: id }
        }
        if (resolveFamilyDoc(family)) return { loaded: true }
        throw new PluginApiError('font_unavailable', `Font ${family} is not loaded in this document`)
      }
      if (op === 'sketchSectionAttach') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Sketch Section requires a Sketch plugin bundle')
        requireDesignWrite()
        const parentId = shortText(body.parentId, 'parentId', 80)
        const name = shortText(body.name, 'name', 200)
        if (!Array.isArray(body.layerIds) || body.layerIds.length > PLUGIN_LIMITS.batchOps)
          throw new PluginApiError('invalid_value', 'Section layers must be a bounded list')
        const ids = body.layerIds.map(value => shortText(value, 'layerId', 80))
        const chosen = new Set(ids)
        if (chosen.size !== ids.length || chosen.has(parentId))
          throw new PluginApiError('invalid_value', 'Section layers must be distinct and exclude the parent')
        if (compile(commands, currentPageId()).length + Number(pluginStoreDirty) + (ids.length ? 2 : 1) > PLUGIN_LIMITS.batchOps)
          throw new PluginApiError('plugin_limit', 'Section attachment exceeds the atomic plugin batch budget')

        const { document } = stagedView()
        const parents = allParents(document)
        const parentNode = document.nodes[parentId]
        if (!document.pages.some(page => page.id === parentId) && parentNode?.kind !== 'section')
          throw new PluginApiError('invalid_value', 'Section parent must be an attached Page or Section')
        // No implicit writes through a locked or active auto-layout ancestor.
        const checkAncestry = (id: string, rejectSelected: boolean) => {
          for (let cur: string | undefined = id; cur; cur = parents.get(cur)) {
            const node = document.nodes[cur]
            if (node?.locked) throw new PluginApiError('invalid_value', 'Section attachment cannot move a locked layer')
            if (node?.layout) throw new PluginApiError('unsupported_api', 'Section attachment does not support auto-layout ancestry')
            const ancestor = parents.get(cur)
            if (rejectSelected && ancestor && chosen.has(ancestor))
              throw new PluginApiError('invalid_value', 'Section layers cannot contain another selected layer or the target')
          }
        }
        checkAncestry(parentId, true)
        const parentWorld = parentNode ? worldMatrix(document, parentId, parents) : translate(0, 0)
        const toParent = inverse(parentWorld)
        const expectedWorld = new Map<string, Matrix>()
        const points = ids.flatMap(id => {
          const node = document.nodes[id]
          if (!node) throw new PluginApiError('not_found', 'Section layer does not exist')
          checkAncestry(id, true)
          const world = worldMatrix(document, id, parents)
          expectedWorld.set(id, world)
          const local = multiply(toParent, world)
          return boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(local, point))
        })
        const box = points.length ? bounds(points) : { x: 0, y: 0, width: 100, height: 100 }
        if (Object.values(box).some(value => !Number.isFinite(value)))
          throw new PluginApiError('invalid_value', 'Section bounds must be finite')
        box.width = Math.max(0.01, box.width)
        box.height = Math.max(0.01, box.height)
        const toSection = inverse(multiply(parentWorld, translate(box.x, box.y)))
        const childTransforms = new Map(ids.map(id => [id, multiply(toSection, expectedWorld.get(id)!)]))
        const id = crypto.randomUUID()
        commands.push({ type: 'sketchSection', id, parentId, name, box, childTransforms })
        markCommandsDirty()
        let next: DesignDocument
        try {
          next = stagedView().document
          const afterParents = allParents(next)
          if (next.nodes[id]?.kind !== 'section' || afterParents.get(id) !== parentId)
            throw new PluginApiError('plugin_failed', 'The Section could not be attached to its target')
          for (const childId of ids) {
            const before = expectedWorld.get(childId)!
            const after = worldMatrix(next, childId, afterParents)
            if (afterParents.get(childId) !== id || after.some((value, i) =>
              !Number.isFinite(value) || !Number.isFinite(before[i]) || Math.abs(value - before[i]) > 1e-7 + Math.abs(before[i]) * 1e-12))
              throw new PluginApiError('plugin_failed', 'Section attachment would change child ownership or placement')
          }
        } catch (error) {
          commands.pop()
          markCommandsDirty()
          throw error
        }
        for (const nodeId of [id, ...ids]) workingPreview.set(nodeId, workingFromNode(nodeId, next.nodes[nodeId]!))
        return { id }
      }
      if (op === 'create' || op === 'createSketchOrdinaryGroup') {
        const ordinary = op === 'createSketchOrdinaryGroup'
        if (ordinary && !options.sketchCompatibility)
          throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        const kind = ordinary ? 'frame' : body.kind
        if (typeof kind !== 'string' || !KINDS.has(kind as Kind) || kind === 'group')
          throw new PluginApiError('unsupported_api', `Cannot create ${String(kind)}`)
        ensureRoom(ordinary ? 2 : 1)
        const id = crypto.randomUUID()
        commands.push({ type: 'create', id, kind: kind as Kind, assignments: [], ...(ordinary ? { sketchOrdinary: true as const } : {}) })
        workingPreview.set(id, defaults(kind as Kind, id))
        markCommandsDirty()
        return { id }
      }
      if (op === 'setExportSettings') {
        requireDesignWrite()
        const id = shortText(body.id, 'id', 80)
        workingForValidation(id)
        const rows = parseFigmaExportSettings(body.exportSettings)
        ensureRoom()
        const command: Command = { type: 'exportSettings', id, rows }
        try {
          previewDraftOps(compile([...commands, command], currentPageId()))
        } catch (error) {
          if (error instanceof AutomationError) throw new PluginApiError(error.code, error.message)
          throw error
        }
        commands.push(command)
        markCommandsDirty()
        return null
      }
      if (op === 'setExpanded') {
        const id = shortText(body.id, 'id', 80)
        const expanded = boolean(body.expanded, 'expanded')
        const target = stagedView().document.nodes[id]
        if (!target) throw new PluginApiError('not_found', 'Node does not exist')
        const type = figmaType(target)
        if (
          type !== 'FRAME' && type !== 'GROUP' && type !== 'SECTION' &&
          type !== 'COMPONENT' && type !== 'COMPONENT_SET' && type !== 'INSTANCE' && type !== 'BOOLEAN_OPERATION'
        ) {
          throw new PluginApiError('unsupported_api', `expanded is not available on ${type}`)
        }
        pendingExpanded.set(id, expanded)
        return null
      }
      if (op === 'patch') {
        const id = shortText(body.id, 'id', 80)
        const props = record(body.props, 'props')
        for (const [key, value] of Object.entries(props)) {
          if (key === 'fillStyleId' || key === 'strokeStyleId' || key === 'textStyleId' || key === 'effectStyleId') {
            applyNodeStyleId(id, key, value)
          } else if (key === 'gridStyleId') {
            assertDataTarget('node', id)
            const styleId = value === null || value === '' ? null : shortText(value, 'gridStyleId', 128)
            const style = styleId ? styleRecord(styleId) : null
            if (styleId && !style) {
              loadPluginStore()
              nodeGridStyleSet(pluginStore, id, styleId)
              pluginStoreDirty = true
            } else {
              if (style) {
                if (style.kind !== 'grid') throw new PluginApiError('invalid_value', 'gridStyleId must reference a grid style')
                const target = stagedView().document.nodes[id]
                if (target && target.kind !== 'frame') throw new PluginApiError('invalid_kind', 'gridStyleId is only available on frames')
              }
              ensureRoom()
              loadPluginStore()
              if (nodeGridStyleGet(pluginStore, id)) {
                nodeGridStyleSet(pluginStore, id, null)
                pluginStoreDirty = true
              }
              commands.push({ type: 'styleApply', nodeId: id, field: 'layoutGrids', styleId })
            }
            markCommandsDirty()
          } else write(id, key, value)
        }
        return null
      }
      if (op === 'readSketchLayerIndex' || op === 'setSketchLayerIndex' || op === 'moveSketchLayer') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        const id = shortText(body.id, 'id', 80)
        const writeIndex = op !== 'readSketchLayerIndex'
        if (writeIndex) requireDesignWrite()
        const resolvePosition = () => {
          const { document: doc, pageId } = stagedView()
          if (!doc.nodes[id]) throw new PluginApiError('not_found', 'Layer does not exist')
          const parents = allParents(doc)
          const parentId = parents.get(id)
          if (!parentId) throw new PluginApiError('invalid_selection', 'Layer has no parent')
          const parent = doc.nodes[parentId]
          const children = parent?.children ?? doc.pages.find(p => p.id === parentId)?.children
          const current = children?.indexOf(id) ?? -1
          if (!children || current < 0) throw new PluginApiError('invalid_selection', 'Layer has no sibling position')
          let root = parentId
          for (let up = parents.get(root); up; up = parents.get(root)) root = up
          if (writeIndex && root !== pageId) throw new PluginApiError('invalid_selection', 'Layer is not on the current page')
          if (writeIndex && parent?.layout && parent.layout.mode !== 'none')
            throw new PluginApiError('unsupported_api', 'Layer.index is not implemented for auto-layout containers')
          return { parentId, current, length: children.length }
        }
        let position = resolvePosition()
        if (!writeIndex) return position.current
        const targetIndex = (p: typeof position) => {
          if (op === 'moveSketchLayer') {
            switch (body.direction) {
              case 'front': return p.length - 1
              case 'back': return 0
              case 'forward': return Math.min(p.length - 1, p.current + 1)
              case 'backward': return Math.max(0, p.current - 1)
              default: throw new PluginApiError('invalid_value', 'Invalid Sketch layer move direction')
            }
          }
          const index = body.index
          if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= p.length)
            throw new PluginApiError('invalid_value', 'Layer.index must be within the sibling list')
          return index
        }
        let index = targetIndex(position)
        if (index === position.current) return null
        const command: Command = { type: 'move', id, parentId: position.parentId, index, indexMode: 'final' }
        const validateMove = () => {
          // Only the layer’s existing parent is used. The native insertion
          // index is the final slot and preserveWorld:false keeps local geometry.
          previewDraftOps(compile([...commands, command], currentPageId()))
        }
        validateMove()
        if (commands.length >= PLUGIN_LIMITS.batchOps) {
          ensureRoom()
          failIfReplaced()
          position = resolvePosition()
          if (position.parentId !== command.parentId)
            throw new PluginApiError('invalid_selection', 'Layer sibling list changed')
          index = targetIndex(position)
          if (index === position.current) return null
          command.index = index
          validateMove()
        }
        commands.push(command)
        markCommandsDirty()
        return null
      }
      const sketchMask = handleSketchMaskHostOp(op, body, {
        sketchCompatibility: options.sketchCompatibility === true, stagedDocument: () => stagedView().document,
        requireDesignWrite, flushQueued, ids, batch,
        queueMask: params => { ensureRoom(); const command: Command = { type: 'sketchMask', params }; previewDraftOps(compile([...commands, command], currentPageId())); commands.push(command); markCommandsDirty() },
      })
      if (sketchMask.handled) return sketchMask.value
      const sketchFill = handleSketchFillHostOp(op, body, {
        sketchCompatibility: options.sketchCompatibility === true,
        stagedDocument: () => stagedView().document,
        requireDesignWrite,
        write: (id, key, value) => write(id, key, value),
      })
      if (sketchFill.handled) return sketchFill.value
      if (op === 'setSketchStyleValue') {
        return handleSketchStyleValueHostOp(body, {
          sketchCompatibility: options.sketchCompatibility === true,
          write: (id, key, value) => write(id, key, value),
        })
      }
      if (op === 'listSketchSourceOverrides' || op === 'writeSketchSourceOverrideEditable') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        if (op === 'listSketchSourceOverrides') {
          return listSketchSourceOverrides(stagedView().document, shortText(body.id, 'Symbol Source id', 80))
        }
        requireDesignWrite()
        const params = sketchSourceOverrideParams(body)
        const current = listSketchSourceOverrides(stagedView().document, params.id).find(row => row.id === params.overrideId)
        if (current?.editable === params.editable) return null
        if (commands.length >= PLUGIN_LIMITS.batchOps)
          throw new PluginApiError('plugin_limit', 'Sketch override edits exceed the plugin edit batch limit')
        const command: Command = { type: 'sketchSourceOverride', params }
        previewDraftOps(compile([...commands, command], currentPageId()))
        commands.push(command)
        markCommandsDirty()
        return null
      }
      if (op === 'readSketchTextSharedStyle' || op === 'readSketchLegacyTextStyles') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        const doc = stagedView().document
        return op === 'readSketchLegacyTextStyles' ? readSketchLegacyTextStyles(doc) : readSketchBoundTextStyle(doc, shortText(body.id, 'id', 80))
      }
      const sketchPath = handleSketchPathHostOp(op, body, { sketchCompatibility: options.sketchCompatibility === true, stagedDocument: () => stagedView().document })
      if (sketchPath.handled) return sketchPath.value
      if (op === 'readSketchTextFragments') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        const id = shortText(body.id, 'id', 80)
        return sketchTextFragments(stagedView().document, id)
      }
      if (op === 'readSketchTextSpacing' || op === 'writeSketchTextSpacing') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        const id = shortText(body.id, 'id', 80)
        const view = stagedView()
        const layer = view.document.nodes[id]
        if (!layer || layer.kind !== 'text') throw new PluginApiError('invalid_kind', 'Sketch typesetter requires an authored text layer')
        const current = sketchTextSpacing(view.document, layer)
        if (op === 'readSketchTextSpacing') return current
        requireDesignWrite()
        const mode = requireSketchTextSpacing(body.mode)
        if (current === mode && (sketchTextSpacingStyle(layer, mode)?.lineBoxBaseline === layer.textStyle?.lineBoxBaseline)) return null
        ensureRoom()
        const command: Command = { type: 'sketchTextSpacing', id, mode }
        const preview = previewDraftOps(compile([...commands, command], currentPageId()))
        commands.push(command)
        markCommandsDirty()
        workingPreview.set(id, workingFromNode(id, preview.document.nodes[id]))
        return null
      }
      if (op === 'readSketchExportableLayers') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        const id = shortText(body.id, 'id', 80)
        const doc = stagedView().document
        const page = doc.pages.find(p => p.id === id)
        if (!page) return []
        const checkBudget = (count: number) => {
          if (count > hostLimits.findNodes) throw new PluginApiError('plugin_limit', 'Sketch exportable layer search exceeds the plugin node limit')
        }
        checkBudget(page.children.length)
        const stack = [...page.children].reverse()
        const ids: string[] = []
        let discovered = stack.length
        while (stack.length) {
          const key = stack.pop()!
          if (!Object.hasOwn(doc.nodes, key)) continue
          const layer = doc.nodes[key]
          if (layer.kind === 'slice' || layer.exportSettings?.length) ids.push(key)
          discovered += layer.children.length
          checkBudget(discovered)
          for (let i = layer.children.length - 1; i >= 0; i--) stack.push(layer.children[i])
        }
        return ids
      }
      if (op === 'fitSketchGroup') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        requireDesignWrite()
        const id = shortText(body.id, 'id', 80)
        const patches = sketchGroupFitPatches(stagedView().document, id)
        if (!patches.length) return null
        // Keep the group and all children in one guarded, undoable batch.
        if (compile(commands, currentPageId()).length + patches.length + Number(pluginStoreDirty) > PLUGIN_LIMITS.batchOps)
          throw new PluginApiError('plugin_limit', 'Group fit exceeds the plugin edit batch limit')
        const staged = patches.map(([target, patch]) => {
          const value = { ...workingForValidation(target), ...patch }
          return { target, patch, value }
        })
        for (const { target, patch, value } of staged) {
          commands.push({ type: 'sketchFitGeometry', id: target, patch })
          workingPreview.set(target, value)
        }
        markCommandsDirty()
        return null
      }
      if (op === 'rescale') {
        requireDesignWrite()
        const id = shortText(body.id, 'id', 80)
        const factor = finite(body.factor, 'scale factor', 0.01, 1e4)
        const view = stagedView()
        let plan: ReturnType<typeof prepareSelectionScaleBake>
        try {
          // Figma's Scale tool preserves the node's local top-left point.
          plan = prepareSelectionScaleBake(view.document, view.pageId, [id], factor, 0,
            { fresh: !commands.length && !pluginStoreDirty })
        } catch (error) {
          if (error instanceof SelectionScaleError) throw new PluginApiError(error.code, error.message)
          throw error
        }
        const edits = Object.entries(plan.patches)
        if (!edits.length) return null
        const ops = compile(commands, currentPageId())
        if (pluginStoreDirty) ops.push({ method: 'plugin.data.replace', params: { json: JSON.stringify(pluginStore) } })
        if (ops.length + edits.length > PLUGIN_LIMITS.batchOps)
          throw new PluginApiError('plugin_limit', 'Rescale exceeds the plugin edit batch limit')
        for (const [nodeId, patch] of edits) {
          ops.push({ method: 'node.update', params: { ids: [nodeId], patch } })
        }
        const preview = previewDraftOps(ops)
        for (const [nodeId, patch] of edits) {
          const working = workingFromNode(nodeId, preview.document.nodes[nodeId])
          commands.push({ type: 'rescaleGeometry', id: nodeId, patch, working })
          workingPreview.set(nodeId, working)
        }
        markCommandsDirty()
        return null
      }
      if (op === 'resize') {
        requireDesignWrite()
        const id = shortText(body.id, 'id', 80)
        const targetWorking = workingForValidation(id)
        // Figma lines expose zero height; rotation sets their direction.
        // Reject before staging width, and leave Sketch frame resizing alone.
        if (!options.sketchCompatibility && body.height !== 0 && targetWorking.kind === 'line')
          throw new PluginApiError('invalid_value', 'LineNode resize height must be 0')
        const nextWidth = finite(body.width, 'width', 0.01, 1e7)
        const nextHeight = targetWorking.kind === 'line'
          ? (finite(body.height, 'height', 0, 1e7) === 0 ? 0.01 : finite(body.height, 'height', 0, 1e7))
          : finite(body.height, 'height', 0.01, 1e7)
        const applyConstraints = body.applyConstraints !== false
        // Only containers that can currently hold children need constraint
        // propagation on resize; leaf nodes (text, rectangle, line, etc.) and
        // freshly created empty containers skip stagedView() so bulk table/grid
        // creation stays O(N) instead of O(N^2) (#4652).
        const mayHaveChildren =
          !options.sketchCompatibility &&
          (targetWorking.kind === 'frame' || targetWorking.kind === 'group') &&
          ((currentDoc().nodes[id]?.children.length ?? 0) > 0 ||
            commands.some(cmd => cmd.type === 'move' && cmd.parentId === id))
        const docBefore = mayHaveChildren ? stagedView().document : null
        const parentBefore = docBefore?.nodes[id]
        const childPatches: Array<{ id: string; patch: GroupFitPatch }> = []
        if (docBefore && parentBefore && parentBefore.children.length > 0) {
          const oldW = parentBefore.width
          const oldH = parentBefore.height
          const collectConstraintEdits = (parentId: string, prevW: number, prevH: number, newW: number, newH: number, depth: number) => {
            if (depth > 32) return
            const pNode = docBefore.nodes[parentId]
            if (!pNode || pNode.kind === 'section' || !pNode.children.length) return
            const flows = Boolean(pNode.layout && pNode.layout.mode !== 'none')
            for (const childId of pNode.children) {
              const child = docBefore.nodes[childId]
              if (!child) continue
              if (flows && !child.sizing?.absolute) continue
              if (!child.constraints) continue
              const nextConstraints: Constraints = {
                ...child.constraints,
                referenceWidth: newW,
                referenceHeight: newH,
              }
              if (applyConstraints) {
                const refW = child.constraints.referenceWidth ?? prevW
                const refH = child.constraints.referenceHeight ?? prevH
                const horiz = solveConstrainedAxis(child.transform[4], child.width, refW, newW, child.constraints.horizontal)
                const vert = solveConstrainedAxis(child.transform[5], child.height, refH, newH, child.constraints.vertical)
                const nextTransform = [...child.transform] as Matrix
                nextTransform[4] = horiz.pos
                nextTransform[5] = vert.pos
                childPatches.push({
                  id: childId,
                  patch: {
                    transform: nextTransform,
                    width: horiz.size,
                    height: vert.size,
                    constraints: nextConstraints,
                  },
                })
                if ((Math.abs(horiz.size - child.width) > 1e-9 || Math.abs(vert.size - child.height) > 1e-9) && child.children.length > 0) {
                  collectConstraintEdits(childId, child.width, child.height, horiz.size, vert.size, depth + 1)
                }
              } else {
                // Re-anchor reference dimensions to the new parent box so kernelLayout
                // does not move or resize children on commit.
                childPatches.push({
                  id: childId,
                  patch: { constraints: nextConstraints },
                })
              }
            }
          }
          collectConstraintEdits(id, oldW, oldH, nextWidth, nextHeight, 0)
        }
        write(id, 'width', body.width)
        write(id, 'height', body.height)
        if (!options.sketchCompatibility && targetWorking.kind === 'text') {
          write(id, 'textAutoResize', 'NONE')
        }
        for (const entry of childPatches) {
          ensureRoom()
          const childWorking = cloneWorking(workingForValidation(entry.id))
          if (entry.patch.transform) childWorking.transform = [...entry.patch.transform] as Matrix
          if (typeof entry.patch.width === 'number') childWorking.width = entry.patch.width
          if (typeof entry.patch.height === 'number') childWorking.height = entry.patch.height
          if (entry.patch.constraints) childWorking.constraints = structuredClone(entry.patch.constraints)
          workingPreview.set(entry.id, childWorking)
          commands.push({ type: 'constraintGeometry', id: entry.id, patch: entry.patch })
          markCommandsDirty()
        }
        return null
      }
      if (op === 'remove') {
        ensureRoom()
        const id = shortText(body.id, 'id', 80)
        commands.push({ type: 'remove', id })
        workingPreview.delete(id)
        pendingExpanded.delete(id)
        markCommandsDirty()
        return null
      }
      if (op === 'move') {
        ensureRoom()
        const id = shortText(body.id, 'id', 80), parentId = shortText(body.parentId, 'parentId', 80)
        const index = validateQueuedInsertChild(currentDoc(), commands, currentPageId(), id, parentId, body.index)
        commands.push({ type: 'move', id, parentId, ...(index === undefined ? {} : { index }) })
        markCommandsDirty()
        return null
      }
      if (op === 'moves') {
        requireDesignWrite()
        if (!Array.isArray(body.moves) || body.moves.length > PLUGIN_LIMITS.batchOps)
          throw new PluginApiError('invalid_value', 'moves must be a bounded array')
        const entries = body.moves.map(raw => {
          if (!raw || typeof raw !== 'object') throw new PluginApiError('invalid_value', 'move must be an object')
          const entry = raw as Record<string, unknown>
          return { id: shortText(entry.id, 'id', 80), parentId: shortText(entry.parentId, 'parentId', 80), index: entry.index }
        })
        if (!entries.length) return null
        ensureRoom(entries.length)
        const start = commands.length
        try {
          for (const entry of entries) {
            const index = validateQueuedInsertChild(currentDoc(), commands, currentPageId(), entry.id, entry.parentId, entry.index)
            commands.push({ type: 'move', id: entry.id, parentId: entry.parentId, ...(index === undefined ? {} : { index }) })
          }
        } catch (error) {
          commands.splice(start)
          markCommandsDirty()
          throw error
        }
        markCommandsDirty()
        return null
      }
      if (op === 'setSketchSelection') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        requireDesignWrite()
        const pageId = shortText(body.pageId, 'pageId', 80)
        // Preserve first occurrence order, while honoring selection.set's
        // unique-ID contract. Preview the full batch before queuing anything.
        const selected = [...new Set(ids(body.ids, 'selection'))]
        const validateSelection = () => {
          const ops = compile(commands, currentPageId())
          ops.push({ method: 'selection.set', params: { ids: selected } })
          try {
            if (previewDraftOps(ops).pageId !== pageId)
              throw new PluginApiError('invalid_selection', 'Selection is not on the current page')
          } catch (error) {
            if (error instanceof AutomationError) throw new PluginApiError(error.code, error.message)
            throw error
          }
        }
        validateSelection()
        if (commands.length >= PLUGIN_LIMITS.batchOps) {
          ensureRoom()
          failIfReplaced()
          validateSelection()
        }
        commands.push({ type: 'selection', ids: selected })
        markCommandsDirty()
        return null
      }
      if (op === 'selection') {
        ensureRoom()
        commands.push({
          type: 'selection',
          ids: ids(body.ids, 'selection'),
          ...(body.pageId === undefined ? {} : { pageId: shortText(body.pageId, 'pageId', 80) }),
        })
        markCommandsDirty()
        return null
      }
      if (op === 'setPage') { ensureRoom(); commands.push({ type: 'setPage', id: shortText(body.id, 'id', 80) }); markCommandsDirty(); return null }
      if (op === 'createPage') {
        ensureRoom()
        const id = crypto.randomUUID()
        commands.push({ type: 'createPage', id, name: body.name === undefined ? undefined : shortText(body.name, 'name', 200), makeCurrent: body.makeCurrent === true })
        markCommandsDirty()
        return { id }
      }
      if (op === 'renamePage') { ensureRoom(); commands.push({ type: 'renamePage', id: shortText(body.id, 'id', 80), name: shortText(body.name, 'name', 200) }); markCommandsDirty(); return null }
      if (op === 'reorderPage') { ensureRoom(); const id = shortText(body.id, 'id', 80); const plan = resolvePageInsert(currentDoc(), commands, id, body.index); if (plan.index !== plan.current) commands.push({ type: 'reorderPage', id, index: plan.index }); markCommandsDirty(); return null }
      if (op === 'clone' || op === 'group' || op === 'ungroup' || op === 'component' || op === 'componentFromNode' || op === 'combineVariants' || op === 'instance' || op === 'detach' || op === 'boolean') {
        syncQueued()
        if (op === 'clone') return runPluginCloneOp(shortText(body.id, 'id', 80), options.sketchCompatibility === true, batch, resultId)
        if (op === 'group') return runFigmaPluginGroupOp(body, {
          doc: () => ensureDraft().document, ids,
          batch, resultId,
        })
        if (op === 'ungroup') {
          const ungrouped = batch([{ method: 'node.ungroup', params: { ids: [shortText(body.id, 'id', 80)] } }]) as { operations?: { result?: { ids?: string[] } }[] }
          return { ids: ungrouped.operations?.[0]?.result?.ids ?? [] }
        }
        if (op === 'component') {
          const id = crypto.randomUUID()
          batch([{ method: 'node.create', params: { id, kind: 'frame', width: 100, height: 100 } }, { method: 'component.create', params: { nodeIds: [id], ...(body.name ? { name: shortText(body.name, 'name', 200) } : {}) } }])
          return { id }
        }
        if (op === 'componentFromNode') return { id: resultId(batch([{ method: 'component.create', params: { nodeIds: [shortText(body.id, 'id', 80)] } }])) }
        if (op === 'combineVariants') {
          const componentIds = ids(body.ids, 'ids')
          if (!componentIds.length) throw new PluginApiError('invalid_value', 'combineAsVariants needs at least one component')
          const params: Record<string, unknown> = { componentIds, pageId: currentPageId() }
          if (body.parentId !== undefined && body.parentId !== null) params.parentId = shortText(body.parentId, 'parentId', 80)
          const index = body.index
          if (index !== undefined) {
            if (typeof index !== 'number' || !Number.isInteger(index) || index < 0)
              throw new PluginApiError('invalid_value', 'index must be a non-negative integer')
            params.index = index
          }
          return { id: resultId(batch([{ method: 'component.combineVariants', params }])) }
        }
        if (op === 'instance') {
          const params: Record<string, unknown> = { componentId: shortText(body.componentId, 'componentId', 80), x: finite(body.x ?? 0, 'x', -1e7, 1e7), y: finite(body.y ?? 0, 'y', -1e7, 1e7) }
          if (body.parentId !== undefined) params.parentId = shortText(body.parentId, 'parentId', 80)
          return { id: resultId(batch([{ method: 'component.instantiate', params }])) }
        }
        if (op === 'detach') { batch([{ method: 'component.detach', params: { nodeId: shortText(body.id, 'id', 80) } }]); return null }
        const selected = ids(body.ids, 'boolean')
        if (selected.length < 2) throw new PluginApiError('invalid_value', 'Boolean operations need at least two nodes')
        const operation = String(body.operation)
        if (!['union', 'subtract', 'intersect', 'exclude'].includes(operation)) throw new PluginApiError('unsupported_api', `Boolean ${operation} is not available`)
        const parentId = body.parentId === undefined || body.parentId === null ? undefined : shortText(body.parentId, 'parentId', 80)
        const index = body.index
        if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0))
          throw new PluginApiError('invalid_value', 'index must be a non-negative integer')
        const parentIndex = allParents(currentDoc())
        const parents = selected.map(id => parentIndex.get(id))
        const allSameParent = parents.every(p => p === parents[0])
        if (!allSameParent && parentId) {
          const prepMoves: AutomationOp[] = []
          for (let i = 0; i < selected.length; i++) {
            if (parents[i] !== parentId) {
              prepMoves.push({ method: 'node.move', params: { ids: [selected[i]], parentId, preserveWorld: false } })
            }
          }
          if (prepMoves.length) batch(prepMoves)
        }
        const boolId = crypto.randomUUID()
        const targetParent = parentId ?? parents[0]
        const needsMove = (parentId !== undefined && allSameParent && parents[0] !== parentId) || (targetParent !== undefined && index !== undefined)
        const boolOps: AutomationOp[] = [{ method: 'vector.boolean.create', params: { ids: selected, operation, id: boolId } }]
        if (needsMove && targetParent) {
          boolOps.push({
            method: 'node.move',
            params: { ids: [boolId], parentId: targetParent, ...(index === undefined ? {} : { index }), preserveWorld: false },
          })
        }
        return { id: resultId(batch(boolOps)) }
      }
      if (op === 'svg') {
        const svg = shortText(body.svg, 'svg', 1_000_000)
        if (!/<svg[\s>]/i.test(svg)) throw new PluginApiError('invalid_value', 'createNodeFromSvg requires an <svg> element')
        flushQueued()
        const imported = operationResult(execute('svg.import', { format: 'svg', content: svg, name: 'SVG' }, true))
        const roots = Array.isArray(imported.rootIds) ? imported.rootIds.filter((id): id is string => typeof id === 'string') : []
        if (!roots.length) throw new PluginApiError('plugin_failed', 'SVG import did not create a node')
        if (roots.length === 1) return { id: roots[0] }
        return { id: resultId(batch([{ method: 'node.group', params: { ids: roots } }])) }
      }
      if (op === 'base64Encode') {
        if (!Array.isArray(body.bytes) || body.bytes.length > hostLimits.base64Bytes) throw new PluginApiError('plugin_limit', 'base64Encode input is too large')
        const bytes = new Uint8Array(body.bytes.length)
        for (let index = 0; index < body.bytes.length; index++) {
          const value = body.bytes[index]
          if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255)
            throw new PluginApiError('invalid_value', 'base64Encode expects bytes 0–255')
          bytes[index] = value
        }
        let text = ''
        for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768))
        return btoa(text)
      }
      if (op === 'base64Decode') {
        const data = shortText(body.data, 'base64', hostLimits.base64Chars)
        if (data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(data)) throw new PluginApiError('invalid_value', 'base64Decode expects base64 text')
        const binary = atob(data)
        return [...binary].map(character => character.charCodeAt(0))
      }
      if (op.startsWith('gridStyle')) {
        const grid = handleGridStyleHostOp(op, {
          body, stagedDocument: () => stagedView().document, styleRecord, writeStyle,
          pushCommand: command => commands.push(command), newId: () => crypto.randomUUID(), colorSpace: () => figmaDocumentColorSpace(stagedView().document),
          requireDesignWrite, ensureRoom, markCommandsDirty, validateLayoutGrids,
          loadStore: () => { loadPluginStore(); return pluginStore },
          currentStore: () => pluginStoreDirty ? pluginStore : readPluginData(stagedView().document),
          setStoreDirty: () => { pluginStoreDirty = true },
        })
        if (grid.handled) return grid.value
      }
      if (op === 'styleList') {
        const kind = body.kind
        if (kind !== 'paint' && kind !== 'text' && kind !== 'effect' && kind !== 'grid') throw new PluginApiError('invalid_value', 'Style kind is invalid')
        const styles = stagedView().document.designSystem?.styles ?? {}
        return Object.entries(styles)
          .filter(([, style]) => style.kind === kind)
          .map(([sid]) => styleView(sid))
          .filter((item): item is NonNullable<typeof item> => !!item)
      }
      if (op === 'styleRead') {
        return styleView(shortText(body.id, 'id', 128))
      }
      if (op === 'styleCreate') {
        const kind = body.kind
        if (kind !== 'paint' && kind !== 'text' && kind !== 'effect') throw new PluginApiError('invalid_value', 'Style kind is invalid')
        ensureRoom()
        const id = crypto.randomUUID()
        commands.push({
          type: 'styleCreate', id, kind,
          name: kind === 'paint' ? 'Paint' : kind === 'text' ? 'Text' : 'Effect',
          value: kind === 'text' ? defaultTextStyle() : [],
        })
        markCommandsDirty()
        return { id }
      }
      if (op === 'stylePatch') return patchStyle(shortText(body.id, 'id', 128), body)
      if (op === 'styleDelete') {
        const id = shortText(body.id, 'id', 128)
        ensureRoom()
        commands.push({ type: 'styleDelete', id })
        const stored = pluginStoreDirty ? pluginStore : readPluginData(stagedView().document)
        if (textStyleMetaGet(stored, id) || styleDescriptionGet(stored, id) || Object.hasOwn(stored.paintStyles ?? {}, id)) {
          loadPluginStore()
          if (textStyleMetaGet(pluginStore, id)) textStyleMetaDelete(pluginStore, id)
          if (styleDescriptionGet(pluginStore, id)) styleDescriptionDelete(pluginStore, id)
          if (pluginStore.paintStyles && Object.hasOwn(pluginStore.paintStyles, id)) {
            const { [id]: removed, ...retained } = pluginStore.paintStyles
            pluginStore.paintStyles = Object.keys(retained).length ? retained : undefined
          }
          pluginStoreDirty = true
        }
        markCommandsDirty()
        return null
      }
      if (op === 'imageCreate') {
        if (typeof body.base64 !== 'string' || !body.base64) throw new PluginApiError('invalid_value', 'createImage expects image bytes')
        if (body.base64.length > hostLimits.imageBase64Chars) {
          throw new PluginApiError('plugin_limit', `Plugin images are limited to ${Math.round(hostLimits.imageBytes / 1024)} KiB`)
        }
        const base64 = body.base64
        if (base64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(base64)) throw new PluginApiError('invalid_value', 'createImage expects image bytes')
        const binary = atob(base64)
        if (binary.length > hostLimits.imageBytes) {
          throw new PluginApiError('plugin_limit', `Plugin images are limited to ${Math.round(hostLimits.imageBytes / 1024)} KiB`)
        }
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
        return { hash: admitImageBytes(bytes, base64) }
      }
      if (op === 'imageFind' || op === 'imageBytes' || op === 'imageSize') {
        const hash = shortText(body.hash, 'hash', 80)
        let stored = images.get(hash)
        if (!stored) {
          for (const node of Object.values(currentDoc().nodes)) {
            for (const fill of [...node.fills, ...node.strokes.map(stroke => stroke.paint)]) {
              if (fill.kind !== 'image' || !fill.image) continue
              const decoded = bytesFromDataUrl(fill.image)
              if (!decoded) continue
              const id = imageContentId(decoded.bytes)
              let binary = ''
              for (const byte of decoded.bytes) binary += String.fromCharCode(byte)
              const next = { mime: decoded.mime, bytes: decoded.bytes, base64: btoa(binary) }
              images.set(id, next)
              imageUrls.set(fill.image, id)
              if (id === hash) stored = next
            }
          }
        }
        if (!stored) return op === 'imageFind' ? null : (() => { throw new PluginApiError('not_found', 'Unknown image hash') })()
        if (op === 'imageFind') return { hash }
        if (op === 'imageBytes') return stored.base64
        const size = imageSize(stored.bytes, stored.mime)
        if (!size.width || !size.height) throw new PluginApiError('unsupported_api', 'Image size is available for PNG, JPEG, WebP, and GIF bytes')
        return size
      }
      if (op === 'loadAllPages') { stagedView(); return null }
      if (op === 'exportBegin') {
        flushQueued()
        const id = shortText(body.id, 'id', 80)
        const format = String(body.format || 'PNG').toUpperCase()
        if (format !== 'PNG' && format !== 'JPG' && format !== 'PDF') throw new PluginApiError('unsupported_api', 'Renderer exportAsync supports PNG, JPG and PDF')
        const scale = body.scale === undefined ? 1 : finite(body.scale, 'scale', 0.1, 4)
        const result = execute('node.get', { id }, false) as { pageId?: string } | null
        if (!result || typeof result.pageId !== 'string') throw new PluginApiError('invalid_value', `Node ${id} was not found`)
        exportJobSerial += 1
        const jobId = `export-${exportJobSerial}`
        const output = format === 'JPG' ? 'jpeg' : format === 'PDF' ? 'pdf' : 'png'
        exportJobs.push({ id: jobId, nodeId: id, pageId: result.pageId, format: output, scale })
        return { pending: jobId }
      }
      if (op === 'export') {
        flushQueued()
        const id = shortText(body.id, 'id', 80)
        const format = String(body.format || 'PNG').toUpperCase()
        if (format !== 'SVG') throw new PluginApiError('unsupported_api', 'This export operation requires SVG')
        const scale = body.scale === undefined ? undefined : finite(body.scale, 'scale', 0.01, 4)
        const exported = operationResult(execute('vector.export', { nodeIds: [id], textMode: 'outlines', fontMode: 'references', ...(scale === undefined ? {} : { scale }) }, false))
        const text = exported.content
        if (typeof text !== 'string' || !text) throw new PluginApiError('plugin_failed', 'SVG export did not return markup')
        return { text }
      }
      if (op === 'fetchBegin') {
        const decision = matchNetworkAccess(String(body.url ?? ''), networkDomains)
        if (!decision.ok) throw new PluginApiError('network_denied', decision.reason)
        const method = String(body.method || 'GET').toUpperCase()
        if (!PLUGIN_FETCH_METHODS.has(method)) throw new PluginApiError('invalid_value', 'fetch method is not allowed')
        let headers: Record<string, string>
        try { headers = pluginFetchHeaders(body.headers) } catch (error) { throw new PluginApiError('invalid_value', error instanceof Error ? error.message : String(error)) }
        const requestBody = body.body == null ? null : shortText(body.body, 'fetch body', 1_000_000)
        const id = finite(body.id, 'fetch id', 1, 1_000_000)
        networkJobs.push({ id, url: decision.url.toString(), method, headers, body: requestBody })
        return { id }
      }
      if (op === 'collectionList') {
        const collections = stagedView().document.designSystem?.collections ?? {}
        return Object.entries(collections).sort(compareNamedEntry).map(([id]) => ({ id }))
      }
      if (op === 'collectionRead') {
        return collectionView(shortText(body.id, 'id', 128))
      }
      if (op === 'collectionCreate') {
        ensureRoom()
        const id = crypto.randomUUID()
        commands.push({ type: 'collectionCreate', id, name: shortText(body.name, 'name', 200), modes: ['Mode 1'] })
        markCommandsDirty()
        return { id }
      }
      if (op === 'collectionRename') {
        flushQueued()
        execute('collection.update', { collectionId: shortText(body.id, 'id', 128), name: shortText(body.name, 'name', 200) }, true)
        return null
      }
      if (op === 'collectionAddMode') {
        const id = shortText(body.id, 'id', 128)
        const modeName = shortText(body.name, 'mode', 80)
        const modes = collectionModes(id)
        if (modes.includes(modeName)) throw new PluginApiError('invalid_value', 'Mode name already exists')
        ensureRoom()
        commands.push({ type: 'collectionAddMode', id, mode: modeName })
        markCommandsDirty()
        return { modeId: modeName }
      }
      if (op === 'collectionRenameMode') {
        const id = shortText(body.id, 'id', 128)
        const rawMode = shortText(body.mode, 'mode', 80)
        const nextName = shortText(body.name, 'name', 80)
        const currentMode = resolveModeName(id, rawMode)
        const modes = collectionModes(id)
        if (!modes.includes(currentMode)) throw new PluginApiError('invalid_value', `Unknown mode ${rawMode}`)
        if (currentMode === nextName) return null
        if (modes.includes(nextName)) throw new PluginApiError('invalid_value', `Mode ${nextName} already exists`)
        ensureRoom()
        commands.push({ type: 'collectionRenameMode', id, mode: currentMode, name: nextName })
        recordModeRename(id, rawMode, nextName)
        recordModeRename(id, currentMode, nextName)
        markCommandsDirty()
        return null
      }
      if (op === 'collectionRemoveMode') {
        const id = shortText(body.id, 'id', 128)
        const rawMode = shortText(body.mode, 'mode', 80)
        const currentMode = resolveModeName(id, rawMode)
        const modes = collectionModes(id)
        if (!modes.includes(currentMode)) throw new PluginApiError('invalid_value', `Unknown mode ${rawMode}`)
        ensureRoom()
        commands.push({ type: 'collectionRemoveMode', id, mode: currentMode })
        markCommandsDirty()
        return null
      }
      if (op === 'collectionDelete') {
        flushQueued()
        execute('collection.delete', { collectionId: shortText(body.id, 'id', 128) }, true)
        return null
      }
      if (op === 'variableList') {
        const wanted = body.type == null ? null : variableKind(body.type)
        const variables = stagedView().document.designSystem?.variables ?? {}
        return Object.entries(variables)
          .filter(([, item]) => exposedVariableKind(item.kind) && (!wanted || item.kind === wanted))
          .sort(compareNamedEntry)
          .map(([id]) => ({ id }))
      }
      if (op === 'variableRead') {
        const id = body.id
        if (typeof id !== 'string' || id.length > 128) return null
        return variableView(id, body.includeValues === true)
      }
      if (op === 'variableResolve') {
        return variableForConsumer(shortText(body.id, 'id', 128), shortText(body.nodeId, 'nodeId', 80))
      }
      if (op === 'variableCreate') {
        const kind = variableKind(body.resolvedType)
        const collectionId = shortText(body.collectionId, 'collectionId', 128)
        const modes = collectionModes(collectionId)
        const values = Object.fromEntries(modes.map(mode => [mode, variableDefault(kind)]))
        ensureRoom()
        const id = crypto.randomUUID()
        commands.push({ type: 'variableCreate', id, name: shortText(body.name, 'name', 200), collectionId, kind, values })
        markCommandsDirty()
        return { id }
      }
      if (op === 'variableRename') {
        flushQueued()
        execute('variable.update', { variableId: shortText(body.id, 'id', 128), name: shortText(body.name, 'name', 200) }, true)
        return null
      }
      if (op === 'variableUpdateMeta') {
        const id = shortText(body.id, 'id', 128)
        variableInfoOf(id)
        const cmd: Extract<Command, { type: 'variableUpdateMeta' }> = { type: 'variableUpdateMeta', id }
        if (body.description !== undefined) {
          if (typeof body.description !== 'string' || body.description.length > 4096) {
            throw new PluginApiError('invalid_value', 'Variable description must be a string up to 4096 characters')
          }
          cmd.description = body.description
        }
        if (body.scopes !== undefined) {
          if (!Array.isArray(body.scopes) || body.scopes.some(item => typeof item !== 'string')) {
            throw new PluginApiError('invalid_value', 'Variable scopes must be an array of scope names')
          }
          cmd.scopes = body.scopes as string[]
        }
        if (body.codeSyntaxPlatform !== undefined) {
          const platform = String(body.codeSyntaxPlatform)
          if (platform !== 'WEB' && platform !== 'ANDROID' && platform !== 'iOS') {
            throw new PluginApiError('invalid_value', `Unsupported codeSyntax platform ${platform}`)
          }
          if (body.removeCodeSyntax === true) {
            cmd.codeSyntax = { [platform]: null }
          } else {
            if (typeof body.codeSyntaxValue !== 'string' || body.codeSyntaxValue.length > 256) {
              throw new PluginApiError('invalid_value', 'Variable codeSyntax value must be a string up to 256 characters')
            }
            cmd.codeSyntax = { [platform]: body.codeSyntaxValue }
          }
        }
        ensureRoom()
        commands.push(cmd)
        try { stagedView() }
        catch (error) {
          commands.pop()
          markCommandsDirty()
          throw error
        }
        markCommandsDirty()
        return null
      }
      if (op === 'variableSet') {
        const id = shortText(body.id, 'id', 128)
        const rawMode = shortText(body.mode, 'mode', 80)
        const info = variableInfoOf(id)
        const modeName = resolveModeName(info.collectionId, rawMode)
        const modes = collectionModes(info.collectionId)
        if (!modes.includes(modeName)) throw new PluginApiError('invalid_value', `Unknown mode ${rawMode}`)
        const value = variableValue(body.value, info.kind)
        const pendingIndex = commands.findIndex(command => command.type === 'variableCreate' && command.id === id)
        const modeMutatedAfterCreate = pendingIndex !== -1 && commands.slice(pendingIndex + 1).some(
          c => (c.type === 'collectionRenameMode' || c.type === 'collectionAddMode') && c.id === info.collectionId,
        )
        if (pendingIndex !== -1 && !modeMutatedAfterCreate) {
          const pending = commands[pendingIndex]
          if (pending.type === 'variableCreate') {
            const setter = commands.slice(pendingIndex + 1).find(
              command => command.type === 'variableSet' && command.id === id && command.mode === modeName,
            )
            if (setter?.type === 'variableSet') {
              setter.value = value
              markCommandsDirty()
              return null
            }
            // A target created later in the same batch must exist before its
            // alias is checked by the shared document operation.
            if (typeof value !== 'object' && Object.hasOwn(pending.values, modeName)) {
              pending.values[modeName] = value
              markCommandsDirty()
              return null
            }
          }
        }
        ensureRoom()
        commands.push({ type: 'variableSet', id, mode: modeName, value })
        markCommandsDirty()
        return null
      }
      if (op === 'variableDelete') {
        flushQueued()
        execute('variable.delete', { variableId: shortText(body.id, 'id', 128) }, true)
        return null
      }
      if (op === 'variableBind') {
        const path = variableBindPath(String(body.field || ''))
        ensureRoom()
        commands.push({ type: 'variableBind', nodeId: shortText(body.id, 'id', 80), path, variableId: body.variableId == null ? null : shortText(body.variableId, 'variableId', 128) })
        markCommandsDirty()
        return null
      }
      throw new PluginApiError('unsupported_api', `${op} is not available on this plugin host`)
    },
  }
}
