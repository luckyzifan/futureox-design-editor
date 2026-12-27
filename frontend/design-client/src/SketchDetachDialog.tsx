import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, primaryBackdropPress, useModalEscape, useModalOwnership } from './modal-keyboard'
import { bindSketchDetachPrompt, type SketchDetachPrompt } from './sketch-detach'

export function SketchDetachDialog({editor}:{editor:Editor}) {
  const [prompt,setPrompt] = useState<SketchDetachPrompt>()
  useEffect(()=>bindSketchDetachPrompt(editor,setPrompt),[editor])
  return prompt && <Confirmation editor={editor} prompt={prompt} close={()=>setPrompt(undefined)}/>
}

function Confirmation({editor,prompt,close}:{editor:Editor;prompt:SketchDetachPrompt;close:()=>void}) {
  const readOnly = useEditorReadOnly(editor)
  const busy = useSyncExternalStore(
    editor.subscribe,
    () => editor.state.busy || editor.interactionActive,
    () => false,
  )
  const blocked = readOnly || busy
  const en = useInterfacePreferences().locale === 'en'
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog,cancel)
  useModalEscape(true,close)
  const confirm = () => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return
    close()
    prompt.remove()
  }
  return createPortal(<div className="frame-preset-backdrop" onPointerDown={event=>primaryBackdropPress(event,close)}>
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel"
      role="dialog" aria-modal="true" aria-label={prompt.title} onKeyDown={event=>modalKeyDown(event,close)}>
      <header><strong>{prompt.title}</strong></header>
      <div className="frame-preset-body">
        <p className="dialog-status-note">{prompt.body}</p>
        <div className="sketch-dialog-actions">
          <button type="button" ref={cancel} className="dialog-btn" onClick={close}>{en?'Cancel':'取消'}</button>
          <button type="button" className="dialog-btn primary" disabled={blocked} onClick={confirm}>{prompt.confirm ?? (en?'Remove':'移除')}</button>
        </div>
      </div>
    </section>
  </div>,document.body)
}
