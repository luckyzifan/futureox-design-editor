import type { DesignDocument, Kind } from '../../model'
import { PluginApiError } from './errors'
import { appendPluginMoveOps } from './figma-plugin-group'

type AutomationOp = { method: string; params?: Record<string, unknown> }

export interface FigmaChildOrderCommand {
  type: string
  id?: string
  parentId?: string
  index?: unknown
  indexMode?: unknown
  makeCurrent?: boolean
  childTransforms?: { keys(): Iterable<string> }
}

export function normalizeInsertChildIndex(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new PluginApiError('invalid_value', 'index must be a non-negative integer')
  return value
}

export function resolveInsertChildIndex(
  targetChildren: readonly string[] | undefined,
  id: string,
  value: unknown,
): number | undefined {
  const index = normalizeInsertChildIndex(value)
  if (index === undefined) return undefined
  if (!targetChildren) return index
  if (index > targetChildren.length)
    throw new PluginApiError('invalid_value', `index must be between 0 and ${targetChildren.length}`)
  const current = targetChildren.indexOf(id)
  // Figma's insertChild index addresses the current sibling list (including the
  // moved node when it is already a child of the same parent). Translate that
  // slot to the final position after the node leaves its old position.
  return current >= 0 && index > current ? index - 1 : index
}

export function createFigmaChildOrder(doc: DesignDocument, synthetic: (id: string) => boolean) {
  const lists = new Map<string, string[]>()
  const children = (parentId: string): string[] | undefined => {
    const cached = lists.get(parentId)
    if (cached) return cached
    const page = doc.pages.find(item => item.id === parentId)
    const node = doc.nodes[parentId]
    const initial = page ? page.children : node ? node.children : synthetic(parentId) ? [] : undefined
    if (!initial) return undefined
    const list = [...initial]
    lists.set(parentId, list)
    return list
  }
  const removeChild = (parentId: string, id: string) => {
    const list = children(parentId)
    if (!list) return
    const at = list.indexOf(id)
    if (at >= 0) list.splice(at, 1)
  }
  return {
    children,
    create(id: string, parentId: string) {
      if (id === parentId) throw new PluginApiError('invalid_parent', 'Cannot move a node into itself')
      const list = children(parentId)
      if (list && !list.includes(id)) list.push(id)
    },
    createEmpty(id: string) {
      if (!lists.has(id) && !doc.nodes[id]) lists.set(id, [])
    },
    remove(id: string, parentId: string | undefined) {
      if (parentId) removeChild(parentId, id)
    },
    move(id: string, oldParentId: string | undefined, parentId: string, index: unknown): number | undefined {
      if (id === parentId) throw new PluginApiError('invalid_parent', 'Cannot move a node into itself')
      const target = children(parentId)
      const resolved = resolveInsertChildIndex(target, id, index)
      if (oldParentId && oldParentId !== parentId) removeChild(oldParentId, id)
      else if (target) {
        const at = target.indexOf(id)
        if (at >= 0) target.splice(at, 1)
      }
      if (target) {
        if (resolved === undefined) target.push(id)
        else target.splice(Math.min(resolved, target.length), 0, id)
      }
      return resolved
    },
    moveFinal(id: string, oldParentId: string | undefined, parentId: string, index: unknown): number | undefined {
      if (id === parentId) throw new PluginApiError('invalid_parent', 'Cannot move a node into itself')
      const target = children(parentId)
      if (oldParentId && oldParentId !== parentId) removeChild(oldParentId, id)
      else if (target) {
        const at = target.indexOf(id)
        if (at >= 0) target.splice(at, 1)
      }
      if (target) {
        if (typeof index === 'number' && Number.isSafeInteger(index) && index >= 0) target.splice(Math.min(index, target.length), 0, id)
        else target.push(id)
      }
      return typeof index === 'number' ? index : undefined
    },
    resolve(id: string, parentId: string, index: unknown): number | undefined {
      if (id === parentId) throw new PluginApiError('invalid_parent', 'Cannot move a node into itself')
      return resolveInsertChildIndex(children(parentId), id, index)
    },
  }
}

export type FigmaChildOrder = ReturnType<typeof createFigmaChildOrder>

function assertAcyclicParent(id: string, parentId: string, parentById: ReadonlyMap<string, string>): void {
  if (id === parentId) throw new PluginApiError('invalid_parent', 'Cannot move a node into itself')
  const seen = new Set<string>([id])
  for (let cur: string | undefined = parentId; cur; cur = parentById.get(cur)) {
    if (seen.has(cur)) throw new PluginApiError('invalid_parent', 'Cannot move a node into itself or its descendant')
    seen.add(cur)
  }
}

export function appendInsertChildMove(
  ops: AutomationOp[],
  doc: DesignDocument,
  parentById: Map<string, string>,
  groupRemaining: Map<string, Set<string>>,
  command: { id: string; parentId: string; index?: number; indexMode?: 'insertChild' | 'final' },
  kindOf: (id: string) => Kind | undefined,
  order: FigmaChildOrder,
  preserveWorldOverride?: boolean,
): void {
  assertAcyclicParent(command.id, command.parentId, parentById)
  const oldParentId = parentById.get(command.id)
  const owners = new Map<string, string>()
  const seenOwners = new Set<string>()
  for (let cur = oldParentId; cur && !seenOwners.has(cur); cur = parentById.get(cur)) {
    seenOwners.add(cur)
    const owner = parentById.get(cur)
    if (owner) owners.set(cur, owner)
  }
  const resolved = command.indexMode === 'final'
    ? order.moveFinal(command.id, oldParentId, command.parentId, command.index)
    : order.move(command.id, oldParentId, command.parentId, command.index)
  const opStart = ops.length
  appendPluginMoveOps(ops, doc, parentById, groupRemaining,
    resolved === undefined
      ? { id: command.id, parentId: command.parentId }
      : { id: command.id, parentId: command.parentId, index: resolved },
    kindOf,
    preserveWorldOverride)
  for (let i = opStart; i < ops.length; i++) {
    const ids = ops[i].method === 'node.delete' ? (ops[i].params?.ids as string[] | undefined) : undefined
    if (ids) for (const deletedId of ids) order.remove(deletedId, owners.get(deletedId))
  }
}

function collectParents(doc: DesignDocument): Map<string, string> {
  const parents = new Map<string, string>()
  for (const page of doc.pages) for (const id of page.children) parents.set(id, page.id)
  for (const item of Object.values(doc.nodes)) for (const id of item.children) parents.set(id, item.id)
  return parents
}

export function validateQueuedInsertChild(
  doc: DesignDocument,
  queued: readonly FigmaChildOrderCommand[],
  pageId: string,
  id: string,
  parentId: string,
  value: unknown,
): number | undefined {
  if (id === parentId) throw new PluginApiError('invalid_parent', 'Cannot move a node into itself')
  const index = normalizeInsertChildIndex(value)
  if (index !== undefined) resolveQueuedInsertChild(doc, queued, pageId, id, parentId, index)
  return index
}

export function resolveQueuedInsertChild(
  doc: DesignDocument,
  queued: readonly FigmaChildOrderCommand[],
  pageId: string,
  id: string,
  parentId: string,
  index: unknown,
): number | undefined {
  const synthetic = new Set<string>()
  for (const command of queued) {
    if ((command.type === 'create' || command.type === 'createPage' || command.type === 'sketchSection') &&
        typeof command.id === 'string') synthetic.add(command.id)
  }
  const order = createFigmaChildOrder(doc, candidate => synthetic.has(candidate))
  const parents = collectParents(doc)
  let page = pageId
  for (const command of queued) {
    if (command.type === 'create' && typeof command.id === 'string') {
      order.create(command.id, page)
      parents.set(command.id, page)
    } else if (command.type === 'sketchSection' && typeof command.id === 'string' && typeof command.parentId === 'string') {
      order.createEmpty(command.id)
      order.create(command.id, command.parentId)
      parents.set(command.id, command.parentId)
      if (command.childTransforms) for (const childId of command.childTransforms.keys()) {
        assertAcyclicParent(childId, command.id, parents)
        const oldParentId = parents.get(childId)
        order.move(childId, oldParentId, command.id, undefined)
        parents.set(childId, command.id)
      }
    } else if (command.type === 'createPage' && typeof command.id === 'string') {
      order.createEmpty(command.id)
      if (command.makeCurrent === true) page = command.id
    } else if (command.type === 'setPage' && typeof command.id === 'string') {
      page = command.id
    } else if (command.type === 'move' && typeof command.id === 'string' && typeof command.parentId === 'string') {
      assertAcyclicParent(command.id, command.parentId, parents)
      const oldParentId = parents.get(command.id)
      if (command.indexMode === 'final') order.moveFinal(command.id, oldParentId, command.parentId, command.index)
      else order.move(command.id, oldParentId, command.parentId, command.index)
      parents.set(command.id, command.parentId)
      let emptied = oldParentId && oldParentId !== command.parentId ? oldParentId : undefined
      const seenEmpty = new Set<string>()
      while (emptied && !seenEmpty.has(emptied) && doc.nodes[emptied]?.kind === 'group' && order.children(emptied)?.length === 0) {
        seenEmpty.add(emptied)
        const owner = parents.get(emptied)
        order.remove(emptied, owner)
        parents.delete(emptied)
        emptied = owner
      }
    } else if (command.type === 'remove' && typeof command.id === 'string') {
      let emptied = parents.get(command.id)
      order.remove(command.id, emptied)
      parents.delete(command.id)
      const seenEmpty = new Set<string>()
      while (emptied && !seenEmpty.has(emptied) && doc.nodes[emptied]?.kind === 'group' && order.children(emptied)?.length === 0) {
        seenEmpty.add(emptied)
        const owner = parents.get(emptied)
        order.remove(emptied, owner)
        parents.delete(emptied)
        emptied = owner
      }
    }
  }
  assertAcyclicParent(id, parentId, parents)
  return order.resolve(id, parentId, index)
}
