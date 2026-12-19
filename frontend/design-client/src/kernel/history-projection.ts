import { MAX_TRANSITION_IDS, rememberDocumentTransition, type DocumentPatch } from '../document-patch'
import { freezeOwnedDocument, immutableDocument, restoreHistoryRows, sameHistoryTableOrder } from '../immutable-document'
import type { DesignDocument, DesignNode } from '../model'

/** Rust owns the atomic op timeline. The authored projection must retain
 * extension fields and absent vs null values that typed graph ops normalize.
 * A weak identity shortcut never pins the previous large node table. */
export type HistoryProjection = { full: DesignDocument } | {
  exact: WeakRef<DesignDocument>
  root: Omit<DesignDocument, 'nodes'> & { nodes: undefined }
  rows: ReadonlyMap<string, DesignNode>
}

export function historyProjection(target: DesignDocument, base: DesignDocument, patch: DocumentPatch): HistoryProjection {
  const ids = Object.keys(patch.nodes)
  if (!ids.length || ids.length > MAX_TRANSITION_IDS || Object.keys(patch.fields).length ||
      !immutableDocument(target) || !immutableDocument(base) || !sameHistoryTableOrder(target.nodes, base.nodes))
    return { full: target }
  const rows = new Map<string, DesignNode>()
  for (const id of ids) {
    if (!Object.hasOwn(target.nodes, id) || !Object.hasOwn(base.nodes, id) || target.nodes[id].id !== id)
      return { full: target }
    rows.set(id, target.nodes[id])
  }
  return { exact: new WeakRef(target), root: { ...target, nodes: undefined }, rows }
}

export function materializeHistory(entry: HistoryProjection, base: DesignDocument) {
  if ('full' in entry) return entry.full
  const retained = entry.exact.deref()
  if (retained) return retained
  const restored = { ...entry.root, nodes: restoreHistoryRows(base, entry.rows) }
  if (!freezeOwnedDocument(restored)) throw Error('Invalid history projection')
  rememberDocumentTransition(base, restored, [...entry.rows.keys()])
  return restored
}
