import { allParents } from './geometry'
import { uid, type DesignDocument, type DesignNode } from './model'

const BAKE_UNNAMED_PREFIX = '__fd_bake_id:'

export function buildChangeToBakeDocument(
  settled: DesignDocument,
  beforeDoc: DesignDocument,
  rootId: string,
): { document: DesignDocument; fromRootId: string; syntheticNameIds: string[] } | undefined {
  if (!settled.nodes[rootId] || !beforeDoc.nodes[rootId]) return undefined
  const parents = allParents(settled)
  let pageId = rootId
  while (parents.has(pageId)) {
    const parent = parents.get(pageId)
    if (!parent) break
    pageId = parent
  }
  const pageIndex = settled.pages.findIndex(p => p.id === pageId)
  if (pageIndex === -1) return undefined
  const nodes: Record<string, DesignNode> = { ...settled.nodes }
  const syntheticNameIds: string[] = []
  const cloneSubtree = (id: string): string => {
    const src = beforeDoc.nodes[id]
    const freshId = uid()
    const copy: DesignNode = {
      ...structuredClone(src),
      id: freshId,
      children: src.children.filter(child => !!beforeDoc.nodes[child]).map(cloneSubtree),
    }
    // `PlanTree::merge_new_side` skips unnamed layers when IDs differ. Since
    // cloning beforeDoc into the same document must assign fresh UUIDs, pair
    // unnamed static layers that share the same original ID and kind across
    // beforeDoc and settled so they stay matched instead of crossfading.
    const settledMatch = id !== rootId ? nodes[id] : undefined
    if (!copy.name && settledMatch && !settledMatch.name && settledMatch.kind === copy.kind) {
      const syntheticName = `${BAKE_UNNAMED_PREFIX}${id}`
      copy.name = syntheticName
      nodes[id] = { ...settledMatch, name: syntheticName }
      syntheticNameIds.push(id)
    }
    delete copy.instance
    delete copy.instanceOrigin
    delete copy.component
    delete copy.componentSet
    delete copy.componentKey
    delete copy.layout
    if (copy.kind !== 'text' && copy.sizing) {
      if (copy.sizing.width === 'hug') copy.sizing.width = 'fixed'
      if (copy.sizing.height === 'hug') copy.sizing.height = 'fixed'
    }
    delete copy.devStatus
    nodes[freshId] = copy
    return freshId
  }
  const fromRootId = cloneSubtree(rootId)
  nodes[fromRootId] = { ...nodes[fromRootId], visible: false }
  const pages = settled.pages.map((p, idx) => idx === pageIndex ? { ...p, children: [...p.children, fromRootId] } : p)
  return { document: { ...settled, nodes, pages }, fromRootId, syntheticNameIds }
}

/** Restore empty names on sampled transient Smart Animate documents after
 * `buildChangeToBakeDocument` paired unnamed static layers. */
export function restoreChangeToBakeSyntheticNames(
  doc: DesignDocument,
  syntheticNameIds: readonly string[] | undefined,
): DesignDocument {
  if (!syntheticNameIds?.length) return doc
  let nodes: Record<string, DesignNode> | undefined
  for (const id of syntheticNameIds) {
    const node = doc.nodes[id]
    if (!node || !node.name.startsWith(BAKE_UNNAMED_PREFIX)) continue
    if (!nodes) nodes = { ...doc.nodes }
    nodes[id] = { ...node, name: '' }
  }
  return nodes ? { ...doc, nodes } : doc
}
