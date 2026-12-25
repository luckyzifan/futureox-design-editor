/** Input drafts belong to the editor, even before they become document changes.
 * Boundaries must commit every draft or leave the recoverable input in place. */
export type PendingEdit = {
  dirty: () => boolean
  commit: () => boolean
  ownsTarget?: (target: Element) => boolean
  /** Blur commits valid drafts and rolls back invalid/conflicting numeric drafts. */
  revertOnBlur?: boolean
  /** Sketch selection changes keep a live floating property panel open; page/document navigation still settles it. */
  deferNavigation?: boolean
}
type Owner = object
const registries = new WeakMap<Owner, { edits: Set<PendingEdit>; listeners: Set<() => void> }>()
function registry(owner: Owner) {
  let value = registries.get(owner)
  if (!value) { value = { edits: new Set(), listeners: new Set() }; registries.set(owner, value) }
  return value
}
export function pendingEditsChanged(owner: Owner) {
  for (const listener of registry(owner).listeners) listener()
}
export function registerPendingEdit(owner: Owner, edit: PendingEdit) {
  registry(owner).edits.add(edit)
  return () => { registry(owner).edits.delete(edit); pendingEditsChanged(owner) }
}
export function subscribePendingEdits(owner: Owner, listener: () => void) {
  registry(owner).listeners.add(listener)
  return () => { registry(owner).listeners.delete(listener) }
}
export function hasPendingEdits(owner: Owner) {
  return [...registry(owner).edits].some((edit) => edit.dirty())
}
export function pendingEditOwnsTarget(owner: Owner, target: Element | null) {
  return !!target && [...registry(owner).edits].some((edit) => edit.dirty() && !!edit.ownsTarget?.(target))
}
export function pendingEditRevertsOnBlur(owner: Owner, target: Element | null) {
  return !!target && [...registry(owner).edits].some((edit) =>
    edit.dirty() && edit.revertOnBlur === true && !!edit.ownsTarget?.(target))
}
export function commitPendingEdits(owner: Owner & { notify: (message: string) => void }, options?: { deferNavigation?: boolean }) {
  for (const edit of [...registry(owner).edits]) {
    if (options?.deferNavigation && edit.deferNavigation) continue
    if (edit.dirty() && !edit.commit()) {
      owner.notify('文字输入尚未完成或存在冲突；当前输入已保留，请完成输入后重试')
      return false
    }
  }
  return true
}
/** Pointerdown capture runs before the browser blurs the focused field. A
 * canvas click lets fields that revert on blur settle or roll back invalid
 * drafts without firing a spurious blocked-edit notice or deadlocking. */
export function commitPendingEditsAtPointer(owner: Owner & { notify: (message: string) => void }, target: Element | null, active: Element | null, options?: { deferNavigation?: boolean }) {
  if (target?.closest?.('[data-testid="canvas"]') && typeof HTMLElement !== 'undefined' && active instanceof HTMLElement && active !== target &&
      pendingEditRevertsOnBlur(owner, active)) {
    active.blur()
    if (commitPendingEdits(owner, options)) return true
    active.focus({ preventScroll: true })
    return false
  }
  return commitPendingEdits(owner, options)
}

const operationEpochs = new WeakMap<Owner, number>()
export function pendingOperationEpoch(owner: Owner) { return operationEpochs.get(owner) || 0 }
export function cancelPendingOperations(owner: Owner) { operationEpochs.set(owner, pendingOperationEpoch(owner) + 1) }
