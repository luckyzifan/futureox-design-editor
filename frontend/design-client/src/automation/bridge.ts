import { exportDesignFilesInWorker } from '../import-file-worker'
import type { DesignAutomationApi } from './core'
import { SVG_ARTIFACT_LIMITS } from '../svg-artifact'
import { KERNEL_ERROR_CODES } from '../kernel/error-codes'
import { captureSvgArtifact, vectorArtifactMethods, vectorArtifactParams } from './vector-artifact'
import type { Editor, EditorEditEvent } from '../engine'
import type { AutomationCapabilities, AutomationMethod, AutomationRequest, AutomationResponse } from './types'
import { createEditorDesignAutomation } from './index'
import { captureDesignPreview, PREVIEW_FORMATS, PREVIEW_LIMITS } from './export'
import { captureRaster, rasterMethods, rasterParams, RASTER_LIMITS } from './raster'
import { createBoundedFailureReporter } from '../bounded-error'
import { hasPendingEdits } from '../pending-edits'
import { recordLocalError } from '../local-diagnostics'
import { utf8ByteLength } from '../shared/encoding'

const MAX_MESSAGE_BYTES = 32 * 1024 * 1024
const STANDARD_MESSAGE_BYTES = 8 * 1024 * 1024
const previewMethod: AutomationMethod = {
  name: 'preview.capture', description: 'Capture PNG, JPEG, WebP, or bitmap PDF through the real product CPU exporter with document/page/node/revision metadata. Defaults to the active page. maxDimension fits within the requested size. Set contentsOnly to false for a page crop including overlapping layers. At most 16 megapixels and 8 MiB including base64. PDF bytes are delivered as an MCP resource.', mutates: false,
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    pageId: { type: 'string', minLength: 1, maxLength: 512 }, nodeIds: { type: 'array', minItems: 1, maxItems: 256, items: { type: 'string', minLength: 1, maxLength: 512 } },
    format: { type: 'string', enum: PREVIEW_FORMATS }, scale: { type: 'number', minimum: PREVIEW_LIMITS.minScale, maximum: PREVIEW_LIMITS.maxScale },
    maxDimension: { type: 'integer', minimum: 1, maximum: 65536 }, contentsOnly: { type: 'boolean' },
  } },
}
export interface DesktopAutomationRequest {
  requestId: string
  kind: 'capabilities' | 'execute' | 'host'
  sessionId: string
  scope: 'read' | 'write'
  documentId: string
  session: number
  deadline: number
  request?: AutomationRequest
  hostOperation?: { method: string; params: Record<string, unknown> }
}
export interface AutomationJournalEntry {
  id: string; at: string; method: string; scope: 'read' | 'write'; documentId: string; session: number
  status: 'ok' | 'error'; code?: string; durationMs?: number; requestId?: string; revision?: number
}
export interface AutomationBridgeStatus {
  grants?: { workspace?: 'read' | 'write'; settings?: 'read' | 'write' }
  enabled: boolean; scope?: 'read' | 'write'; sessionId?: string; documentId?: string; session?: number
  editor?: { documentId: string; session: number; name: string }
  figmaMcp?: { url?: string; transport?: 'http'; available?: boolean; reason?: string }
  sketchMcp?: { url?: string; transport?: 'http'; available?: boolean; reason?: string }
  connectedClients: number; pendingRequests: number; journal: AutomationJournalEntry[]; auditError?: string
}
export interface AutomationConfig {
  auditEnabled: boolean; retentionDays: number; maxAuditEntries: number; preferredScope: 'read' | 'write'; updatedAt: number
}
export interface AutomationAuditRecord {
  id: number; event: 'grant' | 'revoke' | 'execute' | 'edit'; source?: 'user' | 'automation' | null; summary?: string | null; method?: string | null; requestId?: string | null; documentId?: string | null; session?: number | null
  revision?: number | null; status: 'succeeded' | 'failed' | 'cancelled' | 'unknown'; code?: string | null; durationMs?: number | null; scope?: 'read' | 'write' | null
  createdAt: number
}
export interface DesktopAutomationTransport {
  config(): Promise<AutomationConfig>
  configure(value: Partial<Omit<AutomationConfig, 'updatedAt'>>): Promise<AutomationConfig>
  auditHistory(value?: { limit?: number; beforeId?: number; documentId?: string; source?: 'user' | 'automation' }): Promise<{ entries: AutomationAuditRecord[]; nextBeforeId?: number | null; hasMore: boolean }>
  storageStatus(): Promise<{ available: boolean; config: AutomationConfig; auditCount: number; taskCount: number; limits: Record<string, number> }>
  status(): Promise<AutomationBridgeStatus>
  enable(value: { scope: 'read' | 'write'; workspaceScope?: 'read' | 'write'; settingsScope?: 'read' | 'write' }): Promise<AutomationBridgeStatus>
  disable(): Promise<AutomationBridgeStatus>
  copyConnection(format?: 'stdio' | 'codex' | 'figma-stdio' | 'figma-http' | 'sketch-stdio' | 'sketch-http'): Promise<{ copied: boolean }>
  onStatus(callback: (value: AutomationBridgeStatus) => void): () => void
  recordEdit(value: EditorEditEvent): Promise<{ accepted: boolean }>
  register(value: { documentId: string; session: number; name: string; methods: AutomationMethod[] } | null): Promise<unknown>
  respond(value: { requestId: string; result?: unknown; error?: { code: string; message: string } }): Promise<unknown>
  onRequest(callback: (value: DesktopAutomationRequest) => void): () => void
  onCancel(callback: (value: { requestId: string }) => void): () => void
}
interface AutomationApi {
  prepareDesignFiles?: DesignAutomationApi['prepareDesignFiles']
  execute(request: unknown): AutomationResponse
  capabilities(): AutomationCapabilities
  methods(): AutomationMethod[]
}
export interface BridgeDependencies {
  api?: AutomationApi
  exportFiles?: typeof exportDesignFilesInWorker
  capturePreview?: typeof captureDesignPreview
  captureRaster?: typeof captureRaster
  captureSvgArtifact?: typeof captureSvgArtifact
  host?: { execute(payload: DesktopAutomationRequest, signal: AbortSignal): Promise<unknown> }
}
const bridgeError = (code: string, message: string) => Object.assign(new Error(message), { code })
const PLUGIN_RUN_KEYS = new Set(['code', 'description', 'fileKey'])
const SKETCH_RUN_KEYS = new Set(['code'])
/** Same bounds as the desktop bridge. plugin.run is not a design_* catalog method. */
function sketchRunArguments(params: unknown): { code: string } | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null
  const value = params as Record<string, unknown>
  if (Object.keys(value).some(key => !SKETCH_RUN_KEYS.has(key))) return null
  if (typeof value.code !== 'string' || !value.code.trim() || value.code.length > 50_000) return null
  return { code: value.code }
}
function pluginRunArguments(params: unknown): { code: string; description: string; fileKey: string } | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null
  const value = params as Record<string, unknown>
  if (Object.keys(value).some(key => !PLUGIN_RUN_KEYS.has(key))) return null
  const { code, description, fileKey } = value
  if (typeof code !== 'string' || !code.trim() || code.length > 50_000) return null
  if (typeof description !== 'string' || !description.trim() || description.length > 2_000) return null
  if (typeof fileKey !== 'string' || !/^[0-9a-zA-Z]{22,128}$/.test(fileKey)) return null
  return { code, description, fileKey }
}

/** Bind only the actual mounted Editor. Merely registering never opens a listener;
 * the main process requires a native, per-document opt-in before forwarding. */
export function attachDesktopAutomation(editor: Editor, transport: DesktopAutomationTransport, dependencies: BridgeDependencies = {}): () => void {
  const api = dependencies.api ?? createEditorDesignAutomation(editor)
  const capture = dependencies.capturePreview ?? captureDesignPreview
  const methods = [...api.methods().filter(method => method.name !== previewMethod.name && !rasterMethods.some(r => r.name === method.name)), previewMethod, ...rasterMethods, ...vectorArtifactMethods]
  const raster = dependencies.captureRaster ?? captureRaster
  const vector = dependencies.captureSvgArtifact ?? captureSvgArtifact
  const artifacts = new Map<string, { blob: Blob; owner: string; expires: number; revision: number; kind: 'vector'|'raster'; format?:'svg'|'svgz' }>()
  let rasterBusy = false, filesBusy = false
  const pruneArtifacts = () => { for (const [id, a] of artifacts) if (a.expires <= Date.now()) artifacts.delete(id) }
  const capabilities = (scope: 'read' | 'write') => ({ ...api.capabilities(), vectorArtifact: { limits: SVG_ARTIFACT_LIMITS, storage: RASTER_LIMITS, transport: 'session-local handles; vector.read chunks; vector.release', embeddedFonts: 'whole local TTF/OTF plus bundled default; explicit redistribution permission' }, raster: { renderer: 'product-cpu-export', backend: 'cpu', limits: RASTER_LIMITS, pngTransparency: 'preserved', jpegQuality: 100, webpCompression: 'lossless', transport: 'session-local handles; raster.read chunks; raster.release' }, methods: methods.filter(method => scope === 'write' || !method.mutates), preview: { renderer: 'product-cpu-export', backend: 'cpu', formats: PREVIEW_FORMATS, screenshot: false, gpuDisplayPixelEquivalence: false, runtime: typeof Worker === 'function' ? 'worker-available-unprobed' : 'worker-unavailable', limits: PREVIEW_LIMITS, transport: 'Inline MCP image content for small PNG, JPEG, or WebP; exact bytes for every format in session-local resources' } })
  const active = new Map<string, AbortController>()
  const navigating = new Set<AbortController>()
  let disposed = false
  let identity = ''
  const currentIdentity = () => `${editor.sessionGeneration}:${editor.state.doc.id}`
  const reportRegistrationFailure = createBoundedFailureReporter({
    label: 'Local automation registration failed',
    record: error => recordLocalError('automation', error),
  })
  const reportEditHistoryFailure = createBoundedFailureReporter({
    label: 'Local edit history could not be saved',
    record: error => recordLocalError('automation', error),
  })
  const register = () => {
    if (disposed || identity === currentIdentity()) return
    identity = currentIdentity()
    artifacts.clear()
    for (const controller of active.values()) if (!navigating.has(controller)) controller.abort(bridgeError('STALE_SESSION', 'The selected design session changed'))
    // No paths, tokens, socket addresses, or generic IPC enter this renderer.
    void transport.register({ documentId: editor.state.doc.id, session: editor.sessionGeneration, name: editor.state.doc.name.slice(0, 256), methods })
      .catch(reportRegistrationFailure)
  }
  const respond = async (requestId: string, result: unknown, allowLarge = false) => {
    if (disposed) return
    try {
      if (utf8ByteLength(JSON.stringify({ requestId, result })) > (allowLarge ? MAX_MESSAGE_BYTES : STANDARD_MESSAGE_BYTES)) throw bridgeError(KERNEL_ERROR_CODES.FRAME_TOO_LARGE, 'Automation result exceeds the transport limit; request a smaller selection')
      await transport.respond({ requestId, result })
    } catch (error) {
      if (disposed) return
      const failure = error as Error & { code?: string }
      await transport.respond({ requestId, error: { code: failure.code ?? 'BRIDGE_ERROR', message: failure.message } }).catch(() => {})
    }
  }
  const receive = async (payload: DesktopAutomationRequest) => {
    if (disposed || active.has(payload.requestId)) return
    const controller = new AbortController()
    active.set(payload.requestId, controller)
    const hostOperation = payload.kind === 'host' ? payload.hostOperation?.method : undefined
    const navigation = hostOperation === 'workspace.open' || hostOperation === 'workspace.restore'
    if (navigation) navigating.add(controller)
    const documentId = editor.state.doc.id, session = editor.sessionGeneration, revision = editor.state.version
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    const pageId = editor.state.page
    const request = payload.request
    const envelope = { ...(request?.id === undefined ? {} : { id: request.id }), method: request?.method ?? '', documentId, session, revision }
    const check = () => {
      if (controller.signal.aborted) throw controller.signal.reason
      if (disposed || editor.state.doc.id !== documentId || editor.sessionGeneration !== session || payload.documentId !== documentId || payload.session !== session) throw bridgeError('STALE_SESSION', 'The request targets an editor session that is no longer selected')
      if (!Number.isFinite(payload.deadline) || Date.now() >= payload.deadline) throw bridgeError('TIMEOUT', 'The automation request expired before execution')
      if (payload.scope !== 'read' && payload.scope !== 'write') throw bridgeError('PERMISSION_DENIED', 'Invalid automation scope')
    }
    const runAsync = <T,>(work: () => Promise<T>) => {
      clearTimeout(deadlineTimer)
      deadlineTimer = setTimeout(() => controller.abort(bridgeError('TIMEOUT', 'The automation deadline expired')), Math.min(2147483647, Math.max(0, payload.deadline - Date.now())))
      return new Promise<T>((resolve, reject) => {
        const abort = () => reject(controller.signal.reason)
        controller.signal.addEventListener('abort', abort, { once: true })
        check()
        try { Promise.resolve(work()).then(resolve, reject).finally(() => controller.signal.removeEventListener('abort', abort)) }
        catch (error) { controller.signal.removeEventListener('abort', abort); reject(error) }
      })
    }
    try {
      check()
      if (payload.kind === 'host') {
        if (!dependencies.host || !payload.hostOperation) throw bridgeError('HOST_UNAVAILABLE', 'The editor host operation adapter is unavailable')
        const result = await runAsync(() => dependencies.host!.execute(payload, controller.signal))
        if (navigation) {
          const context = result && typeof result === 'object' && !Array.isArray(result) ? (result as { sessionContext?: unknown }).sessionContext : undefined
          const validContext = context && typeof context === 'object' && !Array.isArray(context) &&
            (context as Record<string, unknown>).documentId === editor.state.doc.id &&
            (context as Record<string, unknown>).session === editor.sessionGeneration &&
            (context as Record<string, unknown>).revision === editor.state.version &&
            editor.sessionGeneration !== session
          if (!validContext) throw bridgeError('STALE_SESSION', 'The navigation result does not match the active editor session')
        } else check()
        // Only the private preparation response contains whole native bytes.
        // The external import-copy response remains bounded metadata.
        await respond(payload.requestId, result, payload.hostOperation.method === 'workspace.importCopy')
        return
      }
      if (payload.kind === 'capabilities') {
        await respond(payload.requestId, { capabilities: capabilities(payload.scope), documentId, session, revision })
        return
      }
      if (payload.kind !== 'execute' || !request) throw bridgeError('INVALID_REQUEST', 'Invalid automation dispatch')
      // use_figma is not a design_* tool. Handle it before the catalog lookup,
      // which would otherwise answer METHOD_NOT_FOUND and never start QuickJS.
      if (request.method === 'plugin.run') {
        if (payload.scope !== 'write') throw bridgeError('PERMISSION_DENIED', 'This session only permits reading')
        if (request.documentId !== documentId || request.session !== session) throw bridgeError('STALE_SESSION', 'Requests must target the selected document and session')
        if (!Number.isSafeInteger(request.expectedRevision) || (request.expectedRevision as number) < 0) throw bridgeError('REVISION_REQUIRED', 'Writes require the observed expectedRevision')
        if (request.expectedRevision !== revision) throw bridgeError('STALE_REVISION', 'The document changed. Read it again before use_figma.')
        if (editor.interactionActive) throw bridgeError('INTERACTION_ACTIVE', 'Finish or cancel the current editor gesture before automation edits')
        if (hasPendingEdits(editor)) throw bridgeError('PENDING_EDITS', 'Finish the current text or property input before automation edits; the input has been preserved')
        if (editor.state.busy) throw bridgeError('BUSY', 'The editor has an operation in progress')
        const params = pluginRunArguments(request.params)
        if (!params) throw bridgeError('INVALID_PARAMS', 'plugin.run requires fileKey, description, and Plugin API code')
        // The QuickJS plugin host (plugins/rich-host) loads on the first
        // plugin.run instead of app startup; a failed load rejects exactly like
        // any other runUseFigmaCode failure and reaches the caller as the same
        // structured error envelope.
        const outcome = await runAsync(() => import('../plugins/use-figma').then(module =>
          module.runUseFigmaCode(editor, { ...request, params, signal: controller.signal })))
        check()
        await respond(payload.requestId, outcome)
        return
      }
      if (request.method === 'sketch.run') {
        if (payload.scope !== 'write') throw bridgeError('PERMISSION_DENIED', 'This session only permits reading')
        if (request.documentId !== documentId || request.session !== session) throw bridgeError('STALE_SESSION', 'Requests must target the selected document and session')
        if (!Number.isSafeInteger(request.expectedRevision) || (request.expectedRevision as number) < 0) throw bridgeError('REVISION_REQUIRED', 'Writes require the observed expectedRevision')
        if (request.expectedRevision !== revision) throw bridgeError('STALE_REVISION', 'The document changed. Read it again before run_code.')
        if (editor.interactionActive) throw bridgeError('INTERACTION_ACTIVE', 'Finish or cancel the current editor gesture before automation edits')
        if (hasPendingEdits(editor)) throw bridgeError('PENDING_EDITS', 'Finish the current text or property input before automation edits; the input has been preserved')
        if (editor.state.busy) throw bridgeError('BUSY', 'The editor has an operation in progress')
        if (!sketchRunArguments(request.params)) throw bridgeError('INVALID_PARAMS', 'sketch.run requires bounded Sketch Plugin API code')
        const outcome = await runAsync(() => import('../plugins/use-sketch').then(module =>
          module.runSketchCode(editor, { ...request, params: request.params, signal: controller.signal })))
        check()
        await respond(payload.requestId, outcome)
        return
      }
      const method = methods.find(method => method.name === request.method)
      if (!method) throw bridgeError('METHOD_NOT_FOUND', 'Unknown design automation method')
      if (method.mutates && payload.scope !== 'write') throw bridgeError('PERMISSION_DENIED', 'This session only permits reading')
      if (request.documentId !== documentId || request.session !== session) throw bridgeError('STALE_SESSION', 'Requests must target the selected document and session')
      if (method.mutates && (!Number.isSafeInteger(request.expectedRevision) || (request.expectedRevision as number) < 0)) throw bridgeError('REVISION_REQUIRED', 'Writes require the observed expectedRevision')
      if (request.method === 'api.capabilities') {
        const validated = api.execute(request)
        await respond(payload.requestId, validated.ok ? { ...validated, result: capabilities(payload.scope) } : validated)
        return
      }
      if (['raster.read','raster.release','vector.read','vector.release'].includes(request.method)) {
        const params = request.params ?? {}
        const keys = request.method.endsWith('.read') ? ['artifactId', 'offset', 'length'] : ['artifactId']
        if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).some(k => !keys.includes(k)) || typeof params.artifactId !== 'string' || params.artifactId.length > 512) throw bridgeError('INVALID_PARAMS', 'Invalid raster artifact arguments')
        pruneArtifacts()
        const artifact = artifacts.get(params.artifactId)
        if (!artifact || artifact.owner !== payload.sessionId) throw bridgeError('ARTIFACT_NOT_FOUND', 'Raster artifact expired or belongs to another session')
        if (request.method.endsWith('.release')) {
          check(); artifacts.delete(params.artifactId)
          await respond(payload.requestId, { ...envelope, ok: true, result: { released: true } }); return
        }
        const offset = params.offset ?? 0, length = params.length ?? RASTER_LIMITS.chunkBytes
        if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) >= artifact.blob.size || !Number.isSafeInteger(length) || (length as number) < 1 || (length as number) > RASTER_LIMITS.chunkBytes) throw bridgeError('INVALID_PARAMS', 'Invalid raster byte range')
        const bytes = await runAsync(async () => new Uint8Array(await artifact.blob.slice(offset as number, (offset as number) + (length as number)).arrayBuffer()))
        check()
        if (artifact.expires <= Date.now() || artifacts.get(params.artifactId) !== artifact) throw bridgeError('ARTIFACT_NOT_FOUND', 'Raster artifact expired or was released during retrieval')
        let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
        await respond(payload.requestId, { ...envelope, ok: true, result: { artifactId: params.artifactId, encoding: 'base64', base64: btoa(binary), offset, nextOffset: (offset as number) + bytes.length, totalBytes: artifact.blob.size, mimeType: artifact.blob.type, sourceRevision: artifact.revision } }); return
      }
      if (request.method === 'svg.importArtifact') {
        if (request.expectedRevision !== revision) throw bridgeError('REVISION_CONFLICT','The design revision changed')
        const params=request.params ?? {}
        if (Object.keys(params).some(k=>!['artifactId','pageId','name'].includes(k)) || typeof params.artifactId!=='string' || params.artifactId.length>512 || params.pageId!==undefined && (typeof params.pageId!=='string'||params.pageId.length>512) || params.name!==undefined && (typeof params.name!=='string'||params.name.length>200)) throw bridgeError('INVALID_PARAMS','Invalid SVG artifact import arguments')
        pruneArtifacts()
        const artifact=artifacts.get(params.artifactId)
        if (!artifact || artifact.owner!==payload.sessionId || artifact.kind!=='vector' || artifact.blob.type!=='image/svg+xml' || !artifact.format) throw bridgeError('ARTIFACT_NOT_FOUND','SVG artifact is unavailable or belongs to another session')
        if (artifact.blob.size>SVG_ARTIFACT_LIMITS.bytes) throw bridgeError('ARTIFACT_LIMIT',`SVG import exceeds ${Math.round(SVG_ARTIFACT_LIMITS.bytes/1024/1024)} MiB`)
        const bytes=await runAsync(async()=>new Uint8Array(await artifact.blob.arrayBuffer()))
        check()
        if(artifact.expires<=Date.now()||artifacts.get(params.artifactId)!==artifact)throw bridgeError('ARTIFACT_NOT_FOUND','SVG artifact expired during import')
        const { importSvgArtifact } = await import('../import-svg-artifact')
        const imported=importSvgArtifact(bytes,artifact.format,controller.signal,typeof params.name==='string'?params.name:undefined)
        // Let queued cancellation/session events run before the atomic commit.
        await runAsync(()=>new Promise<void>(resolve=>setTimeout(resolve,0)))
        check()
        if(artifact.expires<=Date.now()||artifacts.get(params.artifactId)!==artifact)throw bridgeError('ARTIFACT_NOT_FOUND','SVG artifact expired or was released before commit')
        if(editor.state.version!==revision || params.pageId===undefined && editor.state.page!==pageId)throw bridgeError('STALE_REVISION','The document or page changed during SVG import')
        const result=api.execute({...request,method:'document.import',params:{format:'native-json',content:JSON.stringify(imported.document),pageId:params.pageId ?? pageId}})
        await respond(payload.requestId,{...result,method:request.method,...(result.ok?{result:{...result.result as object,sourceFormat:artifact.format,warnings:imported.warnings}}:{})});return
      }
      if (request.method === 'vector.exportArtifact') {
        if (request.expectedRevision !== undefined && (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision !== revision)) throw bridgeError('REVISION_CONFLICT', 'The design revision changed')
        const params = request.params ?? {}; vectorArtifactParams(params)
        pruneArtifacts()
        if (artifacts.size >= RASTER_LIMITS.artifacts) throw bridgeError('ARTIFACT_LIMIT', 'Release earlier artifacts before exporting')
        if (rasterBusy) throw bridgeError('BUSY', 'An artifact export is already running')
        rasterBusy = true
        const work = () => vector(structuredClone(editor.authoredDocument), { ...params, pageId: params.pageId ?? pageId }, controller.signal).finally(() => { rasterBusy = false })
        let result: Awaited<ReturnType<typeof captureSvgArtifact>>
        try { result = await runAsync(work) } catch (error) { if (!controller.signal.aborted) rasterBusy = false; throw error }
        check()
        if (editor.state.version !== revision) throw bridgeError('STALE_REVISION', 'The document changed during SVG export')
        if (params.pageId === undefined && editor.state.page !== pageId) throw bridgeError('STALE_PAGE', 'The active page changed during SVG export')
        pruneArtifacts()
        if (artifacts.size >= RASTER_LIMITS.artifacts || [...artifacts.values()].reduce((sum,a)=>sum+a.blob.size,0)+result.blob.size > RASTER_LIMITS.bytes) throw bridgeError('ARTIFACT_LIMIT', 'Artifact storage exceeds 64 MiB')
        const artifactId=crypto.randomUUID(), expires=Date.now()+RASTER_LIMITS.lifetimeMs
        const {blob,...metadata}=result
        artifacts.set(artifactId,{blob,owner:payload.sessionId,expires,revision,kind:'vector',format:result.options.compression==='gzip'?'svgz':'svg'})
        await respond(payload.requestId,{...envelope,ok:true,result:{...metadata,format:'futureox.design-vector-artifact.v1',files:[{artifactId,bytes:blob.size,mimeType:blob.type,name:result.name,expiresAt:expires,chunkBytes:RASTER_LIMITS.chunkBytes}]}}); return
      }
      if (request.method === 'raster.export') {
        if (request.expectedRevision !== undefined && (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision !== revision)) throw bridgeError('REVISION_CONFLICT', 'The design revision changed')
        const params = request.params ?? {}, options = rasterParams(params)
        pruneArtifacts()
        if (artifacts.size + options.scales.length > RASTER_LIMITS.artifacts) throw bridgeError('ARTIFACT_LIMIT', 'Release earlier raster artifacts before exporting another batch')
        if (rasterBusy) throw bridgeError('BUSY', 'A raster export is already running; retry after completion')
        rasterBusy = true
        // Keep the slot until actual renderer settlement, including after a timeout.
        // Cancellation cannot permit overlapping unbounded background renders.
        const work = () => raster(structuredClone(editor.authoredDocument), { ...params, pageId: params.pageId ?? pageId }, controller.signal).finally(() => { rasterBusy = false })
        let result: Awaited<ReturnType<typeof captureRaster>>
        try { result = await runAsync(work) } catch (error) { if (!controller.signal.aborted) rasterBusy = false; throw error }
        check()
        if (editor.state.version !== revision) throw bridgeError('STALE_REVISION', 'The document changed during raster export')
        if (params.pageId === undefined && editor.state.page !== pageId) throw bridgeError('STALE_PAGE', 'The active page changed during raster export')
        pruneArtifacts()
        const total = [...artifacts.values()].reduce((sum, a) => sum + a.blob.size, 0) + result.assets.reduce((sum, a) => sum + a.blob.size, 0)
        if (artifacts.size + result.assets.length > RASTER_LIMITS.artifacts || total > RASTER_LIMITS.bytes) throw bridgeError('ARTIFACT_LIMIT', 'Raster artifact storage is full; release earlier artifacts or export a smaller batch')
        const expires = Date.now() + RASTER_LIMITS.lifetimeMs
        const files = result.assets.map(({ blob, ...metadata }) => {
          const artifactId = crypto.randomUUID()
          artifacts.set(artifactId, { blob, owner: payload.sessionId, expires, revision, kind:'raster' })
          return { ...metadata, artifactId, bytes: blob.size, mimeType: blob.type, expiresAt: expires, chunkBytes: RASTER_LIMITS.chunkBytes }
        })
        const { assets: _assets, ...metadata } = result
        await respond(payload.requestId, { ...envelope, ok: true, result: { ...metadata, format: 'futureox.design-raster.v1', documentId, session, revision, files, limits: RASTER_LIMITS } }); return
      }
      if (request.method === 'document.exportFiles' && api.prepareDesignFiles &&
          (dependencies.exportFiles || typeof Worker === 'function')) {
        if (filesBusy) throw bridgeError('EXPORT_BUSY', 'An editable export is still running')
        const { response, job } = api.prepareDesignFiles(request)
        if (!response.ok) { await respond(payload.requestId, response); return }
        if (!job) throw bridgeError('INVALID_REQUEST', 'Missing admitted export snapshot')
        filesBusy = true
        try {
          const result = await runAsync(() => (dependencies.exportFiles ?? exportDesignFilesInWorker)(job, controller.signal))
          check()
          if (editor.state.version !== revision) throw bridgeError('STALE_REVISION', 'The document changed during editable export')
          await respond(payload.requestId, { ...response, result }, true)
        } finally { filesBusy = false }
        return
      }
      if (request.method !== 'preview.capture') {
        // The shared API owns validation, fenced atomic writes and history.
        // This path is synchronous: no partially-applied asynchronous edits.
        check()
        await respond(payload.requestId, api.execute(request), ['document.export', 'document.exportFiles', 'sketch.export', 'clipboard.export'].includes(request.method))
        return
      }
      if (request.expectedRevision !== undefined && (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision !== revision)) throw bridgeError('REVISION_CONFLICT', 'The design revision changed')
      const params = request.params ?? {}
      if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).some(key => !['pageId', 'nodeIds', 'format', 'scale', 'maxDimension', 'contentsOnly'].includes(key))) throw bridgeError('INVALID_PARAMS', 'Invalid preview arguments')
      if (params.pageId !== undefined && (typeof params.pageId !== 'string' || !params.pageId.length || params.pageId.length > 512)) throw bridgeError('INVALID_PARAMS', 'pageId must be a string')
      if (params.nodeIds !== undefined && (!Array.isArray(params.nodeIds) || !params.nodeIds.length || params.nodeIds.length > 256 || params.nodeIds.some(value => typeof value !== 'string' || !value.length || value.length > 512))) throw bridgeError('INVALID_PARAMS', 'nodeIds must contain at most 256 node ids')
      if (params.format !== undefined && !PREVIEW_FORMATS.some(format => format === params.format)) throw bridgeError('INVALID_PARAMS', 'Unsupported preview format')
      if (params.maxDimension !== undefined && (typeof params.maxDimension !== 'number' || !Number.isSafeInteger(params.maxDimension) || params.maxDimension < 1 || params.maxDimension > 65536))
        throw bridgeError('INVALID_PARAMS', 'maxDimension must be an integer from 1 to 65536')
      if (params.contentsOnly !== undefined && typeof params.contentsOnly !== 'boolean') throw bridgeError('INVALID_PARAMS', 'contentsOnly must be a boolean')
      if (params.scale !== undefined && (typeof params.scale !== 'number' || !Number.isFinite(params.scale) || params.scale < PREVIEW_LIMITS.minScale || params.scale > PREVIEW_LIMITS.maxScale))
        throw bridgeError('INVALID_PARAMS', `Preview scale must be between ${PREVIEW_LIMITS.minScale} and ${PREVIEW_LIMITS.maxScale}`)
      // Export sees a detached immutable snapshot, never a subsequently edited
      // live document. Reject stale completion instead of labelling it current.
      const document = structuredClone(editor.authoredDocument)
      const result = await runAsync(() => capture(document, { ...params, pageId: params.pageId as string | undefined ?? pageId, signal: controller.signal }))
      check()
      if (editor.state.version !== revision) throw bridgeError('STALE_REVISION', 'The document changed while generating the preview')
      if (params.pageId === undefined && editor.state.page !== pageId) throw bridgeError('STALE_PAGE', 'The active page changed while generating the preview; specify pageId or capture again')
      await respond(payload.requestId, { ...envelope, ok: true, result: { ...result, documentId, session, revision } })
    } catch (error) {
      const failure = (controller.signal.aborted ? controller.signal.reason : error) as Error & { code?: string; details?: unknown }
      if (payload.kind === 'host') {
        if (!disposed) await transport.respond({ requestId: payload.requestId, error: { code: failure?.code ?? 'HOST_ERROR', message: failure?.message ?? 'Host operation failed' } }).catch(() => {})
        return
      }
      await respond(payload.requestId, { ...envelope, ok: false, error: { code: failure?.code ?? (controller.signal.aborted ? 'CANCELLED' : 'BRIDGE_ERROR'), message: failure?.message ?? 'Automation request failed', ...(failure?.details === undefined ? {} : { details: failure.details }) } })
    } finally { clearTimeout(deadlineTimer); navigating.delete(controller); active.delete(payload.requestId) }
  }
  const unsubscribeRequest = transport.onRequest(payload => { void receive(payload) })
  const unsubscribeCancel = transport.onCancel(({ requestId }) => active.get(requestId)?.abort(bridgeError('CANCELLED', 'The automation request was cancelled')))
  const unsubscribeEditor = editor.subscribe(register)
  const unsubscribeEdits = editor.subscribeEdits(event => {
    if (!disposed) void transport.recordEdit(event).catch(reportEditHistoryFailure)
  })
  register()
  return () => {
    disposed = true
    unsubscribeRequest(); unsubscribeCancel(); unsubscribeEditor(); unsubscribeEdits()
    for (const controller of active.values()) controller.abort(bridgeError('SESSION_CLOSED', 'The editor was unmounted'))
    active.clear()
    artifacts.clear()
    void transport.register(null).catch(() => {})
  }
}
