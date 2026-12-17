import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import type { DesignDocument } from './model'

/** A refused export whose refusal the explicit compatibility copy can resolve.
 * `fig` discards the named authored feature; `sketch` bakes the geometry into
 * editable vectors. The default export keeps refusing in both cases. */
export type ExportRefusalChoicePrompt = Readonly<{
  kind: 'fig' | 'sketch'
  document: DesignDocument
  pageId?: string
  label: string
  session: number
  version: number
  /** Localized explanation of the refusal, shown verbatim. */
  reason: string
}>

export function ExportRefusalChoiceDialog({ prompt, busy, onCancel, onConfirm }: {
  prompt: ExportRefusalChoicePrompt
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const en = useInterfacePreferences().locale === 'en'
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, cancel)
  const title = prompt.kind === 'fig'
    ? (en ? 'Native .fig export was refused' : '原生 .fig 导出已被拒绝')
    : (en ? 'Sketch export was refused' : 'Sketch 导出已被拒绝')
  const note = prompt.kind === 'fig'
    ? (en
      ? '“Discard and continue exporting” writes a compatibility .fig copy without the features named above. Every other unsupported feature still refuses the export, and the editable source document is unchanged.'
      : '选择「丢弃后继续导出」会写出一份兼容 .fig 副本，去掉上面提到的内容。其他不支持的内容仍会拒绝导出，可编辑源文档保持不变。')
    : (en
      ? '“Bake to vectors and continue exporting” converts the geometry named above into editable Sketch vectors. Other unsupported content still refuses the export, and the editable source document is unchanged.'
      : '选择「烘焙为矢量并继续导出」会把上面提到的几何转换为可编辑的 Sketch 矢量。其他不支持的内容仍会拒绝导出，可编辑源文档保持不变。')
  return createPortal(<div className="frame-preset-backdrop" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget && !busy) onCancel()
  }}>
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel"
      role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => modalKeyDown(event, () => { if (!busy) onCancel() })}>
      <header><strong>{title}</strong></header>
      <div className="frame-preset-body">
        <p className="dialog-status-note">{prompt.reason}</p>
        <p className="dialog-status-note">{note}</p>
        <div className="sketch-dialog-actions">
          <button ref={cancel} className="dialog-btn" disabled={busy} onClick={onCancel}>{en ? 'Cancel' : '取消'}</button>
          <button className="dialog-btn primary" disabled={busy} onClick={onConfirm}>{busy
            ? (en ? 'Exporting…' : '正在导出…')
            : prompt.kind === 'fig'
              ? (en ? 'Discard and continue exporting' : '丢弃后继续导出')
              : (en ? 'Bake to vectors and continue exporting' : '烘焙为矢量并继续导出')}</button>
        </div>
      </div>
    </section>
  </div>, document.body)
}
