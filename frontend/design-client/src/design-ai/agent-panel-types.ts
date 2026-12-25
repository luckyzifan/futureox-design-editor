import type { AgentToolRecord, ContextCompactionInfo, LlmMessage, StreamUsage } from './agent-loop'
import type { ToolExecutionImage } from './mcp-tool-bridge'
import type { PromptAttachment, PromptAttachmentMeta } from './prompt-attachments'

export type SystemCardData = {
  title: string
  subtitle?: string
  metrics?: Array<{ label: string; value: string }>
  items?: Array<{ label: string; badge?: string; detail?: string }>
}

export type Row = {
  id: string
  role: 'user' | 'agent' | 'plan' | 'tool' | 'system' | 'compaction'
  text: string
  reasoning?: string
  tools?: AgentToolRecord[]
  images?: ToolExecutionImage[]
  attachmentMeta?: PromptAttachmentMeta[]
  kitNames?: string[]
  systemCard?: SystemCardData
  compaction?: ContextCompactionInfo
  status?: string
  provider?: string
  model?: string
  fallbackFrom?: string
  redactedCount?: number
  usage?: StreamUsage
  streaming?: boolean
  /** Per-turn AI version checkpoint linked to this assistant message. */
  checkpointId?: string
}

export type QueuedMessage = {
  id: string
  text: string
  pageId: string
  images?: ToolExecutionImage[]
  attachments?: PromptAttachment[]
  selection: string[]
  skillNote?: string
}

export type SavedSession = {
  id: string
  title: string
  rows: Row[]
  llmMessages: LlmMessage[]
  usage: StreamUsage
  updatedAt: number
  /** Conversations are scoped to the file they were started in. */
  documentId: string
  /** True once this conversation received untrusted external MCP tool output. */
  sessionTainted?: boolean
}

export type EditDraft = {
  rowIndex: number
  rows: Row[]
  llmMessages: LlmMessage[]
  inputBefore: string
}

export type LocalWritePrompt = {
  summary: string[]
  pageName: string
  resolve: (allowed: boolean) => void
}
