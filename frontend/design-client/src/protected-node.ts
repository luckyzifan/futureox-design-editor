import { projectedNode } from './immutable-document'
import { componentLibraryOwners } from './design-system'
import { isProtectedPage, protectedPageIds } from './fig-document'
import { allParents, type ParentMap } from './geometry'
import type { DesignDocument } from './model'

export type ProtectedNodeScope = {
  parents: ParentMap
  protectedPages: ReadonlySet<string>
  libraryOwned: ReadonlyMap<string, string> | undefined
}

export function createProtectedNodeScope(
  doc: DesignDocument,
  parents: ParentMap = allParents(doc),
): ProtectedNodeScope {
  return {
    parents,
    protectedPages: protectedPageIds(doc),
    libraryOwned: doc.designSystem ? componentLibraryOwners(doc.designSystem) : undefined,
  }
}

/** Returns `'library'` when `nodeId` (or an ancestor) belongs to a read-only
 * external component library, `'page'` when it resides on a protected page
 * (external library page, Figma internal hidden page, or Sketch auxiliary page),
 * `'cycle'` on cyclic ancestry, or `null` when editable. */
export function protectedNodeReason(
  doc: DesignDocument,
  nodeId: string,
  scope: ProtectedNodeScope = createProtectedNodeScope(doc),
): 'library' | 'page' | 'cycle' | null {
  let current: string | undefined = nodeId
  const seen = new Set<string>()
  while (current && projectedNode(doc, current)) {
    if (seen.has(current)) return 'cycle'
    seen.add(current)
    if (scope.libraryOwned?.has(current)) return 'library'
    current = scope.parents.get(current)
  }
  if (current && scope.protectedPages.has(current)) return 'page'
  return null
}

export { isProtectedPage, protectedPageIds }
