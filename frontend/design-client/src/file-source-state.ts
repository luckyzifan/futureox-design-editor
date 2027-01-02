import type { FileAccessNotice } from './desktop'

export const FILE_READONLY_MESSAGE = '此文件为只读或已锁定，不能修改。'
export const FILE_EXTERNAL_LOCK_MESSAGE = '另一个窗口正在编辑此文件，当前为只读。'

export function sourceReadonlyMessage(readonly?: boolean, externalLock?: boolean): string | undefined {
  return externalLock ? FILE_EXTERNAL_LOCK_MESSAGE : readonly ? FILE_READONLY_MESSAGE : undefined
}

export const READONLY_HISTORY_MESSAGES = {
  restore: '当前文档为只读或已锁定，不能恢复历史版本。',
  label: '当前文档为只读或已锁定，不能修改版本记录。',
  milestone: '当前文档为只读或已锁定，不能创建命名版本。',
  duplicate: '当前文档为只读或已锁定，不能从历史版本创建副本。',
} as const

export type OpeningFile = { handle?: string; portable: boolean; readonlyMessage?: string; generation?: number }

/** Update every tab bound to this handle, but only return an editor change
 * for the active document or its pending disk grant. */
export function updateSourceAccess(access: FileAccessNotice, state: {
  id: string
  handle?: string
  portable: boolean
  opening?: OpeningFile
  bindings: ReadonlyMap<string, { handle: string }>
  readonlyMessages: Map<string, string>
  missing: Set<string>
  changed: Set<string>
}) {
  if (!access.handle || (access.sourceKind && access.sourceKind !== 'portable')) return
  const { opening } = state
  const changed = !!access.changed && !access.missing
  const permission = access.readonly !== undefined || access.externalLock !== undefined
  const message = sourceReadonlyMessage(access.readonly, access.externalLock)
  let active = state.handle === access.handle && (state.portable || opening?.handle === access.handle)
  for (const [id, binding] of state.bindings) {
    if (binding.handle !== access.handle) continue
    if (changed) state.changed.add(id)
    if (access.missing) state.missing.add(id)
    else if (access.missing === false) state.missing.delete(id)
    if (message) state.readonlyMessages.set(id, message)
    else if (permission) state.readonlyMessages.delete(id)
    if (state.id === id) active = true
  }
  if (!active) return
  // Both watches can fire during Revert. The retiring handle can restrict
  // access, never clear a newer restriction or missing-file notification.
  const retiring = opening && opening.handle !== access.handle
  if (opening && permission && (!retiring || message)) opening.readonlyMessage = message
  return {
    changed, permission, readonlyMessage: opening?.readonlyMessage ?? message,
    missing: retiring && !access.missing ? undefined : access.missing,
  }
}
