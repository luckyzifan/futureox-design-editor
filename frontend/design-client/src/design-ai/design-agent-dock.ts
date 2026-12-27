import type { AgentTargetDetail } from './target-event'
import type { AgentSettingsSectionId } from './AgentSettings'

export type AgentDockState = {
  open: boolean
  initial: AgentTargetDetail | null
  focusSerial: number
  resumeSerial: number
  /** Detached in-editor floating window. The panel stays mounted so chat,
   * unsent drafts, the target file and layer references survive the move. */
  floating: boolean
}

let state: AgentDockState = { open: false, initial: null, focusSerial: 0, resumeSerial: 0, floating: false }
let pendingSettings: AgentSettingsSectionId | null = null
let pendingTemplate: { prompt: string; skillName?: string } | null = null
const listeners = new Set<() => void>()
const settingsListeners = new Set<() => void>()

function notifyListeners(set: ReadonlySet<() => void>) {
  for (const listener of [...set]) {
    try {
      listener()
    } catch (error) {
      void error
    }
  }
}

function emit() {
  notifyListeners(listeners)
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
  state = { ...state, open, focusSerial: open ? state.focusSerial + 1 : state.focusSerial }
  emit()
}

export function toggleAgentDock(): boolean {
  const next = !state.open
  setAgentDockOpen(next)
  return next
}

/** Open the docked chat. A detail replaces the pending page target; omitting
 * it keeps the conversation already on screen. */
export function openAgentDock(detail?: AgentTargetDetail) {
  const initial = detail ?? state.initial
  state = { ...state, open: true, initial, focusSerial: state.focusSerial + 1 }
  emit()
}

/** Sketch 2026.4.1 Start or Resume Session (⌘J): opens the dock, resumes the
 * latest session when the active view is empty, and focuses the composer. */
export function startOrResumeAgentSession(detail?: AgentTargetDetail) {
  const initial = detail ?? state.initial
  state = {
    ...state,
    open: true,
    initial,
    focusSerial: state.focusSerial + 1,
    resumeSerial: state.resumeSerial + 1,
  }
  emit()
}

/** Pop the same mounted chat into a floating window or dock it back. */
export function setAgentDockFloating(floating: boolean) {
  if (state.floating === floating) return
  state = { ...state, floating, focusSerial: state.focusSerial + 1 }
  emit()
}

export function resetAgentDockForTests() {
  state = { open: false, initial: null, focusSerial: 0, resumeSerial: 0, floating: false }
  pendingSettings = null
  pendingTemplate = null
  emit()
}

/** Open the docked chat straight on one settings section (e.g. the image
 * generator from a selection quick action). Works whether the panel is already
 * mounted or still closed. */
export function requestAgentSettings(section: AgentSettingsSectionId) {
  pendingSettings = section
  openAgentDock()
  notifyListeners(settingsListeners)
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

/** Apply a saved workflow template into the composer on the next dock update. */
export function requestAgentTemplate(prompt: string, skillName?: string) {
  pendingTemplate = { prompt, ...(skillName ? { skillName } : {}) }
  if (!state.open) openAgentDock()
  notifyListeners(settingsListeners)
}

export function takePendingAgentTemplate(): { prompt: string; skillName?: string } | null {
  const template = pendingTemplate
  pendingTemplate = null
  return template
}
