import { useCallback, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import type { AutoLayout } from './model'

export type SketchPaddingState = { readonly individual: boolean; readonly link: boolean }

const UNPAIRED: SketchPaddingState = Object.freeze({ individual: false, link: false })
const INDIVIDUAL: SketchPaddingState = Object.freeze({ individual: true, link: false })
const LINKED: SketchPaddingState = Object.freeze({ individual: false, link: true })

type EditorPaddingStore = { session: number; map: Map<string, SketchPaddingState> }

const stores = new WeakMap<Editor, EditorPaddingStore>()
const listeners = new WeakMap<Editor, Set<() => void>>()

function canonicalState(state: SketchPaddingState): SketchPaddingState {
  if (state.individual) return INDIVIDUAL
  return state.link ? LINKED : UNPAIRED
}

export function deriveSketchPaddingState(layout: AutoLayout | undefined): SketchPaddingState {
  if (!layout || layout.mode === 'none') return UNPAIRED
  const [top, right, bottom, left] = layout.padding
  return top !== bottom || right !== left ? INDIVIDUAL : UNPAIRED
}

export function reconcileSketchPaddingState(
  state: SketchPaddingState,
  layout: AutoLayout | undefined,
): SketchPaddingState {
  if (!layout || layout.mode === 'none') return UNPAIRED
  const [top, right, bottom, left] = layout.padding
  if (top !== bottom || right !== left) return INDIVIDUAL
  if (state.link && top !== right) return UNPAIRED
  return canonicalState(state)
}

function storeFor(editor: Editor): Map<string, SketchPaddingState> {
  const session = editor.sessionGeneration
  let entry = stores.get(editor)
  if (!entry || entry.session !== session) {
    entry = { session, map: new Map() }
    stores.set(editor, entry)
  }
  return entry.map
}

export function getSketchPaddingState(
  editor: Editor,
  nodeId: string,
  layout: AutoLayout | undefined,
): SketchPaddingState {
  const store = storeFor(editor)
  const liveLayout = editor.state?.doc?.nodes?.[nodeId]?.layout ?? layout
  if (!liveLayout || liveLayout.mode === 'none') {
    store.delete(nodeId)
    return UNPAIRED
  }
  const current = store.get(nodeId)
  const resolved = current
    ? reconcileSketchPaddingState(current, liveLayout)
    : deriveSketchPaddingState(liveLayout)
  if (resolved !== current) store.set(nodeId, resolved)
  return resolved
}

export function setSketchPaddingState(
  editor: Editor,
  nodeId: string,
  state: SketchPaddingState,
): void {
  const store = storeFor(editor)
  const normalized = canonicalState(state)
  const current = store.get(nodeId)
  if (current === normalized) return
  store.set(nodeId, normalized)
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
  const subscribe = useCallback((listener: () => void) => {
    if (!editor || !nodeId) return () => {}
    const unsubMode = subscribeSketchPaddingState(editor, listener)
    const unsubEditor = typeof editor.subscribe === 'function' ? editor.subscribe(listener) : undefined
    return () => {
      unsubMode()
      unsubEditor?.()
    }
  }, [editor, nodeId])
  const snapshot = () => editor && nodeId
    ? getSketchPaddingState(editor, nodeId, layout)
    : deriveSketchPaddingState(layout)
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
