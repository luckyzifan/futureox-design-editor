import { allParents, type ParentMap } from './geometry'
import type { DesignDocument } from './model'

/** Nearest instance ancestor; the node itself counts when it is an instance. */
function instanceOwner(doc: DesignDocument, id: string, parents: ParentMap): string | undefined {
  let at: string | undefined = id
  while (at && doc.nodes[at]) {
    if (doc.nodes[at].instance) return at
    at = parents.get(at)
  }
  return undefined
}

/** Source symbol reached through an instance, or from a child of one. */
export function componentSourceId(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc)): string | undefined {
  const owner = instanceOwner(doc, id, parents)
  const componentId = owner ? doc.nodes[owner]?.instance?.componentId : undefined
  return componentId && doc.nodes[componentId]?.component ? componentId : undefined
}

/** Sketch "Select Containing Component" (⇧Esc): select the enclosing component
 * on the current page — the outermost enclosing component instance for an
 * instance subtree, or the enclosing component source for a layer inside a
 * source. It never jumps to a nested component's master page, and a root
 * component source/instance has no containing component. */
export function containingSymbolId(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc)): string | undefined {
  if (!doc.nodes[id]) return undefined
  let outermostInstance: string | undefined
  for (let at = parents.get(id); at && doc.nodes[at]; at = parents.get(at)) {
    const node = doc.nodes[at]
    if (node.component) return at
    if (node.instance) outermostInstance = at
  }
  return outermostInstance
}

/** Nearest enclosing component/instance for the canvas Back to Parent control:
 * a component source child returns to its source, an instance child returns to
 * its containing component instance. */
export function parentComponentId(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc)): string | undefined {
  for (let at = parents.get(id); at && doc.nodes[at]; at = parents.get(at)) {
    const node = doc.nodes[at]
    if (node.instance || node.component) return at
  }
  return undefined
}
