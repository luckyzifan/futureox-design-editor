/**
 * Nomi-style Circular SVG Context Token Usage Ring (`ContextUsageBar` pattern).
 *
 * Adapted from Cookieboty/nomi-ai (`SessionWorkspace/ContextUsageBar.tsx`,
 * MIT License, Copyright (c) 2026 Cookieboty and contributors):
 * - Compact 22x22 SVG ring beside the composer Send button with dashed track
 *   and accent/amber/danger progress arc (`data-level="ok|mid|high"`).
 * - Hover/click popover shows current context usage vs. model window,
 *   auto-compaction threshold, per-role token breakdown (system/user/assistant/
 *   tools/thinking), prompt cache hits, and a one-click "立即压缩上下文" button.
 */
import { useMemo, useState } from 'react'
import { Minimize2 } from 'lucide-react'
import type { LlmMessage, StreamUsage } from './agent-loop'
import { findModelMeta, formatTokenCount } from './provider-presets'
import { useAgentText } from './agent-english'

const R = 9
const C = 2 * Math.PI * R

function estimateCharsToTokens(chars: number): number {
  return chars <= 0 ? 0 : Math.max(1, Math.round(chars / 3.2))
}

export function ContextUsageRing({
  messages,
  sessionUsage,
  presetId,
  model,
  autoCompactTokens,
  canCompact,
  onCompact,
}: {
  messages: readonly LlmMessage[]
  sessionUsage: StreamUsage
  presetId?: string
  model?: string
  autoCompactTokens: number
  canCompact: boolean
  onCompact: () => void
}) {
  const { tr } = useAgentText()
  const [open, setOpen] = useState(false)

  const breakdown = useMemo(() => {
    let user = 0
    let assistant = 0
    let tools = 0
    let thinking = 0
    for (const m of messages) {
      if (m.role === 'user') {
        user += estimateCharsToTokens((m.content || '').length) + (m.images?.length || 0) * 500
      } else if (m.role === 'assistant') {
        assistant += estimateCharsToTokens((m.content || '').length)
        if (m.reasoning) thinking += estimateCharsToTokens(m.reasoning.length)
        if (m.toolCalls?.length) tools += estimateCharsToTokens(JSON.stringify(m.toolCalls).length)
      } else if (m.role === 'tool') {
        tools += estimateCharsToTokens((m.content || '').length) + (m.images?.length || 0) * 500
      }
    }
    const system = messages.length > 0 ? 950 : 0
    const estimatedTotal = system + user + assistant + tools + thinking
    const used = Math.max(estimatedTotal, sessionUsage.inputTokens > 0 ? Math.min(sessionUsage.inputTokens, estimatedTotal * 2 + 2000) : 0)
    return { system, user, assistant, tools, thinking, used }
  }, [messages, sessionUsage.inputTokens])

  const meta = model ? findModelMeta(presetId, model) : undefined
  const windowSize = meta?.ctx && meta.ctx > 0 ? meta.ctx : 128_000
  const pct = Math.min(100, Math.round((breakdown.used / Math.max(1, windowSize)) * 100))
  const nearCompact = autoCompactTokens > 0 && breakdown.used >= autoCompactTokens * 0.8
  const level: 'ok' | 'mid' | 'high' = pct >= 90 || breakdown.used > windowSize
    ? 'high'
    : pct >= 70 || nearCompact
      ? 'mid'
      : 'ok'
  const dash = (pct / 100) * C

  return (
    <div
      className="nomi-ctx-ring-wrap"
      data-testid="context-usage-ring"
      data-level={level}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className="nomi-ctx-ring-btn"
        aria-label={`上下文占用 ${pct}% · ${formatTokenCount(breakdown.used)} / ${formatTokenCount(windowSize)}`}
        onClick={() => setOpen(v => !v)}
      >
        <svg className="nomi-ctx-ring-svg" width={22} height={22} viewBox="0 0 22 22" aria-hidden="true">
          <circle
            className="nomi-ctx-ring-track"
            cx={11}
            cy={11}
            r={R}
            fill="none"
            strokeWidth={2.2}
            strokeDasharray="1.6 2.2"
          />
          <circle
            className="nomi-ctx-ring-prog"
            data-level={level}
            cx={11}
            cy={11}
            r={R}
            fill="none"
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${C}`}
            transform="rotate(-90 11 11)"
          />
        </svg>
        <span className="nomi-sr-only">{pct}%</span>
      </button>

      {open && (
        <div className="nomi-ctx-ring-tip" role="dialog" aria-label={tr("上下文 Token 占用明细")}>
          <div className="nomi-ctx-ring-tip-main">
            当前上下文 {formatTokenCount(breakdown.used)} / {formatTokenCount(windowSize)}（{pct}%）
          </div>
          <div className="nomi-ctx-ring-tip-rows">
            <div className="nomi-ctx-ring-tip-row">
              <span>系统提示与 MCP 定义</span>
              <span>{formatTokenCount(breakdown.system)}</span>
            </div>
            <div className="nomi-ctx-ring-tip-row">
              <span>用户消息</span>
              <span>{formatTokenCount(breakdown.user)}</span>
            </div>
            <div className="nomi-ctx-ring-tip-row">
              <span>助手回复</span>
              <span>{formatTokenCount(breakdown.assistant)}</span>
            </div>
            <div className="nomi-ctx-ring-tip-row">
              <span>工具调用与返回</span>
              <span>{formatTokenCount(breakdown.tools)}</span>
            </div>
            {breakdown.thinking > 0 && (
              <div className="nomi-ctx-ring-tip-row">
                <span>{tr("思考过程")}</span>
                <span>{formatTokenCount(breakdown.thinking)}</span>
              </div>
            )}
            <div className="nomi-ctx-ring-tip-row is-sep">
              <span>自动压缩阈值</span>
              <span>{formatTokenCount(autoCompactTokens)}</span>
            </div>
            {sessionUsage.totalTokens > 0 && (
              <div className="nomi-ctx-ring-tip-row">
                <span>本会话累计消耗</span>
                <span>
                  {formatTokenCount(sessionUsage.totalTokens)}
                  {sessionUsage.cacheReadTokens ? ` · 缓存 ${formatTokenCount(sessionUsage.cacheReadTokens)}` : ''}
                </span>
              </div>
            )}
          </div>
          {canCompact && (
            <button
              type="button"
              className="nomi-ctx-compact-btn"
              onClick={() => {
                onCompact()
                setOpen(false)
              }}
            >
              <Minimize2 size={11} />
              <span>{tr("立即压缩上下文")}</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
