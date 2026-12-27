import { useEffect, useRef, useState, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import type { DesktopBridge } from './desktop'
import { dismissModalBackdrop, modalKeyDown, useModalOwnership } from './modal-keyboard'
import { useInterfacePreferences } from './interface-preference'
import { automationText } from './automation-interface-messages'

type PanelProps = { editor: Editor; desktop: DesktopBridge | null | undefined; onHistory?: () => void }
type DialogComponent = ComponentType<PanelProps & { onClose: () => void; returnFocus?: HTMLElement | null }>

/** Keep the always-visible launcher cheap. Desktop MCP registration is owned
 * independently by App and never waits for this optional dialog import. */
export function AutomationPanel(props: PanelProps) { return <Launcher {...props} /> }
export function NativeAutomationDialog(props: PanelProps & { onDismiss: () => void }) { return <Launcher {...props} /> }

function Launcher({ onDismiss, ...props }: PanelProps & { onDismiss?: () => void }) {
  const [open, setOpen] = useState(!!onDismiss)
  const [Dialog, setDialog] = useState<DialogComponent | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const loadingDialog = useRef<HTMLElement>(null)
  const loadingClose = useRef<HTMLButtonElement>(null)
  const backdropPointerDismissed = useRef(false)
  useModalOwnership(loadingDialog, loadingClose, trigger.current, open && !Dialog)
  const text = automationText[useInterfacePreferences().locale]
  useEffect(() => {
    if (!open || Dialog) return
    let current = true
    void import('./AutomationPanel').then(module => {
      if (current) setDialog(() => module.AutomationDialog)
    }).catch(() => {
      if (current) setLoadFailed(true)
    })
    // Closing, retrying or unmounting retires this load's UI ownership. The
    // browser may finish caching the module, but cannot reopen the dialog.
    return () => { current = false }
  }, [open, Dialog, attempt])
  const close = () => {
    setOpen(false)
    if (onDismiss) onDismiss(); else if (!Dialog) trigger.current?.focus()
  }
  const loadingModal = <div className="modal-backdrop"
    onPointerDownCapture={event => dismissModalBackdrop(event, close, backdropPointerDismissed)}
    onPointerDown={event => event.stopPropagation()}
    onClick={event => dismissModalBackdrop(event, close, backdropPointerDismissed)}>
    <section ref={loadingDialog} tabIndex={-1} className="remote-modal dialog-structured automation-dialog" role="dialog" aria-modal="true" aria-label={text.title}
      onPointerDown={event => event.stopPropagation()}
      onKeyDown={event => modalKeyDown(event, close)}>
      <div className="dialog-header">
        <div className="dialog-header-title"><h2>{text.title}</h2></div>
        <button ref={loadingClose} autoFocus type="button" className="dialog-close-btn" aria-label={text.closeLabel} onClick={close}>×</button>
      </div>
      <div className="dialog-body">
        {loadFailed ? <div className="dialog-card"><p role="alert">{text.loadFailed}{text.loadFailedDetail}</p><div className="dialog-footer-end"><button type="button" className="dialog-btn primary" onClick={() => { loadingClose.current?.focus(); setLoadFailed(false); setAttempt(value => value + 1) }}>{text.retry}</button></div></div> :
          <p className="dialog-status-note" role="status" aria-live="polite">{text.loading}</p>}
      </div>
    </section>
  </div>
  return <div className={onDismiss ? undefined : 'automation-launcher'}>
    {!onDismiss && <button ref={trigger} type="button" onClick={() => { if (!open) { setLoadFailed(false); setOpen(true) } }}>{text.open}</button>}
    {open && (Dialog ? <Dialog {...props} returnFocus={trigger.current} onClose={close} /> :
      (typeof document === 'undefined' ? loadingModal : createPortal(loadingModal, document.body)))}
  </div>
}
