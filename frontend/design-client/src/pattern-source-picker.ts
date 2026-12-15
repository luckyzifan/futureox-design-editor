import type { Editor } from './engine'

export type PatternSourcePickSession = {
  readonly editor: Editor
  readonly ownerNodeId?: string
  readonly paintId: string
  readonly onPick: (sourceNodeId: string) => void
}

let active: PatternSourcePickSession | null = null
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function subscribePatternSourcePick(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function patternSourcePickSession(): PatternSourcePickSession | null {
  return active
}

export function requestPatternSourcePick(session: PatternSourcePickSession) {
  active = session
  emit()
}

export function completePatternSourcePick(sourceNodeId: string): boolean {
  const current = active
  if (!current) return false
  if (current.ownerNodeId && sourceNodeId === current.ownerNodeId) return false
  active = null
  emit()
  current.onPick(sourceNodeId)
  return true
}

export function cancelPatternSourcePick() {
  if (!active) return
  active = null
  emit()
}
