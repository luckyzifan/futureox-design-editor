/**
 * Write-confirmation PermissionCard with auto-deny countdown.
 * Adapted directly from Cookieboty/nomi-ai (`packages/ai-chat/src/components/Conversation/PermissionCard.tsx`,
 * MIT License, Copyright (c) 2026 Cookieboty and contributors).
 */
import { useEffect, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import type { PermissionPrompt } from './agent-loop'
import { translateAgent, useAgentText } from './agent-english'
import type { InterfaceLocale } from '../interface-preference'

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

  useEffect(() => {
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((prompt.expiresAt - Date.now()) / 1000))
      setLeftSec(remaining)
      if (remaining <= 0) {
        window.clearInterval(timer)
        onDecide('deny')
      }
    }, 500)
    return () => window.clearInterval(timer)
  }, [prompt.id, prompt.expiresAt, onDecide])

  const summary = summaryOverride ?? JSON.stringify(prompt.arguments || {}, null, 2).slice(0, 600)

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
        <button type="button" className="nomi-perm-allow" onClick={() => onDecide('allow')}>
          {tr("允许此次")}
        </button>
        {prompt.allowSession !== false && (
          <button type="button" className="nomi-perm-deny" onClick={() => onDecide('allow-session')}>
            {tr("本会话自动允许")}
          </button>
        )}
        <button type="button" className="nomi-perm-deny" onClick={() => onDecide('deny')}>
          {tr("拒绝")}
        </button>
      </div>
    </div>
  )
}
