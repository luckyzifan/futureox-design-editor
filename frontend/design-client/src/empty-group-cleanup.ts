import type { DesignDocument } from './model'

/** Remove ordinary Figma groups that lost their last child, cascading through
 * emptied ancestor groups. Frames, sections and components remain valid empty. */
export function pruneEmptyGroups(doc: DesignDocument, parents: ReadonlyMap<string, string>, candidates: Iterable<string | undefined>) {
  const rawMetadata = doc.designSystem?.sketchContainers?.nodeMetadata
  const nodeMetadata = rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)
    ? rawMetadata as Record<string, unknown> : undefined
  for (const candidate of candidates) {
    let current: string | undefined = candidate
    while (current) {
      const group = doc.nodes[current]
      if (!group || group.kind !== 'group' || group.children.length !== 0) break
      const owner = parents.get(current)
      delete doc.nodes[current]
      if (nodeMetadata && current in nodeMetadata) delete nodeMetadata[current]
      const ownerList = owner ? doc.nodes[owner]?.children || doc.pages.find(page => page.id === owner)?.children : undefined
      const at = ownerList ? ownerList.indexOf(current) : -1
      if (ownerList && at >= 0) ownerList.splice(at, 1)
      current = owner
    }
  }
}
