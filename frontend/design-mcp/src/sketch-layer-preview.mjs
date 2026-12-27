import { isRecord } from './framing.mjs'
import { protectedPageIds } from './protected-pages.mjs'

const nativeNodeTool = 'design_node_get'
const nativePreviewTool = 'design_preview_capture'
const nativeDocumentTool = 'design_document_get'
const tool = 'get_screenshot'
const previewFormat = 'futureox.design-preview.v1'
const maxSide = 1024
const maxPixels = maxSide * maxSide
const maxPageNodeIds = 256
// Keep the actual MCP ImageContent plus the metadata/resource envelopes within 256 KiB.
const maxBase64Length = 192 * 1024
const prefix = 'data:image/png;base64,'
function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}
const invalid = (code, message) => ({ ok: false, method: tool, error: { code, message } })
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512 &&
  !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value) && !hasLoneSurrogate(value)
const counter = value => Number.isSafeInteger(value) && value >= 0

export const sketchLayerPreviewTool = {
  name: tool,
  description: 'Read the active page or one exact layer as a bounded Futureox CPU PNG. This is not a Sketch app window, GPU canvas or displayed viewport screenshot. Omitting layerID captures the active page through the CPU exporter; when layerID is supplied, targetDocumentID defaults to the granted document and optional revision/session remain local Futureox guards.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      targetDocumentID: { type: 'string', minLength: 1, maxLength: 512 },
      layerID: { type: 'string', minLength: 1, maxLength: 512 },
      expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      expectedSession: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    },
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}

function hasNativePreviewTools(tools) {
  return [nativeNodeTool, nativePreviewTool, nativeDocumentTool].every(name => tools.some(tool => tool.name === name))
}

// Pure JS IEEE CRC-32 avoids a runtime dependency on Node 22.2+ zlib.crc32.
const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < table.length; i += 1) {
    let crc = i
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    table[i] = crc
  }
  return table
})()
function crc32(bytes) {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 0xff]
  return (crc ^ 0xffffffff) >>> 0
}

export async function canReadSketchLayerPreview(tools) {
  return hasNativePreviewTools(tools)
}

function nativeFailure(value, message) {
  const code = typeof value?.error?.code === 'string' ? value.error.code.toLowerCase() : ''
  if (['revision_conflict', 'stale_revision', 'stale_notification_revision'].includes(code)) return invalid('revision_mismatch', 'The document changed; read the current overview before retrying.')
  if (['session_mismatch', 'stale_session', 'session_closed'].includes(code)) return invalid('session_mismatch', 'The authorized editor session changed.')
  if (['preview_limit', 'response_limit'].includes(code)) return invalid('preview_limit', 'The full preview exceeds the local rendering limit.')
  if (code === 'not_found') return invalid('layer_unavailable', 'The exact layer is not available in the authorized document.')
  return invalid('preview_unavailable', message)
}

function isValidBase64Syntax(encoded) {
  if (!encoded.length || encoded.length % 4 !== 0) return false
  let body = encoded
  if (body.endsWith('==')) body = body.slice(0, -2)
  else if (body.endsWith('=')) body = body.slice(0, -1)
  return body.length > 0 && /^[A-Za-z0-9+/]+$/.test(body)
}

async function validatedPng(preview) {
  if (typeof preview.dataUrl !== 'string' || !preview.dataUrl.startsWith(prefix)) return false
  const encoded = preview.dataUrl.slice(prefix.length)
  if (!isValidBase64Syntax(encoded)) return false
  if (encoded.length > maxBase64Length) return null
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length !== preview.bytes || bytes.toString('base64') !== encoded || bytes.length < 45 ||
      bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(16) !== preview.width || bytes.readUInt32BE(20) !== preview.height) return false
  let complete = false
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset)
    const end = offset + 8 + size
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) return false
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'IEND') {
      complete = size === 0 && end + 4 === bytes.length
      break
    }
    offset = end + 4
  }
  if (!complete) return false
  try {
    const { decodeRgbaPng } = await import('./figma-png-codec.mjs')
    const decoded = decodeRgbaPng(bytes)
    return decoded.width === preview.width && decoded.height === preview.height
  } catch { return false }
}

function validPreviewBody(p) {
  return isRecord(p) &&
    p.format === previewFormat && p.mimeType === 'image/png' &&
    p.backend === 'cpu' && p.renderer === 'product-cpu-export' && p.screenshot === false &&
    p.requestedScale === 1 && Number.isFinite(p.scale) && p.scale > 0 && p.scale <= 1 &&
    Number.isSafeInteger(p.width) && Number.isSafeInteger(p.height) && p.width >= 1 && p.height >= 1 &&
    Number.isSafeInteger(p.bytes) && p.bytes >= 1 && p.contentsOnly === true
}

function previewResult(target, revision, p, { pageId, nodeIds, resultTarget, source }) {
  return { ok: true, method: tool, documentId: target.documentId, session: target.session, revision,
    result: { format: previewFormat, source, documentId: target.documentId,
      session: target.session, revision, pageId, nodeIds,
      target: resultTarget, mimeType: 'image/png', width: p.width, height: p.height, scale: p.scale,
      bytes: p.bytes, contentsOnly: true, renderer: p.renderer, backend: p.backend, screenshot: false,
      dataUrl: p.dataUrl, inlineImage: true } }
}

async function loadProtectedPages(operation, target, expectedRevision, context, check) {
  const reply = await operation.callTool(nativeDocumentTool, {
    params: {},
    documentId: target.documentId,
    session: target.session,
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
  }, context)
  check()
  if (reply?.ok !== true) return { error: nativeFailure(reply, 'The document metadata could not be read for preview.') }
  if (reply.documentId !== target.documentId || reply.session !== target.session || !counter(reply.revision)) {
    return { error: invalid('invalid_preview_snapshot', 'The native document metadata did not match the authorized snapshot.') }
  }
  if (expectedRevision !== undefined && reply.revision !== expectedRevision) {
    return { error: invalid('revision_mismatch', 'The requested revision is not current.') }
  }
  const doc = reply.result
  if (!isRecord(doc) || (doc.id !== undefined && doc.id !== target.documentId) || !Array.isArray(doc.pages)) {
    return { error: invalid('invalid_preview_snapshot', 'The native document metadata for preview is incomplete or malformed.') }
  }
  const hiddenResult = protectedPageIds(doc, { strict: true })
  if (hiddenResult.error) return { error: invalid('invalid_preview_snapshot', hiddenResult.error) }
  const knownPages = new Set()
  for (const page of doc.pages) {
    if (!isRecord(page) || !validId(page.id)) {
      return { error: invalid('invalid_preview_snapshot', 'The native document metadata for preview contains an invalid page identifier.') }
    }
    knownPages.add(page.id)
  }
  return { hidden: hiddenResult.hidden, knownPages, revision: reply.revision }
}

export async function readSketchLayerPreview(operation, args, context, terminalSignal) {
  const check = () => { context?.signal?.throwIfAborted(); terminalSignal?.throwIfAborted() }
  check()
  if (!isRecord(args) || Object.keys(args).some(key => !['targetDocumentID', 'layerID', 'expectedRevision', 'expectedSession'].includes(key)) ||
      (args.targetDocumentID !== undefined && !validId(args.targetDocumentID)) ||
      (args.layerID !== undefined && !validId(args.layerID)) ||
      (args.expectedRevision !== undefined && !counter(args.expectedRevision)) ||
      (args.expectedSession !== undefined && !counter(args.expectedSession))) {
    return invalid('invalid_params', 'Provide an optional exact layerID and targetDocumentID, with optional nonnegative local revision/session guards.')
  }
  const target = operation.target
  const targetDocumentID = args.targetDocumentID ?? target.documentId
  if (targetDocumentID !== target.documentId) return invalid('document_mismatch', 'The requested document is not the granted document.')
  if (args.expectedSession !== undefined && args.expectedSession !== target.session) return invalid('session_mismatch', 'The requested session is not the granted editor session.')
  const availableTools = operation.listTools()
  if (!hasNativePreviewTools(availableTools)) return invalid('unsupported_method', 'This bridge grant does not provide the document, layer-read and preview operations.')
  check()

  if (args.layerID === undefined) {
    const protectedMeta = await loadProtectedPages(operation, target, args.expectedRevision, context, check)
    if (protectedMeta.error) return protectedMeta.error
    const captureRevision = protectedMeta.revision
    const capture = await operation.callTool(nativePreviewTool, {
      params: { format: 'png', contentsOnly: true, scale: 1, maxDimension: maxSide },
      documentId: target.documentId,
      session: target.session,
      ...(captureRevision === undefined ? {} : { expectedRevision: captureRevision }),
    }, context)
    check()
    if (capture?.ok !== true) return nativeFailure(capture, 'The active page preview could not be produced.')
    if (capture.documentId !== target.documentId || capture.session !== target.session || !counter(capture.revision)) {
      return invalid('invalid_preview_snapshot', 'The native page preview did not match the authorized document and session.')
    }
    if (captureRevision !== undefined && capture.revision !== captureRevision) {
      return invalid('revision_mismatch', 'The requested revision is not current.')
    }
    const p = capture.result
    if (!isRecord(p) || p.documentId !== target.documentId || p.session !== target.session || p.revision !== capture.revision ||
        !validId(p.pageId) || !Array.isArray(p.nodeIds) || p.nodeIds.length > 10000 || p.nodeIds.some(id => !validId(id)) ||
        p.target !== 'page' || !validPreviewBody(p)) {
      return invalid('invalid_preview_snapshot', 'The native image did not match the authorized active page snapshot.')
    }
    if (protectedMeta.hidden.has(p.pageId)) {
      return invalid('preview_unavailable', 'The active page is a protected page and cannot be previewed.')
    }
    if (!protectedMeta.knownPages.has(p.pageId)) {
      return invalid('invalid_preview_snapshot', 'The active page preview referenced an unknown page.')
    }
    if (p.nodeIds.length > maxPageNodeIds) {
      return invalid('preview_limit', 'The active page preview exceeds the local layer identifier limit.')
    }
    if (p.width > maxSide || p.height > maxSide || p.width * p.height > maxPixels) return invalid('preview_limit', 'The full page preview exceeds the local image dimension limit.')
    const valid = await validatedPng(p)
    check()
    if (valid === null) return invalid('preview_limit', 'The complete PNG cannot fit the local image response budget; no bytes were returned.')
    if (!valid) return invalid('invalid_preview_snapshot', 'The native PNG was incomplete or inconsistent; no bytes were returned.')
    return previewResult(target, capture.revision, p, {
      pageId: p.pageId, nodeIds: p.nodeIds.slice(), resultTarget: 'page', source: 'futureox-cpu-page-preview',
    })
  }

  const read = await operation.callTool(nativeNodeTool, {
    params: { id: args.layerID },
    documentId: target.documentId,
    session: target.session,
    ...(args.expectedRevision === undefined ? {} : { expectedRevision: args.expectedRevision }),
  }, context)
  check()
  if (read?.ok !== true) return nativeFailure(read, 'The exact layer could not be read.')
  if (read.documentId !== target.documentId || read.session !== target.session || !counter(read.revision)) return invalid('invalid_preview_snapshot', 'The native layer read did not match the authorized snapshot.')
  if (args.expectedRevision !== undefined && args.expectedRevision !== read.revision) return invalid('revision_mismatch', 'The requested revision is not current.')
  const layer = read.result
  if (!isRecord(layer) || layer.id !== args.layerID || layer.node?.id !== args.layerID || !validId(layer.pageId)) return invalid('layer_unavailable', 'The read did not resolve the exact requested layer and page.')
  const protectedMeta = await loadProtectedPages(operation, target, read.revision, context, check)
  if (protectedMeta.error) return protectedMeta.error
  if (protectedMeta.hidden.has(layer.pageId)) {
    return invalid('layer_unavailable', 'The exact layer is not available in the authorized document.')
  }
  if (!protectedMeta.knownPages.has(layer.pageId)) {
    return invalid('invalid_preview_snapshot', 'The exact layer read referenced an unknown page.')
  }
  const capture = await operation.callTool(nativePreviewTool, {
    params: { pageId: layer.pageId, nodeIds: [args.layerID],
      format: 'png', contentsOnly: true, scale: 1, maxDimension: maxSide },
    documentId: target.documentId,
    session: target.session,
    expectedRevision: read.revision,
  }, context)
  check()
  if (capture?.ok !== true) return nativeFailure(capture, 'The exact layer preview could not be produced.')
  const p = capture.result
  if (capture.documentId !== target.documentId || capture.session !== target.session ||
      capture.revision !== read.revision || !isRecord(p) || p.documentId !== target.documentId ||
      p.session !== target.session || p.revision !== read.revision || p.pageId !== layer.pageId ||
      !Array.isArray(p.nodeIds) || p.nodeIds.length !== 1 || p.nodeIds[0] !== args.layerID ||
      p.target !== 'selection' || !validPreviewBody(p)) return invalid('invalid_preview_snapshot', 'The native image did not match the authorized layer snapshot.')
  if (p.width > maxSide || p.height > maxSide || p.width * p.height > maxPixels) return invalid('preview_limit', 'The full layer preview exceeds the local image dimension limit.')
  const valid = await validatedPng(p)
  check()
  if (valid === null) return invalid('preview_limit', 'The complete PNG cannot fit the local image response budget; no bytes were returned.')
  if (!valid) return invalid('invalid_preview_snapshot', 'The native PNG was incomplete or inconsistent; no bytes were returned.')
  return previewResult(target, read.revision, p, {
    pageId: layer.pageId, nodeIds: [args.layerID], resultTarget: 'selection', source: 'futureox-cpu-layer-preview',
  })
}
