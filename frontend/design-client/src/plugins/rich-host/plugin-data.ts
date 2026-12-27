import type { DesignDocument } from '../../model'
import { validateFdCompatibility } from '../../fd-extensions'
import type { AutomationExtension } from '../../automation'
import { PluginApiError } from './errors'
import { validateLayoutGrids } from './layout-grids'
import { PLUGIN_LIMITS } from './limits'

/** Inert FD extension. Plugin strings ride the document and undo with the edit that wrote them. */
export const PLUGIN_DATA_NAMESPACE = 'design.futureox/plugin-data'

type Bucket = Record<string, string>
type ByPlugin = Record<string, Bucket>
type ByTarget = Record<string, ByPlugin>
type SharedGroup = { nodes?: Record<string, Bucket>; pages?: Record<string, Bucket>; paintStyles?: Record<string, Bucket>; root?: Bucket }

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
const UNSAFE_ID_RE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const ALLOWED_STORE_KEYS = new Set([
  'nodes', 'pages', 'paintStyles', 'root', 'shared', 'relaunch', 'gridStyles',
  'nodeGridStyles', 'styleDescriptions', 'textStyleMeta', 'counterAxisSpacingLinks',
  'pageExportSettings', 'layoutGridBindings',
])
const ALLOWED_SHARED_KEYS = new Set(['nodes', 'pages', 'paintStyles', 'root'])
const ALLOWED_RELAUNCH_KEYS = new Set(['nodes', 'pages', 'root'])
const ALLOWED_GRID_STYLE_KEYS = new Set(['name', 'description', 'hiddenFromPublishing', 'layoutGrids'])
const ALLOWED_TEXT_STYLE_META_KEYS = new Set(['fontSize', 'textDecoration'])
const TEXT_DECORATIONS = new Set(['NONE', 'UNDERLINE', 'STRIKETHROUGH'])

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function own<T>(table: Record<string, T> | undefined, key: string): T | undefined {
  return table && Object.hasOwn(table, key) ? table[key] : undefined
}

function assertSafeId(id: string, label: string, max = 128): void {
  if (typeof id !== 'string' || !id || id.length > max || UNSAFE_ID_RE.test(id) || hasLoneSurrogate(id) || UNSAFE.has(id)) {
    throw new PluginApiError('invalid_value', `Invalid ${label}`)
  }
}

function dataKey(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value || value.length > PLUGIN_LIMITS.pluginDataKeyChars || UNSAFE_ID_RE.test(value) || hasLoneSurrogate(value) || UNSAFE.has(value))
    throw new PluginApiError('invalid_value', `${label} must be 1–${PLUGIN_LIMITS.pluginDataKeyChars} characters`)
  return value
}

function namespaceKey(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > PLUGIN_LIMITS.pluginDataKeyChars || UNSAFE_ID_RE.test(value) || hasLoneSurrogate(value) || UNSAFE.has(value))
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
  const byPlugin = own(store.relaunch?.nodes, nodeId)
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
  collect(own(store.relaunch?.pages, pageId))
  collect(store.relaunch?.root)
  return actions
}

function bucket(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string): Bucket {
  if (scope === 'root') return own(store.root, pluginId) ?? {}
  const table = scope === 'paintStyle' ? store.paintStyles : scope === 'page' ? store.pages : store.nodes
  return own(own(table, id), pluginId) ?? {}
}

function sharedBucket(store: PluginDataStore, scope: PluginDataScope, id: string, namespace: string): Bucket {
  const group = own(store.shared, namespace)
  if (!group) return {}
  if (scope === 'root') return group.root ?? {}
  const table = scope === 'paintStyle' ? group.paintStyles : scope === 'page' ? group.pages : group.nodes
  return own(table, id) ?? {}
}

export function pluginDataGet(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string, key: unknown): string {
  return own(bucket(store, scope, id, pluginId), dataKey(key, 'plugin data key')) ?? ''
}

export function pluginDataKeys(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string): string[] {
  return Object.keys(bucket(store, scope, id, pluginId))
}

export function sharedPluginDataGet(store: PluginDataStore, scope: PluginDataScope, id: string, namespace: unknown, key: unknown): string {
  return own(sharedBucket(store, scope, id, namespaceKey(namespace)), dataKey(key, 'shared plugin data key')) ?? ''
}

export function sharedPluginDataKeys(store: PluginDataStore, scope: PluginDataScope, id: string, namespace: unknown): string[] {
  return Object.keys(sharedBucket(store, scope, id, namespaceKey(namespace)))
}

function relaunchBucket(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string): RelaunchBucket {
  const group = store.relaunch
  if (!group || scope === 'paintStyle') return {}
  if (scope === 'root') return own(group.root, pluginId) ?? {}
  return own(own(scope === 'page' ? group.pages : group.nodes, id), pluginId) ?? {}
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
  if (scope === 'paintStyle') {
    throw new PluginApiError('unsupported_api', 'Relaunch data is not supported on paint styles')
  }
  assertSafeId(pluginId, 'plugin id')
  const bucket = relaunchValue(value)
  const group = store.relaunch ? structuredClone(store.relaunch) : {}
  if (scope === 'root') {
    const root = { ...group.root }
    if (Object.keys(bucket).length) root[pluginId] = bucket
    else delete root[pluginId]
    group.root = Object.keys(root).length ? root : undefined
  } else {
    assertSafeId(id, 'target id')
    const field = scope === 'page' ? 'pages' : 'nodes'
    const table = { ...group[field] }
    const target = { ...own(table, id) }
    if (Object.keys(bucket).length) target[pluginId] = bucket
    else delete target[pluginId]
    if (Object.keys(target).length) table[id] = target
    else delete table[id]
    group[field] = Object.keys(table).length ? table : undefined
  }
  store.relaunch = group.nodes || group.pages || group.root ? group : undefined
}

export function styleDescriptionGet(store: PluginDataStore, styleId: string): string {
  return own(store.styleDescriptions, styleId) ?? ''
}

export function styleDescriptionSet(store: PluginDataStore, styleId: string, description: string) {
  assertSafeId(styleId, 'style id')
  if (typeof description !== 'string' || description.length > 1000) {
    throw new PluginApiError('invalid_value', 'style description must be a string of at most 1000 characters')
  }
  const next = { ...(store.styleDescriptions ?? {}) }
  if (description) next[styleId] = description
  else delete next[styleId]
  store.styleDescriptions = Object.keys(next).length ? next : undefined
}

export function styleDescriptionDelete(store: PluginDataStore, styleId: string) {
  if (!own(store.styleDescriptions, styleId)) return
  const next = { ...store.styleDescriptions }
  delete next[styleId]
  store.styleDescriptions = Object.keys(next).length ? next : undefined
}

export function gridStyleList(store: PluginDataStore): Array<{ id: string } & StoredGridStyle> {
  return Object.entries(store.gridStyles ?? {}).map(([id, entry]) => ({ id, ...structuredClone(entry) }))
}

export function gridStyleGet(store: PluginDataStore, id: string): ({ id: string } & StoredGridStyle) | null {
  const entry = own(store.gridStyles, id)
  return entry ? { id, ...structuredClone(entry) } : null
}

export function gridStyleCreate(store: PluginDataStore, id: string, entry: StoredGridStyle) {
  assertSafeId(id, 'grid style id')
  const styles = { ...(store.gridStyles ?? {}) }
  if (!Object.prototype.hasOwnProperty.call(styles, id) && Object.keys(styles).length >= PLUGIN_LIMITS.gridStyles) {
    throw new PluginApiError('plugin_limit', `At most ${PLUGIN_LIMITS.gridStyles} grid styles are supported`)
  }
  styles[id] = structuredClone(entry)
  store.gridStyles = styles
}

export function gridStyleUpdate(store: PluginDataStore, id: string, patch: Partial<StoredGridStyle>) {
  const existing = own(store.gridStyles, id)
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
  if (!own(store.gridStyles, id)) throw new PluginApiError('not_found', 'Grid style does not exist')
  const styles = { ...store.gridStyles }
  delete styles[id]
  store.gridStyles = Object.keys(styles).length ? styles : undefined
  if (store.nodeGridStyles) {
    const next = Object.fromEntries(Object.entries(store.nodeGridStyles).filter(([, styleId]) => styleId !== id))
    store.nodeGridStyles = Object.keys(next).length ? next : undefined
  }
}

export function nodeGridStyleGet(store: PluginDataStore, nodeId: string): string | null {
  const styleId = own(store.nodeGridStyles, nodeId)
  return styleId && own(store.gridStyles, styleId) ? styleId : null
}

export function nodeGridStyleSet(store: PluginDataStore, nodeId: string, styleId: string | null) {
  assertSafeId(nodeId, 'node id')
  const next = { ...(store.nodeGridStyles ?? {}) }
  if (!styleId) {
    delete next[nodeId]
  } else {
    if (!own(store.gridStyles, styleId)) throw new PluginApiError('not_found', 'Grid style does not exist')
    next[nodeId] = styleId
  }
  store.nodeGridStyles = Object.keys(next).length ? next : undefined
}

export function counterAxisSpacingLinked(store: PluginDataStore, nodeId: string): boolean {
  return own(store.counterAxisSpacingLinks, nodeId) === true
}

export function setCounterAxisSpacingLinked(store: PluginDataStore, nodeId: string, linked: boolean) {
  assertSafeId(nodeId, 'node id')
  const next = { ...(store.counterAxisSpacingLinks ?? {}) }
  if (linked) next[nodeId] = true
  else delete next[nodeId]
  store.counterAxisSpacingLinks = Object.keys(next).length ? next : undefined
}

export function textStyleMetaGet(store: PluginDataStore, styleId: string): StoredTextStyleMeta | undefined {
  return own(store.textStyleMeta, styleId)
}

function validateTextStyleMetaPatch(patch: unknown): StoredTextStyleMeta {
  if (!isPlainRecord(patch)) {
    throw new PluginApiError('invalid_value', 'text style metadata must be an object')
  }
  for (const key of Object.keys(patch)) {
    if (!ALLOWED_TEXT_STYLE_META_KEYS.has(key)) {
      throw new PluginApiError('invalid_value', `Unsupported text style metadata field ${key}`)
    }
  }
  const out: StoredTextStyleMeta = {}
  if (Object.hasOwn(patch, 'fontSize')) {
    if (patch.fontSize !== undefined) {
      if (typeof patch.fontSize !== 'number' || !Number.isFinite(patch.fontSize) || patch.fontSize <= 0 || patch.fontSize > 1e5) {
        throw new PluginApiError('invalid_value', 'text style fontSize must be a positive finite number')
      }
      out.fontSize = patch.fontSize
    } else {
      out.fontSize = undefined
    }
  }
  if (Object.hasOwn(patch, 'textDecoration')) {
    if (patch.textDecoration !== undefined) {
      if (typeof patch.textDecoration !== 'string' || !TEXT_DECORATIONS.has(patch.textDecoration)) {
        throw new PluginApiError('invalid_value', 'text style textDecoration must be NONE, UNDERLINE, or STRIKETHROUGH')
      }
      out.textDecoration = patch.textDecoration as StoredTextStyleMeta['textDecoration']
    } else {
      out.textDecoration = undefined
    }
  }
  return out
}

export function textStyleMetaSet(store: PluginDataStore, styleId: string, patch: StoredTextStyleMeta) {
  assertSafeId(styleId, 'style id')
  const validated = validateTextStyleMetaPatch(patch)
  const next = { ...(store.textStyleMeta ?? {}) }
  const merged: StoredTextStyleMeta = { ...(own(next, styleId) ?? {}), ...validated }
  if (merged.fontSize === undefined) delete merged.fontSize
  if (merged.textDecoration === undefined) delete merged.textDecoration
  if (merged.fontSize === undefined && merged.textDecoration === undefined) delete next[styleId]
  else next[styleId] = merged
  store.textStyleMeta = Object.keys(next).length ? next : undefined
}

export function textStyleMetaDelete(store: PluginDataStore, styleId: string) {
  if (!own(store.textStyleMeta, styleId)) return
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
  assertSafeId(id, 'target id')
  const next = { ...table, [id]: { ...own(table, id) } }
  const written = writeBucket(own(next[id], pluginId) ?? {}, key, value)
  if (written) next[id][pluginId] = written
  else delete next[id][pluginId]
  if (!Object.keys(next[id]).length) delete next[id]
  return next
}

export function pluginDataSet(store: PluginDataStore, scope: PluginDataScope, id: string, pluginId: string, key: unknown, value: unknown) {
  if (typeof value !== 'string') throw new PluginApiError('invalid_value', 'Plugin data values must be strings')
  const name = dataKey(key, 'plugin data key')
  assertSafeId(pluginId, 'plugin id', 128)
  const plugin = pluginId
  if (scope === 'root') {
    const root = { ...store.root }
    const written = writeBucket(own(root, plugin) ?? {}, name, value)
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
  const group: SharedGroup = { ...own(shared, space) }
  if (scope === 'root') {
    const written = writeBucket(group.root ?? {}, name, value)
    if (written) group.root = written
    else delete group.root
  } else {
    assertSafeId(id, 'target id')
    const field = scope === 'paintStyle' ? 'paintStyles' : scope === 'page' ? 'pages' : 'nodes'
    const table = { ...group[field] }
    const written = writeBucket(own(table, id) ?? {}, name, value)
    if (written) table[id] = written
    else delete table[id]
    if (Object.keys(table).length) group[field] = table
    else delete group[field]
  }
  if (group.nodes || group.pages || group.paintStyles || group.root) shared[space] = group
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
  const styles = document.designSystem?.styles ?? {}
  const next: PluginDataStore = {}
  if (store.nodes) {
    const nodes = Object.fromEntries(Object.entries(store.nodes).filter(([id]) => Object.hasOwn(document.nodes, id)))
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
    const kept = Object.fromEntries(Object.entries(store.paintStyles)
      .filter(([id]) => Object.hasOwn(styles, id) && styles[id].kind === 'paint'))
    if (Object.keys(kept).length) next.paintStyles = kept
  }
  if (store.root && Object.keys(store.root).length) next.root = store.root
  if (store.relaunch) {
    const relaunch: RelaunchStore = {}
    if (store.relaunch.nodes) {
      const nodes = Object.fromEntries(Object.entries(store.relaunch.nodes).filter(([id]) => Object.hasOwn(document.nodes, id)))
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
        const nodes = Object.fromEntries(Object.entries(group.nodes).filter(([id]) => Object.hasOwn(document.nodes, id)))
        if (Object.keys(nodes).length) kept.nodes = nodes
      }
      if (group.pages) {
        const pageBuckets = Object.fromEntries(Object.entries(group.pages).filter(([id]) => pages.has(id)))
        if (Object.keys(pageBuckets).length) kept.pages = pageBuckets
      }
      if (group.paintStyles) {
        const paintStyleBuckets = Object.fromEntries(Object.entries(group.paintStyles)
          .filter(([id]) => Object.hasOwn(styles, id) && styles[id].kind === 'paint'))
        if (Object.keys(paintStyleBuckets).length) kept.paintStyles = paintStyleBuckets
      }
      if (group.root && Object.keys(group.root).length) kept.root = group.root
      if (kept.nodes || kept.pages || kept.paintStyles || kept.root) shared[space] = kept
    }
    if (Object.keys(shared).length) next.shared = shared
  }
  if (store.gridStyles && Object.keys(store.gridStyles).length) {
    next.gridStyles = store.gridStyles
  }
  if (store.layoutGridBindings) {
    const kept = Object.fromEntries(Object.entries(store.layoutGridBindings)
      .filter(([id, bindings]) => Object.hasOwn(document.nodes, id) && bindings && typeof bindings === 'object' && Object.keys(bindings).length))
    if (Object.keys(kept).length) next.layoutGridBindings = kept
  }
  if (store.nodeGridStyles && next.gridStyles) {
    const gridStyles = next.gridStyles
    const kept = Object.fromEntries(
      Object.entries(store.nodeGridStyles).filter(([nodeId, styleId]) => Object.hasOwn(document.nodes, nodeId) && Object.hasOwn(gridStyles, styleId)),
    )
    if (Object.keys(kept).length) next.nodeGridStyles = kept
  }
  if (store.styleDescriptions) {
    const kept = Object.fromEntries(
      Object.entries(store.styleDescriptions).filter(([styleId, description]) =>
        Object.hasOwn(styles, styleId) && typeof description === 'string' && description.length > 0 && description.length <= 1000),
    )
    if (Object.keys(kept).length) next.styleDescriptions = kept
  }
  if (store.textStyleMeta) {
    const kept = Object.fromEntries(
      Object.entries(store.textStyleMeta).filter(([styleId]) => Object.hasOwn(styles, styleId) && styles[styleId].kind === 'text'),
    )
    if (Object.keys(kept).length) next.textStyleMeta = kept
  }
  if (store.counterAxisSpacingLinks) {
    const kept = Object.fromEntries(Object.entries(store.counterAxisSpacingLinks).filter(([id]) => Object.hasOwn(document.nodes, id)))
    if (Object.keys(kept).length) next.counterAxisSpacingLinks = kept
  }
  return next
}

function validateBucket(raw: unknown, label: string): Bucket {
  if (!isPlainRecord(raw)) throw new PluginApiError('invalid_value', `${label} bucket must be an object`)
  const entries = Object.entries(raw)
  if (entries.length > PLUGIN_LIMITS.pluginDataKeys)
    throw new PluginApiError('plugin_limit', `A node accepts at most ${PLUGIN_LIMITS.pluginDataKeys} plugin data keys`)
  const out: Bucket = {}
  for (const [key, value] of entries) {
    const safeKey = dataKey(key, label)
    if (typeof value !== 'string' || value.length > PLUGIN_LIMITS.pluginDataValueChars)
      throw new PluginApiError('invalid_value', `Plugin data values must be strings of at most ${PLUGIN_LIMITS.pluginDataValueChars} characters`)
    if (value !== '') out[safeKey] = value
  }
  return out
}

function validateByPlugin(raw: unknown, label: string): ByPlugin {
  if (!isPlainRecord(raw)) throw new PluginApiError('invalid_value', `${label} table must be an object`)
  const out: ByPlugin = {}
  for (const [pluginId, bucketValue] of Object.entries(raw)) {
    assertSafeId(pluginId, 'plugin id')
    const validated = validateBucket(bucketValue, label)
    if (Object.keys(validated).length) out[pluginId] = validated
  }
  return out
}

function validateByTarget(raw: unknown, label: string): ByTarget {
  if (!isPlainRecord(raw)) throw new PluginApiError('invalid_value', `${label} table must be an object`)
  const out: ByTarget = {}
  for (const [targetId, byPluginValue] of Object.entries(raw)) {
    assertSafeId(targetId, 'target id')
    const validated = validateByPlugin(byPluginValue, label)
    if (Object.keys(validated).length) out[targetId] = validated
  }
  return out
}

function validateRelaunchByPlugin(raw: unknown): Record<string, RelaunchBucket> {
  if (!isPlainRecord(raw)) throw new PluginApiError('invalid_value', 'relaunch plugin map must be an object')
  const out: Record<string, RelaunchBucket> = {}
  for (const [pluginId, bucketValue] of Object.entries(raw)) {
    assertSafeId(pluginId, 'plugin id')
    const validated = relaunchValue(bucketValue)
    if (Object.keys(validated).length) out[pluginId] = validated
  }
  return out
}

function validateRelaunchTarget(raw: unknown): RelaunchTarget {
  if (!isPlainRecord(raw)) throw new PluginApiError('invalid_value', 'relaunch target map must be an object')
  const out: RelaunchTarget = {}
  for (const [targetId, byPluginValue] of Object.entries(raw)) {
    assertSafeId(targetId, 'target id')
    const validated = validateRelaunchByPlugin(byPluginValue)
    if (Object.keys(validated).length) out[targetId] = validated
  }
  return out
}

function validateStoredGridStyle(raw: unknown): StoredGridStyle {
  if (!isPlainRecord(raw)) throw new PluginApiError('invalid_value', 'grid style entry must be an object')
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_GRID_STYLE_KEYS.has(key)) {
      throw new PluginApiError('invalid_value', `Unsupported grid style field ${key}`)
    }
  }
  if (typeof raw.name !== 'string' || raw.name.length > 200 || UNSAFE_ID_RE.test(raw.name) || hasLoneSurrogate(raw.name)) {
    throw new PluginApiError('invalid_value', 'grid style name must be a string of at most 200 characters')
  }
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 1000)) {
    throw new PluginApiError('invalid_value', 'grid style description must be a string of at most 1000 characters')
  }
  if (raw.hiddenFromPublishing !== undefined && typeof raw.hiddenFromPublishing !== 'boolean') {
    throw new PluginApiError('invalid_value', 'grid style hiddenFromPublishing must be a boolean')
  }
  const layoutGrids = validateLayoutGrids(raw.layoutGrids)
  return {
    name: raw.name,
    ...(raw.description ? { description: raw.description } : {}),
    ...(raw.hiddenFromPublishing ? { hiddenFromPublishing: true } : {}),
    layoutGrids,
  }
}

function validatePluginDataStore(raw: Record<string, unknown>): PluginDataStore {
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_STORE_KEYS.has(key)) {
      throw new PluginApiError('invalid_value', `Unsupported plugin data field ${key}`)
    }
  }
  const next: PluginDataStore = {}
  if (raw.nodes !== undefined) {
    const nodes = validateByTarget(raw.nodes, 'plugin data key')
    if (Object.keys(nodes).length) next.nodes = nodes
  }
  if (raw.pages !== undefined) {
    const pages = validateByTarget(raw.pages, 'plugin data key')
    if (Object.keys(pages).length) next.pages = pages
  }
  if (raw.paintStyles !== undefined) {
    const paintStyles = validateByTarget(raw.paintStyles, 'plugin data key')
    if (Object.keys(paintStyles).length) next.paintStyles = paintStyles
  }
  if (raw.root !== undefined) {
    const root = validateByPlugin(raw.root, 'plugin data key')
    if (Object.keys(root).length) next.root = root
  }
  if (raw.shared !== undefined) {
    if (!isPlainRecord(raw.shared)) throw new PluginApiError('invalid_value', 'shared plugin data must be an object')
    const shared: Record<string, SharedGroup> = {}
    for (const [space, groupRaw] of Object.entries(raw.shared)) {
      const safeSpace = namespaceKey(space)
      if (!isPlainRecord(groupRaw)) throw new PluginApiError('invalid_value', 'shared plugin data group must be an object')
      for (const key of Object.keys(groupRaw)) {
        if (!ALLOWED_SHARED_KEYS.has(key)) throw new PluginApiError('invalid_value', `Unsupported shared plugin data field ${key}`)
      }
      const group: SharedGroup = {}
      for (const field of ['nodes', 'pages', 'paintStyles'] as const) {
        if (groupRaw[field] === undefined) continue
        if (!isPlainRecord(groupRaw[field])) throw new PluginApiError('invalid_value', `shared.${field} must be an object`)
        const table: Record<string, Bucket> = {}
        for (const [targetId, bucketValue] of Object.entries(groupRaw[field] as Record<string, unknown>)) {
          assertSafeId(targetId, 'target id')
          const validated = validateBucket(bucketValue, 'shared plugin data key')
          if (Object.keys(validated).length) table[targetId] = validated
        }
        if (Object.keys(table).length) group[field] = table
      }
      if (groupRaw.root !== undefined) {
        const root = validateBucket(groupRaw.root, 'shared plugin data key')
        if (Object.keys(root).length) group.root = root
      }
      if (group.nodes || group.pages || group.paintStyles || group.root) shared[safeSpace] = group
    }
    if (Object.keys(shared).length) next.shared = shared
  }
  if (raw.relaunch !== undefined) {
    if (!isPlainRecord(raw.relaunch)) throw new PluginApiError('invalid_value', 'relaunch data must be an object')
    for (const key of Object.keys(raw.relaunch)) {
      if (!ALLOWED_RELAUNCH_KEYS.has(key)) throw new PluginApiError('invalid_value', `Unsupported relaunch field ${key}`)
    }
    const relaunch: RelaunchStore = {}
    if (raw.relaunch.nodes !== undefined) {
      const nodes = validateRelaunchTarget(raw.relaunch.nodes)
      if (Object.keys(nodes).length) relaunch.nodes = nodes
    }
    if (raw.relaunch.pages !== undefined) {
      const pages = validateRelaunchTarget(raw.relaunch.pages)
      if (Object.keys(pages).length) relaunch.pages = pages
    }
    if (raw.relaunch.root !== undefined) {
      const root = validateRelaunchByPlugin(raw.relaunch.root)
      if (Object.keys(root).length) relaunch.root = root
    }
    if (relaunch.nodes || relaunch.pages || relaunch.root) next.relaunch = relaunch
  }
  if (raw.gridStyles !== undefined) {
    if (!isPlainRecord(raw.gridStyles)) throw new PluginApiError('invalid_value', 'gridStyles must be an object')
    const entries = Object.entries(raw.gridStyles)
    if (entries.length > PLUGIN_LIMITS.gridStyles) {
      throw new PluginApiError('plugin_limit', `At most ${PLUGIN_LIMITS.gridStyles} grid styles are supported`)
    }
    const styles: Record<string, StoredGridStyle> = {}
    for (const [id, entry] of entries) {
      assertSafeId(id, 'grid style id')
      styles[id] = validateStoredGridStyle(entry)
    }
    if (Object.keys(styles).length) next.gridStyles = styles
  }
  if (raw.nodeGridStyles !== undefined) {
    if (!isPlainRecord(raw.nodeGridStyles)) throw new PluginApiError('invalid_value', 'nodeGridStyles must be an object')
    const map: Record<string, string> = {}
    for (const [nodeId, styleId] of Object.entries(raw.nodeGridStyles)) {
      assertSafeId(nodeId, 'node id')
      if (typeof styleId !== 'string') throw new PluginApiError('invalid_value', 'Invalid grid style id')
      assertSafeId(styleId, 'grid style id')
      map[nodeId] = styleId
    }
    if (Object.keys(map).length) next.nodeGridStyles = map
  }
  if (raw.styleDescriptions !== undefined) {
    if (!isPlainRecord(raw.styleDescriptions)) throw new PluginApiError('invalid_value', 'styleDescriptions must be an object')
    const map: Record<string, string> = {}
    for (const [styleId, description] of Object.entries(raw.styleDescriptions)) {
      assertSafeId(styleId, 'style id')
      if (typeof description !== 'string' || description.length > 1000) {
        throw new PluginApiError('invalid_value', 'style description must be a string of at most 1000 characters')
      }
      if (description) map[styleId] = description
    }
    if (Object.keys(map).length) next.styleDescriptions = map
  }
  if (raw.textStyleMeta !== undefined) {
    if (!isPlainRecord(raw.textStyleMeta)) throw new PluginApiError('invalid_value', 'textStyleMeta must be an object')
    const map: Record<string, StoredTextStyleMeta> = {}
    for (const [styleId, meta] of Object.entries(raw.textStyleMeta)) {
      assertSafeId(styleId, 'style id')
      const validated = validateTextStyleMetaPatch(meta)
      if (validated.fontSize === undefined) delete validated.fontSize
      if (validated.textDecoration === undefined) delete validated.textDecoration
      if (validated.fontSize !== undefined || validated.textDecoration !== undefined) map[styleId] = validated
    }
    if (Object.keys(map).length) next.textStyleMeta = map
  }
  if (raw.counterAxisSpacingLinks !== undefined) {
    if (!isPlainRecord(raw.counterAxisSpacingLinks)) throw new PluginApiError('invalid_value', 'counterAxisSpacingLinks must be an object')
    const map: Record<string, true> = {}
    for (const [nodeId, linked] of Object.entries(raw.counterAxisSpacingLinks)) {
      assertSafeId(nodeId, 'node id')
      if (linked !== true) throw new PluginApiError('invalid_value', 'counterAxisSpacingLinks values must be true')
      map[nodeId] = true
    }
    if (Object.keys(map).length) next.counterAxisSpacingLinks = map
  }
  if (raw.pageExportSettings !== undefined) {
    if (!isPlainRecord(raw.pageExportSettings)) throw new PluginApiError('invalid_value', 'pageExportSettings must be an object')
    const map: Record<string, unknown[]> = {}
    for (const [pageId, settings] of Object.entries(raw.pageExportSettings)) {
      assertSafeId(pageId, 'page id')
      if (!Array.isArray(settings) || settings.length > 32) {
        throw new PluginApiError('invalid_value', 'pageExportSettings entries must be arrays of at most 32 items')
      }
      map[pageId] = settings
    }
    if (Object.keys(map).length) next.pageExportSettings = map
  }
  if (raw.layoutGridBindings !== undefined) {
    if (!isPlainRecord(raw.layoutGridBindings)) throw new PluginApiError('invalid_value', 'layoutGridBindings must be an object')
    const map: Record<string, Record<string, string>> = {}
    for (const [nodeId, bindings] of Object.entries(raw.layoutGridBindings)) {
      assertSafeId(nodeId, 'node id')
      if (!isPlainRecord(bindings)) throw new PluginApiError('invalid_value', 'layoutGridBindings entries must be objects')
      const cleanBindings: Record<string, string> = {}
      for (const [pathKey, varId] of Object.entries(bindings)) {
        assertSafeId(pathKey, 'layout grid binding key')
        if (typeof varId !== 'string') throw new PluginApiError('invalid_value', 'layout grid binding value must be a string')
        assertSafeId(varId, 'layout grid binding variable id')
        cleanBindings[pathKey] = varId
      }
      if (Object.keys(cleanBindings).length) map[nodeId] = cleanBindings
    }
    if (Object.keys(map).length) next.layoutGridBindings = map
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
    let parsed: unknown
    try { parsed = JSON.parse(String(params.json)) }
    catch { throw new PluginApiError('invalid_value', 'Plugin data payload is not JSON') }
    if (!isPlainRecord(parsed))
      throw new PluginApiError('invalid_value', 'Plugin data payload must be an object')
    const validated = validatePluginDataStore(parsed)
    const store = dropMissing(document, validated)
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
  return map.get(rawMode) ?? rawMode
}

export function recordVariableModeAlias(aliases: VariableModeAliases, collectionId: string, oldMode: string, newMode: string) {
  if (oldMode === newMode) return
  let map = aliases.get(collectionId)
  if (!map) { map = new Map(); aliases.set(collectionId, map) }
  for (const [key, value] of [...map.entries()]) {
    if (value !== oldMode) continue
    if (key === newMode) map.delete(key)
    else map.set(key, newMode)
  }
  if (!map.has(oldMode)) map.set(oldMode, newMode)
}
