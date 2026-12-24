import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import './frame-presets.css'

export function SketchAssetPicker({ title, searchLabel, emptyLabel, confirmLabel, candidates, onChoose, onClose, floating = false, closeOnChoose = true, headerControls, footerControls }: {
  title: string
  searchLabel: string
  emptyLabel: string
  confirmLabel: string
  candidates: readonly { id: string; name: string; keywords?: string; source?: string; preview?: ReactNode }[]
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
  useModalOwnership(dialog, search)
  const searchNeedle = query.trim().toLocaleLowerCase()
  const matching = candidates.filter(({ name, keywords, source }) =>
    (name + ' ' + (keywords ?? '') + ' ' + (source ?? '')).toLocaleLowerCase().includes(searchNeedle))
  const choice = matching.find(({ id }) => id === chosen) ?? (matching.length === 1 ? matching[0] : undefined)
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
        className={floating ? 'frame-preset-panel sketch-replacement-panel sketch-insert-window' : 'frame-preset-panel sketch-replacement-panel'}
        data-ui-mode={uiMode} data-sketch-insert-window={floating ? 'true' : undefined}
        role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => modalKeyDown(event, onClose)}>
        <header>
          <strong>{title}</strong>
          <button type="button" className="dialog-close-btn" aria-label={locale === 'en' ? 'Close' : '关闭'} onClick={onClose}>×</button>
        </header>
        <form onSubmit={event => { event.preventDefault(); choose() }}>
          {headerControls}
          <input ref={search} type="search" aria-label={searchLabel} placeholder={searchLabel}
            value={query} onChange={event => { setQuery(event.target.value); setChosen(''); setError('') }} />
          {matching.length ? <>
            <ul className="sketch-asset-picker-list" role="listbox" aria-label={title}>
              {matching.map(({ id, name, source, preview }) => (
                <li key={id} role="presentation">
                  <button
                    type="button"
                    role="option"
                    aria-selected={choice?.id === id}
                    className="sketch-asset-picker-option"
                    onClick={() => { setChosen(id); setError('') }}
                    onDoubleClick={() => { choose() }}
                  >
                    {preview && <span className="sketch-asset-picker-preview">{preview}</span>}
                    <span className="sketch-asset-picker-name">{name}</span>
                    {source && <small className="sketch-asset-picker-source">{source}</small>}
                  </button>
                </li>
              ))}
            </ul>
            <select
              className="sketch-asset-picker-native"
              size={Math.min(8, Math.max(2, matching.length))}
              aria-label={title}
              tabIndex={-1}
              value={choice?.id || ''}
              style={{ display: 'none' }}
              onChange={event => { setChosen(event.target.value); setError('') }}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && choice) {
                  event.preventDefault()
                  if (!event.repeat) choose()
                }
              }}
            >
              {matching.map(({ id, name, source }) => <option key={id} value={id}>{source ? `${name} · ${source}` : name}</option>)}
            </select>
          </> : <p role="status" className="dialog-status-note">{emptyLabel}</p>}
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
