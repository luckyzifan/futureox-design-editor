import type { Editor } from './engine'
import type { Matrix } from './model'

export type LiveTextGeometry = Readonly<{
  nodeId: string
  session: number
  page: string
  documentId: string
  width: number
  height: number
  transform?: Matrix
}>

const snapshots = new WeakMap<Editor, LiveTextGeometry | null>()
const listeners = new WeakMap<Editor, Set<() => void>>()

function notify(editor: Editor) {
  const subs = listeners.get(editor)
  if (!subs) return
  for (const listener of subs) listener()
}

function sameGeometry(a: LiveTextGeometry | null | undefined, b: LiveTextGeometry | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (
    a.nodeId !== b.nodeId ||
    a.session !== b.session ||
    a.page !== b.page ||
    a.documentId !== b.documentId ||
    a.width !== b.width ||
    a.height !== b.height
  ) {
    return false
  }
  if (a.transform === b.transform) return true
  if (!a.transform || !b.transform) return false
  return a.transform.every((value, index) => value === b.transform?.[index])
}

export function setLiveTextGeometry(editor: Editor, snapshot: LiveTextGeometry): void {
  if (!Number.isFinite(snapshot.width) || !Number.isFinite(snapshot.height)) return
  const prev = snapshots.get(editor) ?? null
  if (sameGeometry(prev, snapshot)) return
  snapshots.set(editor, snapshot)
  notify(editor)
}

export function clearLiveTextGeometry(editor: Editor, nodeId?: string): void {
  const prev = snapshots.get(editor) ?? null
  if (!prev) return
  if (nodeId !== undefined && prev.nodeId !== nodeId) return
  snapshots.set(editor, null)
  notify(editor)
}

export function getLiveTextGeometry(editor: Editor): LiveTextGeometry | null {
  return snapshots.get(editor) ?? null
}

export function subscribeLiveTextGeometry(editor: Editor, listener: () => void): () => void {
  let subs = listeners.get(editor)
  if (!subs) {
    subs = new Set()
    listeners.set(editor, subs)
  }
  subs.add(listener)
  return () => {
    subs?.delete(listener)
  }
}
