/** Shared shape for the desktop assistant pop-out window (#2596).
 * The editor renderer owns the conversation; the window is a second OS-level
 * BrowserWindow that receives a bounded snapshot and sends prompts back. */
export type AssistantWindowMessage = {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
}

export type AssistantWindowSnapshot = {
  locale: 'zh-CN' | 'en'
  title: string
  /** Current file, page and selection reference shown above the transcript. */
  context: string
  messages: AssistantWindowMessage[]
  draft: string
  busy: boolean
}

export type AssistantWindowEvent =
  | { kind: 'prompt'; text: string }
  | { kind: 'draft'; text: string }
  | { kind: 'close' }
  | { kind: 'closed' }

export type AssistantWindowHost = {
  open(snapshot: AssistantWindowSnapshot): Promise<{ status: 'ok' } | { status: 'cancelled' } | { status: 'error'; code: string; message: string }>
  update(snapshot: AssistantWindowSnapshot): Promise<{ status: 'ok' } | { status: 'cancelled' } | { status: 'error'; code: string; message: string }>
  close(): Promise<{ status: 'ok' }>
  subscribe(callback: (event: AssistantWindowEvent) => void): () => void
}
