import { isRecord } from './framing.mjs'

const nativeNodeTool = 'design_node_get'
const nativePreviewTool = 'design_preview_capture'
const tool = 'get_screenshot'
const previewFormat = 'futureox.design-preview.v1'
const maxSide = 1024
const maxPixels = maxSide * maxSide
// Keep the actual MCP ImageContent plus the metadata/resource envelopes within 256 KiB.
const maxBase64Length = 192 * 1024
const prefix = 'data:image/png;base64,'
const invalid = (code, message) => ({ ok: false, method: tool, error: { code, message } })
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512
const counter = value => Number.isSafeInteger(value) && value >= 0

export const sketchLayerPreviewTool = {
  name: tool,
  description: 'Read one exact layer as a bounded Futureox CPU PNG. This is not a Sketch app or GPU screenshot. Target document/layer IDs are required; optional revision/session are local Futureox guards.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['targetDocumentID', 'layerID'],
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
  return [nativeNodeTool, nativePreviewTool].every(name => tools.some(tool => tool.name === name))
}

// Keep Node 22.0/22.1 CLI and guide support: the optional preview CRC
// was introduced in Node 22.2. Avoid a named ESM import on the startup path.
let crc32Promise
function optionalCrc32() {
  return crc32Promise ??= import('node:zlib').then(zlib =>
    typeof zlib.crc32 === 'function' ? zlib.crc32 : undefined)
}

export async function canReadSketchLayerPreview(tools) {
  return hasNativePreviewTools(tools) && Boolean(await optionalCrc32())
}

function nativeFailure(value, message) {
  const code = typeof value?.error?.code === 'string' ? value.error.code.toLowerCase() : ''
  if (['revision_conflict', 'stale_revision', 'stale_notification_revision'].includes(code)) return invalid('revision_mismatch', 'The document changed; read the current overview before retrying.')
  if (['session_mismatch', 'stale_session', 'session_closed'].includes(code)) return invalid('session_mismatch', 'The authorized editor session changed.')
  if (['preview_limit', 'response_limit'].includes(code)) return invalid('preview_limit', 'The full layer preview exceeds the local rendering limit.')
  if (code === 'not_found') return invalid('layer_unavailable', 'The exact layer is not available in the authorized document.')
  return invalid('preview_unavailable', message)
}

async function validatedPng(preview, crc32) {
  if (typeof preview.dataUrl !== 'string' || !preview.dataUrl.startsWith(prefix)) return false
  const encoded = preview.dataUrl.slice(prefix.length)
  if (!encoded.length || encoded.length > maxBase64Length) return null
  if (encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length !== preview.bytes || bytes.toString('base64') !== encoded || bytes.length < 45 ||
      bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(16) !== preview.width || bytes.readUInt32BE(20) !== preview.height) return false
  let complete = false
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset)
    const end = offset + 8 + size
    if (end + 4 > bytes.length || (crc32(bytes.subarray(offset + 4, end)) >>> 0) !== bytes.readUInt32BE(end)) return false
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

export async function readSketchLayerPreview(operation, args, context, terminalSignal) {
  const check = () => { context?.signal?.throwIfAborted(); terminalSignal?.throwIfAborted() }
  check()
  if (!isRecord(args) || Object.keys(args).some(key => !['targetDocumentID', 'layerID', 'expectedRevision', 'expectedSession'].includes(key)) ||
      !validId(args.targetDocumentID) || !validId(args.layerID) ||
      (args.expectedRevision !== undefined && !counter(args.expectedRevision)) ||
      (args.expectedSession !== undefined && !counter(args.expectedSession))) return invalid('invalid_params', 'Provide exact targetDocumentID and layerID, with optional nonnegative local revision/session guards.')
  const target = operation.target
  if (args.targetDocumentID !== target.documentId) return invalid('document_mismatch', 'The requested document is not the granted document.')
  if (args.expectedSession !== undefined && args.expectedSession !== target.session) return invalid('session_mismatch', 'The requested session is not the granted editor session.')
  if (!hasNativePreviewTools(operation.listTools())) return invalid('unsupported_method', 'This bridge grant does not provide the native layer-read and preview operations.')
  const crc32 = await optionalCrc32()
  check()
  if (!crc32) return invalid('unsupported_runtime', 'Layer previews require a runtime providing zlib.crc32 (Node 22.2 or later on the Node 22 release line).')

  const read = await operation.callTool(nativeNodeTool, { params: { id: args.layerID },
    ...(args.expectedRevision === undefined ? {} : { expectedRevision: args.expectedRevision }) }, context)
  check()
  if (read?.ok !== true) return nativeFailure(read, 'The exact layer could not be read.')
  if (read.documentId !== target.documentId || read.session !== target.session || !counter(read.revision)) return invalid('invalid_preview_snapshot', 'The native layer read did not match the authorized snapshot.')
  if (args.expectedRevision !== undefined && args.expectedRevision !== read.revision) return invalid('revision_mismatch', 'The requested revision is not current.')
  const layer = read.result
  if (!isRecord(layer) || layer.id !== args.layerID || layer.node?.id !== args.layerID || !validId(layer.pageId)) return invalid('layer_unavailable', 'The read did not resolve the exact requested layer and page.')
  const capture = await operation.callTool(nativePreviewTool, { params: { pageId: layer.pageId, nodeIds: [args.layerID],
    format: 'png', contentsOnly: true, scale: 1, maxDimension: maxSide }, expectedRevision: read.revision }, context)
  check()
  if (capture?.ok !== true) return nativeFailure(capture, 'The exact layer preview could not be produced.')
  const p = capture.result
  if (capture.documentId !== target.documentId || capture.session !== target.session ||
      capture.revision !== read.revision || !isRecord(p) || p.documentId !== target.documentId ||
      p.session !== target.session || p.revision !== read.revision || p.pageId !== layer.pageId ||
      !Array.isArray(p.nodeIds) || p.nodeIds.length !== 1 || p.nodeIds[0] !== args.layerID ||
      p.target !== 'selection' || p.contentsOnly !== true || p.format !== previewFormat || p.mimeType !== 'image/png' ||
      p.backend !== 'cpu' || p.renderer !== 'product-cpu-export' || p.screenshot !== false ||
      p.requestedScale !== 1 || !Number.isFinite(p.scale) || p.scale <= 0 || p.scale > 1 ||
      !Number.isSafeInteger(p.width) || !Number.isSafeInteger(p.height) || p.width < 1 || p.height < 1 ||
      !Number.isSafeInteger(p.bytes) || p.bytes < 1) return invalid('invalid_preview_snapshot', 'The native image did not match the authorized layer snapshot.')
  if (p.width > maxSide || p.height > maxSide || p.width * p.height > maxPixels) return invalid('preview_limit', 'The full layer preview exceeds the local image dimension limit.')
  const valid = await validatedPng(p, crc32)
  check()
  if (valid === null) return invalid('preview_limit', 'The complete PNG cannot fit the local image response budget; no bytes were returned.')
  if (!valid) return invalid('invalid_preview_snapshot', 'The native PNG was incomplete or inconsistent; no bytes were returned.')
  return { ok: true, method: tool, documentId: target.documentId, session: target.session, revision: read.revision,
    result: { format: previewFormat, source: 'futureox-cpu-layer-preview', documentId: target.documentId,
      session: target.session, revision: read.revision, pageId: layer.pageId, nodeIds: [args.layerID],
      target: 'selection', mimeType: 'image/png', width: p.width, height: p.height, scale: p.scale,
      bytes: p.bytes, contentsOnly: true, renderer: p.renderer, backend: p.backend, screenshot: false,
      dataUrl: p.dataUrl, inlineImage: true } }
}
