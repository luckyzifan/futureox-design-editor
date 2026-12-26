/** Pure ancestry and page-ownership predicates that distinguish user-authored
 * component slot contents (`instance.slotContents`) from inherited instance
 * sublayers (`instanceOrigin`). */
import { allParents } from './geometry'
import type { DesignDocument } from './model'

export type SlotHostAssignment = Readonly<{
  ownerId: string
  slotId: string
  hostId: string
}>

/** Resolve the owning outer instance and declared slot ID when `hostId` is a
 * materialized slot host container (`instanceOrigin` matching a declared slot). */
export function resolveSlotHost(
  doc: DesignDocument,
  hostId: string,
): SlotHostAssignment | undefined {
  const host = doc.nodes[hostId]
  const origin = host?.instanceOrigin
  if (!origin) return undefined
  const owner = doc.nodes[origin.owner]
  const spec = owner?.instance
  if (!spec || owner.instanceOrigin) return undefined
  const compSlots = doc.nodes[spec.componentId]?.component?.slots
  if (!compSlots) return undefined
  for (const [slotId, decl] of Object.entries(compSlots)) {
    if (decl.targetKey === origin.key) {
      return { ownerId: origin.owner, slotId, hostId }
    }
  }
  return undefined
}

/** True when `childId` is an assigned user-authored root directly inside
 * materialized slot host `hostId`. */
export function findSlotAssignmentForRoot(
  doc: DesignDocument,
  childId: string,
  hostId: string,
): SlotHostAssignment | undefined {
  const child = doc.nodes[childId]
  if (!child || child.instanceOrigin) return undefined
  const resolved = resolveSlotHost(doc, hostId)
  if (!resolved) return undefined
  const roots = doc.nodes[resolved.ownerId]?.instance?.slotContents?.[resolved.slotId]
  return roots?.includes(childId) ? resolved : undefined
}

function hasVerifiedAncestor(
  doc: DesignDocument,
  startId: string,
  targetAncestorId: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  const seen = new Set<string>()
  let at: string | undefined = startId
  while (at && doc.nodes[at] && !seen.has(at)) {
    if (at === targetAncestorId) return true
    seen.add(at)
    at = parents.get(at)
  }
  return false
}

/** True when `id` is an inherited node derived from a main component (or an
 * unauthorized child inside an instance), and false for instance roots and
 * user-authored layers placed inside declared component `slotContents`
 * (including arbitrarily nested slot trees). */
export function isInheritedInstanceSublayer(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string> = allParents(doc),
): boolean {
  const start = doc.nodes[id]
  if (!start) return false
  if (start.instanceOrigin) return true
  const seen = new Set<string>([id])
  let childId = id
  let at = parents.get(id)
  while (at && doc.nodes[at] && !seen.has(at)) {
    seen.add(at)
    const ancestor = doc.nodes[at]
    const slot = findSlotAssignmentForRoot(doc, childId, at)
    if (slot && hasVerifiedAncestor(doc, at, slot.ownerId, parents)) {
      seen.add(slot.ownerId)
      childId = slot.ownerId
      at = parents.get(slot.ownerId)
      continue
    }
    if (ancestor.instanceOrigin || ancestor.instance) return true
    childId = at
    at = parents.get(at)
  }
  return false
}

/** Resolve the owning page ID for a node ID (or return `id` directly if it is
 * already an existing page ID). */
export function owningPageIdForNode(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string> = allParents(doc),
): string | undefined {
  let at: string | undefined = id
  const seen = new Set<string>()
  while (at && doc.nodes[at] && !seen.has(at)) {
    seen.add(at)
    at = parents.get(at)
  }
  return at && doc.pages.some(page => page.id === at) ? at : undefined
}
