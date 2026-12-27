import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Shield, Square } from 'lucide-react'
import type { AssistantWindowEvent, AssistantWindowSnapshot } from './assistant-window-contract'
import { assistantToolRecord, AssistantMessageView } from './design-ai/AssistantMessage'
import { TaskPlanCard } from './design-ai/DesignChangesPanel'
import { PermissionCard } from './design-ai/PermissionCard'
import type { InterfaceLocale } from './interface-preference'
import { isCompositionKey } from './modal-keyboard'
import './design-ai/design-agent.css'
import './assistant-window.css'

type AssistantWindowOutgoingEvent = Extract<AssistantWindowEvent, {
  kind: 'prompt' | 'draft' | 'undo' | 'plan-dismiss' | 'close' | 'stop' | 'permission-decision' | 'write-decision'
}>
type AssistantWindowActionEvent = Exclude<AssistantWindowOutgoingEvent, { kind: 'prompt' | 'draft' }>

type AssistantBridge = {
  read(): Promise<AssistantWindowSnapshot>
  event(value: AssistantWindowOutgoingEvent): Promise<{ status: string }>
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
  const [inFlight, setInFlight] = useState(false)
  const [systemDark, setSystemDark] = useState(prefersDark)
  const inFlightRef = useRef(false)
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
  const permissionPrompt = snapshot.permission ? {
    id: snapshot.permission.id,
    toolName: snapshot.permission.toolName,
    server: snapshot.permission.server,
    arguments: {},
    reason: snapshot.permission.reason,
    expiresAt: snapshot.permission.expiresAt,
    allowSession: snapshot.permission.allowSession,
  } : null

  const send = async () => {
    const api = bridge()
    const text = draft.trim()
    if (!api || !text || inFlightRef.current) return
    inFlightRef.current = true
    setInFlight(true)
    setError('')
    try {
      await api.event({ kind: 'prompt', text })
      setDraft('')
    } catch {
      setError(en ? 'The message was not sent.' : '消息未发送。')
    } finally {
      inFlightRef.current = false
      setInFlight(false)
    }
  }

  const act = async (event: AssistantWindowActionEvent) => {
    const api = bridge()
    if (!api || inFlightRef.current) return
    inFlightRef.current = true
    setInFlight(true)
    setError('')
    try {
      await api.event(event)
    } catch {
      setError(en ? 'The editor did not accept that action.' : '编辑器未接受该操作。')
    } finally {
      inFlightRef.current = false
      setInFlight(false)
    }
  }

  const dock = async () => {
    const api = bridge()
    if (!api || inFlightRef.current) return
    inFlightRef.current = true
    setInFlight(true)
    try {
      await api.event({ kind: 'draft', text: draft })
      await api.event({ kind: 'close' })
    } catch {
      window.close()
    } finally {
      inFlightRef.current = false
      setInFlight(false)
    }
  }

  const handleEscape = () => {
    if (snapshot.writeConfirmation) {
      void act({ kind: 'write-decision', allow: false })
      return
    }
    if (snapshot.permission) {
      void act({ kind: 'permission-decision', decision: 'deny' })
      return
    }
    void dock()
  }
  const escapeRef = useRef(handleEscape)
  escapeRef.current = handleEscape

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isCompositionKey(event) ||
        event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key !== 'Escape') return
      event.preventDefault()
      escapeRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return <main className="assistant-window" data-theme={dark ? 'dark' : 'light'} aria-label={snapshot.title}>
    <header>
      <div>
        <strong>{snapshot.title}</strong>
        {snapshot.context && <small>{snapshot.context}</small>}
      </div>
      <button type="button" disabled={inFlight} onClick={() => void dock()}>{en ? 'Return to sidebar' : '停靠回侧栏'}</button>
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
      {snapshot.permission && permissionPrompt && (
        <div className="assistant-permission">
          <PermissionCard
            prompt={permissionPrompt}
            summary={snapshot.permission.summary}
            locale={locale}
            onDecide={decision => { void act({ kind: 'permission-decision', decision }) }}
          />
        </div>
      )}
      {snapshot.busy && <p className="assistant-working" role="status">{en ? 'Assistant is working…' : '助手正在处理…'}</p>}
    </div>
    {(snapshot.plan || snapshot.canUndo) && <div className="assistant-canvas-state">
      {snapshot.canUndo && snapshot.undoToken && <div className="assistant-canvas-actions">
        <button type="button" disabled={inFlight} onClick={() => { if (snapshot.canUndo && snapshot.undoToken) void act({ kind: 'undo', undoToken: snapshot.undoToken }) }}>
          {en
            ? `Undo the last canvas edit${snapshot.changeCount ? ` (${snapshot.changeCount} changes)` : ''}`
            : `撤销上一步画布修改${snapshot.changeCount ? `（${snapshot.changeCount} 处变更）` : ''}`}
        </button>
      </div>}
      {snapshot.plan && <TaskPlanCard plan={{ ...snapshot.plan, updatedAt: 0 }} onDismiss={() => void act({ kind: 'plan-dismiss' })} locale={locale} />}
    </div>}
    {snapshot.writeConfirmation && <div className="assistant-write-confirm nomi-write-confirm" role="alertdialog"
      aria-label={en ? 'Confirm canvas write' : '确认写入画布'}>
      <div className="nomi-write-confirm-head">
        <Shield size={14} />
        <strong>{en
          ? `Confirm changes to “${snapshot.writeConfirmation.pageName}”`
          : `确认修改「${snapshot.writeConfirmation.pageName}」`}</strong>
      </div>
      <ul>{snapshot.writeConfirmation.summary.map((line, index) => <li key={index}>{line}</li>)}</ul>
      <div className="nomi-write-confirm-actions">
        <button type="button" className="nomi-pending-cancel" disabled={inFlight} onClick={() => { void act({ kind: 'write-decision', allow: false }) }}>
          {en ? 'Cancel' : '取消，不写入'}
        </button>
        <button type="button" className="primary" disabled={inFlight} onClick={() => { void act({ kind: 'write-decision', allow: true }) }}>
          {en ? 'Allow and write' : '允许并写入'}
        </button>
      </div>
    </div>}
    <div className="assistant-composer">
      <textarea ref={composer} rows={4} value={draft} maxLength={20000}
        aria-label={en ? 'Message the design assistant' : '向设计助手发送消息'}
        placeholder={en ? 'Describe the change you want…' : '描述你想做的修改…'}
        onChange={event => setDraft(event.target.value)}
        onBlur={() => { void bridge()?.event({ kind: 'draft', text: draft }) }}
        onKeyDown={event => {
          if (event.defaultPrevented || isCompositionKey(event.nativeEvent)) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            handleEscape()
            return
          }
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() }
        }}/>
      <div>
        <span>{snapshot.busy ? (en ? 'Queued while the current turn finishes' : '当前回合结束后排队发送') : (en ? 'Enter sends · Shift+Enter adds a line' : 'Enter 发送 · Shift+Enter 换行')}</span>
        <div className="assistant-composer-actions">
          {snapshot.busy && <button type="button" className="assistant-stop" disabled={inFlight}
            aria-label={en ? 'Stop generating' : '停止生成'}
            onClick={() => { void act({ kind: 'stop' }) }}>
            <Square size={11} />
            {en ? 'Stop' : '停止'}
          </button>}
          <button type="button" className="primary" disabled={inFlight || !draft.trim()} onClick={() => void send()}>{en ? 'Send' : '发送'}</button>
        </div>
      </div>
      {(error || snapshot.error) && <p role="alert">{error || snapshot.error}</p>}
    </div>
  </main>
}

const mount = typeof document === 'undefined' ? null : document.getElementById('root')
if (mount) createRoot(mount).render(<AssistantWindow />)
