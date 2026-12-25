import { allParents } from './geometry'
import { container, type DesignDocument } from './model'

/** Capture each root's same-document parent before Cut removes it. Internal
 * clipboard metadata only; serialized packets never carry container authority. */
export function captureClipboardSourceParents(document: DesignDocument, roots: readonly string[]): Record<string, string> | undefined {
  const parents = allParents(document)
  const result: Record<string, string> = {}
  let found = false
  for (const id of roots) {
    const parent = parents.get(id)
    if (!parent) continue
    result[id] = parent
    found = true
  }
  return found ? result : undefined
}

function owningPage(document: DesignDocument, parents: ReadonlyMap<string, string>, id: string): string | undefined {
  let current: string | undefined = id
  const seen = new Set<string>()
  while (current && !seen.has(current)) {
    seen.add(current)
    if (document.pages.some(page => page.id === current)) return current
    current = parents.get(current)
  }
  return undefined
}

function restorableParent(document: DesignDocument, parents: ReadonlyMap<string, string>, parentId: string, activePage: string): boolean {
  if (parentId === activePage) return false
  const parent = document.nodes[parentId]
  if (!parent || !container(parent) || owningPage(document, parents, parentId) !== activePage) return false
  for (let at: string | undefined = parentId; at && document.nodes[at]; at = parents.get(at)) {
    const node = document.nodes[at]
    if (node.locked || node.instance || node.instanceOrigin) return false
  }
  return true
}

/** Single shared cut parent for pasteToSelection's selected-container path.
 * Different parents fall through to pasteUnderSourceParents' per-root plan. */
export function restoreCutParentId(
  cutParents: Readonly<Record<string, string>> | undefined,
  roots: readonly string[],
  document: DesignDocument,
  parents: ReadonlyMap<string, string>,
  activePage: string,
): string | undefined {
  if (!cutParents || !roots.length) return undefined
  const parentId = cutParents[roots[0]]
  if (!parentId || !roots.every(id => cutParents[id] === parentId)) return undefined
  return restorableParent(document, parents, parentId, activePage) ? parentId : undefined
}

/** True when Cut stored at least one live non-page source parent on this page,
 * so viewport centering must not steal the paste back to its original parent. */
export function hasRestorableCutParent(
  cutParents: Readonly<Record<string, string>> | undefined,
  roots: readonly string[],
  document: DesignDocument,
  activePage: string,
): boolean {
  if (!cutParents || !roots.length) return false
  const parents = allParents(document)
  return roots.some(id => {
    const parentId = cutParents[id]
    return !!parentId && restorableParent(document, parents, parentId, activePage)
  })
}
