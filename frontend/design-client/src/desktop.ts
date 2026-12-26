/** Capability-only bridge. Native paths, Node and raw IPC never enter the renderer. */
import type { EditorCommand } from './editor-commands'
import type { DeclaredPlugin } from './plugins/catalog'
import type { PluginStorageOperation } from './plugins/rich-host/client-storage'
export type DesktopResult<T = Record<never, never>> =
  | ({ status: 'ok'; warning?: string } & T)
  | { status: 'cancelled' }
  | { status: 'error' | 'conflict'; code: string; message: string; feature?: string }
export type DesktopFile = { pendingCount?: number; handle: string; displayName: string; documentJson?: string; warning?: string; readonly?: boolean; immutable?: boolean; externalLock?: boolean; sourceKey?: string }
export type WindowSourceReference = { handle: string; dirty?: boolean; externalChanged?: boolean }
export type WindowSourceBinding = { handle: string; displayName: string; sourceKey?: string; readonly?: boolean; externalLock?: boolean; dirty?: boolean; externalChanged?: boolean }
/** Bytes-only result of a host-owned import picker. Paths never reach the renderer. */
export type DesktopPickedFile = { displayName: string; bytes: Uint8Array; relativePath?: string; sourceToken?: string; revealToken?: string }
export type DesktopPickFilter = { name: string; extensions: readonly string[] }
export type DesktopPickFilesRequest = { filters?: readonly DesktopPickFilter[]; multiple?: boolean; directory?: boolean }
export type DesktopPickFilesResult = { files: DesktopPickedFile[] }
export type FileAccessNotice = { handle?: string; sourceKind?: 'portable' | 'sketch' | 'large'; readonly?: boolean; immutable?: boolean; externalLock?: boolean; changed?: boolean; missing?: boolean }
/** Fixed-shape power snapshot forwarded by the trusted preload bridge.
 * `adaptive` is the host-owned switch; a disabled policy still reports state. */
export type DesktopPowerSnapshot = Readonly<{ version: 1; state: 'ac' | 'battery' | 'unknown'; adaptive: boolean }>
export type DesktopOpenDialogFileResult =
  | ({ kind: 'fd' } & DesktopFile)
  | { kind: 'import' | 'image'; displayName: string; bytes: Uint8Array }
  | { kind: 'large'; displayName: string; large: DesktopResult<LargeDocumentStatus> }
export type DesktopOpenDialogResult =
  | DesktopOpenDialogFileResult
  | { kind: 'files'; files: DesktopOpenDialogFileResult[] }
export type DesktopDelegatedOpenResult = Exclude<DesktopOpenDialogFileResult, { kind: 'fd' }>
export type DesktopPendingResult =
  | (DesktopFile & { kind?: 'fd' })
  | (DesktopDelegatedOpenResult & { pendingCount?: number })
export type DesktopPendingFile = DesktopPendingResult
export type DesktopFont = { id: string; family: string; style: string; postscript: string; index: number; sourceIndex?: number; weight?: number; italic?: boolean; variable?: boolean; axes?: ReadonlyArray<{ tag: string; min: number; max: number; default: number }> }
export type DesktopFontData = { font: DesktopFont; data: string; index: number; sourceIndex: number; extracted: boolean }
/** Chunked `fonts.list`: `complete === false` means more pages remain. Older
 * backends omit both fields, which consumers treat as a complete listing. */
export type DesktopFontListing = { fonts: DesktopFont[]; truncated: boolean; skippedCollections: number; skippedTooLarge?: number; complete?: boolean; scanId?: string }
export type SketchLayerAction = 'sketch-collapse-layers' | 'sketch-focus-layers' | 'sketch-find-layer' | 'sketch-reveal-layer'
export type SketchViewCommand = 'sketch-find-color' | 'sketch-replace-library' | 'sketch-replace-selected-library' | 'sketch-show-comments' | 'sketch-include-resolved' | 'sketch-show-prototyping' | 'sketch-open-workspace' | 'sketch-document-settings' | 'sketch-add-as-library' | 'sketch-enable-library' | 'sketch-show-selection' | 'sketch-show-highlight' | 'sketch-show-guides' |
  'sketch-select-next' | 'sketch-select-previous' | 'sketch-deselect' | 'sketch-show-canvas' | 'sketch-show-assets' |
  'sketch-assets-symbols' | 'sketch-assets-text' | 'sketch-assets-layer' | 'sketch-assets-color' | 'sketch-assets-frames' | 'sketch-assets-graphics' |
  'sketch-assets-view-grid' | 'sketch-assets-view-list' |
  'sketch-new-from-template' | 'sketch-replace-graphic-template' |
  'sketch-insert-text-style' | 'sketch-insert-layer-style' | 'sketch-insert-frame-template' | 'sketch-insert-graphic-template' | 'sketch-data-populate' |
  'sketch-show-in-assets' | 'sketch-unlink-from-library' | 'sketch-view-external-components' |
  'sketch-toggle-agents' | 'sketch-start-agent-session'
  | 'sketch-run-script' | 'sketch-run-last-plugin' | 'sketch-show-plugins-folder' | 'sketch-start-mcp-server' | 'sketch-copy-layer-id'
export type DesktopCommand = `plugin-launch:${string}` | `sketch-insert-data:${string}` | `sketch-populate-data:${string}` | 'figma-show-comments' | 'figma-show-annotations' | 'figma-run-last-plugin' | 'figma-show-plugins-folder' | 'figma-import-plugin' | 'figma-hot-reload-plugin' | 'figma-toggle-plugin-console' | 'figma-import-widget' | 'figma-manage-widgets' | 'figma-select-all-widgets' | 'figma-code-connect' | 'show-version-history' | 'save-version-history' | 'open-layer-find' | 'find-and-replace' | 'collapse-layers' | 'toggle-dev-mode' | SketchViewCommand | EditorCommand | SketchLayerAction | 'insert-rounded-rectangle' | 'insert-triangle' | 'toggle-ui' | 'toggle-property-labels' | 'shortcut-reference' | 'settings' | 'revert' | 'command-search' | 'preview-prototype' | 'automation-settings' | 'plugins' | 'open' | 'openPending' | 'save' | 'saveAs' | 'duplicate-document' | 'export-all-assets' | 'export-frames-pdf' | 'export-png' | 'export-fig' | 'export-sketch' | 'export-comments-csv' | 'place-image' | 'page-setup' | 'print-document' | 'new' | 'recover' | 'reopen-closed-tab' | 'close-tab' | 'close-window' | 'quit-app' | 'detach-tab-window' | 'merge-all-windows' | 'appearance-system' | 'appearance-light' | 'appearance-dark' | 'interface-scale-in' | 'interface-scale-out' | 'interface-scale-reset' | 'zoomIn' | 'zoomOut' | 'zoom100' | 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'copy-as-png' | 'copy-as-svg' | 'copy-as-html' | 'paste-to-replace' | 'paste-in-place' | 'paste-over-selection' | 'select-all' | 'duplicate' | 'group' | 'ungroup' | 'delete' | 'zoom-fit' | 'zoom-selection' | 'center-selection' | 'reclaim-memory'
export type PluginDirectoryGrant = {
  grant: string; disabled?: true; manifestText: string; displayName: string; sketchFiles?: string[]; sketchResources?: string[]
  sketchCommandIndex?: import('../../design-desktop/src/sketch-manifest-admission.mjs').SketchCommandIndex
  sketchCommandSubset?: import('../../design-desktop/src/sketch-manifest-admission.mjs').SketchManifestSubsetInfo
  native?: true; nativePlatforms?: string[]; manifestPath?: string
}
export type NativePluginMessage = { type: 'notify'; text: string }
export type NativePluginRunResult = { messages: NativePluginMessage[]; result: unknown }
export type NativePluginHostRequest = { token: string; id: string; method: string; params: unknown }
export type NativePluginHostResponse = { token: string; id: string; ok: boolean; result?: unknown; error?: string; code?: string }
export type NativePluginHostEvent = { token: string; event: string; payload: unknown }
export type PluginProcessReply = { status: 'ok'; result: { status: number; stdout: string; stderr: string } } | { status: 'error' | 'conflict'; code: string; message: string }
export type PluginCatalogSource = 'figma' | 'sketch'
export type PluginUiDrop = {
  clientX: number
  clientY: number
  items?: Array<{ type: string; data: string }>
  files?: Array<{ name: string; type: string; base64: string }>
  dropMetadata?: unknown
}
export type PluginCatalogItem = { id: string; source: PluginCatalogSource; title: string; description: string; author?: string; version?: string; updated?: string; license?: string; homepage?: string; communityUrl?: string; downloadable: boolean }
export type PluginStorageOrigin = { folderGrant: string } | { archiveDigest: string } | { sample: true }
export interface PluginBridge {
  pick(request?: { repairSketchCase?: boolean }): Promise<DesktopResult<PluginDirectoryGrant>>
  pickArchive?(request?: { repairSketchCase?: boolean }): Promise<DesktopResult<PluginDirectoryGrant>>
  /** Refreshes plugins declared in the desktop plugins folder. No filesystem paths. */
  list(): Promise<DesktopResult<{ plugins: DeclaredPlugin[]; safeMode?: boolean }>>
  /** Removes one installed local plugin folder and clears its host storage scope. */
  setEnabled?(request: { grant: string; enabled: boolean }): Promise<DesktopResult<{ disabled: boolean }>>
  remove?(request: { grant: string }): Promise<DesktopResult<{ id: string; name: string }>>
  /** Reveals one installed local plugin folder in the platform file manager. */
  reveal?(request: { grant: string }): Promise<DesktopResult>
  /** Opens the host-owned local plugins folder in the platform file manager. */
  showFolder?(): Promise<DesktopResult>
  catalog?(request: { source: PluginCatalogSource }): Promise<DesktopResult<{ source: PluginCatalogSource; items: PluginCatalogItem[]; truncated: boolean; fetchedAt: number }>>
  installCatalog?(request: { source: PluginCatalogSource; id: string }): Promise<DesktopResult<{ source: PluginCatalogSource; id: string; pluginId: string; name: string }>>
  read(request: { grant: string; paths: string[] }): Promise<DesktopResult<{ files: Record<string, string>; manifestText?: string; sketchFiles?: string[]; sketchResources?: string[]; sketchCommandIndex?: import('../../design-desktop/src/sketch-manifest-admission.mjs').SketchCommandIndex; sketchCommandSubset?: import('../../design-desktop/src/sketch-manifest-admission.mjs').SketchManifestSubsetInfo }>>
  readResources?(request: { grant: string; paths: string[] }): Promise<DesktopResult<{ files: Record<string, string> }>>
  execSync?(request: { grant?: string; file: string; args: string[]; cwd?: string; timeoutMs?: number; input?: string; encoding?: string }): PluginProcessReply
  runNative?(request: { grant: string; input?: unknown }): Promise<DesktopResult<NativePluginRunResult>>
  cancelNative?(request: { grant: string }): Promise<DesktopResult>
  onNativeHostRequest?(callback: (request: NativePluginHostRequest) => void): () => void
  respondNativeHostRequest?(request: NativePluginHostResponse): Promise<DesktopResult>
  sendNativeHostEvent?(request: NativePluginHostEvent): Promise<DesktopResult>
  compileSource?(request: { source: string }): Promise<DesktopResult<{ script: string }>>
  fetch?(request: { grant?: string; url: string; method: string; headers?: Record<string, string>; body?: string | null }): Promise<DesktopResult<{ response: { status: number; headers: Record<string, string>; url: string; base64: string } }>>
  storage?: {
    begin(request: { source: PluginStorageOrigin }): Promise<DesktopResult<{ token: string }>>
    call(request: { token: string; operation: PluginStorageOperation }): Promise<DesktopResult<{ value: unknown }>>
    end(request: { token: string }): Promise<DesktopResult>
  }
  openUi(request: { html: string; width?: number; height?: number; title?: string; visible?: boolean; themeColors?: boolean; grant?: string; pluginId?: string }): Promise<DesktopResult>
  postUi(request: { pluginMessage: unknown; pluginId?: string }): Promise<DesktopResult>
  closeUi(request?: { pluginId?: string; grant?: string }): Promise<DesktopResult>
  resizeUi(request: { width: number; height: number; pluginId?: string }): Promise<DesktopResult>
  setUiVisible(request: { visible: boolean; pluginId?: string }): Promise<DesktopResult>
  onUiMessage(callback: (message: { pluginMessage: unknown }) => void): () => void
  onUiDrop?(callback: (message: { pluginDrop: PluginUiDrop }) => void): () => void
  onUiClosed(callback: () => void): () => void
  onUiSketchUrl?(callback: (message: { url: string }) => void): () => void
  onUiNotice?(callback: (notice: { kind: 'network-blocked' | 'network-wildcard-unsupported' | 'message-rejected' | 'download-saved' | 'download-cancelled' | 'download-rejected' | 'dismiss-host'; filename?: string }) => void): () => void
  onLaunch(callback: (message: { grant: string; command?: string }) => void): () => void
  /** Catalog rescans rotate grants; refresh cached plugin lists. */
  onChanged?(callback: () => void): () => void
}
export type CatalogProject = { id: string; name: string; updatedAt: number }
export type CatalogDirectory = { id: string; projectId: string; displayName: string; updatedAt: number; directoryHandle?: string; requiresReselection: boolean }
export type CatalogFile = { id: string; directoryId: string; relativePath: string; size: number; modifiedAt: number; indexedAt: number }
export type WorkspaceDocument = {
  cacheScope?: string
  id: string; name: string; revision: number; hash: string; updatedAt: number; deleted: boolean
  milestoneTitle?: string; milestoneNote?: string; isMilestone?: boolean
}
export type WorkspaceOpened = WorkspaceDocument & { documentJson: string }
export type WorkspaceSaveDelta = {
  name?: string
  schemaVersion?: number
  pages?: import('./model').DesignDocument['pages']
  nodes: Record<string, {
    name?: string
    transform?: [number, number, number, number, number, number]
    opacity?: number
    visible?: boolean
    children?: string[]
    width?: number
    height?: number
    locked?: boolean
  }>
  upsertedNodes?: Record<string, import('./model').DesignNode>
  deletedNodes?: string[]
}
export type WorkspaceRootSelection = { selectionId: string; displayName: string; isDefault: boolean }
export interface WorkspaceRootBridge {
  status(): Promise<DesktopResult<{ displayName: string; isDefault: boolean; canSwitch: boolean; workspaceId?: string }>>
  select(): Promise<DesktopResult<WorkspaceRootSelection>>
  useDefault(): Promise<DesktopResult<WorkspaceRootSelection>>
  /** Requests the existing native close handshake; activation occurs only after approval. */
  activate(request: { selectionId: string }): Promise<DesktopResult<{ restarting: boolean }>>
}
export interface WorkspaceBridge {
  nodes?(request: { id: string; revision: number; nodeIds: readonly string[] }): Promise<DesktopResult<{
    id: string; revision: number; nodes: Readonly<Record<string, import('./model').DesignNode>>
  }>>
  list(request?: { includeDeleted?: boolean; limit?: number; beforeUpdatedAt?: number; beforeId?: string; deletedOnly?: boolean }): Promise<DesktopResult<{ documents: WorkspaceDocument[]; hasMore?: boolean; nextBeforeUpdatedAt?: number | null; nextBeforeId?: string | null }>>
  head?(request: { id: string }): Promise<DesktopResult<WorkspaceDocument>>
  open(request: { id: string; revision?: number }): Promise<DesktopResult<WorkspaceOpened>>
  openCurrent?(request: { id: string; revision: number; hash: string }): Promise<DesktopResult<WorkspaceDocument & { documentJson?: string }>>
  commit(request: { documentJson: string; expectedRevision: number | null; mutationId: string }): Promise<DesktopResult<WorkspaceDocument>>
  commitDeflate?(request: { documentDeflate: Uint8Array; expectedRevision: number | null; mutationId: string }): Promise<DesktopResult<WorkspaceDocument>>
  commitDelta?(request: { id: string; expectedRevision: number; mutationId: string; delta: WorkspaceSaveDelta }): Promise<DesktopResult<WorkspaceDocument>>
  trash(request: { id: string; expectedRevision: number; mutationId: string; deleted?: boolean }): Promise<DesktopResult<WorkspaceDocument>>
  /** Permanently deletes a trashed document and its revision/asset rows. */
  purge?(request: { id: string; expectedRevision: number; mutationId: string }): Promise<DesktopResult<WorkspaceDocument>>
  /** Permanently deletes every trashed document and VACUUMs the local store. */
  emptyTrash?(): Promise<DesktopResult<{ documents: WorkspaceDocument[]; reclaimedBytes?: number; bytesBefore?: number; bytesAfter?: number; warning?: string }>>
  revisions(request: { id: string; beforeRevision?: number; milestonesOnly?: boolean }): Promise<DesktopResult<{ revisions: WorkspaceDocument[]; hasMore?: boolean; nextBeforeRevision?: number }>>
  restore(request: { id: string; revision: number; expectedRevision: number; mutationId: string }): Promise<DesktopResult<WorkspaceOpened>>
  labelRevision?(request: { id: string; revision: number; title: string; note?: string }): Promise<DesktopResult<{ id: string; revision: number; milestoneTitle?: string; milestoneNote?: string | null; isMilestone: boolean }>>
  createMilestone?(request: { documentJson: string; expectedRevision: number | null; mutationId: string; title: string; note?: string }): Promise<DesktopResult<WorkspaceDocument>>
  duplicateRevision?(request: { sourceId: string; revision: number; newId: string; newName: string; mutationId: string }): Promise<DesktopResult<WorkspaceOpened>>
  /** Shows the local workspace library in the system file manager. The host chooses the path; callers cannot supply one. */
  reveal?(): Promise<DesktopResult>
}
/** Source operations require a file handle issued by the desktop host. */
export interface SourceFileBridge {
  save(request: { handle: string; documentJson: string; documentDeflate?: undefined } | { handle: string; documentDeflate: Uint8Array; documentJson?: undefined }): Promise<DesktopResult<{ displayName: string; hash?: string }>>
  open(request: { handle: string }): Promise<DesktopResult<DesktopFile>>
  reveal(request: { handle: string }): Promise<DesktopResult>
}
export type DesktopClipboard = { forma?: string; figma?: string; figmaMeta?: string; text?: string; html?: string; rtf?: string; svg?: string; image?: string; pngScale?: 2 }
export type SketchSessionOwner = Readonly<{ kernel_id: 'sketch'; document_schema: 'sketch-native-v1'; document_id: string; session_epoch: number }>
export type SketchSessionStatus = Readonly<{ owner: SketchSessionOwner; active: boolean; revision: number; savedRevision: number; saveUncertain: boolean; dirty: boolean; undoCount: number; redoCount: number; layers: { id: string; name: string; pageId: string; depth: number }[]; layersTruncated: boolean; layerOffset?: number; layerCount?: number; sourceBacked?: boolean; persistence: 'memory-only-unsaved' | 'native-file-saved' }>
export type SketchNativeFrame = { x: number; y: number; width: number; height: number }
export type SketchTextTargets = { owner: SketchSessionOwner; revision: number; instanceId: string; targets: { targetPath: string; layerId: string }[] }
export type SketchTextValue = { owner: SketchSessionOwner; revision: number; instanceId: string; targetPath: string; explicitText: string | null; masterText: string | null }
export type SketchTextOverride = { instanceId: string; targetPath: string; text: string }
export type SketchLeafFrameStatus = { owner: SketchSessionOwner; revision: number; layerId: string; frame: SketchNativeFrame | null; reason: string | null }
export interface SketchSessionBridge {
  textTargets(request: { owner: SketchSessionOwner; expectedRevision: number; instanceId: string }): Promise<DesktopResult<SketchTextTargets>>
  textValue(request: { owner: SketchSessionOwner; expectedRevision: number; instanceId: string; targetPath: string }): Promise<DesktopResult<SketchTextValue>>
  resizeLegacyContainer(request: { owner: SketchSessionOwner; expectedRevision: number; layerId: string; width: number; height: number }): Promise<DesktopResult<SketchSessionStatus>>
  setTextOverride(request: { owner: SketchSessionOwner; expectedRevision: number } & SketchTextOverride): Promise<DesktopResult<SketchSessionStatus>>
  leafFrame(request: { owner: SketchSessionOwner; expectedRevision: number; layerId: string }): Promise<DesktopResult<SketchLeafFrameStatus>>
  setLeafFrame(request: { owner: SketchSessionOwner; expectedRevision: number; layerId: string } & SketchNativeFrame): Promise<DesktopResult<SketchSessionStatus>>
  preview(request: { owner: SketchSessionOwner; expectedRevision: number; pageId: string }): Promise<DesktopResult<import('../../design-desktop/src/sketch-preview-contract.mjs').SessionPreview>>
  saveAs(request: { owner: SketchSessionOwner; expectedRevision: number }): Promise<DesktopResult<SketchSessionStatus & { displayName: string; saveWarning?: string }>>
  status(request: { owner: SketchSessionOwner; layerOffset?: number }): Promise<DesktopResult<SketchSessionStatus>>
  undo(request: { owner: SketchSessionOwner; expectedRevision: number }): Promise<DesktopResult<SketchSessionStatus>>
  redo(request: { owner: SketchSessionOwner; expectedRevision: number }): Promise<DesktopResult<SketchSessionStatus>>
  open(): Promise<DesktopResult<SketchSessionStatus & { displayName: string }>>
  rename(request: { owner: SketchSessionOwner; expectedRevision: number; layerId: string; name: string }): Promise<DesktopResult<SketchSessionStatus>>
  close(request: { owner: SketchSessionOwner; expectedRevision: number; discard: boolean }): Promise<DesktopResult>
}
export type LargeDocumentOwner = Readonly<{documentId:string;sessionEpoch:number}>
export type LargeDocumentStatus = Readonly<{owner:LargeDocumentOwner;revision:number;name:string;format:'json'|'sketch';expandedBytes:number;maxExpandedBytes:number;indexedObjects:number;dirty:boolean;undoCount:number;redoCount:number;saveWarning?:string}>
export type LargeDocumentRequest = {owner:LargeDocumentOwner;expectedRevision:number}
export type LargeDocumentRow = {key:string;id:string;name:string;kind:string;bytes:number;part:string;hasChildren:boolean}
export type LargeDocumentPageRange = {offset:number;end:number;totalRoots:number;nextOffset:number|null}
export type SourceCanvasBox={x:number;y:number;width:number;height:number}
export type SourceCanvasItem={key:string;id:string;name:string;kind:string;pageId:string;pageName:string;source:SourceCanvasBox;placed:SourceCanvasBox;bytes:number}
export type SourceCanvasCatalogue={items:SourceCanvasItem[];bounds:SourceCanvasBox;total:number;offset:number;hasMore:boolean;boundsAreLayoutHints:true}
export type SourceCanvasSnapshot={viewportSubset?:boolean;openingMaterial?:number;materialKeys?:readonly string[];owner:LargeDocumentOwner;revision:number;token:string;bytes:number;nodes:number;roots:number;pageId:string;stageId:string;bounds:SourceCanvasBox;warnings:string[];rasterProfile:'analytic'|'figma'|'figmaBrowser'|'figmaSubpixel'|'figmaSoftware'|'figmaMcp';colorManaged:boolean}
export type OpeningPage = [id:string,name:string,materials:number]
export type SourceOpeningResult = {phase:'pending'|'unavailable'} | {
  phase:'available';indexing?:boolean;moreDetails?:boolean;detailPending?:boolean;detailBase?:number;nextDetailCursor?:number;detail?:{index:number;png:string}|null;materialDisplay?:SourceCanvasSnapshot;cacheHit:boolean;rendered:number;owner:LargeDocumentOwner;revision:0;bounds:SourceCanvasBox;total:number;pages:OpeningPage[]|null;
  offset:number;items:SourceCanvasItem[];nextOffset:number;cursor:number;moreImages:boolean;images:{index:number;png:string}[];finished:boolean;pageFinished?:boolean;windowLimit?:string|null
}
export interface LargeDocumentBridge {
  /** Read the host document when the renderer binding was dropped. Absent on older preloads. */
  status?():Promise<DesktopResult<LargeDocumentStatus>>
  progress():Promise<DesktopResult<{phase:string;processedBytes:number;totalBytes:number}>>
  cancel():Promise<DesktopResult<{requested:number;running:boolean;cancelled:boolean}>>
  open():Promise<DesktopResult<LargeDocumentStatus>>
  openFile(file:File):Promise<DesktopResult<LargeDocumentStatus>>
  openingView?(request:{owner?:LargeDocumentOwner;offset:number;cursor:number;detailCursor?:number;pageId?:string;material?:number;viewport?:SourceCanvasBox;viewportDensity?:number;viewportAnchor?:[number,number]}):Promise<DesktopResult<SourceOpeningResult>>
  children(request:LargeDocumentRequest&{key?:string;offset?:number;limit?:number;query?:string;canvasOnly?:boolean}):Promise<DesktopResult<{items:LargeDocumentRow[];total:number;hasMore:boolean}>>
  canvasLayout(request:LargeDocumentRequest&{offset?:number;limit?:number}):Promise<DesktopResult<SourceCanvasCatalogue>>
  canvasPreview?(request:LargeDocumentRequest & {token:string}):Promise<DesktopResult<{phase:'pending'|'unavailable'}|{phase:'ready';bounds?:SourceCanvasBox;width:number;height:number;scale:number;png:string}>>
  canvasSnapshot(request:LargeDocumentRequest & {navigationPreview?:boolean;navigationWindow?:SourceCanvasBox;materialKeys?:readonly string[]}):Promise<DesktopResult<SourceCanvasSnapshot>>
  read(request:LargeDocumentRequest&{key:string}):Promise<DesktopResult<{key:string;json:string;hash:string;omittedFields:string[]}>>
  apply(request:LargeDocumentRequest&{key:string;json:string;expectedHash:string}):Promise<DesktopResult<LargeDocumentStatus>>
  project(request:LargeDocumentRequest&{key:string}):Promise<DesktopResult<{key:string;json:string;warnings:string[]}>>
  scene(request:LargeDocumentRequest&{key:string;offset?:number;limit?:number}):Promise<DesktopResult<{key:string;json:string;warnings:string[];nodes:number;bytes:number;pageRange?:LargeDocumentPageRange|null}>>
  sceneCommit(request:LargeDocumentRequest&{key:string;json:string}):Promise<DesktopResult<LargeDocumentStatus&{key:string;pageRange?:LargeDocumentPageRange}>>
  commitCanvas(request:LargeDocumentRequest&{key:string;json:string}):Promise<DesktopResult<LargeDocumentStatus&{key:string}>>
  undo(request:LargeDocumentRequest):Promise<DesktopResult<LargeDocumentStatus>>
  redo(request:LargeDocumentRequest):Promise<DesktopResult<LargeDocumentStatus>>
  export(request:LargeDocumentRequest & {selection?:{pageId:string;nodeIds:string[]};selectionName?:string}):Promise<DesktopResult<LargeDocumentStatus&{exported:true;displayName:string}>>
  close(request:LargeDocumentRequest):Promise<DesktopResult>
  onSourceChanged?(callback:(changed:boolean)=>void):()=>void
}
export type LocalPeer={id:string;name:string;documentId:string;pageId:string;view:[number,number,number];cursor:[number,number]|null;selection:string[]}
/** Admission signals are structured: QUEUE_FULL or SUPERSEDED. */
export type NativeRenderReply<T = Record<never, never>> = ({ ok: true } & T) | { ok: false; error: string; code?: string }
/** Serde camelCase export of design-kernel `GpuMemoryBreakdown` (E6 4-bucket ledger). */
export type NativeGpuMemoryBreakdown = {
  textureBytes: number; bufferBytes: number; fixedArrayBytes: number; blobBytes: number
  peakTextureBytes: number; peakBufferBytes: number; peakFixedArrayBytes: number; peakBlobBytes: number
  peakTotalBytes: number; totalBytes: number; limitBytes: number
  needsFree: boolean; freeEvents: number; rejections: number
}
export type NativeRenderFrameOptions = {
  pageId: string; width: number; height: number
  view: { x: number; y: number; zoom: number }
  transparent?: boolean; rasterProfile?: string
}
export type NativeRenderFrameStats = {
  frames: number; unchanged_frames: number; tiles_rasterised: number; tiles_cached: number
  full_frames: number; render_ms: number
  backend?: string; last_render_ms?: number; draw_calls?: number; submissions?: number
  compile_ms?: number; crop_compile_ms?: number; encode_ms?: number
  gpu_ms?: number | null; present_ms?: number; transfer_ms?: number
  peak_texture_bytes?: number; gpu_memory?: NativeGpuMemoryBreakdown
}
export type NativeRenderFramePayload =
  | { rgba: string; encoding?: undefined; transport?: 'json' }
  | { rgba: Uint8Array; encoding: 'rgba8'; transport?: 'frb1' | 'shm' | 'napi-rgba8' }
  | { transport: 'shared-texture'; frameId: number; rgba?: undefined; encoding?: undefined }
export type NativeSharedTextureFrame = Readonly<{
  frameId: number
  width: number
  height: number
  stats: NativeRenderFrameStats
  paintMotion?(level?: 'detail'): boolean
  getVideoFrame(): VideoFrame
  release(): void
}>
export interface NativeRenderBridgeApi {
  motionAvailable?(): Promise<boolean>
  load(documentJson: string): Promise<NativeRenderReply>
  patch?(patchJson: string): Promise<NativeRenderReply<{ full?: boolean; bounds?: [number, number, number, number] | null; rects?: [number, number, number, number][] | null; translationOnly?: boolean }>>
  applyInteractionTransforms?(transforms: Record<string, [number, number, number, number, number, number]>): Promise<NativeRenderReply<{ retained: boolean }>>
  frame(
    options: NativeRenderFrameOptions,
    pan?: number,
    intent?: 'preview' | 'exact',
    transport?: 'rgba8' | 'shared-texture',
  ): Promise<NativeRenderReply<{ width: number; height: number; stats: NativeRenderFrameStats; queueDepth?: number } & NativeRenderFramePayload>>
  stop(): Promise<NativeRenderReply>
  stats(): Promise<NativeRenderReply<{ stats: { gpu_memory?: NativeGpuMemoryBreakdown } }>>
  onSharedTextureFrame?(callback: (frame: NativeSharedTextureFrame) => void | Promise<void>): () => void
}
export type VideoEncodeStatus = { status: 'ok'; available: boolean; source: 'bundled' | 'path' | 'missing' }
export type VideoEncodeResult =
  | { status: 'ok'; bytes: Uint8Array; mime: string; container: 'mp4' | 'webm'; byteLength?: number }
  | { status: 'error'; code: string; message: string }
export interface VideoEncodeBridge {
  status(): Promise<VideoEncodeStatus>
  encode(request: { format: 'mp4' | 'webm'; fps: number; frames: Uint8Array[]; audio?: Uint8Array }): Promise<VideoEncodeResult>
  decodeAudio?(request: { format: 'aac' | 'mpa' | 'mp3' | 'wav'; bytes: Uint8Array }): Promise<
    { status: 'ok'; bytes: Uint8Array } | { status: 'error'; code: string; message: string }>
}
/** Host-owned local speech-to-text permission policy. Default-off: a missing
 * bridge or disabled policy keeps the composer dictation button unavailable.
 * Engine names only describe the host/browser local recognizer; no cloud
 * fallback is ever attempted from the renderer. */
export type LocalSpeechToTextStatus = {
  enabled: boolean
  available: boolean
  engine?: string
  reason?: string
}
export type PrivacyAction = 'mask' | 'warn' | 'block'
export type PrivacyConfigView = {
  enabled: boolean
  strictEntropy: boolean
  restoreOnReturn: boolean
  skipLocalhost: boolean
  kindActions: Record<string, PrivacyAction>
  customSecretCount: number
  allowlistCount: number
}
export type GatewayCooldownInfo = {
  providerId: string
  remainingSecs: number
  reason: string
}
export type GatewayConfigView = {
  autoFallback: boolean
  fallbackOrder: string[]
  cooldownSecs: number
  defaultPermissionMode: 'auto' | 'ask' | 'plan'
  autoCompactTokens: number
  privacy: PrivacyConfigView
  cooldowns: GatewayCooldownInfo[]
}
export type PrivacyHit = {
  kind: string
  prefix: string
  length: number
  placeholder: string
  action: PrivacyAction
}
export type PrivacyTestResult = {
  maskedText: string
  hits: PrivacyHit[]
  blockedKinds: string[]
}
export type UsageCallRecord = {
  id: string
  atMs: number
  providerId: string
  providerName: string
  model: string
  wire: string
  codingPlan: boolean
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalTokens: number
  estimatedCostUsd: number
  durationMs: number
  ok: boolean
  error?: string
  fallbackFrom?: string
  redactedCount: number
}
export type UsageBucket = {
  key: string
  label: string
  codingPlan: boolean
  calls: number
  okCalls: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  totalTokens: number
  estimatedCostUsd: number
}
export type UsageSummary = {
  totalCalls: number
  okCalls: number
  failedCalls: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalTokens: number
  cacheHitRate: number
  estimatedCostUsd: number
  codingPlanCalls: number
  codingPlanTokens: number
  redactedTotal: number
  byProvider: UsageBucket[]
  byModel: UsageBucket[]
  recentCalls: UsageCallRecord[]
}
export type DesignMemoryCategory = 'brand' | 'color' | 'typography' | 'layout' | 'component' | 'preference'
export type DesignMemoryItem = {
  id: string
  content: string
  category: DesignMemoryCategory
  pinned: boolean
  enabled: boolean
  source: 'user' | 'agent'
  createdAt: number
  updatedAt: number
}
export type DesignMemoryStats = {
  total: number
  enabledCount: number
  pinnedCount: number
  categories: number
}
export type DesignKnowledgeDocView = {
  id: string
  title: string
  tags: string[]
  enabled: boolean
  chunkCount: number
  charCount: number
  preview: string
  updatedAt: number
}
export type DesignKnowledgeStats = {
  totalDocs: number
  enabledDocs: number
  totalChunks: number
  totalChars: number
}
export type DesignKnowledgeHit = {
  docId: string
  title: string
  heading: string
  text: string
  score: number
}

export type DesktopEditorMenuState = {
  mode: 'figma' | 'sketch'
  sketchPathAction?: import('./sketch-path-commands').SketchPathAction
  sketchCapabilities?: import('./sketch-menu-capabilities').SketchMenuCapabilities
  enabled: Record<'undo' | 'redo' | 'copy' | 'cut' | 'delete' | 'rename' | 'group' | 'ungroup' |
    'detach-instance' | 'sketch-detach-all-contents' | 'copy-as-png' | 'copy-as-svg' | 'copy-as-css' |
    'copy-as-html' | 'copy-as-tailwind' | 'copy-as-swiftui' | 'copy-as-compose' |
    'copy-properties' | 'sketch-copy-css' | 'split-vector' | 'simplify-vector', boolean>
}
export type DesktopPrintPageSize = 'A4' | 'A3' | 'Letter' | 'Legal' | 'Tabloid' | { width: number; height: number }
export type DesktopPrintRequest = {
  mode?: 'print' | 'pdf'
  landscape?: boolean
  pageSize?: DesktopPrintPageSize
  marginsType?: 'default' | 'none' | 'minimum'
  margins?: { top?: number; bottom?: number; left?: number; right?: number }
  scaleFactor?: number
  printBackground?: boolean
  html?: string
  filename?: string
  requestId?: string
  deviceName?: string
}
export type DesktopSketchTextFeatureOption = {
  tag: string
  zh: string
  en: string
  checked?: boolean
  defaultOn?: boolean
}
export type DesktopSketchDataSourceOption = {
  id: string
  name: string
  kind: 'text' | 'json' | 'images'
  builtin?: boolean
}
export type DesktopSketchViewOptions = {
  frameOrder?: 'ltr' | 'rtl'
  textFeatures?: DesktopSketchTextFeatureOption[]
  dataSources?: DesktopSketchDataSourceOption[]
  libraryEdit?: 'none' | 'available' | 'unavailable'
  librarySwap?: 'none' | 'all' | 'selection'
  commandBar: string
  selection: boolean
  highlight: boolean
  guides: boolean
  comments: boolean
  resolved: boolean
  prototyping?: boolean
  renameFormat?: boolean
  grid?: boolean
  rulers?: boolean
  layout?: boolean
  minimap?: boolean
  pixelFitting?: boolean
  pixelPreview?: boolean
  thumbnail?: boolean
  stack?: {
    active: boolean
    direction?: 'horizontal' | 'vertical'
    justify?: string
    align?: string
    wrap?: boolean
    wrapAlignment?: string
    includeBorders?: boolean
    layering?: 'first-on-top' | 'last-on-top'
  } | null
  sharedStyle?: {
    kind: 'none' | 'layer' | 'text'
    linked: boolean
    library: boolean
    overridden: boolean
    includeCorners: boolean
    includeColor: boolean
    includeAlignment: boolean
  } | null
}
export type DesktopFigmaViewOptions = {
  pixelGrid: boolean
  layoutGrids: boolean
  rulers: boolean
  outlines: boolean
  outlineHiddenLayers?: boolean
  outlineObjectBounds?: boolean
  pixelPreview: boolean
  minimizeLeftNav?: boolean
  spellCheck?: boolean
  keepToolSelected?: boolean
  rightClickPan?: boolean
  invertZoom?: boolean
  keyboardZoomSelection?: boolean
  renameDuplicates?: boolean
  snapGeometry?: boolean
  snapObjects?: boolean
  flipResizing?: boolean
  highlightHover?: boolean
  showDimensions?: boolean
  hideUiChanges?: boolean
  smartQuotes?: boolean
  numberOpacity?: boolean
  oldOutlinesShortcut?: boolean
  arrowRotate?: boolean
}
export type DesktopFigmaReviewVisibility = {
  comments: boolean
  annotations: boolean
  maskOutlines?: boolean
  frameOutlines?: boolean
  showSlices?: boolean
}
export type DesktopInterfaceLayoutState = {
  shortcutProfile?: import('./shortcut-profiles').ShortcutProfile
  shortcutOverrides?: Readonly<Record<string, string>>
  sketchView?: DesktopSketchViewOptions
  sketchPause?: boolean | null
  figmaView?: DesktopFigmaViewOptions
  figmaReview?: DesktopFigmaReviewVisibility
  editHistory?: { canUndo: boolean; canRedo: boolean; undoLabel?: string; redoLabel?: string }
}

export interface DesktopBridge {
  /** Host platform for app-owned chrome (for example the Linux top menu bar). */
  readonly platform?: 'darwin' | 'win32' | 'linux'
  /** Presentation-only native chrome sync. The host validates the value. */
  setAppearance?(appearance: 'light' | 'dark' | 'system'): Promise<DesktopResult<{ shouldUseDarkColors?: boolean; themeSource?: 'light' | 'dark' | 'system' }>>
  getSystemAppearance?(): Promise<DesktopResult<{ shouldUseDarkColors: boolean; themeSource: 'light' | 'dark' | 'system' }>>
  onSystemAppearanceChange?(callback: (value: { shouldUseDarkColors: boolean; themeSource: 'light' | 'dark' | 'system' }) => void): () => void
  readonly prototypePreview?: import('./prototype-window-contract').PrototypeHost
  /** Dedicated OS-level assistant window that mirrors the current chat. */
  readonly assistantWindow?: import('./assistant-window-contract').AssistantWindowHost
  readonly designAgent?: {
    status(): Promise<DesktopResult<{
      providers: Array<{
        id: string
        name: string
        kind: string
        model: string
        base_url: string
        active: boolean
        has_secret: boolean
        wire?: string
        preset_id?: string
        coding_plan?: boolean
        full_url?: boolean
        key_count?: number
        models?: string[]
      }>
      mode?: 'local' | 'configured' | 'unavailable'
      label?: string
      ccswitch?: { present?: boolean; detail?: string; providers?: Array<{ id: string; name: string; app_type: string; current: boolean; kind?: string; model?: string; has_secret?: boolean }> }
    }>>
    turn(body: unknown): Promise<DesktopResult<{ turn: unknown }>>
    upsert(body: unknown): Promise<DesktopResult>
    activate(body: { id: string; profile_id?: string }): Promise<DesktopResult>
    remove(body: { id: string }): Promise<DesktopResult>
    cancel(body: { sessionId: string }): Promise<DesktopResult>
    presets?(): Promise<DesktopResult<{ presets: unknown[] }>>
    probe?(body: unknown): Promise<DesktopResult<{ probe: unknown }>>
    models?(body: unknown): Promise<DesktopResult<{ models: Array<{ id: string; name?: string; ownedBy?: string }> }>>
    getConfig?(): Promise<DesktopResult<{ config: GatewayConfigView }>>
    setConfig?(body: unknown): Promise<DesktopResult<{ config: GatewayConfigView }>>
    testPrivacy?(body: { text: string; baseUrl?: string; config?: Record<string, unknown> }): Promise<DesktopResult<PrivacyTestResult>>
    usage?(): Promise<DesktopResult<{ summary: UsageSummary }>>
    resetUsage?(): Promise<DesktopResult>
    stream?(body: unknown): Promise<DesktopResult>
    abortStream?(body: { streamId: string }): Promise<DesktopResult>
    onStreamEvent?(callback: (payload: { streamId: string; event: Record<string, unknown> }) => void): () => void
  }
  readonly externalMcp?: {
    list(): Promise<DesktopResult<{ servers: Array<{
      name: string
      transport: 'stdio' | 'http'
      url?: string
      command?: string
      args?: string[]
      headerKeys?: string[]
      envKeys?: string[]
      enabled: boolean
      trustLevel: 'ask' | 'read-auto' | 'auto'
      autoConnect?: boolean
      connected: boolean
      status: string
      error?: string
      tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown>; danger: 'safe' | 'dangerous' }>
    }> }>>
    upsert(body: unknown): Promise<DesktopResult<{ server?: unknown }>>
    importJson(body: { json: string }): Promise<DesktopResult<{ imported: string[]; count: number }>>
    remove(body: { name: string }): Promise<DesktopResult>
    setTrust?(body: { name: string; trustLevel?: 'ask' | 'read-auto' | 'auto'; autoConnect?: boolean; enabled?: boolean }): Promise<DesktopResult<{ server?: unknown }>>
    connect(body: { name: string }): Promise<DesktopResult<{ server?: unknown }>>
    disconnect(body: { name: string }): Promise<DesktopResult>
    call(body: { server: string; tool: string; arguments: Record<string, unknown>; callId?: string }): Promise<DesktopResult<{ result: unknown }>>
    cancel?(body: { callId: string }): Promise<DesktopResult<{ cancelled?: boolean }>>
  }
  readonly designSkills?: {
    list(): Promise<DesktopResult<{ skills: Array<{ name: string; title: string; description: string; builtin: boolean; enabled: boolean }> }>>
    load(body: { name: string }): Promise<DesktopResult<{ skill: { name: string; title: string; description: string; builtin: boolean; enabled: boolean; body: string } }>>
    save(body: { name: string; title: string; description: string; body: string }): Promise<DesktopResult<{ name: string }>>
    remove(body: { name: string }): Promise<DesktopResult>
    toggle(body: { name: string; enabled: boolean }): Promise<DesktopResult<{ name: string; enabled: boolean }>>
  }
  readonly designMemory?: {
    list(): Promise<DesktopResult<{ enabled: boolean; items: DesignMemoryItem[]; stats: DesignMemoryStats }>>
    setEnabled(body: { enabled: boolean }): Promise<DesktopResult<{ enabled: boolean }>>
    add(body: { content: string; category?: DesignMemoryCategory; pinned?: boolean; source?: 'user' | 'agent' }): Promise<DesktopResult<{ item: DesignMemoryItem; deduplicated?: boolean; stats?: DesignMemoryStats }>>
    update(body: { id: string; content?: string; category?: DesignMemoryCategory; pinned?: boolean; enabled?: boolean }): Promise<DesktopResult<{ item: DesignMemoryItem; stats?: DesignMemoryStats }>>
    remove(body: { id: string }): Promise<DesktopResult<{ stats?: DesignMemoryStats }>>
    clear(): Promise<DesktopResult<{ stats?: DesignMemoryStats }>>
    search(body: { query?: string; limit?: number }): Promise<DesktopResult<{ hits: DesignMemoryItem[] }>>
  }
  readonly designKnowledge?: {
    list(): Promise<DesktopResult<{ docs: DesignKnowledgeDocView[]; stats: DesignKnowledgeStats }>>
    add(body: { title: string; content: string; tags?: string[] | string }): Promise<DesktopResult<{ doc: DesignKnowledgeDocView; stats?: DesignKnowledgeStats }>>
    update(body: { id: string; title?: string; content?: string; enabled?: boolean }): Promise<DesktopResult<{ doc: DesignKnowledgeDocView; stats?: DesignKnowledgeStats }>>
    remove(body: { id: string }): Promise<DesktopResult<{ stats?: DesignKnowledgeStats }>>
    search(body: { query: string; limit?: number }): Promise<DesktopResult<{ hits: DesignKnowledgeHit[] }>>
  }
  /** Trusted host permission policy + local recognizer admission for dictation. */
  readonly speechToText?: {
    status(): Promise<DesktopResult<LocalSpeechToTextStatus>>
  }
  readonly designAi?: import('./design-ai/types').DesignAiBridge
  /** Local Make Kits assembled from the canvas library, Markdown specs, and codebase manifest. */
  readonly makeKits?: {
    list(): Promise<DesktopResult<{ kits: Array<import('./design-ai/make-kits-types').MakeKit> }>>
    save(body: { kit: import('./design-ai/make-kits-types').MakeKit }): Promise<DesktopResult<{ kit: import('./design-ai/make-kits-types').MakeKit }>>
    remove(body: { id: string }): Promise<DesktopResult>
  }
  /** Host-authorized local source directory for the visual code editor. No paths cross the bridge. */
  readonly localCodebase?: {
    open(): Promise<DesktopResult<{ handle: string; rootName: string; files: Array<{ fileId: string; path: string; content: string }>; truncated: boolean }>>
    write(request: { handle: string; fileId: string; content: string }): Promise<DesktopResult<{ fileId: string; bytes: number }>>
    close(request: { handle: string }): Promise<DesktopResult>
  }
  /** Local prompt attachment extraction helpers (bounded offline audio transcription). */
  readonly designAttachments?: {
    status(): Promise<DesktopResult<{ transcriptionAvailable: boolean; engine?: string }>>
    transcribeAudio(request: { name: string; mimeType: string; bytes: Uint8Array }): Promise<DesktopResult<{ text: string; truncated?: boolean }>>
  }
  readonly codeConnect?: {
    list(request: { documentId: string }): Promise<DesktopResult<{ mappings: import('./code-connect').CodeConnectMapping[]; catalogRevision?: number }>>
    save(request: {
      documentId: string
      nodeId: string
      label: string
      componentId: string
      componentName: string
      source: string
      snippet?: string
      version?: string
      documentRevision: number
      originalKey?: string
      replace?: boolean
    }): Promise<DesktopResult<{ mapping: import('./code-connect').CodeConnectMapping; created: boolean; unchanged?: boolean; refreshed?: boolean }>>
    remove(request: { documentId: string; nodeId: string; label: string }): Promise<DesktopResult<{ removed: boolean }>>
  }
  readonly renderDiagnostics?:boolean
  readonly renderDiagnosticsDetail?:boolean
  readonly diagnostics?: {
    onError?(callback: (error: unknown) => void): () => void
    onRecord?(callback: (row: unknown) => void): () => void
    read(): Promise<{ ok: boolean; data?: string | null; error?: { code?: string } }>
    write(value: string): Promise<{ ok: boolean; error?: { code?: string } }>
    exportJSON?(value: string): Promise<DesktopResult<{ displayName?: string }>>
    readHost?(): Promise<{ ok: boolean; data?: string | null; error?: { code?: string } }>
    exportHostJSON?(): Promise<DesktopResult<{ displayName?: string }>>
  }
  onPetStatus?(callback: (status: import('./desktop-pet').PetStatus) => void): () => void
  /* Host-owned AC/battery snapshot from the main-process powerMonitor. The
   * renderer reads it; it never selects or overrides it. */
  readonly powerState?: () => Promise<DesktopPowerSnapshot | { status: 'error'; code: string; message: string }>
  onPowerState?(callback: (snapshot: DesktopPowerSnapshot) => void): () => void
  onGpuProcessGone?(callback: (event: { reasonCode: number; crashCount: number; gpuDisabled: boolean }) => void): () => void
  petConfigure?(mode: import('./desktop-pet').PetMode): Promise<unknown>
  petEvent?(event: import('./desktop-pet').PetEvent): Promise<unknown>
  readonly automation?: import('./automation/bridge').DesktopAutomationTransport
  readonly documentCodec?: { readonly decoding?: 'json-parse-v1'; readonly encoding?: 'json-stringify-v1'; encode(document: unknown): Promise<string>; decode(json: string): Promise<unknown>; encodeIncremental?(request: import('./resident-document-encoder').CodecDelta): Promise<import('./resident-document-encoder').CodecReceipt>; reset?(): Promise<boolean> }
  readonly preparation?: {
    readonly terminalPortV1?: boolean
    readonly canvasPatchPortV1?: boolean
    readonly canvasCompilePortV1?: boolean
    cancel?(session: string, cancellationId: number): Promise<void>
    open(): Promise<string>
    request(session: string, request: { lane: string; method: string; args: unknown[]; cancellationId?: number; diagnostics?: { originChannelId: number; requestId: number; preparationId: number } }): Promise<import('./kernel/preparation-channel').PreparationReply>
    close(session: string): Promise<void>
  }
  readonly sketchSession?: SketchSessionBridge
  readonly largeDocument?: LargeDocumentBridge
  readonly live?: {
    initial():Promise<DesktopResult<{documentId:string|null;sessionId:string;canOpenWindow?:boolean;source?:WindowSourceBinding}>>
    observe(value:{documentId:string;pageId:string;view:[number,number,number];cursor:[number,number]|null;selection:string[];viewHash:string}):Promise<DesktopResult<{viewHash:string;changed:boolean;writable?:boolean;peers:LocalPeer[];documents:WorkspaceDocument[]|null}>>
    openWindow(value:{id:string;source?:WindowSourceReference}):Promise<DesktopResult<{windowId:string}>>
    claimWrite?(value:{documentId:string}):Promise<DesktopResult<{writable:boolean}>>
    mergeAllWindows?():Promise<DesktopResult<{documents:Array<{id:string;name:string;source?:WindowSourceBinding}>}>>
    respondMerge?(value:{requestId:string;ok:boolean;documents?:Array<{id:string;name:string;source?:WindowSourceReference}>}):Promise<DesktopResult<{accepted:boolean}>>
    onMergeRequest?(callback:(request:{requestId:string})=>void):()=>void
    onMergeAbort?(callback:(request:{requestId:string})=>void):()=>void
    onMergeCommit?(callback:(request:{requestId:string})=>void):()=>void
  }
  readonly initialInterfaceLocale?: 'zh-CN' | 'en'
  setInterfaceLocale?(locale: 'zh-CN' | 'en'): Promise<DesktopResult>
  setWindowTitle?(title: string): Promise<DesktopResult>
  setInterfaceMode?(mode: 'figma' | 'sketch', layout?: DesktopInterfaceLayoutState): Promise<DesktopResult>
  linuxMenuModel?(): Promise<DesktopResult<{
    mode: 'figma' | 'sketch'
    locale: 'zh-CN' | 'en'
    groups: Array<Array<{
      command: DesktopCommand
      label: string
      group: string
      shortcut: string
      disabled: boolean
      checked?: boolean
    }>>
  }>>
  onMenuUpdated?(callback: (state: { mode: 'figma' | 'sketch'; locale: 'zh-CN' | 'en' }) => void): () => void
  recentItems?(): Promise<DesktopResult<{ items: Array<{ index: number; label: string }> }>>
  openRecent?(index: number): Promise<DesktopResult>
  clearRecentDocuments?(): Promise<DesktopResult>
  requestWindowClose?(intent: 'tab' | 'window'): Promise<DesktopResult>
  quitApplication?(): Promise<DesktopResult>
  setEditorMenuState?(state: DesktopEditorMenuState): Promise<DesktopResult>
  setEditHistory?(state: { canUndo: boolean; canRedo: boolean; undoLabel?: string; redoLabel?: string }): Promise<DesktopResult>
  setSketchViewOptions?(options: DesktopSketchViewOptions): Promise<DesktopResult>
  setPixelPreview?(active: boolean): Promise<DesktopResult>
  setSketchSmartLayoutPause?(paused: boolean | null): Promise<DesktopResult>
  setFigmaReviewVisibility?(options: DesktopFigmaReviewVisibility): Promise<DesktopResult>
  setFigmaViewOptions?(options: DesktopFigmaViewOptions): Promise<DesktopResult>
  /** Host-policy-gated local vision background removal (never uploads to network). */
  readonly imageSegmentation?: {
    status(): Promise<DesktopResult<{ available: boolean; provider?: string; modes?: ('people' | 'object')[]; reason?: string }>>
    removeBackground(request: { requestId: string; mode: 'people' | 'object'; image: string }): Promise<DesktopResult<{ image: string }>>
    cancel(request: { requestId: string }): Promise<DesktopResult>
  }
  setFigmaKeyboardLayout?(layout: import('./interface-preference').FigmaKeyboardLayout): Promise<DesktopResult>
  setFigmaPropertyLabels?(visible: boolean): Promise<DesktopResult>
  setShortcutRecording?(recording: boolean): Promise<DesktopResult>
  setShortcutOverrides?(overrides: Readonly<Record<string, string>>): Promise<DesktopResult>
  setShortcutProfile?(profile: import('./shortcut-profiles').ShortcutProfile): Promise<DesktopResult>
  setGuidesLocked?(locked: boolean): Promise<DesktopResult>
  setSavingPreferences?(value: { autoSave?: boolean; autosaveIntervalMs: number; recoveryLimit: number }): Promise<DesktopResult>
  setProgressBar?(progress: number): Promise<DesktopResult>
  clearRepresentedFile?(): Promise<DesktopResult>
  listPrinters?(): Promise<DesktopResult<{ printers: Array<{ name: string; isDefault?: boolean }> }>>
  printDocument?(request: DesktopPrintRequest): Promise<DesktopResult<{ displayName?: string }>>
  cancelPrintDocument?(requestId: string): Promise<DesktopResult>
  rendererReady?(locale?: 'zh-CN' | 'en'): Promise<DesktopResult<{ hasPendingOpen?: true }>>
  performTextCommand?(command: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'delete' | 'selectAll'): Promise<DesktopResult>
  readonly fonts?: {
    list(): Promise<DesktopResult<DesktopFontListing>>
    /** Explicit refresh that bypasses the host listing TTL and restarts the scan. */
    refresh?(): Promise<DesktopResult<DesktopFontListing>>
    read(request: { id: string }): Promise<DesktopResult<DesktopFontData>>
  }
  readonly workspaceRoot?: WorkspaceRootBridge
  readonly workspace?: WorkspaceBridge
  /** Write, reload and reveal the disk file a document was opened from. The host resolves the path from the accepted native handle. */
  readonly source?: SourceFileBridge
  readonly clipboard?: { read(): Promise<DesktopResult<DesktopClipboard>>; write(value: Omit<DesktopClipboard, 'pngScale' | 'figma' | 'figmaMeta'>): Promise<DesktopResult> }
  /** Host-owned cross-window screen color sampling; no browser EyeDropper. */
  pickScreenColor?(): Promise<DesktopResult<{ sRGBHex?: string }>>
  readonly version: 1
  readonly pluginUi?: {
    publish(request: { html: string }): Promise<DesktopResult<{ id: string; url: string }>>
    revoke(request: { id: string }): Promise<DesktopResult>
  }
  readonly plugins?: PluginBridge
  readonly documentCapacity?: Readonly<{ memoryBytes: number }>
  readonly resourceBudget?: Readonly<{ memoryBytes?: number; diskAvailableBytes?: number; diskTotalBytes?: number }>
  readonly renderPolicy: Readonly<{
    cpuOnly: boolean
    /** Host launch configuration for HDR/float display payloads. Defaults off;
     * a renderer or document can never enable it. */
    hdrDisplay?: boolean
    /** Host launch configuration for 8-bit display dithering. Absent means off;
     * it can only change the final canvas present, never an export/readback. */
    displayDither?: boolean
    /** Zero-content primary display capability read by the host process. A
     * recognized color space replaces the CSS gamut query; bit depths are
     * advisory (see `host-display-policy.ts`). `hdrSupported`/`hdrEnabled`,
     * `bitsPerChannel`, `sdrWhiteNits`, and `iccSha256` come only from the
     * trusted Windows display probe and are recorded, never used to select the
     * float/HDR transport. */
    display?: Readonly<{
      colorSpace?: 'srgb' | 'display-p3'
      depthPerComponent?: number
      colorDepth?: number
      hdrSupported?: boolean
      hdrEnabled?: boolean
      bitsPerChannel?: number
      sdrWhiteNits?: number
      iccSha256?: string
    }>
    /** Trusted host Rust kernel opt-in flags (same environment inherited by
     * native sidecars). Present only when the host enabled at least one. */
    rustKernelFlags?: Readonly<Record<string, boolean>>
    gpuWorkingBudgetMiB?: number
    gpuAdapterPreference?: 'integrated' | 'discrete'
    /** Optional host-owned ceiling (1..16) for lazy CPU tile pool workers. */
    cpuTileWorkers?: number
  }>
  /** Host launch pin fixing the tile scheduler's derived frame time budget
   * (A/B measurement only, 1..34 ms). Absent keeps the product derivation;
   * renderer storage and documents never supply this value. */
  readonly tileFrameBudgetMs?: number
  /** Refresh rate (Hz) of the display owning the editor window, from trusted
   * host configuration. Bounded decimals such as 59.94 or 119.88 Hz are
   * accepted; absent keeps the 16 ms product default. */
  readonly displayFrequencyHz?: number
  /** Host push when the window moves to another display or a display's
   * metrics change; the preload forwards only validated decimals 1..1000 with
   * at most 3 decimal places, or undefined. */
  onDisplayFrequency?(callback: (hz?: number) => void): () => void
  /** Launch budget for the first GPU program set of a canvas. Absent keeps the
   * ordinary preview silence bound. It is not part of the execution policy. */
  readonly gpuColdStartFallbackMs?: number
  /** Launch bound for a worker that is still building the first GPU programs of
   * a canvas: it may keep its GPU attempt this long. Absent keeps the launch
   * budget as the only bound. It is not part of the execution policy. */
  readonly gpuColdStartHoldMs?: number
  /** Launch policy for the first GPU program set of a canvas: an application
   * surface shows its exact CPU picture meanwhile and the GPU takes over when
   * its first frame is ready. It is not part of the execution policy. */
  readonly gpuColdStartReference?: boolean
  /** Launch policy for Windows HLSL/DXC cold-start shader specialization,
   * loop-compacted sampling and post-first-frame display upgrades. */
  readonly gpuColdStartPrograms?: boolean
  /** Host-owned aggregate renderer-memory pressure. Levels only, never byte
   * detail or process identifiers. Absent on the web and in tests. */
  readonly memory?: {
    onPressure(callback: (value: { level: 'elevated' | 'over' }) => void): () => void
  }
  readonly nativeRender?: NativeRenderBridgeApi
  /** Desktop motion encode. Absent on the web. Never includes a filesystem path. */
  readonly videoEncode?: VideoEncodeBridge
  nativeRenderStats?(): Promise<string | null>
  reclaimMemory?(): Promise<{ status: 'ok' | 'skipped'; reason?: string; clearedAt?: number }>
  /** Shows the local document library in the OS file manager. No path is returned. */
  revealWorkspaceLibrary?(request?: { id?: string }): Promise<DesktopResult>
  listCatalog(): Promise<DesktopResult<{ projects: CatalogProject[]; directories: CatalogDirectory[]; files: CatalogFile[] }>>
  selectCatalogDirectory(): Promise<DesktopResult<{ project: CatalogProject; directory: CatalogDirectory }>>
  scanCatalogDirectory(request: { directoryHandle: string }): Promise<DesktopResult<{ directoryId: string; files: CatalogFile[]; truncated: boolean }>>
  openCatalogFile(request: { directoryHandle: string; fileId: string }): Promise<DesktopResult<DesktopFile>>
  openPendingDocument?(): Promise<DesktopResult<DesktopPendingResult>>
  openPendingImport?(): Promise<DesktopResult<({ kind: 'import'; displayName: string; bytes: Uint8Array } | { kind: 'large'; displayName: string; large: DesktopResult<LargeDocumentStatus> }) & { pendingCount?: number }>>
  openDocument(): Promise<DesktopResult<DesktopFile>>
  openFileDialog?(): Promise<DesktopResult<DesktopOpenDialogResult>>
  /** Host-owned picker for inserting images (#3412). Bytes only; no paths. */
  pickImageFiles?(): Promise<DesktopResult<DesktopPickFilesResult>>
  /** Host-owned picker for importing TTF / OTF / TTC font files (#3430). Bytes only; no paths. */
  pickFontFiles?(): Promise<DesktopResult<DesktopPickFilesResult>>
  /** Generic bounded host picker replacing renderer <input type="file"> surfaces (#5436). */
  pickFiles?(request?: DesktopPickFilesRequest): Promise<DesktopResult<DesktopPickFilesResult>>
  /** Reveal a host-picked file in Finder/Explorer using its opaque source/reveal token. */
  revealPickedFile?(request: string | { token: string }): Promise<DesktopResult>
  pickedFileExists?(request: { token: string }): Promise<DesktopResult<{ exists: boolean }>>
  openExternalLink?(request: { url: string }): Promise<DesktopResult<{ url: string }>>
  onSketchDownload?(callback: (receipt: {url:string; completed:boolean})=>void): () => void
  openPickedFile?(file: File): Promise<DesktopResult<DesktopFile>>
  inspectSketch?(): Promise<DesktopResult<import('./sketch-inspection').SketchInspection>>
  acceptDocument(request: { handle: string }): Promise<DesktopResult>
  reloadDocument?(request: { handle: string }): Promise<DesktopResult<DesktopFile>>
  releaseDocument?(request: { handle: string; forget?: boolean }): Promise<DesktopResult>
  onFileAccess?(callback: (access: FileAccessNotice) => void): () => void
  onFileDialogState?(callback: (state: { active: boolean }) => void): () => void
  saveDocument(request: {
    handle?: string
    documentJson: string
    saveAs?: boolean
    /** Current document title for the host Save As / Export copy dialog (#3410). */
    documentName?: string
  }): Promise<DesktopResult<DesktopFile>>
  saveDocumentDeflate?(request: {
    handle?: string
    documentDeflate: Uint8Array
    saveAs?: boolean
    documentName?: string
  }): Promise<DesktopResult<DesktopFile>>
  /** Writes one validated panel export. The host chooses the dialog and extension. */
  exportProductFile?(request: {
    kind: 'fd' | 'html-zip' | 'tailwind-zip' | 'assets-zip' | 'pdf' | 'motion-gif' | 'motion-apng' | 'motion-svg' | 'motion-png-zip' | 'motion-mp4' | 'motion-webm' | 'motion-css' | 'motion-lottie'
    filename: string
    bytes: Uint8Array
  }): Promise<DesktopResult<{ displayName: string }>>
  /** Saves one new folder of frame PDFs inside a native directory selection. */
  exportPdfSet?(request: {
    filename: string
    files: Array<{ filename: string; bytes: Uint8Array }>
  }): Promise<DesktopResult<{ displayName: string }>>
  /** Save a validated asset bundle to a host-selected location. */
  exportAssetFolder?(request: { filename: string; bytes: Uint8Array }): Promise<DesktopResult<{ displayName: string }>>
  /** Writes validated preset assets (including safe relative subdirectories) into one user-chosen folder. */
  exportAssetsDirectory?(request: {
    entries: { path: string; bytes: Uint8Array }[]
  }): Promise<DesktopResult<{ count: number; displayName: string }>>
  /** Single-file native Save dialog with host validation and atomic write. */
  saveExportFile?(request: {
    defaultName: string
    bytes: Uint8Array
    filters?: Array<{ name: string; extensions: string[] }>
  }): Promise<DesktopResult<{ saved: true; displayName: string; revealToken: string }>>
  /** Multi-asset native Folder export with strict filename validation and atomic writes. */
  saveExportFolder?(request: {
    files: Array<{ relativeName: string; bytes: Uint8Array }>
    title?: string
  }): Promise<DesktopResult<{ saved: true; count: number; directoryName: string; files: string[]; revealToken: string }>>
  /** Controlled Finder/external-app drag-out export via Electron webContents.startDrag. */
  startExportDrag?(request: {
    files: Array<{ filename: string; bytes: Uint8Array }>
    iconPng?: Uint8Array
  }): Promise<DesktopResult<{ fileCount: number; names: string[] }>>
  /** Reveals a recently exported file in Finder/Explorer using an opaque host token. */
  revealExport?(request: { token: string }): Promise<DesktopResult>
  readRecovery(): Promise<DesktopResult<{ documentJson: string; displayName: string; recoveryHandle: string }>>
  acceptRecovery(request: { recoveryHandle: string }): Promise<DesktopResult>
  writeRecovery(request: {
    documentJson: string
    displayName?: string
    handle?: string
    documentId?: string
  }): Promise<DesktopResult>
  writeRecoveryDeflate?(request: {
    documentDeflate: Uint8Array
    displayName?: string
    handle?: string
    documentId?: string
  }): Promise<DesktopResult>
  clearRecovery(request?: { recoveryHandle?: string; documentId?: string }): Promise<DesktopResult>
  setDirty(dirty: boolean): Promise<void>
  onCommand(callback: (command: DesktopCommand) => void): () => void
  onCloseRequested(callback: (request: { requestId: string; intent?: 'tab' }) => void): () => void
  onCloseCancelled?(callback: (request: { requestId: string }) => void): () => void
  acknowledgeClose?(notice: { requestId: string; state: 'awaiting-user' | 'saving' }): Promise<{ accepted: boolean }>
  respondToClose(response: { allow: boolean; requestId: string }): Promise<{ accepted: boolean }>
  onDeepLink?(callback: (link: { documentId: string; nodeId?: string; pageId?: string }) => void): () => void
}
declare global {
  interface Window {
    readonly coreDesktop?: DesktopBridge
  }
}
export function desktopBridge(): DesktopBridge | undefined {
  return typeof window !== 'undefined' && window.coreDesktop?.version === 1
    ? window.coreDesktop
    : undefined
}
