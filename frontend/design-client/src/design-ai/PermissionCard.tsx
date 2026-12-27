/**
 * Write-confirmation PermissionCard with auto-deny countdown.
 * Adapted directly from Cookieboty/nomi-ai (`packages/ai-chat/src/components/Conversation/PermissionCard.tsx`,
 * MIT License, Copyright (c) 2026 Cookieboty and contributors).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import type { PermissionPrompt } from './agent-loop'
import { translateAgent, useAgentText } from './agent-english'
import type { InterfaceLocale } from '../interface-preference'

function formatPermissionArguments(args: unknown): string {
  const seen = new WeakSet<object>()
  try {
    const serialized = JSON.stringify(
      args ?? {},
      (_key, value) => {
        if (typeof value === 'bigint') return value.toString()
        if (typeof value === 'object' && value !== null) {
          if (seen.has(value)) return '[Circular]'
          seen.add(value)
        }
        return value
      },
      2,
    )
    return (serialized ?? '').slice(0, 600)
  } catch (error) {
    void error
    return '[Unserializable arguments]'
  }
}

export function PermissionCard({
  prompt,
  onDecide,
  summary: summaryOverride,
  locale,
}: {
  prompt: PermissionPrompt
  onDecide: (decision: 'allow' | 'allow-session' | 'deny') => void
  summary?: string
  locale?: InterfaceLocale
}) {
  const agentText = useAgentText()
  const tr = (source: string) => locale ? translateAgent(source, locale) : agentText.tr(source)
  const [leftSec, setLeftSec] = useState(() => Math.max(0, Math.ceil((prompt.expiresAt - Date.now()) / 1000)))
  const [decided, setDecided] = useState(false)
  const decidedRef = useRef(false)
  const promptIdRef = useRef(prompt.id)
  const expiresAtRef = useRef(prompt.expiresAt)
  expiresAtRef.current = prompt.expiresAt
  const onDecideRef = useRef(onDecide)
  onDecideRef.current = onDecide

  const decide = useCallback((decision: 'allow' | 'allow-session' | 'deny') => {
    if (decidedRef.current) return
    const expired = expiresAtRef.current <= Date.now()
    const effective: 'allow' | 'allow-session' | 'deny' = expired ? 'deny' : decision
    decidedRef.current = true
    setDecided(true)
    onDecideRef.current(effective)
  }, [])

  useEffect(() => {
    if (promptIdRef.current !== prompt.id) {
      promptIdRef.current = prompt.id
      decidedRef.current = false
      setDecided(false)
    }
    const remainingMs = prompt.expiresAt - Date.now()
    const initialLeft = Math.max(0, Math.ceil(remainingMs / 1000))
    setLeftSec(initialLeft)
    if (remainingMs <= 0) {
      decide('deny')
      return
    }
    const timeout = window.setTimeout(() => {
      setLeftSec(0)
      decide('deny')
    }, remainingMs)
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((prompt.expiresAt - Date.now()) / 1000))
      setLeftSec(remaining)
      if (remaining <= 0) {
        window.clearInterval(timer)
        decide('deny')
      }
    }, 500)
    return () => {
      window.clearTimeout(timeout)
      window.clearInterval(timer)
    }
  }, [prompt.id, prompt.expiresAt, decide])

  const summary = useMemo(
    () => summaryOverride ?? formatPermissionArguments(prompt.arguments),
    [summaryOverride, prompt.arguments],
  )
  const expired = leftSec <= 0

  return (
    <div className="nomi-perm" role="region" aria-label={tr("确认设计操作权限")}>
      <div className="nomi-perm-head">
        <ShieldAlert size={16} />
        <span className="nomi-perm-title">{prompt.reason}</span>
        <span className="nomi-perm-source">{prompt.server}</span>
        <span className="nomi-perm-timer">{leftSec}s</span>
      </div>
      <code className="nomi-perm-summary">
        {prompt.toolName}
        {summary && summary !== '{}' ? `\n${summary}` : ''}
      </code>
      <div className="nomi-perm-actions">
        <button type="button" className="nomi-perm-allow" disabled={decided || expired} onClick={() => decide('allow')}>
          {tr("允许此次")}
        </button>
        {prompt.allowSession !== false && (
          <button type="button" className="nomi-perm-deny" disabled={decided || expired} onClick={() => decide('allow-session')}>
            {tr("本会话自动允许")}
          </button>
        )}
        <button type="button" className="nomi-perm-deny" disabled={decided} onClick={() => decide('deny')}>
          {tr("拒绝")}
        </button>
      </div>
    </div>
  )
}
