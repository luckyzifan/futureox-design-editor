import { recordLocalError } from './local-diagnostics'
import { assertDocumentJson } from './document-capacity'
import { hydrateDocumentValue, parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { truncateCodePoints } from './shared/encoding'
import { KERNEL_ERROR_CODES } from './kernel/error-codes'
import {
  ResidentDocumentEncoder,
  documentEncodedByteHint,
  hasMaterializedDocumentJson,
  materializeDocumentJson,
  sameDocumentText,
  type DocumentText,
} from './resident-document-encoder'
import { beginEditorAction } from './editor-action-route'
import { CanvasAction, ActionSource, ActionOutcome, ActionReason } from './canvas-action-diagnostics'
import { desktopPet } from './desktop-pet'
import { cancelPendingOperations, commitPendingEdits, hasPendingEdits, pendingOperationEpoch, subscribePendingEdits } from './pending-edits'
import type { Editor } from './engine'
import type { WorkspaceAutomationGuard } from './automation/workspace-bridge'
import { prepareDocument, prepareDocumentJson, prepareDocumentJsonInWorker, takePreparedDocument, forkPreparedDocument, ensurePreparedDocument, preparedDocumentAdoptionOwner, preparedDocumentEncoding, retainPreparedDocument, retainImmutableDocument, type PreparedDocument } from './prepared-document'
import { immutableDocument } from './immutable-document'
import { readDesktopWorkspacePreview, validStartupPreview, workspacePreviewHead, writeDesktopWorkspacePreview, type PreviewPixels, type StartupPreview, type WorkspacePreviewHead } from './startup-preview'
import { isEmptyWorkspaceSaveDelta, workspaceSaveDelta, recoveryDelta } from './workspace-save-delta'
import { documentStage, documentStageAsync, DocumentStage } from './document-lifecycle-diagnostics'
import { nativeDesignJson } from './native-design-json'
import { unwrapSourceError } from './source-error-text'
import { READONLY_HISTORY_MESSAGES, sourceReadonlyMessage } from './file-source-state'
import { interfacePreference } from './interface-preference'
import { blankForLocale, duplicateName, type DesignDocument } from './model'
import { consumeDocumentJsonSyntaxFailure } from './document-admission'
import { consumeDocumentPreparationSourceFailure } from './document-preparation-worker-client'
import { documentPreparationRuntime } from './document-preparation-identity'
import { reclaimIdleExports } from './kernel/memory-reclaim-bus'
import { ensureKernelLayoutEngine, kernelLayoutReady } from './kernel/picking'
import { BufferedAutosave } from './buffered-autosave'
import { currentAutoSaveEnabled, currentAutosaveIdleMs } from './saving-preferences'
import { WorkspacePager, type WorkspacePageEntry, type WorkspacePageText } from './workspace-pager'
import {
  WORKSPACE_CACHE_BYTES,
  WORKSPACE_CACHE_ENTRIES,
  WORKSPACE_PREVIEW_ENTRIES,
  WORKSPACE_SWAP_BYTES,
  WORKSPACE_SWAP_ENTRIES,
  buildWorkspacePageEntry,
} from './desktop-workspace-cache'
import type { DesktopBridge, DesktopDelegatedOpenResult, DesktopFile, DesktopOpenDialogFileResult, DesktopOpenDialogResult, DesktopResult, WindowSourceBinding, WindowSourceReference, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
import { MAX_WINDOW_MERGE_DOCUMENTS, normalizeWindowSourceBinding, type WorkspaceMergeDocument } from './window-transfer'
import { notifySaveChanged, runWindowClose, type WindowCloseHost } from './desktop-session-close'
import { attachPageHideListener, buildPersistedWorkspaceSession, prunePersistedWorkspaceTab, readPersistedWorkspaceSession, resolveRestorableWorkspaceTabs, WorkspaceSessionScopeResolver, writePersistedWorkspaceSession } from './workspace-session-restore'
import { LARGE_DOCUMENT_RECLAIM_BYTES, reclaimRendererIdleMemory } from './renderer-memory-reclaim'
import type { DesktopStatus, LeaveDecision, LeaveReason } from './desktop-session-state'
export { workspaceTabSwitchPlan, type DesktopStatus, type LeaveDecision, type LeaveReason } from './desktop-session-state'
const localizedSessionText = (zh: string, en: string) => interfacePreference.getSnapshot().locale === 'en' ? en : zh
type SessionEditor = Pick<Editor, 'state' | 'subscribe' | 'load' | 'notify'> & Partial<Pick<Editor, 'readOnly' | 'interactionActive' | 'sessionGeneration' | 'preservedViewSession' | 'requestInitialFit' | 'authoredDocument' | 'propertyPreviewActive' | 'settleOwnedPropertyPreview' | 'forgetSketchSmartLayoutPause' | 'forgetDocumentHistory' | 'forgetWorkspaceTabView' | 'flushCameraState' | 'seedRestoredTabSelection' | 'workspaceTabSnapshot' | 'setMutationRestriction' | 'reclaimInactiveTabHistories' | 'subscribeEdits'>>
// These backend responses prove this request was rejected, rather than leaving
// an uncertain write. INVALID_REQUEST validation precedes commit/transaction
// completion. A reported full disk, read-only/write failure, or failed upgrade
// rolled back. Timeout, transport loss and invalid acknowledgements stay pending.
const rejectedWorkspaceWrite = (result: DesktopResult<unknown>) => result.status !== 'ok' && result.status !== 'cancelled' &&
  (result.status === 'conflict' || ['INVALID_REQUEST', 'WORKSPACE_CONFLICT', 'WORKSPACE_LOCKED', 'WORKSPACE_MUTATION_CONFLICT', 'WORKSPACE_STORAGE_FULL', 'WORKSPACE_WRITE_FAILED', 'WORKSPACE_MIGRATION'].includes(result.code))
/** Disk acknowledgements are scoped to immutable snapshots, never to the latest edit. */
export type WorkspaceTab = { id: string; name: string; persisted: boolean; dirty?: boolean }
type WorkspaceText = WorkspacePageText
type WorkspaceCacheEntry = WorkspacePageEntry<ReturnType<typeof retainPreparedDocument>>
type TabRequest = { id: string; waiters: Array<(opened: boolean) => void> }
type OpeningProgress = { adopted: () => void; finish: (opened: boolean) => void }
type WorkspaceCopy = { document: DesignDocument; documentJson: string; mutationId: string }
export class DesktopSession {
  private readonly tabListeners = new Set<() => void>()
  private tabsValue: WorkspaceTab[] = []
  private readonly workspacePager = new WorkspacePager<ReturnType<typeof retainPreparedDocument>>({
    ramMaxEntries: WORKSPACE_CACHE_ENTRIES,
    ramMaxBytes: WORKSPACE_CACHE_BYTES,
    swapMaxEntries: WORKSPACE_SWAP_ENTRIES,
    swapMaxBytes: WORKSPACE_SWAP_BYTES,
  })
  private get workspaceCache(): ReadonlyMap<string, WorkspaceCacheEntry> {
    return this.workspacePager.ramEntries
  }
  private get workspaceCacheBytes(): number {
    return this.workspacePager.ramBytes
  }
  private readonly workspacePreviews = new Map<string, StartupPreview>()
  private readonly presentedWorkspaceRevisions = new Map<string, number>()
  private previewHead?: WorkspacePreviewHead
  private visitPreview?: { document: DesignDocument; pixels: StartupPreview }
  private tabRequest?: TabRequest
  private pendingTab?: TabRequest
  private tabRetry?: ReturnType<typeof setTimeout>
  private tabWaitAttempts = 0
  private tabWaitNotified = false
  subscribeTabs = (listener: () => void) => { this.tabListeners.add(listener); return () => { this.tabListeners.delete(listener) } }
  tabsSnapshot = () => this.tabsValue
  /** Switches tabs immediately, or queues one switch when a file operation still owns the editor. */
  requestWorkspaceTab(id: string) { if (this.disposed || this.closeSnapshot !== undefined || this.workspaceMergeHold) return Promise.resolve(false); const request = this.beginTabRequest(id); if (id === this.currentDocument.id) return Promise.resolve(true); if (this.active) { this.pendingTab = request; return Promise.resolve(false) } return this.openWorkspaceRequest(request) }
  /** Add a document from Home as an inactive tab without adopting it into the canvas. */
  addWorkspaceTab(id: string, name: string) { return this.addWorkspaceTabs([{ id, name }]) }
  addWorkspaceTabs(documents: Array<{ id: string; name: string; source?: WindowSourceBinding }>) {
    if (this.disposed || this.closeSnapshot !== undefined || this.workspaceMergeHold || !this.bridge.workspace) return false
    const incoming: Array<{ id: string; name: string; source?: WindowSourceBinding }> = []
    for (const document of documents) {
      if (!document || typeof document.id !== 'string' || !document.id || document.id === this.currentDocument.id || this.tabsValue.some(tab => tab.id === document.id) || incoming.some(item => item.id === document.id)) continue
      const label = typeof document.name === 'string' ? document.name.trim() : ''; if (!label) return false
      let source: WindowSourceBinding | undefined; if (document.source !== undefined) { source = normalizeWindowSourceBinding(document.source); if (!source) return false }
      incoming.push({ id: document.id, name: label.slice(0, 200), ...(source ? { source } : {}) })
    }
    if (!incoming.length) return true
    this.tabsValue = [...this.tabsValue, ...incoming.map(({ id, name }) => ({ id, name, persisted: true }))]
    for (const document of incoming) if (document.source) this.installTransferredSourceBinding(document.id, document.source)
    this.tabListeners.forEach(listener => listener()); return true
  }
  workspaceSourceForTransfer(id = this.currentDocument.id): WindowSourceReference | undefined { const binding = this.sourceBindings.get(id); return binding ? { handle: binding.handle, dirty: this.sourceDirtyDocuments.has(id), externalChanged: this.externalChangedDocuments.has(id) } : undefined }
  flushActiveWorkspaceForTransfer() { return this.run('save', () => this.flushWorkspace()) }
  /** Flush working copies for a window merge without writing any bound disk source. */
  async prepareWorkspaceMerge(): Promise<WorkspaceMergeDocument[] | false> {
    if (this.disposed || this.closeSnapshot !== undefined || this.active || this.workspaceMergeHold || !this.bridge.workspace || this.editor.interactionActive || this.editor.state.busy || !commitPendingEdits(this.editor)) return false
    const activeId = this.currentDocument.id, pristineBlank = this.isPristineBlank && !this.workspaceHeads.has(activeId)
    if (!pristineBlank && (!this.workspaceHeads.has(activeId) || this.dirty) && (this.active || this.disposed || !(await this.run('save', () => this.flushWorkspace())) || this.dirty || this.editor.interactionActive || hasPendingEdits(this.editor))) return false
    const documents: WorkspaceMergeDocument[] = []
    for (const tab of this.tabsValue) { if (tab.id === activeId && pristineBlank) continue; if (!tab.persisted) return false; const source = this.workspaceSourceForTransfer(tab.id); documents.push({ id: tab.id, name: tab.name.slice(0, 200), ...(source ? { source } : {}) }) }
    if (documents.length > MAX_WINDOW_MERGE_DOCUMENTS) return false
    this.workspaceMergeHold = { documents: documents.map(doc => ({ ...doc, ...(doc.source ? { source: { ...doc.source } } : {}) })) }
    this.editor.setMutationRestriction?.('窗口合并准备中，暂不可编辑', 'workspace-merge'); return documents
  }
  releaseWorkspaceMerge() { if (!this.workspaceMergeHold) return; this.workspaceMergeHold = undefined; this.editor.setMutationRestriction?.(undefined, 'workspace-merge'); this.publish() }
  finalizeWorkspaceMerge() { if (!this.workspaceMergeHold) return false; const held = this.workspaceMergeHold.documents, ok = !this.disposed && this.closeSnapshot === undefined && !this.editor.interactionActive && !this.editor.state.busy && !hasPendingEdits(this.editor) && !this.dirty && held.every(doc => { const tab = this.tabsValue.find(item => item.id === doc.id); return !!tab && tab.name === doc.name && tab.persisted }); if (!ok) this.releaseWorkspaceMerge(); return ok }
  // A tab that leaves the workspace is no longer an open tab; its reopened
  // view comes from persisted cameraState only when rememberViewport is on.
  // Switching between open tabs is unaffected.
  private forgetTabView(id: string) { this.editor.forgetWorkspaceTabView?.(id) }
  async closeWorkspaceTab(id: string, options?: { transferred?: boolean }) {
    if (this.workspaceMergeHold) return false
    let discardDraft = false
    if (!options?.transferred && id !== this.currentDocument.id && this.tabNeedsConfirmation(id)) {
      if (this.active || this.closeSnapshot !== undefined) return false
      const targetTab = this.tabsValue.find(t => t.id === id)
      const decision = await this.promptLeave('tab', targetTab?.name)
      if (decision === 'cancel') return false
      if (decision === 'save') {
        const saved = await this.run('save', () => this.saveInactiveWorkspaceTab(id))
        if (!saved) return false
      } else if (this.localDrafts.has(id) || this.sourceBindings.has(id)) {
        const discarded = await this.run('close', () => this.discardLocalDraft(id))
        if (!discarded) return false
      }
      if (this.tabRequest?.id === id) this.cancelTabRequest()
      this.forgetDocumentState(id)
      this.publish()
      return true
    }
    if (id === this.currentDocument.id) {
      // Closing the visible tab may drop edits that exist only on the canvas
      // (not yet in the source file) or a draft that was never explicitly saved.
      if (!options?.transferred && this.leaveNeedsConfirmation('tab')) {
        if (this.active || this.closeSnapshot !== undefined) return false
        const confirmedSnapshot = this.generation
        const decision = await this.promptLeave('tab', this.currentDocument.name)
        if (decision === 'cancel') return false
        if (this.disposed || this.generation !== confirmedSnapshot) {
          this.editor.notify('确认期间设计有新修改，已保留当前画布；请重试', { key: 'confirmChanged' })
          return false
        }
        if (decision === 'save') {
          if (!(await this.save()) || this.dirty || this.sourceDirty) return false
          this.localDrafts.delete(id)
        } else {
          discardDraft = this.localDrafts.has(id) || this.sourceBindings.has(id)
          // Suppress the navigation flush and a second prompt: the user already
          // chose not to keep this canvas.
          this.closeDiscardId = id
        }
      }
      if (options?.transferred) this.closeDiscardId = id
      const next = this.tabsValue.find(t => t.id !== id && t.persisted)
      let navigated = false
      try {
        const p = interfacePreference.getSnapshot(); navigated = await (next ? this.openWorkspace(next.id) : this.replace(blankForLocale(p.locale, undefined, p.uiMode === 'sketch' ? p.sketchNewDocumentColorProfile : undefined)))
      } finally { this.closeDiscardId = undefined }
      if (!navigated) return false
      if (discardDraft && !(await this.discardLocalDraft(id))) return false
    }
    if (this.tabRequest?.id === id) this.cancelTabRequest()
    this.forgetDocumentState(id)
    this.publish()
    return true
  }
  private forgetDocumentState(id: string, releaseBinding = true) {
    if (this.workspacePending?.id === id) this.workspacePending = undefined
    if (this.workspaceDeltaPending?.document.id === id) this.workspaceDeltaPending = undefined
    if (this.tabRequest?.id === id) this.cancelTabRequest()
    this.forgetWorkspaceSnapshot(id)
    this.workspaceHeads.delete(id)
    if (this.workspaceDeltaBase?.document.id === id) this.workspaceDeltaBase = undefined
    this.workspacePreviews.delete(id)
    this.presentedWorkspaceRevisions.delete(id)
    if (id !== this.currentDocument.id) this.editor.forgetSketchSmartLayoutPause?.(id)
    this.editor.forgetDocumentHistory?.(id)
    this.forgetTabView(id)
    if (this.supportsWorkspace && this.canOpenWindow) prunePersistedWorkspaceTab(id, this.sessionScope.current)
    if (releaseBinding) this.releaseSourceBinding(id)
    else this.sourceBindings.delete(id)
    this.sourceSavedGeneration.delete(id)
    this.sourceSavedText.delete(id)
    this.sourceDirtyDocuments.delete(id)
    this.externalChangedDocuments.delete(id)
    this.editedDocuments.delete(id)
    this.localDrafts.delete(id)
    this.tabsValue = this.tabsValue.filter(t => t.id !== id)
    this.tabListeners.forEach(listener => listener())
  }
  private readonly workspaceHeads = new Map<string, number>()
  // Source file bindings survive tab switches for this app session. The host
  // resolves the path; the renderer only remembers which document it adopted.
  private readonly sourceBindings = new Map<string, { displayName: string; handle: string; sourceKey?: string }>()
  private readonly sourceReadonly = new Map<string, string>()
  private readonly sourceSavedGeneration = new Map<string, number>()
  // Content-based disk dirtiness per document. It survives tab switches and
  // version recovery; only an acknowledged source write or verified undo to
  // the saved bytes clears it.
  private readonly sourceDirtyDocuments = new Set<string>()
  private readonly externalChangedDocuments = new Set<string>()
  private readonly editedDocuments = new Set<string>()
  private readonly sourceSavedText = new Map<string, DocumentText>()
  // Documents created as a pristine blank in this session. Closing one asks
  // whether to keep it instead of silently leaving an autosaved draft behind.
  private readonly localDrafts = new Set<string>()
  private readonly discardedDrafts = new Set<string>()
  consumeDiscardedLocalDraft(id: string) { return this.discardedDrafts.delete(id) }
  private noteDiscardedLocalDraft(id: string) {
    this.discardedDrafts.delete(id)
    this.discardedDrafts.add(id)
    while (this.discardedDrafts.size > 32) {
      const oldest = this.discardedDrafts.values().next().value
      if (oldest === undefined) break
      this.discardedDrafts.delete(oldest)
    }
  }
  private closeDiscardId?: string; private workspaceMergeHold?: { documents: WorkspaceMergeDocument[] }; private unavailableTabId?: string
  canOpenWindow = true
  private leaveTargetName?: string; private leaveTargetRevision?: number
  get pendingLeaveDocumentName() { return this.leaveTargetName }
  get pendingLeaveTargetRevision() { return this.leaveTargetRevision }
  get pendingLeaveRevision() { return this.leaveTargetRevision }
  private async promptLeave(reason: LeaveReason, targetName?: string, targetRevision?: number): Promise<LeaveDecision> { this.leaveTargetName = targetName; this.leaveTargetRevision = targetRevision; try { return await this.confirmLeave(reason) } finally { this.leaveTargetName = undefined; this.leaveTargetRevision = undefined } }
  private forgetHandle(handle?: string) {
    if (handle) void this.bridge.releaseDocument?.({ handle, forget: true }).catch(() => undefined)
  }
  private releaseSourceBinding(id: string, keepHandle?: string) {
    const previous = this.sourceBindings.get(id)
    if (!keepHandle) {
      this.sourceBindings.delete(id)
      this.sourceReadonly.delete(id)
    }
    if (previous && previous.handle !== keepHandle) this.forgetHandle(previous.handle)
  }
  private applyReadonly(id: string, message: string | undefined) {
    if (message) this.sourceReadonly.set(id, message); else this.sourceReadonly.delete(id); if (id === this.currentDocument.id) { this.fileReadonly = !!message; this.editor.setMutationRestriction?.(message, 'file-readonly') }
  }
  private historyWriteBlockCode(id = this.currentDocument.id): 'READ_ONLY' | 'WORKSPACE_LOCKED' | 'EDITOR_READ_ONLY' | undefined {
    if (this.sourceReadonly.has(id) || (id === this.currentDocument.id && this.fileReadonly)) return 'READ_ONLY'
    if (id === this.currentDocument.id && !this.portableFile && (this.workspaceWritable === false || this.workspaceWriteBlocked)) return 'WORKSPACE_LOCKED'
    if (this.editor.readOnly) return 'EDITOR_READ_ONLY'
    return undefined
  }
  isReadOnlyDocument(id = this.currentDocument.id) {
    return this.sourceReadonly.has(id)
      || (id === this.currentDocument.id && this.fileReadonly)
      || (id === this.currentDocument.id && !this.portableFile && this.workspaceWritable === false)
      || Boolean(this.editor.readOnly)
  }
  private rejectReadOnly(id: string, message: string) {
    const code = this.historyWriteBlockCode(id)
    if (!code) return false
    this.failed({ status: 'error', code, message })
    return true
  }
  private bindSource(id: string, handle: string, displayName: string, sourceKey: string | undefined, readonlyMessage: string | undefined, generation: number, savedText: DocumentText) {
    this.releaseSourceBinding(id, handle)
    this.sourceBindings.set(id, { handle, displayName, ...(sourceKey ? { sourceKey } : {}) })
    this.applyReadonly(id, readonlyMessage)
    this.sourceSavedGeneration.set(id, generation)
    this.sourceDirtyDocuments.delete(id); this.externalChangedDocuments.delete(id); this.editedDocuments.delete(id)
    this.sourceSavedText.set(id, savedText)
  }
  private installTransferredSourceBinding(id: string, source: WindowSourceBinding) { const binding = normalizeWindowSourceBinding(source); if (!binding) return false; this.sourceBindings.set(id, { handle: binding.handle, displayName: binding.displayName, ...(binding.sourceKey ? { sourceKey: binding.sourceKey } : {}) }); this.applyReadonly(id, sourceReadonlyMessage(binding.readonly, binding.externalLock)); if (binding.dirty) this.sourceDirtyDocuments.add(id); else this.sourceDirtyDocuments.delete(id); if (binding.externalChanged) this.externalChangedDocuments.add(id); else this.externalChangedDocuments.delete(id); if (id === this.currentDocument.id) this.externalChange = !!binding.externalChanged; return true }
  hasPendingWorkspaceTab(id: string) { return this.pendingTab?.id === id }
  consumeUnavailableWorkspaceTab(id: string) { if (this.unavailableTabId !== id) return false; this.unavailableTabId = undefined; return true }
  private async focusSourceTab(id: string) {
    const store = this.bridge.workspace
    if (id === this.currentDocument.id) return true
    if (!store) return false
    const result = await store.open({ id })
    if (result.status !== 'ok') return result.status === 'cancelled' ? false : this.failed(result)
    const document = await this.parse(result.documentJson)
    this.assertWorkspace(document, result, id)
    return this.adoptWorkspace(document, result, false, false)
  }
  isWorkspacePersisted(id = this.currentDocument.id) { return this.workspaceHeads.has(id) }
  async ensureCurrentWorkspacePersisted(): Promise<boolean> {
    if (this.workspaceHeads.has(this.currentDocument.id)) return true
    if (!this.bridge.workspace || this.portableFile || this.active || this.disposed) return false
    await this.updateRecovery()
    return this.workspaceHeads.has(this.currentDocument.id)
  }
  private async saveInactiveWorkspaceTab(id: string): Promise<boolean> {
    const store = this.bridge.workspace
    if (!store) return false
    const head = await store.open({ id })
    if (head.status !== 'ok') return head.status === 'cancelled' ? false : this.failed(head)
    const binding = this.sourceBindings.get(id)
    if (binding) {
      const source = this.bridge.source
      if (!source?.save) return false
      const readonlyMessage = this.sourceReadonly.get(id); if (readonlyMessage) { this.editor.notify(readonlyMessage, { key: 'saveBlockedReadonlyFile' }); return false }
      if (this.externalChangedDocuments.has(id)) { this.editor.notify('磁盘文件已变更。请重新加载，或另存为副本。', { key: 'diskFileChanged' }); return false }
      const documentJson = nativeDesignJson(head.documentJson)
      const saved = await source.save({ handle: binding.handle, documentJson })
      if (saved.status === 'cancelled') return false
      if (saved.status !== 'ok') return this.failed(saved)
      this.sourceSavedText.set(id, { json: documentJson })
      if (saved.displayName) binding.displayName = saved.displayName
      this.sourceDirtyDocuments.delete(id)
      this.externalChangedDocuments.delete(id)
      this.editedDocuments.delete(id)
      this.localDrafts.delete(id)
      this.editor.notify(saved.warning
        ? `设计已写入磁盘文件，但持久化确认有警告：${saved.warning}`
        : '已保存到磁盘文件')
      return true
    }
    this.localDrafts.delete(id)
    this.editedDocuments.delete(id)
    this.editor.notify('已保存到本机文档库', { key: 'librarySaved' })
    return true
  }
  private workspacePending?: { documentJson: string; encoding: DocumentText; committedDocument?: DesignDocument; expectedRevision: number | null; mutationId: string; generation: number; id: string }
  private workspaceDeltaPending?: { request: Parameters<NonNullable<WorkspaceBridge['commitDelta']>>[0]; document: DesignDocument; generation: number }
  private workspaceDeltaBase?: { document: DesignDocument; revision: number }
  private workspaceCopyPending?: WorkspaceCopy
  get supportsWorkspace() { return !!this.bridge.workspace }
  get activeDocumentId() { return this.currentDocument.id }

  listWorkspace(includeDeleted = false, limit?: number, cursor?: { updatedAt: number; id: string }, deletedOnly = false) {
    if (!this.bridge.workspace) throw new Error('本机文档库不可用')
    return this.bridge.workspace.list({ includeDeleted, ...(limit === undefined ? {} : { limit }), ...(cursor ? { beforeUpdatedAt: cursor.updatedAt, beforeId: cursor.id } : {}), ...(deletedOnly ? { deletedOnly } : {}) })
  }
  listRevisions(id: string, beforeRevision?: number, milestonesOnly?: boolean) {
    if (!this.bridge.workspace) throw new Error('本机文档库不可用')
    return this.bridge.workspace.revisions(milestonesOnly ? { id, beforeRevision, milestonesOnly: true } : { id, beforeRevision })
  }
  async trashWorkspace(document: Pick<WorkspaceDocument, 'id' | 'revision'>, deleted = true) {
    const trace = beginEditorAction(this.editor, CanvasAction.delete, ActionSource.menu, deleted ? 330 : 331)
    try {
    const store = this.bridge.workspace
    if (!store) throw new Error('本机文档库不可用')
    const id = document.id
    if (id === this.currentDocument.id) throw new Error(localizedSessionText('请先打开其他设计，再移入回收站', 'Open or switch to another design before moving this one to the trash'))
    if (deleted && this.tabsValue.some(tab => tab.id === id)) throw new Error(localizedSessionText('该设计已在标签页中打开，请先关闭标签页后再移入回收站', 'This design is open in a tab. Close the tab before moving it to the trash'))
    const expectedRevision = Math.max(document.revision, this.workspaceHeads.get(id) ?? 0)
    const result = await store.trash({ id, expectedRevision, mutationId: crypto.randomUUID(), deleted })
    if (result.status === 'ok' && deleted) {
      this.forgetDocumentState(id)
      this.publish()
    }
    trace.result(result.status === 'ok' ? ActionOutcome.observed : result.status === 'cancelled' ? ActionOutcome.cancelled : ActionOutcome.rejected, result.status === 'ok' ? ActionReason.none : ActionReason.validation)
    return result
    } catch (error) { trace.result(ActionOutcome.rejected, ActionReason.validation); throw error }
    finally { trace.finish() }
  }
  /** Permanently delete one trashed document after the Home confirmation. */
  async purgeWorkspaceFile(document: Pick<WorkspaceDocument, 'id' | 'revision'>) {
    const trace = beginEditorAction(this.editor, CanvasAction.delete, ActionSource.menu, 332)
    try {
      const store = this.bridge.workspace
      if (!store?.purge) throw new Error('本机文档库不支持永久删除')
      if (document.id === this.currentDocument.id) throw new Error(localizedSessionText('请先打开其他设计，再永久删除', 'Open or switch to another design before deleting this one permanently'))
      if (this.tabsValue.some(tab => tab.id === document.id)) throw new Error(localizedSessionText('该设计已在标签页中打开，请先关闭标签页再永久删除', 'Close the open tab before deleting this design permanently'))
      const result = await store.purge({
        id: document.id, expectedRevision: document.revision, mutationId: crypto.randomUUID(),
      })
      if (result.status === 'ok') this.forgetDocumentState(document.id)
      trace.result(result.status === 'ok' ? ActionOutcome.observed : result.status === 'cancelled' ? ActionOutcome.cancelled : ActionOutcome.rejected, result.status === 'ok' ? ActionReason.none : ActionReason.validation)
      return result
    } catch (error) {
      trace.result(ActionOutcome.rejected, ActionReason.validation)
      throw error
    } finally { trace.finish() }
  }
  /** Permanently delete every trashed document; the host also VACUUMs SQLite. */
  async emptyWorkspaceTrash(): Promise<{ purged: number; reclaimedBytes: number; warning?: string }> {
    const trace = beginEditorAction(this.editor, CanvasAction.delete, ActionSource.menu, 333)
    try {
      const store = this.bridge.workspace
      if (!store?.emptyTrash) throw new Error(localizedSessionText('本机文档库不支持清空回收站', 'This local library does not support emptying the trash'))
      const result = await store.emptyTrash()
      if (result.status !== 'ok') {
        trace.result(result.status === 'cancelled' ? ActionOutcome.cancelled : ActionOutcome.rejected, ActionReason.validation)
        if (result.status === 'cancelled') return { purged: 0, reclaimedBytes: 0 }
        throw new Error(result.message)
      }
      for (const document of result.documents) this.forgetDocumentState(document.id)
      trace.result(ActionOutcome.observed, ActionReason.none)
      return { purged: result.documents.length, reclaimedBytes: result.reclaimedBytes ?? 0, ...(result.warning ? { warning: result.warning } : {}) }
    } catch (error) {
      trace.result(ActionOutcome.rejected, ActionReason.validation)
      throw error
    } finally { trace.finish() }
  }
  /** Home-level metadata write on a document that is not open in the editor.
   * Reads the fresh head, re-encodes through the same codec path as Save, and
   * commits against that head revision; it never adopts or leaves the current
   * editor document. Returns false only on a cancelled workspace write. */
  async renameWorkspaceFile(id: string, name: string): Promise<boolean> {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('名称不能为空')
    if (id === this.currentDocument.id) throw new Error('当前打开的设计请用编辑器标题重命名')
    if (this.tabsValue.some(tab => tab.id === id)) throw new Error('该设计已在标签页中打开，请先关闭标签页后再重命名')
    const store = this.bridge.workspace
    if (!store) throw new Error('本机文档库不可用')
    return this.runHomeWrite(async () => {
      const head = await store.open({ id })
      if (head.status !== 'ok') { if (head.status === 'cancelled') return false; throw new Error(head.message) }
      if (head.deleted || head.id !== id) throw new Error('本机文档响应无效')
      const json = nativeDesignJson(head.documentJson)
      assertDocumentJson(json)
      const document: DesignDocument = parseDocumentJson(json)
      if (document.id !== id) throw new Error('本机文档响应无效')
      if (document.name === trimmed) return true
      const encoded = await this.encode({ ...document, name: truncateCodePoints(trimmed, 200) })
      const result = await store.commit({ documentJson: encoded, expectedRevision: head.revision, mutationId: crypto.randomUUID() })
      if (result.status !== 'ok') { if (result.status === 'cancelled') return false; throw new Error(result.message) }
      this.workspaceHeads.set(result.id, result.revision)
      const nextName = truncateCodePoints(trimmed, 200)
      const tabs = this.tabsValue.map(tab => tab.id === id ? { ...tab, name: nextName } : tab)
      if (tabs.some((tab, index) => tab !== this.tabsValue[index])) {
        this.tabsValue = tabs
        this.tabListeners.forEach(listener => listener())
      }
      return true
    })
  }
  /** Home-level duplicate: fresh head read, new id and copy-suffixed name, commit with a
   * null expected revision so SQLite creates the row. The open dirty document
   * syncs only its local SQLite working copy; a bound external .fd is never
   * written, so read-only or externally changed sources still duplicate. */
  async duplicateWorkspaceFile(id: string): Promise<boolean> {
    const store = this.bridge.workspace
    if (!store) throw new Error('本机文档库不可用')
    return this.runHomeWrite(async () => {
      if (id === this.currentDocument.id && (this.dirty || hasPendingEdits(this.editor))) {
        if (!commitPendingEdits(this.editor) || !(await this.flushWorkspace()) || this.dirty) {
          if (this.conflict && this.error) throw new Error(this.error)
          return false
        }
      }
      const head = await store.open({ id })
      if (head.status !== 'ok') { if (head.status === 'cancelled') return false; throw new Error(head.message) }
      if (head.deleted || head.id !== id) throw new Error('本机文档响应无效')
      const json = nativeDesignJson(head.documentJson)
      assertDocumentJson(json)
      const document: DesignDocument = parseDocumentJson(json)
      if (document.id !== id) throw new Error('本机文档响应无效')
      const copy: DesignDocument = { ...document, id: crypto.randomUUID(), name: duplicateName(document.name, interfacePreference.getSnapshot().locale) }
      const encoded = await this.encode(copy)
      const result = await store.commit({ documentJson: encoded, expectedRevision: null, mutationId: crypto.randomUUID() })
      if (result.status !== 'ok') { if (result.status === 'cancelled') return false; throw new Error(result.message) }
      this.workspaceHeads.set(result.id, result.revision)
      return true
    })
  }
  /** Read a saved head without adopting it or marking the session busy.
   * Home thumbnails use this; a busy save or close returns nothing. */
  async peekWorkspaceDocument(id: string): Promise<{ document: DesignDocument; revision: number } | undefined> {
    const store = this.bridge.workspace
    if (!store || this.active || this.disposed || this.closeSnapshot !== undefined) return
    const head = await store.open({ id })
    if (this.active || this.disposed || head.status !== 'ok' || head.deleted || head.id !== id || head.documentJson === undefined) return
    try {
      const json = nativeDesignJson(head.documentJson)
      assertDocumentJson(json)
      const document: DesignDocument = parseDocumentJson(json)
      if (document.id !== id) return
      return { document, revision: head.revision }
    } catch {
      return
    }
  }
  openWorkspace(id: string) {
    if (this.disposed || this.closeSnapshot !== undefined || this.active) return Promise.resolve(false)
    return this.openWorkspaceRequest(this.beginTabRequest(id))
  }
  /** Opens a workspace document and awaits any queued BUSY/session retry so
   * modal Home callers do not mistake a deferred tab wait for cancellation. */
  async openWorkspaceAndWait(id: string): Promise<boolean> {
    if (this.disposed || this.closeSnapshot !== undefined) return false
    if (this.active) {
      const request = this.beginTabRequest(id)
      if (id === this.currentDocument.id) return true
      this.pendingTab = request
      if (!this.tabWaitNotified) { this.tabWaitNotified = true; this.editor.notify(this.tabMessage('waiting')) }
      return new Promise<boolean>(resolve => { request.waiters.push(resolve) })
    }
    const request = this.beginTabRequest(id)
    const waiter = new Promise<boolean>(resolve => { request.waiters.push(resolve) })
    const immediate = await this.openWorkspaceRequest(request)
    if (immediate || this.pendingTab !== request) {
      this.settleTabRequest(request, immediate)
      return immediate
    }
    return waiter
  }
  private hasWorkspaceFrame(id: string, revision = this.workspaceHeads.get(id)) {
    return revision !== undefined && this.presentedWorkspaceRevisions.get(id) === revision
  }
  workspaceFramePending(document: DesignDocument) {
    return document === this.currentDocument && !this.dirty && this.workspaceHeads.has(document.id) && !this.hasWorkspaceFrame(document.id)
  }
  markWorkspaceFrame(document: DesignDocument) {
    const revision = this.workspaceHeads.get(document.id)
    if (document === this.currentDocument && revision !== undefined && !this.dirty)
      this.presentedWorkspaceRevisions.set(document.id, revision)
  }
  private runOpening<T>(operation: 'open' | 'recover', action: (begin: () => OpeningProgress | undefined) => Promise<T>) {
    return this.run(operation, async () => {
      reclaimIdleExports(this.editor) // The host can return the entire document before parse() learns its size.
      let progress: OpeningProgress | undefined, opened = false
      try {
        const result = await action(() => progress ??= this.beginOpening?.())
        opened = !!result
        return result
      } finally { progress?.finish(opened) }
    }, !!this.beginOpening)
  }
  private openWorkspaceRequest(request: TabRequest) {
    return this.runOpening('open', async begin => {
      const store = this.bridge.workspace
      if (!store || this.tabRequest !== request) return false
      const approved = await documentStageAsync(DocumentStage.leave, () => this.leave('open'))
      if (this.tabRequest !== request || !this.authorized(approved)) return false
      let progress = this.hasWorkspaceFrame(request.id) ? undefined : begin()
      const finishAdoption = (opened: boolean) => {
        if (opened) progress?.adopted()
        return opened
      }
      // Flush the outgoing head before opening the target. This also covers
      // reopening the very document whose revision the flush just advanced.
      const cached = this.compatibleCache(request.id)
      const warm = store.openCurrent && cached && /^[0-9a-f]{64}$/.test(cached.hash) ? cached : undefined
      let result = await documentStageAsync(DocumentStage.read, () => warm
        ? store.openCurrent!({ id: request.id, revision: warm.revision, hash: warm.hash }) : store.open({ id: request.id }))
      if (this.tabRequest !== request || !this.authorized(approved)) return false
      if (result.status !== 'ok') {
        if (result.status === 'cancelled') return false
        if (result.code === 'WORKSPACE_NOT_FOUND') this.unavailableTabId = request.id
        return this.workspaceReadBusy(result) ? finishAdoption(await this.openCachedWorkspace(request, approved)) : this.failed(result)
      }
      // A newer revision can arrive through another window even for an open tab.
      if (!this.hasWorkspaceFrame(request.id, result.revision)) progress ??= begin()
      let documentJson = result.documentJson
      let confirmed = documentJson === undefined ? warm : undefined
      let document: PreparedDocument | undefined
      let diskPreview: StartupPreview | undefined
      if (documentJson === undefined) {
        if (!confirmed || result.id !== request.id || result.revision !== confirmed.revision || result.hash !== confirmed.hash ||
            result.name !== confirmed.name || result.deleted) throw Error('本机快照校验回执无效')
        if (confirmed.prepared) {
          const cachedJson = confirmed.prepared.validatedJson ?? ''
          return finishAdoption(this.adoptWorkspace(confirmed.prepared.restore(), { ...result, documentJson: cachedJson }, false, true, true, confirmed.snapshot, true))
        }
        try {
          documentJson = await materializeDocumentJson(await confirmed.snapshot.read())
          if (this.tabRequest !== request || !this.authorized(approved)) return false
          ;[document, diskPreview] = await Promise.all([
            this.parse(documentJson, result),
            this.workspacePreviews.get(result.id)?.revision === result.revision ? undefined : readDesktopWorkspacePreview(result),
          ])
          this.assertWorkspace(document, result, request.id)
        } catch (error) {
          // Only a confirmed local cache may be discarded. The host remains authoritative.
          if (this.tabRequest !== request || !this.authorized(approved)) return false
          recordLocalError('desktop', error)
          this.forgetWorkspaceSnapshot(request.id)
          const fallback = await documentStageAsync(DocumentStage.read, () => store.open({ id: request.id }))
          if (this.tabRequest !== request || !this.authorized(approved)) return false
          if (fallback.status !== 'ok') {
            if (fallback.status === 'cancelled') return false
            if (fallback.code === 'WORKSPACE_NOT_FOUND') this.unavailableTabId = request.id
            return this.workspaceReadBusy(fallback) ? this.armTabWait(request) : this.failed(fallback)
          }
          if (fallback.revision < confirmed.revision || (fallback.revision === confirmed.revision &&
              (fallback.hash !== confirmed.hash || fallback.name !== confirmed.name))) throw Error('本机快照校验回执无效')
          result = fallback
          documentJson = fallback.documentJson
          confirmed = undefined
          document = undefined
          diskPreview = undefined
        }
      }
      if (!document) {
        ;[document, diskPreview] = await Promise.all([
          this.parse(documentJson ?? '', result),
          this.workspacePreviews.get(result.id)?.revision === result.revision ? undefined : readDesktopWorkspacePreview(result),
        ])
        this.assertWorkspace(document, result, request.id)
      }
      if (this.tabRequest !== request || !this.authorized(approved)) return false
      if (diskPreview) this.rememberWorkspacePreview(diskPreview)
      // Retain a cached swap snapshot only when it certifies this same revision.
      const retained = confirmed && result.revision === confirmed.revision ? confirmed.snapshot : undefined
      return finishAdoption(this.adoptWorkspace(document, { ...result, documentJson: documentJson ?? '' }, false, true, true, retained))
    }).then(opened => {
      if (this.pendingTab !== request) this.settleTabRequest(request, Boolean(opened))
      return opened
    })
  }
  clearHistoryConflict() {
    if (this.operation !== 'idle' || !this.conflict || this.conflictSource !== 'workspace') return
    this.error = undefined; this.conflict = false; this.conflictSource = undefined
    if (this.workspaceWritable !== false) this.workspaceWriteBlocked = false
    this.publish()
  }
  restoreWorkspace(id: string, revision: number, expectedRevision: number): Promise<false | { document: DesignDocument; revision: number }> {
    if (this.rejectReadOnly(id, READONLY_HISTORY_MESSAGES.restore)) return Promise.resolve(false)
    return this.runOpening('open', async begin => {
      const workspace = this.bridge.workspace
      if (!workspace) return false
      // A newer save since the history list was viewed must not silently widen
      // the user's restore authorization. A Save choice below may advance it.
      if (expectedRevision > 0 && (this.workspaceHeads.get(id) || 0) > expectedRevision)
        return this.failed({ status: 'conflict', code: 'WORKSPACE_CONFLICT', message: localizedSessionText('历史列表已过期，请刷新后再恢复；当前画布已保留', 'The history list is stale. Refresh before restoring; the current canvas was kept.') })
      let fence = this.generation
      if (id === this.currentDocument.id) {
        if (this.editor.settleOwnedPropertyPreview?.('navigation') === false) return false
        if (this.editor.interactionActive) {
          this.failed({ status: 'error', code: 'RENDERER_ERROR', message: '请先完成拖动，或按 Esc 取消后切换文档' })
          return false
        }
        if (!commitPendingEdits(this.editor)) return false
        await this.reconcileBaseline()
        if (this.disposed || id !== this.currentDocument.id) return false
        fence = this.generation
        if (this.dirty || this.sourceDirty || this.tabNeedsConfirmation(id)) {
          const decision = await this.promptLeave('revert', this.currentDocument.name, revision)
          if (decision === 'cancel') return false
          if (!this.authorized(fence)) return false
          if (decision === 'save') {
            if (!(await this.saveCurrent()) || this.dirty) return false
            fence = this.generation
          } else if (decision !== 'discard') return false
          else {
            this.workspacePending = undefined
            this.workspaceDeltaPending = undefined
            this.workspaceBusyRetries = 0
          }
          // Don't Save discards the dirty canvas without flushing it as a revision.
        }
      } else {
        const approved = await this.leave('open')
        if (!this.authorized(approved)) return false
        fence = this.generation
      }
      if (this.rejectReadOnly(id, READONLY_HISTORY_MESSAGES.restore)) return false
      const progress = begin()
      const result = await workspace.restore({ id, revision, expectedRevision: Math.max(expectedRevision, this.workspaceHeads.get(id) || 0), mutationId: crypto.randomUUID() })
      if (result.status !== 'ok') return result.status === 'cancelled' ? false : this.failed(result)
      if (!this.authorized(fence)) {
        this.editor.notify('历史版本已恢复到本机库；当前画布新修改已保留，请重新打开查看', { key: 'revisionRestoredWithChanges' })
        return false
      }
      const document = await this.parse(result.documentJson)
      if (!this.authorized(fence)) return false
      this.editor.forgetDocumentHistory?.(id)
      if (!this.adoptWorkspace(document, result, false, true, true, undefined, false, false)) return false
      this.localDrafts.delete(id)
      this.editedDocuments.delete(id)
      if (this.sourceBindings.has(id)) {
        this.sourceDirtyDocuments.add(id)
        this.publish()
      }
      progress?.adopted()
      await this.updateRecovery()
      return { document: this.editor.state.doc, revision: result.revision }
    })
  }
  get supportsWorkspaceNodes() { return !!this.bridge.workspace?.nodes }
  /** Never install a node selection as a whole document. Revisions are
   * immutable and belong to the host-selected workspace. */
  async readWorkspaceNodes(id: string, revision: number, nodeIds: readonly string[]) {
    const workspace = this.bridge.workspace
    if (!workspace?.nodes) throw new Error('当前桌面版本暂不支持按图层读取历史记录')
    const result = await workspace.nodes({ id, revision, nodeIds })
    if (result.status === 'ok' && result.id === id && result.revision === revision) return result.nodes
    if (result.status === 'cancelled' || (result.status !== 'ok' && result.code === 'WORKSPACE_NOT_FOUND')) return null
    throw new Error(result.status === 'ok' ? '图层版本不匹配' : result.message)
  }
  /** Reads one workspace revision for read-only preview; never adopts it into the editor. */
  async readWorkspaceRevision(id: string, revision: number): Promise<{ document: DesignDocument; updatedAt: number } | null> {
    if (!this.bridge.workspace) throw new Error('本机文档库不可用')
    const result = await this.bridge.workspace.open({ id, revision })
    if (result.status === 'ok') return { document: takePreparedDocument(await this.parse(result.documentJson))!, updatedAt: result.updatedAt }
    if (result.status === 'cancelled' || result.code === 'WORKSPACE_NOT_FOUND') return null
    const message = result.message
    this.failed(result)
    throw new Error(message)
  }
  async labelWorkspaceRevision(id: string, revision: number, title: string, note?: string): Promise<{ revision: number; milestoneTitle?: string; milestoneNote?: string; isMilestone: boolean }> {
    const store = this.bridge.workspace
    const label = store?.labelRevision
    if (!store || !label) throw new Error('当前桌面版本暂不支持版本命名')
    if (this.rejectReadOnly(id, READONLY_HISTORY_MESSAGES.label)) throw new Error(READONLY_HISTORY_MESSAGES.label)
    if (this.disposed || this.closeSnapshot !== undefined) throw new Error('另一个文件操作正在进行中，请稍后重试')
    const outcome = await this.run('save', async () => {
      if (this.rejectReadOnly(id, READONLY_HISTORY_MESSAGES.label)) return null
      const result = await label.call(store, { id, revision, title, note })
      if (result.status !== 'ok') {
        if (result.status !== 'cancelled') this.failed(result)
        return null
      }
      return {
        revision: result.revision,
        milestoneTitle: result.milestoneTitle ?? undefined,
        milestoneNote: result.milestoneNote ?? undefined,
        isMilestone: result.isMilestone,
      }
    })
    if (!outcome) throw new Error(this.error ?? '已取消')
    return outcome
  }
  async createWorkspaceMilestone(document: DesignDocument, expectedRevision: number | null, title: string, note?: string): Promise<WorkspaceDocument> {
    const store = this.bridge.workspace
    const create = store?.createMilestone
    if (!store || !create) throw new Error('当前桌面版本暂不支持创建命名版本')
    if (this.rejectReadOnly(document.id, READONLY_HISTORY_MESSAGES.milestone)) throw new Error(READONLY_HISTORY_MESSAGES.milestone)
    if (this.disposed || this.closeSnapshot !== undefined) throw new Error('另一个文件操作正在进行中，请稍后重试')
    if (document.id !== this.currentDocument.id) throw new Error('只能为当前打开的设计创建命名版本')
    const outcome = await this.run('save', async () => {
      if (this.editor.settleOwnedPropertyPreview?.('save') === false) return null
      if (this.editor.interactionActive) {
        this.failed({ status: 'error', code: 'RENDERER_ERROR', message: '请先完成拖动，或按 Esc 取消后保存' })
        return null
      }
      if (!commitPendingEdits(this.editor)) return null
      if (this.workspacePending || this.workspaceDeltaPending) throw new Error('本机库存在未完成的保存，请稍后重试')
      const snapshot = await this.captureSnapshot()
      if (this.disposed || this.currentDocument.id !== snapshot.document.id) return null
      if (this.rejectReadOnly(snapshot.document.id, READONLY_HISTORY_MESSAGES.milestone)) return null
      const head = this.workspaceHeads.get(snapshot.document.id)
      if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || (head !== undefined && head !== expectedRevision))) {
        this.failed({ status: 'conflict', code: 'WORKSPACE_CONFLICT', message: localizedSessionText('历史列表已过期，请刷新后再保存版本', 'Refresh the history before saving a version.') })
        return null
      }
      const documentJson = await materializeDocumentJson(snapshot.encoding)
      if (this.disposed || this.currentDocument.id !== snapshot.document.id || this.rejectReadOnly(snapshot.document.id, READONLY_HISTORY_MESSAGES.milestone)) return null
      const result = await create.call(store, {
        documentJson,
        expectedRevision: expectedRevision ?? head ?? null,
        mutationId: crypto.randomUUID(),
        title,
        note,
      })
      if (result.status !== 'ok') {
        if (result.status !== 'cancelled') this.failed(result)
        return null
      }
      if (result.id !== snapshot.document.id) throw new Error('本机库创建版本响应无效')
      this.workspaceHeads.set(result.id, result.revision)
      this.forgetWorkspaceSnapshot(result.id)
      if (!this.disposed && this.currentDocument.id === result.id) {
        if (this.generation === snapshot.generation && this.currentDocument === snapshot.document) {
          this.baselineGeneration = snapshot.generation
          this.setBaselineText(snapshot.encoding)
          this.baselineDocument = undefined
          this.workspaceDeltaBase = { document: snapshot.document, revision: result.revision }
        }
        this.previewHead = workspacePreviewHead(result)
        this.displayName = result.name
        this.error = undefined
        this.conflict = false
        this.conflictSource = undefined
        if (this.workspaceWritable !== false) this.workspaceWriteBlocked = false
      }
      this.localDrafts.delete(result.id)
      this.editedDocuments.delete(result.id)
      this.publish()
      await this.updateRecovery()
      return result
    })
    if (!outcome) throw new Error(this.error ?? '已取消')
    return outcome
  }
  async duplicateWorkspaceRevision(sourceId: string, revision: number, newName: string): Promise<{ document: DesignDocument; revision: number; updatedAt: number }> {
    if (!this.bridge.workspace?.duplicateRevision) throw new Error('当前桌面版本暂不支持从此版本另存为新设计')
    if (this.rejectReadOnly(sourceId, READONLY_HISTORY_MESSAGES.duplicate)) throw new Error(READONLY_HISTORY_MESSAGES.duplicate)
    const result = await this.bridge.workspace.duplicateRevision({
      sourceId,
      revision,
      newId: crypto.randomUUID(),
      newName,
      mutationId: crypto.randomUUID(),
    })
    if (result.status !== 'ok') throw new Error(result.status === 'cancelled' ? '已取消' : result.message)
    const document = takePreparedDocument(await this.parse(result.documentJson))!
    this.workspaceHeads.set(result.id, result.revision)
    return { document, revision: result.revision, updatedAt: result.updatedAt }
  }
  private currentCanvas() {
    const generation = this.generation, session = this.editor.sessionGeneration, version = this.editor.state.version
    return () => !this.disposed && this.closeSnapshot === undefined && this.generation === generation &&
      this.editor.sessionGeneration === session && this.editor.state.version === version &&
      !this.editor.state.busy && !this.editor.interactionActive && !this.editor.propertyPreviewActive && !hasPendingEdits(this.editor)
  }
  private async readWorkspaceHead(id: string, revision: number, current: () => boolean) {
    if (!this.bridge.workspace || !current()) return false
    const result = await this.bridge.workspace.open({ id })
    if (!current()) return false
    if (result.status !== 'ok') return result.status === 'cancelled' ? false : this.failed(result)
    if (result.id !== id || result.deleted || result.revision < revision) return false
    const document = await this.parse(result.documentJson)
    if (!current() || result.revision < (this.workspaceHeads.get(id) ?? 0)) return false
    return this.adoptWorkspace(document, result, true)
  }
  async refreshLocalHead(id: string, revision: number) {
    if (id !== this.currentDocument.id || revision <= (this.workspaceHeads.get(id) ?? 0)) return false
    const current = this.currentCanvas(), epoch = pendingOperationEpoch(this.editor)
    return this.readWorkspaceHead(id, revision, () => current() && !this.dirty &&
      this.operation === 'idle' && pendingOperationEpoch(this.editor) === epoch)
  }
  private leaseVersion = 0
  get workspaceLeaseVersion() { return this.leaseVersion }
  noteWorkspaceLease(writable: boolean) {
    if (this.disposed || this.portableFile) return
    this.leaseVersion++
    this.workspaceWritable = writable
    if (!writable) {
      this.workspaceWriteBlocked = true
      this.editor.setMutationRestriction?.('另一个窗口正在编辑此设计。当前为只读，可重新加载或接管编辑。', 'workspace-observer')
    } else {
      this.workspaceWriteBlocked = false
      this.editor.setMutationRestriction?.(undefined, 'workspace-observer')
    }
    this.publish()
  }
  private fileAccessVersion = 0
  noteFileAccess(access: { handle?: string; sourceKind?: string; readonly?: boolean; externalLock?: boolean; changed?: boolean; missing?: boolean }) {
    if (access.sourceKind && access.sourceKind !== 'portable') return // large/native source events never belong to an unrelated .fd editor
    if (!access.handle) return
    const nextReadonlyMessage = access.readonly !== undefined || access.externalLock !== undefined ? sourceReadonlyMessage(access.readonly, access.externalLock) : undefined
    let matchedCurrent = this.portableFile && this.handle === access.handle
    for (const [docId, binding] of this.sourceBindings) {
      if (binding.handle === access.handle) {
        if (access.changed && !access.missing) this.externalChangedDocuments.add(docId)
        if (access.missing !== undefined) { if (access.missing) this.sourceMissing.add(docId); else this.sourceMissing.delete(docId) }
        if (access.readonly !== undefined || access.externalLock !== undefined) {
          if (nextReadonlyMessage) this.sourceReadonly.set(docId, nextReadonlyMessage)
          else this.sourceReadonly.delete(docId)
        }
        if (docId === this.currentDocument.id) matchedCurrent = true
      }
    }
    if (!matchedCurrent) return
    this.fileAccessVersion++
    if (access.missing !== undefined) this.fileMissing = !!access.missing; if (access.changed && !access.missing) this.externalChange = true
    if (access.readonly !== undefined || access.externalLock !== undefined) {
      this.fileReadonly = !!nextReadonlyMessage
      this.editor.setMutationRestriction?.(nextReadonlyMessage, 'file-readonly')
    }
    this.publish()
  }
  async claimWorkspaceWrite() {
    const claim = this.bridge.live?.claimWrite
    if (!claim || this.disposed || this.portableFile || this.closeSnapshot !== undefined) return false
    const documentId = this.currentDocument.id, session = this.editor.sessionGeneration, lease = ++this.leaseVersion
    const result = await claim({ documentId })
    if (this.disposed || this.portableFile || this.closeSnapshot !== undefined || lease !== this.leaseVersion ||
        this.editor.sessionGeneration !== session || this.currentDocument.id !== documentId) return false
    if (result.status !== 'ok') return result.status === 'cancelled' ? false : this.failed(result)
    this.noteWorkspaceLease(result.writable === true)
    return result.writable === true
  }
  private reloadCurrent(reason: 'revert' | 'reloadWorkspace', read: (current: () => boolean, begin: () => OpeningProgress | undefined) => Promise<boolean>) {
    // Capture before the file gate waits for recovery. Neither a dialog nor a
    // host read authorizes replacing edits that arrived while it was pending.
    const current = this.currentCanvas()
    return this.runOpening('open', async begin => {
      if (!current()) return false
      if (this.dirty || (reason === 'revert' && this.sourceDirty)) {
        if (await this.promptLeave(reason, this.currentDocument.name) !== 'discard' || !current()) return false
      }
      return read(current, begin)
    })
  }
  async reloadWorkspaceHead() {
    if (!this.bridge.workspace || this.portableFile) return false
    const id = this.currentDocument.id
    return this.reloadCurrent('reloadWorkspace', current => this.readWorkspaceHead(id, this.workspaceHeads.get(id) ?? 0, current))
  }
  async reloadOpenFile() {
    const reload = this.bridge.reloadDocument
    const id = this.currentDocument.id
    const handle = this.handle ?? this.sourceBindings.get(id)?.handle
    if (!reload || !handle || this.disposed) return false
    return this.reloadCurrent('revert', async (current, begin) => {
      const progress = begin(), access = this.fileAccessVersion
      const result = await reload({ handle })
      if (!current() || access !== this.fileAccessVersion) return false
      if (result.status !== 'ok') return result.status === 'cancelled' ? false : this.failed(result)
      if (result.handle !== handle) return false
      const prepared = await this.parse(result.documentJson)
      if (!current() || access !== this.fileAccessVersion) return false
      const restored = this.sourceBindings.has(id) && prepared.id !== id
        ? prepareDocument({ ...prepared.snapshot(), id })
        : prepared
      const readonlyMessage = sourceReadonlyMessage(result.readonly, result.externalLock)
      this.openingPortable = !this.bridge.source
      this.openingReadonly = readonlyMessage
      try {
        if (!this.load(restored, !this.bridge.source || !this.supportsWorkspace, handle, result.displayName)) return false
      } finally {
        this.openingPortable = false
        this.openingReadonly = undefined
      }
      this.externalChangedDocuments.delete(id)
      this.sourceMissing.delete(id)
      this.fileMissing = false
      progress?.adopted()
      if (this.bridge.source) {
        const savedText = this.serializedText ?? (await this.captureSnapshot()).encoding
        this.bindSource(this.currentDocument.id, result.handle, result.displayName, result.sourceKey, readonlyMessage, this.generation, savedText)
        if (this.bridge.workspace) await this.persistCurrentWorkspace()
        await this.updateRecovery()
        this.publish()
      }
      return true
    })
  }
  private assertWorkspace(document: DesignDocument | PreparedDocument, result: WorkspaceDocument, requestedId = result.id) {
    if (document.id !== result.id || result.id !== requestedId || result.deleted || !Number.isSafeInteger(result.revision) || result.revision < 1)
      throw new Error('本机文档版本响应无效')
  }
  private workspaceReadBusy(result: { status: string; code?: string }) {
    return result.status === 'error' && (result.code === 'BUSY' || result.code === 'WORKSPACE_BUSY')
  }
  private tabMessage(kind: 'waiting' | 'stopped' | 'cached') {
    const en = interfacePreference.getSnapshot().locale === 'en'
    if (kind === 'cached') return en
      ? 'Opened the cached copy of this tab while a file operation is running. It will refresh when that operation finishes.'
      : '文件操作仍在进行，已从会话缓存切换到此标签，结束后会刷新。'
    if (kind === 'stopped') return en
      ? 'This tab could not open because a file operation is still running. Try again when it finishes.'
      : '文件操作仍在进行，此标签暂时无法打开。请在结束后重试。'
    return en
      ? 'A file operation is still running. This tab will open when it finishes.'
      : '文件操作仍在进行，此标签将在结束后打开。'
  }
  private settleTabRequest(request: TabRequest | undefined, opened: boolean) {
    if (!request || !request.waiters.length) return
    for (const resolve of request.waiters.splice(0)) resolve(opened)
  }
  private clearTabWait() { this.tabWaitAttempts = 0; this.tabWaitNotified = false }
  private beginTabRequest(id: string): TabRequest {
    this.cancelTabRequest()
    return this.tabRequest = { id, waiters: [] }
  }
  private cancelTabRequest() {
    const current = this.tabRequest
    const pending = this.pendingTab
    clearTimeout(this.tabRetry)
    this.tabRetry = undefined
    this.pendingTab = this.tabRequest = undefined
    this.clearTabWait()
    this.settleTabRequest(current, false)
    if (pending && pending !== current) this.settleTabRequest(pending, false)
  }
  private scheduleTabRetry() {
    const request = this.pendingTab
    if (!request || this.tabRetry !== undefined || this.disposed || this.operation !== 'idle') return
    const delay = Math.min(2000, 200 * Math.max(1, this.tabWaitAttempts))
    this.tabRetry = setTimeout(() => {
      this.tabRetry = undefined
      if (this.tabRequest !== request || this.pendingTab !== request ||
          this.disposed || this.closeSnapshot !== undefined) {
        if (this.pendingTab === request) this.pendingTab = undefined
        this.settleTabRequest(request, false)
        return
      }
      if (this.active) return
      this.pendingTab = undefined
      void this.openWorkspaceRequest(request)
    }, delay)
  }
  private armTabWait(request: TabRequest): false {
    this.tabWaitAttempts += 1
    // A long import can hold the file lock well past a second. Keep the one
    // requested tab queued. Do not surface the host BUSY sentence, and do not
    // give up after a handful of immediate retries.
    if (this.tabWaitAttempts > 120) {
      this.pendingTab = undefined
      this.clearTabWait()
      this.editor.notify(this.tabMessage('stopped'))
      return false
    }
    this.pendingTab = request
    if (!this.tabWaitNotified) { this.tabWaitNotified = true; this.editor.notify(this.tabMessage('waiting')) }
    return false
  }
  private forgetWorkspaceSnapshot(id: string) {
    this.workspacePager.forget(id)
  }
  private rememberWorkspaceEncoding(opened: WorkspaceDocument, encoding: DocumentText,
    prepared?: ReturnType<typeof retainPreparedDocument>, retained?: WorkspaceText) {
    this.forgetWorkspaceSnapshot(opened.id)
    if (opened.deleted) return
    if (opened.id === this.currentDocument.id) this.previewHead = workspacePreviewHead(opened)
    const entry = buildWorkspacePageEntry(opened, encoding, doc => this.encodeText(doc), prepared, retained)
    if (entry) this.workspacePager.put(opened.id, entry, this.currentDocument.id)
  }
  retainWorkspacePreview(document: DesignDocument, version: number, pixels: PreviewPixels) {
    const revision = this.workspaceHeads.get(document.id)
    if (!revision || document !== this.currentDocument || document !== this.editor.state.doc ||
        version !== this.editor.state.version || this.dirty || this.disposed) return
    const preview = { ...pixels, documentId: document.id, revision }
    if (!validStartupPreview(preview, document.id, revision)) return
    this.rememberWorkspacePreview(preview)
    const head = this.previewHead
    if (head?.id === document.id && head.revision === revision) void writeDesktopWorkspacePreview(head, preview)
  }
  private rememberWorkspacePreview(preview: StartupPreview) {
    this.workspacePreviews.delete(preview.documentId)
    this.workspacePreviews.set(preview.documentId, preview)
    while (this.workspacePreviews.size > WORKSPACE_PREVIEW_ENTRIES)
      this.workspacePreviews.delete(this.workspacePreviews.keys().next().value!)
  }
  workspaceVisitPreview(document: DesignDocument) {
    return this.visitPreview?.document === document ? this.visitPreview.pixels : undefined
  }
  private compatibleCache(id: string) {
    const head = this.workspaceHeads.get(id)
    return this.workspacePager.get(id, head)
  }
  private async openCachedWorkspace(request: TabRequest, approved: number) {
    const { id } = request
    const cached = this.compatibleCache(id)
    if (!cached) return this.armTabWait(request)
    let documentJson: string
    let prepared: PreparedDocument
    let opened: WorkspaceOpened
    try {
      const restored = cached.prepared?.restore()
      documentJson = restored
        ? (cached.prepared?.validatedJson ?? '')
        : await materializeDocumentJson(await cached.snapshot.read())
      if (this.tabRequest !== request || !this.authorized(approved)) return false
      opened = { id, name: cached.name, revision: cached.revision, hash: cached.hash, updatedAt: cached.updatedAt, deleted: false, documentJson }
      prepared = restored ?? await this.parse(documentJson, opened)
      this.assertWorkspace(prepared, opened, id)
    } catch (error) {
      if (this.tabRequest !== request || !this.authorized(approved)) return false
      recordLocalError('desktop', error)
      this.forgetWorkspaceSnapshot(id)
      return this.armTabWait(request)
    }
    if (this.tabRequest !== request || !this.authorized(approved) || !this.adoptWorkspace(prepared, opened, false, false, false)) return false
    this.editor.notify(this.tabMessage('cached'))
    const generation = this.generation, revision = cached.revision
    setTimeout(() => { void this.refreshCachedTab(request, revision, generation) }, 400)
    return true
  }
  private async refreshCachedTab(request: TabRequest, revision: number, generation: number) {
    const { id } = request
    const current = () => this.tabRequest === request && this.generation === generation &&
      this.currentDocument.id === id && !this.disposed && !this.active && this.operation === 'idle' &&
      this.closeSnapshot === undefined && !this.dirty && !this.editor.interactionActive &&
      !this.editor.propertyPreviewActive && !this.editor.state.busy && !hasPendingEdits(this.editor)
    try {
      if (!this.bridge.workspace || !current()) return
      const cachedEntry = this.compatibleCache(id)
      if (this.bridge.workspace.head && cachedEntry) {
        try {
          const head = await this.bridge.workspace.head({ id })
          if (!current()) return
          if (head.status === 'ok' && !head.deleted && head.revision === revision &&
              head.hash === cachedEntry.hash && head.name === cachedEntry.name) return
        } catch { if (!current()) return } // Only the live tab may retry a full open.
      }
      const result = await this.bridge.workspace.open({ id })
      if (!current() || result.status !== 'ok' || result.revision < revision) return
      if (result.revision === revision && cachedEntry &&
          await sameDocumentText({ json: result.documentJson }, await cachedEntry.snapshot.read())) return
      if (!current()) return
      const document = await this.parse(result.documentJson)
      if (current()) {
        this.assertWorkspace(document, result, id)
        this.adoptWorkspace(document, result, true, false)
      }
    } catch { /* A late refresh must not surface a file-lock error over the cached tab. */ }
  }
  private adoptWorkspace(document: DesignDocument | PreparedDocument, result: WorkspaceOpened, preserveView = false, announce = true, cache = true, retained?: WorkspaceText, confirmedWarm = false, restoreHistory = true) {
    this.assertWorkspace(document, result)
    const prepared = cache ? retainPreparedDocument(document) : undefined
    const encoding = preparedDocumentEncoding(document)
    if (!this.load(document, true, undefined, result.name, preserveView, restoreHistory)) return false
    const retainedPrepared = prepared?.document === this.currentDocument
      ? prepared
      : cache && immutableDocument(this.currentDocument)
        ? retainImmutableDocument(this.currentDocument, encoding?.json, Math.max(1, retained?.bytes ?? 1))
        : undefined
    if (cache) this.rememberWorkspaceEncoding(result, { json: result.documentJson },
      retainedPrepared, retained)
    this.workspaceHeads.set(result.id, result.revision)
    this.previewHead = workspacePreviewHead(result)
    const storedMatches = !!encoding && (encoding.json === result.documentJson || (() => {
      try { return serializeDocumentJson(parseDocumentJson(result.documentJson)) === encoding.json }
      catch { return false }
    })())
    if ((storedMatches && encoding?.adopted(this.currentDocument) || confirmedWarm && immutableDocument(this.currentDocument)) && !this.dirty)
      this.workspaceDeltaBase = { document: this.currentDocument, revision: result.revision }
    const pixels = cache ? this.workspacePreviews.get(result.id) : undefined
    if (pixels && validStartupPreview(pixels, result.id, result.revision) && !this.dirty &&
        this.currentDocument.pages.some(page => page.id === pixels.pageId))
      this.visitPreview = { document: this.currentDocument, pixels: { ...pixels } }
    this.publish()
    if (announce) this.editor.notify(`已打开本机设计 · 版本 ${result.revision}`)
    this.clearTabWait()
    return true
  }
  private baselineGeneration: number | null = null
  private baselineTextValue: DocumentText | null = null
  private get baselineJson(): string | null { return this.baselineTextValue ? this.baselineTextValue.json : null }
  private baselineDocument?: DesignDocument
  private generation = 0
  private currentVersion: number
  private handle?: string
  private displayName?: string
  private currentDocument: DesignDocument
  private serializedGeneration = -1
  private serializedText?: DocumentText
  private get serializedJson(): string { return this.serializedText ? this.serializedText.json : '' }
  private serializing?: { generation: number; document: DesignDocument; promise: Promise<DocumentText> }
  private active: Promise<unknown> | null = null
  private operation: DesktopStatus['operation'] = 'idle'
  private error?: string
  private warning?: string
  private conflict = false
  private conflictSource: 'source' | 'workspace' | undefined
  private started = false
  private disposed = false
  private readonly documentPreparations = new Set<AbortController>()
  private suppressObservation = false
  private recoveryWaitingForInput = false
  private recoverySave = new BufferedAutosave(
    async () => {
      if (this.editor.interactionActive || this.editor.state.busy || hasPendingEdits(this.editor)) {
        if (this.workspaceBusyRetries) this.scheduleWorkspaceBusyRetry()
        else this.recoveryWaitingForInput = true
        return
      }
      this.recoveryWaitingForInput = false
      await this.updateRecovery()
    },
    error => this.editor.notify(`自动保存失败，当前修改已保留：${error instanceof Error ? error.message : String(error)}`),
  )
  private recoveryQueue: Promise<void> = Promise.resolve()
  private recoveryError?: string
  private recoveryWarning?: string
  private recoveryPaused = false
  private workspaceBusyRetries = 0
  private portableFile = false
  private openingPortable = false
  private openingReadonly?: string
  private fileReadonly = false; private fileMissing = false; private externalChange = false; private sourceChanged = false
  private workspaceWritable?: boolean
  private workspaceWriteBlocked = false
  private unsubscribeFile?: () => void
  private unsubscribeEdits?: () => void
  private sourceCompareTimer?: ReturnType<typeof setTimeout>
  private lastSourceEdit?: { id: string; version: number; kind: 'edit' | 'undo' | 'redo' }
  private readonly recoveryHandles = new Set<string>(); private readonly sourceMissing = new Set<string>()
  private readonly unsubscribe: () => void
  private readonly unsubscribeDrafts: () => void
  private lastDirty?: boolean
  private publishedStatus?: DesktopStatus
  private hadPending = false
  private hadPropertyPreview = false
  private closeSnapshot?: number
  private postAdoptPersisting = false
  private managedOpening = false
  private wakePostAdoptDeferral?: () => void
  private pristineBlankGeneration: number | null
  private readonly sessionScope: WorkspaceSessionScopeResolver
  private releaseSessionLifecycle?: () => void
  private persistOpenTabSession() {
    if (!this.supportsWorkspace || !this.canOpenWindow) return
    const scope = this.sessionScope.current
    if (!interfacePreference.getSnapshot().rememberViewport) { writePersistedWorkspaceSession(null, scope); return }
    const excluded = new Set<string>([...this.localDrafts, ...this.sourceBindings.keys()])
    const manifest = buildPersistedWorkspaceSession({ activeId: this.currentDocument.id, tabs: this.tabsValue, excludeIds: excluded, tabState: id => this.editor.workspaceTabSnapshot?.(id) })
    writePersistedWorkspaceSession(manifest ?? null, scope)
  }
  constructor(
    private readonly bridge: DesktopBridge,
    private readonly editor: SessionEditor,
    private readonly confirmLeave: (reason: LeaveReason) => Promise<LeaveDecision>,
    private readonly onStatus: (status: DesktopStatus) => void = () => {},
    private readonly beginOpening?: () => OpeningProgress,
  ) {
    this.sessionScope = new WorkspaceSessionScopeResolver(bridge)
    this.releaseSessionLifecycle = attachPageHideListener(() => { if (!this.disposed) this.persistOpenTabSession() })
    this.currentDocument = editor.authoredDocument ?? editor.state.doc
    this.currentVersion = editor.state.version
    this.pristineBlankGeneration = this.isDefaultBlank(this.currentDocument) ? 0 : null
    this.unsubscribe = editor.subscribe(() => this.observe())
    this.unsubscribeEdits = editor.subscribeEdits?.(event => {
      this.lastSourceEdit = { id: event.documentId, version: event.revision, kind: event.kind }
    })
    this.unsubscribeFile = bridge.onFileAccess?.(access => this.noteFileAccess(access))
    this.hadPending = hasPendingEdits(editor)
    this.unsubscribeDrafts = subscribePendingEdits(editor, () => {
      const pending = hasPendingEdits(editor)
      const propertyEnded = this.hadPropertyPreview && !editor.propertyPreviewActive
      this.hadPropertyPreview = !!editor.propertyPreviewActive
      if (pending || this.hadPending) {
        if (pending) this.editedDocuments.add(this.currentDocument.id)
        if (pending && this.sourceBindings.has(this.currentDocument.id)) this.sourceDirtyDocuments.add(this.currentDocument.id)
        this.advanceGeneration()
      }
      this.hadPending = pending
      this.publish()
      this.resumeRecoveryAfterInput()
      // Cancellation may restore the exact saved object without a new revision.
      // Reconcile its dirty badge/recovery state without ever saving draft pixels.
      if (propertyEnded && this.started && !this.recoveryPaused && this.operation === 'idle') this.scheduleRecovery()
    })
  }

  // Candidate dirtiness is O(1) even during drag previews. At lifecycle/recovery boundaries,
  // lazy byte equality recognizes undo-to-saved without serializing in the render hot path.
  get dirty() {
    return hasPendingEdits(this.editor) || this.baselineGeneration !== this.generation ||
      (!!this.editor.interactionActive && (this.editor.authoredDocument ?? this.editor.state.doc) !== this.currentDocument)
  }
  private residentEncoder?: ResidentDocumentEncoder
  private codecReset: Promise<unknown> = Promise.resolve()
  private resetResidentCodec() {
    const previous = this.residentEncoder
    this.residentEncoder = undefined
    // Only an installed data-property codec can own a resident mirror; order its reset after pending sends.
    const codec = Object.getOwnPropertyDescriptor(this.bridge, 'documentCodec')?.value
    const reset = codec && Object.getOwnPropertyDescriptor(codec, 'reset')?.value
    const run = () => typeof reset === 'function' ? Promise.resolve(reset.call(codec)).catch(() => undefined) : Promise.resolve()
    this.codecReset = previous?.hasPending() ? previous.settled().then(run) : run()
  }
  /** Drop the incremental codec mirror after leaving a large document. */
  releaseRetainedDocumentMemory() {
    if (this.disposed || this.active || this.workspacePending || this.workspaceDeltaPending || this.serializing !== undefined) return false
    this.resetResidentCodec()
    this.releaseInactiveTabMemory()
    return true
  }
  /** Release inactive tab WASM histories and full saved-source baselines. */
  private releaseInactiveTabMemory(returningId?: string) {
    this.editor.reclaimInactiveTabHistories?.(returningId)
    for (const id of [...this.sourceSavedText.keys()])
      if (id !== this.currentDocument.id) this.sourceSavedText.delete(id)
  }
  /** Drop inactive cached workspace documents, previews and codec mirrors on
   * explicit memory reclaim or host `over` memory pressure. */
  reclaimInactiveMemory() {
    if (this.disposed) return false
    this.workspacePager.clear()
    this.workspacePreviews.clear()
    this.visitPreview = undefined
    const released = this.releaseRetainedDocumentMemory()
    if (!released) this.editor.reclaimInactiveTabHistories?.()
    this.sourceSavedText.clear()
    return released
  }
  private async encode(document: DesignDocument) {
    return materializeDocumentJson(await this.encodeText(document))
  }
  private encodeText(document: DesignDocument): Promise<DocumentText> {
    const codec = this.bridge.documentCodec
    if (codec?.encoding === 'json-stringify-v1' && codec.encodeIncremental) {
      this.residentEncoder ??= new ResidentDocumentEncoder(request => codec.encodeIncremental!(request))
      const encoder = this.residentEncoder
      const reset = this.codecReset
      return documentStageAsync(DocumentStage.encode, async () => {
        await reset
        if (this.disposed) throw new DOMException('Aborted', 'AbortError')
        if (this.residentEncoder !== encoder) return this.encodeText(document)
        return encoder.encodeText(document)
      })
    }
    return documentStageAsync(DocumentStage.encode, async () => ({
      json: await (codec?.encode(document) ?? Promise.resolve(serializeDocumentJson(document))),
    }))
  }
  private setBaselineText(text: DocumentText | null) {
    this.baselineTextValue = text
  }
  private advanceGeneration() {
    this.generation++
    this.wakePostAdoptDeferral?.()
    this.visitPreview = undefined
    this.workspaceCopyPending = undefined
    for (const controller of this.documentPreparations) controller.abort()
    // Baselines and unresolved writes retain their own immutable encodings.
    this.serializedGeneration = -1
    this.serializedText = undefined
  }
  private async captureSnapshot() {
    const generation = this.generation, document = this.currentDocument
    if (this.serializedGeneration === generation && this.serializedText) {
      const encoding = this.serializedText
      return { get json() { return encoding.json }, encoding, generation, document }
    }
    let pending = this.serializing
    if (pending?.generation !== generation || pending.document !== document) {
      pending = { generation, document, promise: this.encodeText(document) }
      this.serializing = pending
    }
    let encoding: DocumentText
    try { encoding = await pending.promise } finally { if (this.serializing === pending) this.serializing = undefined }
    if (this.generation === generation && this.currentDocument === document) {
      this.serializedText = encoding
      this.serializedGeneration = generation
    }
    return { get json() { return encoding.json }, encoding, generation, document }
  }

  /** Coalesce source-baseline checks; forward edits keep the badge dirty and
   * only an undo can return the authored bytes to the saved source. */
  private scheduleSourceBaselineReconcile() {
    if (this.disposed) return
    if (this.sourceCompareTimer !== undefined) clearTimeout(this.sourceCompareTimer)
    const documentId = this.currentDocument.id
    this.sourceCompareTimer = setTimeout(() => {
      this.sourceCompareTimer = undefined
      if (this.disposed || this.currentDocument.id !== documentId) return
      const last = this.lastSourceEdit, state = this.editor.state
      if (last && last.id === documentId && last.version === state.version && last.kind !== 'undo') return
      void this.reconcileSourceBaseline()
    }, 40)
  }
  private async reconcileSourceBaseline(existingSnapshot?: Awaited<ReturnType<DesktopSession['captureSnapshot']>>) {
    const docId = this.currentDocument.id
    const savedSource = this.sourceSavedText.get(docId)
    if (!savedSource || !this.sourceDirtyDocuments.has(docId) || hasPendingEdits(this.editor) || this.disposed) return
    const snapshot = existingSnapshot ?? await this.captureSnapshot()
    const current = () => !this.disposed && !hasPendingEdits(this.editor) &&
      this.generation === snapshot.generation && this.currentDocument.id === snapshot.document.id &&
      this.sourceSavedText.get(snapshot.document.id) === savedSource
    if (current() && await sameDocumentText(snapshot.encoding, savedSource) && current()) {
      this.sourceDirtyDocuments.delete(snapshot.document.id)
      this.publish()
    }
  }
  private async reconcileBaseline(compute?: ReturnType<typeof recoveryDelta>) {
    if (hasPendingEdits(this.editor) || this.workspaceDeltaPending) return
    if (!this.dirty) {
      await this.reconcileSourceBaseline()
      return
    }
    const delta = this.currentWorkspaceDelta(compute)
    if (delta) {
      if (isEmptyWorkspaceSaveDelta(delta)) {
        this.baselineGeneration = this.generation
        this.publish()
      }
      await this.reconcileSourceBaseline()
      return
    }
    if (!this.baselineTextValue && !this.baselineDocument) {
      await this.reconcileSourceBaseline()
      return
    }
    const generation = this.baselineGeneration, document = this.baselineDocument
    const baselineText = this.baselineTextValue
    const baseline = baselineText ?? await this.encodeText(document!)
    const snapshot = await this.captureSnapshot()
    const current = () => !this.disposed && !hasPendingEdits(this.editor) && this.generation === snapshot.generation &&
      this.baselineGeneration === generation && this.baselineDocument === document && this.baselineTextValue === baselineText
    if (current() && await sameDocumentText(snapshot.encoding, baseline) && current()) {
      this.setBaselineText(baseline)
      this.baselineDocument = undefined
      this.baselineGeneration = snapshot.generation
      this.publish()
    }
    // Undo can return the canvas to the exact bytes already on disk. Clear the
    // source dirty badge only after byte equality, never from a generation.
    await this.reconcileSourceBaseline(snapshot)
  }
  private get isPristineBlank() {
    return this.pristineBlankGeneration === this.generation && !hasPendingEdits(this.editor) &&
      !(!!this.editor.interactionActive && (this.editor.authoredDocument ?? this.editor.state.doc) !== this.currentDocument)
  }

  get status(): DesktopStatus {
    const source = this.sourceBindings.get(this.currentDocument.id)
    return {
      dirty: this.dirty,
      pristineBlank: this.isPristineBlank,
      busy: this.operation !== 'idle',
      transitioning: this.operation !== 'idle' && this.operation !== 'save',
      persistingAdoptedDocument: this.postAdoptPersisting,
      ...(this.managedOpening ? { managedOpening: true } : {}),
      operation: this.operation,
      displayName: this.displayName,
      error: this.error,
      warning: this.warning,
      recoveryWarning: this.recoveryWarning,
      conflict: this.conflict,
      conflictSource: this.conflict ? this.conflictSource : undefined,
      fileReadonly: this.fileReadonly, fileMissing: this.fileMissing,
      externalChange: this.externalChange,
      sourceChanged: this.sourceChanged,
      workspaceObserver: this.workspaceWritable === false,
      storage: this.supportsWorkspace ? 'sqlite' : 'file',
      revision: this.workspaceHeads.get(this.currentDocument.id),
      ...(source ? { sourceName: source.displayName, sourceDirty: this.sourceDirty } : {}),
    }
  }

  /** Edits after the last disk write for this source-bound document. */
  get sourceDirty() {
    return this.sourceDirtyDocuments.has(this.currentDocument.id)
  }
  /** macOS window edited dot reflects both the working copy and the disk source. */
  private get windowDirty() { return this.dirty || this.sourceDirty }

  /** The disk file name bound to a tab, if it was opened from disk this session. */
  sourceNameFor(id: string) { return this.sourceBindings.get(id)?.displayName }

  /** Shows the bound source file in the system file manager. The host owns the path. */
  async revealSource(id: string) {
    const reveal = this.bridge.source?.reveal
    const binding = this.sourceBindings.get(id)
    if (!binding || !reveal) return false
    const result = await reveal({ handle: binding.handle })
    if (result.status !== 'ok') {
      if (result.status !== 'cancelled') this.failed(result)
      return false
    }
    return true
  }

  /** Called only after the existing Rust/WASM editing kernel has initialized. */
  get canResumeLatestWorkspace() {
    return !!this.bridge.workspace && this.generation === 0 && this.isDefaultBlank(this.currentDocument)
  }

  async resumeLatestWorkspace(recentId?: string) {
    if (!this.canResumeLatestWorkspace) return true
    const listed = recentId ? undefined : await this.bridge.workspace!.list({ limit: 1 })
    if (!this.canResumeLatestWorkspace || this.disposed) return false
    if (listed && listed.status !== 'ok') return listed.status === 'cancelled' ? false : this.failed(listed)
    const id = recentId ?? listed?.documents[0]?.id
    return id ? this.openWorkspaceAndWait(id) : true
  }

  async start(
    onPendingOpened?: () => void,
    { deferLatest = false, deferPending = false, onPendingDelegated }: { deferLatest?: boolean; deferPending?: boolean; onPendingDelegated?: (payload: DesktopDelegatedOpenResult) => Promise<boolean | void> | boolean | void } = {},
  ) {
    this.publish()
    let openedInitialDocument = false
    const result = await this.run('recover', async () => {
      if (this.bridge.live) {
        const initial = await this.bridge.live.initial()
        if (initial.status !== 'ok') return initial.status === 'cancelled' ? true : this.failed(initial)
        this.canOpenWindow = initial.canOpenWindow !== false
        if (initial.documentId && this.bridge.workspace) {
          const opened = await this.bridge.workspace.open({ id: initial.documentId })
          if (opened.status !== 'ok') return opened.status === 'cancelled' ? false : this.failed(opened)
          const document = await this.parse(opened.documentJson)
          if (initial.source && initial.documentId === document.id && !this.installTransferredSourceBinding(document.id, initial.source)) return false
          if (this.generation === 0 && !this.disposed) {
            const adopted = this.adoptWorkspace(document, opened)
            if (adopted) openedInitialDocument = true
            return adopted
          }
          return true
        }
      }
      const recovery = await this.bridge.readRecovery()
      if (recovery.status === 'cancelled') {
        if (this.bridge.workspace && this.canOpenWindow && this.generation === 0 && this.isDefaultBlank(this.currentDocument)) {
          if (interfacePreference.getSnapshot().rememberViewport) {
            const scope = await this.sessionScope.resolve()
            const persisted = this.generation === 0 && !this.disposed ? readPersistedWorkspaceSession(scope) : undefined
            const restored = persisted ? await resolveRestorableWorkspaceTabs(this.bridge.workspace, persisted, json => this.parse(json)) : undefined
            if (this.generation !== 0 || this.disposed) return true
            if (restored) {
              for (const tab of restored.tabs) this.editor.seedRestoredTabSelection?.(tab.id, tab.pageId, tab.selection)
              if (this.adoptWorkspace(restored.active.document, restored.active.opened)) {
                for (const tab of restored.tabs) if (tab.id !== restored.active.id) this.workspaceHeads.set(tab.id, tab.revision)
                this.tabsValue = restored.tabs.map(tab => ({ id: tab.id, name: tab.id === this.currentDocument.id ? this.currentDocument.name : tab.name, persisted: true, dirty: false }))
                this.tabListeners.forEach(listener => listener())
                if (restored.pruned) this.persistOpenTabSession()
                openedInitialDocument = true; return true
              }
              for (const tab of restored.tabs) this.editor.forgetWorkspaceTabView?.(tab.id)
            } else if (persisted) { writePersistedWorkspaceSession(null, scope) }
          } else if (!this.sessionScope.isResolved) { void this.sessionScope.resolve() }
        }
        if (!deferLatest && this.bridge.workspace && this.generation === 0 && this.isDefaultBlank(this.currentDocument)) {
          const listed = await this.bridge.workspace.list({ limit: 1 })
          if (listed.status !== 'ok') return listed.status === 'cancelled' ? true : this.failed(listed)
          const latest = listed.documents.filter((d) => !d.deleted).sort((a, b) => b.updatedAt - a.updatedAt)[0]
          if (latest && this.generation === 0) {
            const opened = await this.bridge.workspace.open({ id: latest.id })
            if (opened.status !== 'ok') return opened.status === 'cancelled' ? true : this.failed(opened)
            const document = await this.parse(opened.documentJson)
            if (this.generation === 0 && !this.disposed) return this.adoptWorkspace(document, opened)
          }
        }
        return true
      }
      if (recovery.status !== 'ok') return this.failed(recovery)
      const document = await this.parse(recovery.documentJson)
      // Startup is still interactive; an edit made while the native prompt was open must survive.
      const approved = await this.leave('recover')
      if (!this.authorized(approved)) return false
      if (!(await this.restore(document, recovery, approved))) return false
      openedInitialDocument = true
      this.editor.notify(this.supportsWorkspace ? '已恢复独立设计副本，将保存到本机文档库' : '已恢复未保存的设计副本；请保存到设计文件')
      return true
    })
    this.started = true
    if (openedInitialDocument) onPendingOpened?.()
    if (!deferPending && this.bridge.openPendingDocument && await this.openPending(onPendingDelegated)) onPendingOpened?.()
    if (this.editor.state.version !== 0 && this.dirty) await this.updateRecovery()
    return result
  }

  save(saveAs = false) { return this.run('save', async () => { const saved = await this.saveCurrent(saveAs); if (saved) desktopPet.event('save'); return saved }) }

  /** Native-confirmed MCP operations never commit/discard a pending input. Each
   * await and the final store/adoption boundary retain the original live fence. */
  automationWorkspace(method: 'workspace.open' | 'workspace.save' | 'workspace.restore', params: Record<string, unknown>, guard: WorkspaceAutomationGuard, signal: AbortSignal): Promise<WorkspaceDocument> {
    const fail = (code: string, message: string): never => { throw Object.assign(new Error(message), { code }) }
    const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,256}$/.test(value)
    const validMutation = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
    const validRevision = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1
    const expected = params.expectedStorageRevision
    if (!['workspace.open', 'workspace.save', 'workspace.restore'].includes(method) ||
      (method !== 'workspace.save' && !validId(params.id)) ||
      (method !== 'workspace.open' && (!validMutation(params.mutationId) || !(validRevision(expected) || method === 'workspace.save' && expected === null))) ||
      (method === 'workspace.restore' && !validRevision(params.revision))) return Promise.reject(Object.assign(new Error('Invalid workspace automation arguments'), { code: 'INVALID_PARAMS' }))
    if (this.active || this.operation !== 'idle' || this.workspacePending || this.workspaceDeltaPending) return Promise.reject(Object.assign(new Error('Another save or unresolved write is pending'), { code: 'BUSY' }))
    const store = this.bridge.workspace
    if (!store) return Promise.reject(Object.assign(new Error('Local workspace storage is unavailable'), { code: 'WORKSPACE_UNAVAILABLE' }))
    const generation = this.generation
    const check = () => {
      if (signal.aborted) throw signal.reason ?? Object.assign(new Error('Request cancelled'), { code: 'CANCELLED' })
      if (this.disposed || this.closeSnapshot !== undefined || this.currentDocument.id !== guard.documentId || this.editor.sessionGeneration !== guard.session) fail('STALE_SESSION', 'The editor session changed')
      if (!Number.isSafeInteger(guard.expectedRevision) || this.editor.state.version !== guard.expectedRevision || this.generation !== generation) fail('REVISION_CONFLICT', 'The editor or a draft changed; current content is preserved')
      if (this.editor.state.busy) fail('BUSY', 'The editor is busy')
      if (hasPendingEdits(this.editor)) fail('PENDING_EDITS', 'Finish pending input first; the draft is preserved')
      if (this.editor.interactionActive) fail('INTERACTION_ACTIVE', 'Finish or cancel the current gesture')
      if (method !== 'workspace.save' && this.dirty) fail('DIRTY_DOCUMENT', 'Save the current document before navigation or restoration')
      if (method === 'workspace.save' || method === 'workspace.restore') {
        const block = this.historyWriteBlockCode(method === 'workspace.save' ? guard.documentId : params.id as string)
        if (block) fail(block, method === 'workspace.restore' ? READONLY_HISTORY_MESSAGES.restore : '当前文档为只读或已锁定，不能保存。')
      }
    }
    try { check() } catch (error) { return Promise.reject(error) }
    this.recoverySave.cancel()
    this.operation = method === 'workspace.save' ? 'save' : 'open'
    this.publish()
    const unwrap = <T extends WorkspaceDocument>(result: DesktopResult<T>): T => {
      if (result.status === 'ok') return result
      if (result.status === 'cancelled') return fail('CANCELLED', 'The workspace operation was cancelled')
      return fail(result.code, result.message)
    }
    const metadata = ({ id, name, revision, hash, updatedAt, deleted }: WorkspaceDocument): WorkspaceDocument => ({ id, name, revision, hash, updatedAt, deleted })
    const task = Promise.resolve().then(async () => {
      await this.recoveryQueue
      check()
      if (this.workspacePending) fail('BUSY', 'An earlier save outcome is unresolved; settle it before another automation write')
      if (method === 'workspace.save') {
        if ((this.workspaceHeads.get(guard.documentId) ?? null) !== expected) fail('STORAGE_REVISION_CONFLICT', 'The saved revision changed')
        const snapshot = await this.captureSnapshot()
        const documentJson = await materializeDocumentJson(snapshot.encoding)
        check()
        const submitted = { documentJson, encoding: snapshot.encoding, expectedRevision: expected as number | null, mutationId: params.mutationId as string, generation: snapshot.generation, id: snapshot.document.id }
        this.workspacePending = submitted
        const response = await store.commit({ documentJson: submitted.documentJson, expectedRevision: submitted.expectedRevision, mutationId: submitted.mutationId })
        if (rejectedWorkspaceWrite(response)) this.workspacePending = undefined
        const saved = unwrap(response)
        if (saved.id !== submitted.id || !validRevision(saved.revision)) fail('INVALID_RESPONSE', 'The saved snapshot acknowledgement is invalid')
        this.workspacePending = undefined
        this.workspaceHeads.set(saved.id, saved.revision)
        // Acknowledging exact older bytes never marks a newer edit as saved.
        if (!this.disposed && this.currentDocument.id === submitted.id) {
          this.baselineGeneration = submitted.generation; this.setBaselineText(submitted.encoding); this.baselineDocument = undefined
          this.displayName = saved.name; this.error = undefined; this.conflict = false; this.conflictSource = undefined; this.publish()
        }
        check()
        return metadata(saved)
      }
      const id = params.id as string
      if (method === 'workspace.open') {
        const opened = unwrap(await store.open({ id }))
        check()
        const document = await this.parse(opened.documentJson)
        check()
        if (!this.adoptWorkspace(document, opened)) fail('EDITOR_REJECTED', 'The editor could not adopt the saved document')
        return metadata(opened)
      }
      // Validate the historical design before requesting the durable restore.
      const historical = unwrap(await store.open({ id, revision: params.revision as number }))
      check(); await this.parse(historical.documentJson); check()
      const restored = unwrap(await store.restore({ id, revision: params.revision as number, expectedRevision: expected as number, mutationId: params.mutationId as string }))
      try { check() } catch (error) { this.editor.notify('历史版本已恢复到本机库；当前画布已保留，请重新打开查看', { key: 'revisionRestoredCanvasKept' }); throw error }
      const document = await this.parse(restored.documentJson)
      check()
      this.editor.forgetDocumentHistory?.(id)
      if (!this.adoptWorkspace(document, restored, false, true, true, undefined, false, false)) fail('EDITOR_REJECTED', 'The restored design could not be adopted; the current editor is preserved')
      return metadata(restored)
    }).finally(() => {
      this.active = null; this.operation = 'idle'; this.publish(); this.scheduleTabRetry()
      if (this.started && this.dirty) this.scheduleRecovery()
    })
    this.active = task
    return task
  }

  saveCopy() {
    return this.run('save', () => this.copyToWorkspace())
  }

  duplicateDocument() {
    return this.run('new', async () => {
      if (!this.bridge.workspace || !this.authorized(await this.leave('open'))) return false
      return this.copyToWorkspace()
    })
  }

  private async copyToWorkspace() {
    const workspace = this.bridge.workspace
    if (!workspace || this.editor.settleOwnedPropertyPreview?.('save') === false || this.editor.interactionActive || !commitPendingEdits(this.editor)) return false
    const generation = this.generation
    const current = () => !this.disposed && this.generation === generation && !this.editor.state.busy &&
      !this.editor.interactionActive && !this.editor.propertyPreviewActive && !hasPendingEdits(this.editor)
    let submitted = this.workspaceCopyPending
    if (!submitted) {
      const document = { ...this.currentDocument, id: crypto.randomUUID(), name: duplicateName(this.currentDocument.name, interfacePreference.getSnapshot().locale) }
      const documentJson = await this.encode(document)
      if (!current()) return false
      // An uncertain acknowledgement can be retried with the same copy and mutation IDs.
      submitted = this.workspaceCopyPending = { document, documentJson, mutationId: crypto.randomUUID() }
    }
    if (!current()) return false
    const { document, documentJson, mutationId } = submitted
    const result = await workspace.commit({ documentJson, expectedRevision: null, mutationId })
    if (result.status !== 'ok') {
      if (result.status === 'cancelled' || rejectedWorkspaceWrite(result)) this.workspaceCopyPending = undefined
      return result.status === 'cancelled' ? false : this.failed(result)
    }
    const saved = { ...result, documentJson }
    this.assertWorkspace(document, saved)
    this.workspaceCopyPending = undefined
    desktopPet.event('save')
    this.workspaceHeads.set(result.id, result.revision)
    if (!current()) {
      if (!this.disposed) this.editor.notify('本机副本已保存；当前新修改已保留', { key: 'localCopySavedWithChanges' })
      return true
    }
    this.workspacePending = undefined
    return this.adoptWorkspace(document, saved)
  }


  open() { return this.openFile(() => this.bridge.openDocument()) }
  async openDialog(): Promise<
    | { status: 'opened' }
    | { status: 'cancelled' }
    | { status: 'error'; message: string }
    | { status: 'delegated'; payload: DesktopDelegatedOpenResult }
    | { status: 'delegated-files'; payloads: DesktopOpenDialogFileResult[] }
  > {
    const open = this.bridge.openFileDialog
    if (!open) {
      const opened = await this.open()
      if (opened) return { status: 'opened' }
      return this.error ? { status: 'error', message: this.error } : { status: 'cancelled' }
    }
    let delegated: DesktopDelegatedOpenResult | undefined
    let delegatedFiles: DesktopOpenDialogFileResult[] | undefined
    const opened = await this.openFile(async () => {
      const result = await open()
      if (result.status !== 'ok') return result
      if (result.kind === 'files') {
        delegatedFiles = result.files
        return { status: 'cancelled' }
      }
      if (result.kind === 'fd') return result
      delegated = result
      return { status: 'cancelled' }
    })
    if (delegatedFiles) return { status: 'delegated-files', payloads: delegatedFiles }
    if (delegated) return { status: 'delegated', payload: delegated }
    if (opened) return { status: 'opened' }
    return this.error ? { status: 'error', message: this.error } : { status: 'cancelled' }
  }
  openPicked(file: File) {
    const open = this.bridge.openPickedFile
    return open ? this.openFile(() => open(file), true) : Promise.resolve(false)
  }
  async openPending(
    onDelegated?: (payload: DesktopDelegatedOpenResult) => Promise<boolean | void> | boolean | void,
  ): Promise<boolean> {
    if (onDelegated && this.bridge.openPendingImport) {
      const imported = await this.bridge.openPendingImport()
      if (imported.status === 'error') return this.failed(imported)
      if (imported.status === 'ok') {
        if (this.disposed) return false
        const delegatedResult = await onDelegated(imported)
        const handled = delegatedResult === true
        if (delegatedResult !== false && (imported.pendingCount || 0) > 0 && imported.kind !== 'large' && !this.disposed) {
          void this.openPending(onDelegated)
        }
        return handled
      }
    }
    if (!this.bridge.openPendingDocument) return false
    let remaining = 0
    let delegated: DesktopDelegatedOpenResult | undefined
    const opened = await this.openFile(async () => {
      const result = await this.bridge.openPendingDocument!()
      if (result.status !== 'ok') return result
      remaining = result.pendingCount || 0
      if ('kind' in result && (result.kind === 'import' || result.kind === 'image' || result.kind === 'large')) {
        delegated = result
        return { status: 'cancelled' }
      }
      return result as DesktopResult<DesktopFile>
    })
    let handled = opened
    if (delegated && onDelegated && !this.disposed) {
      const delegatedResult = await onDelegated(delegated)
      handled = delegatedResult === true
      if (delegatedResult !== false && remaining > 0 && !this.disposed) void this.openPending(onDelegated)
    } else if (opened && remaining > 0 && !this.disposed) {
      void this.openPending(onDelegated)
    }
    return handled
  }

  openCatalogFile(request: { directoryHandle: string; fileId: string }) {
    // A catalog row is metadata only. The host resolves a currently granted root and file.
    return this.openFile(() => this.bridge.openCatalogFile(request), true)
  }

  private openFile(read: () => Promise<DesktopResult<DesktopFile>>, hasSelection = false) {
    return this.runOpening('open', async begin => {
      if (hasSelection) begin()
      let result: DesktopResult<DesktopFile> | undefined = await read()
      if (this.disposed || result.status === 'cancelled') return false
      if (result.status !== 'ok') return this.failed(result)
      const progress = begin(); this.assertFile(result)
      const decodingGeneration = this.generation
      const { handle, displayName, sourceKey, readonly, externalLock } = result
      const parsePromise = this.parse(result.documentJson)
      result = undefined // Drop the host envelope before suspending for the prepared rows.
      let document = await parsePromise
      if(this.disposed||this.generation!==decodingGeneration){this.editor.notify('读取期间设计有新修改，当前画布已保留；请重试', { key: 'readChanged' });return false}
      const approved = await this.leave('open')
      if (!this.authorized(approved)) return false
      const boundSource = sourceKey !== undefined
        ? [...this.sourceBindings].find(([, binding]) => binding.sourceKey === sourceKey || binding.handle === handle)
        : [...this.sourceBindings].find(([id, binding]) => id === document.id || binding.handle === handle)
      if (boundSource) {
        const [boundSourceId, boundBinding] = boundSource; if (handle !== boundBinding.handle) void this.bridge.releaseDocument?.({ handle, forget: true })
        if (!(await this.focusSourceTab(boundSourceId))) return false
        this.applyReadonly(boundSourceId, sourceReadonlyMessage(readonly, externalLock))
        return true
      }
      let importedCopy = false
      if (this.bridge.workspace) {
        const store = this.bridge.workspace
        const existing = await (store.head ? store.head({ id: document.id }) : store.open({ id: document.id }))
        if (!this.authorized(approved)) return false
        if (existing.status === 'ok') {
          // A different disk path with the same document ID is still an import.
          document = forkPreparedDocument(document)
          importedCopy = true
        } else if (existing.status !== 'error' || existing.code !== 'WORKSPACE_NOT_FOUND') {
          return existing.status === 'cancelled' ? false : this.failed(existing)
        }
      }
      const readonlyMessage = importedCopy ? undefined : sourceReadonlyMessage(readonly, externalLock)
      this.openingPortable = !importedCopy && !this.bridge.source
      this.openingReadonly = readonlyMessage
      if (importedCopy) void this.bridge.releaseDocument?.({ handle })
      const loaded = this.load(document, (!importedCopy && !this.bridge.source) || !this.supportsWorkspace, handle, displayName)
      this.openingPortable = false
      this.openingReadonly = undefined
      if (!loaded) return false
      const adoptedGeneration = this.generation
      const adoptedId = this.currentDocument.id
      progress?.adopted()
      // Publish the validated canvas synchronously before pinning its grant. No awaited gap
      // can authorize discarding a newer edit, and later IPC commands cannot overtake this one.
      const accepted = await this.bridge.acceptDocument({ handle })
      if (accepted.status !== 'ok') {
        this.handle = undefined
        this.baselineGeneration = null
        this.setBaselineText(null)
        this.baselineDocument = undefined
        this.publish()
        this.editor.notify('设计内容已打开，但文件句柄确认失败；请另存为设计文件', { key: 'openHandleUnavailable' })
        return false
      }
      if (!importedCopy && this.bridge.source) {
        const savedText = this.serializedText ?? (await this.captureSnapshot()).encoding
        this.bindSource(adoptedId, handle, displayName, sourceKey, readonlyMessage, adoptedGeneration, savedText)
      }
      await this.updateRecovery()
      if (this.supportsWorkspace && this.error) return false
      this.editor.notify(importedCopy ? '已导入独立本机副本；原文件与已有文档均已保留' : '已打开本机设计文件')
      return true
    })
  }

  private deferPostAdoptPersistence(adoptedGeneration: number): Promise<void> {
    if (
      this.disposed ||
      this.generation !== adoptedGeneration ||
      this.closeSnapshot !== undefined ||
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function' ||
      (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) ||
      'clock' in setTimeout ||
      '_isMockFunction' in setTimeout
    ) {
      return Promise.resolve()
    }
    return new Promise<void>(resolve => {
      let settled = false
      let raf1 = 0
      let raf2 = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      let observer: MutationObserver | undefined
      const cancelRaf = typeof window.cancelAnimationFrame === 'function'
        ? window.cancelAnimationFrame.bind(window)
        : undefined
      const finish = () => {
        if (settled) return
        settled = true
        if (this.wakePostAdoptDeferral === finish) this.wakePostAdoptDeferral = undefined
        clearTimeout(deadline)
        observer?.disconnect()
        observer = undefined
        if (raf1 && cancelRaf) cancelRaf(raf1)
        if (raf2 && cancelRaf) cancelRaf(raf2)
        if (timer !== undefined) clearTimeout(timer)
        resolve()
      }
      const frameSettled = () =>
        typeof document !== 'undefined' &&
        !!document.querySelector(
          '.kernel-tiles[data-detail-ready="true"], .kernel-presentation[data-presentation-state="error"], .source-board-navigation[data-has-canvas="true"]',
        )
      // Hidden windows may never deliver either animation frame.
      const deadline = setTimeout(finish, 2500)
      this.wakePostAdoptDeferral = finish
      raf1 = window.requestAnimationFrame(() => {
        raf1 = 0
        if (settled || this.disposed || this.generation !== adoptedGeneration) {
          finish()
          return
        }
        raf2 = window.requestAnimationFrame(() => {
          raf2 = 0
          if (settled || this.disposed || this.generation !== adoptedGeneration) {
            finish()
            return
          }
          if (typeof document === 'undefined' || !document.querySelector('.kernel-tiles')) {
            timer = setTimeout(finish, 120)
            return
          }
          if (frameSettled()) {
            timer = setTimeout(finish, 16)
            return
          }
          if (typeof MutationObserver === 'function' && document.body) {
            observer = new MutationObserver(() => {
              if (!settled && frameSettled()) {
                observer?.disconnect()
                observer = undefined
                if (timer !== undefined) clearTimeout(timer)
                timer = setTimeout(finish, 16)
              }
            })
            observer.observe(document.body, { attributes: true, subtree: true, childList: true })
          }
        })
      })
    })
  }

  private async finishNewDocument(onAdopted?: () => void) {
    // A fresh blank is not an intentionally saved library document yet.
    // Leaving it asks whether to keep it instead of silently keeping a draft.
    if (this.supportsWorkspace && this.isDefaultBlank(this.currentDocument))
      this.localDrafts.add(this.currentDocument.id)
    const adoptedGeneration = this.generation
    this.postAdoptPersisting = true
    try {
      // The editor now owns the new document. Keep the file-operation lock
      // for the write, and publish the editable canvas before showing it.
      this.publish()
      onAdopted?.()
      if (onAdopted) await this.deferPostAdoptPersistence(adoptedGeneration)
      await this.updateRecovery()
    } finally {
      this.wakePostAdoptDeferral = undefined
      this.postAdoptPersisting = false
    }
    if (!this.disposed && this.generation === adoptedGeneration)
      this.editor.notify(this.supportsWorkspace ? (this.dirty ? '编辑后将自动保存到本机文档库' : '新设计已保存到本机文档库') : '新设计尚未保存到文件')
    return true
  }

  replace(document: DesignDocument | PreparedDocument, canAdopt: () => boolean = () => true, onAdopted?: () => void) {
    return this.run('new', async () => {
      if (!canAdopt()) return false
      if (!kernelLayoutReady()) {
        await ensureKernelLayoutEngine()
        if (!canAdopt()) return false
      }
      const prepared = documentStage(DocumentStage.prepare, () => ensurePreparedDocument(document))
      const approved = await this.leave('new')
      if (!this.authorized(approved) || !canAdopt()) return false
      if (!this.load(prepared, false)) return false
      return this.finishNewDocument(onAdopted)
    })
  }

  /** Opens a new design in an additional workspace tab while the current
   * working copy (including a modified local draft) stays intact in its tab.
   * Ordinary tab navigation flushes the outgoing document without a leave
   * prompt instead of borrowing replace()'s destructive single-tab confirm. */
  newDocument(document: DesignDocument | PreparedDocument, canAdopt: () => boolean = () => true, onAdopted?: () => void) {
    return this.run('new', async () => {
      if (!canAdopt()) return false
      if (!kernelLayoutReady()) {
        await ensureKernelLayoutEngine()
        if (!canAdopt()) return false
      }
      const prepared = documentStage(DocumentStage.prepare, () => ensurePreparedDocument(document))
      const approved = await this.leave('open')
      if (!this.authorized(approved) || !canAdopt()) return false
      if (!this.load(prepared, false)) return false
      return this.finishNewDocument(onAdopted)
    })
  }

  recover() {
    return this.runOpening('recover', async begin => {
      const result = await this.bridge.readRecovery()
      if (result.status === 'cancelled') return false
      if (result.status !== 'ok') return this.failed(result)
      const progress = begin()
      const document = await this.parse(result.documentJson)
      const approved = await this.leave('recover')
      if (!this.authorized(approved)) return false
      if (!(await this.restore(document, result, approved))) return false
      progress?.adopted()
      await this.updateRecovery()
      this.editor.notify('已恢复未保存的设计副本；原文件未改动', { key: 'copyRecovered' })
      return true
    })
  }

  get closeReady() {
    return this.closeSnapshot !== undefined && this.closeSnapshot === this.generation && !this.editor.state.busy && !hasPendingEdits(this.editor)
  }

  cancelClose() {
    if (this.closeSnapshot === undefined) return
    this.closeSnapshot = undefined
    this.operation = 'idle'
    this.publish()
    if (this.started && this.dirty) this.scheduleRecovery()
  }

  requestClose(): Promise<boolean> {
    if (this.postAdoptPersisting && this.active) {
      this.wakePostAdoptDeferral?.()
      return this.active.then(() => this.requestClose())
    }
    return this.run('close', async () => {
      const approved = await runWindowClose(this as unknown as WindowCloseHost)
      if (approved) {
        await this.sessionScope.resolve()
        this.editor.flushCameraState?.()
        this.persistOpenTabSession()
      }
      return approved
    })
  }

  dispose() {
    this.disposed = true; this.workspaceMergeHold = undefined
    this.releaseSessionLifecycle?.(); this.releaseSessionLifecycle = undefined
    this.resetResidentCodec()
    this.wakePostAdoptDeferral?.()
    this.workspaceCopyPending = undefined
    this.workspacePending = undefined
    this.workspaceDeltaPending = undefined
    this.cancelTabRequest()
    this.workspacePager.clear()
    this.workspaceHeads.clear()
    this.workspacePreviews.clear()
    this.presentedWorkspaceRevisions.clear()
    this.visitPreview = undefined
    this.workspaceDeltaBase = undefined
    this.residentEncoder = undefined
    for (const controller of this.documentPreparations) controller.abort()
    this.documentPreparations.clear()
    this.recoveryHandles.clear()
    this.tabListeners.clear()
    cancelPendingOperations(this.editor)
    this.recoverySave.cancel()
    if (this.sourceCompareTimer !== undefined) clearTimeout(this.sourceCompareTimer)
    this.sourceCompareTimer = undefined
    this.unsubscribe()
    this.unsubscribeDrafts()
    this.unsubscribeEdits?.()
    this.unsubscribeFile?.()
    this.sourceSavedText.clear()
    this.sourceBindings.clear(); this.sourceReadonly.clear(); this.sourceMissing.clear(); this.sourceSavedGeneration.clear(); this.sourceDirtyDocuments.clear(); this.externalChangedDocuments.clear(); this.editedDocuments.clear(); this.localDrafts.clear(); this.discardedDrafts.clear()
  }

  private observe() {
    const authored = this.editor.authoredDocument ?? this.editor.state.doc
    if (this.suppressObservation) return
    this.resumeRecoveryAfterInput()
    // Pointer previews publish a replacement root at the existing revision.
    // Storage owns the last committed root until commit or cancel. Otherwise
    // committing that same preview looks like an in-place authored mutation
    // and discards the acknowledged incremental encoder.
    if (this.editor.state.version === this.currentVersion &&
        (authored === this.currentDocument || (this.editor.interactionActive && authored.id === this.currentDocument.id))) {
      if ((authored !== this.currentDocument || this.lastDirty !== undefined) && this.lastDirty !== this.windowDirty) this.publish()
      return
    }
    // A versioned in-place replacement has no immutable delta baseline.
    if (authored === this.currentDocument) this.resetResidentCodec()
    this.currentDocument = authored
    this.currentVersion = this.editor.state.version
    this.editedDocuments.add(this.currentDocument.id)
    if (this.sourceBindings.has(this.currentDocument.id)) this.sourceDirtyDocuments.add(this.currentDocument.id)
    this.advanceGeneration()
    this.publish()
    if (this.sourceBindings.has(this.currentDocument.id) && this.sourceSavedText.has(this.currentDocument.id) &&
        !this.editor.interactionActive && !hasPendingEdits(this.editor)) {
      this.scheduleSourceBaselineReconcile()
    }
    if (this.started && !this.recoveryPaused && this.operation === 'idle') this.scheduleRecovery()
  }

  private publish() {
    if (this.disposed) return
    if (this.lastDirty !== this.windowDirty) {
      this.lastDirty = this.windowDirty
      void this.bridge.setDirty(this.windowDirty).catch((error) => {
        this.editor.notify(`桌面关闭保护同步失败：${String(error)}`)
      })
    }
    const currentDirty = (this.dirty && !this.isPristineBlank) || this.sourceDirty
    const currentTab: WorkspaceTab = {
      id: this.currentDocument.id,
      name: this.currentDocument.name,
      persisted: this.workspaceHeads.has(this.currentDocument.id),
      dirty: currentDirty,
    }
    const existing = this.tabsValue.find(t => t.id === currentTab.id)
    const dirtyChanged = this.tabsValue.some(t => {
      const nextDirty = t.id === currentTab.id ? currentDirty : this.tabNeedsConfirmation(t.id)
      return Boolean(t.dirty) !== nextDirty
    })
    if (!existing || existing.name !== currentTab.name || existing.persisted !== currentTab.persisted || Boolean(existing.dirty) !== currentDirty || dirtyChanged) {
      const base = existing ? this.tabsValue.map(t => t.id === currentTab.id ? currentTab : t) : [...this.tabsValue, currentTab]
      this.tabsValue = base.map(t => ({
        ...t,
        dirty: t.id === currentTab.id ? currentDirty : this.tabNeedsConfirmation(t.id),
      }))
      this.tabListeners.forEach(listener => listener())
    }
    // Property preview pixels never become recovery snapshots. Identical status
    // must not force App and its entire panel tree through every sample.
    const status = this.status
    if (!this.publishedStatus || (Object.keys(status) as (keyof DesktopStatus)[])
      .some(key => status[key] !== this.publishedStatus![key])) {
      this.publishedStatus = status
      this.onStatus(status)
    }
  }

  /** Home writes share the gate but never clear the current editor's conflict/error banner. */
  private runHomeWrite<T = boolean>(action: () => Promise<T>): Promise<T | false> {
    const trace = beginEditorAction(this.editor, CanvasAction.save, ActionSource.lifecycle, 303); if (this.active || this.disposed || this.closeSnapshot !== undefined || this.workspaceMergeHold) { trace.result(ActionOutcome.blocked, ActionReason.busy); trace.finish(); return Promise.resolve(false) }
    const previousOperation = this.operation; this.operation = 'save'; this.publish()
    const task = Promise.resolve().then(action).then(result => { trace.result(result ? ActionOutcome.observed : ActionOutcome.cancelled, result ? ActionReason.none : ActionReason.unobserved); return result }).catch((error: unknown) => { trace.result(ActionOutcome.rejected, ActionReason.validation); throw error }).finally(() => { trace.finish(); if (this.active === task) this.active = null; this.operation = previousOperation; this.publish(); this.scheduleTabRetry() })
    this.active = task; return task
  }

  private run<T = boolean>(operation: DesktopStatus['operation'], action: () => Promise<T>, managedOpening = false): Promise<T | false> {
    const trace = beginEditorAction(this.editor, operation === 'save' ? CanvasAction.save : operation === 'new' ? CanvasAction.newDocument : CanvasAction.import, ActionSource.lifecycle, 300 + ['save','new','open','recover','close'].indexOf(operation))
    if (this.active || this.disposed || this.closeSnapshot !== undefined || this.workspaceMergeHold) {
      trace.result(ActionOutcome.blocked, ActionReason.busy)
      trace.finish()
      if (this.active && !this.disposed && operation === 'open') {
        this.editor.notify('另一个文件操作正在进行，请稍后重试', { key: 'fileOperationBusy' })
      }
      return Promise.resolve(false)
    }
    if (operation !== 'save') cancelPendingOperations(this.editor)
    this.recoverySave.cancel()
    this.operation = operation
    this.managedOpening = managedOpening
    this.error = undefined
    this.conflict = false; this.conflictSource = undefined
    this.publish()
    // Enter the gate synchronously so repeated clicks cannot open multiple dialogs/writes.
    let completed = false
    const task = Promise.resolve().then(async () => {
      // A native dialog must not race an older journal write through the host's exclusive gate.
      await documentStageAsync(DocumentStage.recoveryWait, () => this.recoveryQueue)
      return action()
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return false
      trace.result(ActionOutcome.rejected, ActionReason.validation)
      return this.failed({ status: 'error', code: 'RENDERER_ERROR', message: String(error) })
    }).then((result) => { completed = !!result; trace.result(result ? ActionOutcome.observed : this.error ? ActionOutcome.rejected : ActionOutcome.cancelled, result ? ActionReason.none : this.error ? ActionReason.validation : ActionReason.unobserved); return result }).finally(() => {
      trace.finish()
      this.active = null
      // Only a confirmed whole-window close (closeSnapshot) retains the
      // blocked 'close' state. Per-tab close discards share no such snapshot
      // and must always return the session to idle.
      const windowClosing = operation === 'close' && completed && this.closeSnapshot !== undefined
      this.operation = windowClosing ? 'close' : 'idle'
      this.managedOpening = false
      this.publish()
      this.scheduleTabRetry()
      // Cancelled dialogs and failed saves still need the latest recovery snapshot.
      if (this.started && this.dirty && !windowClosing) this.scheduleRecovery()
    })
    this.active = task
    return task
  }

  private async parse(input: unknown, returning?: WorkspaceDocument) {
    let json = nativeDesignJson(input)
    input = undefined
    if (json.length >= LARGE_DOCUMENT_RECLAIM_BYTES) {
      // Keep only the requested tab's known revision until Editor.load checks exact content.
      const keep = returning && returning.id === this.tabRequest?.id && this.workspaceHeads.get(returning.id) === returning.revision
      this.workspacePager.clear(); this.workspacePreviews.clear(); this.visitPreview = undefined
      this.releaseInactiveTabMemory(keep ? returning.id : undefined)
      this.residentEncoder?.releaseRetainedText(); reclaimRendererIdleMemory()
    }
    // Home loads the bundled layout font lazily. Await it before selecting the worker runtime.
    if (!kernelLayoutReady()) await ensureKernelLayoutEngine()
    const preparationRuntime = documentPreparationRuntime()
    const codec = Object.getOwnPropertyDescriptor(this.bridge, 'documentCodec')?.value as DesktopBridge['documentCodec']
    // Only this installed, frozen version1 preload declares exact JSON.parse.
    // Unknown/custom/foreign codec owners retain their original decode contract.
    if (codec && Object.isFrozen(this.bridge) && Object.isFrozen(codec) &&
        typeof window !== 'undefined' && window.coreDesktop === this.bridge &&
        Object.getOwnPropertyDescriptor(this.bridge, 'version')?.value === 1 &&
        Object.getOwnPropertyDescriptor(codec, 'decoding')?.value === 'json-parse-v1' &&
        typeof Object.getOwnPropertyDescriptor(codec, 'decode')?.value === 'function') {
      // Production browser workers own the full admission/layout/validation,
      // not merely JSON.decode. Preserve altered host-prototype semantics and
      // non-browser hosts on the previous synchronous path. Unknown/dev build
      // identity, custom assets or absent runtime digests also stay on that path.
      if (typeof Worker !== 'undefined' && preparationRuntime && !('toJSON' in Object.prototype) && !('toJSON' in Array.prototype) &&
          Object.getPrototypeOf(Array.prototype) === Object.prototype) {
        const generation = this.generation, version = this.editor.state.version
        const document = this.currentDocument, session = this.editor.sessionGeneration
        const controller = new AbortController()
        const current = () => !this.disposed && this.generation === generation && this.currentDocument === document &&
          this.editor.state.version === version && this.editor.sessionGeneration === session
        this.documentPreparations.add(controller)
        try {
          return await documentStageAsync(DocumentStage.prepare, () =>
            documentStageAsync(DocumentStage.rawJsonPrepare, () => prepareDocumentJsonInWorker(json,
              { documentId: document.id, version, generation, session: session ?? null }, controller.signal, current, () => { json = '' }), json.length), json.length)
        } catch (error) {
          // Only this controlled worker's attempt-local source failure permits
          // the installed codec's original error transport. Never admit its graph.
          if (!controller.signal.aborted && current() && consumeDocumentPreparationSourceFailure(error))
            await documentStageAsync(DocumentStage.decode, () => codec.decode(json), json.length)
          throw error
        } finally { this.documentPreparations.delete(controller) }
      }
      // Match document-codec-worker's raw UTF-8 bound/error before parsing; the
      // shared admission also checks its canonical serialized byte bound.
      const syntaxFailureAttempt = {}
      let rawSizeFailure = false
      try {
        return documentStage(DocumentStage.prepare, () =>
          documentStage(DocumentStage.rawJsonPrepare, () => {
            try { assertDocumentJson(json) } catch (error) { rawSizeFailure = true; throw error }
            return prepareDocumentJson(json, syntaxFailureAttempt)
          }, json.length), json.length)
      } catch (error) {
        // Preserve the installed codec's transport error class/message on bad
        // JSON or raw size. Never admit its returned object on this path. Only
        // the private JSON.parse failure witness can authorize this retry;
        // kernel, validation, allocation and unrelated SyntaxErrors fail once.
        if (rawSizeFailure || consumeDocumentJsonSyntaxFailure(error, syntaxFailureAttempt))
          await documentStageAsync(DocumentStage.decode, () => codec.decode(json), json.length)
        throw error
      }
    }
    const decoded = await documentStageAsync(DocumentStage.decode, async () => {
      if (this.bridge.documentCodec) return hydrateDocumentValue(await this.bridge.documentCodec.decode(json))
      assertDocumentJson(json)
      return parseDocumentJson(json)
    }, json.length)
    return documentStage(DocumentStage.prepare, () => prepareDocument(decoded), json.length)
  }

  private isDefaultBlank(document: DesignDocument) {
    return (document.name === '未命名设计' || document.name === 'Untitled') && document.pages.length === 1 &&
      document.pages[0].children.length === 0 && Object.keys(document.nodes).length === 0
  }

  private assertFile(file: { handle: string; displayName: string }) {
    if (!file.handle || typeof file.handle !== 'string' || typeof file.displayName !== 'string')
      throw new Error('原生文件响应无效；当前设计已保留')
  }

  private load(document: DesignDocument | PreparedDocument, persisted: boolean, handle?: string, name?: string, preserveView=false, restoreHistory=false) {
    this.visitPreview = undefined
    this.previewHead = undefined
    this.workspaceDeltaBase = undefined
    // Plain-object callers (including saveCopy) need the same private owner
    // proof as pre-prepared paths. Editor.load consumes this token without a
    // second preparation or serialization.
    document = ensurePreparedDocument(document)
    const adoptedOwner = preparedDocumentAdoptionOwner(document)
    // Only the installed JSON.stringify codec (or the exact local fallback) can
    // use this certificate. Unknown/custom encoders keep the existing encode path.
    const encoding = !this.bridge.documentCodec || this.bridge.documentCodec.encoding === 'json-stringify-v1'
      ? preparedDocumentEncoding(document) : undefined
    const previousVersion = this.editor.state.version, previousSession = this.editor.sessionGeneration
    const previousGeneration = this.generation
    this.suppressObservation = true
    const restoreWorkspaceTab = !!this.bridge.workspace
    try {
      if (!documentStage(DocumentStage.adoption, () => this.editor.load(document, preserveView, restoreWorkspaceTab, restoreHistory))) return false
    } finally { this.suppressObservation = false }
    if (!preserveView && this.editor.preservedViewSession !== this.editor.sessionGeneration) {
      this.editor.requestInitialFit?.()
    }
    // Editor.load publishes synchronously. A listener may edit even the same
    // root object or start another load while normal observation is suppressed.
    // Ownership alone cannot prove that the adopted bytes are still current.
    const unchangedAdoption = this.editor.state.version === previousVersion + 1 &&
      (previousSession === undefined ? this.editor.sessionGeneration === undefined
        : this.editor.sessionGeneration === previousSession + 1) &&
      this.generation === previousGeneration &&
      !!adoptedOwner?.(this.editor.state.doc)
    const previousId = this.currentDocument.id
    if (previousId !== this.editor.state.doc.id && !this.workspaceHeads.has(previousId))
      this.tabsValue = this.tabsValue.filter(t => t.id !== previousId)
    const adoptedId = this.editor.state.doc.id
    if (previousId !== adoptedId) this.resetResidentCodec()
    this.currentDocument = this.editor.authoredDocument ?? this.editor.state.doc
    this.currentVersion = this.editor.state.version
    this.advanceGeneration()
    // An imported document is still dirty until storage acknowledges it, but
    // its exact post-layout bytes already exist. Reuse them for the first save
    // instead of cloning the whole object through the desktop codec again.
    // The same adoption fences protect this current-snapshot cache; future
    // versioned edits advance generation and must obtain their own encoding.
    if (unchangedAdoption && encoding) {
      const reusedJson = documentStage(DocumentStage.snapshotReuse, () => encoding.json, encoding.json.length)
      this.serializedText = { json: reusedJson }
      this.serializedGeneration = this.generation
      const codec = this.bridge.documentCodec
      if (codec?.encoding === 'json-stringify-v1' && codec.encodeIncremental) {
        // Keep the certified base for the first edit's incremental save. A new
        // owner also isolates outstanding encodes from the preceding document.
        this.residentEncoder = new ResidentDocumentEncoder(request => codec.encodeIncremental!(request),
          { document: this.currentDocument, json: reusedJson })
      }
    }
    this.pristineBlankGeneration = !persisted && unchangedAdoption && this.isDefaultBlank(this.currentDocument)
      ? this.generation : null
    // The kernel may canonicalize an already validated document when it opens it.
    const persistedUnchanged = persisted && unchangedAdoption
    this.baselineGeneration = persistedUnchanged ? this.generation : null
    const certifiedJson = persistedUnchanged && encoding
      ? documentStage(DocumentStage.baselineReuse, () => encoding.json, encoding.json.length) : undefined
    this.setBaselineText(certifiedJson === undefined ? null : { json: certifiedJson })
    this.baselineDocument = persistedUnchanged && certifiedJson === undefined ? this.currentDocument : undefined
    const sourceBinding = !handle ? this.sourceBindings.get(adoptedId) : undefined
    this.handle = handle ?? sourceBinding?.handle
    this.portableFile = !!handle && this.openingPortable
    this.externalChange = handle ? false : this.externalChangedDocuments.has(adoptedId); this.fileMissing = this.sourceMissing.has(adoptedId); this.sourceChanged = false
    const readonlyMessage = handle ? this.openingReadonly : this.sourceReadonly.get(adoptedId)
    if (readonlyMessage) {
      this.fileReadonly = true
      this.editor.setMutationRestriction?.(readonlyMessage, 'file-readonly')
    } else {
      this.fileReadonly = false
      this.editor.setMutationRestriction?.(undefined, 'file-readonly')
    }
    const hadConflict = this.conflict
    this.displayName = name
    this.warning = undefined
    this.error = undefined
    this.conflict = false; this.conflictSource = undefined
    if (this.portableFile || adoptedId !== previousId) {
      this.workspaceWritable = undefined
      this.workspaceWriteBlocked = false
      this.editor.setMutationRestriction?.(undefined, 'workspace-observer')
    } else if (this.workspaceWritable === false) {
      this.workspaceWriteBlocked = true
      this.editor.setMutationRestriction?.('另一个窗口正在编辑此设计。当前为只读，可重新加载或接管编辑。', 'workspace-observer')
    } else if (hadConflict) {
      this.workspaceWriteBlocked = false
    }
    // A tab switch reloads the SQLite working copy. It is not evidence that
    // the bound disk file was written, so source dirtiness and the last disk
    // snapshot survive adoption unless an explicit disk open/save/revert clears
    // them. Untouched source-bound documents simply have no dirty entry.
    if (!handle) {
      if (sourceBinding) void this.bridge.acceptDocument?.({ handle: sourceBinding.handle }).catch(error => { recordLocalError('desktop', error) })
      else void this.bridge.clearRepresentedFile?.().catch(error => { recordLocalError('desktop', error) })
    }
    this.publish()
    return true
  }
  private async saveCurrent(saveAs = false) {
    if (this.editor.settleOwnedPropertyPreview?.('save') === false) return false
    if (this.editor.interactionActive) { this.editor.notify('请先完成拖动，或按 Esc 取消后保存', { key: 'saveDuringDrag' }); return false }
    if (!commitPendingEdits(this.editor)) return false
    if (!saveAs && this.bridge.workspace && (this.workspaceWritable === false || this.workspaceWriteBlocked)) {
      this.editor.notify('另一个窗口正在编辑此设计。当前为只读，无法保存；请重新加载或接管编辑。', { key: 'saveBlockedObserver' })
      return false
    }
    const diskBound = this.portableFile || this.sourceBindings.has(this.currentDocument.id)
    if (diskBound && !saveAs && this.fileReadonly) {
      this.editor.notify(this.sourceReadonly.get(this.currentDocument.id) || this.openingReadonly || '此文件为只读或已锁定，请另存为副本')
      return false
    }
    if (diskBound && !saveAs && this.fileMissing) { this.editor.notify('文件已从磁盘删除或移动。可另存为副本。', { key: 'diskFileChanged' }); return false }
    if (diskBound && !saveAs && this.externalChange) {
      this.editor.notify('磁盘文件已变更。请重新加载，或另存为副本。', { key: 'diskFileChanged' })
      return false
    }
    // A document opened from disk keeps its working copy as the recovery layer,
    // but an explicit Save writes the exact snapshot back to the source file.
    if (!saveAs && this.sourceBindings.has(this.currentDocument.id) && this.bridge.source?.save) {
      if (this.bridge.workspace && !(await this.persistCurrentWorkspace(this.operation === 'save'))) return false
      return this.saveSource()
    }
    if (this.portableFile && !saveAs && !this.dirty) return true
    if (this.bridge.workspace && !saveAs && !this.portableFile) {
      const workspaceId = this.currentDocument.id, workspaceGeneration = this.generation
      const persisted = await this.persistCurrentWorkspace(this.operation === 'save')
      if (persisted) {
        const unchanged = this.generation === workspaceGeneration && this.currentDocument.id === workspaceId && !hasPendingEdits(this.editor)
        if (unchanged) {
          this.localDrafts.delete(workspaceId)
          this.editedDocuments.delete(workspaceId)
        }
        await this.updateRecovery()
        this.editor.notify(unchanged ? '已保存到本机文档库' : '先前版本已保存；当前修改正在保存')
      }
      return persisted
    }
    if (saveAs) reclaimIdleExports(this.editor)
    const { encoding, generation: snapshotGeneration, document } = await this.captureSnapshot()
    if(this.disposed)return false
    const documentDeflate = encoding.documentDeflate
    let result: DesktopResult<DesktopFile>
    if (documentDeflate && this.bridge.saveDocumentDeflate) {
      result = await this.bridge.saveDocumentDeflate({
        handle: this.handle,
        documentDeflate,
        saveAs,
        documentName: document.name,
      })
    } else {
      const snapshot = await materializeDocumentJson(encoding)
      if (this.disposed) return false
      result = await this.bridge.saveDocument({
        handle: this.handle,
        documentJson: snapshot,
        saveAs,
        documentName: document.name,
      })
    }
    if (result.status === 'cancelled') return false
    if (result.status !== 'ok') return this.failed(result)
    this.assertFile(result)
    // Only the exact submitted bytes were acknowledged. A newer edit remains dirty.
    this.handle = result.handle
    this.displayName = result.displayName
    this.externalChangedDocuments.delete(document.id); this.sourceMissing.delete(document.id)
    if (this.currentDocument.id === document.id) {
      this.fileMissing = false; this.externalChange = false; this.sourceChanged = false
      this.conflict = false
      this.conflictSource = undefined
    }
    // Only the exact submitted snapshot may clear dirty bookkeeping. An edit
    // arriving while the write was in flight stays dirty for the next save.
    const changedSinceCapture = this.generation !== snapshotGeneration || this.currentDocument.id !== document.id || hasPendingEdits(this.editor)
    if (this.bridge.source) {
      this.releaseSourceBinding(document.id, result.handle)
      this.sourceBindings.set(document.id, { handle: result.handle, displayName: result.displayName, ...(result.sourceKey ? { sourceKey: result.sourceKey } : {}) })
      this.applyReadonly(document.id, undefined)
      this.sourceSavedGeneration.set(document.id, snapshotGeneration)
      this.sourceSavedText.set(document.id, encoding)
      if (!changedSinceCapture) {
        this.sourceDirtyDocuments.delete(document.id)
        this.editedDocuments.delete(document.id)
      }
    }
    // Save As makes this working-copy draft reachable through its new file.
    if (!changedSinceCapture) this.localDrafts.delete(document.id)
    if (!this.supportsWorkspace) {
      this.baselineGeneration = snapshotGeneration
      this.setBaselineText(encoding)
      this.baselineDocument = undefined
    }
    this.warning = result.warning
    await this.updateRecovery()
    this.publish()
    this.editor.notify(result.warning
      ? `设计已写入，但持久化确认有警告：${result.warning}`
      : changedSinceCapture
        ? `已保存「${document.name}」的先前版本；当前还有未保存的修改`
        : this.supportsWorkspace ? '已导出便携设计文件' : '已保存到本机设计文件')
    return true
  }

  /** Writes the current snapshot back to the disk file it was opened from.
   * The host replaces the file atomically and reports a conflict instead of
   * overwriting an externally changed file; a failed write never counts as saved. */
  private async saveSource(): Promise<boolean> {
    const source = this.bridge.source
    if (!source?.save) return false
    const { encoding, generation: snapshotGeneration, document } = await this.captureSnapshot()
    if (this.disposed) return false
    const binding = this.sourceBindings.get(document.id)
    if (!binding) return false
    let result: Awaited<ReturnType<NonNullable<DesktopBridge['source']>['save']>>
    if (encoding.documentDeflate) {
      result = await source.save({ handle: binding.handle, documentDeflate: encoding.documentDeflate })
    } else {
      const snapshot = await materializeDocumentJson(encoding)
      if (this.disposed) return false
      result = await source.save({ handle: binding.handle, documentJson: snapshot })
    }
    if (result.status === 'cancelled') return false
    if (result.status !== 'ok') return this.failed(result)
    // Only the exact submitted bytes reached the disk. A newer edit stays dirty to the source.
    const changedSinceCapture = this.generation !== snapshotGeneration || this.currentDocument.id !== document.id || hasPendingEdits(this.editor)
    if (this.sourceBindings.get(document.id) === binding) {
      this.sourceSavedGeneration.set(document.id, snapshotGeneration)
      this.sourceSavedText.set(document.id, encoding)
      if (!changedSinceCapture) {
        this.sourceDirtyDocuments.delete(document.id)
        this.editedDocuments.delete(document.id)
        this.localDrafts.delete(document.id)
      }
      if (result.displayName) binding.displayName = result.displayName
    }
    if (!this.supportsWorkspace) {
      this.baselineGeneration = snapshotGeneration
      this.setBaselineText(encoding)
      this.baselineDocument = undefined
    }
    this.warning = result.warning
    this.publish()
    await this.updateRecovery()
    this.editor.notify(result.warning
      ? `设计已写入磁盘文件，但持久化确认有警告：${result.warning}`
      : this.sourceDirty
        ? `已保存「${document.name}」的先前版本到磁盘文件；当前还有未写入磁盘的修改`
        : '已保存到磁盘文件')
    return true
  }

  /** Reloads the bound disk file. Choosing Save first writes the canvas back,
   * so the reload reads exactly the bytes the user just confirmed. */
  revert() {
    return this.run('recover', async () => {
      const source = this.bridge.source
      const id = this.currentDocument.id
      const binding = this.sourceBindings.get(id)
      if (!source?.open || !binding) {
        this.editor.notify('当前设计未关联磁盘文件，没有可恢复的上次保存版本', { key: 'noDiskVersion' })
        return false
      }
      if (this.editor.settleOwnedPropertyPreview?.('navigation') === false) return false
      if (this.editor.interactionActive) { this.editor.notify('请先完成拖动，或按 Esc 取消后恢复', { key: 'restoreDuringDrag' }); return false }
      if (!commitPendingEdits(this.editor)) return false
      const shown = this.generation
      if (this.dirty || this.sourceDirty) {
        // Revert discards the canvas. The primary action must reload the disk
        // snapshot, never write the unwanted edits back to the source file.
        const decision = await this.promptLeave('revert', this.currentDocument.name)
        if (decision === 'cancel') return false
        if (!this.authorized(shown)) return false
      }
      const confirmed = this.generation
      const result = await source.open({ handle: binding.handle })
      if (result.status === 'cancelled') return false
      if (result.status !== 'ok') return this.failed(result)
      const prepared = await this.parse(result.documentJson)
      if (!this.authorized(confirmed)) return false
      // A working copy may have forked the portable ID on its first import.
      const restored = prepared.id === id ? prepared : prepareDocument({ ...prepared.snapshot(), id })
      const readonlyMessage = sourceReadonlyMessage(result.readonly, result.externalLock)
      this.openingReadonly = readonlyMessage
      const loaded = this.load(restored, !this.supportsWorkspace, result.handle, result.displayName)
      this.openingReadonly = undefined
      if (!loaded) return false
      const generation = this.generation
      const accepted = await this.bridge.acceptDocument({ handle: result.handle })
      if (accepted.status !== 'ok') return accepted.status === 'cancelled' ? false : this.failed(accepted)
      const savedText = this.serializedText ?? (await this.captureSnapshot()).encoding
      this.bindSource(id, result.handle, result.displayName, result.sourceKey, readonlyMessage, generation, savedText)
      if (this.bridge.workspace && !(await this.persistCurrentWorkspace())) return false
      await this.updateRecovery()
      this.editor.notify('已恢复到上次保存的磁盘文件版本', { key: 'diskRestored' })
      return true
    })
  }

  private currentWorkspaceDelta(compute: ReturnType<typeof recoveryDelta> = workspaceSaveDelta) {
    const base = this.workspaceDeltaBase
    if (!base || !this.bridge.workspace?.commitDelta || this.workspacePending || base.document.id !== this.currentDocument.id ||
        this.workspaceHeads.get(base.document.id) !== base.revision) return
    return compute(base.document, this.currentDocument, base.revision, this.generation)
  }
  private async persistCurrentWorkspace(checkpoint = false, compute?: ReturnType<typeof recoveryDelta>): Promise<boolean> {
    const store = this.bridge.workspace
    if (!store || this.disposed) return false
    if (this.portableFile || this.workspaceWritable === false || this.workspaceWriteBlocked) return false
    const commit = store.commitDelta
    const saveDelta = async (pending: NonNullable<DesktopSession['workspaceDeltaPending']>) => {
      const { request, document, generation } = pending
      const result = await documentStageAsync(DocumentStage.save, () => store.commitDelta!(request))
      if (result.status !== 'ok') {
        if (rejectedWorkspaceWrite(result) || result.status !== 'cancelled' &&
            (result.code === 'INVALID_DOCUMENT' || result.code === KERNEL_ERROR_CODES.DOCUMENT_TOO_LARGE)) this.workspaceDeltaPending = undefined
        this.retryWorkspaceBusy(result)
        return result.status === 'cancelled' ? false : this.failed(result)
      }
      if (result.id !== document.id || result.revision !== request.expectedRevision + 1)
        throw new Error('本机库增量保存响应无效')
      this.workspaceDeltaPending = undefined
      this.workspaceBusyRetries = 0
      this.workspaceHeads.set(document.id, result.revision)
      this.forgetWorkspaceSnapshot(document.id)
      if (!this.disposed && immutableDocument(document)) {
        const prepared = retainImmutableDocument(document, undefined, 1)
        if (prepared) this.rememberWorkspaceEncoding(result, { json: '' }, prepared)
      }
      if (!this.disposed && this.currentDocument.id === document.id) {
        this.previewHead = workspacePreviewHead(result)
        this.workspaceDeltaBase = { document, revision: result.revision }
        this.baselineGeneration = generation
        this.baselineDocument = undefined
        this.setBaselineText(null)
        this.residentEncoder?.releaseRetainedText()
        this.displayName = result.name
        this.error = undefined
        this.conflict = false; this.conflictSource = undefined
        this.publish()
      }
      desktopPet.event('save')
      return true
    }
    const pending = this.workspaceDeltaPending
    if (pending && (!commit || !await saveDelta(pending))) return false
    if (this.disposed || this.recoveryPaused || this.editor.interactionActive || hasPendingEdits(this.editor)) return false
    if (pending && !this.dirty) return true
    const document = this.currentDocument, generation = this.generation
    if (checkpoint && !this.dirty && !this.workspacePending &&
        this.workspaceDeltaBase?.document === document &&
        this.workspaceHeads.get(document.id) === this.workspaceDeltaBase.revision) {
      this.publish()
      desktopPet.event('save')
      return true
    }
    const delta = checkpoint && !this.dirty ? undefined : this.currentWorkspaceDelta(compute)
    if (delta) {
      if (isEmptyWorkspaceSaveDelta(delta)) {
        this.baselineGeneration = generation
        this.publish()
        return true
      }
      const request = { id: document.id, expectedRevision: this.workspaceDeltaBase!.revision, mutationId: crypto.randomUUID(), delta }
      const next = this.workspaceDeltaPending = { request, document, generation }
      return saveDelta(next)
    }
    const snapshot = await this.captureSnapshot()
    if (this.disposed || this.recoveryPaused || this.generation !== generation || hasPendingEdits(this.editor)) return false
    return this.persistWorkspace(snapshot.encoding, generation, document.id, undefined, document)
  }

  private async persistWorkspace(
    encoding: DocumentText,
    generation: number,
    id: string,
    mutationId = crypto.randomUUID(),
    committedDocument?: DesignDocument,
  ): Promise<boolean> {
    const store = this.bridge.workspace
    if (!store || this.disposed) return false
    const commit = async (pending: NonNullable<DesktopSession['workspacePending']>) => {
      const documentDeflate = pending.encoding?.documentDeflate
      if (documentDeflate && store.commitDeflate) {
        return store.commitDeflate({ documentDeflate, expectedRevision: pending.expectedRevision, mutationId: pending.mutationId })
      }
      const documentJson = pending.encoding ? await materializeDocumentJson(pending.encoding) : pending.documentJson
      return store.commit({ documentJson, expectedRevision: pending.expectedRevision, mutationId: pending.mutationId })
    }
    const pendingUnits = (pending: NonNullable<DesktopSession['workspacePending']>) =>
      pending.encoding ? documentEncodedByteHint(pending.encoding) : pending.documentJson.length
    // Retain the same request identity until an uncertain write is acknowledged.
    // A newer edit first settles the older idempotent request, then submits its own revision.
    if (this.workspacePending) {
      const older = this.workspacePending
      const olderEncoding = older.encoding ?? { json: older.documentJson }
      const result = await documentStageAsync(DocumentStage.save, () => commit(older), pendingUnits(older))
      if (result.status !== 'ok') {
        if (rejectedWorkspaceWrite(result)) this.workspacePending = undefined
        this.retryWorkspaceBusy(result)
        return result.status === 'cancelled' ? false : this.failed(result)
      }
      if (result.id !== older.id || !Number.isSafeInteger(result.revision) || result.revision < 1)
        throw new Error('本机库保存响应无效')
      this.workspaceBusyRetries = 0
      desktopPet.event('save')
      this.workspaceHeads.set(result.id, result.revision)
      this.rememberWorkspaceEncoding(
        result,
        olderEncoding,
        older.committedDocument
          ? retainImmutableDocument(
              older.committedDocument,
              hasMaterializedDocumentJson(olderEncoding) ? (olderEncoding.json || undefined) : undefined,
              Math.max(1, documentEncodedByteHint(olderEncoding)),
            )
          : undefined,
      )
      this.workspacePending = undefined
      if (this.currentDocument.id === older.id) {
        if (older.committedDocument) this.workspaceDeltaBase = { document: older.committedDocument, revision: result.revision }
        this.baselineGeneration = older.generation
        this.setBaselineText(olderEncoding)
        this.baselineDocument = undefined
        this.displayName = result.name
        this.error = undefined
        this.conflict = false; this.conflictSource = undefined
      }
      if (this.currentDocument.id === older.id && await sameDocumentText(encoding, olderEncoding) &&
          !this.disposed && this.currentDocument.id === older.id) {
        // A draft may have ended without changing authored bytes. The same
        // acknowledged payload also covers the exact newer captured generation,
        // never an edit that arrived after that capture.
        this.baselineGeneration = generation
        this.publish(); return true
      }
    }
    const submitted = {
      get documentJson() { return encoding.json },
      encoding,
      committedDocument,
      expectedRevision: this.workspaceHeads.get(id) ?? null,
      mutationId,
      generation,
      id,
    }
    this.workspacePending = submitted
    const result = await documentStageAsync(DocumentStage.save, () => commit(submitted), documentEncodedByteHint(encoding))
    if (result.status !== 'ok') {
      if (rejectedWorkspaceWrite(result)) this.workspacePending = undefined
      this.retryWorkspaceBusy(result)
      return result.status === 'cancelled' ? false : this.failed(result)
    }
    if (result.id !== id || !Number.isSafeInteger(result.revision) || result.revision < 1)
      throw new Error('本机库保存响应无效')
    this.workspacePending = undefined
    this.workspaceBusyRetries = 0
    desktopPet.event('save')
    this.workspaceHeads.set(result.id, result.revision)
    this.rememberWorkspaceEncoding(
      result,
      encoding,
      committedDocument
        ? retainImmutableDocument(
            committedDocument,
            hasMaterializedDocumentJson(encoding) ? (encoding.json || undefined) : undefined,
            Math.max(1, documentEncodedByteHint(encoding)),
          )
        : undefined,
    )
    if (!this.disposed && this.currentDocument.id === id) {
      if (committedDocument) this.workspaceDeltaBase = { document: committedDocument, revision: result.revision }
      this.baselineGeneration = generation
      this.setBaselineText(encoding)
      this.baselineDocument = undefined
      this.displayName = result.name
      this.error = undefined
      this.conflict = false; this.conflictSource = undefined
      this.publish()
    }
    return true
  }

  private async leave(reason: LeaveReason): Promise<number | null> {
    if (this.editor.settleOwnedPropertyPreview?.('navigation') === false) return null
    if (this.editor.interactionActive) { this.editor.notify('请先完成拖动，或按 Esc 取消后切换文档', { key: 'switchDuringDrag' }); return null }
    if (!commitPendingEdits(this.editor)) return null
    const reconcilingGeneration = this.generation
    await this.reconcileBaseline()
    if(this.disposed||this.generation!==reconcilingGeneration)return null
    // A tab whose close was already confirmed (Save or Don't Save) must not
    // prompt again or re-flush its discarded draft while navigating away.
    if (this.closeDiscardId === this.currentDocument.id) return this.generation
    const confirm = this.leaveNeedsConfirmation(reason)
    if (!this.dirty && !confirm) return this.generation
    if (this.pristineBlankGeneration === this.generation && !hasPendingEdits(this.editor))
      return this.generation
    // A brand-new, untouched blank during startup has no prior editing session to discard.
    if (!this.started && this.generation === 0) return this.generation
    // The local library is the working copy. Ordinary navigation flushes it
    // automatically; a failed or superseded write keeps this editor open.
    if (this.supportsWorkspace) {
      // A locked or externally changed disk file must not block quitting
      // by retrying an in-place save that the host will reject.
      const diskBound = this.portableFile || this.sourceBindings.has(this.currentDocument.id)
      if (diskBound && (this.externalChange || this.fileReadonly) && !confirm) return this.generation
      if (!confirm) {
        if (this.portableFile) {
          if (!(await this.saveCurrent()) || this.dirty) return null
        } else if (!(await this.flushWorkspace()) || this.dirty) return null
        return this.generation
      }
      const confirmedSnapshot = this.generation
      const decision = await this.promptLeave(reason, this.currentDocument.name)
      if (decision === 'cancel') return null
      if (this.generation !== confirmedSnapshot) {
        this.editor.notify('确认期间设计有新修改，已保留当前画布；请重试', { key: 'confirmChanged' })
        return null
      }
      if (decision === 'save') {
        if (!(await this.saveCurrent()) || this.dirty) return null
        if (this.sourceDirty) {
          notifySaveChanged(this.editor)
          return null
        }
        this.localDrafts.delete(this.currentDocument.id)
        return this.generation
      }
      // Don't Save never writes the canvas to the source file. A draft that was
      // never explicitly saved also leaves no library row behind.
      if (this.localDrafts.has(this.currentDocument.id) &&
          !(await this.discardLocalDraft(this.currentDocument.id))) return null
      return this.generation
    }
    const confirmedSnapshot = this.generation
    const decision = await this.promptLeave(reason, this.currentDocument.name)
    if (decision === 'cancel') return null
    if (this.generation !== confirmedSnapshot) {
      this.editor.notify('确认期间设计有新修改，已保留当前画布；请重试', { key: 'confirmChanged' })
      return null
    }
    if (decision === 'discard') {
      if (this.workspacePending?.id === this.currentDocument.id) this.workspacePending = undefined
      if (this.workspaceDeltaPending?.document.id === this.currentDocument.id) this.workspaceDeltaPending = undefined
    }
    if (decision === 'save') {
      if (!(await this.saveCurrent())) return null
      if (this.dirty) {
        notifySaveChanged(this.editor)
        return null
      }
    }
    return this.generation
  }

  /** A non-current tab keeps its own disk dirtiness while the shared editor
   * shows another document. */
  private tabNeedsConfirmation(id: string) {
    if (this.localDrafts.has(id)) return this.editedDocuments.has(id)
    return this.sourceDirtyDocuments.has(id)
  }

  /** Close, New and tab-close ask before discarding work that has no other
   * user-visible destination: edits not yet written to the source file, and
   * fresh drafts that were only autosaved into the recovery library. */
  private leaveNeedsConfirmation(reason: LeaveReason) {
    if (reason !== 'close' && reason !== 'new' && reason !== 'tab') return false
    if (this.closeDiscardId === this.currentDocument.id) return false
    if (this.localDrafts.has(this.currentDocument.id))
      return !this.isDefaultBlank(this.currentDocument) || this.dirty
    if (this.sourceDirty) return true
    if (this.dirty && (reason === 'close' || reason === 'tab')) {
      if (this.bridge.workspace && (this.workspaceWritable === false || this.workspaceWriteBlocked)) return true
      if ((this.portableFile || this.sourceBindings.has(this.currentDocument.id)) && (this.externalChange || this.fileReadonly)) return true
    }
    return false
  }

  /** Flushes the current canvas into the working-copy library without touching
   * any bound disk file. Used by ordinary tab navigation. */
  private async flushWorkspace(): Promise<boolean> {
    const persisted = await this.persistCurrentWorkspace()
    if (!persisted) return false
    await this.updateRecovery()
    this.editor.notify(this.dirty ? '先前版本已保存；当前修改正在保存' : '已保存到本机文档库')
    return true
  }

  private async discardLocalDraft(id: string): Promise<boolean> {
    const store = this.bridge.workspace
    const revision = this.workspaceHeads.get(id)
    if (store && revision !== undefined) {
      const result = await store.trash({ id, expectedRevision: revision, mutationId: crypto.randomUUID(), deleted: true })
      if (result.status !== 'ok') {
        if (result.status !== 'cancelled') this.failed(result)
        else this.editor.notify('没有删除草稿；当前设计已保留')
        return false
      }
      this.workspaceHeads.delete(id)
    }
    this.noteDiscardedLocalDraft(id)
    this.forgetDocumentState(id)
    return true
  }

  private authorized(generation: number | null): generation is number {
    if (this.disposed || generation === null) return false
    if (generation !== this.generation) {
      this.editor.notify('确认后设计有新修改，当前画布已保留；请重试')
      return false
    }
    return true
  }

  private async restore(document: PreparedDocument, recovery: { displayName: string; recoveryHandle: string }, confirmedSnapshot: number) {
    if (!recovery.recoveryHandle) throw new Error('恢复副本响应无效')
    this.recoveryPaused = true
    this.recoverySave.cancel()
    try {
      await this.recoveryQueue
      if (this.generation !== confirmedSnapshot) return false
      const accepted = await this.bridge.acceptRecovery({ recoveryHandle: recovery.recoveryHandle })
      if (accepted.status !== 'ok') return accepted.status === 'cancelled' ? false : this.failed(accepted)
      if (this.generation !== confirmedSnapshot) {
        this.editor.notify('恢复期间设计有新修改，当前画布与原恢复副本已保留')
        return false
      }
      // A recovery journal has no trusted SQLite base revision. Adopt an
      // independent document so saving cannot overwrite a later durable head
      // or become stuck in create-only conflicts after a process restart.
      const restored = this.supportsWorkspace ? forkPreparedDocument(document) : document
      if (!this.load(restored, false, undefined, recovery.displayName)) return false
      this.recoveryHandles.add(recovery.recoveryHandle)
      return true
    } finally {
      this.recoveryPaused = false
    }
  }

  private failed(result: Exclude<DesktopResult, { status: 'ok' } | { status: 'cancelled' }>): false {
    desktopPet.event('error')
    const message = unwrapSourceError(result.message)
    this.error = message
    this.conflict = result.status === 'conflict' || result.code === 'CONFLICT' || result.code === 'WORKSPACE_CONFLICT'
    this.conflictSource = this.conflict
      ? (result.code === 'CONFLICT' ? 'source' : 'workspace')
      : undefined
    const diskBound = this.portableFile || this.sourceBindings.has(this.currentDocument.id)
    if (result.code === 'WORKSPACE_LOCKED' || result.code === 'WORKSPACE_CONFLICT') this.workspaceWriteBlocked = true
    if (this.portableFile && result.code === 'CONFLICT') this.externalChange = true
    if (diskBound && (result.code === 'READ_ONLY' || result.code === 'FILE_LOCKED')) this.fileReadonly = true
    this.publish()
    this.editor.notify(this.conflict
      ? `文件已被外部修改。当前画布已保留，请另存为，或重新打开磁盘文件：${message}`
      : `操作失败，当前画布已保留：${message}`,
      this.conflict ? undefined : { key: 'operationFailedCanvasRetained', error: message })
    return false
  }

  private retryWorkspaceBusy(result: DesktopResult<unknown>) {
    // Large workspace reads can temporarily own the native IPC/SQLite gate.
    // An autosave has no run() finally to reschedule its still-dirty snapshot.
    // Retain workspacePending: every retry settles the exact original receipt
    // before a newer edit can submit its own CAS. Unknown outcomes do not loop.
    if (result.status !== 'ok' && result.status !== 'cancelled' &&
        (result.code === 'BUSY' || result.code === 'WORKSPACE_BUSY')) {
      this.workspaceBusyRetries = Math.max(1, this.workspaceBusyRetries)
    } else this.workspaceBusyRetries = 0
  }

  private scheduleWorkspaceBusyRetry() {
    if (!this.dirty) { this.workspaceBusyRetries = 0; return }
    if (!this.workspaceBusyRetries || !this.started || this.disposed || this.recoveryPaused ||
        this.closeSnapshot !== undefined || this.operation !== 'idle') return
    const delay = Math.min(5000, 600 * 2 ** (this.workspaceBusyRetries - 1))
    this.workspaceBusyRetries = Math.min(5, this.workspaceBusyRetries + 1)
    this.scheduleRecovery(delay)
  }

  private scheduleRecovery(delay = currentAutosaveIdleMs()) {
    if (!currentAutoSaveEnabled() || this.pristineBlankGeneration === this.generation) { this.recoverySave.cancel(); return }
    this.recoverySave.schedule(delay)
  }

  private resumeRecoveryAfterInput() {
    if (!this.recoveryWaitingForInput || this.editor.interactionActive || this.editor.state.busy || hasPendingEdits(this.editor)) return
    this.recoveryWaitingForInput = false
    if (this.started && !this.recoveryPaused && this.operation === 'idle' && this.dirty) this.scheduleRecovery()
  }

  private updateRecovery(discardSnapshot?: number) {
    this.recoverySave.cancel()
    // Compute the snapshot when this queued operation starts, not before an older write finishes.
    const next = this.recoveryQueue.then(() => documentStageAsync(DocumentStage.recovery, async () => {
      if (this.disposed || this.recoveryPaused) return
      const compute = recoveryDelta()
      await this.reconcileBaseline(compute)
      if (this.bridge.workspace && !this.portableFile && this.dirty && discardSnapshot !== this.generation &&
          this.pristineBlankGeneration !== this.generation && !this.editor.state.busy && !this.editor.interactionActive && !hasPendingEdits(this.editor)) {
        await this.persistCurrentWorkspace(false, compute)
      }
      let result: DesktopResult
      if (this.dirty && discardSnapshot !== this.generation) {
        if (this.editor.interactionActive || hasPendingEdits(this.editor)) {
          this.recoverySave.schedule()
          return
        }
        const snapshot=await this.captureSnapshot()
        if(this.disposed||this.recoveryPaused||this.generation!==snapshot.generation)return
        const metadata = { displayName: this.displayName || this.currentDocument.name, handle: this.handle, documentId: this.currentDocument.id }
        const documentDeflate = snapshot.encoding.documentDeflate
        if (documentDeflate && this.bridge.writeRecoveryDeflate) {
          result = await this.bridge.writeRecoveryDeflate({ ...metadata, documentDeflate })
        } else {
          const documentJson = await materializeDocumentJson(snapshot.encoding)
          if (this.disposed || this.recoveryPaused || this.generation !== snapshot.generation) return
          result = await this.bridge.writeRecovery({ ...metadata, documentJson })
        }
      } else {
        result = await this.bridge.clearRecovery({ documentId: this.currentDocument.id })
        if (result.status === 'ok') {
          for (const recoveryHandle of this.recoveryHandles) {
            result = await this.bridge.clearRecovery({ recoveryHandle })
            if (result.status !== 'ok') break
            this.recoveryHandles.delete(recoveryHandle)
          }
        }
      }
      if (result.status !== 'ok' && result.status !== 'cancelled') {
        if (this.recoveryError !== result.message)
          this.editor.notify(`自动保存失败，当前修改已保留：${result.message}`)
        this.recoveryError = result.message
      } else {
        this.recoveryError = undefined
        const warning = result.status === 'ok' ? result.warning : undefined
        if (warning && this.recoveryWarning !== warning)
          this.editor.notify(`工作副本已写入，但持久化确认有警告：${warning}`)
        this.recoveryWarning = warning
        this.publish()
      }
    })).catch((error: unknown) => {
      this.workspaceBusyRetries = 0
      this.editor.notify(`自动保存失败，当前修改已保留：${error instanceof Error ? error.message : String(error)}`)
    }).finally(() => {
      // A known-busy retry may meet a draft/gesture/busy gate without writing.
      // Keep its bounded retry alive; cancel-only gestures need not emit a new
      // authored revision. Disposal, close, paused recovery and clean state stop it.
      this.scheduleWorkspaceBusyRetry()
    })
    this.recoveryQueue = next
    return next
  }
}
