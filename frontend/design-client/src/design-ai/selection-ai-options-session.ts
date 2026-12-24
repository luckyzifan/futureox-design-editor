import type { SelectionAiAction } from './target-event'

export type SelectionAiOptionsRequest = { id: number; action: SelectionAiAction }

type Listener = () => void
const listeners = new Set<Listener>()
let pending: SelectionAiOptionsRequest | null = null
let serial = 0

function emit() {
  for (const listener of [...listeners]) listener()
}

export function subscribeSelectionAiOptions(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function selectionAiOptionsSnapshot() {
  return pending
}

/** Open the lightweight target-language / rewrite-tone chooser for a selection action. */
export function openSelectionAiOptions(action: SelectionAiAction) {
  serial += 1
  pending = { id: serial, action }
  emit()
}

export function closeSelectionAiOptions() {
  if (!pending) return
  pending = null
  emit()
}

export function resetSelectionAiOptionsForTests() {
  pending = null
  serial = 0
  listeners.clear()
}
