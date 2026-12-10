import type { AgentTargetDetail } from './target-event'

export type AgentDockState = {
  open: boolean
  initial: AgentTargetDetail | null
  focusSerial: number
  resumeSerial: number
}

let state: AgentDockState = { open: false, initial: null, focusSerial: 0, resumeSerial: 0 }
const listeners = new Set<() => void>()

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
  if (state.open && initial === state.initial) return
  state = { ...state, open: true, initial, focusSerial: state.focusSerial + 1 }
  emit()
}

/** Sketch 2026.4.1 Start or Resume Session (⌘J): opens the dock, resumes the
 * latest session when the active view is empty, and focuses the composer. */
export function startOrResumeAgentSession(detail?: AgentTargetDetail) {
  const initial = detail ?? state.initial
  state = {
    open: true,
    initial,
    focusSerial: state.focusSerial + 1,
    resumeSerial: state.resumeSerial + 1,
  }
  emit()
}

export function resetAgentDockForTests() {
  state = { open: false, initial: null, focusSerial: 0, resumeSerial: 0 }
  emit()
}
