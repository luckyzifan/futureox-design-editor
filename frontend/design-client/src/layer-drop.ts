import { allParents, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { layerFlowOrder, usesFigmaLayerFlow } from './layer-order'
import { container, type DesignDocument } from './model'
import { assertStructuralParent, indexSelection, SelectionCommandError } from './commands/selection-command'

export type LayerDropPosition = 'above' | 'inside' | 'first-child' | 'below'

/** Selection order is click order; hierarchy moves must preserve painter order. */
export function orderedLayerRoots(doc: DesignDocument, page: string, selected: readonly string[]) {
  const ids = new Set(selected), result: string[] = []
  const visit = (id: string) => {
    if (ids.has(id)) result.push(id)
    for (const child of doc.nodes[id]?.children || []) visit(child)
  }
  doc.pages.find(p => p.id === page)?.children.forEach(visit)
  return result
}

export function layerDropPosition(isContainer: boolean, fraction: number, expanded = false): LayerDropPosition {
  // An expanded container draws its children right under the header row, so the
  // lower edge means "above the first child", not "below the whole container".
  if (isContainer && expanded && fraction > .7) return 'first-child'
  return isContainer && fraction >= .3 && fraction <= .7 ? 'inside' : fraction < .5 ? 'above' : 'below'
}

/** Validate the explicit selection before dropping any locked or derived
 * member. Move the whole selection, or leave it unmodified. */
export function pageMoveRoots(doc: DesignDocument, page: string, selected: readonly string[], parents: ParentMap, ordered = false) {
  try {
    const index = indexSelection(doc, selected, ordered, parents)
    if (index.pageId !== page || !index.ids.length) return
    for (const id of new Set(selected)) {
      if (doc.nodes[id].instanceOrigin) return
      assertStructuralParent(doc, parents.get(id)!, parents)
    }
    return index.ids
  } catch (error) {
    if (!(error instanceof SelectionCommandError)) throw error
    return
  }
}

/** Freeform rows run front-to-back. Auto-layout rows run in flow order.
 * `before` is the storage sibling the drop is inserted ahead of. */
export function layerDropPlan(doc: DesignDocument, page: string, dragged: readonly string[], target: string | null,
  position: LayerDropPosition, parents?: ParentMap, figmaFlow = usesFigmaLayerFlow(doc)): { parent: string; before?: string } | undefined {
  if (!dragged.length) return
  parents ??= allParents(doc)
  // A locked layer, or a layer inside a locked parent, cannot be reparented.
  // Hide the drop line instead of accepting a drop the editor will discard.
  if (dragged.some(id => doc.nodes[id] && isEffectivelyLocked(doc, id, parents))) return
  const selected = new Set(dragged)
  if (target && (!doc.nodes[target] || selected.has(target))) return
  const parent = target ? position === 'inside' || position === 'first-child' ? target : parents.get(target) : page
  if (!parent || (doc.nodes[parent] ? !container(doc.nodes[parent]) : parent !== page)) return
  for (let id: string | undefined = parent; id; id = parents.get(id))
    if (selected.has(id) || doc.nodes[id]?.locked) return
  const currentChildren = doc.nodes[parent]?.children || doc.pages.find(p => p.id === parent)?.children || []
  const siblings = currentChildren.filter(id => !selected.has(id))
  const flow = layerFlowOrder(doc.nodes[parent], figmaFlow)
  let before: string | undefined
  if (!target) {
    before = flow ? undefined : siblings[0]
  } else if (position === 'first-child') {
    // The gap under an expanded container's header is its visual top: append
    // storage (painter order shows the last child first) or lead the flow.
    before = flow ? siblings[0] : undefined
  } else if (position !== 'inside') {
    const at = siblings.indexOf(target)
    if (at < 0) return
    const next = siblings[at + 1]
    before = position === 'above' ? (flow ? target : next) : (flow ? next : target)
  }
  if (dragged.every(id => parents.get(id) === parent)) {
    const after = [...siblings]
    const insertAt = before ? after.indexOf(before) : -1
    after.splice(insertAt < 0 ? after.length : insertAt, 0, ...dragged)
    if (after.length === currentChildren.length && after.every((id, index) => id === currentChildren[index])) return
  }
  return before === undefined ? { parent } : { parent, before }
}
