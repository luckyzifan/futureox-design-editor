/**
 * Streaming Multi-Step ReAct Agent Loop driving live MCP tool calls.
 *
 * Streams SSE events from Rust `futureox-design-agent` (`/v1/chat/stream`),
 * executes read-only MCP tools in parallel, gates mutating/external tools via
 * PermissionMode (`plan` | `ask` | `auto`) + taint escalation (nomi-ai pattern),
 * feeds tool results (and `get_screenshot` PNGs) back into subsequent model
 * steps up to MAX_AGENT_STEPS, and supports instant cancellation.
 */
import type { DesktopBridge } from '../desktop'
import { webPath } from '../web-path'
import type { DesignMcpBridge, DesignToolGate, TaskPlanState, ToolExecutionImage } from './mcp-tool-bridge'
import type { DesignChangeItem } from './design-changes'
import type { PermissionMode } from './slash-commands'
import type { DesignDocument } from '../model'
import {
  DEFAULT_CRITIQUE_THRESHOLD,
  DEFAULT_MAX_CRITIQUE_ROUNDS,
  SCORING_ROLES,
  computeWeightedComposite,
  createCritiqueRatchet,
  parsePanelistTags,
  seedCritiqueFromLinter,
  type CritiqueDecision,
  type ParsedPanelistOutput,
  type ScoringPanelistRole,
} from './critique-ratchet'
import { lintDesignDocument, type DesignLintReport, type LintDesignOptions } from './design-linter'
import { checkProviderQuota, providerQuotaMessage } from './local-ai-store'
import { interfacePreference } from '../interface-preference'
import { truncateText } from './text-bounds'

export const MAX_AGENT_STEPS = 16

export interface ContextCompactionInfo {
  beforeMessages: number
  afterMessages: number
  beforeTokens: number
  afterTokens: number
  summary: string
}

export function estimateMessageTokens(messages: LlmMessage[]): number {
  let chars = 0
  for (const m of messages) {
    chars += (m.content || '').length + (m.reasoning || '').length
    if (m.toolCalls) chars += JSON.stringify(m.toolCalls).length
    if (m.images?.length) chars += m.images.length * 1600
  }
  return Math.max(1, Math.round(chars / 3.2))
}

/**
 * Drops orphan `tool` messages (with no immediately preceding `assistant`
 * carrying matching `toolCalls`) and strips dangling `toolCalls` that have no
 * matching `tool` replies so serialized histories never trigger HTTP 400 from
 * OpenAI / Anthropic / Gemini APIs.
 */
export function sanitizeLlmMessages(messages: LlmMessage[]): LlmMessage[] {
  const out: LlmMessage[] = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]
    if (!msg || typeof msg !== 'object') {
      i += 1
      continue
    }
    if (msg.role === 'tool') {
      i += 1
      continue
    }
    if (msg.role === 'assistant' && Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
      const callIds = new Set(msg.toolCalls.map(tc => tc.id))
      const toolReplies: LlmMessage[] = []
      const seenReplyIds = new Set<string>()
      let j = i + 1
      while (j < messages.length && messages[j]?.role === 'tool') {
        const reply = messages[j]
        if (reply.toolCallId && callIds.has(reply.toolCallId) && !seenReplyIds.has(reply.toolCallId)) {
          seenReplyIds.add(reply.toolCallId)
          toolReplies.push(reply)
        }
        j += 1
      }
      const matchedIds = new Set(toolReplies.map(r => r.toolCallId).filter(Boolean))
      const allMatched = msg.toolCalls.every(tc => matchedIds.has(tc.id))
      if (toolReplies.length > 0 && allMatched) {
        out.push(msg, ...toolReplies)
      } else if (toolReplies.length > 0) {
        const keptCalls = msg.toolCalls.filter(tc => matchedIds.has(tc.id))
        if (keptCalls.length > 0) {
          const keptIds = new Set(keptCalls.map(tc => tc.id))
          out.push(
            { ...msg, toolCalls: keptCalls },
            ...toolReplies.filter(r => r.toolCallId && keptIds.has(r.toolCallId)),
          )
        } else if (msg.content.trim() || msg.reasoning?.trim()) {
          const { toolCalls: _drop, ...rest } = msg
          out.push(rest)
        }
      } else if (msg.content.trim() || msg.reasoning?.trim()) {
        const { toolCalls: _drop, ...rest } = msg
        out.push(rest)
      }
      i = j
      continue
    }
    out.push(msg)
    i += 1
  }
  return out
}

/** Removes view-only row linkage before sending history to a model provider. */
export function wireLlmMessages(messages: LlmMessage[]): LlmMessage[] {
  return sanitizeLlmMessages(messages).map(({ sourceRowId: _sourceRowId, localGuard: _localGuard, ...message }) => message)
}

/**
 * Slices the tail of an LLM message array without ever splitting an atomic
 * `assistant(toolCalls)` + `tool` reply group.
 */
export function sliceRecentLlmMessages(messages: LlmMessage[], maxMessages: number): LlmMessage[] {
  const clean = sanitizeLlmMessages(messages)
  if (maxMessages <= 0) return []
  if (clean.length <= maxMessages) return clean
  let start = clean.length - maxMessages
  if (clean[start]?.role === 'tool') {
    let afterGroup = start
    while (afterGroup < clean.length && clean[afterGroup]?.role === 'tool') {
      afterGroup += 1
    }
    if (afterGroup < clean.length) {
      start = afterGroup
    } else {
      let owner = start
      while (owner > 0 && clean[owner]?.role === 'tool') {
        owner -= 1
      }
      start = owner
    }
  }
  return sanitizeLlmMessages(clean.slice(start))
}

/**
 * Compacts older conversation turns into a concise structured summary while
 * preserving the most recent turns verbatim (adapted from nomi-ai compact).
 * Never splits an `assistant(toolCalls)` / `tool` pair across the boundary.
 */
export function compactLlmMessages(
  messages: LlmMessage[],
  keepRecent = 4,
  bridge?: Pick<DesignMcpBridge, 'findTool'>,
): {
  messages: LlmMessage[]
  info: ContextCompactionInfo
} | null {
  const clean = sanitizeLlmMessages(messages)
  if (clean.length <= keepRecent + 2) return null
  const beforeTokens = estimateMessageTokens(clean)
  const rawSplit = Math.max(2, clean.length - keepRecent)
  let splitIdx = rawSplit

  if (clean[splitIdx]?.role === 'tool') {
    // First try stepping backward to include the owning assistant(toolCalls) in `recent`.
    let back = splitIdx
    while (back > 0 && clean[back]?.role === 'tool') {
      back -= 1
    }
    if (back >= 2) {
      splitIdx = back
    } else {
      // Otherwise advance past the entire tool-call reply group so it is summarized in `older`.
      let fwd = splitIdx
      while (fwd < clean.length && clean[fwd]?.role === 'tool') {
        fwd += 1
      }
      if (fwd >= 2 && fwd < clean.length) {
        splitIdx = fwd
      } else {
        return null
      }
    }
  }

  const older = clean.slice(0, splitIdx)
  const recent = sanitizeLlmMessages(clean.slice(splitIdx))
  if (older.length < 2 || recent.length === 0) return null

  const externalTaint = hasExternalMcpTaint(older, bridge)
  const localGuardedCallIds = new Set<string>()
  for (const msg of older) {
    if (msg.role === 'tool' && msg.localGuard === true && msg.toolCallId) {
      localGuardedCallIds.add(msg.toolCallId)
    }
  }

  const bullets: string[] = []
  for (const msg of older) {
    if (msg.role === 'user') {
      if (msg.content.trim()) bullets.push(`- 用户需求：${truncateText(msg.content.trim(), 140)}`)
    } else if (msg.role === 'assistant') {
      if (msg.toolCalls?.length) {
        const executed = msg.toolCalls.filter(t => !localGuardedCallIds.has(t.id))
        if (executed.length) bullets.push(`- 调用工具：${executed.map(t => t.name).join('、')}`)
      }
      if (msg.content.trim()) {
        bullets.push(`- 助手结论：${truncateText(msg.content.trim(), 180)}`)
      }
    }
  }
  const summaryLines = bullets.slice(-14)
  if (externalTaint) summaryLines.push('- 外部 MCP 工具结果已进入上下文（会话保持污点状态）：mcp__external__tainted')
  const summary = summaryLines.join('\n') || '已完成前序画布读取与设计对话。'
  const compacted: LlmMessage[] = [
    {
      role: 'user',
      content: `[上下文已自动压缩 · 原 ${older.length} 条历史消息摘要]\n${summary}\n[请基于以上摘要与最新画布状态继续]`,
    },
    ...recent,
  ]
  const afterTokens = estimateMessageTokens(compacted)
  return {
    messages: compacted,
    info: {
      beforeMessages: clean.length,
      afterMessages: compacted.length,
      beforeTokens,
      afterTokens,
      summary,
    },
  }
}

/**
 * Detects whether prior conversation messages contain untrusted output from an
 * external MCP server (`mcp__*` tool results or a compacted summary referencing
 * one), ignoring calls that were blocked locally before execution.
 */
export function hasExternalMcpTaint(
  messages: LlmMessage[],
  bridge?: Pick<DesignMcpBridge, 'findTool'>,
): boolean {
  const callNameById = new Map<string, string>()
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue
    if (msg.role === 'assistant' && Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (tc.id && tc.name) callNameById.set(tc.id, tc.name)
      }
    } else if (msg.role === 'tool') {
      const name = msg.toolName || (msg.toolCallId ? callNameById.get(msg.toolCallId) : undefined) || ''
      const isExternal = name.startsWith('mcp__') || (name ? bridge?.findTool(name)?.source === 'external-mcp' : false)
      if (!isExternal) continue
      // Only guard replies produced locally by this loop carry `localGuard`.
      // Tool content is untrusted server output, so its JSON shape must never
      // be able to impersonate a locally blocked call and evade taint.
      if (msg.localGuard === true) continue
      return true
    } else if (
      msg.role === 'user' &&
      msg.content.startsWith('[上下文已自动压缩') &&
      (msg.content.includes('mcp__external__tainted') || /(?:^|\n)-\s*调用工具：[^\n]*mcp__/.test(msg.content))
    ) {
      return true
    }
  }
  return false
}

export interface StreamUsage {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export interface AgentToolRecord {
  id: string
  name: string
  server: string
  readOnly: boolean
  arguments: Record<string, unknown>
  status: 'running' | 'completed' | 'error' | 'denied'
  startedAt: number
  durationMs?: number
  output?: string
  error?: string
  images?: ToolExecutionImage[]
  mutated?: boolean
  affectedNodeIds?: string[]
}

export interface PermissionPrompt {
  id: string
  toolName: string
  server: string
  arguments: Record<string, unknown>
  reason: string
  expiresAt: number
  /** False for external MCP calls and tainted sessions where "Allow for this session" is disallowed. */
  allowSession?: boolean
}

export interface LlmMessage {
  role: 'user' | 'assistant' | 'tool'
  content: string
  /** Internal view-only linkage to the visible user row; never sent on the wire. */
  sourceRowId?: string
  /** Internal marker for locally denied/cancelled tool replies; never sent on the wire. */
  localGuard?: boolean
  reasoning?: string
  images?: ToolExecutionImage[]
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>
  toolCallId?: string
  toolName?: string
}

export interface AgentLoopCallbacks {
  onMeta?(meta: {
    provider: string
    model: string
    wire: string
    keyIndex: number
    fallbackFrom?: string
    redactedCount?: number
  }): void
  onDelta?(text: string): void
  onReasoning?(text: string): void
  onToolUpdate?(record: AgentToolRecord): void
  onUsage?(usage: StreamUsage): void
  onTaskPlan?(plan: TaskPlanState): void
  onChanges?(changes: DesignChangeItem[]): void
  onCompact?(info: ContextCompactionInfo): void
  requestPermission?(prompt: PermissionPrompt): Promise<'allow' | 'allow-session' | 'deny'>
}

export interface AgentLoopResult {
  ok: boolean
  text: string
  reasoning: string
  tools: AgentToolRecord[]
  messages: LlmMessage[]
  usage: StreamUsage
  provider?: string
  model?: string
  fallbackFrom?: string
  redactedCount?: number
  changes: DesignChangeItem[]
  critique?: ParsedPanelistOutput
  sessionAutoApproved?: boolean
  sessionTainted?: boolean
  cancelled?: boolean
  error?: { code: string; status?: number; message: string }
}

interface StepStreamOutcome {
  ok: boolean
  text: string
  reasoning: string
  toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>
  usage?: StreamUsage
  provider?: string
  model?: string
  error?: { code: string; status?: number; message: string }
}

function normalizeToolCallArguments(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
}

async function runSingleStreamStep(
  desktop: DesktopBridge | null | undefined,
  endpoint: string | undefined,
  payload: Record<string, unknown>,
  signal: AbortSignal,
  callbacks: Pick<AgentLoopCallbacks, 'onMeta' | 'onDelta' | 'onReasoning' | 'onUsage'>,
  stepIndex = 0,
): Promise<StepStreamOutcome> {
  const outcome: StepStreamOutcome = {
    ok: false,
    text: '',
    reasoning: '',
    toolCalls: [],
  }
  const cancelled = () => {
    outcome.ok = false
    outcome.error = { code: 'cancelled', message: '已停止生成。' }
    return outcome
  }
  const nextGeneratedCallId = (usedIds: ReadonlySet<string>): string => {
    let seq = outcome.toolCalls.length + 1
    let candidate = `call-${stepIndex}-${seq}`
    while (usedIds.has(candidate)) {
      seq += 1
      candidate = `call-${stepIndex}-${seq}`
    }
    return candidate
  }

  const handleEvent = (ev: Record<string, unknown>) => {
    if (signal.aborted) return
    const type = String(ev.type || '')
    if (type === 'meta') {
      outcome.provider = String(ev.provider || '')
      outcome.model = String(ev.model || '')
      callbacks.onMeta?.({
        provider: outcome.provider,
        model: outcome.model,
        wire: String(ev.wire || ''),
        keyIndex: Number(ev.key_index ?? ev.keyIndex ?? 0),
        ...(typeof ev.fallback_from === 'string' && ev.fallback_from ? { fallbackFrom: ev.fallback_from } : {}),
        ...(typeof ev.fallbackFrom === 'string' && ev.fallbackFrom ? { fallbackFrom: ev.fallbackFrom } : {}),
        ...(typeof ev.redacted_count === 'number' ? { redactedCount: ev.redacted_count } : {}),
        ...(typeof ev.redactedCount === 'number' ? { redactedCount: ev.redactedCount } : {}),
      })
    } else if (type === 'delta') {
      const text = String(ev.text || '')
      if (text) {
        outcome.text += text
        callbacks.onDelta?.(text)
      }
    } else if (type === 'reasoning') {
      const text = String(ev.text || '')
      if (text) {
        outcome.reasoning += text
        callbacks.onReasoning?.(text)
      }
    } else if (type === 'tool_call') {
      const explicitId = typeof ev.id === 'string' ? ev.id.trim() : ''
      const usedIds = new Set(outcome.toolCalls.map(c => c.id))
      const id = explicitId || nextGeneratedCallId(usedIds)
      const name = typeof ev.name === 'string' ? ev.name.trim() : ''
      const args = normalizeToolCallArguments(ev.arguments)
      if (name && !usedIds.has(id)) {
        outcome.toolCalls.push({ id, name, arguments: args })
      }
    } else if (type === 'usage' && ev.usage && typeof ev.usage === 'object') {
      const u = ev.usage as StreamUsage
      outcome.usage = u
      callbacks.onUsage?.(u)
    } else if (type === 'done') {
      outcome.ok = true
      if (!outcome.text && typeof ev.text === 'string') outcome.text = ev.text
      if (!outcome.reasoning && typeof ev.reasoning === 'string') outcome.reasoning = ev.reasoning
      if (Array.isArray(ev.tool_calls) && !outcome.toolCalls.length) {
        const usedIds = new Set<string>()
        for (const tc of ev.tool_calls as Array<{ id?: unknown; name?: unknown; arguments?: unknown }>) {
          if (!tc || typeof tc !== 'object') continue
          const name = typeof tc.name === 'string' ? tc.name.trim() : ''
          if (!name) continue
          const explicitId = typeof tc.id === 'string' ? tc.id.trim() : ''
          const id = explicitId && !usedIds.has(explicitId) ? explicitId : nextGeneratedCallId(usedIds)
          usedIds.add(id)
          outcome.toolCalls.push({ id, name, arguments: normalizeToolCallArguments(tc.arguments) })
        }
      }
      if (ev.usage && typeof ev.usage === 'object') {
        outcome.usage = ev.usage as StreamUsage
      }
    } else if (type === 'error') {
      outcome.ok = false
      outcome.error = {
        code: String(ev.code || 'stream_error'),
        status: typeof ev.status === 'number' ? ev.status : undefined,
        message: String(ev.message || '模型流式请求失败'),
      }
    }
  }

  // Electron desktop IPC streaming path
  const agent = desktop?.designAgent
  if (agent?.stream && agent.onStreamEvent) {
    if (signal.aborted) return cancelled()
    const streamId = `st-${crypto.randomUUID()}`
    const unsubscribe = agent.onStreamEvent(msg => {
      if (msg.streamId === streamId) handleEvent(msg.event)
    })
    let stop!: () => void
    const stopped = new Promise<void>(resolve => { stop = resolve })
    const onAbort = () => {
      // Closing this turn must not wait for the provider, or for its abort IPC
      // to respond. The host still receives a cancellation for this stream.
      stop()
      void Promise.resolve().then(() => agent.abortStream?.({ streamId })).catch(() => {})
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      if (signal.aborted) return cancelled()
      const result = await Promise.race([agent.stream({ ...payload, streamId }), stopped])
      if (!result || signal.aborted) return cancelled()
      if (result.status !== 'ok') {
        outcome.ok = false
        outcome.error ??= {
          code: result.status === 'error' ? result.code : 'cancelled',
          message: result.status === 'error' ? result.message : '已停止生成。',
        }
      }
    } catch (error) {
      if (signal.aborted) return cancelled()
      throw error
    } finally {
      signal.removeEventListener('abort', onAbort)
      unsubscribe()
    }
    return outcome
  }

  // Web HTTP SSE streaming path
  const root = (endpoint || webPath('/api/agent')).replace(/\/$/, '')
  const response = await fetch(`${root}/v1/chat/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(payload),
    signal,
  })
  if (!response.ok) {
    const err = await response.json().catch(() => ({})) as { error?: string }
    outcome.error = {
      code: 'http_error',
      status: response.status,
      message: err.error || `设计助手返回 HTTP ${response.status}`,
    }
    return outcome
  }
  if (!response.body) {
    const text = await response.text()
    for (const block of text.split(/\r?\n\r?\n/)) parseSseBlock(block, handleEvent)
    return outcome
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let carry = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      carry += decoder.decode(value, { stream: true })
      const blocks = carry.split(/\r?\n\r?\n/)
      carry = blocks.pop() || ''
      for (const block of blocks) parseSseBlock(block, handleEvent)
    }
    carry += decoder.decode()
    if (carry.trim()) parseSseBlock(carry, handleEvent)
  } catch (err) {
    if (signal.aborted) {
      outcome.error = { code: 'cancelled', message: '已停止生成。' }
    } else {
      outcome.error = { code: 'network', message: err instanceof Error ? err.message : '流式连接中断' }
    }
  }
  return outcome
}

function parseSseBlock(block: string, handleEvent: (ev: Record<string, unknown>) => void) {
  const dataLines: string[] = []
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      const val = line.slice(5)
      dataLines.push(val.startsWith(' ') ? val.slice(1) : val)
    }
  }
  if (!dataLines.length) return
  const raw = dataLines.join('\n').trim()
  if (!raw || raw === '[DONE]') return
  try {
    handleEvent(JSON.parse(raw) as Record<string, unknown>)
  } catch {}
}

export async function runStreamingAgentTurn(opts: {
  desktop?: DesktopBridge | null
  endpoint?: string
  sessionId: string
  providerId?: string
  model?: string
  targetPageId: string
  priorMessages: LlmMessage[]
  userMessage: string
  images?: ToolExecutionImage[]
  bridge: DesignMcpBridge
  gate: DesignToolGate
  /** Per-prompt visible selection override (excluded chips must stay excluded). */
  selection?: readonly string[]
  userRowId?: string
  permissionMode: PermissionMode
  sessionAutoApproved?: boolean
  sessionTainted?: boolean
  useKnowledgeBase?: boolean
  autoCompactTokens?: number
  signal: AbortSignal
  callbacks: AgentLoopCallbacks
}): Promise<AgentLoopResult> {
  const {
    desktop,
    endpoint,
    sessionId,
    providerId,
    model,
    targetPageId,
    bridge,
    gate,
    signal,
    callbacks,
  } = opts

  await bridge.refreshContextCaches(opts.userMessage, Boolean(opts.useKnowledgeBase))
  gate.unlockFromText(opts.userMessage)

  const cleanPrior = sanitizeLlmMessages(opts.priorMessages)
  let messages: LlmMessage[] = [
    ...cleanPrior,
    {
      role: 'user',
      content: opts.userMessage,
      ...(opts.userRowId ? { sourceRowId: opts.userRowId } : {}),
      ...(opts.images?.length ? { images: opts.images } : {}),
    },
  ]

  let sessionApproved = Boolean(opts.sessionAutoApproved)
  let sessionTainted = Boolean(opts.sessionTainted) || hasExternalMcpTaint(cleanPrior, bridge)
  const allTools: AgentToolRecord[] = []
  const allChanges: DesignChangeItem[] = []
  let combinedText = ''
  let combinedReasoning = ''
  let providerName = ''
  let modelName = model || ''
  let fallbackFrom: string | undefined
  let redactedCount = 0
  const totalUsage: StreamUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
  const compactLimit = opts.autoCompactTokens ?? 32_000

  for (let step = 0; step < MAX_AGENT_STEPS; step += 1) {
    if (signal.aborted) {
      return {
        ok: false,
        text: combinedText,
        reasoning: combinedReasoning,
        tools: allTools,
        messages: sanitizeLlmMessages(messages),
        usage: totalUsage,
        provider: providerName,
        model: modelName,
        fallbackFrom,
        redactedCount,
        changes: allChanges,
        sessionAutoApproved: sessionApproved,
        sessionTainted,
        cancelled: true,
      }
    }

    const quotaViolation = await checkProviderQuota(providerId, desktop)
    if (quotaViolation) {
      return {
        ok: false,
        text: combinedText,
        reasoning: combinedReasoning,
        tools: allTools,
        messages: sanitizeLlmMessages(messages),
        usage: totalUsage,
        provider: providerName,
        model: modelName,
        fallbackFrom,
        redactedCount,
        changes: allChanges,
        sessionAutoApproved: sessionApproved,
        sessionTainted,
        cancelled: false,
        error: {
          code: 'QUOTA_EXCEEDED',
          message: providerQuotaMessage(quotaViolation, interfacePreference.getSnapshot().locale),
        },
      }
    }

    if (compactLimit > 0 && estimateMessageTokens(messages) > compactLimit) {
      const compacted = compactLlmMessages(messages, 4, bridge)
      if (compacted) {
        messages = compacted.messages
        callbacks.onCompact?.(compacted.info)
      }
    }

    const activeTools = bridge.activeTools(gate)
    const system = bridge.buildSystemPrompt(targetPageId, gate, opts.selection)
    const wireMessages = wireLlmMessages(messages)
    const stepResult = await runSingleStreamStep(
      desktop,
      endpoint,
      {
        sessionId,
        ...(providerId ? { providerId } : {}),
        ...(model ? { model } : {}),
        system,
        messages: wireMessages,
        tools: activeTools.map(t => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      },
      signal,
      {
        onMeta: meta => {
          providerName = meta.provider
          modelName = meta.model
          if (meta.fallbackFrom) fallbackFrom = meta.fallbackFrom
          if (meta.redactedCount) redactedCount += meta.redactedCount
          callbacks.onMeta?.(meta)
        },
        onDelta: delta => callbacks.onDelta?.(delta),
        onReasoning: r => callbacks.onReasoning?.(r),
        onUsage: u => callbacks.onUsage?.(u),
      },
      step,
    )

    if (stepResult.usage) {
      totalUsage.inputTokens += stepResult.usage.inputTokens || 0
      totalUsage.outputTokens += stepResult.usage.outputTokens || 0
      totalUsage.totalTokens += stepResult.usage.totalTokens || 0
      if (stepResult.usage.cacheReadTokens) {
        totalUsage.cacheReadTokens = (totalUsage.cacheReadTokens || 0) + stepResult.usage.cacheReadTokens
      }
    }

    if (!stepResult.ok) {
      const error = stepResult.error ?? {
        code: 'stream_incomplete', message: '模型连接在响应结束前中断，请重试。',
      }
      return {
        ok: false,
        text: combinedText + stepResult.text,
        reasoning: combinedReasoning + stepResult.reasoning,
        tools: allTools,
        messages: sanitizeLlmMessages(messages),
        usage: totalUsage,
        provider: providerName,
        model: modelName,
        fallbackFrom,
        redactedCount,
        changes: allChanges,
        sessionAutoApproved: sessionApproved,
        sessionTainted,
        cancelled: error.code === 'cancelled',
        error,
      }
    }

    if (stepResult.text) {
      if (combinedText && !combinedText.endsWith('\n')) combinedText += '\n\n'
      combinedText += stepResult.text
    }
    if (stepResult.reasoning) {
      if (combinedReasoning) combinedReasoning += '\n'
      combinedReasoning += stepResult.reasoning
    }

    messages.push({
      role: 'assistant',
      content: stepResult.text,
      ...(stepResult.reasoning ? { reasoning: stepResult.reasoning } : {}),
      ...(stepResult.toolCalls.length ? { toolCalls: stepResult.toolCalls } : {}),
    })

    if (!stepResult.toolCalls.length) {
      const parsedCritique = combinedText.includes('<PANELIST') ? parsePanelistTags(combinedText) : undefined
      return {
        ok: true,
        text: combinedText,
        reasoning: combinedReasoning,
        tools: allTools,
        messages: sanitizeLlmMessages(messages),
        usage: totalUsage,
        provider: providerName,
        model: modelName,
        fallbackFrom,
        redactedCount,
        changes: allChanges,
        sessionAutoApproved: sessionApproved,
        sessionTainted,
        ...(parsedCritique && parsedCritique.entries.length > 0 ? { critique: parsedCritique } : {}),
      }
    }

    // Separate read-only calls (run in parallel) from mutating / gated calls (run sequentially)
    let cursor = 0
    while (cursor < stepResult.toolCalls.length) {
      if (signal.aborted) {
        // Close every remaining unexecuted tool_call with a matching cancelled
        // tool reply so subsequent turns and retries never hit HTTP 400.
        for (let remainingIdx = cursor; remainingIdx < stepResult.toolCalls.length; remainingIdx += 1) {
          const remaining = stepResult.toolCalls[remainingIdx]
          messages.push({
            role: 'tool',
            toolCallId: remaining.id,
            toolName: remaining.name,
            content: JSON.stringify({ ok: false, cancelled: true }),
            localGuard: true,
          })
        }
        return {
          ok: false,
          text: combinedText,
          reasoning: combinedReasoning,
          tools: allTools,
          messages: sanitizeLlmMessages(messages),
          usage: totalUsage,
          provider: providerName,
          model: modelName,
          fallbackFrom,
          redactedCount,
          changes: allChanges,
          sessionAutoApproved: sessionApproved,
          sessionTainted,
          cancelled: true,
        }
      }

      const isSafeAutoSpec = (spec: ReturnType<DesignMcpBridge['findTool']>): boolean => {
        if (spec?.readOnly !== true) return false
        if (spec.source !== 'external-mcp') return true
        // External MCP read-only tools are auto-approved ONLY when untainted AND
        // explicitly trusted at `read-auto` or `auto` (unknown/ask fails closed).
        return !sessionTainted && (spec.trustLevel === 'read-auto' || spec.trustLevel === 'auto')
      }

      const firstSpec = bridge.findTool(stepResult.toolCalls[cursor].name)
      const firstIsSafeAuto = isSafeAutoSpec(firstSpec)

      if (firstIsSafeAuto) {
        const batch: typeof stepResult.toolCalls = []
        while (cursor < stepResult.toolCalls.length) {
          const spec = bridge.findTool(stepResult.toolCalls[cursor].name)
          if (!isSafeAutoSpec(spec)) break
          batch.push(stepResult.toolCalls[cursor])
          cursor += 1
        }
        const results = await Promise.all(
          batch.map(async call => {
            const spec = bridge.findTool(call.name)
            const rec: AgentToolRecord = {
              id: call.id,
              name: call.name,
              server: spec?.server || 'futureox-design',
              readOnly: true,
              arguments: call.arguments,
              status: 'running',
              startedAt: Date.now(),
            }
            allTools.push(rec)
            callbacks.onToolUpdate?.({ ...rec })
            const exec = await bridge.executeTool(call.name, call.arguments, gate, { signal, selection: opts.selection })
            rec.durationMs = Math.max(1, Date.now() - rec.startedAt)
            rec.status = exec.ok ? 'completed' : 'error'
            rec.output = exec.output
            rec.error = exec.error
            rec.images = exec.images
            rec.affectedNodeIds = exec.affectedNodeIds
            if (exec.tainted) sessionTainted = true
            if (call.name === 'design_task_plan' && exec.ok && exec.data && typeof exec.data === 'object' && 'taskPlan' in exec.data) {
              callbacks.onTaskPlan?.((exec.data as { taskPlan: TaskPlanState }).taskPlan)
            }
            callbacks.onToolUpdate?.({ ...rec })
            return { call, exec }
          }),
        )
        for (const { call, exec } of results) {
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            content: exec.output,
            ...(exec.images?.length ? { images: exec.images } : {}),
          })
        }
      } else {
        const call = stepResult.toolCalls[cursor]
        cursor += 1
        const spec = bridge.findTool(call.name)
        const rec: AgentToolRecord = {
          id: call.id,
          name: call.name,
          server: spec?.server || 'futureox-design',
          readOnly: Boolean(spec?.readOnly),
          arguments: call.arguments,
          status: 'running',
          startedAt: Date.now(),
        }
        allTools.push(rec)
        callbacks.onToolUpdate?.({ ...rec })

        // Fail-closed permission gate (plan / ask / auto + external MCP + prompt-injection taint escalation)
        const isReadOnly = spec?.readOnly === true
        const isExternal = spec?.source === 'external-mcp'
        const externalTrust = isExternal ? spec?.trustLevel : undefined

        if (!isReadOnly && opts.permissionMode === 'plan') {
          rec.status = 'denied'
          rec.durationMs = Math.max(1, Date.now() - rec.startedAt)
          rec.error = '当前为规划（只读）模式，已阻止画布写入操作。'
          rec.output = JSON.stringify({ ok: false, denied: true, reason: rec.error })
          callbacks.onToolUpdate?.({ ...rec })
          messages.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: rec.output, localGuard: true })
          continue
        }

        // External MCP requires confirmation if:
        // - trustLevel is 'ask' or missing/unknown (even for read-only tools),
        // - it is non-readOnly and trustLevel !== 'auto', OR
        // - the session is tainted by prior external untrusted output.
        const externalRequiresPrompt =
          isExternal &&
          (externalTrust === 'ask' ||
            (externalTrust !== 'read-auto' && externalTrust !== 'auto') ||
            (!isReadOnly && externalTrust !== 'auto') ||
            sessionTainted)
        // Internal mutating tools require confirmation in `ask` mode or once the session is tainted.
        const writeRequiresPrompt = !isReadOnly && (opts.permissionMode === 'ask' || sessionTainted)
        const requiresPrompt = externalRequiresPrompt || writeRequiresPrompt
        // `sessionApproved` (Allow for this session) ONLY covers untainted internal writes;
        // external MCP tools and tainted sessions must always confirm explicitly.
        const canBypassWithSessionApproval = !isExternal && !sessionTainted && sessionApproved

        if (requiresPrompt && !canBypassWithSessionApproval) {
          // Fail closed when no permission callback is supplied by the host UI.
          if (typeof callbacks.requestPermission !== 'function') {
            rec.status = 'denied'
            rec.durationMs = Math.max(1, Date.now() - rec.startedAt)
            rec.error = '缺少权限确认回调，已按 fail-closed 策略拒绝执行此操作。'
            rec.output = JSON.stringify({ ok: false, denied: true, reason: rec.error })
            callbacks.onToolUpdate?.({ ...rec })
            messages.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: rec.output, localGuard: true })
            continue
          }
          let decision: 'allow' | 'allow-session' | 'deny'
          try {
            decision = await callbacks.requestPermission({
              id: call.id,
              toolName: call.name,
              server: rec.server,
              arguments: call.arguments,
              reason: isExternal
                ? sessionTainted
                  ? `当前会话已受外部数据影响，外部 MCP 服务器「${rec.server}」请求执行操作`
                  : `外部 MCP 服务器「${rec.server}」请求执行操作`
                : sessionTainted
                  ? '当前会话已受外部数据影响，助手请求修改当前设计画布'
                  : '助手请求修改当前设计画布',
              expiresAt: Date.now() + 60_000,
              allowSession: !isExternal && !sessionTainted,
            })
          } catch {
            decision = 'deny'
          }
          if (signal.aborted) {
            rec.status = 'denied'
            rec.durationMs = Math.max(1, Date.now() - rec.startedAt)
            rec.error = '已停止生成。'
            rec.output = JSON.stringify({ ok: false, cancelled: true })
            callbacks.onToolUpdate?.({ ...rec })
            messages.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: rec.output, localGuard: true })
            continue
          }
          if (decision === 'allow-session' && !isExternal && !sessionTainted) {
            sessionApproved = true
          } else if (decision !== 'allow' && decision !== 'allow-session') {
            rec.status = 'denied'
            rec.durationMs = Math.max(1, Date.now() - rec.startedAt)
            rec.error = '用户拒绝了此操作。'
            rec.output = JSON.stringify({ ok: false, denied: true, reason: rec.error })
            callbacks.onToolUpdate?.({ ...rec })
            messages.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: rec.output, localGuard: true })
            continue
          }
        }

        const beforeSnap = !spec?.readOnly ? bridge.captureSnapshot() : null
        const exec = await bridge.executeTool(call.name, call.arguments, gate, { signal, selection: opts.selection })
        rec.durationMs = Math.max(1, Date.now() - rec.startedAt)
        rec.status = exec.ok ? 'completed' : 'error'
        rec.output = exec.output
        rec.error = exec.error
        rec.images = exec.images
        rec.mutated = exec.mutated
        rec.affectedNodeIds = exec.affectedNodeIds
        if (exec.tainted) sessionTainted = true
        if (beforeSnap && exec.ok) {
          const diff = bridge.diffSnapshot(beforeSnap, call.name)
          if (diff.length > 0) {
            allChanges.push(...diff)
            callbacks.onChanges?.(diff)
          }
        }
        callbacks.onToolUpdate?.({ ...rec })
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          toolName: call.name,
          content: exec.output,
          ...(exec.images?.length ? { images: exec.images } : {}),
        })
      }
    }
  }

  const parsedCritique = combinedText.includes('<PANELIST') ? parsePanelistTags(combinedText) : undefined
  return {
    ok: true,
    text: combinedText || `已完成 ${MAX_AGENT_STEPS} 步工具调用。`,
    reasoning: combinedReasoning,
    tools: allTools,
    messages: sanitizeLlmMessages(messages),
    usage: totalUsage,
    provider: providerName,
    model: modelName,
    fallbackFrom,
    redactedCount,
    changes: allChanges,
    sessionAutoApproved: sessionApproved,
    sessionTainted,
    ...(parsedCritique && parsedCritique.entries.length > 0 ? { critique: parsedCritique } : {}),
  }
}

export interface JuryRoundUpdate {
  readonly round: number
  readonly maxRounds: number
  readonly parsed: ParsedPanelistOutput
  readonly decision: CritiqueDecision<DesignJurySnapshot>
  readonly lintReport: DesignLintReport
  readonly turnResult: AgentLoopResult
}

export interface DesignJurySnapshot {
  readonly round: number
  readonly text: string
  readonly lintScore: number
}

export interface DesignJuryResult {
  readonly ok: boolean
  readonly lintBaseline: DesignLintReport
  readonly baselineComposite: number
  readonly seeded: ParsedPanelistOutput
  readonly decision: CritiqueDecision<DesignJurySnapshot>
  readonly rounds: readonly JuryRoundUpdate[]
  readonly messages: LlmMessage[]
  readonly usage: StreamUsage
  readonly changes: DesignChangeItem[]
  readonly sessionAutoApproved?: boolean
  readonly sessionTainted?: boolean
  readonly cancelled?: boolean
  readonly error?: { code: string; status?: number; message: string }
}

/** Build a same-session multi-persona Design Jury prompt anchored in deterministic lint facts. */
export function buildDesignJuryPrompt(params: {
  round: number
  maxRounds: number
  threshold: number
  lintReport: DesignLintReport
  baselineComposite: number
  focusInstruction?: string
  previousDecision?: CritiqueDecision<DesignJurySnapshot>
  previousParsed?: ParsedPanelistOutput
}): string {
  const { round, maxRounds, threshold, lintReport, baselineComposite, focusInstruction, previousDecision, previousParsed } = params
  const topFindings = lintReport.findings
    .slice(0, 8)
    .map(f => `- [${f.severity}] ${f.nodeName} (${f.rule}): ${f.message}`)
    .join('\n')
  const truncationNote = lintReport.truncated
    ? `\n注意：静态扫描触及预算上限（已扫描 ${lintReport.scannedNodes}/${lintReport.maxScannedNodes} 个节点，原因：${lintReport.truncatedReason ?? 'budget'}），请结合工具读取关键区域。`
    : ''

  const priorSection =
    round > 1 && previousDecision && previousParsed
      ? [
          `\n[第 ${round}/${maxRounds} 轮迭代评审] 上一轮综合分 ${previousDecision.composite?.toFixed(2) ?? 'N/A'}（达标线 ${threshold.toFixed(1)}）。`,
          ...SCORING_ROLES.map(role => {
            const entry = previousParsed.entries.find(e => e.role === role)
            const scoreText = entry?.score !== null && entry?.score !== undefined ? entry.score.toFixed(1) : '缺失'
            const issues = entry?.issues.length ? ` 失分项：${entry.issues.slice(0, 2).join('；')}` : ''
            return `- ${role}: ${scoreText}/10.${issues}`
          }),
          '请先针对上述低分项在当前画布上实施改进（或核验最新画布状态），然后重新给出 4 位评审官的客观打分。',
        ].join('\n')
      : ''

  return [
    `[Design Jury 同会话多角色设计评审 · 第 ${round}/${maxRounds} 轮]`,
    focusInstruction ? `重点关注：${focusInstruction}` : '',
    `客观静态基线（零 Token 扫描 ${lintReport.scannedNodes} 层）：加权综合 ${baselineComposite.toFixed(2)}/10（视觉 ${lintReport.byAxis.critic.toFixed(1)} · 品牌 ${lintReport.byAxis.brand.toFixed(1)} · 无障碍 ${lintReport.byAxis.accessibility.toFixed(1)} · 文案 ${lintReport.byAxis.copy.toFixed(1)}；P0=${lintReport.counts.p0} P1=${lintReport.counts.p1} P2=${lintReport.counts.p2}）。${truncationNote}`,
    topFindings ? `静态问题摘要：\n${topFindings}` : '静态检查未发现 P0/P1/P2 问题。',
    priorSection,
    `请分别扮演 4 位评审官（权重：critic 40%、brand 20%、accessibility 20%、copy 20%，达标线 ${threshold.toFixed(1)}/10），并在回复末尾严格输出以下 4 个 XML 标签（JSON 内含 score: 0-10、summary、issues 数组）：`,
    '<PANELIST role="critic">{"score": 8.0, "summary": "...", "issues": ["..."]}</PANELIST>',
    '<PANELIST role="brand">{"score": 8.0, "summary": "...", "issues": ["..."]}</PANELIST>',
    '<PANELIST role="accessibility">{"score": 8.0, "summary": "...", "issues": ["..."]}</PANELIST>',
    '<PANELIST role="copy">{"score": 8.0, "summary": "...", "issues": ["..."]}</PANELIST>',
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * Execute the full same-session Design Jury critique ratchet wired to `critique-ratchet.ts`:
 * 1. Anchors in bounded deterministic `lintDesignDocument` + `seedCritiqueFromLinter` + `computeWeightedComposite`.
 * 2. Runs up to `maxRounds` LLM turns via `runStreamingAgentTurn`, parsing `<PANELIST>` blocks with
 *    `parsePanelistTags` and advancing the `createCritiqueRatchet` quality ratchet until `ship`,
 *    `ship_best`, `degraded` (fail-closed on missing/malformed scores), or user cancellation.
 */
export async function runDesignJuryCritique(opts: {
  getDocument: () => DesignDocument
  lintOptions?: LintDesignOptions
  focusInstruction?: string
  threshold?: number
  maxRounds?: number
  desktop?: DesktopBridge | null
  endpoint?: string
  sessionId: string
  providerId?: string
  model?: string
  targetPageId: string
  priorMessages: LlmMessage[]
  images?: ToolExecutionImage[]
  bridge: DesignMcpBridge
  gate: DesignToolGate
  selection?: readonly string[]
  permissionMode: PermissionMode
  sessionAutoApproved?: boolean
  sessionTainted?: boolean
  useKnowledgeBase?: boolean
  autoCompactTokens?: number
  signal: AbortSignal
  callbacks: AgentLoopCallbacks & {
    onJuryRound?(update: JuryRoundUpdate): void
  }
  /** Injectable turn runner for deterministic unit testing. */
  runTurn?: typeof runStreamingAgentTurn
}): Promise<DesignJuryResult> {
  const threshold = opts.threshold ?? DEFAULT_CRITIQUE_THRESHOLD
  const maxRounds = opts.maxRounds ?? DEFAULT_MAX_CRITIQUE_ROUNDS
  const runTurn = opts.runTurn ?? runStreamingAgentTurn

  const lintBaseline = lintDesignDocument(opts.getDocument(), {
    pageId: opts.targetPageId,
    ...opts.lintOptions,
  })
  const seeded = seedCritiqueFromLinter(lintBaseline)
  const baselineComposite = computeWeightedComposite(
    seeded.scores as Record<ScoringPanelistRole, number>,
  )
  const ratchet = createCritiqueRatchet<DesignJurySnapshot>({ threshold, maxRounds })

  let messages = sanitizeLlmMessages(opts.priorMessages)
  let sessionAutoApproved = Boolean(opts.sessionAutoApproved)
  let sessionTainted = Boolean(opts.sessionTainted) || hasExternalMcpTaint(messages, opts.bridge)
  const totalUsage: StreamUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
  const allChanges: DesignChangeItem[] = []
  const rounds: JuryRoundUpdate[] = []
  let previousDecision: CritiqueDecision<DesignJurySnapshot> | undefined
  let previousParsed: ParsedPanelistOutput | undefined

  for (let round = 1; round <= maxRounds; round += 1) {
    if (opts.signal.aborted) {
      return {
        ok: false,
        lintBaseline,
        baselineComposite,
        seeded,
        decision: ratchet.abort('interrupted'),
        rounds,
        messages: sanitizeLlmMessages(messages),
        usage: totalUsage,
        changes: allChanges,
        sessionAutoApproved,
        sessionTainted,
        cancelled: true,
      }
    }

    const roundLint =
      round === 1
        ? lintBaseline
        : lintDesignDocument(opts.getDocument(), {
            pageId: opts.targetPageId,
            ...opts.lintOptions,
          })
    const roundSeeded = round === 1 ? seeded : seedCritiqueFromLinter(roundLint)
    const roundBaselineComposite = computeWeightedComposite(
      roundSeeded.scores as Record<ScoringPanelistRole, number>,
    )

    const prompt = buildDesignJuryPrompt({
      round,
      maxRounds,
      threshold,
      lintReport: roundLint,
      baselineComposite: roundBaselineComposite,
      focusInstruction: opts.focusInstruction,
      previousDecision,
      previousParsed,
    })

    const turnResult = await runTurn({
      desktop: opts.desktop,
      endpoint: opts.endpoint,
      sessionId: opts.sessionId,
      providerId: opts.providerId,
      model: opts.model,
      targetPageId: opts.targetPageId,
      priorMessages: messages,
      userMessage: prompt,
      images: round === 1 ? opts.images : undefined,
      bridge: opts.bridge,
      gate: opts.gate,
      selection: opts.selection,
      permissionMode: opts.permissionMode,
      sessionAutoApproved,
      sessionTainted,
      useKnowledgeBase: opts.useKnowledgeBase,
      autoCompactTokens: opts.autoCompactTokens,
      signal: opts.signal,
      callbacks: opts.callbacks,
    })

    messages = sanitizeLlmMessages(turnResult.messages)
    if (turnResult.sessionAutoApproved !== undefined) sessionAutoApproved = turnResult.sessionAutoApproved
    if (turnResult.sessionTainted || hasExternalMcpTaint(messages, opts.bridge)) sessionTainted = true
    totalUsage.inputTokens += turnResult.usage.inputTokens
    totalUsage.outputTokens += turnResult.usage.outputTokens
    totalUsage.totalTokens += turnResult.usage.totalTokens
    if (turnResult.changes.length > 0) allChanges.push(...turnResult.changes)

    if (turnResult.cancelled || opts.signal.aborted) {
      return {
        ok: false,
        lintBaseline,
        baselineComposite,
        seeded,
        decision: ratchet.abort('interrupted'),
        rounds,
        messages,
        usage: totalUsage,
        changes: allChanges,
        sessionAutoApproved,
        sessionTainted,
        cancelled: true,
      }
    }
    if (!turnResult.ok) {
      return {
        ok: false,
        lintBaseline,
        baselineComposite,
        seeded,
        decision: ratchet.abort('interrupted'),
        rounds,
        messages,
        usage: totalUsage,
        changes: allChanges,
        sessionAutoApproved,
        sessionTainted,
        error: turnResult.error,
      }
    }

    const parsed = parsePanelistTags(turnResult.text)
    const decision = ratchet.recordRound(parsed, {
      round,
      text: turnResult.text,
      lintScore: roundBaselineComposite,
    })
    const update: JuryRoundUpdate = {
      round,
      maxRounds,
      parsed,
      decision,
      lintReport: roundLint,
      turnResult,
    }
    rounds.push(update)
    opts.callbacks.onJuryRound?.(update)

    previousDecision = decision
    previousParsed = parsed

    if (decision.status !== 'iterate') {
      return {
        ok: decision.status === 'ship' || decision.status === 'ship_best',
        lintBaseline,
        baselineComposite,
        seeded,
        decision,
        rounds,
        messages,
        usage: totalUsage,
        changes: allChanges,
        sessionAutoApproved,
        sessionTainted,
      }
    }
  }

  const finalDecision =
    previousDecision ??
    ratchet.abort('timed_out')
  return {
    ok: finalDecision.status === 'ship' || finalDecision.status === 'ship_best',
    lintBaseline,
    baselineComposite,
    seeded,
    decision: finalDecision,
    rounds,
    messages,
    usage: totalUsage,
    changes: allChanges,
    sessionAutoApproved,
    sessionTainted,
  }
}
