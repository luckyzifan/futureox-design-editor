import { useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import type { DesignNode, TextRun } from './model'

/** The mounted canvas rich-text editor for one layer. Inspector controls route
 * supported edits to the live subrange instead of overwriting the whole layer. */
export type ActiveTextEditSession = {
  nodeId: string
  editorSession: number
  isActive: () => boolean
  selection: () => [number, number]
  applyStyle: (patch: Partial<TextRun>, range: [number, number], label?: string) => boolean
}

type ActiveTextEditState = {
  session: ActiveTextEditSession | null
  version: number
  listeners: Set<() => void>
}

const states = new WeakMap<Editor, ActiveTextEditState>()

function stateFor(editor: Editor): ActiveTextEditState {
  let state = states.get(editor)
  if (!state) {
    state = { session: null, version: 0, listeners: new Set() }
    states.set(editor, state)
  }
  return state
}

function notify(editor: Editor) {
  const state = states.get(editor)
  if (!state) return
  state.version++
  for (const listener of [...state.listeners]) listener()
}

export function registerActiveTextEdit(editor: Editor, session: ActiveTextEditSession) {
  const state = stateFor(editor)
  state.session = session
  notify(editor)
  return () => {
    if (state.session !== session) return
    state.session = null
    notify(editor)
  }
}

export function notifyActiveTextEditChanged(editor: Editor) {
  notify(editor)
}

export function activeTextEditSession(editor: Editor | null | undefined, nodeId: string): ActiveTextEditSession | null {
  if (!editor) return null
  const session = states.get(editor)?.session
  if (!session || session.nodeId !== nodeId || session.editorSession !== editor.sessionGeneration) return null
  return session.isActive() ? session : null
}

/** The non-collapsed selection of the active rich-text layer, when any. */
export function activeTextEditRange(editor: Editor | null | undefined, nodeId: string): [number, number] | null {
  const session = activeTextEditSession(editor, nodeId)
  if (!session) return null
  const [start, end] = session.selection()
  return start < end ? [start, end] : null
}

export function applyActiveTextRangeStyle(
  editor: Editor,
  nodeId: string,
  patch: Partial<TextRun>,
  label = '修改文字排版',
): boolean {
  const session = activeTextEditSession(editor, nodeId)
  if (!session) return false
  const range = activeTextEditRange(editor, nodeId)
  if (!range) return false
  const applied = session.applyStyle(patch, range, label)
  if (applied) notify(editor)
  return applied
}

export function subscribeActiveTextEdit(editor: Editor, listener: () => void) {
  const state = stateFor(editor)
  state.listeners.add(listener)
  return () => { state.listeners.delete(listener) }
}

/** Subscribe Inspector controls to the active subrange without re-rendering
 * the panel for unrelated editor updates. */
export function useActiveTextEditRange(editor: Editor | null | undefined, nodeId: string | undefined): [number, number] | null {
  useSyncExternalStore(
    listener => editor ? subscribeActiveTextEdit(editor, listener) : () => {},
    () => editor ? (states.get(editor)?.version ?? 0) : 0,
    () => 0,
  )
  return nodeId ? activeTextEditRange(editor, nodeId) : null
}

export function textRunColorAtRange(node: DesignNode | undefined, range: [number, number] | null, fallback: string): string {
  if (!node || node.kind !== 'text' || !range) return fallback
  const run = node.textRuns?.find(candidate => candidate.start <= range[0] && range[0] < Math.max(candidate.end, candidate.start + 1))
  return run?.color ?? fallback
}
