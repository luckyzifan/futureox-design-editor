import { allParents, type ParentMap } from './geometry'
import type { DesignDocument, DesignNode } from './model'

/** Bounded, pure-local Code Connect mappings for the desktop UI.
 *
 * This mirrors the local MCP tool semantics where practical: mappings target a
 * main component, component set, or instance; the node+label pair is the key;
 * source/componentName/label are required; snippet is optional. Nothing here
 * touches a network service or Figma's cloud Code Connect store, and the design
 * document is never mutated. The store lives only in renderer memory for the
 * current app session, scoped per open document id. */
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
  name: string
  role: CodeConnectRole
}

export type CodeConnectMapping = {
  nodeId: string
  componentId: string
  label: string
  componentName: string
  source: string
  snippet: string
  documentRevision: number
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
  code: 'invalid_field' | 'not_found' | 'not_a_component' | 'mapping_conflict' | 'limit_reached'
  field?: keyof CodeConnectDraft
}

export type CodeConnectSaveResult =
  | { ok: true; mapping: CodeConnectMapping; created: boolean }
  | CodeConnectSaveError

export const OPEN_CODE_CONNECT_EVENT = 'futureox-open-code-connect'

export function requestOpenCodeConnect(options?: { nodeId?: string }) {
  if (typeof window === 'undefined') return
  const raw = options?.nodeId
  const nodeId = typeof raw === 'string' && raw.length > 0 && raw.length <= CODE_CONNECT_LIMITS.maxNodeId ? raw : undefined
  window.dispatchEvent(new window.CustomEvent(OPEN_CODE_CONNECT_EVENT, { detail: nodeId ? { nodeId } : {} }))
}

function identityFor(node: DesignNode | undefined): { componentId: string; role: CodeConnectRole } | null {
  if (!node) return null
  if (node.instance && typeof node.instance.componentId === 'string' && node.instance.componentId) {
    return { componentId: node.instance.componentId, role: 'instance' }
  }
  if (node.component || node.componentSet === true) return { componentId: node.id, role: 'component' }
  return null
}

function targetFor(document: DesignDocument, node: DesignNode, identity = identityFor(node)): CodeConnectTarget | null {
  if (!identity) return null
  const name = typeof node.name === 'string' && node.name.trim() ? node.name : node.id
  return { nodeId: node.id, componentId: identity.componentId, name, role: identity.role }
}

/** Resolve one node to a local component/instance mapping target. Plain layers
 * and descendants of instances/components resolve through their nearest owner. */
export function codeConnectTargetForNode(document: DesignDocument, nodeId: string, parents?: ParentMap): CodeConnectTarget | null {
  const direct = document.nodes[nodeId]
  const directTarget = direct ? targetFor(document, direct) : null
  if (directTarget) return directTarget
  if (!direct) return null
  const tree = parents ?? allParents(document)
  let at = tree.get(nodeId)
  const visited = new Set<string>()
  while (at && !visited.has(at)) {
    visited.add(at)
    const ancestor = document.nodes[at]
    const target = ancestor ? targetFor(document, ancestor) : null
    if (target) return target
    at = tree.get(at)
  }
  return null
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

/** Bounded list of the current document's components, component sets, and instances. */
export function collectCodeConnectTargets(
  document: DesignDocument,
  limit: number = CODE_CONNECT_LIMITS.maxTargets,
): { targets: CodeConnectTarget[]; total: number; truncated: boolean } {
  const cap = Math.max(0, Math.min(CODE_CONNECT_LIMITS.maxTargets, Math.floor(Number.isFinite(limit) ? limit : CODE_CONNECT_LIMITS.maxTargets)))
  const targets: CodeConnectTarget[] = []
  let total = 0
  for (const id of Object.keys(document.nodes)) {
    const node = document.nodes[id]
    if (!node) continue
    const identity = identityFor(node)
    if (!identity) continue
    total += 1
    if (targets.length >= cap) continue
    const target = targetFor(document, node, identity)
    if (target) targets.push(target)
  }
  return { targets, total, truncated: total > targets.length }
}

export function codeConnectMappingKey(nodeId: string, label: string): string {
  return `${nodeId}\u0000${label}`
}

const stores = new Map<string, Map<string, CodeConnectMapping>>()
const listeners = new Set<() => void>()
let storeVersion = 0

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

export function listCodeConnectMappings(documentId: string): CodeConnectMapping[] {
  const store = documentStore(documentId, false)
  return store ? [...store.values()] : []
}

export function saveCodeConnectMapping(
  document: DesignDocument,
  input: CodeConnectDraft,
  options: { originalKey?: string; replace?: boolean; revision?: number } = {},
): CodeConnectSaveResult {
  const { nodeId, label, componentName, source } = input
  if (typeof nodeId !== 'string' || !nodeId.trim() || nodeId.length > CODE_CONNECT_LIMITS.maxNodeId) {
    return { ok: false, code: 'invalid_field', field: 'nodeId' }
  }
  if (typeof label !== 'string' || !label.trim() || label.length > CODE_CONNECT_LIMITS.maxLabel) {
    return { ok: false, code: 'invalid_field', field: 'label' }
  }
  if (typeof componentName !== 'string' || !componentName.trim() || componentName.length > CODE_CONNECT_LIMITS.maxComponentName) {
    return { ok: false, code: 'invalid_field', field: 'componentName' }
  }
  if (typeof source !== 'string' || !source.trim() || source.length > CODE_CONNECT_LIMITS.maxSource) {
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
  const identity = identityFor(node)
  if (!identity) return { ok: false, code: 'not_a_component', field: 'nodeId' }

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
    if (same) return { ok: true, mapping: existing, created: false }
    return { ok: false, code: 'mapping_conflict', field: 'label' }
  }
  if (!existing && !originalKey && (existingStore?.size ?? 0) >= CODE_CONNECT_LIMITS.maxMappings) {
    return { ok: false, code: 'limit_reached', field: 'nodeId' }
  }

  const store = documentStore(document.id, true)
  if (!store) return { ok: false, code: 'invalid_field', field: 'nodeId' }
  const revision = typeof options.revision === 'number' && Number.isFinite(options.revision) ? options.revision : 0
  const mapping: CodeConnectMapping = {
    nodeId,
    componentId: identity.componentId,
    label,
    componentName,
    source,
    snippet,
    documentRevision: revision,
  }
  if (originalKey && originalKey !== key) store.delete(originalKey)
  const created = !existing && (!originalKey || originalKey !== key)
  store.set(key, mapping)
  notify()
  return { ok: true, mapping, created }
}

export function removeCodeConnectMapping(documentId: string, key: string): boolean {
  const store = documentStore(documentId, false)
  if (!store?.has(key)) return false
  store.delete(key)
  if (store.size === 0) stores.delete(documentId)
  notify()
  return true
}

/** Test and session-reset hook. The UI never persists these mappings to disk. */
export function clearCodeConnectStore() {
  if (stores.size === 0) return
  stores.clear()
  notify()
}
