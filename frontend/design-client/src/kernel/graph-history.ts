/** Production history uses the initialized Rust graph. Fine-grained node ops
 * and full metadata/import replacements share its bounded undo timeline. */
import { currentPreparedDocumentJson } from '../prepared-document'
import { Graph } from './graph'
import { augmentedDocumentJson } from './op-sync'
import { createGraphHistoryState } from './graph-history-state'
import type { DesignDocument } from '../model'

/** Initialization failures propagate; no silent alternate history engine. */
export const createEditingHistory = createGraphHistory

export function createGraphHistory(document: DesignDocument) {
  return createGraphHistoryState(document, Graph.open(augmentedDocumentJson(document, currentPreparedDocumentJson(document))))
}

export function undoHistoryDocument(core: ReturnType<typeof createGraphHistoryState>): DesignDocument {
  const before = core.revision
  const result = core.undo()
  if (result.revision === before) throw Error('编辑历史与内核撤销记录不一致')
  return result.document
}

export function redoHistoryDocument(core: ReturnType<typeof createGraphHistoryState>): DesignDocument {
  const before = core.revision
  const result = core.redo()
  if (result.revision === before) throw Error('编辑历史与内核重做记录不一致')
  return result.document
}
