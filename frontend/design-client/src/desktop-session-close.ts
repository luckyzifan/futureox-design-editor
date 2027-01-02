import type { DesktopBridge } from './desktop'
import { nativeDesignJson } from './native-design-json'
import { matchesRootDocumentId } from './replace-root-document-id'
import { unwrapSourceError } from './source-error-text'
import type { Editor } from './engine'
import type { LeaveDecision, LeaveReason, WorkspaceTab } from './desktop-session'
import type { DesignDocument } from './model'
import { hasPendingEdits, commitPendingEdits } from './pending-edits'

export function notifySaveChanged(editor: Pick<Editor, 'notify'>) {
  editor.notify('保存期间设计有新修改，当前画布已保留；请再次保存')
}

// An inactive tab has no live editor snapshot. Its last acknowledged
// SQLite revision is the only version the user can have approved here.
export async function saveInactiveCopy(id: string, state: {
  editor: Pick<Editor, 'notify'>
  bridge: Pick<DesktopBridge, 'workspace' | 'source'>
  revision?: number
  handle?: string
  blockedByReadonly(): boolean
  changed: Set<string>
  missing: ReadonlySet<string>
  current(): boolean
}): Promise<{ documentJson: string; displayName?: string } | undefined> {
  const { editor, bridge, revision, handle } = state
  if (!bridge.workspace || !state.current()) return
  function stale() {
    editor.notify('后台标签页的版本已变化或无法核实，请切换到该标签页确认后再保存。', {
      key: 'saveFailedCanvasRetained',
      error: 'The background tab version changed or could not be verified. Open that tab to review it before saving.',
    })
    return undefined
  }
  if (!Number.isSafeInteger(revision) || !revision || revision < 1) return stale()
  const head = await bridge.workspace.open({ id })
  if (!state.current()) return
  if (head.status !== 'ok') {
    if (head.status !== 'cancelled') {
      const error = unwrapSourceError(head.message)
      editor.notify(error, { key: 'saveFailedCanvasRetained', error })
    }
    return
  }
  if (head.id !== id || head.deleted || head.revision !== revision) return stale()
  const documentJson = nativeDesignJson(head.documentJson)
  if (!matchesRootDocumentId(documentJson, id)) return stale()
  if (handle === undefined) return { documentJson }
  if (!bridge.source?.save) return
  function blocked() {
    if (state.blockedByReadonly()) return true
    if (!state.changed.has(id) && !state.missing.has(id)) return false
    editor.notify('磁盘文件已变更。请重新加载，或另存为副本。', { key: 'diskFileChanged' })
    return true
  }
  if (blocked()) return
  const saved = await bridge.source.save({ handle, documentJson })
  if (!state.current()) return
  if (saved.status !== 'ok') {
    if (saved.status === 'cancelled') return
    // A failure on this binding must not block the visible document.
    if (saved.code === 'CONFLICT') state.changed.add(id)
    const error = unwrapSourceError(saved.message)
    editor.notify(error, { key: 'saveFailedCanvasRetained', error })
    return
  }
  if (blocked()) return
  editor.notify(saved.warning
    ? `设计已写入磁盘文件，但持久化确认有警告：${saved.warning}`
    : '已保存到磁盘文件')
  return { documentJson, displayName: saved.displayName }
}

export interface WindowCloseHost {
  editor: Editor
  tabsValue: WorkspaceTab[]
  currentDocument: DesignDocument
  localDrafts: Set<string>
  workspacePending?: unknown
  closeDiscardId?: string
  closeSnapshot?: number
  pristineBlankGeneration: number | null
  workspaceWritable?: boolean
  workspaceWriteBlocked: boolean
  portableFile: boolean
  started: boolean
  disposed: boolean
  generation: number
  supportsWorkspace: boolean
  dirty: boolean
  sourceDirty: boolean
  leaveNeedsConfirmation(reason: LeaveReason): boolean
  tabNeedsConfirmation(id: string): boolean
  promptLeave(reason: LeaveReason, targetName?: string, targetRevision?: number): Promise<LeaveDecision>
  reconcileBaseline(): Promise<void>
  authorized(generation: number | null): generation is number
  saveCurrent(saveAs?: boolean): Promise<boolean>
  flushWorkspace(): Promise<boolean>
  saveInactiveWorkspaceTab(id: string): Promise<boolean>
  discardLocalDraft(id: string): Promise<boolean>
  updateRecovery(discardSnapshot?: number): Promise<void>
}

type CloseAction = 'none' | 'save' | 'flush-workspace' | 'discard-current' | 'discard-local-draft'

async function confirmCurrentClose(host: WindowCloseHost): Promise<{ generation: number; action: CloseAction } | null> {
  if (host.editor.settleOwnedPropertyPreview?.('navigation') === false) return null
  if (host.editor.interactionActive) { host.editor.notify('请先完成拖动，或按 Esc 取消后切换文档', { key: 'switchDuringDrag' }); return null }
  if (!commitPendingEdits(host.editor)) return null
  const reconcilingGeneration = host.generation
  await host.reconcileBaseline()
  if (host.disposed || host.generation !== reconcilingGeneration) return null
  if (host.closeDiscardId === host.currentDocument.id) return { generation: host.generation, action: 'none' }
  const confirm = host.leaveNeedsConfirmation('close')
  if ((!host.dirty && !confirm) ||
      (host.pristineBlankGeneration === host.generation && !hasPendingEdits(host.editor)) ||
      (!host.started && host.generation === 0)) return { generation: host.generation, action: 'none' }
  if (host.supportsWorkspace && !confirm)
    return { generation: host.generation, action: host.portableFile ? 'save' : 'flush-workspace' }
  const confirmedSnapshot = host.generation
  const decision = await host.promptLeave('close', host.currentDocument.name)
  if (decision === 'cancel') return null
  if (host.disposed || host.generation !== confirmedSnapshot) {
    host.editor.notify('确认期间设计有新修改，已保留当前画布；请重试', { key: 'confirmChanged' })
    return null
  }
  if (decision === 'save') return { generation: confirmedSnapshot, action: 'save' }
  if (decision === 'discard') return {
    generation: confirmedSnapshot,
    action: host.supportsWorkspace && host.localDrafts.has(host.currentDocument.id) ? 'discard-local-draft' : 'discard-current',
  }
  return null
}

/** Confirm every dirty tab before applying any save or discard, then fence the
 * generation through recovery cleanup. */
export async function runWindowClose(host: WindowCloseHost): Promise<boolean> {
  if (host.editor.state.busy) {
    host.editor.notify('设计计算尚未完成，暂未关闭窗口；请稍后重试', { key: 'closePendingCalculation' })
    return false
  }
  const otherDirty = host.tabsValue.filter(tab => tab.id !== host.currentDocument.id && host.tabNeedsConfirmation(tab.id))
  const pending: Array<{ tab: WorkspaceTab; decision: LeaveDecision }> = []
  for (const tab of otherDirty) {
    const decision = await host.promptLeave('close', tab.name)
    if (decision === 'cancel') return false
    pending.push({ tab, decision })
  }
  const plan = await confirmCurrentClose(host)
  if (!plan || !host.authorized(plan.generation)) return false
  const confirmedSnapshot = plan.generation
  if (plan.action === 'save') {
    if (!(await host.saveCurrent()) || host.dirty) return false
    if (host.supportsWorkspace && host.sourceDirty) { notifySaveChanged(host.editor); return false }
    if (host.supportsWorkspace) host.localDrafts.delete(host.currentDocument.id)
  } else if (plan.action === 'flush-workspace' && (!(await host.flushWorkspace()) || host.dirty)) return false
  for (const { tab, decision } of pending)
    if (decision === 'save' && !(await host.saveInactiveWorkspaceTab(tab.id))) return false
  // A background write can outlive the edit that was approved for discard.
  // Window transfers can also add dirty tabs without a canvas generation change.
  const discards = new Set(pending.filter(item => item.decision === 'discard').map(item => item.tab.id))
  const changed = () => host.generation !== confirmedSnapshot || host.editor.state.busy ||
    host.editor.interactionActive || hasPendingEdits(host.editor) ||
    host.tabsValue.some(tab => tab.id !== host.currentDocument.id && !discards.has(tab.id) && host.tabNeedsConfirmation(tab.id))
  if (host.disposed) return false
  if (changed()) {
    host.editor.notify('关闭期间设计有新修改，窗口已保留', { key: 'closeChanged' })
    return false
  }
  if (plan.action === 'discard-local-draft' ||
      (plan.action === 'discard-current' && host.supportsWorkspace && host.localDrafts.has(host.currentDocument.id))) {
    if (!(await host.discardLocalDraft(host.currentDocument.id))) return false
  } else if (plan.action === 'discard-current' && !host.supportsWorkspace) host.workspacePending = undefined
  // A disk discard authorizes closing, not marking the file as saved.
  for (const id of discards) if (host.localDrafts.has(id)) {
    if (!host.authorized(confirmedSnapshot) || !(await host.discardLocalDraft(id))) return false
  }
  await host.updateRecovery(confirmedSnapshot)
  if (host.disposed) return false
  if (changed()) {
    await host.updateRecovery()
    host.editor.notify('关闭期间设计有新修改，窗口已保留', { key: 'closeChanged' })
    return false
  }
  host.closeSnapshot = confirmedSnapshot
  return true
}
