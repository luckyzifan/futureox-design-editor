import { createExportActions } from './app-export-actions'; import { projectedNode, projectedNodeCount } from './immutable-document'
import { followInlinePrototypeFrame } from './prototype-player-runtime'
import { HostFileInput } from './HostFileInput'
import { serializeDocumentJson } from './document-compact-json'
import { webPath } from './web-path'
import { pageDivider } from './fig-document'
import { isDocumentCapacityError } from './kernel/error-codes'
import { importInputStatus, assertImportInputBytes } from './import-input-policy'
import { applyNativeSystemAppearance } from './sketch-appearance'
import { DocumentNameField } from './DocumentNameField'
import { importFailureText } from './import-failure-text'
import { documentCapacity, useFileBackedSource } from './document-capacity'
import { bindImportWarnings } from './import-warnings-bus'
import { beginImportDiagnostic, ImportStage, ImportFailure, type ImportDiagnostic } from './import-diagnostics'
import { translateProfessional } from './professional-dialog-messages'
import type { SketchInsertionAnchor } from './SketchInsertionDialog'
import type { SketchImageAppearancePrompt } from './sketch-image-appearance-refusal'
import type { ExportRefusalChoicePrompt } from './ExportRefusalChoiceDialog'
import type { SketchSymbolTarget } from './SketchSymbolDialog'
import { handleSketchPluginCommand } from './sketch-plugin-command-router'
import { closeShortcutReference, requestShortcutReference, shortcutReferenceOpen, subscribeShortcutReference } from './shortcut-reference-session'
import { keyboardPlacementPoint } from './keyboard-placement'
import { defaultLayerExportSetting } from './export-metadata'
import { assetLink, librarySource } from './sketch-library-links'
import { runSketchLibraryMenuCommand } from './sketch-library-commands'
import { componentSourceId } from './component-navigation'
import { useSketchLibraryWorkspace } from './SketchLibraryWorkspace'
import { useDocumentWindowTitle } from './document-window-title'
import { sketchComponentCategories, type SketchComponentCategory, type SketchComponentsViewMode } from './sketch-component-categories'
import { isVectorEditableNode } from './vector-editing-depth'
import { vectorEditChrome } from './figma-vector-edit'
import { figmaDevMode, setFigmaDevMode, useFigmaDevMode } from './figma-dev-mode'
import type { DevSyntax } from './dev-handoff'
import { setFigmaDrawMode, useFigmaDrawMode } from './figma-toolbelt'
const DevInspector = lazy(() => import('./DevInspector').then(m => ({ default: m.DevInspector })))
import { LocalHome, HomeCanvasGate, requestHomeRename } from './LocalHome'
import { createSpecification, createSpecificationDocument, isSpecification, specificationText } from './specifications'
import type { SpecificationSession } from './SpecificationDialog'
import { localHomeSource, admitHomeDocumentCommand, type HomeEntry } from './local-home-source'
import { localHomeMetaStore, type HomeDesignFormat } from './local-home-meta'
import { useHomeWorkspaceStorageId } from './home-workspace-scope'
import { switchWorkspaceRootWithFeedback } from './workspace-root-switch'
import { openDroppedBatch } from './drop-batch'
import { offerLocalPngDrop } from './plugins/local-png-drop'
import { interactivePath } from './selection-hierarchy'
import { documentFromTemplate, saveCustomTemplate } from './figma-templates'
import { loadHomeArtboardPreview } from './home-artboard-preview'
import { classifyEditorDrop } from './editor-drop'
import { openDelegatedDialogFiles } from './dialog-import'
import { importPickedFiles, isMissingNativeFilePath } from './picked-file-import'
import { appendDroppedFiles, dropWorldPoint } from './append-drop-files'; import { applyCommandImageDrop, commandImageDropTarget } from './image-drop-target'
import { libraryHostKind, libraryRailVisible } from './library-chrome'
import { ownedPropertyPreviewTarget } from './property-preview'
import { hasCanvasColorPicker } from './canvas-color-picker-state'
import { appendImageFiles, appendVideoFiles, captureImageImportAnchor, StaleImageImport } from './append-image-files'
import { LOCAL_VIDEO_ACCEPT } from './local-video-fill'
import { enqueuePlaceImages, placeImagePickerGeneration, subscribePlaceImage, type PlaceImageItem } from './image-editing'
import { createTiffRowCascade, imageData, inspectMultiPageTiffFile, RASTER_FILE_ACCEPT, RASTER_IMPORT_EXTENSION, rasterMimeFromName } from './image-import'
import { pickedFilesToFiles } from './host-picked-files'
import { beginEditorAction } from './editor-action-route'
import { CanvasAction, ActionSource, ActionOutcome, ActionReason } from './canvas-action-diagnostics'
import { desktopPet } from './desktop-pet'
const ShapeBuilderDialog = lazy(() => import('./ShapeBuilderDialog').then(m => ({ default: m.ShapeBuilderDialog })))
import { recordLocalError, reportAutomationBootstrapFailure, reportStartupPreviewReadError } from './local-diagnostics'
import { keyboardNudgeActive, keyboardNudgeOwnsKey } from './keyboard-nudge-gesture'
import { commandSearchCopy } from './command-search-copy'
import { closeCommandSearch, commandSearchSnapshot, requestCommandSearch, subscribeCommandSearch } from './command-search-session'
import type { SourceWorkspace } from './LargeDocumentWorkspace'
const LargeDocumentWorkspace = lazy(() => import('./LargeDocumentWorkspace').then(m => ({ default: m.LargeDocumentWorkspace })))
import { sketchOpenBlock } from './sketch-library-locate'
import { missingEditableSourceFontUsage, unmatchedEditableSourceFontUsage } from './font-management'
import { useHostLocalFonts } from './host-local-fonts'
import { primeFigImporter } from './fig-import-prime'
import { exportFdInWorker, importSketchWithLibraries, preparedImportFormat } from './import-file-worker'
import { SourcePageInspector } from './SourcePageInspector'
import { nativeSketchCapabilities } from './native-sketch-capabilities'
import { alignmentAvailability } from './alignment-availability'
import { requestSettingsSection, subscribeSettingsSection, type SettingsSection } from './settings-section'
import { PanelResizeHandle, useAdaptivePanels } from './AdaptivePanels'
import { useBodyWorkspaceState } from './workspace-body-state'
import { interfaceText, interfacePreference, useInterfacePreferences } from './interface-preference'
import { applyInterfaceLayoutShortcut } from './layout-shortcut'
import { useDesktopInterfaceSync } from './desktop-interface-sync'
import { useLayoutTransition } from './layout-transition'
import { bindEditorSettings } from './settings-preference'
import { WorkspaceRootControls } from './WorkspaceRootControls'
import { getShortcutProfile, isShortcutProfileExplicit, useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import { getPrototypeTab, setPrototypeTab, subscribePrototypeTab } from './prototype-chrome'
import { inlinePrototypePreviewChord, pageHasFrame, presentPrototypeChord, prototypePlaybackReady } from './prototype-playback-shortcut'
import { resolveInitialFigmaStartNode } from './prototype-preview-layout'
import { allParents } from './geometry'
import { effectiveShortcutOverrides, shortcutPlatform, toolShortcutLabel, shortcutLabel, shortcutLabels, formatShortcutCombo, resolveShortcut } from './shortcut-profiles'
import { platformModifierText } from './interface-messages'
import { useNativeEditorMenu } from './native-editor-menu'
import { shortcutTargetOwnsKeyboard } from './editor-shortcuts'
import { NativeAutomationDialog } from './AutomationPanelLauncher'
import { DesignAgentLauncher } from './design-ai/DesignAgentLauncher'
import { getAgentDock, openAgentDock, subscribeAgentDock } from './design-ai/design-agent-dock'
import { listenForAgentTargets } from './design-ai/agent-target-listener'; import { rollbackAiCheckpointDocument } from './design-ai/ai-checkpoints'
import { PropertiesWorkspace, workspaceLayoutHosts } from './WorkspaceLayoutHosts'
import { editorBottomChrome } from './figma-toolbar-layout'
import { UiModeSwitch } from './UiModeSwitch'
import { MenuSelect } from './MenuSelect'
import { bindFindColor, requestFindColor } from './sketch-find-color'
import type { LibrarySession } from './SketchLibraryReplacement'
import { type ReplaceSelection } from './sketch-replace-selection'
import { sketchReplacementTarget, type SketchReplacementTarget } from './sketch-replacement-target'
import { resetSketchLayerStyle } from './sketch-layer-style'
import { resetSketchTextStyle, subscribeOpenAssetInView } from './sketch-text-style'; import { insertSketchComponents } from './sketch-insert-components'
import { matchesTypefaceShortcut, sketchTextStyleInsertionChord } from './typeface-shortcut'
import { AppStatusFooter, ExportAssetPreviewModal } from './app-status-chrome'
export { ExportAssetPreviewModal } from './app-status-chrome'
import { activateTool } from './tool-activation'
import { reconcileUiModeTool, resetHomeCanvasSessions, resetUiModeRuntime } from './ui-mode-switch-cleanup'
import { readStartupPreview, writeStartupPreview, type StartupPreview, type PreviewPixels } from './startup-preview'
import {useLocalWindows,LocalWindowControl} from './LocalWindows'
import {applyDeepLinkNavigation,openDeepLink,type DeepLinkTarget} from './deep-link-navigation'
import { boardToolNames } from './board-tools'
import { WorkspaceTabs } from './WorkspaceTabs'
import { PendingEditContext } from './pending-edit-context'
import { isTextEditorKeepAliveTarget } from './text-editor-keep-alive'
import { cancelPendingOperations, commitPendingEdits, commitPendingEditsAtPointer, hasPendingEdits, pendingEditOwnsTarget, subscribePendingEdits } from './pending-edits'
import { createSidebarChromeCommands, registerChromeCommands, runChromeCommand } from './chrome-commands'
import { editableOwnsKeyboard, modalOwnsKeyboard } from './modal-keyboard'
import type { DesignToolsTab } from './DesignTools'
import { sketchPreviewStart } from './sketch-prototype-actions'
import { bindExportSelectedRequest } from './export-request'
import { bindCheckDesignsRequest, type DesignCheckScope, type DesignCheckVisual } from './check-designs-request'
import { WorkspaceRail, ToolPopover, type WorkspaceSection } from './EditorChrome'
import { DesktopTitleBar } from './DesktopTitleBar'
import { EditableContextMenuHost } from './EditableContextMenuHost'
import { savingPreference, useSavingPreferences } from './saving-preferences'; import { SketchToolbarNotices } from './SketchToolbarNotices'; import { applyDefaultExportPreset } from './export-presets'
import { WorkspaceTools, type WorkspaceToolGroup } from './WorkspaceTools'
import { loadPrototypePlayer } from './design-tools-loaders'
import { DeferredPanel } from './deferred-panel'
import { ExportDialogFallback } from './export-dialog-fallback'
import { BackgroundLocalSave } from './background-local-save'
import { BufferedAutosave } from './buffered-autosave'
const DocumentHistoryDialog = lazy(() => import('./DocumentHistoryDialog').then(m => ({ default: m.DocumentHistoryDialog })))
import { actionableImportWarnings } from './import-warning-policy'
import type { MultiPageTiffImportRequest } from './TiffPagePickerDialog'
import { requestLayerFind } from './layer-find-session'
import { armSketchShapeTool, dispatchEditorCommand, resolveDesktopEditorCommand, type EditorCommand } from './editor-commands'
import { localizedToolLabel } from './tool-registry'
import { CanvasFreehandToolbar } from './CanvasFreehandToolbar'
import { canvasText } from './canvas-interface-messages'
import { useFigExportReview } from './FigExportReview'
import { fileMenuText } from './file-menu-messages'
import { useSketchExportReview } from './SketchExportReview'
import { canvasMenuItems } from './canvas-menu-model'
import { ActivityBanner, EmptyCanvas } from './ActivityBanner'
import { DocumentOpening, documentOpeningSuppressesCanvasLoading, openingMatches, useDocumentOpening, type DocumentOpeningStage } from './document-opening'
import { activityKind, activityLabel, activityText } from './activity-chrome'
import { type GlyphIcon } from './chrome-icons'
import { lazy, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import type { PageLinkResolver } from './PageList'
import { flushSync } from 'react-dom'
import {
  Settings as SettingsIcon,
  ChevronDown,
  Download,
  FolderOpen,
  Plus,
  Check,
  ImagePlus,
  Puzzle, Box, Spline,
  Play,
  Clapperboard,
  Braces,
  Component,
  LibraryBig, LayoutTemplate,
  Palette,
  Search,
  SlidersHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react'
import { Editor, type Tool } from './engine'
import { desktopBridge, type DesktopDelegatedOpenResult, type DesktopPendingFile, type DesktopResult, type LargeDocumentStatus, type SketchLayerAction, type DesktopCommand, type WindowSourceReference } from './desktop'
import { renderExecutionPolicy } from './kernel/client'
const PluginPanel = lazy(() => import('./plugins/PluginPanel').then(m => ({ default: m.PluginPanel })))
const WidgetCatalog = lazy(() => import('./plugins/WidgetCatalog').then(m => ({ default: m.WidgetCatalog })))
const SpecificationDialog = lazy(() => import('./SpecificationDialog').then(m => ({ default: m.SpecificationDialog })))
import { OPEN_PLUGINS_EVENT, parsePluginLaunchCommand, pluginDevAction as normalizePluginDevAction, type PluginDevAction } from './plugins/open-plugins'
import { openHomeDocumentInPreferredWindow, pluginChromeHandlers, pluginLaunchDetail, requestSketchReplacementFlow } from './sketch-app-shell-helpers'
import { OPEN_PANEL_EVENT, type CommandPanelTarget } from './command-search-copy'
import { requestReopenClosedTab } from './WorkspaceTabs'
import { DesktopCatalog } from './DesktopCatalog'
import { DesktopCloseFlow, useDesktopPromptController } from './desktop-close-flow'
import { DesktopLeaveDialog } from './DesktopLeaveDialog'
import { DesktopSession, type DesktopStatus } from './desktop-session'
import { blankForLocale, demo, uid, copyName, duplicateName, type DesignDocument } from './model'
import {
  localOpen,
  localList, localListPage,
  localSelect,
  localTrash,
  localPurge,
  localEmptyTrash,
  localSave,
  SaveCoordinator,
  type LocalRecord,
  type LocalEntry,
} from './local-store'
import { RETAINED_DOCUMENT_RELEASE_MS } from './kernel/client'
import { LARGE_DOCUMENT_RECLAIM_BYTES, reclaimRendererIdleMemory } from './renderer-memory-reclaim'
import { subscribeDesktopMemoryPressure } from './kernel/memory-pressure'
import { ensureKernelLayoutEngine, initializePicking, kernelLayoutReady, releaseResidentComponentBase } from './kernel/picking'
import { warmImportCanvas } from './kernel/import-canvas-warmup'
import { releaseRetainedHomeMemory, scheduleRetainedRelease } from './retained-release'
import { currentPreparedDocumentJson, importPreparationRuntime, isPreparedDocument, prepareDesignInWorker, prepareDocument, type PreparedDocument } from './prepared-document'
import { ErrorBoundary } from './ErrorBoundary'
import {
  MemoizedCanvas, MemoizedLayers, Inspector, SettingsDialog, ColorPanel, DesignTools, SketchComponentsView,
  SketchWindowTools, CommandSearch, ShortcutReference, SketchRunScriptDialog, SourceDocumentStatus, ImportNotice,
  SketchInsertionDialog, SketchReplacementDialog, SketchSelectionReplacementDialog, NewFromTemplateDialog,
  SketchTemplateReplacementDialog, FramePresetPanel, SketchDetachDialog, SketchImageAppearanceDialog,
  ExportRefusalChoiceDialog, SketchSymbolDialog, SketchMakeGridDialog, SketchRotateCopiesDialog,
  SketchSmartLayoutDialog, SketchSendControls, SketchDistributionDialog, SketchGridSettingsDialog,
  SketchLibraryLocate, SketchFindColor, LibraryPreview, SketchImageDialogs, SketchStyleRenameDialog,
  SketchLibraryUnlinkBanner, ReviewsPanel, SketchPrototypePopup, SketchDesktopPreview, TiffPagePickerDialog,
  CodeConnectHost, BatchRenameDialog, TextLinkDialog, NativeSketchDialog, WorkspaceLibrary, AppDesignToolbar, MemoryUsageDialog, preloadEditorChunks,
} from './app-lazy'
import type { LayerDisclosures } from './Layers'
const AnimationPanel = lazy(() => import('./AnimationPanel').then(m => ({ default: m.AnimationPanel })))
import type { AnimationSample } from './animation'
import { OpenSelectionMotion, useMotionMenu } from './motion-menu'
import { publishLiveAnimationSample } from './live-animation-preview'
import { matchesAllAssetsShortcut } from './all-assets-shortcut'
const ExportFramesPdfDialog = lazy(() => import('./ExportFramesPdfDialog').then(m => ({ default: m.ExportFramesPdfDialog })))
const SketchDataDialog = lazy(() => import('./SketchDataDialog').then(m => ({ default: m.SketchDataDialog })))
import type { PrintDialogMode } from './PrintDialog'
const PrintDialog = lazy(() => import('./PrintDialog').then(m => ({ default: m.PrintDialog })))
import { bindPrintDialogRequest, isPrintSurfaceCommand, printDialogOpen, printSurfaceUnavailable } from './print-request'
import { reportDesktopProgress } from './desktop-progress'
import { guidesLockedPreference } from './guides-preferences'
import { bindSketchDataDialog, refreshSketchData } from './sketch-data'
import { exportDocument, exportDocumentAsync, exportDocumentCommentsCsv, readDesignFile } from './persistence'
import { createImportedCopy } from './import-identity'
import { ImportOwner, importStep, type ImportRequest } from './import-ownership'
import { openAppImportDialog, type AppImportDialogMode } from './app-import-dialog'
import { FigmaMainMenu, FigmaFileHistoryItems } from './FigmaMainMenuSections'; import { FigmaHelpMenu } from './FigmaHelpMenu'; import { FigmaTitleMenu } from './FigmaTitleMenu'
import { figmaDrawPaintTools, loadAgentDock, loadCheckDesigns, loadExportPanel, loadVariablesWorkspace, toolItems, utilityToolItems } from './app-tool-catalog'
import { useSketchWorkspaceActions, type SketchTemplateTarget } from './useSketchWorkspaceActions'; import { installBuiltinSketchLibrariesIntoDocument } from './sketch-builtin-libraries'
import { ExportOwner } from './export-ownership'
export default function App({sourceWorkspace:source}:{sourceWorkspace?:SourceWorkspace}={}) {
  const workspaceCanvas = useRef<HTMLDivElement>(null)
  const previewCanvas = source?.canvas ?? workspaceCanvas
  const { locale, uiMode, figmaKeyboardLayout, figmaPropertyLabels, figmaComments, figmaAnnotations, figmaMaskOutlines, figmaFrameOutlines, figmaShowSlices, figmaEnhancedContrast, figmaScreenReader, shortcutOverrides: shortcutOverridesByScheme } = useInterfacePreferences()
  const figmaDevState = useFigmaDevMode()
  const figmaDev = uiMode === 'figma' && figmaDevState
  const [devSyntax, setDevSyntax] = useState<DevSyntax>('css')
  const germanFigmaKeyboard = uiMode === 'figma' && figmaKeyboardLayout === 'de-qwertz'
  const { Layers: WorkspaceLayers, FileMenu: WorkspaceFileMenu } = workspaceLayoutHosts[uiMode]
  const agentDock = useSyncExternalStore(subscribeAgentDock, getAgentDock, () => getAgentDock())
  const agentDockOpen = agentDock.open
  // A floating dock is position:fixed and no longer occupies the right
  // inspector column; only the docked state may hide/replace that column.
  const agentDockDocked = agentDock.open && !agentDock.floating
  // The docked chat module loads on the first open; afterwards the dock stays
  // mounted (hidden when closed) exactly like the previous always-mounted
  // static import, so toggling never restarts a chat session.
  const [agentDockMounted, setAgentDockMounted] = useState(false)
  useEffect(() => { if (agentDockOpen) setAgentDockMounted(true) }, [agentDockOpen])
  const toolbarText = canvasText[locale]
  const menuText = fileMenuText[locale]
  const commandSearchLabels = commandSearchCopy(uiMode, locale)
  const shortcutProfile = useShortcutProfile()
  const shortcutProfileMode = useShortcutProfileMode()
  const commandSearchOpen = useSyncExternalStore(subscribeCommandSearch, commandSearchSnapshot, () => 0) !== 0
  const shortcutRefOpen = useSyncExternalStore(subscribeShortcutReference, shortcutReferenceOpen, () => false)
  const figmaDrawState = useFigmaDrawMode()
  const figmaDraw = uiMode === 'figma' && figmaDrawState
  useEffect(() => () => setFigmaDrawMode(false), [])
  const shortcutContext = useMemo(() => ({ profile: shortcutProfile, platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode, figmaDraw: uiMode === 'figma' && figmaDraw, figmaDev, profileExplicit: shortcutProfileMode !== 'follow-layout' }), [shortcutProfile, shortcutProfileMode, uiMode, figmaDraw, figmaDev])
  const sourceBrowsing = !!source && !source.showLayers
  const tools = useMemo(() => toolItems.map(tool => ({ ...tool, label: localizedToolLabel(tool.id, locale, tool.label), key: toolShortcutLabel(tool.id, shortcutContext) })), [shortcutContext, locale])
  const utilityTools = useMemo(() => utilityToolItems.map(tool => ({ ...tool, label: localizedToolLabel(tool.id, locale, tool.label), key: toolShortcutLabel(tool.id, shortcutContext) })), [shortcutContext, locale])
  const [importReport, setImportReport] = useState<{ documentId: string; warnings: string[]; droppedOccurrences?: number } | null>(null)
  const [showHome, setShowHome] = useState(!source)
  const [specification, setSpecification] = useState<SpecificationSession | null>(null)
  const [newDocumentTab, setNewDocumentTab] = useState<'selected' | 'parked' | null>(null)
  const documentChooserActive = uiMode === 'figma' && showHome && newDocumentTab === 'selected'
  const documentChooser = useRef(documentChooserActive)
  documentChooser.current = documentChooserActive
  const showHomeRef = useRef(showHome); showHomeRef.current = showHome
  useEffect(() => { if (showHome) { preloadEditorChunks(); setShowAutomation(false) } }, [showHome])
  const enteredCanvas = useRef(false)
  const [homeOpenedSession, setHomeOpenedSession] = useState(-1)
  useLayoutEffect(() => {
    if (showHome) return
    enteredCanvas.current = true
    if (newDocumentTab === 'selected') setNewDocumentTab(null)
  }, [showHome, newDocumentTab])
  const [homeImportError, setHomeImportError] = useState('')
  const [libraryGap, setLibraryGap] = useState<{ file: File; error: string; documentId: string; session: number; onHome: boolean } | null>(null)
  const [startupError, setStartupError] = useState('')
  const homeSettingsFocus = useRef<HTMLElement | null>(null)
  const [findColor,setFindColor] = useState<LibrarySession['base']>()
  const [libraryPreview, setLibraryPreview] = useState<LibrarySession>()
  const [showTools, setShowTools] = useState<DesignToolsTab | false>(false); const [showMemoryUsage, setShowMemoryUsage] = useState(false)
  const openLibraries = useCallback(() => setShowTools('libraries'), [])
  const [showToolPanel, setShowToolPanel] = useState(false)
  const toolsRailTrigger = useRef<HTMLButtonElement>(null)
  const [showPresentationMenu, setShowPresentationMenu] = useState(false)
  const [variableWorkspace, setVariableWorkspace] = useState<'expanded' | 'floating' | null>(null)
  const variablesTrigger = useRef<HTMLButtonElement>(null)
  const [showCatalog, setShowCatalog] = useState(false)
  const [showWorkspaceLibrary, setShowWorkspaceLibrary] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [historyCreateMilestone, setHistoryCreateMilestone] = useState(false); const [historyInitialCompare, setHistoryInitialCompare] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>(undefined)
  useEffect(() => subscribeSettingsSection((section) => {
    setSettingsSection(section)
    setShowSettings(true)
  }), [])
  const [pluginPanelView, setPluginPanelView] = useState<'plugins' | 'widgets' | null>(null)
  const [pluginPanelMounted, setPluginPanelMounted] = useState(false)
  useEffect(() => { if (pluginPanelView === 'plugins') setPluginPanelMounted(true) }, [pluginPanelView])
  const [showAutomation, setShowAutomation] = useState(false)
  const [pluginLaunch, setPluginLaunch] = useState<{ grant?: string; pluginId?: string; command?: string; token: number } | null>(null)
  const pluginLaunchToken = useRef(0), [pluginDevRequest, setPluginDevRequest] = useState<{ action: PluginDevAction; token: number } | null>(null)
  const [sketchMode, setSketchMode] = useState<'inspect' | 'edit' | null>(null)
  const [largeDocument, setLargeDocumentState] = useState<{ file?: File; initialResult?: DesktopResult<LargeDocumentStatus>; openingToken?: number } | null>(null)
  const largeDocumentRef = useRef<{ file?: File; initialResult?: DesktopResult<LargeDocumentStatus>; openingToken?: number } | null>(null)
  const setLargeDocument = useCallback((next: { file?: File; initialResult?: DesktopResult<LargeDocumentStatus>; openingToken?: number } | null) => {
    largeDocumentRef.current = next
    setLargeDocumentState(next)
  }, [])
  const sketchCapabilities = nativeSketchCapabilities(desktopBridge())
  const [workspaceRootBusy, setWorkspaceRootBusy] = useState(false)
  const workspaceRootPending = useRef(false)
  const fileMenuTrigger = useRef<HTMLButtonElement>(null)
  const desktopCommandRef = useRef<(name: DesktopCommand) => void>(() => {})
  const windowTabsBusy = useRef(false)
  const deepLinkQueue = useRef(Promise.resolve())
  const pendingDeepLink = useRef<{ link: DeepLinkTarget; resolve: () => void } | null>(null)
  const mergePrepareBusy = useRef(false); const mergeRequestRef = useRef<string | null>(null)
  const [workspaceSection, setWorkspaceSection] = useState<WorkspaceSection>('layers')
  const [sketchComponents, setSketchComponents] = useState(false)
  const [sketchCategory, setSketchCategory] = useState<SketchComponentCategory>('symbols')
  const [sketchAssetsViewMode, setSketchAssetsViewMode] = useState<SketchComponentsViewMode>('grid')
  const assetCommand = useRef<((action:string)=>boolean) | null>(null)
  const sketchComponentSearch = useRef<HTMLInputElement>(null)
  const sketchComponentsVisible = uiMode === 'sketch' && sketchComponents && !showHome
  const [sketchZoomHost, setSketchZoomHost] = useState<HTMLDivElement | null>(null)
  const [figmaZoomHost, setFigmaZoomHost] = useState<HTMLDivElement | null>(null)
  const workspaceActions = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const dismiss = (event: Event) => {
      const target = event.target
      if (target instanceof Element && target.closest('.local-window-popover')) return
      if (workspaceActions.current && !workspaceActions.current.contains(target as Node)) workspaceActions.current.open = false
    }
    const blur = () => { if (workspaceActions.current) workspaceActions.current.open = false }
    document.addEventListener('pointerdown', dismiss, true); window.addEventListener('blur', blur)
    return () => { document.removeEventListener('pointerdown', dismiss, true); window.removeEventListener('blur', blur) }
  }, [])
  const [propertiesTab, setPropertiesTabState] = useState<'design' | 'prototype'>('design')
  const setPropertiesTab = useCallback((next: 'design' | 'prototype') => { setPropertiesTabState(next); setPrototypeTab(next) }, [])
  useEffect(() => subscribePrototypeTab(() => setPropertiesTabState(getPrototypeTab())), [])
  const [sketchPropertiesTab, setSketchPropertiesTab] = useState<'design' | 'prototype'>('design')
  const [showPrototype, setShowPrototype] = useState<{ kind: 'inline' | 'present' | 'presentation'; startNode?: string } | false>(false)
  const [sketchPreview, setSketchPreview] = useState<{ session: number; request: number; from?: string }>()
  const [showCommands, setShowCommands] = useState(false)
  const [showShapeBuilder, setShowShapeBuilder] = useState(false)
  const [showMove, setShowMove] = useState(false)
  const [showShapes, setShowShapes] = useState(false)
  const [showRegions, setShowRegions] = useState(false)
  const [showFramePresets, setShowFramePresets] = useState<'create' | 'apply' | null>(null)
  const [showNewFromTemplate, setShowNewFromTemplate] = useState(false); const [sketchTemplateTarget, setSketchTemplateTarget] = useState<SketchTemplateTarget | null>(null)
  const [selectionReplacement,setSelectionReplacement] = useState<ReplaceSelection>()
  const [sketchReplacement, setSketchReplacement] = useState<SketchReplacementTarget | null>(null)
  const [sketchInsertion, setSketchInsertion] = useState<SketchInsertionAnchor | null>(null)
  const [sketchSymbol, setSketchSymbol] = useState<SketchSymbolTarget | null>(null)
  const [showDrawing, setShowDrawing] = useState(false)
  const [showUtility, setShowUtility] = useState(false)
  const [lastShapeTool, setLastShapeTool] = useState<Tool>('rectangle')
  const [lastMoveTool, setLastMoveTool] = useState<Tool>('select')
  const [lastRegionTool, setLastRegionTool] = useState<Tool>('frame')
  const [lastDrawingTool, setLastDrawingTool] = useState<Tool>('pen')
  const [lastUtilityTool, setLastUtilityTool] = useState<Tool>('eraser')
  const [showColor, setShowColor] = useState(false)
  const [colorPanelTab, setColorPanelTab] = useState<'general' | 'color' | 'fonts' | 'libraries'>('color')
  const [showExport, setShowExport] = useState(false)
  const [exportEntry, setExportEntry] = useState<'merged' | 'assets' | 'selection-presets' | 'page'>('merged')
  const [showSketchData, setShowSketchData] = useState(false)
  const [showAnimation, setShowAnimation] = useState(false)
  const [desktop] = useState(desktopBridge); const savingPrefs = useSavingPreferences()
  const workspaceStorageId = useHomeWorkspaceStorageId(desktop)
  const appMenuBarVisible = desktop?.platform === 'linux' || desktop?.platform === 'win32'
  const insetWindowControls = !!desktop && /Mac OS X/.test(navigator.userAgent)
  const adaptivePanels = useAdaptivePanels(insetWindowControls)
  const ownsWorkspaceShell = !(largeDocument && desktop?.largeDocument)
  useLayoutTransition(uiMode, ownsWorkspaceShell)
  // #2696 / #4679: Electron native chrome (titlebar, menus, system dialogs) follows
  // the same Light/Dark/System choice and feeds nativeTheme state back for System mode.
  const nativeAppearance = adaptivePanels.preferences.sketchAppearance
  useEffect(() => {
    const setSavingPreferences = desktop?.setSavingPreferences
    if (!setSavingPreferences) return
    const sync = () => {
      const { autoSave, autosaveIdleMs, recoveryLimit } = savingPreference.getSnapshot()
      void Promise.resolve(setSavingPreferences({ autoSave, autosaveIntervalMs: autosaveIdleMs, recoveryLimit })).catch(error => { recordLocalError('desktop', error) })
    }
    sync()
    return savingPreference.subscribe(sync)
  }, [desktop])
  useEffect(() => {
    if (!desktop?.setAppearance || !ownsWorkspaceShell) return
    let cancelled = false
    void desktop.setAppearance(nativeAppearance).then(
      result => {
        if (!cancelled && result?.status === 'ok') applyNativeSystemAppearance(result)
      },
      () => undefined,
    )
    return () => { cancelled = true }
  }, [desktop, nativeAppearance, ownsWorkspaceShell])
  const showLayers = adaptivePanels.leftOpen
  const setShowLayers = adaptivePanels.setLeftOpen
  const panelText = interfaceText[adaptivePanels.preferences.locale]
  const sketchLayersAction = useRef<((action: SketchLayerAction) => void) | undefined>(undefined)
  const layerDisclosures = useRef<LayerDisclosures | undefined>(undefined)
  const [minimized, setMinimized] = useState({ figma: false, sketch: false })
  const uiMinimized = minimized[uiMode]
  const setUiMinimized = useCallback((value: boolean | ((current: boolean) => boolean)) => {
    setMinimized(old => ({ ...old, [uiMode]: typeof value === 'function' ? value(old[uiMode]) : value }))
  }, [uiMode])
  const [figmaHidden, setUiHidden] = useState(false)
  const uiHidden = uiMode === 'figma' && figmaHidden
  useLayoutEffect(() => {
    if (!uiHidden) return
    const active = document.activeElement
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
    if (!(active instanceof HTMLElement) || !canvas || active === canvas || canvas.contains(active)) return
    if (active.closest('.editor-header, .properties-workspace, .adaptive-layers-shell, .floating-toolbar, .canvas-panel-toggles, .workspace-rail, nav[data-workspace-tabs]'))
      canvas.focus({ preventScroll: true })
  }, [uiHidden])
  const showInspector = adaptivePanels.rightOpen
  const setShowInspector = adaptivePanels.setRightOpen
  const newBlankDocument = useCallback((withBuiltinLibraries = true) => {
    const prefs = interfacePreference.getSnapshot()
    const document = blankForLocale(prefs.locale, undefined, prefs.uiMode === 'sketch' ? prefs.sketchNewDocumentColorProfile : undefined)
    return withBuiltinLibraries && prefs.uiMode === 'sketch' ? installBuiltinSketchLibrariesIntoDocument(document) : document
  }, [])
  const [editor] = useState(() => source?.editor || new Editor(newBlankDocument(kernelLayoutReady())))
  useLayoutEffect(() => {
    if (!showHome) return
    setSketchInsertion(null); setShowSketchData(false); resetHomeCanvasSessions(editor)
    setShowHistory(false); setHistoryCreateMilestone(false); setHistoryInitialCompare(false); setShowExport(false); setExportEntry('merged'); setShowFramesPdf(false); setPrintDialogMode(null); setShowTools(false); setShowMemoryUsage(false); setShowFramePresets(null); setShowShapeBuilder(false); setShowColor(false)
  }, [editor, showHome])
  const motionMenu = useMotionMenu(editor, !showHome && !sketchComponentsVisible && !sourceBrowsing && !figmaDev, showAnimation, setShowAnimation)
  const requestSketchPreview = useCallback((from?: string) => {
    if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
    if (!sketchPreviewStart(editor.state.doc, editor.state.page, from ?? editor.state.selection[0])) {
      editor.notify('当前页面没有可预览的画框', { key: 'prototypeNoFrames' }); return
    }
    setSketchPreview(current => ({ session: editor.sessionGeneration, from, request: (current?.request ?? 0) + 1 }))
  }, [editor])
  const {
    activity: openingActivity, begin: beginOpening, canvas: openingCanvas,
    settle: settleOpening, cancelReading: cancelOpeningRead,
  } = useDocumentOpening()
  const prepareOpeningCanvas = useCallback((token: number) => {
    openingCanvas(token, { document: editor.state.doc, pageId: editor.state.page, epoch: editor.sessionGeneration })
  }, [editor, openingCanvas])
  const ownedOpening = openingActivity?.phase === 'canvas' && openingActivity.target !== 'source' ? openingActivity.token : undefined
  const activeCanvasOpening = openingActivity?.phase === 'canvas' && openingActivity.target !== 'source' && openingMatches(openingActivity.target, {
    document: editor.state.doc, pageId: editor.state.page, epoch: editor.sessionGeneration,
  }) ? openingActivity.token : undefined
  useLayoutEffect(() => {
    if (ownedOpening !== undefined && activeCanvasOpening === undefined) settleOpening(ownedOpening, 'failed')
  }, [activeCanvasOpening, ownedOpening, settleOpening])
  const largeOpeningToken = openingActivity && openingActivity.phase !== 'ready' &&
    openingActivity.token === largeDocument?.openingToken ? openingActivity.token : undefined
  const onLargeOpening = useCallback((stage: DocumentOpeningStage) => {
    if (largeOpeningToken === undefined) return
    if (stage === 'canvas') openingCanvas(largeOpeningToken, 'source')
    else settleOpening(largeOpeningToken, stage)
  }, [largeOpeningToken, openingCanvas, settleOpening])
  const beginDesktopOpening = useCallback(() => {
    const token = beginOpening('open')
    return {
      adopted: () => prepareOpeningCanvas(token),
      finish: (opened: boolean) => {
        if (opened) cancelOpeningRead(token)
        else settleOpening(token, 'failed')
      },
    }
  }, [beginOpening, prepareOpeningCanvas, cancelOpeningRead, settleOpening])
  async function openWebDesign(open: () => Promise<boolean>) {
    const progress = beginDesktopOpening()
    let opened = false
    try {
      opened = await open()
      if (opened) progress.adopted()
      return opened
    } finally { progress.finish(opened) }
  }
  useLayoutEffect(() => {
    if (!showShapeBuilder) return
    setShowShapeBuilder(false)
    void activateTool(editor, 'shape-builder')
  }, [showShapeBuilder, editor])
  const inspectedMode = useRef(false)
  useEffect(() => {
    if (figmaDev === inspectedMode.current) return
    inspectedMode.current = figmaDev
    if (!figmaDev) return
    setShowAnimation(false)
    setFigmaDrawMode(false)
    editor.set({ tool: 'select' })
    setShowInspector(true)
    setUiMinimized(false)
    setVariableWorkspace(null)
  }, [figmaDev, editor, setShowInspector])
  useEffect(() => {
    if (largeDocument || source) return
    editor.setMutationRestriction(figmaDev ? '开发模式只能查看，不能修改文档' : undefined, 'figma-dev')
    return () => { editor.setMutationRestriction(undefined, 'figma-dev') }
  }, [figmaDev, editor, largeDocument, source])
  const editText = useRef<((id: string) => void) | null>(null)
  const toggleUi = useCallback(() => {
    if (hasPendingEdits(editor) || editor.interactionActive) return false
    setUiMinimized(value => !value)
    return true
  }, [editor, setUiMinimized])
  const toggleFigmaChrome = useCallback(() => {
    if (hasPendingEdits(editor) || editor.interactionActive) return false
    setUiHidden(value => !value)
    return true
  }, [editor])
  const changeInterfaceScale = useCallback((command: 'interface-scale-in' | 'interface-scale-out' | 'interface-scale-reset') => {
    const cur = interfacePreference.getSnapshot().interfaceScale ?? 1
    const next = command === 'interface-scale-reset' ? 1 : command === 'interface-scale-in' ? cur + 0.1 : cur - 0.1
    interfacePreference.set({ interfaceScale: next })
    return true
  }, [])
  useEffect(() => {
    if (!desktop?.setInterfaceLocale || !ownsWorkspaceShell) return
    let disposed = false, previous: string | undefined
    const synchronize = () => {
      if (!interfacePreference.hasSavedLocale()) return
      const locale = interfacePreference.getSnapshot().locale
      if (locale === previous) return
      previous = locale
      void desktop.setInterfaceLocale!(locale).then(result => {
        if (!disposed && result.status === 'error') editor.notify(result.message)
      }).catch(error => { if (!disposed) editor.notify(String(error)) })
    }
    synchronize()
    const unsubscribe = interfacePreference.subscribe(synchronize)
    return () => { disposed = true; unsubscribe() }
  }, [desktop, editor, ownsWorkspaceShell])
  useEffect(() => {
    if (!desktop?.setFigmaKeyboardLayout || !ownsWorkspaceShell) return
    let active = true
    void desktop.setFigmaKeyboardLayout(figmaKeyboardLayout).then(result => {
      if (active && result.status === 'error') editor.notify(result.message)
    }).catch(error => { if (active) editor.notify(String(error)) })
    return () => { active = false }
  }, [desktop, editor, figmaKeyboardLayout, ownsWorkspaceShell])
  useEffect(() => {
    if (!desktop?.setShortcutOverrides || !ownsWorkspaceShell) return
    let active = true
    void desktop.setShortcutOverrides(effectiveShortcutOverrides(shortcutContext)).then(result => {
      if (active && result.status === 'error') editor.notify(result.message)
    }).catch(error => { if (active) editor.notify(String(error)) })
    return () => { active = false }
  }, [desktop, editor, shortcutOverridesByScheme, shortcutContext, figmaKeyboardLayout, ownsWorkspaceShell])
  useEffect(() => {
    if (!desktop?.setFigmaPropertyLabels || !ownsWorkspaceShell) return
    let active = true
    void desktop.setFigmaPropertyLabels(figmaPropertyLabels).then(result => {
      if (active && result.status === 'error') editor.notify(result.message)
    }).catch(error => { if (active) editor.notify(String(error)) })
    return () => { active = false }
  }, [desktop, editor, figmaPropertyLabels, ownsWorkspaceShell])
  useEffect(() => desktopPet.bind(editor), [editor])
  useEffect(() => { bindEditorSettings(editor); return bindSketchDataDialog(editor, () => { if (uiMode !== 'sketch' || showHome) return false; setShowSketchData(true); return true }) }, [editor, uiMode, showHome])
  const [exports] = useState(() => new ExportOwner())
  const [showFramesPdf, setShowFramesPdf] = useState(false)
  // Multi-page TIFF pickers are queued so every file read from one batch gets
  // its own visible confirm/cancel step instead of overwriting earlier files (#3403).
  const [pendingTiffImports, setPendingTiffImports] = useState<MultiPageTiffImportRequest[]>([])
  const tiffImportSequence = useRef(0)
  const queueTiffImport = useCallback((request: Omit<MultiPageTiffImportRequest, 'id'>) => {
    tiffImportSequence.current += 1
    const id = `tiff-import-${tiffImportSequence.current}`
    setPendingTiffImports(previous => [...previous, { ...request, id }])
  }, [])
  const [printDialogMode, setPrintDialogMode] = useState<PrintDialogMode | null>(null)
  const [sketchImageAppearance, setSketchImageAppearance] = useState<SketchImageAppearancePrompt | null>(null)
  const [exportRefusalChoice, setExportRefusalChoice] = useState<ExportRefusalChoicePrompt | null>(null)
  const [exportRefusalChoiceBusy, setExportRefusalChoiceBusy] = useState(false)
  const figReview = useFigExportReview(locale, editor)
  const sketchReview = useSketchExportReview(locale)
  const [sketchImageAppearanceBusy, setSketchImageAppearanceBusy] = useState(false)
  const exportAsset = useSyncExternalStore(exports.subscribe, exports.getSnapshot)
  useEffect(() => {
    void desktop?.setGuidesLocked?.(guidesLockedPreference.getSnapshot()).catch(error => { recordLocalError('desktop', error) })
  }, [desktop])
  useEffect(() => {
    if (showHome) void desktop?.clearRepresentedFile?.().catch(error => { recordLocalError('desktop', error) })
  }, [desktop, showHome])
  useLayoutEffect(() => {
    exports.activate(editor)
    return () => exports.dispose()
  }, [editor, exports])
  const openExportPanel = useCallback((entry: 'merged' | 'assets' | 'selection-presets' | 'page' = 'merged') => {
    setExportEntry(entry)
    if (source) source.prepareExport(() => setShowExport(true))
    else setShowExport(true)
  }, [source])
  const handleOpenDocumentColors = useCallback(() => {
    if (!source && commitPendingEdits(editor)) {
      setColorPanelTab('color')
      setShowColor(true)
    }
  }, [editor, source])
  const handleOpenDocumentFonts = useCallback(() => {
    if (!source && commitPendingEdits(editor)) {
      setColorPanelTab('fonts')
      setShowColor(true)
    }
  }, [editor, source])
  const handleOpenPageStyles = useCallback(() => {
    setShowTools('styles')
  }, [])
  const handleOpenPageExport = useCallback(() => {
    openExportPanel()
  }, [openExportPanel])
  const handleRelaunchPlugin = useCallback(({ pluginId, command }: { pluginId: string; command?: string }) => {
    pluginLaunchToken.current += 1
    setPluginLaunch({ pluginId, command, token: pluginLaunchToken.current })
    setPluginPanelView('plugins')
  }, [])
  useEffect(() => bindExportSelectedRequest(editor, scope => openExportPanel(scope)), [editor, openExportPanel])
  useEffect(() => bindPrintDialogRequest(editor, mode => { if (printSurfaceUnavailable(source)) return; setMenu(false); setPrintDialogMode(mode) }), [editor, source])
  const { generateExport, generateSketchExport, generateFigExport, generateSketchImageAppearanceExport, generateRefusalChoiceExport } = createExportActions({
    editor, uiMode, locale, exports, setSketchImageAppearance, setExportRefusalChoice, exportRefusalChoiceBusy, setExportRefusalChoiceBusy,
    figReview, sketchReview, sketchImageAppearanceBusy, setSketchImageAppearanceBusy,
    setMenu: open => setMenu(open), currentLibrary: () => libraryWorkspace.library,
  })
  function handleRefreshSketchData() {
    if (!commitPendingEdits(editor)) return
    try {
      const { refreshed } = refreshSketchData(
        editor,
        editor.state.selection.length ? editor.state.selection : undefined,
      )
      editor.notify(refreshed > 0
        ? (locale === 'en' ? `Refreshed ${refreshed} bound layers.` : `已刷新 ${refreshed} 个绑定图层的数据`)
        : (locale === 'en' ? 'No bound Data layers found in scope.' : '当前范围内没有已绑定数据集的图层'))
    } catch (error) {
      editor.notify(error instanceof Error ? error.message : String(error))
    }
  }
  const [fileImports] = useState(() => new ImportOwner())
  const importMode = useRef<'open' | 'append'>('open')
  const pickingImportDialog = useRef(false)
  async function importDesignFile(f: File, mode: 'open' | 'append' = 'open', options?: { openInNewTab?: boolean }): Promise<boolean> {
    if(source){
      if(mode==='open'){await source.openFile(f);return true}
      editor.notify('当前源画板尚不支持追加保存；已有内容已保留。');return false
    }
    const fileSessionBusy = desktopSession?.status.busy ?? desktopStatus.busy
    if(mode==='open'&&desktopBridge()?.largeDocument&&useFileBackedSource(/\.(json|sketch)$/i.exec(f.name)?.[0].toLowerCase()??'',f.size,documentCapacity().documentBytes)){
      if(!ready||switching||fileSessionBusy||!commitPendingEdits(editor)||editor.interactionActive){editor.notify('请结束当前操作后打开文件');return false}
      setLargeDocument({ file: f, openingToken: beginOpening('import') });return true
    }
    const trace = beginEditorAction(editor, CanvasAction.import, ActionSource.menu, 312)
    const diagnostic = beginImportDiagnostic(f, mode, trace)
    trace.result(ActionOutcome.cancelled, ActionReason.unobserved)
    let trackImport = false
    try {
    if(!ready || switching || fileSessionBusy || editor.interactionActive){trace.result(ActionOutcome.blocked, ActionReason.busy);editor.notify('请结束当前操作后打开文件', { key: 'openBlockedActiveOperation' });return false}
    trackImport = true
    setImporting(true)
    if (mode === 'open' && f.size >= LARGE_DOCUMENT_RECLAIM_BYTES) reclaimRendererIdleMemory(desktopSession)
    reportDesktopProgress(0.15)
    const request = fileImports.begin(editor)
    const openingToken = beginOpening('import')
    let openingSourceFile = false
    const showImportedCanvas = () => {
      if (!request.isLatest()) return
      prepareOpeningCanvas(openingToken)
      setImporting(false)
    }
    setHomeImportError('')
    setLibraryGap(null)
    diagnostic.bindRequest(request)
    try {
      const importedFormat: HomeDesignFormat | undefined = /\.(fig|jam|deck)$/i.test(f.name)
        ? 'fig'
        : /\.sketch$/i.test(f.name)
          ? 'sketch'
          : /\.fd$/i.test(f.name)
            ? 'fd'
            : undefined
      const open = async (document: DesignDocument | PreparedDocument, warnings: string[], droppedOccurrences?: number) => {
        const opened = await diagnostic.wait(
          ImportStage.open,
          () => options?.openInNewTab
            ? createNewDocument(document, request, showImportedCanvas)
            : switchDocument(document, undefined, true, request, showImportedCanvas),
        )
        if (opened) {
          trace.result(ActionOutcome.observed)
          if (importedFormat) localHomeMetaStore.setEntryFormat(document.id, importedFormat)
        }
        // The reading overlay closes in `finally`, so an import that resolved
        // without adopting the document must never end without a reason.
        // A retired request stays silent; a current one reports the refusal.
        if (!opened && request.isCurrent() && !request.signal.aborted)
          throw new Error(locale === 'en'
            ? 'The imported design could not be opened. The current document is retained; finish the current operation and import again.'
            : '导入的设计未能打开。当前文档已保留；请结束当前操作后重新导入。')
        const actionable = actionableImportWarnings(warnings)
        if (opened && request.isLatest() && editor.state.doc.id === document.id && actionable.length) {
          setImportReport({ documentId: document.id, warnings: actionable, ...(droppedOccurrences !== undefined ? { droppedOccurrences } : {}) })
          editor.notify('导入完成，可以继续编辑', { key: 'designImportComplete' })
        }
        return opened
      }
      const format = mode === 'open' && desktopSession ? preparedImportFormat(f.name) : undefined
      const retire = format === 'fig' && !kernelLayoutReady() ? primeFigImporter(f, request.signal) : undefined
      if (format) {
        try { await ensureKernelLayoutEngine(); request.assertCurrent() }
        catch (error) { retire?.(); throw error }
      }
      const runtime = format ? importPreparationRuntime() : undefined
      if (!runtime) retire?.()
      if (format && runtime) {
        const warm = (format === 'fig' || format === 'sketch') && showHome && !enteredCanvas.current
          ? warmImportCanvas(editor, request) : undefined
        let opened = false
        try {
          const { prepared, warnings, droppedOccurrences, saveConversion } = await importStep(request, () =>
            prepareDesignInWorker(f, format, runtime, request.signal, request.isCurrent, diagnostic, warm?.stage))
          warm?.bind(prepared.id)
          opened = await open(prepared, warnings, droppedOccurrences)
          if (opened && request.isLatest()) saveConversion?.()
        } finally { retire?.(); warm?.finish(opened) }
        return opened
      }
      const imported = await importStep(request, () => readDesignFile(f, request.signal, diagnostic))
      request.assertCurrent()
      const document = diagnostic.run(ImportStage.copy, () => createImportedCopy(imported.document))
      if (mode === 'append') {
        if (!commitPendingEdits(editor)) { trace.result(ActionOutcome.blocked, ActionReason.validation); return false }
        request.assertCurrent()
        const revision = editor.state.version
        const roots = diagnostic.run(ImportStage.commit, () => editor.appendDocument(document))
        if (editor.state.version !== revision) showImportedCanvas()
        trace.result(editor.state.version !== revision ? ActionOutcome.committed : ActionOutcome.unchanged)
        const actionable = actionableImportWarnings(imported.warnings)
        setImportReport(actionable.length ? { documentId: editor.state.doc.id, warnings: actionable, ...(imported.droppedOccurrences !== undefined ? { droppedOccurrences: imported.droppedOccurrences } : {}) } : null)
        editor.notify(`已追加 ${roots.length} 组内容，可整体拖动；撤销可移除此轮导入`, { key: 'importedGroupsAppended', count: roots.length, nodeIds: roots })
        return true
      }
      return await open(document, imported.warnings, imported.droppedOccurrences)
    } catch (error) {
      const retired = request.signal.aborted || !request.isCurrent()
      const cancelled = diagnostic.fail(error, retired) === ImportFailure.cancelled
      trace.result(cancelled ? ActionOutcome.cancelled : ActionOutcome.rejected, cancelled ? ActionReason.superseded : ActionReason.validation)
      if (!cancelled && request.isCurrent()) {
        if(mode==='open'&&desktopBridge()?.largeDocument&&/\.(json|sketch)$/i.test(f.name)&&(isDocumentCapacityError(error)||/archive resource limit:|Sketch archive: Limit(?!\("legacy SQLite archive"\))/.test(String(error)))){
          openingSourceFile = true
          setLargeDocument({ file: f, openingToken });return true
        }
        desktopPet.event('error')
        const raw = error instanceof Error ? error.message : String(error)
        // Archive parser internals stay diagnostic-only. The localized notice
        // preserves the existing atomic rejection and, on a canvas, says the
        // current edits are retained.
        const reason = importFailureText(error, locale, !showHome) ?? raw
        const block = mode === 'open' && /\.sketch$/i.test(f.name) ? sketchOpenBlock(raw) : null
        if (block) setLibraryGap({ file: f, error: raw, documentId: editor.state.doc.id, session: editor.sessionGeneration, onHome: showHomeRef.current })
        else { editor.notify(reason, importInputStatus(error)); if (showHomeRef.current) setHomeImportError(reason) }
      }
      settleOpening(openingToken, 'failed')
      return false
    }
    finally {
      request.finish()
      if (!openingSourceFile) cancelOpeningRead(openingToken)
    }
    } finally { if (trackImport) { setImporting(false); reportDesktopProgress(-1) } trace.finish() }
  }
  async function importImageFiles(files: File[]) {
    const trace = beginEditorAction(editor, CanvasAction.import, ActionSource.menu, 313)
    const diagnostics: ImportDiagnostic[] = []
    try {
      if (!ready || editor.interactionActive) { trace.result(ActionOutcome.blocked, ActionReason.notReady); editor.notify('请结束当前操作后导入图片', { key: 'imageImportBlockedActiveOperation' }); return }
      if (!commitPendingEdits(editor)) { trace.result(ActionOutcome.blocked, ActionReason.validation); return }
      setImporting(true)
      const canvas = document.querySelector<HTMLElement>('[data-testid=canvas]')
      const anchor = captureImageImportAnchor(editor, { width: canvas?.clientWidth ?? 0, height: canvas?.clientHeight ?? 0 })
      const colorManagement = editor.state?.doc?.colorManagement
      const maxPixels = colorManagement ? 8_388_608 : 16_777_216
      const session = editor.sessionGeneration, pageId = editor.state.page
      const regularFiles: File[] = []
      const tiffRow = createTiffRowCascade()
      for (const file of files) {
        const multiTiff = await inspectMultiPageTiffFile(file)
        if (editor.sessionGeneration !== session || editor.state.page !== pageId) throw new StaleImageImport()
        if (multiTiff) {
          // Cascade extra TIFF rows below earlier ones so every confirmed file
          // stays visible instead of stacking exactly on the first file.
          const maxHeight = Math.max(...multiTiff.pages.map(page => page.height))
          queueTiffImport({ fileName: file.name, data: multiTiff.data, pages: multiTiff.pages, anchor: tiffRow(anchor, maxHeight), colorManagement })
        } else {
          regularFiles.push(file)
        }
      }
      if (!regularFiles.length) { trace.result(ActionOutcome.observed); return }
      const result = await appendImageFiles(editor, regularFiles, anchor, async file => {
        const image = await imageData(file, maxPixels, colorManagement)
        return {
          uri: image.data, width: image.width, height: image.height,
          ...(image.animation === 'first-frame' ? { animation: image.animation } : {}),
        }
      }, file => { const diagnostic = beginImportDiagnostic(file, 'append', trace); diagnostics.push(diagnostic); return diagnostic })
      trace.result(result.status === 'committed' ? ActionOutcome.committed : result.status === 'rejected' ? ActionOutcome.rejected : ActionOutcome.unchanged, result.status === 'rejected' ? ActionReason.validation : ActionReason.none)
    } catch (error) {
      const cancelled = error instanceof StaleImageImport || (diagnostics.length > 0 && diagnostics.every(diagnostic => diagnostic.fail(error) === ImportFailure.cancelled))
      trace.result(cancelled ? ActionOutcome.cancelled : ActionOutcome.rejected,
        cancelled ? ActionReason.superseded : ActionReason.validation)
      if (cancelled) editor.notify('图片导入期间画布已变化，请重新导入')
      else {
        const raw = error instanceof Error ? error.message : String(error)
        const detail = importFailureText(error, locale, true) ?? raw
        const status = importInputStatus(error)
        editor.notify(status || detail !== raw ? detail : `图片导入失败: ${detail}`, status || { key: 'imageImportFailed', error: detail })
      }
    } finally { setImporting(false); trace.finish() }
  }
  async function importDroppedFiles(files: File[], point: { x: number; y: number }, skippedCount = 0) {
    const trace = beginEditorAction(editor, CanvasAction.import, ActionSource.menu, 313)
    const diagnostics: ImportDiagnostic[] = []
    try {
      if (!ready || editor.interactionActive) { trace.result(ActionOutcome.blocked, ActionReason.notReady); editor.notify('请结束当前操作后导入图片', { key: 'imageImportBlockedActiveOperation' }); return }
      if (!commitPendingEdits(editor)) { trace.result(ActionOutcome.blocked, ActionReason.validation); return }
      setImporting(true)
      const colorManagement = editor.state?.doc?.colorManagement
      const maxPixels = colorManagement ? 8_388_608 : 16_777_216
      const session = editor.sessionGeneration, pageId = editor.state.page
      const regularFiles: File[] = []
      const tiffRow = createTiffRowCascade()
      for (const file of files) {
        const multiTiff = await inspectMultiPageTiffFile(file)
        if (editor.sessionGeneration !== session || editor.state.page !== pageId) throw new StaleImageImport()
        if (multiTiff) {
          // Cascade extra TIFF rows below earlier ones so every confirmed file
          // stays visible instead of stacking exactly on the first file.
          const maxHeight = Math.max(...multiTiff.pages.map(page => page.height))
          queueTiffImport({ fileName: file.name, data: multiTiff.data, pages: multiTiff.pages, anchor: tiffRow(point, maxHeight), colorManagement })
        } else {
          regularFiles.push(file)
        }
      }
      if (!regularFiles.length) { trace.result(ActionOutcome.observed); return }
      const result = await appendDroppedFiles(editor, regularFiles, point, async file => {
        const image = await imageData(file, maxPixels, colorManagement)
        return {
          uri: image.data, width: image.width, height: image.height,
          ...(image.animation === 'first-frame' ? { animation: image.animation } : {}),
        }
      }, file => { const diagnostic = beginImportDiagnostic(file, 'append', trace); diagnostics.push(diagnostic); return diagnostic }, skippedCount)
      if (result.status === 'committed' && result.warnings?.length) {
        const actionable = actionableImportWarnings(result.warnings)
        if (actionable.length) setImportReport({ documentId: editor.state.doc.id, warnings: actionable })
      }
      trace.result(result.status === 'committed' ? ActionOutcome.committed : result.status === 'rejected' ? ActionOutcome.rejected : ActionOutcome.unchanged, result.status === 'rejected' ? ActionReason.validation : ActionReason.none)
    } catch (error) {
      const cancelled = error instanceof StaleImageImport || (diagnostics.length > 0 && diagnostics.every(diagnostic => diagnostic.fail(error) === ImportFailure.cancelled))
      trace.result(cancelled ? ActionOutcome.cancelled : ActionOutcome.rejected,
        cancelled ? ActionReason.superseded : ActionReason.validation)
      if (cancelled) editor.notify('图片导入期间画布已变化，请重新导入')
      else {
        const raw = error instanceof Error ? error.message : String(error)
        const detail = importFailureText(error, locale, true) ?? raw
        const status = importInputStatus(error)
        editor.notify(status || detail !== raw ? detail : `导入失败: ${detail}`, status || { key: 'imageImportFailed', error: detail })
      }
    } finally { setImporting(false); trace.finish() }
  }
  async function placeVideoFiles(list: File[]) {
    const videos = list.filter(file => /\.(webm|mp4)$/i.test(file.name))
    const unsupported = list.filter(file => /\.(mov|m4v)$/i.test(file.name))
    if (unsupported.length)
      editor.notify(locale === 'en'
        ? 'QuickTime MOV/M4V video fills are not supported; use WebM or MP4'
        : '暂不支持 QuickTime MOV/M4V 视频填充，请使用 WebM 或 MP4')
    await appendVideoFiles(editor, videos, error => {
      if (error instanceof StaleImageImport) editor.notify('图片导入期间画布已变化，请重新导入')
      else { const detail = error instanceof Error ? error.message : '视频导入失败'; editor.notify(detail, { key: 'imageImportFailed', error: detail }) }
    })
  }
  const placeVideoInput = useRef<HTMLInputElement>(null)
  const placeImageInput = useRef<HTMLInputElement>(null)
  const placePickerGeneration = useSyncExternalStore(subscribePlaceImage, placeImagePickerGeneration)
  const lastPlacePickerGen = useRef(placePickerGeneration)
  const placingImageFiles = useRef(false)
  const pickingPlaceImageDialog = useRef(false)
  async function queuePlacedImageFiles(files: File[]) {
    if (!files.length || !ready || placingImageFiles.current || editor.interactionActive) return
    if (!commitPendingEdits(editor)) return
    const session = editor.sessionGeneration, docId = editor.state.doc.id, pageId = editor.state.page
    const colorManagement = editor.state?.doc?.colorManagement
    const maxPixels = colorManagement ? 8_388_608 : 16_777_216
    placingImageFiles.current = true
    setImporting(true)
    try {
      assertImportInputBytes(files.reduce((total, file) => total + file.size, 0))
      const decoded: PlaceImageItem[] = []
      const tiffRow = createTiffRowCascade()
      for (const file of files) {
        assertImportInputBytes(file.size)
        const multiTiff = await inspectMultiPageTiffFile(file)
        if (editor.sessionGeneration !== session || editor.state.page !== pageId) return
        if (multiTiff) {
          const canvas = document.querySelector<HTMLElement>('[data-testid=canvas]')
          const anchor = captureImageImportAnchor(editor, { width: canvas?.clientWidth ?? 800, height: canvas?.clientHeight ?? 600 })
          const maxHeight = Math.max(...multiTiff.pages.map(page => page.height))
          queueTiffImport({ fileName: file.name, data: multiTiff.data, pages: multiTiff.pages, anchor: tiffRow(anchor, maxHeight), colorManagement })
          continue
        }
        const image = await imageData(file, maxPixels, colorManagement)
        if (editor.sessionGeneration !== session || editor.state.doc.id !== docId || editor.state.page !== pageId) return
        decoded.push({ uri: image.data, width: image.width, height: image.height, name: file.name })
      }
      if (!decoded.length) return
      if (enqueuePlaceImages(editor, decoded)) {
        editor.set({ tool: 'select' })
        if (uiMode !== 'figma' || desktop?.platform !== 'win32') editor.notify(decoded.length > 1
          ? `已加载 ${decoded.length} 张图片，单击或拖拽画布依次置入`
          : '已加载图片，单击或拖拽画布落图，或点击图层直接填充')
      } else editor.notify('图片队列未能加载')
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      editor.notify(`图片加载失败: ${detail}`)
    } finally {
      placingImageFiles.current = false
      setImporting(false)
    }
  }
  const switchLifetime = useRef(0)
  useEffect(() => {
    switchLifetime.current++
    fileImports.activate()
    return () => {
      switchLifetime.current++
      switchGate.current = null
      fileImports.dispose()
    }
  }, [fileImports])
  const [desktopState, setDesktopStatus] = useState<DesktopStatus>({
    dirty: true, pristineBlank: false, busy: false, transitioning: false, operation: 'idle', conflict: false,
  })
  const desktopStatus=source?{...desktopState,busy:source.busy,transitioning:source.locked}:desktopState
  const transitionBlocksInput = desktopStatus.transitioning && (source !== undefined || !desktopStatus.persistingAdoptedDocument)
  const openingNavigation=(target:Element,pan=false)=>!!source?.openingPreview && !desktopPrompt &&
    (!!target.closest('.canvas-controls,.canvas-scrollbars,.source-page-picker,.source-page-list,[data-source-material-id],.source-board-navigation input') ||
      pan && editor.state.tool==='hand' && !!target.closest('[data-testid="canvas"]') &&
      !target.closest('button,input,select,textarea,[contenteditable="true"]'))
  const { desktopPrompt, desktopSessionRef, confirmLeave, cancelDesktopPromptRef, dismissForLeaveRef } = useDesktopPromptController()
  const [closeFlow] = useState(() => new DesktopCloseFlow())
  const [desktopSession] = useState(() => {
    if (!desktop || source) return undefined
    const session = new DesktopSession(
      desktop, editor, confirmLeave,
      next => {
        if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && !next.busy && !next.error &&
            next.operation === 'idle') {
          startTransition(() => setDesktopStatus(next))
        } else setDesktopStatus(next)
      },
      beginDesktopOpening,
    )
    desktopSessionRef.current = session
    return session
  })
  dismissForLeaveRef.current = () => {
    closeCommandSearch()
    setShowSettings(false)
  }
  const s = useEditorPanelSlice(
    editor,
    panel => panel,
    (a, b) =>
      a.doc === b.doc &&
      a.page === b.page &&
      a.selection === b.selection &&
      a.tool === b.tool && a.pencil === b.pencil &&
      a.busy === b.busy &&
      a.renamingLayer === b.renamingLayer &&
      a.sketchWire === b.sketchWire &&
      (!figmaDev || (a.version === b.version && a.commentDraft === b.commentDraft && a.commentSelection === b.commentSelection)) &&
      (uiMode !== 'sketch' || (
        a.snapPixels === b.snapPixels &&
        a.grid === b.grid &&
        a.rulers === b.rulers &&
        a.showOverview === b.showOverview && a.pixelPreview === b.pixelPreview &&
        a.sketchSmartLayoutPaused === b.sketchSmartLayoutPaused
      )) &&
      (uiMode !== 'figma' || (
        a.pixelGrid === b.pixelGrid &&
        a.showAuthoredLayout === b.showAuthoredLayout &&
        a.rulers === b.rulers &&
        a.outlines === b.outlines &&
        a.pixelPreview === b.pixelPreview
      )) &&
      (!(figmaDraw && !figmaDev) || (
        a.brush === b.brush &&
        a.marker === b.marker &&
        a['washi-tape'] === b['washi-tape']
      )),
    [uiMode, figmaDev, figmaDraw],
  )
  const activeDocumentTitle = showHome ? '' : (source?.name === '正在打开文件' ? translateProfessional(source.name, locale) : (source?.name || s.doc.name))
  useDocumentWindowTitle(locale, activeDocumentTitle, desktop, ownsWorkspaceShell)
  const handleLiveAnimationSample = useCallback((sample: AnimationSample | null) => {
    publishLiveAnimationSample(editor, sample)
  }, [editor])
  // Pending page choices belong to one editor session, even across same-id reloads.
  useLayoutEffect(() => {
    setPendingTiffImports(previous => previous.length ? [] : previous)
    setSketchInsertion(current => current && current.page === s.page ? current : null)
  }, [editor, editor.sessionGeneration, s.page])
  // Document-scoped panels and dialogs never carry state across a session
  // boundary (tab switch, native-menu document switch, or reopen). Close and
  // reset them before the new document's panels can mount.
  useLayoutEffect(() => {
    setShowExport(false)
    setExportEntry('merged')
    setShowFramesPdf(false)
    setPrintDialogMode(null)
    setShowAnimation(false)
    publishLiveAnimationSample(editor, null)
    setSketchInsertion(null)
    setShowSketchData(false)
    setShowHistory(false)
    setHistoryCreateMilestone(false); setHistoryInitialCompare(false); setSpecification(null)
  }, [editor.sessionGeneration])
  // Body-portaled backdrops read the shell's mode attributes through <body>
  // instead of document-wide body:has(...) selectors.
  useBodyWorkspaceState({ uiMode, insetWindowControls, colorPicking: s.tool === 'eyedropper' },
    ownsWorkspaceShell)
  const workspaceFramePending = desktopSession?.workspaceFramePending(s.doc)
  const onOpeningStatus = useCallback((status: 'ready' | 'failed') => {
    if (status === 'ready' && desktopSession?.workspaceFramePending(editor.state.doc)) {
      desktopSession.markWorkspaceFrame(editor.state.doc)
    }
    if (activeCanvasOpening !== undefined) settleOpening(activeCanvasOpening, status)
  }, [desktopSession, editor, activeCanvasOpening, settleOpening])
  const followPrototypePageRef = useRef<string | null>(null)
  useEffect(() => { followPrototypePageRef.current = null; setShowPrototype(false) }, [s.doc.id, showHome])
  useEffect(() => { if (followPrototypePageRef.current === s.page) followPrototypePageRef.current = null; else setShowPrototype(false) }, [s.page])
  useEffect(() => { setLibraryGap(null) }, [locale, uiMode, s.doc.id, editor.sessionGeneration, showHome, showWorkspaceLibrary, showCatalog, showTools])
  const libraryGapBlock = libraryGap && libraryGap.documentId === s.doc.id && libraryGap.session === editor.sessionGeneration &&
    libraryGap.onHome === showHome && !showWorkspaceLibrary && !showCatalog && !showTools ? sketchOpenBlock(libraryGap.error) : null
  const variablesVisible = variableWorkspace !== null && !showHome
  const variablesExpanded = variablesVisible && variableWorkspace === 'expanded'
  useLayoutEffect(() => { setVariableWorkspace(null) }, [uiMode, showHome, s.doc.id, editor.sessionGeneration])
  const returnFromVariables = useCallback(() => {
    setVariableWorkspace(null)
    variablesTrigger.current?.focus({ preventScroll: true })
  }, [])
  // Shared by the Figma rail icon and the page inspector Local variables
  // button so both entry points open the one VariablesWorkspace surface.
  const openVariablesWorkspace = useCallback(() => {
    if (editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) return
    setShowCommands(false)
    setShowToolPanel(false)
    setVariableWorkspace('floating')
  }, [editor])
  useEffect(() => {
    if (!variablesExpanded) return
    // Undo can disable its focused button. Escape still belongs to the
    // workspace when Chromium falls back to the body.
    const closeUnfocused = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented ||
          event.target !== document.body || document.querySelector('[aria-modal=true]') || !commitPendingEdits(editor)) return
      event.preventDefault()
      event.stopPropagation()
      returnFromVariables()
    }
    window.addEventListener('keydown', closeUnfocused, true)
    return () => window.removeEventListener('keydown', closeUnfocused, true)
  }, [editor, variablesExpanded, returnFromVariables])
  const sketchHotspotArmed = uiMode === 'sketch' && s.tool === 'hotspot'
  const activeProperties = uiMode === 'figma' ? propertiesTab : sourceBrowsing ? 'design' : sketchHotspotArmed || s.sketchWire ? 'prototype' : sketchPropertiesTab
  const sketchStart = useMemo(() => uiMode === 'sketch' ? sketchPreviewStart(s.doc, s.page, s.selection[0] ?? sketchPreview?.from) : undefined,
    [uiMode, s.doc, s.page, s.selection[0], sketchPreview?.from])
  useEffect(() => {
    if (uiMode !== 'sketch' || showHome || sketchPreview?.session !== editor.sessionGeneration) setSketchPreview(undefined)
  }, [uiMode, showHome, editor.sessionGeneration, sketchPreview?.session])
  const sketchDocumentInspector = uiMode === 'sketch' && !sourceBrowsing && !s.selection.length &&
    !sketchHotspotArmed && !s.sketchWire && !['frame', 'graphic', 'scale', 'comments', 'annotate'].includes(s.tool)
  useEffect(() => {
    if (uiMode !== 'sketch') {
      if (s.sketchWire) editor.set({ sketchWire: false })
    } else if (sketchHotspotArmed || s.sketchWire) setSketchPropertiesTab('prototype')
    // Dev Mode inspection is available in both layouts; Sketch keeps its
    // native Design/Prototype tabs while the Design tab hosts the inspector.
  }, [editor, uiMode, sketchHotspotArmed, s.sketchWire])
  const switchSketchProperties = (next: 'design' | 'prototype') => {
    if (!commitPendingEdits(editor)) return false
    if (next === 'design' && editor.state.sketchWire) editor.set({ sketchWire: false })
    if (next === 'design' && sketchHotspotArmed) void activateTool(editor, 'select')
    setSketchPropertiesTab(next)
    return true
  }
  const [blurEdit, setBlurEdit] = useState<{
    session: number; document: string; page: string; node: string; index: number; effect: string; count: number; stop?: number
  } | null>(null)
  const blurNode = blurEdit && projectedNode(s.doc, blurEdit.node)
  const blurEffect = blurEdit && blurNode && blurNode.effects[blurEdit.index]
  const blurEffectIndex = blurEdit && blurNode && blurEffect?.visible
    && (blurEffect.gradientBlur || blurEffect.zoomBlur)
    && blurEdit.session === editor.sessionGeneration && blurEdit.document === s.doc.id && blurEdit.page === s.page
    && s.tool === 'select' && s.selection.length === 1 && s.selection[0] === blurEdit.node
    && blurNode.effects.length === blurEdit.count && blurEffect.id === blurEdit.effect
    ? blurEdit.index : undefined
  const blurStopIndex = blurEffectIndex === undefined ? undefined : blurEdit?.stop
  const selectBlurStop = useCallback((stop: number) => {
    setBlurEdit(current => current ? { ...current, stop } : current)
  }, [])
  const exitBlurEdit = useCallback(() => setBlurEdit(null), [])
  useEffect(() => {
    if (blurEdit && blurEffectIndex === undefined) exitBlurEdit()
  }, [blurEdit, blurEffectIndex, exitBlurEdit])
  const editBlur = useCallback((index: number | null) => {
    if (index === null) { exitBlurEdit(); return }
    if (!commitPendingEdits(editor)) return
    const state = editor.state
    const node = state.selection.length === 1 ? projectedNode(state.doc, state.selection[0]) : undefined
    const effect = node?.effects[index]
    if (state.tool !== 'select' || editor.interactionActive || !node || !effect?.visible
        || !(effect.gradientBlur || effect.zoomBlur)) return
    setBlurEdit({ session: editor.sessionGeneration, document: state.doc.id, page: state.page,
      node: node.id, index, effect: effect.id, count: node.effects.length })
  }, [editor, exitBlurEdit])
  useEffect(() => { if (s.renamingLayer) { setShowToolPanel(false); setShowLayers(true); setUiMinimized(false); if (uiMode === 'figma') setUiHidden(false); setWorkspaceSection('layers') } }, [s.renamingLayer])
  useEffect(() => {
    if (uiMode !== 'figma') return
    if (['select', 'hand', 'scale', 'zoom'].includes(s.tool)) setLastMoveTool(s.tool)
    if (['frame', 'section', 'slice'].includes(s.tool)) setLastRegionTool(s.tool)
    if (['rectangle', 'line', 'arrow', 'ellipse', 'polygon', 'star'].includes(s.tool)) setLastShapeTool(s.tool)
    if (['pen', 'pencil', 'brush', 'marker', 'washi-tape'].includes(s.tool)) setLastDrawingTool(s.tool)
    if (utilityTools.some(({ id }) => id === s.tool)) setLastUtilityTool(s.tool)
  }, [s.tool])
  useEffect(() => {
    const minimize = (event: KeyboardEvent) => {
      // Resolve through the active shortcut profile + custom overrides instead
      // of matching hardcoded physical chords (#6104).
      const action = resolveShortcut(event, { ...shortcutContext, platform: shortcutPlatform() })?.command
      if (action !== 'toggle-ui' && action !== 'minimize-ui' && !(uiMode === 'figma' && action === 'toggle-left-sidebar')) return
      if (event.defaultPrevented || event.repeat || event.keyCode === 229 || event.isComposing ||
          event.getModifierState?.('AltGraph') || shortcutTargetOwnsKeyboard(event.target)) return
      if (uiMode === 'sketch' && event.code === 'Backslash' && event.shiftKey &&
          editor.state.selection.some(id => projectedNode(editor.state.doc, id)?.kind === 'text')) return
      const toggled = action === 'toggle-left-sidebar' ? runChromeCommand('toggle-left-sidebar') : uiMode === 'figma' && action === 'toggle-ui' ? toggleFigmaChrome() : toggleUi()
      if (toggled) event.preventDefault()
    }
    window.addEventListener('keydown', minimize)
    return () => window.removeEventListener('keydown', minimize)
  }, [editor, uiMode, shortcutContext, toggleUi, toggleFigmaChrome])
  const [ready, setReady] = useState(false),
    [saved, setSaved] = useState('载入中'),
    [menu, setMenu] = useState(false)
  const toggleFileMenu = () => { if (commitPendingEdits(editor)) setMenu(value => !value) }
  const fileMenuKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Escape' && menu) {
      event.preventDefault(); event.stopPropagation(); setMenu(false); return
    }
    if (event.repeat || !['Enter', ' ', 'ArrowDown'].includes(event.key)) return
    event.preventDefault(); event.stopPropagation(); toggleFileMenu()
  }
  useEffect(() => {
    if (placePickerGeneration === lastPlacePickerGen.current) return
    lastPlacePickerGen.current = placePickerGeneration
    if (!ready || showHome || source || placingImageFiles.current || editor.interactionActive || editor.state.busy) return
    const pick = desktop?.pickImageFiles
    if (!pick) {
      placeImageInput.current?.click()
      return
    }
    // Native menu / Insert > Image… reaches the renderer without a DOM
    // user-activation scope (#3239), so use the host's localized picker on
    // desktop instead of a hidden file input (#3412).
    if (pickingPlaceImageDialog.current) return
    pickingPlaceImageDialog.current = true
    const pickSession = editor.sessionGeneration
    const pickPage = editor.state.page
    void (async () => {
      try {
        const picked = await pick()
        if (editor.sessionGeneration !== pickSession || editor.state.page !== pickPage) return
        if (picked.status === 'cancelled') return
        if (picked.status !== 'ok') { editor.notify(picked.message); return }
        if (!picked.files.length) return
        await queuePlacedImageFiles(pickedFilesToFiles(picked.files, rasterMimeFromName))
      } catch (error) {
        editor.notify(error instanceof Error ? error.message : String(error))
      } finally {
        pickingPlaceImageDialog.current = false
      }
    })()
  }, [placePickerGeneration, ready, showHome, source, editor, desktop])
  const selectedMaster=uiMode==='sketch' && ready && !showHome && !sourceBrowsing &&
    !sketchComponentsVisible && s.selection.length===1
      ? componentSourceId(s.doc,s.selection[0],editor.parentMap(s.doc)) : undefined
  const selectionLibrary=selectedMaster && assetLink(s.doc,'symbols',selectedMaster)
  const libraryEdit = !selectionLibrary ? 'none'
    : librarySource(editor,selectionLibrary.library) && desktopSession?.supportsWorkspace ? 'available' : 'unavailable'
  const librarySwap = !ready || showHome || source || Object.keys(s.doc.designSystem?.libraries ?? {}).length < 1
    ? 'none' : !sketchComponentsVisible && s.selection.length ? 'selection' : 'all'
  useEffect(() => {setLibraryPreview(undefined);setFindColor(undefined)},[uiMode,showHome,s.doc.id])
  useEffect(() => {
    if(!ready || showHome || source || uiMode!=='sketch') return
    return bindFindColor(editor,()=>setFindColor(editor.state.doc))
  },[ready,showHome,source,uiMode,editor])
  const { sketchOutlines, sketchHighlights, sketchGuides, sketchComments, sketchResolved, sketchPrototyping, sketchCommandBar, sketchFrameOrder, sketchAppIcon } = adaptivePanels.preferences
  const [sketchInitialAssetId, setSketchInitialAssetId] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (uiMode !== 'sketch') return
    return subscribeOpenAssetInView(request => {
      flushSync(() => {
        setSketchComponents(true)
        setSketchCategory(request.category)
        setSketchInitialAssetId(request.assetId)
        setUiMinimized(false)
      })
      assetCommand.current?.('reveal:' + request.assetId)
    })
  }, [uiMode])
  const sketchPause = uiMode === 'sketch' && ready && !showHome && !sourceBrowsing && !sketchComponentsVisible ? !!s.sketchSmartLayoutPaused : null
  useDesktopInterfaceSync({
    desktop, editor, uiMode, shortcutProfile, locale, enabled: ownsWorkspaceShell,
    sketchOutlines, sketchHighlights, sketchGuides, sketchComments, sketchResolved, sketchPrototyping,
    sketchCommandBar, sketchFrameOrder, sketchPause, librarySwap, libraryEdit, shortcutOverrides: effectiveShortcutOverrides(shortcutContext),
    snapPixels: !!s.snapPixels, grid: uiMode === 'sketch' && !!s.grid, rulers: !!s.rulers, showOverview: !!s.showOverview,
    pixelPreview: s.pixelPreview > 0, pixelGrid: !!s.pixelGrid, showAuthoredLayout: s.showAuthoredLayout !== false,
    outlines: !!s.outlines, outlineHiddenLayers: s.outlineHiddenLayers !== false, outlineObjectBounds: !!s.outlineObjectBounds, minimizeLeftNav: adaptivePanels.preferences.figmaMinimizeLeftNav, spellCheck: adaptivePanels.preferences.figmaSpellCheck, doc: s.doc, selection: s.selection,
    figmaComments, figmaAnnotations, figmaMaskOutlines, figmaFrameOutlines, figmaShowSlices,
  })
  const uiModeSwitch = useRef(uiMode)
  useLayoutEffect(() => {
    if (uiModeSwitch.current === uiMode) return
    uiModeSwitch.current = uiMode
    editor.settleOwnedPropertyPreview('navigation')
    resetUiModeRuntime(editor, uiMode)
    reconcileUiModeTool(editor, uiMode)
    setMenu(false)
    setShowCommands(false); setShowMove(false); setShowShapes(false); setShowRegions(false)
    setShowDrawing(false); setShowUtility(false)
    setShowToolPanel(false); setShowPresentationMenu(false); setPluginPanelView(null); setPluginLaunch(null); setPluginDevRequest(null)
    setShowSketchData(false); setSketchSymbol(null); setSketchReplacement(null); setSelectionReplacement(undefined)
    setSketchMode(null); setShowPrototype(false); setSketchInsertion(null)
    setShowAnimation(false); publishLiveAnimationSample(editor, null); setShowShapeBuilder(false); setShowColor(false); setShowFramePresets(null); setShowNewFromTemplate(false); setSketchTemplateTarget(null)
    setSpecification(null); setShowTools(false); setShowMemoryUsage(false)
    exitBlurEdit()
    if (workspaceActions.current) workspaceActions.current.open = false
  }, [editor, uiMode, exitBlurEdit])
  useLayoutEffect(() => { setSketchComponents(false) }, [uiMode, s.doc.id])
  useEffect(() => { if (showHome) closeShortcutReference(false) }, [showHome])
  useEffect(() => () => closeShortcutReference(false), [])
  const [backgroundLocalSave] = useState(() => new BackgroundLocalSave())
  useEffect(() => () => { backgroundLocalSave.dispose() }, [backgroundLocalSave])
  useEffect(() => {
    const open = (event: Event) => {
      if (showHome || largeDocument || source) return
      const detail = (event as CustomEvent<{ grant?: string; command?: string; view?: string; devAction?: string }>).detail
      const { widgets, grant, command } = pluginLaunchDetail(detail)
      if (widgets && (interfacePreference.getSnapshot().uiMode !== 'figma' || !desktop?.plugins?.list)) return
      const devAction = widgets ? undefined : normalizePluginDevAction(detail?.devAction)
      setMenu(false)
      setPluginPanelView(widgets ? 'widgets' : 'plugins')
      if (grant) { pluginLaunchToken.current += 1; setPluginLaunch({ grant, ...(command ? { command } : {}), token: pluginLaunchToken.current }) } else setPluginLaunch(null)
      if (devAction) { pluginLaunchToken.current += 1; setPluginDevRequest({ action: devAction, token: pluginLaunchToken.current }) } else setPluginDevRequest(null)
    }
    window.addEventListener(OPEN_PLUGINS_EVENT, open)
    return () => window.removeEventListener(OPEN_PLUGINS_EVENT, open)
  }, [desktop, largeDocument, showHome, source])
  useEffect(() => {
    const onPanel = (event: Event) => {
      if (showHome || largeDocument || source) return
      const panel = (event as CustomEvent<{ panel?: CommandPanelTarget }>).detail?.panel
      if (panel === 'variables') setShowTools('variables')
      else if (panel === 'toggle-variables') setShowTools(current => current === 'variables' ? false : 'variables')
      else if (panel === 'memory-usage') setShowMemoryUsage(current => !current)
      else if (panel === 'history') { setHistoryCreateMilestone(false); setHistoryInitialCompare(false); setShowHistory(true) }
      else if (panel === 'export') setShowExport(true)
      else if (panel === 'dev-mode') { if (uiMode === 'figma') setFigmaDevMode(!figmaDevMode()) }
      else if (panel === 'toggle-ui') { if (uiMode === 'figma') setUiHidden(v => !v); else setUiMinimized(v => !v) }
    }
    window.addEventListener(OPEN_PANEL_EVENT, onPanel)
    return () => window.removeEventListener(OPEN_PANEL_EVENT, onPanel)
  }, [showHome, largeDocument, source, uiMode])
  const [startupPreview, setStartupPreview] = useState<StartupPreview>()
  const [localFiles, setLocalFiles] = useState<LocalEntry[] | null>(null)
  const [switching, setSwitching] = useState(false)
  // Page-row AI entries must work on the very first click, before the lazily
  // loaded dock module has ever been mounted. Listen at the shell level and
  // let the dock pick up the target detail once it loads.
  useEffect(() => listenForAgentTargets(
    editor,
    () => Boolean(ready && !switching && !showHome && !source),
    detail => openAgentDock(detail),
  ), [editor, ready, showHome, source, switching])
  useEffect(() => {
    const panelShortcutBlocked = () =>
      showHome || !ready || switching || desktopStatus.transitioning || largeDocument ||
      !!source || editor.interactionActive || editor.state.busy ||
      editor.propertyPreviewActive || hasPendingEdits(editor) ||
      shortcutTargetOwnsKeyboard(document.activeElement) ||
      document.querySelector('.file-menu, .workspace-actions[open], .view-menu[open]') !== null ||
      [...document.querySelectorAll('[role="menu"]')].some(el => !el.closest('details:not([open])'))
    const showLeftPanel = (section: WorkspaceSection) => {
      if (panelShortcutBlocked()) return false
      setShowToolPanel(false)
      setVariableWorkspace(null)
      setWorkspaceSection(section)
      setShowLayers(true)
      setUiMinimized(false)
      setUiHidden(false)
      return true
    }
    // Option+8/9/0 select the right panel. Inspect is this product's Dev Mode
    // inspector; the design and prototype chords leave that view so the chosen
    // tab is actually visible.
    const showRightPanel = (tab: 'design' | 'prototype' | 'inspect') => {
      if (panelShortcutBlocked()) return false
      setShowInspector(true)
      setUiMinimized(false)
      setUiHidden(false)
      if (tab === 'inspect') setFigmaDevMode(true)
      else { setFigmaDevMode(false); setPropertiesTab(tab) }
      return true
    }
    const showLibrariesPanel = () => {
      if (panelShortcutBlocked()) return false
      setMenu(false)
      openLibraries()
      return true
    }
    const panelCommands: Readonly<Record<string, () => boolean>> = {
      'show-layers-panel': () => showLeftPanel('layers'),
      'show-assets-panel': () => showLeftPanel('assets'),
      'show-libraries-panel': () => showLibrariesPanel(),
      'show-design-panel': () => showRightPanel('design'),
      'show-prototype-panel': () => showRightPanel('prototype'),
      'show-inspect-panel': () => showRightPanel('inspect'),
    }
    const scaleCommands = new Set(['interface-scale-in', 'interface-scale-out', 'interface-scale-reset'])
    const sidebarCommands = createSidebarChromeCommands({
      uiMode, uiHidden, uiMinimized, showLayers, showInspector,
      ready: () => ready && !showHome && !switching && !desktopStatus.transitioning && !largeDocument && !source &&
        !editor.interactionActive && !editor.state.busy && !modalOwnsKeyboard(document.activeElement) &&
        !shortcutTargetOwnsKeyboard(document.activeElement),
      propertyPreviewActive: () => editor.propertyPreviewActive,
      commitPendingEdits: () => commitPendingEdits(editor),
      setUiHidden, setUiMinimized, setShowLayers, setShowInspector, togglePanel,
      onShowSketchTab: tab => {
        if (tab === 'design' && editor.state.sketchWire) editor.set({ sketchWire: false })
        if (tab === 'design' && editor.state.tool === 'hotspot') void activateTool(editor, 'select')
        setSketchPropertiesTab(tab)
      },
    })
    registerChromeCommands({
      'toggle-ui': () => uiMode === 'figma' ? toggleFigmaChrome() : toggleUi(),
      'minimize-ui': () => toggleUi(),
      ...sidebarCommands,
      'show-layers-panel': () => showLeftPanel('layers'),
      'show-assets-panel': () => showLeftPanel('assets'),
      'show-libraries-panel': () => showLibrariesPanel(),
      'show-design-panel': () => showRightPanel('design'),
      'show-prototype-panel': () => showRightPanel('prototype'),
      'show-inspect-panel': () => showRightPanel('inspect'),
      'interface-scale-in': () => changeInterfaceScale('interface-scale-in'),
      'interface-scale-out': () => changeInterfaceScale('interface-scale-out'),
      'interface-scale-reset': () => changeInterfaceScale('interface-scale-reset'),
      ...pluginChromeHandlers({ editor, desktop, uiMode, showHome, menu, ready, switching, largeDocument, source, setMenu, setPluginPanelView, setPluginLaunch, pluginLaunchToken }),
      'save-version-history': () => { if (showHome || largeDocument || modalOwnsKeyboard(document.activeElement)) return false; setHistoryCreateMilestone(true); setHistoryInitialCompare(false); setShowHistory(true); return true },
    })
    const onKey = (event: KeyboardEvent) => {
      // Panel and interface-scale chords resolve through the selected shortcut
      // profile and custom overrides, never hardcoded Alt+digits (#6104).
      const action = resolveShortcut(event, { ...shortcutContext, platform: shortcutPlatform() })?.command
      if (!action || (!(action in panelCommands) && !scaleCommands.has(action))) return
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
          event.getModifierState?.('AltGraph') || shortcutTargetOwnsKeyboard(event.target) ||
          document.querySelector('.file-menu, .workspace-actions[open], .view-menu[open]') ||
          [...document.querySelectorAll('[role="menu"]')].some(el => !el.closest('details:not([open])')) ||
          showHome || !ready || switching || desktopStatus.transitioning || largeDocument ||
          source?.openingPreview || source?.nativeCanvas || editor.interactionActive || editor.state.busy ||
          editor.propertyPreviewActive || hasPendingEdits(editor)) return
      event.preventDefault()
      event.stopPropagation()
      if (scaleCommands.has(action)) changeInterfaceScale(action as 'interface-scale-in' | 'interface-scale-out' | 'interface-scale-reset')
      else panelCommands[action]?.()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      registerChromeCommands(undefined)
    }
  }, [uiMode, editor, desktop, showHome, ready, switching, desktopStatus.transitioning, largeDocument, source, menu, shortcutContext, toggleUi, toggleFigmaChrome, changeInterfaceScale, openLibraries, showLayers, showInspector, uiMinimized, uiHidden])
  useEffect(() => {
    // Shift+Space previews beside the canvas. Option-Command-Return presents.
    if (uiMode !== 'figma' || showHome || !ready || largeDocument) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key === 'Process' || event.keyCode === 229 ||
          event.getModifierState?.('AltGraph')) return
      if (switching || editor.interactionActive || editor.state.busy || shortcutTargetOwnsKeyboard(event.target)) return
      const present = presentPrototypeChord(event, shortcutPlatform())
      const inline = inlinePrototypePreviewChord(event)
      if (!present && !inline) return
      const doc = editor.state.doc
      if (present) {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat && prototypePlaybackReady(doc, editor.state.page)) setShowPrototype({ kind: 'present' })
        return
      }
      // The inline chord toggles its own preview even when focus moved into
      // the floating card; only text fields and other modals keep ownership.
      if (showPrototype && showPrototype.kind === 'inline') {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) setShowPrototype(false)
        return
      }
      if (modalOwnsKeyboard(document.activeElement) ||
          !pageHasFrame(doc, editor.state.page) || !prototypePlaybackReady(doc, editor.state.page)) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) setShowPrototype({ kind: 'inline' })
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [uiMode, showHome, ready, largeDocument, switching, editor, showPrototype])
  const [importing, setImporting] = useState(false)
  const homeRenderIdle = showHome && ready && !switching && !importing && !workspaceFramePending &&
    !desktopStatus.busy && !desktopStatus.transitioning && (!openingActivity || openingActivity.phase === 'ready')
  useEffect(() => {
    if (!homeRenderIdle) return
    return scheduleRetainedRelease(releaseRetainedHomeMemory(desktopSession, releaseResidentComponentBase),
      { delayMs: RETAINED_DOCUMENT_RELEASE_MS, setTimer: window.setTimeout, clearTimer: window.clearTimeout })
  }, [homeRenderIdle, desktopSession, s.doc.id])
  const switchGate = useRef<object | null>(null)
  const panelHost = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const shell = panelHost.current
    if (!shell) return
    const apply = () => {
      const panel = shell.querySelector<HTMLElement>(':scope > .animation-panel')
      const chrome = editorBottomChrome(panel?.getBoundingClientRect().height ?? 0)
      if (chrome > 0) shell.style.setProperty('--editor-bottom-chrome', `${chrome}px`)
      else shell.style.removeProperty('--editor-bottom-chrome')
    }
    if (typeof ResizeObserver === 'undefined') return () => shell.style.removeProperty('--editor-bottom-chrome')
    const observer = new ResizeObserver(apply)
    const watch = () => {
      observer.disconnect()
      apply()
      const panel = shell.querySelector<HTMLElement>(':scope > .animation-panel')
      if (panel) observer.observe(panel)
    }
    watch()
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(watch)
    mutations?.observe(shell, { childList: true })
    return () => {
      mutations?.disconnect()
      observer.disconnect()
      shell.style.removeProperty('--editor-bottom-chrome')
    }
  }, [showAnimation])
  const leftPanel = useRef<HTMLDivElement>(null), rightPanel = useRef<HTMLDivElement>(null)
  const leftPanelToggle = useRef<HTMLButtonElement>(null), rightPanelToggle = useRef<HTMLButtonElement>(null)
  const panelActionsSummary = useRef<HTMLElement>(null)
  type PanelFocus = { element: HTMLElement; side: 'left' | 'right'; session: number; page: string; selection: string; section: string }
  const panelFocus = useRef<Partial<Record<'left' | 'right', PanelFocus>>>({})
  const revealFocus = useRef<{ focus: PanelFocus; trigger: HTMLButtonElement } | null>(null)
  const panelFocusCurrent = (focus: PanelFocus) => focus.element.isConnected &&
    panelHost.current?.contains(focus.element) && (focus.side === 'left' ? leftPanel : rightPanel).current?.contains(focus.element) &&
    !focus.element.closest('[hidden],[aria-hidden="true"]') &&
    focus.section === (focus.side === 'left' ? workspaceSection : activeProperties) &&
    focus.session === editor.sessionGeneration && focus.page === editor.state.page &&
    focus.selection === JSON.stringify(editor.state.selection)
  // Only these live App controls can reveal a hidden panel without committing
  // its recoverable input. Closing panels and ordinary navigation retain guards.
  const panelRecoveryReady = () => ready && !showHome && !uiMinimized && !switching && !desktopStatus.busy &&
    !desktopStatus.transitioning && !editor.state.busy && !editor.interactionActive && !editor.propertyPreviewActive
  const panelRevealSide = (target: Element): 'left' | 'right' | null => {
    if (!panelRecoveryReady() || !panelHost.current?.contains(target)) return null
    const button = target.closest('button')
    const side = !showLayers && button && button === leftPanelToggle.current ? 'left' :
      !showInspector && button && button === rightPanelToggle.current ? 'right' : null
    if (!side) return null
    const focus = panelFocus.current[side]
    return !hasPendingEdits(editor) || (focus && panelFocusCurrent(focus)) ? side : null
  }
  const canRefocusPendingPanelInput = (target: Element) => panelRecoveryReady() && hasPendingEdits(editor) &&
    (['left', 'right'] as const).some(side => {
      const focus = panelFocus.current[side]
      return (side === 'left' ? showLayers : showInspector) && !!focus && focus.element === target && panelFocusCurrent(focus)
    })
  const panelRecoveryEntry = (target: Element) => {
    if (panelRevealSide(target)) return true
    if (!panelRecoveryReady() || !hasPendingEdits(editor) || !panelHost.current?.contains(target) ||
      workspaceActions.current?.open || target.closest('summary') !== panelActionsSummary.current) return false
    // The summary only exposes the recovery controls, not permission to use
    // unrelated menu items. Require a reachable target in a hidden panel.
    return (['left', 'right'] as const).some(side => {
      const focus = panelFocus.current[side]
      return !(side === 'left' ? showLayers : showInspector) && !!focus && panelFocusCurrent(focus)
    })
  }
  const togglePanel = (side: 'left' | 'right') => {
    if (!panelRecoveryReady()) return
    const trigger = (side === 'left' ? leftPanelToggle : rightPanelToggle).current
    if (trigger && panelRevealSide(trigger) === side) {
      const focus = panelFocus.current[side]
      if (hasPendingEdits(editor) && focus && panelFocusCurrent(focus)) revealFocus.current = { focus, trigger }
      ;(side === 'left' ? setShowLayers : setShowInspector)(true)
    } else if (!hasPendingEdits(editor) && !editor.interactionActive) {
      ;(side === 'left' ? setShowLayers : setShowInspector)(value => !value)
    }
  }
  useLayoutEffect(() => {
    const recovery = revealFocus.current; revealFocus.current = null
    if (!recovery || !panelRecoveryReady() || !panelHost.current?.contains(recovery.trigger) ||
      recovery.trigger !== (recovery.focus.side === 'left' ? leftPanelToggle : rightPanelToggle).current ||
      !hasPendingEdits(editor) || !panelFocusCurrent(recovery.focus) ||
      !(recovery.focus.side === 'left' ? showLayers : showInspector)) return
    const active = document.activeElement
    if (active !== recovery.trigger && active !== panelActionsSummary.current && active !== recovery.focus.element && active !== document.body) return
    // This is a focus target, not a draft snapshot: never restore values or
    // write state after focus, which can synchronously publish a new owner.
    recovery.focus.element.focus()
  }, [showLayers, showInspector, editor, ready, showHome, uiMinimized, switching, desktopStatus.busy, desktopStatus.transitioning])
  const deferredPreview = useRef<{ document: DesignDocument; version: number; pixels: PreviewPixels } | undefined>(undefined)
  const [saver] = useState(
    () =>
      new SaveCoordinator(backgroundLocalSave.save, (status) => {
        setSaved(status.error ? '自动保存失败' : status.dirty ? '自动保存中…' : '已自动保存到工作副本')
        if (status.error) { const detail = status.error; editor.notify(`保存失败，当前画布已保留：${detail}`, { key: 'saveFailedCanvasRetained', error: detail }) }
      }, (record, version) => {
        const preview = deferredPreview.current
        if (preview?.document.id !== record.document.id || preview.version !== version) return
        deferredPreview.current = undefined
        if (editor.authoredDocument !== preview.document || editor.propertyPreviewActive) return
        void writeStartupPreview({ ...preview.pixels, documentId: record.document.id, revision: record.revision })
          .catch(error => recordLocalError('storage', error, 'STORAGE_ERROR'))
      }),
  )
  const file = useRef<HTMLInputElement>(null)
  const capturePreview = useCallback(async (document: DesignDocument, version: number, pixels: PreviewPixels) => {
    // A property preview may begin while the bitmap/encoding promise is pending.
    // Do not label its pixels as a durable authored revision or startup preview.
    const authored = () => !editor.propertyPreviewActive && editor.authoredDocument === document && editor.state.version === version
    if (source || !authored()) return
    if (desktopSession) {
      desktopSession.retainWorkspacePreview(document, version, pixels)
      return
    }
    const revision = saver.durableRevision(document.id, version)
    if (revision === undefined) deferredPreview.current = { document, version, pixels }
    else await writeStartupPreview({ ...pixels, documentId: document.id, revision })
  }, [saver, editor, desktopSession, source])
  const localWindows=useLocalWindows(editor,desktopSession,ready&&!source&&!largeDocument)
  useEffect(() => {
    const input = file.current
    const onCancel = () => fileImports.invalidate()
    input?.addEventListener('cancel', onCancel)
    return () => input?.removeEventListener('cancel', onCancel)
  })
  useEffect(() => {
    let active = true
    if(source){void ensureKernelLayoutEngine().then(()=>{if(active)setReady(true)}).catch(error=>{if(active)setStartupError(String(error))});return()=>{active=false}}
    if (desktopSession) {
      void initializePicking().then(async () => {
        if (!active) return
        await desktopSession.start(() => {
          if (active) setShowHome(false)
        }, {
          deferLatest: true,
          onPendingDelegated: payload => handleDelegatedNativeOpen(payload),
        })
        if (active) setReady(true)
      }).catch((e) => {
        if (active) { setStartupError(`设计内核载入失败：${String(e)}`); const detail = String(e); editor.notify(`设计内核载入失败：${detail}`, { key: 'kernelStartupFailed', error: detail }) }
      })
      return () => { active = false; desktopSession.dispose() }
    }
    const startup = editor.state.doc
    const startupSession = editor.sessionGeneration
    const preview = readStartupPreview().then(value => {
      if (active) setStartupPreview(value)
      return value
    }).catch(error => { reportStartupPreviewReadError(error); return undefined })
    Promise.all([initializePicking(), localOpen(), preview])
      .then(async ([, record, preview]) => {
        if (!active) return
        if (record && editor.state.doc === startup && editor.sessionGeneration === startupSession && !hasPendingEdits(editor)) {
          // Restoring a saved document lays it out synchronously, which needs
          // the layout engine; waiting here matches the previous eager startup
          // that kept the font on the ready path. A boot without a record no
          // longer waits for the font at all.
          await ensureKernelLayoutEngine()
          if (!active) return
          const restoreView = interfacePreference.getSnapshot().rememberViewport && preview?.documentId === record.document.id && preview.revision === record.revision && record.document.pages.some(p => p.id === preview.pageId)
          if (editor.load(record.document)) {
            if (restoreView && !editor.restoredCamera) {
              editor.preservedViewSession = editor.sessionGeneration
              editor.set({ page: preview.pageId, view: preview.view })
            }
            else {
              setStartupPreview(undefined)
              editor.requestInitialFit?.()
            }
            saver.open(record, editor.state.version)
          }
        }
        if (!record) setSaved('无待保存修改')
        setReady(true)
      })
      .catch((e) => {
        if (!active) return
        recordLocalError('workspace', e, 'STORAGE_ERROR')
        setSaved('本地恢复失败')
        setStartupError('本地恢复失败，文档操作和自动保存已暂停。')
        const detail = e.message
        editor.notify(`本地恢复失败，自动保存已暂停：${detail}`, { key: 'recoveryFailedAutosavePaused', error: detail })
      })
    return () => {
      active = false
    }
  }, [editor, desktopSession, saver])
  useEffect(() => {
    if (!ready || desktopSession || source) return
    const editing = () => hasPendingEdits(editor) || editor.interactionActive || editor.state.busy
    let wasEditing = editing()
    let selectedId = saver.durableRevision(editor.authoredDocument.id, editor.state.version) !== undefined ? editor.authoredDocument.id : undefined
    const buffer = new BufferedAutosave(async () => {
      if (editing() || !saver.dirty) return
      const snapshot = editor.authoredDocument, version = editor.state.version
      await saver.save(snapshot, version)
      if (selectedId !== snapshot.id && editor.authoredDocument.id === snapshot.id) {
        await localSelect(snapshot.id)
        selectedId = snapshot.id
      }
    }, error => { recordLocalError('workspace', error, 'STORAGE_ERROR'); editor.notify(String(error)) }, () => !editing())
    const activity = () => {
      const current = editing()
      if (wasEditing && !current && saver.dirty) buffer.schedule()
      wasEditing = current
    }
    const offEdits = editor.subscribeEdits(event => {
      const snapshot = editor.authoredDocument
      if (event.documentId !== snapshot.id || event.session !== editor.sessionGeneration || event.revision !== editor.state.version) return
      if (deferredPreview.current?.document !== snapshot) deferredPreview.current = undefined
      saver.observe(snapshot, event.revision)
      if (saver.dirty) buffer.schedule()
    })
    const offActivity = editor.subscribe(activity), offDrafts = subscribePendingEdits(editor, activity)
    return () => { buffer.cancel(); offEdits(); offActivity(); offDrafts() }
  }, [ready, desktopSession, source, saver, editor])
  useEffect(() => {
    if (desktopSession || source) return
    const unload = (e: BeforeUnloadEvent) => {
      if (saver.dirty || hasPendingEdits(editor)) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', unload)
    return () => window.removeEventListener('beforeunload', unload)
  }, [saved, desktopSession, saver, editor])
  async function switchDocument(
    input: DesignDocument | PreparedDocument,
    record?: LocalRecord,
    preserveCurrent = true,
    request?: ImportRequest,
    onAdopted?: () => void,
  ) {
    if(source){editor.notify('当前正在编辑独立工作副本，请先返回文档列表。');return false}
    const trace = beginEditorAction(editor, CanvasAction.import, ActionSource.lifecycle, 314)
    trace.result(ActionOutcome.cancelled, ActionReason.unobserved)
    try {
    if (request && !request.isCurrent()) return false
    if (!editor.settleOwnedPropertyPreview('navigation')) return false
    if (desktopSession ? desktopSession.status.busy : (!ready || switchGate.current || !commitPendingEdits(editor))) return false
    const adoption = request || fileImports.begin(editor)
    if (!adoption.isCurrent()) return false
    if (desktopSession) {
      // The prepared FIG is already adopted when the callback runs. Let its
      // first frame render while the existing recovery queue persists it.
      const opened = await desktopSession.replace(input, adoption.isCurrent, isPreparedDocument(input) ? () => {
        if (adoption.isLatest() && editor.state.doc.id === input.id) {
          if (!enteredCanvas.current && editor.preservedViewSession !== editor.sessionGeneration)
            setHomeOpenedSession(editor.sessionGeneration)
          onAdopted?.()
          setShowHome(false)
        }
      } : undefined)
      if (opened && adoption.isLatest()) {
        if (!enteredCanvas.current && editor.preservedViewSession !== editor.sessionGeneration)
          setHomeOpenedSession(editor.sessionGeneration)
        onAdopted?.()
        setMenu(false)
      }
      if (opened) { trace.result(ActionOutcome.observed); setShowHome(false) }
      return opened
    }
    let document = isPreparedDocument(input) ? input.snapshot() : input
    cancelPendingOperations(editor)
    const operation = {}
    const lifetime = switchLifetime.current
    let expectedSession = editor.sessionGeneration
    const ownsSession = () => switchLifetime.current === lifetime &&
      editor.sessionGeneration === expectedSession && adoption.isLatest()
    switchGate.current = operation
    setSwitching(true)
    try {
      await ensureKernelLayoutEngine()
      if (!adoption.isCurrent()) return false
      const current = editor.state
      const generation = editor.sessionGeneration
      if (ready && preserveCurrent && saver.dirty) await saver.save(current.doc, current.version)
      if (!adoption.isCurrent()) return false
      if (editor.state.doc !== current.doc)
        throw new Error('保存期间内容已变化，请再次打开；当前修改已保留')
      const latest = await localOpen(document.id)
      if (!adoption.isCurrent()) return false
      let documentJsonCache = ''
      const getDocumentJson = () => (documentJsonCache ||= (currentPreparedDocumentJson(document) ?? serializeDocumentJson(document)))
      let latestJsonCache = ''
      const getLatestJson = () => (latestJsonCache ||= latest ? serializeDocumentJson(latest.document) : '')
      const openingLocal = record && (record.document === document || serializeDocumentJson(record.document) === getDocumentJson())
      if (openingLocal && latest) {
        document = latest.document
        documentJsonCache = latestJsonCache
      }
      const prepared = prepareDocument(document)
      document = prepared.snapshot()
      documentJsonCache = ''
      if (latest && !openingLocal && getLatestJson() !== getDocumentJson()) {
        await localSave({
          ...latest.document,
          id: uid(),
          name: copyName(latest.document.name, ' 本机备份'),
        })
      }
      if (!adoption.isCurrent()) return false
      const next =
        latest && getLatestJson() === getDocumentJson()
          ? latest
          : await localSave(document, latest?.revision || 0)
      if (editor.state.doc !== current.doc || editor.sessionGeneration !== generation || hasPendingEdits(editor) || !adoption.isCurrent())
        throw new Error('打开期间内容已变化，当前修改已保留；请重试')
      // Only publish a new editing session after validation and durable storage.
      if (!editor.load(prepared)) return false
      editor.requestInitialFit?.()
      expectedSession = editor.sessionGeneration
      saver.open(next, editor.state.version)
      await localSelect(document.id)
      if (!ownsSession()) return false
      if (!enteredCanvas.current && editor.preservedViewSession !== editor.sessionGeneration)
        setHomeOpenedSession(editor.sessionGeneration)
      onAdopted?.()
      setMenu(false)
      setLocalFiles(null)
      setShowHome(false)
      setReady(true)
      trace.result(ActionOutcome.observed)
      return true
    } catch (e) {
      trace.result(ActionOutcome.rejected, ActionReason.validation)
      recordLocalError('workspace', e, 'STORAGE_ERROR')
      if (ownsSession()) editor.notify(String(e))
      return false
    } finally {
      if (switchGate.current === operation) {
        switchGate.current = null
        if (switchLifetime.current === lifetime) setSwitching(false)
      }
    }
    } finally { trace.finish() }
  }
  async function trashLocalFile(id: string, deleted: boolean) {
    const trace = beginEditorAction(editor, CanvasAction.delete, ActionSource.menu, deleted ? 330 : 331)
    try { await localTrash(id, deleted); trace.result(ActionOutcome.observed); await openLocalFiles() }
    catch (error) { trace.result(ActionOutcome.rejected, ActionReason.validation); recordLocalError('workspace', error, 'STORAGE_ERROR'); editor.notify(String(error)) }
    finally { trace.finish() }
  }
  async function createNewDocument(input: DesignDocument | PreparedDocument, request?: ImportRequest, onAdopted?: () => void) {
    if (!desktopSession?.supportsWorkspace) return switchDocument(input, undefined, true, request, onAdopted)
    const trace = beginEditorAction(editor, CanvasAction.import, ActionSource.lifecycle, 314)
    trace.result(ActionOutcome.cancelled, ActionReason.unobserved)
    try {
      if (request && !request.isCurrent()) return false
      if (!editor.settleOwnedPropertyPreview('navigation') || desktopSession.status.busy) return false
      const adoption = request || fileImports.begin(editor)
      if (!adoption.isCurrent()) return false
      const opened = await desktopSession.newDocument(input, adoption.isCurrent, isPreparedDocument(input) ? () => {
        if (adoption.isLatest() && editor.state.doc.id === input.id) {
          if (!enteredCanvas.current && editor.preservedViewSession !== editor.sessionGeneration)
            setHomeOpenedSession(editor.sessionGeneration)
          onAdopted?.()
          setShowHome(false)
        }
      } : undefined)
      if (opened && adoption.isLatest()) {
        if (!enteredCanvas.current && editor.preservedViewSession !== editor.sessionGeneration)
          setHomeOpenedSession(editor.sessionGeneration)
        onAdopted?.()
        setMenu(false)
        trace.result(ActionOutcome.observed)
        setShowHome(false)
      }
      return opened
    } finally { trace.finish() }
  }
  const openSpecification = useCallback((id: string) => {
    if (source || largeDocument || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
    const { doc, page, selection } = editor.state
    const node = projectedNode(doc, id)
    if (!isSpecification(node) || selection.length !== 1 || selection[0] !== id ||
        !interactivePath(doc, page, id, false, editor.parentMap()).length) return
    setSpecification({ mode: 'edit', node, session: editor.sessionGeneration, documentId: doc.id, page })
  }, [source, largeDocument, editor])
  async function openNewSpecification() {
    const { document, nodeId } = createSpecificationDocument(interfacePreference.getSnapshot().locale)
    const opened = await createNewDocument(document)
    if (opened && editor.state.doc.id === document.id) {
      editor.select([nodeId])
      openSpecification(nodeId)
    }
    return opened
  }
  function insertSpecification() {
    if (!ready || showHome || switching || source || largeDocument || editor.state.busy ||
        editor.interactionActive || !commitPendingEdits(editor)) return
    const { doc, page, selection } = editor.state
    if (selection.length === 1 && isSpecification(projectedNode(doc, selection[0]))) {
      openSpecification(selection[0])
      return
    }
    if (editor.readOnly || figmaDev) return; const view = editor.effectiveView()
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
    if (!canvas?.clientWidth || !canvas.clientHeight) return
    const position = keyboardPlacementPoint(view, { width: canvas.clientWidth, height: canvas.clientHeight })
    const node = createSpecification(locale, position)
    node.transform[4] -= node.width / 2
    setSpecification({ mode: 'insert', node, session: editor.sessionGeneration, documentId: doc.id, page })
  }
  async function openLocalFiles() {
    if(source){await source.leave();return}
    fileImports.invalidate()
    try {
      setLocalFiles(await localList())
      setMenu(false)
    } catch (e) {
      recordLocalError('workspace', e, 'STORAGE_ERROR')
      editor.notify(String(e))
    }
  }
  function openPersistentLibrary() {
    if (desktopSession?.supportsWorkspace) setShowWorkspaceLibrary(true)
    else if (desktopSession) setShowCatalog(true)
    else void openLocalFiles()
  }
  useEffect(() => {
    const automation = desktop?.automation
    if (!ready || !automation || source || largeDocument || showHome) return
    let cancelled = false
    let cleanup: (() => void) | undefined
    void Promise.all([
      import('./automation/bridge'),
      import('./automation/workspace-bridge'),
      import('./automation/settings-adapter'),
    ]).then(([{ attachDesktopAutomation }, { createWorkspaceAutomationRenderer }, { createAutomationSettingsAdapter }]) => {
      if (cancelled) return
      const preferences = createAutomationSettingsAdapter(editor)
      const host = createWorkspaceAutomationRenderer(editor, {
        inspect: () => ({ storageRevision: desktopSession?.status.revision ?? null,
          dirty: desktopSession?.dirty ?? true, busy: desktopSession?.status.busy ?? false }),
        execute: (method, params, guard, signal) => {
          if (method === 'settings.get') return preferences.get()
          if (method === 'settings.update') return preferences.update(params, guard, signal)
          if (!desktopSession) throw Object.assign(new Error('Local workspace session is unavailable'), { code: 'WORKSPACE_UNAVAILABLE' })
          return desktopSession.automationWorkspace(method, params, guard, signal)
        },
      })
      const detach = attachDesktopAutomation(editor, automation, { host })
      cleanup = () => { detach(); preferences.dispose() }
    }).catch(error => reportAutomationBootstrapFailure(error))
    return () => {
      cancelled = true
      cleanup?.()
    }
  }, [ready, desktop, editor, desktopSession, source, largeDocument, showHome])
  useEffect(() => {
    if (!ready || !desktop?.rendererReady) return
    let active = true
    void desktop.rendererReady(interfacePreference.getSnapshot().locale).then(async result => {
      if (!active) return
      if (result.status === 'error' || result.status === 'conflict') {
        editor.notify(result.message)
        return
      }
      if (result.status === 'ok' && result.hasPendingOpen && desktopSession) {
        const opened = await desktopSession.openPending(async payload => {
          return active ? handlePendingImport(payload) : false
        })
        if (active && opened) resumeEditor()
      }
    }).catch(error => { if (active) editor.notify(String(error)) })
    return () => { active = false }
  }, [ready, desktop, editor, desktopSession])
  const openSettings = useCallback(() => {
    if ((!ready && !showHome) || switching || (desktopStatus.transitioning && ready) || editor.interactionActive ||
        (modalOwnsKeyboard(document.activeElement) && !document.activeElement?.closest?.('.file-menu, .file-menu-layer'))) return
    if (!commitPendingEdits(editor)) return
    setMenu(false)
    setShowSettings(true)
  }, [ready, switching, desktopStatus.transitioning, editor, showHome])
  const {
    canUseSketchSelectionCommand,
    openTypographyInspector,
    replaceSketchTemplate,
    openSketchInsertion,
    switchSketchWorkspace,
    openSketchAssetCategory,
    showSelectedInAssetsView,
    unlinkSelectedFromLibrary,
    openSketchAgentsToggle,
    openSketchAgentsSession,
  } = useSketchWorkspaceActions({
    editor,
    desktop,
    locale,
    uiMode,
    ready,
    switching,
    showHome,
    largeDocument,
    source,
    desktopBusy: desktopStatus.busy,
    desktopTransitioning: desktopStatus.transitioning,
    editorBusy: s.busy,
    sketchComponentsVisible,
    sketchComponentSearch,
    assetCommand,
    setShowInspector,
    setUiMinimized,
    setSelectionReplacement,
    setSketchSymbol,
    setSketchTemplateTarget,
    setShowNewFromTemplate,
    setSketchInsertion,
    setSketchComponents,
    setWorkspaceSection,
    setShowLayers, setSketchCategory, sketchLayersAction, requestSketchPreview,
    openSketchDocumentSettings: () => { if (!showHome) { setColorPanelTab('fonts'); setShowColor(true) } },
  })
  useEffect(() => {
    if (uiMode !== 'sketch') return
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat ||
          event.isComposing || event.keyCode === 229 || event.getModifierState('AltGraph')) return
      // Honor independent Figma shortcut profile and custom shortcut overrides
      // when using Sketch layout (#4983).
      const activeProfile = getShortcutProfile()
      if (activeProfile === 'figma-like') return
      const overrides = effectiveShortcutOverrides({ profile: activeProfile, platform: shortcutPlatform(), uiMode, desktop: !!desktopBridge(), profileExplicit: isShortcutProfileExplicit() })
      if (Object.keys(overrides).length > 0) {
        const matched = resolveShortcut(event, {
          profile: activeProfile,
          platform: shortcutPlatform(),
          uiMode,
          profileExplicit: isShortcutProfileExplicit(),
        })
        if (matched && Object.prototype.hasOwnProperty.call(overrides, matched.command)) return
      }
      const editable = shortcutTargetOwnsKeyboard(event.target)
      if (event.code === 'KeyN' && event.ctrlKey && !event.metaKey && !event.altKey &&
          shortcutPlatform() === 'mac' && !editable && canUseSketchSelectionCommand() && !hasPendingEdits(editor)) {
        event.preventDefault(); event.stopPropagation()
        const option = event.shiftKey ? 'sketchResolved' : 'sketchComments'
        interfacePreference.set({ [option]: !interfacePreference.getSnapshot()[option] })
        return
      }
      const componentSearchFocused = sketchComponentsVisible && event.target === sketchComponentSearch.current
      const onMac = shortcutPlatform() === 'mac'
      const primary = onMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (!editable && !event.shiftKey && event.code === 'KeyJ') {
        const toggleChord = onMac
          ? event.ctrlKey && !event.metaKey && !event.altKey
          : event.ctrlKey && event.altKey && !event.metaKey
        if (toggleChord && canUseSketchSelectionCommand()) {
          if (openSketchAgentsToggle()) {
            event.preventDefault()
            event.stopPropagation()
          }
          return
        }
        if (primary && !event.altKey && canUseSketchSelectionCommand()) {
          if (openSketchAgentsSession()) {
            event.preventDefault()
            event.stopPropagation()
          }
          return
        }
      }
      if (!editable && primary && event.altKey && !event.shiftKey && event.code === 'KeyP') {
        if (canUseSketchSelectionCommand() && !hasPendingEdits(editor)) {
          interfacePreference.set({ sketchPrototyping: !interfacePreference.getSnapshot().sketchPrototyping })
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      if (!editable && primary && event.shiftKey && !event.altKey && (event.code === 'Digit1' || event.code === 'Digit2')) {
        if (!canUseSketchSelectionCommand()) return
        if (switchSketchProperties(event.code === 'Digit2' ? 'prototype' : 'design') !== false) {
          setShowInspector(true)
          setUiMinimized(false)
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      if (event.shiftKey) return
      if (!editable && !event.altKey && !sketchComponentsVisible && canUseSketchSelectionCommand()) {
        if (primary && event.code === 'KeyP') {
          event.preventDefault(); event.stopPropagation(); requestSketchPreview(); return
        }
        if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && activeProperties === 'prototype') {
          if (switchSketchProperties('design') !== false) {
            event.preventDefault()
            event.stopPropagation()
          }
          return
        }
      }
      if (!editable && primary && event.altKey && (event.code === 'Digit1' || event.code === 'Digit2' || event.code === 'Digit3')) {
        if (!canUseSketchSelectionCommand() || editor.propertyPreviewActive) return
        if (event.code === 'Digit3') {
          if (!commitPendingEdits(editor)) return
          if (uiMinimized) { setUiMinimized(false); setShowLayers(true); setShowInspector(true) }
          else { const show = !(showLayers && showInspector); setShowLayers(show); setShowInspector(show) }
        } else if (event.code === 'Digit1') {
          if (uiMinimized) { if (!commitPendingEdits(editor)) return; setUiMinimized(false); setShowLayers(true) }
          else togglePanel('left')
        } else {
          if (uiMinimized) { if (!commitPendingEdits(editor)) return; setUiMinimized(false); setShowInspector(true) }
          else togglePanel('right')
        }
        event.preventDefault()
        event.stopPropagation()
        return
      }
      // Sketch ⌃1/⌃2 is the Control key on every platform. Linux has no Command key,
      // so the same Control chord opens the canvas and the components view there (Shift+1/2 still zoom).
      if ((!editable || componentSearchFocused) && !event.shiftKey && event.ctrlKey && !event.metaKey && !event.altKey &&
          (event.code === 'Digit1' || event.code === 'Digit2')) {
        if (switchSketchWorkspace(event.code === 'Digit2')) {
          event.preventDefault()
          event.stopImmediatePropagation()
        }
        return
      }
      if (sketchComponentsVisible) {
        if ((editable && !componentSearchFocused) || !primary || !canUseSketchSelectionCommand()) return
        const digit = !event.altKey && /^Digit([1-6])$/.exec(event.code)
        if (digit) setSketchCategory(sketchComponentCategories[Number(digit[1]) - 1][0])
        else if (event.altKey && event.code === 'KeyF') sketchComponentSearch.current?.focus({ preventScroll: true })
        else return
        event.preventDefault(); event.stopImmediatePropagation(); return
      }
      if (!editable && primary && !event.altKey && (event.code === 'Digit5' || event.code === 'Digit6') && canUseSketchSelectionCommand()) {
        if (openSketchAssetCategory(event.code === 'Digit5' ? 'frames' : 'graphics')) { event.preventDefault(); event.stopImmediatePropagation() }
        return
      }
      if (editable) return
      const insert = !event.metaKey && !event.altKey && (
        !event.shiftKey && ((event.code === 'KeyC' && !event.ctrlKey) || (event.code === 'KeyY' && (!event.ctrlKey || shortcutPlatform() === 'mac'))) ? 'symbol' :
          event.code === 'KeyT' && sketchTextStyleInsertionChord(event, shortcutPlatform(), editor.topSelection().some(id => editor.state.doc.nodes[id]?.kind === 'text')) ? 'text' : undefined
      )
      if (insert) {
        if (openSketchInsertion(insert)) {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      if (primary && !event.altKey && event.code === 'KeyE') {
        if (!canUseSketchSelectionCommand() || !editor.topSelection().length || !commitPendingEdits(editor)) return
        const ids = editor.topSelection()
        if (!ids.length) return
        const missing = ids.filter(id => !editor.authoredDocument.nodes[id]?.exportSettings?.length)
        if (missing.length) {
          editor.updateProperties(missing, (node, doc) => {
            if (!node.exportSettings?.length && !applyDefaultExportPreset(doc, node)) node.exportSettings = [defaultLayerExportSetting()]
          }, '标记为可导出')
        } else {
          setMenu(false)
          openExportPanel('selection-presets')
        }
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (matchesTypefaceShortcut(event)) {
        if (openTypographyInspector('text-change-typeface')) {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      if (onMac && event.code === 'KeyS' && event.ctrlKey && event.altKey && !event.metaKey) {
        if (canUseSketchSelectionCommand() && (resetSketchTextStyle(editor) || resetSketchLayerStyle(editor))) {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      if (!primary || !event.altKey || event.code !== 'KeyR' || !canUseSketchSelectionCommand()) return
      if (!replaceSketchTemplate()) {
        const target = sketchReplacementTarget(editor)
        if (!target || !commitPendingEdits(editor)) return
        const current = sketchReplacementTarget(editor)
        if (current?.id !== target.id || current.generation !== target.generation || current.page !== target.page) return
        requestSketchReplacementFlow(current, setSketchReplacement)
      }
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [uiMode, canUseSketchSelectionCommand, replaceSketchTemplate, openSketchInsertion, openSketchAssetCategory, switchSketchWorkspace, openSketchAgentsToggle, openSketchAgentsSession, requestSketchPreview, sketchComponentsVisible, editor, setShowInspector, setShowLayers, showLayers, showInspector, uiMinimized, workspaceSection, activeProperties, sketchHotspotArmed, openTypographyInspector])
  const canUseLibraryFromHome = useCallback(() =>
    ready && !switching && !largeDocument && !source?.nativeCanvas && !source?.openingPreview &&
    !desktopStatus.busy && !desktopStatus.transitioning && !editor.state.busy && !editor.interactionActive,
  [ready, switching, largeDocument, source, desktopStatus.busy, desktopStatus.transitioning, editor])
  const canUseLibraryWorkspace = useCallback(() => !showHome && canUseLibraryFromHome(), [showHome, canUseLibraryFromHome])
  const libraryWorkspace = useSketchLibraryWorkspace({
    editor, session:desktopSession, imports:fileImports, ready:canUseLibraryWorkspace, readyFromHome:canUseLibraryFromHome,
    category:sketchComponentsVisible ? sketchCategory : undefined,
    open:(doc,request)=>createNewDocument(doc,request),
    show:(category,asset)=>{
      flushSync(()=>{
        setShowHome(false); setShowTools(false); setShowSettings(false)
        if(uiMode==='sketch'){ setSketchComponents(!!category); if(category)setSketchCategory(category) }
        setUiMinimized(false)
      })
      if(uiMode==='sketch' && category && asset)assetCommand.current?.('reveal:'+asset)
      else document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({preventScroll:true})
    },
  })
  const saveCurrentDesign = useCallback(() => {
    if (libraryWorkspace.saveAction.current()) return
    if (source) {
      if (source.ready && !source.busy && !source.locked) void source.save()
    } else if (desktopSession) {
      void desktopSession.save()
    } else if (editor.settleOwnedPropertyPreview('save') && !editor.interactionActive && commitPendingEdits(editor)) {
      exportDocument(editor.authoredDocument)
    }
  }, [source, desktopSession, editor])
  async function detachActiveTabToNewWindow() {
    const live = desktop?.live
    if (windowTabsBusy.current || modalOwnsKeyboard(document.activeElement)) return
    if (!desktopSession?.supportsWorkspace || !live?.openWindow || !desktopSession.canOpenWindow || showHomeRef.current || source || largeDocument ||
        !ready || switching || desktopStatus.busy || desktopStatus.transitioning || editor.state.busy || editor.interactionActive) {
      editor.notify('当前标签页暂时无法移至新窗口', { key: 'detachTabWindowUnavailable' })
      return
    }
    if (!commitPendingEdits(editor)) return
    windowTabsBusy.current = true
    try {
      const id = editor.state.doc.id, generation = editor.sessionGeneration
      const flushed = await desktopSession.flushActiveWorkspaceForTransfer()
      if (!flushed || desktopSession.dirty || editor.state.doc.id !== id || editor.sessionGeneration !== generation) {
        editor.notify('设计尚未保存，标签页仍保留在当前窗口', { key: 'detachTabWindowSaveBlocked' })
        return
      }
      const revision = desktopSession.status.revision, source = desktopSession.workspaceSourceForTransfer(id)
      const result = await live.openWindow({ id, ...(source ? { source } : {}) })
      if (result.status !== 'ok') {
        if (result.status !== 'cancelled') editor.notify(result.message || '无法将标签页移至新窗口', { key: 'detachTabWindowOpenFailed', error: result.message || '' })
        return
      }
      if (desktopSession.dirty || desktopSession.status.revision !== revision || editor.state.doc.id !== id || editor.sessionGeneration !== generation) {
        editor.notify('标签页已在新窗口打开，但未能关闭当前标签页', { key: 'detachTabWindowClosePending' }); return
      }
      const closed = await desktopSession.closeWorkspaceTab(id, { transferred: true })
      if (!closed) editor.notify('标签页已在新窗口打开，但未能关闭当前标签页', { key: 'detachTabWindowClosePending' })
    } catch (error) { const detail = error instanceof Error ? error.message : String(error); editor.notify(detail, { key: 'detachTabWindowFailed', error: detail }) } finally { windowTabsBusy.current = false }
  }
  async function mergeAllWindows() {
    const live = desktop?.live
    if (windowTabsBusy.current || modalOwnsKeyboard(document.activeElement)) return
    if (!desktopSession?.supportsWorkspace || !live?.mergeAllWindows || !desktopSession.canOpenWindow) {
      editor.notify('当前窗口无法合并所有窗口', { key: 'mergeWindowsUnavailable' })
      return
    }
    if (!ready || switching || desktopStatus.busy || desktopStatus.transitioning || editor.state.busy || editor.interactionActive) {
      editor.notify('请先完成当前操作，再合并所有窗口', { key: 'mergeWindowsBusy' })
      return
    }
    windowTabsBusy.current = true
    try {
      const result = await live.mergeAllWindows()
      if (result.status === 'cancelled') {
        editor.notify('已取消合并窗口', { key: 'mergeWindowsCancelled' })
        return
      }
      if (result.status !== 'ok') {
        editor.notify(result.message || '无法合并所有窗口', { key: 'mergeWindowsFailed', error: result.message || '' })
        return
      }
      if (!desktopSession.addWorkspaceTabs(result.documents)) {
        editor.notify('部分窗口未能合并为标签页', { key: 'mergeWindowsTabsIncomplete' })
        return
      }
      if (result.documents.length > 0) editor.notify(`已将 ${result.documents.length} 个设计合并到标签页`, { key: 'mergeWindowsMerged', count: result.documents.length })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      editor.notify(detail, { key: 'mergeWindowsFailed', error: detail })
    } finally {
      windowTabsBusy.current = false
    }
  }
  const nativeCommandsReady = ready && !showHome && !largeDocument && !menu
  useNativeEditorMenu(editor, desktop, uiMode, !source,
    nativeCommandsReady && !sketchComponentsVisible && !switching && !desktopStatus.busy && !desktopStatus.transitioning,
    nativeCommandsReady)
  useEffect(() => subscribeDesktopMemoryPressure(desktop?.memory, () => {
    reclaimRendererIdleMemory(desktopSession)
  }), [desktop, desktopSession])
  useEffect(() => {
    const command = (name: DesktopCommand) => {
      if (name === 'reclaim-memory') {
        reclaimRendererIdleMemory(desktopSession)
        return
      }
      if (name === 'detach-tab-window') {
        setMenu(false)
        void detachActiveTabToNewWindow()
        return
      }
      if (name === 'merge-all-windows') {
        setMenu(false)
        void mergeAllWindows()
        return
      }
      if (name === 'close-tab') { setMenu(false); void desktop?.requestWindowClose?.('tab'); return }
      if (name === 'close-window') { setMenu(false); void desktop?.requestWindowClose?.('window'); return }
      if (name === 'quit-app') { setMenu(false); void desktop?.quitApplication?.(); return }
      if (name === 'export-sketch' && source) { if (source.busy || source.locked) editor.notify('无法导出：请先结束当前操作或等待当前任务完成后再试', { key: 'exportBlocked' }); else { setMenu(false); void source.exportFile() } return }
      if (largeDocument || (source && !(source.editingCanvas && isPrintSurfaceCommand(name))) || menu) {
        if (name === 'export-png' || name === 'export-fig' || name === 'export-sketch')
          editor.notify('无法导出：请先结束当前操作或等待当前任务完成后再试', { key: 'exportBlocked' })
        return
      }
      if (name === 'settings') { openSettings(); return }
      if (name === 'sketch-new-from-template') { if (uiMode !== 'sketch' || !ready || switching || desktopStatus.busy || desktopStatus.transitioning || editor.state.busy || editor.interactionActive || largeDocument || source || modalOwnsKeyboard(document.activeElement)) return; if (!commitPendingEdits(editor)) return; setMenu(false); setShowNewFromTemplate(true); return }
      if (name === 'sketch-replace-graphic-template') { if (uiMode === 'sketch' && !showHome) replaceSketchTemplate(); return }
      if (name === 'sketch-find-color') {
        if (!switching && !desktopStatus.busy && !modalOwnsKeyboard(document.activeElement)) requestFindColor(editor)
        return
      }
      if (name === 'sketch-replace-library' || name === 'sketch-replace-selected-library') {
        const only=name==='sketch-replace-selected-library'
        if (uiMode !== 'sketch' || !ready || showHome || switching || desktopStatus.busy ||
            modalOwnsKeyboard(document.activeElement) || editor.interactionActive || !commitPendingEdits(editor) ||
            Object.keys(editor.authoredDocument.designSystem?.libraries ?? {}).length < 1 ||
            only && !editor.state.selection.length) return
        setMenu(false)
        setLibraryPreview({base:editor.authoredDocument,selection:[...editor.state.selection],scope:only?'selection':'all'})
        return
      }
      if (name === 'sketch-open-workspace' || name === 'sketch-document-settings' ||
          name === 'sketch-add-as-library' || name === 'sketch-enable-library') {
        if (uiMode !== 'sketch' || !ready || switching || desktopStatus.busy || desktopStatus.transitioning ||
            modalOwnsKeyboard(document.activeElement) || !commitPendingEdits(editor)) return
        setMenu(false)
        if (name === 'sketch-open-workspace') openPersistentLibrary()
        else if (name === 'sketch-document-settings') { if (!showHome) { setColorPanelTab('fonts'); setShowColor(true) } }
        else if (runSketchLibraryMenuCommand(name, editor, locale) === 'libraries' && !showHome) { setColorPanelTab('libraries'); setShowColor(true) }
        return
      }
      if (name === 'command-search') { setMenu(false); requestCommandSearch(document.activeElement); return }
      if (name === 'shortcut-reference') {
        setMenu(false)
        if (!showHome) {
          if (shortcutReferenceOpen()) closeShortcutReference()
          else requestShortcutReference(document.activeElement)
        }
        return
      }
      if (name === 'preview-prototype') {
        setMenu(false)
        if (uiMode === 'sketch') { requestSketchPreview(); return }
        if (prototypePlaybackReady(editor.state.doc, editor.state.page)) setShowPrototype({ kind: 'present' })
        return
      }
      if (name === 'automation-settings') { setMenu(false); if (ready && !showHome && !source && !largeDocument && !switching && !desktopStatus.busy && !desktopStatus.transitioning && !editor.interactionActive && !modalOwnsKeyboard(document.activeElement)) setShowAutomation(true); return }
      if (typeof name === 'string' && name.startsWith('plugin-launch:')) {
        const launch = parsePluginLaunchCommand(name)
        if (launch && ready && !showHome && !source && !largeDocument && !switching && !desktopStatus.busy && !desktopStatus.transitioning && !editor.interactionActive && !modalOwnsKeyboard(document.activeElement)) { setMenu(false); pluginLaunchToken.current += 1; setPluginPanelView('plugins'); setPluginLaunch({ ...launch, token: pluginLaunchToken.current }) }
        return
      }
      if (ready && !showHome && !source && !largeDocument && !switching && !desktopStatus.busy && !desktopStatus.transitioning && !editor.interactionActive && !modalOwnsKeyboard(document.activeElement) && handleSketchPluginCommand(name, { editor, desktop, uiMode, setMenu, setPluginPanelView, setPluginLaunch, pluginLaunchToken, setPluginDevAction: setPluginDevRequest })) return
      if (name === 'export-all-assets' || name === 'export-comments-csv') {
        if (ready && !showHome && !switching && !desktopStatus.busy && !desktopStatus.transitioning &&
            !editor.interactionActive && !modalOwnsKeyboard(document.activeElement)) {
          if (name === 'export-comments-csv') { if (commitPendingEdits(editor)) { setMenu(false); exportDocumentCommentsCsv(editor) } }
          else { setMenu(false); openExportPanel('assets') }
        }
        return
      }
      if (name === 'export-frames-pdf') {
        if (!printSurfaceUnavailable(source) && ready && !showHome && !switching && !desktopStatus.busy && !desktopStatus.transitioning &&
            !editor.interactionActive && !modalOwnsKeyboard(document.activeElement)) {
          setMenu(false)
          setShowFramesPdf(true)
        }
        return
      }
      if (name === 'page-setup' || name === 'print-document') {
        if (!printSurfaceUnavailable(source) && ready && !showHome && !switching && !desktopStatus.busy && !desktopStatus.transitioning &&
            !editor.interactionActive && (!modalOwnsKeyboard(document.activeElement) || printDialogOpen())) {
          setMenu(false)
          setPrintDialogMode(name === 'page-setup' ? 'page-setup' : 'print')
        }
        return
      }
      if (name === 'export-png' || name === 'export-fig' || name === 'export-sketch') {
        if (ready && !showHome && !switching && !desktopStatus.busy && !desktopStatus.transitioning &&
            !editor.interactionActive && !modalOwnsKeyboard(document.activeElement)) {
          setMenu(false)
          if (name === 'export-png') void generateExport('png')
          else if (name === 'export-fig') void generateFigExport()
          else void generateSketchExport()
        } else {
          editor.notify('无法导出：请先结束当前操作或等待当前任务完成后再试', { key: 'exportBlocked' })
        }
        return
      }
      if (name === 'place-image') {
        if (ready && !showHome && !switching && !desktopStatus.busy && !editor.interactionActive &&
            !modalOwnsKeyboard(document.activeElement)) {
          setMenu(false)
          void dispatchEditorCommand(editor, 'place-image')
        }
        return
      }
      if (showHome) {
        if (!admitHomeDocumentCommand(name, { ready, switching, busy: desktopStatus.busy,
          transitioning: desktopStatus.transitioning, interactionActive: editor.interactionActive,
          modalOwnsFocus: modalOwnsKeyboard(document.activeElement) })) return
        if (!commitPendingEdits(editor)) return
        if (name === 'new') void createNewDocument(newBlankDocument())
        else if (name === 'open') void openLocalDesign().then(result => { if (result === true) resumeEditor() }).catch(error => editor.notify(error instanceof Error ? error.message : String(error)))
        else if (name === 'openPending') void openPendingDesign().then(opened => { if (opened) resumeEditor() }).catch(error => editor.notify(error instanceof Error ? error.message : String(error))); else if (name === 'rename') requestHomeRename()
        return
      }
      if (!ready || !desktopSession) return
      if (uiMode === 'sketch') {
        const assetCategoryByCommand: Partial<Record<DesktopCommand, SketchComponentCategory>> = {
          'sketch-assets-symbols': 'symbols',
          'sketch-assets-text': 'text',
          'sketch-assets-layer': 'layer',
          'sketch-assets-color': 'color',
          'sketch-assets-frames': 'frames',
          'sketch-assets-graphics': 'graphics',
        }
        const targetCategory = assetCategoryByCommand[name]
        if (targetCategory) {
          if (!modalOwnsKeyboard(document.activeElement)) openSketchAssetCategory(targetCategory)
          return
        }
        if (name === 'sketch-assets-view-grid' || name === 'sketch-assets-view-list') {
          setSketchAssetsViewMode(name === 'sketch-assets-view-grid' ? 'grid' : 'list')
          return
        }
        if (name === 'sketch-toggle-agents') { openSketchAgentsToggle(); return }
        if (name === 'sketch-start-agent-session') { openSketchAgentsSession(); return }
        if (name === 'sketch-data-populate') {
          if (!editor.interactionActive && commitPendingEdits(editor)) setShowSketchData(true)
          return
        }
        if (name === 'sketch-show-prototyping') {
          if (canUseSketchSelectionCommand() && !hasPendingEdits(editor)) {
            interfacePreference.set({ sketchPrototyping: !interfacePreference.getSnapshot().sketchPrototyping })
          }
          return
        }
      }
      if (uiMode === 'sketch' && assetCommand.current && !shortcutTargetOwnsKeyboard(document.activeElement)) {
        if (assetCommand.current(name)) return
        // The canvas stays mounted and hidden. Never edit its retained selection from the asset browser.
        if (resolveDesktopEditorCommand(name) || name === 'sketch-select-next' || name === 'sketch-select-previous') return
      }
      // Native editor/text commands retain the dispatcher's focused-input routing.
      // File commands must not act on the .fd document behind an independent modal.
      if (['open', 'openPending', 'new', 'recover', 'save', 'saveAs', 'duplicate-document', 'revert'].includes(name) && modalOwnsKeyboard(document.activeElement) &&
        !ownedPropertyPreviewTarget(editor, document.activeElement)) return
      // Electron can consume the DOM shortcut before Canvas sees it. Complete
      // only our keyboard-owned edit, never another pending pointer gesture.
      if (keyboardNudgeActive(editor) && !commitPendingEdits(editor)) return
      if (name === 'open' || name === 'openPending' || name === 'new' || name === 'recover') fileImports.invalidate()
      setMenu(false)
      if (name === 'open') void openLocalDesign().catch(error => editor.notify(error instanceof Error ? error.message : String(error)))
      else if (name === 'openPending') void openPendingDesign().catch(error => editor.notify(error instanceof Error ? error.message : String(error)))
      else if (name === 'save') saveCurrentDesign()
      else if (name === 'saveAs') void desktopSession.save(true)
      else if (name === 'revert') void desktopSession.revert()
      else if (name === 'duplicate-document') void desktopSession.duplicateDocument()
      else if (name === 'new') void createNewDocument(newBlankDocument())
      else if (name === 'recover') void desktopSession.recover()
      else if (name === 'show-version-history') {
        if (!source && !largeDocument && !modalOwnsKeyboard(document.activeElement)) {
          setHistoryCreateMilestone(false); setHistoryInitialCompare(false)
          setShowHistory(true)
        }
      }
      else if (name === 'save-version-history') {
        if (!source && !largeDocument && !modalOwnsKeyboard(document.activeElement)) {
          setHistoryCreateMilestone(true); setHistoryInitialCompare(false)
          setShowHistory(true)
        }
      }
      else if (name === 'open-layer-find' || name === 'find-and-replace') {
        if (!shortcutTargetOwnsKeyboard(document.activeElement) && !modalOwnsKeyboard(document.activeElement)) {
          requestLayerFind(document.activeElement, name === 'find-and-replace' && !editor.readOnly && !(uiMode === 'figma' && figmaDevMode()) ? 'replace' : 'find')
        }
      }
      else if (name === 'collapse-layers') {
        if (!shortcutTargetOwnsKeyboard(document.activeElement)) sketchLayersAction.current?.('sketch-collapse-layers')
      }
      else if (name === 'minimize-ui') {
        if (!modalOwnsKeyboard(document.activeElement) && !shortcutTargetOwnsKeyboard(document.activeElement)) {
          if (uiMode === 'figma') setUiMinimized(value => !value)
          else setUiMinimized(value => !value)
        }
      }
      else if (name === 'show-layers-panel' || name === 'show-assets-panel' || name === 'show-design-panel' || name === 'show-prototype-panel') { runChromeCommand(name) }
      else if (name === 'toggle-dev-mode') {
        if (uiMode === 'figma' && !modalOwnsKeyboard(document.activeElement) && !shortcutTargetOwnsKeyboard(document.activeElement)) setFigmaDevMode(!figmaDevMode())
      }
      else if (name === 'sketch-focus-layers' || name === 'sketch-find-layer' || name === 'sketch-reveal-layer' || name === 'sketch-collapse-layers') {
        if (uiMode === 'sketch' && !shortcutTargetOwnsKeyboard(document.activeElement)) sketchLayersAction.current?.(name)
      }
      else if (name === 'sketch-show-canvas' || name === 'sketch-show-assets') {
        if (uiMode === 'sketch' && !modalOwnsKeyboard(document.activeElement)) switchSketchWorkspace(name === 'sketch-show-assets')
      }
      else if (name === 'insert-rounded-rectangle' || name === 'insert-triangle') {
        if (uiMode !== 'sketch' || modalOwnsKeyboard(document.activeElement) || editor.state.busy ||
            editor.interactionActive || !commitPendingEdits(editor)) return
        if (sketchComponentsVisible && !switchSketchWorkspace(false)) return
        document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
        void armSketchShapeTool(editor, name === 'insert-rounded-rectangle' ? 'rounded-rectangle' : 'triangle')
      }
      else if (name === 'sketch-insert-text-style' || name === 'sketch-insert-layer-style' || name === 'sketch-insert-frame-template' || name === 'sketch-insert-graphic-template') {
        if (uiMode === 'sketch') openSketchInsertion(name === 'sketch-insert-frame-template' ? 'frame-template' : name === 'sketch-insert-graphic-template' ? 'graphic-template' : name === 'sketch-insert-layer-style' ? 'layer' : 'text')
      }
      else if (name === 'sketch-show-in-assets') {
        if (uiMode === 'sketch') showSelectedInAssetsView()
      }
      else if (name === 'sketch-unlink-from-library') {
        if (uiMode === 'sketch') unlinkSelectedFromLibrary()
      }
      else if (name === 'sketch-view-external-components') {
        if (uiMode === 'sketch') openLibraries()
      }
      else if (name === 'sketch-show-selection' || name === 'sketch-show-highlight' || name === 'sketch-show-guides') {
        if (uiMode !== 'sketch' || !canUseSketchSelectionCommand()) return
        const option = name === 'sketch-show-selection' ? 'sketchOutlines' : name === 'sketch-show-highlight' ? 'sketchHighlights' : 'sketchGuides'
        interfacePreference.set({ [option]: !interfacePreference.getSnapshot()[option] })
      }
      else if (name === 'figma-show-comments') void dispatchEditorCommand(editor, name)
      else if (name === 'figma-show-annotations') {
        if (uiMode === 'figma') interfacePreference.set({ figmaAnnotations: !interfacePreference.getSnapshot().figmaAnnotations })
      }
      else if (name === 'sketch-show-comments' || name === 'sketch-include-resolved') {
        if (!canUseSketchSelectionCommand() || hasPendingEdits(editor)) return
        const option = name === 'sketch-show-comments' ? 'sketchComments' : 'sketchResolved'
        interfacePreference.set({ [option]: !interfacePreference.getSnapshot()[option] })
      }
      else if (name === 'sketch-select-next' || name === 'sketch-select-previous' || name === 'sketch-deselect') {
        if (!canUseSketchSelectionCommand() || (name !== 'sketch-deselect' && shortcutTargetOwnsKeyboard(document.activeElement))) return
        if (name === 'sketch-deselect') editor.clearSelection(); else editor.selectSibling(name === 'sketch-select-next' ? 1 : -1)
      }
      else if (name === 'toggle-left-sidebar' || name === 'toggle-right-inspector') {
        if (!shortcutTargetOwnsKeyboard(document.activeElement)) {
          if (uiMode === 'figma' && uiHidden) setUiHidden(false)
          togglePanel(name === 'toggle-left-sidebar' ? 'left' : 'right')
        }
      }
      else if (name === 'toggle-property-labels') {
        if (uiMode === 'figma') interfacePreference.set({ figmaPropertyLabels: !interfacePreference.getSnapshot().figmaPropertyLabels })
      }
      else if (name === 'toggle-ui') {
        if (!modalOwnsKeyboard(document.activeElement) && !shortcutTargetOwnsKeyboard(document.activeElement)) {
          if (uiMode === 'figma') setUiHidden(value => !value)
          else setUiMinimized(value => !value)
        }
      }
      else if (name === 'reopen-closed-tab') {
        requestReopenClosedTab()
      }
      else if (name === 'appearance-system' || name === 'appearance-light' || name === 'appearance-dark') {
        const nextAppearance = name === 'appearance-dark' ? 'dark' : name === 'appearance-light' ? 'light' : 'system'
        interfacePreference.set({ sketchAppearance: nextAppearance })
      }
      else if (name === 'interface-scale-in' || name === 'interface-scale-out' || name === 'interface-scale-reset') {
        changeInterfaceScale(name)
      }
      else {
        const command = resolveDesktopEditorCommand(name)
        if (command && ['delete', 'cut', 'paste', 'duplicate', 'group', 'ungroup', 'frame-selection'].includes(command) && figmaDev) {
          editor.notify('开发模式只能查看，不能修改文档', { key: 'devModeReadOnly' })
          return
        }
        if (command) void dispatchEditorCommand(editor, command)
      }
    }
    desktopCommandRef.current = command
    const layout = (e: KeyboardEvent) => {
      if (!editor.state.busy && !hasPendingEdits(editor)) applyInterfaceLayoutShortcut(e, editor)
    }
    const shortcut = (e: KeyboardEvent) => {
      if (largeDocument || (source && (!source.editingCanvas || e.key.toLowerCase() !== 'p'))) return
      const settingsMod = shortcutPlatform() === 'mac' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (!germanFigmaKeyboard && settingsMod && e.key === ',' && !e.shiftKey && !e.altKey && !e.repeat && !e.isComposing && e.keyCode !== 229 && !e.defaultPrevented) {
        e.preventDefault(); openSettings(); return
      }
      const sketchWorkspace = uiMode === 'sketch' && desktopSession?.supportsWorkspace
      const figmaSaveVersion = uiMode === 'figma' && e.altKey && !e.shiftKey && e.code === 'KeyS' && !e.getModifierState('AltGraph')
      const sketchSaveAs = uiMode === 'sketch' && shortcutPlatform() === 'mac' && e.altKey && e.shiftKey && !e.ctrlKey && e.code === 'KeyS'; const sketchCreateVersion = uiMode === 'sketch' && shortcutPlatform() === 'mac' && e.metaKey && e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'KeyS'
      if (sketchCreateVersion && ready && !e.defaultPrevented && !e.isComposing && !e.repeat && !shortcutTargetOwnsKeyboard(e.target)) { e.preventDefault(); command('save-version-history'); return }
      const key = figmaSaveVersion || sketchSaveAs ? 's' : e.key.toLowerCase()
      const propertySave = (key === 's' || (key === 't' && !e.shiftKey && !editableOwnsKeyboard(e.target))) && ownedPropertyPreviewTarget(editor, e.target)
      if (!ready || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat ||
          (e.altKey && !figmaSaveVersion && !sketchSaveAs) || (shortcutTargetOwnsKeyboard(e.target) && !propertySave && !(printDialogOpen() && key === 'p' && !e.shiftKey && (shortcutPlatform() === 'mac' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)))) return
      if (shortcutPlatform() === 'mac' ? (!e.metaKey || e.ctrlKey) : (!e.ctrlKey || e.metaKey)) return
      if (key === 's') {
        if (!figmaSaveVersion && !sketchSaveAs && e.shiftKey && uiMode === 'figma') return
        e.preventDefault()
        if (figmaSaveVersion) command('save-version-history'); else if (sketchSaveAs) command('saveAs')
        else if (desktopSession) command(!e.shiftKey ? 'save' : !savingPreference.getSnapshot().autoSave ? 'saveAs' : sketchWorkspace && !e.altKey ? 'duplicate-document' : 'saveAs'); else saveCurrentDesign()
      } else if (uiMode === 'sketch' && settingsMod && e.code === 'Comma' && e.shiftKey) {
        e.preventDefault(); command('sketch-document-settings')
      } else if (sketchWorkspace && key === 'o' && !e.altKey) {
        e.preventDefault(); command(e.shiftKey ? 'open' : 'sketch-open-workspace')
      } else if (desktopSession && key === 'o' && !e.shiftKey) {
        e.preventDefault(); command('open')
      } else if (desktopSession && key === 'n' && !e.shiftKey) {
        e.preventDefault(); command('new')
      } else if (uiMode === 'figma' && desktopSession?.supportsWorkspace && key === 't' && !e.shiftKey) {
        e.preventDefault(); openFigmaNewTab()
      } else if (key === 'p' && !e.shiftKey && !showHome && !printSurfaceUnavailable(source)) {
        e.preventDefault(); setMenu(false)
        if (uiMode === 'sketch' && !printDialogOpen()) {
          if (canUseSketchSelectionCommand()) requestSketchPreview()
        } else setPrintDialogMode('print')
      }
    }
    const allAssetsShortcut = (event: KeyboardEvent) => {
      if (!ready || showHome || largeDocument || switching || desktopStatus.busy ||
          desktopStatus.transitioning || editor.interactionActive || event.defaultPrevented ||
          event.keyCode === 229 || shortcutTargetOwnsKeyboard(event.target) ||
          !matchesAllAssetsShortcut(event, shortcutPlatform())) return
      event.preventDefault()
      setMenu(false)
      openExportPanel('assets')
    }
    window.addEventListener('keydown', allAssetsShortcut, true)
    window.addEventListener('keydown', layout, true)
    window.addEventListener('keydown', shortcut)
    const offCommand = desktop?.onCommand(command)
    const offLaunch = desktop?.plugins?.onLaunch?.(({ grant, command }) => {
      if (showHome || largeDocument || source) return
      pluginLaunchToken.current += 1; setMenu(false); setPluginPanelView('plugins')
      setPluginLaunch({ grant, ...(command ? { command } : {}), token: pluginLaunchToken.current })
    })
    const closeContext = (bridge: NonNullable<typeof desktop>) => ({
      ready, startupError, switching, desktopBusy: desktopStatus.busy, desktopTransitioning: desktopStatus.transitioning,
      editor, desktop: bridge, desktopSession,
      multipleWorkspaceTabs: !!desktopSession?.supportsWorkspace && desktopSession.tabsSnapshot().length > 1,
      documentChooser,
      isModalActive: () => modalOwnsKeyboard(document.activeElement),
      commitEdits: () => commitPendingEdits(editor),
      resumeEditor,
      cancelPrompt: () => cancelDesktopPromptRef.current(),
      dismissForLeave: () => dismissForLeaveRef.current(),
    })
    const offClose = desktop?.onCloseRequested(({ requestId, intent }) => {
      if (largeDocument || source) return
      const tabScoped = intent === 'tab' &&
        ((!!desktopSession?.supportsWorkspace && desktopSession.tabsSnapshot().length > 1) || !!documentChooser.current)
      if (!tabScoped) fileImports.invalidate()
      closeFlow.handle({ requestId, ...(intent ? { intent } : {}) }, closeContext(desktop))
    })
    if (desktop && (ready || startupError) && closeFlow.hasPendingStartupClose()) closeFlow.resumePending(closeContext(desktop))
    const offDeepLink = desktop?.onDeepLink?.((link) => {
      if (largeDocument || source) return
      deepLinkQueue.current = deepLinkQueue.current.then(async () => {
        const notify = (message: string) => editor.notify(message)
        if (!(await openDeepLink(link, { editor, session: desktopSession, notify }))) return
        resumeEditor()
        if (showHomeRef.current) await new Promise<void>(resolve => { pendingDeepLink.current = { link, resolve } })
        else await applyDeepLinkNavigation(link, editor)
      }).catch(error => editor.notify(error instanceof Error ? error.message : String(error)))
    })
    const offCloseCancelled = desktop?.onCloseCancelled?.(() => { desktopSession?.cancelClose() })
    return () => { window.removeEventListener('keydown', allAssetsShortcut, true); window.removeEventListener('keydown', layout, true); window.removeEventListener('keydown', shortcut); offCommand?.(); offLaunch?.(); offClose?.(); offDeepLink?.(); offCloseCancelled?.() }
  }, [editor, desktopSession, desktop, ready, startupError, fileImports, openSettings, showHome, switching, desktopStatus.busy, desktopStatus.transitioning, largeDocument, source, uiMode, menu, saveCurrentDesign, germanFigmaKeyboard, canUseSketchSelectionCommand, openSketchAssetCategory, openSketchAgentsToggle, openSketchAgentsSession, openSketchInsertion, showSelectedInAssetsView, unlinkSelectedFromLibrary, openLibraries, switchSketchWorkspace, changeInterfaceScale, requestSketchPreview, sketchComponentsVisible, replaceSketchTemplate])
  useEffect(() => {
    const live = desktop?.live
    const respondMerge = live?.respondMerge
    if (!live?.onMergeRequest || !respondMerge) return
    const offRequest = live.onMergeRequest(({ requestId }) => {
      const respond = (ok: boolean, documents?: Array<{ id: string; name: string; source?: WindowSourceReference }>) => {
        void respondMerge({ requestId, ok, ...(documents ? { documents } : {}) }).catch(() => undefined)
      }
      if (mergePrepareBusy.current || !desktopSession?.supportsWorkspace || source || largeDocument ||
          !ready || switching || desktopStatus.busy || desktopStatus.transitioning ||
          editor.state.busy || editor.interactionActive || modalOwnsKeyboard(document.activeElement)) {
        respond(false)
        return
      }
      mergePrepareBusy.current = true
      const documentId = editor.state.doc.id, session = editor.sessionGeneration
      void desktopSession.prepareWorkspaceMerge().then(documents => {
        mergePrepareBusy.current = false
        if (!documents || editor.state.doc.id !== documentId || editor.sessionGeneration !== session) {
          desktopSession.releaseWorkspaceMerge(); respond(false); return
        }
        mergeRequestRef.current = requestId
        respond(true, documents)
      }).catch(() => {
        mergePrepareBusy.current = false
        desktopSession.releaseWorkspaceMerge(); respond(false)
      })
    })
    const offAbort = live.onMergeAbort?.(({ requestId }) => {
      if (mergeRequestRef.current !== requestId) return
      mergeRequestRef.current = null; mergePrepareBusy.current = false; desktopSession?.releaseWorkspaceMerge()
    })
    const offCommit = live.onMergeCommit?.(({ requestId }) => {
      if (mergeRequestRef.current !== requestId) { void respondMerge({ requestId, ok: false }).catch(() => undefined); return }
      mergeRequestRef.current = null
      const ok = desktopSession?.finalizeWorkspaceMerge() === true
      if (!ok) editor.notify('合并窗口未能完成，当前窗口已保留', { key: 'mergeWindowsFailed', error: '' })
      void respondMerge({ requestId, ok }).catch(() => desktopSession?.releaseWorkspaceMerge())
    })
    return () => { offRequest(); offAbort?.(); offCommit?.() }
  }, [desktop, desktopSession, source, largeDocument, ready, switching, desktopStatus.busy, desktopStatus.transitioning, editor])
  async function handlePendingImport(payload: Exclude<DesktopPendingFile, import('./desktop').DesktopFile>) {
    return handleDelegatedNativeOpen(payload)
  }
  function resumeEditor() {
    if (!ready) return
    const enter = () => { if (interfacePreference.getSnapshot().uiMode === 'sketch' && !projectedNodeCount(editor.state.doc) && !editor.state.doc.designSystem && !hasPendingEdits(editor)) editor.load(newBlankDocument()); setShowHome(false); requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })) }
    if (kernelLayoutReady()) enter(); else void ensureKernelLayoutEngine().then(enter, err => { recordLocalError('runtime', err, 'OPERATION_FAILED'); editor.notify(`设计内核载入失败：${String(err)}`, { key: 'kernelStartupFailed', error: String(err) }) })
  }
  useEffect(() => {
    const pending = pendingDeepLink.current
    if (!pending || !ready) return
    if (showHome) { resumeEditor(); return }
    pendingDeepLink.current = null
    void applyDeepLinkNavigation(pending.link, editor).finally(pending.resolve)
  }, [showHome, ready, editor])
  async function openDroppedDesign(file: File, openInNewTab = true): Promise<boolean> {
    if (/\.fd$/i.test(file.name) && desktopSession && desktop?.openPickedFile) {
      setHomeImportError('')
      try {
        const opened = await desktopSession.openPicked(file)
        if (opened) { resumeEditor(); return true }
        if (desktopSession.status.error) {
          if (showHomeRef.current) setHomeImportError(desktopSession.status.error)
          editor.notify(desktopSession.status.error)
        }
        return opened
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        if (isMissingNativeFilePath(error, reason)) return importDesignFile(file, 'open', { openInNewTab })
        if (showHomeRef.current) setHomeImportError(reason)
        editor.notify(reason)
        return false
      }
    }
    return importDesignFile(file, 'open', { openInNewTab })
  }
  function openDroppedDesignBatch(files: readonly File[], skipped: readonly File[] = []) {
    return openDroppedBatch(files, skipped, { locale,
      openOne: file => openDroppedDesign(file, true),
      shouldStop: () => Boolean(largeDocumentRef.current),
      isHome: () => showHomeRef.current,
      homeError: setHomeImportError,
      notify: message => { editor.notify(message, { key: 'designImportFailed', error: message }) },
    })
  }
  function enterHome() {
    if (!ready || switching || desktopStatus.busy || !editor.settleOwnedPropertyPreview('navigation') || editor.interactionActive || !commitPendingEdits(editor)) return false
    setMenu(false); setShowMove(false); setShowRegions(false); setShowShapes(false); setShowDrawing(false); setShowUtility(false)
    if(source){void source.leave();return false}
    resetHomeCanvasSessions(editor); setShowHistory(false); setHistoryCreateMilestone(false); setHistoryInitialCompare(false); setShowExport(false); setExportEntry('merged'); setShowFramesPdf(false); setPrintDialogMode(null); setShowTools(false); setShowMemoryUsage(false); setShowFramePresets(null); setShowShapeBuilder(false); setShowColor(false); setShowAnimation(false); publishLiveAnimationSample(editor, null); setHomeImportError(''); setShowHome(true); setShowAutomation(false)
    return true
  }
  function openFigmaNewTab() {
    if (showHome && enteredCanvas.current && appMenuBarVisible && uiMode === 'figma' &&
        ready && !switching && !desktopStatus.busy && !desktopStatus.transitioning && !modalOwnsKeyboard(document.activeElement)) {
      setNewDocumentTab('selected')
      return
    }
    if (uiMode !== 'figma' || showHome || source || largeDocument || desktopStatus.transitioning ||
        (modalOwnsKeyboard(document.activeElement) && !ownedPropertyPreviewTarget(editor, document.activeElement))) return
    if (enterHome()) setNewDocumentTab('selected')
  }
  function closeOrphanLargeResult(result: DesktopResult<LargeDocumentStatus> | undefined) {
    if (desktop?.largeDocument && result?.status === 'ok') {
      void desktop.largeDocument.close({ owner: result.owner, expectedRevision: result.revision }).catch(error => { recordLocalError('desktop', error) })
    }
  }
  async function handleDelegatedNativeOpen(
    payload: DesktopDelegatedOpenResult,
    { throwOnError = false, openInNewTab = false }: { throwOnError?: boolean; openInNewTab?: boolean } = {},
  ): Promise<boolean> {
    if (payload.kind === 'large') {
      if (desktop?.largeDocument && !largeDocumentRef.current && !source) {
        setLargeDocument({ initialResult: payload.large, openingToken: beginOpening('import') })
        return true
      }
      closeOrphanLargeResult(payload.large)
      const message = locale === 'en'
        ? 'Close the current large document before opening another'
        : '请先关闭当前大文档，再打开另一个大文档'
      if (showHome) setHomeImportError(message)
      if (throwOnError) throw new Error(message)
      editor.notify(message)
      return false
    }
    const bytes = new Uint8Array(payload.bytes.byteLength)
    bytes.set(payload.bytes)
    const mime = payload.kind === 'image' ? rasterMimeFromName(payload.displayName) : null
    const picked = new File([bytes], payload.displayName, mime ? { type: mime } : undefined)
    if (payload.kind === 'image') {
      if (showHome) {
        const message = '请先打开画布，再导入图片'
        setHomeImportError(message)
        editor.notify(message, { key: 'openCanvasBeforeImageImport' })
        if (throwOnError) throw new Error(message)
        return false
      }
      await importImageFiles([picked])
      return true
    }
    return importDesignFile(picked, 'open', openInNewTab ? { openInNewTab: true } : undefined)
  }
  async function openPendingDesign(): Promise<boolean> {
    const imported = await desktop?.openPendingImport?.()
    if (imported?.status === 'error') {
      const message = importFailureText(imported.message, locale, !showHome) ?? imported.message
      if (showHome) setHomeImportError(message)
      editor.notify(message)
      return false
    }
    if (imported?.status === 'ok') {
      const opened = await handleDelegatedNativeOpen(imported)
      if (opened && (imported.pendingCount ?? 0) > 0 && imported.kind !== 'large') {
        void openPendingDesign()
      }
      return opened
    }
    return desktopSession ? desktopSession.openPending(payload => handleDelegatedNativeOpen(payload)) : false
  }
  async function openLocalDesign(): Promise<boolean | 'pending'> {
    if (!ready || switching || desktopStatus.busy || editor.interactionActive || !commitPendingEdits(editor)) return false
    fileImports.invalidate()
    if (desktopSession && desktop?.openFileDialog) {
      setHomeImportError('')
      const outcome = await desktopSession.openDialog()
      if (outcome.status === 'opened') {
        resumeEditor()
        return true
      }
      if (outcome.status === 'error') {
        const message = importFailureText(outcome.message, locale, !showHome) ?? outcome.message
        if (showHome) setHomeImportError(message)
        throw new Error(message)
      }
      if (outcome.status === 'delegated') {
        return handleDelegatedNativeOpen(outcome.payload, { throwOnError: true })
      }
      if (outcome.status === 'delegated-files') {
        const opened = await openDelegatedDialogFiles(outcome.payloads, {
          locale, desktop,
          importDesignFile: (picked, targetMode, options) => importDesignFile(picked, targetMode, options),
          handleDelegatedNativeOpen,
        })
        if (opened) resumeEditor()
        return opened
      }
      return false
    }
    if (desktopSession && !desktop?.openPickedFile) {
      const opened = await desktopSession.open()
      if (!opened && desktopSession.status.error) throw new Error(desktopSession.status.error)
      return opened
    }
    importMode.current = 'open'
    file.current?.click()
    return 'pending'
  }
  async function triggerImportFile(mode: AppImportDialogMode): Promise<boolean | 'pending'> {
    if (desktop?.openFileDialog && pickingImportDialog.current) return false
    pickingImportDialog.current = true
    try {
      return await openAppImportDialog(mode, {
        desktop,
        desktopSession,
        locale,
        showHome,
        canStart: () => ready && !switching && !desktopStatus.busy && !editor.interactionActive && commitPendingEdits(editor),
        invalidateImports: () => fileImports.invalidate(),
        openLocalDesign,
        handleDelegatedNativeOpen,
        importDesignFile: (picked, targetMode, options) => importDesignFile(picked, targetMode, options),
        importImageFiles,
        closeOrphanLargeResult,
        openHiddenFileInput: targetMode => {
          importMode.current = targetMode
          file.current?.click()
        },
        notifyCanvasRequired: () => {
          const message = '请先打开画布，再导入图片'
          setHomeImportError(message)
          editor.notify(message, { key: 'openCanvasBeforeImageImport' })
        },
      })
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error)
      const zh = importFailureText(raw, 'zh-CN', !showHome) ?? raw
      const en = importFailureText(raw, 'en', !showHome) ?? raw
      editor.notify(zh, { key: 'designImportFailed', error: en })
      return false
    } finally {
      pickingImportDialog.current = false
    }
  }
  const homeSource = showHome ? (() => {
    const fileSource = localHomeSource(desktopSession, {
      list: localList, listPage: localListPage,
      listDeleted: async () => (await localList()).filter(entry => entry.deleted), listDeletedPage: async request => localListPage({ ...request, deletedOnly: true }),
      ops: {
        purge: async (id, revision) => {
          const entry = (await localList()).find(item => item.id === id)
          if (!entry || entry.revision !== revision || !entry.deleted) return false
          return localPurge(id)
        },
        emptyTrash: async () => {
          const result = await localEmptyTrash()
          return { purged: result.documents.length, reclaimedBytes: 0 }
        },
      },
      open: async id => {
        if (!ready || switching || editor.interactionActive || !commitPendingEdits(editor)) return false
        const request = fileImports.begin(editor)
        try {
          const record = await importStep(request, () => localOpen(id))
          if (!record) throw new Error('本机设计已不存在，请刷新列表')
          const opened = await switchDocument(record.document, record, true, request)
          if (!opened && request.isCurrent()) throw new Error('打开未完成，当前设计已保留')
          return opened
        } finally { request.finish() }
      },
    })
    async function readHomeDocument(entry: HomeEntry) {
      if (entry.deleted) return undefined
      // A dirty current document is the freshest Home export; the listing's revision can lag behind an autosave.
      if (editor.authoredDocument.id === entry.id) { commitPendingEdits(editor); return editor.authoredDocument }
      if (desktopSession) { const peeked = await desktopSession.peekWorkspaceDocument(entry.id); return peeked?.document.id === entry.id && peeked.revision >= entry.revision ? peeked.document : undefined }
      const record = await localOpen(entry.id); return record?.document.id === entry.id && record.revision >= entry.revision ? record.document : undefined
    }
    async function exportHomeEntry(id: string, revision: number) {
      const document = await readHomeDocument({ id, name: '', revision, updatedAt: 0, deleted: false })
      if (!document || document.id !== id) return false
      const publish = desktop?.exportProductFile
      if (publish) {
        const bytes = await exportFdInWorker(document)
        const safe = document.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim().slice(0, 120) || 'design'
        const filename = safe.toLowerCase().endsWith('.fd') ? safe : `${safe}.fd`
        const result = await publish({ kind: 'fd', filename, bytes })
        if (result.status === 'cancelled') return false
        if (result.status !== 'ok') throw new Error(result.message)
        return true
      }
      await exportDocumentAsync(document)
      return true
    }
    async function revealHomeEntry(id: string) {
      const reveal = desktop?.revealWorkspaceLibrary
      if (!reveal) return false
      const result = await reveal({ id })
      if (result.status === 'cancelled') return false
      if (result.status !== 'ok') throw new Error(result.message)
      return true
    }
    const browserSource = desktopSession ? fileSource : {
      ...fileSource,
      open: (id: string) => id === editor.state.doc.id ? fileSource.open(id) : openWebDesign(() => fileSource.open(id).then(opened => opened === true)),
      ops: {
        trash: async (id: string) => { await localTrash(id, true); return true },
        restore: async (id: string) => { await localTrash(id, false); return true },
      },
    }
    return {
      ...browserSource,
      open: (id: string) => openHomeDocumentInPreferredWindow(id, desktopSession, browserSource.open),
      preview: (entry: HomeEntry) => entry.deleted ? Promise.resolve(undefined) : loadHomeArtboardPreview(entry, () => readHomeDocument(entry)),
      ops: {
        ...browserSource.ops,
        exportFile: exportHomeEntry,
        ...(desktop?.revealWorkspaceLibrary ? { reveal: revealHomeEntry } : {}),
      },
    }
  })() : undefined
  const focusCanvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
  const chooseTool = (tool: Tool) => { void activateTool(editor,tool);focusCanvas() }
  const openToolbarMenu = (name: 'move' | 'regions' | 'shapes' | 'drawing' | 'commands' | 'utility', open: boolean) => {
    setShowMove(open && name === 'move')
    setShowRegions(open && name === 'regions'); setShowShapes(open && name === 'shapes'); setShowDrawing(open && name === 'drawing'); setShowCommands(open && name === 'commands')
    setShowUtility(open && name === 'utility')
  }
  const actionLabels: Record<string, string> = { '撤销': toolbarText.undo, '重做': toolbarText.redo, '左对齐': toolbarText.alignLeft, '水平居中': toolbarText.alignCenter, '右对齐': toolbarText.alignRight, '顶部对齐': toolbarText.alignTop, '垂直居中': toolbarText.alignMiddle, '底部对齐': toolbarText.alignBottom, '水平等距': toolbarText.distributeHorizontal, '垂直等距': toolbarText.distributeVertical }
  const action = (label: string, Icon: GlyphIcon, fn: () => void, disabled = false, menuItem = false) => (
    <button type="button" title={menuItem ? actionLabels[label] || label : undefined} data-tooltip={menuItem ? undefined : label === '撤销' ? `${toolbarText.undo} (${shortcutLabel('undo', shortcutContext)})` : label === '重做' ? `${toolbarText.redo} (${shortcutLabel('redo', shortcutContext)})` : actionLabels[label] || label}
      aria-label={label === '撤销' ? toolbarText.undo : label === '重做' ? toolbarText.redo : actionLabels[label] || label} data-property-preview-undo={label === '撤销' ? '' : undefined} role={menuItem ? 'menuitem' : undefined} tabIndex={menuItem ? -1 : undefined} disabled={disabled}
      onClick={() => { focusCanvas(); fn() }}>
      <Icon size={16} />
    </button>
  )
  const shapeTools = useMemo(() => ['rectangle', 'line', 'arrow', 'ellipse', 'polygon', 'star'].map(id => tools.find(tool => tool.id === id)!), [tools])
  const moveTool = tools.find(({ id }) => id === s.tool && ['select', 'hand', 'scale', 'zoom'].includes(id)) || tools.find(({ id }) => id === lastMoveTool)!
  const regionTool = tools.find(({ id }) => id === s.tool && ['frame', 'section', 'slice'].includes(id)) || tools.find(({ id }) => id === lastRegionTool)!
  const shapeTool = shapeTools.find(({ id }) => id === s.tool) || tools.find(({ id }) => id === lastShapeTool)!
  const figmaDesignTools = uiMode === 'figma' && !figmaDraw
  const drawingTools = useMemo(() => tools.filter(({ id }) => id === 'pen' || id === 'pencil' ||
    !figmaDesignTools && figmaDrawPaintTools.has(id)), [tools, figmaDesignTools])
  const drawingTool = drawingTools.find(({ id }) => id === s.tool) ||
    drawingTools.find(({ id }) => id === lastDrawingTool) || drawingTools[0]
  const utilityTool = utilityTools.find(({ id }) => id === s.tool) || utilityTools.find(({ id }) => id === lastUtilityTool)!
  const alignment = uiMode === 'sketch' ? { align: false, distribute: false } : alignmentAvailability(editor)
  const toolbarCommands = showCommands || showDrawing ? canvasMenuItems(editor) : []
  const commandDisabled = (command: EditorCommand) => {
    const item = toolbarCommands.find(item => item.command === command)
    return !item || !!item.disabled
  }
  const handlePreviewFlow = useCallback((startNode?: string) => setShowPrototype({ kind: 'inline', startNode }), [])
  const handleAppMenuCommand = useCallback((name: DesktopCommand) => desktopCommandRef.current(name), [])
  const openSketchSidebar = useCallback(() => {
    setUiMinimized(false)
    setShowLayers(true)
  }, [])
  const switchWorkspaceSection = useCallback((section: WorkspaceSection) => {
    if (editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) return false
    setVariableWorkspace(null)
    setShowToolPanel(false)
    setWorkspaceSection(section); setShowLayers(true); setUiMinimized(false)
    return true
  }, [editor])
  const layerPageLink = useMemo<PageLinkResolver | undefined>(() =>
    desktopSession?.supportsWorkspace && !source && !largeDocument
      ? page => (!pageDivider(page) &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.doc.id) &&
          /^[A-Za-z0-9._:-]{1,128}$/.test(page.id)
          ? `futureox-design://${s.doc.id}?page-id=${encodeURIComponent(page.id)}`
          : undefined)
      : undefined,
  [desktopSession, source, largeDocument, s.doc.id])
  const onCopyPageLink = useMemo(() =>
    desktopSession?.supportsWorkspace && !source && !largeDocument
      ? async () => { await desktopSession.ensureCurrentWorkspacePersisted() }
      : undefined,
  [desktopSession, source, largeDocument])
  const sketchDocuments = useMemo(() =>
    uiMode === 'sketch' && desktopSession?.supportsWorkspace
      ? <WorkspaceTabs session={desktopSession} activeId={s.doc.id} sidebar editor={source ? undefined : editor} />
      : undefined,
  [uiMode, desktopSession, s.doc.id, source, editor])
  const canPreviewPrototype = useMemo(() => uiMode === 'figma' && prototypePlaybackReady(s.doc, s.page), [uiMode, s.doc, s.page])
  const cancelOpeningOverlay = useCallback(() => {
    if (!openingActivity || openingActivity.phase === 'ready') return
    fileImports.invalidate()
    setImporting(false)
    if (source?.busy) source.cancel(); else if (desktop?.largeDocument && largeDocument && !source) void desktop.largeDocument.cancel().catch(error => { recordLocalError('desktop', error) })
    settleOpening(openingActivity.token, 'failed')
  }, [openingActivity, fileImports, source, desktop, largeDocument, settleOpening])
  const [hostFileDialogOpen, setHostFileDialogOpen] = useState(false)
  useEffect(() => {
    if (!desktop?.onFileDialogState) { setHostFileDialogOpen(false); return }
    const unsubscribe = desktop.onFileDialogState(state => setHostFileDialogOpen(Boolean(state.active)))
    return () => { unsubscribe(); setHostFileDialogOpen(false) }
  }, [desktop])
  const hostFileDialogBackdrop = hostFileDialogOpen ? (
    <div className="feature-backdrop host-file-dialog-backdrop" role="dialog" aria-modal="true"
      aria-label={locale === 'en' ? 'File dialog' : '文件对话框'}
      onPointerDown={e => { e.preventDefault(); e.stopPropagation() }}
      onClick={e => { e.preventDefault(); e.stopPropagation() }} />
  ) : null
  const openingOverlay = <DocumentOpening activity={openingActivity} english={locale === 'en'} onCancel={cancelOpeningOverlay} />
  const showFileActivity = !openingActivity && !source?.onOpeningStatus && !showHome && !source?.openingPreview &&
    (!ready || switching || (transitionBlocksInput && !desktopPrompt && !desktopStatus.managedOpening))
  const openingOverlayActive = Boolean(
    documentOpeningSuppressesCanvasLoading(openingActivity) ||
    showFileActivity ||
    (importing && !showHome) ||
    source?.openingOverlayActive,
  )
  const fileActivity = activityKind({ ready, switching, transitioning: !!(desktopStatus.transitioning && !desktopPrompt), importing })
  const canvasEmpty = !source && (s.doc.pages.find(page => page.id === s.page)?.children.length ?? 0) === 0
  const saveStatusSource = source
    ? (source.error ? '自动保存或加载失败' : source.busy ? '处理中…' : source.dirty ? '自动保存中…' : '已自动保存到工作副本')
    : desktopSession
      ? (!ready ? '载入中'
        : desktopStatus.operation === 'save' ? '自动保存中…'
        : desktopStatus.conflict ? (desktopSession.supportsWorkspace ? '本机库存在新版本' : '文件已被外部修改')
        : desktopStatus.error ? '操作失败，修改已保留'
        : desktopStatus.dirty
          ? (desktopStatus.recoveryWarning ? '自动保存有警告'
            : desktopStatus.pristineBlank ? (desktopSession.supportsWorkspace ? '编辑后自动保存' : '未保存到文件')
            : desktopSession.supportsWorkspace ? '自动保存中…' : '未保存到文件')
        : desktopStatus.warning ? '已写入，有持久化警告'
        : desktopSession.supportsWorkspace
          ? (desktopStatus.sourceName
            ? (desktopStatus.sourceDirty ? '已自动保存到工作副本，磁盘文件未更新' : '已保存到磁盘文件')
            : '已自动保存到工作副本')
          : '已保存到文件')
      : saved
  const saveStatusText = translateProfessional(saveStatusSource, locale)
  const saveStatusError = source ? source.error : desktopSession ? desktopStatus.error : saved.includes('失败') ? saved : ''
  const saveStatusDetail = saveStatusError || (!source && desktopSession ? desktopStatus.warning || desktopStatus.recoveryWarning : '')
  const saveStatusPristine = !source && !!desktopSession && ready && desktopStatus.operation === 'idle' &&
    !desktopStatus.conflict && !desktopStatus.error && !desktopStatus.recoveryWarning && desktopStatus.dirty && desktopStatus.pristineBlank
  const saveStatusDirty = source ? source.dirty : !!desktopSession && ((desktopStatus.dirty && !saveStatusPristine) || !!desktopStatus.sourceDirty)
  const saveStatusHelp = source || desktopSession
    ? translateProfessional(
        saveStatusDetail || (desktopStatus.sourceName
          ? `${translateProfessional('源文件', locale)}：${desktopStatus.sourceName} · ${platformModifierText('⌘S', shortcutPlatform())} ${translateProfessional('写回该文件；编辑自动保存到工作副本', locale)}`
          : saveStatusPristine && desktopSession?.supportsWorkspace
            ? '编辑后将自动保存到本机文档库'
            : '编辑自动保存到独立工作副本，原文件保持不变'),
        locale,
      )
    : ''
  const saveStatusTitle = saveStatusHelp && saveStatusHelp !== saveStatusText ? `${saveStatusText} — ${saveStatusHelp}` : saveStatusText
  const toolbarDisabled = !ready || switching || desktopStatus.transitioning ||
    (editor.interactionActive && !editor.propertyPreviewActive)
  const [designCheck, setDesignCheck] = useState<DesignCheckScope>()
  const [designCheckVisual, setDesignCheckVisual] = useState<DesignCheckVisual>()
  const closeDesignCheck = useCallback(() => { setDesignCheck(undefined); setDesignCheckVisual(undefined) }, [])
  const checkAvailable = uiMode === 'figma' && !showHome && !source && !largeDocument && !toolbarDisabled && !s.busy
  useEffect(() => bindImportWarnings(editor, report => {
    const actionable = actionableImportWarnings(report.warnings)
    if (actionable.length) setImportReport({ documentId: report.documentId, warnings: actionable, ...(report.droppedOccurrences !== undefined ? { droppedOccurrences: report.droppedOccurrences } : {}) })
  }), [editor])
  useEffect(() => bindCheckDesignsRequest(editor, scope => {
    if (checkAvailable && commitPendingEdits(editor) && !editor.interactionActive &&
        editor.sessionGeneration === scope.session && editor.state.page === scope.pageId) setDesignCheck(scope)
  }), [editor, checkAvailable])
  const showDesignCheck = !!designCheck && checkAvailable && designCheck.session === editor.sessionGeneration &&
    designCheck.pageId === s.page
  useEffect(() => { if (designCheck && !showDesignCheck) closeDesignCheck() }, [designCheck, showDesignCheck, closeDesignCheck])
  const missingSourceFontUsage = useMemo(() => showHome || source ? [] : unmatchedEditableSourceFontUsage(s.doc), [showHome, source, s.doc])
  const hostLocalFonts = useHostLocalFonts(missingSourceFontUsage.some(row => row.references > row.digestReferences))
  const missingFontCount = useMemo(() => showHome || source ? 0 : missingEditableSourceFontUsage(s.doc, hostLocalFonts).length, [showHome, source, s.doc, hostLocalFonts])
  // A large source workspace still owns the parent document's leave
  // handshake. Keep its confirmation reachable while the main shell is hidden.
  const leaveDialog = desktopPrompt && <DesktopLeaveDialog name={desktopPrompt.targetName ?? s.doc.name} reason={desktopPrompt.reason} targetRevision={desktopPrompt.targetRevision} onDecision={(decision) => {
        desktopPrompt.resolve(decision)
      }} />
  if (largeDocument && desktop?.largeDocument) return <><ErrorBoundary variant="panel" label="大文档工作区" onClose={() => { closeOrphanLargeResult(largeDocument.initialResult); setLargeDocument(null) }}><Suspense fallback={null}><LargeDocumentWorkspace bridge={desktop.largeDocument} parentEditor={editor} initialFile={largeDocument.file} initialResult={largeDocument.initialResult}
    onInitialOpening={largeOpeningToken !== undefined ? onLargeOpening : undefined}
    outerOpeningOverlayActive={documentOpeningSuppressesCanvasLoading(openingActivity)}
    renderWorkbench={workspace=><App sourceWorkspace={workspace}/>}
    onExit={file=>{onLargeOpening('failed');setLargeDocument(null);if(file)queueMicrotask(()=>void importDesignFile(file))}}
    onPrepareWindowClose={async requestId=>{
      void desktop.acknowledgeClose?.({ requestId, state: 'awaiting-user' }).catch(error => { recordLocalError('desktop', error) })
      const approved=!!desktopSession&&await desktopSession.requestClose()
      const allow=approved&&!!desktopSession?.closeReady
      if(!allow){
        await desktop.respondToClose({allow:false,requestId})
        desktopSession?.cancelClose()
        return false
      }
      return true
    }}
    onWindowClose={async requestId=>{
      const allow=!!desktopSession?.closeReady
      const response=await desktop.respondToClose({allow,requestId})
      if(!allow||!response.accepted)desktopSession?.cancelClose()
    }}/></Suspense></ErrorBoundary>{hostFileDialogBackdrop}{openingOverlay}{leaveDialog}</>
  const checkVisual = showDesignCheck && designCheckVisual?.base === s.doc ? designCheckVisual : undefined
  const agentLauncher = <DesignAgentLauncher editor={editor} desktop={desktop} showLabel={appMenuBarVisible && adaptivePanels.density === 'wide'} disabled={!ready || switching || s.busy}
    onImport={(file, mode) => void importDesignFile(file, mode)} />
  const inlineFigmaTabs = uiMode === 'figma' && !source && !!desktopSession?.supportsWorkspace
  const figmaTabs = inlineFigmaTabs && desktopSession && <WorkspaceTabs session={desktopSession} activeId={s.doc.id}
    editor={source ? undefined : editor} onOpenNewTab={openFigmaNewTab} titleBar={appMenuBarVisible} homeSelected={showHome && !documentChooserActive}
    newDocumentTab={newDocumentTab ? { selected: documentChooserActive, select: openFigmaNewTab,
      close: () => { if (documentChooserActive) resumeEditor(); setNewDocumentTab(null) } } : undefined}
    onActivateDocument={showHome ? () => {
      setNewDocumentTab(value => value === 'selected' ? 'parked' : value)
      resumeEditor()
    } : undefined} />
  const figmaChromeHidden = uiMode === 'figma' && uiHidden
  const selectionShowsInspector = uiMinimized ? uiMode === 'figma' && s.selection.length > 0 : showInspector
  const figmaNameInSidebar = uiMode === 'figma' && !sourceBrowsing && showLayers && !uiMinimized && !uiHidden && !showHome
  const verticalRail = appMenuBarVisible && figmaNameInSidebar && adaptivePanels.density === 'wide' &&
    !source && !adaptivePanels.preferences.figmaMinimizeLeftNav
  const documentLocation = <button type="button" className="document-location" title={desktopSession?.supportsWorkspace ? menuText.openLibrary : undefined}
            aria-haspopup={desktopSession?.supportsWorkspace ? 'dialog' : undefined} onClick={openPersistentLibrary}>{desktopSession ? menuText.localDesign : menuText.myDesigns}</button>
  function figmaFileButton(docked: boolean) {
    return <button ref={fileMenuTrigger} className="brand" aria-label={panelText.fileMenu} aria-haspopup="menu" aria-expanded={menu} onKeyDown={fileMenuKeyDown} onClick={toggleFileMenu}>
            <img className="brand-mark" src={webPath('/branding/futureox-desgin.svg')} width="28" height="28" alt="" aria-hidden="true" />
            {!docked && <strong>Futureox Design</strong>}
            <ChevronDown size={14} />
          </button>
  }
  const figmaInspectorDocked = uiMode === 'figma' && !showHome && !uiHidden && selectionShowsInspector
  const vectorChrome = vectorEditChrome(s.tool, s.vectorEditLatched ?? false)
  const figmaVectorEdit = uiMode === 'figma' && !figmaDev && vectorChrome.active
  const figmaViewsFloat = uiMode === 'figma' && !uiMinimized && !figmaVectorEdit
  const figmaZoomDocked = figmaInspectorDocked
  const figmaPreviewDocked = figmaInspectorDocked
  const documentNameField = <DocumentNameField editor={editor} label={menuText.documentName}
    value={source?.name === '正在打开文件' ? translateProfessional(source.name, locale) : (source?.name || s.doc.name)}
    readOnly={!!source || figmaDev} />
  const figmaTitleGroup = <div className="figma-document-name-group">{documentNameField}<FigmaTitleMenu
    editor={editor} locale={locale} platform={shortcutContext.platform}
    disabled={!ready || switching || desktopStatus.busy}
    readOnly={!!source || figmaDev || editor.readOnly}
    canHistory={ready && !switching && !desktopStatus.busy && !source && !largeDocument}
    canLibraries={!sourceBrowsing}
    canDuplicate={ready && !switching && !desktopStatus.busy && !source}
    canRename={!source && !figmaDev && !editor.readOnly}
    onShowHistory={() => { setHistoryCreateMilestone(false); setHistoryInitialCompare(false); setShowHistory(true) }}
    onOpenLibraries={openLibraries}
    onExport={() => openExportPanel('assets')}
    onOpenColorSettings={() => { if (!source && !figmaDev && !editor.readOnly) { setColorPanelTab('color'); setShowColor(true) } }}
    onDuplicate={() => { if (desktopSession?.supportsWorkspace) void desktopSession.duplicateDocument(); else void switchDocument({ ...structuredClone(s.doc), id: uid(), name: duplicateName(s.doc.name, locale) }, undefined, false) }}
    onRename={() => { const input = document.querySelector<HTMLInputElement>('.figma-document-name-group input'); input?.focus({ preventScroll: true }); input?.select() }} /></div>
  const figmaHideLabel = shortcutLabel('toggle-ui', shortcutContext)
  const chromeUsesHidden = uiMode === 'figma'
  const chromeCollapsed = chromeUsesHidden ? uiHidden : uiMinimized
  const toggleShownChrome = chromeUsesHidden ? toggleFigmaChrome : toggleUi
  const uiCollapseButton = <button type="button" className="ui-collapse-toggle"
            aria-label={chromeCollapsed ? menuText.expandUi : menuText.collapseUi}
            title={`${menuText.collapseUi} / ${menuText.expandUi} (${chromeUsesHidden ? figmaHideLabel ?? formatShortcutCombo('Mod+\\', shortcutContext.platform) : formatShortcutCombo('Mod+.', shortcutContext.platform)})`}
            aria-pressed={chromeCollapsed} onClick={toggleShownChrome}>
            {chromeCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}<span className="ui-collapse-toggle-label" aria-hidden="true">{chromeCollapsed ? menuText.expandUi : menuText.collapseUi}</span>
          </button>
  const previewPrototype = uiMode === 'figma' && <button type="button" className="prototype-preview-button" aria-label={locale === 'en' ? 'Preview prototype' : '预览原型'} title={locale === 'en' ? 'Preview prototype' : '预览原型'}
            disabled={!canPreviewPrototype} onClick={() => setShowPrototype({ kind: 'inline' })}><Play size={16} /><span>{locale === 'en' ? 'Preview' : '预览'}</span></button>
  const figmaZoom = <div ref={setFigmaZoomHost} className="properties-zoom"
    data-testid={figmaZoomDocked ? 'figma-docked-zoom' : undefined}
    onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => event.stopPropagation()} />
  const exportLabel = locale === 'en' ? 'Export' : '导出'
  const workspaceExport = <button type="button" className="primary workspace-export" aria-label={exportLabel}
    onClick={() => openExportPanel()}>
    <Download size={14} className="header-export-icon" aria-hidden="true" />
    <span className="header-export-label">{exportLabel}</span><ChevronDown size={12} aria-hidden="true" />
  </button>
  const presentationChoices = <ToolPopover label={locale === 'en' ? 'Presentation options' : '演示选项'}
    className="presentation-options" icon={<ChevronDown size={14} />}
    disabled={!canPreviewPrototype} open={showPresentationMenu} onOpenChange={setShowPresentationMenu}>
    {([
      ['inline', 'Preview in editor', '在编辑器中预览', formatShortcutCombo('Shift+Space', shortcutContext.platform)],
      ['present', 'Present prototype', '演示原型', formatShortcutCombo('Mod+Alt+Enter', shortcutContext.platform)],
    ] as const).map(([kind, en, zh, combo]) =>
      <button key={kind} type="button" role="menuitem" tabIndex={-1} onClick={() => {
        setShowPresentationMenu(false)
        setShowPrototype({ kind })
      }}><span>{locale === 'en' ? en : zh}</span><kbd>{combo}</kbd></button>)}
  </ToolPopover>
  const handToolLabel = localizedToolLabel('hand', locale, '平移')
  const codeToolLabel = localizedToolLabel('code-block', locale, boardToolNames['code-block'])
  const codeToolKey = toolShortcutLabel('code-block', shortcutContext)
  const english = locale === 'en'
  const resourcesLabel = english ? 'Insert component' : '插入组件'
  const insertResource = () => requestCommandSearch(document.querySelector('[data-testid="canvas"]'), 'components')
  const toolGroups: WorkspaceToolGroup[] = uiMode === 'figma' && showToolPanel ? [
    { label: english ? 'Create' : '创建', items: tools.filter(item => ['frame', 'rectangle', 'ellipse', 'pen', 'text'].includes(item.id)).map(item => ({
      label: item.label, icon: item.icon, shortcut: item.key, disabled: toolbarDisabled || figmaDev, active: s.tool === item.id,
      activate: () => chooseTool(item.id),
    })).concat([{ label: resourcesLabel, icon: Component, shortcut: shortcutLabel('open-quick-insert', shortcutContext) ?? '', disabled: toolbarDisabled || figmaDev, active: false, activate: insertResource }]) },
    { label: toolbarText.utilityTools, items: [
      ...utilityTools.map(({ id, label, icon, key }) => ({
        label, icon, shortcut: key, disabled: toolbarDisabled || figmaDev, active: s.tool === id, activate: () => chooseTool(id),
      })),
      { label: codeToolLabel, icon: Braces, shortcut: codeToolKey, disabled: toolbarDisabled || figmaDev, active: s.tool === 'code-block', activate: () => chooseTool('code-block') },
    ] },
    { label: english ? 'Document' : '文档', items: [
      { label: english ? 'Styles' : '样式', icon: Palette, active: false, activate: () => setShowTools('styles') },
      { label: english ? 'Libraries' : '资源库', icon: LibraryBig, active: false, activate: openLibraries },
      { label: english ? 'Motion' : '动效', icon: Clapperboard, active: showAnimation, disabled: !!sourceBrowsing || figmaDev, activate: () => { if (sourceBrowsing || figmaDev) return; setFigmaDrawMode(false); setShowAnimation(v => !v) } },
      { label: english ? 'Plugins' : '插件', icon: Puzzle, active: false, disabled: !!source || !!largeDocument, activate: () => setPluginPanelView('plugins') },
    ] },
  ] : []
  const propertyHost = {
    panelRef: rightPanel, label: menuText.propertiesWorkspace,
    resize: <PanelResizeHandle side="right" blocked={editor.interactionActive || hasPendingEdits(editor)} canResize={() => !editor.interactionActive && !hasPendingEdits(editor)}
      onCollapse={() => setShowInspector(false)} />,
    agent: agentDockMounted
      ? <ErrorBoundary variant="panel" label="设计助手"><DeferredPanel load={loadAgentDock} locale={locale} component="design-agent-dock"
          panelProps={{ editor, desktop, disabled: !ready || switching || s.busy, onImport: (file, mode) => void importDesignFile(file, mode) }}
          fallback={<div id="design-agent-dock" className="design-agent-dock"><p className="dialog-status-note" role="status">{locale === 'en' ? 'Loading assistant…' : '正在加载智能助手…'}</p></div>} /></ErrorBoundary>
      : <div id="design-agent-dock" className="design-agent-dock" hidden />,
  }
  const inspectorContent = source && !source.showLayers ? <SourcePageInspector source={source} editor={editor} />
    : figmaDev
      ? (['comments', 'annotate'].includes(s.tool) || !!s.commentDraft || !!s.commentSelection
          ? <Suspense fallback={null}><ReviewsPanel editor={editor} /></Suspense>
          : <Suspense fallback={null}><DevInspector editor={editor} document={s.doc} page={s.page} selection={s.selection} locale={locale} syntax={devSyntax} onSyntaxChange={setDevSyntax} onCompareChanges={() => { setHistoryCreateMilestone(false); setHistoryInitialCompare(true); setShowHistory(true) }} /></Suspense>)
    : (s.tool === 'comments' || (uiMode === 'figma' && s.tool === 'annotate')) ? <Suspense fallback={null}><ReviewsPanel editor={editor} /></Suspense>
    : uiMode === 'figma' && activeProperties === 'prototype' ?
      <Suspense fallback={null}><DesignTools editor={editor} initialTab="prototype" embedded onClose={() => setPropertiesTab('design')}
        onPresent={startNode => setShowPrototype({ kind: 'presentation', startNode })} /></Suspense>
    : <PendingEditContext.Provider value={editor} key={editor.sessionGeneration}>
        <Suspense fallback={null}><Inspector editor={editor} allowSpatial={!source} allowSourceCanvasColor={!!source?.exportSelectedSketch} blurEffectIndex={blurEffectIndex} blurStopIndex={blurStopIndex}
              onSelectBlurStop={selectBlurStop} onEditBlur={editBlur}
              onPreviewSketchStart={sketchDocumentInspector ? requestSketchPreview : undefined}
              onOpenDocumentColors={!source && (sketchDocumentInspector || (uiMode === 'figma' && !sourceBrowsing && !s.selection.length)) ? handleOpenDocumentColors : undefined}
              onOpenDocumentFonts={!source && (sketchDocumentInspector || uiMode === 'figma') ? handleOpenDocumentFonts : undefined}
              onOpenPageVariables={uiMode === 'figma' && !sourceBrowsing ? openVariablesWorkspace : undefined}
              onOpenPageStyles={uiMode === 'figma' && !sourceBrowsing ? handleOpenPageStyles : undefined}
              onOpenPageExport={uiMode === 'figma' && !sourceBrowsing ? handleOpenPageExport : undefined}
              onEditSpecification={openSpecification} onRelaunchPlugin={handleRelaunchPlugin} /></Suspense>
      </PendingEditContext.Provider>
  const exitVectorEdit = () => {
    void activateTool(editor, 'select').then(() => {
      if (editor.state.tool === 'select') editor.set({ editingVertex: null, editingVertices: [] })
      document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
    })
  }
  const vectorCandidate = figmaVectorEdit && s.selection.length === 1 ? projectedNode(s.doc, s.selection[0]) : null
  const dockedVector = isVectorEditableNode(vectorCandidate) ? vectorCandidate : null
  const designToolbar = (
    <AppDesignToolbar
      editor={editor}
      state={s}
      locale={locale}
      english={english}
      toolbarText={toolbarText}
      shortcutContext={shortcutContext}
      ready={ready}
      showHome={showHome}
      source={source}
      largeDocument={largeDocument}
      toolbarDisabled={toolbarDisabled}
      figmaDev={figmaDev}
      figmaDraw={figmaDraw}
      figmaDesignTools={figmaDesignTools}
      figmaVectorEdit={figmaVectorEdit}
      figmaViewsFloat={figmaViewsFloat}
      dockedVector={dockedVector}
      tools={tools}
      shapeTools={shapeTools}
      drawingTools={drawingTools}
      utilityTools={utilityTools}
      moveTool={moveTool}
      regionTool={regionTool}
      shapeTool={shapeTool}
      drawingTool={drawingTool}
      utilityTool={utilityTool}
      showMove={showMove}
      showRegions={showRegions}
      showShapes={showShapes}
      showDrawing={showDrawing}
      showUtility={showUtility}
      showCommands={showCommands}
      showAnimation={showAnimation}
      commandSearchOpen={commandSearchOpen}
      commandSearchLabel={commandSearchLabels.label}
      alignment={alignment}
      resourcesLabel={resourcesLabel}
      handToolLabel={handToolLabel}
      codeToolLabel={codeToolLabel}
      sidebarUtilities={figmaNameInSidebar && !figmaDraw}
      codeToolKey={codeToolKey}
      placeVideoInput={placeVideoInput}
      chooseTool={chooseTool}
      exitVectorEdit={exitVectorEdit}
      openToolbarMenu={openToolbarMenu}
      setShowMove={setShowMove}
      setShowRegions={setShowRegions}
      setShowShapes={setShowShapes}
      setShowDrawing={setShowDrawing}
      setShowUtility={setShowUtility}
      setShowCommands={setShowCommands}
      setShowFramePresets={setShowFramePresets}
      setShowShapeBuilder={setShowShapeBuilder}
      setShowTools={setShowTools}
      setShowAnimation={setShowAnimation}
      insertSpecification={insertSpecification}
      insertResource={insertResource}
      commandDisabled={commandDisabled}
      action={action}
    />
  )
  const pencilDocked = desktop?.platform === 'win32' && figmaDesignTools && figmaInspectorDocked &&
    !figmaDev && activeProperties === 'design' && s.tool === 'pencil'
  const hideLeftChrome = figmaChromeHidden || !showLayers || uiMinimized
  const hideRightChrome = figmaChromeHidden || (!agentDockDocked && !selectionShowsInspector)
  const workspaceStatus = <>
    {missingFontCount > 0 && uiMode === 'figma' && (
      <button type="button" className="header-missing-fonts-badge" data-testid="header-missing-fonts-badge"
        title={({ en: `${missingFontCount} missing font(s) — click to replace`, 'zh-CN': `${missingFontCount} 个缺失字体 — 点击替换` } as const)[locale]}
        onClick={handleOpenDocumentFonts}
      >
        {({ en: `Missing fonts (${missingFontCount})`, 'zh-CN': `缺失字体 (${missingFontCount})` } as const)[locale]}
      </button>
    )}
    <span className={`save-status ${saveStatusDetail ? 'error' : ''}`}
      title={saveStatusTitle} role="status">
      {saveStatusDirty || saveStatusError ? <span aria-hidden="true">●</span> : saveStatusPristine ? null : <Check size={14} />}
      <span className="save-status-label" title={saveStatusTitle}>{saveStatusText}</span>
    </span>
    {desktopSession&&ready&&<LocalWindowControl editor={editor} session={desktopSession} live={localWindows}/>}
    {!source&&!desktopSession&&<button type="button" disabled={!ready} onClick={() => void openLocalFiles()}>
      <FolderOpen size={16} />{panelText.localFiles}
    </button>}
  </>
  const compactTitle = appMenuBarVisible && inlineFigmaTabs && (adaptivePanels.density === 'narrow' ||
    (adaptivePanels.density === 'desk' && (!figmaNameInSidebar || !figmaInspectorDocked)))
  const titlePreferences = <>
    {uiMode === 'figma' && <>
      {workspaceStatus}
      <UiModeSwitch disabled={(editor.interactionActive && !editor.propertyPreviewActive) || s.busy} />
    </>}
    <span className="locale-switch" data-locale-switch>
      <MenuSelect
        label={panelText.language}
        testId="locale-switch"
        value={locale === 'en' ? 'en' : 'zh-CN'}
        options={[
          { value: 'zh-CN', label: '中文' },
          { value: 'en', label: 'English' },
        ]}
        onChange={value => interfacePreference.set({ locale: value === 'en' ? 'en' : 'zh-CN' })}
      />
    </span>
  </>
  return (<>
    <HostFileInput ref={placeVideoInput} hidden multiple data-testid="place-video-input"
      accept={LOCAL_VIDEO_ACCEPT}
      aria-label={english ? 'Place video' : '置入视频'}
      onFiles={chosen => {
        if (chosen.length) void placeVideoFiles(chosen)
      }} />
    <OpenSelectionMotion.Provider value={motionMenu.open}>
    <div
      ref={panelHost}
      onFocusCapture={event => {
        const element = event.target as HTMLElement
        if (!element.matches('input,textarea,select,[contenteditable="true"]')) return
        const side = leftPanel.current?.contains(element) ? 'left' : rightPanel.current?.contains(element) ? 'right' : null
        if (side) panelFocus.current[side] = { element, side, session: editor.sessionGeneration, page: editor.state.page, selection: JSON.stringify(editor.state.selection), section: side === 'left' ? workspaceSection : activeProperties }
      }}
      style={agentDockDocked ? ({ ...adaptivePanels.style, '--workspace-inspector-width': 'clamp(320px, 28vw, 400px)' } as import('react').CSSProperties) : adaptivePanels.style}
      data-host={desktop ? 'electron' : 'web'}
      data-window-controls={insetWindowControls ? 'inset' : undefined}
      data-density={adaptivePanels.density}
      data-docked-sketch-compact={adaptivePanels.dockedSketch || undefined}
      data-side-panels-docked={adaptivePanels.dockedSidePanels || undefined}
      data-ui-mode={uiMode} data-sketch-app-icon={sketchAppIcon} data-left-nav-minimized={uiMode === 'figma' && adaptivePanels.preferences.figmaMinimizeLeftNav ? 'true' : undefined}
      data-enhanced-contrast={figmaEnhancedContrast ? 'true' : undefined}
      data-screen-reader-mode={figmaScreenReader ? 'true' : undefined}
      data-dev-mode={figmaDev ? 'on' : 'off'}
      data-cpu-only={desktop?.renderPolicy?.cpuOnly || renderExecutionPolicy.cpuOnly ? 'true' : undefined}
      data-sketch-assets={sketchComponentsVisible ? '' : undefined}
      data-document-chooser={documentChooserActive || undefined}
      data-app-menu={appMenuBarVisible ? 'true' : undefined}
      className={`app-shell editor-shell ${showHome ? 'home-route-active' : ''} ${hideLeftChrome ? 'chrome-hide-layers' : ''} ${hideRightChrome ? 'chrome-hide-inspector' : ''} ${agentDockDocked ? 'design-agent-open' : ''} ${uiMinimized ? 'chrome-minimized' : ''} ${figmaChromeHidden ? 'chrome-hidden' : ''}`}
      data-history-backend={editor.historyBackend} data-history-operation={editor.historyOperationMode} data-history-frame-bytes={editor.historyFrameBytes}
      data-desktop-ready={desktop ? String(ready) : undefined}
      data-editor-ready={String(ready)}
      data-source-document={source?"true":undefined}
      data-color-picking={s.tool==='eyedropper'}
      aria-busy={switching || desktopStatus.busy || !!openingActivity && openingActivity.phase !== 'ready'}
      onKeyUp={e=>{if(showHome)e.stopPropagation()}}
      onDragOverCapture={e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault()}}
      onDropCapture={e=>{
        const targetEl = e.target as Element | null
        if (targetEl?.closest?.('[data-local-drop-zone="true"]')) return
        const files=[...e.dataTransfer.files]
        const decision=classifyEditorDrop(files, showHome)
        if(decision.kind==='ignore')return
        e.preventDefault();e.stopPropagation()
        if(decision.kind==='reject'){
          const message=decision.reason==='unsupported-format'
            ?'不支持的文件格式；支持 .fd、.sketch、.fig、.jam、.deck、.svg、.svgz、.pdf、.json 以及 PNG、JPEG、WebP、GIF、TIFF 图片'
            :'请先打开画布，再导入图片'
          if(showHome)setHomeImportError(message)
          if(decision.reason==='unsupported-format'||!showHome)editor.notify(message, decision.reason==='unsupported-format'?undefined:{key:'openCanvasBeforeImageImport'})
          return
        }
        const skipped = decision.skippedIndexes?.map(index => files[index]) ?? []; if(decision.kind==='import-layers'){
          if(figmaDev){editor.notify('开发模式只能查看，不能导入图片', { key: 'devModeCannotImportImages' });return}
          const droppedFiles = decision.indexes.map(index => files[index])
          const dropPoint = dropWorldPoint(editor, e.clientX, e.clientY); const skippedCount = decision.skippedIndexes?.length ?? 0
          const generation = editor.sessionGeneration
          const page = editor.state.page
          const isCurrent = () => editor.sessionGeneration === generation && editor.state.page === page
          if (e.metaKey && targetEl?.closest?.('[data-testid="canvas"]') && droppedFiles.length === 1 && commandImageDropTarget(editor, droppedFiles[0], dropPoint)) {
            void applyCommandImageDrop(editor, droppedFiles[0], dropPoint, isCurrent).catch(error => { if (isCurrent()) editor.notify(error instanceof Error ? error.message : String(error), { key: 'imageImportFailed', error: error instanceof Error ? error.message : String(error) }) });
            return
          }
          if (targetEl?.closest?.('[data-testid="canvas"]')) {
            const offered = offerLocalPngDrop(editor, droppedFiles, dropPoint, isCurrent)
            if (offered) {
              void offered.then(handled => {
                if (handled || !isCurrent()) return
                return importDroppedFiles(droppedFiles, dropPoint, skippedCount)
              }).catch(error => {
                if (isCurrent()) editor.notify(error instanceof Error ? error.message : String(error))
              })
              return
            }
          }
          try { void importDroppedFiles(droppedFiles, dropPoint, skippedCount) }
          catch (error) { editor.notify(error instanceof Error ? error.message : String(error)) }
          return
        }
        const layerFiles = (decision.layerIndexes ?? []).map(index => files[index])
        void (async () => {
          if (layerFiles.length && figmaDev) editor.notify('开发模式只能查看，不能导入图片', { key: 'devModeCannotImportImages' })
          else if (layerFiles.length) await importDroppedFiles(layerFiles, dropWorldPoint(editor, e.clientX, e.clientY), 0)
          await openDroppedDesignBatch(decision.indexes.map(index => files[index]), skipped)
        })()
      }}
      onPointerDownCapture={(e) => {
        const target = e.target as Element
        if (editor.propertyPreviewActive) {
          // The popover owns its fields; its canvas sampler reads pixels only.
          if (target.closest('[data-property-preview], [data-property-preview-undo]') || (hasCanvasColorPicker(editor) && target.closest('[data-testid="canvas"]'))) return
          if (!editor.settleOwnedPropertyPreview('outside')) { e.preventDefault(); e.stopPropagation(); return }
        }
        const cropChrome = target.closest('[data-testid="interactive-crop-bar"],[data-testid="image-fill-mode"],[data-testid="image-adjust-controls"],[data-testid="pattern-tile-controls"]')
        // Keep page switches reachable so they can settle transient canvas operations.
        if (!cropChrome && !target.closest('.layers-pages .page-row button.page, .source-page-list button.source-page-item') && editor.interactionActive && (!target.closest('[data-testid="canvas"]') || target.closest('button,input,select,textarea,.canvas-controls'))) {
          e.preventDefault(); e.stopPropagation(); return
        }
        if (showHome && target.closest('.local-home,.settings-backdrop')) return
        const penCanvas = editor.state.tool === 'pen' && target.closest('[data-testid="canvas"]') && !target.closest('button,input,select,textarea')
        const richTextInspector = !!globalThis.document?.querySelector('.rich-text-editor') && isTextEditorKeepAliveTarget(target)
        if (!(e.button === 0 && (panelRecoveryEntry(target) || canRefocusPendingPanelInput(target))) && !penCanvas && target !== document.activeElement && !pendingEditOwnsTarget(editor, target) && !target.closest('.rich-text-editor') && !richTextInspector && !commitPendingEditsAtPointer(editor, target, document.activeElement, uiMode === 'sketch' && target.closest('[data-testid="canvas"], .layers-panel, .layers-pages') ? { deferNavigation: true } : undefined)) {
          e.preventDefault(); e.stopPropagation(); return
        }
        if (!ready || switching || (transitionBlocksInput && !target.closest('[data-desktop-dialog],[data-workspace-tabs],[data-locale-switch]') && !openingNavigation(target,true))) {
          e.preventDefault()
          e.stopPropagation()
        }
      }}
      onKeyDownCapture={(e) => {
        if ((e.target as Element).closest('[data-property-preview]')) return
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
        if (showHome && (e.target as Element).closest('.local-home,.settings-backdrop')) return
        const penCanvas = editor.state.tool === 'pen' && (e.target as Element).closest('[data-testid="canvas"]')
        const nudgeKey = keyboardNudgeOwnsKey(editor, e.nativeEvent) && !shortcutTargetOwnsKeyboard(e.target)
        const richTextInspector = !!globalThis.document?.querySelector('.rich-text-editor') && isTextEditorKeepAliveTarget(e.target as Element)
        if (!((e.key === 'Enter' || e.key === ' ') && panelRecoveryEntry(e.target as Element)) && !penCanvas && !nudgeKey && !(e.target as Element).closest('input,textarea,select,.rich-text-editor') && !pendingEditOwnsTarget(editor, e.target as Element) && !richTextInspector && !commitPendingEdits(editor)) {
          e.preventDefault(); e.stopPropagation(); return
        }
        if (!ready || switching || (transitionBlocksInput && !(e.target as Element).closest('[data-desktop-dialog],[data-workspace-tabs],[data-locale-switch]') && !openingNavigation(e.target as Element))) {
          e.preventDefault()
          e.stopPropagation()
        }
      }}
    >
      {appMenuBarVisible && <DesktopTitleBar uiMode={uiMode} locale={locale} desktop={desktop} shortcutContext={shortcutContext} onCommand={handleAppMenuCommand}
        home={showHome} chooser={documentChooserActive} name={activeDocumentTitle} disabled={!ready || switching || desktopStatus.transitioning}
        onHome={() => { if (!showHome) enterHome(); else if (documentChooserActive) setNewDocumentTab('parked') }}>
        {showHome && (documentChooserActive || enteredCanvas.current) && figmaTabs}
      </DesktopTitleBar>}
      {showFileActivity && <ActivityBanner activity={fileActivity} label={(!ready && startupError) || activityLabel(fileActivity, locale, source ? 'source' : desktopSession ? 'desktop' : 'web', source?.notice ? translateProfessional(source.notice, locale) : undefined)}>
        {source?.busy&&<button type="button" data-desktop-dialog onClick={source.cancel}>{menuText.stopOperation}</button>}
      </ActivityBanner>}
      {importing && !openingActivity && !showHome && !showFileActivity && <ActivityBanner activity="import" label={activityText[locale].importing} />}
      {libraryGap && libraryGapBlock && <Suspense fallback={null}><SketchLibraryLocate block={libraryGapBlock} error={libraryGap.error} busy={importing} onClose={() => setLibraryGap(null)} onOpenSource={desktop?.largeDocument && !source ? () => {
        setLargeDocument({ file: libraryGap.file, openingToken: beginOpening('import') })
        setLibraryGap(null)
        setHomeImportError('')
      } : undefined} onAttach={async libraries => {
        const request = fileImports.begin(editor)
        const openingToken = beginOpening('import')
        setImporting(true)
        try {
          const imported = await importStep(request, () => importSketchWithLibraries(libraryGap.file, libraries, libraryGap.file.name.replace(/\.sketch$/i, ''), request.signal))
          request.assertCurrent()
          const document = createImportedCopy(imported.document)
          const opened = await switchDocument(document, undefined, true, request, () => {
            prepareOpeningCanvas(openingToken)
            setImporting(false)
          })
          if (!opened && request.isCurrent() && !request.signal.aborted)
            throw new Error(locale === 'en'
              ? 'The imported design could not be opened. The current document is retained; finish the current operation and import again.'
              : '导入的设计未能打开。当前文档已保留；请结束当前操作后重新导入。')
          if (!opened || !request.isCurrent()) return
          setLibraryGap(null)
          setHomeImportError('')
          const actionable = actionableImportWarnings(imported.warnings)
          if (actionable.length) setImportReport({ documentId: document.id, warnings: actionable, ...(imported.droppedOccurrences !== undefined ? { droppedOccurrences: imported.droppedOccurrences } : {}) })
          editor.notify('已按库中的真实 ID 补齐并打开')
        } catch (error) {
          settleOpening(openingToken, 'failed')
          if (request.signal.aborted || !request.isCurrent()) return
          const raw = error instanceof Error ? error.message : String(error)
          const reason = importFailureText(error, locale, !showHome) ?? raw
          if (sketchOpenBlock(raw)) setLibraryGap(gap => gap ? { ...gap, error: raw } : null)
          else { setLibraryGap(null); if (showHome) setHomeImportError(reason); editor.notify(reason, importInputStatus(error)) }
        } finally { request.finish(); cancelOpeningRead(openingToken); setImporting(false) }
      }} /></Suspense>}
      {showHome && homeSource && <LocalHome source={homeSource} ready={ready} startupError={startupError} importError={homeImportError} busy={switching || desktopStatus.busy}
        workspaceId={workspaceStorageId}
        currentName={s.doc.name} onResume={resumeEditor}
        onNewTab={appMenuBarVisible && inlineFigmaTabs && enteredCanvas.current ? openFigmaNewTab : undefined}
        onContinue={desktopSession?.canResumeLatestWorkspace ? id => desktopSession.resumeLatestWorkspace(id) : undefined}
        onNew={async folderId => { const doc = newBlankDocument(); const opened = await openWebDesign(() => createNewDocument(doc)); return opened && folderId ? doc.id : opened }}
        onNewSpecification={uiMode === 'figma' && !source && !largeDocument ? openNewSpecification : undefined}
        onCreateTemplate={(id) => openWebDesign(() => createNewDocument(documentFromTemplate(id, interfacePreference.getSnapshot().locale)))}
        onSaveTemplate={async name => {
          try {
            saveCustomTemplate(s.doc, name, interfacePreference.getSnapshot().locale)
            return true
          } catch (error) {
            editor.notify(error instanceof Error ? error.message : String(error))
            return false
          }
        }}
        libraries={Object.entries(s.doc.designSystem?.libraries ?? {}).flatMap(([id, library]) => typeof library?.name === 'string' ? [{ id, name: library.name }] : [])}
        onOpenLibrary={desktopSession?.supportsWorkspace ? id => libraryWorkspace.openLibrary(id) : undefined}
        onManageLibraries={() => { resumeEditor(); openLibraries() }}
        chooseLayout={!!desktop}
        onDropFiles={async files => {
          const decision = classifyEditorDrop(files, true)
          if (decision.kind !== 'open-designs') return false
          if (files.length === 1) { await openDroppedDesign(files[0]); return 'pending' }
          return openDroppedDesignBatch(
            decision.indexes.map(index => files[index]),
            decision.skippedIndexes?.map(index => files[index]) ?? [],
          )
        }}
        onOpenFile={openLocalDesign} onSettings={() => {
          homeSettingsFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
          openSettings()
        }} />}
      <header className={`editor-header${uiMode === 'sketch' ? ' sketch-window-toolbar' : ''}`} data-inline-tabs={inlineFigmaTabs || undefined} data-compact-title={compactTitle || undefined}>
        <span className="header-divider" />
        {uiMode === 'sketch' && <div className="sketch-workspace-switch" role="group" aria-label={panelText.sidebarContent}>
          <button ref={fileMenuTrigger} className="brand" aria-label={panelText.fileMenu} aria-haspopup="menu" aria-expanded={menu}
            onKeyDown={fileMenuKeyDown} onClick={toggleFileMenu}>
            <img src={webPath('/branding/futureox-desgin.svg')} width="20" height="20" alt="" />
          </button>
          <UiModeSwitch disabled={(editor.interactionActive && !editor.propertyPreviewActive) || s.busy} />
          <button className="sketch-asset-switch" type="button"
            aria-label={sketchComponentsVisible ? (locale === 'en' ? 'Show canvas' : '显示画布') : (locale === 'en' ? 'Show assets' : '显示资源')}
            title={sketchComponentsVisible
              ? `${locale === 'en' ? 'Show canvas' : '显示画布'} · ${formatShortcutCombo('Ctrl+1', shortcutContext.platform)}`
              : `${locale === 'en' ? 'Show assets' : '显示资源'} · ${formatShortcutCombo('Ctrl+2', shortcutContext.platform)}`}
            aria-pressed={sketchComponentsVisible} onClick={() => switchSketchWorkspace(!sketchComponentsVisible)}>
            <Box size={20} />
          </button>
        </div>}
        {uiMode === 'figma' && <div className="document-title">
          {!figmaNameInSidebar && figmaFileButton(false)}
          {!compactTitle && (!appMenuBarVisible || !figmaNameInSidebar) && documentLocation}
          <b>/</b>
          {!compactTitle && !figmaNameInSidebar && figmaTitleGroup}
          <span className="draft-badge">{panelText.localBadge}</span>
          {!figmaNameInSidebar && uiCollapseButton}
        </div>}
        {!documentChooserActive && !(appMenuBarVisible && showHome) && figmaTabs}
        {uiMode === 'sketch' && !sketchComponentsVisible && <Suspense fallback={null}><SketchWindowTools editor={editor} disabled={toolbarDisabled}
          onEditText={id => editText.current?.(id)}
          onSection={section => switchSketchWorkspace(section === 'assets')} onImages={files => void importImageFiles(files)}
          onPresets={() => { if (commitPendingEdits(editor)) setShowFramePresets('create') }}
          onInsertTextStyle={() => openSketchInsertion('text')}
          onInsertLayerStyle={() => openSketchInsertion('layer')}
          onInsertSymbol={() => openSketchInsertion('symbol')}
          onInsertFrameTemplate={() => openSketchInsertion('frame-template')}
          onInsertGraphicTemplate={() => openSketchInsertion('graphic-template')}
          onToggleAgents={openSketchAgentsToggle}
          onStartAgentSession={openSketchAgentsSession}
          onReplaceTemplate={replaceSketchTemplate}
          onDataPopulate={() => { if (commitPendingEdits(editor)) setShowSketchData(true) }}
          onDataRefresh={handleRefreshSketchData}
          onSystems={() => setShowTools('variables')}
          onVariables={() => {
            if (editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) return
            setVariableWorkspace(current => current ? null : 'floating')
          }}
          onShapeBuilder={() => setShowShapeBuilder(true)} /></Suspense>}
          {uiMode === 'sketch' && !sketchComponentsVisible && <div ref={setSketchZoomHost} className="sketch-window-zoom" />}
        {uiMode === 'sketch' && <SketchToolbarNotices editor={editor} locale={locale} onOpenFonts={handleOpenDocumentFonts} onOpenLibraries={() => requestSettingsSection('libraries')} onOpenComments={() => { if (editor.state.busy || editor.interactionActive) return; editor.set({ tool: 'comments' }); setShowInspector(true); setUiMinimized(false) }} hidden={showHome || !!source || !!largeDocument} />}<div className="header-right">
          {uiMode === 'sketch' && !sketchComponentsVisible && <div className="sketch-prototype-actions">
            <button type="button" className="sketch-preview-tool" aria-label={locale === 'en' ? 'Preview' : '预览'}
              title={locale === 'en' ? 'Preview prototype' : '预览交互原型'}
              disabled={toolbarDisabled || !sketchStart}
              onClick={() => requestSketchPreview()}><Play size={16} /></button>
            <button type="button" id="sketch-show-prototype" aria-label={panelText.prototype}
              aria-pressed={activeProperties === 'prototype'} disabled={toolbarDisabled || sourceBrowsing}
              title={activeProperties === 'prototype'
                ? `${panelText.design} · ${formatShortcutCombo('Mod+Shift+1', shortcutContext.platform)}`
                : `${panelText.prototype} · ${formatShortcutCombo('Mod+Shift+2', shortcutContext.platform)}`}
              onClick={() => {
                if (switchSketchProperties(activeProperties === 'prototype' ? 'design' : 'prototype')) {
                  setShowInspector(true); setUiMinimized(false)
                }
              }}><Spline size={16} /></button>
          </div>}
          <details ref={workspaceActions} className="workspace-actions" onKeyDown={event => {
            event.stopPropagation()
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.preventDefault(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus()
              return
            }
            if (!event.currentTarget.open) return
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
            const target = event.target as HTMLElement | null
            if (!target) return
            // Let Home/End edit text inside the Sketch document name input.
            if ((event.key === 'Home' || event.key === 'End') && target.tagName === 'INPUT') return
            const menuEl = event.currentTarget.querySelector<HTMLElement>('.workspace-actions-menu')
            if (!menuEl) return
            const items = [...menuEl.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')]
            if (!items.length) return
            event.preventDefault()
            const idx = items.indexOf(target)
            const next = event.key === 'Home' ? 0
              : event.key === 'End' ? items.length - 1
              : idx < 0
                ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
                : (idx + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
            items[next]?.focus({ preventScroll: true })
          }}>
            <summary data-save-error={saveStatusError || undefined} ref={panelActionsSummary} aria-label={menuText.moreActions} aria-haspopup="menu" title={menuText.moreActions}><SlidersHorizontal size={16} /></summary>
            <div className="workspace-actions-menu" role="menu" aria-label={menuText.moreActions} onClick={event => {
              const target = event.target as Element
              // Keep the menu open while using its nested popovers.
              if (target.closest('.local-window-control, .locale-switch')) return
              if (target.closest('button')) {
                const menu = event.currentTarget.closest('details')
                menu?.removeAttribute('open')
                menu?.querySelector('summary')?.focus()
              }
            }}>
          {uiMode === 'sketch' && <>
            {documentNameField}
            {uiCollapseButton}
            {workspaceStatus}
          </>}
          {compactTitle && <>
            {!figmaNameInSidebar && <>{documentNameField}{documentLocation}</>}
            {titlePreferences}
          </>}
          <button type="button" role="menuitem" aria-pressed={showColor} disabled={!!source || figmaDev || editor.readOnly} onClick={() => { if (source || figmaDev || editor.readOnly) return; setColorPanelTab('color'); setShowColor((v) => !v) }}>
            {menuText.colorHdr}
          </button>
          <button
            type="button"
            role="menuitem"
            aria-pressed={showAnimation}
            disabled={!!sourceBrowsing || sketchComponentsVisible || figmaDev}
            onClick={() => { if (!sourceBrowsing && !sketchComponentsVisible && !figmaDev) setShowAnimation((v) => !v) }}
          >
            {menuText.animation}
          </button>
          <button
            type="button"
            role="menuitem"
            aria-pressed={showHistory}
            disabled={!ready||!!source}
            title={menuText.historyTitle}
            onClick={() => { setHistoryCreateMilestone(false); setHistoryInitialCompare(false); setShowHistory(true) }}
          >
            {menuText.history}
          </button>
            </div>
          </details>
          {!compactTitle && titlePreferences}
          {uiMode === 'figma' && uiMinimized && agentLauncher}
          {uiMode === 'figma' && !figmaZoomDocked && !showHome && !figmaChromeHidden && figmaZoom}
          {!figmaPreviewDocked && previewPrototype}
          {uiMode === 'figma' && !figmaPreviewDocked && presentationChoices}
          {!figmaInspectorDocked && !(uiMode === 'sketch' && sketchComponentsVisible) && workspaceExport}
          <button type="button" className="app-settings-button" aria-label={panelText.openSettings}
            disabled={!ready || switching || desktopStatus.transitioning}
            title={!ready || switching || desktopStatus.transitioning ? translateProfessional('正在处理设计文件，完成后可打开设置', locale) :
              germanFigmaKeyboard ? panelText.settingsTitle : `${panelText.settingsTitle} (${formatShortcutCombo('Mod+,', shortcutContext.platform)})`}
            aria-haspopup="dialog" aria-expanded={showSettings}
            onClick={openSettings}>
            <SettingsIcon size={16} /><span>{panelText.settingsTitle}</span>
          </button>
          {!figmaInspectorDocked && <span className="avatar">{translateProfessional('我', locale)}</span>}
        </div>
      </header>
      {!appMenuBarVisible && documentChooserActive && figmaTabs}
      {uiMode === 'figma' && desktopSession?.supportsWorkspace && !inlineFigmaTabs && <WorkspaceTabs session={desktopSession} activeId={s.doc.id}
        onOpenNewTab={source ? undefined : openFigmaNewTab} />}
      {menu && <WorkspaceFileMenu anchor={fileMenuTrigger.current} close={() => setMenu(false)}>
            {(() => {
              const renderFileActions = () => <>
                <button onClick={() => { void createNewDocument(newBlankDocument()) }}>
                  <Plus size={16} />{panelText.newDesign}
                </button>
                {uiMode === 'sketch' && <button type="button" disabled={!ready || switching || desktopStatus.busy} onClick={() => { setMenu(false); setShowNewFromTemplate(true) }}><LayoutTemplate size={16} />{menuText.newFromTemplate}</button>}
                {desktopSession ? <>
                  <button type="button" disabled={!ready || desktopStatus.busy} onClick={() => { fileImports.invalidate(); setMenu(false); setShowCatalog(true) }}>
                    <FolderOpen size={16} />{menuText.projectFolder}
                  </button>
                  <button type="button" disabled={!ready || desktopStatus.busy} onClick={() => { setMenu(false); void openLocalDesign().catch(error => editor.notify(error instanceof Error ? error.message : String(error))) }}>
                    <FolderOpen size={16} />{menuText.openLocalDesign} <kbd>{formatShortcutCombo(uiMode === 'sketch' && shortcutContext.platform === 'mac' && desktopSession?.supportsWorkspace ? 'Mod+Shift+O' : 'Mod+O', shortcutContext.platform)}</kbd>
                  </button>
                  <button type="button" disabled={!ready || desktopStatus.busy} onClick={() => { fileImports.invalidate(); setMenu(false); void desktopSession.recover() }}>{menuText.recover}</button>
                </> : <button onClick={() => void openLocalFiles()}><FolderOpen size={16} />{menuText.localFilesTrash}</button>}
                {uiMode === 'sketch' && !source && <div className="render-quality" role="group" aria-label={menuText.renderQuality}>
                  <span>{menuText.renderQualityShort}</span>
                  <button aria-pressed={(s.doc.rasterProfile || 'analytic') === 'analytic'} disabled={!!s.doc.colorManagement} title={s.doc.colorManagement ? menuText.wideGamutTitle : undefined} onClick={() => editor.change('标准渲染质量', (d) => { d.rasterProfile = 'analytic' })}>{menuText.standardQuality}</button>
                  <button aria-pressed={s.doc.rasterProfile === 'figma'} onClick={() => editor.change('精细渲染质量', (d) => { d.rasterProfile = 'figma' })}>{menuText.fineQuality}</button>
                  <button aria-pressed={s.doc.rasterProfile === 'figmaSoftware'} aria-label={menuText.figmaExportQuality} title={menuText.figmaQualityTitle} onClick={() => editor.change('Figma 软件光栅渲染', (d) => { d.rasterProfile = 'figmaSoftware' })}>{menuText.figmaExportQuality}</button>
                </div>}
                <button type="button" disabled={!ready || switching || desktopStatus.busy || !!source?.busy || !!source?.locked} onClick={() => { setMenu(false); saveCurrentDesign() }}>
                  {source ? menuText.saveChanges : menuText.saveDesign} <kbd>{formatShortcutCombo('Mod+S', shortcutContext.platform)}</kbd>
                </button>
                {desktopSession?.supportsWorkspace && !source && <button type="button" disabled={!ready || switching || desktopStatus.busy} onClick={() => { setMenu(false); if (savingPrefs.autoSave) void desktopSession.duplicateDocument(); else void desktopSession.save(true) }}>
                  {savingPrefs.autoSave ? menuText.duplicateDocument : menuText.saveAs} {uiMode === 'sketch' && <kbd>{formatShortcutCombo('Mod+Shift+S', shortcutContext.platform)}</kbd>}
                </button>}
                {desktopSession && desktopStatus.sourceName && !source && <button type="button" disabled={!ready || switching || desktopStatus.busy} onClick={() => { setMenu(false); void desktopSession.revert() }}>{menuText.revertToSaved}</button>}<FigmaFileHistoryItems editor={editor} locale={locale} shortcutContext={shortcutContext} disabled={!ready || switching || desktopStatus.busy || !!source || !!largeDocument} openHistory={milestone => { setMenu(false); setHistoryCreateMilestone(milestone); setHistoryInitialCompare(false); setShowHistory(true) }} />
                <button disabled={!ready || desktopStatus.busy} onClick={() => {
                  if (source) { setMenu(false); void source.exportFile() }
                  else if (desktopSession) { setMenu(false); void desktopSession.save(true) }
                  else void switchDocument({ ...structuredClone(s.doc), id: uid(), name: duplicateName(s.doc.name, locale) }, undefined, false)
                }}>
                  <Plus size={16} />{source ? menuText.exportFull : menuText.exportCopy}
                </button>
                <button type="button" disabled={!ready || switching || desktopStatus.busy} onClick={() => { setMenu(false); void triggerImportFile('open') }}><FolderOpen size={16} />{menuText.importFormats}</button>
                <button type="button" disabled={!ready || switching || desktopStatus.busy} onClick={() => { setMenu(false); void dispatchEditorCommand(editor, 'place-image') }}><ImagePlus size={16} />{menuText.placeImage}<kbd>{formatShortcutCombo('Mod+Shift+K', shortcutContext.platform)}</kbd></button>
                {!source && desktop?.largeDocument && <button type="button" disabled={!ready || switching || desktopStatus.busy || editor.interactionActive} onClick={() => { if (!commitPendingEdits(editor)) return; setMenu(false); setLargeDocument({ openingToken: beginOpening('open') }) }}>{menuText.openLarge}</button>}
                {uiMode === 'sketch' && (['inspect', 'edit'] as const).map(mode => <button type="button" key={mode} disabled={!ready || switching || desktopStatus.busy || s.busy || editor.interactionActive || !sketchCapabilities[mode]} title={sketchCapabilities[mode] ? (mode === 'inspect' ? menuText.sketchInspectTitle : menuText.sketchEditTitle) : menuText.sketchUnavailable} onClick={() => { if (!commitPendingEdits(editor)) return; fileImports.invalidate(); setMenu(false); setSketchMode(mode) }}>{mode === 'inspect' ? menuText.inspectSketch : menuText.editSketch}</button>)}
                <button type="button" disabled={!ready || switching || desktopStatus.busy} onClick={() => { setMenu(false); void triggerImportFile('append') }}><Plus size={16} />{menuText.appendCanvas}</button>
                <hr />
                <button onClick={() => { void switchDocument(demo()) }}>{menuText.openSample}</button>
                {uiMode === 'sketch' && <button type="button" disabled={!ready || switching || desktopStatus.busy} onClick={() => { if (!commitPendingEdits(editor)) return; setMenu(false); setShowSketchData(true) }}>{menuText.sketchData}</button>}
                <button type="button" disabled={!ready || exportAsset !== null || sourceBrowsing} title={menuText.exportFigTitle} onClick={() => { if (!sourceBrowsing) void generateFigExport() }}>{menuText.exportFig}</button>
                <button type="button" disabled={!ready || exportAsset !== null || !!source?.busy || !!source?.locked} title={menuText.exportSketchTitle} onClick={() => { if (source) { setMenu(false); void source.exportFile(); return } void generateSketchExport() }}>{menuText.exportSketch}</button>
                <button type="button" disabled={!s.selection.length} onClick={() => { openExportPanel('selection-presets'); setMenu(false) }}>{menuText.exportSelectedLayers}</button>
                <button type="button" disabled={sourceBrowsing} onClick={() => { if (!sourceBrowsing) { void generateExport('visual-svg'); setMenu(false) } }}>{menuText.exportVisualSvg}</button>
                <button type="button" onClick={() => { openExportPanel('assets'); setMenu(false) }}>{menuText.exportAllAssets}<kbd>{formatShortcutCombo('Mod+Shift+E', shortcutContext.platform)}</kbd></button>
                <button onClick={() => { openExportPanel(); setMenu(false) }}>{menuText.exportImages}</button>
                <button type="button" disabled={!!source && !source.editingCanvas} onClick={() => { if (source && !source.editingCanvas) return; setShowFramesPdf(true); setMenu(false) }}>{menuText.exportFramesPdf}</button>
                <button type="button" disabled={!!source && !source.editingCanvas} onClick={() => { if (source && !source.editingCanvas) return; setPrintDialogMode('page-setup'); setMenu(false) }}>{menuText.pageSetup}</button>
                <button type="button" disabled={!!source && !source.editingCanvas} onClick={() => { if (source && !source.editingCanvas) return; setPrintDialogMode('print'); setMenu(false) }}>{menuText.printDocument}{uiMode !== 'sketch' && <kbd>{formatShortcutCombo('Mod+P', shortcutContext.platform)}</kbd>}</button>
                {(uiMode === 'figma' ? ['png'] as const : ['svg', 'png'] as const).map((format) => <button type="button" key={format} disabled={sourceBrowsing} onClick={() => { if (!sourceBrowsing) { void generateExport(format); setMenu(false) } }}>{format === 'png' ? menuText.exportPng2x : (locale === 'en' ? 'Export SVG' : '导出 SVG')}</button>)}
              </>
              return uiMode === 'figma' ? <FigmaMainMenu editor={editor} locale={locale} shortcutContext={shortcutContext} close={() => setMenu(false)}
                onHome={enterHome} onQuickActions={() => { const opener = fileMenuTrigger.current; setMenu(false); requestCommandSearch(opener) }}
                onOpenPlugins={() => { setMenu(false); setPluginPanelView('plugins') }} pluginsDisabled={!!largeDocument || !!source}
                openSettings={openSettings} openShortcuts={() => requestShortcutReference(fileMenuTrigger.current)} renderFileActions={renderFileActions} /> : <>
                <button type="button" onClick={enterHome}><FolderOpen size={16} />{menuText.localHome}</button>
                <button type="button" onClick={() => { setMenu(false); openPersistentLibrary() }}>{desktopSession ? menuText.localDesign : menuText.myDesigns}</button>
                <button type="button" onClick={openSettings}><SettingsIcon size={16} />{panelText.settingsTitle}</button>
                <button type="button" disabled={!!largeDocument || !!source} onClick={() => { setMenu(false); setPluginPanelView('plugins') }}><Puzzle size={16} />{locale === 'en' ? 'Plugins' : '插件'}</button>
                <button type="button" onClick={() => { const opener = fileMenuTrigger.current; setMenu(false); requestCommandSearch(opener) }}><Search size={16} />{commandSearchLabels.title}<kbd>{shortcutLabels('open-command-search', shortcutContext)}</kbd></button>
                <button type="button" onClick={() => { setMenu(false); openSketchAgentsToggle() }}>{locale === 'en' ? 'Show or Hide Agents' : '显示或隐藏代理'}<kbd>{shortcutLabels('sketch-toggle-agents', shortcutContext)}</kbd></button>
                <button type="button" onClick={() => { setMenu(false); openSketchAgentsSession() }}>{locale === 'en' ? 'Start or Resume Session' : '开始或恢复会话'}<kbd>{shortcutLabels('sketch-start-agent-session', shortcutContext)}</kbd></button>
                {renderFileActions()}
              </>
            })()}
      </WorkspaceFileMenu>}
      <HostFileInput
        ref={file}
        accept={`.fd,.json,.svg,.svgz,.fig,.jam,.deck,.sketch,.pdf,${RASTER_FILE_ACCEPT}`}
        hidden
        multiple
        onFiles={files => importPickedFiles(files, importMode.current, {
          hasOpenPickedFile: Boolean(desktopSession && desktop?.openPickedFile),
          openPicked: file => desktopSession ? desktopSession.openPicked(file) : Promise.resolve(false),
          sessionError: () => desktopSession?.status.error,
          importDesignFile, importImageFiles,
          showHome: () => showHomeRef.current,
          setHomeError: setHomeImportError,
          notify: (message, options) => { if (options) editor.notify(message, options); else editor.notify(message) },
          onFdOpened: () => {
            if (!enteredCanvas.current && editor.preservedViewSession !== editor.sessionGeneration)
              setHomeOpenedSession(editor.sessionGeneration)
            resumeEditor()
          },
        })}
      />
      {leaveDialog}
      {!desktopPrompt && (desktopStatus.fileReadonly || desktopStatus.fileMissing || desktopStatus.externalChange || (desktopStatus.workspaceObserver && !desktopStatus.fileReadonly) || desktopStatus.sourceChanged || (desktopStatus.conflict && !desktopStatus.externalChange)) && (
        <div className="desktop-conflict-stack" data-testid="desktop-conflict-stack">
          {desktopStatus.fileMissing && <div className="desktop-conflict" role="alert" data-testid="file-missing-banner"><span>{translateProfessional('文件已从磁盘删除或移动。可另存为副本。', locale)}</span><button type="button" data-testid="file-missing-save-as" disabled={desktopStatus.busy} onClick={() => void desktopSession?.save(true)}>{translateProfessional('另存为', locale)}</button></div>}{desktopStatus.fileReadonly && <div className="desktop-conflict" role="status" data-testid="file-readonly-banner">
            <span>{translateProfessional('此文件为只读或已锁定，不能修改。可另存为副本。', locale)}</span>
            <button type="button" data-testid="file-readonly-save-as" disabled={desktopStatus.busy} onClick={() => void desktopSession?.save(true)}>{translateProfessional('另存为', locale)}</button>
          </div>}
          {desktopStatus.externalChange && <div className="desktop-conflict" role="alert" data-testid="external-change-banner">
            <span>{translateProfessional('磁盘上的文件已变更。重新加载会放弃当前未保存的修改，或另存为副本。', locale)}</span>
            <button type="button" data-testid="external-change-reload" disabled={desktopStatus.busy} onClick={() => void desktopSession?.reloadOpenFile()}>{translateProfessional('重新加载', locale)}</button>
            <button type="button" data-testid="external-change-save-as" disabled={desktopStatus.busy} onClick={() => void desktopSession?.save(true)}>{translateProfessional('另存为', locale)}</button>
          </div>}
          {desktopStatus.workspaceObserver && !desktopStatus.fileReadonly && <div className="desktop-conflict" role="status" data-testid="workspace-observer-banner">
            <span>{translateProfessional('另一个窗口正在编辑此设计。当前为只读，可重新加载或接管编辑。', locale)}</span>
            <button type="button" data-testid="workspace-reload" disabled={desktopStatus.busy} onClick={() => void desktopSession?.reloadWorkspaceHead()}>{translateProfessional('重新加载', locale)}</button>
            <button type="button" data-testid="workspace-takeover" disabled={desktopStatus.busy} onClick={() => void desktopSession?.claimWorkspaceWrite()}>{translateProfessional('接管编辑', locale)}</button>
          </div>}
          {desktopStatus.sourceChanged && <div className="desktop-conflict" role="status" data-testid="source-changed-banner">
            <span>{translateProfessional('源文件已在磁盘上变更。请重新打开，或另存为副本。', locale)}</span>
            <button type="button" data-testid="source-changed-reopen" disabled={desktopStatus.busy} onClick={() => void desktopSession?.open()}>{translateProfessional('重新打开', locale)}</button>
            <button type="button" data-testid="source-changed-save-as" disabled={desktopStatus.busy} onClick={() => void desktopSession?.save(true)}>{translateProfessional('另存为', locale)}</button>
          </div>}
          {desktopStatus.conflict && !desktopStatus.externalChange && (() => {
            const sourceConflict = desktopStatus.conflictSource === 'source'
            return <div className="desktop-conflict" role="alert">
              <span>{sourceConflict
                ? (locale === 'en' ? 'The disk file changed outside the app. The canvas is preserved; save a copy or reload the disk file.' : '磁盘文件已被外部修改，当前画布已保留。可另存为，或从磁盘重新载入。')
                : translateProfessional(desktopSession?.supportsWorkspace ? '本机库已有新版本，当前画布已保留。可保存副本，或重新从本机库打开。' : '文件已被外部修改，当前画布已保留。请另存为，或打开磁盘上的文件后再编辑。', locale)}</span>
              <button type="button" disabled={desktopStatus.busy} onClick={() => void (sourceConflict || !desktopSession?.supportsWorkspace ? desktopSession?.save(true) : desktopSession.saveCopy())}>{translateProfessional(sourceConflict || !desktopSession?.supportsWorkspace ? '另存为' : '保存本机副本', locale)}</button>
              <button type="button" disabled={desktopStatus.busy} onClick={() => {
                fileImports.invalidate()
                if (sourceConflict) void desktopSession?.revert()
                else if (desktopSession?.supportsWorkspace) setShowWorkspaceLibrary(true)
                else void desktopSession?.open()
              }}>{translateProfessional(sourceConflict ? '从磁盘重新载入' : desktopSession?.supportsWorkspace ? '打开本机库' : '打开磁盘文件', locale)}</button>
            </div>
          })()}
        </div>
      )}
      {!showHome && showExport && <DeferredPanel key={`export:${editor.sessionGeneration}`} load={loadExportPanel} locale={locale} component="export-panel"
        panelProps={{ editor, exportSelectedSketch: source?.exportSelectedSketch, initialTarget: exportEntry === 'merged' ? undefined : exportEntry, onOpenFramesPdf: () => setShowFramesPdf(true), onSketchImageAppearanceRefusal: setSketchImageAppearance, onClose: () => { setShowExport(false); setExportEntry('merged') } }}
        fallback={<ExportDialogFallback locale={locale} onClose={() => { setShowExport(false); setExportEntry('merged') }} />}
        renderFailure={failure => <ExportDialogFallback locale={locale} onClose={() => { setShowExport(false); setExportEntry('merged') }} failure={failure} />} />}
      {!showHome && showFramesPdf && <Suspense fallback={null}><ExportFramesPdfDialog key={`frames-pdf:${editor.sessionGeneration}`} editor={editor} onClose={() => setShowFramesPdf(false)} /></Suspense>}
      {pendingTiffImports.length > 0 && (
        <Suspense fallback={null}><TiffPagePickerDialog
          key={pendingTiffImports[0].id ?? pendingTiffImports[0].fileName}
          editor={editor}
          request={pendingTiffImports[0]}
          locale={locale}
          onClose={() => setPendingTiffImports(previous => previous.slice(1))}
        /></Suspense>
      )}
      {!showHome && printDialogMode && <Suspense fallback={null}><PrintDialog key={`print:${editor.sessionGeneration}`} editor={editor} initialMode={printDialogMode} onClose={() => setPrintDialogMode(null)} onModeChange={setPrintDialogMode} /></Suspense>}
      {findColor && uiMode==='sketch' && <Suspense fallback={null}><SketchFindColor doc={findColor} editor={editor} close={()=>setFindColor(undefined)}/></Suspense>}
      {libraryPreview && uiMode==='sketch' && <Suspense fallback={null}><LibraryPreview {...libraryPreview} editor={editor} close={()=>setLibraryPreview(undefined)}/></Suspense>}
      {!showHome && showTools&&<Suspense fallback={null}><DesignTools editor={editor} initialTab={showTools} allowPrototype={uiMode === 'figma'} onClose={()=>setShowTools(false)}
        onPresent={startNode => setShowPrototype({ kind: 'present', startNode })} /></Suspense>}
      {uiMode === 'figma' && showPrototype && <ErrorBoundary variant="panel" label="原型预览" onClose={() => setShowPrototype(false)}>
        <DeferredPanel key={`${showPrototype.startNode || ''}:${s.doc.id}`}
        load={loadPrototypePlayer} locale={locale} component="prototype-player" fallback={null}
        panelProps={{ inline: showPrototype.kind === 'inline', inlineCanvas: previewCanvas,
          presentation: showPrototype.kind !== 'inline', document: s.doc, pageId: s.page,
          startNode: resolveInitialFigmaStartNode(s.doc, s.page, s.selection, showPrototype.startNode, showPrototype.kind === 'inline'),
          onFollowFrame: showPrototype.kind === 'inline' ? (id: string) => followInlinePrototypeFrame(editor, id, followPrototypePageRef) : undefined,
          onTogglePresent: () => setShowPrototype(prev => prev ? { ...prev, kind: prev.kind === 'inline' ? 'present' : 'inline' } : false),
          onClose: () => setShowPrototype(false) }} />
      </ErrorBoundary>}
      {uiMode === 'sketch' && !showHome && sketchPreview?.session === editor.sessionGeneration && sketchStart &&
        (desktop?.prototypePreview
          ? <Suspense fallback={null}><SketchDesktopPreview key={editor.sessionGeneration} editor={editor} host={desktop.prototypePreview}
              locale={locale} start={sketchStart} restart={!!sketchPreview.from} sequence={sketchPreview.request} close={() => setSketchPreview(undefined)} /></Suspense>
          : <ErrorBoundary variant="panel" label="原型预览" onClose={() => setSketchPreview(undefined)}>
            <DeferredPanel key={sketchPreview.request} load={loadPrototypePlayer} locale={locale} component="prototype-player" fallback={null}
              panelProps={{ sketch: true, document: s.doc, pageId: s.page, startNode: sketchStart,
                onClose: () => setSketchPreview(undefined) }} />
          </ErrorBoundary>)}
      {showWorkspaceLibrary && desktopSession && <Suspense fallback={null}><WorkspaceLibrary session={desktopSession} onClose={() => setShowWorkspaceLibrary(false)} /></Suspense>}
      {!showHome && showFramePresets && <Suspense fallback={null}><FramePresetPanel editor={editor} intent={showFramePresets} onClose={() => setShowFramePresets(null)} /></Suspense>}{!showHome && showMemoryUsage && <Suspense fallback={null}><MemoryUsageDialog editor={editor} onClose={() => setShowMemoryUsage(false)} onOpenSettings={openSettings} /></Suspense>}
      {uiMode === 'sketch' && showNewFromTemplate && <Suspense fallback={null}><NewFromTemplateDialog onClose={() => setShowNewFromTemplate(false)} onChoose={id => openWebDesign(() => createNewDocument(documentFromTemplate(id, interfacePreference.getSnapshot().locale)))} /></Suspense>}
      {uiMode === 'sketch' && sketchTemplateTarget && sketchTemplateTarget.generation === editor.sessionGeneration && sketchTemplateTarget.page === s.page && sketchTemplateTarget.documentId === s.doc.id && <Suspense fallback={null}><SketchTemplateReplacementDialog editor={editor} targetId={sketchTemplateTarget.targetId} onClose={() => setSketchTemplateTarget(null)} /></Suspense>}
      {uiMode === 'sketch' && selectionReplacement && <Suspense fallback={null}><SketchSelectionReplacementDialog editor={editor} target={selectionReplacement}
        onClose={() => setSelectionReplacement(undefined)} /></Suspense>}
      {uiMode === 'sketch' && sketchReplacement && <Suspense fallback={null}><SketchReplacementDialog editor={editor} target={sketchReplacement} onClose={() => setSketchReplacement(null)} /></Suspense>}
      {uiMode === 'sketch' && !showHome && <Suspense fallback={null}><SketchStyleRenameDialog editor={editor} /><SketchLibraryUnlinkBanner editor={editor} /></Suspense>}
      {uiMode === 'sketch' && !showHome && sketchInsertion && sketchInsertion.generation === editor.sessionGeneration && sketchInsertion.documentId === s.doc.id && <Suspense fallback={null}><SketchInsertionDialog editor={editor} anchor={sketchInsertion} onClose={() => setSketchInsertion(null)} /></Suspense>}
      {uiMode === 'sketch' && sketchSymbol && <Suspense fallback={null}><SketchSymbolDialog editor={editor} target={sketchSymbol} onClose={() => setSketchSymbol(null)} /></Suspense>}
      {uiMode === 'sketch' && !showHome && showSketchData && <Suspense fallback={null}><SketchDataDialog key={editor.sessionGeneration} editor={editor} onClose={() => setShowSketchData(false)} /></Suspense>}
      {!showHome && showHistory && !source && (
        <ErrorBoundary variant="panel" label="文档历史" onClose={() => setShowHistory(false)}>
        <Suspense fallback={null}>
        <DocumentHistoryDialog
          key={`${editor.sessionGeneration}:${s.doc.id}:${historyCreateMilestone ? 'create' : historyInitialCompare ? 'compare' : 'view'}`}
          session={desktopSession}
          documentId={s.doc.id} documentName={s.doc.name}
          currentDocument={s.doc} selection={s.selection}
          unsaved={desktopSession ? desktopStatus.dirty : saver.dirty}
          initialCreateMilestone={historyCreateMilestone} initialCompare={historyInitialCompare}
          readOnly={figmaDev || desktopStatus.workspaceObserver || desktopStatus.fileReadonly || editor.readOnly}
          beforeLocalRestore={() => {
            if (hasPendingEdits(editor) || editor.interactionActive || editor.state.busy || switchGate.current)
              throw new Error('请先完成当前输入或操作，再恢复历史版本；当前修改已保留')
            const version = editor.state.version, generation = editor.sessionGeneration
            return () => editor.state.version === version && editor.sessionGeneration === generation &&
              !hasPendingEdits(editor) && !editor.interactionActive && !editor.state.busy && !switchGate.current
          }}
          onRollbackAiCheckpoint={checkpoint => rollbackAiCheckpointDocument(editor, checkpoint, !hasPendingEdits(editor) && !editor.interactionActive && !editor.state.busy && !switchGate.current, () => setShowHistory(false))}
          onLocalAdopt={async (record) => {
            if (desktopSession) return false
            const opened = await switchDocument(record.document, { ...record, updatedAt: Date.now() }, false)
            if (!opened) editor.notify('历史版本已恢复到本机存储；当前画布已保留，可重新打开查看')
            return opened
          }}
          onOpenCopy={async (record) => {
            if (desktopSession) {
              const opened = await desktopSession.openWorkspace(record.document.id)
              if (opened) setShowHistory(false)
              return opened
            }
            const opened = await switchDocument(record.document, record, false)
            if (opened) setShowHistory(false)
            return opened
          }}
          onClose={() => { setShowHistory(false); setHistoryCreateMilestone(false); setHistoryInitialCompare(false) }}
        />
        </Suspense>
        </ErrorBoundary>
      )}
      {!showHome && libraryWorkspace.bar}
      <main className={`editor-workspace ${hideLeftChrome ? 'hide-layers' : ''} ${hideRightChrome ? 'hide-inspector' : ''} ${uiMinimized ? 'ui-minimized' : ''}`}
        data-variables-active={variablesExpanded ? '' : undefined}>
        {sketchComponentsVisible && <Suspense fallback={null}><SketchComponentsView commandRef={assetCommand} editor={editor} document={editor.authoredDocument} category={sketchCategory} onCategory={setSketchCategory}
          viewMode={sketchAssetsViewMode} onViewMode={setSketchAssetsViewMode} initialAssetId={sketchInitialAssetId}
          searchField={sketchComponentSearch}
          onReturnToCanvas={() => { switchSketchWorkspace(false) }} onManageLibraries={() => openLibraries()}
          onInsert={id => { if (switchSketchWorkspace(false)) editor.insertComponent(id) }}
          onInsertMany={ids => { if (switchSketchWorkspace(false)) insertSketchComponents(editor, ids) }} /></Suspense>}
        <WorkspaceLayers panelRef={leftPanel} inactive={variablesExpanded}
          heading={figmaNameInSidebar && <div className="layers-document-title figma-docked-document">{figmaFileButton(true)}{figmaTitleGroup}{uiCollapseButton}{appMenuBarVisible && documentLocation}</div>}
          rail={<WorkspaceRail section={workspaceSection} onSection={switchWorkspaceSection} vertical={verticalRail}
            dockedSections={figmaNameInSidebar && !showToolPanel && !verticalRail}
            onFiles={libraryRailVisible(uiMode, libraryHostKind(desktopSession)) ? openPersistentLibrary : undefined}
            agents={agentLauncher} toolsTrigger={toolsRailTrigger} onTools={() => {
              if (editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) return
              setVariableWorkspace(null)
              setShowToolPanel(value => !value)
            }} toolsOpen={showToolPanel}
            variablesOpen={variablesVisible} variablesTrigger={variablesTrigger} onVariables={() => {
              if (editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) return
              if (variablesVisible) returnFromVariables()
              else openVariablesWorkspace()
            }} />}
          navigation={<>{source && !source.showLayers && sketchDocuments}{source?.navigation}</>}
          resize={<PanelResizeHandle side="left" blocked={editor.interactionActive || hasPendingEdits(editor)} canResize={() => !editor.interactionActive && !hasPendingEdits(editor)}
            onCollapse={() => setShowLayers(false)} />}>
          {uiMode === 'figma' && showToolPanel ? <WorkspaceTools
            groups={toolGroups} onClose={() => {
              setShowToolPanel(false)
              toolsRailTrigger.current?.focus({ preventScroll: true })
            }} /> : (!source || source.showLayers) && <Suspense fallback={null}><MemoizedLayers editor={editor} checkHighlight={checkVisual?.ids} section={workspaceSection} onSection={uiMode === 'figma' ? switchWorkspaceSection : setWorkspaceSection} showPages={!source}
            sketchLayersAction={sketchLayersAction} rememberDisclosures={layerDisclosures} documents={sketchDocuments} openSketchSidebar={openSketchSidebar} drawThumbnails={uiMode === 'figma' && figmaDraw}
            railNavigation={verticalRail || (uiMode === 'figma' && !sourceBrowsing && !figmaNameInSidebar)}
            expandPages={uiMode === 'figma' && !sourceBrowsing}
            showDocumentTitle={!figmaNameInSidebar}
            pageLink={layerPageLink}
            onCopyPageLink={onCopyPageLink}
            onOpenLibraries={!sourceBrowsing && (uiMode === 'figma' || uiMode === 'sketch') ? openLibraries : undefined} /></Suspense>}
        </WorkspaceLayers>
        <div className="canvas-workspace" ref={previewCanvas} inert={variablesExpanded}>
          {!showHome&&!uiMinimized&&!figmaChromeHidden&&<div className="canvas-panel-toggles" onKeyDown={event=>event.stopPropagation()}>
            <button type="button" ref={leftPanelToggle} className="canvas-panel-toggle left"
              title={`${showLayers?panelText.collapse:panelText.expand} · ${panelText.left}`} aria-label={panelText.left}
              aria-expanded={showLayers} onClick={() => togglePanel('left')}>
              {showLayers?<PanelLeftClose size={16}/>:<PanelLeftOpen size={16}/>}
            </button>
            <button type="button" ref={rightPanelToggle} className="canvas-panel-toggle right"
              title={`${showInspector?panelText.collapse:panelText.expand} · ${panelText.right}`} aria-label={panelText.right}
              aria-expanded={showInspector} onClick={() => togglePanel('right')}>
              {showInspector?<PanelRightClose size={16}/>:<PanelRightOpen size={16}/>}
            </button>
          </div>}
          {source&&<Suspense fallback={null}><SourceDocumentStatus source={source}/></Suspense>}
          {importReport?.documentId === s.doc.id && <Suspense fallback={null}><ImportNotice warnings={importReport.warnings} droppedOccurrences={importReport.droppedOccurrences} onClose={() => setImportReport(null)} /></Suspense>}
          <HomeCanvasGate home={showHome}><Suspense fallback={null}><MemoizedCanvas pencilDocked={pencilDocked} vectorToolbarDocked={!!dockedVector} sketchPrototype={uiMode === 'sketch' && (activeProperties === 'prototype' || sketchPrototyping)} renderPaused={homeRenderIdle || sketchComponentsVisible} releaseRetainedSource={homeRenderIdle} editor={editor} compactChrome loading={!ready||!!source&&!source.ready}
            fitInitialSession={homeOpenedSession}
            suppressLoadingPlaceholder={openingOverlayActive}
            onOpeningStatus={source?.onOpeningStatus ?? (activeCanvasOpening !== undefined || workspaceFramePending ? onOpeningStatus : undefined)}
            editTextRef={editText} onEditSpecification={openSpecification} onToggleUi={toggleShownChrome} interfaceVisible={!chromeCollapsed} inspectorVisible={!chromeCollapsed && showInspector} checkVisual={checkVisual}
            onPreviewFlow={uiMode === 'sketch' ? requestSketchPreview : handlePreviewFlow}
            blurEffectIndex={blurEffectIndex} blurStopIndex={blurStopIndex} onSelectBlurStop={selectBlurStop} onExitBlurEdit={exitBlurEdit}
            onSelectSourcePoint={source?.selectMaterialAt} onInteractSourcePoint={source?.interactCanvasPoint} selectedMaterialBox={source?.selectedMaterialBox} pickSourceMaterial={source?.pickMaterial} prepareSourceDisplay={source?.prepareSourceDisplay} nativeSource={source?.nativeCanvas?.snapshot} openingSource={source?.openingPreview} openingPage={source?.openingPage} focusedMaterial={source?.focusedMaterial} onSourceDetail={source?.onDetail} onSourceViewport={source?.onViewport} hideNative={source?.hideNative} parkNative={source?.parkNative} sourcePageBoxes={source?.pageBoxes} onSourcePresented={source?.onSourcePresented} onNativeSourceStatus={source?.nativeCanvas?.onStatus} onOpenSourcePoint={source?.nativeCanvas?.openPoint??source?.openPreviewPoint}
            startupPreview={desktopSession?.workspaceVisitPreview(s.doc) ?? startupPreview}
            onCapturePreview={source || desktopSession && (desktopStatus.dirty || !desktopStatus.revision) ? undefined : capturePreview}
            zoomControlsTarget={uiMode === 'sketch' ? sketchZoomHost : figmaZoomHost} /></Suspense></HomeCanvasGate>
          {!showHome && ready && canvasEmpty && !switching && !desktopStatus.busy && !importing && !openingOverlayActive && <EmptyCanvas title={activityText[locale].emptyTitle} body={activityText[locale].emptyBody}
            action={{ label: activityText[locale].emptyAction, onAction: () => chooseTool('rectangle') }} />}
          {uiMode === 'sketch' || showHome ? null : <Suspense fallback={null}>{designToolbar}</Suspense>}
          {figmaChromeHidden && !showHome && (
            <button
              type="button"
              className="figma-restore-ui-button"
              data-testid="figma-restore-ui"
              aria-label={menuText.expandUi}
              title={`${menuText.expandUi} (${figmaHideLabel ?? formatShortcutCombo('Mod+\\', shortcutContext.platform)})`}
              onClick={toggleFigmaChrome}
            >
              <PanelLeftOpen size={16} aria-hidden="true" />
              <span>{menuText.expandUi}</span>
            </button>
          )}
          {!showHome && !uiHidden && uiMode === 'figma' && (
            <FigmaHelpMenu locale={locale} platform={shortcutContext.platform} shortcutRefOpen={shortcutRefOpen} openSettings={openSettings} />
          )}
        </div>
        <PropertiesWorkspace {...propertyHost} inactive={variablesExpanded}
          pencil={pencilDocked && <CanvasFreehandToolbar editor={editor} state={s} uiMode="figma" variant="inspector" chromeCopy={toolbarText} />}
          tab={uiMode === 'figma' ? propertiesTab : sketchPropertiesTab}
          onTab={uiMode === 'figma' ? setPropertiesTab : sourceBrowsing ? undefined : switchSketchProperties}
          titles={panelText} inspect={figmaDev ? (locale === 'en' ? 'Inspect' : '检查') : undefined}
          zoom={uiMode === 'figma' && figmaZoomDocked ? figmaZoom : undefined}
          actions={uiMode === 'figma' && figmaInspectorDocked ? <><span className="avatar figma-local-avatar" aria-hidden="true">{translateProfessional('我', locale)}</span>{previewPrototype}{presentationChoices}{workspaceExport}</> : undefined}
          documentView={uiMode === 'sketch' && sketchDocumentInspector}
          prototype={uiMode === 'sketch' && activeProperties === 'prototype' && !sketchDocumentInspector && !showHome && !sourceBrowsing && !uiMinimized
            ? <Suspense fallback={null}><SketchPrototypePopup editor={editor} armed={sketchHotspotArmed} english={english}
                preview={sketchStart ? () => requestSketchPreview() : undefined}
                playStart={requestSketchPreview}
                close={() => switchSketchProperties('design')} /></Suspense>
            : null}>
          {inspectorContent}
        </PropertiesWorkspace>
        {variablesVisible && <DeferredPanel load={loadVariablesWorkspace} locale={locale} component="variables-workspace"
          panelProps={{ editor, floating: !variablesExpanded,
            onToggleFloating: () => setVariableWorkspace(state => state === 'expanded' ? 'floating' : 'expanded'),
            onClose: returnFromVariables }}
          fallback={<div className="variables-workspace"><p className="dialog-status-note" role="status">{locale === 'en' ? 'Loading panel…' : '正在加载面板…'}</p></div>} />}
      </main>
      <HostFileInput ref={placeImageInput} accept={RASTER_FILE_ACCEPT} multiple hidden data-testid="place-image-input"
        onFiles={files => {
          if (files.length) void queuePlacedImageFiles(files)
        }} />
      <Suspense fallback={null}>{!showHome && <BatchRenameDialog editor={editor} />}
      {uiMode === 'sketch' && !showHome && <SketchMakeGridDialog editor={editor} />}
      {uiMode === 'sketch' && !showHome && <SketchRotateCopiesDialog editor={editor} />}</Suspense>
      {showDesignCheck && <ErrorBoundary variant="panel" label="检查设计" onClose={closeDesignCheck}>
        <DeferredPanel load={loadCheckDesigns} component="check-designs" locale={locale} fallback={null}
          panelProps={{ editor, scope: designCheck, close: closeDesignCheck, onVisual: setDesignCheckVisual }} />
      </ErrorBoundary>}
      <Suspense fallback={null}>{uiMode === 'sketch' && !showHome && <SketchGridSettingsDialog editor={editor}
        available={ready && !showHome && !switching && !source?.nativeCanvas && !source?.openingPreview} />}
      {uiMode === 'sketch' && !showHome && <SketchSmartLayoutDialog editor={editor} />}
      {uiMode === 'sketch' && !showHome && <SketchDetachDialog editor={editor} />}</Suspense>
      {figReview.dialog}
      {sketchReview.dialog}
      <Suspense fallback={null}>{sketchImageAppearance && <SketchImageAppearanceDialog prompt={sketchImageAppearance}
        busy={sketchImageAppearanceBusy} onCancel={() => setSketchImageAppearance(null)}
        onConfirm={() => void generateSketchImageAppearanceExport(sketchImageAppearance)} />}
      {exportRefusalChoice && <ExportRefusalChoiceDialog prompt={exportRefusalChoice} returnFocus={fileMenuTrigger.current}
        busy={exportRefusalChoiceBusy} onCancel={() => setExportRefusalChoice(null)}
        onConfirm={() => void generateRefusalChoiceExport(exportRefusalChoice)} />}
      {uiMode === 'sketch' && !showHome && !sourceBrowsing && !sketchComponentsVisible &&
        <SketchSendControls editor={editor} canOpen={canUseSketchSelectionCommand} />}
      {uiMode === 'sketch' && !showHome && <SketchDistributionDialog editor={editor} />}
      {uiMode === 'sketch' && !showHome && <SketchImageDialogs editor={editor} />}
      <CommandSearch editor={editor} />
      {!showHome && <CodeConnectHost editor={editor} />}
      {!showHome && <TextLinkDialog editor={editor} />}
      {!showHome && <><ShortcutReference />{uiMode === 'sketch' && <SketchRunScriptDialog editor={editor} />}</>}</Suspense>
      {!showHome && showShapeBuilder && <ErrorBoundary variant="panel" label="形状生成器" onClose={() => setShowShapeBuilder(false)}><Suspense fallback={null}><ShapeBuilderDialog editor={editor} onClose={() => setShowShapeBuilder(false)} /></Suspense></ErrorBoundary>}
      {uiMode === 'sketch' && sketchMode && desktop && <Suspense fallback={null}><NativeSketchDialog bridge={desktop} mode={sketchMode} suspended={!!desktopPrompt} onClose={() => setSketchMode(null)} returnFocus={fileMenuTrigger.current} onImportCompatibility={() => {
        setSketchMode(null)
        window.setTimeout(() => { void triggerImportFile('open') }, 0)
      }} /></Suspense>}
      {showAnimation && !showHome && !sketchComponentsVisible && !sourceBrowsing && !figmaDev && <ErrorBoundary key={`animation:${editor.sessionGeneration}`} variant="panel" label="动画面板" onClose={() => { publishLiveAnimationSample(editor, null); setShowAnimation(false) }}><Suspense fallback={null}><AnimationPanel editor={editor} request={motionMenu.request} onPreviewSample={handleLiveAnimationSample} onClose={() => { publishLiveAnimationSample(editor, null); setShowAnimation(false) }} /></Suspense></ErrorBoundary>}
      {uiMode === 'figma' && pluginPanelView === 'widgets' && <ErrorBoundary variant="panel" label="组件目录" onClose={() => setPluginPanelView(null)}>
        <Suspense fallback={null}>
          <WidgetCatalog desktop={desktop} returnFocus={fileMenuTrigger.current} onOpenPlugins={() => setPluginPanelView('plugins')} onRunWidget={grant => { setPluginLaunch(prev => ({ grant, token: (prev?.token ?? 0) + 1 })); setPluginPanelView('plugins') }} onClose={() => setPluginPanelView(null)} />
        </Suspense>
      </ErrorBoundary>}
      {pluginPanelMounted && <ErrorBoundary variant="panel" label="插件面板" onClose={() => { setPluginPanelView(null); setPluginLaunch(null); setPluginDevRequest(null) }}>
        <Suspense fallback={null}>
          <PluginPanel open={pluginPanelView === 'plugins'} editor={editor} desktop={desktop} launch={pluginLaunch} devAction={pluginDevRequest}
            returnFocus={fileMenuTrigger.current} onClose={() => { setPluginPanelView(null); setPluginLaunch(null); setPluginDevRequest(null) }} />
        </Suspense>
      </ErrorBoundary>}
      {specification && !showHome && specification.session === editor.sessionGeneration && specification.documentId === s.doc.id && <ErrorBoundary variant="panel" label={specificationText[locale].edit} onClose={() => setSpecification(null)}>
        <Suspense fallback={null}><SpecificationDialog key={specification.node.id} editor={editor} session={specification}
          onClose={() => setSpecification(null)} /></Suspense>
      </ErrorBoundary>}
      {showSettings && <Suspense fallback={null}><SettingsDialog key={settingsSection ?? 'default'} editor={editor} desktop={!!desktop} initialSection={settingsSection} returnFocus={showHome ? homeSettingsFocus.current : fileMenuTrigger.current}
        busy={workspaceRootBusy} workspaceControls={desktop?.workspaceRoot && <>{!ready && <p role="status">{translateProfessional('设计尚未就绪，暂不能切换工作区目录。', locale)}</p>}<WorkspaceRootControls bridge={desktop.workspaceRoot}
          busy={workspaceRootBusy || !ready || desktopStatus.busy} onChoose={original => {
            if (workspaceRootPending.current) return
            return switchWorkspaceRootWithFeedback({
              bridge: desktop.workspaceRoot!, original, ready, busy: desktopStatus.busy,
              commitPending: () => commitPendingEdits(editor), closeSettings: () => setShowSettings(false),
              begin: () => { workspaceRootPending.current = true; setWorkspaceRootBusy(true); setHomeImportError('') },
              finish: () => { workspaceRootPending.current = false; setWorkspaceRootBusy(false) },
              onError: (detail, message) => { editor.notify(message, { key: 'workspaceSwitchFailedDocumentRetained', error: detail }); setHomeImportError(message) },
            })
          }} /></>}
        onClose={() => { setShowSettings(false); setSettingsSection(undefined) }} /></Suspense>}
      {!showHome && showColor && (
        <PendingEditContext.Provider value={editor} key={editor.sessionGeneration}><Suspense fallback={null}><ColorPanel editor={editor} onClose={() => setShowColor(false)} exports={exports} initialTab={colorPanelTab} /></Suspense></PendingEditContext.Provider>
      )}
      {showCatalog && desktop && desktopSession && <DesktopCatalog bridge={desktop}
        disabled={!ready || desktopStatus.busy} suspended={!!desktopPrompt}
        onOpen={async (request) => {
          fileImports.invalidate()
          const opened = await desktopSession.openCatalogFile(request)
          if (!opened && desktopSession.status.error) throw new Error(desktopSession.status.error)
          return opened
        }} onClose={() => { fileImports.invalidate(); setShowCatalog(false) }} />}
      {localFiles && (
        <div className="modal-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) { fileImports.invalidate(); setLocalFiles(null); focusCanvas() } }}>
          <section className="remote-modal workspace-library" role="dialog" aria-modal="true" aria-label={translateProfessional('本机文件', locale)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault(); event.stopPropagation(); fileImports.invalidate(); setLocalFiles(null); focusCanvas()
              } else if (event.key === 'Tab') {
                const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
                const first = buttons[0], last = buttons.at(-1)
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
              }
            }}>
            <h2>
              {translateProfessional('本机文件', locale)}<button autoFocus aria-label={translateProfessional('关闭本机文件', locale)} onClick={() => { fileImports.invalidate(); setLocalFiles(null); focusCanvas() }}>×</button>
            </h2>
            {!localFiles.length ? <div className="library-empty"><p>{translateProfessional('编辑后的作品会自动保存在这里。', locale)}</p></div> : (
              <div className="dialog-list">
                {localFiles.map((entry) => (
                  <div className="local-file-row" key={entry.id}>
                    <button
                      type="button"
                      style={{ flex: 1, textAlign: 'left', border: 0, background: 'transparent', fontWeight: 500, cursor: 'pointer' }}
                      disabled={entry.deleted}
                      onClick={() => {
                        const request = fileImports.begin(editor)
                        void importStep(request, () => localOpen(entry.id))
                          .then((record) => record && switchDocument(record.document, record, true, request))
                          .catch((e) => { recordLocalError('workspace', e, 'STORAGE_ERROR'); if (request.isCurrent()) editor.notify(String(e)) })
                      }}
                    >
                      {entry.name}
                      {entry.deleted ? translateProfessional('（回收站）', locale) : ''}
                    </button>
                    <span className="dialog-badge">{translateProfessional('版本', locale)} {entry.revision}</span>
                    <button
                      type="button"
                      className="dialog-btn"
                      disabled={entry.id === s.doc.id}
                      onClick={() =>
                        void trashLocalFile(entry.id, !entry.deleted)
                      }
                    >
                      {translateProfessional(entry.deleted ? '恢复' : '移入回收站', locale)}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
      {showAutomation && !showHome && desktop?.automation && !source && !largeDocument && <NativeAutomationDialog editor={editor} desktop={desktop} onDismiss={()=>setShowAutomation(false)} onHistory={()=>{setHistoryCreateMilestone(false);setHistoryInitialCompare(false);setShowHistory(true)}} />}
      <EditableContextMenuHost />
      <AppStatusFooter editor={editor} uiMode={uiMode} locale={locale} figmaScreenReader={figmaScreenReader} />
      {exportAsset && (
        <ExportAssetPreviewModal asset={exportAsset} locale={locale} onClose={() => exports.close()} />
      )}
    </div>
    </OpenSelectionMotion.Provider>
    {hostFileDialogBackdrop}
    {openingOverlay}
  </>)
}
