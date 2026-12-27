import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useInterfacePreferences } from './interface-preference'
import { isCompositionKey, modalBackdropProps, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import { hasControlCharacters } from './shared/text'

type Request = { id: number; value: string; validate?: (name: string) => string | null; resolve: (name: string | null) => void }

export function usePageNameDialog() {
  const [request, setRequest] = useState<Request | null>(null)
  const pending = useRef<Request | null>(null)
  const nextId = useRef(0)
  const ask = useCallback((value: string, validate?: (name: string) => string | null) => new Promise<string | null>(resolve => {
    pending.current?.resolve(null)
    pending.current = { id: ++nextId.current, value, validate, resolve }
    setRequest(pending.current)
  }), [])
  useEffect(() => () => { pending.current?.resolve(null); pending.current = null }, [])
  const dialog = request && <PageNameDialog key={request.id} value={request.value} validate={request.validate} finish={name => {
    if (pending.current !== request) return
    pending.current = null
    setRequest(null)
    request.resolve(name)
  }} />
  return [ask, dialog] as const
}

function PageNameDialog({ value, validate, finish }: { value: string; validate?: (name: string) => string | null; finish: (name: string | null) => void }) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const form = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(value)
  const composing = useRef(false)
  const close = () => finish(null)
  useModalOwnership(form, input)
  useModalEscape(true, close)
  useLayoutEffect(() => { input.current?.select() }, [])
  const title = en ? 'Rename page' : '重命名页面'
  const trimmed = draft.trim()
  const validationError = trimmed && hasControlCharacters(trimmed)
    ? (en ? 'Page names cannot contain control characters' : '页面名称不能包含控制字符')
    : trimmed && validate ? validate(trimmed) : null
  return createPortal(<div className="modal-backdrop"
    {...modalBackdropProps(close)}>
    <form ref={form} className="remote-modal" style={{ width: 'min(360px, 90vw)' }}
      role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
      onKeyDown={event => {
        if (composing.current || isCompositionKey(event.nativeEvent)) {
          event.stopPropagation()
          if (event.key === 'Enter') event.preventDefault()
          return
        }
        modalKeyDown(event, close)
      }}
      onSubmit={event => {
        event.preventDefault()
        if (composing.current) return
        const name = input.current?.value.trim()
        if (!name || hasControlCharacters(name) || (validate && validate(name))) return
        finish(name)
      }}>
      <h2>{title}</h2>
      <label className="dialog-field">{en ? 'Page name' : '页面名称'}
        <input ref={input} defaultValue={value} aria-invalid={validationError ? true : undefined}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onInput={event => setDraft(event.currentTarget.value)} />
      </label>
      {validationError && <p role="alert" className="dialog-error">{validationError}</p>}
      <div className="remote-actions">
        <button type="button" onClick={() => finish(null)}>{en ? 'Cancel' : '取消'}</button>
        <button type="submit" className="primary" disabled={!trimmed || !!validationError}>{en ? 'Rename' : '重命名'}</button>
      </div>
    </form>
  </div>, document.body)
}
