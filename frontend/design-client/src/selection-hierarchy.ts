import { displayedLayerChildren, layerFlowOrder } from './layer-order'
import { allParents, type ParentMap } from './geometry'
import { projectedNode } from './immutable-document'
import type { DesignDocument, DesignNode } from './model'

const boundary = (node: DesignNode) => node.kind === 'frame' || node.kind === 'section' || node.kind === 'group' ||
  !!node.booleanOperation || !!node.component || !!node.instance || !!node.componentSet

/** Marquee stays in the entered hierarchy shared by the current selection. */
export function marqueeScope(document: DesignDocument, page: string, selection: readonly string[],
  parents: ParentMap = allParents(document), allowInactive = false): string {
  const pathFor = (id: string) => allowInactive
    ? structuralPath(document, page, id, parents)
    : interactivePath(document, page, id, false, parents)
  const paths = selection.map(id => pathFor(id).slice(0, -1)).filter(path => path.length)
  if (!paths.length || paths.length !== selection.length) return page
  let shared = page
  for (let i = 0; i < paths[0].length; i++) {
    const id = paths[0][i]
    if (!paths.every(path => path[i] === id)) break
    if (boundary(projectedNode(document, id))) shared = id
  }
  return shared
}

/** A page-local path, including the node, with inherited visibility/lock checks. */
export function interactivePath(document: DesignDocument, page: string, id: string,
  allowLocked = false, parents: ParentMap = allParents(document)): string[] {
  const path: string[] = [], seen = new Set<string>()
  let at: string | undefined = id
  while (at && at !== page) {
    const node = projectedNode(document, at)
    if (!node || !node.visible || (!allowLocked && node.locked) || seen.has(at)) return []
    seen.add(at); path.unshift(at); at = parents.get(at)
  }
  return at === page ? path : []
}

/** The authored path, including hidden and locked layers. Selection scopes in
 * the layer list stay on a locked/hidden child's container even though that
 * child cannot be picked on canvas. */
export function structuralPath(document: DesignDocument, page: string, id: string,
  parents: ParentMap = allParents(document)): string[] {
  const path: string[] = [], seen = new Set<string>()
  let at: string | undefined = id
  while (at && at !== page) {
    if (!projectedNode(document, at) || seen.has(at)) return []
    seen.add(at); path.unshift(at); at = parents.get(at)
  }
  return at === page ? path : []
}

/** Mac Figma: frames and sections pass clicks through to child paint, and an
 * empty frame interior selects the frame. Groups and boolean groups take the
 * click until a descendant is the selection (entered). Components and
 * instances do the same. Command/Ctrl skips this and returns the leaf, and
 * repeating it does not walk back out. */
function clickBarrier(node: DesignNode, depth: number): boolean {
  if (node.component || node.instance || node.componentSet) return true
  // Only a page-level frame/section passes the click to its direct child
  // paint. A frame nested inside another container behaves like a group until
  // it is entered, so the first click selects that nested frame itself.
  if (node.kind === 'frame' || node.kind === 'section') return depth > 0
  return node.kind === 'group' || !!node.booleanOperation
}
export function shallowSelectionHit(document: DesignDocument, selection: readonly string[],
  hit: string, path: readonly string[], parents: ParentMap = allParents(document)): string {
  const entered = new Set<string>()
  // A marquee selection makes includes() quadratic in the selection size.
  const selected = new Set(selection)
  for (const id of selection) {
    const node = projectedNode(document, id)
    // A selected nested frame/section is entered: its children take the next
    // click. Groups, components and instances still keep their boundary.
    if (node && (node.kind === 'frame' || node.kind === 'section') &&
        !node.component && !node.instance && !node.componentSet) entered.add(id)
    const ancestors: string[] = []
    let at = parents.get(id)
    while (at && projectedNode(document, at)) { ancestors.push(at); at = parents.get(at) }
    if (!ancestors.some(parent => selected.has(parent))) ancestors.forEach(parent => entered.add(parent))
  }
  return path.find((id, depth) => clickBarrier(projectedNode(document, id), depth) && !entered.has(id)) || hit
}

function plainGroupTarget(node: DesignNode | undefined): boolean {
  return !!node && node.kind === 'group' &&
    !node.component && !node.instance && !node.componentSet && !node.booleanOperation
}
function nextAfterPlainGroups(document: DesignDocument, chain: readonly string[], startIndex: number): string {
  let next = startIndex + 1
  while (next < chain.length - 1 && plainGroupTarget(projectedNode(document, chain[next]))) {
    next++
  }
  return chain[Math.min(next, chain.length - 1)]
}
export function deeperSelectionHit(document: DesignDocument, selection: readonly string[],
  hit: string, path: readonly string[], parents?: ParentMap, skipGroupLevels = false): string {
  const chain = path.filter(id => id === hit || boundary(projectedNode(document, id)))
  const selected = chain.findIndex(id => selection.includes(id))
  if (selected >= 0) {
    const chosen = projectedNode(document, chain[selected])
    if (skipGroupLevels && chosen) {
      if (chosen.instance || chosen.instanceOrigin) return chain[selected]
      if (plainGroupTarget(chosen)) return nextAfterPlainGroups(document, chain, selected)
    }
    return chain[Math.min(selected + 1, chain.length - 1)]
  }
  const shallow = shallowSelectionHit(document, selection, hit, path, parents)
  const shallowNode = projectedNode(document, shallow)
  if (skipGroupLevels && shallowNode) {
    if (shallowNode.instance || shallowNode.instanceOrigin) return shallow
    if (plainGroupTarget(shallowNode)) {
      const shallowAt = chain.indexOf(shallow)
      return shallowAt >= 0 ? nextAfterPlainGroups(document, chain, shallowAt) : hit
    }
  }
  if (shallow === hit) return hit
  const at = path.indexOf(shallow)
  return at >= 0 && at + 1 < path.length ? path[at + 1] : shallow
}

function ancestorIds(document: DesignDocument, page: string, id: string, parents: ParentMap): string[] {
  const chain: string[] = []
  const seen = new Set<string>()
  let at = parents.get(id)
  while (at && at !== page && !seen.has(at)) {
    if (!projectedNode(document, at)) return chain
    seen.add(at)
    chain.push(at)
    at = parents.get(at)
  }
  return chain
}

/** When independent scopes reach a parent and its descendant, keep the
 * deeper selection. A parent would capture edits intended for its child. */
export function excludeSelectionAncestors(document: DesignDocument, page: string, ids: readonly string[],
  parents: ParentMap = allParents(document)): string[] {
  const ancestors = new Set(ids.flatMap(id => ancestorIds(document, page, id, parents)))
  return [...new Set(ids)].filter(id => !ancestors.has(id))
}

/** Ancestors and descendants of a layer. A Figma selection never keeps a
 * container and one of its own descendants together; a new click on either
 * side replaces the conflicting side instead of unioning both. */
export function selectionFamilyIds(document: DesignDocument, id: string,
  parents: ParentMap = allParents(document)): Set<string> {
  const related = new Set<string>()
  let at = parents.get(id)
  while (at && projectedNode(document, at)) { related.add(at); at = parents.get(at) }
  const stack = [id]
  while (stack.length) {
    const current = stack.pop()!
    for (const child of projectedNode(document, current)?.children ?? []) {
      related.add(child)
      stack.push(child)
    }
  }
  related.delete(id)
  return related
}

function inLayerOrder(document: DesignDocument, id: string): boolean {
  const node = projectedNode(document, id)
  return !!node?.visible && !node.locked
}

function sketchSiblingSelection(document: DesignDocument, page: string, roots: readonly string[],
  parents: ParentMap, forward: boolean): string[] | null {
  const selected = new Set(roots)
  const targets = new Map<string, string>()
  const pageChildren = document.pages.find(item => item.id === page)?.children ?? []
  const parentSet = new Set<string>()
  for (const id of roots) {
    const parent = parents.get(id)
    if (parent) parentSet.add(parent)
  }
  let moved = false
  for (const parent of parentSet) {
    const parentNode = projectedNode(document, parent)
    const children = parent === page ? pageChildren : parentNode.children
    const order = forward !== layerFlowOrder(parentNode, true) ? children : [...children].reverse()
    const eligible = order.filter(id => inLayerOrder(document, id))
    if (!eligible.length) continue
    // Tab visits the previous layer in paint order. When the whole level is
    // selected, Sketch restarts with one layer at the far edge.
    let next = eligible[eligible.length - 1]
    const allSelected = eligible.every(id => selected.has(id))
    for (const id of order) {
      if (selected.has(id)) {
        if (next !== id) moved = true
        targets.set(id, next)
      }
      if (!allSelected && inLayerOrder(document, id)) next = id
    }
  }
  const nextIds: string[] = []
  for (const id of roots) {
    const target = targets.get(id)
    if (target) nextIds.push(target)
  }
  const result = excludeSelectionAncestors(document, page, nextIds, parents)
  if (!result.length) return null
  if (!moved && result.length === roots.length && result.every((id, index) => id === roots[index])) return null
  return result
}

/** Sketch selects the next Layer List row after a delete, including a locked
 * or hidden neighbor. The last row falls back to the previous sibling.
 * https://www.sketch.com/docs/designing/layer-basics/grouping-layers/ */
export function sketchDeleteSuccessor(document: DesignDocument, page: string, deletedIds: readonly string[],
  parents: ParentMap = allParents(document)): string[] {
  const removing = new Set(deletedIds.filter(id => projectedNode(document, id)))
  for (const id of [...removing]) {
    let at = parents.get(id)
    const seen = new Set<string>()
    while (at && at !== page && !seen.has(at)) {
      if (removing.has(at)) { removing.delete(id); break }
      seen.add(at)
      at = parents.get(at)
    }
  }
  if (!removing.size) return []
  const chosen: string[] = []
  const seenParents = new Set<string>()
  for (const id of deletedIds) {
    if (!removing.has(id)) continue
    const parent = parents.get(id)
    if (!parent || seenParents.has(parent)) continue
    seenParents.add(parent)
    const owner = projectedNode(document, parent)
    const stored = owner ? owner.children : document.pages.find(item => item.id === parent)?.children
    if (!stored) continue
    // Layers always passes visual flow, so a freeform group is front-to-back.
    const order = displayedLayerChildren(owner, stored, true)
    let last = -1
    for (let index = 0; index < order.length; index++) if (removing.has(order[index])) last = index
    if (last < 0) continue
    const keep = (candidate: string) => !!projectedNode(document, candidate) && !removing.has(candidate)
    let next: string | undefined
    for (let index = last + 1; index < order.length; index++) if (keep(order[index])) { next = order[index]; break }
    if (!next) for (let index = last - 1; index >= 0; index--) if (keep(order[index])) { next = order[index]; break }
    if (next) chosen.push(next)
    else if (owner && parent !== page && owner.kind !== 'group' && !removing.has(parent)) chosen.push(parent)
  }
  return excludeSelectionAncestors(document, page, chosen, parents)
}

/** Sketch 2026.4.2 (#5047): when canvas focus is on a single child inside a
 * top-level plain group, unmodified Escape clears the selection instead of
 * walking back to the parent group. Nested groups, frames, components, boolean
 * groups, and multi-selection keep selectParent behavior. */
export function sketchCanvasEscapeClearsSelection(
  document: DesignDocument,
  page: string,
  selection: readonly string[],
  parents: ParentMap = allParents(document),
): boolean {
  if (selection.length !== 1) return false
  const parentId = parents.get(selection[0])
  if (!parentId || parentId === page || parents.get(parentId) !== page) return false
  const parent = projectedNode(document, parentId)
  return !!parent && parent.kind === 'group' && !parent.component && !parent.instance && !parent.componentSet && !parent.booleanOperation
}

export function navigateSelection(document: DesignDocument, page: string, selection: readonly string[],
  action: 'children' | 'parent' | 'next' | 'previous', parents: ParentMap = allParents(document), sketch = false): string[] | null {
  const sketchSiblings = sketch && (action === 'next' || action === 'previous')
  // Canvas hits. Hidden and locked layers, and anything under them, stay out.
  const canvasEligible = (id: string) => interactivePath(document, page, id, false, parents).length > 0
  if ((sketchSiblings || action === 'next' || action === 'previous') && !selection.length) {
    const children = document.pages.find(item => item.id === page)?.children ?? []
    // Sketch starts at the storage edge; Figma starts at the first row the
    // layer list paints, which follows layout flow and front-to-back order.
    const order = (sketch ? children : displayedLayerChildren(undefined, children, true)).filter(canvasEligible)
    const edge = action === 'next' ? order[0] : order.at(-1)
    return edge && (sketch || projectedNode(document, edge)) ? [edge] : null
  }
  // Shift+Return may start from a hidden or locked layer selected in the tree.
  // A hidden or locked ancestor still blocks the climb.
  const canClimb = (id: string) => {
    if (!projectedNode(document, id)) return false
    const seen = new Set<string>()
    let at = parents.get(id)
    while (at && at !== page) {
      const parent = projectedNode(document, at)
      if (!parent || !parent.visible || parent.locked || seen.has(at)) return false
      seen.add(at)
      at = parents.get(at)
    }
    return at === page
  }
  const selected = new Set(selection)
  const roots = [...selected].filter(id =>
    canClimb(id) &&
    !ancestorIds(document, page, id, parents).some(parent => selected.has(parent)))
  if (!roots.length) return null
  if (sketchSiblings) return sketchSiblingSelection(document, page, roots, parents, action === 'next')
  if (action === 'next' || action === 'previous') {
    // Several selected siblings collapse to one layer at the leading edge in
    // the travel direction; later Tab/Shift+Tab presses step individually.
    const byParent = new Map<string, string[]>()
    for (const id of roots) {
      const parent = parents.get(id) || ''
      const group = byParent.get(parent)
      if (group) group.push(id)
      else byParent.set(parent, [id])
    }
    const handled = new Set<string>()
    let consumed = false
    const result: string[] = []
    const step = action === 'next' ? 1 : -1
    const stepFromRow = (displayed: readonly string[], startIndex: number): string | undefined => {
      if (startIndex < 0 || !displayed.length) return undefined
      for (let offset = 1; offset < displayed.length; offset++) {
        const candidate = displayed[(startIndex + offset * step + displayed.length) % displayed.length]
        if (canvasEligible(candidate)) return candidate
      }
      return undefined
    }
    for (const id of roots) {
      const parent = parents.get(id)
      const key = parent || ''
      if (handled.has(key)) continue
      handled.add(key)
      const group = byParent.get(key) || [id]
      const parentNode = projectedNode(document, key)
      const stored = parentNode?.children ||
        document.pages.find(value => value.id === key)?.children || []
      // Tab follows the layer list: layout flow when the container has it,
      // otherwise front-to-back storage.
      const displayed = displayedLayerChildren(parentNode, stored, true)
      const siblings = displayed.filter(canvasEligible)
      if (group.length > 1) {
        const positions = new Map(siblings.map((sibling, index) => [sibling, index]))
        let at = -1
        for (const root of group) {
          const position = positions.get(root)
          if (position === undefined) continue
          if (at < 0 || (action === 'next' ? position < at : position > at)) at = position
        }
        if (at >= 0) {
          consumed = true
          result.push(siblings[at])
          continue
        }
        if (siblings.length > 0) {
          const displayedPos = new Map(displayed.map((entry, index) => [entry, index]))
          let rawAt = -1
          for (const root of group) {
            const position = displayedPos.get(root)
            if (position === undefined) continue
            if (rawAt < 0 || (action === 'next' ? position < rawAt : position > rawAt)) rawAt = position
          }
          const target = stepFromRow(displayed, rawAt)
          if (target) {
            consumed = true
            result.push(target)
            continue
          }
        }
        for (const root of group) result.push(root)
        continue
      }
      const at = siblings.indexOf(id)
      if (at >= 0) {
        if (siblings.length < 2) { result.push(id); continue }
        consumed = true
        result.push(siblings[(at + step + siblings.length) % siblings.length])
        continue
      }
      const target = siblings.length > 0 ? stepFromRow(displayed, displayed.indexOf(id)) : undefined
      if (!target) { result.push(id); continue }
      consumed = true
      result.push(target)
    }
    return consumed ? [...new Set(result)] : null
  }
  let consumed = false
  const result = roots.flatMap(id => {
    if (action === 'children') {
      const target = projectedNode(document, id)
      if (sketch && (target.instance || target.instanceOrigin)) return [id]
      // Follow layer-tree visual order: Auto Layout / Stack uses flow order,
      // while freeform containers list children front to back.
      const children = displayedLayerChildren(target, target.children, true).filter(child =>
        !!projectedNode(document, child) && parents.get(child) === id)
      if (children.length) { consumed = true; return children }
      return [id]
    }
    const parent = parents.get(id)
    if (parent && canvasEligible(parent)) { consumed = true; return [parent] }
    return [id]
  })
  return consumed ? [...new Set(result)] : null
}
