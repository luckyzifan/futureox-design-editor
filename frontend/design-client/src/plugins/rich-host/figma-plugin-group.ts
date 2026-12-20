import type { AutomationExtension } from '../../automation'
import { allParents, apply, bounds, boxPoints, inverse, multiply, unionBounds } from '../../geometry'
import { applySelectionWrap, assertStructuralParent, assertUnlocked, configureSelectionWrapper, indexSelection } from '../../commands/selection-command'
import { planContainerPlacement } from '../../commands/structure-plan'
import { CORE_SELECTION_PROFILE } from '../../commands/profiles'
import { identity, node as createNode, type DesignDocument, type DesignNode, type Kind, type Matrix } from '../../model'
import { PluginApiError } from './errors'

type AutomationOp = { method: string; params?: Record<string, unknown> }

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
    const rawIds = params.ids as string[]
    const parentId = String(params.parentId)
    const groupId = String(params.id)
    const requestedIndex = typeof params.index === 'number' ? params.index : undefined

    const parents = allParents(doc)
    const index = indexSelection(doc, rawIds, true, parents)
    const targetParentNode = doc.nodes[parentId]
    const targetPage = doc.pages.find(page => page.id === parentId)
    if (!targetParentNode && !targetPage) {
      throw new PluginApiError('not_found', 'Group parent does not exist')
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
    const matrixOf = (id: string): Matrix => {
      const hit = world.get(id)
      if (hit) return hit
      const n = doc.nodes[id]
      const parent = parents.get(id)
      const m = n ? multiply(parent ? matrixOf(parent) : identity(), n.transform) : identity()
      world.set(id, m)
      return m
    }
    const parentWorld = matrixOf(parentId)
    const basis = inverse(parentWorld)
    const rects = index.ids.map(id => {
      const n = doc.nodes[id]
      if (!n) throw new PluginApiError('not_found', 'A selected node no longer exists')
      const m = multiply(basis, matrixOf(id))
      return bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(point => apply(m, point)))
    })
    const box = unionBounds(rects)
    if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) {
      throw new PluginApiError('geometry_unavailable', 'Selection geometry is not finite')
    }
    const placement = planContainerPlacement(CORE_SELECTION_PROFILE, box, parentWorld)
    const childBasis = inverse(multiply(parentWorld, placement.transform))
    const targetList = targetParentNode ? targetParentNode.children : (targetPage ? targetPage.children : [])
    const slot = requestedIndex !== undefined
      ? Math.max(0, Math.min(targetList.length, requestedIndex))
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

/**
 * Emit `node.move` ops for a plugin `move` command.
 * Moving a child out of a `group` preserves its group-parent-relative coordinates
 * (`preserveWorld: true`) and deletes the `group` once its last child leaves,
 * matching Figma's `GroupNode` contract without affecting frame reparenting.
 */
export function appendPluginMoveOps(
  ops: AutomationOp[],
  doc: DesignDocument,
  parentById: Map<string, string>,
  groupRemaining: Map<string, Set<string>>,
  command: { id: string; parentId: string; index?: number },
  kindOf: (id: string) => Kind | undefined,
) {
  const ensureGroupSet = (groupId: string) => {
    let set = groupRemaining.get(groupId)
    if (!set) {
      set = new Set(doc.nodes[groupId]?.children ?? [])
      groupRemaining.set(groupId, set)
    }
    return set
  }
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
      preserveWorld: leavingGroup,
    },
  })
  if (enteringGroup) {
    ensureGroupSet(command.parentId).add(command.id)
  }
  if (leavingGroup && oldParentId) {
    const remaining = ensureGroupSet(oldParentId)
    remaining.delete(command.id)
    if (remaining.size === 0) {
      ops.push({ method: 'node.delete', params: { ids: [oldParentId] } })
      parentById.delete(oldParentId)
      groupRemaining.delete(oldParentId)
    }
  }
}

export function runFigmaPluginGroupOp(
  body: Record<string, unknown>,
  ctx: {
    doc: () => DesignDocument
    ids: (value: unknown, label: string) => string[]
    parentOf: (id: string) => string | undefined
    batch: (ops: AutomationOp[]) => unknown
    resultId: (value: unknown) => string
  },
): { id: string } {
  const selected = ctx.ids(body.ids, 'group')
  const parentId = typeof body.parentId === 'string' && body.parentId && body.parentId.length <= 80 ? body.parentId : (() => { throw new PluginApiError('invalid_value', 'parentId is invalid') })()
  const index = body.index
  if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0))
    throw new PluginApiError('invalid_value', 'index must be a non-negative integer')
  const parents = selected.map(ctx.parentOf)
  const allSameParent = parents.length > 0 && parents.every(p => p === parents[0])
  if (!allSameParent) {
    const prepMoves: AutomationOp[] = []
    for (let i = 0; i < selected.length; i++) {
      if (parents[i] !== parentId) prepMoves.push({ method: 'node.move', params: { ids: [selected[i]], parentId, preserveWorld: false } })
    }
    if (prepMoves.length) ctx.batch(prepMoves)
  }
  const groupId = crypto.randomUUID()
  const doc = ctx.doc()
  if (selectionHasComponentOrInstance(doc, selected)) {
    return { id: ctx.resultId(ctx.batch([{ method: 'plugin.figma.group', params: { ids: selected, parentId, id: groupId, ...(index === undefined ? {} : { index }) } }])) }
  }
  const targetParent = doc.nodes[parentId]
  const targetList = targetParent ? targetParent.children : (doc.pages.find(page => page.id === parentId)?.children ?? [])
  const needsTargetMove = allSameParent && parents[0] !== parentId
  // figma.group's index addresses the pre-group sibling list (the mask-under-selection
  // plugin passes indexOf(topMostNode)); node.group already slots at the earliest
  // selected sibling, so translate to the final slot and skip a redundant move.
  let moveIndex = index
  if (index !== undefined) {
    if (selected.every(id => targetList.includes(id))) {
      const chosen = new Set(selected)
      const requested = Math.max(0, Math.min(targetList.length, index))
      const slot = targetList.slice(0, requested).filter(id => !chosen.has(id)).length
      moveIndex = slot === Math.min(...selected.map(id => targetList.indexOf(id))) ? undefined : slot
    } else moveIndex = Math.max(0, Math.min(targetList.length, index))
  }
  const groupOps: AutomationOp[] = [{ method: 'node.group', params: { ids: selected, id: groupId } }]
  if (needsTargetMove || moveIndex !== undefined) {
    groupOps.push({ method: 'node.move', params: { ids: [groupId], parentId, ...(moveIndex === undefined ? {} : { index: moveIndex }), preserveWorld: false } })
  }
  return { id: ctx.resultId(ctx.batch(groupOps)) }
}
