import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'

type Request = { value: string; resolve: (name: string | null) => void }

export function usePageNameDialog() {
  const [request, setRequest] = useState<Request | null>(null)
  const pending = useRef<Request | null>(null)
  const ask = useCallback((value: string) => new Promise<string | null>(resolve => {
    pending.current?.resolve(null)
    pending.current = { value, resolve }
    setRequest(pending.current)
  }), [])
  useEffect(() => () => { pending.current?.resolve(null); pending.current = null }, [])
  const dialog = request && <PageNameDialog value={request.value} finish={name => {
    if (pending.current !== request) return
    pending.current = null
    setRequest(null)
    request.resolve(name)
  }} />
  return [ask, dialog] as const
}

function PageNameDialog({ value, finish }: { value: string; finish: (name: string | null) => void }) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const form = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(value)
  useModalOwnership(form, input, document.querySelector<HTMLElement>('[data-testid="canvas"]'))
  useLayoutEffect(() => { input.current?.select() }, [])
  const title = en ? 'Rename page' : '重命名页面'
  return createPortal(<div className="modal-backdrop" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget) finish(null)
  }}>
    <form ref={form} className="remote-modal" style={{ width: 'min(360px, 90vw)' }}
      role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => modalKeyDown(event, () => finish(null))}
      onSubmit={event => {
        event.preventDefault()
        const name = input.current?.value.trim()
        if (name) finish(name)
      }}>
      <h2>{title}</h2>
      <label className="dialog-field">{en ? 'Page name' : '页面名称'}
        <input ref={input} defaultValue={value} onInput={event => setDraft(event.currentTarget.value)} />
      </label>
      <div className="dialog-actions">
        <button type="button" onClick={() => finish(null)}>{en ? 'Cancel' : '取消'}</button>
        <button type="submit" className="primary" disabled={!draft.trim()}>{en ? 'Rename' : '重命名'}</button>
      </div>
    </form>
  </div>, document.body)
}
