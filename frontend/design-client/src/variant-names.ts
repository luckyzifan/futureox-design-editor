/** Variant axis/value validation shared by document admission, FIG import and
 * variant-binding paths. `.fig` serializes variants as `Key=Value` joined by
 * `, `, so names that cannot be represented without ambiguity fail closed. */
import { allParents } from './geometry'
import type { DesignDocument, DesignNode } from './model'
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
  return typeof axis === 'string' && axis.trim().length > 0 && utf8ByteLength(axis) <= 128 &&
    !FORBIDDEN_VARIANT_AXES.has(axis) && !CONTROL.test(axis) && !DELIMITER.test(axis)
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

/** Keep a Figma variant member's `component.variants` map, instance
 * `componentVariants.*` bindings, and owning component-set axis metadata
 * synchronized when its layer name is edited into `Axis=Value, ...` syntax (#7301). */
export function syncVariantPropertiesFromName(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string> = allParents(doc),
): boolean {
  const node = doc.nodes[nodeId]
  if (!node?.component) return false
  const ownerSet = ownerComponentSet(doc, nodeId, parents)
  if (!ownerSet) return false
  const parsed = parseVariantName(node.name)
  if (!parsed || !validVariantMap(parsed)) return false
  const previousVariants = node.component.variants || {}
  const { renames, removed } = diffVariantAxes(previousVariants, parsed)
  node.component.variants = parsed
  if (renames.size || removed.size) {
    migrateVariantAxisBindings(
      doc,
      new Map([[nodeId, { renames, removed, validAxes: new Set(Object.keys(parsed)) }]]),
    )
    const remainingAxes = new Set<string>()
    for (const member of componentSetMembers(doc, ownerSet)) {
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
  return true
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
      const parsed = plannedName !== undefined ? parseVariantName(plannedName) : undefined
      const variants = parsed && validVariantMap(parsed) ? parsed : member.component?.variants || {}
      const axes = Object.keys(variants).sort()
      if (!axes.length) {
        throw new Error('组件集内的变体名称必须包含有效的“属性=值”组合')
      }
      if (
        expectedAxes &&
        (axes.length !== expectedAxes.length || axes.some((axis, idx) => axis !== expectedAxes?.[idx]))
      ) {
        throw new Error('同一组件集内的所有变体必须使用相同的属性轴，请同时调整该组件集下其他变体的名称')
      }
      expectedAxes = axes
      const signature = JSON.stringify(axes.map(axis => [axis, variants[axis]]))
      if (seenCombinations.has(signature)) {
        throw new Error('同一组件集内存在重复的变体属性组合，请确保每个变体名称对应唯一组合')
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
  if (!ownerComponentSet(doc, nodeId, parents)) return false
  const formatted = formatVariantName(node.component.variants)
  if (!formatted) return false
  node.name = formatted
  return true
}
