import { observeInteractionActive, observeReadOnly } from './read-only-observers'
import { useCallback, useRef, useSyncExternalStore } from 'react'
import type { Editor, EditorState } from './engine'

export type PanelSnapshot = Omit<EditorState, 'view'>

const EMPTY_DEPS: readonly unknown[] = []

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false
  }
  return true
}

/** Shallow `Object.is` comparison for plain selector slices. */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false
  const keysA = Object.keys(a as Record<string, unknown>)
  const keysB = Object.keys(b as Record<string, unknown>)
  if (keysA.length !== keysB.length) return false
  const recA = a as Record<string, unknown>
  const recB = b as Record<string, unknown>
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i]
    if (!Object.prototype.hasOwnProperty.call(recB, key) || !Object.is(recA[key], recB[key])) {
      return false
    }
  }
  return true
}

/**
 * Subscribe to a narrowed slice of `editor.panelSnapshot()` so unrelated
 * editor state transitions (such as `hover`, `hoverSource`, toast `message`,
 * or tool-specific settings) do not re-render components that do not read them.
 *
 * When `deps` change (for example switching `uiMode`), the cached snapshot is
 * invalidated so conditional selectors always observe the latest panel state.
 */
export function useEditorPanelSlice<T>(
  editor: Editor,
  select: (panel: PanelSnapshot) => T,
  isEqual: (prev: T, next: T) => boolean = shallowEqual,
  deps: readonly unknown[] = EMPTY_DEPS,
): T {
  const stateRef = useRef<{
    editor: Editor
    deps: readonly unknown[]
    select: (panel: PanelSnapshot) => T
    isEqual: (prev: T, next: T) => boolean
    panel: PanelSnapshot | undefined
    value: T | undefined
    hasValue: boolean
    getSnapshot: () => T
  } | null>(null)

  let box = stateRef.current
  if (!box) {
    box = {
      editor,
      deps,
      select,
      isEqual,
      panel: undefined,
      value: undefined,
      hasValue: false,
      getSnapshot: () => {
        const current = stateRef.current!
        const panel = (current.editor.panelSnapshot ?? current.editor.snapshot)()
        if (current.hasValue && current.panel === panel) {
          return current.value as T
        }
        const next = current.select(panel)
        if (current.hasValue && current.isEqual(current.value as T, next)) {
          current.panel = panel
          return current.value as T
        }
        current.panel = panel
        current.value = next
        current.hasValue = true
        return next
      },
    }
    stateRef.current = box
  } else {
    box.select = select
    box.isEqual = isEqual
    if (box.editor !== editor || !sameDeps(box.deps, deps)) {
      box.editor = editor
      box.deps = deps
      box.hasValue = false
      box.panel = undefined
    }
  }

  return useSyncExternalStore(editor.subscribe, box.getSnapshot, box.getSnapshot)
}

export function useEditorReadOnly(editor: Editor | null | undefined) {
  const subscribe = useCallback((listener: () => void) =>
    editor ? observeReadOnly(editor, listener) : () => {}, [editor])
  const getSnapshot = () => !!editor?.readOnly
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useEditorReadOnlyMessage(editor: Editor | null | undefined) {
  const subscribe = useCallback((listener: () => void) =>
    editor ? observeReadOnly(editor, listener) : () => {}, [editor])
  const getSnapshot = () => editor?.readOnlyMessage ?? ''
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useEditorInteractionActive(editor: Editor | null | undefined) {
  const subscribe = useCallback((listener: () => void) =>
    editor ? observeInteractionActive(editor, listener) : () => {}, [editor])
  const getSnapshot = () => !!editor?.interactionActive
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
