/** Authored `componentVariants.<axis>` binding paths and instance-scoped
 * storage helpers. Pure document mutations; callers run them inside an
 * Editor change so validation, history and persistence remain atomic. */
import type { DesignDocument, DesignNode } from './model'

export const VARIANT_BINDING_PREFIX = 'componentVariants.'
const FORBIDDEN_AXES = new Set(['__proto__', 'constructor', 'prototype'])

export function validVariantBindingAxis(axis: string): boolean {
  return !!axis && axis.trim().length > 0 && axis.length <= 128 &&
    !FORBIDDEN_AXES.has(axis) && !/[\u0000-\u001f\u007f]/.test(axis)
}

export function variantBindingPath(axis: string): string {
  if (!validVariantBindingAxis(axis)) throw new Error('无效的变体轴名称')
  return `${VARIANT_BINDING_PREFIX}${axis}`
}

export function variantBindingAxis(path: string): string | undefined {
  if (!path.startsWith(VARIANT_BINDING_PREFIX)) return undefined
  const axis = path.slice(VARIANT_BINDING_PREFIX.length)
  return validVariantBindingAxis(axis) ? axis : undefined
}

function isVariantPath(path: string) {
  return path.startsWith(VARIANT_BINDING_PREFIX)
}

function plainRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>))
    if (typeof item === 'string') out[key] = item
  return out
}

/** Binding map applied to an instance node, including authored override maps
 * that the kernel projects onto materialized nested instances. */
export function effectiveVariantBindingMap(doc: DesignDocument, node: DesignNode): Record<string, string> {
  let base: Record<string, string> = {}
  if (node.instanceOrigin) {
    const owner = doc.nodes[node.instanceOrigin.owner]
    const fields = owner?.instance?.overrides?.[node.instanceOrigin.key]
    const installed = plainRecord(fields?.bindings)
    if (installed) base = { ...installed }
  } else if (node.instance) {
    const rootBindings = plainRecord(node.instance.overrides?.$root?.bindings)
    if (rootBindings) base = { ...rootBindings }
  }
  if (node.bindings) base = { ...base, ...node.bindings }
  return base
}

function setNodeBindings(node: DesignNode, bindings: Record<string, string>) {
  if (Object.keys(bindings).length) node.bindings = bindings
  else delete node.bindings
}

function writeOverrideBindings(doc: DesignDocument, ownerId: string, key: string, bindings: Record<string, string>) {
  const owner = doc.nodes[ownerId]
  if (!owner?.instance) return
  const overrides = { ...(owner.instance.overrides || {}) }
  const fields = { ...(overrides[key] || {}) }
  fields.bindings = bindings
  overrides[key] = fields
  doc.nodes[ownerId] = { ...owner, instance: { ...owner.instance, overrides } }
}

function removeRootOverrideBindingPath(doc: DesignDocument, node: DesignNode, path: string) {
  if (!node.instance?.overrides?.$root) return
  const rootFields = node.instance.overrides.$root
  const current = plainRecord(rootFields.bindings)
  if (!current || !Object.hasOwn(current, path)) return
  const next = { ...current }
  delete next[path]
  const nextRoot = { ...rootFields }
  if (Object.keys(next).length) nextRoot.bindings = next
  else delete nextRoot.bindings
  const overrides = { ...node.instance.overrides }
  if (Object.keys(nextRoot).length) overrides.$root = nextRoot
  else delete overrides.$root
  doc.nodes[node.id] = { ...node, instance: { ...node.instance, overrides } }
}

/** Bind one instance variant axis to a compatible scalar variable. */
export function writeVariantAxisBinding(doc: DesignDocument, instanceId: string, axis: string, variableId: string) {
  const node = doc.nodes[instanceId]
  if (!node?.instance) throw new Error('变体轴变量只能绑定到组件实例')
  const path = variantBindingPath(axis)
  if (node.instanceOrigin) {
    const owner = doc.nodes[node.instanceOrigin.owner]
    if (!owner?.instance) throw new Error('实例引用无效')
    const next = { ...effectiveVariantBindingMap(doc, node), [path]: variableId }
    node.bindings = next
    writeOverrideBindings(doc, node.instanceOrigin.owner, node.instanceOrigin.key, next)
  } else {
    node.bindings = { ...(node.bindings || {}), [path]: variableId }
    removeRootOverrideBindingPath(doc, node, path)
  }
  if (doc.schemaVersion < 4) doc.schemaVersion = 4 as DesignDocument['schemaVersion']
}

/** Remove one variant axis binding from the instance's effective storage. */
export function eraseVariantAxisBinding(doc: DesignDocument, instanceId: string, axis: string): boolean {
  const node = doc.nodes[instanceId]
  if (!node) return false
  const path = variantBindingPath(axis)
  let changed = false
  if (node.instanceOrigin) {
    const owner = doc.nodes[node.instanceOrigin.owner]
    if (!owner?.instance) return false
    const bindings = effectiveVariantBindingMap(doc, node)
    const had = Object.hasOwn(bindings, path) ||
      Object.hasOwn(plainRecord(owner.instance.overrides?.[node.instanceOrigin.key]?.bindings) || {}, path)
    if (!had) return false
    delete bindings[path]
    changed = true
    setNodeBindings(node, bindings)
    writeOverrideBindings(doc, node.instanceOrigin.owner, node.instanceOrigin.key, bindings)
  } else {
    if (node.bindings && Object.hasOwn(node.bindings, path)) {
      const next = { ...node.bindings }
      delete next[path]
      setNodeBindings(node, next)
      changed = true
    }
    const rootBefore = node.instance?.overrides?.$root?.bindings
    const rootHad = !!rootBefore && typeof rootBefore === 'object' && Object.hasOwn(rootBefore, path)
    removeRootOverrideBindingPath(doc, node, path)
    changed ||= rootHad
  }
  return changed
}

/** Rename every binding path referring to an axis after the variant axis is
 * renamed. */
export function renameVariantAxisBindingPaths(doc: DesignDocument, oldAxis: string, newAxis: string) {
  if (oldAxis === newAxis) return
  const oldPath = variantBindingPath(oldAxis)
  const newPath = variantBindingPath(newAxis)
  for (const node of Object.values(doc.nodes)) {
    if (node.bindings) {
      let changed = false
      const next = { ...node.bindings }
      if (Object.hasOwn(next, oldPath)) {
        const value = next[oldPath]
        delete next[oldPath]
        next[newPath] = value
        changed = true
      }
      if (changed) setNodeBindings(node, next)
    }
    if (node.instance?.overrides) {
      for (const fields of Object.values(node.instance.overrides)) {
        if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue
        const current = plainRecord((fields as { bindings?: unknown }).bindings)
        if (!current || !Object.hasOwn(current, oldPath)) continue
        const next = { ...current }
        const value = next[oldPath]
        delete next[oldPath]
        next[newPath] = value
        ;(fields as { bindings?: Record<string, string> }).bindings = next
      }
    }
  }
}

/** Drop every binding for a deleted variant axis from nodes and overrides. */
export function removeVariantAxisBindingPaths(doc: DesignDocument, axis: string) {
  const path = variantBindingPath(axis)
  for (const node of Object.values(doc.nodes)) {
    if (node.bindings && Object.hasOwn(node.bindings, path)) {
      const next = { ...node.bindings }
      delete next[path]
      setNodeBindings(node, next)
    }
    if (node.instance?.overrides) {
      for (const fields of Object.values(node.instance.overrides)) {
        if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue
        const current = plainRecord((fields as { bindings?: unknown }).bindings)
        if (!current || !Object.hasOwn(current, path)) continue
        const next = { ...current }
        delete next[path]
        if (Object.keys(next).length) (fields as { bindings?: Record<string, string> }).bindings = next
        else delete (fields as { bindings?: Record<string, string> }).bindings
      }
    }
  }
}

/** Remove variant bindings whose axis is absent from a replacement component. */
export function pruneVariantAxisBindings(doc: DesignDocument, instanceId: string, allowedAxes: ReadonlySet<string>) {
  const node = doc.nodes[instanceId]
  if (!node?.instance) return
  const prune = (input: Record<string, string>) => {
    const next: Record<string, string> = {}
    let changed = false
    for (const [path, variableId] of Object.entries(input)) {
      if (isVariantPath(path)) {
        const axis = variantBindingAxis(path)
        if (axis === undefined || !allowedAxes.has(axis)) {
          changed = true
          continue
        }
      }
      next[path] = variableId
    }
    return { next, changed }
  }
  if (node.instanceOrigin) {
    const owner = doc.nodes[node.instanceOrigin.owner]
    if (!owner?.instance) return
    const current = effectiveVariantBindingMap(doc, node)
    const { next, changed } = prune(current)
    if (!changed) return
    setNodeBindings(node, next)
    writeOverrideBindings(doc, node.instanceOrigin.owner, node.instanceOrigin.key, next)
    return
  }
  if (node.bindings) {
    const { next, changed } = prune(node.bindings)
    if (changed) setNodeBindings(node, next)
  }
  const rootBindings = plainRecord(node.instance.overrides?.$root?.bindings)
  if (rootBindings) {
    const { next, changed } = prune(rootBindings)
    if (changed) {
      const rootFields = { ...node.instance.overrides.$root }
      if (Object.keys(next).length) rootFields.bindings = next
      else delete rootFields.bindings
      const overrides = { ...node.instance.overrides }
      if (Object.keys(rootFields).length) overrides.$root = rootFields
      else delete overrides.$root
      doc.nodes[instanceId] = { ...node, instance: { ...node.instance, overrides } }
    }
  }
}
