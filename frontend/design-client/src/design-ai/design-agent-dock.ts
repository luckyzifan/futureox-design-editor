import type { AgentTargetDetail } from './target-event'
import type { AgentSettingsSectionId } from './AgentSettings'

export type AgentDockState = {
  open: boolean
  initial: AgentTargetDetail | null
}

let state: AgentDockState = { open: false, initial: null }
let pendingSettings: AgentSettingsSectionId | null = null
const listeners = new Set<() => void>()
const settingsListeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function subscribeAgentDock(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function getAgentDock(): AgentDockState {
  return state
}

export function setAgentDockOpen(open: boolean) {
  if (state.open === open) return
  state = { ...state, open }
  emit()
}

/** Open the docked chat. A detail replaces the pending page target; omitting
 * it keeps the conversation already on screen. */
export function openAgentDock(detail?: AgentTargetDetail) {
  const initial = detail ?? state.initial
  if (state.open && initial === state.initial) return
  state = { open: true, initial }
  emit()
}

export function resetAgentDockForTests() {
  state = { open: false, initial: null }
  pendingSettings = null
  emit()
}

/** Open the docked chat straight on one settings section (e.g. the image
 * generator from a selection quick action). Works whether the panel is already
 * mounted or still closed. */
export function requestAgentSettings(section: AgentSettingsSectionId) {
  pendingSettings = section
  openAgentDock()
  for (const listener of settingsListeners) listener()
}

/** Panel-side subscription: consume the pending section and surface its modal. */
export function subscribeAgentSettings(listener: () => void) {
  settingsListeners.add(listener)
  return () => { settingsListeners.delete(listener) }
}

export function takePendingAgentSettings(): AgentSettingsSectionId | null {
  const section = pendingSettings
  pendingSettings = null
  return section
}
