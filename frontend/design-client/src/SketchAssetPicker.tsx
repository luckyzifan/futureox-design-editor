import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { SketchAssetPreview } from './SketchAssetPreview'
import { SketchCategoryGlyph, type SketchComponentCategory } from './sketch-component-categories'
import { highlightSearchMatch } from './search-highlight'
import type { DesignDocument } from './model'
import './frame-presets.css'

const pickerText = {
  en: { preview: 'Asset preview' },
  'zh-CN': { preview: '资源预览' },
} as const

export type SketchAssetPickerCandidate = {
  id: string
  name: string
  keywords?: string
  source?: string
  preview?: ReactNode
  color?: string
}

export function SketchAssetPicker({ title, searchLabel, emptyLabel, confirmLabel, candidates, doc, category, onChoose, onClose, floating = false, closeOnChoose = true, headerControls, footerControls }: {
  title: string
  searchLabel: string
  emptyLabel: string
  confirmLabel: string
  candidates: readonly SketchAssetPickerCandidate[]
  doc?: DesignDocument
  category?: SketchComponentCategory
  onChoose: (id: string) => string | void
  onClose: () => void
  floating?: boolean
  closeOnChoose?: boolean
  headerControls?: ReactNode
  footerControls?: ReactNode
}) {
  const { locale, uiMode } = useInterfacePreferences()
  const dialog = useRef<HTMLElement>(null), search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState(''), [chosen, setChosen] = useState(''), [error, setError] = useState('')
  const [inspected, setInspected] = useState('')
  useModalOwnership(dialog, search)
  const searchNeedle = query.trim().toLocaleLowerCase()
  const matching = candidates.filter(({ name, keywords, source }) =>
    (name + ' ' + (keywords ?? '') + ' ' + (source ?? '')).toLocaleLowerCase().includes(searchNeedle))
  const choice = matching.find(({ id }) => id === chosen) ?? (matching.length === 1 ? matching[0] : undefined)
  const previewChoice = matching.find(({ id }) => id === inspected) ?? choice ?? matching[0]
  const assetPreview = (candidate: SketchAssetPickerCandidate, large = false): ReactNode => {
    if (candidate.preview) return candidate.preview
    if (!doc || !category) return undefined
    return <SketchAssetPreview doc={doc} item={{ id: candidate.id, name: candidate.name, ...(candidate.color ? { color: candidate.color } : {}) }}
      category={category} icon={<SketchCategoryGlyph category={category} size={large ? 36 : 16} />} />
  }
  const largePreview = previewChoice ? assetPreview(previewChoice, true) : undefined
  const choose = () => {
    if (!choice) return
    const failure = onChoose(choice.id)
    if (failure) setError(failure)
    else if (closeOnChoose) onClose()
  }
  return createPortal(
    <div className={floating ? 'frame-preset-backdrop sketch-insert-window-backdrop' : 'frame-preset-backdrop'} onPointerDown={event => {
      event.stopPropagation()
      if (event.target === event.currentTarget) onClose()
    }}>
      <section ref={dialog} tabIndex={-1}
        className={[floating ? 'frame-preset-panel sketch-replacement-panel sketch-insert-window' : 'frame-preset-panel sketch-replacement-panel',
          largePreview ? 'sketch-asset-picker-panel' : ''].filter(Boolean).join(' ')}
        data-ui-mode={uiMode} data-sketch-insert-window={floating ? 'true' : undefined}
        data-sketch-asset-picker-preview={largePreview ? previewChoice?.id : undefined}
        role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => modalKeyDown(event, onClose)}>
        <header>
          <strong>{title}</strong>
          <button type="button" className="dialog-close-btn" aria-label={locale === 'en' ? 'Close' : '关闭'} onClick={onClose}>×</button>
        </header>
        <form onSubmit={event => { event.preventDefault(); choose() }}>
          {headerControls}
          <input ref={search} type="search" aria-label={searchLabel} placeholder={searchLabel}
            value={query} onChange={event => { setQuery(event.target.value); setChosen(''); setInspected(''); setError('') }} />
          {matching.length ? <div className="sketch-asset-picker-body">
            <ul className="sketch-asset-picker-list" role="listbox" aria-label={title}>
              {matching.map(candidate => {
                const { id, name, source } = candidate
                const preview = assetPreview(candidate)
                return (
                  <li key={id} role="presentation">
                    <button
                      type="button"
                      role="option"
                      data-value={id}
                      aria-selected={choice?.id === id}
                      className="sketch-asset-picker-option"
                      onMouseEnter={() => setInspected(id)}
                      onFocus={() => setInspected(id)}
                      onClick={() => { setChosen(id); setInspected(id); setError('') }}
                      onDoubleClick={() => { choose() }}
                    >
                      {preview && <span className="sketch-asset-picker-preview">{preview}</span>}
                      <span className="sketch-asset-picker-name">{highlightSearchMatch(name, query, 'search-match sketch-asset-picker-match')}</span>
                      {source && <small className="sketch-asset-picker-source">{source}</small>}
                    </button>
                  </li>
                )
              })}
            </ul>
            {largePreview && previewChoice ? <aside className="sketch-asset-picker-large"
              aria-label={pickerText[locale].preview} data-asset-id={previewChoice.id}>
              <div className="sketch-asset-picker-large-frame">{largePreview}</div>
              <strong>{highlightSearchMatch(previewChoice.name, query, 'search-match sketch-asset-picker-match')}</strong>
              {previewChoice.source && <small>{previewChoice.source}</small>}
              {previewChoice.keywords?.trim() && <p>{highlightSearchMatch(previewChoice.keywords, query, 'search-match sketch-asset-picker-match')}</p>}
            </aside> : null}
          </div> : <p role="status" className="dialog-status-note">{emptyLabel}</p>}
          {error && <p role="alert">{error}</p>}
          {footerControls}
          <div className="sketch-dialog-actions">
            <button type="button" className="dialog-btn" onClick={onClose}>{locale === 'en' ? 'Cancel' : '取消'}</button>
            <button type="submit" className="dialog-btn primary" disabled={!choice}>{confirmLabel}</button>
          </div>
        </form>
      </section>
    </div>,
    document.body,
  )
}
