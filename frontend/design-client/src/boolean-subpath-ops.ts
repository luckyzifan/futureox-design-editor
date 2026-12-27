import type { Editor } from './engine'
import { allParents, type ParentMap } from './geometry'
import { projectedNode } from './immutable-document'
import { isEffectivelyLocked } from './layer-lock'
import type { BooleanOperandOperation, DesignDocument, DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'

export const BOOLEAN_OPERAND_OPERATIONS: readonly BooleanOperandOperation[] = Object.freeze([
  'none',
  'union',
  'subtract',
  'intersect',
  'exclude',
])

export function isBooleanOperandOperation(value: unknown): value is BooleanOperandOperation {
  return typeof value === 'string' && (BOOLEAN_OPERAND_OPERATIONS as readonly string[]).includes(value)
}

export function defaultBooleanOperandOperation(
  parentOperation: DesignNode['booleanOperation'],
): BooleanOperandOperation {
  switch (parentOperation) {
    case 'union':
    case 'subtract':
    case 'intersect':
    case 'exclude':
      return parentOperation
    case 'compoundNonzero':
    case 'compoundEvenodd':
    default:
      return 'none'
  }
}

export type BooleanOperandParentInfo = {
  parent: DesignNode
  index: number
  isBase: boolean
  effectiveOperation: BooleanOperandOperation
}

/**
 * Returns parent Combined Shape metadata when `nodeId` is a direct child of a
 * boolean container. Child index 0 is the base geometry; children at index >= 1
 * evaluate with their own `booleanOperandOperation` or inherit the parent op.
 */
export function booleanOperandParentInfo(
  doc: DesignDocument,
  nodeId: string,
  parents?: ParentMap,
): BooleanOperandParentInfo | undefined {
  const map = parents ?? allParents(doc)
  const parentId = map.get(nodeId)
  if (!parentId) return undefined
  const parent = projectedNode(doc, parentId)
  if (!parent?.booleanOperation) return undefined
  const node = projectedNode(doc, nodeId)
  if (!node) return undefined
  const index = parent.children.indexOf(nodeId)
  if (index < 0) return undefined
  const effectiveOperation = index === 0
    ? 'none'
    : (node.booleanOperandOperation ?? defaultBooleanOperandOperation(parent.booleanOperation))
  return {
    parent,
    index,
    isBase: index === 0,
    effectiveOperation,
  }
}

export function effectiveBooleanOperandOperation(
  doc: DesignDocument,
  nodeId: string,
  parents?: ParentMap,
): BooleanOperandOperation | undefined {
  const info = booleanOperandParentInfo(doc, nodeId, parents)
  return info && !info.isBase ? info.effectiveOperation : undefined
}

function isInheritedInstanceSublayer(
  doc: DesignDocument,
  nodeId: string,
  parents: ParentMap,
): boolean {
  let current: string | undefined = nodeId
  const seen = new Set<string>()
  while (current && !seen.has(current)) {
    const currentId = current
    seen.add(currentId)
    const curNode = projectedNode(doc, currentId)
    if (!curNode) return false
    if (curNode.instanceOrigin) return true
    const parentId = parents.get(currentId)
    if (!parentId) return false
    const parentNode = projectedNode(doc, parentId)
    if (!parentNode) return false
    if (parentNode.instanceOrigin) {
      const ownerId = parentNode.instanceOrigin.owner
      const owner = projectedNode(doc, ownerId)
      const isAssignedSlotRoot = !!owner?.instance?.slotContents &&
        Object.values(owner.instance.slotContents).some(roots => roots.includes(currentId))
      if (isAssignedSlotRoot) {
        current = ownerId
        continue
      }
      return true
    }
    if (parentNode.instance) {
      const isAssignedSlotRoot = !!parentNode.instance.slotContents &&
        Object.values(parentNode.instance.slotContents).some(roots => roots.includes(currentId))
      if (isAssignedSlotRoot) {
        current = parentId
        continue
      }
      return true
    }
    current = parentId
  }
  return false
}

/**
 * True when `nodeId` is a non-base child (`index >= 1`) of a boolean container,
 * unlocked (including all ancestors), on an editable page, and not an inherited
 * sublayer of a component instance (user-authored slotContents remain editable).
 */
export function canEditBooleanOperandOperation(
  doc: DesignDocument,
  nodeId: string,
  parents?: ParentMap,
): boolean {
  const map = parents ?? allParents(doc)
  const info = booleanOperandParentInfo(doc, nodeId, map)
  if (!info || info.isBase) return false
  const node = projectedNode(doc, nodeId)
  if (!node) return false
  if (protectedNodeReason(doc, nodeId, createProtectedNodeScope(doc, map)) !== null) return false
  if (isEffectivelyLocked(doc, nodeId, map)) return false
  if (
    node.instanceOrigin ||
    info.parent.instanceOrigin ||
    info.parent.instance ||
    isInheritedInstanceSublayer(doc, nodeId, map)
  ) {
    return false
  }
  return true
}

export function clearBooleanOperandOperation(target: DesignNode | undefined): void {
  if (target && target.booleanOperandOperation !== undefined) {
    delete target.booleanOperandOperation
  }
}

/**
 * Ensures the base child (`index 0`) of a boolean container never retains a
 * stale `booleanOperandOperation` after reordering, reparenting, or deletion.
 */
export function reconcileBooleanContainerOperands(doc: DesignDocument, containerId: string): void {
  const containerNode = doc.nodes[containerId]
  if (!containerNode?.booleanOperation || !containerNode.children.length) return
  clearBooleanOperandOperation(doc.nodes[containerNode.children[0]])
}

/**
 * Cleans `booleanOperandOperation` after reparenting/reordering layers:
 * - Moving a layer out of a boolean container into a non-boolean parent clears
 *   its stale `booleanOperandOperation`.
 * - Moving a layer from another container into a boolean container clears any
 *   stale `booleanOperandOperation` inherited from its previous container.
 * - Any boolean container whose child order changed (source or target) has its
 *   new base child (`index 0`) cleared.
 */
export function reconcileBooleanReparent(
  doc: DesignDocument,
  movedIds: readonly string[],
  targetParentId: string,
  previousParents: ParentMap,
): void {
  const targetIsBoolean = Boolean(doc.nodes[targetParentId]?.booleanOperation)
  const touchedContainers = new Set<string>()
  if (targetIsBoolean) touchedContainers.add(targetParentId)
  for (const id of movedIds) {
    const oldParent = previousParents.get(id)
    if (oldParent && doc.nodes[oldParent]?.booleanOperation) touchedContainers.add(oldParent)
    if (!targetIsBoolean || oldParent !== targetParentId) {
      clearBooleanOperandOperation(doc.nodes[id])
    }
  }
  for (const containerId of touchedContainers) {
    reconcileBooleanContainerOperands(doc, containerId)
  }
}

/**
 * Switches a boolean container's overall operation and clears per-child
 * `booleanOperandOperation` overrides so all operands adopt the new operation.
 */
export function setContainerBooleanOperation(
  doc: DesignDocument,
  target: DesignNode,
  operation: NonNullable<DesignNode['booleanOperation']>,
): void {
  target.booleanOperation = operation
  for (const childId of target.children) {
    clearBooleanOperandOperation(doc.nodes[childId])
  }
}

/**
 * Atomically sets `booleanOperandOperation` on `nodeId` alone without mutating
 * sibling children or rewriting the parent container's operation.
 */
export function setBooleanOperandOperation(
  editor: Editor,
  nodeId: string,
  operation: BooleanOperandOperation,
): boolean {
  if (!isBooleanOperandOperation(operation)) return false
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  if (!commitPendingEdits(editor)) return false
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  if (!canEditBooleanOperandOperation(doc, nodeId, parents)) return false
  const info = booleanOperandParentInfo(doc, nodeId, parents)
  if (!info || info.isBase) return false
  const currentNode = doc.nodes[nodeId]
  if (!currentNode) return false
  if (info.effectiveOperation === operation) {
    if (currentNode.booleanOperandOperation === operation || currentNode.booleanOperandOperation === undefined) {
      return false
    }
  }
  const result = editor.update(
    [nodeId],
    (target, draft) => {
      if (draft.schemaVersion < 4) draft.schemaVersion = 4
      target.booleanOperandOperation = operation
    },
    '切换子路径布尔运算',
    'properties',
  )
  return result?.status === 'committed'
}
