import { allParents, type ParentMap } from './geometry'
import { projectedNode } from './immutable-document'
import { isEffectivelyLocked } from './layer-lock'
import { displayedLayerChildren, layerFlowOrder, usesFigmaLayerFlow } from './layer-order'
import { container, type DesignDocument, type DesignNode } from './model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { assertStructuralParent, indexSelection, SelectionCommandError } from './commands/selection-command'
import { prepareBooleanCreate } from './commands/boolean-command'
import { isSketchHotspot } from './sketch-hotspot'

export type LayerDropPosition = 'above' | 'inside' | 'first-child' | 'below'

/** Selection order is click order; hierarchy moves must preserve painter order. */
export function orderedLayerRoots(doc: DesignDocument, page: string, selected: readonly string[]) {
  const ids = new Set(selected), result: string[] = []
  const visit = (id: string) => {
    if (ids.has(id)) result.push(id)
    for (const child of projectedNode(doc, id)?.children || []) visit(child)
  }
  doc.pages.find(p => p.id === page)?.children.forEach(visit)
  return result
}

/** Order dragged layer roots for insertion into `targetParentId` so their
 * top-to-bottom visual order in the layer tree is preserved across free
 * containers (`layerFlowOrder = false`) and auto-layout containers (`true`) (#4982). */
export function orderedLayerRootsForTarget(
  doc: DesignDocument,
  page: string,
  selected: readonly string[],
  targetParentId: string,
  figmaFlow: boolean,
): string[] {
  const ids = new Set(selected), visual: string[] = []
  const visit = (id: string) => {
    if (ids.has(id)) visual.push(id)
    const n = projectedNode(doc, id)
    if (!n) return
    for (const child of displayedLayerChildren(n, n.children, figmaFlow)) visit(child)
  }
  const pageNode = doc.pages.find(p => p.id === page)
  if (pageNode) {
    for (const rootId of displayedLayerChildren(undefined, pageNode.children, figmaFlow)) visit(rootId)
  }
  const targetNode = projectedNode(doc, targetParentId)
  return layerFlowOrder(targetNode, figmaFlow) ? visual : visual.reverse()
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
  if (isProtectedPage(doc, page)) return
  try {
    const index = indexSelection(doc, selected, ordered, parents)
    if (index.pageId !== page || !index.ids.length) return
    const scope = createProtectedNodeScope(doc, parents)
    for (const id of new Set(selected)) {
      if (projectedNode(doc, id).instanceOrigin) return
      if (protectedNodeReason(doc, id, scope) !== null) return
      assertStructuralParent(doc, parents.get(id)!, parents)
    }
    return index.ids
  } catch (error) {
    if (!(error instanceof SelectionCommandError)) throw error
    return
  }
}

function subtreeNodes(doc: DesignDocument, roots: readonly string[], stopAtComponent = false): DesignNode[] {
  const result: DesignNode[] = []
  const stack = [...roots]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const node = projectedNode(doc, id)
    if (!node) continue
    result.push(node)
    if (!stopAtComponent || !node.component) for (const child of node.children) stack.push(child)
  }
  return result
}

function referencesComponent(doc: DesignDocument, componentId: string, targets: ReadonlySet<string>): boolean {
  const stack = [componentId]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()!
    if (targets.has(id)) return true
    if (seen.has(id)) continue
    seen.add(id)
    const comp = projectedNode(doc, id)
    if (!comp) continue
    for (const node of subtreeNodes(doc, [id])) {
      if (node.instance?.componentId) stack.push(node.instance.componentId)
      for (const override of Object.values(node.instance?.overrides ?? {}))
        if (typeof override.swapComponent === 'string') stack.push(override.swapComponent)
    }
  }
  return false
}

/** Structural invariants shared by layer-tree drop targets and Editor.reparentMany. */
export function canReparentRoots(doc: DesignDocument, parent: string, roots: readonly string[], parents: ParentMap = allParents(doc)): boolean {
  if (!roots.length) return false
  const scope = createProtectedNodeScope(doc, parents)
  const rootNodes: DesignNode[] = []
  for (const id of roots) {
    const node = projectedNode(doc, id)
    if (!node || node.instanceOrigin) return false
    if (protectedNodeReason(doc, id, scope) !== null) return false
    const oldParent = parents.get(id)
    for (let at: string | undefined = oldParent; at; at = parents.get(at)) {
      const ancestor = projectedNode(doc, at)
      if (!ancestor) break
      if (ancestor.instance || ancestor.instanceOrigin) return false
    }
    rootNodes.push(node)
  }
  const target = projectedNode(doc, parent)
  if (!target) return doc.pages.some(p => p.id === parent) && !isProtectedPage(doc, parent)
  if (protectedNodeReason(doc, parent, scope) !== null) return false
  if (!container(target)) return false
  const enclosingComponents = new Set<string>()
  let enclosingComponentSet = false
  for (let at: string | undefined = parent; at; at = parents.get(at)) {
    const ancestor = projectedNode(doc, at)
    if (!ancestor) break
    if (ancestor.instance || ancestor.instanceOrigin) return false
    if (ancestor.component) enclosingComponents.add(at)
    if (ancestor.componentSet) enclosingComponentSet = true
  }
  const plainSection = (node: DesignNode) =>
    node.kind === 'section' && !node.component && !node.componentSet && !node.instance
  // Variant sets may organize their sources in ordinary nested sections;
  // component sets themselves and non-section targets still reject sections.
  if (rootNodes.some(node => node.kind === 'section') &&
      (target.kind !== 'section' ||
       (!!target.componentSet && rootNodes.some(node => !plainSection(node)))))
    return false
  if (target.componentSet && (!rootNodes.every(node => !!node.component || plainSection(node)) ||
      subtreeNodes(doc, roots, true).some(node => !node.component && !plainSection(node))))
    return false
  if (enclosingComponents.size || enclosingComponentSet) {
    for (const node of subtreeNodes(doc, roots)) {
      if (node.componentSet) return false
      if (enclosingComponents.size) {
        if (node.component) return false
        if (node.instance && referencesComponent(doc, node.instance.componentId, enclosingComponents)) return false
        for (const override of Object.values(node.instance?.overrides ?? {}))
          if (typeof override.swapComponent === 'string' && referencesComponent(doc, override.swapComponent, enclosingComponents)) return false
      }
    }
  }
  return true
}

/** Freeform rows run front-to-back. Auto-layout rows run in flow order.
 * `before` is the storage sibling the drop is inserted ahead of. */
export function layerDropPlan(doc: DesignDocument, page: string, dragged: readonly string[], target: string | null,
  position: LayerDropPosition, parents?: ParentMap, figmaFlow = usesFigmaLayerFlow(doc)): { parent: string; before?: string } | undefined {
  if (!dragged.length || isProtectedPage(doc, page)) return
  parents ??= allParents(doc)
  // A locked layer, or a layer inside a locked parent, cannot be reparented.
  // Hide the drop line instead of accepting a drop the editor will discard.
  if (dragged.some(id => projectedNode(doc, id) && isEffectivelyLocked(doc, id, parents))) return
  const selected = new Set(dragged)
  if (target && (!projectedNode(doc, target) || selected.has(target))) return
  const parent = target ? position === 'inside' || position === 'first-child' ? target : parents.get(target) : page
  const parentNode = parent ? projectedNode(doc, parent) : undefined
  if (!parent || (parentNode ? !container(parentNode) : parent !== page)) return
  for (let id: string | undefined = parent; id; id = parents.get(id))
    if (selected.has(id) || projectedNode(doc, id)?.locked) return
  if (!canReparentRoots(doc, parent, dragged, parents)) return
  const currentChildren = parentNode?.children || doc.pages.find(p => p.id === parent)?.children || []
  const siblings = currentChildren.filter(id => !selected.has(id))
  const flow = layerFlowOrder(parentNode, figmaFlow)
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

/** Sketch Layer List auto-Union: dragging shape/text/frame/instance operands
 * onto another compatible operand combines them as one live Union instead of
 * reparenting. Returns painter-ordered operand ids or undefined when the
 * selection is not admissible (locked, masked, different pages, etc.). */
export function sketchUnionDropOperands(
  doc: DesignDocument,
  page: string,
  dragged: readonly string[],
  target: string | null,
  parents: ParentMap = allParents(doc),
): string[] | undefined {
  if (!target || !dragged.length || isProtectedPage(doc, page)) return undefined
  const scope = createProtectedNodeScope(doc, parents)
  const targetNode = projectedNode(doc, target)
  if (!targetNode || targetNode.kind === 'section' || targetNode.kind === 'slice' || isSketchHotspot(doc, targetNode) || targetNode.component || targetNode.componentSet) return undefined
  const roots = [...new Set([...dragged, target])]
  if (roots.length < 2 || roots.length > 64) return undefined
  for (const id of roots) {
    const node = projectedNode(doc, id)
    if (!node || node.locked || node.mask || node.visible === false || isEffectivelyLocked(doc, id, parents) || protectedNodeReason(doc, id, scope) !== null) return undefined
    if (node.kind === 'section' || node.kind === 'slice' || isSketchHotspot(doc, node) || node.component || node.componentSet) return undefined
    if (node.kind === 'group' && !node.booleanOperation) return undefined
  }
  try {
    const plan = prepareBooleanCreate(doc, roots, { operation: 'union' }, { fresh: true }, 'existing-fill')
    if (new Set(plan.wrap.ids).size !== roots.length) return undefined
    const pageIds = new Set(plan.wrap.ids.map(id => {
      let at = id, parent = parents.get(at)
      while (parent && doc.nodes[parent]) { at = parent; parent = parents.get(at) }
      return parent
    }))
    if (pageIds.size !== 1 || !pageIds.has(page)) return undefined
    return plan.wrap.ids
  } catch (error) {
    if (error instanceof SelectionCommandError) return undefined
    throw error
  }
}
