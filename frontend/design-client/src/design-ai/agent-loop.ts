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
import type { DesignMcpBridge, DesignToolGate, ToolExecutionImage } from './mcp-tool-bridge'
import type { PermissionMode } from './slash-commands'

export const MAX_AGENT_STEPS = 16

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
}

export interface LlmMessage {
  role: 'user' | 'assistant' | 'tool'
  content: string
  reasoning?: string
  images?: ToolExecutionImage[]
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>
  toolCallId?: string
  toolName?: string
}

export interface AgentLoopCallbacks {
  onMeta?(meta: { provider: string; model: string; wire: string; keyIndex: number }): void
  onDelta?(text: string): void
  onReasoning?(text: string): void
  onToolUpdate?(record: AgentToolRecord): void
  onUsage?(usage: StreamUsage): void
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

async function runSingleStreamStep(
  desktop: DesktopBridge | null | undefined,
  endpoint: string | undefined,
  payload: Record<string, unknown>,
  signal: AbortSignal,
  callbacks: Pick<AgentLoopCallbacks, 'onMeta' | 'onDelta' | 'onReasoning' | 'onUsage'>,
): Promise<StepStreamOutcome> {
  const outcome: StepStreamOutcome = {
    ok: false,
    text: '',
    reasoning: '',
    toolCalls: [],
  }

  const handleEvent = (ev: Record<string, unknown>) => {
    const type = String(ev.type || '')
    if (type === 'meta') {
      outcome.provider = String(ev.provider || '')
      outcome.model = String(ev.model || '')
      callbacks.onMeta?.({
        provider: outcome.provider,
        model: outcome.model,
        wire: String(ev.wire || ''),
        keyIndex: Number(ev.key_index ?? ev.keyIndex ?? 0),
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
      const id = String(ev.id || `call_${outcome.toolCalls.length + 1}`)
      const name = String(ev.name || '')
      const args = (ev.arguments && typeof ev.arguments === 'object' ? ev.arguments : {}) as Record<string, unknown>
      if (name && !outcome.toolCalls.some(c => c.id === id)) {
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
        for (const tc of ev.tool_calls as Array<{ id?: string; name?: string; arguments?: Record<string, unknown> }>) {
          if (tc.name) outcome.toolCalls.push({ id: tc.id || 'call', name: tc.name, arguments: tc.arguments || {} })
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
  if (desktop?.designAgent?.stream && desktop.designAgent.onStreamEvent) {
    const streamId = `st-${crypto.randomUUID()}`
    const unsubscribe = desktop.designAgent.onStreamEvent(msg => {
      if (msg.streamId === streamId) handleEvent(msg.event)
    })
    const onAbort = () => {
      void desktop.designAgent?.abortStream?.({ streamId })
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await desktop.designAgent.stream({ ...payload, streamId })
      if (result.status !== 'ok' && !outcome.error) {
        outcome.error = {
          code: result.status === 'error' ? result.code : 'cancelled',
          message: result.status === 'error' ? result.message : '已停止生成。',
        }
      }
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
  permissionMode: PermissionMode
  sessionAutoApproved?: boolean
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

  await bridge.refreshExternalAndSkills()
  gate.unlockFromText(opts.userMessage)

  const messages: LlmMessage[] = [
    ...opts.priorMessages,
    {
      role: 'user',
      content: opts.userMessage,
      ...(opts.images?.length ? { images: opts.images } : {}),
    },
  ]

  let sessionApproved = Boolean(opts.sessionAutoApproved)
  let sessionTainted = false
  const allTools: AgentToolRecord[] = []
  let combinedText = ''
  let combinedReasoning = ''
  let providerName = ''
  let modelName = model || ''
  const totalUsage: StreamUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }

  for (let step = 0; step < MAX_AGENT_STEPS; step += 1) {
    if (signal.aborted) {
      return { ok: false, text: combinedText, reasoning: combinedReasoning, tools: allTools, messages, usage: totalUsage, provider: providerName, model: modelName, cancelled: true }
    }

    const activeTools = bridge.activeTools(gate)
    const system = bridge.buildSystemPrompt(targetPageId, gate)
    const stepResult = await runSingleStreamStep(
      desktop,
      endpoint,
      {
        sessionId,
        ...(providerId ? { providerId } : {}),
        ...(model ? { model } : {}),
        system,
        messages,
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
          callbacks.onMeta?.(meta)
        },
        onDelta: delta => callbacks.onDelta?.(delta),
        onReasoning: r => callbacks.onReasoning?.(r),
        onUsage: u => callbacks.onUsage?.(u),
      },
    )

    if (stepResult.usage) {
      totalUsage.inputTokens += stepResult.usage.inputTokens || 0
      totalUsage.outputTokens += stepResult.usage.outputTokens || 0
      totalUsage.totalTokens += stepResult.usage.totalTokens || 0
      if (stepResult.usage.cacheReadTokens) {
        totalUsage.cacheReadTokens = (totalUsage.cacheReadTokens || 0) + stepResult.usage.cacheReadTokens
      }
    }

    if (!stepResult.ok && stepResult.error) {
      return {
        ok: false,
        text: combinedText + stepResult.text,
        reasoning: combinedReasoning + stepResult.reasoning,
        tools: allTools,
        messages,
        usage: totalUsage,
        provider: providerName,
        model: modelName,
        cancelled: stepResult.error.code === 'cancelled',
        error: stepResult.error,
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
      return {
        ok: true,
        text: combinedText,
        reasoning: combinedReasoning,
        tools: allTools,
        messages,
        usage: totalUsage,
        provider: providerName,
        model: modelName,
      }
    }

    // Separate read-only calls (run in parallel) from mutating / gated calls (run sequentially)
    let cursor = 0
    while (cursor < stepResult.toolCalls.length) {
      if (signal.aborted) {
        return { ok: false, text: combinedText, reasoning: combinedReasoning, tools: allTools, messages, usage: totalUsage, provider: providerName, model: modelName, cancelled: true }
      }

      const firstSpec = bridge.findTool(stepResult.toolCalls[cursor].name)
      const firstIsSafeAuto =
        firstSpec?.readOnly === true &&
        (firstSpec.source !== 'external-mcp' || firstSpec.trustLevel !== 'ask')

      if (firstIsSafeAuto) {
        const batch: typeof stepResult.toolCalls = []
        while (cursor < stepResult.toolCalls.length) {
          const spec = bridge.findTool(stepResult.toolCalls[cursor].name)
          const safeAuto = spec?.readOnly === true && (spec.source !== 'external-mcp' || spec.trustLevel !== 'ask')
          if (!safeAuto) break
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
            const exec = await bridge.executeTool(call.name, call.arguments, gate)
            rec.durationMs = Math.max(1, Date.now() - rec.startedAt)
            rec.status = exec.ok ? 'completed' : 'error'
            rec.output = exec.output
            rec.error = exec.error
            rec.images = exec.images
            rec.affectedNodeIds = exec.affectedNodeIds
            if (exec.tainted) sessionTainted = true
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

        // Permission check (plan / ask / auto + external MCP taint escalation)
        const isExternalDangerous = spec?.source === 'external-mcp' && (!spec.readOnly || spec.trustLevel === 'ask')
        const requiresPrompt =
          !spec?.readOnly &&
          (opts.permissionMode === 'ask' ||
            (isExternalDangerous && spec.trustLevel !== 'auto') ||
            (sessionTainted && isExternalDangerous))

        if (!spec?.readOnly && opts.permissionMode === 'plan') {
          rec.status = 'denied'
          rec.durationMs = Math.max(1, Date.now() - rec.startedAt)
          rec.error = '当前为规划（只读）模式，已阻止画布写入操作。'
          rec.output = JSON.stringify({ ok: false, denied: true, reason: rec.error })
          callbacks.onToolUpdate?.({ ...rec })
          messages.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: rec.output })
          continue
        }

        if (requiresPrompt && !sessionApproved && callbacks.requestPermission) {
          const decision = await callbacks.requestPermission({
            id: call.id,
            toolName: call.name,
            server: rec.server,
            arguments: call.arguments,
            reason: isExternalDangerous
              ? `外部 MCP 服务器「${rec.server}」请求执行操作`
              : '助手请求修改当前设计画布',
            expiresAt: Date.now() + 60_000,
          })
          if (decision === 'allow-session' && !isExternalDangerous) {
            sessionApproved = true
          } else if (decision === 'deny') {
            rec.status = 'denied'
            rec.durationMs = Math.max(1, Date.now() - rec.startedAt)
            rec.error = '用户拒绝了此写入操作。'
            rec.output = JSON.stringify({ ok: false, denied: true, reason: rec.error })
            callbacks.onToolUpdate?.({ ...rec })
            messages.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: rec.output })
            continue
          }
        }

        const exec = await bridge.executeTool(call.name, call.arguments, gate)
        rec.durationMs = Math.max(1, Date.now() - rec.startedAt)
        rec.status = exec.ok ? 'completed' : 'error'
        rec.output = exec.output
        rec.error = exec.error
        rec.images = exec.images
        rec.mutated = exec.mutated
        rec.affectedNodeIds = exec.affectedNodeIds
        if (exec.tainted) sessionTainted = true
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

  return {
    ok: true,
    text: combinedText || `已完成 ${MAX_AGENT_STEPS} 步工具调用。`,
    reasoning: combinedReasoning,
    tools: allTools,
    messages,
    usage: totalUsage,
    provider: providerName,
    model: modelName,
  }
}
