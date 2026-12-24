import { useSyncExternalStore } from 'react'
import type { Editor } from './engine'

export type TextEditRange = {
  nodeId: string
  start: number
  end: number
  session: number
  page: string
}

let current: TextEditRange | null = null
const listeners = new Set<() => void>()

export function textEditRange(): TextEditRange | null {
  return current
}

export function subscribeTextEditRange(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function emit() {
  for (const listener of listeners) listener()
}

export function setTextEditRange(next: TextEditRange | null) {
  if (next && next.start >= next.end) next = null
  if (
    current === next ||
    (current && next &&
      current.nodeId === next.nodeId &&
      current.start === next.start &&
      current.end === next.end &&
      current.session === next.session &&
      current.page === next.page)
  ) return
  current = next
  emit()
}

export function clearTextEditRange(nodeId?: string) {
  if (!current || (nodeId !== undefined && current.nodeId !== nodeId)) return
  current = null
  emit()
}

export function activeTextEditRange(
  editor: Pick<Editor, 'sessionGeneration' | 'state'>,
  nodeId: string | undefined,
): { start: number; end: number } | undefined {
  if (!current || !nodeId || current.nodeId !== nodeId) return undefined
  if (current.session !== editor.sessionGeneration || current.page !== editor.state.page) return undefined
  return current.start < current.end ? { start: current.start, end: current.end } : undefined
}

export function useActiveTextEditRange(
  editor: Pick<Editor, 'sessionGeneration' | 'state'>,
  nodeId: string | undefined,
): { start: number; end: number } | undefined {
  const range = useSyncExternalStore(subscribeTextEditRange, textEditRange, () => null)
  if (!range || !nodeId || range.nodeId !== nodeId) return undefined
  if (range.session !== editor.sessionGeneration || range.page !== editor.state.page) return undefined
  return range.start < range.end ? { start: range.start, end: range.end } : undefined
}
