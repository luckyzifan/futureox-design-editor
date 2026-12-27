// Bounded Futureox `.fig` meta.json retention for extended variable collections.
// Mirrors the kernel importer fail-closed: only own archives are read, every
// record is bounded, and invalid inheritance/overrides are skipped atomically.
import { validColor } from './color'
import {
  collectionInheritanceChain,
  validateCollectionInheritance,
  type DesignSystem,
  type VariableCollection,
  type VariableValue,
} from './design-system'
import type { DesignDocument } from './model'
import { isPrototypeEasing } from './prototype'
import { MAX_DOCUMENT_VARIABLE_MODES } from './resource-budget'
import { utf8ByteLength } from './shared/encoding'

const MAX_RETAINED_COLLECTIONS = 128
const MAX_RETAINED_VARIABLES = 4096
const MAX_RETAINED_OVERRIDE_VARIABLES = 1024
const MAX_RETAINED_OVERRIDE_VALUES = 4096
const MAX_RETAINED_ID_BYTES = 256
const MAX_RETAINED_MODE_BYTES = 256
const MAX_RETAINED_VALUE_BYTES = 4096

type FigRecord = Record<string, unknown>
type RetainedCollection = {
  originalId: string
  guid: readonly [number, number]
  modes?: string[]
  extends?: string
  overrides: Map<string, Map<string, VariableValue>>
}
type RetainedVariable = { originalId: string; guid: readonly [number, number] }
type Retained = {
  collections: RetainedCollection[]
  variables: RetainedVariable[]
  activeModes: Array<[string, string]>
}

const isRecord = (value: unknown): value is FigRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const hasControl = (value: string) => /[\u0000-\u001f\u007f-\u009f]/.test(value)

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function retainedIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 &&
    !FORBIDDEN_OBJECT_KEYS.has(value) &&
    utf8ByteLength(value) <= MAX_RETAINED_ID_BYTES && !hasControl(value)
}

function retainedMode(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 &&
    !FORBIDDEN_OBJECT_KEYS.has(value) &&
    utf8ByteLength(value) <= MAX_RETAINED_MODE_BYTES && !hasControl(value)
}

function retainedGuid(value: unknown): readonly [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return
  const [session, local] = value
  if (typeof session !== 'number' || typeof local !== 'number') return
  if (!Number.isInteger(session) || !Number.isInteger(local)) return
  if (session < 0 || local < 0 || session > 0xffffffff || local > 0xffffffff) return
  return [session, local]
}

function isAliasValue(value: unknown): value is { alias: string } {
  return isRecord(value) && Object.keys(value).length === 1 &&
    typeof value.alias === 'string' && retainedIdentifier(value.alias)
}

function retainedOverrideValue(value: unknown): VariableValue | undefined {
  if (typeof value === 'string') return utf8ByteLength(value) <= MAX_RETAINED_VALUE_BYTES ? value : undefined
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= 1e7 ? value : undefined
  if (isAliasValue(value)) return { alias: value.alias }
  return undefined
}

function retainedModes(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DOCUMENT_VARIABLE_MODES) return
  const modes: string[] = []
  for (const item of value) {
    if (!retainedMode(item) || modes.includes(item)) return
    modes.push(item)
  }
  return modes
}

function parseRetention(meta: FigRecord): Retained {
  const empty: Retained = { collections: [], variables: [], activeModes: [] }
  const root = meta.futureox_variable_collections
  if (!isRecord(root) || root.version !== 1) return empty
  let overrideVariables = 0
  let overrideValues = 0
  const collections: RetainedCollection[] = []
  if (Array.isArray(root.collections)) {
    for (const entry of root.collections.slice(0, MAX_RETAINED_COLLECTIONS)) {
      if (!isRecord(entry)) continue
      const originalId = entry.id
      const guid = retainedGuid(entry.guid)
      if (!retainedIdentifier(originalId) || !guid) continue
      if (collections.some(existing => existing.originalId === originalId ||
          (existing.guid[0] === guid[0] && existing.guid[1] === guid[1]))) continue
      const modes = retainedModes(entry.modes)
      const rawExtends = entry.extends
      const extendsParent = retainedIdentifier(rawExtends) ? rawExtends : undefined
      const overrides = new Map<string, Map<string, VariableValue>>()
      if (isRecord(entry.overrides)) {
        for (const [variableId, modeMap] of Object.entries(entry.overrides)) {
          if (overrideVariables >= MAX_RETAINED_OVERRIDE_VARIABLES) break
          if (!retainedIdentifier(variableId) || !isRecord(modeMap)) continue
          const parsedModes = new Map<string, VariableValue>()
          for (const [mode, value] of Object.entries(modeMap).slice(0, MAX_DOCUMENT_VARIABLE_MODES)) {
            if (overrideValues >= MAX_RETAINED_OVERRIDE_VALUES) break
            if (!retainedMode(mode)) continue
            const parsed = retainedOverrideValue(value)
            if (parsed === undefined) continue
            parsedModes.set(mode, parsed)
            overrideValues += 1
          }
          if (!parsedModes.size) continue
          overrides.set(variableId, parsedModes)
          overrideVariables += 1
        }
      }
      collections.push({ originalId, guid, modes, extends: extendsParent, overrides })
    }
  }
  const variables: RetainedVariable[] = []
  if (Array.isArray(root.variables)) {
    for (const entry of root.variables.slice(0, MAX_RETAINED_VARIABLES)) {
      if (!Array.isArray(entry) || entry.length !== 2) continue
      const originalId = entry[0]
      const guid = retainedGuid(entry[1])
      if (!retainedIdentifier(originalId) || !guid) continue
      if (variables.some(existing => existing.originalId === originalId ||
          (existing.guid[0] === guid[0] && existing.guid[1] === guid[1]))) continue
      variables.push({ originalId, guid })
    }
  }
  const activeModes: Array<[string, string]> = []
  if (isRecord(root.activeModes)) {
    for (const [collectionId, mode] of Object.entries(root.activeModes).slice(0, MAX_RETAINED_COLLECTIONS)) {
      if (!retainedIdentifier(collectionId) || !retainedMode(mode)) continue
      if (activeModes.some(([existing]) => existing === collectionId)) continue
      activeModes.push([collectionId, mode])
    }
  }
  return { collections, variables, activeModes }
}

const guidKey = (guid: readonly [number, number]) => `${guid[0]}:${guid[1]}`

function resolveRenameMap(existing: Set<string>, desired: Array<[string, string]>): Map<string, string> {
  const tentative = new Map<string, string>()
  for (const [oldId, wanted] of desired) {
    if (existing.has(oldId) && !tentative.has(oldId)) tentative.set(oldId, wanted)
  }
  for (;;) {
    let changed = false
    const owners = new Map<string, string>()
    for (const [oldId, wanted] of [...tentative]) {
      const previous = owners.get(wanted)
      if (previous !== undefined) {
        if (previous !== oldId) {
          tentative.set(oldId, oldId)
          changed = true
        }
      } else owners.set(wanted, oldId)
    }
    for (const [oldId, wanted] of [...tentative]) {
      const wantedTarget = tentative.get(wanted)
      if (wanted !== oldId && existing.has(wanted) &&
          !(wantedTarget !== undefined && wantedTarget !== wanted)) {
        tentative.set(oldId, oldId)
        changed = true
      }
    }
    if (!changed) break
  }
  return tentative
}

const validInheritance = (system: DesignSystem) => {
  try {
    validateCollectionInheritance(system)
    return true
  } catch {
    return false
  }
}

function resolveOverrideValue(
  managed: boolean,
  system: DesignSystem,
  resolveVariableId: (id: string) => string | undefined,
  kind: string,
  value: VariableValue,
): VariableValue | undefined {
  if (isAliasValue(value)) {
    const finalTarget = resolveVariableId(value.alias)
    const target = finalTarget && Object.hasOwn(system.variables, finalTarget) ? system.variables[finalTarget] : undefined
    return finalTarget && target?.kind === kind ? { alias: finalTarget } : undefined
  }
  if (kind === 'color') return typeof value === 'string' && validColor(value, managed) ? value : undefined
  if (kind === 'number') return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e7 ? value : undefined
  if (kind === 'timing') return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e7 ? value : undefined
  if (kind === 'easing') {
    if (typeof value !== 'string' || !isPrototypeEasing(value)) return undefined
    return value
  }
  if (kind === 'boolean') return typeof value === 'boolean' ? value : undefined
  if (kind === 'string') return typeof value === 'string' && utf8ByteLength(value) <= 100000 ? value : undefined
  return undefined
}

function remapVariableReference(map: Map<string, string>, value: string): string {
  return map.get(value) ?? value
}

function remapExpression(map: Map<string, string>, expr: unknown): void {
  if (!isRecord(expr)) return
  if (expr.kind === 'variable' && typeof expr.id === 'string') {
    expr.id = remapVariableReference(map, expr.id)
    return
  }
  if (isRecord(expr.arg)) remapExpression(map, expr.arg)
  if (isRecord(expr.left)) remapExpression(map, expr.left)
  if (isRecord(expr.right)) remapExpression(map, expr.right)
  if (isRecord(expr.cond)) remapExpression(map, expr.cond)
  if (isRecord(expr.thenExpr)) remapExpression(map, expr.thenExpr)
  if (isRecord(expr.elseExpr)) remapExpression(map, expr.elseExpr)
  if (Array.isArray(expr.args)) {
    for (const arg of expr.args) remapExpression(map, arg)
  }
}

function remapPrototypeAction(
  collections: Map<string, string>,
  variables: Map<string, string>,
  action: unknown,
): void {
  if (!isRecord(action)) return
  if (action.kind === 'set-variable' && typeof action.target === 'string') {
    action.target = action.targetVariableSetId !== undefined
      ? remapVariableReference(collections, action.target)
      : remapVariableReference(variables, action.target)
  }
  for (const field of ['targetVariable', 'transitionDurationVar', 'transitionEasingVar'] as const) {
    if (typeof action[field] === 'string') action[field] = remapVariableReference(variables, action[field])
  }
  for (const field of ['targetVariableSetId', 'targetVariableSetKey'] as const) {
    if (typeof action[field] === 'string') action[field] = remapVariableReference(collections, action[field])
  }
  if (isRecord(action.targetVariableData) && typeof action.targetVariableData.id === 'string') {
    action.targetVariableData.id = remapVariableReference(variables, action.targetVariableData.id)
  }
  if (action.expression !== undefined) remapExpression(variables, action.expression)
  if (action.linkParam !== undefined) remapExpression(variables, action.linkParam)
  if (Array.isArray(action.thenActions)) {
    for (const child of action.thenActions) remapPrototypeAction(collections, variables, child)
  }
  if (Array.isArray(action.elseIf)) {
    for (const branch of action.elseIf) {
      if (!isRecord(branch)) continue
      if (branch.condition !== undefined) remapExpression(variables, branch.condition)
      if (Array.isArray(branch.actions)) {
        for (const child of branch.actions) remapPrototypeAction(collections, variables, child)
      }
    }
  }
  if (Array.isArray(action.elseActions)) {
    for (const child of action.elseActions) remapPrototypeAction(collections, variables, child)
  }
}

function remapPrototypeReferences(
  prototype: unknown,
  collections: Map<string, string>,
  variables: Map<string, string>,
): void {
  if (!isRecord(prototype) || !isRecord(prototype.interactions)) return
  for (const events of Object.values(prototype.interactions)) {
    if (!Array.isArray(events)) continue
    for (const event of events) {
      if (!isRecord(event)) continue
      if (isRecord(event.condition) && typeof event.condition.variable === 'string') {
        event.condition.variable = remapVariableReference(variables, event.condition.variable)
      }
      if (Array.isArray(event.actions)) {
        for (const action of event.actions) remapPrototypeAction(collections, variables, action)
      }
      if (Array.isArray(event.endActions)) {
        for (const action of event.endActions) remapPrototypeAction(collections, variables, action)
      }
    }
  }
}

/** Apply own-archive variable collection retention after FIG variable import. */
export function applyFigVariableCollectionRetention(
  doc: DesignDocument,
  records: Map<string, unknown>,
  meta: Record<string, unknown> | undefined,
): void {
  if (!meta || meta.generator !== 'futureox-design') return
  const system = doc.designSystem
  if (!system) return
  const retained = parseRetention(meta)
  if (!retained.collections.length && !retained.variables.length && !retained.activeModes.length) return

  const collectionByGuid = new Map<string, string>()
  const variableByGuid = new Map<string, string>()
  for (const [key, value] of records) {
    if (!isRecord(value) || !isRecord(value.guid)) continue
    const sourceGuid = String(value.guid.sessionID) + ':' + String(value.guid.localID)
    if (value.type === 'VARIABLE_SET') {
      const imported = typeof value.key === 'string' && value.key ? value.key : key
      if (Object.hasOwn(system.collections, imported)) collectionByGuid.set(sourceGuid, imported)
    } else if (value.type === 'VARIABLE') {
      if (Object.hasOwn(system.variables, key)) variableByGuid.set(sourceGuid, key)
    }
  }

  const existingCollections = new Set(Object.keys(system.collections))
  const existingVariables = new Set(Object.keys(system.variables))
  const collectionDesired: Array<[string, string]> = []
  const originToFinalCollection = new Map<string, string>()
  for (const entry of retained.collections) {
    const imported = collectionByGuid.get(guidKey(entry.guid)) ?? guidKey(entry.guid)
    if (!existingCollections.has(imported)) continue
    const previous = originToFinalCollection.get(entry.originalId)
    if (previous !== undefined && previous !== imported) continue
    collectionDesired.push([imported, entry.originalId])
    originToFinalCollection.set(entry.originalId, imported)
  }
  const collectionRename = resolveRenameMap(existingCollections, collectionDesired)
  for (const [original, imported] of originToFinalCollection) {
    const mapped = collectionRename.get(imported)
    if (mapped !== undefined) originToFinalCollection.set(original, mapped)
  }

  const primaryVariableDesired: Array<[string, string]> = []
  const originToFinalVariable = new Map<string, string>()
  for (const entry of retained.variables) {
    const imported = variableByGuid.get(guidKey(entry.guid)) ?? guidKey(entry.guid)
    if (!existingVariables.has(imported)) continue
    const previous = originToFinalVariable.get(entry.originalId)
    if (previous !== undefined && previous !== imported) continue
    primaryVariableDesired.push([imported, entry.originalId])
    originToFinalVariable.set(entry.originalId, imported)
  }
  const opacityCompanions: Array<{ id: string; base: string; suffix: string }> = []
  for (const existing of existingVariables) {
    const split = existing.split('#fig-opacity')
    if (split.length === 2) opacityCompanions.push({ id: existing, base: split[0], suffix: split[1] })
  }
  let variableRename = resolveRenameMap(existingVariables, primaryVariableDesired)
  if (opacityCompanions.length) {
    const activePrimaryDesired = new Map<string, string>(variableRename)
    for (;;) {
      const combinedDesired: Array<[string, string]> = [...activePrimaryDesired.entries()]
      const companionExpected: Array<{ id: string; base: string; target: string }> = []
      for (const companion of opacityCompanions) {
        if (activePrimaryDesired.has(companion.id)) continue
        const primaryFinal = activePrimaryDesired.get(companion.base)
        if (primaryFinal === undefined || primaryFinal === companion.base) continue
        const target = `${primaryFinal}#fig-opacity${companion.suffix}`
        combinedDesired.push([companion.id, target])
        companionExpected.push({ id: companion.id, base: companion.base, target })
      }
      const resolved = resolveRenameMap(existingVariables, combinedDesired)
      let reverted = false
      for (const [oldId, wanted] of activePrimaryDesired) {
        const mapped = resolved.get(oldId)
        if (mapped !== undefined && mapped !== wanted) {
          activePrimaryDesired.set(oldId, mapped)
          reverted = true
        }
      }
      for (const item of companionExpected) {
        if (resolved.get(item.id) !== item.target && activePrimaryDesired.get(item.base) !== item.base) {
          activePrimaryDesired.set(item.base, item.base)
          reverted = true
        }
      }
      if (!reverted) {
        variableRename = resolved
        break
      }
    }
  }
  for (const [original, imported] of originToFinalVariable) {
    const mapped = variableRename.get(imported)
    if (mapped !== undefined) originToFinalVariable.set(original, mapped)
  }

  const candidate = structuredClone(system)
  const renamedCollections: Record<string, VariableCollection> = {}
  for (const [oldId, collection] of Object.entries(candidate.collections)) {
    const finalId = collectionRename.get(oldId) ?? oldId
    const copy = { ...collection }
    if (copy.extendsCollectionId !== undefined) {
      copy.extendsCollectionId = collectionRename.get(copy.extendsCollectionId) ?? copy.extendsCollectionId
    }
    if (copy.overrides) {
      const remapped: Record<string, Record<string, VariableValue>> = {}
      for (const [variableId, modes] of Object.entries(copy.overrides)) {
        const finalVariable = variableRename.get(variableId) ?? variableId
        const remappedModes: Record<string, VariableValue> = {}
        for (const [mode, value] of Object.entries(modes)) {
          remappedModes[mode] = isAliasValue(value)
            ? { alias: variableRename.get(value.alias) ?? value.alias }
            : value
        }
        remapped[finalVariable] = remappedModes
      }
      copy.overrides = remapped
    }
    renamedCollections[finalId] = copy
  }
  candidate.collections = renamedCollections
  const renamedVariables: DesignSystem['variables'] = {}
  for (const [oldId, variable] of Object.entries(candidate.variables)) {
    const finalId = variableRename.get(oldId) ?? oldId
    const copy = { ...variable }
    copy.collection = collectionRename.get(copy.collection) ?? copy.collection
    const values: Record<string, VariableValue> = {}
    for (const [mode, value] of Object.entries(copy.values)) {
      values[mode] = isAliasValue(value)
        ? { alias: variableRename.get(value.alias) ?? value.alias }
        : value
    }
    copy.values = values
    renamedVariables[finalId] = copy
  }
  candidate.variables = renamedVariables
  const activeModes: Record<string, string> = {}
  for (const [collectionId, mode] of Object.entries(candidate.activeModes)) {
    activeModes[collectionRename.get(collectionId) ?? collectionId] = mode
  }
  candidate.activeModes = activeModes
  for (const style of Object.values(candidate.styles)) {
    if (!style.bindings) continue
    const bindings: Record<string, string> = {}
    for (const [field, variableId] of Object.entries(style.bindings)) {
      bindings[field] = variableRename.get(variableId) ?? variableId
    }
    style.bindings = bindings
  }

  const resolveCollectionId = (id: string): string | undefined => {
    const fromRetained = originToFinalCollection.get(id)
    if (fromRetained !== undefined && Object.hasOwn(candidate.collections, fromRetained)) return fromRetained
    const renamed = collectionRename.get(id)
    if (renamed !== undefined && Object.hasOwn(candidate.collections, renamed)) return renamed
    return Object.hasOwn(candidate.collections, id) ? id : undefined
  }
  const resolveVariableId = (id: string): string | undefined => {
    const fromRetained = originToFinalVariable.get(id)
    if (fromRetained !== undefined && Object.hasOwn(candidate.variables, fromRetained)) return fromRetained
    const renamed = variableRename.get(id)
    if (renamed !== undefined && Object.hasOwn(candidate.variables, renamed)) return renamed
    return Object.hasOwn(candidate.variables, id) ? id : undefined
  }

  for (const entry of retained.collections) {
    const finalId = originToFinalCollection.get(entry.originalId)
    if (!finalId || !entry.modes || !Object.hasOwn(candidate.collections, finalId)) continue
    const collection = candidate.collections[finalId]
    const modes = entry.modes
    if (modes.length === collection.modes.length &&
        collection.modes.length > 0 &&
        modes.includes(collection.defaultMode) &&
        modes.every(mode => collection.modes.includes(mode)) &&
        collection.modes.every(mode => modes.includes(mode))) {
      collection.modes = [...modes]
    }
  }

  for (const entry of retained.collections) {
    if (!entry.extends) continue
    const childFinal = resolveCollectionId(entry.originalId)
    const parentFinal = resolveCollectionId(entry.extends)
    if (!childFinal || !parentFinal || childFinal === parentFinal) continue
    const collection = candidate.collections[childFinal]
    if (!collection || !Object.hasOwn(candidate.collections, parentFinal)) continue
    const previous = collection.extendsCollectionId
    collection.extendsCollectionId = parentFinal
    if (!validInheritance(candidate)) {
      if (previous === undefined) delete collection.extendsCollectionId
      else collection.extendsCollectionId = previous
    }
  }

  for (const entry of retained.collections) {
    if (!entry.overrides.size) continue
    const childFinal = resolveCollectionId(entry.originalId)
    if (!childFinal) continue
    let chain: string[]
    try {
      chain = collectionInheritanceChain(candidate, childFinal)
    } catch {
      continue
    }
    if (chain.length < 2) continue
    const ancestors = new Set(chain.slice(1))
    const childModes = candidate.collections[childFinal]?.modes ?? []
    for (const [variableOriginal, modeMap] of entry.overrides) {
      const variableFinal = resolveVariableId(variableOriginal)
      const variable = variableFinal && Object.hasOwn(candidate.variables, variableFinal)
        ? candidate.variables[variableFinal]
        : undefined
      if (!variableFinal || !variable || !ancestors.has(variable.collection)) continue
      const kind = variable.kind
      for (const [mode, retainedValue] of modeMap) {
        if (!childModes.includes(mode)) continue
        const value = resolveOverrideValue(
          Boolean(doc.colorManagement),
          candidate,
          resolveVariableId,
          kind,
          retainedValue,
        )
        if (value === undefined) continue
        const collection = candidate.collections[childFinal]
        if (!collection) break
        const previousModes = collection.overrides && Object.hasOwn(collection.overrides, variableFinal)
          ? collection.overrides[variableFinal]
          : undefined
        const previous = previousModes && Object.hasOwn(previousModes, mode) ? previousModes[mode] : undefined
        const hadVariable = Boolean(previousModes)
        collection.overrides ??= {}
        collection.overrides[variableFinal] = { ...(previousModes ?? {}), [mode]: value }
        if (!validInheritance(candidate)) {
          const current = candidate.collections[childFinal]?.overrides
          if (current && Object.hasOwn(current, variableFinal)) {
            const modes = current[variableFinal]
            if (previous === undefined) delete modes[mode]
            else modes[mode] = previous
            if (!Object.keys(modes).length) delete current[variableFinal]
            if (!hadVariable && !Object.keys(modes).length) delete current[variableFinal]
            if (!Object.keys(current).length) {
              const owner = candidate.collections[childFinal]
              if (owner && owner.overrides === current) delete owner.overrides
            }
          }
        }
      }
    }
  }

  for (const [collectionOriginal, mode] of retained.activeModes) {
    const finalId = resolveCollectionId(collectionOriginal)
    if (!finalId) continue
    if (candidate.collections[finalId].modes.includes(mode)) candidate.activeModes[finalId] = mode
  }

  if (!validInheritance(candidate)) return
  for (const [collectionId, mode] of Object.entries(candidate.activeModes)) {
    if (!Object.hasOwn(candidate.collections, collectionId) || !candidate.collections[collectionId].modes.includes(mode)) return
  }
  for (const variable of Object.values(candidate.variables)) {
    const collection = Object.hasOwn(candidate.collections, variable.collection)
      ? candidate.collections[variable.collection]
      : undefined
    if (!collection || collection.modes.length !== Object.keys(variable.values).length) return
  }

  doc.designSystem = candidate
  for (const node of Object.values(doc.nodes)) {
    if (node.bindings) {
      const bindings: Record<string, string> = {}
      for (const [field, variableId] of Object.entries(node.bindings)) {
        bindings[field] = remapVariableReference(variableRename, variableId)
      }
      node.bindings = bindings
    }
    if (node.variableModes && Object.keys(node.variableModes).length) {
      const modes: Record<string, string> = {}
      for (const [collectionId, mode] of Object.entries(node.variableModes)) {
        modes[remapVariableReference(collectionRename, collectionId)] = mode
      }
      node.variableModes = modes
    }
    const instance = node.instance
    if (!instance?.overrides) continue
    for (const fields of Object.values(instance.overrides)) {
      const bindings = fields.bindings
      if (isRecord(bindings)) {
        for (const [field, variableId] of Object.entries(bindings)) {
          if (typeof variableId === 'string') bindings[field] = remapVariableReference(variableRename, variableId)
        }
      }
      const modes = fields.variableModes
      if (isRecord(modes)) {
        const remapped: Record<string, string> = {}
        for (const [collectionId, mode] of Object.entries(modes)) {
          if (typeof mode === 'string') remapped[remapVariableReference(collectionRename, collectionId)] = mode
        }
        fields.variableModes = remapped
      }
    }
  }
  for (const page of doc.pages) {
    if (!page.variableModes || !Object.keys(page.variableModes).length) continue
    const modes: Record<string, string> = {}
    for (const [collectionId, mode] of Object.entries(page.variableModes)) {
      modes[remapVariableReference(collectionRename, collectionId)] = mode
    }
    page.variableModes = modes
  }
  remapPrototypeReferences(doc.prototype, collectionRename, variableRename)
}
