/**
 * Bounded projection from the docked assistant rows to the detached window
 * snapshot (#3069). Keeping this pure makes the IPC payload testable without a
 * second BrowserWindow and keeps the window a mirror, not a second owner.
 */
import type { AssistantWindowMessage, AssistantWindowPlan, AssistantWindowTool } from '../assistant-window-contract'
import type { AgentToolRecord } from './agent-loop'
import type { TaskPlanState } from './mcp-tool-bridge'

const safeId = (value: string, fallback: string) => value.replace(/[^\w:-]/g, '-').slice(0, 128) || fallback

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
    ...(tool.output ? { output: tool.output.slice(0, 4000) } : {}),
    ...(tool.error ? { error: tool.error.slice(0, 1000) } : {}),
    ...(tool.affectedNodeIds?.length ? { affectedNodeIds: tool.affectedNodeIds.slice(0, 32) } : {}),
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
    text: row.text.slice(0, 20000),
    ...(row.role === 'agent' && row.reasoning ? { reasoning: row.reasoning.slice(0, 20000) } : {}),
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
