import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { useInterfacePreferences } from './interface-preference'
import { modalBackdropProps, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import type { DesignDocument } from './model'
import { bilingual, exportRefusalChoiceCopy } from './sketch-compat-messages'

/** A refused export whose refusal the explicit compatibility copy can resolve.
 * `fig` discards the named authored feature; `sketch` bakes the geometry into
 * editable vectors or deduplicates conflicting embedded fonts (`dedupe-fonts`);
 * `rasterize-png` exports a PNG of the current page when no editable Sketch
 * carrier exists (3D effects, masks, connectors, ...). The default export keeps
 * refusing in every case. */
export type ExportRefusalChoicePrompt = Readonly<{
  kind: 'fig' | 'sketch'
  fallback?: 'bake' | 'discard' | 'rasterize-png' | 'dedupe-fonts'
  document: DesignDocument
  pageId?: string
  label: string
  session: number
  version: number
  /** Localized explanation of the refusal, shown verbatim. */
  reason: string
  /** User-visible names of the layers that blocked the lossless export. */
  blockedLayers?: readonly string[]
}>

export function ExportRefusalChoiceDialog({ prompt, busy, onCancel, onConfirm, returnFocus }: {
  prompt: ExportRefusalChoicePrompt
  returnFocus?: HTMLElement | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const { locale } = useInterfacePreferences()
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, cancel, returnFocus)
  const close = () => { if (!busy) onCancel() }
  useModalEscape(true, close)
  const fallback = prompt.kind === 'fig' ? 'discard' : prompt.fallback ?? 'bake'
  const copy = exportRefusalChoiceCopy(prompt.kind, fallback, locale)
  const layers = prompt.blockedLayers ?? []
  return createPortal(<div className="frame-preset-backdrop"
    {...modalBackdropProps(close)}>
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel"
      role="dialog" aria-modal="true" aria-label={copy.title} onKeyDown={event => modalKeyDown(event, close)}>
      <header><strong>{copy.title}</strong></header>
      <div className="frame-preset-body">
        <p className="dialog-status-note">{prompt.reason}</p>
        {layers.length > 0 && <div className="sketch-refusal-layers">
          <p className="dialog-status-note">{copy.affectedLayersHeading}</p>
          <ul aria-label={bilingual(locale, '受阻图层', 'Affected layers')}>
            {layers.map((layer, index) => <li key={`${index}-${layer}`}>{layer}</li>)}
          </ul>
        </div>}
        <p className="dialog-status-note">{copy.note}</p>
        <div className="sketch-dialog-actions">
          <button type="button" ref={cancel} className="dialog-btn" disabled={busy} onClick={onCancel}>{copy.cancelLabel}</button>
          <button type="button" className="dialog-btn primary" disabled={busy} onClick={onConfirm}>{busy
            ? copy.exportingLabel
            : copy.confirmLabel}</button>
        </div>
      </div>
    </section>
  </div>, document.body)
}
