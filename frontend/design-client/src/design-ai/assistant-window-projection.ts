/**
 * Bounded projection from the docked assistant rows to the detached window
 * snapshot (#3069). Keeping this pure makes the IPC payload testable without a
 * second BrowserWindow and keeps the window a mirror, not a second owner.
 */
import type {
  AssistantWindowMessage,
  AssistantWindowPermission,
  AssistantWindowPlan,
  AssistantWindowTool,
  AssistantWindowWriteConfirmation,
} from '../assistant-window-contract'
import type { AgentToolRecord, PermissionPrompt } from './agent-loop'
import type { TaskPlanState } from './mcp-tool-bridge'

const safeId = (value: string, fallback: string) => value.replace(/[^\w:-]/g, '-').slice(0, 128) || fallback

// The desktop snapshot validator (assistant-window.mjs) bounds these fields in
// UTF-8 bytes, not UTF-16 characters. Clipping by `.slice` alone rejects long
// Chinese replies and would silently stop mirroring the transcript (#3069).
const MAX_MESSAGE_BYTES = 180_000
const MAX_REASONING_BYTES = 20_000
const MAX_TOOL_OUTPUT_BYTES = 4_000
const MAX_TOOL_ERROR_BYTES = 1_000
const MAX_ERROR_BYTES = 2_000
const MAX_PERMISSION_SUMMARY_BYTES = 600
const MAX_WRITE_LINES = 20
const MAX_WRITE_LINE_BYTES = 500

function clipUtf8(value: string, maxBytes: number): string {
  // Every UTF-16 code unit encodes to at most three UTF-8 bytes, so this fast
  // path is safe and avoids scanning ordinary short strings.
  if (value.length * 3 <= maxBytes) return value
  let bytes = 0
  let end = 0
  for (const character of value) {
    const point = character.codePointAt(0)!
    const size = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4
    if (bytes + size > maxBytes) break
    bytes += size
    end += character.length
  }
  return value.slice(0, end)
}

/** Screenshots and full tool arguments stay in the editor renderer. */
export function assistantWindowTool(tool: AgentToolRecord): AssistantWindowTool {
  return {
    id: safeId(tool.id, 'tool'),
    name: tool.name.slice(0, 120),
    server: tool.server.slice(0, 80),
    readOnly: tool.readOnly,
    status: tool.status,
    ...(tool.durationMs !== undefined ? { durationMs: tool.durationMs } : {}),
    ...(tool.mutated ? { mutated: true } : {}),
    ...(tool.output ? { output: clipUtf8(tool.output, MAX_TOOL_OUTPUT_BYTES) } : {}),
    ...(tool.error ? { error: clipUtf8(tool.error, MAX_TOOL_ERROR_BYTES) } : {}),
    ...(tool.affectedNodeIds?.length
      ? { affectedNodeIds: tool.affectedNodeIds.slice(0, 32).map(id => safeId(typeof id === 'string' ? id : '', 'node')) }
      : {}),
  }
}

function permissionSummary(argumentsValue: Record<string, unknown> | undefined): string | undefined {
  try {
    const text = JSON.stringify(argumentsValue || {}, null, 2)
    return text && text !== '{}' ? clipUtf8(text, MAX_PERMISSION_SUMMARY_BYTES) : undefined
  } catch {
    return undefined
  }
}

/** Mirror transient parent UI state (errors, permission prompts, write confirmations) with hard bounds. */
export function assistantWindowTransient(input: {
  error?: string
  permission?: PermissionPrompt | null
  write?: { summary: string[]; pageName: string } | null
}): { error?: string; permission?: AssistantWindowPermission; writeConfirmation?: AssistantWindowWriteConfirmation } {
  let permission: AssistantWindowPermission | undefined
  if (input.permission) {
    const prompt = input.permission
    const summary = permissionSummary(prompt.arguments)
    permission = {
      id: safeId(typeof prompt.id === 'string' ? prompt.id : '', 'permission'),
      toolName: String(prompt.toolName || 'tool').slice(0, 120),
      server: String(prompt.server || '').slice(0, 80),
      reason: String(prompt.reason || '').slice(0, 300),
      expiresAt: Number.isFinite(prompt.expiresAt) ? prompt.expiresAt : 0,
      ...(prompt.allowSession !== undefined ? { allowSession: prompt.allowSession === true } : {}),
      ...(summary ? { summary } : {}),
    }
  }
  let writeConfirmation: AssistantWindowWriteConfirmation | undefined
  if (input.write) {
    writeConfirmation = {
      pageName: String(input.write.pageName || '').slice(0, 200),
      summary: (Array.isArray(input.write.summary) ? input.write.summary : []).slice(0, MAX_WRITE_LINES)
        .map(line => clipUtf8(String(line ?? ''), MAX_WRITE_LINE_BYTES)),
    }
  }
  return {
    ...(input.error ? { error: clipUtf8(String(input.error), MAX_ERROR_BYTES) } : {}),
    ...(permission ? { permission } : {}),
    ...(writeConfirmation ? { writeConfirmation } : {}),
  }
}

export type AssistantSnapshotRow = {
  id: string
  role: string
  text: string
  reasoning?: string
  tools?: AgentToolRecord[]
}

export function assistantWindowMessage(row: AssistantSnapshotRow): AssistantWindowMessage | null {
  if (row.role !== 'user' && row.role !== 'agent') return null
  return {
    id: safeId(row.id, 'message'),
    role: row.role === 'user' ? 'user' : 'assistant',
    text: clipUtf8(row.text.slice(0, 20000), MAX_MESSAGE_BYTES),
    ...(row.role === 'agent' && row.reasoning ? { reasoning: clipUtf8(row.reasoning, MAX_REASONING_BYTES) } : {}),
    ...(row.role === 'agent' && row.tools?.length ? { tools: row.tools.slice(-40).map(assistantWindowTool) } : {}),
  }
}

export function assistantWindowMessages(rows: readonly AssistantSnapshotRow[]): AssistantWindowMessage[] {
  return rows
    .flatMap(row => {
      const message = assistantWindowMessage(row)
      return message ? [message] : []
    })
    .slice(-120)
}

export function assistantWindowPlan(plan: TaskPlanState | null): AssistantWindowPlan | null {
  if (!plan) return null
  return {
    title: plan.title.slice(0, 200),
    steps: plan.steps.slice(0, 50).map(step => ({
      id: safeId(step.id, 'step'),
      title: step.title.slice(0, 500),
      status: step.status,
      ...(step.note ? { note: step.note.slice(0, 500) } : {}),
    })),
  }
}
