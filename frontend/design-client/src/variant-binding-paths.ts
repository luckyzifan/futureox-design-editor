/** Authored `componentVariants.<axis>` binding paths and instance-scoped
 * storage helpers. Pure document mutations; callers run them inside an
 * Editor change so validation, history and persistence remain atomic. */
import type { DesignDocument, DesignNode } from './model'
import { validVariantAxisName } from './variant-names'

export const VARIANT_BINDING_PREFIX = 'componentVariants.'

export function validVariantBindingAxis(axis: string): boolean {
  return validVariantAxisName(axis)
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
 * that the kernel projects onto materialized nested instances. Explicit
 * override `bindings` (including `{}`) take precedence over stale `node.bindings`. */
export function effectiveVariantBindingMap(doc: DesignDocument, node: DesignNode): Record<string, string> {
  if (node.instanceOrigin) {
    const owner = doc.nodes[node.instanceOrigin.owner]
    const fields = owner?.instance?.overrides?.[node.instanceOrigin.key]
    if (fields && Object.hasOwn(fields, 'bindings')) {
      const installed = plainRecord(fields.bindings)
      if (installed !== undefined) return { ...installed }
    }
    return node.bindings ? { ...node.bindings } : {}
  }
  if (node.instance) {
    const rootFields = node.instance.overrides?.$root
    if (rootFields && Object.hasOwn(rootFields, 'bindings')) {
      const rootBindings = plainRecord(rootFields.bindings)
      if (rootBindings !== undefined) {
        if (Object.keys(rootBindings).length === 0) return {}
        return { ...(node.bindings || {}), ...rootBindings }
      }
    }
  }
  return node.bindings ? { ...node.bindings } : {}
}

function setNodeBindings(node: DesignNode, bindings: Record<string, string>) {
  if (Object.keys(bindings).length) node.bindings = bindings
  else delete node.bindings
}

function sameBindingRecord(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
): boolean {
  const entriesA = a ? Object.entries(a) : []
  const entriesB = b ? Object.entries(b) : []
  if (entriesA.length !== entriesB.length) return false
  for (const [key, value] of entriesA) {
    if (!b || !Object.hasOwn(b, key) || b[key] !== value) return false
  }
  return true
}

function writeOverrideBindings(
  doc: DesignDocument,
  ownerId: string,
  key: string,
  bindings: Record<string, string>,
  sourceBindings?: Record<string, string>,
) {
  const owner = doc.nodes[ownerId]
  if (!owner?.instance) return
  const overrides = { ...(owner.instance.overrides || {}) }
  const fields = { ...(overrides[key] || {}) }
  if (sameBindingRecord(bindings, sourceBindings)) {
    delete fields.bindings
  } else if (Object.keys(bindings).length) {
    fields.bindings = bindings
  } else if (sourceBindings && Object.keys(sourceBindings).length) {
    fields.bindings = {}
  } else {
    delete fields.bindings
  }
  if (Object.keys(fields).length) overrides[key] = fields
  else delete overrides[key]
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
  const variables = doc.designSystem?.variables
  const variable = typeof variableId === 'string' && variables && Object.hasOwn(variables, variableId)
    ? variables[variableId]
    : undefined
  if (!variable) throw new Error('变量不存在')
  if (!['string', 'number', 'boolean'].includes(variable.kind)) {
    throw new Error('变体轴变量必须为字符串、数字或布尔类型')
  }
  if (node.instanceOrigin) {
    const owner = doc.nodes[node.instanceOrigin.owner]
    if (!owner?.instance) throw new Error('实例引用无效')
    const sourceBindings = plainRecord(doc.nodes[node.instanceOrigin.source]?.bindings)
    const next = { ...effectiveVariantBindingMap(doc, node), [path]: variableId }
    node.bindings = next
    writeOverrideBindings(doc, node.instanceOrigin.owner, node.instanceOrigin.key, next, sourceBindings)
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
    const sourceBindings = plainRecord(doc.nodes[node.instanceOrigin.source]?.bindings)
    const bindings = effectiveVariantBindingMap(doc, node)
    const had = Object.hasOwn(bindings, path) ||
      Object.hasOwn(plainRecord(owner.instance.overrides?.[node.instanceOrigin.key]?.bindings) || {}, path)
    if (!had) return false
    delete bindings[path]
    changed = true
    setNodeBindings(node, bindings)
    writeOverrideBindings(doc, node.instanceOrigin.owner, node.instanceOrigin.key, bindings, sourceBindings)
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

function variantSetMemberIds(doc: DesignDocument, setId: string): Set<string> {
  const members = new Set<string>()
  const set = doc.nodes[setId]
  if (!set) return members
  const queue = [...set.children].reverse()
  const visited = new Set<string>()
  while (queue.length) {
    const id = queue.pop()
    if (id === undefined) continue
    if (visited.has(id)) continue
    visited.add(id)
    const node = doc.nodes[id]
    if (!node) continue
    if (node.component) {
      members.add(id)
      continue
    }
    if (node.kind === 'section' && !node.componentSet && !node.instance && !node.instanceOrigin) {
      for (let i = node.children.length - 1; i >= 0; i--) queue.push(node.children[i])
    }
  }
  return members
}

/** Mirror the authored template path aliases used by nested overrides. */
function templateMapFor(doc: DesignDocument, root: string, depth = 0): Map<string, string> {
  const result = new Map<string, string>()
  if (depth > 16) return result
  const visit = (id: string, key: string, level: number) => {
    const node = doc.nodes[id]
    if (!node || level > 16) return
    result.set(key, id)
    result.set(id, id)
    if (!node.instance) {
      for (const child of node.children) {
        const childNode = doc.nodes[child]
        if (childNode) visit(child, childNode.componentKey || child, level + 1)
      }
    } else if (key !== '$root') {
      if (node.children.length) {
        const walkNested = (childId: string, innerDepth: number) => {
          const child = doc.nodes[childId]
          if (!child || innerDepth > 16) return
          const innerKey = child.instanceOrigin?.owner === id ? child.instanceOrigin.key : (child.componentKey || childId)
          result.set(`${key}/${innerKey}`, childId)
          for (const grand of child.children) walkNested(grand, innerDepth + 1)
        }
        for (const child of node.children) walkNested(child, depth + 1)
      } else if (doc.nodes[node.instance.componentId]?.component && node.instance.componentId !== root) {
        for (const [subKey, subId] of templateMapFor(doc, node.instance.componentId, depth + 1)) {
          if (subKey === '$root') continue
          const nestedPath = `${key}/${subKey}`
          if (!result.has(nestedPath)) result.set(nestedPath, subId)
        }
      }
    }
  }
  visit(root, '$root', 0)
  return result
}

function commitOverrideBindingsField(
  overrides: Record<string, Record<string, unknown>>,
  path: string,
  fields: Record<string, unknown>,
  next: Record<string, string>,
  sourceBindings?: Record<string, string>,
) {
  if (sameBindingRecord(next, sourceBindings)) {
    delete fields.bindings
  } else if (Object.keys(next).length) {
    fields.bindings = next
  } else if (sourceBindings && Object.keys(sourceBindings).length) {
    fields.bindings = {}
  } else {
    delete fields.bindings
  }
  if (!Object.keys(fields).length) delete overrides[path]
}

function resolveOverrideSourceBindings(
  doc: DesignDocument,
  node: DesignNode,
  path: string,
  materializedSources: ReadonlyMap<string, string>,
  templates: Map<string, Map<string, string>>,
): Record<string, string> | undefined {
  if (path === '$root') {
    const compId = node.instance?.componentId
    return compId ? plainRecord(doc.nodes[compId]?.bindings) : undefined
  }
  const directSource = materializedSources.get(`${node.id}\0${path}`)
  if (directSource) return plainRecord(doc.nodes[directSource]?.bindings)
  const origin = node.instanceOrigin
  if (origin) {
    const nestedSource = materializedSources.get(`${origin.owner}\0${origin.key}/${path}`)
    if (nestedSource) return plainRecord(doc.nodes[nestedSource]?.bindings)
  }
  const componentId = node.instance?.componentId
  if (!componentId) return undefined
  let map = templates.get(componentId)
  if (!map) {
    map = templateMapFor(doc, componentId)
    templates.set(componentId, map)
  }
  const targetId = map.get(path)
  return targetId ? plainRecord(doc.nodes[targetId]?.bindings) : undefined
}

type ScopedBindingUpdate = (bindings: Record<string, string>) => Record<string, string> | undefined

/** Mutate only binding storage whose target component belongs to `setId`.
 * Overrides on unrelated nested instances must never be rewritten. */
function updateVariantSetBindingPaths(doc: DesignDocument, setId: string, update: ScopedBindingUpdate) {
  const members = variantSetMemberIds(doc, setId)
  if (!members.size) return
  const materialized = new Map<string, string>()
  const materializedSources = new Map<string, string>()
  for (const node of Object.values(doc.nodes)) {
    const origin = node.instanceOrigin
    if (!origin) continue
    const key = `${origin.owner}\0${origin.key}`
    if (!materializedSources.has(key)) materializedSources.set(key, origin.source)
    if (node.instance && !materialized.has(key)) materialized.set(key, node.instance.componentId)
  }
  const templates = new Map<string, Map<string, string>>()
  const overrideTarget = (node: DesignNode, path: string, fields: Record<string, unknown>): string | undefined => {
    if (path === '$root') return node.instance?.componentId
    const swapped = fields.swapComponent
    if (typeof swapped === 'string' && doc.nodes[swapped]?.component) return swapped
    const direct = materialized.get(`${node.id}\0${path}`)
    if (direct) return direct
    const origin = node.instanceOrigin
    if (origin && materialized.has(`${origin.owner}\0${origin.key}/${path}`))
      return materialized.get(`${origin.owner}\0${origin.key}/${path}`)
    const componentId = node.instance?.componentId
    if (!componentId) return undefined
    let map = templates.get(componentId)
    if (!map) {
      map = templateMapFor(doc, componentId)
      templates.set(componentId, map)
    }
    const targetId = map.get(path)
    if (!targetId) return undefined
    const target = doc.nodes[targetId]
    if (target?.instance) return target.instance.componentId
    return undefined
  }
  for (const node of Object.values(doc.nodes)) {
    if (!node.instance) continue
    const ownBelongs = members.has(node.instance.componentId)
    if (ownBelongs && node.bindings) {
      const current = plainRecord(node.bindings)
      if (current) {
        const next = update(current)
        if (next) setNodeBindings(node, next)
      }
    }
    const overrides = node.instance.overrides
    if (!overrides) continue
    for (const [path, fields] of Object.entries(overrides)) {
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue
      const current = plainRecord((fields as { bindings?: unknown }).bindings)
      if (!current) continue
      const belongs = path === '$root' ? ownBelongs : members.has(overrideTarget(node, path, fields) || '')
      if (!belongs) continue
      const next = update(current)
      if (!next) continue
      const sourceBindings = resolveOverrideSourceBindings(doc, node, path, materializedSources, templates)
      commitOverrideBindingsField(
        overrides as Record<string, Record<string, unknown>>,
        path,
        fields as Record<string, unknown>,
        next,
        sourceBindings,
      )
    }
  }
}

export type VariantAxisMigration = {
  renames: ReadonlyMap<string, string>
  removed: ReadonlySet<string>
  validAxes: ReadonlySet<string>
}

/** Migrate consumer bindings after a library update changed variant axes on
 * specific master components. Unrelated components in the same document are
 * left untouched, and nested override bindings are scoped to their own
 * resolved instance target. */
export function migrateVariantAxisBindings(
  doc: DesignDocument,
  migrations: ReadonlyMap<string, VariantAxisMigration>,
) {
  if (!migrations.size) return
  const materialized = new Map<string, string>()
  const materializedSources = new Map<string, string>()
  for (const node of Object.values(doc.nodes)) {
    const origin = node.instanceOrigin
    if (!origin) continue
    const key = `${origin.owner}\0${origin.key}`
    if (!materializedSources.has(key)) materializedSources.set(key, origin.source)
    if (node.instance && !materialized.has(key)) materialized.set(key, node.instance.componentId)
  }
  const templates = new Map<string, Map<string, string>>()
  const overrideComponent = (node: DesignNode, path: string, fields: Record<string, unknown>): string | undefined => {
    if (path === '$root') return node.instance?.componentId
    const swapped = fields.swapComponent
    if (typeof swapped === 'string' && doc.nodes[swapped]?.component) return swapped
    const direct = materialized.get(`${node.id}\0${path}`)
    if (direct) return direct
    const origin = node.instanceOrigin
    if (origin && materialized.has(`${origin.owner}\0${origin.key}/${path}`))
      return materialized.get(`${origin.owner}\0${origin.key}/${path}`)
    const componentId = node.instance?.componentId
    if (!componentId) return undefined
    let map = templates.get(componentId)
    if (!map) {
      map = templateMapFor(doc, componentId)
      templates.set(componentId, map)
    }
    const targetId = map.get(path)
    if (!targetId) return undefined
    const target = doc.nodes[targetId]
    if (target?.instance) return target.instance.componentId
    return undefined
  }
  const reconcile = (
    bindings: Record<string, string>,
    componentId: string | undefined,
  ): Record<string, string> | undefined => {
    if (!componentId) return undefined
    const migration = migrations.get(componentId)
    if (!migration) return undefined
    const next: Record<string, string> = {}
    let changed = false
    for (const [path, variableId] of Object.entries(bindings)) {
      if (!isVariantPath(path)) {
        next[path] = variableId
        continue
      }
      const axis = variantBindingAxis(path)
      if (axis === undefined) {
        changed = true
        continue
      }
      if (migration.removed.has(axis)) {
        changed = true
        continue
      }
      const renamed = migration.renames.get(axis)
      const targetAxis = renamed ?? axis
      if (!migration.validAxes.has(targetAxis)) {
        changed = true
        continue
      }
      if (renamed !== undefined && renamed !== axis) changed = true
      next[`${VARIANT_BINDING_PREFIX}${targetAxis}`] = variableId
    }
    return changed ? next : undefined
  }
  for (const node of Object.values(doc.nodes)) {
    if (!node.instance) continue
    if (node.bindings) {
      const next = reconcile(node.bindings, node.instance.componentId)
      if (next) setNodeBindings(node, next)
    }
    for (const [path, fields] of Object.entries(node.instance.overrides)) {
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue
      const bindings = plainRecord((fields as { bindings?: unknown }).bindings)
      if (!bindings) continue
      const target = path === '$root'
        ? node.instance.componentId
        : overrideComponent(node, path, fields as Record<string, unknown>)
      const next = reconcile(bindings, target)
      if (!next) continue
      const sourceBindings = resolveOverrideSourceBindings(doc, node, path, materializedSources, templates)
      commitOverrideBindingsField(
        node.instance.overrides as Record<string, Record<string, unknown>>,
        path,
        fields as Record<string, unknown>,
        next,
        sourceBindings,
      )
    }
  }
}

/** Rename binding paths for one component set axis after an axis rename. */
export function renameVariantAxisBindingPaths(doc: DesignDocument, setId: string, oldAxis: string, newAxis: string) {
  if (oldAxis === newAxis) return
  const oldPath = variantBindingPath(oldAxis)
  const newPath = variantBindingPath(newAxis)
  updateVariantSetBindingPaths(doc, setId, bindings => {
    if (!Object.hasOwn(bindings, oldPath)) return undefined
    const next = { ...bindings }
    const value = next[oldPath]
    delete next[oldPath]
    next[newPath] = value
    return next
  })
}

/** Drop every binding for a deleted variant axis from one component set. */
export function removeVariantAxisBindingPaths(doc: DesignDocument, setId: string, axis: string) {
  const path = variantBindingPath(axis)
  updateVariantSetBindingPaths(doc, setId, bindings => {
    if (!Object.hasOwn(bindings, path)) return undefined
    const next = { ...bindings }
    delete next[path]
    return next
  })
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
    const sourceBindings = plainRecord(doc.nodes[node.instanceOrigin.source]?.bindings)
    const current = effectiveVariantBindingMap(doc, node)
    const { next, changed } = prune(current)
    if (!changed) return
    setNodeBindings(node, next)
    writeOverrideBindings(doc, node.instanceOrigin.owner, node.instanceOrigin.key, next, sourceBindings)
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
