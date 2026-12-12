import type { Editor } from '../engine'
import { commitPendingEdits } from '../pending-edits'
import { openAgentDock } from './design-agent-dock'
import { AGENT_TARGET_EVENT, type AgentTargetDetail } from './target-event'

/**
 * Shell-level page-AI entry. The dock module is loaded lazily, so a listener
 * inside it cannot receive the very first page-row click in a fresh window.
 * This listener lives with the editor shell and forwards the target detail to
 * the dock store; no document content is logged or inferred.
 */
export function listenForAgentTargets(editor: Editor, enabled: () => boolean = () => true, open: (detail: AgentTargetDetail) => void = openAgentDock) {
  const onTarget = (event: Event) => {
    if (!enabled()) return
    const detail = (event as CustomEvent<AgentTargetDetail>).detail
    if (!detail?.pageId) return
    if (editor.state.busy || editor.interactionActive) return
    if (commitPendingEdits(editor)) open(detail)
  }
  window.addEventListener(AGENT_TARGET_EVENT, onTarget)
  return () => window.removeEventListener(AGENT_TARGET_EVENT, onTarget)
}