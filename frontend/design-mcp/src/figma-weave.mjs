import { createHash, randomUUID } from 'node:crypto'
import { crc32 as zlibCrc32, deflateSync, inflateSync } from 'node:zlib'
import { isRecord } from './framing.mjs'
import { FILE_KEY_PATTERN, fileKeyForDocument } from './figma-ids.mjs'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const DATA_URL_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i
const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'])
const MAX_DIMENSION = 4096

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const tag = Buffer.from(type, 'ascii')
  const check = Buffer.alloc(4)
  const checksum = typeof zlibCrc32 === 'function'
    ? zlibCrc32(data, zlibCrc32(tag)) >>> 0
    : crc32(Buffer.concat([tag, data]))
  check.writeUInt32BE(checksum, 0)
  return Buffer.concat([length, tag, data, check])
}

export function encodeRgbaPng(width, height, rgba) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new RangeError('PNG dimensions must be integers from 1 to 4096')
  }
  if (!Buffer.isBuffer(rgba) || rgba.length !== width * height * 4) {
    throw new RangeError('RGBA byte length does not match width * height * 4')
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = width * 4 + 1
  const raw = Buffer.alloc(stride * height)
  for (let row = 0; row < height; row += 1) {
    raw[row * stride] = 0
    rgba.copy(raw, row * stride + 1, row * width * 4, (row + 1) * width * 4)
  }
  return Buffer.concat([PNG_MAGIC, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

export function decodeRgbaPng(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error('Input is not a valid PNG buffer')
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii')
    if (offset + 12 + length > bytes.length) throw new Error('Truncated PNG chunk')
    const data = bytes.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  if (!width || !height || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new Error('PNG dimensions are missing or exceed local 4096 px limit')
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) {
    throw new Error('Local PNG processor supports non-interlaced 8-bit RGB/RGBA PNG')
  }
  const channels = colorType === 6 ? 4 : 3
  const rowBytes = width * channels
  const stride = rowBytes + 1
  const inflated = inflateSync(Buffer.concat(idat), { maxOutputLength: stride * height + 64 })
  if (inflated.length !== stride * height) throw new Error('Decompressed PNG scanline length mismatch')
  const unpacked = Buffer.alloc(rowBytes * height)
  for (let row = 0; row < height; row += 1) {
    const filter = inflated[row * stride]
    const srcOffset = row * stride + 1
    const dstOffset = row * rowBytes
    for (let i = 0; i < rowBytes; i += 1) {
      const raw = inflated[srcOffset + i]
      const left = i >= channels ? unpacked[dstOffset + i - channels] : 0
      const up = row > 0 ? unpacked[dstOffset - rowBytes + i] : 0
      const upLeft = row > 0 && i >= channels ? unpacked[dstOffset - rowBytes + i - channels] : 0
      let recon = raw
      if (filter === 1) recon = (raw + left) & 0xff
      else if (filter === 2) recon = (raw + up) & 0xff
      else if (filter === 3) recon = (raw + ((left + up) >> 1)) & 0xff
      else if (filter === 4) recon = (raw + paethPredictor(left, up, upLeft)) & 0xff
      else if (filter !== 0) throw new Error(`Unsupported PNG scanline filter ${filter}`)
      unpacked[dstOffset + i] = recon
    }
  }
  if (channels === 4) return { width, height, rgba: unpacked }
  const rgba = Buffer.alloc(width * height * 4)
  for (let px = 0; px < width * height; px += 1) {
    rgba[px * 4] = unpacked[px * 3]
    rgba[px * 4 + 1] = unpacked[px * 3 + 1]
    rgba[px * 4 + 2] = unpacked[px * 3 + 2]
    rgba[px * 4 + 3] = 255
  }
  return { width, height, rgba }
}

export function inspectMediaBytes(bytes, mimeType) {
  if (!Buffer.isBuffer(bytes)) return { width: null, height: null }
  if (mimeType === 'image/png' && bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG_MAGIC)) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (mimeType === 'image/gif' && bytes.length >= 10 && (bytes.toString('ascii', 0, 6) === 'GIF87a' || bytes.toString('ascii', 0, 6) === 'GIF89a')) {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
  }
  if (mimeType === 'image/webp' && bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('ascii', 12, 16)
    if (chunk === 'VP8X') return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) }
    if (chunk === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
    if (chunk === 'VP8L') {
      const bits = bytes.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
  }
  if (mimeType === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) { at += 1; continue }
      const marker = bytes[at + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue }
      const length = bytes.readUInt16BE(at + 2)
      if (length < 2) break
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) }
      }
      at += 2 + length
    }
  }
  if (mimeType === 'image/svg+xml') {
    const text = bytes.toString('utf8', 0, Math.min(bytes.length, 4096))
    const widthMatch = /\bwidth=["'](\d+(?:\.\d+)?)(?:px)?["']/i.exec(text)
    const heightMatch = /\bheight=["'](\d+(?:\.\d+)?)(?:px)?["']/i.exec(text)
    return {
      width: widthMatch ? Number(widthMatch[1]) : null,
      height: heightMatch ? Number(heightMatch[1]) : null,
    }
  }
  return { width: null, height: null }
}

function resizeRgba(source, targetWidth, targetHeight) {
  const out = Buffer.alloc(targetWidth * targetHeight * 4)
  for (let y = 0; y < targetHeight; y += 1) {
    const srcY = Math.min(source.height - 1, Math.floor((y + 0.5) * source.height / targetHeight))
    for (let x = 0; x < targetWidth; x += 1) {
      const srcX = Math.min(source.width - 1, Math.floor((x + 0.5) * source.width / targetWidth))
      const srcIdx = (srcY * source.width + srcX) * 4
      const dstIdx = (y * targetWidth + x) * 4
      out[dstIdx] = source.rgba[srcIdx]
      out[dstIdx + 1] = source.rgba[srcIdx + 1]
      out[dstIdx + 2] = source.rgba[srcIdx + 2]
      out[dstIdx + 3] = source.rgba[srcIdx + 3]
    }
  }
  return out
}

function cropRgba(source, x, y, width, height) {
  if (x < 0 || y < 0 || width < 1 || height < 1 || x + width > source.width || y + height > source.height) {
    throw new RangeError(`Crop box (${x},${y},${width},${height}) exceeds image (${source.width}x${source.height})`)
  }
  const out = Buffer.alloc(width * height * 4)
  for (let row = 0; row < height; row += 1) {
    const start = ((y + row) * source.width + x) * 4
    source.rgba.copy(out, row * width * 4, start, start + width * 4)
  }
  return out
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

export function isLocalWeaveId(value) {
  return typeof value === 'string' && value.startsWith('local:')
}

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

/**
 * Bounded, deterministic local-first Weave runtime adapter.
 * Never contacts Figma cloud, never charges AI credits, and never evaluates arbitrary code.
 */
export class LocalWeaveRuntime {
  constructor({
    maxUploadedAssets = 32,
    maxAssetBytes = 16 * 1024 * 1024,
    maxRuns = 64,
    maxPredictions = 64,
    maxReports = 16,
    maxBranches = 8,
  } = {}) {
    this.maxUploadedAssets = maxUploadedAssets
    this.maxAssetBytes = maxAssetBytes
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
    const fileName = typeof args.fileName === 'string' && args.fileName.trim() ? args.fileName.trim().slice(0, 200) : 'uploaded-asset'
    let mimeType = typeof args.mimeType === 'string' ? args.mimeType.trim().toLowerCase() : undefined
    let bytes = null
    if (typeof args.dataUrl === 'string' || (typeof args.assetData === 'string' && args.assetData.startsWith('data:'))) {
      const source = typeof args.dataUrl === 'string' ? args.dataUrl : args.assetData
      const match = DATA_URL_RE.exec(source)
      if (!match) return failEnvelope('weave_upload_asset', 'invalid_params', 'Invalid dataUrl payload', identity)
      mimeType = match[1].toLowerCase()
      bytes = Buffer.from(match[2], 'base64')
    } else if (typeof args.assetData === 'string') {
      const cleaned = args.assetData.trim()
      if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
        return failEnvelope('weave_upload_asset', 'invalid_params', 'assetData must be valid base64 or a data: URL', identity)
      }
      bytes = Buffer.from(cleaned, 'base64')
      mimeType = mimeType ?? 'image/png'
    } else if (typeof args.content === 'string') {
      bytes = Buffer.from(args.content, 'utf8')
      mimeType = mimeType ?? 'image/svg+xml'
    } else {
      return failEnvelope('weave_upload_asset', 'invalid_params',
        'Local-first weave_upload_asset requires inline assetData (base64), dataUrl, or SVG content; no remote cloud upload ticket is issued.',
        identity)
    }
    if (!ALLOWED_MIMES.has(mimeType)) {
      return failEnvelope('weave_upload_asset', 'invalid_params', `mimeType must be one of ${[...ALLOWED_MIMES].join(', ')}`, identity)
    }
    if (!bytes.length || bytes.length > this.maxAssetBytes) {
      return failEnvelope('weave_upload_asset', 'invalid_params', `Asset byte size must be between 1 and ${this.maxAssetBytes} bytes`, identity)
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
    const dims = inspectMediaBytes(bytes, mimeType)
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
      return { bytes: Buffer.from(match[2], 'base64') }
    }
    return { error: 'Pass assetId from weave_upload_asset or a PNG dataUrl' }
  }

  async executeProcessor(spec, params, { call, publishAsset, resolveNodeId } = {}) {
    if (spec.id === 'local:png-resize') {
      const width = Number(params.width)
      const height = Number(params.height)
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
      const x = params.x === undefined ? 0 : Number(params.x)
      const y = params.y === undefined ? 0 : Number(params.y)
      const width = Number(params.width)
      const height = Number(params.height)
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
      const localId = typeof resolveNodeId === 'function' ? await resolveNodeId(params.nodeId) : params.nodeId
      if (!localId) return { error: `Node ${params.nodeId} was not found` }
      const captured = await call('preview.capture', {
        format: 'png',
        nodeIds: [localId],
        maxDimension,
        contentsOnly: params.contentsOnly === true,
      })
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
      const localId = typeof resolveNodeId === 'function' ? await resolveNodeId(params.nodeId) : params.nodeId
      if (!localId) return { error: `Node ${params.nodeId} was not found` }
      const exported = await call('vector.export', { nodeIds: [localId], scale })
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
      if (entry?.timer) clearTimeout(entry.timer)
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
          const outcome = await this.executeProcessor(spec, params, runtimeContext)
          if (record.status === 'cancelled' || controller.signal.aborted) return
          if (outcome.error) {
            record.status = 'failed'
            record.error = outcome.error
          } else {
            record.status = 'completed'
            record.output = outcome.output
          }
        } catch (error) {
          if (record.status !== 'cancelled') {
            record.status = 'failed'
            record.error = error?.message || 'Local processor failed'
          }
        }
        record.finishedAt = new Date().toISOString()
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
      const runs = requestedIds.slice(0, 100).map(runId => {
        const found = this.runs.get(runId)
        if (!found) return { runId, recipeId: recipeId ?? null, status: 'unknown', isLocalFirst: true, output: null }
        return this.serializeRun(found)
      })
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
    while (this.predictions.size >= this.maxPredictions) {
      const oldest = this.predictions.keys().next().value
      if (oldest === undefined) break
      this.predictions.delete(oldest)
    }
    const predictionId = `weave-pred-${randomUUID()}`
    const spec = CATALOG_BY_ID.get(modelId)
    if (spec) {
      const outcome = await this.executeProcessor(spec, normalizeInputMap(args.input), runtimeContext)
      const record = {
        predictionId,
        modelId: spec.id,
        status: outcome.error ? 'failed' : 'completed',
        isLocalFirst: true,
        requiresRemoteCloudCredits: false,
        creditsCharged: 0,
        output: outcome.error ? null : outcome.output,
        ...(outcome.error ? { error: outcome.error } : {}),
        createdAt: new Date().toISOString(),
      }
      this.predictions.set(predictionId, record)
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
    this.predictions.set(predictionId, unavailable)
    return okEnvelope('weave_run_model', identity, unavailable)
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
    const action = args.action ?? 'request'
    if (action !== 'request' && action !== 'status') {
      return failEnvelope('weave_request_report', 'invalid_params', 'action must be one of request, status', identity)
    }
    const reportType = args.reportType ?? 'local_diagnostics'
    if (action === 'status') {
      if (typeof args.reportId !== 'string' || !args.reportId) {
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
      return okEnvelope('weave_request_report', identity, { ...existing })
    }
    while (this.reports.size >= this.maxReports) {
      const oldest = this.reports.keys().next().value
      if (oldest === undefined) break
      this.reports.delete(oldest)
    }
    const allRuns = [...this.runs.values()]
    const reportId = typeof args.reportId === 'string' && args.reportId ? args.reportId : randomUUID()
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

    let workspaceCopy = null
    if (facade.methodNames.has('document.export') && facade.methodNames.has('workspace.importCopy') && typeof facade.workspaceRootHandle === 'string') {
      const exported = await facade.call('document.export', { format: 'json' }, context, bound.identity)
      if (exported.ok && typeof exported.result?.content === 'string') {
        const copied = await facade.call('workspace.importCopy', {
          rootHandle: facade.workspaceRootHandle,
          format: 'native-json',
          content: exported.result.content,
          mutationId: randomUUID(),
        }, context, bound.identity)
        if (copied.ok) workspaceCopy = copied.result
      }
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

    const branchId = workspaceCopy?.documentId ?? `branch-${randomUUID()}`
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
      ...(workspaceCopy?.documentHandle ? { documentHandle: workspaceCopy.documentHandle } : {}),
      isLocalFirst: true,
      isLocalBranch: true,
      createdAt: new Date().toISOString(),
      note: 'Isolated local branch copy created without mutating the source document. Not a Figma cloud branch.',
    }
    this.branches.set(branchId, record)
    this.branchByFileKey.set(branchFileKey, record)
    this.branchSessions.add(sessionId)
    const { documentSnapshot: _doc, pagesSnapshot: _pages, ...publicRecord } = record
    return okEnvelope('create_branch', bound.identity, publicRecord)
  }
}
