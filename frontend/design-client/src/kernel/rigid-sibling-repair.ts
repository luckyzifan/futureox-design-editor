import type { DesignDocument, Matrix } from '../model'

export function rigidSiblingInterval(children: readonly string[], ids: readonly string[]) {
  if (ids.length <= 16 || ids.length > 128) return false
  const selected = new Set(ids)
  if (selected.size !== ids.length) return false
  const first = children.findIndex(id => selected.has(id))
  if (first < 0) return false
  for (let index = first; index < first + ids.length; index++) {
    if (!selected.delete(children[index])) return false
  }
  return true
}

/** Classify the edit without changing its transforms. Fractional local
 * coordinates may differ in the last bits after parent-origin cancellation. */
export function rigidSelectionTranslation(
  before: DesignDocument, ids: readonly string[],
  patches: Readonly<Record<string, { transform?: Matrix } | null>>,
) {
  const base = before.nodes[ids[0]]?.transform
  const next = patches[ids[0]]?.transform
  if (!base || !next) return false
  const dx = next[4] - base[4], dy = next[5] - base[5]
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx === 0 && dy === 0) return false
  const agrees = (start: number, end: number, anchorStart: number, anchorEnd: number, offset: number) => {
    const roundoff = 4 * Number.EPSILON * Math.max(1, Math.abs(start), Math.abs(end), Math.abs(anchorStart), Math.abs(anchorEnd))
    return Math.abs(end - start - offset) <= roundoff
  }
  return ids.every(id => {
    const old = before.nodes[id], transform = patches[id]?.transform
    if (!old || !transform || old.children.length || old.effects.some(effect => effect.visible) ||
        old.mask || old.kind !== 'rectangle' && old.kind !== 'ellipse') return false
    const a = old.transform
    return Object.is(a[0], transform[0]) && Object.is(a[1], transform[1]) &&
      Object.is(a[2], transform[2]) && Object.is(a[3], transform[3]) &&
      agrees(a[4], transform[4], base[4], next[4], dx) && agrees(a[5], transform[5], base[5], next[5], dy)
  })
}

/** Classify the acknowledged pose on release from its current topology
 * and the preceding matrices. The native certificate supplies coverage. */
export function rigidSiblingRepair(
  current: DesignDocument, pageId: string, previous: Readonly<Record<string, { transform: Matrix }>>,
) {
  const ids = Object.keys(previous)
  const page = current.pages.find(page => page.id === pageId)
  const parent = Object.values(current.nodes).find(node => node.children.includes(ids[0]))
  return !!page && !!parent && (parent.kind === 'group' || parent.kind === 'frame') &&
    (page.children.includes(parent.id) || page.children.some(id => current.nodes[id]?.children.includes(parent.id))) &&
    rigidSiblingInterval(parent.children, ids) && rigidSelectionTranslation(current, ids, previous)
}
