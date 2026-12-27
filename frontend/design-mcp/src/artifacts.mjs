import { randomUUID } from 'node:crypto'
import { isRecord } from './framing.mjs'
import { base64ByteLength } from './base64.mjs'
const validBase64 = value => base64ByteLength(value) > 0
const unavailable = message => Object.assign(new Error(`${message}; narrow or split the export and retry. No export bytes were returned inline.`), { code: 'artifact_unavailable', exposeMessage: true })
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value))
const previewMedia = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp', 'application/pdf': 'pdf' }
const screenshotSummaryFields = new Set(['format', 'mimeType', 'width', 'height', 'scale', 'bytes', 'backend', 'renderer'])

/** Verify magic header bytes and minimum payload envelope without decoding multi-megabyte payloads. */
function validMediaHeader(mimeType, base64Data) {
  const totalBytes = base64ByteLength(base64Data)
  if (totalBytes <= 0) return false
  if (mimeType === 'image/svg+xml') {
    const sample = Buffer.from(base64Data.slice(0, 512), 'base64').toString('utf8')
    const trimmed = sample
      .replace(/^\uFEFF/, '')
      .replace(/^\s*(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[\s\S]*?>\s*)*/i, '')
    return /^<svg(?:\s|>|\/)/i.test(trimmed)
  }
  const head = Buffer.from(base64Data.slice(0, 24), 'base64')
  if (mimeType === 'image/png') {
    return totalBytes >= 32 && head.length >= 8 &&
      head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 &&
      head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a
  }
  if (mimeType === 'image/jpeg') {
    return totalBytes >= 12 && head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
  }
  if (mimeType === 'image/webp') {
    return totalBytes >= 16 && head.length >= 12 &&
      head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP'
  }
  if (mimeType === 'image/gif') {
    const sig = head.toString('ascii', 0, 6)
    return totalBytes >= 14 && head.length >= 6 && (sig === 'GIF87a' || sig === 'GIF89a')
  }
  if (mimeType === 'application/pdf') {
    return totalBytes >= 8 && head.length >= 5 && head.toString('ascii', 0, 5) === '%PDF-'
  }
  return false
}

function trimScreenshotSummary(screenshot) {
  const summary = {}
  for (const [key, value] of Object.entries(screenshot)) {
    if (!screenshotSummaryFields.has(key)) continue
    if (typeof value === 'string' && value.length <= 128) summary[key] = value
    else if (typeof value === 'number' && Number.isFinite(value)) summary[key] = value
    else if (typeof value === 'boolean') summary[key] = value
  }
  return summary
}

const designFilesFormat = 'futureox.design-files.v1'
const designFileTypes = new Map([
  ['fd', 'application/vnd.futureox-desgin'],
  ['sketch', 'application/zip'],
  ['fig', 'application/zip'],
])
const designFileFields = new Set(['format', 'filename', 'bytes', 'mimeType', 'encoding', 'lossless', 'warnings', 'base64'])

/** Validate the whole snapshot before any cache admission. Construct the
 * public manifest by projection so file bytes never enter model text. */
function collectDesignFiles(response, candidates) {
  const { result, documentId, revision, session } = response
  if (response.method !== 'document.exportFiles' || result.format !== designFilesFormat ||
      Object.keys(result).some(key => !['format', 'sourceDocumentId', 'revision', 'session', 'files'].includes(key)) ||
      typeof documentId !== 'string' || !documentId || result.sourceDocumentId !== documentId ||
      !Number.isSafeInteger(revision) || revision < 0 || result.revision !== revision ||
      !Number.isSafeInteger(session) || session < 0 || result.session !== session ||
      !Array.isArray(result.files) || !result.files.length || result.files.length > designFileTypes.size)
    throw unavailable('The backend returned an invalid design snapshot')
  const seen = new Set()
  return result.files.map((file, index) => {
    if (!isRecord(file) || Object.keys(file).some(key => !designFileFields.has(key)) ||
        !designFileTypes.has(file.format) || seen.has(file.format) || file.filename !== 'design.' + file.format ||
        file.mimeType !== designFileTypes.get(file.format) || file.lossless !== (file.format === 'fd') ||
        !Array.isArray(file.warnings) || !file.warnings.every(item => isRecord(item) &&
          Object.keys(item).every(key => key === 'code' || key === 'message') &&
          typeof item.code === 'string' && typeof item.message === 'string') ||
        file.encoding !== 'base64' || !Number.isSafeInteger(file.bytes) || file.bytes <= 0 ||
        file.bytes !== base64ByteLength(file.base64))
      throw unavailable('The backend returned an invalid design file')
    seen.add(file.format)
    const { base64, ...metadata } = file
    const field = `files[${index}].base64`
    candidates.push({ field, name: file.filename, mimeType: file.mimeType, encoding: file.encoding, blob: base64 })
    return { ...metadata, field }
  })
}

/** Attach actual small preview bytes, never fabricate/re-render. */
export function previewImage(response, maxBytes = 256 * 1024) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) return
  const result = response?.result
  const preview = result?.format === 'futureox.design-preview.v1' ? result
    : result?.screenshot?.format === 'futureox.design-preview.v1' ? result.screenshot : null
  if (response?.ok !== true || !preview || preview.inlineImage === false || !['image/png', 'image/jpeg', 'image/webp'].includes(preview.mimeType) || typeof preview.dataUrl !== 'string') return
  const prefix = `data:${preview.mimeType};base64,`
  if (!preview.dataUrl.startsWith(prefix)) return
  const data = preview.dataUrl.slice(prefix.length)
  if (!data || data.length > maxBytes || !validMediaHeader(preview.mimeType, data)) return
  const image = { type: 'image', data, mimeType: preview.mimeType }
  // `data` is canonical base64 and mimeType is ASCII, so replacing the empty
  // string with `data` adds exactly `data.length` UTF-8 bytes without copying.
  const bytes = Buffer.byteLength('{"type":"image","data":"","mimeType":') + Buffer.byteLength(JSON.stringify(preview.mimeType)) + 1 + data.length
  if (bytes > maxBytes) return
  return image
}

/** Bounded process-local export snapshots, never a design document store.
 * A projected export keeps metadata and field-addressed resources, never large
 * file bytes in model-facing tool output. All resources for one result are
 * admitted atomically, so a returned link is not evicted by its own siblings.
 */
export class ArtifactResources {
  constructor({ maxArtifacts = 20, maxBytes = 32 * 1024 * 1024, maxArtifactBytes = 32 * 1024 * 1024, maxResponseBytes = 32 * 1024 * 1024 } = {}) {
    const limits = { maxArtifacts, maxBytes, maxArtifactBytes, maxResponseBytes }
    for (const [key, value] of Object.entries(limits)) {
      if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Invalid artifact limit: ' + key)
    }
    Object.assign(this, limits)
    this.records = new Map()
    this.bytes = 0
  }

  project(response, options) {
    const { value, links, commit } = this.prepare(response, options)
    commit?.()
    return { value, links }
  }

  // The server must check the final tool response budget before evicting
  // anything. Preparing links alone leaves the shared resource cache untouched.
  prepare(response, { metadataBytes = 128 * 1024 } = {}) {
    if (!Number.isSafeInteger(metadataBytes) || metadataBytes < 1) throw new RangeError('Invalid metadataBytes limit')
    if (!isRecord(response)) return { value: response, links: [] }
    if (response.ok === true && response.method === 'document.exportFiles' && !isRecord(response.result)) throw unavailable('The design exporter returned invalid data')
    if (response.ok === true && response.method === 'clipboard.export' && !isRecord(response.result)) throw unavailable('The clipboard exporter returned invalid result data')
    if (response.ok !== true || !isRecord(response.result)) return { value: response, links: [] }
    const result = response.result, metadata = { ...result }, candidates = []
    if (response.method === 'clipboard.export' && result.format !== 'futureox.design-clipboard.v1') throw unavailable('The clipboard exporter returned an unsupported format')
    const text = (field, name, mimeType, encoding = 'text') => {
      if (typeof result[field] !== 'string') return
      candidates.push({ field, name, mimeType, encoding, text: result[field] }); delete metadata[field]
    }
    const blob = (field, name, mimeType) => {
      if (!validBase64(result[field])) throw unavailable('The backend returned invalid binary export data')
      candidates.push({ field, name, mimeType, encoding: 'base64', blob: result[field] }); delete metadata[field]
    }
    if (response.method === 'document.exportFiles' || result.format === designFilesFormat) {
      metadata.files = collectDesignFiles(response, candidates)
    } else if (result.format === 'futureox.design-clipboard.v1') {
      const fields = new Set(['format', 'mimeType', 'encoding', 'kind', 'propertyKind', 'byteLength', 'rootCount', 'nodeCount', 'sourceDocumentId', 'session', 'revision', 'content'])
      const count = (value, max) => Number.isSafeInteger(value) && value >= 1 && value <= max
      if (response.method !== 'clipboard.export' || Object.keys(result).some(key => !fields.has(key)) ||
          result.mimeType !== 'application/vnd.futureox.clipboard' || result.encoding !== 'text' ||
          !['nodes', 'properties'].includes(result.kind) || typeof result.content !== 'string' || !result.content ||
          !count(result.rootCount, 64) || !count(result.nodeCount, 20000) || result.nodeCount < result.rootCount ||
          !count(result.byteLength, 32 * 1024 * 1024) || Buffer.byteLength(result.content) !== result.byteLength ||
          typeof result.sourceDocumentId !== 'string' || !result.sourceDocumentId || result.sourceDocumentId !== response.documentId ||
          !Number.isSafeInteger(result.session) || result.session < 0 || result.session !== response.session ||
          !Number.isSafeInteger(result.revision) || result.revision < 0 || result.revision !== response.revision ||
          (result.kind === 'nodes' ? Object.hasOwn(result, 'propertyKind') :
            !['all', 'fills', 'strokes', 'effects'].includes(result.propertyKind) || result.rootCount !== 1 || result.nodeCount !== 1))
        throw unavailable('The backend returned invalid clipboard export metadata')
      text('content', 'clipboard.txt', result.mimeType)
    } else if (result.format === 'futureox.design-app.v1') {
      // Trusted exporter output is offered as inert downloadable resources.
      // The MCP server never evaluates the exported JavaScript.
      text('html', 'index.html', 'text/html'); text('css', 'styles.css', 'text/css')
      text('javascript', 'app.js', 'text/javascript'); text('appJson', 'app.json', 'application/json')
      text('readme', 'README.md', 'text/markdown')
      if (Array.isArray(result.assets) && result.assets.length) {
        candidates.push({ field: 'assets', name: 'assets.json', mimeType: 'application/json', encoding: 'json', text: JSON.stringify(result.assets) })
        delete metadata.assets; metadata.assetCount = result.assets.length
      }
    } else if (result.format === 'futureox.design-code.v1') {
      text('html', 'design.html', 'text/html'); text('css', 'design.css', 'text/css')
      if (Array.isArray(result.assets) && result.assets.length) {
        candidates.push({ field: 'assets', name: 'assets.json', mimeType: 'application/json', encoding: 'json', text: JSON.stringify(result.assets) })
        delete metadata.assets; metadata.assetCount = result.assets.length
      }
    } else if (result.format === 'futureox.design-document.v1' && result.mimeType === 'application/json') {
      text('content', 'design.json', 'application/json')
    } else if (result.format === 'futureox.design-vector.v1' && result.mimeType === 'image/svg+xml') {
      if (result.encoding === 'base64' && result.filename === 'design.svgz') blob('base64', 'design.svgz', 'image/svg+xml')
      else text('content', 'design.svg', 'image/svg+xml')
    } else if (result.format === 'futureox.design-document.v1' && result.nativeFormat === 'fd' && result.encoding === 'base64' && result.mimeType === 'application/vnd.futureox-desgin') {
      blob('base64', 'design.fd', result.mimeType)
    } else if (result.format === 'futureox.design-sketch.v1' && result.encoding === 'base64' && result.mimeType === 'application/zip') {
      blob('base64', 'design.sketch', result.mimeType)
    } else if (result.format === 'futureox.design-asset-batch.v1') {
      if (!['download_assets', 'raster.sourceAssets'].includes(response.method) || !Array.isArray(result.assets) || result.assets.length > this.maxArtifacts)
        throw unavailable('The backend returned an invalid asset batch')
      const extensions = { ...previewMedia, 'image/svg+xml': 'svg', 'image/gif': 'gif' }
      const idLimit = response.method === 'raster.sourceAssets' ? 512 : 128
      metadata.assets = result.assets.map((asset, index) => {
        const extension = Object.hasOwn(extensions, asset?.mimeType) && extensions[asset.mimeType]
        if (!extension || typeof asset.nodeId !== 'string' || !asset.nodeId.length || asset.nodeId.length > idLimit ||
            !asset.base64 || !validMediaHeader(asset.mimeType, asset.base64)) throw unavailable('The backend returned invalid batch media')
        const field = `assets[${index}]`
        candidates.push({ field, name: `asset-${index + 1}.${extension}`, mimeType: asset.mimeType, encoding: 'base64', blob: asset.base64 })
        return { nodeId: asset.nodeId, mimeType: asset.mimeType, field }
      })
    } else if (result.format === 'futureox.design-preview.v1') {
      if (!Object.hasOwn(previewMedia, result.mimeType) || typeof result.dataUrl !== 'string') throw unavailable('The backend returned invalid preview media')
      const prefix = `data:${result.mimeType};base64,`, data = result.dataUrl.slice(prefix.length)
      if (!result.dataUrl.startsWith(prefix) || !data || !validMediaHeader(result.mimeType, data)) throw unavailable('The backend returned invalid preview data')
      candidates.push({ field: 'dataUrl', name: `preview.${previewMedia[result.mimeType]}`, mimeType: result.mimeType, encoding: 'data-url', blob: data })
      delete metadata.dataUrl
    }
    if (isRecord(result.screenshot) && (result.screenshot.format === 'futureox.design-preview.v1' || typeof result.screenshot.dataUrl === 'string')) {
      const screenshot = result.screenshot
      const screenshotMime = typeof screenshot.mimeType === 'string'
        ? screenshot.mimeType
        : (typeof screenshot.dataUrl === 'string' ? /^data:([^;,]+);base64,/.exec(screenshot.dataUrl)?.[1] : undefined)
      if (!screenshotMime || !Object.hasOwn(previewMedia, screenshotMime) || typeof screenshot.dataUrl !== 'string') {
        throw unavailable('The backend returned invalid preview media')
      }
      const prefix = `data:${screenshotMime};base64,`
      const data = screenshot.dataUrl.slice(prefix.length)
      if (!screenshot.dataUrl.startsWith(prefix) || !data || !validMediaHeader(screenshotMime, data)) {
        throw unavailable('The backend returned invalid preview data')
      }
      candidates.push({
        field: 'screenshot.dataUrl',
        name: `screenshot.${previewMedia[screenshotMime]}`,
        mimeType: screenshotMime,
        encoding: 'data-url',
        blob: data,
      })
      metadata.screenshot = { ...screenshot }
      delete metadata.screenshot.dataUrl
    }
    // Read-only document metadata can exceed the MCP model-context budget
    // even when nodes and embedded fonts were not requested. Preserve a small
    // identity/summary inline and the exact original snapshot as a bounded
    // session resource, rather than dropping document data or raising limits.
    if (response.method === 'document.get' && !candidates.length) {
      const snapshot = JSON.stringify(metadata)
      if (Buffer.byteLength(snapshot) > metadataBytes) {
        candidates.push({ field: '$metadata', name: 'metadata.json', mimeType: 'application/json', encoding: 'json', text: snapshot })
        const keep = new Set(['id', 'name', 'schemaVersion', 'nodeCount'])
        if (jsonBytes(metadata.pages ?? []) <= Math.min(16 * 1024, metadataBytes)) keep.add('pages')
        for (const key of Object.keys(metadata)) if (!keep.has(key)) delete metadata[key]
      }
    }
    if (!candidates.length) return { value: response, links: [] }
    const estimatedResourceEnvelopeBytes = (candidates.length + 1) * 180 + 48
    if (!candidates.some(candidate => candidate.field === '$metadata') &&
        (jsonBytes(metadata) > metadataBytes || jsonBytes(metadata) + estimatedResourceEnvelopeBytes > metadataBytes)) {
      candidates.push({ field: '$metadata', name: 'metadata.json', mimeType: 'application/json', encoding: 'json', text: JSON.stringify(metadata) })
      const keep = new Set(['format', 'language', 'nativeFormat', 'encoding', 'mimeType', 'filename', 'bytes', 'schemaVersion', 'lossless', 'fidelity', 'sourceDocumentId', 'documentId', 'pageId', 'session', 'revision', 'width', 'height', 'scale', 'bounds', 'backend', 'renderer', 'screenshot', 'target', 'assetCount', 'sourceNodeCount', 'options', 'precisionLossy'])
      for (const key of Object.keys(metadata)) if (!keep.has(key)) delete metadata[key]
      if (isRecord(metadata.screenshot)) metadata.screenshot = trimScreenshotSummary(metadata.screenshot)
    }
    const prepared = candidates.map(candidate => {
      const blob = candidate.blob
      const storageBytes = blob === undefined ? Buffer.byteLength(candidate.text) : blob.length
      const size = blob === undefined ? storageBytes : blob.length / 4 * 3 - (blob.endsWith('==') ? 2 : blob.endsWith('=') ? 1 : 0)
      if (storageBytes > this.maxArtifactBytes) throw unavailable('An export artifact exceeds the cache limit')
      const uri = `futureox-design://artifacts/${randomUUID()}/${candidate.name}`
      const content = blob === undefined
        ? { uri, mimeType: candidate.mimeType, text: candidate.text }
        : { uri, mimeType: candidate.mimeType, blob }
      const responseBytes = blob === undefined
        ? jsonBytes({ contents: [content] })
        : jsonBytes({ contents: [{ uri, mimeType: candidate.mimeType, blob: '' }] }) + blob.length
      if (responseBytes > this.maxResponseBytes - 2048) throw unavailable('An export artifact exceeds the resource response limit')
      const isPreviewResource = result.format === 'futureox.design-preview.v1' || candidate.field === 'screenshot.dataUrl'
      const resource = { uri, name: candidate.name, mimeType: candidate.mimeType, size, description: `Actual ${response.method ?? 'design'} export, revision ${response.revision ?? 'unknown'}. Immutable export snapshot; never represents a later revision. MCP-session-local and bound to the associated backend authorization lifetime; expires on eviction, MCP disconnect or backend terminal disconnect/revocation. Previously delivered bytes cannot be recalled. ${isPreviewResource ? 'Display through client image rendering or save with resources/read; do not paste base64 as model text.' : 'Save through resources/read; inspect the design with context.get instead of reading binary into model context.'}` }
      return { resource, content, storageBytes, field: candidate.field, encoding: candidate.encoding }
    })
    const bytes = prepared.reduce((sum, item) => sum + item.storageBytes, 0)
    if (prepared.length > this.maxArtifacts || bytes > this.maxBytes) throw unavailable('The complete export cannot fit the bounded resource cache')
    let committed = false
    const commit = () => {
      if (committed) return
      while (this.records.size + prepared.length > this.maxArtifacts || this.bytes + bytes > this.maxBytes) {
        const [key, oldest] = this.records.entries().next().value
        this.records.delete(key)
        this.bytes -= oldest.storageBytes
      }
      for (const entry of prepared) this.records.set(entry.resource.uri, entry)
      this.bytes += bytes
      committed = true
    }
    metadata.resourceOnly = true
    metadata.resources = prepared.map(({ resource, field, encoding }) => ({ field, encoding, uri: resource.uri, mimeType: resource.mimeType, bytes: resource.size }))
    if (candidates.some(candidate => candidate.field === '$metadata') && jsonBytes(metadata) > metadataBytes) {
      // Full metadata is already safely stored in $metadata; trim inline kept fields
      // (starting with nested objects like pages/screenshot/options/bounds/target) so inline
      // output stays bounded under metadataBytes as tightly as possible.
      const dropPriority = ['pages', 'screenshot', 'options', 'bounds', 'target']
      for (const key of dropPriority) {
        if (jsonBytes(metadata) <= metadataBytes) break
        if (Object.hasOwn(metadata, key)) delete metadata[key]
      }
      if (jsonBytes(metadata) > metadataBytes) {
        const keepCompactDocId = response.method === 'document.get' && typeof metadata.id === 'string' && Buffer.byteLength(metadata.id) <= 128
        const remaining = Object.keys(metadata)
          .filter(key => key !== 'resourceOnly' && key !== 'resources' && !(keepCompactDocId && key === 'id'))
          .sort((a, b) => jsonBytes(metadata[b]) - jsonBytes(metadata[a]))
        for (const key of remaining) {
          if (jsonBytes(metadata) <= metadataBytes) break
          delete metadata[key]
        }
      }
    }
    return { commit, value: { ...response, result: metadata }, links: prepared.map(({ resource }) => ({ type: 'resource_link', ...resource })) }
  }

  capture(response) { return this.project(response).links }
  list() { return [...this.records.values()].map(entry => entry.resource) }
  read(uri) {
    const entry = this.records.get(uri)
    return entry ? { contents: [{ ...entry.content }] } : undefined
  }
  clear() { this.records.clear(); this.bytes = 0 }
}
