import {
  uid,
  validateDocument,
  hasLocalVariableModes,
  node,
  type DesignDocument,
  type DesignNode,
  type TextStyle,
} from './model'
import { utf8ByteLength } from './shared/encoding'
import { cloneValue } from './draft'
import { resourceLimits } from './resource-budget'
import { variableModeLimit } from './variable-limits'
import { defaultColorSettings, validColor } from './color'
import { equalValue } from './document-patch'
import { installSketchResources, inheritSketchTypography, syncInstanceOverrideTextStyle, syncInstanceOverrideSharedCorners } from './sketch-library-resources'
import { applySharedCorners } from './sketch-shared-corners'
import { importFonts } from './text'
import { copyReferencedRasterAssets } from './raster-assets'
import { effectiveComponentProperties, remapReferences } from './components'
import {
  isOverrideInteractionList,
  prototypeInteractionListReferences,
  prototypeInteractionsReference,
  remapPrototypeInteractionListReferences,
} from './prototype-logic'
import { interfacePreference } from './interface-preference'
import { findComponentPage } from './component-pages'
import { TEXT_PATH_SOURCE_BINDING } from './text-path-link'
import { migrateVariantAxisBindings, type VariantAxisMigration } from './variant-binding-paths'
export type VariableValue = string | number | boolean | { alias: string }
export type VariableCodeSyntax = { WEB?: string; ANDROID?: string; iOS?: string }
export const MOTION_VARIABLE_SCHEMA = 36
export const MAX_COLLECTION_INHERITANCE_DEPTH = 16
export type VariableKind = 'color' | 'number' | 'boolean' | 'string' | 'timing' | 'easing'
export const isMotionVariable = (kind: unknown) => kind === 'timing' || kind === 'easing'
export type VariableCollection = {
  name: string
  modes: string[]
  defaultMode: string
  /** Figma `hiddenFromPublishing`: private local resource, excluded from published libraries. */
  hiddenFromPublishing?: boolean
  /** Optional parent collection ID for Figma Extended Variable Collections. */
  extendsCollectionId?: string
  /** Sparse per-inherited-variable mode overrides (`variableId -> modeName -> value`). */
  overrides?: Record<string, Record<string, VariableValue>>
}
export type DesignSystem = {
  rasterAssets?: Record<string, string>
  motionTextStyles?: Record<string, import('./motion-tracks').TextMotionStyle>
  annotationCategories?: import('./model').AnnotationCategory[]
  sketchDatasets?: Record<string, import('./sketch-data').SketchDataset>
  fontSources?: Record<string, { style?: string; runs?: Record<string, string>; resolved?: string[]; digest?: string; runDigests?: Record<string, string> }>
  /** Format metadata is preserved separately from executable variable bindings. */
  sketchContainers?: Record<string, unknown>
  collections: Record<string, VariableCollection>
  variables: Record<
    string,
    {
      name: string
      collection: string
      kind: VariableKind
      /** Absent means every field of this kind. An empty list is hidden from pickers. */
      scopes?: string[]
      values: Record<string, VariableValue>
      /** Empty or omitted means the variable has no description. */
      description?: string
      codeSyntax?: VariableCodeSyntax
      /** Figma `hiddenFromPublishing`: private local resource, excluded from published libraries. */
      hiddenFromPublishing?: boolean
    }
  >
  activeModes: Record<string, string>
  /** Paint styles may carry the borders/shadows of a full Sketch layer
   * style; they resolve together with the fills (schema 12). */
  styles: Record<string, {
    name: string
    kind: 'paint' | 'text' | 'effect' | 'grid'
    /** Figma `hiddenFromPublishing`: private local resource, excluded from published libraries. */
    hiddenFromPublishing?: boolean
    value: unknown
    strokes?: import('./model').Stroke[]
    effects?: import('./model').Effect[]
    sketchCorners?: import('./sketch-shared-corners').SharedCorners
    /** Style-level variable bindings (path -> variableId), resolved in each consumer's active mode. */
    bindings?: Record<string, string>
  }>
  libraries: Record<
    string,
    {
      name: string
      version: number
      digest: string
      componentIds: string[]
      nodeMap: Record<string, string>
      pageId?: string
    }
  >
}
export const emptySystem = (): DesignSystem => ({
  collections: {},
  variables: {},
  activeModes: {},
  styles: {},
  libraries: {},
})

export function componentLibraryOwners(system: DesignSystem): Map<string, string> {
  const owners = new Map<string, string>()
  for (const id of Object.keys(system.libraries).sort()) {
    const library = system.libraries[id]
    for (const component of library.componentIds) owners.set(component, id)
    for (const component of Object.values(library.nodeMap ?? {})) owners.set(component, id)
  }
  return owners
}

/** Record a known source for local design checks after an explicit detach. */
export function rememberDetachedLibraryComponents(draft: DesignDocument, nodeIds: readonly string[]) {
  const system = draft.designSystem
  if (!system || !Object.keys(system.libraries).length) return
  const libraries = componentLibraryOwners(system)
  for (const id of nodeIds) {
    const component = draft.nodes[id]?.instance?.componentId
    const library = component && libraries.get(component)
    if (!library) continue
    const containers = system.sketchContainers ??= {}
    const previous = containers.detachedLibraryComponents
    if (!previous || typeof previous !== 'object' || Array.isArray(previous)) containers.detachedLibraryComponents = {}
    ;(containers.detachedLibraryComponents as Record<string, string>)[id] = library
  }
}
export type DesignDependencyMap = {
  sketchDatasets?: Map<string, string>
  collections: Map<string, string>
  variables: Map<string, string>
  styles: Map<string, string>
}
/** Sketch layout and text-path link metadata stored in `bindings` are not
 * design-system variables. Mirrors the kernel's `is_non_variable_binding_key`
 * allowlist. */
export const sketchLayoutReceiptBindings: ReadonlySet<string> = new Set([
  'sketchSmartLayout',
  'sketchLegacyConstraints',
  'sketchFixedUnpinnedAxes',
  'sketchStack',
  'sketchModernLayout',
  'sketchSourceTransform',
  TEXT_PATH_SOURCE_BINDING,
])
export function isSketchLayoutReceiptBinding(path: string) {
  return sketchLayoutReceiptBindings.has(path)
}
function designReferences(n: DesignNode) {
  return [n, ...Object.values(n.instance?.overrides || {})] as Array<{
    bindings?: Record<string, string>
    styleRefs?: Record<string, string>
    variableModes?: Record<string, string>
  }>
}
function boundVariableIds(bindings: Record<string, string> | undefined) {
  return Object.entries(bindings || {})
    .filter(([path]) => !isSketchLayoutReceiptBinding(path))
    .map(([, id]) => id)
}
function remapPaintStyleSources(
  style: DesignSystem['styles'][string],
  nodeIds: ReadonlyMap<string, string>,
) {
  if (style.kind !== 'paint') return
  const remapPaint = (paint: unknown) => {
    if (!paint || typeof paint !== 'object' || Array.isArray(paint)) return
    const sourceNodeId = (paint as { sourceNodeId?: unknown }).sourceNodeId
    if (typeof sourceNodeId === 'string') {
      const mapped = nodeIds.get(sourceNodeId)
      if (mapped) (paint as { sourceNodeId?: string }).sourceNodeId = mapped
    }
  }
  if (Array.isArray(style.value)) {
    for (const paint of style.value) remapPaint(paint)
  } else {
    remapPaint(style.value)
  }
  if (Array.isArray(style.strokes)) {
    for (const stroke of style.strokes) {
      if (stroke && typeof stroke === 'object') remapPaint((stroke as { paint?: unknown }).paint)
    }
  }
}
/** Copy only resources used by the pasted graph. Every alias mode is reachable,
 * even if that mode is inactive at copy time. Cross-document collisions always
 * get independent identities, including collections with a different mode. */
export function importDesignDependencies(
  target: DesignDocument,
  source: DesignDocument,
  nodes: DesignNode[],
  nodeIds?: ReadonlyMap<string, string>,
): DesignDependencyMap {
  const references = nodes.flatMap(designReferences),
    variables = new Set(references.flatMap((n) => boundVariableIds(n.bindings))),
    styles = new Set(references.flatMap((n) => Object.values(n.styleRefs || {}))),
    collections = new Set(references.flatMap((n) => Object.keys(n.variableModes || {}))),
    result: DesignDependencyMap = {
      collections: new Map(), variables: new Map(), styles: new Map(),
    }
  const boundDatasets = new Set(nodes.flatMap(n => n.sketchData ? [n.sketchData.datasetId] : []))
  if (boundDatasets.size && target.schemaVersion < 38) target.schemaVersion = 38
  for (const id of boundDatasets) {
    if (id.startsWith('builtin-')) continue
    const datasets = source.designSystem?.sketchDatasets
    const dataset = datasets && Object.hasOwn(datasets, id) ? datasets[id] : undefined
    if (!dataset) throw new Error('剪贴板缺少绑定的数据集')
    const system = target.designSystem ??= emptySystem()
    const catalog = system.sketchDatasets ??= {}
    if (target === source || equalValue(catalog[id], dataset)) continue
    // Another document, including a copy with the same document ID, can
    // legitimately carry a different resource with the same authored ID.
    const local = Object.hasOwn(catalog, id) ? uid() : id
    catalog[local] = { ...cloneValue(dataset), id: local }
    ;(result.sketchDatasets ??= new Map()).set(id, local)
  }
  const needsModes = hasLocalVariableModes({ nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) })
  if (!variables.size && !styles.size && !collections.size) {
    if (needsModes) {
      if (!source.designSystem) throw new Error('剪贴板缺少设计系统资源')
      target.designSystem ??= emptySystem()
      target.schemaVersion = Math.max(target.schemaVersion, 6) as 6 | 7 | 8 | 9 | 10
    }
    return result
  }
  const incoming = source.designSystem
  if (!incoming) throw new Error('剪贴板缺少设计系统资源')
  for (const reference of references)
    for (const [id, mode] of Object.entries(reference.variableModes || {}))
      if (!Object.hasOwn(incoming.collections, id) || !incoming.collections[id].modes.includes(mode))
        throw new Error('剪贴板缺少局部变量模式或集合')
  for (const id of styles) {
    const style = Object.hasOwn(incoming.styles, id) ? incoming.styles[id] : undefined
    if (!style) throw new Error('剪贴板缺少共享样式')
    for (const varId of Object.values(style.bindings || {}))
      if (typeof varId === 'string' && varId) variables.add(varId)
  }
  const pendingVars = new Set(variables), pendingCols = new Set(collections)
  const processedVars = new Set<string>(), processedCols = new Set<string>()
  const addVariable = (id: unknown) => {
    if (typeof id !== 'string' || !id || variables.has(id)) return
    variables.add(id)
    pendingVars.add(id)
  }
  const addAlias = (value: unknown) => {
    if (typeof value === 'object' && value !== null && 'alias' in value)
      addVariable((value as { alias?: unknown }).alias)
  }
  // Resolve variables, aliases, collection inheritance and extended-collection
  // overrides to a true fixed point; resources discovered late may themselves
  // reach additional collections, overrides and alias targets.
  while (pendingVars.size || pendingCols.size) {
    while (pendingCols.size) {
      const cid = pendingCols.values().next().value as string
      pendingCols.delete(cid)
      if (processedCols.has(cid)) continue
      processedCols.add(cid)
      const col = Object.hasOwn(incoming.collections, cid) ? incoming.collections[cid] : undefined
      if (!col) throw new Error('剪贴板缺少变量或集合')
      if (col.extendsCollectionId && !collections.has(col.extendsCollectionId)) {
        collections.add(col.extendsCollectionId)
        pendingCols.add(col.extendsCollectionId)
      }
      for (const [varId, modeMap] of Object.entries(col.overrides || {})) {
        addVariable(varId)
        for (const val of Object.values(modeMap || {})) addAlias(val)
      }
    }
    while (pendingVars.size) {
      const id = pendingVars.values().next().value as string
      pendingVars.delete(id)
      if (processedVars.has(id)) continue
      processedVars.add(id)
      const variable = Object.hasOwn(incoming.variables, id) ? incoming.variables[id] : undefined
      if (!variable || !Object.hasOwn(incoming.collections, variable.collection))
        throw new Error('剪贴板缺少变量或集合')
      if (!collections.has(variable.collection)) {
        collections.add(variable.collection)
        pendingCols.add(variable.collection)
      }
      for (const value of Object.values(variable.values)) addAlias(value)
    }
  }
  const system = (target.designSystem ??= emptySystem()),
    sameDocument = target.id === source.id,
    collectionIds = result.collections
  const uuidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
  const lower = (value: string) => value.toLowerCase()
  const foreignRows = (table: 'foreignLayerStyles' | 'foreignTextStyles' | 'foreignSwatches') => {
    const rows = incoming.sketchContainers?.[table]
    return Array.isArray(rows) ? rows as Array<Record<string, any>> : []
  }
  const libraryPrefix = (id: string) => {
    const slash = id.indexOf('/')
    if (slash <= 0) return undefined
    const prefix = id.slice(0, slash)
    if (uuidPattern.test(prefix) || Object.keys(system.libraries || {}).some(key => lower(key) === lower(prefix)) ||
        Object.keys(incoming.libraries || {}).some(key => lower(key) === lower(prefix))) return prefix
    return undefined
  }
  const styleOwner = (id: string): string | undefined => {
    const installed = incoming.sketchContainers?.sketchInstalledStyles as Record<string, string> | undefined
    if (installed && Object.hasOwn(installed, id) && installed[id]) return installed[id]
    for (const table of ['foreignLayerStyles', 'foreignTextStyles'] as const) {
      const row = foreignRows(table).find(entry => entry.localSharedStyle?.do_objectID === id)
      if (typeof row?.libraryID === 'string' && row.libraryID) return row.libraryID
    }
    return libraryPrefix(id)
  }
  const variableOwner = (id: string): string | undefined => {
    const prefix = libraryPrefix(id)
    if (prefix) return prefix
    const variable = Object.hasOwn(incoming.variables, id) ? incoming.variables[id] : undefined
    if (variable?.collection) {
      const slash = variable.collection.indexOf('/')
      if (slash > 0) {
        const candidate = variable.collection.slice(0, slash)
        if (uuidPattern.test(candidate) || Object.keys(system.libraries || {}).some(key => lower(key) === lower(candidate)) ||
            Object.keys(incoming.libraries || {}).some(key => lower(key) === lower(candidate))) return candidate
      }
    }
    const wires = incoming.sketchContainers?.sketchSwatchVariables as Record<string, string> | undefined
    const wire = wires && Object.hasOwn(wires, id) ? wires[id]?.toUpperCase() : undefined
    const row = foreignRows('foreignSwatches').find(entry => {
      const local = entry.localSwatch?.do_objectID?.toUpperCase()
      return (wire && local === wire) || local === id.toUpperCase()
    })
    return typeof row?.libraryID === 'string' && row.libraryID ? row.libraryID : undefined
  }
  const targetLibraryKey = (libId: string) => Object.keys(system.libraries || {}).find(key => lower(key) === lower(libId))
  const targetStyleKey = (libId: string, sourceId: string): string | undefined => {
    const libKey = targetLibraryKey(libId)
    if (!libKey) return undefined
    if (Object.hasOwn(system.styles, sourceId)) {
      const slash = sourceId.indexOf('/')
      if (slash > 0 && lower(sourceId.slice(0, slash)) === lower(libKey)) return sourceId
    }
    const remote = foreignRows('foreignLayerStyles').concat(foreignRows('foreignTextStyles'))
      .find(row => row.localSharedStyle?.do_objectID === sourceId)?.remoteStyleID
    const suffix = sourceId.slice(sourceId.indexOf('/') + 1)
    for (const candidate of [
      sourceId,
      `${libKey}/${sourceId.startsWith(libId + '/') ? suffix : sourceId}`,
      ...(typeof remote === 'string' && remote ? [`${libKey}/${remote}`] : []),
    ]) if (Object.hasOwn(system.styles, candidate)) return candidate
    const match = Object.keys(system.styles).find(key => {
      const slash = key.indexOf('/')
      return slash > 0 && lower(key.slice(0, slash)) === lower(libKey) && (
        key.slice(slash + 1) === sourceId || key.slice(slash + 1) === suffix || key.slice(slash + 1) === remote)
    })
    return match
  }
  const targetVariableKey = (libId: string, sourceId: string): string | undefined => {
    const libKey = targetLibraryKey(libId)
    if (!libKey) return undefined
    if (Object.hasOwn(system.variables, sourceId)) {
      const slash = sourceId.indexOf('/')
      if (slash <= 0 || lower(sourceId.slice(0, slash)) === lower(libKey)) return sourceId
    }
    const wires = incoming.sketchContainers?.sketchSwatchVariables as Record<string, string> | undefined
    const wire = wires && Object.hasOwn(wires, sourceId) ? wires[sourceId]?.toUpperCase() : undefined
    const row = foreignRows('foreignSwatches').find(entry => {
      const local = entry.localSwatch?.do_objectID?.toUpperCase()
      return (wire && local === wire) || local === sourceId.toUpperCase()
    })
    for (const candidate of [
      sourceId,
      ...(typeof row?.remoteSwatchID === 'string' && row.remoteSwatchID ? [`${libKey}/${row.remoteSwatchID}`] : []),
      ...(libKey ? [`${libKey}/${sourceId.slice(sourceId.indexOf('/') + 1)}`] : []),
    ]) if (Object.hasOwn(system.variables, candidate)) return candidate
    return undefined
  }
  const reusedResources = new Set<string>()
  const mapResourceIds = <T>(kind: 'collections' | 'variables' | 'styles', ids: Set<string>, existing: Record<string, T>, sourceCatalog: Record<string, T>, map: Map<string, string>) => {
    const reserved = new Set([...Object.keys(existing), ...ids])
    for (const id of ids) {
      let local = id
      if (kind !== 'collections') {
        const owner = kind === 'styles' ? styleOwner(id) : variableOwner(id)
        if (owner) {
          if (sameDocument) {
            map.set(id, id)
            reserved.add(id)
            continue
          }
          const targetKey = kind === 'styles' ? targetStyleKey(owner, id) : targetVariableKey(owner, id)
          if (targetKey) {
            map.set(id, targetKey)
            reserved.add(targetKey)
            reusedResources.add(id)
            continue
          }
          do { local = uid() } while (reserved.has(local))
          reserved.add(local)
          map.set(id, local)
          continue
        }
      }
      if (Object.hasOwn(existing, id) && !(sameDocument && equalValue(existing[id], sourceCatalog[id]))) {
        do { local = uid() } while (reserved.has(local))
      }
      reserved.add(local)
      map.set(id, local)
    }
  }
  const copyLocalSwatch = (oldId: string, localId: string) => {
    if (!String(localId).length) return
    const containers = (system.sketchContainers ??= {})
    const sourceContainers = incoming.sketchContainers
    const wires = sourceContainers?.sketchSwatchVariables as Record<string, string> | undefined
    const wire = wires && Object.hasOwn(wires, oldId) ? wires[oldId]?.toUpperCase() : undefined
    if (!wire) return
    const shared = (sourceContainers?.sharedSwatches as { objects?: Array<Record<string, unknown>> } | undefined)?.objects
    const foreign = sourceContainers?.foreignSwatches as Array<{ localSwatch?: Record<string, unknown> }> | undefined
    const swatch = Array.isArray(shared) ? shared.find(item => String(item.do_objectID).toUpperCase() === wire)
      : Array.isArray(foreign) ? foreign.find(item => String(item.localSwatch?.do_objectID).toUpperCase() === wire)?.localSwatch
      : undefined
    if (!swatch) return
    const existingWires = new Set<string>()
    for (const entry of (containers.sharedSwatches as { objects?: Array<{ do_objectID?: string }> } | undefined)?.objects ?? [])
      if (entry?.do_objectID) existingWires.add(entry.do_objectID.toUpperCase())
    for (const entry of (containers.foreignSwatches as Array<{ localSwatch?: { do_objectID?: string } }> | undefined) ?? [])
      if (entry?.localSwatch?.do_objectID) existingWires.add(entry.localSwatch.do_objectID.toUpperCase())
    let nextWire = wire
    if (existingWires.has(nextWire)) do { nextWire = uid().toUpperCase() } while (existingWires.has(nextWire))
    const targetShared = (containers.sharedSwatches ??= { _class: 'swatchContainer', objects: [] }) as { objects?: Array<Record<string, unknown>> }
    targetShared.objects ??= []
    targetShared.objects.push({ ...cloneValue(swatch), do_objectID: nextWire })
    const targetWires = (containers.sketchSwatchVariables ??= {}) as Record<string, string>
    targetWires[localId] = nextWire
  }
  mapResourceIds('collections', collections, system.collections, incoming.collections, collectionIds)
  mapResourceIds('variables', variables, system.variables, incoming.variables, result.variables)
  mapResourceIds('styles', styles, system.styles, incoming.styles, result.styles)
  for (const [id, local] of collectionIds) {
    if (local === id && sameDocument && system.collections[local]) continue
    const cloned = cloneValue(incoming.collections[id])
    if (cloned.extendsCollectionId) {
      cloned.extendsCollectionId = collectionIds.get(cloned.extendsCollectionId) || cloned.extendsCollectionId
    }
    if (cloned.overrides) {
      const remapped: Record<string, Record<string, VariableValue>> = {}
      for (const [varId, modeMap] of Object.entries(cloned.overrides)) {
        const mappedVarId = result.variables.get(varId) || varId
        const nextModes: Record<string, VariableValue> = {}
        for (const [m, val] of Object.entries(modeMap)) {
          nextModes[m] = typeof val === 'object' && val !== null
            ? { alias: result.variables.get(val.alias) || val.alias }
            : val
        }
        remapped[mappedVarId] = nextModes
      }
      cloned.overrides = remapped
    }
    system.collections[local] = cloned
    system.activeModes[local] = incoming.activeModes[id] ?? incoming.collections[id].defaultMode
  }
  for (const [id, local] of result.variables) {
    if (reusedResources.has(id)) continue
    if (local === id && sameDocument && system.variables[local]) continue
    if (local === id && system.variables[local] && variableOwner(id)) continue
    const variable = cloneValue(incoming.variables[id])
    variable.collection = collectionIds.get(variable.collection)!
    for (const [mode, value] of Object.entries(variable.values))
      if (typeof value === 'object' && value !== null)
        variable.values[mode] = { alias: result.variables.get(value.alias)! }
    system.variables[local] = variable
    if (variable.kind === 'color' && variableOwner(id)) copyLocalSwatch(id, local)
  }
  for (const [id, local] of result.styles) {
    if (reusedResources.has(id)) continue
    if (local === id && sameDocument && system.styles[local]) continue
    if (local === id && system.styles[local] && styleOwner(id)) continue
    const cloned = cloneValue(incoming.styles[id])
    if (cloned.bindings) {
      for (const [path, varId] of Object.entries(cloned.bindings)) {
        cloned.bindings[path] = result.variables.get(varId) || varId
      }
    }
    if (nodeIds) remapPaintStyleSources(cloned, nodeIds)
    system.styles[local] = cloned
    const sourceContainers = incoming.sketchContainers
    const targetContainers = (system.sketchContainers ??= {})
    const fidelity = sourceContainers?.sharedStyleFidelity as Record<string, unknown> | undefined
    if (fidelity && Object.hasOwn(fidelity, id)) {
      const next = (targetContainers.sharedStyleFidelity ??= {}) as Record<string, unknown>
      next[local] = cloneValue(fidelity[id])
    }
    const fades = sourceContainers?.sharedStyleFades as Record<string, unknown> | undefined
    if (fades && Object.hasOwn(fades, id)) {
      const next = (targetContainers.sharedStyleFades ??= {}) as Record<string, unknown>
      next[local] = cloneValue(fades[id])
    }
    const contexts = sourceContainers?.sharedStyleContext as Record<string, unknown> | undefined
    if (contexts && Object.hasOwn(contexts, id)) {
      const next = (targetContainers.sharedStyleContext ??= {}) as Record<string, unknown>
      next[local] = cloneValue(contexts[id])
    }
  }
  // Authored (not yet resolved) text styles may be the only font reference.
  const styledNodes = [...styles].flatMap((id) => {
    const style = incoming.styles[id]
    return style.kind === 'text'
      ? [{ ...nodes[0], textStyle: style.value as TextStyle, textRuns: [] }]
      : []
  })
  importFonts(target, { ...source, fonts: cloneValue(source.fonts) }, styledNodes)
  if (needsModes) target.schemaVersion = Math.max(target.schemaVersion, 6) as 6 | 7 | 8 | 9 | 10
  return result
}
export function remapDesignDependencies(n: DesignNode, ids: DesignDependencyMap) {
  if (n.sketchData) n.sketchData.datasetId = ids.sketchDatasets?.get(n.sketchData.datasetId) ?? n.sketchData.datasetId
  for (const references of designReferences(n)) {
    if (references.variableModes)
      references.variableModes = Object.fromEntries(
        Object.entries(references.variableModes).map(([id, mode]) => [
          ids.collections.get(id) || id, mode,
        ]),
      )
    if (references.bindings)
      for (const [field, id] of Object.entries(references.bindings))
        if (!isSketchLayoutReceiptBinding(field))
          references.bindings[field] = ids.variables.get(id) || id
    if (references.styleRefs)
      for (const [field, id] of Object.entries(references.styleRefs))
        references.styleRefs[field] = ids.styles.get(id) || id
  }
  for (const override of Object.values(n.instance?.overrides || {})) {
    if (override && typeof override === 'object' && isOverrideInteractionList(override.prototypeInteractions)) {
      remapPrototypeInteractionListReferences(override.prototypeInteractions, ids)
    }
  }
}
const ALLOWED_COLLECTION_KEYS = new Set(['name', 'modes', 'defaultMode', 'hiddenFromPublishing', 'extendsCollectionId', 'overrides'])
const UNSAFE_COLLECTION_NAMES = new Set(['__proto__', 'constructor', 'prototype'])

function validCollectionName(value: string): boolean {
  const trimmed = value.trim()
  return !!trimmed && utf8ByteLength(trimmed) <= 512 &&
    !UNSAFE_COLLECTION_NAMES.has(trimmed) && !/[\u0000-\u001f\u007f]/.test(trimmed)
}

function isAliasValue(value: unknown): value is { alias: string } {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === 1 && typeof (value as { alias?: unknown }).alias === 'string'
}

/** Return `[collectionId, parentId, grandparentId, ...]` enforcing existence, acyclicity, and max depth 16. */
export function collectionInheritanceChain(system: DesignSystem, collectionId: string): string[] {
  if (!Object.hasOwn(system.collections, collectionId)) {
    throw new Error('变量集合不存在')
  }
  const chain: string[] = [collectionId]
  const seen = new Set<string>([collectionId])
  let current = collectionId
  let depth = 0
  while (true) {
    const col = system.collections[current]
    const parentId = col?.extendsCollectionId
    if (parentId === undefined) break
    if (typeof parentId !== 'string' || !parentId.length) {
      throw new Error('扩展集合引用的父集合无效')
    }
    depth += 1
    if (depth > MAX_COLLECTION_INHERITANCE_DEPTH || seen.has(parentId)) {
      throw new Error('集合继承循环或超过最大层级 (16)')
    }
    if (!Object.hasOwn(system.collections, parentId)) {
      throw new Error('扩展集合引用的父集合不存在')
    }
    seen.add(parentId)
    chain.push(parentId)
    current = parentId
  }
  return chain
}

export function hasAliasCycleWithOverrides(system: DesignSystem): boolean {
  const colors = new Map<string, 1 | 2>()
  const visit = (id: string, depth: number): boolean => {
    if (depth > 64) return true
    const state = colors.get(id)
    if (state === 1) return true
    if (state === 2) return false
    colors.set(id, 1)
    const v = system.variables[id]
    if (v) {
      for (const val of Object.values(v.values)) {
        if (isAliasValue(val) && Object.hasOwn(system.variables, val.alias)) {
          if (visit(val.alias, depth + 1)) return true
        }
      }
      for (const col of Object.values(system.collections)) {
        const modeMap = col.overrides?.[id]
        if (!modeMap) continue
        for (const val of Object.values(modeMap)) {
          if (isAliasValue(val) && Object.hasOwn(system.variables, val.alias)) {
            if (visit(val.alias, depth + 1)) return true
          }
        }
      }
    }
    colors.set(id, 2)
    return false
  }
  return Object.keys(system.variables).some(id => visit(id, 0))
}

const VALID_OVERRIDE_EASINGS = new Set([
  'linear', 'ease-in', 'ease-out', 'ease-in-out', 'spring', 'gentle-spring', 'quick-spring', 'bouncy-spring', 'slow-spring', 'custom-spring',
  'ease-in-sine', 'ease-out-sine', 'ease-in-out-sine', 'ease-in-quad', 'ease-out-quad', 'ease-in-out-quad',
  'ease-in-cubic', 'ease-out-cubic', 'ease-in-out-cubic', 'ease-in-quart', 'ease-out-quart', 'ease-in-out-quart',
  'ease-in-quint', 'ease-out-quint', 'ease-in-out-quint', 'ease-in-expo', 'ease-out-expo', 'ease-in-out-expo',
  'ease-in-circ', 'ease-out-circ', 'ease-in-out-circ',
])

function validOverrideEasing(value: unknown): boolean {
  if (typeof value !== 'string') return false
  if (VALID_OVERRIDE_EASINGS.has(value)) return true
  const match = /^cubic-bezier\(([^)]+)\)$/.exec(value)
  if (!match) return false
  const parts = match[1].split(',').map(p => p.trim())
  if (parts.length !== 4 || !parts.every(p => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(p))) return false
  const values = parts.map(Number)
  return values.every((c, i) => Number.isFinite(c) && (i % 2 === 0 ? c >= 0 && c <= 1 : Math.abs(c) <= 10))
}

function validTypedVariableValue(kind: VariableKind, value: unknown, managed: boolean): boolean {
  if (kind === 'color') return typeof value === 'string' && validColor(value, managed)
  if (kind === 'number') return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e7
  if (kind === 'timing') return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e7
  if (kind === 'easing') return validOverrideEasing(value)
  if (kind === 'boolean') return typeof value === 'boolean'
  return typeof value === 'string' && utf8ByteLength(value) <= 100000
}

/** Fail-closed validation of extended variable collection links, cycles, depth, and sparse overrides. */
export function validateCollectionInheritance(system: DesignSystem, managed = true): void {
  for (const [id, col] of Object.entries(system.collections)) {
    if (!col || typeof col !== 'object' || Array.isArray(col)) {
      throw new Error('无效的变量集合对象')
    }
    for (const key of Object.keys(col)) {
      if (!ALLOWED_COLLECTION_KEYS.has(key)) {
        throw new Error(`变量集合包含未知字段: ${key}`)
      }
    }
    if (col.hiddenFromPublishing !== undefined && typeof col.hiddenFromPublishing !== 'boolean') {
      throw new Error('变量集合 hiddenFromPublishing 必须为布尔值')
    }
    if (col.extendsCollectionId !== undefined) {
      collectionInheritanceChain(system, id)
    }
    if (col.overrides !== undefined) {
      if (!col.overrides || typeof col.overrides !== 'object' || Array.isArray(col.overrides)) {
        throw new Error('集合覆盖结构无效')
      }
      const entries = Object.entries(col.overrides)
      if (entries.length > 0 && !col.extendsCollectionId) {
        throw new Error('仅扩展集合可以设置变量覆盖')
      }
      if (entries.length > 4096) {
        throw new Error('设计系统变量覆盖数量超出上限')
      }
      const ancestors = col.extendsCollectionId
        ? new Set(collectionInheritanceChain(system, id).slice(1))
        : new Set<string>()
      for (const [varId, modeMap] of entries) {
        if (!Object.hasOwn(system.variables, varId)) {
          throw new Error('集合覆盖引用了不存在的变量')
        }
        const variable = system.variables[varId]
        if (!ancestors.has(variable.collection)) {
          throw new Error('集合覆盖只能覆盖父级集合继承的变量')
        }
        if (!modeMap || typeof modeMap !== 'object' || Array.isArray(modeMap)) {
          throw new Error('集合覆盖模式映射无效')
        }
        for (const [mode, val] of Object.entries(modeMap)) {
          if (!col.modes.includes(mode)) {
            throw new Error('集合覆盖引用了不存在的模式')
          }
          if (isAliasValue(val)) {
            const target = Object.hasOwn(system.variables, val.alias) ? system.variables[val.alias] : undefined
            if (!target) throw new Error('变量别名目标不存在')
            if (target.kind !== variable.kind) throw new Error('变量别名类型不匹配')
          } else if (!validTypedVariableValue(variable.kind, val, managed)) {
            throw new Error('集合覆盖值类型无效')
          }
        }
      }
    }
  }
  if (hasAliasCycleWithOverrides(system)) {
    throw new Error('变量别名循环或超过 64 层')
  }
}

function uniqueExtendingCollection(
  s: DesignSystem,
  baseCollectionId: string,
  modes: Record<string, string>,
): string | undefined {
  const baseSelected = Object.hasOwn(modes, baseCollectionId)
  const candidates: Array<{ id: string; chain: string[] }> = []
  for (const cid of Object.keys(modes)) {
    if (cid === baseCollectionId || !Object.hasOwn(s.collections, cid)) continue
    const collection = s.collections[cid]
    if (!collection.extendsCollectionId) continue
    // Document activeModes always contains the base collection. Only an
    // explicit non-default extended document mode should take precedence over
    // it; an extended layer selection (base key absent) still applies.
    if (baseSelected && modes[cid] === collection.defaultMode) continue
    try {
      const chain = collectionInheritanceChain(s, cid)
      if (chain.includes(baseCollectionId)) candidates.push({ id: cid, chain })
    } catch {
      return undefined
    }
  }
  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0].id
  // Pick the unique deepest descendant if all others lie strictly on its ancestor chain.
  candidates.sort((a, b) => b.chain.length - a.chain.length)
  const deepest = candidates[0]
  const deepestSet = new Set(deepest.chain)
  return candidates.slice(1).every(other => deepestSet.has(other.id)) ? deepest.id : undefined
}

/** Resolve the active collection that currently owns `id`'s effective value
 * under `modes` (either a uniquely active extended collection or the variable's
 * owning base collection). */
export function activeVariableCollection(
  s: DesignSystem,
  id: string,
  modes = s.activeModes,
): string {
  const v = s.variables[id]
  if (!v || !Object.hasOwn(s.collections, v.collection)) throw new Error('变量或集合不存在')
  return uniqueExtendingCollection(s, v.collection, modes) ?? v.collection
}

export function variableValue(
  s: DesignSystem,
  id: string,
  modes = s.activeModes,
  seen = new Set<string>(),
  collectionId?: string,
): string | number | boolean {
  let currentId = id
  let activeCollectionHint = collectionId
  for (;;) {
    if (seen.has(currentId) || seen.size >= 64) throw new Error('变量别名循环或超过 64 层')
    seen.add(currentId)
    const v = s.variables[currentId]
    if (!v || !Object.hasOwn(s.collections, v.collection)) throw new Error('变量或集合不存在')
    let resolveCol = v.collection
    if (activeCollectionHint !== undefined) {
      const hintChain = collectionInheritanceChain(s, activeCollectionHint)
      if (hintChain.includes(v.collection)) resolveCol = activeCollectionHint
      else resolveCol = uniqueExtendingCollection(s, v.collection, modes) ?? v.collection
    } else {
      resolveCol = uniqueExtendingCollection(s, v.collection, modes) ?? v.collection
    }
    const startCol = s.collections[resolveCol]
    if (!startCol) throw new Error('变量或集合不存在')
    const requestedMode = Object.hasOwn(modes, resolveCol) ? modes[resolveCol] : startCol.defaultMode
    const chain = collectionInheritanceChain(s, resolveCol)
    let raw: VariableValue | undefined
    for (let step = 0; step < chain.length; step++) {
      const cid = chain[step]
      const col = s.collections[cid]
      const mode = step === 0
        ? requestedMode
        : col.modes.includes(requestedMode) ? requestedMode : col.defaultMode
      const overrideVal = col.overrides?.[currentId]?.[mode]
      if (overrideVal !== undefined) {
        raw = overrideVal
        break
      }
      if (v.collection === cid) {
        raw = v.values[mode]
        break
      }
    }
    if (raw === undefined) throw new Error('变量缺少模式值')
    if (typeof raw !== 'object') return raw
    if (!isAliasValue(raw)) throw new Error('变量值格式无效')
    const target = s.variables[raw.alias]
    if (!target) throw new Error('变量别名目标不存在')
    if (target.kind !== v.kind) throw new Error('变量别名类型不匹配')
    activeCollectionHint = resolveCol
    currentId = raw.alias
  }
}

export function resolveCollectionVariableValue(
  s: DesignSystem,
  collectionId: string,
  variableId: string,
  modes = s.activeModes,
): string | number | boolean {
  return variableValue(s, variableId, modes, new Set<string>(), collectionId)
}

export type EffectiveVariableEntry = {
  id: string
  variable: DesignSystem['variables'][string]
  sourceCollectionId: string
  inherited: boolean
  overridden: boolean
  overriddenModes: string[]
  effectiveValues: Record<string, VariableValue>
  modeSources: Record<string, 'local' | 'override' | 'inherited'>
}

/** List every local and inherited variable effective in `collectionId` along with override provenance. */
export function listEffectiveVariablesForCollection(
  system: DesignSystem,
  collectionId: string,
): EffectiveVariableEntry[] {
  const chain = collectionInheritanceChain(system, collectionId)
  const chainSet = new Set(chain)
  const targetCol = system.collections[collectionId]
  const entries: EffectiveVariableEntry[] = []
  for (const [id, variable] of Object.entries(system.variables)) {
    if (!chainSet.has(variable.collection)) continue
    const inherited = variable.collection !== collectionId
    const ownOverrideMap = targetCol.overrides?.[id]
    const overriddenModes = inherited && ownOverrideMap
      ? targetCol.modes.filter(mode => Object.hasOwn(ownOverrideMap, mode))
      : []
    const effectiveValues: Record<string, VariableValue> = {}
    const modeSources: Record<string, 'local' | 'override' | 'inherited'> = {}
    for (const mode of targetCol.modes) {
      let foundValue: VariableValue | undefined
      let source: 'local' | 'override' | 'inherited' = inherited ? 'inherited' : 'local'
      for (let step = 0; step < chain.length; step++) {
        const cid = chain[step]
        const col = system.collections[cid]
        const lookupMode = step === 0
          ? mode
          : col.modes.includes(mode) ? mode : col.defaultMode
        const ov = col.overrides?.[id]?.[lookupMode]
        if (ov !== undefined) {
          foundValue = ov
          source = step === 0 ? 'override' : 'inherited'
          break
        }
        if (variable.collection === cid) {
          foundValue = variable.values[lookupMode]
          source = step === 0 ? 'local' : 'inherited'
          break
        }
      }
      if (foundValue !== undefined) {
        effectiveValues[mode] = foundValue
        modeSources[mode] = source
      }
    }
    entries.push({
      id,
      variable,
      sourceCollectionId: variable.collection,
      inherited,
      overridden: overriddenModes.length > 0,
      overriddenModes,
      effectiveValues,
      modeSources,
    })
  }
  entries.sort((a, b) => a.variable.name.localeCompare(b.variable.name) || a.id.localeCompare(b.id))
  return entries
}

/** Create a new variable collection extending `parentId` (inheriting its modes & variables). */
export function createExtendedCollection(
  doc: DesignDocument,
  parentId: string,
  name?: string,
  modes?: string[],
): string {
  const s = doc.designSystem
  if (!s || !Object.hasOwn(s.collections, parentId)) {
    throw new Error('扩展集合引用的父集合不存在')
  }
  const chain = collectionInheritanceChain(s, parentId)
  if (chain.length > MAX_COLLECTION_INHERITANCE_DEPTH) {
    throw new Error('集合继承循环或超过最大层级 (16)')
  }
  const parent = s.collections[parentId]
  const nextName = (name ?? `${parent.name} Extended`).trim()
  if (!validCollectionName(nextName)) {
    throw new Error('集合名称不能为空、包含控制字符或超过 512 字节')
  }
  const nextModes = modes ? modes.map(m => m.trim()) : [...parent.modes]
  if (
    !nextModes.length ||
    nextModes.length > variableModeLimit() ||
    nextModes.some(m => !validCollectionName(m)) ||
    new Set(nextModes).size !== nextModes.length
  ) {
    throw new Error('无效的集合模式列表')
  }
  const defaultMode = nextModes.includes(parent.defaultMode) ? parent.defaultMode : nextModes[0]
  const id = uid()
  s.collections[id] = {
    name: nextName,
    modes: nextModes,
    defaultMode,
    extendsCollectionId: parentId,
  }
  s.activeModes[id] = defaultMode
  try {
    validateCollectionInheritance(s)
  } catch (err) {
    delete s.collections[id]
    delete s.activeModes[id]
    throw err
  }
  return id
}

/** Set a mode-specific override for an inherited variable on an extended collection. */
export function setCollectionOverride(
  doc: DesignDocument,
  collectionId: string,
  variableId: string,
  mode: string,
  value: VariableValue,
): void {
  const s = doc.designSystem
  if (!s || !Object.hasOwn(s.collections, collectionId)) {
    throw new Error('变量集合不存在')
  }
  const col = s.collections[collectionId]
  if (!col.extendsCollectionId) {
    throw new Error('仅扩展集合可以设置变量覆盖')
  }
  if (!col.modes.includes(mode)) {
    throw new Error('变量模式不存在')
  }
  const variable = s.variables[variableId]
  if (!variable) throw new Error('变量不存在')
  const ancestors = new Set(collectionInheritanceChain(s, collectionId).slice(1))
  if (!ancestors.has(variable.collection)) {
    throw new Error('集合覆盖只能覆盖父级集合继承的变量')
  }
  if (typeof value === 'object') {
    if (!isAliasValue(value)) throw new Error('集合覆盖值无效')
    const target = Object.hasOwn(s.variables, value.alias) ? s.variables[value.alias] : undefined
    if (!target || target.kind !== variable.kind || value.alias === variableId) {
      throw new Error('别名必须引用其他同类型变量')
    }
  } else if (!validTypedVariableValue(variable.kind, value, !!doc.colorManagement)) {
    throw new Error('集合覆盖值类型无效')
  }
  const prevOverrides = col.overrides ? cloneValue(col.overrides) : undefined
  col.overrides ??= {}
  col.overrides[variableId] = { ...(col.overrides[variableId] || {}), [mode]: typeof value === 'object' ? { alias: value.alias } : value }
  try {
    validateCollectionInheritance(s, !!doc.colorManagement)
  } catch (err) {
    if (prevOverrides) col.overrides = prevOverrides
    else delete col.overrides
    throw err
  }
}

/** Clear one mode override (or all mode overrides for a variable) on an extended collection. */
export function clearCollectionOverride(
  doc: DesignDocument,
  collectionId: string,
  variableId: string,
  mode?: string,
): boolean {
  const s = doc.designSystem
  if (!s || !Object.hasOwn(s.collections, collectionId)) {
    throw new Error('变量集合不存在')
  }
  const col = s.collections[collectionId]
  if (!col.overrides || !Object.hasOwn(col.overrides, variableId)) return false
  if (mode === undefined) {
    delete col.overrides[variableId]
  } else {
    if (!Object.hasOwn(col.overrides[variableId], mode)) return false
    delete col.overrides[variableId][mode]
    if (!Object.keys(col.overrides[variableId]).length) {
      delete col.overrides[variableId]
    }
  }
  if (!Object.keys(col.overrides).length) {
    delete col.overrides
  }
  return true
}
export type StyleBindableSlot = {
  path: string
  kind: 'color' | 'number' | 'string'
  labelZh: string
  labelEn: string
}

const TEXT_STYLE_BINDING_KEYS = new Set([
  'fontSize',
  'textStyle.fontId',
  'textStyle.weight',
  'textStyle.lineHeight',
  'textStyle.letterSpacing',
  'textStyle.paragraphSpacing',
  'textStyle.paragraphIndent',
])

/** Extract the subset of a node's variable bindings owned by one shared style field. */
export function captureNodeStyleBindings(
  field: 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids',
  node: DesignNode,
  includeFullPaintParts = false,
): Record<string, string> | undefined {
  if (!node.bindings) return undefined
  const out: Record<string, string> = {}
  for (const [path, varId] of Object.entries(node.bindings)) {
    const match = field === 'fills'
      ? path.startsWith('fills.') ||
        (includeFullPaintParts && (path.startsWith('strokes.') || path.startsWith('effects.')))
      : field === 'strokes'
        ? path.startsWith('strokes.')
        : field === 'effects'
          ? path.startsWith('effects.')
          : field === 'textStyle'
            ? TEXT_STYLE_BINDING_KEYS.has(path)
            : false
    if (match) out[path] = varId
  }
  return Object.keys(out).length ? out : undefined
}

/** Enumerate every variable-bindable property inside a shared color/text/effect style. */
export function styleBindableSlots(style: DesignSystem['styles'][string]): StyleBindableSlot[] {
  const slots: StyleBindableSlot[] = []
  if (style.kind === 'paint') {
    const fills = Array.isArray(style.value) ? (style.value as import('./model').Paint[]) : []
    fills.forEach((p, i) => {
      if (p.kind === 'solid') {
        slots.push({ path: `fills.${i}.color`, kind: 'color', labelZh: `填充 ${i + 1} 颜色`, labelEn: `Fill ${i + 1} color` })
      } else if (['linear', 'radial', 'angular', 'diamond'].includes(p.kind) && Array.isArray(p.stops)) {
        p.stops.forEach((_, j) => {
          slots.push({
            path: `fills.${i}.stops.${j}.color`,
            kind: 'color',
            labelZh: `渐变 ${i + 1} 色标 ${j + 1}`,
            labelEn: `Gradient ${i + 1} stop ${j + 1}`,
          })
        })
      }
    })
    ;(style.strokes ?? []).forEach((s, i) => {
      if (s.paint.kind === 'solid') {
        slots.push({ path: `strokes.${i}.paint.color`, kind: 'color', labelZh: `描边 ${i + 1} 颜色`, labelEn: `Stroke ${i + 1} color` })
      } else if (['linear', 'radial', 'angular', 'diamond'].includes(s.paint.kind) && Array.isArray(s.paint.stops)) {
        s.paint.stops.forEach((_, j) => {
          slots.push({
            path: `strokes.${i}.paint.stops.${j}.color`,
            kind: 'color',
            labelZh: `描边渐变 ${i + 1} 色标 ${j + 1}`,
            labelEn: `Stroke ${i + 1} stop ${j + 1}`,
          })
        })
      }
    })
  } else if (style.kind === 'effect') {
    const effects = Array.isArray(style.value) ? (style.value as import('./model').Effect[]) : []
    effects.forEach((e, i) => {
      if (e.kind === 'shadow' || e.kind === 'inner-shadow') {
        slots.push(
          { path: `effects.${i}.color`, kind: 'color', labelZh: `阴影 ${i + 1} 颜色`, labelEn: `Shadow ${i + 1} color` },
          { path: `effects.${i}.radius`, kind: 'number', labelZh: `阴影 ${i + 1} 模糊`, labelEn: `Shadow ${i + 1} blur` },
          { path: `effects.${i}.spread`, kind: 'number', labelZh: `阴影 ${i + 1} 扩展`, labelEn: `Shadow ${i + 1} spread` },
          { path: `effects.${i}.x`, kind: 'number', labelZh: `阴影 ${i + 1} 偏移 X`, labelEn: `Shadow ${i + 1} X` },
          { path: `effects.${i}.y`, kind: 'number', labelZh: `阴影 ${i + 1} 偏移 Y`, labelEn: `Shadow ${i + 1} Y` },
          { path: `effects.${i}.opacity`, kind: 'number', labelZh: `阴影 ${i + 1} 不透明度`, labelEn: `Shadow ${i + 1} opacity` },
        )
      } else if (e.kind === 'blur' || e.kind === 'background-blur' || e.kind === 'gaussian-blur') {
        slots.push(
          { path: `effects.${i}.radius`, kind: 'number', labelZh: `模糊 ${i + 1} 半径`, labelEn: `Blur ${i + 1} radius` },
          { path: `effects.${i}.opacity`, kind: 'number', labelZh: `模糊 ${i + 1} 不透明度`, labelEn: `Blur ${i + 1} opacity` },
        )
      } else if (e.kind === 'glass') {
        slots.push(
          { path: `effects.${i}.radius`, kind: 'number', labelZh: `玻璃 ${i + 1} 磨砂`, labelEn: `Glass ${i + 1} frost` },
          { path: `effects.${i}.amount`, kind: 'number', labelZh: `玻璃 ${i + 1} 强度`, labelEn: `Glass ${i + 1} amount` },
          { path: `effects.${i}.opacity`, kind: 'number', labelZh: `玻璃 ${i + 1} 不透明度`, labelEn: `Glass ${i + 1} opacity` },
        )
        if (e.glass) {
          slots.push(
            { path: `effects.${i}.glass.depth`, kind: 'number', labelZh: `玻璃 ${i + 1} 深度`, labelEn: `Glass ${i + 1} depth` },
            { path: `effects.${i}.glass.splay`, kind: 'number', labelZh: `玻璃 ${i + 1} 光线扩散`, labelEn: `Glass ${i + 1} splay` },
            { path: `effects.${i}.glass.refraction`, kind: 'number', labelZh: `玻璃 ${i + 1} 折射`, labelEn: `Glass ${i + 1} refraction` },
            { path: `effects.${i}.glass.dispersion`, kind: 'number', labelZh: `玻璃 ${i + 1} 色散`, labelEn: `Glass ${i + 1} dispersion` },
            { path: `effects.${i}.glass.lightAngle`, kind: 'number', labelZh: `玻璃 ${i + 1} 光线角度`, labelEn: `Glass ${i + 1} light angle` },
            { path: `effects.${i}.glass.lightIntensity`, kind: 'number', labelZh: `玻璃 ${i + 1} 照明强度`, labelEn: `Glass ${i + 1} light intensity` },
            { path: `effects.${i}.glass.tintColor`, kind: 'color', labelZh: `玻璃 ${i + 1} 染色`, labelEn: `Glass ${i + 1} tint` },
          )
        }
      } else if (e.kind === 'noise') {
        slots.push(
          { path: `effects.${i}.color`, kind: 'color', labelZh: `噪点 ${i + 1} 颜色`, labelEn: `Noise ${i + 1} color` },
          { path: `effects.${i}.amount`, kind: 'number', labelZh: `噪点 ${i + 1} 密度`, labelEn: `Noise ${i + 1} density` },
          { path: `effects.${i}.opacity`, kind: 'number', labelZh: `噪点 ${i + 1} 不透明度`, labelEn: `Noise ${i + 1} opacity` },
        )
        if (e.noise) {
          slots.push(
            { path: `effects.${i}.noise.density`, kind: 'number', labelZh: `噪点 ${i + 1} 颗粒密度`, labelEn: `Noise ${i + 1} grain density` },
            { path: `effects.${i}.noise.noiseSize`, kind: 'number', labelZh: `噪点 ${i + 1} 尺寸`, labelEn: `Noise ${i + 1} size` },
          )
        }
      } else if (e.kind === 'texture') {
        slots.push(
          { path: `effects.${i}.radius`, kind: 'number', labelZh: `纹理 ${i + 1} 半径`, labelEn: `Texture ${i + 1} radius` },
          { path: `effects.${i}.opacity`, kind: 'number', labelZh: `纹理 ${i + 1} 不透明度`, labelEn: `Texture ${i + 1} opacity` },
        )
        if (e.texture) {
          slots.push({ path: `effects.${i}.texture.noiseSize`, kind: 'number', labelZh: `纹理 ${i + 1} 尺寸`, labelEn: `Texture ${i + 1} size` })
        }
      }
    })
  } else if (style.kind === 'text') {
    slots.push(
      { path: 'fontSize', kind: 'number', labelZh: '字号', labelEn: 'Font size' },
      { path: 'textStyle.weight', kind: 'number', labelZh: '字重', labelEn: 'Font weight' },
      { path: 'textStyle.lineHeight', kind: 'number', labelZh: '行高', labelEn: 'Line height' },
      { path: 'textStyle.letterSpacing', kind: 'number', labelZh: '字距', labelEn: 'Letter spacing' },
      { path: 'textStyle.paragraphSpacing', kind: 'number', labelZh: '段间距', labelEn: 'Paragraph spacing' },
      { path: 'textStyle.paragraphIndent', kind: 'number', labelZh: '首行缩进', labelEn: 'Paragraph indent' },
      { path: 'textStyle.fontId', kind: 'string', labelZh: '字体', labelEn: 'Font family' },
    )
  }
  return slots
}

export function resolveStylePreviewColor(
  system: DesignSystem | undefined,
  style: DesignSystem['styles'][string],
  field: 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids',
): string | undefined {
  const resolveVar = (path: string): string | undefined => {
    const varId = style.bindings?.[path]
    if (!varId || !system) return undefined
    try {
      const value = variableValue(system, varId)
      return typeof value === 'string' ? value : undefined
    } catch {
      return undefined
    }
  }
  if (field === 'fills') {
    const bound = resolveVar('fills.0.color') ?? resolveVar('fills.0.stops.0.color')
    if (bound) return bound
    if (Array.isArray(style.value)) {
      const first = style.value[0] as { color?: string; stops?: Array<{ color?: string }> } | undefined
      return typeof first?.color === 'string' ? first.color : first?.stops?.[0]?.color ?? '#0d99ff'
    }
  }
  if (field === 'strokes') {
    const bound = resolveVar('strokes.0.paint.color') ?? resolveVar('fills.0.color')
    if (bound) return bound
    if (style.strokes?.length) return style.strokes[0].paint.color || '#0d99ff'
    if (Array.isArray(style.value)) {
      const first = style.value[0] as { color?: string } | undefined
      return typeof first?.color === 'string' ? first.color : '#0d99ff'
    }
  }
  if (field === 'effects') {
    const bound = resolveVar('effects.0.color') ?? resolveVar('effects.0.glass.tintColor')
    if (bound) return bound
    if (Array.isArray(style.value)) {
      const first = style.value[0] as { color?: string } | undefined
      if (typeof first?.color === 'string') return first.color
    }
  }
  if (field === 'layoutGrids' && Array.isArray(style.value)) {
    const first = style.value[0] as { color?: string } | undefined
    return typeof first?.color === 'string' ? first.color : '#ff3366'
  }
  return undefined
}

export function setVariableMode(doc: DesignDocument, collection: string, mode: string) {
  const s = doc.designSystem
  if (!s?.collections[collection]?.modes.includes(mode)) throw new Error('变量模式不存在')
  s.activeModes[collection] = mode
}
/** Set or clear a per-page variable mode override (Figma page-level modes). Undefined inherits document mode. */
export function setPageVariableMode(
  doc: DesignDocument,
  pageId: string,
  collection: string,
  mode?: string,
) {
  const page = doc.pages.find((p) => p.id === pageId)
  if (!page) throw new Error('页面不存在')
  if (mode !== undefined && !doc.designSystem?.collections[collection]?.modes.includes(mode))
    throw new Error('变量模式不存在')
  const modes = { ...page.variableModes }
  if (mode === undefined) delete modes[collection]
  else modes[collection] = mode
  if (Object.keys(modes).length) {
    page.variableModes = modes
    doc.schemaVersion = Math.max(doc.schemaVersion, 6) as DesignDocument['schemaVersion']
  } else delete page.variableModes
}
/** Use inside an Editor change to retain atomic validation and undo. Undefined inherits. */
export function setNodeVariableMode(
  doc: DesignDocument,
  id: string,
  collection: string,
  mode?: string,
) {
  const n = doc.nodes[id]
  if (!n) throw new Error('图层不存在')
  if (mode !== undefined && !doc.designSystem?.collections[collection]?.modes.includes(mode))
    throw new Error('变量模式不存在')
  const modes = { ...n.variableModes }
  if (mode === undefined) delete modes[collection]
  else modes[collection] = mode
  if (Object.keys(modes).length) {
    n.variableModes = modes
    doc.schemaVersion = Math.max(doc.schemaVersion, 6) as 6 | 7 | 8 | 9 | 10
  } else delete n.variableModes
}
function componentSetOwner(
  doc: DesignDocument,
  componentId: string,
  parents: ReadonlyMap<string, string>,
) {
  let current = parents.get(componentId)
  for (let depth = 0; current && depth < 128; depth++) {
    const parent = doc.nodes[current]
    if (!parent) return undefined
    if (parent.componentSet) return parent
    if (parent.kind !== 'section' || parent.component || parent.instance) return undefined
    current = parents.get(parent.id)
  }
  return undefined
}
/** Effective modes for a layer, including document, page, owning component set,
 * component template, local and replacing instance-root selections. Used by UI
 * operations that need to write the variable cell currently visible on the canvas. */
export function effectiveVariableModesForNode(doc: DesignDocument, nodeId: string, parentIndex?: ReadonlyMap<string, string>): Record<string, string> {
  const system = doc.designSystem
  const modes: Record<string, string> = { ...(system?.activeModes || {}) }
  const parents = parentIndex ?? (() => {
    const index = new Map<string, string>()
    for (const node of Object.values(doc.nodes)) for (const child of node.children) index.set(child, node.id)
    return index
  })()
  const chain: DesignNode[] = []
  const seen = new Set<string>()
  let current: string | undefined = nodeId
  while (current && !seen.has(current)) {
    seen.add(current)
    const node = doc.nodes[current]
    if (!node) break
    chain.push(node)
    current = parents.get(current)
  }
  if (!chain.length) return modes
  chain.reverse()
  const rootId = chain[0].id
  const page = doc.pages.find(candidate => candidate.id === rootId || candidate.children.includes(rootId))
  if (page?.variableModes) Object.assign(modes, page.variableModes)
  for (const node of chain) {
    const replaces = node.instance && !node.instanceOrigin &&
      Object.hasOwn(node.instance.overrides.$root || {}, 'variableModes')
    if (replaces && node.instance) {
      Object.assign(modes, node.instance.overrides.$root.variableModes as Record<string, string>)
      continue
    }
    if (node.instance && !node.instanceOrigin) {
      const template = doc.nodes[node.instance.componentId]
      if (template) {
        const set = componentSetOwner(doc, template.id, parents)
        if (set?.variableModes) Object.assign(modes, set.variableModes)
      }
      if (template?.variableModes) Object.assign(modes, template.variableModes)
    }
    if (node.variableModes) Object.assign(modes, node.variableModes)
  }
  return modes
}

/** Materialized children already expose their local map. Authored instance roots
 * keep placement modes separate, so their replacing $root override takes priority. */
export function effectiveNodeVariableModes(n: DesignNode): Record<string, string> | undefined {
  if (n.instance && !n.instanceOrigin && Object.hasOwn(n.instance.overrides.$root || {}, 'variableModes'))
    return n.instance.overrides.$root.variableModes as Record<string, string>
  return n.variableModes
}
/** UI editing respects an existing replacing root override without modifying
 * authored placement or unrelated collections. An empty replacing map inherits. */
export function setEffectiveNodeVariableMode(
  doc: DesignDocument,
  id: string,
  collection: string,
  mode?: string,
) {
  const n = doc.nodes[id]
  if (!n) throw new Error('图层不存在')
  if (mode !== undefined && !doc.designSystem?.collections[collection]?.modes.includes(mode))
    throw new Error('变量模式不存在')
  if (n.instance && !n.instanceOrigin && Object.hasOwn(n.instance.overrides.$root || {}, 'variableModes')) {
    const modes = { ...effectiveNodeVariableModes(n) }
    if (mode === undefined) delete modes[collection]
    else modes[collection] = mode
    n.instance.overrides.$root.variableModes = modes
    doc.schemaVersion = Math.max(doc.schemaVersion, 6) as 6 | 7 | 8 | 9 | 10
  } else setNodeVariableMode(doc, id, collection, mode)
}
export type LibraryPackage = {
  format: 'forma-library'
  id: string
  name: string
  version: number
  document: DesignDocument
  digest: string
}
async function digest(value: unknown) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value))),
    ),
    (v) => v.toString(16).padStart(2, '0'),
  ).join('')
}

/** Exclude local resources marked hiddenFromPublishing from a published library.
 * Runtime fallbacks stay on layers/styles; bindings to private resources are removed. */
function stripHiddenFromPublishedLibrary(doc: DesignDocument) {
  const system = doc.designSystem
  if (!system) return
  const hiddenCollections = new Set<string>(
    Object.entries(system.collections).filter(([, c]) => c.hiddenFromPublishing === true).map(([id]) => id),
  )
  for (let changed = true; changed;) {
    changed = false
    for (const [id, c] of Object.entries(system.collections)) {
      if (!hiddenCollections.has(id) && c.extendsCollectionId && hiddenCollections.has(c.extendsCollectionId)) {
        hiddenCollections.add(id)
        changed = true
      }
    }
  }
  const hiddenVariables = new Set<string>(
    Object.entries(system.variables)
      .filter(([, v]) => v.hiddenFromPublishing === true || hiddenCollections.has(v.collection))
      .map(([id]) => id),
  )
  const hiddenStyles = new Set<string>(
    Object.entries(system.styles).filter(([, s]) => s.hiddenFromPublishing === true).map(([id]) => id),
  )
  if (!hiddenCollections.size && !hiddenVariables.size && !hiddenStyles.size) return
  if (hiddenVariables.size) {
    for (const [id, variable] of Object.entries(system.variables)) {
      if (hiddenVariables.has(id)) continue
      for (const [mode, raw] of Object.entries(variable.values)) {
        if (!raw || typeof raw !== 'object' || !('alias' in raw) || !hiddenVariables.has(raw.alias)) continue
        variable.values[mode] = variableValue(system, raw.alias, { ...system.activeModes, [variable.collection]: mode }, new Set(), variable.collection)
      }
    }
    for (const [colId, collection] of Object.entries(system.collections)) {
      if (hiddenCollections.has(colId) || !collection.overrides) continue
      for (const [varId, modeMap] of Object.entries(collection.overrides)) {
        if (hiddenVariables.has(varId) || !modeMap) continue
        for (const [mode, raw] of Object.entries(modeMap)) {
          if (!raw || typeof raw !== 'object' || !('alias' in raw) || !hiddenVariables.has(raw.alias)) continue
          modeMap[mode] = variableValue(system, raw.alias, { ...system.activeModes, [colId]: mode }, new Set(), colId)
        }
      }
    }
  }
  for (const id of hiddenCollections) {
    delete system.collections[id]
    delete system.activeModes[id]
  }
  for (const id of hiddenVariables) delete system.variables[id]
  for (const id of hiddenStyles) delete system.styles[id]
  for (const collection of Object.values(system.collections)) {
    if (!collection.overrides) continue
    for (const variableId of [...Object.keys(collection.overrides)]) {
      if (hiddenVariables.has(variableId)) delete collection.overrides[variableId]
    }
    if (!Object.keys(collection.overrides).length) delete collection.overrides
  }
  const stripRecord = (record: { bindings?: Record<string, string>; styleRefs?: Record<string, string>; variableModes?: Record<string, string> } | undefined) => {
    if (!record) return
    if (record.bindings) {
      for (const [path, id] of Object.entries(record.bindings)) if (hiddenVariables.has(id)) delete record.bindings[path]
      if (!Object.keys(record.bindings).length) delete record.bindings
    }
    if (record.styleRefs) {
      for (const [field, id] of Object.entries(record.styleRefs)) if (hiddenStyles.has(id)) delete record.styleRefs[field]
      if (!Object.keys(record.styleRefs).length) delete record.styleRefs
    }
    if (record.variableModes) {
      for (const id of Object.keys(record.variableModes)) if (hiddenCollections.has(id)) delete record.variableModes[id]
      if (!Object.keys(record.variableModes).length) delete record.variableModes
    }
  }
  for (const page of doc.pages) stripRecord(page as { variableModes?: Record<string, string> })
  for (const node of Object.values(doc.nodes)) {
    stripRecord(node)
    if (!node.instance) continue
    for (const fields of Object.values(node.instance.overrides)) {
      stripRecord(fields as { bindings?: Record<string, string>; styleRefs?: Record<string, string>; variableModes?: Record<string, string> })
    }
  }
  for (const style of Object.values(system.styles)) {
    if (!style.bindings) continue
    for (const [path, id] of Object.entries(style.bindings)) if (hiddenVariables.has(id)) delete style.bindings[path]
    if (!Object.keys(style.bindings).length) delete style.bindings
  }
}

export async function publishLibrary(
  document: DesignDocument,
  version: number,
  includeTemplates = false,
): Promise<LibraryPackage> {
  if (!Number.isSafeInteger(version) || version < 1) throw new Error('组件库版本必须为正整数')
  const doc = structuredClone(document),
    nodes: Record<string, DesignNode> = {}
  const componentChildren = new Set<string>()
  for (const p of Object.values(doc.nodes)) {
    if (p.component || p.componentSet) {
      for (const childId of p.children) componentChildren.add(childId)
    }
  }
  const metadata = sketchMetadata(doc)
  const rawThumbnail = doc.designSystem?.sketchContainers?.thumbnailNodeId
  const thumbnailId = typeof rawThumbnail === 'string' && doc.nodes[rawThumbnail]?.kind === 'frame' &&
    !doc.nodes[rawThumbnail]?.instanceOrigin ? rawThumbnail : undefined
  const roots = Object.values(doc.nodes).filter(
    (n) =>
      (n.component ||
        n.componentSet ||
        (includeTemplates && n.sketchTemplate) ||
        n.id === thumbnailId ||
        (n.kind === 'section' && metadata[n.id]?.bindings?.sketchInactiveVariantSpecs)) &&
      !n.instanceOrigin &&
      !componentChildren.has(n.id),
  )
  const visit = (id: string) => {
    if (nodes[id]) return
    const n = doc.nodes[id]
    if (!n) throw new Error('组件库引用缺失')
    nodes[id] = n
    n.children.forEach(visit)
    if (n.instance) visit(n.instance.componentId)
  }
  roots.forEach((n) => visit(n.id))
  // A dependency definition not already under an exported root becomes a root.
  const childIds = new Set(Object.values(nodes).flatMap((n) => n.children))
  const rootIds = Object.keys(nodes).filter((id) => !childIds.has(id))
  doc.nodes = nodes
  doc.pages = [{ id: doc.id, name: doc.name, children: rootIds, background: '#ffffff' }]
  delete doc.animations
  delete doc.prototype
  if (doc.designSystem) doc.designSystem.libraries = {}
  stripHiddenFromPublishedLibrary(doc)
  validateDocument(doc)
  return {
    format: 'forma-library',
    id: document.id,
    name: document.name,
    version,
    document: doc,
    digest: await digest(doc),
  }
}
export async function verifyLibrary(value: unknown): Promise<LibraryPackage> {
  const p = value as LibraryPackage
  if (
    p?.format !== 'forma-library' ||
    typeof p.id !== 'string' ||
    !Number.isSafeInteger(p.version) ||
    p.version < 1 ||
    JSON.stringify(p).length > 32 * 1024 * 1024
  )
    throw new Error('无效组件库文件')
  validateDocument(p.document)
  if (p.document.designSystem) validateCollectionInheritance(p.document.designSystem, !!p.document.colorManagement)
  if (p.id !== p.document.id) throw new Error('组件库标识与发布文档不一致')
  if ((await digest(p.document)) !== p.digest) throw new Error('组件库摘要不匹配')
  return p
}
/** A mounted .fig/.fd library keeps one identity across re-imports. The browser
 * File object exposes no stable path, so the selected file name is the only
 * mount identity; hashing it avoids storing file names as library keys. It is
 * UUID-shaped because the library record key uses that form, not a v4 UUID or
 * a provenance claim. Renaming the source mounts a separate library. */
export async function librarySourceId(name: string) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name.trim().toLowerCase())))
  const hex = Array.from(hash, (value) => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** Mount a local .fig/.fd design as a component/style snapshot. Figma and FD
 * sources have native component nodes, so templates are not needed here. */
export async function prepareDesignLibrary(source: DesignDocument, target: DesignDocument): Promise<LibraryPackage> {
  const hasComponents = Object.values(source.nodes).some(node =>
    (node.component || node.componentSet) && !node.instanceOrigin)
  const hasStyles = Object.keys(source.designSystem?.styles ?? {}).length > 0
  const hasVariables = Object.keys(source.designSystem?.variables ?? {}).length > 0
  if (!hasComponents && !hasStyles && !hasVariables)
    throw new Error('设计文件中没有组件、共享样式或变量')
  const old = target.designSystem?.libraries[source.id]
  const candidate = await publishLibrary(source, old?.version ?? 1)
  if (old && candidate.digest !== old.digest) candidate.version = old.version + 1
  return candidate
}

/** Explicit local file refresh. The native archive identity and template keys
 * are stable; content hashes determine a new local release. No network watch. */
export async function prepareSketchLibrary(source: DesignDocument, target: DesignDocument): Promise<LibraryPackage> {
  if (!Object.values(source.nodes).some(n=>(n.component || n.sketchTemplate) && !n.instanceOrigin) &&
      !Object.keys(source.designSystem?.styles ?? {}).length &&
      !Object.keys(source.designSystem?.variables ?? {}).length)
    throw new Error('Sketch 文件中没有组件、模板、共享样式或颜色变量')
  const old = target.designSystem?.libraries[source.id]
  const candidate = await publishLibrary(source, old?.version ?? 1, true)
  if (old && candidate.digest !== old.digest) candidate.version = old.version + 1
  return candidate
}
type SketchNodeMetadata = { bindings?: Record<string,string>; styleRefs?: Record<string,string> }
function sketchMetadata(d: DesignDocument) { return (d.designSystem?.sketchContainers?.nodeMetadata || {}) as Record<string,SketchNodeMetadata> }
function variantOwnerOf(doc: DesignDocument, id: string): DesignNode | undefined {
  const parents = new Map<string, string>()
  for (const n of Object.values(doc.nodes)) for (const child of n.children) parents.set(child, n.id)
  for (const page of doc.pages) for (const child of page.children) if (!parents.has(child)) parents.set(child, page.id)
  let current = parents.get(id)
  for (let depth = 0; current && depth < 128; depth++) {
    const parent = doc.nodes[current]
    if (!parent) break
    if (parent.componentSet) return parent
    if (parent.kind !== 'section' || parent.component || parent.instance) break
    current = parents.get(parent.id)
  }
  return undefined
}

function descendants(doc:DesignDocument,root:DesignNode) {
  const out:DesignNode[]=[]
  const visit=(id:string)=>{
    const child=doc.nodes[id]
    if(!child || child.instanceOrigin) return
    out.push(child)
    child.children.forEach(visit)
  }
  root.children.forEach(visit)
  return out
}

type NativeLayer = {do_objectID:string; groupBehavior?:number; layers?:NativeLayer[];
  userInfo?:{'com.futureox.design-kernel'?:{originalId?:string}}}
function libraryIdentityMap(root:NativeLayer, map:Record<string,string>) {
  const ids:Record<string,string>=Object.create(null)
  const visit=(n:NativeLayer)=>{
    const key=n.userInfo?.['com.futureox.design-kernel']?.originalId ?? n.do_objectID
    if(!Object.hasOwn(map,key))return
    if(Object.hasOwn(ids,n.do_objectID))throw Error('组件库包含重复图层 ID')
    ids[n.do_objectID]=map[key]
    n.layers?.forEach(visit)
  }
  visit(root)
  return ids
}

/** The real library snapshot is captured only on explicit library import. */
function installedSource(fields:Record<string,string>,p:LibraryPackage,map:Record<string,string>) {
  const original:NativeLayer=JSON.parse(fields.sketchLibrarySource)
  const set=original.groupBehavior===3
  const key=set?'sketchForeignVariantSetRaw':'sketchForeignSymbolRaw'
  const previous=fields[key] ? JSON.parse(fields[key]) : {}
  const libraryID=fields.sketchForeignLibraryID || p.id.toUpperCase()
  const nested = libraryID.toUpperCase()!==p.id.toUpperCase()
  if(nested && (!previous || typeof previous!=='object' || String(previous.libraryID??'').toUpperCase()!==libraryID.toUpperCase()))
    throw Error('组件与所选库的 ID 不一致')
  fields.sketchForeignLibraryID=libraryID
  const ids=libraryIdentityMap(original,map)
  fields[key]=JSON.stringify({
    ...previous,
    _class:set?'MSImmutableForeignVariantSet':'MSImmutableForeignSymbol',
    do_objectID:previous.do_objectID || uid().toUpperCase(),libraryID,
    sourceLibraryName:previous.sourceLibraryName || (nested ? libraryID : p.name),
    [set?'originalVariantSet':'originalMaster']:original,remoteToLocalIDMap:ids,
  })
  delete fields.sketchLibrarySource
  return ids
}
/** Adopt only embedded foreign symbols whose native symbol ID matches the
 * explicitly selected local source. Never match by visible name or position. */
function embeddedSketchLibrary(doc: DesignDocument, p: LibraryPackage): DesignSystem['libraries'][string] | undefined {
  const localMeta=sketchMetadata(doc), sourceMeta=sketchMetadata(p.document), nodeMap:Record<string,string>={}, roots:string[]=[]
  const sourceNodes = Object.values(p.document.nodes)
  const sourceByUpperId = new Map<string, DesignNode>()
  for (const node of sourceNodes) {
    const key = node.id.toUpperCase()
    if (!sourceByUpperId.has(key)) sourceByUpperId.set(key, node)
  }
  const localBySymbolUpper = new Map<string, DesignNode[]>()
  for (const local of Object.values(doc.nodes)) {
    if (!local.component) continue
    const bindings = localMeta[local.id]?.bindings
    const symbolId = bindings?.sketchForeignLibraryID ? bindings.symbolID : undefined
    if (!symbolId) continue
    const key = symbolId.toUpperCase()
    const bucket = localBySymbolUpper.get(key)
    if (bucket) bucket.push(local)
    else localBySymbolUpper.set(key, [local])
  }
  const targetLibraryUpper = p.id.toUpperCase()
  // Foreign variants have one library record on the entire set. Resolve
  // remote IDs in its scoped map, never across unrelated components.
  for (const local of Object.values(doc.nodes)) {
    const fields=localMeta[local.id]?.bindings
    if(!fields?.sketchForeignVariantSetRaw || fields.sketchForeignLibraryID?.toUpperCase()!==targetLibraryUpper)continue
    const foreign=JSON.parse(fields.sketchForeignVariantSetRaw)
    const root=foreign.originalVariantSet as NativeLayer|undefined
    if(!root?.do_objectID)throw Error('组件库缺少原始变体集 ID')
    const source=sourceByUpperId.get(root.do_objectID.toUpperCase())
    if(!source)continue
    if(nodeMap[source.id] || source.kind!=='section')throw Error('组件库变体集 ID 冲突')
    roots.push(local.id)
    nodeMap[source.id]=local.id
    const children=descendants(doc,local)
    const childrenByUpperId = new Map<string, DesignNode[]>()
    for (const child of children) {
      const upper = child.id.toUpperCase()
      const bucket = childrenByUpperId.get(upper)
      if (bucket) bucket.push(child)
      else childrenByUpperId.set(upper, [child])
    }
    const mapping=new Map(Object.entries(foreign.remoteToLocalIDMap??{}).map(([id,local])=>[id.toUpperCase(),String(local)]))
    for(const child of descendants(p.document,source)) {
      const wire=child.id.toUpperCase(),mapped=mapping.get(wire)?.toUpperCase() ?? wire
      const matches=childrenByUpperId.get(mapped) ?? []
      if(matches.length>1 || mapping.has(wire) && !matches.length)throw Error('组件库子图层 ID 映射不可用')
      if(matches.length)nodeMap[child.id]=matches[0].id
    }
  }
  for (const source of sourceNodes) {
    if (!source.component || source.instanceOrigin) continue
    if(nodeMap[source.id])continue
    const symbol=sourceMeta[source.id]?.bindings?.symbolID
    if (!symbol) continue
    const matches=localBySymbolUpper.get(symbol.toUpperCase()) ?? []
    if (matches.length>1) throw new Error('外部 Symbol 身份重复，无法安全更新')
    if (!matches.length) continue
    const local=matches[0];roots.push(local.id);nodeMap[source.id]=local.id
    let remote:Record<string,string>={}
    try {remote=JSON.parse(localMeta[local.id].bindings?.sketchForeignSymbolRaw || '{}').remoteToLocalIDMap || {}} catch {throw new Error('外部 Symbol 身份映射损坏')}
    const remoteByUpper = new Map<string, string>()
    for (const [k, v] of Object.entries(remote)) {
      const upper = k.toUpperCase()
      if (!remoteByUpper.has(upper)) remoteByUpper.set(upper, v)
    }
    const localChildren=descendants(doc,local)
    const localChildByIdentity = new Map<string, DesignNode[]>()
    for (const item of localChildren) {
      const keyUpper = (item.componentKey || item.id).toUpperCase()
      const idUpper = item.id.toUpperCase()
      const push = (k: string) => {
        const bucket = localChildByIdentity.get(k)
        if (bucket) { if (!bucket.includes(item)) bucket.push(item) }
        else localChildByIdentity.set(k, [item])
      }
      push(keyUpper)
      if (idUpper !== keyUpper) push(idUpper)
    }
    for(const child of descendants(p.document,source)){
      const key=child.componentKey||child.id
      const identity=remoteByUpper.get(key.toUpperCase()) ?? key
      const matches=localChildByIdentity.get(identity.toUpperCase()) ?? []
      if(matches.length>1)throw new Error('外部 Symbol 子图层身份重复')
      if(matches.length===1)nodeMap[child.id]=matches[0].id
    }
  }
  if(new Set(Object.values(nodeMap)).size!==Object.keys(nodeMap).length)throw Error('组件库图层 ID 映射不唯一')
  return roots.length ? {name:p.name,version:0,digest:'',componentIds:roots,nodeMap} : undefined
}
/** Remove one installed library release. References fail closed with an
 * actionable message; unreferenced masters, their hidden page and namespaced
 * variables/styles are removed atomically. */
export function uninstallLibrary(doc: DesignDocument, id: string) {
  const system = doc.designSystem, library = system?.libraries[id]
  if (!system || !library) throw new Error('组件库不存在')
  const prefix = `${id}/`
  const libraryNodes = new Set([...Object.values(library.nodeMap), ...library.componentIds])
  // A nested library can share an adopted master node. Uninstalling one
  // owner must not fail forever or delete a node another library still owns.
  const sharedNodes = new Set<string>()
  for (const [otherId, other] of Object.entries(system.libraries)) {
    if (otherId === id) continue
    for (const nodeId of [...Object.values(other.nodeMap), ...other.componentIds])
      if (libraryNodes.has(nodeId)) sharedNodes.add(nodeId)
  }
  const generatedByOwner = new Map<string, string[]>()
  for (const node of Object.values(doc.nodes)) if (node.instanceOrigin) {
    const owner = node.instanceOrigin.owner
    const children = generatedByOwner.get(owner) ?? []
    children.push(node.id)
    generatedByOwner.set(owner, children)
  }
  const removedNodes = new Set([...libraryNodes].filter(nodeId => !sharedNodes.has(nodeId)))
  for (const nodeId of [...removedNodes]) {
    for (const child of generatedByOwner.get(nodeId) ?? []) if (!sharedNodes.has(child)) removedNodes.add(child)
  }
  if ([...removedNodes].some(nodeId => doc.nodes[nodeId]?.children.some(child => !removedNodes.has(child) && !sharedNodes.has(child))))
    throw new Error('组件库内仍有本地编辑的图层；请先移出这些图层')

  const foreignReference = (value: unknown) => typeof value === 'string' && (
    removedNodes.has(value) || value.startsWith(prefix)
  )
  const references: string[] = []
  for (const [nodeId, node] of Object.entries(doc.nodes)) {
    if (removedNodes.has(nodeId) || sharedNodes.has(nodeId)) continue
    const records: Array<{
      instance?: { componentId: string }
      bindings?: Record<string, string>
      styleRefs?: Record<string, string>
      variableModes?: Record<string, string>
    }> = [node, ...Object.values(node.instance?.overrides || {})]
    let referenced = node.children.some(child => removedNodes.has(child)) ||
      foreignReference(node.instance?.componentId) ||
      Object.values(node.instance?.overrides ?? {}).some(override => foreignReference(override.swapComponent))
    for (const record of records) {
      if (record.instance && foreignReference(record.instance.componentId) ||
          [...Object.values(record.bindings || {}), ...Object.values(record.styleRefs || {})].some(foreignReference) ||
          Object.keys(record.variableModes || {}).some(foreignReference)) {
        referenced = true; break
      }
    }
    if (!referenced) for (const p of Object.values(node.component?.properties || {}))
      if (p.kind === 'instance-swap' && foreignReference(p.defaultValue)) {
        referenced = true; break
      }
    if (!referenced && node.instance) {
      const component = doc.nodes[node.instance.componentId]?.component
      referenced = Object.entries(node.instance.propertyValues ?? {}).some(([key, value]) =>
        component?.properties[key]?.kind === 'instance-swap' && foreignReference(value))
    }
    if (referenced) references.push(nodeId)
  }
  if (references.length)
    throw new Error(`组件库仍被 ${references.length} 个图层引用；请先分离或替换这些实例和样式引用`)
  if (doc.pages.some(page => Object.keys(page.variableModes || {}).some(foreignReference)))
    throw new Error('页面变量模式仍引用此组件库')
  if (prototypeInteractionsReference(doc.prototype?.interactions, foreignReference) ||
      Object.values(doc.nodes).some(node =>
        !removedNodes.has(node.id) && !sharedNodes.has(node.id) &&
        Object.values(node.instance?.overrides ?? {}).some(override =>
          override && typeof override === 'object' &&
          isOverrideInteractionList(override.prototypeInteractions) &&
          prototypeInteractionListReferences(override.prototypeInteractions, foreignReference))))
    throw new Error('原型交互仍引用此组件库变量或集合')
  if (Object.entries(system.collections).some(([key, col]) => !key.startsWith(prefix) && foreignReference(col.extendsCollectionId)))
    throw new Error('本地扩展集合仍继承此组件库')
  if (Object.entries(system.collections).some(([key, col]) => !key.startsWith(prefix) &&
      Object.entries(col.overrides || {}).some(([varId, modeMap]) =>
        foreignReference(varId) || Object.values(modeMap || {}).some(value =>
          typeof value === 'object' && value !== null && foreignReference(value.alias)))))
    throw new Error('本地扩展集合覆盖仍引用此组件库')
  if (Object.entries(system.variables).some(([key, variable]) => !key.startsWith(prefix) &&
      (foreignReference(variable.collection) || Object.values(variable.values).some(value =>
        typeof value === 'object' && foreignReference(value.alias)))))
    throw new Error('本地变量仍引用此组件库')
  if (Object.entries(system.styles).some(([key, style]) => !key.startsWith(prefix) &&
      Object.values(style.bindings || {}).some(foreignReference)))
    throw new Error('本地共享样式仍引用此组件库变量')
  for (const node of Object.values(doc.nodes)) {
    if (libraryNodes.has(node.id)) continue
    for (const p of Object.values(node.componentSetProperties || {}))
      if (p.kind === 'instance-swap' && foreignReference(p.defaultValue)) {
        throw new Error('本地组件集属性仍引用此组件库')
      }
    if (node.instance) {
      const properties = effectiveComponentProperties(doc, node.instance.componentId)
      if (Object.entries(node.instance.propertyValues ?? {}).some(([key, value]) =>
        properties[key]?.kind === 'instance-swap' && foreignReference(value)))
        throw new Error('本地实例属性仍引用此组件库')
      if (Object.values(node.instance.overrides ?? {}).some(override => {
        const pv = override && typeof override === 'object' ? override.propertyValues : undefined
        return !!pv && typeof pv === 'object' && !Array.isArray(pv) &&
          Object.values(pv as Record<string, unknown>).some(value => typeof value === 'string' && removedNodes.has(value))
      }))
        throw new Error('本地实例属性仍引用此组件库')
    }
  }
  for (const nodeId of removedNodes) delete doc.nodes[nodeId]
  for (const page of doc.pages) page.children = page.children.filter(child => !removedNodes.has(child))
  // Shared masters adopted by another installed library stay attached to that
  // library's page instead of disappearing with the uninstalled owner.
  for (const nodeId of sharedNodes) {
    if (!doc.nodes[nodeId]) continue
    const parent = Object.values(doc.nodes).find(node => node.children.includes(nodeId))
    const inPage = doc.pages.some(page => page.children.includes(nodeId))
    if (parent || inPage) continue
    for (const [otherId, other] of Object.entries(system.libraries)) {
      if (otherId === id) continue
      if (!Object.values(other.nodeMap).includes(nodeId) && !other.componentIds.includes(nodeId)) continue
      const targetPage = other.pageId ? doc.pages.find(page => page.id === other.pageId) : undefined
      if (targetPage && !targetPage.children.includes(nodeId)) targetPage.children.push(nodeId)
      break
    }
  }
  if (library.pageId) {
    const page = doc.pages.find(page => page.id === library.pageId)
    if (page && !page.children.length) {
      doc.pages = doc.pages.filter(candidate => candidate.id !== page.id)
      const containers = system.sketchContainers
      const auxiliary = containers?.sketchAuxiliaryPages as Record<string, string> | undefined
      if (auxiliary) {
        delete auxiliary[page.id]
        if (!Object.keys(auxiliary).length) delete containers!.sketchAuxiliaryPages
      }
    }
  }
  for (const key of Object.keys(system.collections)) if (key.startsWith(prefix)) {
    delete system.collections[key]
    delete system.activeModes[key]
  }
  for (const key of Object.keys(system.variables)) if (key.startsWith(prefix)) delete system.variables[key]
  for (const key of Object.keys(system.styles)) if (key.startsWith(prefix)) delete system.styles[key]
  if (system.fontSources) for (const nodeId of removedNodes) delete system.fontSources[nodeId]
  const installedStyles = system.sketchContainers?.sketchInstalledStyles as Record<string, string> | undefined
  if (installedStyles) for (const [styleId, libraryId] of Object.entries(installedStyles))
    if (libraryId === id || libraryId.toLowerCase() === id.toLowerCase()) delete installedStyles[styleId]
  const containers = system.sketchContainers
  if (containers) {
    const sameLibrary = (value: unknown) => typeof value === 'string' &&
      (value === id || value.toLowerCase() === id.toLowerCase())
    const foreignSwatches = containers.foreignSwatches
    if (Array.isArray(foreignSwatches)) {
      const remaining = foreignSwatches.filter(entry => {
        const libraryId = entry && typeof entry === 'object'
          ? (entry as { libraryID?: unknown }).libraryID
          : undefined
        return !sameLibrary(libraryId)
      })
      if (remaining.length) containers.foreignSwatches = remaining
      else delete containers.foreignSwatches
    }
    const wires = containers.sketchSwatchVariables as Record<string, string> | undefined
    if (wires) {
      for (const key of Object.keys(wires)) {
        const namespace = key.split('/')[0]
        if (key.includes('/') && sameLibrary(namespace)) delete wires[key]
      }
      if (!Object.keys(wires).length) delete containers.sketchSwatchVariables
    }
    const fidelity = containers.sharedStyleFidelity as Record<string, unknown> | undefined
    if (fidelity) {
      for (const key of Object.keys(fidelity)) {
        const namespace = key.split('/')[0]
        if (key.includes('/') && sameLibrary(namespace)) delete fidelity[key]
      }
      if (!Object.keys(fidelity).length) delete containers.sharedStyleFidelity
    }
  }
  for (const key of ['nodeMetadata', 'textSourceLayouts'] as const) {
    const entries = system.sketchContainers?.[key] as Record<string, unknown> | undefined
    if (entries) for (const nodeId of removedNodes) delete entries[nodeId]
  }
  delete system.libraries[id]
  // A document that only carried this library must not keep an empty design
  // system behind (which also forces the design-file schema on reload).
  for (const key of ['sketchContainers', 'fontSources', 'sketchDatasets'] as const)
    if (system[key] && !Object.keys(system[key]!).length) delete system[key]
  const empty = !Object.keys(system.collections).length && !Object.keys(system.variables).length &&
    !Object.keys(system.activeModes).length && !Object.keys(system.styles).length &&
    !Object.keys(system.libraries).length && !Object.keys(system.fontSources || {}).length &&
    !Object.keys(system.sketchDatasets || {}).length && !Object.keys(system.sketchContainers || {}).length
  if (empty) delete doc.designSystem
  return { removed: [...removedNodes] }
}

/** Import immutable releases with stable local IDs; normal component resolution
 * reapplies the consuming document's instance overrides after each update. */
export function installLibrary(doc: DesignDocument, p: LibraryPackage, designSnapshot = false) {
  if (p.id !== p.document.id || !/^[0-9a-f-]{36}$/i.test(p.id)) throw new Error('组件库标识无效')
  const old = doc.designSystem?.libraries[p.id] || embeddedSketchLibrary(doc,p)
  if (old && (p.version < old.version || (p.version === old.version && p.digest !== old.digest)))
    throw new Error('组件库版本倒退或同版本内容冲突')
  if (old?.version === p.version && old.digest === p.digest) return
  if (designSnapshot) {
    const sourceColor = p.document.colorManagement
    if (sourceColor) {
      const targetColor = doc.colorManagement || defaultColorSettings()
      const hasDesignContent = !!doc.colorManagement || Object.keys(doc.nodes).length > 0 ||
        Object.keys(doc.designSystem?.styles || {}).length > 0 || Object.keys(doc.designSystem?.variables || {}).length > 0
      // Match append import's profile policy before touching the consuming document.
      if (hasDesignContent && (sourceColor.documentSpace !== targetColor.documentSpace ||
          sourceColor.referenceWhiteNits !== targetColor.referenceWhiteNits ||
          sourceColor.peakLuminanceNits !== targetColor.peakLuminanceNits || doc.rasterProfile === 'analytic'))
        throw new Error('组件库和当前文档的色彩设置不同，请先统一色彩设置')
      if (!doc.colorManagement) {
        doc.colorManagement = cloneValue(sourceColor)
        if (!hasDesignContent) doc.rasterProfile = p.document.rasterProfile
      }
    }
    doc.schemaVersion = Math.max(doc.schemaVersion, p.document.schemaVersion) as DesignDocument['schemaVersion']
  }
  const s = (doc.designSystem ??= emptySystem())
  // Instance descendants are derived by the kernel from owner + template key.
  // Import only authored nodes; random IDs for derived nodes break upgrades.
  const authored = Object.entries(p.document.nodes).filter(([, n]) => !n.instanceOrigin)
  const map: Record<string, string> = {}
  const sourceMetadata = sketchMetadata(p.document)
  const externalOwnerSourceIds = new Set<string>()
  const symbolKey = (value: unknown) => typeof value === 'string' ? value.toUpperCase() : undefined
  for (const [id] of authored) {
    const sourceBindings = sourceMetadata[id]?.bindings as Record<string, string> | undefined
    const sourceOwner = sourceBindings?.sketchForeignLibraryID
    const sourceSymbol = symbolKey(sourceBindings?.symbolID)
    if (sourceOwner && sourceOwner.toLowerCase() !== p.id.toLowerCase() && sourceSymbol) {
      const ownerKey = Object.keys(doc.designSystem?.libraries ?? {}).find(key => key.toLowerCase() === sourceOwner.toLowerCase())
      const owner = ownerKey ? doc.designSystem?.libraries[ownerKey] : undefined
      if (owner) {
        const metadata = sketchMetadata(doc)
        const existing = [...new Set([...owner.componentIds, ...Object.values(owner.nodeMap)])].find(local => {
          const node = doc.nodes[local]
          if (!node?.component) return false
          const bindings = metadata[local]?.bindings as Record<string, string> | undefined
          return symbolKey(bindings?.symbolID) === sourceSymbol
        })
        if (existing) {
          map[id] = existing
          externalOwnerSourceIds.add(id)
          continue
        }
      }
    }
    map[id] = old?.nodeMap[id] || uid()
  }
  const ns = (id: string) => `${p.id}/${id}`
  const previousAxes = new Map<string, string[]>()
  for (const [id] of authored) {
    if (externalOwnerSourceIds.has(id)) continue
    const local = map[id]
    const previous = doc.nodes[local]
    if (previous?.component) previousAxes.set(local, Object.keys(previous.component.variants ?? {}))
  }
  const containerStore = (s.sketchContainers ??= {})
  const sourceContainers = p.document.designSystem?.sketchContainers
  const sourceForeignStyles = new Map<string, { libraryID: string; remoteStyleID?: string; table: 'foreignLayerStyles' | 'foreignTextStyles'; row: Record<string, any> }>()
  for (const table of ['foreignLayerStyles', 'foreignTextStyles'] as const) {
    const rows = sourceContainers?.[table]
    if (!Array.isArray(rows)) continue
    for (const row of rows as Array<Record<string, any>>) {
      const id = row?.localSharedStyle?.do_objectID
      if (typeof id !== 'string' || !id || !sourceContainers) continue
      if (!sourceForeignStyles.has(id)) {
        sourceForeignStyles.set(id, {
          libraryID: typeof row.libraryID === 'string' ? row.libraryID : '',
          ...(typeof row.remoteStyleID === 'string' ? { remoteStyleID: row.remoteStyleID } : {}),
          table,
          row,
        })
      }
    }
  }
  const sourceForeignSwatchEntries: Array<{ key: string; row: Record<string, any>; wire: string }> = []
  if (sourceContainers && Array.isArray(sourceContainers.foreignSwatches)) {
    const wires = sourceContainers.sketchSwatchVariables as Record<string, string> | undefined
    for (const raw of sourceContainers.foreignSwatches as Array<Record<string, any>>) {
      const wire = String(raw?.localSwatch?.do_objectID ?? '').toUpperCase()
      const libraryID = typeof raw?.libraryID === 'string' ? raw.libraryID.toLowerCase() : ''
      const keys: string[] = []
      if (wires && wire) for (const [key, value] of Object.entries(wires))
        if (String(value).toUpperCase() === wire && key.includes('/')) keys.push(key)
      const remote = typeof raw?.remoteSwatchID === 'string' ? raw.remoteSwatchID : ''
      if (!keys.length && libraryID && remote && Object.hasOwn(p.document.designSystem?.variables ?? {}, `${libraryID}/${remote}`))
        keys.push(`${libraryID}/${remote}`)
      for (const key of keys) sourceForeignSwatchEntries.push({ key, row: raw, wire })
    }
  }
  const foreignVarKeys = new Map<string, { row: Record<string, any>; wire: string }>()
  for (const entry of sourceForeignSwatchEntries) foreignVarKeys.set(entry.key, { row: entry.row, wire: entry.wire })
  const foreignCollectionKeys = new Set<string>()
  if (p.document.designSystem) for (const key of foreignVarKeys.keys()) {
    const variable = p.document.designSystem.variables[key]
    if (variable?.collection) foreignCollectionKeys.add(variable.collection)
  }
  const existingAdopt = new Map<string, { oldKey: string; wire: string; table: 'foreignLayerStyles' | 'foreignTextStyles'; row: Record<string, any> }>()
  if (p.document.designSystem) {
    for (const table of ['foreignLayerStyles', 'foreignTextStyles'] as const) {
      const rows = containerStore[table]
      if (!Array.isArray(rows)) continue
      for (const row of rows as Array<Record<string, any>>) {
        if (typeof row?.libraryID !== 'string' || row.libraryID.toLowerCase() !== p.id.toLowerCase()) continue
        const wire = row?.localSharedStyle?.do_objectID
        if (typeof wire !== 'string' || !wire) continue
        const styleIds = containerStore.sharedStyleIds as Record<string, string> | undefined
        const alias = styleIds?.[wire]
        const oldKey = typeof alias === 'string' && Object.hasOwn(s.styles, alias) ? alias : wire
        const candidates = [row.remoteStyleID, wire, alias?.slice(p.id.length + 1)]
        const sourceStyles = p.document.designSystem.styles
        let sourceId = candidates.find((candidate): candidate is string =>
          typeof candidate === 'string' && Object.hasOwn(sourceStyles, candidate))
        if (!sourceId) {
          const upper = new Set(candidates.filter((c): c is string => typeof c === 'string').map(value => value.toUpperCase()))
          sourceId = Object.keys(p.document.designSystem.styles).find(id => upper.has(id.toUpperCase()))
        }
        if (sourceId && !existingAdopt.has(sourceId)) existingAdopt.set(sourceId, { oldKey, wire, table, row })
      }
    }
  }
  const findReusableLibraryStyle = (libraryID: string, sourceId: string, remote?: string): string | undefined => {
    const libraryKey = Object.keys(s.libraries).find(key => key.toLowerCase() === libraryID.toLowerCase())
    if (!libraryKey) return undefined
    const candidates = [
      sourceId,
      `${libraryKey}/${sourceId}`,
      `${libraryKey}/${sourceId.slice(sourceId.indexOf('/') + 1)}`,
      ...(remote ? [`${libraryKey}/${remote}`] : []),
    ]
    const match = candidates.find(key => key.includes('/') && Object.hasOwn(s.styles, key))
    if (match) return match
    return Object.keys(s.styles).find(key => {
      const slash = key.indexOf('/')
      return slash > 0 && key.slice(0, slash).toLowerCase() === libraryKey.toLowerCase() &&
        (key.slice(slash + 1) === sourceId || key.slice(slash + 1) === remote)
    })
  }
  const styleKeyMap = new Map<string, string>()
  const reusedStyleIds = new Set<string>()
  const preservedForeignStyles = new Map<string, { key: string; table: 'foreignLayerStyles' | 'foreignTextStyles'; row: Record<string, any>; libraryID: string; remoteStyleID?: string; sourceId: string }>()
  const variableKeyMap = new Map<string, string>()
  const collectionKeyMap = new Map<string, string>()
  const previousStyles = new Map<string, DesignSystem['styles'][string]>()
  if (p.document.designSystem) {
    const incoming = structuredClone(p.document.designSystem)
    for (const id of Object.keys(incoming.collections))
      collectionKeyMap.set(id, foreignCollectionKeys.has(id) ? id : ns(id))
    for (const id of Object.keys(incoming.variables))
      variableKeyMap.set(id, foreignVarKeys.has(id) ? id : ns(id))
    for (const id of Object.keys(incoming.styles)) {
      const adopt = existingAdopt.get(id)
      if (adopt) {
        styleKeyMap.set(id, ns(id))
        const previous = s.styles[adopt.oldKey]
        if (previous) previousStyles.set(id, previous)
        continue
      }
      const foreign = sourceForeignStyles.get(id)
      if (foreign && foreign.libraryID && foreign.libraryID.toLowerCase() !== p.id.toLowerCase()) {
        const reusable = findReusableLibraryStyle(foreign.libraryID, id, foreign.remoteStyleID)
        if (reusable) {
          styleKeyMap.set(id, reusable)
          reusedStyleIds.add(id)
          const previous = s.styles[reusable]
          if (previous) previousStyles.set(id, previous)
          continue
        }
        styleKeyMap.set(id, id)
        preservedForeignStyles.set(id, {
          key: id,
          table: foreign.table,
          row: foreign.row,
          libraryID: foreign.libraryID,
          ...(foreign.remoteStyleID ? { remoteStyleID: foreign.remoteStyleID } : {}),
          sourceId: id,
        })
        const previous = s.styles[id]
        if (previous) previousStyles.set(id, previous)
        continue
      }
      styleKeyMap.set(id, ns(id))
      const previous = s.styles[ns(id)]
      if (previous) previousStyles.set(id, previous)
    }
    const varTarget = (id: string) => variableKeyMap.get(id) ?? ns(id)
    const collectionTarget = (id: string) => collectionKeyMap.get(id) ?? ns(id)
    for (const [id, c] of Object.entries(incoming.collections)) {
      const key = collectionTarget(id)
      if (key !== ns(id) && Object.hasOwn(s.collections, key)) continue
      if (c.extendsCollectionId) c.extendsCollectionId = collectionTarget(c.extendsCollectionId)
      if (c.overrides) {
        const nextOverrides: Record<string, Record<string, VariableValue>> = {}
        for (const [varId, modeMap] of Object.entries(c.overrides)) {
          const nextModeMap: Record<string, VariableValue> = {}
          for (const [mode, val] of Object.entries(modeMap)) {
            nextModeMap[mode] = typeof val === 'object' && val !== null ? { alias: varTarget(val.alias) } : val
          }
          nextOverrides[varTarget(varId)] = nextModeMap
        }
        c.overrides = nextOverrides
      }
      s.collections[key] = c
      if (!c.modes.includes(s.activeModes[key])) s.activeModes[key] = c.defaultMode
    }
    for (const [id, v] of Object.entries(incoming.variables)) {
      const key = varTarget(id)
      if (foreignVarKeys.has(id) && Object.hasOwn(s.variables, key)) continue
      v.collection = collectionTarget(v.collection)
      for (const [mode, x] of Object.entries(v.values))
        if (typeof x === 'object') v.values[mode] = { alias: varTarget(x.alias) }
      s.variables[key] = v
    }
    const localStyles=s.sketchContainers?.sketchInstalledStyles as Record<string,string>|undefined
    const packageStyleRemoteId=(ref:string|undefined):string|undefined=>{
      if(!ref) return undefined
      const map = new Map(Object.entries(styleKeyMap))
      for (const [sourceId, key] of map) if (key === ref && !reusedStyleIds.has(sourceId)) return sourceId
      if(!ref.startsWith(`${p.id}/`)) return undefined
      if(localStyles && Object.hasOwn(localStyles,ref) && localStyles[ref]!==p.id) return undefined
      return ref.slice(p.id.length+1)
    }
    // Rebind consumer references when an installed release changes a style's
    // address, or adopts an embedded foreign style into explicit library ownership.
    for (const [sourceId, key] of styleKeyMap) {
      const oldKey = ns(sourceId)
      const adopt = existingAdopt.get(sourceId)
      if (oldKey === key && !adopt) continue
      const replacements = new Set([oldKey])
      if (adopt) { replacements.add(adopt.oldKey); replacements.add(adopt.wire) }
      for (const node of Object.values(doc.nodes)) {
        if (node.instanceOrigin) continue
        const records: Array<{ styleRefs?: Record<string, string> }> = [node]
        if (node.instance) for (const ov of Object.values(node.instance.overrides)) records.push(ov as { styleRefs?: Record<string, string> })
        for (const record of records) {
          if (!record.styleRefs) continue
          for (const [field, ref] of Object.entries(record.styleRefs))
            if (replacements.has(ref)) record.styleRefs[field] = key
        }
      }
    }
    for (const [sourceId, adopt] of existingAdopt) {
      const key = styleKeyMap.get(sourceId) ?? ns(sourceId)
      const rows = containerStore[adopt.table]
      if (Array.isArray(rows)) {
        const remaining = (rows as Array<Record<string, any>>).filter(row => row !== adopt.row && !(
          typeof row?.libraryID === 'string' && row.libraryID.toLowerCase() === p.id.toLowerCase() &&
          row?.localSharedStyle?.do_objectID === adopt.wire))
        if (remaining.length) containerStore[adopt.table] = remaining
        else delete containerStore[adopt.table]
      }
      if (adopt.oldKey !== key) {
        delete s.styles[adopt.oldKey]
        const identity = containerStore.sharedStyleIds as Record<string, string> | undefined
        if (identity) {
          for (const [wire, mapped] of Object.entries(identity))
            if (wire.toUpperCase() === adopt.wire.toUpperCase() || mapped === adopt.oldKey) delete identity[wire]
          if (!Object.keys(identity).length) delete containerStore.sharedStyleIds
        }
        const fidelity = containerStore.sharedStyleFidelity as Record<string, unknown> | undefined
        if (fidelity) {
          const oldFidelity = fidelity[adopt.oldKey]
          if (oldFidelity !== undefined) {
            fidelity[key] = oldFidelity
            delete fidelity[adopt.oldKey]
          }
        }
      }
    }
    for (const [sourceId, info] of preservedForeignStyles) {
      const incomingStyle = incoming.styles[sourceId]
      if (!incomingStyle) continue
      if (incomingStyle.bindings) {
        const remapped: Record<string, string> = {}
        for (const [path, varId] of Object.entries(incomingStyle.bindings)) remapped[path] = varTarget(varId)
        incomingStyle.bindings = remapped
      }
      if (!Object.hasOwn(s.styles, info.key)) s.styles[info.key] = incomingStyle
      const rows = Array.isArray(containerStore[info.table])
        ? [...(containerStore[info.table] as Array<Record<string, any>>)] : []
      const remote = info.remoteStyleID ?? sourceId
      const duplicate = rows.some(row => typeof row?.libraryID === 'string' &&
        row.libraryID.toLowerCase() === info.libraryID.toLowerCase() &&
        (row.remoteStyleID === remote || row?.localSharedStyle?.do_objectID === info.key))
      if (!duplicate) rows.push({ ...structuredClone(info.row), libraryID: info.libraryID.toUpperCase() })
      containerStore[info.table] = rows
      const fidelity = sourceContainers?.sharedStyleFidelity as Record<string, unknown> | undefined
      if (fidelity && Object.hasOwn(fidelity, sourceId)) {
        const targetFidelity = (containerStore.sharedStyleFidelity ??= {}) as Record<string, unknown>
        targetFidelity[info.key] = cloneValue(fidelity[sourceId])
      }
      const stylesMap = s.sketchContainers?.sketchInstalledStyles as Record<string, string> | undefined
      if (stylesMap) delete stylesMap[info.key]
    }
    for (const [id, v] of Object.entries(incoming.styles)) {
      const key = styleKeyMap.get(id) ?? ns(id)
      if (reusedStyleIds.has(id)) continue
      if (preservedForeignStyles.has(id)) continue
      if (v.bindings) {
        const remapped: Record<string, string> = {}
        for (const [path, varId] of Object.entries(v.bindings)) remapped[path] = varTarget(varId)
        v.bindings = remapped
      }
      s.styles[key] = v
    }
    for (const node of Object.values(doc.nodes)) {
      if (node.instanceOrigin) continue
      if (node.instance) {
        for (const [key, ov] of Object.entries(node.instance.overrides)) {
          const styleRefs = ov.styleRefs as Record<string, string> | undefined
          const ref = styleRefs?.textStyle
          const remote = packageStyleRemoteId(ref)
          if (!remote) continue
          const style = incoming.styles[remote]
          const priorStyle = previousStyles.get(remote) ?? (ref ? s.styles[ref] : undefined)
          if (style?.kind === 'text') syncInstanceOverrideTextStyle(doc, node, key, priorStyle?.value, style.value)
        }
        continue
      }
      const ref=node.styleRefs?.textStyle
      const remote=packageStyleRemoteId(ref)
      if (!remote) continue
      const style=incoming.styles[remote]
      const priorStyle = previousStyles.get(remote) ?? (ref ? s.styles[ref] : undefined)
      if (style?.kind==='text') inheritSketchTypography(node,priorStyle?.value,style.value)
    }
    for (const node of Object.values(doc.nodes)) {
      if (node.instanceOrigin) continue
      if (node.instance) {
        for (const [key, ov] of Object.entries(node.instance.overrides)) {
          const styleRefs = ov.styleRefs as Record<string, string> | undefined
          const ref = styleRefs?.fills
          if (ref && packageStyleRemoteId(ref)) syncInstanceOverrideSharedCorners(doc, node, key, s.styles[ref]?.sketchCorners)
        }
        continue
      }
      const ref = node.styleRefs?.fills
      const remote = packageStyleRemoteId(ref)
      if (remote && ref && !node.sketchLayerStyleOverridden)
        applySharedCorners(node, s.styles[ref]?.sketchCorners)
    }
  }
  installSketchResources(s, p)
  const incomingSystem = p.document.designSystem,
    references = authored.flatMap(([, n]) => designReferences(n))
  copyReferencedRasterAssets(
    doc,
    p.document,
    authored.map(([, n]) => n),
    Object.keys(incomingSystem?.styles ?? {}),
  )
  // Namespace dangling references too: they must fail validation, never bind to
  // an unrelated destination resource that happens to have the same identity.
  const mapped = (ids: string[], keys: Map<string, string>) => new Map(ids.map((id) => [id, keys.get(id) ?? ns(id)]))
  const resources: DesignDependencyMap = {
    collections: mapped([
      ...Object.keys(incomingSystem?.collections || {}),
      ...references.flatMap((n) => Object.keys(n.variableModes || {})),
    ], collectionKeyMap),
    variables: mapped([
      ...Object.keys(incomingSystem?.variables || {}),
      ...references.flatMap((n) => boundVariableIds(n.bindings)),
    ], variableKeyMap),
    styles: mapped([
      ...Object.keys(incomingSystem?.styles || {}),
      ...references.flatMap((n) => Object.values(n.styleRefs || {})),
    ], styleKeyMap),
  }
  const sourceIds = new Set(authored.map(([id]) => id))
  const nodeIds = new Map(Object.entries(map))
  const oldLocals = new Set(Object.values(old?.nodeMap || {}))
  const removedLocals = new Set<string>()
  for (const [source, local] of Object.entries(old?.nodeMap || {}))
    if (!sourceIds.has(source) && doc.nodes[local]) removedLocals.add(local)
  // Retain removed master components that are still referenced by consumer
  // instances, nested overrides, or local instance-swap properties so upgrades
  // neither corrupt validation nor silently detach/wipe consumer references.
  const retainedRoots = new Set<string>()
  const retainedAll = new Set<string>()
  if (removedLocals.size) {
    const collectRefs = (n: DesignNode, out: string[]) => {
      if (n.instance?.componentId && removedLocals.has(n.instance.componentId)) out.push(n.instance.componentId)
      for (const ov of Object.values(n.instance?.overrides ?? {}))
        if (typeof ov.swapComponent === 'string' && removedLocals.has(ov.swapComponent)) out.push(ov.swapComponent)
      for (const prop of Object.values(n.component?.properties ?? {}))
        if (prop.kind === 'instance-swap' && typeof prop.defaultValue === 'string' && removedLocals.has(prop.defaultValue))
          out.push(prop.defaultValue)
      if (n.instance?.propertyValues) {
        const master = doc.nodes[n.instance.componentId]?.component
        for (const [propKey, value] of Object.entries(n.instance.propertyValues))
          if (master?.properties[propKey]?.kind === 'instance-swap' && typeof value === 'string' && removedLocals.has(value))
            out.push(value)
      }
    }
    const queue: string[] = []
    for (const n of Object.values(doc.nodes)) {
      if (oldLocals.has(n.id) || n.instanceOrigin) continue
      collectRefs(n, queue)
    }
    while (queue.length) {
      const targetId = queue.pop()!
      const rootNode = doc.nodes[targetId]
      if (!rootNode?.component || retainedRoots.has(targetId)) continue
      retainedRoots.add(targetId)
      const stack = [targetId]
      while (stack.length) {
        const cur = stack.pop()!
        if (retainedAll.has(cur) || !doc.nodes[cur]) continue
        retainedAll.add(cur)
        const curNode = doc.nodes[cur]
        collectRefs(curNode, queue)
        for (const child of curNode.children) stack.push(child)
      }
    }
  }
  const owners = new Set([...[...oldLocals].filter(id => !retainedAll.has(id)), ...Object.values(map)])
  for (const [id, n] of Object.entries(doc.nodes))
    if (n.instanceOrigin && owners.has(n.instanceOrigin.owner)) delete doc.nodes[id]
  const deletedLocals = new Set([...removedLocals].filter(id => !retainedAll.has(id)))
  if (deletedLocals.size) {
    for (const local of deletedLocals) delete doc.nodes[local]
    for (const page of doc.pages) page.children = page.children.filter((id) => !deletedLocals.has(id))
    for (const node of Object.values(doc.nodes))
      if (node.children.some((id) => deletedLocals.has(id)))
        node.children = node.children.filter((id) => !deletedLocals.has(id))
  }
  const topRetainedRoots = [...retainedRoots].filter(rootId => {
    for (const other of retainedAll)
      if (other !== rootId && doc.nodes[other]?.children.includes(rootId)) return false
    return true
  })
  if (topRetainedRoots.length) {
    const retainedSet = new Set(topRetainedRoots)
    for (const page of doc.pages) page.children = page.children.filter(id => !retainedSet.has(id))
    for (const node of Object.values(doc.nodes))
      if (!retainedAll.has(node.id) && node.children.some(id => retainedSet.has(id)))
        node.children = node.children.filter(id => !retainedSet.has(id))
  }
  for (const [id, source] of authored) {
    if (externalOwnerSourceIds.has(id)) continue
    const n = structuredClone(source)
    remapReferences(n, nodeIds, p.document, 'source')
    n.id = map[id]
    n.children = n.children
      .filter((id) => !p.document.nodes[id].instanceOrigin)
      .map((id) => map[id])
    // Stable template keys are source identities, independent of local UUIDs.
    n.componentKey = doc.nodes[n.id]?.componentKey ?? n.componentKey ?? id
    remapDesignDependencies(n, resources)
    doc.nodes[n.id] = n
  }
  // Library updates may rename or remove variant axes. Reconcile authored
  // instance bindings atomically so a rejected Rust validation never leaves
  // the whole release un-installable.
  if (previousAxes.size) {
    const migrations = new Map<string, VariantAxisMigration>()
    for (const [local, oldKeys] of previousAxes) {
      const nextKeys = Object.keys(doc.nodes[local]?.component?.variants ?? {})
      const oldSet = new Set(oldKeys), nextSet = new Set(nextKeys)
      const renames = new Map<string, string>()
      const removed = new Set<string>()
      const unmatchedOld = oldKeys.filter(key => !nextSet.has(key))
      const unmatchedNew = nextKeys.filter(key => !oldSet.has(key))
      if (unmatchedOld.length && unmatchedOld.length === unmatchedNew.length)
        unmatchedOld.forEach((key, index) => renames.set(key, unmatchedNew[index]))
      else for (const key of unmatchedOld) removed.add(key)
      if (renames.size || removed.size)
        migrations.set(local, { renames, removed, validAxes: nextSet })
    }
    migrateVariantAxisBindings(doc, migrations)
  }
  // Copy only provenance for installed authored nodes, remapped to their
  // stable local identities. Document-level foreign containers are not merged.
  for (const key of ['nodeMetadata','textSourceLayouts']) {
    const source = incomingSystem?.sketchContainers?.[key] as Record<string,unknown> | undefined
    const previous = s.sketchContainers?.[key] as Record<string,unknown> | undefined
    if (!source && !previous) continue
    const next = {...previous}
    const native = new Map<string,string>()
    // Unlink can leave a master in the document with its original native ID.
    // Reintroducing it with the next release needs a different *local* ID.
    // Keep originalMaster, originalVariantSet and their remote IDs intact.
    const wireIds = new Set<string>(), symbols = new Set<string>()
    if (key === 'nodeMetadata') for (const n of Object.values(doc.nodes)) {
      if (owners.has(n.id) || n.instanceOrigin) continue
      const stored = (previous?.[n.id] as SketchNodeMetadata | undefined)?.bindings
      wireIds.add((stored?.sketchInstalledWireID || n.id).toUpperCase())
      if (n.component) symbols.add((stored?.symbolID || n.id).toUpperCase())
    }
    for (const id of Object.values(old?.nodeMap || {})) {
      if (retainedAll.has(id)) {
        if (key === 'nodeMetadata' && next[id]) {
          const meta = structuredClone(next[id]) as SketchNodeMetadata
          if (meta.bindings) {
            for (const field of ['sketchForeignLibraryID','sketchForeignSymbolRaw','sketchForeignVariantSetRaw','sketchInstalledWireID','sketchLibrarySource'])
              delete meta.bindings[field]
            if (!Object.keys(meta.bindings).length) delete meta.bindings
          }
          if (Object.keys(meta).length) next[id] = meta
          else delete next[id]
        }
        continue
      }
      delete next[id]
    }
    for (const [id] of authored) if (!externalOwnerSourceIds.has(id) && source?.[id] !== undefined) {
      const value = structuredClone(source[id])
      if (key==='nodeMetadata') {
        const fields = (value as SketchNodeMetadata).bindings
        if (fields?.sketchInactiveVariantSpecs) {
          // Only the member references move to local node identities. Native
          // property, value and symbol UUIDs continue to belong to the source.
          const specs = Object.entries(JSON.parse(fields.sketchInactiveVariantSpecs))
          if (specs.some(([id]) => !Object.hasOwn(map,id))) throw new Error('组件库变体引用缺失')
          fields.sketchInactiveVariantSpecs = JSON.stringify(Object.fromEntries(specs.map(([id,spec]) => [map[id],spec])))
        }
        const prior=(previous?.[map[id]] as SketchNodeMetadata | undefined)?.bindings
        if (prior?.sketchForeignLibraryID) {
          const metadata=value as SketchNodeMetadata;metadata.bindings ??= {}
          for (const k of ['sketchForeignLibraryID','sketchForeignSymbolRaw','sketchForeignVariantSetRaw']) if(prior[k]) metadata.bindings[k]=prior[k]
        }
        if(fields?.symbolID && doc.nodes[map[id]].component) {
          const preferred = prior?.symbolID || fields.symbolID
          fields.symbolID = symbols.has(preferred.toUpperCase()) ? uid().toUpperCase() : preferred
          symbols.add(fields.symbolID.toUpperCase())
        }
        if(fields?.sketchLibrarySource) {
          for (const [remote,local] of Object.entries(installedSource(fields,p,map))) {
            if(native.has(local)) throw Error('组件库图层 ID 映射不唯一')
            native.set(local,remote)
          }
        }
      }
      next[map[id]] = value
    }
    for (const [local,wire] of native) {
      const entry = (next[local] ??= {}) as SketchNodeMetadata
      const prior = (previous?.[local] as SketchNodeMetadata | undefined)?.bindings?.sketchInstalledWireID
      const preferred = prior || wire
      const chosen = wireIds.has(preferred.toUpperCase()) ? local.toUpperCase() : preferred
      ;(entry.bindings ??= {}).sketchInstalledWireID=chosen
      wireIds.add(chosen.toUpperCase())
    }
    ;(s.sketchContainers ??= {})[key] = next
  }
  for (const id of Object.values(old?.nodeMap || {})) if (!retainedAll.has(id) && s.fontSources) delete s.fontSources[id]
  for (const [id] of authored) if (incomingSystem?.fontSources?.[id]) (s.fontSources ??= {})[map[id]] = structuredClone(incomingSystem.fontSources[id])
  for (const [id, font] of Object.entries(p.document.fonts || {})) {
    if (doc.fonts?.[id] && doc.fonts[id].data !== font.data) throw new Error('组件库字体标识冲突')
    doc.fonts = { ...doc.fonts, [id]: font }
  }
  const roots = p.document.pages.flatMap((page) => page.children).filter(id => !externalOwnerSourceIds.has(id)).map((id) => map[id])
  const oldRoots = new Set(old?.componentIds || [])
  for (const page of doc.pages) page.children = page.children.filter((id) => !oldRoots.has(id))
  let page = doc.pages.find((page) => page.id === old?.pageId)
  if (!page) {
    page = { id: uid(), name: `组件库 · ${p.name}`, background: '#ffffff', children: [] }
    doc.pages.push(page)
    if (!roots.length || roots.some(id=>sketchMetadata(doc)[id]?.bindings?.sketchForeignLibraryID)) {
      const fields=s.sketchContainers ??= {}
      fields.sketchAuxiliaryPages={...fields.sketchAuxiliaryPages as Record<string,string>,[page.id]:page.name}
    }
  }
  for (const candidate of doc.pages) {
    if (candidate.id === page.id) continue
    candidate.children = candidate.children.filter(id => !roots.includes(id))
  }
  page.children.push(...roots)
  if (topRetainedRoots.length) {
    const metadata = sketchMetadata(doc)
    for (const id of retainedAll) {
      const node = doc.nodes[id]
      const entry = metadata[id]
      for (const field of ['sketchForeignLibraryID','sketchForeignSymbolRaw','sketchForeignVariantSetRaw','sketchInstalledWireID','sketchLibrarySource']) {
        if (node?.bindings && Object.hasOwn(node.bindings, field)) delete node.bindings[field]
        if (entry?.bindings && Object.hasOwn(entry.bindings, field)) delete entry.bindings[field]
      }
      if (node?.bindings && !Object.keys(node.bindings).length) delete node.bindings
      if (entry?.bindings && !Object.keys(entry.bindings).length) delete entry.bindings
      if (entry && !Object.keys(entry).length) delete metadata[id]
    }
    const reserved = new Set<string>([page.id])
    for (const lib of Object.values(s.libraries)) if (lib.pageId) reserved.add(lib.pageId)
    const auxiliary = s.sketchContainers?.sketchAuxiliaryPages
    if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary))
      for (const id of Object.keys(auxiliary)) reserved.add(id)
    const figDoc = s.sketchContainers?.figDocument as { internalPages?: string[] } | undefined
    if (Array.isArray(figDoc?.internalPages)) for (const id of figDoc.internalPages) reserved.add(id)
    const english = interfacePreference.getSnapshot().locale === 'en'
    let localPage = findComponentPage(doc, reserved)
    if (!localPage) {
      localPage = { id: uid(), name: english ? 'Components' : '组件', background: '#ffffff', children: [] }
      doc.pages.push(localPage)
    }
    const placedRoots: string[] = []
    for (const retainedRootId of topRetainedRoots) {
      const retainedNode = doc.nodes[retainedRootId]
      if (retainedNode?.component && Object.keys(retainedNode.component.variants ?? {}).length && !variantOwnerOf(doc, retainedRootId)) {
        const wrapper = node('section', retainedNode.transform[4], retainedNode.transform[5], retainedNode.width, retainedNode.height)
        wrapper.name = retainedNode.name.split('/')[0] || (english ? 'Component set' : '组件集')
        wrapper.fills = []
        wrapper.componentSet = true
        wrapper.children = [retainedRootId]
        wrapper.componentSetProperties = retainedNode.componentSetProperties
        retainedNode.transform = [1, 0, 0, 1, 0, 0]
        doc.nodes[wrapper.id] = wrapper
        placedRoots.push(wrapper.id)
      } else placedRoots.push(retainedRootId)
    }
    for (const rootId of placedRoots)
      if (!localPage.children.includes(rootId)) localPage.children.push(rootId)
  }
  if (hasLocalVariableModes(p.document)) doc.schemaVersion = Math.max(doc.schemaVersion, 6) as 6 | 7 | 8 | 9 | 10
  s.libraries[p.id] = {
    name: p.name,
    version: p.version,
    digest: p.digest,
    componentIds: roots,
    nodeMap: map,
    pageId: page.id,
  }
}
