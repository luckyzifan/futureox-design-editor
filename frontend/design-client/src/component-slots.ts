/** Free-content slots are authored trees owned by an instance, not component swaps. */
import { container, identity, uid, type DesignDocument, type DesignNode, type Matrix } from './model'
import { cloneValue } from './draft'
import { SelectionCommandError } from './commands/selection-command'
import { allParents, worldMatrix, multiply, inverse } from './geometry'
import { definitionOwner, templateMap } from './components'
import { localizedRuntimeError } from './runtime-error-i18n'
import { parentRebaseMatrix, rebaseAnimationTracksForReparent } from './animation-rebase'
import { clearGridPlacement, clearNonLayoutSizing } from './layout-sizing'
import { setNodeTransformWithRepeat } from './repeat-transforms'

const safe = (s: string) => !!s.trim() && s.length <= 128 && !['__proto__', 'prototype', 'constructor'].includes(s) && !/[\x00-\x1f\x7f]/.test(s)
function unlocked(d: DesignDocument, id: string, parents = allParents(d)) {
  const seen = new Set<string>()
  for (let at: string | undefined = id; at && d.nodes[at]; at = parents.get(at)) {
    if (seen.has(at)) throw localizedRuntimeError('插槽层级存在循环引用')
    seen.add(at)
    if (d.nodes[at].locked) throw localizedRuntimeError('插槽内容或其父级已锁定')
  }
}
export function slotContentIds(d: DesignDocument): Set<string> {
  const result = new Set<string>()
  const walk = (id: string, depth: number) => {
    if (depth > 64) throw new Error('Slot content depth exceeded')
    if (result.has(id)) return
    result.add(id)
    d.nodes[id]?.children.forEach(c => walk(c, depth + 1))
  }
  for (const n of Object.values(d.nodes)) for (const roots of Object.values(n.instance?.slotContents || {})) roots.forEach(id => walk(id, 0))
  return result
}
export function declareSlot(d: DesignDocument, targetId: string, name: string, slotId = name) {
  if (!safe(name) || !safe(slotId)) throw new Error('Invalid slot name or ID')
  const owner = definitionOwner(d, targetId), target = d.nodes[targetId]
  if (!owner || owner === targetId || !container(target) || target.instance || target.instanceOrigin) throw new Error('Choose a container inside a main component')
  unlocked(d, targetId)
  const c = d.nodes[owner].component!, slots = c.slots ?? {}
  if (Object.hasOwn(slots, slotId) && slots[slotId].targetKey !== (target.componentKey || targetId) &&
      Object.values(d.nodes).some(n => n.instance?.componentId === owner && n.instance.slotContents?.[slotId]?.length))
    throw new Error('Reset or detach assigned instances before moving this slot')
  if (Object.keys(slots).length >= 128 && !Object.hasOwn(slots, slotId)) throw new Error('Slot budget exceeded')
  const targetKey = target.componentKey || targetId
  for (const [id, slot] of Object.entries(slots)) if (id !== slotId && (slot.name === name || slot.targetKey === targetKey)) throw new Error('Duplicate slot name or target')
  // Nested declarations would hide each other's assignments.
  const parents = allParents(d), targets = templateMap(d, owner)
  for (const slot of Object.values(slots)) {
    const other = targets.get(slot.targetKey)
    for (const [a, b] of [[targetId, other], [other, targetId]]) {
      let at = a && parents.get(a)
      while (at && at !== owner) { if (at === b) throw new Error('Slots cannot be nested'); at = parents.get(at) }
    }
  }
  slots[slotId] = { name, targetKey }
  c.slots = slots
  return slotId
}
function owningPageId(d: DesignDocument, id: string, parents: Map<string, string>): string | undefined {
  let at: string | undefined = id
  const seen = new Set<string>()
  while (at) {
    if (seen.has(at)) throw new Error('Cyclic slot ancestry')
    seen.add(at)
    const parent = parents.get(at)
    if (!parent) break
    at = parent
  }
  return at && d.pages.some(p => p.id === at) ? at : undefined
}

function parentWorld(d: DesignDocument, parentId: string | undefined, parents: Map<string, string>): Matrix {
  return parentId && d.nodes[parentId] ? worldMatrix(d, parentId, parents) : identity()
}

function cleanReleasedSlotNode(node: DesignNode) {
  if (node.sizing) {
    const cleaned = clearNonLayoutSizing(node.sizing)
    if (cleaned) node.sizing = cleaned
    // A released page root has no container alignment. Preserve omission
    // across reset, replacement and instance detachment.
    const sizing: Partial<typeof node.sizing> = node.sizing
    delete sizing.alignSelf
  }
  if (node.constraints) {
    node.constraints = { ...node.constraints, referenceWidth: null, referenceHeight: null }
  }
}

export function assignSlot(d: DesignDocument, instanceId: string, slotId: string, roots: string[] | null) {
  const owner = d.nodes[instanceId], spec = owner?.instance
  const isClearing = roots === null || roots.length === 0
  if (!spec || (!isClearing && (owner.instanceOrigin || definitionOwner(d, instanceId)))) {
    throw new Error('Choose an outer instance outside a main component')
  }
  const slots = d.nodes[spec.componentId]?.component?.slots
  const declaration = slots && Object.hasOwn(slots,slotId) ? slots[slotId] : undefined
  if (!declaration) throw new Error('Unknown component slot')
  unlocked(d, instanceId)
  if (roots?.length === 0) roots = null
  const parents = allParents(d)
  const previous = spec.slotContents && Object.hasOwn(spec.slotContents,slotId) ? spec.slotContents[slotId] : []
  const instancePageId = owningPageId(d, instanceId, parents)
  const page = instancePageId ? d.pages.find(p => p.id === instancePageId) : undefined
  if (!page || !instancePageId) throw new Error('Instance has no page')
  let host = Object.values(d.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.key === declaration.targetKey)
  if (host) unlocked(d, host.id, parents)
  let syntheticSourceId: string | undefined
  if (!host) {
    const sourceId = templateMap(d, spec.componentId).get(declaration.targetKey)
    if (!sourceId || !container(d.nodes[sourceId])) throw new Error('Missing slot target')
    syntheticSourceId = sourceId
  }
  const rootSet = roots ? new Set(roots) : undefined
  if (roots && (roots.length > 20000 || (rootSet && rootSet.size !== roots.length))) throw new Error('Invalid slot roots')
  const previousSet = new Set(previous)
  const allAssigned = slotContentIds(d)
  for (const id of roots || []) {
    const n = d.nodes[id]
    if (!n || n.instanceOrigin || n.component || n.componentSet || definitionOwner(d, id, parents)) throw new Error('Slot content must be an authored subtree')
    if (n.kind === 'section' || n.kind === 'slice') throw new SelectionCommandError('invalid_parent', 'Sections and slices cannot be assigned to component slots')
    unlocked(d, id, parents)
    const visited = new Set<string>()
    const inspect = (child: string, depth: number) => {
      if (depth > 64 || visited.has(child)) throw new Error('Cyclic or oversized slot content')
      visited.add(child)
      const node = d.nodes[child]
      if (!node || node.locked || node.component || node.componentSet) throw localizedRuntimeError('插槽内容缺失、已锁定或包含主组件定义')
      if (node.kind === 'section' || node.kind === 'slice') throw new SelectionCommandError('invalid_parent', 'Sections and slices cannot be assigned to component slots')
      node.children.forEach(c => inspect(c, depth + 1))
    }
    inspect(id, 0)
    if (allAssigned.has(id) && !previousSet.has(id)) throw new Error('Content belongs to another slot')
    const rootPageId = owningPageId(d, id, parents)
    if (!rootPageId) throw new Error('Slot root has no parent')
    if (rootPageId !== instancePageId) throw new Error('Slot content must be on the same page as the instance')
    let at: string | undefined = host ? host.id : instanceId
    while (at) { if (at === id) throw new Error('Cyclic slot assignment'); at = parents.get(at) }
    at = parents.get(id)
    while (at) { if (rootSet?.has(at)) throw new Error('Overlapping slot roots'); at = parents.get(at) }
  }
  // A newly instantiated component in the same atomic MCP batch has not yet
  // been materialized. A transaction-local host provides legal ownership until
  // the kernel substitutes its deterministic generated host at commit.
  if (!host && syntheticSourceId) {
    host = cloneValue(d.nodes[syntheticSourceId]); host.id = uid(); host.children = []
    delete host.component; delete host.componentSet; delete host.componentKey; delete host.instance
    host.instanceOrigin = { owner: instanceId, key: declaration.targetKey, source: syntheticSourceId }
    d.nodes[host.id] = host; owner.children.push(host.id)
    parents.set(host.id, instanceId)
  }
  if (!host) throw new Error('Slot host is not materialized')
  const affected = [...new Set([...previous, ...(roots || [])])].filter(id => !!d.nodes[id])
  const worlds = new Map(affected.map(id => [id, worldMatrix(d, id, parents)]))
  const oldParentWorlds = new Map(affected.map(id => [id, parentWorld(d, parents.get(id), parents)]))
  const animRebase = new Map<string, Matrix>()
  // Replaced content is retained on the same page, never silently deleted.
  for (const id of previous) {
    const moved = d.nodes[id]
    if (roots?.includes(id) || !moved) continue
    if (!page.children.includes(id)) page.children.push(id)
    const world = worlds.get(id)
    if (world) setNodeTransformWithRepeat(moved, world)
    const oldPWorld = oldParentWorlds.get(id)
    if (oldPWorld) {
      const rebase = parentRebaseMatrix(oldPWorld, identity())
      if (rebase) animRebase.set(id, rebase)
    }
    cleanReleasedSlotNode(moved)
  }
  const hostWorld = worldMatrix(d, host.id, parents)
  const invHostWorld = roots?.length ? inverse(hostWorld) : undefined
  const hostLayoutMode = host.layout?.mode
  const hostHasLayout = !!hostLayoutMode && hostLayoutMode !== 'none'
  for (const id of roots || []) {
    const parent = parents.get(id), list = d.nodes[parent || '']?.children || d.pages.find(p => p.id === parent)?.children
    if (!list) throw new Error('Slot root has no parent')
    const at = list.indexOf(id); if (at >= 0) list.splice(at, 1)
    const moved = d.nodes[id]
    const world = worlds.get(id)
    if (invHostWorld && world) setNodeTransformWithRepeat(moved, multiply(invHostWorld, world))
    if (parent !== host.id) {
      const oldPWorld = oldParentWorlds.get(id)
      if (oldPWorld) {
        const rebase = parentRebaseMatrix(oldPWorld, hostWorld)
        if (rebase) animRebase.set(id, rebase)
      }
      if (moved.constraints) {
        moved.constraints = { ...moved.constraints, referenceWidth: null, referenceHeight: null }
      }
      if (!hostHasLayout && moved.sizing) {
        const cleaned = clearNonLayoutSizing(moved.sizing)
        if (cleaned) moved.sizing = cleaned
      } else if (hostLayoutMode !== 'grid' && moved.sizing) {
        const nextSizing = { ...moved.sizing }
        if (clearGridPlacement(nextSizing)) moved.sizing = nextSizing
      }
    }
  }
  if (animRebase.size) rebaseAnimationTracksForReparent(d, animRebase)
  host.children = [...host.children.filter(id => !previous.includes(id) && !roots?.includes(id)), ...(roots || [])]
  spec.slotContents ||= {}
  if (roots === null) delete spec.slotContents[slotId]
  else spec.slotContents[slotId] = [...roots]
}

/** Return every assigned content slot root of `ownerId` to its owning page in
 * page coordinates, rebasing repeat pivots and animation keyframes and clearing
 * container-only layout/grid sizing. Caller clears `instance.slotContents`. */
export function releaseInstanceSlotContents(d: DesignDocument, ownerId: string) {
  const owner = d.nodes[ownerId], spec = owner?.instance, slots = spec?.slotContents
  if (!spec || !slots || !Object.keys(slots).length) return
  const parents = allParents(d)
  const pageId = owningPageId(d, ownerId, parents)
  const page = pageId ? d.pages.find(p => p.id === pageId) : undefined
  if (!page) throw new Error('实例没有可恢复的页面')
  const rootIds = [...new Set(Object.values(slots).flat())].filter(id => !!d.nodes[id])
  const worlds = new Map(rootIds.map(id => [id, worldMatrix(d, id, parents)]))
  const oldParentWorlds = new Map(rootIds.map(id => [id, parentWorld(d, parents.get(id), parents)]))
  const animRebase = new Map<string, Matrix>()
  const componentSlots = d.nodes[spec.componentId]?.component?.slots || {}
  for (const [slot, roots] of Object.entries(slots)) {
    const targetKey = componentSlots[slot]?.targetKey
    const host = Object.values(d.nodes).find(node =>
      node.instanceOrigin?.owner === ownerId && node.instanceOrigin.key === targetKey)
    for (const rootId of roots) {
      const root = d.nodes[rootId]
      if (!root) continue
      const parent = parents.get(rootId)
      const list = parent ? (d.nodes[parent]?.children || d.pages.find(p => p.id === parent)?.children) : undefined
      if (list) {
        const at = list.indexOf(rootId)
        if (at >= 0) list.splice(at, 1)
      }
      if (host) host.children = host.children.filter(id => id !== rootId)
      if (!page.children.includes(rootId)) page.children.push(rootId)
      const world = worlds.get(rootId)
      if (world) setNodeTransformWithRepeat(root, world)
      const oldPWorld = oldParentWorlds.get(rootId)
      if (oldPWorld) {
        const rebase = parentRebaseMatrix(oldPWorld, identity())
        if (rebase) animRebase.set(rootId, rebase)
      }
      cleanReleasedSlotNode(root)
    }
  }
  if (animRebase.size) rebaseAnimationTracksForReparent(d, animRebase)
}
export function isSlotHost(d: DesignDocument, id: string): boolean {
  const o = d.nodes[id]?.instanceOrigin
  if (!o) return false
  const spec = d.nodes[o.owner]?.instance
  return !!spec && Object.values(d.nodes[spec.componentId]?.component?.slots || {}).some(s => s.targetKey === o.key)
}

export function removeSlot(d: DesignDocument, componentId: string, slotId: string) {
  const c = d.nodes[componentId]?.component
  if (!c?.slots || !Object.hasOwn(c.slots,slotId)) throw new Error('Unknown component slot')
  unlocked(d, componentId)
  const assigned = Object.values(d.nodes).filter(n => n.instance?.componentId === componentId && Object.hasOwn(n.instance.slotContents ?? {},slotId))
  if (assigned.some(n => n.instance?.slotContents?.[slotId]?.length)) throw new Error('Reset or detach assigned instances before removing this slot')
  for (const n of assigned) delete n.instance?.slotContents?.[slotId]
  delete c.slots[slotId]
}
/** Release only a declared, actually owned root for normal delete/reparent operations. */
export function releaseSlotRoot(d: DesignDocument, id: string): boolean {
  const parent = allParents(d).get(id), origin = d.nodes[parent || '']?.instanceOrigin
  if (!origin || d.nodes[id]?.instanceOrigin) return false
  const spec = d.nodes[origin.owner]?.instance
  if (!spec?.slotContents) return false
  for (const [slot, roots] of Object.entries(spec.slotContents)) {
    if (d.nodes[spec.componentId]?.component?.slots?.[slot]?.targetKey === origin.key && roots.includes(id)) {
      const remaining = roots.filter(root => root !== id)
      if (remaining.length) {
        spec.slotContents[slot] = remaining
      } else {
        delete spec.slotContents[slot]
        if (!Object.keys(spec.slotContents).length) delete spec.slotContents
      }
      return true
    }
  }
  return false
}
