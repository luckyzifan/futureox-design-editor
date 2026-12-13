import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AssistantWindowEvent, AssistantWindowSnapshot } from './assistant-window-contract'
import './assistant-window.css'

type AssistantBridge = {
  read(): Promise<AssistantWindowSnapshot>
  event(value: Extract<AssistantWindowEvent, { kind: 'prompt' | 'draft' | 'close' }>): Promise<{ status: string }>
  subscribe(callback: (snapshot: AssistantWindowSnapshot) => void): () => void
}

const bridge = () => (window as unknown as { coreAssistant?: AssistantBridge }).coreAssistant

const empty: AssistantWindowSnapshot = {
  locale: 'zh-CN', title: '设计助手', context: '', messages: [], draft: '', busy: false,
}

function AssistantWindow() {
  const [snapshot, setSnapshot] = useState<AssistantWindowSnapshot>(empty)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const composer = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const api = bridge()
    if (!api) { setError('独立助手窗口不可用'); return }
    let alive = true
    void api.read().then(next => {
      if (!alive) return
      setSnapshot(next)
      setDraft(next.draft)
    }).catch(() => { if (alive) setError('无法读取设计助手会话') })
    const unsubscribe = api.subscribe(next => {
      if (alive) setSnapshot(next)
    })
    return () => { alive = false; unsubscribe() }
  }, [])

  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight
  }, [snapshot.messages, snapshot.busy])

  useEffect(() => { composer.current?.focus() }, [])

  const send = async () => {
    const api = bridge()
    const text = draft.trim()
    if (!api || !text || snapshot.busy) return
    setError('')
    try {
      await api.event({ kind: 'prompt', text })
      setDraft('')
    } catch {
      setError(snapshot.locale === 'en' ? 'The message was not sent.' : '消息未发送。')
    }
  }

  const dock = async () => {
    const api = bridge()
    if (!api) return
    try {
      await api.event({ kind: 'draft', text: draft })
      await api.event({ kind: 'close' })
    } catch {
      window.close()
    }
  }

  const en = snapshot.locale === 'en'
  return <main className="assistant-window" aria-label={snapshot.title}>
    <header>
      <div>
        <strong>{snapshot.title}</strong>
        {snapshot.context && <small>{snapshot.context}</small>}
      </div>
      <button type="button" onClick={() => void dock()}>{en ? 'Return to sidebar' : '停靠回侧栏'}</button>
    </header>
    <div ref={transcript} className="assistant-transcript" aria-live="polite" aria-busy={snapshot.busy}>
      {!snapshot.messages.length && <p className="assistant-empty">{en
        ? 'This window mirrors the chat in the design file. Send a prompt here or return it to the sidebar.'
        : '此窗口与设计文件中的对话同步。可在此发送提示，或停靠回侧栏继续。'}</p>}
      {snapshot.messages.map(message => (
        <article key={message.id} className={`assistant-row is-${message.role}`} data-role={message.role}>
          <b>{message.role === 'user' ? (en ? 'You' : '你') : message.role === 'assistant' ? (en ? 'Assistant' : '助手') : (en ? 'System' : '系统')}</b>
          <p>{message.text}</p>
        </article>
      ))}
      {snapshot.busy && <p className="assistant-working" role="status">{en ? 'Assistant is working…' : '助手正在处理…'}</p>}
    </div>
    <div className="assistant-composer">
      <textarea ref={composer} rows={4} value={draft} maxLength={20000}
        aria-label={en ? 'Message the design assistant' : '向设计助手发送消息'}
        placeholder={en ? 'Describe the change you want…' : '描述你想做的修改…'}
        onChange={event => setDraft(event.target.value)}
        onBlur={() => { if (draft) void bridge()?.event({ kind: 'draft', text: draft }) }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') { event.preventDefault(); void dock() }
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() }
        }}/>
      <div>
        <span>{snapshot.busy ? (en ? 'Queued while the current turn finishes' : '当前回合结束后排队发送') : (en ? 'Enter sends · Shift+Enter adds a line' : 'Enter 发送 · Shift+Enter 换行')}</span>
        <button type="button" className="primary" disabled={snapshot.busy || !draft.trim()} onClick={() => void send()}>{en ? 'Send' : '发送'}</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  </main>
}

createRoot(document.getElementById('root')!).render(<AssistantWindow />)
