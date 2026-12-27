/** Cross-frame interactive component state preservation, runtime variant-axis
 * variable binding evaluation, and inline <-> presentation runtime handoff. */
import { variableValue, type DesignSystem } from './design-system'
import type { ComponentInstance, DesignDocument, DesignNode } from './model'
import type { DeviceFramePresetId, PresentationBackdropId } from './prototype-device'
import type { PrototypeState } from './prototype'
import { variantMembers, variantOwner } from './sketch-variants'
import { effectiveVariantBindingMap, variantBindingAxis } from './variant-binding-paths'
import { effectiveVariantModes, variantAxisValueMatches } from './variant-bindings'

type InstanceEntry = {
  stateKey: string
  componentSetId: string
  semanticPath: string
  layerName: string
  variantId: string
}

function parentMap(doc: DesignDocument): Map<string, string> {
  const map = new Map<string, string>()
  for (const page of doc.pages) for (const id of page.children) map.set(id, page.id)
  for (const node of Object.values(doc.nodes)) for (const id of node.children) map.set(id, node.id)
  return map
}

function componentSetIdOf(doc: DesignDocument, componentId: string, parents: ReadonlyMap<string, string>): string | undefined {
  let at = parents.get(componentId)
  let guard = 0
  while (at && guard < 32) {
    guard += 1
    const parent = doc.nodes[at]
    if (!parent) return undefined
    if (parent.componentSet) return parent.id
    at = parents.get(at)
  }
  return undefined
}

function collectFrameInstances(
  doc: DesignDocument,
  frameId: string,
  parents: ReadonlyMap<string, string>,
): InstanceEntry[] {
  const out: InstanceEntry[] = []
  const seen = new Set<string>()
  const walk = (id: string, pathPrefix: string) => {
    if (!id || seen.has(id)) return
    seen.add(id)
    const node = doc.nodes[id]
    if (!node) return
    const segment = node.name || node.kind
    const nextPath = id === frameId ? '' : (pathPrefix ? `${pathPrefix}/${segment}` : segment)
    if (id !== frameId && node.instance) {
      const setId = componentSetIdOf(doc, node.instance.componentId, parents)
      if (setId) {
        const stateKey = node.instanceOrigin
          ? `${node.instanceOrigin.owner}::${node.instanceOrigin.key}`
          : node.id
        out.push({
          stateKey,
          componentSetId: setId,
          semanticPath: nextPath,
          layerName: node.name || '',
          variantId: node.instance.componentId,
        })
      }
    }
    for (const childId of node.children) walk(childId, nextPath)
  }
  walk(frameId, '')
  return out
}

/** Preserve interactive component variant states across frame navigations when
 * the destination frame contains a matching instance (same component set +
 * semantic path, or same component set + non-empty layer name). */
export function propagateCrossFrameInstanceStates(
  doc: DesignDocument,
  liveDepartingDoc: DesignDocument,
  state: PrototypeState,
  fromFrameId: string,
  toFrameId: string,
): void {
  const instanceStates = state.instanceStates
  if (fromFrameId === toFrameId || !instanceStates || !Object.keys(instanceStates).length) return
  if (!doc.nodes[fromFrameId] || !doc.nodes[toFrameId]) return
  const fromParents = parentMap(liveDepartingDoc)
  const fromInstances = collectFrameInstances(liveDepartingDoc, fromFrameId, fromParents)
  if (!fromInstances.length) return
  const toParents = doc === liveDepartingDoc ? fromParents : parentMap(doc)
  const toInstances = collectFrameInstances(doc, toFrameId, toParents)
  if (!toInstances.length) return
  if (
    !fromInstances.some(item => Object.hasOwn(instanceStates, item.stateKey)) &&
    !toInstances.some(item => Object.hasOwn(instanceStates, item.stateKey))
  ) {
    return
  }

  const byPath = new Map<string, InstanceEntry[]>()
  for (const item of fromInstances) {
    const pathKey = `${item.componentSetId}\0${item.semanticPath}`
    const pathList = byPath.get(pathKey)
    if (pathList) pathList.push(item)
    else byPath.set(pathKey, [item])
  }

  const pathCursor = new Map<string, number>()
  const consumedSources = new Set<InstanceEntry>()
  const unmatchedTargets: InstanceEntry[] = []
  for (const target of toInstances) {
    const pathKey = `${target.componentSetId}\0${target.semanticPath}`
    const pathMatches = byPath.get(pathKey)
    if (pathMatches?.length) {
      const idx = pathCursor.get(pathKey) ?? 0
      pathCursor.set(pathKey, idx + 1)
      const matched = pathMatches[idx]
      if (!matched) {
        unmatchedTargets.push(target)
        continue
      }
      consumedSources.add(matched)
      if (Object.hasOwn(instanceStates, matched.stateKey)) {
        instanceStates[target.stateKey] = instanceStates[matched.stateKey]
      } else {
        delete instanceStates[target.stateKey]
      }
      continue
    }
    unmatchedTargets.push(target)
  }

  if (!unmatchedTargets.length) return

  const byName = new Map<string, InstanceEntry[]>()
  for (const item of fromInstances) {
    if (!item.layerName || consumedSources.has(item)) continue
    const nameKey = `${item.componentSetId}\0${item.layerName}`
    const nameList = byName.get(nameKey)
    if (nameList) nameList.push(item)
    else byName.set(nameKey, [item])
  }

  // Pair by sibling ordinal first (#7344). A shorter destination may not
  // have that slot, so use spare targets for changed sources beyond its end.
  const destinations = new Map<string, InstanceEntry[]>()
  for (const target of unmatchedTargets) {
    if (!target.layerName) continue
    const key = `${target.componentSetId}\0${target.layerName}`
    if (!byName.has(key)) continue
    const slots = destinations.get(key)
    if (slots) slots.push(target)
    else destinations.set(key, [target])
  }
  for (const [key, sources] of byName) {
    const targets = destinations.get(key)
    if (!targets) continue
    const spare: Array<{ target: InstanceEntry; matchedUnset: boolean }> = []
    for (const [index, target] of targets.entries()) {
      const source = sources[index]
      if (source && Object.hasOwn(instanceStates, source.stateKey)) {
        instanceStates[target.stateKey] = instanceStates[source.stateKey]
      } else {
        spare.push({ target, matchedUnset: !!source })
      }
    }
    let at = 0
    for (let i = targets.length; i < sources.length && at < spare.length; i++) {
      const source = sources[i]
      if (Object.hasOwn(instanceStates, source.stateKey)) {
        instanceStates[spare[at++].target.stateKey] = instanceStates[source.stateKey]
      }
    }
    for (let i = at; i < spare.length; i++) {
      if (spare[i].matchedUnset) {
        delete instanceStates[spare[i].target.stateKey]
      }
    }
  }
}

export function hasAnyVariantAxisBinding(doc: DesignDocument): boolean {
  if (!doc.designSystem) return false
  for (const node of Object.values(doc.nodes)) {
    if (!node.instance) continue
    const bindings = effectiveVariantBindingMap(doc, node)
    for (const path of Object.keys(bindings)) {
      if (variantBindingAxis(path)) return true
    }
    const overrides = node.instance.overrides
    if (!overrides) continue
    for (const fields of Object.values(overrides)) {
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue
      const overrideBindings = (fields as { bindings?: unknown }).bindings
      if (!overrideBindings || typeof overrideBindings !== 'object' || Array.isArray(overrideBindings)) continue
      for (const [path, varId] of Object.entries(overrideBindings as Record<string, unknown>)) {
        if (typeof varId === 'string' && variantBindingAxis(path)) return true
      }
    }
  }
  return false
}

function validOverrideDimension(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function resolveVariantTargetForInstance(
  doc: DesignDocument,
  system: DesignSystem,
  node: DesignNode,
): string | undefined {
  if (!node.instance) return undefined
  const bindings = effectiveVariantBindingMap(doc, node)
  const axisEntries: Array<[string, string]> = []
  for (const [path, varId] of Object.entries(bindings)) {
    const axis = variantBindingAxis(path)
    if (axis) axisEntries.push([axis, varId])
  }
  if (!axisEntries.length) return undefined
  const source = doc.nodes[node.instance.componentId]
  if (!source?.component) return undefined
  const set = variantOwner(doc, source.id)
  if (!set) return undefined
  const members = variantMembers(doc, set)
  const modes = effectiveVariantModes(doc, node.id)
  const resolvedAxes: Array<{ axis: string; kind: string; value: unknown; axisValues: string[] }> = []
  for (const [axis, varId] of axisEntries) {
    const variable = system.variables[varId]
    if (!variable || !['string', 'number', 'boolean'].includes(variable.kind)) continue
    let resolvedValue: unknown
    try {
      resolvedValue = variableValue(system, varId, modes)
    } catch (error) {
      void error
      continue
    }
    const axisValues = members
      .map(memberId => doc.nodes[memberId]?.component?.variants[axis])
      .filter((candidate): candidate is string => candidate !== undefined)
    resolvedAxes.push({ axis, kind: variable.kind, value: resolvedValue, axisValues })
  }
  if (!resolvedAxes.length) return undefined
  const matchedAnyMemberAxes = new Set<string>()
  for (const entry of resolvedAxes) {
    for (const memberId of members) {
      const candidateAxis = doc.nodes[memberId]?.component?.variants[entry.axis]
      if (candidateAxis !== undefined && variantAxisValueMatches(candidateAxis, entry.kind, entry.value, entry.axisValues)) {
        matchedAnyMemberAxes.add(entry.axis)
        break
      }
    }
  }
  let bestId: string | undefined
  let bestBound = 0
  let bestUnbound = -1
  let bestPreservedBound = -1
  let bestIsCurrent = -1
  for (const memberId of members) {
    const comp = doc.nodes[memberId]?.component
    if (!comp) continue
    let boundMatches = 0
    const matchedOnCandidate = new Set<string>()
    for (const entry of resolvedAxes) {
      const candidateAxis = comp.variants[entry.axis]
      if (candidateAxis !== undefined && variantAxisValueMatches(candidateAxis, entry.kind, entry.value, entry.axisValues)) {
        boundMatches += 1
        matchedOnCandidate.add(entry.axis)
      }
    }
    if (boundMatches === 0) continue
    let unboundMatches = 0
    let preservedBoundMatches = 0
    for (const [key, prevVal] of Object.entries(source.component.variants)) {
      if (comp.variants[key] !== prevVal) continue
      if (!matchedAnyMemberAxes.has(key)) unboundMatches += 1
      else if (!matchedOnCandidate.has(key)) preservedBoundMatches += 1
    }
    const isCurrent = memberId === source.id ? 1 : 0
    if (
      boundMatches > bestBound ||
      (boundMatches === bestBound && (
        unboundMatches > bestUnbound ||
        (unboundMatches === bestUnbound && (
          preservedBoundMatches > bestPreservedBound ||
          (preservedBoundMatches === bestPreservedBound && isCurrent > bestIsCurrent)
        ))
      ))
    ) {
      bestBound = boundMatches
      bestUnbound = unboundMatches
      bestPreservedBound = preservedBoundMatches
      bestIsCurrent = isCurrent
      bestId = memberId
    }
  }
  return bestId && bestId !== node.instance.componentId ? bestId : undefined
}

/** Evaluate `componentVariants.<axis>` string/boolean/number variable bindings
 * at prototype runtime so changing variables or modes automatically swaps the
 * rendered component variant in both `prototypeDocument` and `kernelLayout`. */
export function applyRuntimeVariantVariableBindings(
  doc: DesignDocument,
  nodes: Record<string, DesignNode>,
  designSystem: DesignSystem | undefined,
  explicitInstanceStates: Readonly<Record<string, string>> | undefined,
  remapInstance: (workingDoc: DesignDocument, spec: ComponentInstance, targetId: string) => ComponentInstance,
): Record<string, DesignNode> {
  if (!designSystem) return nodes
  let out = nodes
  const working = () => ({ ...doc, designSystem, nodes: out })
  // Apply outer swaps before nested overrides regardless of record order.
  const owners: string[] = [], nested: string[] = []
  for (const node of Object.values(nodes)) {
    if (node.instance) (node.instanceOrigin ? nested : owners).push(node.id)
  }
  for (const id of [...owners, ...nested]) {
    const node = out[id]
    if (!node.instance) continue
    if (!node.instanceOrigin) {
      if (explicitInstanceStates && Object.hasOwn(explicitInstanceStates, node.id)) continue
      const targetVariantId = resolveVariantTargetForInstance(working(), designSystem, node)
      if (!targetVariantId) continue
      const targetComp = out[targetVariantId]
      if (!targetComp?.component) continue
      if (out === nodes) out = { ...nodes }
      const remapped = remapInstance(working(), node.instance, targetVariantId)
      out[node.id] = {
        ...node,
        width: validOverrideDimension(remapped.overrides.$root?.width, targetComp.width),
        height: validOverrideDimension(remapped.overrides.$root?.height, targetComp.height),
        instance: remapped,
      }
      continue
    }
    const stateKey = `${node.instanceOrigin.owner}::${node.instanceOrigin.key}`
    if (explicitInstanceStates && Object.hasOwn(explicitInstanceStates, stateKey)) continue
    const targetVariantId = resolveVariantTargetForInstance(working(), designSystem, node)
    if (!targetVariantId) continue
    const targetComp = out[targetVariantId]
    const owner = out[node.instanceOrigin.owner]
    if (!targetComp?.component || !owner?.instance) continue
    if (out === nodes) out = { ...nodes }
    const originKey = node.instanceOrigin.key
    const ownerOverrides = structuredClone(owner.instance.overrides)
    const subOverrides = structuredClone(node.instance.overrides || {})
    const subPropertyValues = structuredClone(node.instance.propertyValues || {})
    const ownRootFields = ownerOverrides[originKey]
    if (ownRootFields && typeof ownRootFields === 'object') {
      const rootCopy = structuredClone(ownRootFields)
      delete rootCopy.swapComponent
      if (rootCopy.propertyValues && typeof rootCopy.propertyValues === 'object' && !Array.isArray(rootCopy.propertyValues)) {
        Object.assign(subPropertyValues, rootCopy.propertyValues as Record<string, string | boolean>)
      }
      delete rootCopy.propertyValues
      if (Object.keys(rootCopy).length) {
        subOverrides.$root = { ...(subOverrides.$root || {}), ...rootCopy }
      }
    }
    const subPrefix = `${originKey}/`
    for (const [ovKey, ovFields] of Object.entries(ownerOverrides)) {
      if (ovKey.startsWith(subPrefix)) {
        const rel = ovKey.slice(subPrefix.length)
        if (rel) subOverrides[rel] = { ...(subOverrides[rel] || {}), ...structuredClone(ovFields) }
      }
    }
    const subSpec: ComponentInstance = {
      ...node.instance,
      overrides: subOverrides,
      propertyValues: subPropertyValues,
    }
    const remappedNested = remapInstance(working(), subSpec, targetVariantId)
    for (const ovKey of Object.keys(ownerOverrides)) {
      if (ovKey === originKey || ovKey.startsWith(subPrefix)) delete ownerOverrides[ovKey]
    }
    for (const [relKey, ovFields] of Object.entries(remappedNested.overrides)) {
      const fullKey = relKey === '$root' ? originKey : `${originKey}/${relKey}`
      ownerOverrides[fullKey] = structuredClone(ovFields)
    }
    ownerOverrides[originKey] = {
      ...(ownerOverrides[originKey] ?? {}),
      swapComponent: targetVariantId,
      ...(Object.keys(remappedNested.propertyValues || {}).length
        ? { propertyValues: structuredClone(remappedNested.propertyValues) }
        : {}),
    }
    out[owner.id] = { ...owner, instance: { ...owner.instance, overrides: ownerOverrides } }
    const size = remappedNested.overrides.$root ?? ownerOverrides[originKey]
    out[node.id] = {
      ...node,
      width: validOverrideDimension(size?.width, targetComp.width),
      height: validOverrideDimension(size?.height, targetComp.height),
      instance: remappedNested,
    }
  }
  return out
}

function collectionAncestorsSafe(system: DesignSystem, collectionId: string): Set<string> {
  const ancestors = new Set<string>()
  let current: string | undefined = collectionId
  let depth = 0
  while (current && depth <= 16 && !ancestors.has(current)) {
    ancestors.add(current)
    const col: DesignSystem['collections'][string] | undefined = system.collections[current]
    current = col?.extendsCollectionId
    depth += 1
  }
  return ancestors
}

function relatedCollectionsSafe(system: DesignSystem, collectionId: string): Set<string> {
  const related = collectionAncestorsSafe(system, collectionId)
  // Include extended collections that descend from any affected collection.
  let grew = true
  let guard = 0
  while (grew && guard <= 16) {
    grew = false
    guard += 1
    for (const [colId, col] of Object.entries(system.collections)) {
      if (related.has(colId)) continue
      if (col.extendsCollectionId && related.has(col.extendsCollectionId)) {
        related.add(colId)
        grew = true
      }
    }
  }
  return related
}

function variableDependsOnChange(
  system: DesignSystem,
  varId: string,
  changedVariableId: string | undefined,
  changedCollections: ReadonlySet<string>,
): boolean {
  const visited = new Set<string>()
  const stack: string[] = [varId]
  while (stack.length && visited.size < 128) {
    const currentId = stack.pop()
    if (!currentId || visited.has(currentId)) continue
    visited.add(currentId)
    if (changedVariableId && currentId === changedVariableId) return true
    const variable = system.variables[currentId]
    if (!variable) continue
    if (changedCollections.has(variable.collection)) return true
    for (const val of Object.values(variable.values)) {
      if (val && typeof val === 'object' && typeof val.alias === 'string' && !visited.has(val.alias)) {
        stack.push(val.alias)
      }
    }
    for (const [colId, col] of Object.entries(system.collections)) {
      const overrides = col.overrides?.[currentId]
      if (!overrides) continue
      if (changedCollections.has(colId)) return true
      if (!collectionAncestorsSafe(system, colId).has(variable.collection)) continue
      for (const val of Object.values(overrides)) {
        if (val && typeof val === 'object' && typeof val.alias === 'string' && !visited.has(val.alias)) {
          stack.push(val.alias)
        }
      }
    }
  }
  return false
}

/** Clear cached `instanceStates` entries on instances bound to a variable (or
 * collection, including alias chains and extended collections) that was just
 * updated by `set-variable` / `set-variable-mode`, so the newly written
 * variable value immediately drives the rendered variant. */
export function templateSubtreeNode(
  doc: DesignDocument,
  componentId: string,
  keyPath: string,
  overrides?: Record<string, Record<string, unknown>>,
  runtime?: { owner: string; states: Readonly<Record<string, string>> },
): DesignNode | undefined {
  let currentComponent = componentId
  const segments = keyPath.split('/')
  let found: DesignNode | undefined
  let prefix = ''
  for (let idx = 0; idx < segments.length; idx++) {
    const segment = segments[idx]
    prefix = idx === 0 ? segment : `${prefix}/${segment}`
    const root = doc.nodes[currentComponent]
    if (!root) return undefined
    let matched: DesignNode | undefined
    const seen = new Set<string>([currentComponent])
    const search = (nodeId: string) => {
      for (const childId of doc.nodes[nodeId]?.children || []) {
        if (!childId || seen.has(childId)) continue
        seen.add(childId)
        const child = doc.nodes[childId]
        if (!child) continue
        if (child.componentKey === segment || child.id === segment) {
          matched = child
          return
        }
        if (!child.instance) search(childId)
        if (matched) return
      }
    }
    search(currentComponent)
    if (!matched) return undefined
    found = matched
    if (idx + 1 < segments.length) {
      if (!matched.instance) return undefined
      const explicit = runtime?.states[`${runtime.owner}::${prefix}`]
      const swapped = explicit ?? overrides?.[prefix]?.swapComponent
      currentComponent = typeof swapped === 'string' && doc.nodes[swapped]?.component
        ? swapped
        : matched.instance.componentId
    }
  }
  return found
}

export function clearVariantBoundInstanceStates(
  doc: DesignDocument,
  state: PrototypeState,
  changedVariableId?: string,
  changedCollectionId?: string,
): void {
  if (!state.instanceStates || !doc.designSystem) return
  const system = doc.designSystem
  const changedCollections = changedCollectionId
    ? relatedCollectionsSafe(system, changedCollectionId)
    : new Set<string>()
  const states = state.instanceStates
  const rendered = new Map<string, DesignNode>()
  for (const node of Object.values(doc.nodes)) {
    const origin = node.instanceOrigin
    if (origin && node.instance) rendered.set(`${origin.owner}::${origin.key}`, node)
  }
  // Resolve all paths against one snapshot before invalidating any owner.
  const clear: string[] = []
  for (const key of Object.keys(states)) {
    const separator = key.indexOf('::')
    let node = doc.nodes[key]
    if (separator >= 0) {
      const owner = key.slice(0, separator), path = key.slice(separator + 2)
      const spec = doc.nodes[owner]?.instance
      if (!spec) continue
      const active = states[owner] ?? spec.componentId
      const template = templateSubtreeNode(doc, active, path, spec.overrides, { owner, states })
      const live = rendered.get(key)
      if (template?.instance && template.id !== live?.instanceOrigin?.source) {
        node = { ...template, instanceOrigin: { owner, key: path, source: template.id } }
      } else if (live) node = live
      else continue
    }
    if (!node?.instance) continue
    for (const [path, varId] of Object.entries(effectiveVariantBindingMap(doc, node))) {
      if (variantBindingAxis(path) && variableDependsOnChange(system, varId, changedVariableId, changedCollections)) {
        clear.push(key)
        break
      }
    }
  }
  for (const key of clear) delete states[key]
  if (!Object.keys(state.instanceStates).length) delete state.instanceStates
}

export type PrototypeModeHandoff = {
  docId: string
  pageId?: string
  state: PrototypeState
  flowStart?: string
  nestedOffsets: Record<string, { x: number; y: number }>
  nestedHistory: Record<string, Record<string, { x: number; y: number }>>
  scrollDesign: { left: number; top: number }
  scrollHistory: Array<{ left: number; top: number }>
  stageBackdrop: PresentationBackdropId
  customStageColor: string | null
  deviceOverride: DeviceFramePresetId | null
  figmaShortcutsEnabled: boolean
  savedAt: number
}

const HANDOFF_TTL_MS = 15_000
let pendingHandoff: PrototypeModeHandoff | null = null

export function savePrototypeModeHandoff(handoff: Omit<PrototypeModeHandoff, 'savedAt'>) {
  pendingHandoff = {
    ...handoff,
    state: structuredClone(handoff.state),
    nestedOffsets: structuredClone(handoff.nestedOffsets),
    nestedHistory: structuredClone(handoff.nestedHistory),
    scrollDesign: { ...handoff.scrollDesign },
    scrollHistory: handoff.scrollHistory.map(point => ({ ...point })),
    savedAt: Date.now(),
  }
}

export function consumePrototypeModeHandoff(
  docId: string,
  pageId?: string,
): PrototypeModeHandoff | null {
  const current = pendingHandoff
  if (!current) return null
  const now = Date.now()
  if (now < current.savedAt || now - current.savedAt > HANDOFF_TTL_MS) {
    pendingHandoff = null
    return null
  }
  if (current.docId !== docId) {
    pendingHandoff = null
    return null
  }
  if ((current.pageId ?? '') !== (pageId ?? '')) return null
  pendingHandoff = null
  return current
}

export function clearPrototypeModeHandoff() {
  pendingHandoff = null
}
