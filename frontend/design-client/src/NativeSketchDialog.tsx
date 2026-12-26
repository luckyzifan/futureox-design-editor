import { useEffect, useRef, useState, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import type { DesktopBridge } from './desktop'
import { modalKeyDown, useModalOwnership, dismissModalBackdrop } from './modal-keyboard'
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
  const [Dialog, setDialog] = useState<NativeSketchContent | null>(null), [error, setError] = useState(false), [attempt, setAttempt] = useState(0)
  const container = useRef<HTMLDivElement>(null), loadingClose = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (Dialog) return
    let current = true
    void load().then(value => { if (current) setDialog(() => value) }).catch(() => { if (current) setError(true) })
    return () => { current = false }
  }, [Dialog, load, attempt])
  const dismissed = useRef(false)
  useModalOwnership(container, loadingClose, returnFocus, !suspended)
  return createPortal(<div ref={container} hidden={suspended}>
    {Dialog ? <Dialog bridge={bridge} mode={mode} onClose={onClose} onImportCompatibility={onImportCompatibility} /> :
      <div className="modal-backdrop" data-desktop-dialog="true" onPointerDown={event => dismissModalBackdrop(event, onClose, dismissed)}><section className="remote-modal dialog-compact-alert" role="dialog" aria-modal="true" aria-label={tr('原生 Sketch')} tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, onClose)}>
        <h2>{mode === 'inspect' ? tr('预览原生 Sketch（只读）') : tr('编辑原生 Sketch（有限支持）')}</h2>
        {error ? <p role="alert">{tr('无法载入 Sketch 面板，请重试。')}</p> :
          <p role="status" aria-live="polite">{tr('正在载入原生 Sketch 面板…')}</p>}
        <div className="remote-actions">
          {error && <button type="button" className="dialog-btn primary" onClick={() => { loadingClose.current?.focus(); setError(false); setAttempt(value => value + 1) }}>{tr('重试')}</button>}
          <button ref={loadingClose} autoFocus type="button" className="dialog-btn" onClick={onClose}>{tr('取消')}</button>
        </div>
      </section></div>}
  </div>, document.body)
}
