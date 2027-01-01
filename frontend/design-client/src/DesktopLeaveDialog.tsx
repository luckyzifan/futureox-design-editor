import { useRef } from 'react'
import { createPortal } from 'react-dom'
import type { LeaveDecision, LeaveReason } from './desktop-session'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { historyRestoreDialogText, leaveBody, useProfessionalDialogText } from './professional-dialog-messages'

const workspaceReload = {
  en: {
    title: 'Reload from the local library?',
    body: (name: string) => `Reloading “${name}” from the local library will discard your unsaved changes.`,
    action: 'Reload',
  },
  'zh-CN': {
    title: '从本机文档库重新加载？',
    body: (name: string) => `将放弃对「${name}」尚未保存的修改，重新加载本机文档库中的版本。`,
    action: '重新加载',
  },
}

export function DesktopLeaveDialog({ name, reason, targetRevision, historyRestoreRevision, revision, onDecision }: {
  name: string
  reason: LeaveReason
  targetRevision?: number
  historyRestoreRevision?: number
  revision?: number
  onDecision: (decision: LeaveDecision) => void
}) {
  const { tr, locale } = useProfessionalDialogText()
  const backdrop = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(backdrop, cancel)
  const reloadText = reason === 'reloadWorkspace' ? workspaceReload[locale] : null
  const reverting = reason === 'revert' || !!reloadText
  const restoreRevision = targetRevision ?? historyRestoreRevision ?? revision
  const restoresHistory = reason === 'history' || restoreRevision !== undefined
  const historyText = restoresHistory ? historyRestoreDialogText(name, restoreRevision, locale) : null
  if (typeof document === 'undefined') return null
  // Always render the close confirmation as its own top-level body portal.
  // A body-portaled modal (CommandSearch, history, etc.) makes #root inert;
  // placing this dialog inside #root while inerting that modal's backdrop would
  // leave every body child inert and deadlock keyboard/pointer input.
  return createPortal(<div ref={backdrop} className="modal-backdrop" data-desktop-dialog="true" role="presentation"
    onPointerDown={(event) => {
      event.stopPropagation()
      if (event.target === event.currentTarget) {
        event.preventDefault()
        cancel.current?.focus({ preventScroll: true })
      }
    }}>
    <section className="remote-modal dialog-compact-alert" role="alertdialog" aria-modal="true" aria-labelledby="desktop-unsaved-title" tabIndex={-1}
      onKeyDown={(event) => modalKeyDown(event, () => onDecision('cancel'))}>
      <h2 id="desktop-unsaved-title">{historyText?.title ?? reloadText?.title ?? tr(reverting ? '恢复到上次保存？' : '保存当前设计的修改？')}</h2>
      <p>{historyText?.body ?? reloadText?.body(name) ?? leaveBody(name, reason, locale)}</p>
      <div className="remote-actions">
        <button type="button" ref={cancel} onClick={() => onDecision('cancel')}>{historyText ? historyText.cancel : tr('取消')}</button>
        {historyText ? <>
          <button type="button" className="danger" data-destructive="true" onClick={() => onDecision('discard')}>{historyText.restore}</button>
          <button type="button" className="primary" onClick={() => onDecision('save')}>{historyText.saveFirst}</button>
        </> : <>
          {!reverting && <button type="button" onClick={() => onDecision('discard')}>{tr('不保存')}</button>}
          <button type="button" className={reverting ? 'danger' : 'primary'} data-destructive={reverting || undefined}
            onClick={() => onDecision(reverting ? 'discard' : 'save')}>{reloadText?.action ?? tr(reverting ? '恢复' : '保存')}</button>
        </>}
      </div>
    </section>
  </div>, document.body)
}
