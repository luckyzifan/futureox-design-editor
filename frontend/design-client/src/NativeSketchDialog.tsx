import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import type { DesktopBridge } from './desktop'
import { modalKeyDown, modalPopoverOwnsNode } from './modal-keyboard'
import { useProfessionalDialogText } from './professional-dialog-messages'

export type NativeSketchContentProps = { bridge: DesktopBridge; mode: 'inspect' | 'edit'; onClose: () => void; onImportCompatibility?: () => void }
type NativeSketchContent = ComponentType<NativeSketchContentProps>
const loadContent = () => import('./NativeSketchDialogContent').then(module => module.NativeSketchDialogContent)

/** The optional native UI stays out of the startup chunk. This small portal owns
 * focus continuously across loading/error/content and yields to .fd close prompts. */
export function NativeSketchDialog({ bridge, mode, onClose, onImportCompatibility, returnFocus, suspended = false, load = loadContent }: NativeSketchContentProps & {
  returnFocus?: HTMLElement | null; suspended?: boolean; load?: () => Promise<NativeSketchContent>
}) {
  const { tr } = useProfessionalDialogText()
  const [Dialog, setDialog] = useState<NativeSketchContent | null>(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0)
  const container = useRef<HTMLDivElement>(null), loadingClose = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (Dialog) return
    let current = true
    void load().then(value => { if (current) setDialog(() => value) }).catch(failure => { if (current) setError(failure instanceof Error ? failure.message : String(failure)) })
    return () => { current = false }
  }, [Dialog, load, attempt])
  useLayoutEffect(() => {
    if (suspended) return
    const previous = returnFocus || (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    const background = [...document.body.children].filter(element => element !== container.current).map(element => ({ element, inert: element.getAttribute('inert') }))
    const overflow = document.body.style.overflow
    for (const { element } of background) element.setAttribute('inert', '')
    document.body.style.overflow = 'hidden'
    const focus = () => {
      const root = container.current
      const control = root?.querySelector<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)') ??
        root?.querySelector<HTMLElement>('[tabindex="-1"]')
      control?.focus({ preventScroll: true })
    }
    let blurTimer: ReturnType<typeof setTimeout> | null = null
    const cancelPendingBlur = () => {
      if (blurTimer !== null) {
        clearTimeout(blurTimer)
        blurTimer = null
      }
    }
    const retainFocus = (event: FocusEvent) => {
      cancelPendingBlur()
      if (event.target instanceof Node && !container.current?.contains(event.target) && !modalPopoverOwnsNode(event.target)) focus()
    }
    const retainAfterBlur = (event: FocusEvent) => {
      const root = container.current
      if (!root || !(event.target instanceof Node) || !root.contains(event.target)) return
      if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) {
        cancelPendingBlur()
        return
      }
      if (modalPopoverOwnsNode(event.relatedTarget)) {
        cancelPendingBlur()
        return
      }
      cancelPendingBlur()
      blurTimer = setTimeout(() => {
        blurTimer = null
        if (!root.isConnected) return
        const active = document.activeElement
        if (active && active !== document.body && (root.contains(active) || modalPopoverOwnsNode(active))) return
        focus()
      }, 0)
    }
    document.addEventListener('focusin', retainFocus)
    document.addEventListener('focusout', retainAfterBlur)
    focus()
    return () => {
      cancelPendingBlur()
      document.removeEventListener('focusin', retainFocus)
      document.removeEventListener('focusout', retainAfterBlur)
      for (const { element, inert } of background) { if (inert === null) element.removeAttribute('inert'); else element.setAttribute('inert', inert) }
      document.body.style.overflow = overflow
      if (previous?.isConnected && !previous.closest('[inert]')) previous.focus({ preventScroll: true })
    }
  }, [returnFocus, suspended])
  return createPortal(<div ref={container} hidden={suspended}>
    {Dialog ? <Dialog bridge={bridge} mode={mode} onClose={onClose} onImportCompatibility={onImportCompatibility} /> :
      <div className="modal-backdrop" data-desktop-dialog="true" onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}><section className="remote-modal dialog-compact-alert" role="dialog" aria-modal="true" aria-label={tr('原生 Sketch')} tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, onClose)}>
        <h2>{mode === 'inspect' ? tr('预览原生 Sketch（只读）') : tr('编辑原生 Sketch（有限支持）')}</h2>
        {error ? <p role="alert">{tr(`面板载入失败：${error}`)}</p> :
          <p role="status" aria-live="polite">{tr('正在载入原生 Sketch 面板…')}</p>}
        <div className="remote-actions">
          {error && <button type="button" className="dialog-btn primary" onClick={() => { loadingClose.current?.focus(); setError(''); setAttempt(value => value + 1) }}>{tr('重试')}</button>}
          <button ref={loadingClose} autoFocus type="button" className="dialog-btn" onClick={onClose}>{tr('取消')}</button>
        </div>
      </section></div>}
  </div>, document.body)
}
