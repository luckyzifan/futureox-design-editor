import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { bindSketchDetachPrompt, type SketchDetachPrompt } from './sketch-detach'

export function SketchDetachDialog({editor}:{editor:Editor}) {
  const [prompt,setPrompt] = useState<SketchDetachPrompt>()
  useEffect(()=>bindSketchDetachPrompt(editor,setPrompt),[editor])
  return prompt && <Confirmation prompt={prompt} close={()=>setPrompt(undefined)}/>
}

function Confirmation({prompt,close}:{prompt:SketchDetachPrompt;close:()=>void}) {
  const en = useInterfacePreferences().locale === 'en'
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog,cancel)
  return createPortal(<div className="frame-preset-backdrop" onPointerDown={event=>{
    event.stopPropagation()
    if (event.target === event.currentTarget) close()
  }}>
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel"
      role="dialog" aria-modal="true" aria-label={prompt.title} onKeyDown={event=>modalKeyDown(event,close)}>
      <header><strong>{prompt.title}</strong></header>
      <div className="sketch-replacement-body">
        <p className="dialog-status-note">{prompt.body}</p>
        <div className="sketch-dialog-actions">
          <button ref={cancel} className="dialog-btn" onClick={close}>{en?'Cancel':'取消'}</button>
          <button className="dialog-btn primary" onClick={()=>{ close(); prompt.remove() }}>{prompt.confirm ?? (en?'Remove':'移除')}</button>
        </div>
      </div>
    </section>
  </div>,document.body)
}
