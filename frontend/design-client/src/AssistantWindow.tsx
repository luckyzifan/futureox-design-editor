import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AssistantWindowEvent, AssistantWindowSnapshot } from './assistant-window-contract'
import { assistantToolRecord, AssistantMessageView } from './design-ai/AssistantMessage'
import { TaskPlanCard } from './design-ai/DesignChangesPanel'
import type { InterfaceLocale } from './interface-preference'
import './design-ai/design-agent.css'
import './assistant-window.css'

type AssistantBridge = {
  read(): Promise<AssistantWindowSnapshot>
  event(value: Extract<AssistantWindowEvent, { kind: 'prompt' | 'draft' | 'undo' | 'plan-dismiss' | 'close' }>): Promise<{ status: string }>
  subscribe(callback: (snapshot: AssistantWindowSnapshot) => void): () => void
}

const bridge = () => (window as unknown as { coreAssistant?: AssistantBridge }).coreAssistant

const empty: AssistantWindowSnapshot = {
  locale: 'zh-CN', title: '设计助手', context: '', messages: [], draft: '', busy: false,
}

const prefersDark = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-color-scheme: dark)').matches

export function AssistantWindow() {
  const [snapshot, setSnapshot] = useState<AssistantWindowSnapshot>(empty)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [systemDark, setSystemDark] = useState(prefersDark)
  const composer = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystemDark(media.matches)
    onChange()
    media.addEventListener?.('change', onChange)
    return () => media.removeEventListener?.('change', onChange)
  }, [])

  const appearance = snapshot.appearance ?? snapshot.sketchAppearance ?? snapshot.theme ?? 'system'
  const dark = appearance === 'dark' || (appearance === 'system' && systemDark)
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = dark ? 'dark' : 'light'
    return () => { delete root.dataset.theme }
  }, [dark])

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

  const locale: InterfaceLocale = snapshot.locale === 'en' ? 'en' : 'zh-CN'
  const en = locale === 'en'

  const send = async () => {
    const api = bridge()
    const text = draft.trim()
    if (!api || !text) return
    setError('')
    try {
      await api.event({ kind: 'prompt', text })
      setDraft('')
    } catch {
      setError(en ? 'The message was not sent.' : '消息未发送。')
    }
  }

  const act = async (event: Extract<AssistantWindowEvent, { kind: 'undo' | 'plan-dismiss' }>) => {
    const api = bridge()
    if (!api) return
    setError('')
    try {
      await api.event(event)
    } catch {
      setError(en ? 'The editor did not accept that action.' : '编辑器未接受该操作。')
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

  return <main className="assistant-window" data-theme={dark ? 'dark' : 'light'} aria-label={snapshot.title}>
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
          <AssistantMessageView
            role={message.role}
            text={message.text}
            reasoning={message.reasoning}
            tools={message.tools?.map(assistantToolRecord)}
            locale={locale}
            onUndo={() => { if (snapshot.canUndo && snapshot.undoToken) void act({ kind: 'undo', undoToken: snapshot.undoToken }) }}
          />
        </article>
      ))}
      {snapshot.busy && <p className="assistant-working" role="status">{en ? 'Assistant is working…' : '助手正在处理…'}</p>}
    </div>
    {(snapshot.plan || snapshot.canUndo) && <div className="assistant-canvas-state">
      {snapshot.canUndo && snapshot.undoToken && <div className="assistant-canvas-actions">
        <button type="button" onClick={() => { if (snapshot.canUndo && snapshot.undoToken) void act({ kind: 'undo', undoToken: snapshot.undoToken }) }}>
          {en
            ? `Undo the last canvas edit${snapshot.changeCount ? ` (${snapshot.changeCount} changes)` : ''}`
            : `撤销上一步画布修改${snapshot.changeCount ? `（${snapshot.changeCount} 处变更）` : ''}`}
        </button>
      </div>}
      {snapshot.plan && <TaskPlanCard plan={{ ...snapshot.plan, updatedAt: 0 }} onDismiss={() => void act({ kind: 'plan-dismiss' })} locale={locale} />}
    </div>}
    <div className="assistant-composer">
      <textarea ref={composer} rows={4} value={draft} maxLength={20000}
        aria-label={en ? 'Message the design assistant' : '向设计助手发送消息'}
        placeholder={en ? 'Describe the change you want…' : '描述你想做的修改…'}
        onChange={event => setDraft(event.target.value)}
        onBlur={() => { void bridge()?.event({ kind: 'draft', text: draft }) }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') { event.preventDefault(); void dock() }
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() }
        }}/>
      <div>
        <span>{snapshot.busy ? (en ? 'Queued while the current turn finishes' : '当前回合结束后排队发送') : (en ? 'Enter sends · Shift+Enter adds a line' : 'Enter 发送 · Shift+Enter 换行')}</span>
        <button type="button" className="primary" disabled={!draft.trim()} onClick={() => void send()}>{en ? 'Send' : '发送'}</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  </main>
}

const mount = typeof document === 'undefined' ? null : document.getElementById('root')
if (mount) createRoot(mount).render(<AssistantWindow />)
