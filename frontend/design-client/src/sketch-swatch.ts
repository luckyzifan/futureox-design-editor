import { validColor } from './color'
import { cloneValue } from './draft'
import { emptySystem, variableValue, type DesignSystem } from './design-system'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { uid, type DesignDocument } from './model'
import { normalizedOverrideInteractions, type Interaction, type PrototypeAction } from './prototype'
import { allActions } from './prototype-logic'
import { resourceLimits } from './resource-budget'
import { utf8ByteLength } from './shared/encoding'

export const SKETCH_COLORS_COLLECTION = 'SketchColors'
export const SKETCH_LIGHT_MODE = 'Light'
export const SKETCH_DARK_MODE = 'Dark'
const DEFAULT_MODE = 'Default'
const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

/** Local color variables include the native SketchColors collection and
 * color variables imported from local .fig/.fd files. Foreign library
 * variables stay keyed by `library/...` and are never rewritten here. */
export function isLocalSketchColorVariable(
  id: string,
  variable: Pick<DesignSystem['variables'][string], 'kind' | 'collection'> | undefined,
) {
  return !!variable && variable.kind === 'color' && !id.includes('/') && !variable.collection.includes('/')
}

type SwatchEntry = {
  _class?: string
  do_objectID: string
  name: string
  value?: unknown
  userDescription?: string
  [key: string]: unknown
}

/** Sketch stores native swatch colors as RGBA records. Valid values accepted by
 * the editor are six-digit hex or CSS color(space r g b [/ a]). */
function rgbRecord(color: string) {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    return {
      _class: 'color',
      alpha: 1,
      red: parseInt(color.slice(1, 3), 16) / 255,
      green: parseInt(color.slice(3, 5), 16) / 255,
      blue: parseInt(color.slice(5, 7), 16) / 255,
    }
  }
  const parts = color.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
  const alpha = parts.length === 6 ? Number(parts[5]) : 1
  const channels = parts.slice(1, 4).map(Number)
  if (channels.some(value => !Number.isFinite(value))) return null
  const record: Record<string, unknown> = {
    _class: 'color',
    alpha: Number.isFinite(alpha) ? alpha : 1,
    red: channels[0],
    green: channels[1],
    blue: channels[2],
  }
  if (parts[0] !== 'srgb') record.colorSpace = parts[0]
  return record
}

export function resolveSketchColor(variable: DesignSystem['variables'][string], mode: string, managed = false) {
  const raw = variable.values[mode]
  return typeof raw === 'string' && validColor(raw, managed) ? raw : undefined
}

export function sketchColorValueFor(
  variable: DesignSystem['variables'][string],
  system?: DesignSystem,
  id?: string,
  managed = false,
) {
  const collection = system?.collections[variable.collection]
  const values: Record<string, string> = {}
  for (const mode of collection?.modes ?? Object.keys(variable.values)) {
    const direct = resolveSketchColor(variable, mode, managed)
    if (direct) {
      values[mode] = direct
      continue
    }
    if (system && id) {
      let resolved: unknown
      try {
        resolved = variableValue(system, id, { ...system.activeModes, [variable.collection]: mode })
      } catch {
        resolved = undefined
      }
      if (typeof resolved === 'string' && validColor(resolved, managed)) values[mode] = resolved
    }
  }
  const light = values[SKETCH_LIGHT_MODE]
  const dark = values[SKETCH_DARK_MODE]
  if (light && dark) {
    const lightRecord = rgbRecord(light)
    const darkRecord = rgbRecord(dark)
    if (lightRecord && darkRecord) {
      return { _class: 'MSAdaptableColor', light: lightRecord, dark: darkRecord }
    }
  }
  const fallbackMode = collection?.defaultMode ?? Object.keys(variable.values)[0]
  const chosen = values[fallbackMode] ?? values[SKETCH_LIGHT_MODE] ?? Object.values(values)[0]
  return chosen ? rgbRecord(chosen) ?? undefined : undefined
}

function nextWireId(id: string) {
  const candidate = id.toUpperCase()
  return UUID.test(candidate) ? candidate : uid().toUpperCase()
}

/** Keep the native Sketch swatch tables in lockstep with the document's local
 * color variables, including variables imported from local .fig files. Foreign
 * mappings live under `library/id` keys and are never rewritten here. */
export function syncSketchSwatchTables(doc: DesignDocument) {
  const system = doc.designSystem
  if (!system) return
  const existingFields = system.sketchContainers
  const previousMap = (existingFields?.sketchSwatchVariables && typeof existingFields.sketchSwatchVariables === 'object'
    ? { ...(existingFields.sketchSwatchVariables as Record<string, string>) }
    : {}) as Record<string, string>
  const local = Object.entries(system.variables).filter(([id, variable]) =>
    isLocalSketchColorVariable(id, variable),
  )
  if (
    !local.length &&
    !Object.keys(previousMap).some(key => !key.includes('/')) &&
    !existingFields?.sharedSwatches
  )
    return
  const fields = (system.sketchContainers ??= {})
  const previous = previousMap
  const next: Record<string, string> = {}
  for (const [key, wire] of Object.entries(previous)) {
    if (key.includes('/') && typeof wire === 'string') next[key] = wire
  }
  for (const [id] of local) next[id] = nextWireId(previous[id] ?? id)
  const hasMappings = Object.keys(next).length > 0
  if (hasMappings) fields.sketchSwatchVariables = next
  else if (fields.sketchSwatchVariables) delete fields.sketchSwatchVariables

  const container = fields.sharedSwatches as { _class?: string; objects?: SwatchEntry[] } | undefined
  const existing = Array.isArray(container?.objects) ? container.objects : []
  const localWires = new Map(local.map(([id]) => [next[id].toUpperCase(), id]))
  const byWire = new Map<string, SwatchEntry>()
  for (const entry of existing) {
    const wire = typeof entry?.do_objectID === 'string' ? entry.do_objectID.toUpperCase() : ''
    if (wire && localWires.has(wire) && !byWire.has(wire)) byWire.set(wire, entry)
  }
  const ordered: SwatchEntry[] = []
  const emitted = new Set<string>()
  for (const entry of existing) {
    const wire = typeof entry?.do_objectID === 'string' ? entry.do_objectID.toUpperCase() : ''
    if (!localWires.has(wire) || emitted.has(wire)) continue
    emitted.add(wire)
    const id = localWires.get(wire) ?? ''
    const variable = system.variables[id]
    const previousEntry = byWire.get(wire) ?? entry
    const value = sketchColorValueFor(variable, system, id, !!doc.colorManagement)
    const updated: SwatchEntry = {
      ...previousEntry,
      _class: previousEntry._class ?? 'swatch',
      do_objectID: previousEntry.do_objectID,
      name: variable.name,
      ...(value !== undefined ? { value } : {}),
    }
    if (variable.description) updated.userDescription = variable.description
    else delete updated.userDescription
    ordered.push(updated)
  }
  for (const [id, variable] of local) {
    const wire = next[id]
    const key = wire.toUpperCase()
    if (emitted.has(key)) continue
    emitted.add(key)
    const value = sketchColorValueFor(variable, system, id, !!doc.colorManagement)
    ordered.push({
      _class: 'swatch',
      do_objectID: wire,
      name: variable.name,
      ...(value !== undefined ? { value } : {}),
      ...(variable.description ? { userDescription: variable.description } : {}),
    })
  }
  if (ordered.length || container) {
    fields.sharedSwatches = {
      ...(container ?? { _class: 'swatchContainer' }),
      _class: container?._class ?? 'swatchContainer',
      objects: ordered,
    }
  }
  if (doc.schemaVersion < 4 && local.length) doc.schemaVersion = 4
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const SWATCH_ERRORS: Record<InterfaceLocale, {
  invalidMode: string
  inheritedCollection: string
  invalidVariable: string
  invalidCollection: string
}> = {
  'zh-CN': {
    invalidMode: '颜色模式无效',
    inheritedCollection: '扩展变量集合的模式继承自父集合，请在父集合中修改模式',
    invalidVariable: '颜色变量无效',
    invalidCollection: '颜色集合无效',
  },
  en: {
    invalidMode: 'Invalid color mode.',
    inheritedCollection: 'Extended variable collections inherit modes from their parent collection. Edit modes on the parent collection instead.',
    invalidVariable: 'Invalid color variable.',
    invalidCollection: 'Invalid color collection.',
  },
}

function swatchError(key: keyof (typeof SWATCH_ERRORS)['en']): Error {
  return new Error(SWATCH_ERRORS[interfacePreference.getSnapshot().locale][key])
}

function validSketchModeName(mode: string): boolean {
  return !!mode &&
    utf8ByteLength(mode) <= 512 &&
    !UNSAFE_OBJECT_KEYS.has(mode) &&
    !/[\u0000-\u001f\u007f]/.test(mode)
}

function validSketchCollectionId(collectionId: string): boolean {
  return !!collectionId &&
    utf8ByteLength(collectionId) <= 512 &&
    !collectionId.includes('/') &&
    !UNSAFE_OBJECT_KEYS.has(collectionId) &&
    !/[\u0000-\u001f\u007f]/.test(collectionId)
}

function isColorAliasCell(value: unknown): value is { alias: string } {
  return typeof value === 'object' && value !== null &&
    typeof (value as { alias?: unknown }).alias === 'string' &&
    Boolean((value as { alias: string }).alias)
}

function cloneVariableCell<T>(value: T): T {
  return typeof value === 'object' && value !== null ? ({ ...value } as T) : value
}

function cleanupRemovedCollectionModes(
  doc: DesignDocument,
  collectionId: string,
  removedModes: ReadonlySet<string>,
  fallbackMode: string,
) {
  if (!removedModes.size) return
  const system = doc.designSystem
  const collection = system?.collections[collectionId]
  if (collection?.overrides) {
    for (const [varId, modeMap] of Object.entries(collection.overrides)) {
      if (!modeMap || typeof modeMap !== 'object') continue
      for (const removed of removedModes) {
        if (Object.hasOwn(modeMap, removed)) delete modeMap[removed]
      }
      if (!Object.keys(modeMap).length) delete collection.overrides[varId]
    }
    if (!Object.keys(collection.overrides).length) delete collection.overrides
  }
  for (const page of doc.pages) {
    if (page.variableModes && removedModes.has(page.variableModes[collectionId])) {
      delete page.variableModes[collectionId]
      if (!Object.keys(page.variableModes).length) delete page.variableModes
    }
  }
  for (const node of Object.values(doc.nodes)) {
    if (node.variableModes && removedModes.has(node.variableModes[collectionId])) {
      delete node.variableModes[collectionId]
      if (!Object.keys(node.variableModes).length) delete node.variableModes
    }
    if (node.instance?.overrides) {
      for (const [key, fields] of Object.entries(node.instance.overrides)) {
        const vm = fields.variableModes as Record<string, string> | undefined
        if (vm && removedModes.has(vm[collectionId])) delete vm[collectionId]
        if (vm && typeof vm === 'object' && !Array.isArray(vm) && !Object.keys(vm).length) {
          delete fields.variableModes
        }
        if (!Object.keys(fields).length) delete node.instance.overrides[key]
      }
    }
  }
  if (!system) return
  const remapAction = (action: PrototypeAction) => {
    const targetId = action.targetVariable || action.targetVariableData?.id ||
      (action.kind === 'set-variable' ? action.target : undefined)
    const dataId = action.targetVariableData?.id || action.targetVariable ||
      (action.kind === 'set-variable' ? action.target : undefined)
    const targetHere = !!targetId && system.variables[targetId]?.collection === collectionId
    const dataHere = !!dataId && system.variables[dataId]?.collection === collectionId
    const setHere = action.targetVariableSetId === collectionId || action.targetVariableSetKey === collectionId
    if (action.targetVariableModeId && removedModes.has(action.targetVariableModeId) && (targetHere || setHere)) {
      action.targetVariableModeId = fallbackMode
    }
    if (action.targetVariableData?.modeId && removedModes.has(action.targetVariableData.modeId) &&
        (dataHere || (targetHere && !action.targetVariableModeId) || (setHere && !dataId))) {
      action.targetVariableData.modeId = fallbackMode
    }
  }
  const remapEvents = (events: Interaction[] | undefined) => {
    for (const event of events ?? []) {
      for (const action of allActions(event.actions)) remapAction(action)
      for (const action of allActions(event.endActions ?? [])) remapAction(action)
    }
  }
  for (const events of Object.values(doc.prototype?.interactions ?? {})) remapEvents(events)
  for (const node of Object.values(doc.nodes)) {
    for (const fields of Object.values(node.instance?.overrides ?? {})) {
      remapEvents(normalizedOverrideInteractions(fields))
    }
  }
}

function syncCollectionVariablesForModes(
  system: DesignSystem,
  collectionId: string,
  oldModes: readonly string[],
  oldDefault: string,
  cleaned: readonly string[],
  managed: boolean,
) {
  const validColorCell = (value: unknown): value is string | { alias: string } =>
    (typeof value === 'string' && validColor(value, managed)) || isColorAliasCell(value)
  for (const variable of Object.values(system.variables)) {
    if (variable.collection !== collectionId) continue
    const previous = { ...variable.values }
    const sourceMode = oldModes.includes(oldDefault) ? oldDefault : oldModes[0]
    const colorFallback = (() => {
      const raw = previous[sourceMode]
      if (validColorCell(raw)) return raw
      for (const mode of oldModes) {
        const candidate = previous[mode]
        if (validColorCell(candidate)) return candidate
      }
      return '#000000'
    })()
    const fallback = variable.kind === 'color' ? colorFallback : previous[sourceMode] ?? Object.values(previous)[0]
    const nextValues: typeof variable.values = {}
    for (const mode of cleaned) {
      if (Object.hasOwn(previous, mode)) {
        nextValues[mode] = cloneVariableCell(previous[mode])
      } else if ((mode === SKETCH_LIGHT_MODE || mode === SKETCH_DARK_MODE) && Object.hasOwn(previous, DEFAULT_MODE)) {
        nextValues[mode] = cloneVariableCell(previous[DEFAULT_MODE])
      } else if (fallback !== undefined) {
        nextValues[mode] = cloneVariableCell(fallback)
      }
    }
    variable.values = nextValues
  }
}

function syncCollectionOverridesForModes(
  collection: DesignSystem['collections'][string],
  oldModes: readonly string[],
  oldDefault: string,
  cleaned: readonly string[],
  removedModes: ReadonlySet<string>,
) {
  if (!collection.overrides) return
  const oldModeSet = new Set(oldModes)
  const sourceMode = oldModes.includes(oldDefault) ? oldDefault : oldModes[0]
  for (const [varId, modeMap] of Object.entries(collection.overrides)) {
    if (!modeMap || typeof modeMap !== 'object') {
      delete collection.overrides[varId]
      continue
    }
    const nextModes: Record<string, DesignSystem['variables'][string]['values'][string]> = {}
    for (const mode of cleaned) {
      if (Object.hasOwn(modeMap, mode)) {
        nextModes[mode] = cloneVariableCell(modeMap[mode])
      } else if (!oldModeSet.has(mode)) {
        if ((mode === SKETCH_LIGHT_MODE || mode === SKETCH_DARK_MODE) && Object.hasOwn(modeMap, DEFAULT_MODE)) {
          nextModes[mode] = cloneVariableCell(modeMap[DEFAULT_MODE])
        } else if (sourceMode && Object.hasOwn(modeMap, sourceMode)) {
          nextModes[mode] = cloneVariableCell(modeMap[sourceMode])
        } else if (removedModes.size > 0) {
          const fallbackMode = oldModes.find(m => removedModes.has(m) && Object.hasOwn(modeMap, m))
          if (fallbackMode) nextModes[mode] = cloneVariableCell(modeMap[fallbackMode])
        }
      }
    }
    if (Object.keys(nextModes).length) collection.overrides[varId] = nextModes
    else delete collection.overrides[varId]
  }
  if (!Object.keys(collection.overrides).length) delete collection.overrides
}

function extendingDescendantCollectionIds(system: DesignSystem, rootCollectionId: string): string[] {
  const descendants: string[] = []
  const visited = new Set<string>([rootCollectionId])
  const queue = [rootCollectionId]
  for (let index = 0; index < queue.length; index++) {
    const parentId = queue[index]
    for (const [childId, col] of Object.entries(system.collections)) {
      if (col.extendsCollectionId === parentId && !visited.has(childId)) {
        visited.add(childId)
        descendants.push(childId)
        queue.push(childId)
      }
    }
  }
  return descendants
}

/** Change a local color collection's modes while initializing every sketch
 * swatch for the new columns. Existing values survive matching modes. */
export function setSketchColorModes(
  doc: DesignDocument,
  modes: string[],
  defaultMode?: string,
  collectionId: string = SKETCH_COLORS_COLLECTION,
) {
  if (!Array.isArray(modes)) throw swatchError('invalidMode')
  const cleaned = modes.map(mode => (typeof mode === 'string' ? mode.trim() : '')).filter(Boolean)
  if (!cleaned.length || cleaned.length > resourceLimits().maxVariableModes || new Set(cleaned).size !== cleaned.length) {
    throw swatchError('invalidMode')
  }
  if (cleaned.some(mode => !validSketchModeName(mode))) throw swatchError('invalidMode')
  if (!validSketchCollectionId(collectionId)) throw swatchError('invalidMode')
  const existingCollections = doc.designSystem?.collections
  const existingBeforeInit = existingCollections && Object.hasOwn(existingCollections, collectionId)
    ? existingCollections[collectionId]
    : undefined
  if (existingBeforeInit?.extendsCollectionId?.trim()) {
    throw swatchError('inheritedCollection')
  }
  const system = (doc.designSystem ??= emptySystem())
  const existing = system.collections[collectionId]
  const chosenDefault = defaultMode && cleaned.includes(defaultMode)
    ? defaultMode
    : existing && cleaned.includes(existing.defaultMode)
      ? existing.defaultMode
      : cleaned[0]
  const oldModes = existing?.modes ?? [DEFAULT_MODE]
  const oldDefault = existing?.defaultMode ?? DEFAULT_MODE
  const removedModes = new Set(oldModes.filter(mode => !cleaned.includes(mode)))
  const baseCollection = {
    ...(existing ?? {}),
    name: existing?.name ?? 'Colors',
    modes: [...cleaned],
    defaultMode: chosenDefault,
  }
  system.collections[collectionId] = baseCollection
  if (!system.activeModes[collectionId] || !cleaned.includes(system.activeModes[collectionId])) {
    system.activeModes[collectionId] = chosenDefault
  }
  const managed = !!doc.colorManagement
  syncCollectionVariablesForModes(system, collectionId, oldModes, oldDefault, cleaned, managed)
  syncCollectionOverridesForModes(baseCollection, oldModes, oldDefault, cleaned, removedModes)
  cleanupRemovedCollectionModes(doc, collectionId, removedModes, chosenDefault)

  for (const extId of extendingDescendantCollectionIds(system, collectionId)) {
    const ext = system.collections[extId]
    if (!ext) continue
    const extOldModes = ext.modes.length ? ext.modes : [DEFAULT_MODE]
    const extOldDefault = ext.defaultMode || extOldModes[0]
    const extRemovedModes = new Set(extOldModes.filter(mode => !cleaned.includes(mode)))
    const extChosenDefault = defaultMode && cleaned.includes(defaultMode)
      ? defaultMode
      : cleaned.includes(extOldDefault)
        ? extOldDefault
        : chosenDefault
    const nextExt = {
      ...ext,
      modes: [...cleaned],
      defaultMode: extChosenDefault,
    }
    system.collections[extId] = nextExt
    if (!system.activeModes[extId] || !cleaned.includes(system.activeModes[extId])) {
      system.activeModes[extId] = extChosenDefault
    }
    syncCollectionVariablesForModes(system, extId, extOldModes, extOldDefault, cleaned, managed)
    syncCollectionOverridesForModes(nextExt, extOldModes, extOldDefault, cleaned, extRemovedModes)
    cleanupRemovedCollectionModes(doc, extId, extRemovedModes, extChosenDefault)
  }

  syncSketchSwatchTables(doc)
  return system.collections[collectionId]
}

export type CreateSketchSwatchOptions = {
  modes?: string[]
  defaultMode?: string
  values?: Record<string, string>
  description?: string
}

/** The native color definition and the document variable share one UUID.
 * Multi-mode (for example adaptive Light/Dark) collections initialize every
 * mode so new variables never fail on existing adaptive documents. */
export function createSketchSwatch(
  doc: DesignDocument,
  name: string,
  color: string,
  options?: CreateSketchSwatchOptions,
) {
  name = name.trim()
  if (!name || name.length > 120 || !validColor(color, !!doc.colorManagement)) throw swatchError('invalidVariable')
  const existingCollections = doc.designSystem?.collections
  const existing = existingCollections && Object.hasOwn(existingCollections, SKETCH_COLORS_COLLECTION)
    ? existingCollections[SKETCH_COLORS_COLLECTION]
    : undefined
  const rawModes = options?.modes
  if (rawModes !== undefined && !Array.isArray(rawModes)) throw swatchError('invalidMode')
  const requestedModes = rawModes?.length
    ? [...new Set(rawModes.map(mode => (typeof mode === 'string' ? mode.trim() : '')).filter(Boolean))]
    : []
  if (rawModes && rawModes.length > 0 && requestedModes.length === 0) throw swatchError('invalidMode')
  if (requestedModes.some(mode => !validSketchModeName(mode))) throw swatchError('invalidMode')
  const modesToApply = !existing && requestedModes.length
    ? requestedModes
    : existing && requestedModes.some(mode => !existing.modes.includes(mode))
      ? [...existing.modes, ...requestedModes.filter(mode => !existing.modes.includes(mode))]
      : undefined
  if (modesToApply) {
    if (
      !modesToApply.length ||
      modesToApply.length > resourceLimits().maxVariableModes ||
      new Set(modesToApply).size !== modesToApply.length ||
      modesToApply.some(mode => !validSketchModeName(mode))
    ) {
      throw swatchError('invalidMode')
    }
    if (existing?.extendsCollectionId?.trim()) throw swatchError('inheritedCollection')
  } else if (existing && !existing.modes.length) {
    throw swatchError('invalidCollection')
  }
  const system = (doc.designSystem ??= emptySystem())
  if (modesToApply) {
    setSketchColorModes(doc, modesToApply, !existing ? options?.defaultMode : existing.defaultMode)
  } else if (!existing) {
    system.collections[SKETCH_COLORS_COLLECTION] = { name: 'Colors', modes: [DEFAULT_MODE], defaultMode: DEFAULT_MODE }
    system.activeModes[SKETCH_COLORS_COLLECTION] = DEFAULT_MODE
  }
  const collection = system.collections[SKETCH_COLORS_COLLECTION]
  if (!collection || !collection.modes.length) throw swatchError('invalidCollection')
  const id = uid().toUpperCase()
  const values: Record<string, string> = {}
  for (const mode of collection.modes) {
    const candidate = options?.values?.[mode]
    values[mode] = typeof candidate === 'string' && validColor(candidate, !!doc.colorManagement) ? candidate : color
  }
  const variable: DesignSystem['variables'][string] = {
    name,
    collection: SKETCH_COLORS_COLLECTION,
    kind: 'color',
    values,
    ...(options?.description ? { description: options.description } : {}),
  }
  system.variables[id] = variable
  const fields = (system.sketchContainers ??= {})
  fields.sketchSwatchVariables = {
    ...(fields.sketchSwatchVariables as Record<string, string> | undefined),
    [id]: id,
  }
  syncSketchSwatchTables(doc)
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
  return id
}

/** Duplicate a local color variable with all mode values intact. */
export function duplicateSketchSwatch(doc: DesignDocument, sourceId: string, name: string) {
  const system = doc.designSystem
  const source = system?.variables[sourceId]
  if (!system || !source || !isLocalSketchColorVariable(sourceId, source)) {
    throw swatchError('invalidVariable')
  }
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 120) throw swatchError('invalidVariable')
  const id = uid().toUpperCase()
  const values: DesignSystem['variables'][string]['values'] = {}
  for (const mode of system.collections[source.collection]?.modes ?? Object.keys(source.values)) {
    const raw = source.values[mode]
    values[mode] = typeof raw === 'object' && raw !== null ? { ...raw } : raw
  }
  system.variables[id] = {
    ...cloneValue(source),
    name: trimmed,
    values,
  }
  syncSketchSwatchTables(doc)
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
  return id
}

/** Seed newly allocated swatch UUIDs from an observed mode-rename result and
 * project the full derived Sketch swatch tables through the canonical writer. */
export function projectSketchSwatchModeRename(
  before: DesignDocument,
  beforeSystem: DesignSystem,
  observedSystem: DesignSystem,
  expectedSystem: DesignSystem,
): boolean {
  if (!beforeSystem.sketchContainers && !observedSystem.sketchContainers) return true
  const previous = (beforeSystem.sketchContainers?.sketchSwatchVariables ?? {}) as Record<string, string>
  const observed = (observedSystem.sketchContainers?.sketchSwatchVariables ?? {}) as Record<string, string>
  const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
  const used = new Set(Object.values(previous).filter(w => typeof w === 'string').map(w => w.toUpperCase()))
  const newWires: Record<string, string> = {}
  for (const [id, variable] of Object.entries(expectedSystem.variables))
    if (isLocalSketchColorVariable(id, variable) && uuid.test(previous[id] ?? id))
      used.add((previous[id] ?? id).toUpperCase())
  for (const [id, variable] of Object.entries(expectedSystem.variables)) {
    if (!isLocalSketchColorVariable(id, variable) || uuid.test(previous[id] ?? id)) continue
    const wire = observed[id]
    if (typeof wire !== 'string' || !uuid.test(wire) || used.has(wire.toUpperCase())) return false
    used.add(wire.toUpperCase())
    newWires[id] = wire
  }
  if (Object.keys(newWires).length) {
    (expectedSystem.sketchContainers ??= {}).sketchSwatchVariables = { ...previous, ...newWires }
  }
  syncSketchSwatchTables({ ...before, designSystem: expectedSystem })
  return true
}
