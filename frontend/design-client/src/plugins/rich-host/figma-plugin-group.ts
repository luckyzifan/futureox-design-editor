import type { AutomationExtension } from '../../automation'
import { allParents, apply, bounds, boxPoints, multiply, tryInverse, unionBounds } from '../../geometry'
import { kernelBounds } from '../../kernel/picking'
import { applySelectionWrap, assertStructuralParent, assertUnlocked, configureSelectionWrapper, indexSelection, SelectionCommandError } from '../../commands/selection-command'
import { planContainerPlacement } from '../../commands/structure-plan'
import { CORE_SELECTION_PROFILE } from '../../commands/profiles'
import { identity, node as createNode, type Bounds, type DesignDocument, type DesignNode, type Kind, type Matrix } from '../../model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from '../../protected-node'
import { PluginApiError } from './errors'

type AutomationOp = { method: string; params?: Record<string, unknown> }
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'])
const UNSAFE_ID_RE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function isSafeParentId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 80 &&
    !FORBIDDEN_IDS.has(value) && !UNSAFE_ID_RE.test(value) && !hasLoneSurrogate(value)
}

function isSafeGroupId(value: unknown): value is string {
  return isSafeParentId(value) && !/\s/.test(value)
}

function activeLayout(n: DesignNode | undefined): boolean {
  return !!n?.layout && n.layout.mode !== 'none'
}

/**
 * Figma plugin `figma.group(nodes, parent, index)` extension that permits wrapping
 * top-level component masters, component sets, and instances into a temporary or
 * persistent group container (matching Figma's GroupNode contract while keeping
 * editor/MCP `node.group` structural parity unchanged).
 *
 * Strictly rejects instance-internal (`instanceOrigin`) nodes, locked nodes or
 * ancestors, instance/boolean/auto-layout parent containers, cross-page mixes,
 * and ancestor cycles.
 */
export const figmaPluginGroupExtension: AutomationExtension = {
  name: 'plugin.figma.group',
  description: 'Wrap plugin-selected nodes (including component/instance roots) into a group inside a target parent.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      ids: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'string', minLength: 1, maxLength: 80 } },
      parentId: { type: 'string', minLength: 1, maxLength: 80 },
      id: { type: 'string', minLength: 1, maxLength: 80 },
      index: { type: 'integer', minimum: 0 },
    },
    required: ['ids', 'parentId', 'id'],
    additionalProperties: false,
  },
  execute(doc: DesignDocument, params: Record<string, unknown>) {
    if (!Array.isArray(params.ids) || !params.ids.length || !params.ids.every(item => typeof item === 'string')) {
      throw new PluginApiError('invalid_value', 'ids must be a non-empty array of node ids')
    }
    const rawIds = params.ids as string[]
    if (!isSafeParentId(params.parentId)) {
      throw new PluginApiError('invalid_value', 'parentId is invalid')
    }
    const parentId = params.parentId
    if (!isSafeGroupId(params.id)) {
      throw new PluginApiError('invalid_value', 'group id is invalid')
    }
    const groupId = params.id
    let requestedIndex: number | undefined
    if (params.index !== undefined) {
      if (typeof params.index !== 'number' || !Number.isInteger(params.index) || params.index < 0) {
        throw new PluginApiError('invalid_value', 'index must be a non-negative integer')
      }
      requestedIndex = params.index
    }

    const parents = allParents(doc)
    const protectedScope = createProtectedNodeScope(doc, parents)
    const targetParentNode = Object.hasOwn(doc.nodes, parentId) ? doc.nodes[parentId] : undefined
    const targetPage = doc.pages.find(page => page.id === parentId)
    if (!targetParentNode && !targetPage) {
      throw new PluginApiError('not_found', 'Group parent does not exist')
    }
    if (targetPage && isProtectedPage(doc, targetPage.id)) {
      throw new PluginApiError('protected_page', 'Cannot group layers on a protected or read-only page')
    }
    if (targetParentNode) {
      const parentReason = protectedNodeReason(doc, parentId, protectedScope)
      if (parentReason === 'library' || parentReason === 'page') {
        throw new PluginApiError('protected_page', 'Cannot group layers inside a protected or read-only library layer')
      }
      if (parentReason === 'cycle') {
        throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
      }
    }
    for (const id of rawIds) {
      if (!Object.hasOwn(doc.nodes, id)) continue
      const reason = protectedNodeReason(doc, id, protectedScope)
      if (reason === 'library' || reason === 'page') {
        throw new PluginApiError('protected_page', 'Cannot group layers on a protected or read-only page')
      }
      if (reason === 'cycle') {
        throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
      }
    }
    const index = indexSelection(doc, rawIds, true, parents)
    if (isProtectedPage(doc, index.pageId)) {
      throw new PluginApiError('protected_page', 'Cannot group layers on a protected or read-only page')
    }
    if (targetParentNode) {
      assertUnlocked(doc, parentId, parents)
      assertStructuralParent(doc, parentId, parents)
      if (activeLayout(targetParentNode)) {
        throw new PluginApiError('unsupported_layout_topology', 'Grouping in auto-layout requires a layout-aware command')
      }
      if (targetParentNode.booleanOperation) {
        throw new PluginApiError('unsupported_layout_topology', 'Boolean containers require their dedicated structural operations')
      }
      if (!['frame', 'group', 'section'].includes(targetParentNode.kind)) {
        throw new PluginApiError('invalid_parent', 'Group parent cannot hold child layers')
      }
      for (let at: string | undefined = parentId; at && doc.nodes[at]; at = parents.get(at)) {
        const ancestor = doc.nodes[at]
        if (ancestor.componentSet) {
          throw new PluginApiError('instance_structure', 'Component sets only contain main components and nested sections')
        }
        if (ancestor.component || ancestor.instance || ancestor.instanceOrigin) break
      }
    }

    // Verify target parent is on the same page and not inside any grouped node.
    let targetOwner = parentId
    for (let next = parents.get(targetOwner); next; next = parents.get(targetOwner)) {
      if (index.ids.includes(targetOwner)) {
        throw new PluginApiError('invalid_parent', 'Cannot group a node into itself or its descendant')
      }
      targetOwner = next
    }
    if (targetOwner !== index.pageId) {
      throw new PluginApiError('different_pages', 'Selection commands require one page')
    }

    const sources: { id: string; parent: string }[] = []
    for (const id of index.ids) {
      const item = doc.nodes[id]
      if (!item) throw new PluginApiError('not_found', 'A selected node no longer exists')
      if (item.instanceOrigin) {
        throw new PluginApiError('instance_structure', 'Component and instance containers require their dedicated structural operations')
      }
      if (item.kind === 'section' && !item.componentSet) {
        throw new PluginApiError('invalid_parent', 'Sections must be on a page or inside another section')
      }
      const sourceParent = parents.get(id)
      if (!sourceParent) throw new PluginApiError('invalid_structure', 'Selection has no valid parent')
      sources.push({ id, parent: sourceParent })
      assertStructuralParent(doc, sourceParent, parents)
      if (activeLayout(doc.nodes[sourceParent])) {
        throw new PluginApiError('unsupported_layout_topology', 'Grouping in auto-layout requires a layout-aware command')
      }
      if (doc.nodes[sourceParent]?.booleanOperation) {
        throw new PluginApiError('unsupported_layout_topology', 'Boolean containers require their dedicated structural operations')
      }
    }

    const world = new Map<string, Matrix>()
    const visitingMatrix = new Set<string>()
    const matrixOf = (id: string): Matrix => {
      const hit = world.get(id)
      if (hit) return hit
      if (visitingMatrix.has(id)) {
        throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
      }
      const n = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined
      const parent = parents.get(id)
      visitingMatrix.add(id)
      try {
        const m = n ? multiply(parent ? matrixOf(parent) : identity(), n.transform) : identity()
        world.set(id, m)
        return m
      } finally {
        visitingMatrix.delete(id)
      }
    }
    const parentWorld = matrixOf(parentId)
    const basis = tryInverse(parentWorld)
    if (!basis) {
      throw new PluginApiError('unsupported_transform', 'Group parent transform is not invertible')
    }
    const measured = new Map<string, Bounds>()
    const visiting = new Set<string>()
    const measure = (id: string): Bounds => {
      const hit = measured.get(id)
      if (hit) return hit
      if (visiting.has(id)) {
        throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
      }
      const n = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined
      if (!n) throw new PluginApiError('not_found', 'A selected node no longer exists')
      visiting.add(id)
      try {
        const m = multiply(basis, matrixOf(id))
        let rect: Bounds
        if (n.kind === 'group' && n.children.length) {
          rect = unionBounds(n.children.map(measure))
        } else if (n.network || n.vectorGeometry || n.textPath || n.pathOffset || n.vectorBrush || n.booleanOperation) {
          rect = kernelBounds({ ...n }, m) ?? (() => { throw new PluginApiError('geometry_unavailable', 'Exact selection geometry is unavailable') })()
        } else {
          rect = bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(point => apply(m, point)))
        }
        measured.set(id, rect)
        return rect
      } finally {
        visiting.delete(id)
      }
    }
    const rects = index.ids.map(measure)
    const box = unionBounds(rects)
    if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) {
      throw new PluginApiError('geometry_unavailable', 'Selection geometry is not finite')
    }
    const placement = planContainerPlacement(CORE_SELECTION_PROFILE, box, parentWorld)
    const childBasis = tryInverse(multiply(parentWorld, placement.transform))
    if (!childBasis) {
      throw new PluginApiError('unsupported_transform', 'Group container transform is not invertible')
    }
    const targetList = targetParentNode ? targetParentNode.children : (targetPage ? targetPage.children : [])
    if (requestedIndex !== undefined) {
      if (!Number.isInteger(requestedIndex) || requestedIndex < 0 || requestedIndex > targetList.length) {
        throw new SelectionCommandError('invalid_value', 'group index exceeds the current sibling count')
      }
    }
    // `applySelectionWrap` splices `group` at `plan.index` in the pre-removal
    // `targetList` before removing `index.ids`, matching Figma's pre-removal
    // sibling slot semantics (`figma-group-slot.test.ts` #4554, `runFigmaPluginGroupOp`).
    const slot = requestedIndex !== undefined
      ? requestedIndex
      : Math.min(...index.ids.map(id => {
        const at = targetList.indexOf(id)
        return at >= 0 ? at : targetList.length
      }))

    const group = createNode('group', 0, 0, placement.width, placement.height)
    group.id = groupId
    const plan = {
      ids: index.ids,
      parent: parentId,
      sources,
      index: slot,
      transform: placement.transform,
      width: placement.width,
      height: placement.height,
      transforms: index.ids.map(id => ({ id, transform: multiply(childBasis, matrixOf(id)) })),
    }
    configureSelectionWrapper(group, plan)
    applySelectionWrap(doc, plan, group)
    return { id: group.id, childIds: plan.ids }
  },
}

/** Check whether any node in `ids` is a component, componentSet, or instance root. */
export function selectionHasComponentOrInstance(doc: DesignDocument, ids: readonly string[]): boolean {
  return ids.some(id => {
    const n = doc.nodes[id]
    return !!n && (!!n.component || !!n.componentSet || !!n.instance)
  })
}

function ensureGroupChildren(
  doc: DesignDocument,
  groupRemaining: Map<string, Set<string>>,
  groupId: string,
) {
  let set = groupRemaining.get(groupId)
  if (!set) {
    set = new Set(doc.nodes[groupId]?.children ?? [])
    groupRemaining.set(groupId, set)
  }
  return set
}

/**
 * Delete a `group` whose last child just left and cascade to ancestor groups
 * that become empty as a result. Figma removes empty GroupNodes automatically;
 * locked groups stay in the atomic batch so `node.delete` fails closed.
 */
function appendEmptyGroupDeletes(
  ops: AutomationOp[],
  doc: DesignDocument,
  parentById: Map<string, string>,
  groupRemaining: Map<string, Set<string>>,
  groupId: string,
  kindOf: (id: string) => Kind | undefined,
): string | undefined {
  let removed: string | undefined
  let current: string | undefined = groupId
  while (current && kindOf(current) === 'group') {
    const remaining = ensureGroupChildren(doc, groupRemaining, current)
    if (remaining.size > 0) break
    removed ??= current
    const owner = parentById.get(current)
    ops.push({ method: 'node.delete', params: { ids: [current] } })
    parentById.delete(current)
    groupRemaining.delete(current)
    if (!owner || kindOf(owner) !== 'group') break
    ensureGroupChildren(doc, groupRemaining, owner).delete(current)
    current = owner
  }
  return removed
}

/**
 * Emit one `node.move` op for several consecutive plugin `move` commands that
 * share a source parent and target parent, appending in order. Group removal
 * still follows the last child leaving.
 */
export function appendPluginMoveManyOps(
  ops: AutomationOp[],
  doc: DesignDocument,
  parentById: Map<string, string>,
  groupRemaining: Map<string, Set<string>>,
  command: { ids: string[]; parentId: string },
  kindOf: (id: string) => Kind | undefined,
  preserveWorldOverride?: boolean,
): string | undefined {
  if (!command.ids.length) return undefined
  const oldParents = command.ids.map(id => parentById.get(id))
  const anyLeavingGroup = oldParents.some(oldParentId => Boolean(oldParentId && oldParentId !== command.parentId && kindOf(oldParentId) === 'group'))
  const enteringGroup = oldParents.some(oldParentId => oldParentId !== command.parentId) && kindOf(command.parentId) === 'group'
  for (const id of command.ids) parentById.set(id, command.parentId)
  ops.push({
    method: 'node.move',
    params: {
      ids: [...command.ids],
      parentId: command.parentId,
      preserveWorld: preserveWorldOverride ?? anyLeavingGroup,
    },
  })
  if (enteringGroup) {
    const remaining = ensureGroupChildren(doc, groupRemaining, command.parentId)
    for (const id of command.ids) remaining.add(id)
  }
  const leftGroups: string[] = []
  const seenLeftGroups = new Set<string>()
  for (let i = 0; i < command.ids.length; i++) {
    const oldParentId = oldParents[i]
    if (oldParentId && oldParentId !== command.parentId && kindOf(oldParentId) === 'group') {
      ensureGroupChildren(doc, groupRemaining, oldParentId).delete(command.ids[i])
      if (!seenLeftGroups.has(oldParentId)) {
        seenLeftGroups.add(oldParentId)
        leftGroups.push(oldParentId)
      }
    }
  }
  let removed: string | undefined
  for (const oldParentId of leftGroups) {
    if (!parentById.has(oldParentId)) continue
    const remaining = ensureGroupChildren(doc, groupRemaining, oldParentId)
    if (remaining.size === 0) {
      appendEmptyGroupDeletes(ops, doc, parentById, groupRemaining, oldParentId, kindOf)
      removed ??= oldParentId
    }
  }
  return removed
}

/**
 * Emit `node.move` ops for a plugin `move` command.
 * Moving a child out of a `group` preserves its group-parent-relative coordinates
 * (`preserveWorld: true`) and deletes the `group` (and any emptied ancestor
 * groups) once its last child leaves, matching Figma's `GroupNode` contract
 * without affecting frame reparenting. Returns the emptied direct parent group
 * when one was removed.
 */
export function appendPluginMoveOps(
  ops: AutomationOp[],
  doc: DesignDocument,
  parentById: Map<string, string>,
  groupRemaining: Map<string, Set<string>>,
  command: { id: string; parentId: string; index?: number },
  kindOf: (id: string) => Kind | undefined,
  preserveWorldOverride?: boolean,
): string | undefined {
  const oldParentId = parentById.get(command.id)
  const leavingGroup = Boolean(oldParentId && oldParentId !== command.parentId && kindOf(oldParentId) === 'group')
  const enteringGroup = Boolean(command.parentId !== oldParentId && kindOf(command.parentId) === 'group')
  parentById.set(command.id, command.parentId)
  ops.push({
    method: 'node.move',
    params: {
      ids: [command.id],
      parentId: command.parentId,
      ...(command.index === undefined ? {} : { index: command.index }),
      preserveWorld: preserveWorldOverride ?? leavingGroup,
    },
  })
  if (enteringGroup) {
    ensureGroupChildren(doc, groupRemaining, command.parentId).add(command.id)
  }
  if (leavingGroup && oldParentId) {
    const remaining = ensureGroupChildren(doc, groupRemaining, oldParentId)
    remaining.delete(command.id)
    if (remaining.size === 0) {
      appendEmptyGroupDeletes(ops, doc, parentById, groupRemaining, oldParentId, kindOf)
      return oldParentId
    }
  }
  return undefined
}

function pruneDeletedSubtree(
  parentById: Map<string, string>,
  groupRemaining: Map<string, Set<string>>,
  rootId: string,
): void {
  const queue = [rootId]
  const seen = new Set<string>(queue)
  while (queue.length > 0) {
    const current = queue.pop()
    if (!current) continue
    for (const [childId, ownerId] of parentById) {
      if (ownerId === current && !seen.has(childId)) {
        seen.add(childId)
        queue.push(childId)
      }
    }
  }
  for (const id of seen) {
    parentById.delete(id)
    groupRemaining.delete(id)
  }
}

/**
 * Emit `node.delete` for a plugin `remove` command and auto-delete any group
 * that loses its last child, cascading through emptied ancestor groups.
 */
export function appendPluginRemoveOps(
  ops: AutomationOp[],
  doc: DesignDocument,
  parentById: Map<string, string>,
  groupRemaining: Map<string, Set<string>>,
  id: string,
  kindOf: (id: string) => Kind | undefined,
): void {
  const parentId = parentById.get(id)
  ops.push({ method: 'node.delete', params: { ids: [id] } })
  pruneDeletedSubtree(parentById, groupRemaining, id)
  if (!parentId || kindOf(parentId) !== 'group') return
  const remaining = ensureGroupChildren(doc, groupRemaining, parentId)
  remaining.delete(id)
  if (remaining.size === 0) appendEmptyGroupDeletes(ops, doc, parentById, groupRemaining, parentId, kindOf)
}

export function runFigmaPluginGroupOp(
  body: Record<string, unknown>,
  ctx: {
    doc: () => DesignDocument
    ids: (value: unknown, label: string) => string[]
    batch: (ops: AutomationOp[]) => unknown
    resultId: (value: unknown) => string
  },
): { id: string } {
  const selected = ctx.ids(body.ids, 'group')
  const parentId = isSafeParentId(body.parentId) ? body.parentId : (() => { throw new PluginApiError('invalid_value', 'parentId is invalid') })()
  const index = body.index
  if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0))
    throw new PluginApiError('invalid_value', 'index must be a non-negative integer')
  const doc = ctx.doc()
  const kindOf = (id: string) => Object.hasOwn(doc.nodes, id) ? doc.nodes[id].kind : undefined
  const targetParentNode = Object.hasOwn(doc.nodes, parentId) ? doc.nodes[parentId] : undefined
  const targetPage = doc.pages.find(page => page.id === parentId)
  if (!targetParentNode && !targetPage) {
    throw new PluginApiError('not_found', 'Group parent does not exist')
  }
  const targetChildren = targetParentNode?.children ?? targetPage?.children
  if (typeof index === 'number' && targetChildren !== undefined && index > targetChildren.length) {
    throw new PluginApiError('invalid_value', 'group index exceeds the current sibling count')
  }
  // Resolve every selected parent from one parent index instead of re-reading
  // each node through a full document snapshot.
  const parentIndex = allParents(doc)
  const parents = selected.map(id => parentIndex.get(id))
  const allSameParent = parents.length > 0 && parents.every(p => p === parents[0])
  const groupId = crypto.randomUUID()
  // Moving the last children out of any source group leaves that GroupNode
  // empty, so delete it (and any emptied ancestor groups) in the same atomic
  // batch after wrapping succeeds.
  const emptiedSourceOps = (): AutomationOp[] => {
    const selectedSet = new Set(selected)
    const topSelected = [...selectedSet].filter(id => {
      for (let at = parentIndex.get(id); at && Object.hasOwn(doc.nodes, at); at = parentIndex.get(at)) {
        if (selectedSet.has(at)) return false
      }
      return true
    })
    const ops: AutomationOp[] = []
    const parentById = new Map(parentIndex)
    const groupRemaining = new Map<string, Set<string>>()
    // The new wrapper group is added to the target parent in the same batch;
    // keep an ancestor target group from looking empty after a source leaves.
    if (kindOf(parentId) === 'group') {
      groupRemaining.set(parentId, new Set([...(doc.nodes[parentId]?.children ?? []), groupId]))
    }
    const affectedGroups: string[] = []
    const seenGroups = new Set<string>()
    for (const id of topSelected) {
      const source = parentIndex.get(id)
      parentById.set(id, groupId)
      if (source && kindOf(source) === 'group') {
        ensureGroupChildren(doc, groupRemaining, source).delete(id)
        if (!seenGroups.has(source)) {
          seenGroups.add(source)
          affectedGroups.push(source)
        }
      }
    }
    for (const source of affectedGroups) {
      if (!parentById.has(source)) continue
      if (ensureGroupChildren(doc, groupRemaining, source).size === 0) {
        appendEmptyGroupDeletes(ops, doc, parentById, groupRemaining, source, kindOf)
      }
    }
    return ops
  }
  if (selectionHasComponentOrInstance(doc, selected) || !allSameParent) {
    return { id: ctx.resultId(ctx.batch([
      { method: 'plugin.figma.group', params: { ids: selected, parentId, id: groupId, ...(index === undefined ? {} : { index }) } },
      ...emptiedSourceOps(),
    ])) }
  }
  const needsTargetMove = allSameParent && parents[0] !== parentId
  let insertionIndex = index
  if (typeof index === 'number' && allSameParent && parents[0] === parentId) {
    const siblings = targetChildren ?? []
    const grouped = new Set(selected)
    // The Figma argument is a slot among the current children; node.move
    // receives a slot after both grouping and removal of the group itself.
    const slot = siblings.slice(0, index).filter(id => !grouped.has(id)).length
    const earliestSlot = Math.min(...selected.map(id => siblings.indexOf(id)))
    insertionIndex = slot === earliestSlot ? undefined : slot
  }
  const groupOps: AutomationOp[] = [{ method: 'node.group', params: { ids: selected, id: groupId } }]
  if (needsTargetMove || insertionIndex !== undefined) {
    groupOps.push({ method: 'node.move', params: { ids: [groupId], parentId, ...(insertionIndex === undefined ? {} : { index: insertionIndex }), preserveWorld: needsTargetMove } })
  }
  groupOps.push(...emptiedSourceOps())
  return { id: ctx.resultId(ctx.batch(groupOps)) }
}
