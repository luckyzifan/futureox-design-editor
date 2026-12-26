import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { bearerAuthorized as authorized, loopbackAddressAllowed, loopbackHostAllowed } from './figma-shared.mjs'

const TOKEN_BYTES = 32
const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/
const MIME_TYPE_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}(?:\s*;\s*[a-z0-9!#$&^_.+-]+=[a-z0-9!#$&^_.+-]+)*$/i
export const ASSET_TTL_MS = 60 * 60 * 1000

export function validAssetMimeType(mimeType) {
  if (typeof mimeType !== 'string' || /\p{Cc}/u.test(mimeType)) return false
  const trimmed = mimeType.trim()
  return trimmed.length > 0 && trimmed.length <= 256 && MIME_TYPE_PATTERN.test(trimmed)
}

export function sanitizeAssetFilename(filename) {
  if (typeof filename !== 'string') return null
  const trimmed = filename.trim()
  if (!trimmed) return null
  const segments = trimmed.split(/[\\/]+/).filter(Boolean)
  const rawBase = segments.length ? segments[segments.length - 1] : ''
  const cleaned = rawBase
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/[;"'\\/]/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 200)
  if (!cleaned || cleaned === '.' || cleaned === '..') return null
  return cleaned
}

/** Loopback export bytes behind an unguessable id. Fetching still requires the desktop bearer. */
export class TemporaryAssetStore {
  constructor({ ttlMs = ASSET_TTL_MS, maxEntries = 64, maxBytes = 32 * 1024 * 1024 } = {}) {
    if (![ttlMs, maxEntries, maxBytes].every(value => Number.isSafeInteger(value) && value > 0) ||
        ttlMs > ASSET_TTL_MS || maxEntries > 64 || maxBytes > 32 * 1024 * 1024)
      throw new TypeError('Invalid temporary asset limits')
    this.ttlMs = ttlMs
    this.maxEntries = maxEntries
    this.maxBytes = maxBytes
    this.entries = new Map()
    this.bytes = 0
  }

  prune(now = Date.now()) {
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= now) this.delete(id)
    }
  }

  delete(id) {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    this.bytes -= entry.bytes.length
  }

  clear() {
    this.entries.clear()
    this.bytes = 0
  }

  publish({ bytes, mimeType, filename, protectedIds } = {}) {
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw Object.assign(new Error('Asset bytes are empty'), { code: 'artifact_unavailable' })
    if (bytes.length > this.maxBytes) throw Object.assign(new Error('Asset exceeds the export byte budget'), { code: 'artifact_unavailable' })
    if (!validAssetMimeType(mimeType)) throw Object.assign(new Error('Invalid asset MIME type'), { code: 'invalid_params' })
    const safeFilename = sanitizeAssetFilename(filename)
    if (!safeFilename) throw Object.assign(new Error('Asset filename must be a non-empty safe filename'), { code: 'invalid_params' })
    const safeMimeType = mimeType.trim()
    this.prune()
    const isProtected = id => protectedIds instanceof Set && protectedIds.has(id)
    const evictions = []
    let remaining = this.bytes
    for (const [id, entry] of this.entries) {
      if (this.entries.size - evictions.length < this.maxEntries && remaining + bytes.length <= this.maxBytes) break
      if (isProtected(id)) continue
      evictions.push(id)
      remaining -= entry.bytes.length
    }
    if (this.entries.size - evictions.length >= this.maxEntries || remaining + bytes.length > this.maxBytes) {
      throw Object.assign(new Error('Asset store is full'), { code: 'artifact_unavailable' })
    }
    const id = randomBytes(TOKEN_BYTES).toString('base64url')
    const expiresAt = Date.now() + this.ttlMs
    const snapshot = Buffer.from(bytes)
    for (const oldId of evictions) this.delete(oldId)
    this.entries.set(id, { bytes: snapshot, mimeType: safeMimeType, filename: safeFilename, expiresAt })
    this.bytes += bytes.length
    return { id, expiresAt }
  }

  read(id, now = Date.now()) {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) return null
    const entry = this.entries.get(id)
    if (!entry) return null
    if (entry.expiresAt <= now) {
      this.delete(id)
      return null
    }
    return entry
  }
}

export function assetIdFromPath(url) {
  const path = typeof url === 'string' ? url.split('?')[0] : ''
  const match = /^(?:\/mcp)?\/assets\/([A-Za-z0-9_-]{43})$/.exec(path)
  return match ? match[1] : null
}

export function curlForAsset(url, { requiresBearer = true } = {}) {
  // Only emit the exact loopback URL shape created by the two asset listeners.
  if (typeof url !== 'string' || !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}\/(?:mcp\/)?assets\/[A-Za-z0-9_-]{43}$/.test(url) ||
      !loopbackHostAllowed(url.slice('http://'.length).split('/')[0])) throw new TypeError('Invalid temporary asset URL')
  return requiresBearer
    ? `curl -fsSL -H "Authorization: Bearer $FUTUREOX_DESIGN_BRIDGE_TOKEN" -o asset.bin ${JSON.stringify(url)}`
    : `curl -fsSL -o asset.bin ${JSON.stringify(url)}`
}

/**
 * Stdio clients have no MCP HTTP port of their own. This listener is loopback-only
 * and requires the desktop bearer unless unauthenticated loopback is explicitly enabled.
 */
export function startTemporaryAssetServer({
  token, store, host = '127.0.0.1', allowUnauthenticatedLoopback = false, unref = false, terminalSignal,
} = {}) {
  if (host !== '127.0.0.1' && host !== '::1') throw new TypeError('Temporary asset URLs listen on loopback only')
  const hasToken = typeof token === 'string' && token.length > 0
  if (hasToken && token.length < 16) throw new TypeError('An ephemeral bridge token is required')
  if (!hasToken && !allowUnauthenticatedLoopback) throw new TypeError('An ephemeral bridge token is required')
  if (!(store instanceof TemporaryAssetStore)) throw new TypeError('Temporary asset server requires a store')
  let closing = false
  const onAbort = () => store.clear()
  if (terminalSignal?.aborted) store.clear()
  else terminalSignal?.addEventListener('abort', onAbort, { once: true })
  const urlHost = host === '::1' ? '[::1]' : host
  const server = http.createServer((request, response) => {
    const remote = request.socket.remoteAddress
    if (!loopbackAddressAllowed(remote)) {
      response.writeHead(403).end()
      return
    }
    if (!loopbackHostAllowed(request.headers.host)) {
      response.writeHead(403).end()
      return
    }
    const origin = request.headers.origin
    if (origin !== undefined && origin !== new URL(`http://${urlHost}:${request.socket.localPort}`).origin) {
      response.writeHead(403).end()
      return
    }
    const authHeader = request.headers.authorization
    const okAuth = allowUnauthenticatedLoopback
      ? (authHeader === undefined || (hasToken && authorized(authHeader, token)))
      : (hasToken && authorized(authHeader, token))
    if (!okAuth) {
      response.writeHead(401, { 'www-authenticate': 'Bearer' }).end()
      return
    }
    if (closing || terminalSignal?.aborted) {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'The desktop authorization has ended' } }))
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' }).end()
      return
    }
    const id = assetIdFromPath(request.url)
    const entry = id ? store.read(id) : null
    if (!entry) {
      response.writeHead(404).end()
      return
    }
    const safeFilename = sanitizeAssetFilename(entry.filename) ?? 'asset.bin'
    const safeMimeType = validAssetMimeType(entry.mimeType) ? entry.mimeType.trim() : 'application/octet-stream'
    response.writeHead(200, {
      'content-type': safeMimeType,
      'x-content-type-options': 'nosniff',
      'content-length': entry.bytes.length,
      'cache-control': 'private, no-store',
      'content-disposition': `attachment; filename="${safeFilename}"`,
    })
    response.end(request.method === 'HEAD' ? undefined : entry.bytes)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, () => {
      server.off('error', reject)
      if (unref) server.unref()
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      const urlHost = host === '::1' ? '[::1]' : host
      resolve({
        url: `http://${urlHost}:${port}`,
        requiresBearer: !allowUnauthenticatedLoopback,
        close: () => new Promise(done => {
          closing = true
          terminalSignal?.removeEventListener('abort', onAbort)
          store.clear()
          server.close(() => done())
          server.closeAllConnections?.()
        }),
      })
    })
  })
}
