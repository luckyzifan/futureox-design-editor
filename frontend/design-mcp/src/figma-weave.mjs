import { createHash, randomUUID } from 'node:crypto'
import { isRecord } from './framing.mjs'
import { base64ByteLength } from './base64.mjs'
import { FILE_KEY_PATTERN, fileKeyForDocument } from './figma-ids.mjs'
import { inspectMediaDimensions, isValidSvgMarkup } from './figma-shared.mjs'
import { MAX_DIMENSION, cropRgba, decodeRgbaPng, encodeRgbaPng, resizeRgba } from './figma-png-codec.mjs'

export { decodeRgbaPng, encodeRgbaPng }

const DATA_URL_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i
const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'])

export function inspectMediaBytes(bytes, mimeType) {
  return inspectMediaDimensions(bytes, mimeType, { strictSignatures: true, allowSvg: true })
}

function sanitizeAssetFileName(raw) {
  if (typeof raw !== 'string') return 'uploaded-asset'
  const withoutControls = raw.replace(/[\u0000-\u001f\u007f]+/g, '')
  const segments = withoutControls.split(/[/\\]+/).filter(part => part && part !== '.' && part !== '..')
  const tail = segments.length ? segments[segments.length - 1] : ''
  const cleaned = tail
    .replace(/\.\.+/g, '_')
    .replace(/[;"'<>:*?|]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 200)
  return cleaned || 'uploaded-asset'
}

function isValidSvgBytes(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.includes(0)) return false
  let text
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return false }
  return isValidSvgMarkup(text)
}

function awaitWithAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

export const LOCAL_WEAVE_TOOL_CATALOG = Object.freeze([
  {
    id: 'local:png-resize',
    name: 'Local PNG Resize',
    version: 1,
    category: 'raster',
    isLocalFirst: true,
    creditsCost: 0,
    description: 'Deterministic local 8-bit PNG resize processor (no remote service or AI credits).',
    inputs: [
      { nodeId: 'assetId', type: 'string', required: false, description: 'Asset id returned by weave_upload_asset.' },
      { nodeId: 'dataUrl', type: 'string', required: false, description: 'Inline data:image/png;base64,... input when assetId is omitted.' },
      { nodeId: 'width', type: 'integer', minimum: 1, maximum: MAX_DIMENSION, required: true, description: 'Target width in pixels.' },
      { nodeId: 'height', type: 'integer', minimum: 1, maximum: MAX_DIMENSION, required: true, description: 'Target height in pixels.' },
    ],
    outputs: [{ nodeId: 'image', mimeType: 'image/png', description: 'Resized RGBA PNG output.' }],
  },
  {
    id: 'local:png-crop',
    name: 'Local PNG Crop',
    version: 1,
    category: 'raster',
    isLocalFirst: true,
    creditsCost: 0,
    description: 'Deterministic local 8-bit PNG sub-rectangle crop processor (no remote service or AI credits).',
    inputs: [
      { nodeId: 'assetId', type: 'string', required: false, description: 'Asset id returned by weave_upload_asset.' },
      { nodeId: 'dataUrl', type: 'string', required: false, description: 'Inline data:image/png;base64,... input when assetId is omitted.' },
      { nodeId: 'x', type: 'integer', minimum: 0, maximum: MAX_DIMENSION - 1, required: false, default: 0, description: 'Left pixel offset.' },
      { nodeId: 'y', type: 'integer', minimum: 0, maximum: MAX_DIMENSION - 1, required: false, default: 0, description: 'Top pixel offset.' },
      { nodeId: 'width', type: 'integer', minimum: 1, maximum: MAX_DIMENSION, required: true, description: 'Crop width in pixels.' },
      { nodeId: 'height', type: 'integer', minimum: 1, maximum: MAX_DIMENSION, required: true, description: 'Crop height in pixels.' },
    ],
    outputs: [{ nodeId: 'image', mimeType: 'image/png', description: 'Cropped RGBA PNG output.' }],
  },
  {
    id: 'local:node-preview',
    name: 'Local Node CPU Preview',
    version: 1,
    category: 'canvas',
    isLocalFirst: true,
    creditsCost: 0,
    description: 'Captures a PNG preview of a local document node via preview.capture.',
    inputs: [
      { nodeId: 'nodeId', type: 'string', required: true, description: 'Target node id in the open document.' },
      { nodeId: 'maxDimension', type: 'integer', minimum: 1, maximum: MAX_DIMENSION, required: false, default: 1024, description: 'Maximum output side in pixels.' },
      { nodeId: 'contentsOnly', type: 'boolean', required: false, default: false, description: 'Render isolated node when true.' },
    ],
    outputs: [{ nodeId: 'image', mimeType: 'image/png', description: 'Product CPU PNG capture.' }],
  },
  {
    id: 'local:svg-export',
    name: 'Local Node SVG Export',
    version: 1,
    category: 'vector',
    isLocalFirst: true,
    creditsCost: 0,
    description: 'Exports a local document node subtree to UTF-8 SVG via vector.export.',
    inputs: [
      { nodeId: 'nodeId', type: 'string', required: true, description: 'Target node id in the open document.' },
      { nodeId: 'scale', type: 'number', minimum: 0.01, maximum: 4, required: false, default: 1, description: 'SVG viewport scale.' },
    ],
    outputs: [{ nodeId: 'svg', mimeType: 'image/svg+xml', description: 'UTF-8 SVG markup.' }],
  },
  {
    id: 'local:asset-inspect',
    name: 'Local Asset Metadata Inspector',
    version: 1,
    category: 'diagnostics',
    isLocalFirst: true,
    creditsCost: 0,
    description: 'Reads exact local byte size, SHA-256 digest, MIME type, and dimensions for an uploaded asset.',
    inputs: [
      { nodeId: 'assetId', type: 'string', required: true, description: 'Asset id returned by weave_upload_asset.' },
    ],
    outputs: [{ nodeId: 'metadata', mimeType: 'application/json', description: 'Asset dimensions and SHA-256.' }],
  },
])

const CATALOG_BY_ID = new Map(LOCAL_WEAVE_TOOL_CATALOG.map(entry => [entry.id, entry]))

function normalizeInputMap(inputs) {
  if (Array.isArray(inputs)) {
    const map = {}
    for (const item of inputs) {
      if (isRecord(item) && typeof item.nodeId === 'string') map[item.nodeId] = item.value
    }
    return map
  }
  if (isRecord(inputs)) return { ...inputs }
  return {}
}

const okEnvelope = (method, identity, result) => ({
  ok: true,
  method,
  documentId: identity?.documentId ?? '',
  session: identity?.session ?? 0,
  revision: identity?.revision ?? 0,
  result,
})

const failEnvelope = (method, code, message, identity = {}, details) => ({
  ok: false,
  method,
  documentId: identity?.documentId ?? '',
  session: identity?.session ?? 0,
  revision: identity?.revision ?? 0,
  error: { code, message, ...(details === undefined ? {} : { details }) },
})

export const WEAVE_SINGLE_ASSET_BYTES = 512 * 1024

/**
 * Bounded, deterministic local-first Weave runtime adapter.
 * Never contacts Figma cloud, never charges AI credits, and never evaluates arbitrary code.
 */
export class LocalWeaveRuntime {
  constructor({
    maxUploadedAssets = 32,
    maxAssetBytes = 16 * 1024 * 1024,
    maxSingleAssetBytes = WEAVE_SINGLE_ASSET_BYTES,
    maxRuns = 64,
    maxPredictions = 64,
    maxReports = 16,
    maxBranches = 8,
  } = {}) {
    const limits = { maxUploadedAssets, maxAssetBytes, maxSingleAssetBytes, maxRuns, maxPredictions, maxReports, maxBranches }
    for (const [key, value] of Object.entries(limits)) {
      if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Invalid local runtime limit: ' + key)
    }
    this.maxUploadedAssets = maxUploadedAssets
    this.maxAssetBytes = maxAssetBytes
    this.maxSingleAssetBytes = Math.min(maxSingleAssetBytes, maxAssetBytes)
    this.maxRuns = maxRuns
    this.maxPredictions = maxPredictions
    this.maxReports = maxReports
    this.maxBranches = maxBranches
    this.uploadedAssets = new Map()
    this.uploadedBytes = 0
    this.runs = new Map()
    this.predictions = new Map()
    this.reports = new Map()
    this.branches = new Map()
    this.branchByFileKey = new Map()
    this.branchSessions = new Set()
  }

  close() {
    for (const run of this.runs.values()) {
      if (run?.timer) {
        clearTimeout(run.timer)
        run.timer = null
      }
      try { run?.controller?.abort() } catch {}
    }
    this.runs.clear()
    this.uploadedAssets.clear()
    this.uploadedBytes = 0
    this.predictions.clear()
    this.reports.clear()
    this.branches.clear()
    this.branchByFileKey.clear()
    this.branchSessions.clear()
  }

  hasRun(runId) {
    return typeof runId === 'string' && this.runs.has(runId)
  }

  hasPrediction(predictionId) {
    return typeof predictionId === 'string' && this.predictions.has(predictionId)
  }

  hasReport(reportId) {
    return typeof reportId === 'string' && this.reports.has(reportId)
  }

  hasBranchSession(sessionId) {
    return typeof sessionId === 'string' && this.branchSessions.has(sessionId)
  }

  branchForFileKey(fileKey) {
    return typeof fileKey === 'string' ? this.branchByFileKey.get(fileKey) ?? null : null
  }

  listTools(args = {}, identity = {}) {
    const rawQuery = args.search ?? args.query ?? ''
    if (rawQuery !== undefined && typeof rawQuery !== 'string') {
      return failEnvelope('weave_list_tools', 'invalid_params', 'search must be a string', identity)
    }
    const needle = rawQuery.trim().toLowerCase()
    const normalizedNeedle = needle === 'local:' ? '' : needle
    const tools = LOCAL_WEAVE_TOOL_CATALOG
      .filter(entry => !normalizedNeedle
        || entry.id.toLowerCase().includes(normalizedNeedle)
        || entry.name.toLowerCase().includes(normalizedNeedle)
        || entry.category.toLowerCase().includes(normalizedNeedle)
        || entry.description.toLowerCase().includes(normalizedNeedle))
      .map(entry => ({
        id: entry.id,
        recipeId: entry.id,
        toolId: entry.id,
        name: entry.name,
        version: entry.version,
        category: entry.category,
        isLocalFirst: true,
        creditsCost: 0,
        description: entry.description,
      }))
    return okEnvelope('weave_list_tools', identity, {
      isLocalFirst: true,
      cloudAccountConnected: false,
      creditsRequired: false,
      total: tools.length,
      tools,
      note: 'Local-first deterministic processor catalog. Hosted Figma Weave account recipes and paid cloud credits are not connected.',
    })
  }

  getToolInputs(args = {}, identity = {}) {
    const id = typeof args.recipeId === 'string' ? args.recipeId : typeof args.toolId === 'string' ? args.toolId : null
    if (!id) return failEnvelope('weave_get_tool_inputs', 'invalid_params', 'recipeId or toolId is required', identity)
    if (args.version !== undefined && !Number.isSafeInteger(args.version)) {
      return failEnvelope('weave_get_tool_inputs', 'invalid_params', 'version must be an integer', identity)
    }
    const spec = CATALOG_BY_ID.get(id)
    if (!spec) {
      return failEnvelope('weave_get_tool_inputs', 'unsupported_remote_capability',
        `Recipe ${id} is not in the local-first processor catalog, and remote Figma Weave recipes are unavailable offline.`,
        identity, { capability: 'figma.weave.catalog', isLocalFirst: true, resolved: false, recipeId: id, version: args.version ?? null })
    }
    if (args.version !== undefined && args.version !== spec.version) {
      return failEnvelope('weave_get_tool_inputs', 'not_found', `Local tool ${id} only exposes version ${spec.version}`, identity)
    }
    return okEnvelope('weave_get_tool_inputs', identity, {
      isLocalFirst: true,
      resolved: true,
      recipeId: spec.id,
      toolId: spec.id,
      name: spec.name,
      version: spec.version,
      creditsCost: 0,
      inputs: spec.inputs.map(item => ({ ...item })),
      outputs: spec.outputs.map(item => ({ ...item })),
    })
  }

  uploadAsset(args = {}, { identity = {}, publishAsset } = {}) {
    const recipeId = typeof args.recipeId === 'string' ? args.recipeId : typeof args.toolId === 'string' ? args.toolId : 'local:asset-inspect'
    const fileName = sanitizeAssetFileName(args.fileName)
    let mimeType = typeof args.mimeType === 'string' ? args.mimeType.trim().toLowerCase() : undefined
    let encoded
    if (typeof args.dataUrl === 'string' || (typeof args.assetData === 'string' && args.assetData.startsWith('data:'))) {
      const source = typeof args.dataUrl === 'string' ? args.dataUrl : args.assetData
      const match = DATA_URL_RE.exec(source)
      if (!match) return failEnvelope('weave_upload_asset', 'invalid_params', 'Invalid dataUrl payload', identity)
      mimeType = match[1].toLowerCase()
      encoded = match[2]
    } else if (typeof args.assetData === 'string') {
      encoded = args.assetData.trim()
      mimeType = mimeType ?? 'image/png'
    } else if (typeof args.content === 'string') {
      mimeType = mimeType ?? 'image/svg+xml'
    } else {
      return failEnvelope('weave_upload_asset', 'invalid_params',
        'Local-first weave_upload_asset requires inline assetData (base64), dataUrl, or SVG content; no remote cloud upload ticket is issued.',
        identity)
    }
    if (!ALLOWED_MIMES.has(mimeType)) {
      return failEnvelope('weave_upload_asset', 'invalid_params', `mimeType must be one of ${[...ALLOWED_MIMES].join(', ')}`, identity)
    }
    const byteLength = encoded === undefined ? Buffer.byteLength(args.content) : base64ByteLength(encoded)
    if (byteLength < 0) return failEnvelope('weave_upload_asset', 'invalid_params', 'Asset must use canonical base64', identity)
    if (!byteLength || byteLength > this.maxSingleAssetBytes) {
      return failEnvelope('weave_upload_asset', 'invalid_params', `Asset byte size must be between 1 and ${this.maxSingleAssetBytes} bytes (within the 1 MiB HTTP request body limit)`, identity)
    }
    const bytes = encoded === undefined ? Buffer.from(args.content, 'utf8') : Buffer.from(encoded, 'base64')
    const dims = inspectMediaBytes(bytes, mimeType)
    if (mimeType === 'image/svg+xml') {
      if (!isValidSvgBytes(bytes)) {
        return failEnvelope('weave_upload_asset', 'invalid_params', 'Asset bytes are not valid SVG markup', identity)
      }
      if ((dims.width !== null && (!Number.isFinite(dims.width) || dims.width <= 0)) ||
          (dims.height !== null && (!Number.isFinite(dims.height) || dims.height <= 0))) {
        return failEnvelope('weave_upload_asset', 'invalid_params', 'SVG asset has invalid dimensions', identity)
      }
    } else if (!Number.isInteger(dims.width) || !Number.isInteger(dims.height) || dims.width <= 0 || dims.height <= 0) {
      return failEnvelope(
        'weave_upload_asset',
        'invalid_params',
        `Asset bytes do not match ${mimeType} signature or lack valid dimensions`,
        identity,
      )
    }
    while (this.uploadedAssets.size >= this.maxUploadedAssets || this.uploadedBytes + bytes.length > this.maxAssetBytes) {
      const oldest = this.uploadedAssets.keys().next().value
      if (oldest === undefined) break
      const entry = this.uploadedAssets.get(oldest)
      this.uploadedAssets.delete(oldest)
      this.uploadedBytes -= entry.bytes.length
    }
    const assetId = `weave-asset-${randomUUID()}`
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const published = typeof publishAsset === 'function' ? publishAsset(bytes, mimeType, fileName) : null
    const record = {
      assetId,
      recipeId,
      fileName,
      mimeType,
      bytes,
      byteLength: bytes.length,
      width: dims.width,
      height: dims.height,
      sha256,
      createdAt: new Date().toISOString(),
      url: published && !published.error ? published.url : undefined,
      expiresAt: published && !published.error ? published.expiresAt : undefined,
    }
    this.uploadedAssets.set(assetId, record)
    this.uploadedBytes += bytes.length
    const { bytes: _omitted, ...summary } = record
    return okEnvelope('weave_upload_asset', identity, {
      ...summary,
      isLocalFirst: true,
      creditsCharged: 0,
    })
  }

  resolvePngBytes(params) {
    if (typeof params.assetId === 'string') {
      const uploaded = this.uploadedAssets.get(params.assetId)
      if (!uploaded) return { error: `Unknown local assetId ${params.assetId}` }
      if (uploaded.mimeType !== 'image/png') return { error: `Asset ${params.assetId} is ${uploaded.mimeType}, expected image/png` }
      return { bytes: uploaded.bytes }
    }
    if (typeof params.dataUrl === 'string') {
      const match = DATA_URL_RE.exec(params.dataUrl)
      if (!match || match[1].toLowerCase() !== 'image/png') return { error: 'dataUrl must be data:image/png;base64,...' }
      const byteLength = base64ByteLength(match[2])
      if (byteLength < 1 || byteLength > this.maxSingleAssetBytes) return { error: 'Invalid or oversized PNG dataUrl' }
      return { bytes: Buffer.from(match[2], 'base64') }
    }
    return { error: 'Pass assetId from weave_upload_asset or a PNG dataUrl' }
  }

  async executeProcessor(spec, params, { call, publishAsset, resolveNodeId, identity, signal } = {}) {
    if (signal?.aborted) return { error: 'Tool run was cancelled' }
    const callOptions = signal
      ? {
          signal,
          ...(typeof identity?.documentId === 'string' && identity.documentId
            ? { documentId: identity.documentId, session: identity.session }
            : {}),
        }
      : undefined
    if (spec.id === 'local:png-resize') {
      const { width, height } = params
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
        return { error: `width and height must be integers from 1 to ${MAX_DIMENSION}` }
      }
      const sourceBytes = this.resolvePngBytes(params)
      if (sourceBytes.error) return sourceBytes
      const decoded = decodeRgbaPng(sourceBytes.bytes)
      const resized = resizeRgba(decoded, width, height)
      const png = encodeRgbaPng(width, height, resized)
      const published = typeof publishAsset === 'function' ? publishAsset(png, 'image/png', `resized-${width}x${height}.png`) : null
      return {
        output: {
          mimeType: 'image/png',
          width,
          height,
          originalWidth: decoded.width,
          originalHeight: decoded.height,
          byteLength: png.length,
          dataUrl: `data:image/png;base64,${png.toString('base64')}`,
          ...(published && !published.error ? { url: published.url, expiresAt: published.expiresAt } : {}),
        },
      }
    }
    if (spec.id === 'local:png-crop') {
      const { x = 0, y = 0, width, height } = params
      if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 1 || height < 1) {
        return { error: 'Crop x, y, width, height must be valid non-negative integers' }
      }
      const sourceBytes = this.resolvePngBytes(params)
      if (sourceBytes.error) return sourceBytes
      const decoded = decodeRgbaPng(sourceBytes.bytes)
      const cropped = cropRgba(decoded, x, y, width, height)
      const png = encodeRgbaPng(width, height, cropped)
      const published = typeof publishAsset === 'function' ? publishAsset(png, 'image/png', `crop-${width}x${height}.png`) : null
      return {
        output: {
          mimeType: 'image/png',
          x,
          y,
          width,
          height,
          originalWidth: decoded.width,
          originalHeight: decoded.height,
          byteLength: png.length,
          dataUrl: `data:image/png;base64,${png.toString('base64')}`,
          ...(published && !published.error ? { url: published.url, expiresAt: published.expiresAt } : {}),
        },
      }
    }
    if (spec.id === 'local:asset-inspect') {
      if (typeof params.assetId !== 'string') return { error: 'assetId is required' }
      const uploaded = this.uploadedAssets.get(params.assetId)
      if (!uploaded) return { error: `Unknown local assetId ${params.assetId}` }
      return {
        output: {
          assetId: uploaded.assetId,
          fileName: uploaded.fileName,
          mimeType: uploaded.mimeType,
          byteLength: uploaded.byteLength,
          width: uploaded.width,
          height: uploaded.height,
          sha256: uploaded.sha256,
        },
      }
    }
    if (spec.id === 'local:node-preview') {
      if (typeof params.nodeId !== 'string' || !params.nodeId.trim()) return { error: 'nodeId is required' }
      if (typeof call !== 'function') return { error: 'Design API call is unavailable' }
      const maxDimension = params.maxDimension === undefined ? 1024 : Number(params.maxDimension)
      if (!Number.isSafeInteger(maxDimension) || maxDimension < 1 || maxDimension > MAX_DIMENSION) {
        return { error: `maxDimension must be an integer from 1 to ${MAX_DIMENSION}` }
      }
      const localId = typeof resolveNodeId === 'function'
        ? await awaitWithAbort(resolveNodeId(params.nodeId, callOptions), signal)
        : params.nodeId
      if (signal?.aborted) return { error: 'Tool run was cancelled' }
      if (!localId) return { error: `Node ${params.nodeId} was not found` }
      const captured = await awaitWithAbort(call('preview.capture', {
        format: 'png',
        nodeIds: [localId],
        maxDimension,
        contentsOnly: params.contentsOnly === true,
      }, callOptions), signal)
      if (signal?.aborted) return { error: 'Tool run was cancelled' }
      if (!captured?.ok) return { error: captured?.error?.message || 'preview.capture failed' }
      const dataUrl = captured.result?.dataUrl
      const bytes = typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,')
        ? Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64')
        : null
      const published = bytes && typeof publishAsset === 'function' ? publishAsset(bytes, 'image/png', `${localId}.png`) : null
      return {
        output: {
          mimeType: 'image/png',
          nodeId: params.nodeId,
          width: captured.result?.width ?? null,
          height: captured.result?.height ?? null,
          naturalWidth: captured.result?.naturalWidth ?? null,
          naturalHeight: captured.result?.naturalHeight ?? null,
          ...(typeof dataUrl === 'string' ? { dataUrl } : {}),
          ...(published && !published.error ? { url: published.url, expiresAt: published.expiresAt } : {}),
        },
      }
    }
    if (spec.id === 'local:svg-export') {
      if (typeof params.nodeId !== 'string' || !params.nodeId.trim()) return { error: 'nodeId is required' }
      if (typeof call !== 'function') return { error: 'Design API call is unavailable' }
      const scale = params.scale === undefined ? 1 : Number(params.scale)
      if (!Number.isFinite(scale) || scale < 0.01 || scale > 4) return { error: 'scale must be between 0.01 and 4' }
      const localId = typeof resolveNodeId === 'function'
        ? await awaitWithAbort(resolveNodeId(params.nodeId, callOptions), signal)
        : params.nodeId
      if (signal?.aborted) return { error: 'Tool run was cancelled' }
      if (!localId) return { error: `Node ${params.nodeId} was not found` }
      const exported = await awaitWithAbort(call('vector.export', { nodeIds: [localId], scale }, callOptions), signal)
      if (signal?.aborted) return { error: 'Tool run was cancelled' }
      if (!exported?.ok || typeof exported.result?.content !== 'string') {
        return { error: exported?.error?.message || 'vector.export failed' }
      }
      const bytes = Buffer.from(exported.result.content, 'utf8')
      const published = typeof publishAsset === 'function' ? publishAsset(bytes, 'image/svg+xml', `${localId}.svg`) : null
      return {
        output: {
          mimeType: 'image/svg+xml',
          nodeId: params.nodeId,
          scale,
          byteLength: bytes.length,
          content: exported.result.content,
          ...(published && !published.error ? { url: published.url, expiresAt: published.expiresAt } : {}),
        },
      }
    }
    return { error: `Unhandled local tool ${spec.id}` }
  }

  trimRuns() {
    while (this.runs.size > this.maxRuns) {
      const oldest = this.runs.keys().next().value
      if (oldest === undefined) break
      const entry = this.runs.get(oldest)
      if (entry?.timer) {
        clearTimeout(entry.timer)
        entry.timer = null
      }
      if (entry && entry.status === 'running') {
        entry.status = 'cancelled'
        entry.finishedAt = new Date().toISOString()
      }
      try { entry?.controller?.abort() } catch {}
      this.runs.delete(oldest)
    }
  }

  serializeRun(run) {
    return {
      runId: run.runId,
      recipeId: run.recipeId,
      toolId: run.recipeId,
      version: run.version,
      status: run.status,
      isLocalFirst: true,
      creditsCharged: 0,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt ?? null,
      output: run.output ?? null,
      ...(run.error ? { error: run.error } : {}),
    }
  }

  async runTool(args = {}, runtimeContext = {}) {
    const { identity = {} } = runtimeContext
    const recipeId = typeof args.recipeId === 'string' ? args.recipeId : typeof args.toolId === 'string' ? args.toolId : null
    if (!recipeId) return failEnvelope('weave_run_tool', 'invalid_params', 'recipeId or toolId is required', identity)
    const numberOfRuns = args.numberOfRuns === undefined ? 1 : args.numberOfRuns
    if (!Number.isSafeInteger(numberOfRuns) || numberOfRuns < 1 || numberOfRuns > 10) {
      return failEnvelope('weave_run_tool', 'invalid_params', 'numberOfRuns must be an integer from 1 to 10', identity)
    }
    if (numberOfRuns > this.maxRuns) {
      return failEnvelope('weave_run_tool', 'invalid_params', `numberOfRuns (${numberOfRuns}) exceeds maxRuns (${this.maxRuns})`, identity)
    }
    const spec = CATALOG_BY_ID.get(recipeId)
    if (!spec) {
      return failEnvelope('weave_run_tool', 'unsupported_remote_capability',
        `Recipe ${recipeId} is a remote Weave recipe unavailable in local-first mode; use weave_list_tools to inspect local:* processors.`,
        identity, { capability: 'figma.weave.recipes', isLocalFirst: true, recipeId })
    }
    const params = normalizeInputMap(args.inputs)
    const deferMs = args.async === true
      ? Math.min(5000, Math.max(20, Number.isFinite(args.deferMs) ? Number(args.deferMs) : 150))
      : (Number.isFinite(args.deferMs) && args.deferMs > 0 ? Math.min(5000, Number(args.deferMs)) : 0)

    const createdRuns = []
    for (let i = 0; i < numberOfRuns; i += 1) {
      const runId = `weave-run-${randomUUID()}`
      const controller = new AbortController()
      const record = {
        runId,
        recipeId: spec.id,
        version: spec.version,
        status: 'running',
        createdAt: new Date().toISOString(),
        finishedAt: null,
        output: null,
        error: null,
        controller,
        timer: null,
      }
      this.runs.set(runId, record)
      this.trimRuns()

      const finishExecution = async () => {
        if (record.status === 'cancelled' || controller.signal.aborted) return
        try {
          const outcome = await this.executeProcessor(spec, params, { ...runtimeContext, signal: controller.signal })
          if (record.status === 'cancelled' || controller.signal.aborted) return
          if (outcome.error) {
            record.status = 'failed'
            record.error = outcome.error
          } else {
            record.status = 'completed'
            record.output = outcome.output
          }
        } catch (error) {
          if (record.status !== 'cancelled' && !controller.signal.aborted) {
            record.status = 'failed'
            record.error = error?.message || 'Local processor failed'
          }
        }
        if (record.status !== 'cancelled') record.finishedAt = new Date().toISOString()
      }

      if (deferMs > 0) {
        record.timer = setTimeout(() => {
          record.timer = null
          void finishExecution()
        }, deferMs)
        record.timer.unref?.()
      } else {
        await finishExecution()
      }
      createdRuns.push(this.serializeRun(record))
    }

    return okEnvelope('weave_run_tool', identity, {
      isLocalFirst: true,
      recipeId: spec.id,
      toolId: spec.id,
      creditsCharged: 0,
      runIds: createdRuns.map(run => run.runId),
      runs: createdRuns,
    })
  }

  getToolRunOutput(args = {}, identity = {}) {
    const recipeId = typeof args.recipeId === 'string' ? args.recipeId : typeof args.toolId === 'string' ? args.toolId : undefined
    const requestedIds = Array.isArray(args.runIds)
      ? args.runIds
      : typeof args.runId === 'string' ? [args.runId] : null
    if (requestedIds) {
      const runs = []
      for (const runId of requestedIds.slice(0, 100)) {
        const found = this.runs.get(runId)
        if (!found) {
          runs.push({ runId, recipeId: recipeId ?? null, status: 'unknown', isLocalFirst: true, output: null })
          continue
        }
        if (recipeId && found.recipeId !== recipeId) {
          return failEnvelope(
            'weave_get_tool_run_output',
            'invalid_params',
            'Requested run does not match the specified recipeId',
            identity,
          )
        }
        runs.push(this.serializeRun(found))
      }
      return okEnvelope('weave_get_tool_run_output', identity, {
        isLocalFirst: true,
        recipeId: recipeId ?? runs[0]?.recipeId ?? null,
        runs,
      })
    }
    const matching = [...this.runs.values()]
      .filter(run => !recipeId || run.recipeId === recipeId)
      .slice(-20)
      .map(run => this.serializeRun(run))
    return okEnvelope('weave_get_tool_run_output', identity, {
      isLocalFirst: true,
      recipeId: recipeId ?? null,
      runs: matching,
    })
  }

  cancelToolRun(args = {}, identity = {}) {
    const recipeId = typeof args.recipeId === 'string' ? args.recipeId : typeof args.toolId === 'string' ? args.toolId : undefined
    const requestedIds = Array.isArray(args.runIds)
      ? args.runIds
      : typeof args.runId === 'string' ? [args.runId] : null
    if (requestedIds !== null && requestedIds.length === 0) {
      return failEnvelope('weave_cancel_tool_run', 'invalid_params', 'runIds must contain at least 1 item', identity)
    }
    if (requestedIds && recipeId) {
      for (const id of requestedIds) {
        const found = this.runs.get(id)
        if (found && found.recipeId !== recipeId) {
          return failEnvelope(
            'weave_cancel_tool_run',
            'invalid_params',
            'Requested run does not match the specified recipeId',
            identity,
          )
        }
      }
    }
    const targets = requestedIds
      ? requestedIds.map(id => this.runs.get(id)).filter(Boolean)
      : [...this.runs.values()].filter(run => !recipeId || run.recipeId === recipeId)

    const cancelledRunIds = []
    const updated = []
    for (const run of targets) {
      if (recipeId && run.recipeId !== recipeId) continue
      if (run.status === 'running') {
        if (run.timer) {
          clearTimeout(run.timer)
          run.timer = null
        }
        run.controller.abort()
        run.status = 'cancelled'
        run.finishedAt = new Date().toISOString()
        cancelledRunIds.push(run.runId)
      }
      updated.push(this.serializeRun(run))
    }
    return okEnvelope('weave_cancel_tool_run', identity, {
      isLocalFirst: true,
      recipeId: recipeId ?? null,
      cancelledRunIds,
      runs: updated,
    })
  }

  findModel(args = {}, identity = {}) {
    if (typeof args.query !== 'string' || args.query.length < 3) {
      return failEnvelope('weave_find_model', 'invalid_params', 'query must be a string of at least 3 characters', identity)
    }
    const raw = args.query.trim().toLowerCase()
    const needle = raw.startsWith('local:') ? raw.slice('local:'.length) : raw
    const localProcessors = LOCAL_WEAVE_TOOL_CATALOG
      .filter(entry => !needle || entry.id.toLowerCase().includes(needle) || entry.name.toLowerCase().includes(needle) || entry.category.toLowerCase().includes(needle))
      .map(entry => ({
        id: entry.id,
        modelId: entry.id,
        name: entry.name,
        kind: 'local-deterministic-processor',
        availableOffline: true,
        isLocalFirst: true,
        creditsCost: 0,
        description: entry.description,
      }))
    return okEnvelope('weave_find_model', identity, {
      isLocalFirst: true,
      query: args.query,
      cloudCatalogAvailable: false,
      remoteStatus: 'unavailable_offline',
      remoteModels: [],
      localProcessors,
      models: localProcessors,
      note: 'Remote cloud-credit generative AI models are unavailable offline in local-first Futureox Design. Deterministic local processors are listed in localProcessors.',
    })
  }

  async runModel(args = {}, runtimeContext = {}) {
    const { identity = {} } = runtimeContext
    const modelId = typeof args.id === 'string' ? args.id : typeof args.modelId === 'string' ? args.modelId : null
    if (!modelId || !modelId.trim()) {
      return failEnvelope('weave_run_model', 'invalid_params', 'id or modelId is required', identity)
    }
    if (args.input === undefined) {
      return failEnvelope('weave_run_model', 'invalid_params', 'input is required', identity)
    }
    const predictionId = `weave-pred-${randomUUID()}`
    const spec = CATALOG_BY_ID.get(modelId)
    if (spec) {
      let outcome
      try {
        outcome = await this.executeProcessor(spec, normalizeInputMap(args.input), runtimeContext)
      } catch (error) {
        outcome = { error: error?.message || 'Local processor failed' }
      }
      const record = {
        predictionId,
        modelId: spec.id,
        status: outcome?.error ? 'failed' : 'completed',
        isLocalFirst: true,
        requiresRemoteCloudCredits: false,
        creditsCharged: 0,
        output: outcome?.error ? null : outcome?.output ?? null,
        ...(outcome?.error ? { error: outcome.error } : {}),
        createdAt: new Date().toISOString(),
      }
      this.recordPrediction(predictionId, record)
      return okEnvelope('weave_run_model', identity, record)
    }
    const unavailable = {
      predictionId,
      modelId,
      status: 'unavailable_offline',
      isLocalFirst: true,
      requiresRemoteCloudCredits: true,
      creditsCharged: 0,
      output: null,
      createdAt: new Date().toISOString(),
      message: `Model ${modelId} requires a remote cloud-credit AI service and cannot run offline in local-first Futureox Design.`,
    }
    this.recordPrediction(predictionId, unavailable)
    return okEnvelope('weave_run_model', identity, unavailable)
  }

  /** Admit at insertion time: concurrent processors finish after an await, so a
   * pre-await eviction check can let every caller pass and exceed the cap. */
  recordPrediction(predictionId, record) {
    while (this.predictions.size >= this.maxPredictions) {
      const oldest = this.predictions.keys().next().value
      if (oldest === undefined) break
      this.predictions.delete(oldest)
    }
    this.predictions.set(predictionId, record)
  }

  getModelRunOutput(args = {}, identity = {}) {
    const ids = Array.isArray(args.predictionIds)
      ? args.predictionIds
      : typeof args.runId === 'string' ? [args.runId] : null
    if (!ids || ids.length < 1 || ids.some(id => typeof id !== 'string')) {
      return failEnvelope('weave_get_model_run_output', 'invalid_params', 'predictionIds must be a non-empty array of strings', identity)
    }
    const predictions = ids.slice(0, 100).map(predictionId => {
      const stored = this.predictions.get(predictionId)
      if (!stored) return { predictionId, status: 'unknown', isLocalFirst: true, output: null }
      return { ...stored }
    })
    return okEnvelope('weave_get_model_run_output', identity, {
      isLocalFirst: true,
      predictionCount: ids.length,
      predictions,
    })
  }

  requestReport(args = {}, identity = {}) {
    if (!isRecord(args)) return failEnvelope('weave_request_report', 'invalid_params', 'Expected report arguments', identity)
    const { action = 'request', reportType = 'local_diagnostics' } = args
    if (action !== 'request' && action !== 'status') {
      return failEnvelope('weave_request_report', 'invalid_params', 'action must be one of request, status', identity)
    }
    if (!['credit_usage', 'local_diagnostics'].includes(reportType) || (action === 'request' && Object.hasOwn(args, 'reportId'))) {
      return failEnvelope('weave_request_report', 'invalid_params', 'Invalid report type or caller-supplied report identifier', identity)
    }
    if (action === 'status') {
      if (typeof args.reportId !== 'string' || !args.reportId.trim() || args.reportId.length > 256) {
        return failEnvelope('weave_request_report', 'invalid_params', 'reportId is required when action is status', identity)
      }
      const existing = this.reports.get(args.reportId)
      if (!existing) {
        return okEnvelope('weave_request_report', identity, {
          reportId: args.reportId,
          reportType,
          status: 'unknown',
          isLocalFirst: true,
          cloudCreditsUsed: 0,
          emailSent: false,
        })
      }
      if (args.reportType !== undefined && existing.reportType !== reportType) {
        return failEnvelope('weave_request_report', 'invalid_params', 'Requested reportId does not match the specified reportType', identity)
      }
      return okEnvelope('weave_request_report', identity, { ...existing })
    }
    while (this.reports.size >= this.maxReports) {
      const oldest = this.reports.keys().next().value
      if (oldest === undefined) break
      this.reports.delete(oldest)
    }
    const allRuns = [...this.runs.values()]
    const reportId = randomUUID()
    const report = {
      reportId,
      reportType,
      status: 'completed',
      isLocalFirst: true,
      cloudCreditsUsed: 0,
      emailSent: false,
      createdAt: new Date().toISOString(),
      ...(typeof args.startDate === 'string' ? { startDate: args.startDate } : {}),
      ...(typeof args.endDate === 'string' ? { endDate: args.endDate } : {}),
      ...(typeof args.reason === 'string' ? { reason: args.reason.slice(0, 500) } : {}),
      ...(typeof args.message === 'string' ? { message: args.message.slice(0, 1000) } : {}),
      summary: {
        uploadedAssets: this.uploadedAssets.size,
        uploadedBytes: this.uploadedBytes,
        toolRuns: allRuns.length,
        completedRuns: allRuns.filter(run => run.status === 'completed').length,
        cancelledRuns: allRuns.filter(run => run.status === 'cancelled').length,
        runningRuns: allRuns.filter(run => run.status === 'running').length,
        modelPredictions: this.predictions.size,
        localBranches: this.branches.size,
      },
      note: 'Local-first diagnostic summary. Futureox has no remote Weave account or credit billing, and never sends email.',
    }
    this.reports.set(reportId, report)
    return okEnvelope('weave_request_report', identity, report)
  }

  async createBranch(args = {}, { facade, context } = {}) {
    if (typeof args.fileKey !== 'string' || !FILE_KEY_PATTERN.test(args.fileKey)) {
      return failEnvelope('create_branch', 'invalid_params', 'fileKey is required and must match ^[0-9a-zA-Z]{22,128}$')
    }
    if (typeof args.branchName !== 'string' || !/\S/.test(args.branchName)) {
      return failEnvelope('create_branch', 'invalid_params', 'branchName must contain a non-whitespace character')
    }
    if (facade.scope !== 'write') {
      return failEnvelope('create_branch', 'read_only', 'Creating a branch requires read and edit access.')
    }
    const bound = await facade.boundFile({ fileKey: args.fileKey }, context, 'create_branch')
    if (!bound.ok) return bound

    if (!facade.methodNames.has('document.export') || !facade.methodNames.has('workspace.importCopy')) {
      return failEnvelope('create_branch', 'unsupported_remote_capability',
        'create_branch was not executed. Saving an isolated local workspace copy requires document.export and workspace.importCopy. No branch file or copy was created.',
        bound.identity, { capability: 'figma.branch', docs: 'docs/FIGMA_MCP_FACADE.md#weave-sessions-and-branches' })
    }

    let rootHandle = typeof facade.workspaceRootHandle === 'string' && facade.workspaceRootHandle.trim()
      ? facade.workspaceRootHandle.trim()
      : null
    if (!rootHandle && facade.methodNames.has('workspace.root.status')) {
      const rootStatus = await facade.call('workspace.root.status', {}, context, bound.identity)
      if (rootStatus.ok && typeof rootStatus.result?.rootHandle === 'string' && rootStatus.result.rootHandle.trim()) {
        rootHandle = rootStatus.result.rootHandle.trim()
      }
    }
    if (!rootHandle) {
      return failEnvelope('create_branch', 'unsupported_remote_capability',
        'create_branch was not executed. No granted local workspace rootHandle is bound to this session, so no workspace copy was created.',
        bound.identity, { capability: 'figma.branch', docs: 'docs/FIGMA_MCP_FACADE.md#weave-sessions-and-branches' })
    }

    const exported = await facade.call('document.export', { format: 'native-json' }, context, bound.identity)
    if (!exported.ok) return { ...exported, method: 'create_branch' }
    if (typeof exported.result?.content !== 'string' || !exported.result.content.length) {
      return failEnvelope('create_branch', 'invalid_backend',
        'document.export did not return native-json content; no workspace copy was created.',
        bound.identity)
    }
    const copied = await facade.call('workspace.importCopy', {
      rootHandle,
      format: 'native-json',
      content: exported.result.content,
      mutationId: randomUUID(),
    }, context, bound.identity)
    if (!copied.ok) return { ...copied, method: 'create_branch' }
    const workspaceCopy = copied.result
    if (!isRecord(workspaceCopy) || typeof workspaceCopy.documentHandle !== 'string' || !workspaceCopy.documentHandle) {
      return failEnvelope('create_branch', 'invalid_backend',
        'workspace.importCopy did not return a saved documentHandle; no branch copy was recorded.',
        bound.identity)
    }

    let pages = []
    if (facade.methodNames.has('page.list')) {
      const pageRes = await facade.call('page.list', {}, context, bound.identity)
      if (pageRes.ok && Array.isArray(pageRes.result?.pages)) pages = structuredClone(pageRes.result.pages)
    }

    while (this.branches.size >= this.maxBranches) {
      const oldest = this.branches.keys().next().value
      if (oldest === undefined) break
      const evicted = this.branches.get(oldest)
      this.branches.delete(oldest)
      if (evicted) {
        this.branchByFileKey.delete(evicted.fileKey)
        this.branchSessions.delete(evicted.sessionId)
      }
    }

    const branchId = typeof workspaceCopy.documentId === 'string' && workspaceCopy.documentId
      ? workspaceCopy.documentId
      : workspaceCopy.documentHandle
    const branchFileKey = fileKeyForDocument(branchId)
    const sessionId = randomUUID()
    const record = {
      branchId,
      branchName: args.branchName.trim(),
      fileKey: branchFileKey,
      sessionId,
      sourceDocumentId: bound.identity.documentId,
      sourceFileKey: bound.fileKey,
      sourceRevision: bound.identity.revision,
      documentSnapshot: structuredClone(bound.document ?? {}),
      pagesSnapshot: pages,
      rootHandle,
      documentHandle: workspaceCopy.documentHandle,
      isLocalFirst: true,
      isLocalBranch: true,
      createdAt: new Date().toISOString(),
      note: 'Isolated local workspace copy created without mutating the source document. Call open_document with rootHandle and documentHandle to switch into this copy. Not a Figma cloud branch.',
    }
    this.branches.set(branchId, record)
    this.branchByFileKey.set(branchFileKey, record)
    this.branchSessions.add(sessionId)
    const { documentSnapshot: _doc, pagesSnapshot: _pages, ...publicRecord } = record
    return okEnvelope('create_branch', bound.identity, publicRecord)
  }
}
