export type LeaveDecision = 'save' | 'discard' | 'cancel'
export type LeaveReason = 'open' | 'new' | 'recover' | 'revert' | 'reloadWorkspace' | 'history' | 'close' | 'tab'
export type DesktopStatus = {
  dirty: boolean
  pristineBlank: boolean
  busy: boolean
  transitioning: boolean
  /** The displayed document has been adopted; the file operation still owns its initial write. */
  persistingAdoptedDocument?: boolean
  managedOpening?: boolean
  operation: 'idle' | 'save' | 'open' | 'new' | 'recover' | 'close'
  displayName?: string
  error?: string
  warning?: string
  recoveryWarning?: string
  conflict: boolean
  /** Which store raised the last conflict. Source conflicts need disk actions. */
  conflictSource?: 'source' | 'workspace'
  fileReadonly?: boolean
  fileMissing?: boolean
  externalChange?: boolean
  sourceChanged?: boolean
  workspaceObserver?: boolean
  storage?: 'sqlite' | 'file'
  revision?: number
  /** Disk file this document was opened from; absent for library-only documents. */
  sourceName?: string
  /** The canvas has edits that were not written back to `sourceName`. */
  sourceDirty?: boolean
}

/** Tab switches during an open/import must not surface the host file lock as
 * a hard failure. A cached snapshot can replace the canvas immediately; a
 * busy editor only queues the switch until that operation releases the document. */
export function workspaceTabSwitchPlan(input: { sessionBusy: boolean; hostBusy: boolean; cached: boolean; sameDocument: boolean }) {
  if (input.sameDocument) return 'ignore' as const
  if (input.sessionBusy) return 'queue' as const
  if (input.hostBusy) return input.cached ? 'adopt-cache' as const : 'queue' as const
  return 'read' as const
}
