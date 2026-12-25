import { useEffect, useState } from 'react'
import { isSafePrototypeUrl, normalizeSafePrototypeUrl } from './prototype'

/** Draft-first URL editor: intermediate empty or incomplete text stays local
 * and never reaches the atomic prototype validator. Blur/Enter commits only a
 * safe external URL; a rejected commit keeps the draft and reports the error. */
export function PrototypeOpenLinkEditor({ url, openInNewTab, urlLabel, newTabLabel, disabled = false, tr, onCommit, onOpenInNewTabChange }: {
  url: string | undefined
  openInNewTab: boolean | undefined
  urlLabel: string
  newTabLabel: string
  disabled?: boolean
  tr: (source: string) => string
  /** Returns an error message when the document rejected the commit. */
  onCommit: (url: string) => string | undefined
  onOpenInNewTabChange: (openInNewTab: boolean) => void
}) {
  const [draft, setDraft] = useState(url ?? '')
  const [error, setError] = useState('')
  useEffect(() => {
    setDraft(url ?? '')
    setError('')
  }, [url])
  const commit = () => {
    if (disabled) return
    const normalized = normalizeSafePrototypeUrl(draft)
    if (!normalized || !isSafePrototypeUrl(normalized)) {
      setError('Invalid external prototype URL or target')
      return
    }
    const failure = onCommit(normalized)
    if (failure) {
      setError(failure)
      return
    }
    setDraft(normalized)
    setError('')
  }
  return (
    <div className="prototype-open-link-editor">
      <input
        type="url"
        data-testid="prototype-open-link-url"
        aria-label={urlLabel}
        placeholder="https://example.com"
        disabled={disabled}
        value={draft}
        aria-invalid={error ? true : undefined}
        onChange={(ev) => {
          setDraft(ev.target.value)
          if (error) setError('')
        }}
        onBlur={commit}
        onKeyDown={(ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault()
            commit()
          } else if (ev.key === 'Escape') {
            ev.preventDefault()
            setDraft(url ?? '')
            setError('')
          }
        }}
      />
      {error && <p role="alert">{tr(error)}</p>}
      <label className="check-row">
        <input
          type="checkbox"
          data-testid="prototype-open-link-new-tab"
          disabled={disabled}
          checked={openInNewTab !== false}
          onChange={(ev) => onOpenInNewTabChange(ev.target.checked)}
        />
        {newTabLabel}
      </label>
    </div>
  )
}
