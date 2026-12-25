import type { DesignDocument } from '../../model'
import { figmaType } from './node-type'

/** Lightweight node metadata used by guest tree traversal. Full node snapshots
 * still go through `readNode`; these summaries only cover type/visibility/child
 * structure and short, exact names so plugins can walk large documents in bounded host batches. */
export type PluginNodeSummary = {
  id: string
  type: string
  childIds: string[]
  visible: boolean
  name?: string
}

/** Return up to `limit` unique node summaries breadth-first from `ids`.
 * Roots are returned before descendants, so a parent's direct children are
 * always summarized first even when the subtree is larger than one batch. */
export function readNodeSummaryBatch(
  document: DesignDocument,
  ids: readonly string[],
  limit: number,
): PluginNodeSummary[] {
  if (!Number.isInteger(limit) || limit <= 0) return []
  const pages = new Map(document.pages.map(page => [page.id, page]))
  const summaries: PluginNodeSummary[] = []
  const queue = [...ids]
  const visited = new Set<string>()
  let head = 0
  while (head < queue.length && summaries.length < limit) {
    const id = queue[head++]
    if (!id || visited.has(id)) continue
    visited.add(id)
    const page = pages.get(id)
    let summary: PluginNodeSummary | null = null
    if (page) {
      summary = { id: page.id, type: 'PAGE', childIds: page.children, visible: true }
    } else {
      const node = document.nodes[id]
      if (node) summary = { id: node.id, type: figmaType(node), childIds: node.children, visible: node.visible }
    }
    if (!summary) continue
    // Long names fall back to a full snapshot rather than increasing the bounded
    // batch payload or silently truncating a guest-visible property.
    const name = page?.name ?? document.nodes[id]?.name
    if (typeof name === 'string' && name.length <= 128) summary.name = name
    summaries.push(summary)
    if (summaries.length >= limit) break
    for (let index = 0; index < summary.childIds.length; index++) {
      const childId = summary.childIds[index]
      if (!visited.has(childId)) queue.push(childId)
    }
  }
  return summaries
}
