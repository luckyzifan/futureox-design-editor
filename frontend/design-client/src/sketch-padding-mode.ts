import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import type { AutoLayout } from './model'

export type SketchPaddingState = { individual: boolean; link: boolean }

const stores = new WeakMap<Editor, Map<string, SketchPaddingState>>()
const listeners = new WeakMap<Editor, Set<() => void>>()

export function deriveSketchPaddingState(layout: AutoLayout | undefined): SketchPaddingState {
  if (!layout) return { individual: false, link: false }
  const [top, right, bottom, left] = layout.padding
  return { individual: top !== bottom || right !== left, link: false }
}

function storeFor(editor: Editor) {
  let store = stores.get(editor)
  if (!store) { store = new Map(); stores.set(editor, store) }
  return store
}

export function getSketchPaddingState(
  editor: Editor,
  nodeId: string,
  layout: AutoLayout | undefined,
): SketchPaddingState {
  const store = storeFor(editor)
  let state = store.get(nodeId)
  if (!state) {
    state = deriveSketchPaddingState(layout)
    store.set(nodeId, state)
  }
  return state
}

export function setSketchPaddingState(
  editor: Editor,
  nodeId: string,
  state: SketchPaddingState,
): void {
  const store = storeFor(editor)
  const current = store.get(nodeId)
  if (current && current.individual === state.individual && current.link === state.link) return
  store.set(nodeId, state)
  for (const listener of [...(listeners.get(editor) ?? [])]) listener()
}

export function subscribeSketchPaddingState(editor: Editor, listener: () => void): () => void {
  let set = listeners.get(editor)
  if (!set) { set = new Set(); listeners.set(editor, set) }
  set.add(listener)
  const current = set
  return () => {
    current.delete(listener)
    if (!current.size) listeners.delete(editor)
  }
}

export function useSketchPaddingState(
  editor: Editor | undefined,
  nodeId: string | undefined,
  layout: AutoLayout | undefined,
): SketchPaddingState {
  // Standalone callers (without an Editor) still need a cached snapshot.
  const fallback = useMemo(
    () => deriveSketchPaddingState(layout),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout?.padding[0], layout?.padding[1], layout?.padding[2], layout?.padding[3]],
  )
  const subscribe = useCallback((listener: () => void) =>
    editor && nodeId ? subscribeSketchPaddingState(editor, listener) : () => {}, [editor, nodeId])
  const snapshot = () => editor && nodeId
    ? getSketchPaddingState(editor, nodeId, layout)
    : fallback
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
