import { randomUUID } from 'node:crypto'
import { isRecord } from './framing.mjs'
import { isMetadataNodeId, isSimpleNodeId, normalizeNodeId } from './figma-ids.mjs'
import { protectedPageIds } from './protected-pages.mjs'

/** Desktop and Dev Mode Figma MCP names that the base facade does not own.
 *
 * These names are part of the Figma desktop/Dev Mode surface. The facade lists
 * them so a Figma client discovers a translated answer instead of an unknown
 * tool. Motion reads authored local animation and prototype data. Code Connect
 * reads and writes the host-owned bounded local mapping store when the
 * desktop automation bridge advertises `codeConnect.*`; otherwise it retains
 * the bounded process-local fallback store keyed by the live document. FigJam
 * and shader names have no local model and return a typed
 * `unsupported_remote_capability` without calling the Design API.
 *
 * This is not Figma cloud parity: there is no Figma account, team library,
 * Figma cloud Code Connect store, FigJam board model, shader service, or
 * remote request. The host store persists only local profile data and mappings
 * stay bound to the document revision and live component identity. */

export const FIGMA_DESKTOP_DOC = 'docs/FIGMA_MCP_FACADE.md#desktop-and-dev-mode-tools'
export const UNSUPPORTED_REMOTE_CAPABILITY = 'unsupported_remote_capability'

const READ_ANNOTATIONS = Object.freeze({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
const WRITE_ANNOTATIONS = Object.freeze({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false })
const FILE_KEY_PROPERTY = Object.freeze({
  type: 'string', minLength: 1, maxLength: 512,
  description: 'Figma-shaped fileKey accepted for schema compatibility; this server operates on the enabled local document.',
})

export const FIGMA_DESKTOP_TOOL_SPECS = Object.freeze([
  {
    name: 'get_code_connect_map',
    description: 'Read Code Connect mappings for nodeId, nodeIds, or the current selection. Futureox uses its host-owned bounded local Code Connect store when advertised (shared with the desktop Dev Mode panel) and a process-local fallback otherwise; it is not the Figma cloud Code Connect service. Stale or invalid component references are surfaced with stale/invalid flags instead of being applied to another component. When the requested components have no local mapping, the call returns unsupported_remote_capability instead of inventing a mapping. add_code_connect_map records a mapping.',
    mutates: false,
    annotations: READ_ANNOTATIONS,
    properties: {
      fileKey: FILE_KEY_PROPERTY,
      nodeId: { type: 'string', minLength: 1, maxLength: 128, description: 'Component or instance node id from get_metadata (such as 1:2) or local Futureox node id.' },
      nodeIds: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 128 } },
    },
    required: [],
  },
  {
    name: 'get_code_connect_suggestions',
    description: 'Suggest Code Connect mappings for nodeId, nodeIds, or the current selection. Suggestions come from local main components, instances, and the local Code Connect store (host-persisted when advertised, process-local fallback otherwise); stale mappings are ignored and a component without an active mapping is reported as unmapped with no fabricated source. The call returns unsupported_remote_capability when the requested nodes contain no local component or instance.',
    mutates: false,
    annotations: READ_ANNOTATIONS,
    properties: {
      fileKey: FILE_KEY_PROPERTY,
      nodeId: { type: 'string', minLength: 1, maxLength: 128, description: 'Component or instance node id from get_metadata (such as 1:2) or local Futureox node id.' },
      nodeIds: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 128 } },
    },
    required: [],
  },
  {
    name: 'get_figjam',
    description: 'Convert a FigJam diagram to XML. Futureox documents have no FigJam board model or connectors, so this tool returns unsupported_remote_capability and does not call the Design API. Use get_metadata for a local XML outline of the open design.',
    mutates: false,
    annotations: READ_ANNOTATIONS,
    properties: {
      fileKey: FILE_KEY_PROPERTY,
      nodeId: { type: 'string', minLength: 1, maxLength: 128 },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
    },
    required: [],
  },
  {
    name: 'get_motion_context',
    description: 'Read authored local motion for nodeId. Returns animation clips and keyframes that reference the node (optionally its readable descendants) plus a derived CSS @keyframes snippet, and authored prototype interactions for the same node. Motion is local authored data, not Figma timeline playback or a rendered animation. The session must expose animation.list/animation.get or prototype.get.',
    mutates: false,
    annotations: READ_ANNOTATIONS,
    properties: {
      fileKey: FILE_KEY_PROPERTY,
      nodeId: { type: 'string', minLength: 1, maxLength: 128, description: 'Node id from get_metadata (such as 1:2 or 1-2) or local Futureox node id.' },
      recursive: { type: 'boolean', description: 'Include tracks and interactions for descendants of nodeId that are readable from the current page.' },
    },
    required: ['nodeId', 'fileKey'],
  },
  {
    name: 'get_shader',
    description: 'Read one local authored WGSL shader definition (metadata, uniform parameters and optionally source) when this session exposes shader.get. This is local document data, not the Figma cloud shader library; sessions without shader.get return unsupported_remote_capability without calling the Design API.',
    mutates: false,
    annotations: READ_ANNOTATIONS,
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 256 },
      version: { type: 'string', minLength: 1, maxLength: 256 },
      includeSource: { type: 'boolean' },
    },
    required: ['id'],
  },
  {
    name: 'list_shaders',
    description: 'List local authored WGSL shader effects and fills used by the open document when this session exposes shader.list. This is not the Figma cloud shader library; sessions without shader.list return unsupported_remote_capability without calling the Design API.',
    mutates: false,
    annotations: READ_ANNOTATIONS,
    properties: {
      cursor: { type: 'string', minLength: 1, maxLength: 1024, description: 'Accepted for the Figma shape; not interpreted.' },
    },
    required: [],
  },
  {
    name: 'add_code_connect_map',
    description: 'Map a local component or instance to a code component. This writes the bounded local Code Connect store for the open document (host-persisted when advertised, shared with the desktop Dev Mode panel, process-local fallback otherwise), not the Figma cloud Code Connect store, and never modifies the design document. nodeId must identify a local main component or instance (either its get_metadata id such as 1:2 or its local node id). A mutationId replay returns the earlier result; a different payload for the same mutationId, or a second mapping for the same node and label, returns a conflict unless replace is true.',
    mutates: true,
    annotations: WRITE_ANNOTATIONS,
    properties: {
      fileKey: FILE_KEY_PROPERTY,
      nodeId: { type: 'string', minLength: 1, maxLength: 128, description: 'Component or instance node id from get_metadata (such as 1:2) or local Futureox node id.' },
      source: { type: 'string', minLength: 1, maxLength: 2048 },
      componentName: { type: 'string', minLength: 1, maxLength: 512 },
      label: { type: 'string', minLength: 1, maxLength: 128 },
      snippet: { type: 'string', maxLength: 65536 },
      version: { type: 'string', minLength: 1, maxLength: 256 },
      mutationId: { type: 'string', minLength: 1, maxLength: 128 },
      replace: { type: 'boolean', description: 'Replace an existing mapping for the same nodeId and label after a mapping_conflict.' },
    },
    required: ['nodeId', 'fileKey', 'source', 'componentName', 'label'],
  },
  {
    name: 'send_code_connect_mappings',
    description: 'Confirm suggested Code Connect mappings in the local store (host-persisted when advertised, process-local fallback otherwise). Each mapping must match a live mapping added with add_code_connect_map at the current document revision. A changed document revision returns stale_revision and confirms nothing; an unknown or stale-reference mapping returns not_found. This never modifies the design document or the Figma cloud Code Connect store.',
    mutates: true,
    annotations: WRITE_ANNOTATIONS,
    properties: {
      fileKey: FILE_KEY_PROPERTY,
      mappings: {
        type: 'array', minItems: 1, maxItems: 100,
        items: {
          type: 'object', additionalProperties: true,
          properties: {
            nodeId: { type: 'string', minLength: 1, maxLength: 128, description: 'Component or instance node id from get_metadata (such as 1:2) or local Futureox node id.' },
            source: { type: 'string', minLength: 1, maxLength: 2048 },
            componentName: { type: 'string', minLength: 1, maxLength: 512 },
            label: { type: 'string', minLength: 1, maxLength: 128 },
          },
          required: ['nodeId', 'source', 'componentName', 'label'],
        },
      },
      mutationId: { type: 'string', minLength: 1, maxLength: 128 },
    },
    required: ['fileKey', 'mappings'],
  },
])

export const FIGMA_DESKTOP_TOOL_NAMES = Object.freeze(FIGMA_DESKTOP_TOOL_SPECS.map(spec => spec.name))
export const FIGMA_DESKTOP_WRITE_TOOLS = new Set(['add_code_connect_map', 'send_code_connect_mappings'])
const FIGMA_DESKTOP_READ_TOOLS = new Set(FIGMA_DESKTOP_TOOL_SPECS.filter(spec => !FIGMA_DESKTOP_WRITE_TOOLS.has(spec.name)).map(spec => spec.name))
const SPEC_BY_NAME = new Map(FIGMA_DESKTOP_TOOL_SPECS.map(spec => [spec.name, spec]))

const IGNORED = new Set(['clientFrameworks', 'clientLanguages', 'skillNames', 'dir'])
const FIGMA_NODE_ID = /^(?:I\d+[:-]\d+(?:;\d+[:-]\d+)*|T\d+[:-]\d+(?:;\d+[:-]\d+)*|\d+[:-]\d+)$/
const MOTION_CLIP_LIMIT = 8
// Native summaries do not include track node IDs. Bound detail reads independently of returned clips.
const MOTION_CLIP_SCAN_LIMIT = 16
const MOTION_TRACK_LIMIT = 24
const MOTION_KEYFRAME_LIMIT = 48
const MOTION_KEYFRAME_TOTAL = 600
const MOTION_CSS_CHARS = 65536
const MOTION_PAGE_LIMIT = 5
const MOTION_NODE_LIMIT = 500
const MOTION_PROTOTYPE_EVENTS = 32
const CODE_CONNECT_MAPPINGS = 2000
const CODE_CONNECT_MUTATIONS = 200
const CODE_CONNECT_STORES = 64

/** Fallback per-facade Code Connect map for non-FigmaFacade test doubles.
 * Real FigmaFacade instances own their own `facade.codeConnectStores` Map
 * and clear it on session retirement, grant revocation, and close(). */
const fallbackCodeConnectStores = new WeakMap()

function storesForFacade(facade) {
  if (facade && facade.codeConnectStores instanceof Map) return facade.codeConnectStores
  if (!facade || typeof facade !== 'object') return new Map()
  let stores = fallbackCodeConnectStores.get(facade)
  if (!stores) {
    stores = new Map()
    fallbackCodeConnectStores.set(facade, stores)
  }
  return stores
}

function storeKeyFor(sessionKey, documentId, session = 0) {
  return `${sessionKey ?? ''}\u0000${documentId ?? ''}\u0000${Number.isSafeInteger(session) ? session : 0}`
}

function sessionKeyFor(facade, context) {
  return context?.localSessionId ?? facade?.localSessionId ?? ''
}

export function clearCodeConnectSession(facade, sessionKey) {
  if (!facade || typeof sessionKey !== 'string' || !sessionKey) return
  const stores = storesForFacade(facade)
  const prefix = `${sessionKey}\u0000`
  for (const key of [...stores.keys()]) {
    if (key.startsWith(prefix)) stores.delete(key)
  }
}

function peekDocumentStore(facade, fences, context) {
  const stores = storesForFacade(facade)
  const key = storeKeyFor(sessionKeyFor(facade, context), fences.documentId, fences.session)
  return stores.get(key) ?? null
}

function documentStore(facade, fences, context) {
  const stores = storesForFacade(facade)
  const key = storeKeyFor(sessionKeyFor(facade, context), fences.documentId, fences.session)
  let store = stores.get(key)
  if (store) {
    stores.delete(key)
    stores.set(key, store)
    return store
  }
  while (stores.size >= CODE_CONNECT_STORES) {
    const oldest = stores.keys().next().value
    stores.delete(oldest)
  }
  store = { mappings: new Map(), mutations: new Map(), revision: 0 }
  stores.set(key, store)
  return store
}

function rememberMutation(store, mutationId, fingerprint, response) {
  if (typeof mutationId !== 'string') return
  while (store.mutations.size >= CODE_CONNECT_MUTATIONS) {
    store.mutations.delete(store.mutations.keys().next().value)
  }
  store.mutations.set(mutationId, { fingerprint, response: structuredClone(response) })
}

function replayMutation(store, name, mutationId, fingerprint) {
  if (typeof mutationId !== 'string') return null
  const previous = store.mutations.get(mutationId)
  if (!previous) return null
  if (previous.fingerprint !== fingerprint)
    return failure(name, 'mutation_conflict', `mutationId ${mutationId} was already used with a different payload. Use a new mutationId.`)
  const response = structuredClone(previous.response)
  return { ...response, result: { ...response.result, replayed: true } }
}

/** Connected clientFrameworks values are comma-separated framework names, not Code Connect label enums. */
const FRAMEWORK_LABELS = new Map([
  ['react', 'React'],
  ['vue', 'Vue'],
  ['svelte', 'Svelte'],
  ['webcomponents', 'Web Components'],
  ['web-components', 'Web Components'],
  ['web components', 'Web Components'],
  ['storybook', 'Storybook'],
  ['javascript', 'Javascript'],
  ['js', 'Javascript'],
  ['swift', 'Swift'],
  ['swiftui', 'SwiftUI'],
  ['swift ui', 'SwiftUI'],
  ['swift uikit', 'Swift UIKit'],
  ['uikit', 'Swift UIKit'],
  ['objective-c', 'Objective-C UIKit'],
  ['objective-c uikit', 'Objective-C UIKit'],
  ['objc', 'Objective-C UIKit'],
  ['compose', 'Compose'],
  ['java', 'Java'],
  ['kotlin', 'Kotlin'],
  ['android', 'Android XML Layout'],
  ['android xml layout', 'Android XML Layout'],
  ['flutter', 'Flutter'],
  ['markdown', 'Markdown'],
])

function frameworkValues(frameworks) {
  if (frameworks === undefined || frameworks === null) return null
  if (typeof frameworks === 'string') return frameworks.split(',').map(part => part.trim()).filter(Boolean)
  if (Array.isArray(frameworks)) return frameworks.filter(value => typeof value === 'string' && value.trim())
  return null
}

/** null means use every stored Dev Mode label. `unknown` and an empty list do not filter. */
export function codeConnectLabelFilter(frameworks) {
  const values = frameworkValues(frameworks)
  if (!values) return null
  const labels = new Set()
  for (const value of values) {
    const key = value.trim().toLowerCase()
    if (!key || key === 'unknown') continue
    labels.add(FRAMEWORK_LABELS.get(key) ?? value.trim())
  }
  return labels.size ? labels : null
}

function labelSelected(labels, label) {
  if (typeof label !== 'string') return false
  if (labels.has(label)) return true
  const mapped = FRAMEWORK_LABELS.get(label.trim().toLowerCase())
  return mapped ? labels.has(mapped) : false
}

/** Same label/framework matching used by get_design_context host-store reads. */
export function codeConnectLabelMatches(frameworks, label) {
  const labels = codeConnectLabelFilter(frameworks)
  return !labels || labelSelected(labels, label)
}

/** Fallback store list for get_design_context live validation. */
export function fallbackCodeConnectMappings(documentId, { stores, sessionKey = '', session = 0 } = {}) {
  const store = stores instanceof Map ? stores.get(storeKeyFor(sessionKey, documentId, session)) : null
  return store ? [...store.mappings.values()] : []
}

/** Mappings already stored for these nodes within a scoped Code Connect store.
 * Omit frameworks, or pass `unknown`, to use the stored Dev Mode labels.
 * A comma-separated clientFrameworks string filters by Code Connect label. */
export function codeConnectMappingsFor(documentId, nodeIds, frameworks, { stores, sessionKey = '', session = 0 } = {}) {
  const store = stores instanceof Map ? stores.get(storeKeyFor(sessionKey, documentId, session)) : null
  if (!store || !Array.isArray(nodeIds)) return []
  const wanted = new Set(nodeIds.filter(id => typeof id === 'string'))
  const labels = codeConnectLabelFilter(frameworks)
  const found = []
  for (const mapping of store.mappings.values()) {
    if (!wanted.has(mapping.nodeId) && !wanted.has(mapping.componentId)) continue
    if (labels && !labelSelected(labels, mapping.label)) continue
    found.push({
      nodeId: mapping.nodeId, componentId: mapping.componentId, label: mapping.label,
      componentName: mapping.componentName, source: mapping.source, snippet: mapping.snippet ?? '',
    })
  }
  return found
}

export function isFigmaDesktopTool(name) {
  return FIGMA_DESKTOP_READ_TOOLS.has(name) || FIGMA_DESKTOP_WRITE_TOOLS.has(name)
}

/** Figma cloud/plugin ids use a numeric guid shape. Local Futureox ids are UUIDs. */
export function isFigmaCloudNodeId(value) {
  return typeof value === 'string' && FIGMA_NODE_ID.test(value)
}

const failure = (method, code, message, identity = {}, details) => ({
  ok: false, method, documentId: identity.documentId ?? '', session: identity.session ?? 0, revision: identity.revision ?? 0,
  error: { code, message, ...(details === undefined ? {} : { details }) },
})
const done = (method, identity, result) => ({ ok: true, method, documentId: identity.documentId, session: identity.session, revision: identity.revision, result })
const identityOf = response => ({ documentId: response.documentId, session: response.session, revision: response.revision })
const remap = (response, method) => ({ ...response, method })

function unknownArguments(args, allowed) {
  if (!isRecord(args)) return 'Tool arguments must be an object'
  const extra = Object.keys(args).filter(key => !allowed.has(key) && !IGNORED.has(key))
  if (extra.length) return `Unknown arguments: ${extra.join(', ')}`
  if (!allowed.has('cursor') && args.cursor !== undefined) return 'This tool returns one bounded result. Narrow nodeId instead of passing a cursor.'
  return null
}

function text(value, label, max = 512) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) return `${label} must be a nonempty string of at most ${max} characters`
}

function optionalText(value, label, max = 512) {
  if (value === undefined) return null
  return text(value, label, max)
}

function unsupported(name, capability, hint, identity = {}, details = {}) {
  return failure(name, UNSUPPORTED_REMOTE_CAPABILITY,
    `${name} was not executed. ${capability} is a Figma capability with no local Futureox implementation. ${hint} This call did not contact a remote service.`,
    identity, { capability, docs: FIGMA_DESKTOP_DOC, ...details })
}

function isFigmaShapedNodeId(value) {
  if (typeof value !== 'string') return false
  const normalized = normalizeNodeId(value)
  return isSimpleNodeId(normalized) || isMetadataNodeId(normalized)
}

async function resolveToolNodeId(facade, rawId, context, fences, toolName) {
  if (!isFigmaShapedNodeId(rawId) || typeof facade?.resolveNode !== 'function') {
    return { ok: true, localId: rawId, requestedId: rawId }
  }
  const resolved = await facade.resolveNode(rawId, context, fences, { allowLocalId: true })
  if (typeof resolved.error === 'string') return { ok: false, response: failure(toolName, 'invalid_params', resolved.error, fences) }
  if (!resolved.ok) return { ok: false, response: remap(resolved, toolName) }
  if (resolved.missing) {
    return { ok: false, response: failure(toolName, 'not_found', `Node ${normalizeNodeId(rawId)} is not in this document.`, fences) }
  }
  return { ok: true, localId: resolved.localId, figmaId: resolved.figmaId, requestedId: rawId }
}

function nodePayload(result) {
  if (isRecord(result?.node)) return result.node
  return isRecord(result) ? result : {}
}

function componentIdentity(node) {
  if (!isRecord(node) || (node.instanceOrigin !== undefined && node.instanceOrigin !== null)) return null
  if (isRecord(node.instance) && typeof node.instance.componentId === 'string' && node.instance.componentId) {
    return { componentId: node.instance.componentId, role: 'instance' }
  }
  if (isRecord(node.component) || node.componentSet === true) return { componentId: node.id, role: 'component' }
  return null
}

function protectedPagesOf(fences) {
  return protectedPageIds(fences?.document, { strict: false }).hidden
}

function isNodeOnProtectedPage(pageId, nodeId, doc, hiddenPages) {
  if (!hiddenPages || hiddenPages.size === 0) return false
  if (typeof pageId === 'string' && pageId && hiddenPages.has(pageId)) return true
  if (typeof nodeId === 'string' && nodeId && hiddenPages.has(nodeId)) return true
  if (!pageId && isRecord(doc) && Array.isArray(doc.pages)) {
    const nodes = isRecord(doc.nodes) ? doc.nodes : null
    for (const page of doc.pages) {
      if (!isRecord(page) || typeof page.id !== 'string' || !hiddenPages.has(page.id) || !Array.isArray(page.children)) continue
      const stack = [...page.children]
      const seen = new Set()
      while (stack.length) {
        const cur = stack.pop()
        if (typeof cur !== 'string' || seen.has(cur)) continue
        seen.add(cur)
        if (cur === nodeId) return true
        if (nodes && Object.hasOwn(nodes, cur) && Array.isArray(nodes[cur]?.children)) {
          for (const child of nodes[cur].children) stack.push(child)
        }
      }
    }
  }
  return false
}

export function codeConnectComponentIdentity(node) {
  return componentIdentity(node)
}

async function requestedIds(facade, args, context, name) {
  if (args.nodeId !== undefined) {
    const problem = text(args.nodeId, 'nodeId', 128)
    if (problem) return { failure: failure(name, 'invalid_params', problem) }
    return { ids: [args.nodeId] }
  }
  if (args.nodeIds !== undefined) {
    if (!Array.isArray(args.nodeIds) || !args.nodeIds.length || args.nodeIds.length > 100)
      return { failure: failure(name, 'invalid_params', 'nodeIds must contain 1-100 local node ids') }
    const ids = []
    for (const value of args.nodeIds) {
      const problem = text(value, 'nodeIds[]', 128)
      if (problem) return { failure: failure(name, 'invalid_params', problem) }
      if (!ids.includes(value)) ids.push(value)
    }
    return { ids }
  }
  if (!facade.methodNames.has('selection.get'))
    return { boundary: unsupported(name, 'Figma selection', 'This session does not expose selection.get. Pass nodeId or nodeIds.', {}, { reason: 'no_selection_api' }) }
  const selected = await facade.call('selection.get', {}, context)
  if (!selected.ok) return { failure: remap(selected, name) }
  const ids = Array.isArray(selected.result?.ids) ? selected.result.ids.filter(id => typeof id === 'string' && id.length <= 128) : []
  if (!ids.length) return { failure: failure(name, 'invalid_params', 'No nodes are selected. Pass nodeId or nodeIds.', identityOf(selected)) }
  return { ids, identity: identityOf(selected) }
}

async function readNode(facade, id, context, fence) {
  if (!facade.methodNames.has('node.get')) return { missing: true }
  const node = await facade.call('node.get', { id }, context, fence)
  if (!node.ok) return { response: node }
  const pageId = typeof node.result?.pageId === 'string' && node.result.pageId
    ? node.result.pageId
    : (typeof node.result?.node?.pageId === 'string' && node.result.node.pageId ? node.result.node.pageId : undefined)
  return { node: nodePayload(node.result), pageId, response: node, identity: identityOf(node) }
}

// Instance-specific mappings win for the same framework; other labels
// continue to inherit from the component. Keep insertion order within each ID.
function mappingsForRequestedNode(store, id, componentId) {
  if (!store) return []
  const labels = new Set()
  const found = []
  for (const candidate of new Set([id, componentId])) {
    for (const mapping of store.mappings.values()) {
      if (mapping.nodeId !== candidate || labels.has(mapping.label)) continue
      labels.add(mapping.label)
      found.push(mapping)
    }
  }
  return found
}

function hostHasMethod(facade, name) {
  return Boolean(facade?.methodNames && typeof facade.methodNames.has === 'function' && facade.methodNames.has(name))
}

function hostReadsCodeConnect(facade) {
  return hostHasMethod(facade, 'codeConnect.list')
}

function hostWritesCodeConnect(facade) {
  return hostReadsCodeConnect(facade) && hostHasMethod(facade, 'codeConnect.save')
}

function normalizeHostMappings(result) {
  if (!isRecord(result) || !Array.isArray(result.mappings) || result.mappings.length > CODE_CONNECT_MAPPINGS) return null
  const mappings = []
  const keys = new Set()
  for (const value of result.mappings) {
    if (!isRecord(value) || typeof value.nodeId !== 'string' || !value.nodeId || value.nodeId.length > 128 ||
        typeof value.label !== 'string' || !value.label || value.label.length > 128 ||
        typeof value.componentId !== 'string' || !value.componentId || value.componentId.length > 128 ||
        typeof value.componentName !== 'string' || !value.componentName || value.componentName.length > 512 ||
        typeof value.source !== 'string' || !value.source || value.source.length > 2048 ||
        (value.snippet !== undefined && (typeof value.snippet !== 'string' || value.snippet.length > 65536)) ||
        (value.version !== undefined && (typeof value.version !== 'string' || !value.version || value.version.length > 256)) ||
        !Number.isSafeInteger(value.documentRevision) || value.documentRevision < 0 ||
        (value.confirmed !== undefined && typeof value.confirmed !== 'boolean') ||
        (value.confirmedRevision !== undefined && value.confirmedRevision !== null &&
          (!Number.isSafeInteger(value.confirmedRevision) || value.confirmedRevision < 0))) return null
    const key = `${value.nodeId}\u0000${value.label}`
    if (keys.has(key)) return null
    keys.add(key)
    mappings.push({
      ...value,
      snippet: typeof value.snippet === 'string' ? value.snippet : '',
      confirmed: value.confirmed === true,
      confirmedRevision: value.confirmedRevision ?? null,
    })
  }
  return mappings
}

async function readHostCodeConnectStore(facade, context, fences, toolName) {
  const response = await facade.call('codeConnect.list', {}, context, fences)
  if (!response.ok) return { ok: false, response: remap(response, toolName) }
  const mappings = normalizeHostMappings(response.result)
  if (!mappings) {
    return { ok: false, response: failure(toolName, 'invalid_backend', 'The local Code Connect host returned an invalid mapping list.', fences) }
  }
  return {
    ok: true, mappings,
    catalogRevision: Number.isSafeInteger(response.result?.catalogRevision) ? response.result.catalogRevision : 0,
  }
}

async function saveHostCodeConnectMapping(facade, context, fences, payload, toolName) {
  const response = await facade.call('codeConnect.save', payload, context, fences)
  if (!response.ok) return { ok: false, response: remap(response, toolName) }
  const result = response.result
  if (!isRecord(result) || typeof result.ok !== 'boolean') {
    return { ok: false, response: failure(toolName, 'invalid_backend', 'The local Code Connect host returned an invalid save result.', fences) }
  }
  if (!result.ok) return { ok: true, result }
  const normalized = normalizeHostMappings({ mappings: [result.mapping] })
  if (!normalized?.length) {
    return { ok: false, response: failure(toolName, 'invalid_backend', 'The local Code Connect host returned an invalid mapping.', fences) }
  }
  return { ok: true, result: { ...result, mapping: normalized[0] } }
}

function hostSaveFailure(toolName, outcome, fences) {
  const code = typeof outcome.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(outcome.code) ? outcome.code : 'invalid_backend'
  return failure(toolName, code, 'The local Code Connect host rejected the mapping.', fences,
    outcome.field === undefined ? undefined : { field: outcome.field })
}

async function resolveHostMappingsForNode(facade, context, fences, mappings, id, componentId, requestedNode, requestedPageId, readCache, hiddenPages, { includeInvalid = false } = {}) {
  const candidateIds = componentId && componentId !== id ? [id, componentId] : [id]
  const byLabel = new Map()
  const seen = new Set()
  for (const candidateId of candidateIds) {
    for (const mapping of mappings) {
      if (mapping.nodeId !== candidateId) continue
      const normalizedLabel = mapping.label.trim()
      const identity = `${mapping.nodeId}\u0000${normalizedLabel}`
      if (seen.has(identity)) continue
      seen.add(identity)
      const validity = await validateHostMapping(facade, context, fences, mapping, id, requestedNode, requestedPageId, readCache, hiddenPages)
      const previous = byLabel.get(normalizedLabel)
      if (!previous || (!previous.validity.valid && validity.valid)) byLabel.set(normalizedLabel, { mapping, validity })
    }
  }
  const found = []
  for (const candidateId of candidateIds) {
    for (const mapping of mappings) {
      if (mapping.nodeId !== candidateId) continue
      const selected = byLabel.get(mapping.label.trim())
      if (!selected || selected.mapping !== mapping) continue
      if (!includeInvalid && !selected.validity.valid) continue
      found.push(selected)
    }
  }
  return found
}

function hasLiveNode(node) {
  return isRecord(node) && typeof node.id === 'string' && node.id.length > 0
}

async function readCachedNode(facade, context, fences, id, readCache) {
  if (readCache.has(id)) return readCache.get(id)
  const read = await readNode(facade, id, context, fences)
  const entry = { node: hasLiveNode(read.node) ? read.node : null, pageId: read.pageId }
  readCache.set(id, entry)
  return entry
}

async function validateLiveIdentityComponent(facade, context, fences, identity, readCache) {
  if (!identity || identity.role !== 'instance') return { valid: true }
  const { node: component } = await readCachedNode(facade, context, fences, identity.componentId, readCache)
  if (!component) return { valid: false, invalidReason: 'node_missing' }
  const resolvedIdentity = componentIdentity(component)
  if (!resolvedIdentity || resolvedIdentity.role !== 'component' || resolvedIdentity.componentId !== identity.componentId) {
    return { valid: false, invalidReason: 'component_mismatch' }
  }
  return { valid: true }
}

async function validateHostMapping(facade, context, fences, mapping, requestedId, requestedNode, requestedPageId, readCache, hiddenPages) {
  if (!hasLiveNode(requestedNode)) return { valid: false, invalidReason: 'node_missing' }
  if (isNodeOnProtectedPage(requestedPageId, requestedId, fences.document, hiddenPages)) {
    return { valid: false, invalidReason: 'protected_page' }
  }
  const liveIdentity = componentIdentity(requestedNode)
  if (!liveIdentity) return { valid: false, invalidReason: 'not_a_component' }
  if (mapping.componentId !== liveIdentity.componentId) return { valid: false, invalidReason: 'component_mismatch' }
  const liveComponent = await validateLiveIdentityComponent(facade, context, fences, liveIdentity, readCache)
  if (!liveComponent.valid) return liveComponent
  if (mapping.nodeId === requestedId) return { valid: true }
  if (mapping.nodeId !== liveIdentity.componentId) return { valid: false, invalidReason: 'component_mismatch' }
  const { node: componentNode, pageId: componentPageId } = await readCachedNode(facade, context, fences, mapping.nodeId, readCache)
  if (!componentNode) return { valid: false, invalidReason: 'node_missing' }
  if (isNodeOnProtectedPage(componentPageId, mapping.nodeId, fences.document, hiddenPages)) {
    return { valid: false, invalidReason: 'protected_page' }
  }
  const mainIdentity = componentIdentity(componentNode)
  if (!mainIdentity) return { valid: false, invalidReason: 'not_a_component' }
  if (mainIdentity.componentId !== mapping.componentId) return { valid: false, invalidReason: 'component_mismatch' }
  return { valid: true }
}

async function validateHostStoredRecord(facade, context, fences, record, readCache, hiddenPages) {
  const { node, pageId } = await readCachedNode(facade, context, fences, record.nodeId, readCache)
  if (!node) return { valid: false, invalidReason: 'node_missing' }
  if (isNodeOnProtectedPage(pageId, record.nodeId, fences.document, hiddenPages)) {
    return { valid: false, invalidReason: 'protected_page' }
  }
  const identity = componentIdentity(node)
  if (!identity) return { valid: false, invalidReason: 'not_a_component' }
  if (identity.componentId !== record.componentId) return { valid: false, invalidReason: 'component_mismatch' }
  return validateLiveIdentityComponent(facade, context, fences, identity, readCache)
}

async function codeConnectMap(facade, args, context) {
  const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'nodeIds']))
  if (invalid) return failure('get_code_connect_map', 'invalid_params', invalid)
  const fileKeyProblem = optionalText(args.fileKey, 'fileKey', 512)
  if (fileKeyProblem) return failure('get_code_connect_map', 'invalid_params', fileKeyProblem)
  const target = await requestedIds(facade, args, context, 'get_code_connect_map')
  if (target.failure) return target.failure
  if (target.boundary) return target.boundary
  const fences = await facade.fences(context)
  if (!fences.ok) return remap(fences, 'get_code_connect_map')
  const hiddenPages = protectedPagesOf(fences)
  const useHost = hostReadsCodeConnect(facade)
  let allMappings
  if (useHost) {
    const listed = await readHostCodeConnectStore(facade, context, fences, 'get_code_connect_map')
    if (!listed.ok) return listed.response
    allMappings = listed.mappings
  } else {
    const store = peekDocumentStore(facade, fences, context)
    allMappings = store ? [...store.mappings.values()] : []
  }
  const readCache = new Map()
  const mappings = []
  let totalMappingCount = 0
  const unresolved = []
  const unmapped = []
  for (const requestedId of target.ids.slice(0, 100)) {
    const resolved = await resolveToolNodeId(facade, requestedId, context, fences, 'get_code_connect_map')
    if (!resolved.ok) return resolved.response
    const id = resolved.localId
    const read = await readNode(facade, id, context, fences)
    if (read.response && !read.response.ok) return remap(read.response, 'get_code_connect_map')
    const protectedNode = isNodeOnProtectedPage(read.pageId, id, fences.document, hiddenPages)
    const identity = !protectedNode && read.node ? componentIdentity(read.node) : null
    const found = await resolveHostMappingsForNode(
      facade, context, fences, allMappings, id, identity?.componentId, read.node, read.pageId, readCache, hiddenPages, { includeInvalid: true },
    )
    if (!found.length) {
      if (identity) unmapped.push(requestedId)
      else unresolved.push(requestedId)
      continue
    }
    totalMappingCount += found.length
    let anyValid = false
    for (const entry of found) {
      const mapping = entry.mapping
      const validity = entry.validity
      if (validity.valid) anyValid = true
      if (mappings.length >= 100) continue
      mappings.push({
        requestedNodeId: requestedId, mappingNodeId: mapping.nodeId, componentId: mapping.componentId,
        componentName: mapping.componentName, source: mapping.source, label: mapping.label,
        snippet: mapping.snippet, version: mapping.version, confirmed: mapping.confirmed,
        documentRevision: mapping.documentRevision,
        stale: !validity.valid || mapping.documentRevision !== fences.revision,
        ...(validity.valid ? {} : { invalid: true, invalidReason: validity.invalidReason }),
      })
    }
    if (!anyValid) {
      if (identity) unmapped.push(requestedId)
      else unresolved.push(requestedId)
    }
  }
  if (!mappings.length)
    return unsupported('get_code_connect_map', 'Figma Code Connect mapping for the requested nodes',
      `No local Code Connect mapping exists for ${target.ids.length === 1 ? 'that node' : 'those nodes'}. Call add_code_connect_map to record one.`,
      fences, { mappingCount: 0, requestedNodeIds: target.ids, unmappedNodeIds: unmapped, nonComponentNodeIds: unresolved })
  return done('get_code_connect_map', fences, {
    format: 'futureox.figma-code-connect.v1', mappings, unmappedNodeIds: unmapped, nonComponentNodeIds: unresolved,
    ...(totalMappingCount > mappings.length ? { truncated: true, totalMappingCount } : {}),
    documentRevision: fences.revision,
    ...(useHost
      ? { note: 'Locally persisted Futureox Code Connect mappings shared with the desktop Dev Mode panel, bound to the listed document revision. This is not the Figma cloud Code Connect service.' }
      : { note: 'Session-scoped Futureox Code Connect map bound to this MCP session and the listed document revision. This is not the Figma cloud Code Connect service.' }),
  })
}

async function codeConnectSuggestions(facade, args, context) {
  const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'nodeIds']))
  if (invalid) return failure('get_code_connect_suggestions', 'invalid_params', invalid)
  const fileKeyProblem = optionalText(args.fileKey, 'fileKey', 512)
  if (fileKeyProblem) return failure('get_code_connect_suggestions', 'invalid_params', fileKeyProblem)
  const target = await requestedIds(facade, args, context, 'get_code_connect_suggestions')
  if (target.failure) return target.failure
  if (target.boundary) return target.boundary
  const fences = await facade.fences(context)
  if (!fences.ok) return remap(fences, 'get_code_connect_suggestions')
  if (!facade.methodNames.has('node.get'))
    return unsupported('get_code_connect_suggestions', 'Figma Code Connect suggestions',
      'This session does not expose node.get, so local component identity cannot be read.', fences)
  const hiddenPages = protectedPagesOf(fences)
  const useHost = hostReadsCodeConnect(facade)
  let allMappings
  if (useHost) {
    const listed = await readHostCodeConnectStore(facade, context, fences, 'get_code_connect_suggestions')
    if (!listed.ok) return listed.response
    allMappings = listed.mappings
  } else {
    const store = peekDocumentStore(facade, fences, context)
    allMappings = store ? [...store.mappings.values()] : []
  }
  const readCache = new Map()
  const suggestions = []
  let totalSuggestionCount = 0
  const ignored = []
  for (const requestedId of target.ids.slice(0, 100)) {
    const resolved = await resolveToolNodeId(facade, requestedId, context, fences, 'get_code_connect_suggestions')
    if (!resolved.ok) return resolved.response
    const id = resolved.localId
    const read = await readNode(facade, id, context, fences)
    if (read.response && !read.response.ok) return remap(read.response, 'get_code_connect_suggestions')
    if (isNodeOnProtectedPage(read.pageId, id, fences.document, hiddenPages)) {
      ignored.push(requestedId)
      continue
    }
    const node = read.node ?? {}
    const identity = componentIdentity(node)
    if (!identity) { ignored.push(requestedId); continue }
    readCache.set(id, { node: read.node, pageId: read.pageId })
    const liveComponent = await validateLiveIdentityComponent(facade, context, fences, identity, readCache)
    if (!liveComponent.valid) { ignored.push(requestedId); continue }
    const storedMappings = (await resolveHostMappingsForNode(
      facade, context, fences, allMappings, id, identity.componentId, read.node, read.pageId, readCache, hiddenPages, { includeInvalid: false },
    )).map(entry => entry.mapping)
    for (const stored of storedMappings.length ? storedMappings : [null]) {
      if (stored?.confirmed) continue
      totalSuggestionCount += 1
      if (suggestions.length >= 100) continue
      suggestions.push({
        nodeId: requestedId, componentId: identity.componentId, role: identity.role,
        componentName: stored?.componentName ?? (typeof node.name === 'string' ? node.name : ''),
        source: stored?.source ?? null, label: stored?.label ?? null,
        status: stored ? 'suggested' : 'unmapped',
        note: stored
          ? 'Confirm with send_code_connect_mappings at the same document revision.'
          : 'No local code mapping data exists for this component. add_code_connect_map records one; no source was invented.',
      })
    }
  }
  if (!suggestions.length) {
    if (ignored.length)
      return unsupported('get_code_connect_suggestions', 'Figma Code Connect suggestions',
        'The requested nodes are not local components or instances, so there is nothing to suggest.', fences,
        { ignoredNodeIds: ignored })
    return done('get_code_connect_suggestions', fences, {
      format: 'futureox.figma-code-connect-suggestions.v1', suggestions: [], ignoredNodeIds: ignored,
      status: 'all_mapped', documentRevision: fences.revision,
      note: 'Every requested component already has a confirmed local Code Connect mapping.',
    })
  }
  return done('get_code_connect_suggestions', fences, {
    format: 'futureox.figma-code-connect-suggestions.v1', suggestions, ignoredNodeIds: ignored,
    ...(totalSuggestionCount > suggestions.length ? { truncated: true, totalSuggestionCount } : {}),
    status: 'suggestions', documentRevision: fences.revision,
    ...(useHost
      ? { note: 'Suggestions come from local component identity and the locally persisted Code Connect store. This is not the Figma cloud Code Connect suggestion engine.' }
      : { note: 'Suggestions come from local component identity and the session-scoped Code Connect map. This is not the Figma cloud Code Connect suggestion engine.' }),
  })
}

function mappingFingerprint(value, resolvedNodeId) {
  return JSON.stringify([resolvedNodeId, value.source, value.componentName, value.label, value.snippet ?? null, value.version ?? null, value.replace === true])
}

async function addCodeConnectMap(facade, args, context) {
  const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'source', 'componentName', 'label', 'snippet', 'version', 'mutationId', 'replace']))
  if (invalid) return failure('add_code_connect_map', 'invalid_params', invalid)
  for (const [key, max] of [['fileKey', 512], ['nodeId', 128], ['source', 2048], ['componentName', 512], ['label', 128]]) {
    const problem = text(args[key], key, max)
    if (problem) return failure('add_code_connect_map', 'invalid_params', problem)
  }
  if (args.snippet !== undefined && (typeof args.snippet !== 'string' || args.snippet.length > 65536))
    return failure('add_code_connect_map', 'invalid_params', 'snippet must be a string of at most 65536 characters')
  const versionProblem = optionalText(args.version, 'version', 256)
  if (versionProblem) return failure('add_code_connect_map', 'invalid_params', versionProblem)
  if (args.mutationId !== undefined && (typeof args.mutationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(args.mutationId)))
    return failure('add_code_connect_map', 'invalid_params', 'mutationId must be 1-128 ASCII letters, digits, hyphens, or underscores')
  if (args.replace !== undefined && typeof args.replace !== 'boolean')
    return failure('add_code_connect_map', 'invalid_params', 'replace must be a boolean')
  if (facade.scope !== 'write')
    return failure('add_code_connect_map', 'read_only', 'This connection is read-only. Enable read and edit access to write Code Connect mappings.')

  const source = args.source.trim()
  const componentName = args.componentName.trim()
  const label = args.label.trim()
  const version = args.version === undefined ? undefined : args.version.trim()
  const normalized = { ...args, source, componentName, label, version }

  const fences = await facade.fences(context)
  if (!fences.ok) return remap(fences, 'add_code_connect_map')
  const hiddenPages = protectedPagesOf(fences)
  const store = documentStore(facade, fences, context)
  const resolved = await resolveToolNodeId(facade, args.nodeId, context, fences, 'add_code_connect_map')
  if (!resolved.ok) return resolved.response
  const localId = resolved.localId
  const fingerprint = mappingFingerprint(normalized, localId)
  const replay = replayMutation(store, 'add_code_connect_map', args.mutationId, fingerprint)
  if (replay) return replay
  const read = await readNode(facade, localId, context, fences)
  if (read.response && !read.response.ok) return remap(read.response, 'add_code_connect_map')
  if (!read.node)
    return failure('add_code_connect_map', 'method_unavailable', 'node.get is not available in this Design API session, so component identity cannot be verified.', fences)
  if (isNodeOnProtectedPage(read.pageId, localId, fences.document, hiddenPages))
    return failure('add_code_connect_map', 'not_found', 'Nodes on external read-only library, internal, or auxiliary pages cannot be mapped.', fences)
  const identity = componentIdentity(read.node)
  if (!identity)
    return failure('add_code_connect_map', 'not_a_component', 'nodeId must identify a local main component or instance. Plain layers have no Code Connect mapping.', fences)
  const readCache = new Map([[localId, { node: read.node, pageId: read.pageId }]])
  const liveComponent = await validateLiveIdentityComponent(facade, context, fences, identity, readCache)
  if (!liveComponent.valid)
    return failure(
      'add_code_connect_map',
      liveComponent.invalidReason === 'node_missing' ? 'not_found' : 'not_a_component',
      'Instance componentId does not reference a live local component.',
      fences,
      { reason: liveComponent.invalidReason },
    )
  const key = `${localId}\u0000${label}`
  if (hostWritesCodeConnect(facade)) {
    const listed = await readHostCodeConnectStore(facade, context, fences, 'add_code_connect_map')
    if (!listed.ok) return listed.response
    const hostMappings = listed.mappings
    const existing = hostMappings.find(mapping => mapping.nodeId === localId && mapping.label.trim() === label)
    if (existing) {
      const same = existing.componentId === identity.componentId &&
        existing.source.trim() === source && existing.componentName.trim() === componentName &&
        (existing.snippet ?? '') === (args.snippet ?? '') &&
        (existing.version?.trim() ?? null) === (version ?? null)
      if (!same && args.replace !== true)
        return failure('add_code_connect_map', 'mapping_conflict',
          'A different local Code Connect mapping already exists for this nodeId and label. Pass the identical mapping, or replace: true to update it.',
          fences, { existing: { nodeId: existing.nodeId, componentName: existing.componentName, source: existing.source, label: existing.label, documentRevision: existing.documentRevision } })
      if (same) {
        const refreshed = existing.documentRevision !== fences.revision
        let current = existing
        if (refreshed) {
          const saved = await saveHostCodeConnectMapping(facade, context, fences, {
            nodeId: existing.nodeId, label, componentId: existing.componentId,
            componentName, source,
            ...(existing.snippet ? { snippet: existing.snippet } : {}),
            ...(version !== undefined ? { version } : {}),
            documentRevision: fences.revision,
          }, 'add_code_connect_map')
          if (!saved.ok) return saved.response
          if (!saved.result.ok) return hostSaveFailure('add_code_connect_map', saved.result, fences)
          current = saved.result.mapping
        }
        const response = done('add_code_connect_map', fences, {
          format: 'futureox.figma-code-connect.v1', mapping: publicMapping(current), stored: false, unchanged: !refreshed,
          refreshed, documentRevision: fences.revision,
          note: refreshed
            ? 'The identical local Code Connect mapping was rebound to the current document revision and must be confirmed again.'
            : 'The identical local Code Connect mapping already exists at this document revision. Nothing changed.',
        })
        rememberMutation(store, args.mutationId, fingerprint, response)
        return response
      }
    }
    if (!existing && hostMappings.length >= CODE_CONNECT_MAPPINGS) {
      const oldest = hostMappings[0]
      const removed = await facade.call('codeConnect.remove', { nodeId: oldest.nodeId, label: oldest.label }, context, fences)
      if (!removed.ok) return remap(removed, 'add_code_connect_map')
    }
    const saved = await saveHostCodeConnectMapping(facade, context, fences, {
      nodeId: localId, label, componentId: identity.componentId,
      componentName, source,
      ...(args.snippet === undefined ? {} : { snippet: args.snippet }),
      ...(version === undefined ? {} : { version }),
      documentRevision: fences.revision,
      ...(existing && args.replace === true ? { replace: true } : {}),
    }, 'add_code_connect_map')
    if (!saved.ok) return saved.response
    if (!saved.result.ok) return hostSaveFailure('add_code_connect_map', saved.result, fences)
    const mapping = saved.result.mapping
    const response = done('add_code_connect_map', fences, {
      format: 'futureox.figma-code-connect.v1', mapping: publicMapping(mapping), stored: true,
      replaced: existing !== undefined, documentRevision: fences.revision,
      note: 'Stored in the local persistent Futureox Code Connect store for this document. The design document was not modified and no Figma cloud service was contacted.',
    })
    rememberMutation(store, args.mutationId, fingerprint, response)
    return response
  }
  const existing = store.mappings.get(key)
  if (existing) {
    const same = existing.componentId === identity.componentId &&
      existing.source === source && existing.componentName === componentName &&
      (existing.snippet ?? '') === (args.snippet ?? '') && (existing.version ?? null) === (version ?? null)
    if (!same && args.replace !== true)
      return failure('add_code_connect_map', 'mapping_conflict',
        'A different local Code Connect mapping already exists for this nodeId and label. Pass the identical mapping, or replace: true to update it.',
        fences, { existing: { nodeId: existing.nodeId, componentName: existing.componentName, source: existing.source, label: existing.label, documentRevision: existing.documentRevision } })
    if (same) {
      const refreshed = existing.documentRevision !== fences.revision
      if (refreshed) {
        store.revision += 1
        existing.documentRevision = fences.revision
        existing.catalogRevision = store.revision
        existing.confirmed = false
        existing.confirmedRevision = null
      }
      const response = done('add_code_connect_map', fences, {
        format: 'futureox.figma-code-connect.v1', mapping: publicMapping(existing), stored: false, unchanged: !refreshed,
        refreshed, documentRevision: fences.revision,
        note: refreshed
          ? 'The identical local Code Connect mapping was rebound to the current document revision and must be confirmed again.'
          : 'The identical local Code Connect mapping already exists at this document revision. Nothing changed.',
      })
      rememberMutation(store, args.mutationId, fingerprint, response)
      return response
    }
  }
  while (store.mappings.size >= CODE_CONNECT_MAPPINGS && !store.mappings.has(key)) {
    store.mappings.delete(store.mappings.keys().next().value)
  }
  store.revision += 1
  const mapping = {
    id: randomUUID(), documentId: fences.documentId, nodeId: localId, componentId: identity.componentId,
    componentName, source, label,
    snippet: args.snippet, version, documentRevision: fences.revision,
    catalogRevision: store.revision, confirmed: false, confirmedRevision: null,
  }
  store.mappings.set(key, mapping)
  const response = done('add_code_connect_map', fences, {
    format: 'futureox.figma-code-connect.v1', mapping: publicMapping(mapping), stored: true,
    replaced: existing !== undefined, documentRevision: fences.revision,
    note: 'Stored in the session-scoped Futureox Code Connect map for this document. The design document was not modified and no Figma cloud service was contacted.',
  })
  rememberMutation(store, args.mutationId, fingerprint, response)
  return response
}

function publicMapping(mapping) {
  return {
    nodeId: mapping.nodeId, componentId: mapping.componentId, componentName: mapping.componentName,
    source: mapping.source, label: mapping.label, snippet: mapping.snippet, version: mapping.version,
    confirmed: mapping.confirmed, documentRevision: mapping.documentRevision, catalogRevision: mapping.catalogRevision,
  }
}

function sendFingerprint(mappings) {
  return JSON.stringify(mappings.map(value => [value.nodeId, value.source, value.componentName, value.label]))
}

async function sendCodeConnectMappings(facade, args, context) {
  const invalid = unknownArguments(args, new Set(['fileKey', 'mappings', 'mutationId']))
  if (invalid) return failure('send_code_connect_mappings', 'invalid_params', invalid)
  const fileKeyProblem = text(args.fileKey, 'fileKey', 512)
  if (fileKeyProblem) return failure('send_code_connect_mappings', 'invalid_params', fileKeyProblem)
  if (!Array.isArray(args.mappings) || !args.mappings.length || args.mappings.length > 100)
    return failure('send_code_connect_mappings', 'invalid_params', 'mappings must contain 1-100 mapping objects')
  for (const [index, value] of args.mappings.entries()) {
    if (!isRecord(value)) return failure('send_code_connect_mappings', 'invalid_params', `mappings[${index}] must be an object`)
    for (const [key, max] of [['nodeId', 128], ['source', 2048], ['componentName', 512], ['label', 128]]) {
      const problem = text(value[key], `mappings[${index}].${key}`, max)
      if (problem) return failure('send_code_connect_mappings', 'invalid_params', problem)
    }
  }
  if (args.mutationId !== undefined && (typeof args.mutationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(args.mutationId)))
    return failure('send_code_connect_mappings', 'invalid_params', 'mutationId must be 1-128 ASCII letters, digits, hyphens, or underscores')
  if (facade.scope !== 'write')
    return failure('send_code_connect_mappings', 'read_only', 'This connection is read-only. Enable read and edit access to confirm Code Connect mappings.')

  const fences = await facade.fences(context)
  if (!fences.ok) return remap(fences, 'send_code_connect_mappings')
  const hiddenPages = protectedPagesOf(fences)
  const store = documentStore(facade, fences, context)
  const resolvedMappings = []
  for (const value of args.mappings) {
    const resolved = await resolveToolNodeId(facade, value.nodeId, context, fences, 'send_code_connect_mappings')
    if (!resolved.ok) return resolved.response
    resolvedMappings.push({
      ...value,
      nodeId: resolved.localId,
      source: value.source.trim(),
      componentName: value.componentName.trim(),
      label: value.label.trim(),
    })
  }
  const fingerprint = sendFingerprint(resolvedMappings)
  const replay = replayMutation(store, 'send_code_connect_mappings', args.mutationId, fingerprint)
  if (replay) return replay
  if (hostWritesCodeConnect(facade)) {
    const listed = await readHostCodeConnectStore(facade, context, fences, 'send_code_connect_mappings')
    if (!listed.ok) return listed.response
    const readCache = new Map()
    const records = []
    for (const [index, value] of resolvedMappings.entries()) {
      const record = listed.mappings.find(mapping => mapping.nodeId === value.nodeId && mapping.label.trim() === value.label)
      if (!record)
        return failure('send_code_connect_mappings', 'not_found',
          `mappings[${index}] does not match a local Code Connect mapping. Add it with add_code_connect_map first.`,
          fences, { index, nodeId: value.nodeId, label: value.label })
      const same = record.source.trim() === value.source && record.componentName.trim() === value.componentName
      if (!same)
        return failure('send_code_connect_mappings', 'mapping_conflict',
          `mappings[${index}] does not match the stored source or componentName for this nodeId and label.`,
          fences, { index, stored: { source: record.source, componentName: record.componentName } })
      if (record.documentRevision !== fences.revision)
        return failure('send_code_connect_mappings', 'stale_revision',
          'The document changed after this mapping was added, so the mapping revision no longer matches. Re-add the mapping at the current revision before confirming.',
          fences, { index, mappingRevision: record.documentRevision, currentRevision: fences.revision })
      const validity = await validateHostStoredRecord(facade, context, fences, record, readCache, hiddenPages)
      if (!validity.valid)
        return failure('send_code_connect_mappings', 'not_found',
          `mappings[${index}] no longer matches a live component or instance. Re-add the mapping at the current revision before confirming.`,
          fences, { index, nodeId: value.nodeId, label: value.label, reason: validity.invalidReason })
      records.push(record)
    }
    const changed = new Set(records.filter(record => !record.confirmed || record.confirmedRevision !== fences.revision))
    const confirmedRecords = []
    for (const record of records) {
      if (!changed.has(record)) {
        confirmedRecords.push(record)
        continue
      }
      const saved = await saveHostCodeConnectMapping(facade, context, fences, {
        nodeId: record.nodeId, label: record.label, componentId: record.componentId,
        componentName: record.componentName, source: record.source, snippet: record.snippet,
        ...(record.version === undefined ? {} : { version: record.version }),
        documentRevision: fences.revision, confirmed: true, confirmedRevision: fences.revision,
      }, 'send_code_connect_mappings')
      if (!saved.ok) return saved.response
      if (!saved.result.ok) return hostSaveFailure('send_code_connect_mappings', saved.result, fences)
      confirmedRecords.push(saved.result.mapping)
    }
    const confirmedCount = records.filter(record => changed.has(record)).length
    const response = done('send_code_connect_mappings', fences, {
      format: 'futureox.figma-code-connect.v1', mappings: confirmedRecords.map(publicMapping),
      confirmed: confirmedCount, unchanged: records.length - confirmedCount, documentRevision: fences.revision,
      note: 'Confirmed the locally persisted Futureox Code Connect mappings at this document revision. The design document was not modified and no Figma cloud service was contacted.',
    })
    rememberMutation(store, args.mutationId, fingerprint, response)
    return response
  }
  const readCache = new Map()
  const records = []
  for (const [index, value] of resolvedMappings.entries()) {
    const record = store.mappings.get(`${value.nodeId}\u0000${value.label}`)
    if (!record)
      return failure('send_code_connect_mappings', 'not_found',
        `mappings[${index}] does not match a local Code Connect mapping. Add it with add_code_connect_map first.`,
        fences, { index, nodeId: value.nodeId, label: value.label })
    const same = record.source === value.source && record.componentName === value.componentName
    if (!same)
      return failure('send_code_connect_mappings', 'mapping_conflict',
        `mappings[${index}] does not match the stored source or componentName for this nodeId and label.`,
        fences, { index, stored: { source: record.source, componentName: record.componentName } })
    if (record.documentRevision !== fences.revision)
      return failure('send_code_connect_mappings', 'stale_revision',
        'The document changed after this mapping was added, so the mapping revision no longer matches. Re-add the mapping at the current revision before confirming.',
        fences, { index, mappingRevision: record.documentRevision, currentRevision: fences.revision })
    const validity = await validateHostStoredRecord(facade, context, fences, record, readCache, hiddenPages)
    if (!validity.valid)
      return failure('send_code_connect_mappings', 'not_found',
        `mappings[${index}] no longer matches a live component or instance. Re-add the mapping at the current revision before confirming.`,
        fences, { index, nodeId: value.nodeId, label: value.label, reason: validity.invalidReason })
    records.push(record)
  }
  const changed = records.filter(record => !record.confirmed || record.confirmedRevision !== fences.revision)
  for (const record of changed) {
    record.confirmed = true
    record.confirmedRevision = fences.revision
  }
  store.revision += 1
  for (const record of changed) record.catalogRevision = store.revision
  const response = done('send_code_connect_mappings', fences, {
    format: 'futureox.figma-code-connect.v1', mappings: records.map(publicMapping),
    confirmed: changed.length, unchanged: records.length - changed.length, documentRevision: fences.revision,
    note: 'Confirmed the session-scoped Futureox Code Connect map at this document revision. The design document was not modified and no Figma cloud service was contacted.',
  })
  rememberMutation(store, args.mutationId, fingerprint, response)
  return response
}

const STANDARD_CSS_EASINGS = new Set(['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'])
const NAMED_CUBIC_EASINGS = Object.freeze({
  'ease-in-sine': [0.12, 0, 0.39, 0],
  'ease-out-sine': [0.61, 1, 0.88, 1],
  'ease-in-out-sine': [0.37, 0, 0.63, 1],
  'ease-in-quad': [0.11, 0, 0.5, 0],
  'ease-out-quad': [0.5, 1, 0.89, 1],
  'ease-in-out-quad': [0.45, 0, 0.55, 1],
  'ease-in-cubic': [0.32, 0, 0.67, 0],
  'ease-out-cubic': [0.33, 1, 0.68, 1],
  'ease-in-out-cubic': [0.65, 0, 0.35, 1],
  'ease-in-quart': [0.5, 0, 0.75, 0],
  'ease-out-quart': [0.25, 1, 0.5, 1],
  'ease-in-out-quart': [0.76, 0, 0.24, 1],
  'ease-in-quint': [0.64, 0, 0.78, 0],
  'ease-out-quint': [0.22, 1, 0.36, 1],
  'ease-in-out-quint': [0.83, 0, 0.17, 1],
  'ease-in-expo': [0.7, 0, 0.84, 0],
  'ease-out-expo': [0.16, 1, 0.3, 1],
  'ease-in-out-expo': [0.87, 0, 0.13, 1],
  'ease-in-circ': [0.55, 0, 1, 0.45],
  'ease-out-circ': [0, 0.55, 0.45, 1],
  'ease-in-out-circ': [0.85, 0, 0.15, 1],
})

function fmtCssNumber(value, digits = 4) {
  const rounded = Number(value.toFixed(digits))
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

function cssTimingFunction(easing, diagnostics, clipId, nodeId, channel) {
  if (!isRecord(easing)) return ''
  if (easing.kind === 'linear') return 'linear'
  if (easing.kind === 'hold') return 'steps(1, end)'
  if (easing.kind === 'cubic') {
    const nums = [easing.x1, easing.y1, easing.x2, easing.y2]
    if (nums.every(Number.isFinite)) {
      return `cubic-bezier(${nums.map(n => fmtCssNumber(n, 4)).join(', ')})`
    }
    diagnostics.push({
      clipId, nodeId, kind: 'unsupported_easing', ...(channel ? { property: channel } : {}),
      message: `Invalid cubic easing parameters on ${nodeId}; omitted from CSS.`,
    })
    return ''
  }
  if (easing.kind === 'named' && typeof easing.name === 'string') {
    if (STANDARD_CSS_EASINGS.has(easing.name)) return easing.name
    if (Object.hasOwn(NAMED_CUBIC_EASINGS, easing.name)) {
      const [x1, y1, x2, y2] = NAMED_CUBIC_EASINGS[easing.name]
      return `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`
    }
    diagnostics.push({
      clipId, nodeId, kind: 'unsupported_easing', ...(channel ? { property: channel } : {}),
      message: `Unsupported named easing "${easing.name}" on ${nodeId} has no standard CSS mapping; omitted from CSS.`,
    })
    return ''
  }
  if (easing.kind === 'spring') {
    diagnostics.push({
      clipId, nodeId, kind: 'unsupported_easing', ...(channel ? { property: channel } : {}),
      message: `Spring easing on ${nodeId} has no exact CSS cubic-bezier equivalent; preserved in structured JSON.`,
    })
    return ''
  }
  return ''
}

function cssDeclarationForProperty(propName, value) {
  if (propName === 'cornerRadius' && Number.isFinite(value)) {
    return [`border-radius: ${fmtCssNumber(value)}px`]
  }
  if (propName === 'radii' && Array.isArray(value) && value.length === 4 && value.every(Number.isFinite)) {
    const formatted = value.map(v => `${fmtCssNumber(v)}px`)
    const unique = new Set(formatted)
    return [`border-radius: ${unique.size === 1 ? formatted[0] : formatted.join(' ')}`]
  }
  if (propName === 'opacity' && Number.isFinite(value)) {
    return [`opacity: ${fmtCssNumber(value, 4)}`]
  }
  if (propName === 'width' && Number.isFinite(value)) {
    return [`width: ${fmtCssNumber(value)}px`]
  }
  if (propName === 'height' && Number.isFinite(value)) {
    return [`height: ${fmtCssNumber(value)}px`]
  }
  if (propName === 'size' && isRecord(value) && Number.isFinite(value.width) && Number.isFinite(value.height)) {
    return [`width: ${fmtCssNumber(value.width)}px`, `height: ${fmtCssNumber(value.height)}px`]
  }
  if (propName === 'position' && isRecord(value) && Number.isFinite(value.x) && Number.isFinite(value.y)) {
    return [`translate: ${fmtCssNumber(value.x)}px ${fmtCssNumber(value.y)}px`]
  }
  if (propName === 'rotation' && Number.isFinite(value)) {
    return [`rotate: ${fmtCssNumber(value)}deg`]
  }
  if (propName === 'scale') {
    if (Number.isFinite(value)) {
      return [`scale: ${fmtCssNumber(value, 4)}`]
    }
    if (isRecord(value) && Number.isFinite(value.x) && Number.isFinite(value.y)) {
      const sx = fmtCssNumber(value.x, 4)
      const sy = fmtCssNumber(value.y, 4)
      return [`scale: ${sx === sy ? sx : `${sx} ${sy}`}`]
    }
    if (Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)) {
      const sx = fmtCssNumber(value[0], 4)
      const sy = fmtCssNumber(value[1], 4)
      return [`scale: ${sx === sy ? sx : `${sx} ${sy}`}`]
    }
    return null
  }
  if (propName === 'fills' && Array.isArray(value)) {
    const visible = value.filter(paint => isRecord(paint) && paint.visible !== false)
    if (visible.length === 1 && visible[0].kind === 'solid' && typeof visible[0].color === 'string' &&
      visible[0].color.trim() && (visible[0].opacity === undefined || visible[0].opacity === 1)) {
      return [`background-color: ${visible[0].color.trim()}`]
    }
    return null
  }
  return null
}

function decomposeOrthogonalTransform2d(transform) {
  const m = Array.isArray(transform) && transform.length === 6 ? transform : [1, 0, 0, 1, 0, 0]
  if (!m.every(Number.isFinite)) return null
  const [a, b, c, d, tx, ty] = m
  const sx = Math.hypot(a, b)
  const sy = Math.hypot(c, d)
  const det = a * d - b * c
  if (sx <= 1e-6 || sy <= 1e-6 || det <= 0) return null
  if (Math.abs(a * c + b * d) > 1e-4 * sx * sy) return null
  const deg = Math.atan2(b, a) * (180 / Math.PI)
  return { tx, ty, deg, sx, sy }
}

function cssPropertyName(declaration) {
  const colon = declaration.indexOf(':')
  return colon > 0 ? declaration.slice(0, colon).trim() : declaration.trim()
}

function cssForTrack(clip, track, diagnostics) {
  const stem = `futureox-${String(clip.id ?? 'clip').replace(/[^A-Za-z0-9_-]/g, '-')}-${String(track.nodeId).replace(/[^A-Za-z0-9_-]/g, '-')}`
  const repeat = clip.repeat === 'loop' ? 'infinite' : clip.repeat === 'alternate' ? 'infinite alternate' : '1'
  const blocks = []
  const animationSpecs = []
  const claimedCssProperties = new Set()

  const propertyEntries = []
  const mappablePropNames = new Set()
  if (isRecord(track.properties)) {
    for (const [propName, propFrames] of Object.entries(track.properties)) {
      if (!Array.isArray(propFrames) || !propFrames.length) continue
      const frameDeclarations = []
      let supported = true
      for (const kf of propFrames) {
        const declarations = cssDeclarationForProperty(propName, kf.value)
        if (!declarations) {
          supported = false
          break
        }
        frameDeclarations.push({ kf, declarations })
      }
      if (supported && frameDeclarations.length) mappablePropNames.add(propName)
      propertyEntries.push({ propName, supported: supported && frameDeclarations.length > 0, frameDeclarations })
    }
  }

  const hasPropPosition = mappablePropNames.has('position')
  const hasPropRotation = mappablePropNames.has('rotation')
  const hasPropScale = mappablePropNames.has('scale')
  const hasPropTransformChannel = hasPropPosition || hasPropRotation || hasPropScale
  const hasPropOpacity = mappablePropNames.has('opacity')
  const hasPropWidth = mappablePropNames.has('width') || mappablePropNames.has('size')
  const hasPropHeight = mappablePropNames.has('height') || mappablePropNames.has('size')

  let transformMatrixLocked = false
  if (Array.isArray(track.keyframes) && track.keyframes.length > 0) {
    const values = track.keyframes.map(keyframe => keyframe.value ?? keyframe)
    const distinctCount = list => new Set(list.filter(Number.isFinite).map(v => fmtCssNumber(v, 4))).size
    const includeWidth = distinctCount(values.map(v => v?.width)) > 1
    const includeHeight = distinctCount(values.map(v => v?.height)) > 1
    const baseHasOpacity = values.some(v => Number.isFinite(v?.opacity))

    const emitOpacityInBase = baseHasOpacity && !hasPropOpacity
    if (baseHasOpacity && hasPropOpacity) {
      diagnostics.push({
        clipId: clip.id,
        nodeId: track.nodeId,
        property: 'opacity',
        kind: 'css_property_conflict',
        message: `Property track "opacity" on node "${track.nodeId}" supersedes base track.keyframes opacity; omitted opacity from base @keyframes to avoid CSS cascade overwrite.`,
      })
    }
    const emitWidthInBase = includeWidth && !hasPropWidth
    if (includeWidth && hasPropWidth) {
      diagnostics.push({
        clipId: clip.id,
        nodeId: track.nodeId,
        property: 'width',
        kind: 'css_property_conflict',
        message: `Property track overriding "width" on node "${track.nodeId}" supersedes base track.keyframes width; omitted width from base @keyframes to avoid CSS cascade overwrite.`,
      })
    }
    const emitHeightInBase = includeHeight && !hasPropHeight
    if (includeHeight && hasPropHeight) {
      diagnostics.push({
        clipId: clip.id,
        nodeId: track.nodeId,
        property: 'height',
        kind: 'css_property_conflict',
        message: `Property track overriding "height" on node "${track.nodeId}" supersedes base track.keyframes height; omitted height from base @keyframes to avoid CSS cascade overwrite.`,
      })
    }

    let decomposedFrames = null
    let emitBaseTranslate = false
    let emitBaseRotate = false
    let emitBaseScale = false
    let emitBaseMatrix = !hasPropTransformChannel
    if (hasPropTransformChannel) {
      const parsed = values.map(v => decomposeOrthogonalTransform2d(v?.transform))
      if (parsed.every(Boolean)) {
        decomposedFrames = parsed
        const hasBaseTranslation = parsed.some(t => Math.abs(t.tx) > 1e-4 || Math.abs(t.ty) > 1e-4)
        const hasBaseRotation = parsed.some(t => Math.abs(t.deg) > 1e-4)
        const hasBaseScale = parsed.some(t => Math.abs(t.sx - 1) > 1e-4 || Math.abs(t.sy - 1) > 1e-4)
        if (hasPropPosition && hasBaseTranslation) {
          diagnostics.push({
            clipId: clip.id,
            nodeId: track.nodeId,
            property: 'position',
            kind: 'css_property_conflict',
            message: `Property track "position" on node "${track.nodeId}" supersedes base track.keyframes translation; omitted base translation from @keyframes to avoid double-transform/overwrite.`,
          })
        }
        if (hasPropRotation && hasBaseRotation) {
          diagnostics.push({
            clipId: clip.id,
            nodeId: track.nodeId,
            property: 'rotation',
            kind: 'css_property_conflict',
            message: `Property track "rotation" on node "${track.nodeId}" supersedes base track.keyframes rotation; omitted base rotation from @keyframes to avoid double-transform/overwrite.`,
          })
        }
        if (hasPropScale && hasBaseScale) {
          diagnostics.push({
            clipId: clip.id,
            nodeId: track.nodeId,
            property: 'scale',
            kind: 'css_property_conflict',
            message: `Property track "scale" on node "${track.nodeId}" supersedes base track.keyframes scale; omitted base scale from @keyframes to avoid double-transform/overwrite.`,
          })
        }
        emitBaseTranslate = !hasPropPosition && hasBaseTranslation
        emitBaseRotate = !hasPropRotation && hasBaseRotation
        emitBaseScale = !hasPropScale && hasBaseScale
      } else {
        emitBaseMatrix = true
        transformMatrixLocked = true
      }
    }

    const frames = []
    const baseClaimed = new Set()
    for (let i = 0; i < track.keyframes.length; i++) {
      const keyframe = track.keyframes[i]
      const percent = clip.durationMs > 0 ? Math.min(100, Math.max(0, keyframe.timeMs / clip.durationMs * 100)) : 0
      const value = keyframe.value ?? keyframe
      const declarations = []
      if (emitBaseMatrix) {
        const transform = Array.isArray(value?.transform) && value.transform.length === 6 ? value.transform : [1, 0, 0, 1, 0, 0]
        const matrix = transform.map(number => Number.isFinite(number) ? Number(number.toFixed(6)) : 0).join(', ')
        declarations.push(`transform: matrix(${matrix})`)
      } else if (decomposedFrames) {
        const parts = decomposedFrames[i]
        if (emitBaseTranslate) declarations.push(`translate: ${fmtCssNumber(parts.tx)}px ${fmtCssNumber(parts.ty)}px`)
        if (emitBaseRotate) declarations.push(`rotate: ${fmtCssNumber(parts.deg)}deg`)
        if (emitBaseScale) {
          const sx = fmtCssNumber(parts.sx, 4)
          const sy = fmtCssNumber(parts.sy, 4)
          declarations.push(`scale: ${sx === sy ? sx : `${sx} ${sy}`}`)
        }
      }
      if (emitOpacityInBase && Number.isFinite(value?.opacity)) declarations.push(`opacity: ${Number(value.opacity.toFixed(4))}`)
      if (emitWidthInBase && Number.isFinite(value?.width)) declarations.push(`width: ${fmtCssNumber(value.width)}px`)
      if (emitHeightInBase && Number.isFinite(value?.height)) declarations.push(`height: ${fmtCssNumber(value.height)}px`)
      if (!declarations.length) continue
      for (const decl of declarations) baseClaimed.add(cssPropertyName(decl))
      const timing = cssTimingFunction(keyframe.easing, diagnostics, clip.id, track.nodeId)
      const easing = timing ? `animation-timing-function: ${timing}; ` : ''
      frames.push(`  ${Number(percent.toFixed(4))}% { ${easing}${declarations.join('; ')}; }`)
    }
    if (frames.length > 0) {
      for (const prop of baseClaimed) claimedCssProperties.add(prop)
      blocks.push(`@keyframes ${stem} {\n${frames.join('\n')}\n}`)
      animationSpecs.push(`${stem} ${clip.durationMs}ms ${clip.delayMs}ms ${repeat} both`)
    }
  }

  for (const { propName, supported, frameDeclarations } of propertyEntries) {
    if (!supported) {
      diagnostics.push({
        clipId: clip.id,
        nodeId: track.nodeId,
        property: propName,
        kind: 'unmappable_property',
        message: `Property track "${propName}" on node "${track.nodeId}" has no faithful CSS @keyframes mapping and is preserved in structured JSON.`,
      })
      blocks.push(`/* Property track "${propName}" on ${track.nodeId} omitted from CSS; see structured track.properties and diagnostics. */`)
      continue
    }
    const propCssNames = new Set()
    for (const { declarations } of frameDeclarations) {
      for (const decl of declarations) propCssNames.add(cssPropertyName(decl))
    }
    const blockedBySkewedMatrix = transformMatrixLocked && (propName === 'position' || propName === 'rotation' || propName === 'scale')
    const conflictingCssProps = [...propCssNames].filter(name => claimedCssProperties.has(name))
    if (blockedBySkewedMatrix || conflictingCssProps.length > 0) {
      const reason = blockedBySkewedMatrix
        ? `base track.keyframes uses a non-orthogonal transform matrix that cannot be losslessly combined with "${propName}"`
        : `CSS property ${conflictingCssProps.join(', ')} is already animated by another @keyframes track on node "${track.nodeId}"`
      diagnostics.push({
        clipId: clip.id,
        nodeId: track.nodeId,
        property: propName,
        kind: 'css_property_conflict',
        message: `Property track "${propName}" on node "${track.nodeId}" omitted from CSS because ${reason}; preserved in structured JSON.`,
      })
      blocks.push(`/* Property track "${propName}" on ${track.nodeId} omitted from CSS due to property conflict; see structured track.properties and diagnostics. */`)
      continue
    }
    const mappedFrames = frameDeclarations.map(({ kf, declarations }) => {
      const percent = clip.durationMs > 0 ? Math.min(100, Math.max(0, kf.timeMs / clip.durationMs * 100)) : 0
      const timing = cssTimingFunction(kf.easing, diagnostics, clip.id, track.nodeId, propName)
      const easing = timing ? `animation-timing-function: ${timing}; ` : ''
      return `  ${Number(percent.toFixed(4))}% { ${easing}${declarations.join('; ')}; }`
    })
    for (const cssProp of propCssNames) claimedCssProperties.add(cssProp)
    const propStem = `${stem}-${propName.replace(/[^A-Za-z0-9_-]/g, '-')}`
    blocks.push(`@keyframes ${propStem} {\n${mappedFrames.join('\n')}\n}`)
    animationSpecs.push(`${propStem} ${clip.durationMs}ms ${clip.delayMs}ms ${repeat} both`)
  }

  if (animationSpecs.length > 0) {
    blocks.push(`.${stem} { animation: ${animationSpecs.join(', ')}; }`)
  }
  return blocks.join('\n')
}

function hasTrackProperties(track) {
  if (!isRecord(track?.properties)) return false
  return Object.values(track.properties).some(list => Array.isArray(list) && list.length > 0)
}

function motionTrack(clip, track, keyframeBudget) {
  let remaining = Math.max(0, keyframeBudget)
  const source = Array.isArray(track.keyframes) ? track.keyframes : []
  const keyframes = source.slice(0, Math.max(0, Math.min(MOTION_KEYFRAME_LIMIT, remaining))).map(keyframe => ({
    timeMs: keyframe.timeMs,
    easing: keyframe.easing,
    transform: keyframe.value?.transform,
    opacity: keyframe.value?.opacity,
    width: keyframe.value?.width,
    height: keyframe.value?.height,
  }))
  remaining = Math.max(0, remaining - keyframes.length)
  let truncated = source.length > keyframes.length
  let totalKeyframes = keyframes.length
  let properties
  if (isRecord(track.properties)) {
    const mappedProps = {}
    for (const [propName, list] of Object.entries(track.properties)) {
      if (!Array.isArray(list) || !list.length) continue
      const keep = list.slice(0, Math.max(0, Math.min(MOTION_KEYFRAME_LIMIT, remaining))).map(kf => ({
        timeMs: kf.timeMs,
        easing: kf.easing,
        value: kf.value,
      }))
      if (keep.length < list.length) truncated = true
      if (keep.length) {
        mappedProps[propName] = keep
        remaining = Math.max(0, remaining - keep.length)
        totalKeyframes += keep.length
      }
    }
    if (Object.keys(mappedProps).length > 0) properties = mappedProps
  }
  return {
    mapped: {
      clipId: clip.id, clipName: clip.name, durationMs: clip.durationMs, delayMs: clip.delayMs, repeat: clip.repeat,
      nodeId: track.nodeId, keyframes, ...(properties ? { properties } : {}), truncated,
    },
    keyframeCount: totalKeyframes,
  }
}

function collectClipMotion(clip, ids, remainingTracks, keyframeBudget) {
  const result = { pathTrims: [], textAnimations: [], tracksUsed: 0, keyframesUsed: 0, truncated: false }
  if (!isRecord(clip.motion)) return result
  let trackRoom = Math.max(0, remainingTracks)
  let kfRoom = Math.max(0, keyframeBudget)
  if (Array.isArray(clip.motion.pathTrims)) {
    for (const trim of clip.motion.pathTrims) {
      if (!isRecord(trim) || typeof trim.nodeId !== 'string' || !ids.has(trim.nodeId)) continue
      if (trackRoom <= 0) { result.truncated = true; break }
      const entry = { nodeId: trim.nodeId }
      for (const bound of ['start', 'end']) {
        if (!Array.isArray(trim[bound]) || !trim[bound].length) continue
        const keep = trim[bound].slice(0, Math.max(0, Math.min(MOTION_KEYFRAME_LIMIT, kfRoom))).map(kf => ({
          timeMs: kf.timeMs,
          value: kf.value,
          easing: kf.easing,
        }))
        if (keep.length < trim[bound].length) result.truncated = true
        entry[bound] = keep
        kfRoom = Math.max(0, kfRoom - keep.length)
        result.keyframesUsed += keep.length
      }
      result.pathTrims.push(entry)
      result.tracksUsed += 1
      trackRoom -= 1
    }
  }
  if (Array.isArray(clip.motion.textAnimations)) {
    for (const textAnim of clip.motion.textAnimations) {
      if (!isRecord(textAnim) || typeof textAnim.nodeId !== 'string' || !ids.has(textAnim.nodeId)) continue
      if (trackRoom <= 0) { result.truncated = true; break }
      const effects = Array.isArray(textAnim.effects) ? textAnim.effects.slice(0, MOTION_KEYFRAME_LIMIT) : []
      if (Array.isArray(textAnim.effects) && effects.length < textAnim.effects.length) result.truncated = true
      result.textAnimations.push({ nodeId: textAnim.nodeId, effects })
      result.tracksUsed += 1
      trackRoom -= 1
    }
  }
  return result
}

async function motionContext(facade, args, context) {
  const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'recursive']))
  if (invalid) return failure('get_motion_context', 'invalid_params', invalid)
  const problem = text(args.nodeId, 'nodeId', 128)
  if (problem) return failure('get_motion_context', 'invalid_params', problem)
  if (typeof args.fileKey !== 'string' || !args.fileKey.trim() || args.fileKey.length > 512)
    return failure('get_motion_context', 'invalid_params', 'fileKey is required by the Figma-shaped schema and is ignored locally')
  if (args.recursive !== undefined && typeof args.recursive !== 'boolean')
    return failure('get_motion_context', 'invalid_params', 'recursive must be a boolean')
  const canAnimate = facade.methodNames.has('animation.list') && facade.methodNames.has('animation.get')
  const canPrototype = facade.methodNames.has('prototype.get')
  if (!canAnimate && !canPrototype)
    return unsupported('get_motion_context', 'Figma keyframe motion',
      'This session does not expose animation.list/animation.get or prototype.get, so there is no local authored motion to read.',
      {}, { reason: 'motion_api_unavailable' })

  const fences = await facade.fences(context)
  if (!fences.ok) return remap(fences, 'get_motion_context')
  const hiddenPages = protectedPagesOf(fences)
  const resolved = await resolveToolNodeId(facade, args.nodeId, context, fences, 'get_motion_context')
  if (!resolved.ok) return resolved.response
  const targetLocalId = resolved.localId
  if (isNodeOnProtectedPage(undefined, targetLocalId, fences.document, hiddenPages)) {
    return failure('get_motion_context', 'not_found', 'Node is not in this document.', fences)
  }
  let pageId
  if (facade.methodNames.has('node.get')) {
    const node = await facade.call('node.get', { id: targetLocalId }, context, fences)
    if (!node.ok) return remap(node, 'get_motion_context')
    const rawPageId = typeof node.result?.pageId === 'string' && node.result.pageId
      ? node.result.pageId
      : (typeof node.result?.node?.pageId === 'string' && node.result.node.pageId ? node.result.node.pageId : undefined)
    if (rawPageId) pageId = rawPageId
    if (isNodeOnProtectedPage(pageId, targetLocalId, fences.document, hiddenPages)) {
      return failure('get_motion_context', 'not_found', 'Node is not in this document.', fences)
    }
  }
  const ids = new Set([targetLocalId])
  const canReadSubtree = facade.methodNames.has('node.find')
  let subtreeTruncated = args.recursive === true && !canReadSubtree
  if (args.recursive && canReadSubtree) {
    let cursor
    for (let page = 0; page < MOTION_PAGE_LIMIT; page++) {
      const found = await facade.call('node.find', { rootId: targetLocalId, limit: 100, ...(cursor ? { cursor } : {}) }, context, fences)
      if (!found.ok) return remap(found, 'get_motion_context')
      if (!Array.isArray(found.result?.nodes)) return failure('get_motion_context', 'invalid_backend', 'The native response did not contain a node list.', fences)
      for (const entry of found.result.nodes) {
        if (typeof entry?.id !== 'string' || ids.has(entry.id)) continue
        if (isNodeOnProtectedPage(entry.pageId, entry.id, fences.document, hiddenPages)) continue
        if (ids.size < MOTION_NODE_LIMIT) ids.add(entry.id)
        else subtreeTruncated = true
      }
      cursor = found.result?.nextCursor
      if (!cursor) break
      if (page === MOTION_PAGE_LIMIT - 1) subtreeTruncated = true
    }
  }

  const clips = []
  const css = []
  const diagnostics = []
  let trackCount = 0
  let motionTrackCount = 0
  let keyframeCount = 0
  let animationTruncated = false
  if (canAnimate) {
    // A clip and its tracks belong to one page; descendants of the target stay on that page.
    const listed = await facade.call('animation.list', pageId ? { pageId } : {}, context, fences)
    if (!listed.ok) return remap(listed, 'get_motion_context')
    if (!Array.isArray(listed.result?.clips)) return failure('get_motion_context', 'invalid_backend', 'The native response did not contain an animation list.', fences)
    const summaries = listed.result.clips
    animationTruncated = summaries.length > MOTION_CLIP_SCAN_LIMIT
    for (const summary of summaries.slice(0, MOTION_CLIP_SCAN_LIMIT)) {
      if (typeof summary?.pageId === 'string' && hiddenPages.has(summary.pageId)) continue
      const read = await facade.call('animation.get', { id: summary.id }, context, fences)
      if (!read.ok) return remap(read, 'get_motion_context')
      const clip = read.result
      if (typeof clip?.pageId === 'string' && hiddenPages.has(clip.pageId)) continue
      if (!isRecord(clip) || !Array.isArray(clip.tracks)) return failure('get_motion_context', 'invalid_backend', 'The native response did not contain animation tracks.', fences)
      const tracks = []
      for (const track of clip.tracks) {
        if (!ids.has(track.nodeId) || (!track.keyframes?.length && !hasTrackProperties(track))) continue
        if (clips.length >= MOTION_CLIP_LIMIT || trackCount + motionTrackCount >= MOTION_TRACK_LIMIT || keyframeCount >= MOTION_KEYFRAME_TOTAL) {
          animationTruncated = true
          break
        }
        const { mapped, keyframeCount: used } = motionTrack(clip, track, MOTION_KEYFRAME_TOTAL - keyframeCount)
        if (mapped.truncated) animationTruncated = true
        tracks.push(mapped)
        trackCount += 1
        keyframeCount += used
      }
      const clipMotion = collectClipMotion(
        clip,
        ids,
        MOTION_TRACK_LIMIT - (trackCount + motionTrackCount),
        MOTION_KEYFRAME_TOTAL - keyframeCount,
      )
      if (clipMotion.truncated) animationTruncated = true
      const hasMotion = clipMotion.pathTrims.length > 0 || clipMotion.textAnimations.length > 0
      if (!tracks.length && !hasMotion) continue
      if (clips.length >= MOTION_CLIP_LIMIT) {
        animationTruncated = true
        break
      }
      motionTrackCount += clipMotion.tracksUsed
      keyframeCount += clipMotion.keyframesUsed
      const motionPayload = hasMotion ? {
        ...(clipMotion.pathTrims.length ? { pathTrims: clipMotion.pathTrims } : {}),
        ...(clipMotion.textAnimations.length ? { textAnimations: clipMotion.textAnimations } : {}),
      } : undefined
      clips.push({
        id: clip.id, name: clip.name, pageId: clip.pageId, durationMs: clip.durationMs, delayMs: clip.delayMs, repeat: clip.repeat,
        tracks,
        ...(motionPayload ? { motion: motionPayload } : {}),
      })
      for (const track of tracks) {
        const snippet = cssForTrack(clip, track, diagnostics)
        if (snippet) css.push(snippet)
      }
      for (const trim of clipMotion.pathTrims) {
        diagnostics.push({
          clipId: clip.id,
          nodeId: trim.nodeId,
          kind: 'path_trim',
          message: `Path trim motion on node "${trim.nodeId}" requires SVG stroke-dashoffset or runtime path trimming; see clip.motion.pathTrims.`,
        })
      }
      for (const textAnim of clipMotion.textAnimations) {
        diagnostics.push({
          clipId: clip.id,
          nodeId: textAnim.nodeId,
          kind: 'text_animation',
          message: `Text animation on node "${textAnim.nodeId}" requires per-unit text splitting; see clip.motion.textAnimations.`,
        })
      }
    }
  }
  let cssText = css.join('\n')
  const cssTruncated = cssText.length > MOTION_CSS_CHARS
  if (cssTruncated) cssText = `${cssText.slice(0, MOTION_CSS_CHARS)}\n/* CSS snippet truncated. Narrow nodeId or recursive. */`

  let prototype = null
  let prototypeTruncated = false
  if (canPrototype) {
    const authored = await facade.call('prototype.get', {}, context, fences)
    if (!authored.ok) return remap(authored, 'get_motion_context')
    const source = isRecord(authored.result) ? authored.result : {}
    const interactions = {}
    let events = 0
    for (const id of ids) {
      const list = Array.isArray(source.interactions?.[id]) ? source.interactions[id] : []
      if (!list.length) continue
      const keep = list.slice(0, Math.max(0, Math.min(8, MOTION_PROTOTYPE_EVENTS - events)))
      if (keep.length < list.length) prototypeTruncated = true
      if (!keep.length) { prototypeTruncated = true; continue }
      interactions[id] = keep
      events += keep.length
    }
    if (Object.keys(interactions).length) {
      prototype = {
        startNode: typeof source.startNode === 'string' ? source.startNode : null,
        interactions,
        flows: Array.isArray(source.flows) ? source.flows.slice(0, 8) : undefined,
      }
      if (Array.isArray(source.flows) && source.flows.length > 8) prototypeTruncated = true
    }
  }

  const animationIncomplete = subtreeTruncated || animationTruncated
  const truncated = animationIncomplete || cssTruncated || prototypeTruncated
  const result = {
    format: 'futureox.figma-motion.v1', nodeId: args.nodeId, recursive: args.recursive === true,
    clips, css: cssText, prototype, truncated,
    ...(diagnostics.length ? { diagnostics } : {}),
    note: 'Authored local animation tracks, clip motion effects (pathTrims / textAnimations), derived CSS, and authored prototype interactions. Named Penner easings map to CSS cubic-bezier(...) and hold maps to steps(1, end); spring easing, pathTrims, textAnimations, and non-CSS property tracks are preserved in structured JSON with diagnostics.',
  }
  const scope = args.recursive ? ' or its readable descendants' : ''
  const noTracks = !canAnimate ? 'Animation tracks are unavailable in this session.'
    : animationIncomplete ? `No matching animation tracks were found in the inspected data for ${args.nodeId}${scope}. Results are incomplete.`
      : `No authored animation tracks reference ${args.nodeId}${scope}.`
  const motionSuffix = motionTrackCount > 0 ? `, ${motionTrackCount} motion effect track(s)` : ''
  result.modelText = clips.length
    ? `Motion for ${args.nodeId}: ${clips.length} clip(s), ${trackCount} track(s)${motionSuffix}.${truncated ? ' Results are incomplete.' : ''}${result.css ? `\n${result.css}` : ''}`
    : `${noTracks}${prototype ? ` ${Object.keys(prototype.interactions).length} prototype interaction owner(s) read.` : ''}`
  return done('get_motion_context', fences, result)
}

function figjam(facade, args, context) {
  const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'limit']))
  if (invalid) return failure('get_figjam', 'invalid_params', invalid)
  const fileKeyProblem = optionalText(args.fileKey, 'fileKey', 512)
  if (fileKeyProblem) return failure('get_figjam', 'invalid_params', fileKeyProblem)
  if (args.nodeId !== undefined) {
    const problem = text(args.nodeId, 'nodeId', 128)
    if (problem) return failure('get_figjam', 'invalid_params', problem)
  }
  if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100))
    return failure('get_figjam', 'invalid_params', 'limit must be an integer from 1 to 100')
  return unsupported('get_figjam', 'FigJam document conversion',
    'Futureox documents are not FigJam boards and have no connectors or FigJam-specific XML. Use get_metadata for a local outline.')
}

async function getShader(facade, args, context) {
  const invalid = unknownArguments(args, new Set(['id', 'version', 'includeSource']))
  if (invalid) return failure('get_shader', 'invalid_params', invalid)
  const problem = text(args.id, 'id', 256)
  if (problem) return failure('get_shader', 'invalid_params', problem)
  const versionProblem = optionalText(args.version, 'version', 256)
  if (versionProblem) return failure('get_shader', 'invalid_params', versionProblem)
  if (args.includeSource !== undefined && typeof args.includeSource !== 'boolean')
    return failure('get_shader', 'invalid_params', 'includeSource must be a boolean')
  if (!facade.methodNames.has('shader.get'))
    return unsupported('get_shader', 'Figma shader source',
      'This session does not expose shader.get, so there is no local authored shader to read. Local effects and fills remain available through node and context reads.')
  const fences = await facade.fences(context)
  if (!fences.ok) return remap(fences, 'get_shader')
  const response = await facade.call('shader.get', {
    id: args.id,
    ...(args.version === undefined ? {} : { version: args.version }),
    ...(args.includeSource === undefined ? {} : { includeSource: args.includeSource }),
  }, context, fences)
  if (!response.ok) return remap(response, 'get_shader')
  const shader = isRecord(response.result?.shader) ? response.result.shader : null
  if (!shader || typeof shader.id !== 'string' || shader.id !== args.id)
    return failure('get_shader', 'invalid_backend', 'The local shader response did not contain the requested shader.', fences)
  const includeSource = args.includeSource !== false
  const result = {
    format: 'futureox.figma-shader.v1',
    id: shader.id,
    name: typeof shader.name === 'string' ? shader.name : shader.id,
    ...(typeof shader.version === 'string' ? { version: shader.version } : {}),
    kind: shader.kind === 'effect' || shader.kind === 'mixed' ? shader.kind : 'fill',
    language: typeof shader.language === 'string' ? shader.language : 'wgsl',
    entryPoint: typeof shader.entryPoint === 'string' ? shader.entryPoint : 'main',
    uniformCount: Array.isArray(shader.uniforms) ? shader.uniforms.length : (Number.isInteger(shader.uniformCount) ? shader.uniformCount : 0),
    usageCount: Number.isInteger(shader.usageCount) ? shader.usageCount : 0,
    ...(includeSource && typeof shader.source === 'string' ? { source: shader.source } : {}),
    ...(includeSource && Array.isArray(shader.uniforms) ? { uniforms: shader.uniforms } : {}),
    note: 'Local authored WGSL shader definition in the open document. This is not Figma cloud shader source or a build service.',
    modelText: `Local shader ${shader.id}${includeSource && typeof shader.source === 'string' ? `\n${shader.source}` : ''}`,
  }
  return done('get_shader', fences, result)
}

async function listShaders(facade, args, context) {
  const invalid = unknownArguments(args, new Set(['cursor']))
  if (invalid) return failure('list_shaders', 'invalid_params', invalid)
  if (args.cursor !== undefined && (typeof args.cursor !== 'string' || !args.cursor.length || args.cursor.length > 1024))
    return failure('list_shaders', 'invalid_params', 'cursor must be a nonempty string of at most 1024 characters')
  if (!facade.methodNames.has('shader.list'))
    return unsupported('list_shaders', 'Figma shader library',
      'This session does not expose shader.list, so there is no local authored shader list to read.')
  const fences = await facade.fences(context)
  if (!fences.ok) return remap(fences, 'list_shaders')
  const response = await facade.call('shader.list', {}, context, fences)
  if (!response.ok) return remap(response, 'list_shaders')
  if (!Array.isArray(response.result?.shaders))
    return failure('list_shaders', 'invalid_backend', 'The local shader response did not contain a shader list.', fences)
  const shaders = response.result.shaders.slice(0, 256).map(shader => ({
    id: typeof shader?.id === 'string' ? shader.id : '',
    name: typeof shader?.name === 'string' ? shader.name : '',
    ...(typeof shader?.version === 'string' ? { version: shader.version } : {}),
    kind: shader?.kind === 'effect' || shader?.kind === 'mixed' ? shader.kind : 'fill',
    language: typeof shader?.language === 'string' ? shader.language : 'wgsl',
    entryPoint: typeof shader?.entryPoint === 'string' ? shader.entryPoint : 'main',
    uniformCount: Number.isInteger(shader?.uniformCount) ? shader.uniformCount : 0,
    usageCount: Number.isInteger(shader?.usageCount) ? shader.usageCount : 0,
    sourceAvailable: shader?.sourceAvailable === true,
  })).filter(shader => shader.id.length > 0)
  const result = {
    format: 'futureox.figma-shaders.v1',
    shaders,
    nextCursor: null,
    truncated: response.result.truncated === true,
    note: 'Local authored WGSL shader definitions used by fills or effects in the open document. This is not Figma cloud shader library data.',
    modelText: shaders.length ? `${shaders.length} local shader(s): ${shaders.map(shader => shader.id).join(', ')}` : 'No local authored shaders are used in this document.',
  }
  return done('list_shaders', fences, result)
}

/** Dispatch one desktop/Dev Mode Figma-shaped tool.
 * The facade has already checked and removed sessionId. */
export async function callFigmaDesktopTool(facade, name, args, context = {}) {
  const spec = SPEC_BY_NAME.get(name)
  if (!spec) return failure(name, 'unknown_tool', `Unknown Figma desktop-shaped tool ${name}`)
  if (FIGMA_DESKTOP_WRITE_TOOLS.has(name) && facade.scope !== 'write')
    return failure(name, 'read_only', 'This connection is read-only. Enable read and edit access to use Code Connect write tools.')
  try {
    const toolArgs = args === undefined ? {} : args
    if (name === 'get_code_connect_map') return await codeConnectMap(facade, toolArgs, context)
    if (name === 'get_code_connect_suggestions') return await codeConnectSuggestions(facade, toolArgs, context)
    if (name === 'get_motion_context') return await motionContext(facade, toolArgs, context)
    if (name === 'add_code_connect_map') return await addCodeConnectMap(facade, toolArgs, context)
    if (name === 'send_code_connect_mappings') return await sendCodeConnectMappings(facade, toolArgs, context)
    if (name === 'get_figjam') return figjam(facade, toolArgs, context)
    if (name === 'get_shader') return await getShader(facade, toolArgs, context)
    if (name === 'list_shaders') return await listShaders(facade, toolArgs, context)
    return failure(name, 'unknown_tool', `Unknown Figma desktop-shaped tool ${name}`)
  } catch (error) {
    return failure(name, typeof error?.code === 'string' ? error.code : 'facade_error', error?.message || 'Figma desktop-shaped tool failed')
  }
}