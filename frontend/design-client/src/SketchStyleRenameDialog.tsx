import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { renameSketchSharedStyle, subscribeSketchStyleRename, type SketchStyleRenameRequest } from './sketch-text-style'

export function SketchStyleRenameDialog({ editor }: { editor: Editor }) {
  const { locale } = useProfessionalDialogText()
  const en = locale === 'en'
  const [request, setRequest] = useState<SketchStyleRenameRequest>()
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const dialog = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useModalOwnership(dialog, input)
  useEffect(() => subscribeSketchStyleRename(next => {
    setRequest(next)
    setName(next.currentName)
    setError('')
  }), [])
  if (!request) return null
  const close = () => { setRequest(undefined); setError('') }
  const submit = () => {
    if (!renameSketchSharedStyle(editor, request.styleId, name)) {
      setError(en ? 'Could not rename this style.' : '无法重命名此样式。')
      return
    }
    close()
  }
  return createPortal(
    <div className="modal-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) close() }}>
      <section ref={dialog} role="dialog" aria-modal="true" tabIndex={-1}
        aria-label={en ? 'Rename Style' : '重命名样式'} className="remote-modal dialog-structured"
        data-testid="sketch-style-rename-dialog" onKeyDown={event => modalKeyDown(event, close)}>
        <h2>{en ? 'Rename Style' : '重命名样式'}</h2>
        <form onSubmit={event => { event.preventDefault(); submit() }}>
          <label htmlFor="sketch-style-rename-input">{en ? 'Style name' : '样式名称'}</label>
          <input id="sketch-style-rename-input" ref={input} autoFocus
            aria-label={en ? 'Style name' : '样式名称'} value={name} maxLength={512}
            onChange={event => { setName(event.currentTarget.value); setError('') }} />
          {error && <p role="alert">{error}</p>}
          <div className="remote-actions">
            <button type="button" onClick={close}>{en ? 'Cancel' : '取消'}</button>
            <button type="submit" className="primary" disabled={!name.trim()}>{en ? 'Rename' : '重命名'}</button>
          </div>
        </form>
      </section>
    </div>,
    document.body,
  )
}
