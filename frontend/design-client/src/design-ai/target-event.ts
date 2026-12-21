export const AGENT_TARGET_EVENT = 'futureox-design-agent-target'

export type SelectionAiAction =
  | 'rename-layers'
  | 'rewrite-text'
  | 'shorten-text'
  | 'translate-text'
  | 'make-prototype'

export type AgentTargetDetail = {
  pageId: string
  prompt?: string
  /** False prefills the docked composer. Any other value sends the prompt. */
  send?: boolean
  /** Page that owned the unsent draft before a page-row AI entry switched pages. */
  previousPageId?: string
  /** Structured selection action, so local-rules mode can refuse semantic
   * operations before any prompt reaches the gateway. */
  selectionAction?: SelectionAiAction
}

export function requestAgentTarget(detail: AgentTargetDetail) {
  window.dispatchEvent(new CustomEvent<AgentTargetDetail>(AGENT_TARGET_EVENT, { detail }))
}
