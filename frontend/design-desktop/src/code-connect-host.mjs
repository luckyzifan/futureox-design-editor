// Host-owned persistent Code Connect mapping store shared by the desktop
// renderer and the local automation bridge. Mappings are keyed by documentId,
// validated strictly, bounded, and written atomically with mode 0o600. No
// filesystem paths or document payloads cross the bridge/renderer boundary.
import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { writeFileAtomic } from './atomic-replace.mjs'
import { permitsAutomationMethod } from './workspace-automation.mjs'

const fail = (code, message) => Object.assign(new Error(message), { code })
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
const ownKeys = (value, allowed) => plain(value) && Object.keys(value).every(key => allowed.includes(key))
const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const safeInteger = (value, min = 0) => Number.isSafeInteger(value) && value >= min
const DOCUMENT_ID = /^[A-Za-z0-9_.:-]{1,256}$/
const MAPPING_ID = /^[A-Za-z0-9_.:-]{1,128}$/

export const CODE_CONNECT_STORE_LIMITS = Object.freeze({
  maxDocuments: 64,
  maxMappingsPerDocument: 2000,
  maxNodeId: 128,
  maxLabel: 128,
  maxComponentName: 512,
  maxSource: 2048,
  maxSnippet: 65536,
  maxVersion: 256,
  maxDocumentId: 256,
  maxKey: 260,
  maxFileBytes: 16 * 1024 * 1024,
})

const mappingKey = mapping => `${mapping.nodeId}\u0000${mapping.label}`

function validDocumentId(value) {
  return typeof value === 'string' && value.length <= CODE_CONNECT_STORE_LIMITS.maxDocumentId && DOCUMENT_ID.test(value)
}

function validText(value, max, { allowEmpty = false, noNull = false } = {}) {
  if (typeof value !== 'string' || value.length > max) return false
  if (noNull && value.includes('\u0000')) return false
  return allowEmpty || value.trim().length > 0
}

/** Mapping keys are the nodeId+label pair encoded with one NUL separator. */
export function isValidCodeConnectMappingKey(value) {
  if (typeof value !== 'string' || value.length > CODE_CONNECT_STORE_LIMITS.maxKey) return false
  const at = value.indexOf('\u0000')
  if (at <= 0 || at !== value.lastIndexOf('\u0000')) return false
  const nodeId = value.slice(0, at), label = value.slice(at + 1)
  return validText(nodeId, CODE_CONNECT_STORE_LIMITS.maxNodeId, { noNull: true }) &&
    validText(label, CODE_CONNECT_STORE_LIMITS.maxLabel, { noNull: true })
}

const mappingProperties = {
  nodeId: { type: 'string', minLength: 1, maxLength: 128 },
  label: { type: 'string', minLength: 1, maxLength: 128 },
  componentId: { type: 'string', minLength: 1, maxLength: 128 },
  componentName: { type: 'string', minLength: 1, maxLength: 512 },
  source: { type: 'string', minLength: 1, maxLength: 2048 },
  snippet: { type: 'string', maxLength: 65536 },
  version: { type: 'string', minLength: 1, maxLength: 256 },
  documentRevision: { type: 'integer', minimum: 0 },
  originalKey: { type: 'string', minLength: 3, maxLength: 260 },
  replace: { type: 'boolean' },
  confirmed: { type: 'boolean' },
  confirmedRevision: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'null' }] },
}
const mappingSchema = {
  type: 'object', additionalProperties: false,
  properties: mappingProperties,
  required: ['nodeId', 'label', 'componentId', 'componentName', 'source', 'documentRevision'],
}

export const CODE_CONNECT_AUTOMATION_METHODS = Object.freeze([
  Object.freeze({
    name: 'codeConnect.list',
    description: 'Read persisted local Code Connect mappings for the selected document. Returns bounded mapping records only; no filesystem paths or document content.',
    mutates: false,
    inputSchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  }),
  Object.freeze({
    name: 'codeConnect.save',
    description: 'Create, update, replace, refresh, or confirm one persisted local Code Connect mapping for the selected document. The host validates bounded fields, revision metadata, conflicts, and limits; no filesystem paths are accepted.',
    mutates: true,
    inputSchema: mappingSchema,
  }),
  Object.freeze({
    name: 'codeConnect.remove',
    description: 'Remove one persisted local Code Connect mapping for the selected document. The host validates bounded nodeId and label; no filesystem paths are accepted.',
    mutates: true,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        nodeId: { type: 'string', minLength: 1, maxLength: 128 },
        label: { type: 'string', minLength: 1, maxLength: 128 },
      },
      required: ['nodeId', 'label'],
    },
  }),
])
const methodByName = new Map(CODE_CONNECT_AUTOMATION_METHODS.map(method => [method.name, method]))
export const isCodeConnectAutomationMethod = name => methodByName.has(name)

function invalidParams(message = 'Invalid Code Connect parameters') {
  return fail('INVALID_PARAMS', message)
}

function parseMappingParams(params, { allowDocumentId = false } = {}) {
  const allowed = Object.keys(mappingProperties)
  if (!plain(params)) throw invalidParams()
  const keys = Object.keys(params)
  if (keys.some(key => !allowed.includes(key) && !(allowDocumentId && key === 'documentId'))) throw invalidParams()
  if (allowDocumentId && !validDocumentId(params.documentId)) throw invalidParams()
  for (const key of ['nodeId', 'label', 'componentId', 'componentName', 'source', 'documentRevision']) {
    if (!has(params, key)) throw invalidParams()
  }
  for (const [key, max] of [['nodeId', CODE_CONNECT_STORE_LIMITS.maxNodeId], ['label', CODE_CONNECT_STORE_LIMITS.maxLabel], ['componentId', CODE_CONNECT_STORE_LIMITS.maxNodeId], ['componentName', CODE_CONNECT_STORE_LIMITS.maxComponentName], ['source', CODE_CONNECT_STORE_LIMITS.maxSource]]) {
    if (!validText(params[key], max, { noNull: key === 'nodeId' || key === 'componentId' || key === 'label' })) throw invalidParams()
  }
  if (params.snippet !== undefined && (typeof params.snippet !== 'string' || params.snippet.length > CODE_CONNECT_STORE_LIMITS.maxSnippet)) throw invalidParams()
  if (params.version !== undefined && !validText(params.version, CODE_CONNECT_STORE_LIMITS.maxVersion, { noNull: true })) throw invalidParams()
  if (!safeInteger(params.documentRevision)) throw invalidParams()
  if (params.originalKey !== undefined && !isValidCodeConnectMappingKey(params.originalKey)) throw invalidParams()
  for (const key of ['replace', 'confirmed']) {
    if (params[key] !== undefined && typeof params[key] !== 'boolean') throw invalidParams()
  }
  if (params.confirmedRevision !== undefined && params.confirmedRevision !== null && !safeInteger(params.confirmedRevision)) throw invalidParams()
  return { ...params }
}

function parseRemoveParams(params) {
  if (!ownKeys(params, ['nodeId', 'label']) ||
      !validText(params.nodeId, CODE_CONNECT_STORE_LIMITS.maxNodeId, { noNull: true }) ||
      !validText(params.label, CODE_CONNECT_STORE_LIMITS.maxLabel, { noNull: true })) throw invalidParams()
  return { nodeId: params.nodeId, label: params.label }
}

function corruptStore() {
  return fail('CODE_CONNECT_STORE_CORRUPT', 'The local Code Connect store is invalid or corrupt. It was not overwritten.')
}

function storageUnavailable() {
  return fail('CODE_CONNECT_STORAGE_ERROR', 'The local Code Connect store is unavailable.')
}

function normalizeStoredMapping(raw, documentId) {
  if (!plain(raw) || !ownKeys(raw, ['documentId', 'id', 'nodeId', 'label', 'componentId', 'componentName', 'source', 'snippet', 'version', 'documentRevision', 'catalogRevision', 'confirmed', 'confirmedRevision'])) return null
  if (raw.documentId !== documentId || typeof raw.id !== 'string' || !MAPPING_ID.test(raw.id)) return null
  if (!validText(raw.nodeId, CODE_CONNECT_STORE_LIMITS.maxNodeId, { noNull: true }) ||
      !validText(raw.label, CODE_CONNECT_STORE_LIMITS.maxLabel, { noNull: true }) ||
      !validText(raw.componentId, CODE_CONNECT_STORE_LIMITS.maxNodeId, { noNull: true }) ||
      !validText(raw.componentName, CODE_CONNECT_STORE_LIMITS.maxComponentName) ||
      !validText(raw.source, CODE_CONNECT_STORE_LIMITS.maxSource)) return null
  if (typeof raw.snippet !== 'string' || raw.snippet.length > CODE_CONNECT_STORE_LIMITS.maxSnippet) return null
  if (raw.version !== undefined && !validText(raw.version, CODE_CONNECT_STORE_LIMITS.maxVersion, { noNull: true })) return null
  if (!safeInteger(raw.documentRevision) || !safeInteger(raw.catalogRevision, 1)) return null
  if (typeof raw.confirmed !== 'boolean') return null
  if (raw.confirmedRevision !== null && !safeInteger(raw.confirmedRevision)) return null
  return {
    id: raw.id, documentId, nodeId: raw.nodeId, label: raw.label, componentId: raw.componentId,
    componentName: raw.componentName, source: raw.source, snippet: raw.snippet,
    ...(raw.version === undefined ? {} : { version: raw.version }),
    documentRevision: raw.documentRevision, catalogRevision: raw.catalogRevision,
    confirmed: raw.confirmed, confirmedRevision: raw.confirmedRevision,
  }
}

function normalizeState(parsed, limits) {
  if (!plain(parsed) || !ownKeys(parsed, ['version', 'documents']) || parsed.version !== 1 || !plain(parsed.documents)) throw corruptStore()
  const documentIds = Object.keys(parsed.documents)
  if (documentIds.length > limits.maxDocuments) throw corruptStore()
  const documents = Object.create(null)
  for (const documentId of documentIds) {
    if (!validDocumentId(documentId) || documentId.length > limits.maxDocumentId) throw corruptStore()
    const raw = parsed.documents[documentId]
    if (!plain(raw) || !ownKeys(raw, ['catalogRevision', 'mappings']) ||
        !safeInteger(raw.catalogRevision) || !Array.isArray(raw.mappings) || raw.mappings.length > limits.maxMappings) throw corruptStore()
    const mappings = []
    const keys = new Set()
    for (const entry of raw.mappings) {
      const mapping = normalizeStoredMapping(entry, documentId)
      if (!mapping || mapping.nodeId.length > limits.maxNodeId || mapping.label.length > limits.maxLabel ||
          mapping.componentId.length > limits.maxNodeId || mapping.componentName.length > limits.maxComponentName ||
          mapping.source.length > limits.maxSource || mapping.snippet.length > limits.maxSnippet ||
          (mapping.version !== undefined && mapping.version.length > limits.maxVersion)) throw corruptStore()
      const key = mappingKey(mapping)
      if (keys.has(key)) throw corruptStore()
      keys.add(key)
      mappings.push(mapping)
    }
    documents[documentId] = { catalogRevision: raw.catalogRevision, mappings }
  }
  return { version: 1, documents }
}

function writeError(error) {
  if (typeof error?.code === 'string' && error.code.startsWith('CODE_CONNECT_')) return error
  return storageUnavailable()
}

// Serialize hosts sharing a local file without retaining idle store paths.
const fileQueues = new Map()
async function fileVersion(file) {
  if (!file) return null
  try {
    const info = await stat(file, { bigint: true })
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw storageUnavailable()
  }
}

/** Create the host-owned Code Connect store and its automation capability host. */
export function createCodeConnectHost({ storePath, makeId = randomUUID, limits: overrides = {} } = {}) {
  const limits = {
    maxDocuments: CODE_CONNECT_STORE_LIMITS.maxDocuments,
    maxMappings: CODE_CONNECT_STORE_LIMITS.maxMappingsPerDocument,
    maxNodeId: CODE_CONNECT_STORE_LIMITS.maxNodeId,
    maxLabel: CODE_CONNECT_STORE_LIMITS.maxLabel,
    maxComponentName: CODE_CONNECT_STORE_LIMITS.maxComponentName,
    maxSource: CODE_CONNECT_STORE_LIMITS.maxSource,
    maxSnippet: CODE_CONNECT_STORE_LIMITS.maxSnippet,
    maxVersion: CODE_CONNECT_STORE_LIMITS.maxVersion,
    maxDocumentId: CODE_CONNECT_STORE_LIMITS.maxDocumentId,
    maxFileBytes: CODE_CONNECT_STORE_LIMITS.maxFileBytes,
  }
  if (!plain(overrides)) throw new TypeError('Invalid Code Connect limits')
  for (const [key, value] of Object.entries(overrides)) {
    if (!has(limits, key) || !safeInteger(value, 1) || value > limits[key]) {
      throw new TypeError('Invalid Code Connect limit')
    }
    limits[key] = value
  }
  const filePath = () => (typeof storePath === 'function' ? storePath() : storePath)
  let cache = null, cacheKey = null, stamp = null
  const inMemory = Symbol()
  const enqueue = task => {
    const key = filePath() ?? inMemory
    const previous = fileQueues.get(key) ?? Promise.resolve()
    const start = () => {
      if ((filePath() ?? inMemory) !== key) throw storageUnavailable()
      return task()
    }
    const run = previous.then(start, start)
    fileQueues.set(key,run)
    return run.finally(() => { if (fileQueues.get(key) === run) fileQueues.delete(key) })
  }
  const emptyState = () => ({ version: 1, documents: Object.create(null) })

  async function load() {
    const file = filePath() ?? null
    const current = await fileVersion(file)
    if (cache && cacheKey === file && current === stamp) return cache
    // Invalidate the cached identity before parsing, so a failed reload
    // never assigns a new version to the last good catalogue.
    cache = null
    stamp = current
    if (!file) { cache = emptyState(); cacheKey = null; return cache }
    let raw
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') { cache = emptyState(); cacheKey = file; return cache }
      throw storageUnavailable()
    }
    if (Buffer.byteLength(raw, 'utf8') > limits.maxFileBytes) throw corruptStore()
    if (!raw.trim()) { cache = emptyState(); cacheKey = file; return cache }
    let parsed
    try { parsed = JSON.parse(raw) } catch { throw corruptStore() }
    cache = normalizeState(parsed, limits)
    cacheKey = file
    return cache
  }

  async function persist(state) {
    const file = filePath() ?? null
    if (cacheKey !== file || stamp !== await fileVersion(file)) {
      throw fail('CODE_CONNECT_STORE_CHANGED', 'The mapping store changed. Reload and try again.')
    }
    if (file) {
      const json = JSON.stringify(state, null, 2)
      if (Buffer.byteLength(json, 'utf8') > limits.maxFileBytes) throw fail('CODE_CONNECT_LIMIT', 'The local Code Connect store size limit was reached.')
      try { await writeFileAtomic(file, json, { mode: 0o600 }) } catch (error) { throw writeError(error) }
    }
    // An external writer can replace the file between rename and stat.
    // Re-read after a disk write instead of stamping our state as theirs.
    cache = file ? null : state
    cacheKey = file
  }

  const cloneMapping = mapping => ({ ...mapping })

  function normalizeSaveInput(input) {
    if (!plain(input)) return { ok: false, code: 'invalid_field', field: 'nodeId' }
    for (const key of ['nodeId', 'label', 'componentId', 'componentName', 'source']) {
      const max = key === 'nodeId' || key === 'componentId' ? limits.maxNodeId
        : key === 'label' ? limits.maxLabel : key === 'componentName' ? limits.maxComponentName : limits.maxSource
      if (!validText(input[key], max, { noNull: key === 'nodeId' || key === 'componentId' || key === 'label' })) {
        return { ok: false, code: 'invalid_field', field: key === 'componentId' ? 'nodeId' : key }
      }
    }
    let snippet = ''
    if (input.snippet !== undefined) {
      if (typeof input.snippet !== 'string' || input.snippet.length > limits.maxSnippet ||
          (input.snippet.length > 0 && !input.snippet.trim())) return { ok: false, code: 'invalid_field', field: 'snippet' }
      snippet = input.snippet
    }
    if (input.version !== undefined && !validText(input.version, limits.maxVersion, { noNull: true })) {
      return { ok: false, code: 'invalid_field', field: 'componentName' }
    }
    if (!safeInteger(input.documentRevision)) return { ok: false, code: 'invalid_field', field: 'nodeId' }
    const originalKey = typeof input.originalKey === 'string' && input.originalKey ? input.originalKey : undefined
    if (originalKey && !isValidCodeConnectMappingKey(originalKey)) return { ok: false, code: 'invalid_field', field: 'nodeId' }
    if (input.replace !== undefined && typeof input.replace !== 'boolean') return { ok: false, code: 'invalid_field', field: 'label' }
    if (input.confirmed !== undefined && typeof input.confirmed !== 'boolean') return { ok: false, code: 'invalid_field', field: 'nodeId' }
    if (input.confirmedRevision !== undefined && input.confirmedRevision !== null && !safeInteger(input.confirmedRevision)) {
      return { ok: false, code: 'invalid_field', field: 'nodeId' }
    }
    return {
      ok: true,
      input: {
        nodeId: input.nodeId, label: input.label, componentId: input.componentId,
        componentName: input.componentName, source: input.source, snippet,
        ...(input.version === undefined ? {} : { version: input.version }),
        documentRevision: input.documentRevision, originalKey,
        replace: input.replace === true,
        ...(input.confirmed === undefined ? {} : { confirmed: input.confirmed }),
        ...(input.confirmedRevision === undefined ? {} : { confirmedRevision: input.confirmedRevision }),
      },
    }
  }

  function sameFields(existing, input) {
    return existing.componentId === input.componentId &&
      existing.componentName === input.componentName &&
      existing.source === input.source &&
      (existing.snippet ?? '') === (input.snippet ?? '') &&
      (existing.version ?? null) === (input.version ?? null)
  }

  function list(documentId) {
    return enqueue(() => readList(documentId))
  }

  async function readList(documentId) {
    if (!validDocumentId(documentId) || documentId.length > limits.maxDocumentId) return { ok: false, code: 'invalid_field', field: 'nodeId' }
    const state = await load()
    const doc = has(state.documents, documentId) ? state.documents[documentId] : undefined
    return {
      ok: true,
      mappings: doc ? doc.mappings.map(cloneMapping) : [],
      catalogRevision: doc?.catalogRevision ?? 0,
    }
  }

  async function save(documentId, rawInput) {
    if (!validDocumentId(documentId) || documentId.length > limits.maxDocumentId) return { ok: false, code: 'invalid_field', field: 'nodeId' }
    const normalized = normalizeSaveInput(rawInput)
    if (!normalized.ok) return normalized
    const input = normalized.input
    return enqueue(async () => {
      const state = await load()
      const existingDoc = has(state.documents, documentId) ? state.documents[documentId] : undefined
      const existingMappings = existingDoc?.mappings ?? []
      const key = `${input.nodeId}\u0000${input.label}`
      const originalKey = input.originalKey
      const sourceIndex = originalKey ? existingMappings.findIndex(mapping => mappingKey(mapping) === originalKey) : -1
      if (originalKey && sourceIndex < 0) return { ok: false, code: 'not_found', field: 'nodeId' }
      const existingIndex = existingMappings.findIndex(mapping => mappingKey(mapping) === key)
      const existing = existingIndex >= 0 ? existingMappings[existingIndex] : undefined
      const sourceRecord = originalKey ? existingMappings[sourceIndex] : existing

      if (existing && key !== originalKey && !input.replace) {
        if (originalKey) return { ok: false, code: 'mapping_conflict', field: 'label' }
        if (!sameFields(existing, input)) return { ok: false, code: 'mapping_conflict', field: 'label' }
      }

      if (existing && originalKey === undefined && sameFields(existing, input)) {
        const sameRevision = existing.documentRevision === input.documentRevision
        const desiredConfirmed = sameRevision ? input.confirmed ?? existing.confirmed :
          input.confirmed === true && input.confirmedRevision === input.documentRevision
        const desiredConfirmedRevision = !desiredConfirmed ? null :
          input.confirmedRevision === undefined ? existing.confirmedRevision : input.confirmedRevision
        if (sameRevision && desiredConfirmed === existing.confirmed && desiredConfirmedRevision === existing.confirmedRevision) {
          return { ok: true, mapping: cloneMapping(existing), created: false, unchanged: true, refreshed: false }
        }
        const catalogRevision = (existingDoc?.catalogRevision ?? 0) + 1
        const nextMapping = { ...existing, documentRevision: input.documentRevision,
          confirmed: desiredConfirmed, confirmedRevision: desiredConfirmedRevision, catalogRevision }
        const nextMappings = existingMappings.slice()
        nextMappings[existingIndex] = nextMapping
        const nextState = {
          version: 1,
          documents: {
            __proto__: null, ...state.documents,
            [documentId]: { catalogRevision, mappings: nextMappings },
          },
        }
        await persist(nextState)
        return {
          ok: true, mapping: cloneMapping(nextMapping), created: false,
          unchanged: false, refreshed: !sameRevision,
        }
      }

      const moving = Boolean(originalKey && originalKey !== key)
      if (!existing && !moving && existingMappings.length >= limits.maxMappings) {
        return { ok: false, code: 'limit_reached', field: 'nodeId' }
      }
      if (!existingDoc && Object.keys(state.documents).length >= limits.maxDocuments) {
        return { ok: false, code: 'limit_reached', field: 'nodeId' }
      }

      const catalogRevision = (existingDoc?.catalogRevision ?? 0) + 1
      const confirmed = input.confirmed === true
      const confirmedRevision = confirmed && safeInteger(input.confirmedRevision) ? input.confirmedRevision : null
      const base = sourceRecord ?? existing
      const mapping = {
        id: base?.id ?? makeId(),
        documentId, nodeId: input.nodeId, label: input.label, componentId: input.componentId,
        componentName: input.componentName, source: input.source, snippet: input.snippet,
        ...(input.version === undefined ? {} : { version: input.version }),
        documentRevision: input.documentRevision, catalogRevision,
        confirmed, confirmedRevision,
      }
      let nextMappings = existingMappings.slice()
      if (originalKey && originalKey !== key) {
        nextMappings = nextMappings.filter(entry => mappingKey(entry) !== originalKey)
      }
      const at = nextMappings.findIndex(entry => mappingKey(entry) === key)
      if (at >= 0) nextMappings[at] = mapping
      else nextMappings.push(mapping)
      const nextState = {
        version: 1,
        documents: {
          __proto__: null, ...state.documents,
          [documentId]: { catalogRevision, mappings: nextMappings },
        },
      }
      await persist(nextState)
      const created = base === undefined
      return { ok: true, mapping: cloneMapping(mapping), created, unchanged: false, refreshed: false }
    })
  }

  async function remove(documentId, rawParams) {
    if (!validDocumentId(documentId) || documentId.length > limits.maxDocumentId) return { ok: false, code: 'invalid_field', field: 'nodeId' }
    const params = parseRemoveParams(rawParams)
    return enqueue(async () => {
      const state = await load()
      const doc = has(state.documents, documentId) ? state.documents[documentId] : undefined
      if (!doc) return { ok: true, removed: false }
      const key = `${params.nodeId}\u0000${params.label}`
      const index = doc.mappings.findIndex(mapping => mappingKey(mapping) === key)
      if (index < 0) return { ok: true, removed: false }
      const nextMappings = doc.mappings.filter((_, at) => at !== index)
      const documents = { __proto__: null, ...state.documents }
      if (nextMappings.length === 0) delete documents[documentId]
      else documents[documentId] = { catalogRevision: doc.catalogRevision + 1, mappings: nextMappings }
      await persist({ version: 1, documents })
      return { ok: true, removed: true }
    })
  }

  function rendererError(result) {
    const code = typeof result.code === 'string' ? result.code : 'CODE_CONNECT_STORAGE_ERROR'
    return {
      status: code === 'mapping_conflict' ? 'conflict' : 'error',
      code,
      ...(typeof result.field === 'string' ? { field: result.field } : {}),
      message: 'The local Code Connect mapping request was rejected.',
    }
  }

  async function listForRenderer(value) {
    if (!ownKeys(value, ['documentId']) || !validDocumentId(value.documentId)) throw invalidParams('Invalid Code Connect list request')
    const result = await list(value.documentId)
    if (!result.ok) return rendererError(result)
    return { status: 'ok', mappings: result.mappings, catalogRevision: result.catalogRevision }
  }

  async function saveForRenderer(value) {
    if (!plain(value) || !validDocumentId(value.documentId)) throw invalidParams('Invalid Code Connect save request')
    const mapping = parseMappingParams(value, { allowDocumentId: true })
    const result = await save(value.documentId, mapping)
    if (!result.ok) return rendererError(result)
    return {
      status: 'ok', mapping: result.mapping, created: result.created,
      ...(result.unchanged === undefined ? {} : { unchanged: result.unchanged }),
      ...(result.refreshed === undefined ? {} : { refreshed: result.refreshed }),
    }
  }

  async function removeForRenderer(value) {
    if (!ownKeys(value, ['documentId', 'nodeId', 'label']) || !validDocumentId(value.documentId)) throw invalidParams('Invalid Code Connect remove request')
    const result = await remove(value.documentId, { nodeId: value.nodeId, label: value.label })
    if (!result.ok) return rendererError(result)
    return { status: 'ok', removed: result.removed }
  }

  return {
    list,
    save,
    remove,
    listForRenderer,
    saveForRenderer,
    removeForRenderer,
    methods(scope = 'read') {
      return CODE_CONNECT_AUTOMATION_METHODS.filter(method => permitsAutomationMethod(method, scope))
    },
    async execute(payload, signal) {
      const request = payload?.request
      const method = methodByName.get(request?.method)
      if (!method) throw fail('METHOD_NOT_FOUND', 'Unknown Code Connect automation method')
      if (!permitsAutomationMethod(method, payload.scope)) throw fail('PERMISSION_DENIED', 'This connection does not permit this Code Connect operation')
      if (signal?.aborted) throw signal.reason ?? fail('CANCELLED', 'The Code Connect request was cancelled')
      if (!Number.isFinite(payload.deadline) || Date.now() >= payload.deadline) throw fail('TIMEOUT', 'The Code Connect request expired')
      if (request.documentId !== payload.documentId || request.session !== payload.session) throw fail('STALE_SESSION', 'The selected editor session changed')
      if (method.mutates && (!safeInteger(request.expectedRevision))) throw fail('REVISION_REQUIRED', 'The observed editor revision is required')
      let result
      if (method.name === 'codeConnect.list') {
        if (!ownKeys(request.params ?? {}, [])) throw invalidParams('codeConnect.list takes no parameters')
        result = await list(payload.documentId)
      } else if (method.name === 'codeConnect.save') {
        const params = parseMappingParams(request.params ?? {})
        result = await save(payload.documentId, params)
      } else if (method.name === 'codeConnect.remove') {
        const params = parseRemoveParams(request.params ?? {})
        result = await remove(payload.documentId, params)
      }
      return {
        ...(request.id === undefined ? {} : { id: request.id }),
        method: method.name,
        documentId: payload.documentId,
        session: payload.session,
        revision: safeInteger(request.expectedRevision) ? request.expectedRevision : 0,
        ok: result.ok,
        result,
      }
    },
  }
}
