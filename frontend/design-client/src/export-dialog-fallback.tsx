import { useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { InterfaceLocale } from './interface-preference'
import { dismissModalBackdrop, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'

const copy = {
  'zh-CN': { title: '导出图像', close: '关闭', closeLabel: '关闭切图', loading: '正在加载面板…' },
  en: { title: 'Export', close: 'Close', closeLabel: 'Close export', loading: 'Loading panel…' },
} as const

/** Modal shell for the export dialog while its deferred module is loading or
 * failed to load. It owns focus, inert background, Escape, and backdrop
 * dismissal so the placeholder behaves like the real panel and a slow CPU or
 * large document cannot leave the dialog open to canvas input. */
export function ExportDialogFallback({ locale, onClose, failure }: {
  locale: InterfaceLocale
  onClose: () => void
  failure?: ReactNode
}) {
  const text = copy[locale]
  const dialog = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const pointerDismissed = useRef(false)
  useModalOwnership(dialog, closeButton)
  useModalEscape(true, onClose)
  const closeProps = {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => dismissModalBackdrop(event, onClose, pointerDismissed),
    onClick: (event: ReactMouseEvent<HTMLDivElement>) => dismissModalBackdrop(event, onClose, pointerDismissed),
  }
  return (
    <div className="feature-backdrop" {...closeProps}>
      <section
        ref={dialog}
        className="design-tools export-panel"
        role="dialog"
        aria-modal="true"
        aria-label={text.title}
        tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, onClose)}
      >
        <header>
          <strong>{text.title}</strong>
          <button ref={closeButton} type="button" className="dialog-close-btn" onClick={onClose} aria-label={text.closeLabel}>
            {text.close}
          </button>
        </header>
        {failure ?? <p className="dialog-status-note" role="status">{text.loading}</p>}
      </section>
    </div>
  )
}
