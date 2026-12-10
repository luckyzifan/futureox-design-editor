import { useEffect, useSyncExternalStore } from 'react'
import type { Editor } from '../engine'
import type { DesktopBridge } from '../desktop'
import { commitPendingEdits } from '../pending-edits'
import { getAgentDock, openAgentDock, setAgentDockOpen, subscribeAgentDock } from './design-agent-dock'
import { AGENT_TARGET_EVENT, type AgentTargetDetail } from './target-event'
import DesignAgentPanel from './DesignAgentPanel'
import './design-agent.css'

/** The chat stays mounted while hidden so toggling the dock does not start a new session.
 * Owns AGENT_TARGET_EVENT subscription so both Figma and Sketch modes reliably open
 * and target the panel even when the left rail launcher is not mounted. */
export function DesignAgentDock({ editor, desktop, onImport, disabled = false }: {
  editor: Editor
  desktop?: DesktopBridge | null
  onImport?: (file: File, mode: 'open' | 'append') => void
  disabled?: boolean
}) {
  const dock = useSyncExternalStore(subscribeAgentDock, getAgentDock)
  useEffect(() => {
    if (disabled) setAgentDockOpen(false)
  }, [disabled])
  useEffect(() => {
    const onTarget = (event: Event) => {
      const detail = (event as CustomEvent<AgentTargetDetail>).detail
      if (!detail?.pageId || disabled) return
      if (!editor.state.busy && !editor.interactionActive && commitPendingEdits(editor)) openAgentDock(detail)
    }
    window.addEventListener(AGENT_TARGET_EVENT, onTarget)
    return () => window.removeEventListener(AGENT_TARGET_EVENT, onTarget)
  }, [disabled, editor])
  return <div id="design-agent-dock" className="design-agent-dock" hidden={!dock.open}>
    <DesignAgentPanel editor={editor} desktop={desktop} initial={dock.initial} onImport={onImport} active={dock.open}
      focusSerial={dock.focusSerial} resumeSerial={dock.resumeSerial}
      onClose={() => setAgentDockOpen(false)} />
  </div>
}
