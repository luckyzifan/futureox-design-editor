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
  const parents = parentMap(liveDepartingDoc)
  const fromInstances = collectFrameInstances(liveDepartingDoc, fromFrameId, parents)
  if (!fromInstances.some(item => Object.hasOwn(instanceStates, item.stateKey))) return
  const toInstances = collectFrameInstances(doc, toFrameId, parents)
  if (!toInstances.length) return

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
      if (!matched) continue
      consumedSources.add(matched)
      if (Object.hasOwn(instanceStates, matched.stateKey)) {
        instanceStates[target.stateKey] = matched.variantId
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

  const nameCursor = new Map<string, number>()
  for (const target of unmatchedTargets) {
    if (!target.layerName) continue
    const nameKey = `${target.componentSetId}\0${target.layerName}`
    const nameMatches = byName.get(nameKey)
    if (!nameMatches?.length) continue
    const idx = nameCursor.get(nameKey) ?? 0
    nameCursor.set(nameKey, idx + 1)
    const matched = nameMatches[idx]
    if (!matched || !Object.hasOwn(instanceStates, matched.stateKey)) continue
    instanceStates[target.stateKey] = matched.variantId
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
  }
  return false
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
  const modes = effectiveVariantModes(doc, node.id)
  let currentId = node.instance.componentId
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
    const source = doc.nodes[currentId]
    if (!source?.component) continue
    const set = variantOwner(doc, source.id)
    if (!set) continue
    const members = variantMembers(doc, set)
    const axisValues = members
      .map(memberId => doc.nodes[memberId]?.component?.variants[axis])
      .filter((candidate): candidate is string => candidate !== undefined)
    let bestId: string | undefined
    let bestScore = -1
    for (const memberId of members) {
      const comp = doc.nodes[memberId]?.component
      if (!comp) continue
      const candidateAxis = comp.variants[axis]
      if (candidateAxis === undefined || !variantAxisValueMatches(candidateAxis, variable.kind, resolvedValue, axisValues)) continue
      let score = 0
      for (const [key, prevVal] of Object.entries(source.component.variants)) {
        if (key !== axis && comp.variants[key] === prevVal) score += 1
      }
      if (score > bestScore) {
        bestScore = score
        bestId = memberId
      }
    }
    if (bestId) currentId = bestId
  }
  return currentId !== node.instance.componentId ? currentId : undefined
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
  for (const node of Object.values(out)) {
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
        width: remapped.overrides.$root?.width !== undefined ? Number(remapped.overrides.$root.width) : targetComp.width,
        height: remapped.overrides.$root?.height !== undefined ? Number(remapped.overrides.$root.height) : targetComp.height,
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
    ownerOverrides[originKey] = { ...(ownerOverrides[originKey] ?? {}), swapComponent: targetVariantId }
    out[owner.id] = { ...owner, instance: { ...owner.instance, overrides: ownerOverrides } }
    out[node.id] = {
      ...node,
      width: targetComp.width,
      height: targetComp.height,
      instance: { ...node.instance, componentId: targetVariantId },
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
export function clearVariantBoundInstanceStates(
  doc: DesignDocument,
  state: PrototypeState,
  changedVariableId?: string,
  changedCollectionId?: string,
): void {
  if (!state.instanceStates || !doc.designSystem) return
  const system = doc.designSystem
  const changedCollections = changedCollectionId
    ? collectionAncestorsSafe(system, changedCollectionId)
    : new Set<string>()
  for (const node of Object.values(doc.nodes)) {
    if (!node.instance) continue
    const stateKey = node.instanceOrigin
      ? `${node.instanceOrigin.owner}::${node.instanceOrigin.key}`
      : node.id
    if (!Object.hasOwn(state.instanceStates, stateKey)) continue
    const bindings = effectiveVariantBindingMap(doc, node)
    for (const [path, varId] of Object.entries(bindings)) {
      if (!variantBindingAxis(path)) continue
      if (variableDependsOnChange(system, varId, changedVariableId, changedCollections)) {
        delete state.instanceStates[stateKey]
        break
      }
    }
  }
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
  if (Date.now() - current.savedAt > HANDOFF_TTL_MS) {
    pendingHandoff = null
    return null
  }
  if (current.docId !== docId) return null
  if (pageId && current.pageId && current.pageId !== pageId) return null
  pendingHandoff = null
  return current
}

export function clearPrototypeModeHandoff() {
  pendingHandoff = null
}
