import { useRef } from 'react'
import type { LeaveDecision, LeaveReason } from './desktop-session'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { historyRestoreDialogText, leaveBody, useProfessionalDialogText } from './professional-dialog-messages'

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
  const reverting = reason === 'revert'
  const restoreRevision = targetRevision ?? historyRestoreRevision ?? revision
  const restoresHistory = reason === 'history' || restoreRevision !== undefined
  const historyText = restoresHistory ? historyRestoreDialogText(name, restoreRevision, locale) : null
  return <div ref={backdrop} className="modal-backdrop" data-desktop-dialog="true" role="presentation"
    onPointerDown={(event) => {
      event.stopPropagation()
      if (event.target === event.currentTarget) {
        event.preventDefault()
        cancel.current?.focus({ preventScroll: true })
      }
    }}>
    <section className="remote-modal dialog-compact-alert" role="alertdialog" aria-modal="true" aria-labelledby="desktop-unsaved-title" tabIndex={-1}
      onKeyDown={(event) => modalKeyDown(event, () => onDecision('cancel'))}>
      <h2 id="desktop-unsaved-title">{historyText ? historyText.title : tr(reverting ? '恢复到上次保存？' : '保存当前设计的修改？')}</h2>
      <p>{historyText ? historyText.body : leaveBody(name, reason, locale)}</p>
      <div className="remote-actions">
        <button type="button" ref={cancel} onClick={() => onDecision('cancel')}>{historyText ? historyText.cancel : tr('取消')}</button>
        {historyText ? <>
          <button type="button" className="danger" data-destructive="true" onClick={() => onDecision('discard')}>{historyText.restore}</button>
          <button type="button" className="primary" onClick={() => onDecision('save')}>{historyText.saveFirst}</button>
        </> : <>
          {!reverting && <button type="button" onClick={() => onDecision('discard')}>{tr('不保存')}</button>}
          <button type="button" className={reverting ? 'danger' : 'primary'} data-destructive={reverting || undefined}
            onClick={() => onDecision(reverting ? 'discard' : 'save')}>{tr(reverting ? '恢复' : '保存')}</button>
        </>}
      </div>
    </section>
  </div>
}
