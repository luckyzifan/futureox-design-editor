/** Shared shape for the desktop assistant pop-out window (#2596).
 * The editor renderer owns the conversation; the window is a second OS-level
 * BrowserWindow that receives a bounded snapshot and sends prompts back.
 *
 * The snapshot is a projection of the docked transcript, not a second source of
 * truth: assistant replies carry the same Markdown text, reasoning and bounded
 * tool records the docked `MarkdownView` / `ToolTimeline` render (#3069). */
export type AssistantWindowTool = {
  id: string
  name: string
  server: string
  readOnly: boolean
  status: 'running' | 'completed' | 'error' | 'denied'
  durationMs?: number
  mutated?: boolean
  output?: string
  error?: string
  affectedNodeIds?: string[]
}

export type AssistantWindowMessage = {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  /** Assistant reasoning summary; the docked panel shows the same disclosure. */
  reasoning?: string
  /** Bounded tool timeline entries for this reply. */
  tools?: AssistantWindowTool[]
}

export type AssistantWindowPlanStep = {
  id: string
  title: string
  status: 'pending' | 'in_progress' | 'completed' | 'failed'
  note?: string
}

export type AssistantWindowPlan = {
  title: string
  steps: AssistantWindowPlanStep[]
}

/** Bounded view of a pending tool permission prompt from the docked panel. */
export type AssistantWindowPermission = {
  id: string
  toolName: string
  server: string
  reason: string
  expiresAt: number
  allowSession?: boolean
  summary?: string
}

export type AssistantWindowWriteConfirmation = {
  pageName: string
  summary: string[]
}

export type AssistantWindowSnapshot = {
  locale: 'zh-CN' | 'en'
  title: string
  /** Current file, page and selection reference shown above the transcript. */
  context: string
  messages: AssistantWindowMessage[]
  draft: string
  busy: boolean
  /** App-wide light/dark preference; the detached window honors it instead of only the OS scheme. */
  appearance?: 'system' | 'light' | 'dark'
  sketchAppearance?: 'system' | 'light' | 'dark'
  theme?: 'system' | 'light' | 'dark'
  /** Same task plan the docked assistant shows above its composer. */
  plan?: AssistantWindowPlan | null
  /** Number of canvas changes the docked panel is tracking for this chat. */
  changeCount?: number
  /** Whether the editor still has a canvas edit to undo. */
  canUndo?: boolean
  /** Single-use correlation with the exact canvas state displayed by the child. */
  undoToken?: string
  /** Latest parent/provider error shown in the detached window. */
  error?: string
  /** Pending tool permission prompt; the detached window may resolve it. */
  permission?: AssistantWindowPermission
  /** Pending local-rules write confirmation; the detached window may resolve it. */
  writeConfirmation?: AssistantWindowWriteConfirmation
}

export type AssistantWindowEvent =
  | { kind: 'prompt'; text: string }
  | { kind: 'draft'; text: string }
  | { kind: 'undo'; undoToken: string }
  | { kind: 'plan-dismiss' }
  | { kind: 'close' }
  | { kind: 'closed' }
  | { kind: 'stop' }
  | { kind: 'permission-decision'; decision: 'allow' | 'allow-session' | 'deny' }
  | { kind: 'write-decision'; allow: boolean }

export type AssistantWindowHost = {
  open(snapshot: AssistantWindowSnapshot): Promise<{ status: 'ok' } | { status: 'cancelled' } | { status: 'error'; code: string; message: string }>
  update(snapshot: AssistantWindowSnapshot): Promise<{ status: 'ok' } | { status: 'cancelled' } | { status: 'error'; code: string; message: string }>
  close(): Promise<{ status: 'ok' }>
  subscribe(callback: (event: AssistantWindowEvent) => void): () => void
}
