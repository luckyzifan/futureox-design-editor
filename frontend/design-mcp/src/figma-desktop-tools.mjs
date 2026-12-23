import { randomUUID } from 'node:crypto'
import { isRecord } from './framing.mjs'
import { isMetadataNodeId, isSimpleNodeId, normalizeNodeId } from './figma-ids.mjs'

/** Desktop and Dev Mode Figma MCP names that the base facade does not own.
 *
 * These names are part of the Figma desktop/Dev Mode surface. The facade lists
 * them so a Figma client discovers a translated answer instead of an unknown
 * tool. Motion reads authored local animation and prototype data. Code Connect
 * reads and writes a bounded process-local mapping store keyed by the live
 * document. FigJam and shader names have no local model and return a typed
 * `unsupported_remote_capability` without calling the Design API.
 *
 * This is not Figma cloud parity: there is no Figma account, team library,
 * Figma cloud Code Connect store, FigJam board model, shader service, or
 * remote request. The mapping store lives only in this MCP process and is
 * bound to the document revision when a mapping is added. */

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
    description: 'Read Code Connect mappings for nodeId, nodeIds, or the current selection. Futureox keeps a bounded process-local Code Connect map for this document; it is not the Figma cloud Code Connect service. When the requested components have no local mapping, the call returns unsupported_remote_capability instead of inventing a mapping. add_code_connect_map records a mapping.',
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
    description: 'Suggest Code Connect mappings for nodeId, nodeIds, or the current selection. Suggestions come from local main components, instances, and the process-local Code Connect map; a component without a stored mapping is reported as unmapped with no fabricated source. The call returns unsupported_remote_capability when the requested nodes contain no local component or instance.',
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
    description: 'Read a Figma shader source. Futureox has no shader library or shader source model, so this tool returns unsupported_remote_capability and does not call the Design API. Local effects and fills are available through node and context reads.',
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
    description: 'List Figma shader effects and fills. Futureox has no shader library, so this tool returns unsupported_remote_capability and does not call the Design API.',
    mutates: false,
    annotations: READ_ANNOTATIONS,
    properties: {
      cursor: { type: 'string', minLength: 1, maxLength: 1024, description: 'Accepted for the Figma shape; not interpreted.' },
    },
    required: [],
  },
  {
    name: 'add_code_connect_map',
    description: 'Map a local component or instance to a code component. This writes the bounded session-scoped Code Connect map for the open document, not the Figma cloud Code Connect store, and never modifies the design document. nodeId must identify a local main component or instance (either its get_metadata id such as 1:2 or its local node id). A mutationId replay returns the earlier result; a different payload for the same mutationId, or a second mapping for the same node and label, returns a conflict unless replace is true.',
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
    description: 'Confirm suggested Code Connect mappings in the session-scoped map. Each mapping must match a mapping added with add_code_connect_map at the current document revision. A changed document revision returns stale_revision and confirms nothing; an unknown mapping returns not_found. This never modifies the design document or the Figma cloud Code Connect store.',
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
  if (isRecord(node.instance) && typeof node.instance.componentId === 'string' && node.instance.componentId) {
    return { componentId: node.instance.componentId, role: 'instance' }
  }
  if (isRecord(node.component) || node.componentSet === true) return { componentId: node.id, role: 'component' }
  return null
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
  return { node: nodePayload(node.result), response: node, identity: identityOf(node) }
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
  const store = peekDocumentStore(facade, fences, context)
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
    const identity = read.node ? componentIdentity(read.node) : null
    const found = mappingsForRequestedNode(store, id, identity?.componentId)
    if (!found.length) {
      if (identity) unmapped.push(requestedId)
      else unresolved.push(requestedId)
      continue
    }
    totalMappingCount += found.length
    for (const mapping of found.slice(0, Math.max(0, 100 - mappings.length))) mappings.push({
      requestedNodeId: requestedId, mappingNodeId: mapping.nodeId, componentId: mapping.componentId,
      componentName: mapping.componentName, source: mapping.source, label: mapping.label,
      snippet: mapping.snippet, version: mapping.version, confirmed: mapping.confirmed,
      documentRevision: mapping.documentRevision, stale: mapping.documentRevision !== fences.revision,
    })
  }
  if (!mappings.length)
    return unsupported('get_code_connect_map', 'Figma Code Connect mapping for the requested nodes',
      `No local Code Connect mapping exists for ${target.ids.length === 1 ? 'that node' : 'those nodes'}. Call add_code_connect_map to record one.`,
      fences, { mappingCount: 0, requestedNodeIds: target.ids, unmappedNodeIds: unmapped, nonComponentNodeIds: unresolved })
  return done('get_code_connect_map', fences, {
    format: 'futureox.figma-code-connect.v1', mappings, unmappedNodeIds: unmapped, nonComponentNodeIds: unresolved,
    ...(totalMappingCount > mappings.length ? { truncated: true, totalMappingCount } : {}),
    documentRevision: fences.revision,
    note: 'Session-scoped Futureox Code Connect map bound to this MCP session and the listed document revision. This is not the Figma cloud Code Connect service.',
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
  const store = peekDocumentStore(facade, fences, context)
  const suggestions = []
  let totalSuggestionCount = 0
  const ignored = []
  for (const requestedId of target.ids.slice(0, 100)) {
    const resolved = await resolveToolNodeId(facade, requestedId, context, fences, 'get_code_connect_suggestions')
    if (!resolved.ok) return resolved.response
    const id = resolved.localId
    const read = await readNode(facade, id, context, fences)
    if (read.response && !read.response.ok) return remap(read.response, 'get_code_connect_suggestions')
    const node = read.node ?? {}
    const identity = componentIdentity(node)
    if (!identity) { ignored.push(requestedId); continue }
    const storedMappings = mappingsForRequestedNode(store, id, identity.componentId)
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
    note: 'Suggestions come from local component identity and the session-scoped Code Connect map. This is not the Figma cloud Code Connect suggestion engine.',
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
  const snippetProblem = optionalText(args.snippet, 'snippet', 65536)
  if (snippetProblem) return failure('add_code_connect_map', 'invalid_params', snippetProblem)
  const versionProblem = optionalText(args.version, 'version', 256)
  if (versionProblem) return failure('add_code_connect_map', 'invalid_params', versionProblem)
  if (args.mutationId !== undefined && (typeof args.mutationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(args.mutationId)))
    return failure('add_code_connect_map', 'invalid_params', 'mutationId must be 1-128 ASCII letters, digits, hyphens, or underscores')
  if (args.replace !== undefined && typeof args.replace !== 'boolean')
    return failure('add_code_connect_map', 'invalid_params', 'replace must be a boolean')
  if (facade.scope !== 'write')
    return failure('add_code_connect_map', 'read_only', 'This connection is read-only. Enable read and edit access to write Code Connect mappings.')

  const fences = await facade.fences(context)
  if (!fences.ok) return remap(fences, 'add_code_connect_map')
  const store = documentStore(facade, fences, context)
  const resolved = await resolveToolNodeId(facade, args.nodeId, context, fences, 'add_code_connect_map')
  if (!resolved.ok) return resolved.response
  const localId = resolved.localId
  const fingerprint = mappingFingerprint(args, localId)
  const replay = replayMutation(store, 'add_code_connect_map', args.mutationId, fingerprint)
  if (replay) return replay
  const read = await readNode(facade, localId, context, fences)
  if (read.response && !read.response.ok) return remap(read.response, 'add_code_connect_map')
  if (!read.node)
    return failure('add_code_connect_map', 'method_unavailable', 'node.get is not available in this Design API session, so component identity cannot be verified.', fences)
  const identity = componentIdentity(read.node)
  if (!identity)
    return failure('add_code_connect_map', 'not_a_component', 'nodeId must identify a local main component or instance. Plain layers have no Code Connect mapping.', fences)
  const key = `${localId}\u0000${args.label}`
  const existing = store.mappings.get(key)
  if (existing) {
    const same = existing.source === args.source && existing.componentName === args.componentName &&
      existing.snippet === args.snippet && existing.version === args.version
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
    componentName: args.componentName, source: args.source, label: args.label,
    snippet: args.snippet, version: args.version, documentRevision: fences.revision,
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
  const store = documentStore(facade, fences, context)
  const resolvedMappings = []
  for (const value of args.mappings) {
    const resolved = await resolveToolNodeId(facade, value.nodeId, context, fences, 'send_code_connect_mappings')
    if (!resolved.ok) return resolved.response
    resolvedMappings.push({ ...value, nodeId: resolved.localId })
  }
  const fingerprint = sendFingerprint(resolvedMappings)
  const replay = replayMutation(store, 'send_code_connect_mappings', args.mutationId, fingerprint)
  if (replay) return replay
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

function cssForTrack(clip, track) {
  const stem = `futureox-${String(clip.id ?? 'clip').replace(/[^A-Za-z0-9_-]/g, '-')}-${String(track.nodeId).replace(/[^A-Za-z0-9_-]/g, '-')}`
  const frames = track.keyframes.map(keyframe => {
    const percent = clip.durationMs > 0 ? Math.min(100, Math.max(0, keyframe.timeMs / clip.durationMs * 100)) : 0
    const value = keyframe.value ?? keyframe
    const transform = Array.isArray(value?.transform) && value.transform.length === 6 ? value.transform : [1, 0, 0, 1, 0, 0]
    const matrix = transform.map(number => Number.isFinite(number) ? Number(number.toFixed(6)) : 0).join(', ')
    const declarations = [`transform: matrix(${matrix})`]
    if (Number.isFinite(value?.opacity)) declarations.push(`opacity: ${Number(value.opacity.toFixed(4))}`)
    const easing = keyframe.easing?.kind === 'cubic'
      ? `animation-timing-function: cubic-bezier(${keyframe.easing.x1}, ${keyframe.easing.y1}, ${keyframe.easing.x2}, ${keyframe.easing.y2}); `
      : keyframe.easing?.kind === 'named'
        ? `animation-timing-function: ${keyframe.easing.name}; `
        : ''
    return `  ${Number(percent.toFixed(4))}% { ${easing}${declarations.join('; ')}; }`
  })
  const repeat = clip.repeat === 'loop' ? 'infinite' : clip.repeat === 'alternate' ? 'infinite alternate' : '1'
  return `@keyframes ${stem} {\n${frames.join('\n')}\n}\n.${stem} { animation: ${stem} ${clip.durationMs}ms ${clip.delayMs}ms ${repeat} both; }`
}

function motionTrack(clip, track, keyframeBudget) {
  const source = Array.isArray(track.keyframes) ? track.keyframes : []
  const keyframes = source.slice(0, Math.max(0, Math.min(MOTION_KEYFRAME_LIMIT, keyframeBudget))).map(keyframe => ({
    timeMs: keyframe.timeMs,
    easing: keyframe.easing,
    transform: keyframe.value?.transform,
    opacity: keyframe.value?.opacity,
    width: keyframe.value?.width,
    height: keyframe.value?.height,
  }))
  return {
    clipId: clip.id, clipName: clip.name, durationMs: clip.durationMs, delayMs: clip.delayMs, repeat: clip.repeat,
    nodeId: track.nodeId, keyframes, truncated: source.length > keyframes.length,
  }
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
  const resolved = await resolveToolNodeId(facade, args.nodeId, context, fences, 'get_motion_context')
  if (!resolved.ok) return resolved.response
  const targetLocalId = resolved.localId
  let pageId
  if (facade.methodNames.has('node.get')) {
    const node = await facade.call('node.get', { id: targetLocalId }, context, fences)
    if (!node.ok) return remap(node, 'get_motion_context')
    if (typeof node.result?.pageId === 'string' && node.result.pageId) pageId = node.result.pageId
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
  let trackCount = 0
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
      const read = await facade.call('animation.get', { id: summary.id }, context, fences)
      if (!read.ok) return remap(read, 'get_motion_context')
      const clip = read.result
      if (!isRecord(clip) || !Array.isArray(clip.tracks)) return failure('get_motion_context', 'invalid_backend', 'The native response did not contain animation tracks.', fences)
      const tracks = []
      for (const track of clip.tracks) {
        if (!ids.has(track.nodeId) || !track.keyframes?.length) continue
        if (clips.length >= MOTION_CLIP_LIMIT || trackCount >= MOTION_TRACK_LIMIT || keyframeCount >= MOTION_KEYFRAME_TOTAL) {
          animationTruncated = true
          break
        }
        const mapped = motionTrack(clip, track, MOTION_KEYFRAME_TOTAL - keyframeCount)
        if (mapped.truncated) animationTruncated = true
        tracks.push(mapped)
        trackCount += 1
        keyframeCount += mapped.keyframes.length
      }
      if (!tracks.length) continue
      clips.push({
        id: clip.id, name: clip.name, pageId: clip.pageId, durationMs: clip.durationMs, delayMs: clip.delayMs, repeat: clip.repeat,
        tracks,
      })
      for (const track of tracks) css.push(cssForTrack(clip, track))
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
    note: 'Authored local animation tracks, derived CSS, and authored prototype interactions. This is not Figma timeline playback, Motion (motion.dev) code generation, or a rendered animation. Easing is copied from the authored keyframe; spring easing has no CSS equivalent here.',
  }
  const scope = args.recursive ? ' or its readable descendants' : ''
  const noTracks = !canAnimate ? 'Animation tracks are unavailable in this session.'
    : animationIncomplete ? `No matching animation tracks were found in the inspected data for ${args.nodeId}${scope}. Results are incomplete.`
      : `No authored animation tracks reference ${args.nodeId}${scope}.`
  result.modelText = clips.length
    ? `Motion for ${args.nodeId}: ${clips.length} clip(s), ${trackCount} track(s).${truncated ? ' Results are incomplete.' : ''}\n${result.css}`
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

function getShader(facade, args) {
  const invalid = unknownArguments(args, new Set(['id', 'version', 'includeSource']))
  if (invalid) return failure('get_shader', 'invalid_params', invalid)
  const problem = text(args.id, 'id', 256)
  if (problem) return failure('get_shader', 'invalid_params', problem)
  const versionProblem = optionalText(args.version, 'version', 256)
  if (versionProblem) return failure('get_shader', 'invalid_params', versionProblem)
  if (args.includeSource !== undefined && typeof args.includeSource !== 'boolean')
    return failure('get_shader', 'invalid_params', 'includeSource must be a boolean')
  return unsupported('get_shader', 'Figma shader source',
    'Futureox effects and fills are available through local node and context reads.')
}

function listShaders(facade, args) {
  const invalid = unknownArguments(args, new Set(['cursor']))
  if (invalid) return failure('list_shaders', 'invalid_params', invalid)
  if (args.cursor !== undefined && (typeof args.cursor !== 'string' || !args.cursor.length || args.cursor.length > 1024))
    return failure('list_shaders', 'invalid_params', 'cursor must be a nonempty string of at most 1024 characters')
  return unsupported('list_shaders', 'Figma shader library',
    'Futureox documents do not use Figma shader effects or shader fills.')
}

/** Dispatch one desktop/Dev Mode Figma-shaped tool.
 * The facade has already checked and removed sessionId. */
export async function callFigmaDesktopTool(facade, name, args, context = {}) {
  const spec = SPEC_BY_NAME.get(name)
  if (!spec) return failure(name, 'unknown_tool', `Unknown Figma desktop-shaped tool ${name}`)
  if (FIGMA_DESKTOP_WRITE_TOOLS.has(name) && facade.scope !== 'write')
    return failure(name, 'read_only', 'This connection is read-only. Enable read and edit access to use Code Connect write tools.')
  try {
    const toolArgs = args ?? {}
    if (name === 'get_code_connect_map') return await codeConnectMap(facade, toolArgs, context)
    if (name === 'get_code_connect_suggestions') return await codeConnectSuggestions(facade, toolArgs, context)
    if (name === 'get_motion_context') return await motionContext(facade, toolArgs, context)
    if (name === 'add_code_connect_map') return await addCodeConnectMap(facade, toolArgs, context)
    if (name === 'send_code_connect_mappings') return await sendCodeConnectMappings(facade, toolArgs, context)
    if (name === 'get_figjam') return figjam(facade, toolArgs, context)
    if (name === 'get_shader') return getShader(facade, toolArgs)
    if (name === 'list_shaders') return listShaders(facade, toolArgs)
    return failure(name, 'unknown_tool', `Unknown Figma desktop-shaped tool ${name}`)
  } catch (error) {
    return failure(name, typeof error?.code === 'string' ? error.code : 'facade_error', error?.message || 'Figma desktop-shaped tool failed')
  }
}