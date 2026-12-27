import type { Bounds, Matrix } from '../model'
import type { RepeatTransform } from '../repeat-transforms'
import { inverse, multiply, translate } from './affine'
import type { CommandProfile } from './profiles'

export interface TransformPatch { id: string; transform: Matrix }
export interface ChildListPlan { profile: CommandProfile; lists: { parent: string; children: string[] }[] }
/** Wrapping uses the shared parent-local geometry basis and admitted minimum dimensions. */
export function planContainerPlacement(profile: CommandProfile, box: Bounds, _parentWorld: Matrix) {
  if (
    !Number.isFinite(box.x) ||
    !Number.isFinite(box.y) ||
    !Number.isFinite(box.width) ||
    !Number.isFinite(box.height)
  ) {
    throw Error('Invalid container placement bounds')
  }
  return { transform: translate(box.x, box.y), width: Math.max(.01, box.width), height: Math.max(.01, box.height) }
}
export function reparentedTransform(parentWorld: Matrix, childWorld: Matrix): Matrix {
  return multiply(inverse(parentWorld), childWorld)
}
/** Pure list rewriting after adapter validation. No node lookup, locks, identity
 * generation, authority, selection, publication or history. Supplied lists are
 * copied; the target insertion index uses the list AFTER all removals. */
export function planChildReparent(profile: CommandProfile, moving: readonly { id: string; parent: string }[], lists: readonly { parent: string; children: readonly string[] }[], target: string, index?: number): ChildListPlan {
  if (new Set(moving.map(entry => entry.id)).size !== moving.length) throw Error('Duplicate reparent child')
  if (new Set(lists.map(list => list.parent)).size !== lists.length) throw Error('Duplicate reparent parent')
  // Group removals once. UI ungroup has no MCP target-count limit, so never
  // rescan/splice a source list for each moving child (quadratic for big groups).
  const removals = new Map<string, Set<string>>()
  for (const entry of moving) {
    let ids = removals.get(entry.parent)
    if (!ids) { ids = new Set(); removals.set(entry.parent, ids) }
    ids.add(entry.id)
  }
  const changed = new Map<string, string[]>()
  for (const list of lists) {
    const pending = removals.get(list.parent), children: string[] = []
    // Delete exactly the first occurrence, matching the legacy indexOf/splice
    // semantics even for an invalid list supplied to this pure helper.
    for (const id of list.children) if (!pending?.delete(id)) children.push(id)
    changed.set(list.parent, children)
  }
  if (!changed.has(target)) throw Error('Missing reparent target')
  for (const ids of removals.values()) if (ids.size) throw Error('Missing reparent child')
  const destination = changed.get(target)!
  if (index !== undefined && (!Number.isSafeInteger(index) || index < 0 || index > destination.length)) throw Error('Invalid reparent index')
  const at = index ?? destination.length, inserted = new Array<string>(destination.length + moving.length)
  for (let i = 0; i < at; i++) inserted[i] = destination[i]
  for (let i = 0; i < moving.length; i++) inserted[at + i] = moving[i].id
  for (let i = at; i < destination.length; i++) inserted[moving.length + i] = destination[i]
  changed.set(target, inserted)
  return { profile, lists: [...changed].map(([parent, children]) => ({ parent, children })) }
}

const clampRepeatCoord = (value: number) => {
  const clamped = Math.max(-1e7, Math.min(1e7, value))
  return Object.is(clamped, -0) ? 0 : clamped
}

/** Keep a radial/rotated repeat array traveling rigidly with its source node when translated in parent coordinates (#5024). */
export function translateRepeatPivot(repeat: RepeatTransform, dx: number, dy: number): RepeatTransform {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return repeat
  return {
    ...repeat,
    pivot: {
      x: clampRepeatCoord(repeat.pivot.x + dx),
      y: clampRepeatCoord(repeat.pivot.y + dy),
    },
  }
}

/** Map a repeat's parent-space pivot, linear translation step, and rotation
 * handedness through an affine matrix (used when reparenting, duplicating, or
 * transforming a source layer). */
export function transformRepeatPivot(repeat: RepeatTransform, matrix: Matrix): RepeatTransform {
  const px = matrix[0] * repeat.pivot.x + matrix[2] * repeat.pivot.y + matrix[4]
  const py = matrix[1] * repeat.pivot.x + matrix[3] * repeat.pivot.y + matrix[5]
  const tx = matrix[0] * repeat.translation.x + matrix[2] * repeat.translation.y
  const ty = matrix[1] * repeat.translation.x + matrix[3] * repeat.translation.y
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(det)) return repeat
  const rotation = det < 0 && repeat.rotation !== 0 ? -repeat.rotation : repeat.rotation
  return {
    ...repeat,
    pivot: {
      x: clampRepeatCoord(px),
      y: clampRepeatCoord(py),
    },
    translation: {
      x: clampRepeatCoord(tx),
      y: clampRepeatCoord(ty),
    },
    rotation,
  }
}

/** Update a node's transform and keep its parent-space repeat aligned. */
export function setNodeTransformWithRepeat(node: { transform: Matrix; repeat?: RepeatTransform }, nextTransform: Matrix): void {
  if (node.repeat) node.repeat = repeatAfterLocalTransform(node.transform, nextTransform, node.repeat)
  node.transform = nextTransform
}

/** Translate a node in parent coordinates and shift its repeat pivot by the same delta. */
export function translateNodeWithRepeat(node: { transform: Matrix; repeat?: RepeatTransform }, dx: number, dy: number): void {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return
  const nextX = node.transform[4] + dx
  const nextY = node.transform[5] + dy
  if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return
  if (node.repeat) node.repeat = translateRepeatPivot(node.repeat, dx, dy)
  node.transform[4] = nextX
  node.transform[5] = nextY
}

/** Update a node's repeat pivot when its parent-local transform changes from `before` to `after`. */
export function repeatAfterLocalTransform(before: Matrix, after: Matrix, repeat: RepeatTransform): RepeatTransform {
  if (
    Math.abs(before[0] - after[0]) <= 1e-12 &&
    Math.abs(before[1] - after[1]) <= 1e-12 &&
    Math.abs(before[2] - after[2]) <= 1e-12 &&
    Math.abs(before[3] - after[3]) <= 1e-12
  ) {
    return translateRepeatPivot(repeat, after[4] - before[4], after[5] - before[5])
  }
  const det = before[0] * before[3] - before[1] * before[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return translateRepeatPivot(repeat, after[4] - before[4], after[5] - before[5])
  }
  const invBefore: Matrix = [
    before[3] / det,
    -before[1] / det,
    -before[2] / det,
    before[0] / det,
    (before[2] * before[5] - before[3] * before[4]) / det,
    (before[1] * before[4] - before[0] * before[5]) / det,
  ]
  return transformRepeatPivot(repeat, multiply(after, invBefore))
}
