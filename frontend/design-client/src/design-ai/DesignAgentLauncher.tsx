import { useEffect, useRef, useSyncExternalStore } from 'react'
import { Sparkles } from 'lucide-react'
import type { Editor } from '../engine'
import type { DesktopBridge } from '../desktop'
import { commitPendingEdits } from '../pending-edits'
import { getAgentDock, openAgentDock, setAgentDockOpen, subscribeAgentDock } from './design-agent-dock'
import { useInterfacePreferences, useInterfaceText } from '../interface-preference'
import { formatShortcutCombo, shortcutPlatform } from '../shortcut-profiles'

export function DesignAgentLauncher({ editor, disabled, showLabel = false }: {
  editor: Editor
  desktop?: DesktopBridge | null
  disabled: boolean
  showLabel?: boolean
  onImport?: (file: File, mode: 'open' | 'append') => void
}) {
  const open = useSyncExternalStore(subscribeAgentDock, () => getAgentDock().open)
  const text = useInterfaceText()
  const { uiMode, locale, figmaPropertyLabels } = useInterfacePreferences()
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (disabled) setAgentDockOpen(false) }, [disabled])
  const sketchHint = uiMode === 'sketch'
    ? ` (${formatShortcutCombo(shortcutPlatform() === 'mac' ? 'Ctrl+J' : 'Ctrl+Alt+J', shortcutPlatform())})`
    : ''
  const label = uiMode === 'sketch' || showLabel ? (locale === 'en' ? 'Agents' : '代理') : text.agentTab
  return <button type="button" className="design-agent-toggle" ref={trigger} aria-label={text.agentTab} title={`${label}${sketchHint}`}
    aria-pressed={open} aria-expanded={open} aria-controls="design-agent-dock" disabled={disabled}
    onClick={() => {
      if (open) { setAgentDockOpen(false); return }
      if (!editor.state.busy && !editor.interactionActive && commitPendingEdits(editor)) openAgentDock()
    }}><Sparkles size={16}/>{(uiMode === 'sketch' || figmaPropertyLabels || showLabel) && <span>{label}</span>}</button>
}
