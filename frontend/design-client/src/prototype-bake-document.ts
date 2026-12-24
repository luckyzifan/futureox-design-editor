import { allParents } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { uid } from './model'

export function buildChangeToBakeDocument(settled: DesignDocument, beforeDoc: DesignDocument, rootId: string): { document: DesignDocument; fromRootId: string } | undefined {
  if (!settled.nodes[rootId] || !beforeDoc.nodes[rootId]) return undefined
  const parents = allParents(settled)
  let pageId = rootId
  while (parents.has(pageId)) pageId = parents.get(pageId)!
  const pageIndex = settled.pages.findIndex(p => p.id === pageId)
  if (pageIndex === -1) return undefined
  const nodes: Record<string, DesignNode> = { ...settled.nodes }
  const cloneSubtree = (id: string): string => {
    const src = beforeDoc.nodes[id]
    const freshId = uid()
    const copy: DesignNode = {
      ...structuredClone(src),
      id: freshId,
      children: src.children.filter(child => !!beforeDoc.nodes[child]).map(cloneSubtree),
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
  return { document: { ...settled, nodes, pages }, fromRootId }
}

