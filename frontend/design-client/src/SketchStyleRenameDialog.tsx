import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { modalBackdropProps, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { renameSketchSharedStyle, subscribeSketchStyleRename, type SketchStyleRenameRequest } from './sketch-text-style'

export function SketchStyleRenameDialog({ editor }: { editor: Editor }) {
  const { locale } = useProfessionalDialogText()
  const en = locale === 'en'
  const readOnly = useEditorReadOnly(editor)
  const [request, setRequest] = useState<SketchStyleRenameRequest & { editor: Editor; session: number }>()
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const dialog = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const close = () => { opener.current = null; setRequest(undefined); setError('') }
  useModalOwnership(dialog, input, opener.current, Boolean(request))
  useModalEscape(Boolean(request), close)
  useEffect(() => subscribeSketchStyleRename(next => {
    const active = document.activeElement
    if (!dialog.current?.contains(active)) {
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null
    }
    if (editor.readOnly) return
    setRequest({ ...next, editor, session: editor.sessionGeneration })
    setName(next.currentName)
    setError('')
  }), [editor])
  if (!request) return null
  const submit = () => {
    if (editor !== request.editor || editor.sessionGeneration !== request.session || editor.readOnly) {
      close()
      return
    }
    if (!renameSketchSharedStyle(editor, request.styleId, name)) {
      setError(en ? 'Could not rename this style.' : '无法重命名此样式。')
      return
    }
    close()
  }
  return createPortal(
    <div className="modal-backdrop" {...modalBackdropProps(close)}>
      <section ref={dialog} role="dialog" aria-modal="true" tabIndex={-1}
        aria-label={en ? 'Rename Style' : '重命名样式'} className="remote-modal dialog-structured"
        data-testid="sketch-style-rename-dialog" onKeyDown={event => modalKeyDown(event, close)}>
        <h2>{en ? 'Rename Style' : '重命名样式'}</h2>
        <form onSubmit={event => { event.preventDefault(); submit() }}>
          <label htmlFor="sketch-style-rename-input">{en ? 'Style name' : '样式名称'}</label>
          <input id="sketch-style-rename-input" ref={input}
            aria-label={en ? 'Style name' : '样式名称'} value={name} maxLength={512}
            onChange={event => { setName(event.currentTarget.value); setError('') }} />
          {error && <p role="alert">{error}</p>}
          <div className="remote-actions">
            <button type="button" onClick={close}>{en ? 'Cancel' : '取消'}</button>
            <button type="submit" className="primary" disabled={readOnly || !name.trim()}>{en ? 'Rename' : '重命名'}</button>
          </div>
        </form>
      </section>
    </div>,
    document.body,
  )
}
