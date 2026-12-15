import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { bearerAuthorized as authorized, loopbackAddressAllowed, loopbackHostAllowed } from './figma-shared.mjs'

const TOKEN_BYTES = 32
const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/
export const ASSET_TTL_MS = 60 * 60 * 1000

/** Loopback export bytes behind an unguessable id. Fetching still requires the desktop bearer. */
export class TemporaryAssetStore {
  constructor({ ttlMs = ASSET_TTL_MS, maxEntries = 64, maxBytes = 32 * 1024 * 1024 } = {}) {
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
    this.prune()
    const isProtected = id => protectedIds instanceof Set && protectedIds.has(id)
    for (const id of [...this.entries.keys()]) {
      if (this.entries.size < this.maxEntries && this.bytes + bytes.length <= this.maxBytes) break
      if (isProtected(id)) continue
      this.delete(id)
    }
    if (this.entries.size >= this.maxEntries || this.bytes + bytes.length > this.maxBytes) {
      throw Object.assign(new Error('Asset store is full'), { code: 'artifact_unavailable' })
    }
    const id = randomBytes(TOKEN_BYTES).toString('base64url')
    const expiresAt = Date.now() + this.ttlMs
    this.entries.set(id, { bytes, mimeType, filename, expiresAt })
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
    response.writeHead(200, {
      'content-type': entry.mimeType,
      'content-length': entry.bytes.length,
      'cache-control': 'private, no-store',
      'content-disposition': `attachment; filename="${entry.filename.replace(/["\r\n]/g, '')}"`,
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
