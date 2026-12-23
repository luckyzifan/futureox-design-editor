import { allParents, scene, type ParentMap } from './geometry'
import type { Bounds, DesignDocument } from './model'

/** The page a node sits on and the bounds of its visible entry in that page's
 * scene. Only the node's own page-level root is visited: every root starts
 * from the identity matrix, so one root's subtree never reads another and the
 * whole page need not be built to place one overlay. */
export function sketchOverlayTarget(doc: DesignDocument, target: string, parents: ParentMap = allParents(doc)): {
  pageId: string; bounds: Bounds | undefined
} {
  let pageId = target, root = target
  for (let parent = parents.get(pageId); parent !== undefined; parent = parents.get(pageId)) { root = pageId; pageId = parent }
  return { pageId, bounds: scene(doc, pageId, new Set([root])).find(e => e.id === target && !e.hidden)?.bounds }
}
