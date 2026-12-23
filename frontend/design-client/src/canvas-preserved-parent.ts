import { inverse, multiply, worldMatrix, type ParentMap } from './geometry'
import { identity, type DesignDocument } from './model'
import { cloneValue, produceDraft } from './draft'

/** Space held at release cancels any temporary preview reparenting. Restore
 * the transaction's authored parents and sibling order while keeping the
 * layer's current world pose, mask semantics, constraints and sizing. */
export function restorePreservedMoveParents(source: DesignDocument, roots: string[], originalDoc: DesignDocument,
  originalParents: ParentMap, current: ParentMap): DesignDocument {
  const misplaced = roots.filter(id => {
    const node = source.nodes[id]
    const parent = originalParents.get(id)
    return !!node && !!originalDoc.nodes[id] && parent !== undefined &&
      current.get(id) !== parent && (!!source.nodes[parent] || source.pages.some(page => page.id === parent))
  })
  if (!misplaced.length) return source
  const worlds = new Map(misplaced.map(id => [id, worldMatrix(source, id, current)]))
  const parentWorlds = new Map<string, ReturnType<typeof identity>>()
  for (const id of misplaced) {
    const parent = originalParents.get(id)!
    if (source.nodes[parent] && !parentWorlds.has(parent)) parentWorlds.set(parent, worldMatrix(source, parent, current))
  }
  return produceDraft(source, draft => {
    for (const id of misplaced) {
      const parent = current.get(id)!
      const list = draft.nodes[parent]?.children ?? draft.pages.find(page => page.id === parent)?.children
      if (!list) continue
      const at = list.indexOf(id)
      if (at >= 0) list.splice(at, 1)
    }
    const byParent = new Map<string, string[]>()
    for (const id of misplaced) {
      const parent = originalParents.get(id)!
      const list = byParent.get(parent) ?? []
      list.push(id)
      byParent.set(parent, list)
    }
    for (const [parentId, ids] of byParent) {
      const list = draft.nodes[parentId]?.children ?? draft.pages.find(page => page.id === parentId)?.children
      if (!list) continue
      const order = originalDoc.nodes[parentId]?.children ?? originalDoc.pages.find(page => page.id === parentId)?.children ?? []
      const moving = new Set(ids)
      for (let index = 0; index < order.length; index++) {
        const id = order[index]
        if (!moving.has(id) || !draft.nodes[id] || list.includes(id)) continue
        const following = order.slice(index + 1).find(sibling => !moving.has(sibling) && list.includes(sibling))
        list.splice(following === undefined ? list.length : list.indexOf(following), 0, id)
      }
      for (const id of ids) if (draft.nodes[id] && !list.includes(id)) list.push(id)
    }
    for (const id of misplaced) {
      const node = draft.nodes[id]!, originalNode = originalDoc.nodes[id]!, parentId = originalParents.get(id)!
      const hasParent = !!draft.nodes[parentId]
      const parentWorld = hasParent ? parentWorlds.get(parentId) ?? worldMatrix(source, parentId, current) : identity()
      node.transform = hasParent ? multiply(inverse(parentWorld), worlds.get(id)!) : worlds.get(id)!
      node.mask = originalNode.mask
      if (originalNode.maskType === undefined) delete node.maskType
      else node.maskType = originalNode.maskType
      if (originalNode.maskChain === undefined) delete node.maskChain
      else node.maskChain = originalNode.maskChain
      if (originalNode.constraints && node.constraints) node.constraints = {
        ...node.constraints, referenceWidth: originalNode.constraints.referenceWidth, referenceHeight: originalNode.constraints.referenceHeight,
      }
      if (originalNode.sizing === undefined) delete node.sizing
      else node.sizing = cloneValue(originalNode.sizing)
      if (originalNode.repeat === undefined) delete node.repeat
      else node.repeat = cloneValue(originalNode.repeat)
    }
  })
}
