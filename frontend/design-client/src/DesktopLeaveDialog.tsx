import { useEffect, useRef } from 'react'
import type { LeaveDecision, LeaveReason } from './desktop-session'
import { leaveBody, useProfessionalDialogText } from './professional-dialog-messages'
import { modalKeyDown } from './modal-keyboard'

export function DesktopLeaveDialog({ name, reason, onDecision }: {
  name: string
  reason: LeaveReason
  onDecision: (decision: LeaveDecision) => void
}) {
  const { tr, locale } = useProfessionalDialogText()
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const previous = document.activeElement
    cancel.current?.focus()
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [])
  return <div className="modal-backdrop" data-desktop-dialog="true" role="presentation" onPointerDown={(event) => event.stopPropagation()}>
    <section className="remote-modal dialog-compact-alert" role="alertdialog" aria-modal="true" aria-labelledby="desktop-unsaved-title" onKeyDown={(event) => modalKeyDown(event, () => onDecision('cancel'))}>
      <h2 id="desktop-unsaved-title">{tr('保存当前设计的修改？')}</h2>
      <p>{leaveBody(name, reason, locale)}</p>
      <div className="remote-actions">
        <button type="button" ref={cancel} onClick={() => onDecision('cancel')}>{tr('取消')}</button>
        <button type="button" onClick={() => onDecision('discard')}>{tr('不保存')}</button>
        <button type="button" className="primary" onClick={() => onDecision('save')}>{tr('保存')}</button>
      </div>
    </section>
  </div>
}
