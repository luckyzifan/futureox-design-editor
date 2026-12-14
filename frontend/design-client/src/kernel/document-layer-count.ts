import type { DesignDocument } from '../model'

/** Layers shown by the workspace for one page: every reachable node, including
 * descendants and hidden layers. Render stats count only nodes newly painted by
 * one frame (cache hits report zero), so they cannot drive a document count. */
export function documentLayerCount(document: DesignDocument, pageId: string): number {
  const page = document.pages.find(candidate => candidate.id === pageId) ?? document.pages[0]
  if (!page) return 0
  const seen = new Set<string>()
  const pending = [...page.children]
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    const node = document.nodes[id]
    if (!node) continue
    seen.add(id)
    pending.push(...node.children)
  }
  return seen.size
}
