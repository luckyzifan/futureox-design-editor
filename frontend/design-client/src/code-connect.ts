import { desktopBridge } from './desktop'
import { protectedPageIds } from './fig-document'
import { allParents, type ParentMap } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { hasControlCharacters } from './shared/text'

/** Bounded, pure-local Code Connect mappings for the desktop UI.
 *
 * This mirrors the local MCP tool semantics where practical: mappings target a
 * main component, component set, or instance; the node+label pair is the key;
 * source/componentName/label are required; snippet is optional. Nothing here
 * touches a network service or Figma's cloud Code Connect store, and the design
 * document is never mutated. When the Electron host exposes `codeConnect`, the
 * host-owned bounded JSON store persists mappings across app/MCP restarts and
 * this module keeps a synchronized in-memory cache for synchronous UI reads.
 * Browser and unit-test environments without a desktop host keep the previous
 * session-only in-memory store. */
export const CODE_CONNECT_LIMITS = Object.freeze({
  maxTargets: 100,
  maxMappings: 200,
  maxDocuments: 64,
  maxNodeId: 128,
  maxLabel: 128,
  maxComponentName: 512,
  maxSource: 2048,
  maxSnippet: 65536,
})

/** Framework labels accepted by the local MCP clientFrameworks filter. */
export const CODE_CONNECT_LABELS: readonly string[] = Object.freeze([
  'React', 'Vue', 'Svelte', 'Web Components', 'Storybook', 'Javascript',
  'Swift', 'SwiftUI', 'Swift UIKit', 'Objective-C UIKit', 'Compose',
  'Java', 'Kotlin', 'Android XML Layout', 'Flutter', 'Markdown',
])

export type CodeConnectRole = 'component' | 'instance'

export type CodeConnectTarget = {
  nodeId: string
  componentId: string
  componentSetId?: string
  name: string
  role: CodeConnectRole
}

export type ResolvedCodeConnectMapping = {
  mapping: CodeConnectMapping
  inheritedFrom?: 'component' | 'componentSet'
}

export type CodeConnectMapping = {
  nodeId: string
  componentId: string
  label: string
  componentName: string
  source: string
  snippet: string
  documentRevision: number
  version?: string
  confirmed?: boolean
  confirmedRevision?: number | null
  catalogRevision?: number
  id?: string
}

export type CodeConnectDraft = {
  nodeId: string
  label: string
  componentName: string
  source: string
  snippet?: string
}

export type CodeConnectSaveError = {
  ok: false
  code: 'invalid_field' | 'not_found' | 'not_a_component' | 'mapping_conflict' | 'limit_reached' | 'storage_error'
  field?: keyof CodeConnectDraft
}

export type CodeConnectSaveResult =
  | { ok: true; mapping: CodeConnectMapping; created: boolean }
  | CodeConnectSaveError

export const OPEN_CODE_CONNECT_EVENT = 'futureox-open-code-connect'

export function requestOpenCodeConnect(options?: { nodeId?: string }) {
  if (typeof window === 'undefined') return
  const raw = options?.nodeId
  const nodeId = typeof raw === 'string' && raw.length > 0 && raw.length <= CODE_CONNECT_LIMITS.maxNodeId && !hasControlCharacters(raw) ? raw : undefined
  window.dispatchEvent(new window.CustomEvent(OPEN_CODE_CONNECT_EVENT, { detail: nodeId ? { nodeId } : {} }))
}

function hiddenOrProtectedPageIds(document: DesignDocument): Set<string> {
  const hidden = protectedPageIds(document)
  const directInternal = (document as { internalPages?: unknown }).internalPages
  if (Array.isArray(directInternal)) {
    for (const id of directInternal) {
      if (typeof id === 'string') hidden.add(id)
    }
  }
  for (const page of document.pages) {
    if ((page as { internalOnly?: unknown }).internalOnly === true) hidden.add(page.id)
  }
  return hidden
}

function isProtectedCodeConnectNode(
  document: DesignDocument,
  nodeId: string,
  parents: ParentMap,
): boolean {
  const scope = createProtectedNodeScope(document, parents)
  return protectedNodeReason(document, nodeId, { ...scope, protectedPages: hiddenOrProtectedPageIds(document) }) !== null
}

function identityFor(node: DesignNode | undefined): { componentId: string; role: CodeConnectRole } | null {
  if (!node || node.instanceOrigin) return null
  if (node.instance && typeof node.instance.componentId === 'string' && node.instance.componentId) {
    return { componentId: node.instance.componentId, role: 'instance' }
  }
  if (node.component || node.componentSet === true) return { componentId: node.id, role: 'component' }
  return null
}

function componentReferenceError(
  document: DesignDocument,
  identity: { componentId: string; role: CodeConnectRole },
): 'node_missing' | 'component_mismatch' | null {
  if (identity.role !== 'instance') return null
  const component = document.nodes[identity.componentId]
  if (!component) return 'node_missing'
  const componentIdentity = identityFor(component)
  if (!componentIdentity || componentIdentity.role !== 'component' || componentIdentity.componentId !== identity.componentId) {
    return 'component_mismatch'
  }
  return null
}

function owningComponentSetId(document: DesignDocument, componentId: string, parents: ParentMap): string | undefined {
  const node = document.nodes[componentId]
  if (!node) return undefined
  if (node.componentSet === true) return node.id
  let at = parents.get(componentId)
  const visited = new Set<string>()
  while (at && !visited.has(at)) {
    visited.add(at)
    const parent = document.nodes[at]
    if (!parent) break
    if (parent.componentSet === true) return parent.id
    if (parent.kind !== 'section' || parent.component || parent.instance) break
    at = parents.get(at)
  }
  return undefined
}

function targetFor(
  document: DesignDocument,
  node: DesignNode,
  parents: ParentMap,
  identity = identityFor(node),
): CodeConnectTarget | null {
  if (!identity || componentReferenceError(document, identity) !== null) return null
  const name = typeof node.name === 'string' && node.name.trim() ? node.name : node.id
  const componentSetId = owningComponentSetId(document, identity.componentId, parents)
  return {
    nodeId: node.id,
    componentId: identity.componentId,
    ...(componentSetId ? { componentSetId } : {}),
    name,
    role: identity.role,
  }
}

/** Resolve one node to a local component/instance mapping target. Plain layers
 * and descendants of instances/components resolve through their nearest owner. */
export function codeConnectTargetForNode(document: DesignDocument, nodeId: string, parents?: ParentMap): CodeConnectTarget | null {
  const direct = document.nodes[nodeId]
  if (!direct) return null
  const tree = parents ?? allParents(document)
  if (isProtectedCodeConnectNode(document, nodeId, tree)) return null
  const directTarget = targetFor(document, direct, tree)
  if (directTarget) return directTarget
  let at = tree.get(nodeId)
  const visited = new Set<string>()
  while (at && !visited.has(at)) {
    visited.add(at)
    const ancestor = document.nodes[at]
    const target = ancestor ? targetFor(document, ancestor, tree) : null
    if (target) return target
    at = tree.get(at)
  }
  return null
}

/** Resolve effective Code Connect mappings for a node, falling back from the
 * node itself to its main component (for instances) and then to its owning
 * parent Component Set (for variants and variant instances). */
export function resolveCodeConnectMappingsForNode(
  document: DesignDocument,
  nodeId: string,
  mappings: readonly CodeConnectMapping[] = listCodeConnectMappings(document.id),
  parents?: ParentMap,
): ResolvedCodeConnectMapping[] {
  const tree = parents ?? allParents(document)
  const target = codeConnectTargetForNode(document, nodeId, tree)
  if (!target) return []
  const valid = mappings.filter(mapping => codeConnectMappingReferenceStatus(document, mapping).valid)
  const direct: ResolvedCodeConnectMapping[] = []
  const byComponent: ResolvedCodeConnectMapping[] = []
  const bySet: ResolvedCodeConnectMapping[] = []
  for (const mapping of valid) {
    if (mapping.nodeId === target.nodeId) {
      direct.push({ mapping })
    } else if (target.role === 'instance' && mapping.nodeId === target.componentId) {
      byComponent.push({ mapping, inheritedFrom: 'component' })
    } else if (
      target.componentSetId &&
      target.componentSetId !== target.nodeId &&
      target.componentSetId !== target.componentId &&
      mapping.nodeId === target.componentSetId
    ) {
      bySet.push({ mapping, inheritedFrom: 'componentSet' })
    }
  }
  const seenLabels = new Set<string>()
  const resolved: ResolvedCodeConnectMapping[] = []
  for (const entry of [...direct, ...byComponent, ...bySet]) {
    if (seenLabels.has(entry.mapping.label)) continue
    seenLabels.add(entry.mapping.label)
    resolved.push(entry)
  }
  return resolved
}

/** Selection context for Dev Mode: the selected component/instance, or the
 * nearest component/instance ancestor of a selected descendant. */
export function codeConnectSelectionTarget(
  document: DesignDocument,
  selection: readonly string[],
  parents?: ParentMap,
): CodeConnectTarget | null {
  const tree = parents ?? allParents(document)
  for (const id of selection) {
    const target = codeConnectTargetForNode(document, id, tree)
    if (target) return target
  }
  return null
}

/** Bounded list of the current document's user-page components, component sets,
 * and instances, excluding hidden/read-only pages and volatile instanceOrigin layers. */
export function collectCodeConnectTargets(
  document: DesignDocument,
  limit: number = CODE_CONNECT_LIMITS.maxTargets,
): { targets: CodeConnectTarget[]; total: number; truncated: boolean } {
  const cap = Math.max(0, Math.min(CODE_CONNECT_LIMITS.maxTargets, Math.floor(Number.isFinite(limit) ? limit : CODE_CONNECT_LIMITS.maxTargets)))
  const targets: CodeConnectTarget[] = []
  const tree = allParents(document)
  const hiddenPages = hiddenOrProtectedPageIds(document)
  const protectedScope = createProtectedNodeScope(document, tree)
  const visited = new Set<string>()
  let total = 0
  for (const page of document.pages) {
    if (hiddenPages.has(page.id)) continue
    const stack: string[] = []
    for (let index = page.children.length - 1; index >= 0; index--) {
      stack.push(page.children[index])
    }
    while (stack.length) {
      const id = stack.pop()
      if (!id || visited.has(id)) continue
      visited.add(id)
      if (protectedScope.libraryOwned?.has(id)) continue
      const node = document.nodes[id]
      if (!node) continue
      for (let index = node.children.length - 1; index >= 0; index--) {
        stack.push(node.children[index])
      }
      const identity = identityFor(node)
      if (!identity || componentReferenceError(document, identity) !== null) continue
      total += 1
      if (targets.length >= cap) continue
      const target = targetFor(document, node, tree, identity)
      if (target) targets.push(target)
    }
  }
  return { targets, total, truncated: total > targets.length }
}

export function codeConnectMappingKey(nodeId: string, label: string): string {
  return `${nodeId}\u0000${label}`
}

export type CodeConnectReferenceStatus =
  | { valid: true }
  | { valid: false; reason: 'node_missing' | 'not_a_component' | 'component_mismatch' }

/** Validate a persisted mapping against the live document identity. Deleted
 * nodes, non-component layers, and instances whose component link changed are
 * stale and must never be applied to a different component. */
export function codeConnectMappingReferenceStatus(document: DesignDocument, mapping: CodeConnectMapping): CodeConnectReferenceStatus {
  const node = document.nodes[mapping.nodeId]
  if (!node) return { valid: false, reason: 'node_missing' }
  if (isProtectedCodeConnectNode(document, mapping.nodeId, allParents(document))) {
    return { valid: false, reason: 'node_missing' }
  }
  const identity = identityFor(node)
  if (!identity) return { valid: false, reason: 'not_a_component' }
  if (!mapping.componentId || identity.componentId !== mapping.componentId) {
    return { valid: false, reason: 'component_mismatch' }
  }
  const refError = componentReferenceError(document, identity)
  if (refError) return { valid: false, reason: refError }
  return { valid: true }
}

const stores = new Map<string, Map<string, CodeConnectMapping>>()
const listeners = new Set<() => void>()
let storeVersion = 0
const HOST_MAX_MAPPINGS = 2000
let loadSequence = 0
const loadTokens = new Map<string, number>()

function notify() {
  storeVersion += 1
  for (const listener of listeners) listener()
}

export function subscribeCodeConnectStore(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function codeConnectStoreVersion(): number {
  return storeVersion
}

function documentStore(documentId: string, create: boolean): Map<string, CodeConnectMapping> | undefined {
  const existing = stores.get(documentId)
  if (existing) {
    if (create) {
      stores.delete(documentId)
      stores.set(documentId, existing)
    }
    return existing
  }
  if (!create) return undefined
  while (stores.size >= CODE_CONNECT_LIMITS.maxDocuments) {
    const oldest = stores.keys().next().value
    if (typeof oldest !== 'string') break
    stores.delete(oldest)
  }
  const created = new Map<string, CodeConnectMapping>()
  stores.set(documentId, created)
  return created
}

function advanceLoadToken(documentId: string): number {
  const token = ++loadSequence
  loadTokens.set(documentId, token)
  while (loadTokens.size > CODE_CONNECT_LIMITS.maxDocuments) {
    const oldest = loadTokens.keys().next().value
    if (typeof oldest !== 'string' || oldest === documentId) break
    loadTokens.delete(oldest)
  }
  return token
}

function cloneMapping(mapping: CodeConnectMapping): CodeConnectMapping {
  return { ...mapping }
}

export function listCodeConnectMappings(documentId: string): CodeConnectMapping[] {
  const store = documentStore(documentId, false)
  return store ? Array.from(store.values(), cloneMapping) : []
}

type ValidCodeConnectDraft = {
  ok: true
  nodeId: string
  label: string
  componentName: string
  source: string
  snippet: string
  componentId: string
  role: CodeConnectRole
}

function validateCodeConnectDraft(document: DesignDocument, input: CodeConnectDraft): ValidCodeConnectDraft | CodeConnectSaveError {
  const { nodeId, label, componentName, source } = input
  if (typeof nodeId !== 'string' || !nodeId.trim() || nodeId.length > CODE_CONNECT_LIMITS.maxNodeId || hasControlCharacters(nodeId)) {
    return { ok: false, code: 'invalid_field', field: 'nodeId' }
  }
  const trimmedLabel = typeof label === 'string' ? label.trim() : ''
  if (typeof label !== 'string' || !trimmedLabel || label.length > CODE_CONNECT_LIMITS.maxLabel || hasControlCharacters(label)) {
    return { ok: false, code: 'invalid_field', field: 'label' }
  }
  const trimmedComponentName = typeof componentName === 'string' ? componentName.trim() : ''
  if (typeof componentName !== 'string' || !trimmedComponentName || componentName.length > CODE_CONNECT_LIMITS.maxComponentName || hasControlCharacters(componentName)) {
    return { ok: false, code: 'invalid_field', field: 'componentName' }
  }
  const trimmedSource = typeof source === 'string' ? source.trim() : ''
  if (typeof source !== 'string' || !trimmedSource || source.length > CODE_CONNECT_LIMITS.maxSource || hasControlCharacters(source)) {
    return { ok: false, code: 'invalid_field', field: 'source' }
  }
  let snippet = ''
  if (input.snippet !== undefined) {
    if (typeof input.snippet !== 'string' || input.snippet.length > CODE_CONNECT_LIMITS.maxSnippet ||
        (input.snippet.length > 0 && !input.snippet.trim())) {
      return { ok: false, code: 'invalid_field', field: 'snippet' }
    }
    snippet = input.snippet
  }
  const node = document.nodes[nodeId]
  if (!node) return { ok: false, code: 'not_found', field: 'nodeId' }
  if (isProtectedCodeConnectNode(document, nodeId, allParents(document))) {
    return { ok: false, code: 'not_found', field: 'nodeId' }
  }
  const identity = identityFor(node)
  if (!identity) return { ok: false, code: 'not_a_component', field: 'nodeId' }
  const refError = componentReferenceError(document, identity)
  if (refError) {
    return { ok: false, code: refError === 'node_missing' ? 'not_found' : 'not_a_component', field: 'nodeId' }
  }
  return {
    ok: true,
    nodeId,
    label: trimmedLabel,
    componentName: trimmedComponentName,
    source: trimmedSource,
    snippet,
    ...identity,
  }
}

export function saveCodeConnectMapping(
  document: DesignDocument,
  input: CodeConnectDraft,
  options: { originalKey?: string; replace?: boolean; revision?: number } = {},
): CodeConnectSaveResult {
  const checked = validateCodeConnectDraft(document, input)
  if (!checked.ok) return checked
  if (options.revision !== undefined && (typeof options.revision !== 'number' || !Number.isSafeInteger(options.revision) || options.revision < 0)) {
    return { ok: false, code: 'invalid_field' }
  }
  const { nodeId, label, componentName, source, snippet, componentId } = checked
  const originalKey = typeof options.originalKey === 'string' && options.originalKey ? options.originalKey : undefined
  const existingStore = documentStore(document.id, false)
  if (originalKey && !existingStore?.has(originalKey)) {
    return { ok: false, code: 'not_found', field: 'nodeId' }
  }
  const key = codeConnectMappingKey(nodeId, label)
  const existing = existingStore?.get(key)
  const replace = options.replace === true
  if (existing && key !== originalKey && !replace) {
    const same = existing.componentName === componentName && existing.source === source && existing.snippet === snippet
    if (originalKey) return { ok: false, code: 'mapping_conflict', field: 'label' }
    if (same) return { ok: true, mapping: cloneMapping(existing), created: false }
    return { ok: false, code: 'mapping_conflict', field: 'label' }
  }
  if (!existing && !originalKey && (existingStore?.size ?? 0) >= CODE_CONNECT_LIMITS.maxMappings) {
    return { ok: false, code: 'limit_reached', field: 'nodeId' }
  }

  const store = documentStore(document.id, true)
  if (!store) return { ok: false, code: 'invalid_field', field: 'nodeId' }
  const revision = options.revision ?? 0
  const mapping: CodeConnectMapping = {
    nodeId,
    componentId,
    label,
    componentName,
    source,
    snippet,
    documentRevision: revision,
  }
  advanceLoadToken(document.id)
  if (originalKey && originalKey !== key) store.delete(originalKey)
  const created = !existing && (!originalKey || originalKey !== key)
  store.set(key, mapping)
  notify()
  return { ok: true, mapping: cloneMapping(mapping), created }
}

export function removeCodeConnectMapping(documentId: string, key: string): boolean {
  const store = documentStore(documentId, false)
  if (!store?.has(key)) return false
  advanceLoadToken(documentId)
  store.delete(key)
  if (store.size === 0) stores.delete(documentId)
  notify()
  return true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

type HostCodeConnect = NonNullable<NonNullable<ReturnType<typeof desktopBridge>>['codeConnect']>

function codeConnectHost(): HostCodeConnect | undefined {
  const host = desktopBridge()?.codeConnect
  if (!host || typeof host.list !== 'function' || typeof host.save !== 'function' || typeof host.remove !== 'function') return undefined
  return host
}

export function codeConnectHostAvailable(): boolean {
  return codeConnectHost() !== undefined
}

function hostError(code?: unknown) {
  const resolved = typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : 'storage_error'
  return Object.assign(new Error('Code Connect storage is unavailable'), { code: resolved })
}

function hostPayload(response: unknown): Record<string, unknown> | null {
  if (!isRecord(response)) return null
  if (response.status !== 'ok' && response.ok !== true) return null
  return isRecord(response.result) ? response.result : response
}

function hostMapping(value: unknown): CodeConnectMapping | null {
  if (!isRecord(value)) return null
  const { nodeId, label, componentId, componentName, source, documentRevision } = value
  if (typeof nodeId !== 'string' || !nodeId.trim() || nodeId.length > CODE_CONNECT_LIMITS.maxNodeId || hasControlCharacters(nodeId)) return null
  if (typeof label !== 'string' || !label.trim() || label.length > CODE_CONNECT_LIMITS.maxLabel || hasControlCharacters(label)) return null
  if (typeof componentId !== 'string' || !componentId.trim() || componentId.length > CODE_CONNECT_LIMITS.maxNodeId || hasControlCharacters(componentId)) return null
  if (typeof componentName !== 'string' || !componentName.trim() || componentName.length > CODE_CONNECT_LIMITS.maxComponentName || hasControlCharacters(componentName)) return null
  if (typeof source !== 'string' || !source.trim() || source.length > CODE_CONNECT_LIMITS.maxSource || hasControlCharacters(source)) return null
  if (value.snippet !== undefined && (typeof value.snippet !== 'string' || value.snippet.length > CODE_CONNECT_LIMITS.maxSnippet)) return null
  if (typeof documentRevision !== 'number' || !Number.isSafeInteger(documentRevision) || documentRevision < 0) return null
  if (value.version !== undefined && (typeof value.version !== 'string' || !value.version.trim() || value.version.length > 256)) return null
  if (value.confirmed !== undefined && typeof value.confirmed !== 'boolean') return null
  if (value.confirmedRevision !== undefined && value.confirmedRevision !== null &&
      (typeof value.confirmedRevision !== 'number' || !Number.isSafeInteger(value.confirmedRevision) || value.confirmedRevision < 0)) return null
  if (value.catalogRevision !== undefined && (typeof value.catalogRevision !== 'number' || !Number.isSafeInteger(value.catalogRevision) || value.catalogRevision < 0)) return null
  if (value.id !== undefined && (typeof value.id !== 'string' || !value.id || value.id.length > 128)) return null
  return {
    nodeId, label, componentId, componentName, source,
    snippet: typeof value.snippet === 'string' ? value.snippet : '',
    documentRevision,
    ...(typeof value.version === 'string' ? { version: value.version } : {}),
    ...(typeof value.confirmed === 'boolean' ? { confirmed: value.confirmed } : {}),
    ...(value.confirmedRevision === null || typeof value.confirmedRevision === 'number'
      ? { confirmedRevision: value.confirmedRevision as number | null } : {}),
    ...(typeof value.catalogRevision === 'number' ? { catalogRevision: value.catalogRevision } : {}),
    ...(typeof value.id === 'string' ? { id: value.id } : {}),
  }
}

function replaceDocumentMappings(documentId: string, mappings: readonly CodeConnectMapping[]) {
  if (mappings.length === 0) {
    if (stores.delete(documentId)) notify()
    return
  }
  const next = new Map<string, CodeConnectMapping>()
  for (const mapping of mappings) next.set(codeConnectMappingKey(mapping.nodeId, mapping.label), cloneMapping(mapping))
  stores.delete(documentId)
  stores.set(documentId, next)
  while (stores.size > CODE_CONNECT_LIMITS.maxDocuments) {
    const oldest = stores.keys().next().value
    if (typeof oldest !== 'string' || oldest === documentId) break
    stores.delete(oldest)
  }
  notify()
}

function updateCachedMapping(documentId: string, mapping: CodeConnectMapping, originalKey?: string) {
  const store = documentStore(documentId, true)
  if (!store) return
  const key = codeConnectMappingKey(mapping.nodeId, mapping.label)
  if (originalKey && originalKey !== key) store.delete(originalKey)
  store.set(key, cloneMapping(mapping))
  notify()
}

function removeCachedMapping(documentId: string, key: string) {
  const store = documentStore(documentId, false)
  if (!store?.has(key)) return false
  store.delete(key)
  if (store.size === 0) stores.delete(documentId)
  notify()
  return true
}

/** Load persisted mappings for one document from the desktop host. Concurrent
 * loads for the same document resolve with last-request-wins semantics so a
 * slower response from before a document switch cannot overwrite the cache. */
export async function loadCodeConnectMappings(documentId: string): Promise<CodeConnectMapping[]> {
  const host = codeConnectHost()
  if (!host) return listCodeConnectMappings(documentId)
  const token = advanceLoadToken(documentId)
  let response: unknown
  try {
    response = await host.list({ documentId })
  } catch {
    throw hostError()
  }
  const payload = Array.isArray(response) ? { mappings: response } : hostPayload(response)
  if (!payload || !Array.isArray(payload.mappings) || payload.mappings.length > HOST_MAX_MAPPINGS) {
    throw hostError(isRecord(response) ? response.code : undefined)
  }
  const mappings: CodeConnectMapping[] = []
  const keys = new Set<string>()
  for (const value of payload.mappings) {
    const mapping = hostMapping(value)
    if (!mapping) throw hostError()
    const key = codeConnectMappingKey(mapping.nodeId, mapping.label)
    if (keys.has(key)) throw hostError()
    keys.add(key)
    mappings.push(mapping)
  }
  if (loadTokens.get(documentId) !== token) return listCodeConnectMappings(documentId)
  replaceDocumentMappings(documentId, mappings)
  return mappings.map(cloneMapping)
}

function mapHostSaveError(response: unknown): CodeConnectSaveError {
  const rawCode = isRecord(response) && typeof response.code === 'string' ? response.code : ''
  const rawField = isRecord(response) && typeof response.field === 'string' ? response.field : undefined
  const field = rawField === 'label' || rawField === 'componentName' || rawField === 'source' || rawField === 'snippet' || rawField === 'nodeId'
    ? rawField : undefined
  if (rawCode === 'mapping_conflict') return { ok: false, code: 'mapping_conflict', field: field ?? 'label' }
  if (rawCode === 'not_found') return { ok: false, code: 'not_found', field: 'nodeId' }
  if (rawCode === 'not_a_component') return { ok: false, code: 'not_a_component', field: 'nodeId' }
  if (rawCode === 'limit_reached') return { ok: false, code: 'limit_reached', field: 'nodeId' }
  if (rawCode === 'invalid_field') return { ok: false, code: 'invalid_field', field: field ?? 'nodeId' }
  return { ok: false, code: 'storage_error' }
}

/** Save a mapping through the desktop host when available, otherwise use the
 * session-only in-memory fallback. The design document is never modified. */
export async function saveCodeConnectMappingPersisted(
  document: DesignDocument,
  input: CodeConnectDraft,
  options: { originalKey?: string; replace?: boolean; revision?: number } = {},
): Promise<CodeConnectSaveResult> {
  const checked = validateCodeConnectDraft(document, input)
  if (!checked.ok) return checked
  if (options.revision !== undefined && (typeof options.revision !== 'number' || !Number.isSafeInteger(options.revision) || options.revision < 0)) {
    return { ok: false, code: 'invalid_field' }
  }
  const host = codeConnectHost()
  if (!host) return saveCodeConnectMapping(document, input, options)
  const originalKey = typeof options.originalKey === 'string' && options.originalKey ? options.originalKey : undefined
  const existingStore = documentStore(document.id, false)
  const key = codeConnectMappingKey(checked.nodeId, checked.label)
  if (existingStore && !existingStore.has(key) && !originalKey && existingStore.size >= CODE_CONNECT_LIMITS.maxMappings) {
    return { ok: false, code: 'limit_reached', field: 'nodeId' }
  }
  const revision = options.revision ?? 0
  const payload = {
    documentId: document.id,
    nodeId: checked.nodeId,
    label: checked.label,
    componentId: checked.componentId,
    componentName: checked.componentName,
    source: checked.source,
    snippet: checked.snippet,
    documentRevision: revision,
    ...(originalKey ? { originalKey } : {}),
    ...(options.replace === true ? { replace: true } : {}),
  }
  advanceLoadToken(document.id)
  let response: unknown
  try {
    response = await host.save(payload)
  } catch {
    return { ok: false, code: 'storage_error' }
  }
  const responsePayload = hostPayload(response)
  if (!responsePayload) return mapHostSaveError(response)
  const mapping = hostMapping(responsePayload.mapping)
  if (!mapping || mapping.nodeId !== checked.nodeId || mapping.label !== checked.label || mapping.componentId !== checked.componentId) {
    return { ok: false, code: 'storage_error' }
  }
  advanceLoadToken(document.id)
  updateCachedMapping(document.id, mapping, options.originalKey)
  return { ok: true, mapping: cloneMapping(mapping), created: responsePayload.created === true }
}

/** Remove one mapping through the desktop host when available. */
export async function removeCodeConnectMappingPersisted(documentId: string, key: string): Promise<boolean> {
  const host = codeConnectHost()
  if (!host) return removeCodeConnectMapping(documentId, key)
  const at = key.indexOf('\u0000')
  if (at <= 0 || at !== key.lastIndexOf('\u0000')) return false
  const nodeId = key.slice(0, at)
  const label = key.slice(at + 1)
  advanceLoadToken(documentId)
  let response: unknown
  try {
    response = await host.remove({ documentId, nodeId, label })
  } catch {
    throw hostError()
  }
  const payload = hostPayload(response)
  if (!payload || (payload.removed !== undefined && typeof payload.removed !== 'boolean')) {
    throw hostError(isRecord(response) ? response.code : undefined)
  }
  advanceLoadToken(documentId)
  removeCachedMapping(documentId, key)
  return payload.removed !== false
}

/** Test and session-reset hook. It clears only the renderer cache; persisted
 * mappings in the desktop host are intentionally untouched. */
export function clearCodeConnectStore() {
  loadTokens.clear()
  if (stores.size === 0) return
  stores.clear()
  notify()
}
