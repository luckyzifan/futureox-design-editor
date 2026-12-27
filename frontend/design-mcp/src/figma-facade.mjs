import { isRecord } from './framing.mjs'
import { protectedPageIds } from './protected-pages.mjs'
import { buildLocalDesignContext, DESIGN_CONTEXT_NODE_LIMIT } from './figma-design-context.mjs'
import { FIGMA_COMPATIBILITY_TOOLS, callCompatibilityTool, connectedSessionIdProblem, isCompatibilityTool } from './figma-weave-tools.mjs'
import { FIGMA_DESKTOP_TOOL_SPECS, callFigmaDesktopTool, clearCodeConnectSession, codeConnectComponentIdentity, codeConnectLabelMatches, codeConnectMappingsFor, fallbackCodeConnectMappings, isFigmaDesktopTool } from './figma-desktop-tools.mjs'
import { REMOTE_FIGMA_TOOL_NAMES, REMOTE_FIGMA_TOOLS, callRemoteFigmaTool } from './figma-remote-tools.mjs'
import { TemporaryAssetStore, curlForAsset, startTemporaryAssetServer } from './figma-assets.mjs'
import { LocalWeaveRuntime, inspectMediaBytes } from './figma-weave.mjs'
import {
  FILE_KEY_PATTERN, fileKeyForDocument, isMetadataNodeId, isSimpleNodeId,
  metadataXml, normalizeNodeId, pageIdMap, spokenNodeId,
} from './figma-ids.mjs'
import {
  ASSET_BATCH_BYTES, ASSET_MIN_SCALE, ASSET_ONE_X_MAX, EXTENSION_TOOL_NAMES, FIGMA_ASSET_LIMIT,
  FIGMA_EXTENSION_TOOLS, FIGMA_MCP_GAPS, FIGMA_MCP_INSTRUCTIONS, FIGMA_MCP_TOOLS, FIND_PAGE,
  FUTUREOX_FIGMA_PRESET_FIRST_ENV, FUTUREOX_FIGMA_STRICT_TOOLS_ENV,
  METADATA_NODES_INLINE_LIMIT, METADATA_NODE_ERROR,
  METADATA_NODE_HINT, METADATA_RESPONSE_BUDGET, NODE_INDEX_MAX_NODES, NODE_INDEX_MAX_PAGES,
  OUTLINE_LIMIT, RAW_IMAGE_FORMAT, RESOLVE_LIMIT, SELECTION_DETAIL, SVG_ASSET_ATTEMPTS,
  VARIABLE_WALK, asList, bindingRefs, bytesFromPreview, clientList, done, downloadNodeIds,
  exportPlan, failure, identityOf, imageConstName, libraryCatalog, libraryFor, modeSensitive,
  nodesInSubtree, selectSvgAssetNodes, summarize, tool, unknownArguments, validateFigmaOperation,
} from './figma-facade-helpers.mjs'

// Keep the recovery list both in structuredContent and in the primary MCP
// error text (which has its own 64 KiB projection threshold).
const METADATA_RECOVERY_PAGE_LIMIT = 100
const METADATA_RECOVERY_PAGE_BYTES = 16 * 1024
// Preserve the native raster.sourceAssets batch's encoded-byte ceiling across pages.
const RAW_SOURCE_BATCH_BASE64_BYTES = 8 * 1024 * 1024 - 64 * 1024

function missingMetadataNode(bound, pageRecords, nodeId, strict) {
  if (!strict) {
    const xml = metadataXml(pageRecords.map(page => ({ ...page, type: 'canvas' })))
    return done('get_metadata', bound.identity, {
      scope: 'pages', fileKey: bound.fileKey, xml, pages: pageRecords, unresolvedNodeId: nodeId, modelText: xml,
    })
  }
  const pages = []
  let bytes = 2 // JSON array brackets
  for (const page of pageRecords) {
    if (pages.length === METADATA_RECOVERY_PAGE_LIMIT) break
    const size = Buffer.byteLength(JSON.stringify(page)) + Number(pages.length > 0)
    if (bytes + size > METADATA_RECOVERY_PAGE_BYTES) break
    pages.push(page)
    bytes += size
  }
  return failure('get_metadata', 'not_found', 'The node is not in the open document. Choose a page to continue.', bound.identity, {
    fileKey: bound.fileKey, unresolvedNodeId: nodeId, pages, pageCount: pageRecords.length,
    pagesTruncated: pages.length < pageRecords.length,
  })
}

function estimateMcpToolResponseBytes(value) {
  const modelText = value.ok === true && isRecord(value.result) && typeof value.result.modelText === 'string'
    ? value.result.modelText
    : undefined
  let copy = value
  if (modelText !== undefined) {
    copy = { ...value, result: { ...value.result } }
    delete copy.result.modelText
  }
  const serialized = JSON.stringify(copy)
  const serializedBytes = Buffer.byteLength(serialized)
  const modelBytes = modelText === undefined ? -1 : Buffer.byteLength(modelText)
  const text = modelText !== undefined && modelBytes <= 65536
    ? modelText
    : serializedBytes <= 65536
      ? serialized
      : JSON.stringify({
        ok: copy.ok, method: copy.method, documentId: copy.documentId, session: copy.session, revision: copy.revision,
        summary: 'Inspect structuredContent metadata and resource references. File bytes are available only through explicit resources/read for saving. Prefer context.get for AI inspection.',
      })
  // Count the ASCII envelope and the two UTF-8 values without encoding the result twice.
  return '{"content":[{"type":"text","text":'.length
    + Buffer.byteLength(JSON.stringify(text))
    + '}],"structuredContent":'.length
    + serializedBytes
    + (copy.ok === false ? ',"isError":true}' : ',"isError":false}').length
}

function canFitInAssetBatch(budget, bytes) {
  return Buffer.isBuffer(bytes)
    && bytes.length > 0
    && budget.entries + 1 <= budget.maxEntries
    && budget.bytes + bytes.length <= budget.maxBytes
}

export {
  FIGMA_ASSET_LIMIT, FIGMA_EXTENSION_TOOLS, FIGMA_MCP_GAPS, FIGMA_MCP_INSTRUCTIONS,
  FIGMA_MCP_TOOLS, FUTUREOX_FIGMA_PRESET_FIRST_ENV, FUTUREOX_FIGMA_STRICT_TOOLS_ENV, LocalWeaveRuntime, fileKeyForDocument,
  metadataXml, normalizeNodeId as normalizeFigmaNodeId, spokenNodeId, validateFigmaOperation,
}

let registeredBridge = null

/** Host-only registration. The facade never evaluates plugin source. */
export function registerFigmaPluginBridge(bridge) {
  if (bridge !== null && (typeof bridge !== 'object' || typeof bridge.run !== 'function')) throw new TypeError('Plugin bridge requires run()')
  registeredBridge = bridge
}
export function figmaPluginBridge() { return registeredBridge }

export class FigmaFacade {
  constructor({
    execute, methods, scope = 'write', pluginBridge = undefined, target, terminalSignal,
    localSessionId, strictFigmaTools, figmaPresetFirst, assets, assetBaseUrl, assetRequiresBearer,
    pluginRun = false, localWeave, weaveRuntime, allowIssuedSessions = false, workspaceRootHandle,
  } = {}) {
    if (typeof execute !== 'function') throw new TypeError('FigmaFacade requires the Design API execute function')
    if (!Array.isArray(methods) || methods.some(method => !isRecord(method) || typeof method.name !== 'string')) throw new TypeError('FigmaFacade requires Design API method descriptors')
    if (!['read', 'write'].includes(scope)) throw new TypeError('FigmaFacade scope must be read or write')
    this.execute = execute
    this.methodNames = new Set(methods.map(method => method.name))
    this.sourceAssetsAcceptsPageId = methods.some(method => method.name === 'raster.sourceAssets'
      && Object.hasOwn(method.inputSchema?.properties ?? {}, 'pageId'))
    this.scope = scope
    this.pluginBridge = pluginBridge
    this.target = target
    this.terminalSignal = terminalSignal
    this.localSessionId = localSessionId
    this.issuedSessionId = null
    this.allowIssuedSessions = allowIssuedSessions === true
    this.workspaceRootHandle = workspaceRootHandle
    this.assets = assets ?? new TemporaryAssetStore()
    this.assetBaseUrl = assetBaseUrl ?? null
    this.assetRequiresBearer = assetRequiresBearer ?? null
    this.autoAssetServer = null
    this.pluginRun = pluginRun === true
    this.nodeIndex = null
    this.pageCache = null
    this.documentCache = null
    this.codeConnectStores = new Map()
    this.weaveRuntime = weaveRuntime instanceof LocalWeaveRuntime ? weaveRuntime : new LocalWeaveRuntime()
    this.localWeave = localWeave === undefined
      ? process.env.FUTUREOX_LOCAL_WEAVE === '1' || process.env.FUTUREOX_LOCAL_WEAVE === 'true'
      : localWeave === true
    this.onTerminalAbort = () => {
      this.assets.clear?.()
      this.weaveRuntime?.close?.()
      this.codeConnectStores.clear()
      this.nodeIndex = null
      this.pageCache = null
      this.documentCache = null
      void this.close()
    }
    if (this.terminalSignal?.aborted) {
      this.assets.clear?.()
      this.weaveRuntime?.close?.()
    } else {
      this.terminalSignal?.addEventListener('abort', this.onTerminalAbort, { once: true })
    }
    // Tools/list presentation only. Calls remain available, and the default
    // keeps the existing Futureox extension tools listed.
    const metadataRecoveryErrors = process.env.FUTUREOX_FIGMA_METADATA_RECOVERY_ERRORS
    this.metadataRecoveryErrors = metadataRecoveryErrors === '1' || metadataRecoveryErrors === 'true'
    this.strictFigmaTools = strictFigmaTools === undefined
      ? process.env[FUTUREOX_FIGMA_STRICT_TOOLS_ENV] === '1' || process.env[FUTUREOX_FIGMA_STRICT_TOOLS_ENV] === 'true'
      : strictFigmaTools === true
    // Host-owned opt-in for Figma remote download_assets precedence. Off by
    // default so explicit defaults keep overriding authored export settings.
    this.figmaPresetFirst = figmaPresetFirst === undefined
      ? process.env[FUTUREOX_FIGMA_PRESET_FIRST_ENV] === '1' || process.env[FUTUREOX_FIGMA_PRESET_FIRST_ENV] === 'true'
      : figmaPresetFirst === true
  }

  clearSessionState(sessionKey) {
    clearCodeConnectSession(this, sessionKey)
    this.pageCache = null
    this.documentCache = null
  }

  async close() {
    this.terminalSignal?.removeEventListener('abort', this.onTerminalAbort)
    this.assets.clear?.()
    this.weaveRuntime?.close?.()
    this.codeConnectStores.clear()
    this.nodeIndex = null
    this.pageCache = null
    this.documentCache = null
    if (this.autoAssetServer) {
      const server = this.autoAssetServer
      this.autoAssetServer = null
      await server.close()
    }
  }

  listTools() {
    const canWrite = this.scope === 'write' && this.methodNames.has('document.get')
    const canUseFigma = canWrite && (this.methodNames.has('batch.apply') || this.pluginHost() !== null || this.pluginRun)
    const canOpenDocument = canWrite && this.methodNames.has('workspace.open')
    const base = FIGMA_MCP_TOOLS.filter(entry =>
      entry.annotations.readOnlyHint ||
      (canUseFigma && entry.name === 'use_figma') ||
      (canOpenDocument && entry.name === 'open_document')
    )
    const desktop = FIGMA_DESKTOP_TOOL_SPECS
      .filter(spec => !spec.mutates || canWrite)
      .map(spec => tool(spec.name, spec.description, spec.properties, spec.required, spec.annotations))
    // Local and unsupported remote write tools stay visible in an editable
    // session; every handler rechecks scope and its own prerequisites.
    const compatibility = FIGMA_COMPATIBILITY_TOOLS.filter(entry => entry.annotations.readOnlyHint || this.scope === 'write')
    const remote = REMOTE_FIGMA_TOOLS.filter(entry => entry.annotations.readOnlyHint || this.scope === 'write')
    const catalog = [...base, ...desktop, ...compatibility, ...remote]
    const listed = this.strictFigmaTools ? catalog.filter(entry => !EXTENSION_TOOL_NAMES.has(entry.name)) : catalog
    return listed.map(entry => ({ ...entry }))
  }

  sessionMatches(sessionId, context = {}) {
    if (typeof sessionId !== 'string' || !sessionId.length || sessionId.length > 256) return false
    const boundSession = context.localSessionId ?? this.localSessionId ?? this.issuedSessionId
    if (sessionId === boundSession) return true
    return this.weaveRuntime.hasBranchSession(sessionId)
  }

  async callTool(name, args, context = {}) {
    let toolArgs = args === undefined ? {} : args
    try {
      if (name === 'create_branch' && isRecord(toolArgs) && Object.hasOwn(toolArgs, 'sessionId')) {
        const problem = connectedSessionIdProblem(toolArgs.sessionId)
        if (problem) return failure(name, 'invalid_params', problem)
      }
      if (name !== 'create_session' && isRecord(toolArgs) && Object.hasOwn(toolArgs, 'sessionId')) {
        const { sessionId, ...parameters } = toolArgs
        if (!this.sessionMatches(sessionId, context))
          return failure(name, 'invalid_local_session', 'Use the active Futureox transport session ID for this connection.')
        toolArgs = parameters
      }
      if (name === 'get_metadata') return await this.metadata(toolArgs, context)
      if (name === 'get_selection') return await this.selection(toolArgs, context)
      if (name === 'get_design_context') return await this.designContext(toolArgs, context)
      if (name === 'get_screenshot') return await this.screenshot(toolArgs, context)
      if (name === 'get_variable_defs') return await this.variables(toolArgs, context)
      if (name === 'download_assets') return await this.download(toolArgs, context)
      if (name === 'use_figma') return await this.useFigma(toolArgs, context)
      if (name === 'open_document') return await this.openDocument(toolArgs, context)
      if (isFigmaDesktopTool(name)) return await callFigmaDesktopTool(this, name, toolArgs, context)
      if (REMOTE_FIGMA_TOOL_NAMES.has(name)) {
        return await callRemoteFigmaTool(this, name, toolArgs, context, { failure, done, identityOf })
      }
      if (isCompatibilityTool(name)) {
        return await callCompatibilityTool({
          name, args: toolArgs,
          sessionId: context.localSessionId ?? this.localSessionId ?? this.issuedSessionId,
          call: (method, params, fences) => this.call(method, params, context, fences),
          facade: this,
          context,
          weaveRuntime: this.weaveRuntime,
          localWeave: this.localWeave,
          publishAsset: (bytes, mimeType, filename) => this.publishAsset(bytes, mimeType, filename),
          resolveNodeId: async nodeId => {
            const fences = await this.fences(context)
            if (!fences.ok) return null
            const resolved = await this.resolveNode(nodeId, context, fences, { allowLocalId: true })
            return resolved?.ok && !resolved.missing ? resolved.localId : null
          },
        })
      }
      return failure(name, 'unknown_tool', `Unknown Figma-shaped tool ${name}`)
    } catch (error) {
      return failure(name, typeof error?.code === 'string' ? error.code : 'facade_error', error?.message || 'Figma-shaped tool failed')
    }
  }

  async call(method, params, context, fences) {
    if (!this.methodNames.has(method)) return failure(method, 'method_unavailable', `${method} is not available in this Design API session`)
    const request = {
      method, params: params ?? {},
      ...(fences ? { documentId: fences.documentId, session: fences.session, expectedRevision: fences.revision } : this.target ? { documentId: this.target.documentId, session: this.target.session } : {}),
      ...(context.requestId === undefined ? {} : { id: context.requestId }),
    }
    const response = await this.execute(request, context)
    if (!isRecord(response) || typeof response.ok !== 'boolean') return failure(method, 'invalid_backend', 'Design API returned an invalid response')
    if (method === 'document.get' && response.ok === true && isRecord(response.result) && typeof response.documentId === 'string') {
      this.documentCache = {
        key: `${response.documentId}:${response.session}:${response.revision}`,
        document: response.result,
      }
    }
    return response
  }

  async fences(context) {
    const read = await this.call('document.get', {}, context)
    if (!read.ok) return read
    const result = { ok: true, ...identityOf(read) }
    Object.defineProperty(result, 'document', { value: read.result, enumerable: false })
    return result
  }

  fileKeyProblem(fileKey) {
    if (typeof fileKey !== 'string' || !FILE_KEY_PATTERN.test(fileKey)) return 'fileKey is required and must match ^[0-9a-zA-Z]{22,128}$'
  }

  async boundFile(args, context, toolName) {
    const problem = this.fileKeyProblem(args.fileKey)
    if (problem) return failure(toolName, 'invalid_params', problem)
    const branch = this.weaveRuntime.branchForFileKey(args.fileKey)
    if (branch && toolName === 'get_metadata' && args.nodeId === undefined) {
      const identity = { documentId: branch.branchId, session: 0, revision: branch.sourceRevision }
      return { ok: true, identity, fileKey: branch.fileKey, document: branch.documentSnapshot, branch }
    }
    const read = await this.call('document.get', {}, context)
    if (!read.ok) return read
    const identity = identityOf(read)
    const fileKey = fileKeyForDocument(identity.documentId)
    if (args.fileKey !== fileKey) {
      return failure(toolName, 'file_key_mismatch', 'fileKey does not select the open document.', identity, { fileKey })
    }
    return { ok: true, identity, fileKey, document: read.result }
  }

  async loadPages(context, identity, docHint) {
    const cacheKey = identity && identity.ok !== false && typeof identity.documentId === 'string'
      ? `${identity.documentId}:${identity.session}:${identity.revision}` : null
    if (cacheKey && this.pageCache?.key === cacheKey) {
      if (context?.signal?.aborted) throw context.signal.reason ?? new DOMException('Aborted', 'AbortError')
      return this.pageCache.value
    }
    const pages = await this.call('page.list', {}, context, identity)
    if (!pages.ok) return pages
    const resolvedIdentity = identity ?? identityOf(pages)
    const docKey = typeof resolvedIdentity.documentId === 'string'
      ? `${resolvedIdentity.documentId}:${resolvedIdentity.session}:${resolvedIdentity.revision}` : null
    const doc = isRecord(docHint)
      ? docHint
      : (docKey && this.documentCache?.key === docKey ? this.documentCache.document : null)
    const hiddenPages = protectedPageIds(doc, { strict: false }).hidden
    const rawPages = Array.isArray(pages.result?.pages) ? pages.result.pages : []
    for (const page of rawPages) {
      if (page && typeof page.id === 'string' && page.internalOnly === true) hiddenPages.add(page.id)
    }
    const pageList = rawPages.filter(page =>
      page && typeof page.id === 'string' && !hiddenPages.has(page.id) && page.internalOnly !== true)
    const value = { ok: true, pages: pageList, map: pageIdMap(pageList), hiddenPages, identity: resolvedIdentity }
    if (cacheKey) this.pageCache = { key: cacheKey, value }
    return value
  }

  speak(localId, pages) {
    return spokenNodeId(localId, pages)
  }

  async collectNodes(query, context, identity) {
    const nodes = []
    let cursor = null
    const seenCursors = new Set()
    let lastIdentity = identity
    for (let page = 0; page < 8 && nodes.length < OUTLINE_LIMIT; page += 1) {
      const found = await this.call('node.find', { ...query, limit: FIND_PAGE, ...(cursor ? { cursor } : {}) }, context, identity)
      if (!found.ok) return found
      lastIdentity = identityOf(found)
      const batch = Array.isArray(found.result?.nodes) ? found.result.nodes : []
      nodes.push(...batch)
      cursor = typeof found.result?.nextCursor === 'string' && found.result.nextCursor ? found.result.nextCursor : null
      if (!cursor) return { ok: true, nodes: nodes.slice(0, OUTLINE_LIMIT), truncated: nodes.length > OUTLINE_LIMIT, nextCursor: null, identity: lastIdentity }
      if (!batch.length || seenCursors.has(cursor)) {
        return { ok: true, nodes: nodes.slice(0, OUTLINE_LIMIT), truncated: true, nextCursor: null, identity: lastIdentity }
      }
      seenCursors.add(cursor)
    }
    return { ok: true, nodes: nodes.slice(0, OUTLINE_LIMIT), truncated: true, nextCursor: cursor, identity: lastIdentity }
  }

  directNodePresent(response, expectedId) {
    if (response?.ok !== true) return false
    const returnedId = isRecord(response.result?.node) && typeof response.result.node.id === 'string'
      ? response.result.node.id
      : typeof response.result?.id === 'string' ? response.result.id : null
    return returnedId === expectedId
  }

  async advanceNodeIndex(index, pages, context, identity, stopWhen, hiddenPages) {
    if (!this.methodNames.has('node.find')) {
      index.exhausted = true
      return { ok: true }
    }
    while (true) {
      if (index.pagesFetched > 0 && stopWhen?.()) return { ok: true }
      if (index.exhausted) return { ok: true }
      if (index.inFlight) {
        const settled = await index.inFlight
        context.signal?.throwIfAborted()
        if (settled && settled.ok === false && !settled.initiatorAborted) {
          const { initiatorAborted: _, ...response } = settled
          return response
        }
        continue
      }
      if (index.pagesFetched >= NODE_INDEX_MAX_PAGES || index.localIds.size >= NODE_INDEX_MAX_NODES) {
        if (index.nextCursor) index.truncated = true
        return { ok: true }
      }
      const cursor = index.nextCursor
      if (index.pagesFetched > 0) {
        if (!cursor) {
          index.exhausted = true
          return { ok: true }
        }
        if (index.seenCursors.has(cursor)) {
          index.truncated = true
          index.exhausted = true
          return { ok: true }
        }
      }
      const fetchPage = (async () => {
        try {
          const found = await this.call('node.find', { allPages: true, limit: FIND_PAGE, ...(cursor ? { cursor } : {}) }, context, identity)
          if (!found.ok && found.error?.code === 'not_found') {
            index.exhausted = true
            return { ok: true }
          }
          if (!found.ok) return { ...found, initiatorAborted: Boolean(context.signal?.aborted) }
          if (cursor) index.seenCursors.add(cursor)
          const batch = Array.isArray(found.result?.nodes) ? found.result.nodes : []
          index.pagesFetched += 1
          for (const node of batch) {
            if (typeof node?.id !== 'string') continue
            if (hiddenPages?.size && typeof node.pageId === 'string' && hiddenPages.has(node.pageId)) continue
            if (!index.localIds.has(node.id)) {
              index.localIds.add(node.id)
              if (index.nodes.length < NODE_INDEX_MAX_NODES) index.nodes.push(node)
            }
            const spoken = this.speak(node.id, pages)
            if (!index.figmaToLocal.has(spoken)) index.figmaToLocal.set(spoken, node.id)
          }
          const next = typeof found.result?.nextCursor === 'string' && found.result.nextCursor ? found.result.nextCursor : null
          index.nextCursor = next
          if (!next) {
            index.exhausted = true
          } else if (!batch.length) {
            index.truncated = true
            index.exhausted = true
          }
          return { ok: true }
        } catch (error) {
          if (context.signal?.aborted) return { ok: false, initiatorAborted: true, error }
          throw error
        } finally {
          if (index.inFlight === fetchPage) index.inFlight = null
        }
      })()
      index.inFlight = fetchPage
      const step = await fetchPage
      if (step && step.ok === false) {
        if (step.initiatorAborted && step.error instanceof Error) throw step.error
        const { initiatorAborted: _, ...response } = step
        return response
      }
    }
  }

  async resolveNode(figmaId, context, identity, { pattern = 'simple', allowLocalId = false } = {}) {
    if (typeof figmaId !== 'string' || !figmaId.trim() || figmaId.length > 128) {
      return { error: pattern === 'metadata' ? METADATA_NODE_ERROR : 'nodeId must be a Figma node id such as 1:2 or 1-2' }
    }
    const normalized = normalizeNodeId(figmaId)
    const figmaValid = pattern === 'metadata' ? isMetadataNodeId(normalized)
      : allowLocalId ? (isSimpleNodeId(normalized) || isMetadataNodeId(normalized))
      : isSimpleNodeId(normalized)
    const localCandidate = allowLocalId && !figmaValid
      && /^[A-Za-z0-9_.:-]{1,128}$/.test(figmaId)
      && !/^I\d/.test(figmaId)
      && !/^T\d+[:-]\d+;/.test(figmaId)
    if (!figmaValid && !localCandidate) {
      return { error: pattern === 'metadata' ? METADATA_NODE_ERROR : 'nodeId must be a Figma node id such as 1:2 or 1-2' }
    }
    const pages = this.methodNames.has('page.list')
      ? await this.loadPages(context, identity)
      : { ok: true, pages: [], map: pageIdMap([]), hiddenPages: new Set(), identity: identity ?? (this.methodNames.has('document.get') ? await this.fences(context) : { ok: true, documentId: '', session: 0, revision: 0 }) }
    if (!pages.ok) return pages
    if (pages.identity && pages.identity.ok === false) return pages.identity
    const hiddenPages = pages.hiddenPages instanceof Set ? pages.hiddenPages : new Set()
    const resolvedIdentity = pages.identity ?? { documentId: '', session: 0, revision: 0 }
    if (figmaValid) {
      const pageLocal = pages.map.figmaToLocal.get(normalized)
      if (pageLocal) return { ok: true, localId: pageLocal, figmaId: normalized, kind: 'page', pages: pages.pages, identity: resolvedIdentity }
    } else {
      const directPage = pages.pages.find(page => page.id === figmaId)
      if (directPage) {
        return { ok: true, localId: directPage.id, figmaId: this.speak(directPage.id, pages.pages), kind: 'page', pages: pages.pages, identity: resolvedIdentity }
      }
    }
    const key = `${resolvedIdentity.documentId}:${resolvedIdentity.session}:${resolvedIdentity.revision}`
    if (this.nodeIndex?.key !== key) {
      this.nodeIndex = {
        key,
        figmaToLocal: new Map(pages.map.figmaToLocal),
        localIds: new Set(),
        nodes: [],
        nextCursor: null,
        seenCursors: new Set(),
        pagesFetched: 0,
        exhausted: !this.methodNames.has('node.find'),
        truncated: false,
        inFlight: null,
      }
    }
    const index = this.nodeIndex
    if (!figmaValid) {
      if (index.localIds.has(figmaId)) {
        return { ok: true, localId: figmaId, figmaId: this.speak(figmaId, pages.pages), kind: 'node', pages: pages.pages, identity: resolvedIdentity }
      }
      if (!index.exhausted) {
        const scanned = await this.advanceNodeIndex(
          index, pages.pages, context, resolvedIdentity,
          () => index.localIds.has(figmaId),
          hiddenPages,
        )
        if (!scanned.ok) return scanned
        if (index.localIds.has(figmaId)) {
          return { ok: true, localId: figmaId, figmaId: this.speak(figmaId, pages.pages), kind: 'node', pages: pages.pages, identity: resolvedIdentity }
        }
      }
      if ((!this.methodNames.has('node.find') || index.truncated) && this.methodNames.has('node.get')) {
        const direct = await this.call('node.get', { id: figmaId }, context, resolvedIdentity)
        const directPageId = typeof direct?.result?.pageId === 'string' ? direct.result.pageId : undefined
        if (this.directNodePresent(direct, figmaId) && !(directPageId && hiddenPages.has(directPageId))) {
          const spoken = this.speak(figmaId, pages.pages)
          index.localIds.add(figmaId)
          if (!index.figmaToLocal.has(spoken)) index.figmaToLocal.set(spoken, figmaId)
          return { ok: true, localId: figmaId, figmaId: spoken, kind: 'node', pages: pages.pages, identity: resolvedIdentity }
        }
      }
      return { ok: true, missing: true, figmaId, pages: pages.pages, identity: resolvedIdentity }
    }
    let localId = index.figmaToLocal.get(normalized)
    if (localId) return { ok: true, localId, figmaId: normalized, kind: 'node', pages: pages.pages, identity: resolvedIdentity }
    if (!index.exhausted) {
      const scanned = await this.advanceNodeIndex(
        index, pages.pages, context, resolvedIdentity,
        () => index.figmaToLocal.has(normalized),
        hiddenPages,
      )
      if (!scanned.ok) return scanned
      localId = index.figmaToLocal.get(normalized)
      if (localId) return { ok: true, localId, figmaId: normalized, kind: 'node', pages: pages.pages, identity: resolvedIdentity }
    }
    if ((!this.methodNames.has('node.find') || index.truncated) && this.methodNames.has('node.get')) {
      const direct = await this.call('node.get', { id: normalized }, context, resolvedIdentity)
      const directPageId = typeof direct?.result?.pageId === 'string' ? direct.result.pageId : undefined
      if (this.directNodePresent(direct, normalized) && !(directPageId && hiddenPages.has(directPageId))) {
        index.localIds.add(normalized)
        index.figmaToLocal.set(normalized, normalized)
        return { ok: true, localId: normalized, figmaId: normalized, kind: 'node', pages: pages.pages, identity: resolvedIdentity }
      }
    }
    return { ok: true, missing: true, figmaId: normalized, pages: pages.pages, identity: resolvedIdentity }
  }

  assetBase() {
    const base = typeof this.assetBaseUrl === 'function' ? this.assetBaseUrl() : this.assetBaseUrl
    return typeof base === 'string' && base ? base.replace(/\/$/, '') : null
  }

  requiresAssetBearer() {
    if (typeof this.assetRequiresBearer === 'function') return this.assetRequiresBearer() !== false
    if (typeof this.assetRequiresBearer === 'boolean') return this.assetRequiresBearer
    return this.autoAssetServer ? this.autoAssetServer.requiresBearer : true
  }

  async ensureAssetBase() {
    if (this.terminalSignal?.aborted) return
    if (this.assetBase() || this.assetBaseUrl === false) return
    if (!this.localWeave || this.scope !== 'write') return
    if (!this.autoAssetServer) {
      this.autoAssetServer = await startTemporaryAssetServer({
        store: this.assets,
        allowUnauthenticatedLoopback: true,
        unref: true,
        terminalSignal: this.terminalSignal,
      })
    }
    this.assetBaseUrl = this.autoAssetServer.url
  }

  publishAsset(bytes, mimeType, filename, { protectedIds } = {}) {
    if (this.terminalSignal?.aborted) {
      return { error: 'Backend authorization session ended; export resources expired.', code: 'backend_session_ended' }
    }
    const base = this.assetBase()
    if (!base) return { error: 'Temporary asset URLs are not available on this connection.' }
    let published
    try { published = this.assets.publish({ bytes, mimeType, filename, protectedIds }) }
    catch (error) { return { error: error?.message || 'The export could not be published', code: error?.code || 'artifact_unavailable' } }
    if (protectedIds instanceof Set && typeof published?.id === 'string') protectedIds.add(published.id)
    const url = `${base}/assets/${published.id}`
    return { url, expiresAt: new Date(published.expiresAt).toISOString(), curl: curlForAsset(url, { requiresBearer: this.requiresAssetBearer() }) }
  }

  pageXml(pages) {
    return metadataXml(pages.map(page => ({ id: this.speak(page.id, pages), name: page.name ?? '', type: 'canvas' })))
  }

  async metadata(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId']))
    if (invalid) return failure('get_metadata', 'invalid_params', invalid)
    if (args.nodeId !== undefined && (typeof args.nodeId !== 'string' || !isMetadataNodeId(normalizeNodeId(args.nodeId))))
      return failure('get_metadata', 'invalid_params', METADATA_NODE_ERROR)
    const bound = await this.boundFile(args, context, 'get_metadata')
    if (!bound.ok) return bound
    if (bound.branch) {
      const rawBranchPages = Array.isArray(bound.branch.pagesSnapshot) ? bound.branch.pagesSnapshot : []
      const branchHidden = protectedPageIds(bound.branch.documentSnapshot, { strict: false }).hidden
      const branchPages = rawBranchPages.filter(page =>
        page && typeof page.id === 'string' && !branchHidden.has(page.id) && page.internalOnly !== true)
      const pageRecords = branchPages.map(page => ({ id: this.speak(page.id, branchPages), name: page.name ?? '' }))
      const xml = this.pageXml(branchPages)
      return done('get_metadata', bound.identity, {
        scope: 'pages', fileKey: bound.fileKey, branchName: bound.branch.branchName, isLocalBranch: true,
        xml, pages: pageRecords, modelText: xml,
      })
    }
    const pages = await this.loadPages(context, bound.identity, bound.document)
    if (!pages.ok) return pages
    const pageRecords = pages.pages.map(page => ({ id: this.speak(page.id, pages.pages), name: page.name ?? '' }))
    if (args.nodeId === undefined) {
      const xml = this.pageXml(pages.pages)
      return done('get_metadata', bound.identity, { scope: 'pages', fileKey: bound.fileKey, xml, pages: pageRecords, modelText: xml })
    }
    const resolved = await this.resolveNode(args.nodeId, context, bound.identity, { pattern: 'metadata' })
    if (resolved.error) return failure('get_metadata', 'invalid_params', resolved.error, bound.identity)
    if (!resolved.ok) return resolved
    if (resolved.missing) {
      return missingMetadataNode(bound, pageRecords, normalizeNodeId(args.nodeId), this.metadataRecoveryErrors)
    }
    const query = resolved.kind === 'page' ? { pageId: resolved.localId } : { rootId: resolved.localId }
    const found = await this.collectNodes(query, context, bound.identity)
    if (!found.ok && found.error?.code === 'not_found') {
      return missingMetadataNode(bound, pageRecords, resolved.figmaId, this.metadataRecoveryErrors)
    }
    if (!found.ok) return found
    const source = found.nodes ?? []
    const spoken = source.map(node => ({
      ...node, id: this.speak(node.id, pages.pages),
      parentId: typeof node.parentId === 'string' ? this.speak(node.parentId, pages.pages) : undefined,
    }))
    const roots = resolved.kind === 'page'
      ? [{ id: resolved.figmaId, name: pages.pages.find(page => page.id === resolved.localId)?.name ?? '', type: 'canvas' }, ...spoken]
      : spoken
    const scope = resolved.kind === 'page' ? 'page' : 'subtree'
    const resultIdentity = found.identity ?? bound.identity
    const buildEnvelope = (subset, { includeNodes = false, truncated = false, nextCursor = null } = {}) => {
      const xml = metadataXml(subset)
      return done('get_metadata', resultIdentity, {
        scope, fileKey: bound.fileKey, nodeId: resolved.figmaId,
        xml,
        ...(includeNodes ? { nodes: subset } : { nodesOmitted: true }),
        nodeCount: subset.length,
        truncated,
        ...(truncated && nextCursor ? { nextCursor } : {}),
        modelText: xml,
      })
    }
    const baseTruncated = found.truncated === true
    const baseNextCursor = baseTruncated ? (found.nextCursor ?? null) : null
    let includedRoots = roots
    let budgetTruncated = false
    let envelope = buildEnvelope(includedRoots, {
      includeNodes: false,
      truncated: baseTruncated,
      nextCursor: baseNextCursor,
    })
    if (includedRoots.length > 1 && estimateMcpToolResponseBytes(envelope) > METADATA_RESPONSE_BUDGET) {
      let lo = 1
      let hi = includedRoots.length
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        const candidate = buildEnvelope(roots.slice(0, mid), { includeNodes: false, truncated: true })
        if (estimateMcpToolResponseBytes(candidate) <= METADATA_RESPONSE_BUDGET) lo = mid
        else hi = mid - 1
      }
      while (lo > 1 && estimateMcpToolResponseBytes(buildEnvelope(roots.slice(0, lo), { includeNodes: false, truncated: true })) > METADATA_RESPONSE_BUDGET) {
        lo -= 1
      }
      includedRoots = roots.slice(0, lo)
      budgetTruncated = true
      envelope = buildEnvelope(includedRoots, { includeNodes: false, truncated: true })
    }
    if (!budgetTruncated && includedRoots.length <= METADATA_NODES_INLINE_LIMIT) {
      const withNodes = buildEnvelope(includedRoots, {
        includeNodes: true,
        truncated: baseTruncated,
        nextCursor: baseNextCursor,
      })
      if (estimateMcpToolResponseBytes(withNodes) <= METADATA_RESPONSE_BUDGET) return withNodes
    }
    return envelope
  }

  async selection(args, context) {
    const invalid = unknownArguments(args, new Set())
    if (invalid) return failure('get_selection', 'invalid_params', invalid)
    const selected = await this.call('selection.get', {}, context)
    if (!selected.ok) return selected
    const identity = identityOf(selected)
    const docKey = typeof identity.documentId === 'string'
      ? `${identity.documentId}:${identity.session}:${identity.revision}` : null
    let doc = docKey && this.documentCache?.key === docKey ? this.documentCache.document : null
    if (!doc && this.methodNames.has('document.get')) {
      const readDoc = await this.call('document.get', {}, context, identity)
      if (!readDoc.ok) {
        if (readDoc.error?.code === 'stale_revision')
          return failure('get_selection', 'stale_revision', 'The document changed while reading the selection. Retry get_selection.', identityOf(readDoc), readDoc.error.details)
        return readDoc
      }
      doc = isRecord(readDoc.result) ? readDoc.result : null
    }
    const hiddenPages = protectedPageIds(doc, { strict: false }).hidden
    if (docKey && this.pageCache?.key === docKey && this.pageCache.value?.hiddenPages instanceof Set) {
      for (const pageId of this.pageCache.value.hiddenPages) hiddenPages.add(pageId)
    }
    const selectedPageId = selected.result?.pageId
    if (typeof selectedPageId === 'string' && hiddenPages.has(selectedPageId)) {
      return done('get_selection', identity, { pageId: null, ids: [], nodes: [], truncated: false })
    }
    const protectedNodeIds = new Set()
    if (hiddenPages.size > 0 && isRecord(doc) && Array.isArray(doc.pages)) {
      const docNodes = isRecord(doc.nodes) ? doc.nodes : null
      for (const page of doc.pages) {
        if (!isRecord(page) || typeof page.id !== 'string' || !hiddenPages.has(page.id) || !Array.isArray(page.children)) continue
        const stack = [...page.children]
        while (stack.length) {
          const cur = stack.pop()
          if (typeof cur !== 'string' || protectedNodeIds.has(cur)) continue
          protectedNodeIds.add(cur)
          if (docNodes && Object.hasOwn(docNodes, cur) && Array.isArray(docNodes[cur]?.children)) {
            for (const child of docNodes[cur].children) stack.push(child)
          }
        }
      }
    }
    const rawIds = Array.isArray(selected.result?.ids) ? selected.result.ids : []
    const candidateIds = hiddenPages.size > 0
      ? rawIds.filter(id => typeof id === 'string' && !hiddenPages.has(id) && !protectedNodeIds.has(id))
      : rawIds
    const hiddenDetailIds = new Set()
    const detailed = []
    for (const id of candidateIds.slice(0, SELECTION_DETAIL)) {
      const node = await this.call('node.get', { id }, context, identity)
      if (!node.ok) {
        if (node.error?.code === 'stale_revision')
          return failure('get_selection', 'stale_revision', 'The document changed while reading the selection. Retry get_selection.', identityOf(node), node.error.details)
        return node
      }
      const nodePageId = typeof node.result?.pageId === 'string'
        ? node.result.pageId
        : (typeof node.result?.node?.pageId === 'string' ? node.result.node.pageId : undefined)
      if (nodePageId && hiddenPages.has(nodePageId)) {
        hiddenDetailIds.add(id)
        continue
      }
      detailed.push(summarize(node.result))
    }
    const ids = hiddenDetailIds.size > 0
      ? candidateIds.filter(id => !hiddenDetailIds.has(id))
      : candidateIds
    return done('get_selection', identity, {
      pageId: selectedPageId, ids, nodes: detailed, truncated: ids.length > SELECTION_DETAIL,
    })
  }

  async designContextAssets(snapshot, context, identity, pages, pageId) {
    const nodes = Array.isArray(snapshot?.nodes) ? snapshot.nodes : []
    const catalog = new Map()
    for (const asset of Array.isArray(snapshot?.assets) ? snapshot.assets : []) {
      if (isRecord(asset) && typeof asset.id === 'string') catalog.set(asset.id, asset)
    }
    const urls = {}
    const downloadUrls = {}
    const assets = []
    const usedNames = new Set()
    const embedded = []
    const seen = new Set()
    const remember = (assetId, url, extra) => {
      const constName = imageConstName(assetId, usedNames)
      urls[assetId] = { url, constName, source: extra.source }
      downloadUrls[constName] = url
      assets.push({ id: assetId, constName, url, ...extra })
    }
    for (const node of nodes) {
      if (!isRecord(node) || typeof node.id !== 'string') continue
      for (const fill of Array.isArray(node.fills) ? node.fills : []) {
        if (!isRecord(fill) || fill.kind !== 'image' || fill.visible === false || typeof fill.assetId !== 'string' || seen.has(fill.assetId)) continue
        seen.add(fill.assetId)
        const asset = catalog.get(fill.assetId)
        const spoken = this.speak(node.id, pages)
        if (asset?.source === 'remote' && typeof asset.uri === 'string' && /^https?:\/\//.test(asset.uri) && !/[\s<>"']/.test(asset.uri)) {
          remember(fill.assetId, asset.uri, { source: 'remote', nodeId: spoken })
          continue
        }
        if (asset?.source === 'embedded') embedded.push({ assetId: fill.assetId, nodeId: node.id, spoken })
      }
    }
    if (embedded.length > FIGMA_ASSET_LIMIT) return {
      ok: true, urls, downloadUrls, assets,
      embeddedImageOmission: {
        reason: 'distinct_embedded_image_limit',
        omittedCount: embedded.length,
        limit: FIGMA_ASSET_LIMIT,
        recovery: { outlineTool: 'get_metadata', detailTool: 'get_design_context', scope: 'smaller_node' },
      },
    }
    if (!embedded.length || !this.methodNames.has('raster.sourceAssets'))
      return { ok: true, urls, downloadUrls, assets }
    const nodeIds = []
    for (const item of embedded) {
      if (!nodeIds.includes(item.nodeId) && nodeIds.length < FIGMA_ASSET_LIMIT) nodeIds.push(item.nodeId)
    }
    if (!nodeIds.length) return { ok: true, urls, downloadUrls, assets }
    const raw = await this.call('raster.sourceAssets', {
      nodeIds, ...(pageId && this.sourceAssetsAcceptsPageId ? { pageId } : {}),
    }, context, identity)
    if (!raw.ok) return { ...raw, method: 'get_design_context' }
    if (raw.revision !== identity.revision)
      return failure('get_design_context', 'stale_revision', 'Document changed while reading image fills.', identity)
    const returned = Array.isArray(raw.result?.assets) ? raw.result.assets : []
    if (returned.length !== embedded.length || raw.result?.rawImagesTruncated === true)
      return { ok: true, urls, downloadUrls, assets }
    const paired = []
    for (let index = 0; index < embedded.length; index += 1) {
      const item = returned[index]
      const target = embedded[index]
      if (!isRecord(item) || item.nodeId !== target.nodeId || typeof item.base64 !== 'string' || typeof item.mimeType !== 'string')
        return { ok: true, urls, downloadUrls, assets }
      if (item.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(item.base64))
        return { ok: true, urls, downloadUrls, assets }
      const bytes = Buffer.from(item.base64, 'base64')
      if (!bytes.length) return { ok: true, urls, downloadUrls, assets }
      paired.push({ target, item, bytes })
    }
    if (paired.length) await this.ensureAssetBase()
    for (const [index, pair] of paired.entries()) {
      const extension = pair.item.mimeType === 'image/jpeg' ? 'jpg' : pair.item.mimeType === 'image/webp' ? 'webp' : pair.item.mimeType === 'image/gif' ? 'gif' : 'png'
      const published = this.publishAsset(pair.bytes, pair.item.mimeType, `design-context-${index + 1}.${extension}`)
      if (published.error) continue
      remember(pair.target.assetId, published.url, {
        source: 'embedded', nodeId: pair.target.spoken, mimeType: pair.item.mimeType,
        expiresAt: published.expiresAt, curl: published.curl,
      })
    }
    return { ok: true, urls, downloadUrls, assets }
  }

  async designContext(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'clientFrameworks', 'clientLanguages', 'disableCodeConnect', 'excludeScreenshot', 'forceCode', 'skillNames']))
    if (invalid) return failure('get_design_context', 'invalid_params', invalid)
    if (args.nodeId === undefined || typeof args.nodeId !== 'string' || !isMetadataNodeId(normalizeNodeId(args.nodeId)))
      return failure('get_design_context', 'invalid_params', `nodeId is required and must be ${METADATA_NODE_HINT}`)
    for (const key of ['disableCodeConnect', 'excludeScreenshot', 'forceCode']) {
      if (args[key] !== undefined && typeof args[key] !== 'boolean') return failure('get_design_context', 'invalid_params', `${key} must be a boolean`)
    }
    const parsed = {}
    for (const key of ['clientFrameworks', 'clientLanguages', 'skillNames']) {
      const list = clientList(args[key], key)
      if (list.error) return failure('get_design_context', 'invalid_params', list.error)
      parsed[key] = list.values
    }
    const bound = await this.boundFile(args, context, 'get_design_context')
    if (!bound.ok) return bound
    const resolved = await this.resolveNode(args.nodeId, context, bound.identity, { pattern: 'metadata' })
    if (resolved.error) return failure('get_design_context', 'invalid_params', resolved.error, bound.identity)
    if (!resolved.ok) return resolved
    if (resolved.missing) return failure('get_design_context', 'not_found', `Node ${normalizeNodeId(args.nodeId)} is not in this document.`, bound.identity)
    const selection = resolved.kind === 'page' ? { pageId: resolved.localId } : { nodeIds: [resolved.localId] }
    const owner = await this.resolvePreviewPage(resolved, context, bound.identity)
    if (!owner.ok) return owner
    if (owner.pageId) selection.pageId = owner.pageId
    const contextResult = await this.call('context.get', {
      ...selection, limit: DESIGN_CONTEXT_NODE_LIMIT,
    }, context, bound.identity)
    if (!contextResult.ok) return contextResult
    const identity = identityOf(contextResult)
    let variables
    let styles
    if (this.methodNames.has('variable.list')) {
      const response = await this.call('variable.list', {}, context, identity)
      if (!response.ok) return response
      variables = response.result
    }
    if (this.methodNames.has('style.list')) {
      const response = await this.call('style.list', {}, context, identity)
      if (!response.ok) return response
      styles = response.result
    }
    const sparse = args.forceCode !== true && isRecord(contextResult.result?.pagination) && Boolean(contextResult.result.pagination.nextCursor)
    let assetUrls = {}
    let downloadUrls
    let assetRecords = []
    let embeddedImageOmission
    if (!sparse) {
      const images = await this.designContextAssets(contextResult.result, context, identity, resolved.pages, selection.pageId)
      if (!images.ok) return images
      assetUrls = images.urls
      downloadUrls = images.downloadUrls
      assetRecords = images.assets
      embeddedImageOmission = images.embeddedImageOmission
    }
    const result = buildLocalDesignContext({
      context: contextResult.result, variables, styles,
      options: {
        ...args,
        ...(parsed.clientFrameworks !== undefined ? { clientFrameworks: parsed.clientFrameworks } : {}),
        ...(parsed.clientLanguages !== undefined ? { clientLanguages: parsed.clientLanguages } : {}),
        ...(parsed.skillNames !== undefined ? { skillNames: parsed.skillNames } : {}),
        fileKey: bound.fileKey, nodeId: resolved.figmaId, assetUrls,
        speakId: id => this.speak(id, resolved.pages),
      },
    })
    if (assetRecords.length) {
      result.downloadUrls = downloadUrls
      result.assets = assetRecords
    }
    if (args.disableCodeConnect !== true) {
      let mappings
      if (this.methodNames.has('codeConnect.list')) {
        const listed = await this.call('codeConnect.list', {}, context, identity)
        if (!listed.ok) return failure('get_design_context', listed.error?.code || 'code_connect_unavailable', listed.error?.message || 'The local Code Connect store is unavailable.', identity)
        const raw = listed.result
        if (!isRecord(raw) || !Array.isArray(raw.mappings) || raw.mappings.length > 2000)
          return failure('get_design_context', 'invalid_backend', 'The local Code Connect host returned an invalid mapping list.', identity)
        mappings = await this.hostCodeConnectMappingsForContext(raw.mappings, resolved, context, identity, parsed.clientFrameworks)
      } else {
        const fallbackList = fallbackCodeConnectMappings(identity.documentId, {
          stores: this.codeConnectStores,
          sessionKey: context?.localSessionId ?? this.localSessionId ?? '',
          session: identity.session,
        })
        mappings = this.methodNames.has('node.get')
          ? await this.hostCodeConnectMappingsForContext(fallbackList, resolved, context, identity, parsed.clientFrameworks)
          : codeConnectMappingsFor(identity.documentId, [resolved.localId, resolved.figmaId], parsed.clientFrameworks, {
            stores: this.codeConnectStores,
            sessionKey: context?.localSessionId ?? this.localSessionId ?? '',
            session: identity.session,
          })
      }
      if (mappings.length && typeof result.code === 'string') {
        const block = mappings.map(mapping => `/* Code Connect ${mapping.label}: ${mapping.componentName} (${mapping.source}) */\n${mapping.snippet}`).join('\n')
        result.code = `${result.code}\n${block}`
        if (!result.sparse) result.modelText = result.code
        result.codeConnect = mappings
      }
    }
    if (embeddedImageOmission) {
      result.embeddedImageOmission = embeddedImageOmission
      const { omittedCount, limit } = embeddedImageOmission
      const notice = `/* Embedded images omitted: ${omittedCount} distinct sources exceed the per-call limit of ${limit}. Use get_metadata to find child node IDs, then call get_design_context for smaller scopes with at most ${limit} distinct embedded images each. */`
      const withNotice = `${notice}\n${result.modelText}`
      // MCP drops over-budget model text; keep the omission visible even when
      // Code Connect snippets push the generated text above that threshold.
      result.modelText = Buffer.byteLength(withNotice) <= 65536
        ? withNotice
        : `${notice}\nGenerated model text exceeds the response text budget. Narrow nodeId for code.`
    }
    if (args.excludeScreenshot !== true && this.methodNames.has('preview.capture')) {
      const shot = await this.capturePng(resolved, context, identity, { inline: true, pageId: selection.pageId })
      if (shot.ok) result.screenshot = shot.shot
      else result.screenshotError = shot.error
    }
    return done('get_design_context', identity, result)
  }

  async hostCodeConnectMappingsForContext(mappingList, resolved, context, identity, frameworks) {
    if (!this.methodNames.has('node.get')) return []
    const targetRead = await this.call('node.get', { id: resolved.localId }, context, identity)
    if (!targetRead.ok) return []
    const targetPayload = isRecord(targetRead.result?.node) ? targetRead.result.node : isRecord(targetRead.result) ? targetRead.result : null
    const targetNode = isRecord(targetPayload) && typeof targetPayload.id === 'string' && targetPayload.id.length > 0 ? targetPayload : null
    if (!targetNode) return []
    const liveIdentity = codeConnectComponentIdentity(targetNode)
    if (!liveIdentity) return []
    const cache = new Map([[resolved.localId, targetNode]])
    const readNodeFor = async id => {
      if (cache.has(id)) return cache.get(id)
      const read = await this.call('node.get', { id }, context, identity)
      const payload = read.ok ? (isRecord(read.result?.node) ? read.result.node : isRecord(read.result) ? read.result : null) : null
      const node = isRecord(payload) && typeof payload.id === 'string' && payload.id.length > 0 ? payload : null
      cache.set(id, node)
      return node
    }
    const order = []
    for (const id of [resolved.localId, resolved.figmaId, liveIdentity.componentId]) {
      if (typeof id === 'string' && id && !order.includes(id)) order.push(id)
    }
    const seenLabels = new Set()
    const found = []
    for (const candidateId of order) {
      for (const mapping of mappingList) {
        if (!isRecord(mapping) || typeof mapping.nodeId !== 'string' || typeof mapping.label !== 'string') continue
        if (mapping.nodeId !== candidateId || seenLabels.has(mapping.label)) continue
        if (mapping.componentId !== liveIdentity.componentId) continue
        if (!codeConnectLabelMatches(frameworks, mapping.label)) continue
        if (typeof mapping.componentName !== 'string' || typeof mapping.source !== 'string') continue
        if (liveIdentity.role === 'instance') {
          const componentNode = await readNodeFor(liveIdentity.componentId)
          if (!componentNode) continue
          const componentIdentity = codeConnectComponentIdentity(componentNode)
          if (!componentIdentity || componentIdentity.role !== 'component' || componentIdentity.componentId !== liveIdentity.componentId) continue
        }
        if (candidateId !== resolved.localId) {
          const mainNode = await readNodeFor(mapping.nodeId)
          if (!mainNode) continue
          const mainIdentity = codeConnectComponentIdentity(mainNode)
          if (!mainIdentity || mainIdentity.componentId !== mapping.componentId) continue
        }
        seenLabels.add(mapping.label)
        found.push({
          nodeId: mapping.nodeId, componentId: mapping.componentId, label: mapping.label,
          componentName: mapping.componentName, source: mapping.source,
          snippet: typeof mapping.snippet === 'string' ? mapping.snippet : '',
        })
      }
    }
    return found
  }

  async resolvePreviewPage(resolved, context, identity) {
    if (resolved.kind !== 'node') return { ok: true }
    const { documentId, session, revision } = identity
    const index = this.nodeIndex
    // Resolve ownership on the same fenced revision as the node lookup.
    let owner = index?.key === `${documentId}:${session}:${revision}`
      ? index.nodes.find(node => node.id === resolved.localId) : undefined
    if (!owner && this.methodNames.has('node.get')) {
      const node = await this.call('node.get', { id: resolved.localId }, context, identity)
      if (!node.ok) return node
      if (node.documentId !== documentId || node.session !== session || node.revision !== revision) {
        return failure('node.get', 'stale_revision', 'The document changed while resolving the owner page.', identity)
      }
      owner = node.result
    }
    // Legacy adapters without an owner retain their existing native validation.
    return { ok: true, pageId: typeof owner?.pageId === 'string' && owner.pageId ? owner.pageId : undefined }
  }

  async capturePng(target, context, identity, { maxDimension = 1024, contentsOnly, inline = false, pageId, tool = 'get_screenshot' } = {}) {
    const params = {
      format: 'png', maxDimension,
      ...(contentsOnly === undefined ? {} : { contentsOnly }),
      ...(target.kind === 'page' ? { pageId: target.localId } : { nodeIds: [target.localId], ...(pageId ? { pageId } : {}) }),
    }
    const captured = await this.call('preview.capture', params, context, identity)
    if (!captured.ok) return captured
    if (captured.documentId !== identity.documentId || captured.session !== identity.session || captured.revision !== identity.revision) {
      return failure(tool, 'stale_revision', 'The document changed during capture. Request a new preview.', identity)
    }
    const bytes = bytesFromPreview(captured.result, 'image/png')
    if (!bytes) return failure(tool, 'invalid_backend', 'The export did not return PNG bytes', identity)
    await this.ensureAssetBase()
    const published = this.publishAsset(bytes, 'image/png', `${String(target.figmaId).replace(/[^0-9A-Za-z_-]+/g, '-')}.png`)
    if (published.error) return failure(tool, published.code || 'artifact_unavailable', published.error, identity)
    const pngDims = inspectMediaBytes(bytes, 'image/png')
    const renderedSize = {
      width: captured.result?.width ?? pngDims.width ?? null,
      height: captured.result?.height ?? pngDims.height ?? null,
    }
    const naturalSize = {
      width: captured.result?.naturalWidth ?? renderedSize.width,
      height: captured.result?.naturalHeight ?? renderedSize.height,
    }
    const longestNatural = Number.isFinite(naturalSize.width) && Number.isFinite(naturalSize.height)
      ? Math.max(naturalSize.width, naturalSize.height)
      : 0
    const computedScale = Number.isFinite(captured.result?.scale)
      ? captured.result.scale
      : (longestNatural > 0 && Number.isFinite(renderedSize.width) && naturalSize.width > 0
        ? Number((renderedSize.width / naturalSize.width).toFixed(6))
        : (longestNatural > 0 ? Number(Math.min(1, maxDimension / longestNatural).toFixed(6)) : 1))
    const usedContentsOnly = typeof captured.result?.contentsOnly === 'boolean' ? captured.result.contentsOnly : contentsOnly !== false
    const shot = {
      url: published.url, expiresAt: published.expiresAt, curl: published.curl, mimeType: 'image/png',
      width: renderedSize.width, height: renderedSize.height,
      original_width: naturalSize.width, original_height: naturalSize.height,
      renderedSize, naturalSize, scale: computedScale, nodeId: target.figmaId,
      contentsOnly: usedContentsOnly, pixelSource: 'product-cpu-export',
      ...(inline ? {
        format: 'futureox.design-preview.v1', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`,
        naturalWidth: naturalSize.width, naturalHeight: naturalSize.height,
      } : { inlineImage: false }),
    }
    return { ok: true, identity: identityOf(captured), shot }
  }

  async screenshot(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'maxDimension', 'contentsOnly', 'enableBase64Response']))
    if (invalid) return failure('get_screenshot', 'invalid_params', invalid)
    if (args.nodeId === undefined) return failure('get_screenshot', 'invalid_params', 'nodeId is required')
    const { maxDimension, contentsOnly, enableBase64Response } = args
    if (maxDimension !== undefined && (!Number.isSafeInteger(maxDimension) || maxDimension < 1 || maxDimension > 65536))
      return failure('get_screenshot', 'invalid_params', 'maxDimension must be an integer from 1 to 65536')
    if ([contentsOnly, enableBase64Response].some(value => value !== undefined && typeof value !== 'boolean'))
      return failure('get_screenshot', 'invalid_params', 'contentsOnly and enableBase64Response must be booleans')
    const bound = await this.boundFile(args, context, 'get_screenshot')
    if (!bound.ok) return bound
    const resolved = await this.resolveNode(args.nodeId, context, bound.identity, { allowLocalId: true })
    if (resolved.error) return failure('get_screenshot', 'invalid_params', resolved.error, bound.identity)
    if (!resolved.ok) return resolved
    if (resolved.missing) return failure('get_screenshot', 'not_found', `Node ${normalizeNodeId(args.nodeId)} is not in this document.`, bound.identity)
    const owner = await this.resolvePreviewPage(resolved, context, bound.identity)
    if (!owner.ok) return owner
    const shot = await this.capturePng(resolved, context, bound.identity, {
      maxDimension: maxDimension ?? 1024, contentsOnly: contentsOnly === true, inline: enableBase64Response === true, pageId: owner.pageId,
    })
    if (!shot.ok) return shot
    const { url, curl, width, height, original_width, original_height } = shot.shot
    const text = `${url}\n${curl}\nwidth ${width} height ${height}\noriginal_width ${original_width} original_height ${original_height}`
    return done('get_screenshot', shot.identity, { ...shot.shot, fileKey: bound.fileKey, maxDimension: maxDimension ?? 1024, modelText: text })
  }

  async variables(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'clientFrameworks', 'clientLanguages']))
    if (invalid) return failure('get_variable_defs', 'invalid_params', invalid)
    if (args.nodeId === undefined) return failure('get_variable_defs', 'invalid_params', 'nodeId is required')
    const parsedLists = {}
    for (const key of ['clientFrameworks', 'clientLanguages']) {
      const list = clientList(args[key], key)
      if (list.error) return failure('get_variable_defs', 'invalid_params', list.error)
      parsedLists[key] = list.values
    }
    const bound = await this.boundFile(args, context, 'get_variable_defs')
    if (!bound.ok) return bound
    const located = await this.resolveNode(args.nodeId, context, bound.identity, { allowLocalId: true })
    if (located.error) return failure('get_variable_defs', 'invalid_params', located.error, bound.identity)
    if (!located.ok) return located
    if (located.missing) return failure('get_variable_defs', 'not_found', `Node ${normalizeNodeId(args.nodeId)} is not in this document.`, bound.identity)
    const variables = await this.call('variable.list', {}, context, bound.identity)
    if (!variables.ok) return variables
    const identity = bound.identity
    const styles = await this.call('style.list', {}, context, identity)
    if (!styles.ok) return styles
    const styleList = asList(styles.result)
    const stylesById = new Map(styleList.map(style => [style.id, style]))
    const variableList = asList(variables.result)
    const byId = new Map(variableList.map(variable => [variable.id, variable]))
    const validKinds = new Map()
    const matchesKind = (id, kind, visiting = new Set()) => {
      if (typeof id !== 'string' || !id) return false
      const key = `${kind}\0${id}`
      if (validKinds.has(key)) return validKinds.get(key)
      if (visiting.has(id)) return false
      const entry = byId.get(id)
      const values = entry?.kind === kind && isRecord(entry.values) ? Object.values(entry.values) : []
      if (!values.length) {
        validKinds.set(key, false)
        return false
      }
      visiting.add(id)
      const ok = values.every(value => {
        if (isRecord(value) && typeof value.alias === 'string' && value.alias) {
          return matchesKind(value.alias, kind, visiting)
        }
        return kind === 'color' || kind === 'string' ? typeof value === 'string'
          : kind === 'number' ? typeof value === 'number' && Number.isFinite(value)
            : kind === 'boolean' ? typeof value === 'boolean'
              : false
      })
      visiting.delete(id)
      validKinds.set(key, ok)
      return ok
    }
    const expectedKind = path =>
      path.endsWith('.color') || path.endsWith('.tintColor') || path.endsWith('.secondaryColor') ? 'color'
        : path.endsWith('.fontId') || path.endsWith('.fontFamily') || path.endsWith('.fontStyle') ? 'string'
          : path === 'visible' ? 'boolean'
            : 'number'
    const styleBindingAllowed = (field, style, path, source) => {
      if (style.kind === 'paint') {
        if (field === 'fills') {
          return path.startsWith('fills.') ||
            (Array.isArray(style.strokes) && style.strokes.length > 0 && path.startsWith('strokes.') &&
              !(isRecord(source.styleRefs) && typeof source.styleRefs.strokes === 'string' && source.styleRefs.strokes)) ||
            (Array.isArray(style.effects) && style.effects.length > 0 && path.startsWith('effects.') &&
              !(isRecord(source.styleRefs) && typeof source.styleRefs.effects === 'string' && source.styleRefs.effects))
        }
        if (field === 'strokes') return path.startsWith('strokes.') || ((!Array.isArray(style.strokes) || style.strokes.length === 0) && path.startsWith('fills.'))
        return false
      }
      if (style.kind === 'text' && field === 'textStyle') return path === 'fontSize' || path.startsWith('textStyle.')
      if (style.kind === 'effect' && field === 'effects') return path.startsWith('effects.')
      if (style.kind === 'grid' && field === 'layoutGrids') return path.startsWith('layoutGrids.')
      return false
    }
    const styleBindingActive = (style, path) => {
      const fillMatch = /^fills\.(\d+)\.(?:color|opacity|stops\.(\d+)\.color)$/.exec(path)
      if (fillMatch) {
        const fill = Array.isArray(style.value) ? style.value[Number(fillMatch[1])] : undefined
        if (!isRecord(fill) || fill.visible === false) return false
        if (fillMatch[2] !== undefined) {
          const stop = Array.isArray(fill.stops) ? fill.stops[Number(fillMatch[2])] : undefined
          if (!isRecord(stop)) return false
        }
        return true
      }
      const strokeMatch = /^strokes\.(\d+)\./.exec(path)
      if (strokeMatch) {
        const stroke = Array.isArray(style.strokes) ? style.strokes[Number(strokeMatch[1])] : undefined
        return isRecord(stroke) && stroke.visible !== false
      }
      const effectMatch = /^effects\.(\d+)\./.exec(path)
      if (effectMatch) {
        const effects = style.kind === 'effect' ? style.value : style.effects
        const effect = Array.isArray(effects) ? effects[Number(effectMatch[1])] : undefined
        return isRecord(effect) && effect.visible !== false
      }
      return true
    }
    const usedVariables = new Set()
    const usedStyles = new Set()
    const sites = []
    const seenSites = new Set()
    const noteBinding = (variableId, nodeId, parentId, sensitive) => {
      if (typeof variableId !== 'string' || !variableId) return
      usedVariables.add(variableId)
      const key = `${sensitive ? 'node' : 'parent'}\0${sensitive ? nodeId : parentId}\0${variableId}`
      if (seenSites.has(key)) return
      seenSites.add(key)
      sites.push({ variableId, nodeId, parentId, sensitive })
    }
    const take = (source, nodeId, parentId, sensitive) => {
      const ordinary = !source.instance && !source.instanceOrigin
      const styleFieldOverridden = field =>
        (field === 'fills' && source.sketchLayerStyleOverridden === true) ||
        ((field === 'textStyle' || field === 'text') && source.sketchTextStyleOverridden === true)
      for (const ref of bindingRefs(source)) {
        if (isRecord(ref.bindings)) for (const value of Object.values(ref.bindings)) noteBinding(value, nodeId, parentId, sensitive)
        if (isRecord(ref.styleRefs)) for (const [field, value] of Object.entries(ref.styleRefs)) {
          if (typeof value !== 'string' || !value) continue
          if (ref === source && ordinary && styleFieldOverridden(field)) continue
          usedStyles.add(value)
        }
      }
      // The kernel installs shared style payloads before applying node-level
      // bindings. Project active style-level bindings (both direct literals and
      // valid alias chains) per non-overridden field; instance overrides need
      // effective provenance, node bindings win on the same path, and hidden
      // paint/effect entries do not contribute.
      if (!ordinary) return
      const styleRefs = isRecord(source.styleRefs) ? source.styleRefs : {}
      for (const [field, styleId] of Object.entries(styleRefs)) {
        if (typeof styleId !== 'string' || !styleId) continue
        if (styleFieldOverridden(field)) continue
        const style = stylesById.get(styleId)
        if (!isRecord(style) || !isRecord(style.bindings)) continue
        for (const [path, variableId] of Object.entries(style.bindings)) {
          if (!styleBindingAllowed(field, style, path, source)) continue
          if (!styleBindingActive(style, path)) continue
          if (isRecord(source.bindings) && Object.hasOwn(source.bindings, path)) continue
          if (matchesKind(variableId, expectedKind(path))) noteBinding(variableId, nodeId, parentId, sensitive)
        }
      }
    }
    let ids = []
    if (located.kind === 'page') {
      if (!this.methodNames.has('node.find')) return failure('get_variable_defs', 'method_unavailable', 'node.find is not available, so variables used on a page cannot be collected.', identity)
      const found = await this.collectNodes({ pageId: located.localId }, context, identity)
      if (!found.ok) return found
      for (const node of found.nodes ?? []) if (typeof node?.id === 'string') ids.push(node.id)
    } else {
      ids = [located.localId]
      if (this.methodNames.has('node.find')) {
        const found = await this.collectNodes({ rootId: located.localId }, context, identity)
        if (found.ok) {
          const seen = new Set(ids)
          for (const node of found.nodes) if (typeof node?.id === 'string' && !seen.has(node.id)) { seen.add(node.id); ids.push(node.id) }
        }
      }
    }
    const walked = ids.slice(0, VARIABLE_WALK)
    for (const id of walked) {
      const node = await this.call('node.get', { id }, context, identity)
      if (!node.ok) return node
      const source = node.result?.node ?? node.result ?? {}
      const parentId = typeof node.result?.parentId === 'string' ? node.result.parentId : ''
      take(source, id, parentId, modeSensitive(source))
    }
    const pending = [...usedVariables]
    const seen = new Set()
    while (pending.length && seen.size < 200) {
      const id = pending.pop()
      if (seen.has(id)) continue
      seen.add(id)
      usedVariables.add(id)
      for (const value of Object.values(byId.get(id)?.values ?? {})) {
        if (isRecord(value) && typeof value.alias === 'string' && !seen.has(value.alias)) pending.push(value.alias)
      }
    }
    const resolutions = new Map()
    let resolutionTruncated = false
    let resolutionIncomplete = false
    if (this.methodNames.has('variable.resolve')) {
      const qualified = sites.filter(site => byId.has(site.variableId))
      const chosen = qualified.slice(0, RESOLVE_LIMIT)
      resolutionTruncated = qualified.length > chosen.length
      for (const site of chosen) {
        const literal = await this.call('variable.resolve', { variableId: site.variableId, nodeId: site.nodeId }, context, identity)
        if (!literal.ok) {
          if (literal.error?.code === 'stale_revision') return literal
          resolutionIncomplete = true
          continue
        }
        if (literal.revision !== identity.revision) return failure('get_variable_defs', 'stale_revision', 'Document changed while resolving variables. Read the node again.', identity)
        const value = literal.result?.value
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
          resolutionIncomplete = true
          continue
        }
        const variable = byId.get(site.variableId)
        const modes = isRecord(literal.result?.modes) ? literal.result.modes : {}
        const mode = variable?.collection && typeof modes[variable.collection] === 'string' ? modes[variable.collection] : undefined
        const hit = { nodeId: this.speak(site.nodeId, located.pages), value, ...(mode ? { mode } : {}) }
        const list = resolutions.get(site.variableId) ?? []
        list.push(hit)
        resolutions.set(site.variableId, list)
      }
    }
    const libraries = libraryCatalog(bound.document)
    const label = entry => {
      const library = libraryFor(entry, libraries)
      return library ? { ...entry, libraryKey: library.key, libraryName: library.name, isLibrary: true } : entry
    }
    const withResolution = entry => {
      const hits = resolutions.get(entry?.id) ?? []
      if (!hits.length) return entry
      const distinct = []
      for (const hit of hits) {
        if (!distinct.some(item => item.value === hit.value && item.mode === hit.mode)) distinct.push(hit)
      }
      if (distinct.length > 8) resolutionTruncated = true
      if (distinct.length === 1) {
        const hit = distinct[0]
        const nodes = [...new Set(hits.map(item => item.nodeId))]
        return {
          ...entry, resolvedValue: hit.value, ...(hit.mode ? { resolvedMode: hit.mode } : {}),
          ...(nodes.length === 1 ? { resolvedNodeId: nodes[0] } : {}),
        }
      }
      return { ...entry, resolvedValues: distinct.slice(0, 8) }
    }
    const selectedVariables = variableList.filter(entry => usedVariables.has(entry.id)).map(entry => withResolution(label(entry)))
    const selectedStyles = styleList.filter(entry => usedStyles.has(entry.id)).map(label)
    const usedLibraries = []
    for (const entry of [...selectedVariables, ...selectedStyles]) {
      if (typeof entry.libraryKey === 'string' && !usedLibraries.some(library => library.key === entry.libraryKey)) usedLibraries.push({ key: entry.libraryKey, name: entry.libraryName })
    }
    const resolveAuthoredFallback = (entry, visited = new Set()) => {
      if (!isRecord(entry) || !isRecord(entry.values)) return undefined
      if (typeof entry.id === 'string') {
        if (visited.has(entry.id)) return undefined
        visited.add(entry.id)
      }
      const firstVal = Object.values(entry.values)[0]
      if (isRecord(firstVal) && typeof firstVal.alias === 'string' && firstVal.alias) {
        const target = byId.get(firstVal.alias)
        return target ? resolveAuthoredFallback(target, visited) : undefined
      }
      if (typeof firstVal === 'string' || typeof firstVal === 'number' || typeof firstVal === 'boolean') {
        return firstVal
      }
      return undefined
    }
    const projection = new Map()
    const idsByProjectionKey = new Map()
    for (const entry of selectedVariables) {
      const key = typeof entry.name === 'string' && entry.name ? entry.name : entry.id
      const ids = idsByProjectionKey.get(key) ?? new Set()
      ids.add(entry.id)
      idsByProjectionKey.set(key, ids)
      if (entry.resolvedValue !== undefined) projection.set(key, entry.resolvedValue)
      else if (Array.isArray(entry.resolvedValues) && entry.resolvedValues.length > 0 && entry.resolvedValues[0]?.value !== undefined) {
        projection.set(key, entry.resolvedValues[0].value)
      } else {
        const fallbackVal = resolveAuthoredFallback(entry)
        if (fallbackVal !== undefined) projection.set(key, fallbackVal)
      }
    }
    // Keep the historical projection intact; only the typed variables can
    // distinguish all entries sharing a key. Sort independent of document order.
    const collisions = [...idsByProjectionKey.keys()].filter(key => idsByProjectionKey.get(key).size > 1).sort()
      .map(key => ({ key, variableIds: [...idsByProjectionKey.get(key)].sort() }))
    return done('get_variable_defs', identityOf(styles), {
      format: 'futureox.variable-defs.v1',
      provenance: 'local-document-design-system',
      nodeId: located.figmaId, fileKey: bound.fileKey,
      variables: selectedVariables, styles: selectedStyles, libraries: usedLibraries,
      variableDefs: Object.fromEntries(projection),
      ...(collisions.length ? {
        variableDefsAmbiguities: {
          collisions,
          guidance: 'The listed variableDefs keys are ambiguous. Use variables by collection and ID for these keys; variableDefs retains its legacy single value.',
        },
      } : {}),
      teamLibraries: false,
      truncated: ids.length > walked.length,
      ...(parsedLists.clientFrameworks !== undefined ? { clientFrameworks: parsedLists.clientFrameworks } : {}),
      ...(parsedLists.clientLanguages !== undefined ? { clientLanguages: parsedLists.clientLanguages } : {}),
      ...(resolutionTruncated ? { resolutionTruncated: true } : {}),
      ...(resolutionIncomplete ? { resolutionIncomplete: true } : {}),
    })
  }

  async download(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'nodeId', 'nodeIds', 'defaultFormat', 'defaultScale']))
    if (invalid) return failure('download_assets', 'invalid_params', invalid)
    const parsed = downloadNodeIds(args.nodeId, args.nodeIds)
    if (parsed.error) return failure('download_assets', 'invalid_params', parsed.error)
    const normalizedFormat = args.defaultFormat === 'jpeg' ? 'jpg' : args.defaultFormat
    const formatProblem = normalizedFormat !== undefined && !['png', 'jpg', 'svg', 'pdf'].includes(normalizedFormat)
    if (formatProblem) return failure('download_assets', 'invalid_params', 'defaultFormat must be png, jpg, svg, or pdf')
    if (args.defaultScale !== undefined && (!Number.isFinite(args.defaultScale) || args.defaultScale < ASSET_MIN_SCALE || args.defaultScale > 4))
      return failure('download_assets', 'invalid_params', `defaultScale must be a number from ${ASSET_MIN_SCALE} to 4`)
    const normalizedArgs = normalizedFormat === args.defaultFormat ? args : { ...args, defaultFormat: normalizedFormat }
    const bound = await this.boundFile(normalizedArgs, context, 'download_assets')
    if (!bound.ok) return bound
    const targets = []
    for (const figmaId of parsed.ids) {
      const resolved = await this.resolveNode(figmaId, context, bound.identity, { allowLocalId: true })
      if (resolved.error) return failure('download_assets', 'invalid_params', resolved.error, bound.identity)
      if (!resolved.ok) return resolved
      if (resolved.missing || resolved.kind === 'page') return failure('download_assets', 'not_found', `Node ${figmaId} is not in this document.`, bound.identity)
      targets.push(resolved)
    }
    // Carry the fenced native owner receipt into each downstream export.
    // Resolve all roots, including any whose primary render later hits the shared budget.
    const ownedTargets = []
    const canReadRaw = this.methodNames.has('raster.sourceAssets')
    for (const target of targets) {
      context.signal?.throwIfAborted()
      const node = await this.call('node.get', { id: target.localId }, context, bound.identity)
      if (!node.ok) return node
      if (node.revision !== bound.identity.revision) return failure('download_assets', 'stale_revision', 'Document changed during export. Start a new batch.', bound.identity)
      const owner = node.result?.pageId
      const pageId = typeof owner === 'string' && owner ? owner : undefined
      const record = node.result?.node ?? node.result
      ownedTargets.push({
        ...target, pageId, plan: exportPlan(record, normalizedArgs, { presetFirst: this.figmaPresetFirst }),
        // Retain no arbitrary authored fields. The unchanged legacy inline
        // fallback only needs the fills when native source reads are absent.
        ...(!canReadRaw && Array.isArray(record?.fills) ? { inlineFills: record.fills.filter(isRecord).map(({ visible, dataUrl }) => ({ visible, dataUrl })) } : {}),
      })
    }
    await this.ensureAssetBase()
    const storeMaxBytes = Number.isSafeInteger(this.assets?.maxBytes) && this.assets.maxBytes > 0
      ? this.assets.maxBytes
      : ASSET_BATCH_BYTES
    const storeMaxEntries = Number.isSafeInteger(this.assets?.maxEntries) && this.assets.maxEntries > 0
      ? this.assets.maxEntries
      : 64
    const batchBudget = {
      bytes: 0,
      entries: 0,
      maxBytes: Math.min(ASSET_BATCH_BYTES, storeMaxBytes),
      maxEntries: storeMaxEntries,
      protectedIds: new Set(),
    }
    const exports = []
    let exportsTruncated = false
    const fetchedNodes = []
    const svgRoots = new Set()
    for (const target of ownedTargets) {
      context.signal?.throwIfAborted()
      fetchedNodes.push(target)
      const { plan } = target
      const rendered = await this.renderAsset(target, plan, context, bound.identity)
      if (!rendered.ok) return rendered
      if (!canFitInAssetBatch(batchBudget, rendered.bytes)) {
        if (exports.length === 0) {
          return failure('download_assets', 'artifact_unavailable', 'The batch exceeds the export byte budget. Use fewer nodes or a smaller scale.', bound.identity)
        }
        exportsTruncated = true
        break
      }
      const extension = plan.format === 'jpg' ? 'jpg' : plan.format
      const mimeType = plan.format === 'svg' ? 'image/svg+xml' : plan.format === 'pdf' ? 'application/pdf' : plan.format === 'jpg' ? 'image/jpeg' : 'image/png'
      const published = this.publishAsset(
        rendered.bytes, mimeType, `${target.figmaId.replace(/[^0-9A-Za-z_-]+/g, '-')}.${extension}`,
        { protectedIds: batchBudget.protectedIds },
      )
      if (published.error) {
        if (published.code === 'artifact_unavailable' && exports.length > 0) {
          exportsTruncated = true
          break
        }
        return failure('download_assets', published.code || 'artifact_unavailable', published.error, bound.identity)
      }
      batchBudget.bytes += rendered.bytes.length
      batchBudget.entries += 1
      if (plan.format === 'svg') svgRoots.add(target.localId)
      exports.push({
        nodeId: target.figmaId, format: plan.format, scale: plan.scale, url: published.url, expiresAt: published.expiresAt, curl: published.curl,
        renderedSize: rendered.renderedSize, naturalSize: rendered.naturalSize,
        ...(plan.pdfEncoding ? { pdfEncoding: plan.pdfEncoding } : {}),
        ...(plan.authoredScaleIgnored ? { authoredScaleIgnored: true } : {}),
      })
    }
    let rawImages = []
    let rawImagesTruncated = false
    if (canReadRaw) {
      const grouped = await this.downloadSourceAssets(ownedTargets, context, bound.identity)
      if (!grouped.ok) return grouped
      const { assets } = grouped
      rawImagesTruncated = grouped.truncated
      for (const [index, asset] of assets.entries()) {
        if (typeof asset?.base64 !== 'string' || typeof asset.mimeType !== 'string') continue
        const bytes = Buffer.from(asset.base64, 'base64')
        if (!bytes.length) continue
        if (!canFitInAssetBatch(batchBudget, bytes)) {
          rawImagesTruncated = true
          break
        }
        const extension = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType === 'image/webp' ? 'webp' : asset.mimeType === 'image/gif' ? 'gif' : 'png'
        const published = this.publishAsset(bytes, asset.mimeType, `raw-${index + 1}.${extension}`, { protectedIds: batchBudget.protectedIds })
        if (published.error) {
          if (published.code === 'artifact_unavailable') {
            rawImagesTruncated = true
            break
          }
          return failure('download_assets', published.code || 'artifact_unavailable', published.error, bound.identity)
        }
        batchBudget.bytes += bytes.length
        batchBudget.entries += 1
        rawImages.push({
          nodeId: this.speak(asset.nodeId, targets[0].pages), url: published.url, expiresAt: published.expiresAt, curl: published.curl,
          mimeType: asset.mimeType, format: RAW_IMAGE_FORMAT[asset.mimeType] ?? 'original',
        })
      }
    } else {
      const inlineFills = []
      for (const target of fetchedNodes) {
        for (const fill of target.inlineFills ?? []) {
          if (!isRecord(fill) || fill.visible === false || typeof fill.dataUrl !== 'string') continue
          const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(fill.dataUrl)
          if (match) inlineFills.push({ nodeId: target.figmaId, mimeType: match[1].toLowerCase(), base64: match[2] })
        }
      }
      rawImagesTruncated = inlineFills.length > FIGMA_ASSET_LIMIT
      for (const [index, fill] of inlineFills.slice(0, FIGMA_ASSET_LIMIT).entries()) {
        const bytes = Buffer.from(fill.base64, 'base64')
        if (!bytes.length) continue
        if (!canFitInAssetBatch(batchBudget, bytes)) {
          rawImagesTruncated = true
          break
        }
        const extension = fill.mimeType === 'image/jpeg' ? 'jpg' : fill.mimeType === 'image/webp' ? 'webp' : fill.mimeType === 'image/gif' ? 'gif' : 'png'
        const published = this.publishAsset(bytes, fill.mimeType, `raw-${index + 1}.${extension}`, { protectedIds: batchBudget.protectedIds })
        if (published.error) {
          if (published.code === 'artifact_unavailable') {
            rawImagesTruncated = true
            break
          }
          return failure('download_assets', published.code || 'artifact_unavailable', published.error, bound.identity)
        }
        batchBudget.bytes += bytes.length
        batchBudget.entries += 1
        rawImages.push({
          nodeId: fill.nodeId, url: published.url, expiresAt: published.expiresAt, curl: published.curl,
          mimeType: fill.mimeType, format: RAW_IMAGE_FORMAT[fill.mimeType] ?? 'original',
        })
      }
    }
    const vectors = await this.vectorAssetUrls(ownedTargets, svgRoots, context, bound.identity, batchBudget)
    if (!vectors.ok) return vectors
    const { svgAssets, svgAssetsTruncated, svgAssetsStatus } = vectors
    const truncated = exportsTruncated || rawImagesTruncated || svgAssetsTruncated
    const lines = [
      ...exports.map(item => `${item.nodeId} ${item.format} ${item.url}`),
      ...rawImages.map(item => `raw ${item.nodeId} ${item.format} ${item.url}`),
      ...svgAssets.map(item => `svg ${item.nodeId} ${item.url}`),
    ]
    return done('download_assets', bound.identity, {
      fileKey: bound.fileKey, temporaryUrls: true, exports, rawImages, rawImagesTruncated,
      svgAssets, svgAssetsTruncated, svgAssetsStatus, svgAssetRule: 'futureox-vector-subtree',
      truncated,
      ...(exportsTruncated ? { exportsTruncated: true } : {}),
      modelText: `${lines.join('\n')}${lines.length ? '\n' : ''}${exports[0]?.curl ?? ''}`.trim(),
    })
  }

  async downloadSourceAssets(targets, context, identity) {
    const pageScoped = this.sourceAssetsAcceptsPageId && targets.every(target => target.pageId)
    const groups = []
    if (!pageScoped) groups.push({ nodeIds: targets.map(target => target.localId) })
    else for (const target of targets) {
      const previous = groups.at(-1)
      if (previous?.pageId === target.pageId) previous.nodeIds.push(target.localId)
      else groups.push({ pageId: target.pageId, nodeIds: [target.localId] })
    }
    // Keep caller order (even for A,B,A), and retain the same aggregate raw
    // count and encoded-byte ceiling instead of multiplying it per page.
    const assets = []
    const seenByMime = new Map()
    let encodedBytes = 0
    let truncated = false
    for (const group of groups) {
      context.signal?.throwIfAborted()
      const raw = await this.call('raster.sourceAssets', group, context, identity)
      if (!raw.ok) return raw
      if (raw.revision !== identity.revision) return failure('download_assets', 'stale_revision', 'Document changed during export. Start a new batch.', identity)
      const batch = Array.isArray(raw.result?.assets) ? raw.result.assets : []
      truncated ||= raw.result?.rawImagesTruncated === true || batch.length > FIGMA_ASSET_LIMIT
      if (groups.length === 1) return { ok: true, assets: batch.slice(0, FIGMA_ASSET_LIMIT), truncated }
      for (const asset of batch.slice(0, FIGMA_ASSET_LIMIT)) {
        if (typeof asset?.base64 !== 'string' || typeof asset.mimeType !== 'string' || !asset.base64) continue
        let seen = seenByMime.get(asset.mimeType)
        if (!seen) seenByMime.set(asset.mimeType, seen = new Set())
        if (seen.has(asset.base64)) continue
        if (assets.length >= FIGMA_ASSET_LIMIT || encodedBytes + asset.base64.length > RAW_SOURCE_BATCH_BASE64_BYTES) {
          return { ok: true, assets, truncated: true }
        }
        seen.add(asset.base64)
        encodedBytes += asset.base64.length
        assets.push(asset)
      }
    }
    return { ok: true, assets, truncated }
  }

  async svgSubtree(target, context, identity) {
    const key = `${identity.documentId}:${identity.session}:${identity.revision}`
    const index = this.nodeIndex
    if (index?.key === key && index.exhausted === true && index.truncated !== true && index.localIds?.has(target.localId))
      return { ok: true, nodes: nodesInSubtree(index.nodes, target.localId), truncated: false }
    const found = await this.collectNodes({ rootId: target.localId }, context, identity)
    if (!found.ok) return found
    if (found.identity && found.identity.revision !== identity.revision)
      return failure('download_assets', 'stale_revision', 'Document changed during export. Start a new batch.', identity)
    return { ok: true, nodes: found.nodes, truncated: found.truncated === true }
  }

  /** SVG URLs for the local vector subtree. A rejected exporter scope is omitted.
   * Running out of the attempt cap, the 20-asset cap, or the shared batch byte/entry budget
   * sets svgAssetsTruncated and keeps the renders and raw images already published. */
  async vectorAssetUrls(targets, svgRoots, context, identity, batchBudget) {
    if (!this.methodNames.has('vector.export') || !this.methodNames.has('node.find'))
      return { ok: true, svgAssets: [], svgAssetsTruncated: false, svgAssetsStatus: 'method_unavailable' }
    const selected = []
    const seen = new Set()
    let svgAssetsTruncated = false
    for (const target of targets) {
      const subtree = await this.svgSubtree(target, context, identity)
      if (!subtree.ok) {
        if (subtree.error?.code === 'stale_revision') return subtree
        svgAssetsTruncated = true
        continue
      }
      if (subtree.truncated) svgAssetsTruncated = true
      for (const node of selectSvgAssetNodes(subtree.nodes)) {
        if (svgRoots.has(node.id) || seen.has(node.id)) continue
        seen.add(node.id)
        selected.push({ node, pages: target.pages, pageId: target.pageId })
      }
    }
    if (selected.length > FIGMA_ASSET_LIMIT) svgAssetsTruncated = true
    const svgAssets = []
    let attempts = 0
    for (const item of selected) {
      if (svgAssets.length >= FIGMA_ASSET_LIMIT || attempts >= SVG_ASSET_ATTEMPTS) {
        svgAssetsTruncated = true
        break
      }
      if (batchBudget.entries >= batchBudget.maxEntries || batchBudget.bytes >= batchBudget.maxBytes) {
        svgAssetsTruncated = true
        break
      }
      attempts += 1
      context.signal?.throwIfAborted()
      const rendered = await this.renderAsset(
        { localId: item.node.id, figmaId: this.speak(item.node.id, item.pages), pageId: item.pageId },
        { format: 'svg', scale: 1, scaleFromSettings: false },
        context, identity,
      )
      if (!rendered.ok) {
        if (['stale_revision', 'revision_conflict'].includes(rendered.error?.code?.toLowerCase())) return rendered
        continue
      }
      if (!rendered.bytes?.length) continue
      if (!canFitInAssetBatch(batchBudget, rendered.bytes)) {
        svgAssetsTruncated = true
        break
      }
      const spoken = this.speak(item.node.id, item.pages)
      const published = this.publishAsset(
        rendered.bytes, 'image/svg+xml', `${spoken.replace(/[^0-9A-Za-z_-]+/g, '-')}.svg`,
        { protectedIds: batchBudget.protectedIds },
      )
      if (published.error) {
        svgAssetsTruncated = true
        break
      }
      batchBudget.bytes += rendered.bytes.length
      batchBudget.entries += 1
      svgAssets.push({
        nodeId: spoken, format: 'svg', scale: 1, url: published.url, expiresAt: published.expiresAt, curl: published.curl,
        ...(typeof item.node.name === 'string' && item.node.name ? { name: item.node.name } : {}),
      })
    }
    return { ok: true, svgAssets, svgAssetsTruncated, svgAssetsStatus: 'local' }
  }

  async renderAsset(target, plan, context, identity) {
    const owner = target.pageId ? { pageId: target.pageId } : {}
    if (plan.format === 'svg') {
      const captured = await this.call('vector.export', { nodeIds: [target.localId], scale: plan.scale, ...owner }, context, identity)
      if (!captured.ok) return captured
      if (captured.revision !== identity.revision) return failure('download_assets', 'stale_revision', 'Document changed during export. Start a new batch.', identity)
      if (typeof captured.result?.content !== 'string') return failure('download_assets', 'invalid_backend', 'The export did not return SVG', identity)
      return { ok: true, bytes: Buffer.from(captured.result.content), renderedSize: null, naturalSize: null }
    }
    const format = plan.format === 'jpg' ? 'jpeg' : plan.format
    const params = {
      format, nodeIds: [target.localId], scale: plan.scale, ...owner,
      ...(!plan.scaleFromSettings && plan.scale === 1 ? { maxDimension: ASSET_ONE_X_MAX } : {}),
    }
    const captured = await this.call('preview.capture', params, context, identity)
    if (!captured.ok) return captured
    if (captured.revision !== identity.revision) return failure('download_assets', 'stale_revision', 'Document changed during export. Start a new batch.', identity)
    const mime = format === 'pdf' ? 'application/pdf' : `image/${format}`
    const bytes = bytesFromPreview(captured.result, mime)
    if (!bytes) return failure('download_assets', 'invalid_backend', 'The export did not return media bytes', identity)
    return {
      ok: true, bytes,
      renderedSize: { width: captured.result?.width ?? null, height: captured.result?.height ?? null },
      naturalSize: { width: captured.result?.naturalWidth ?? null, height: captured.result?.naturalHeight ?? null },
    }
  }

  async useFigma(args, context) {
    const invalid = unknownArguments(args, new Set(['fileKey', 'code', 'description']))
    if (invalid) return failure('use_figma', 'invalid_params', invalid)
    if (typeof args.description !== 'string' || !args.description.trim() || args.description.length > 2000)
      return failure('use_figma', 'invalid_params', 'description is required and must be at most 2000 characters')
    if (typeof args.code !== 'string' || !args.code.trim() || args.code.length > 50000)
      return failure('use_figma', 'invalid_params', 'code is required and must be Plugin API JavaScript of at most 50000 characters')
    const keyProblem = this.fileKeyProblem(args.fileKey)
    if (keyProblem) return failure('use_figma', 'invalid_params', keyProblem)
    if (this.scope !== 'write') return failure('use_figma', 'read_only', 'This connection is read-only. Enable read and edit access to write.')
    const bound = await this.boundFile(args, context, 'use_figma')
    if (!bound.ok) return bound
    const bridge = this.pluginHost()
    if (bridge) {
      const result = await bridge.run({ code: args.code, description: args.description, fileKey: args.fileKey, ...bound.identity }, context)
      if (!isRecord(result) || typeof result.ok !== 'boolean') return failure('use_figma', 'invalid_plugin_bridge', 'Plugin bridge returned an invalid response', bound.identity)
      return result
    }
    if (!this.pluginRun) return failure('use_figma', 'plugin_host_unavailable', 'No plugin host is registered. use_figma did not evaluate code.', bound.identity)
    try {
      const response = await this.execute({
        method: 'plugin.run', params: { code: args.code, description: args.description, fileKey: args.fileKey },
        documentId: bound.identity.documentId, session: bound.identity.session, expectedRevision: bound.identity.revision,
      }, context)
      if (!isRecord(response) || typeof response.ok !== 'boolean') return failure('use_figma', 'invalid_plugin_bridge', 'Plugin host returned an invalid response', bound.identity)
      return response.method ? response : { ...response, method: 'use_figma' }
    } catch (error) {
      const unavailable = error?.code === 'METHOD_NOT_FOUND'
      return failure('use_figma', unavailable ? 'plugin_host_unavailable' : (typeof error?.code === 'string' ? error.code : 'plugin_failed'),
        unavailable ? 'No plugin host is registered. use_figma did not evaluate code.' : (error?.message || 'Plugin code failed'), bound.identity)
    }
  }

  pluginHost() {
    const bridge = this.pluginBridge === undefined ? figmaPluginBridge() : this.pluginBridge
    return typeof bridge?.run === 'function' ? bridge : null
  }

  async openDocument(args, context) {
    const invalid = unknownArguments(args, new Set(['rootHandle', 'documentHandle', 'mutationId', 'cursor']))
    if (invalid) return failure('open_document', 'invalid_params', invalid)
    for (const key of ['rootHandle', 'documentHandle']) {
      if (typeof args[key] !== 'string' || !args[key].trim() || args[key].length > 512) return failure('open_document', 'invalid_params', `${key} must be a nonempty string`)
    }
    if (typeof args.mutationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(args.mutationId)) return failure('open_document', 'invalid_params', 'mutationId must be 1–128 ASCII letters, digits, hyphens, or underscores')
    if (this.scope !== 'write') return failure('open_document', 'read_only', 'Opening a document requires read and edit access plus a workspace grant.')
    if (!this.methodNames.has('workspace.open')) return failure('open_document', 'open_unavailable', 'workspace.open is not available. Enable the desktop workspace grant, then open the saved design from the app. This tool does not create a Figma cloud file.')
    const fences = await this.fences(context)
    if (!fences.ok) return fences
    const opened = await this.call('workspace.open', { rootHandle: args.rootHandle, documentHandle: args.documentHandle, mutationId: args.mutationId }, context, fences)
    if (!opened.ok) return opened
    return done('open_document', identityOf(opened), { ...opened.result, note: 'A successful open can end this automation session. Read the new document before another call.' })
  }
}
