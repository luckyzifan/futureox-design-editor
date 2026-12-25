import { allParents, apply, inverse, worldMatrix } from './geometry'
import type { ComponentProperty, DesignDocument, DesignNode, Point } from './model'

/** Find the deepest unlocked frame/section on `pageId` containing world point `p`.
 * Uses exact local inverse hit-testing for rotated frames, traverses groups so
 * frames inside groups can receive drops, and blocks drop penetration through
 * any hit locked container (#6523). */
export function findComponentDropHost(d: DesignDocument, pageId: string, p: Point): string | undefined {
  const page = d.pages.find(pg => pg.id === pageId)
  if (!page) return undefined
  const parents = allParents(d)
  type DropHit = { kind: 'host'; id: string } | { kind: 'blocked' }
  const hitContainer = (node: DesignNode): boolean => {
    const world = worldMatrix(d, node.id, parents)
    const det = world[0] * world[3] - world[1] * world[2]
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return false
    const local = apply(inverse(world), p)
    return Number.isFinite(local.x) && Number.isFinite(local.y) &&
      local.x >= 0 && local.x <= node.width && local.y >= 0 && local.y <= node.height
  }
  const findHost = (ids: readonly string[], parentLocked: boolean): DropHit | undefined => {
    for (let i = ids.length - 1; i >= 0; i--) {
      const child = d.nodes[ids[i]]
      if (!child || !child.visible) continue
      const locked = parentLocked || !!child.locked
      if (child.kind === 'group' && !child.instance && !child.component && !child.componentSet && !child.booleanOperation) {
        const nested = findHost(child.children, locked)
        if (nested) return nested
        continue
      }
      if (child.kind !== 'frame' && child.kind !== 'section') continue
      const inside = hitContainer(child)
      if (inside) {
        if (locked) return { kind: 'blocked' }
        if (child.instance || child.component || child.componentSet) continue
        return findHost(child.children, false) ?? { kind: 'host', id: child.id }
      }
      if (!child.clip && !child.instance && !child.component && !child.componentSet) {
        const nested = findHost(child.children, locked)
        if (nested) return nested
      }
    }
    return undefined
  }
  const result = findHost(page.children, false)
  return result?.kind === 'host' ? result.id : undefined
}

/** Locate the matching descendant target key in a sibling variant by template
 * key, exact name, stripped boolean stem, or unique text layer. */
export function matchVariantDescendantKey(
  d: DesignDocument,
  variantId: string,
  targets: ReadonlyMap<string, string>,
  kind: ComponentProperty['kind'],
  preferredKey: string,
  preferredName: string,
): string | undefined {
  const isCompatible = (candidate: DesignNode | undefined): candidate is DesignNode =>
    !!candidate &&
    candidate.id !== variantId &&
    !candidate.instanceOrigin &&
    (kind === 'text' ? candidate.kind === 'text' : kind === 'instance-swap' ? !!candidate.instance : true)
  const byKey = d.nodes[targets.get(preferredKey) || '']
  if (isCompatible(byKey)) return byKey.componentKey || byKey.id
  const descendants: DesignNode[] = []
  const seen = new Set<string>([variantId])
  const walk = (parentId: string) => {
    const parent = d.nodes[parentId]
    if (!parent) return
    for (const childId of parent.children) {
      if (seen.has(childId)) continue
      seen.add(childId)
      const child = d.nodes[childId]
      if (!child) continue
      descendants.push(child)
      if (!child.instance) walk(childId)
    }
  }
  walk(variantId)
  const byName = descendants.filter(child => isCompatible(child) && child.name === preferredName)
  if (byName.length === 1) return byName[0].componentKey || byName[0].id
  const stripped = preferredName.replace(/^(?:show|hide|has|is|toggle|显示|隐藏)\s*/i, '').trim().toLowerCase()
  if (stripped) {
    const byStem = descendants.filter(child => isCompatible(child) && child.name.trim().toLowerCase() === stripped)
    if (byStem.length === 1) return byStem[0].componentKey || byStem[0].id
  }
  if (kind === 'text') {
    const texts = descendants.filter(isCompatible)
    if (texts.length === 1) return texts[0].componentKey || texts[0].id
  }
  return undefined
}
