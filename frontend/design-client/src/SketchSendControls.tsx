import { hasControlCharacters } from './shared/text'
import { SketchSelect } from './SketchSelect'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { commitPendingEdits } from './pending-edits'
import { useNoticeCountdown } from './notice-countdown'
import {
  bindSketchSend, currentSendSelection, revealSentLayers, sendSelection, sendSketchLayers, sendTargets,
  suggestedSendPage, type SendSelection, type SentLayers,
} from './sketch-send'
import './sketch-send.css'

type Prompt = { owner: SendSelection; newPage: boolean }
type Destination = Parameters<typeof sendSketchLayers>[2]
export const SEND_NOTICE_LIFETIME_MS = 6000
export function SketchSendControls({ editor, canOpen }: { editor: Editor; canOpen: () => boolean }) {
  const en = useInterfacePreferences().locale === 'en'
  const [prompt, open] = useState<Prompt>()
  const [sent, show] = useState<SentLayers>()
  const apply = (request: SendSelection, target: Destination) => {
    const done = sendSketchLayers(editor, request, target)
    open(undefined); show(done)
  }
  const remaining = useNoticeCountdown(!!sent, sent, SEND_NOTICE_LIFETIME_MS, () => show(undefined))
  useEffect(() => bindSketchSend(editor, (command, id) => {
    if (!canOpen() || !commitPendingEdits(editor) || !canOpen()) return
    const owner = sendSelection(editor)
    if (!owner) return
    show(undefined)
    if (command === 'sketch-send-components') apply(owner, { components: true })
    else if (id) apply(owner, { id })
    else open({ owner, newPage: command === 'sketch-send-new-page' })
  }), [editor, canOpen])
  const { page, doc, version } = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const current = prompt && currentSendSelection(editor, prompt.owner)
  useEffect(() => { if (prompt && !current) open(undefined) }, [prompt, current])
  if (prompt && current) return <PromptDialog editor={editor} en={en} prompt={prompt}
    close={() => open(undefined)} apply={destination => apply(prompt.owner, destination)} />
  if (!sent || page !== sent.page || doc !== sent.doc || version !== sent.version || editor.sessionGeneration !== sent.session) return null
  const { target, roots } = sent
  const name = roots.length === 1 ? '“' + doc.nodes[roots[0]].name + '”' : roots.length + (en ? ' layers' : ' 个图层')
  const pageName = doc.pages.find(p => p.id === target.page)!.name
  const section = target.depth ? (en ? ' / ' : '中的') + '“' + target.name + '”' : ''
  return <div className="sketch-send-notice" role="status" data-testid="sketch-sent">
    <span>{name + (en ? ' moved to ' : '已移至') + '“' + pageName + '”' + section}</span>
    <button type="button" onClick={() => {
      const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
      if (canvas && revealSentLayers(editor, sent, { width: canvas.clientWidth, height: canvas.clientHeight }))
        canvas.focus({ preventScroll: true })
      show(undefined)
    }}>{en ? (roots.length > 1 ? 'Go to Layers' : 'Go to Layer') : '转到图层'}</button>
    <button type="button" className="sketch-send-dismiss" aria-label={en ? 'Dismiss notification' : '关闭通知'}
      title={en ? 'Dismiss notification' : '关闭通知'} onClick={() => show(undefined)}>×</button>
    <div className="sketch-send-countdown" data-testid="sketch-send-countdown" data-countdown="true" aria-hidden="true">
      <i style={{ width: `${Math.max(0, Math.min(100, remaining / SEND_NOTICE_LIFETIME_MS * 100))}%` }} />
    </div>
  </div>
}

function PromptDialog({ editor, en, prompt, close, apply }: {
  editor: Editor; en: boolean; prompt: Prompt; close: () => void; apply: (destination: Destination) => void
}) {
  const targets = sendTargets(editor, prompt.owner)
  const dialog = useRef<HTMLFormElement>(null), input = useRef<HTMLInputElement>(null)
  const [choice, choose] = useState(prompt.newPage ? '' : targets.find(t => !t.current)?.id ?? '')
  const [name, setName] = useState(suggestedSendPage(prompt.owner, en))
  useModalOwnership(dialog, input)
  useEffect(() => { if (!choice) input.current?.select() }, [choice])
  const invalidName = !choice && (!name.trim() || hasControlCharacters(name))
  const title = prompt.newPage ? (en ? 'New Page' : '新建页面') : (en ? 'Send To' : '发送至')
  return createPortal(<div className="modal-backdrop" onPointerDown={e => {
    e.stopPropagation()
    if (e.target === e.currentTarget) close()
  }}>
    <form ref={dialog} className="remote-modal dialog-compact-alert sketch-send-dialog" role="dialog" tabIndex={-1}
      aria-modal="true" aria-label={title} onKeyDown={e => modalKeyDown(e, close)}
      onSubmit={e => { e.preventDefault(); if (!invalidName) apply(choice ? { id: choice } : { newPage: name }) }}>
      <h2>{title}</h2>
      {!prompt.newPage && <SketchSelect aria-label={en ? 'Page or section' : '页面或分区'} value={choice}
        onChange={event => choose(event.target.value)}>
        {targets.map(t => <option key={t.id} value={t.id} disabled={t.current}>{'　'.repeat(t.depth) + t.name}</option>)}
        <option value="">{en ? 'New Page…' : '新建页面…'}</option>
      </SketchSelect>}
      {!choice && <label>{en ? 'Enter a name for the new page.' : '输入新页面的名称。'}
        <input aria-label={en ? 'Page name' : '页面名称'} ref={input} value={name} maxLength={256}
          onChange={e => setName(e.currentTarget.value)} />
      </label>}
      {!choice && hasControlCharacters(name) && <p role="alert">{en ? 'Remove control characters from the page name.' : '请移除页面名称中的控制字符。'}</p>}
      <div className="remote-actions">
        <button type="button" onClick={close}>{en ? 'Cancel' : '取消'}</button>
        <button type="submit" className="primary" disabled={invalidName}>
          {choice ? (en ? 'Move' : '移动') : (en ? 'Create' : '创建')}
        </button>
      </div>
    </form>
  </div>, document.body)
}
