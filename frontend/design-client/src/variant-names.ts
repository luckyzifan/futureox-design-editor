/** Variant axis/value validation shared by document admission, FIG import and
 * variant-binding paths. `.fig` serializes variants as `Key=Value` joined by
 * `, `, so names that cannot be represented without ambiguity fail closed. */
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode } from './model'
import { localizedRuntimeError } from './runtime-error-i18n'
import { utf8ByteLength } from './shared/encoding'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { isInheritedInstanceSublayer } from './slot-content-ancestry'
import { migrateVariantAxisBindings } from './variant-binding-paths'

const VARIANT_AXIS_ORDER_KEY = 'figmaVariantAxisOrder'
const SKETCH_VARIANT_CATALOG_KEY = 'sketchVariantProperties'

export const FORBIDDEN_VARIANT_AXES = new Set(['__proto__', 'constructor', 'prototype'])
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const DELIMITER = /[=,]/

export function validVariantAxisName(axis: unknown): axis is string {
  if (typeof axis !== 'string') return false
  const trimmed = axis.trim()
  return trimmed.length > 0 && trimmed === axis && utf8ByteLength(axis) <= 128 &&
    !FORBIDDEN_VARIANT_AXES.has(trimmed) && !CONTROL.test(axis) && !DELIMITER.test(axis)
}

export function validVariantValue(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && utf8ByteLength(value) <= 128 &&
    !CONTROL.test(value) && !DELIMITER.test(value)
}

export function validVariantMap(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(value as Record<string, unknown>).every(([axis, item]) =>
    validVariantAxisName(axis) && validVariantValue(item))
}

/** True when `id` is an inherited child inside a component instance rather than
 * the instance root or user-authored `slotContents` layers. Both single-layer
 * and batch renames refuse inherited sublayers while allowing authored slots. */
export function isInstanceSublayer(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string> = allParents(doc),
): boolean {
  return isInheritedInstanceSublayer(doc, id, parents)
}

export function parseVariantName(name: string): Record<string, string> | undefined {
  if (!name.includes('=')) return undefined
  const map: Record<string, string> = {}
  for (const part of name.split(',')) {
    const at = part.indexOf('=')
    if (at <= 0 || at === part.length - 1) return undefined
    const key = part.slice(0, at).trim()
    const value = part.slice(at + 1).trim()
    if (!validVariantAxisName(key) || !validVariantValue(value) || Object.hasOwn(map, key))
      return undefined
    map[key] = value
  }
  const count = Object.keys(map).length
  return count > 0 && count <= 16 ? map : undefined
}

export function formatVariantName(variants: Readonly<Record<string, string>>): string {
  const entries = Object.entries(variants).filter(([axis, value]) =>
    validVariantAxisName(axis) && validVariantValue(value))
  return entries.map(([axis, value]) => `${axis.trim()}=${value.trim()}`).join(', ')
}

function ownerComponentSet(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string>,
): DesignNode | undefined {
  let current = parents.get(nodeId)
  for (let depth = 0; current && depth < 128; depth++) {
    const parent = doc.nodes[current]
    if (!parent) break
    if (parent.componentSet) return parent
    if (parent.kind !== 'section' || parent.component || parent.instance) break
    current = parents.get(parent.id)
  }
  return undefined
}

function componentSetMembers(doc: DesignDocument, set: DesignNode): DesignNode[] {
  const members: DesignNode[] = []
  const queue = [...set.children].reverse()
  const visited = new Set<string>()
  while (queue.length) {
    const id = queue.pop()
    if (!id || visited.has(id)) continue
    visited.add(id)
    const child = doc.nodes[id]
    if (!child) continue
    if (child.component) {
      members.push(child)
    } else if (child.kind === 'section' && !child.componentSet && !child.instance && !child.instanceOrigin) {
      for (let i = child.children.length - 1; i >= 0; i--) queue.push(child.children[i])
    }
  }
  return members
}

function diffVariantAxes(
  previous: Readonly<Record<string, string>>,
  next: Readonly<Record<string, string>>,
): { renames: Map<string, string>; removed: Set<string> } {
  const removedKeys = Object.keys(previous).filter(axis => !Object.hasOwn(next, axis))
  const addedKeys = Object.keys(next).filter(axis => !Object.hasOwn(previous, axis))
  const renames = new Map<string, string>()
  const usedAdded = new Set<string>()

  for (const oldAxis of removedKeys) {
    const value = previous[oldAxis]
    const matchingRemoved = removedKeys.filter(key => previous[key] === value)
    if (matchingRemoved.length !== 1) continue
    const matchingAdded = addedKeys.filter(key => !usedAdded.has(key) && next[key] === value)
    if (matchingAdded.length === 1) {
      renames.set(oldAxis, matchingAdded[0])
      usedAdded.add(matchingAdded[0])
    }
  }

  const remainingRemoved = removedKeys.filter(axis => !renames.has(axis))
  const remainingAdded = addedKeys.filter(axis => !usedAdded.has(axis))
  if (remainingRemoved.length > 0 && remainingRemoved.length === remainingAdded.length) {
    for (let i = 0; i < remainingRemoved.length; i++) {
      renames.set(remainingRemoved[i], remainingAdded[i])
    }
  }

  const removed = new Set(removedKeys.filter(axis => !renames.has(axis)))
  return { renames, removed }
}

function syncComponentSetAxisMetadata(
  doc: DesignDocument,
  setNode: DesignNode,
  retiredRenames: ReadonlyMap<string, string>,
  retiredRemoved: ReadonlySet<string>,
): void {
  if (!retiredRenames.size && !retiredRemoved.size) return
  const rawOrder = readSketchNodeBinding(doc, setNode, VARIANT_AXIS_ORDER_KEY)
  if (rawOrder) {
    try {
      const parsed: unknown = JSON.parse(rawOrder)
      if (Array.isArray(parsed)) {
        let changed = false
        const mapped: string[] = []
        const seen = new Set<string>()
        for (const item of parsed) {
          if (typeof item !== 'string') continue
          if (retiredRemoved.has(item)) {
            changed = true
            continue
          }
          const renamed = retiredRenames.get(item)
          const target = renamed ?? item
          if (renamed !== undefined && renamed !== item) changed = true
          if (!seen.has(target)) {
            seen.add(target)
            mapped.push(target)
          } else {
            changed = true
          }
        }
        if (changed) setSketchNodeBinding(doc, setNode, VARIANT_AXIS_ORDER_KEY, JSON.stringify(mapped))
      }
    } catch (error) {
      void error
    }
  }
  const rawCatalog = readSketchNodeBinding(doc, setNode, SKETCH_VARIANT_CATALOG_KEY)
  if (rawCatalog) {
    try {
      const parsed: unknown = JSON.parse(rawCatalog)
      if (Array.isArray(parsed)) {
        const existingNames = new Set(
          parsed
            .map(entry => (entry && typeof entry === 'object' ? (entry as { name?: unknown }).name : undefined))
            .filter((name): name is string => typeof name === 'string'),
        )
        let changed = false
        const nextCatalog: unknown[] = []
        const emittedNames = new Set<string>()
        for (const entry of parsed) {
          if (!entry || typeof entry !== 'object' || typeof (entry as { name?: unknown }).name !== 'string') {
            nextCatalog.push(entry)
            continue
          }
          const record = entry as Record<string, unknown> & { name: string }
          if (retiredRemoved.has(record.name)) {
            changed = true
            continue
          }
          const renamed = retiredRenames.get(record.name)
          if (renamed !== undefined && renamed !== record.name) {
            changed = true
            if (existingNames.has(renamed) || emittedNames.has(renamed)) continue
            emittedNames.add(renamed)
            nextCatalog.push({ ...record, name: renamed })
            continue
          }
          if (emittedNames.has(record.name)) {
            changed = true
            continue
          }
          emittedNames.add(record.name)
          nextCatalog.push(record)
        }
        if (changed) setSketchNodeBinding(doc, setNode, SKETCH_VARIANT_CATALOG_KEY, JSON.stringify(nextCatalog))
      }
    } catch (error) {
      void error
    }
  }
}

function readVariantAxisOrder(doc: DesignDocument, setNode: DesignNode): string[] {
  const rawOrder = readSketchNodeBinding(doc, setNode, VARIANT_AXIS_ORDER_KEY)
  if (!rawOrder) return []
  try {
    const parsed: unknown = JSON.parse(rawOrder)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch (error) {
    void error
    return []
  }
}

function sameSortedAxes(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((axis, index) => axis === b[index])
}

const invalidName = '组件集内的变体名称必须包含有效的“属性=值”组合'
const axisMismatch = '同一组件集内的所有变体必须使用相同的属性轴，请同时调整该组件集下其他变体的名称'
const duplicateCombination = '同一组件集内存在重复的变体属性组合，请确保每个变体名称对应唯一组合'
const lockedLayer = '图层已锁定'

// Locked layers still allow a title-only rename. Compare by axis so a
// change in spacing or display order leaves the stored properties intact.
function sameVariantValues(member: DesignNode, next: Record<string, string>): boolean {
  const current = member.component?.variants ?? {}
  const axes = Object.keys(next)
  return axes.length === Object.keys(current).length &&
    axes.every(axis => Object.hasOwn(current, axis) && current[axis] === next[axis])
}

/** Keep a Figma variant member's `component.variants` map, instance
 * `componentVariants.*` bindings, and owning component-set axis metadata
 * synchronized when its layer name is edited into `Axis=Value, ...` syntax (#7301). */
export function syncVariantPropertiesFromName(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string> = allParents(doc),
  options?: { batchValidated?: boolean },
): boolean {
  const node = doc.nodes[nodeId]
  if (!node?.component) return false
  const ownerSet = ownerComponentSet(doc, nodeId, parents)
  if (!ownerSet) return false
  return applyVariantName(doc, node, ownerSet, parents, node.name, options?.batchValidated) === undefined
}

/** The layers panel and canvas submit a single editor transaction. Only
 * publish the title if the component set can adopt the same edit. */
export function renameLayerInDraft(doc: DesignDocument, node: DesignNode, name: string) {
  if (node.component) {
    const parents = allParents(doc)
    const set = ownerComponentSet(doc, node.id, parents)
    if (set) {
      const error = applyVariantName(doc, node, set, parents, name)
      if (error) throw localizedRuntimeError(error)
    }
  }
  node.name = name
}

function applyVariantName(
  doc: DesignDocument, node: DesignNode, ownerSet: DesignNode, parents: ReadonlyMap<string, string>,
  name: string, batchValidated = false,
): string | undefined {
  const nodeId = node.id
  const parsed = parseVariantName(name)
  if (!node.component || !parsed || !validVariantMap(parsed)) return invalidName
  if (isEffectivelyLocked(doc, nodeId, parents)) return sameVariantValues(node, parsed) ? undefined : lockedLayer
  const previousVariants = node.component.variants || {}
  const { renames, removed } = diffVariantAxes(previousVariants, parsed)
  const prevAxes = Object.keys(previousVariants).sort()
  const nextAxes = Object.keys(parsed).sort()
  const axesChanged = !sameSortedAxes(prevAxes, nextAxes)
  const renamedTargets = new Set(renames.values())
  const addedAxes = nextAxes.filter(axis => !Object.hasOwn(previousVariants, axis) && !renamedTargets.has(axis))
  const members = componentSetMembers(doc, ownerSet)
  const siblings = members.filter(member => member.id !== nodeId)
  const siblingUpdates = new Map<string, Record<string, string>>()

  if (axesChanged && siblings.length > 0 && !batchValidated) {
    // Adding a brand-new axis on a single variant cannot invent sibling values;
    // fail closed rather than leaving the component set in an axis-mismatched state.
    if (addedAxes.length > 0) return axisMismatch
    const seenCombinations = new Set<string>([
      JSON.stringify(nextAxes.map(axis => [axis, parsed[axis]])),
    ])
    for (const sibling of siblings) {
      if (isEffectivelyLocked(doc, sibling.id, parents)) return lockedLayer
      if (!sibling.component) return axisMismatch
      const sibPrev = sibling.component.variants || {}
      const sibNext: Record<string, string> = {}
      for (const [axis, value] of Object.entries(sibPrev)) {
        if (removed.has(axis)) continue
        const mapped = renames.get(axis) ?? axis
        if (Object.hasOwn(sibNext, mapped)) return axisMismatch
        sibNext[mapped] = value
      }
      const sibAxes = Object.keys(sibNext).sort()
      if (!sibAxes.length || !validVariantMap(sibNext) || !sameSortedAxes(sibAxes, nextAxes)) return axisMismatch
      const signature = JSON.stringify(nextAxes.map(axis => [axis, sibNext[axis]]))
      if (seenCombinations.has(signature)) return duplicateCombination
      seenCombinations.add(signature)
      siblingUpdates.set(sibling.id, sibNext)
    }
  }

  node.component.variants = parsed
  for (const [siblingId, sibNext] of siblingUpdates) {
    const sibling = doc.nodes[siblingId]
    if (sibling?.component) sibling.component.variants = sibNext
  }

  if (renames.size || removed.size) {
    const validAxisSet = new Set(Object.keys(parsed))
    const bindingUpdates = new Map<string, { renames: Map<string, string>; removed: Set<string>; validAxes: Set<string> }>([
      [nodeId, { renames, removed, validAxes: validAxisSet }],
    ])
    for (const siblingId of siblingUpdates.keys()) {
      bindingUpdates.set(siblingId, { renames, removed, validAxes: validAxisSet })
    }
    migrateVariantAxisBindings(doc, bindingUpdates)
    const remainingAxes = new Set<string>()
    for (const member of members) {
      for (const axis of Object.keys(member.component?.variants || {})) remainingAxes.add(axis)
    }
    const retiredRenames = new Map<string, string>()
    for (const [oldAxis, newAxis] of renames) {
      if (!remainingAxes.has(oldAxis)) retiredRenames.set(oldAxis, newAxis)
    }
    const retiredRemoved = new Set<string>()
    for (const oldAxis of removed) {
      if (!remainingAxes.has(oldAxis)) retiredRemoved.add(oldAxis)
    }
    syncComponentSetAxisMetadata(doc, ownerSet, retiredRenames, retiredRemoved)
  }

  for (const siblingId of siblingUpdates.keys()) {
    syncVariantNameFromProperties(doc, siblingId, parents)
  }
}

/** Pre-validate component-set variant axis consistency and combination
 * uniqueness before committing a batch rename so conflicts fail during preview
 * instead of surfacing only at Rust document validation (#7401). */
export function validateVariantRenameBatch(
  doc: DesignDocument,
  plannedNames: ReadonlyMap<string, string>,
  parents: ReadonlyMap<string, string> = allParents(doc),
): void {
  const affectedSets = new Map<string, DesignNode>()
  for (const id of plannedNames.keys()) {
    const node = doc.nodes[id]
    if (!node?.component) continue
    const set = ownerComponentSet(doc, id, parents)
    if (set) affectedSets.set(set.id, set)
  }
  for (const set of affectedSets.values()) {
    const members = componentSetMembers(doc, set)
    let expectedAxes: string[] | undefined
    const seenCombinations = new Set<string>()
    for (const member of members) {
      const plannedName = plannedNames.get(member.id)
      let variants: Record<string, string>
      if (plannedName !== undefined) {
        const parsed = parseVariantName(plannedName)
        if (!parsed || !validVariantMap(parsed)) {
          throw localizedRuntimeError(invalidName)
        }
        if (plannedName !== member.name && isEffectivelyLocked(doc, member.id, parents) && !sameVariantValues(member, parsed))
          throw localizedRuntimeError(lockedLayer)
        variants = parsed
      } else {
        variants = member.component?.variants || {}
      }
      const axes = Object.keys(variants).sort()
      if (!axes.length) {
        throw localizedRuntimeError(invalidName)
      }
      if (
        expectedAxes &&
        (axes.length !== expectedAxes.length || axes.some((axis, idx) => axis !== expectedAxes?.[idx]))
      ) {
        throw localizedRuntimeError(axisMismatch)
      }
      expectedAxes = axes
      const signature = JSON.stringify(axes.map(axis => [axis, variants[axis]]))
      if (seenCombinations.has(signature)) {
        throw localizedRuntimeError(duplicateCombination)
      }
      seenCombinations.add(signature)
    }
  }
}

/** Keep a Figma variant member's layer name synchronized with its
 * `component.variants` property map (`Prop=Val, Prop2=Val2`). */
export function syncVariantNameFromProperties(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string> = allParents(doc),
): boolean {
  const node = doc.nodes[nodeId]
  if (!node?.component) return false
  const ownerSet = ownerComponentSet(doc, nodeId, parents)
  if (!ownerSet) return false
  const variants = node.component.variants
  const preferredOrder = readVariantAxisOrder(doc, ownerSet).filter(axis => Object.hasOwn(variants, axis))
  const orderedKeys = [...new Set([...preferredOrder, ...Object.keys(variants)])]
  const ordered = Object.fromEntries(orderedKeys.map(axis => [axis, variants[axis]]))
  const formatted = formatVariantName(ordered)
  if (!formatted) return false
  node.name = formatted
  return true
}
