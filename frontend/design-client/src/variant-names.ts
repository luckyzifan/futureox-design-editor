/** Variant axis/value validation shared by document admission, FIG import and
 * variant-binding paths. `.fig` serializes variants as `Key=Value` joined by
 * `, `, so names that cannot be represented without ambiguity fail closed. */
import { allParents } from './geometry'
import type { DesignDocument } from './model'
import { utf8ByteLength } from './shared/encoding'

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
 * the instance root itself. Both single-layer and batch renames refuse these. */
export function isInstanceSublayer(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string> = allParents(doc),
): boolean {
  for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at)) {
    const node = doc.nodes[at]
    if (node.instanceOrigin || (at !== id && node.instance)) return true
  }
  return false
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

function hasComponentSetOwner(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  let current = parents.get(nodeId)
  for (let depth = 0; current && depth < 128; depth++) {
    const parent = doc.nodes[current]
    if (!parent) break
    if (parent.componentSet) return true
    if (parent.kind !== 'section' || parent.component || parent.instance) break
    current = parents.get(parent.id)
  }
  return false
}

/** Keep a Figma variant member's `component.variants` map synchronized when its
 * layer name is edited into `Axis=Value, ...` syntax. */
export function syncVariantPropertiesFromName(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string> = allParents(doc),
): boolean {
  const node = doc.nodes[nodeId]
  if (!node?.component) return false
  if (!hasComponentSetOwner(doc, nodeId, parents)) return false
  const parsed = parseVariantName(node.name)
  if (!parsed || !validVariantMap(parsed)) return false
  node.component.variants = parsed
  return true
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
  if (!hasComponentSetOwner(doc, nodeId, parents)) return false
  const formatted = formatVariantName(node.component.variants)
  if (!formatted) return false
  node.name = formatted
  return true
}
