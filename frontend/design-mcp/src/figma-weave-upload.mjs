/** Local ticket for the Figma-shaped name weave_upload_asset.
 *
 * The connected Figma tool returns a hosted submit URL. This module does not
 * call that service and does not store a design document. It keeps one media
 * file in process memory, on loopback, until the ticket expires. */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export const WEAVE_UPLOAD_TTL_MS = 10 * 60 * 1000
export const WEAVE_UPLOAD_MAX_BYTES = 8 * 1024 * 1024
export const WEAVE_UPLOAD_MAX_BODY = WEAVE_UPLOAD_MAX_BYTES + 64 * 1024
const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/
const DESIGN_EXTENSION = /\.(?:fd|fig|sketch|psd|psb|ai|pdf|svg|svgz|xd|afdesign|zip|fxdk|futureox)$/i
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const VIDEO_BRANDS = new Set(['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'mp71', 'dash', 'm4v ', 'msnv'])
const RECEIPT_NOTE = 'Local loopback media receipt. This is not a Figma Weave asset, it was not sent off this machine, and weave_run_tool does not accept it. Fetch the bytes with Authorization: Bearer and the desktop bridge token before expiresAt.'

const fail = (status, code, message) => ({ status, body: { ok: false, error: { code, message } } })

function fileBase(filename) {
  const text = typeof filename === 'string' ? filename : ''
  const slash = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  return text.slice(slash + 1).slice(0, 180)
}

function safeFilename(filename) {
  const cleaned = fileBase(filename).replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '').slice(0, 80)
  return cleaned || 'upload'
}

function tokenMatches(expected, presented) {
  if (typeof expected !== 'string' || typeof presented !== 'string') return false
  const left = Buffer.from(expected)
  const right = Buffer.from(presented)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function loopbackHttpBase(base) {
  if (typeof base !== 'string' || !base) return null
  let url
  try { url = new URL(base) } catch { return null }
  const host = url.hostname
  if (url.protocol !== 'http:' || url.username || url.password) return null
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') return null
  return url.origin
}

export function weaveUploadIdFromPath(url) {
  const path = typeof url === 'string' ? url.split('?')[0] : ''
  const match = /^\/weave-upload\/([A-Za-z0-9_-]{43})$/.exec(path)
  return match ? match[1] : null
}

export function curlForWeaveUpload(submitUrl, token) {
  return `curl -f -F "file=@/path/to/file" -H ${JSON.stringify(`X-Weave-Upload-Token: ${token}`)} -H "Authorization: Bearer $FUTUREOX_DESIGN_BRIDGE_TOKEN" ${JSON.stringify(submitUrl)}`
}

function designContainer(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) && bytes[3] === 0x04) return true
  if (bytes.length >= 4 && (bytes[2] === 0x05 || bytes[2] === 0x07) && bytes[0] === 0x50 && bytes[1] === 0x4b) return true
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === '8BPS') return true
  if (bytes.length >= 5 && bytes.toString('ascii', 0, 5) === '%PDF-') return true
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'FXDK') return true
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'FXE1') return true
  if (bytes.length >= 8) {
    const head = bytes.toString('ascii', 0, 8)
    if (head === 'FXSCENE1' || head === 'FXSCENE2' || head === 'FXSCENE3' || head === 'FXSCENE4' || head === 'FXMAP001' || head === 'FXTHMB01') return true
  }
  const text = bytes.subarray(0, Math.min(bytes.length, 512)).toString('utf8').trimStart().toLowerCase()
  return text.startsWith('<svg') || (text.startsWith('<?xml') && text.includes('<svg'))
}

function bmffBrands(bytes) {
  if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') return null
  const size = bytes.readUInt32BE(0)
  const brands = [bytes.toString('latin1', 8, 12).toLowerCase()]
  const end = Number.isInteger(size) && size >= 16 && size <= bytes.length ? size : Math.min(bytes.length, 64)
  for (let offset = 16; offset + 4 <= end; offset += 4) brands.push(bytes.toString('latin1', offset, offset + 4).toLowerCase())
  return brands
}

function isMp3(bytes) {
  if (bytes.length >= 3 && bytes.toString('ascii', 0, 3) === 'ID3') return true
  if (bytes.length < 4 || bytes[0] !== 0xff || (bytes[1] & 0xe0) !== 0xe0) return false
  const version = (bytes[1] >> 3) & 0x03
  const layer = (bytes[1] >> 1) & 0x03
  return version !== 1 && layer !== 0
}

function isObj(bytes) {
  const sample = bytes.subarray(0, Math.min(bytes.length, 64 * 1024))
  if (sample.includes(0)) return false
  const text = sample.toString('utf8')
  let vertices = false
  let faces = false
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (/^v\s+[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s+[+-]?(?:\d+\.?\d*|\.\d+)/.test(trimmed)) vertices = true
    else if (/^f\s+\d/.test(trimmed)) faces = true
    if (vertices && faces) return true
  }
  return false
}

function mediaTypeOf(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG)) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') return 'audio/wav'
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg'
  if (isMp3(bytes)) return 'audio/mpeg'
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
    && bytes.subarray(0, Math.min(bytes.length, 4096)).includes(Buffer.from('webm'))) return 'video/webm'
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'glTF') return 'model/gltf-binary'
  if (bytes.length >= 18 && bytes.toString('ascii', 0, 18) === 'Kaydara FBX Binary') return 'model/fbx'
  if (bytes.length >= 5 && bytes.toString('ascii', 0, 5) === '; FBX') return 'model/fbx'
  if (bytes.length >= 4 && (bytes.subarray(0, 4).toString('ascii') === 'ply\n' || bytes.subarray(0, 5).toString('ascii') === 'ply\r\n')) return 'model/ply'
  const brands = bmffBrands(bytes)
  if (brands) {
    if (brands.some(brand => brand.trim() === 'avif')) return null
    if (brands.some(brand => ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'].includes(brand.trim()))) return 'image/heic'
    if (brands.some(brand => brand === 'qt  ')) return 'video/quicktime'
    if (brands.some(brand => brand === 'm4a ')) return 'audio/mp4'
    if (brands.some(brand => VIDEO_BRANDS.has(brand))) return 'video/mp4'
    return null
  }
  if (isObj(bytes)) return 'model/obj'
  return null
}

export function classifyWeaveMedia(bytes, filename = '') {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { error: 'unsupported_media', message: 'The file is empty. Nothing was stored.' }
  if (bytes.length > WEAVE_UPLOAD_MAX_BYTES) return { error: 'upload_too_large', message: 'The file exceeds the 8 MiB local ticket limit. Nothing was stored.' }
  const base = fileBase(filename)
  if (DESIGN_EXTENSION.test(base)) return { error: 'design_document_rejected', message: `The filename uses a design-document extension. Those bytes were not stored and were not sent anywhere.` }
  if (designContainer(bytes)) return { error: 'design_document_rejected', message: 'This file is a design document or a container used for one. It was not stored and was not sent anywhere.' }
  const mediaType = mediaTypeOf(bytes)
  if (!mediaType) return { error: 'unsupported_media', message: 'The file is not a PNG, JPEG, WebP, HEIC, MP4, MOV, WebM, MP3, WAV, OGG, GLB, OBJ, FBX, or PLY. Nothing was stored.' }
  return { mediaType, filename: safeFilename(base), bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

function dispositionParam(header, key) {
  const quoted = new RegExp(`(?:^|;)\\s*${key}\\s*=\\s*"([^"]*)"`, 'i').exec(header)
  if (quoted) return quoted[1]
  const plain = new RegExp(`(?:^|;)\\s*${key}\\s*=\\s*([^;\\s]+)`, 'i').exec(header)
  return plain ? plain[1] : undefined
}

export function extractMultipartFile(body, contentType) {
  if (!Buffer.isBuffer(body) || body.length === 0) return { error: 'invalid_multipart', message: 'The upload body is empty.' }
  const header = typeof contentType === 'string' ? contentType : ''
  if (!/^multipart\/form-data\b/i.test(header)) return { error: 'invalid_multipart', message: 'POST multipart/form-data with one file field.' }
  const marked = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(header)
  if (!marked) return { error: 'invalid_multipart', message: 'The multipart body has no boundary.' }
  const boundary = (marked[1] ?? marked[2]).trim()
  if (boundary.length < 1 || boundary.length > 70) return { error: 'invalid_multipart', message: 'The multipart boundary is invalid.' }
  const delimiter = Buffer.from(`--${boundary}`)
  const positions = []
  for (let from = 0; from <= body.length;) {
    const at = body.indexOf(delimiter, from)
    if (at < 0) break
    positions.push(at)
    from = at + delimiter.length
  }
  if (positions.length < 2) return { error: 'invalid_multipart', message: 'The multipart body is incomplete.' }
  let file = null
  for (let index = 0; index < positions.length - 1; index += 1) {
    let start = positions[index] + delimiter.length
    if (body[start] === 45 && body[start + 1] === 45) break
    if (body[start] === 13 && body[start + 1] === 10) start += 2
    else if (body[start] === 10) start += 1
    let end = positions[index + 1]
    if (end >= start + 2 && body[end - 2] === 13 && body[end - 1] === 10) end -= 2
    else if (end >= start + 1 && body[end - 1] === 10) end -= 1
    const part = body.subarray(start, end)
    const split = part.indexOf('\r\n\r\n')
    const cut = split >= 0 ? split : part.indexOf('\n\n')
    const width = split >= 0 ? 4 : 2
    if (cut < 0) return { error: 'invalid_multipart', message: 'A multipart part is missing its header.' }
    const disposition = part.subarray(0, cut).toString('latin1').split(/\r?\n/).find(line => /^content-disposition:/i.test(line)) ?? ''
    if (dispositionParam(disposition, 'name') !== 'file') continue
    if (file) return { error: 'multiple_files', message: 'Send one file field.' }
    file = { filename: dispositionParam(disposition, 'filename') ?? 'upload', bytes: Buffer.from(part.subarray(cut + width)) }
  }
  if (!file) return { error: 'file_required', message: 'The multipart body needs a file field.' }
  return { file }
}

export class LocalMediaUploadStore {
  constructor({
    ttlMs = WEAVE_UPLOAD_TTL_MS,
    maxTickets = 32,
    maxAssets = 8,
    maxBytes = 32 * 1024 * 1024,
    now = Date.now,
  } = {}) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1) throw new TypeError('Upload ticket TTL is invalid')
    this.ttlMs = ttlMs
    this.maxTickets = maxTickets
    this.maxAssets = maxAssets
    this.maxBytes = maxBytes
    this.now = now
    this.tickets = new Map()
    this.assets = new Map()
    this.bytes = 0
  }

  prune() {
    const now = this.now()
    for (const [id, ticket] of this.tickets) if (ticket.expiresAt <= now) this.tickets.delete(id)
    for (const [id, entry] of this.assets) {
      if (entry.expiresAt <= now) {
        this.bytes -= entry.bytes.length
        this.assets.delete(id)
      }
    }
  }

  stats() {
    this.prune()
    let openTickets = 0
    for (const ticket of this.tickets.values()) if (!ticket.consumed) openTickets += 1
    return { tickets: this.tickets.size, openTickets, assets: this.assets.size, bytes: this.bytes }
  }

  issue({ recipeId = null } = {}) {
    this.prune()
    let openTickets = 0
    for (const ticket of this.tickets.values()) if (!ticket.consumed) openTickets += 1
    if (openTickets >= this.maxTickets) {
      throw Object.assign(new Error('Too many unused upload tickets are waiting. Finish one or let it expire before asking for another.'), { code: 'upload_ticket_unavailable' })
    }
    const id = randomBytes(32).toString('base64url')
    const token = randomBytes(32).toString('base64url')
    const expiresAt = this.now() + this.ttlMs
    this.tickets.set(id, { token, expiresAt, recipeId, consumed: false })
    return { id, token, expiresAt }
  }

  accept({ id, token, filename, bytes }) {
    this.prune()
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) return fail(404, 'upload_ticket_unknown', 'The upload ticket is unknown or expired. Call weave_upload_asset again.')
    const ticket = this.tickets.get(id)
    if (!ticket) return fail(404, 'upload_ticket_unknown', 'The upload ticket is unknown or expired. Call weave_upload_asset again.')
    const presented = Array.isArray(token) ? undefined : token
    if (!tokenMatches(ticket.token, presented)) return fail(401, 'upload_token_rejected', 'The X-Weave-Upload-Token header does not match this ticket. Nothing was stored.')
    if (ticket.consumed) return fail(409, 'upload_ticket_used', 'This upload ticket was already used. Call weave_upload_asset again.')
    const classified = classifyWeaveMedia(bytes, filename)
    if (classified.error) return fail(classified.error === 'upload_too_large' ? 413 : 415, classified.error, classified.message)
    if (this.assets.size >= this.maxAssets || this.bytes + classified.bytes.length > this.maxBytes) {
      return fail(507, 'upload_store_full', 'The local media store is full. Nothing was stored. Wait for a receipt to expire.')
    }
    const assetId = randomBytes(32).toString('base64url')
    const expiresAt = this.now() + this.ttlMs
    ticket.consumed = true
    this.assets.set(assetId, {
      bytes: classified.bytes, mimeType: classified.mediaType, filename: classified.filename,
      expiresAt, sha256: classified.sha256, recipeId: ticket.recipeId,
    })
    this.bytes += classified.bytes.length
    return {
      status: 200,
      body: {
        ok: true,
        result: {
          schema: 'futureox.local-media.v1',
          id: assetId,
          mediaType: classified.mediaType,
          byteLength: classified.bytes.length,
          sha256: classified.sha256,
          filename: classified.filename,
          expiresAt: new Date(expiresAt).toISOString(),
          recipeId: ticket.recipeId,
          hosted: false,
          weave: false,
          note: RECEIPT_NOTE,
        },
      },
    }
  }

  readAsset(id) {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) return null
    const entry = this.assets.get(id)
    if (!entry) return null
    if (entry.expiresAt <= this.now()) {
      this.bytes -= entry.bytes.length
      this.assets.delete(id)
      return null
    }
    return entry
  }
}

function sendJson(response, status, body, extra = {}) {
  if (response.writableEnded) return
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'private, no-store',
    ...extra,
  })
  response.end(payload)
}

function readLimited(request, maxBytes) {
  return new Promise(resolve => {
    let settled = false
    const finish = value => { if (!settled) { settled = true; resolve(value) } }
    const length = Number(request.headers['content-length'])
    if (Number.isFinite(length) && length > maxBytes) {
      finish({ error: 'too_large' })
      request.resume()
      return
    }
    const chunks = []
    let total = 0
    request.on('data', chunk => {
      if (settled) return
      total += chunk.length
      if (total > maxBytes) {
        chunks.length = 0
        finish({ error: 'too_large' })
        request.resume()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => finish(settled ? undefined : { bytes: Buffer.concat(chunks) }))
    request.on('error', () => finish({ error: 'read_failed' }))
    request.on('aborted', () => finish({ error: 'read_failed' }))
  })
}

export async function handleWeaveUpload(request, response, uploads, { assetBase } = {}) {
  const id = weaveUploadIdFromPath(request.url)
  if (!id || !(uploads instanceof LocalMediaUploadStore)) {
    sendJson(response, 404, { ok: false, error: { code: 'upload_ticket_unknown', message: 'The upload ticket is unknown or expired. Call weave_upload_asset again.' } })
    return
  }
  if (request.method !== 'POST') {
    sendJson(response, 405, { ok: false, error: { code: 'method_not_allowed', message: 'POST one multipart/form-data body with a file field.' } }, { allow: 'POST' })
    return
  }
  let body
  try { body = await readLimited(request, WEAVE_UPLOAD_MAX_BODY) }
  catch {
    sendJson(response, 400, { ok: false, error: { code: 'invalid_multipart', message: 'The upload body could not be read. Nothing was stored.' } })
    return
  }
  if (!body || body.error === 'too_large') {
    sendJson(response, 413, { ok: false, error: { code: 'upload_too_large', message: 'The upload exceeds the 8 MiB local ticket limit. Nothing was stored.' } })
    request.destroy()
    return
  }
  if (body.error) {
    sendJson(response, 400, { ok: false, error: { code: 'invalid_multipart', message: 'The upload body could not be read. Nothing was stored.' } })
    return
  }
  const contentType = request.headers['content-type']
  const extracted = extractMultipartFile(body.bytes, Array.isArray(contentType) ? '' : contentType)
  if (extracted.error) {
    sendJson(response, 400, { ok: false, error: { code: extracted.error, message: extracted.message } })
    return
  }
  const outcome = uploads.accept({
    id, token: request.headers['x-weave-upload-token'], filename: extracted.file.filename, bytes: extracted.file.bytes,
  })
  if (outcome.status === 200) {
    const base = loopbackHttpBase(typeof assetBase === 'function' ? assetBase() : assetBase)
    if (base) outcome.body.result.url = `${base}/assets/${outcome.body.result.id}`
  }
  sendJson(response, outcome.status, outcome.body)
}
