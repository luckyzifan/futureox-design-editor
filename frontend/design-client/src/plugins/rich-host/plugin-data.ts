import type { DesignDocument } from '../../model'
import { validateFdCompatibility } from '../../fd-extensions'
import type { AutomationExtension } from '../../automation'
import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'

/** Inert FD extension. Plugin strings ride the document and undo with the edit that wrote them. */
export const PLUGIN_DATA_NAMESPACE = 'design.futureox/plugin-data'

type Bucket = Record<string, string>
type ByPlugin = Record<string, Bucket>
type ByTarget = Record<string, ByPlugin>
type SharedGroup = { nodes?: Record<string, Bucket>; pages?: Record<string, Bucket>; root?: Bucket }

/** Relaunch descriptions are per plugin and per command, like Figma's node buttons. */
type RelaunchBucket = Record<string, string>
type RelaunchTarget = Record<string, Record<string, RelaunchBucket>>
type RelaunchStore = { nodes?: RelaunchTarget; pages?: RelaunchTarget; root?: Record<string, RelaunchBucket> }

export type FigmaLayoutGridColor = { r: number; g: number; b: number; a: number }
export type StoredFigmaLayoutGrid = {
  pattern: 'GRID' | 'COLUMNS' | 'ROWS'
  sectionSize: number
  visible?: boolean
  color?: FigmaLayoutGridColor
  alignment?: 'MIN' | 'MAX' | 'CENTER' | 'STRETCH'
  gutterSize?: number
  offset?: number
  count?: number
}
export type StoredGridStyle = {
  name: string
  description?: string
  hiddenFromPublishing?: boolean
  layoutGrids: StoredFigmaLayoutGrid[]
}
export type StoredTextStyleMeta = {
  fontSize?: number
  textDecoration?: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH'
}

export type PluginDataStore = {
  nodes?: ByTarget
  pages?: ByTarget
  paintStyles?: ByTarget
  root?: ByPlugin
  shared?: Record<string, SharedGroup>
  relaunch?: RelaunchStore
  gridStyles?: Record<string, StoredGridStyle>
  nodeGridStyles?: Record<string, string>
  styleDescriptions?: Record<string, string>
  textStyleMeta?: Record<string, StoredTextStyleMeta>
  counterAxisSpacingLinks?: Record<string, true>
  pageExportSettings?: Record<string, unknown[]>
  layoutGridBindings?: Record<string, Record<string, string>>
}

export type PluginDataScope = 'node' | 'page' | 'root' | 'paintStyle'

export type NodeRelaunchAction = {
  pluginId: string
  command: string
  description: string
}

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

function dataKey(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value || value.length > PLUGIN_LIMITS.pluginDataKeyChars || /[\u0000-\u001f]/.test(value) || UNSAFE.has(value))
    throw new PluginApiError('invalid_value', `${label} must be 1–${PLUGIN_LIMITS.pluginDataKeyChars} characters`)
  return value
}

function namespaceKey(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > PLUGIN_LIMITS.pluginDataKeyChars || /[\u0000-\u001f]/.test(value) || UNSAFE.has(value))
    throw new PluginApiError('invalid_value', 'shared plugin data namespace must be 1–100 characters')
  return value
}

function readPluginDataView(document: DesignDocument): PluginDataStore {
  const raw = document.fdCompatibility?.extensions?.[PLUGIN_DATA_NAMESPACE]
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as PluginDataStore
}

export function readPluginData(document: DesignDocument): PluginDataStore {
  return structuredClone(readPluginDataView(document))
}

/** Collects persisted relaunch shortcuts attached to a node (across all plugins) for Inspector UI. */
export function nodeRelaunchActions(document: DesignDocument, nodeId: string): NodeRelaunchAction[] {
  const store = readPluginDataView(document)
  const byPlugin = store.relaunch?.nodes?.[nodeId]
  if (!byPlugin) return []
  const actions: NodeRelaunchAction[] = []
  for (const [pluginId, commands] of Object.entries(byPlugin)) {
    if (!commands || typeof commands !== 'object') continue
    for (const [command, description] of Object.entries(commands)) {
      actions.push({ pluginId, command, description: typeof description === 'string' ? description : '' })
    }
  }
  return actions
}

/** Collects persisted relaunch shortcuts attached to a page or document root for Page Inspector UI. */
export function pageRelaunchActions(document: DesignDocument, pageId: string): NodeRelaunchAction[] {
  const store = readPluginDataView(document)
  const actions: NodeRelaunchAction[] = []
  const seen = new Set<string>()
  const collect = (byPlugin?: Record<string, RelaunchBucket>) => {
    if (!byPlugin) return
    for (const [pluginId, commands] of Object.entries(byPlugin)) {
      if (!commands || typeof commands !== 'object') continue
      for (const [command, description] of Object.entries(commands)) {
        const key = `${pluginId}\0${command}`
        if (seen.has(key)) continue
        seen.add(key)
        actions.push({ pluginId, command, description: typeof description === 'string' ? description : '' })
      }
    }
  }
  collect(store.relaunch?.pages?.[pageId])
  collect(store.relaunch?.root)
  return actions
}

function bucket(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string): Bucket {
  if (scope === 'root') return store.root?.[pluginId] ?? {}
  const table = scope === 'paintStyle' ? store.paintStyles : scope === 'page' ? store.pages : store.nodes
  return table?.[id]?.[pluginId] ?? {}
}

function sharedBucket(store: PluginDataStore, scope: PluginDataScope, id: string, namespace: string): Bucket {
  const group = store.shared?.[namespace]
  if (!group) return {}
  if (scope === 'root') return group.root ?? {}
  return (scope === 'page' ? group.pages : group.nodes)?.[id] ?? {}
}

export function pluginDataGet(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string, key: unknown): string {
  return bucket(store, scope, id, pluginId)[dataKey(key, 'plugin data key')] ?? ''
}

export function pluginDataKeys(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string): string[] {
  return Object.keys(bucket(store, scope, id, pluginId))
}

export function sharedPluginDataGet(store: PluginDataStore, scope: PluginDataScope, id: string, namespace: unknown, key: unknown): string {
  return sharedBucket(store, scope, id, namespaceKey(namespace))[dataKey(key, 'shared plugin data key')] ?? ''
}

export function sharedPluginDataKeys(store: PluginDataStore, scope: PluginDataScope, id: string, namespace: unknown): string[] {
  return Object.keys(sharedBucket(store, scope, id, namespaceKey(namespace)))
}

function relaunchBucket(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string): RelaunchBucket {
  const group = store.relaunch
  if (!group) return {}
  if (scope === 'root') return group.root?.[pluginId] ?? {}
  return (scope === 'page' ? group.pages : group.nodes)?.[id]?.[pluginId] ?? {}
}

/** Figma exposes relaunch descriptions as a command → description map on nodes and pages. */
export function relaunchDataGet(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string): RelaunchBucket {
  return { ...relaunchBucket(store, scope, id, pluginId) }
}

function relaunchValue(value: unknown): RelaunchBucket {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PluginApiError('invalid_value', 'setRelaunchData expects an object of command descriptions')
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > 20) throw new PluginApiError('plugin_limit', 'setRelaunchData accepts at most 20 commands')
  const next: RelaunchBucket = {}
  for (const [command, description] of entries) {
    dataKey(command, 'relaunch command')
    if (command.length > 80) throw new PluginApiError('invalid_value', 'relaunch commands are at most 80 characters')
    if (typeof description !== 'string')
      throw new PluginApiError('invalid_value', 'relaunch descriptions must be strings')
    if (description.length > 1000)
      throw new PluginApiError('invalid_value', 'relaunch descriptions are at most 1000 characters')
    next[command] = description
  }
  return next
}

export function relaunchDataSet(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string, value: unknown) {
  const bucket = relaunchValue(value)
  const group = store.relaunch ? structuredClone(store.relaunch) : {}
  if (scope === 'root') {
    const root = { ...group.root }
    if (Object.keys(bucket).length) root[pluginId] = bucket
    else delete root[pluginId]
    group.root = Object.keys(root).length ? root : undefined
  } else {
    const field = scope === 'page' ? 'pages' : 'nodes'
    const table = { ...group[field] }
    const target = { ...table[id] }
    if (Object.keys(bucket).length) target[pluginId] = bucket
    else delete target[pluginId]
    if (Object.keys(target).length) table[id] = target
    else delete table[id]
    group[field] = Object.keys(table).length ? table : undefined
  }
  store.relaunch = group.nodes || group.pages || group.root ? group : undefined
}

export function styleDescriptionGet(store: PluginDataStore, styleId: string): string {
  return store.styleDescriptions?.[styleId] ?? ''
}

export function styleDescriptionSet(store: PluginDataStore, styleId: string, description: string) {
  const next = { ...(store.styleDescriptions ?? {}) }
  if (description) next[styleId] = description
  else delete next[styleId]
  store.styleDescriptions = Object.keys(next).length ? next : undefined
}

export function styleDescriptionDelete(store: PluginDataStore, styleId: string) {
  if (!store.styleDescriptions?.[styleId]) return
  const next = { ...store.styleDescriptions }
  delete next[styleId]
  store.styleDescriptions = Object.keys(next).length ? next : undefined
}

export function gridStyleList(store: PluginDataStore): Array<{ id: string } & StoredGridStyle> {
  return Object.entries(store.gridStyles ?? {}).map(([id, entry]) => ({ id, ...structuredClone(entry) }))
}

export function gridStyleGet(store: PluginDataStore, id: string): ({ id: string } & StoredGridStyle) | null {
  const entry = store.gridStyles?.[id]
  return entry ? { id, ...structuredClone(entry) } : null
}

export function gridStyleCreate(store: PluginDataStore, id: string, entry: StoredGridStyle) {
  const styles = { ...(store.gridStyles ?? {}) }
  if (!Object.prototype.hasOwnProperty.call(styles, id) && Object.keys(styles).length >= PLUGIN_LIMITS.gridStyles) {
    throw new PluginApiError('plugin_limit', `At most ${PLUGIN_LIMITS.gridStyles} grid styles are supported`)
  }
  styles[id] = structuredClone(entry)
  store.gridStyles = styles
}

export function gridStyleUpdate(store: PluginDataStore, id: string, patch: Partial<StoredGridStyle>) {
  const existing = store.gridStyles?.[id]
  if (!existing) throw new PluginApiError('not_found', 'Grid style does not exist')
  store.gridStyles = {
    ...store.gridStyles,
    [id]: {
      name: patch.name !== undefined ? patch.name : existing.name,
      ...(patch.description !== undefined ? (patch.description ? { description: patch.description } : {}) : existing.description ? { description: existing.description } : {}),
      ...(patch.hiddenFromPublishing !== undefined ? (patch.hiddenFromPublishing ? { hiddenFromPublishing: true } : {}) : existing.hiddenFromPublishing ? { hiddenFromPublishing: true } : {}),
      layoutGrids: patch.layoutGrids !== undefined ? structuredClone(patch.layoutGrids) : structuredClone(existing.layoutGrids),
    },
  }
}

export function gridStyleDelete(store: PluginDataStore, id: string) {
  if (!store.gridStyles?.[id]) throw new PluginApiError('not_found', 'Grid style does not exist')
  const styles = { ...store.gridStyles }
  delete styles[id]
  store.gridStyles = Object.keys(styles).length ? styles : undefined
  if (store.nodeGridStyles) {
    const next = Object.fromEntries(Object.entries(store.nodeGridStyles).filter(([, styleId]) => styleId !== id))
    store.nodeGridStyles = Object.keys(next).length ? next : undefined
  }
}

export function nodeGridStyleGet(store: PluginDataStore, nodeId: string): string | null {
  const styleId = store.nodeGridStyles?.[nodeId]
  return styleId && store.gridStyles?.[styleId] ? styleId : null
}

export function nodeGridStyleSet(store: PluginDataStore, nodeId: string, styleId: string | null) {
  const next = { ...(store.nodeGridStyles ?? {}) }
  if (!styleId) {
    delete next[nodeId]
  } else {
    if (!store.gridStyles?.[styleId]) throw new PluginApiError('not_found', 'Grid style does not exist')
    next[nodeId] = styleId
  }
  store.nodeGridStyles = Object.keys(next).length ? next : undefined
}

export function counterAxisSpacingLinked(store: PluginDataStore, nodeId: string): boolean {
  return store.counterAxisSpacingLinks?.[nodeId] === true
}

export function setCounterAxisSpacingLinked(store: PluginDataStore, nodeId: string, linked: boolean) {
  const next = { ...(store.counterAxisSpacingLinks ?? {}) }
  if (linked) next[nodeId] = true
  else delete next[nodeId]
  store.counterAxisSpacingLinks = Object.keys(next).length ? next : undefined
}

export function textStyleMetaGet(store: PluginDataStore, styleId: string): StoredTextStyleMeta | undefined {
  return store.textStyleMeta?.[styleId]
}

export function textStyleMetaSet(store: PluginDataStore, styleId: string, patch: StoredTextStyleMeta) {
  const next = { ...(store.textStyleMeta ?? {}) }
  const merged: StoredTextStyleMeta = { ...(next[styleId] ?? {}), ...patch }
  if (merged.fontSize === undefined && merged.textDecoration === undefined) delete next[styleId]
  else next[styleId] = merged
  store.textStyleMeta = Object.keys(next).length ? next : undefined
}

export function textStyleMetaDelete(store: PluginDataStore, styleId: string) {
  if (!store.textStyleMeta?.[styleId]) return
  const next = { ...store.textStyleMeta }
  delete next[styleId]
  store.textStyleMeta = Object.keys(next).length ? next : undefined
}

function writeBucket(current: Bucket, key: string, value: string): Bucket | undefined {
  const next = { ...current }
  if (value === '') delete next[key]
  else {
    if (!Object.prototype.hasOwnProperty.call(next, key) && Object.keys(next).length >= PLUGIN_LIMITS.pluginDataKeys)
      throw new PluginApiError('plugin_limit', `A node accepts at most ${PLUGIN_LIMITS.pluginDataKeys} plugin data keys`)
    if (value.length > PLUGIN_LIMITS.pluginDataValueChars)
      throw new PluginApiError('invalid_value', `Plugin data values must be at most ${PLUGIN_LIMITS.pluginDataValueChars} characters`)
    next[key] = value
  }
  return Object.keys(next).length ? next : undefined
}

function putPlugin(table: ByTarget, id: string, pluginId: string, key: string, value: string): ByTarget {
  const next = { ...table, [id]: { ...table[id] } }
  const written = writeBucket(next[id][pluginId] ?? {}, key, value)
  if (written) next[id][pluginId] = written
  else delete next[id][pluginId]
  if (!Object.keys(next[id]).length) delete next[id]
  return next
}

export function pluginDataSet(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string, key: unknown, value: unknown) {
  if (typeof value !== 'string') throw new PluginApiError('invalid_value', 'Plugin data values must be strings')
  const name = dataKey(key, 'plugin data key')
  if (!pluginId || pluginId.length > 128 || /[\u0000-\u001f]/.test(pluginId) || UNSAFE.has(pluginId))
    throw new PluginApiError('invalid_value', 'plugin id must be 1–128 characters')
  const plugin = pluginId
  if (scope === 'root') {
    const root = { ...store.root }
    const written = writeBucket(root[plugin] ?? {}, name, value)
    if (written) root[plugin] = written
    else delete root[plugin]
    store.root = Object.keys(root).length ? root : undefined
    return
  }
  const field = scope === 'paintStyle' ? 'paintStyles' : scope === 'page' ? 'pages' : 'nodes'
  const table = putPlugin(store[field] ?? {}, id, plugin, name, value)
  store[field] = Object.keys(table).length ? table : undefined
}

export function sharedPluginDataSet(store: PluginDataStore, scope: PluginDataScope, id: string, namespace: unknown, key: unknown, value: unknown) {
  if (typeof value !== 'string') throw new PluginApiError('invalid_value', 'Plugin data values must be strings')
  const space = namespaceKey(namespace)
  const name = dataKey(key, 'shared plugin data key')
  const shared = { ...store.shared }
  const group: SharedGroup = { ...shared[space] }
  if (scope === 'root') {
    const written = writeBucket(group.root ?? {}, name, value)
    if (written) group.root = written
    else delete group.root
  } else {
    const field = scope === 'page' ? 'pages' : 'nodes'
    const table = { ...group[field] }
    const written = writeBucket(table[id] ?? {}, name, value)
    if (written) table[id] = written
    else delete table[id]
    if (Object.keys(table).length) group[field] = table
    else delete group[field]
  }
  if (group.nodes || group.pages || group.root) shared[space] = group
  else delete shared[space]
  store.shared = Object.keys(shared).length ? shared : undefined
}

export function pluginDataEmpty(store: PluginDataStore) {
  return (
    !store.nodes &&
    !store.pages &&
    !store.paintStyles &&
    !store.root &&
    !store.shared &&
    !store.relaunch &&
    !store.gridStyles &&
    !store.nodeGridStyles &&
    !store.styleDescriptions &&
    !store.textStyleMeta &&
    !store.counterAxisSpacingLinks &&
    !store.pageExportSettings &&
    !store.layoutGridBindings
  )
}

function dropMissing(document: DesignDocument, store: PluginDataStore): PluginDataStore {
  const pages = new Set(document.pages.map(page => page.id))
  const next: PluginDataStore = {}
  if (store.nodes) {
    const nodes = Object.fromEntries(Object.entries(store.nodes).filter(([id]) => document.nodes[id]))
    if (Object.keys(nodes).length) next.nodes = nodes
  }
  if (store.pages) {
    const kept = Object.fromEntries(Object.entries(store.pages).filter(([id]) => pages.has(id)))
    if (Object.keys(kept).length) next.pages = kept
  }
  if (store.pageExportSettings) {
    const kept = Object.fromEntries(Object.entries(store.pageExportSettings)
      .filter(([id, value]) => pages.has(id) && Array.isArray(value)))
    if (Object.keys(kept).length) next.pageExportSettings = kept
  }
  if (store.paintStyles) {
    const styles = document.designSystem?.styles ?? {}
    const kept = Object.fromEntries(Object.entries(store.paintStyles)
      .filter(([id]) => Object.hasOwn(styles, id) && styles[id].kind === 'paint'))
    if (Object.keys(kept).length) next.paintStyles = kept
  }
  if (store.root && Object.keys(store.root).length) next.root = store.root
  if (store.relaunch) {
    const relaunch: RelaunchStore = {}
    if (store.relaunch.nodes) {
      const nodes = Object.fromEntries(Object.entries(store.relaunch.nodes).filter(([id]) => document.nodes[id]))
      if (Object.keys(nodes).length) relaunch.nodes = nodes
    }
    if (store.relaunch.pages) {
      const pagesTable = Object.fromEntries(Object.entries(store.relaunch.pages).filter(([id]) => pages.has(id)))
      if (Object.keys(pagesTable).length) relaunch.pages = pagesTable
    }
    if (store.relaunch.root && Object.keys(store.relaunch.root).length) relaunch.root = store.relaunch.root
    if (relaunch.nodes || relaunch.pages || relaunch.root) next.relaunch = relaunch
  }
  if (store.shared) {
    const shared: NonNullable<PluginDataStore['shared']> = {}
    for (const [space, group] of Object.entries(store.shared)) {
      const kept: SharedGroup = {}
      if (group.nodes) {
        const nodes = Object.fromEntries(Object.entries(group.nodes).filter(([id]) => document.nodes[id]))
        if (Object.keys(nodes).length) kept.nodes = nodes
      }
      if (group.pages) {
        const pageBuckets = Object.fromEntries(Object.entries(group.pages).filter(([id]) => pages.has(id)))
        if (Object.keys(pageBuckets).length) kept.pages = pageBuckets
      }
      if (group.root && Object.keys(group.root).length) kept.root = group.root
      if (kept.nodes || kept.pages || kept.root) shared[space] = kept
    }
    if (Object.keys(shared).length) next.shared = shared
  }
  if (store.gridStyles && Object.keys(store.gridStyles).length) {
    next.gridStyles = store.gridStyles
  }
  if (store.layoutGridBindings) {
    const kept = Object.fromEntries(Object.entries(store.layoutGridBindings)
      .filter(([id, bindings]) => document.nodes[id] && bindings && typeof bindings === 'object' && Object.keys(bindings).length))
    if (Object.keys(kept).length) next.layoutGridBindings = kept
  }
  if (store.nodeGridStyles && next.gridStyles) {
    const kept = Object.fromEntries(
      Object.entries(store.nodeGridStyles).filter(([nodeId, styleId]) => document.nodes[nodeId] && next.gridStyles?.[styleId]),
    )
    if (Object.keys(kept).length) next.nodeGridStyles = kept
  }
  if (store.styleDescriptions) {
    const styles = document.designSystem?.styles ?? {}
    const kept = Object.fromEntries(
      Object.entries(store.styleDescriptions).filter(([styleId, description]) =>
        Object.hasOwn(styles, styleId) && typeof description === 'string' && description.length > 0 && description.length <= 1000),
    )
    if (Object.keys(kept).length) next.styleDescriptions = kept
  }
  if (store.textStyleMeta) {
    const styles = document.designSystem?.styles ?? {}
    const kept = Object.fromEntries(
      Object.entries(store.textStyleMeta).filter(([styleId]) => styles[styleId]?.kind === 'text'),
    )
    if (Object.keys(kept).length) next.textStyleMeta = kept
  }
  if (store.counterAxisSpacingLinks) {
    const kept = Object.fromEntries(Object.entries(store.counterAxisSpacingLinks).filter(([id]) => document.nodes[id]))
    if (Object.keys(kept).length) next.counterAxisSpacingLinks = kept
  }
  return next
}

export const pluginDataExtension: AutomationExtension = {
  name: 'plugin.data.replace',
  description: 'Replace the design.futureox/plugin-data document extension. Used by the local plugin host inside one Editor.change. Not an MCP Figma alias.',
  mutates: true,
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['json'],
    properties: { json: { type: 'string', minLength: 2, maxLength: 900_000 } },
  },
  execute(document, params) {
    let parsed: PluginDataStore
    try { parsed = JSON.parse(String(params.json)) as PluginDataStore }
    catch { throw new PluginApiError('invalid_value', 'Plugin data payload is not JSON') }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new PluginApiError('invalid_value', 'Plugin data payload must be an object')
    const store = dropMissing(document, parsed)
    const current = document.fdCompatibility
      ? structuredClone(document.fdCompatibility)
      : { contractVersion: 1 as const, requiredCapabilities: [] as string[], extensions: {} as Record<string, unknown> }
    if (pluginDataEmpty(store)) delete current.extensions[PLUGIN_DATA_NAMESPACE]
    else current.extensions[PLUGIN_DATA_NAMESPACE] = store
    document.fdCompatibility = current.requiredCapabilities.length || Object.keys(current.extensions).length ? current : null
    validateFdCompatibility(document.fdCompatibility)
    return { namespace: PLUGIN_DATA_NAMESPACE }
  },
}

/** Mode aliases recorded while a plugin batch renames collection modes, so a
 * later queued `variable.setValue` still targets the renamed mode. */
export type VariableModeAliases = Map<string, Map<string, string>>

export function resolveVariableModeAlias(aliases: VariableModeAliases, collectionId: string, rawMode: string): string {
  const map = aliases.get(collectionId)
  if (!map) return rawMode
  let current = rawMode
  for (let hop = 0; hop < 64; hop++) {
    const next = map.get(current)
    if (!next || next === current) break
    current = next
  }
  return current
}

export function recordVariableModeAlias(aliases: VariableModeAliases, collectionId: string, oldMode: string, newMode: string) {
  let map = aliases.get(collectionId)
  if (!map) { map = new Map(); aliases.set(collectionId, map) }
  for (const [key, value] of map) {
    if (value === oldMode) map.set(key, newMode)
  }
  map.set(oldMode, newMode)
}
