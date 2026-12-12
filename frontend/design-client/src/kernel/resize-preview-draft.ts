import type { DesignDocument, DesignNode } from '../model'
import { rememberDocumentTransition } from '../document-patch'

/** True when the base document and its node table are plain JSON-shaped
 * records, so a direct spread materializes exactly the record the producer
 * draft would. Exotic prototypes or symbol keys keep the established draft. */
function publishableTables(before: DesignDocument): boolean {
  for (const table of [before, before.nodes] as object[]) {
    const prototype = Object.getPrototypeOf(table)
    if (prototype !== Object.prototype && prototype !== null) return false
    if (Object.getOwnPropertySymbols(table).length) return false
  }
  return true
}

/** Bounded resize draft: publish the island-resolved records by direct
 * materialization over the base tables instead of a full document draft.
 * The node records themselves stay bounded — only resolved records are
 * placed, every other record is shared by reference — and the complete
 * producer witness is recorded, so history, patches and op-sync observe the
 * same transition the draft producer establishes. Returns the base unchanged
 * when nothing resolved, and declines (keeping the full draft route) when the
 * base tables are not directly spreadable. */
export function produceBoundedResizeDraft(
  before: DesignDocument,
  changed: Record<string, DesignNode>,
): DesignDocument | undefined {
  const ids = Object.keys(changed)
  if (!ids.length) return before
  if (!publishableTables(before)) return
  const nodes = { ...before.nodes }
  for (const id of ids) nodes[id] = changed[id]
  const draft = { ...before, nodes }
  rememberDocumentTransition(before, draft, ids)
  return draft
}
