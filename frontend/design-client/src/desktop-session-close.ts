import type { Editor } from './engine'
import type { LeaveDecision, LeaveReason, WorkspaceTab } from './desktop-session'
import type { DesignDocument } from './model'
import { hasPendingEdits, commitPendingEdits } from './pending-edits'

export function notifySaveChanged(editor: Pick<Editor, 'notify'>) {
  editor.notify('保存期间设计有新修改，当前画布已保留；请再次保存')
}

export interface WindowCloseHost {
  editor: Editor
  tabsValue: WorkspaceTab[]
  currentDocument: DesignDocument
  localDrafts: Set<string>
  sourceDirtyDocuments: Set<string>
  sourceBindings: Map<string, unknown>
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
  if (plan.action === 'discard-local-draft' ||
      (plan.action === 'discard-current' && host.supportsWorkspace && host.localDrafts.has(host.currentDocument.id))) {
    if (!(await host.discardLocalDraft(host.currentDocument.id))) return false
  } else if (plan.action === 'discard-current' && !host.supportsWorkspace) host.workspacePending = undefined
  for (const { tab, decision } of pending) if (decision === 'discard') {
    if (host.localDrafts.has(tab.id)) { if (!(await host.discardLocalDraft(tab.id))) return false }
    else host.sourceDirtyDocuments.delete(tab.id)
  }
  await host.updateRecovery(confirmedSnapshot)
  if (host.generation !== confirmedSnapshot || host.editor.state.busy) {
    await host.updateRecovery()
    host.editor.notify('关闭期间设计有新修改，窗口已保留', { key: 'closeChanged' })
    return false
  }
  host.closeSnapshot = confirmedSnapshot
  return true
}
