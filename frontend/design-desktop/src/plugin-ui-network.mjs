import { lookup as systemLookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { record } from './security.mjs'

const MAX_BODY_BYTES = 1024 * 1024
const MAX_REDIRECTS = 5
const RUNTIME_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
const FORBIDDEN_REQ_HEADERS = new Set(['cookie', 'host', 'content-length', 'connection', 'transfer-encoding', 'upgrade'])

const restrictedV4 = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) restrictedV4.addSubnet(address, prefix, 'ipv4')
// Keep IPv6 rules in a separate BlockList: Node's BlockList maps IPv4 lookups
// into ::ffff:0:0/96 if IPv6 rules live in the same list.
const restrictedV6 = new BlockList()
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['::', 96], ['::ffff:0:0', 96], ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001::', 32], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) restrictedV6.addSubnet(address, prefix, 'ipv6')

const GENERIC_CC_SLDS = new Set([
  'co', 'com', 'org', 'net', 'edu', 'gov', 'ac', 'go', 'or', 'ne', 'mil', 'nic', 'sch', 'me',
  'plc', 'ltd', 'mod', 'nhs', 'police', 'id', 'gv', 'ad', 'ed', 'gr', 'lg', 'in', 're', 'hs',
  'ms', 'es', 'sc', 'kg', 'pe', 'nom', 'gob', 'int', 'info', 'biz', 'pro', 'web', 'art', 'blog',
  'ind', 'inf', 'jus', 'leg', 'med', 'mus', 'not', 'ntr', 'odo', 'ppg', 'psc', 'psi', 'qsl',
  'rec', 'slg', 'srv', 'tmp', 'trd', 'tur', 'tv', 'vet', 'zlg', 'gen', 'firm', 'res', 'asn',
  'conf', 'oz', 'geek', 'iwi', 'kiwi', 'maori', 'school', 'parliament', 'priv', 'tm', 'asso',
  'presse', 'gouv',
])

const SHARED_PUBLIC_SUFFIXES = new Set([
  'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app',
  'herokuapp.com', 'appspot.com', 'cloudfront.net', 'amazonaws.com', 's3.amazonaws.com',
  'azurewebsites.net', 'googleapis.com', 'storage.googleapis.com', 'firebaseapp.com',
  'web.app', 'r2.dev', 'fly.dev', 'onrender.com', 'railway.app', 'deno.dev', 'surge.sh',
  'githubusercontent.com', 'blogspot.com', 'wordpress.com', 'tumblr.com', 'eu.org',
  'uk.com', 'us.com', 'de.com', 'cn.com', 'co.com', 'jpn.com', 'kr.com', 'ru.com',
  'sa.com', 'se.com', 'za.com', 'br.com', 'gb.com', 'no.com', 'hu.com', 'uy.com',
  'gr.com', 'ar.com', 'qc.com',
])

const BLOCKED_HOSTNAMES = new Set([
  'localhost', 'metadata.google.internal', 'metadata.internal', 'instance-data',
])

export function isPublicSuffixHost(host) {
  const normalized = host.toLowerCase().replace(/\.$/, '')
  const labels = normalized.split('.').filter(Boolean)
  if (labels.length < 2) return true
  if (SHARED_PUBLIC_SUFFIXES.has(normalized)) return true
  if (labels.length === 2 && labels[1].length === 2 && GENERIC_CC_SLDS.has(labels[0])) return true
  return false
}

export function isRestrictedIp(address) {
  const family = isIP(address)
  if (family === 4) return restrictedV4.check(address, 'ipv4')
  if (family === 6) return restrictedV6.check(address, 'ipv6')
  return true
}

function denial() {
  return Object.assign(new Error('The plugin UI request is outside its network permissions'), { code: 'PLUGIN_NETWORK_DENIED' })
}

function normalizePathPrefix(pathname) {
  if (!pathname || pathname === '/') return null
  if (pathname.includes('\\') || pathname.includes('\0')) return undefined
  const parts = pathname.split('/')
  if (parts.some(part => part === '..' || part === '.')) return undefined
  const stripped = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
  return stripped || null
}

function parseAllowedPattern(domain) {
  const trimmed = domain.trim()
  if (!trimmed || trimmed === 'none' || trimmed === '*') return null
  const match = /^(?:https:\/\/)?(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::443)?(\/[^\s?#]*)?$/i.exec(trimmed)
  if (!match) return null
  const subdomains = Boolean(match[1])
  const host = match[2].toLowerCase()
  if (isIP(host) || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost')) return null
  if (subdomains && isPublicSuffixHost(host)) return null
  const pathPrefix = match[3] ? normalizePathPrefix(match[3]) : null
  if (pathPrefix === undefined) return null
  return { host, subdomains, pathPrefix }
}

export function allowedPatterns(domains) {
  if (domains === undefined) return []
  if (!Array.isArray(domains) || domains.length > 40 ||
      domains.some(domain => typeof domain !== 'string' || domain.length > 200)) throw denial()
  // Apply only the public HTTPS-origin (with optional path prefix) subset.
  // Broad public-suffix wildcards, local development, non-443 ports, other
  // schemes and an unrestricted wildcard never expand this policy.
  return domains.flatMap(domain => {
    const parsed = parseAllowedPattern(domain)
    return parsed ? [parsed] : []
  })
}

export function isPublicHttpsUrl(value) {
  let url
  if (value instanceof URL) url = value
  else if (typeof value === 'string') {
    try { url = new URL(value) } catch { return false }
  } else return false
  const bare = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      isIP(bare) || BLOCKED_HOSTNAMES.has(bare) || bare.endsWith('.localhost')) return false
  let decodedPath
  try { decodedPath = decodeURIComponent(url.pathname) } catch { return false }
  if (decodedPath.includes('\\') || decodedPath.includes('\0') || decodedPath.split('/').includes('..')) return false
  return true
}

function matchesPatterns(url, patterns) {
  if (!isPublicHttpsUrl(url)) return false
  const bare = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return patterns.some(({ host, subdomains, pathPrefix }) => {
    const hostOk = subdomains ? (bare !== host && bare.endsWith('.' + host)) : bare === host
    if (!hostOk) return false
    if (!pathPrefix) return true
    return url.pathname === pathPrefix || url.pathname.startsWith(pathPrefix + '/')
  })
}

function checkedRequest(input, patterns) {
  const { url: address, method, accept } = record(input, ['url', 'method', 'accept'])
  if (typeof address !== 'string' || address.length > 2000 || !['GET', 'HEAD'].includes(method) ||
      typeof accept !== 'string' || accept.length > 240 || /[\u0000-\u001f\u007f]/.test(accept)) throw denial()
  let url
  try { url = new URL(address) } catch { throw denial() }
  if (!matchesPatterns(url, patterns)) throw denial()
  url.hash = ''
  return { url, method, accept }
}

function targetAllowed(url, patterns, allowAnyPublicHost) {
  return allowAnyPublicHost ? isPublicHttpsUrl(url) : matchesPatterns(url, patterns)
}

function checkedRuntimeRequest(input, patterns, allowAnyPublicHost = false, maxBodyBytes = MAX_BODY_BYTES) {
  const body = record(input, ['grant', 'url', 'method', 'headers', 'body'])
  const address = body.url
  const method = typeof body.method === 'string' ? body.method.toUpperCase() : 'GET'
  if (typeof address !== 'string' || address.length > 2000 || !RUNTIME_METHODS.has(method)) throw denial()
  let url
  try { url = new URL(address) } catch { throw denial() }
  if (!targetAllowed(url, patterns, allowAnyPublicHost)) throw denial()
  url.hash = ''
  const headers = {}
  if (body.headers !== undefined && body.headers !== null) {
    if (typeof body.headers !== 'object' || Array.isArray(body.headers)) throw denial()
    for (const [rawKey, rawValue] of Object.entries(body.headers)) {
      if (Object.keys(headers).length >= 20) throw denial()
      const key = rawKey.toLowerCase()
      if (FORBIDDEN_REQ_HEADERS.has(key)) continue
      if (typeof rawValue !== 'string' || rawValue.length > 4000 || /[\u0000-\u001f\u007f]/.test(rawKey) || /[\u0000-\u001f\u007f]/.test(rawValue)) throw denial()
      headers[key] = rawValue
    }
  }
  let requestBody = null
  if (body.body !== undefined && body.body !== null) {
    if (typeof body.body !== 'string' || Buffer.byteLength(body.body, 'utf8') > maxBodyBytes) throw denial()
    if (method !== 'GET' && method !== 'HEAD') requestBody = body.body
  }
  return { url, method, headers, body: requestBody }
}

function untilAbort(promise, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

function oversizeResponse(maxBodyBytes) {
  return new Error(maxBodyBytes === MAX_BODY_BYTES
    ? 'The plugin UI response exceeded 1 MiB'
    : `The plugin UI response exceeded ${maxBodyBytes} bytes`)
}

function fetchPublicHttps(request, address, family, signal, open, { requireCors = true, allowRedirect = false, maxBodyBytes = MAX_BODY_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    const outgoingHeaders = requireCors
      ? { accept: request.accept, 'accept-encoding': 'identity', origin: 'null' }
      : { ...request.headers, 'accept-encoding': 'identity' }
    if (!requireCors && request.body != null) {
      outgoingHeaders['content-length'] = String(Buffer.byteLength(request.body, 'utf8'))
    }
    const outgoing = open(request.url, {
      method: request.method, agent: false, signal,
      servername: request.url.hostname,
      rejectUnauthorized: true, minVersion: 'TLSv1.2',
      family, autoSelectFamily: false,
      // Pin the connection to the already checked address. TLS still verifies
      // the manifest-approved hostname, even if DNS changes before connect.
      lookup: (_hostname, _options, done) => done(null, address, family),
      headers: outgoingHeaders,
    }, response => {
      response.on('error', reject)
      const status = response.statusCode ?? 0
      const cors = response.headers['access-control-allow-origin']
      const encoding = response.headers['content-encoding']
      const redirect = status >= 300 && status < 400
      if (redirect && allowRedirect) {
        const location = typeof response.headers.location === 'string' ? response.headers.location : ''
        response.destroy()
        resolve({ redirect: true, status, location })
        return
      }
      const publicResponse = !requireCors || cors === '*' || cors === 'null'
      if (status < 200 || status > 599 || redirect || !publicResponse || encoding && encoding !== 'identity' ||
          Number(response.headers['content-length']) > maxBodyBytes) {
        response.destroy()
        reject(new Error('The plugin UI response is unavailable under its network policy'))
        return
      }
      const chunks = []
      let bytes = 0
      response.on('data', chunk => {
        bytes += chunk.length
        if (bytes > maxBodyBytes) {
          response.destroy()
          reject(oversizeResponse(maxBodyBytes))
        } else chunks.push(chunk)
      })
      response.on('aborted', () => reject(new Error('The plugin UI response was interrupted')))
      response.on('end', () => {
        const headers = Object.fromEntries(['content-type', 'cache-control', 'etag'].flatMap(key =>
          typeof response.headers[key] === 'string' ? [[key, response.headers[key]]] : []))
        resolve({ redirect: false, status, headers, url: request.url.href, base64: Buffer.concat(chunks).toString('base64') })
      })
    })
    outgoing.on('error', reject)
    outgoing.on('upgrade', (_response, socket) => { socket.destroy(); reject(denial()) })
    if (!requireCors && request.body != null) outgoing.write(request.body)
    outgoing.end()
  })
}

export function createPluginUiNetwork(domains, { lookup = systemLookup, request = httpsRequest } = {}) {
  const patterns = allowedPatterns(domains)
  const owner = new AbortController()
  let used = 0
  let pending = 0
  return {
    close() { owner.abort() },
    async fetch(input) {
      if (owner.signal.aborted || pending >= 4 || used >= 32) throw denial()
      used += 1
      const checked = checkedRequest(input, patterns)
      pending += 1
      try {
        const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(5000)])
        const addresses = await untilAbort(lookup(checked.url.hostname, { family: 4, all: true }), signal)
        if (!addresses.length || addresses.some(({ address, family }) => family !== 4 || isIP(address) !== 4 || isRestrictedIp(address))) throw denial()
        signal.throwIfAborted()
        const result = await fetchPublicHttps(checked, addresses[0].address, 4, signal, request, { requireCors: true, allowRedirect: false })
        return { status: result.status, headers: result.headers, url: result.url, base64: result.base64 }
      } finally { pending -= 1 }
    },
  }
}

export function createPluginRuntimeNetwork({
  lookup = systemLookup,
  request = httpsRequest,
  maxBodyBytes = MAX_BODY_BYTES,
  timeoutMs = 8000,
  allowAnyPublicHost = false,
  maxRedirects = MAX_REDIRECTS,
} = {}) {
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1 ||
      !Number.isFinite(timeoutMs) || timeoutMs <= 0 ||
      !Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > MAX_REDIRECTS) {
    throw new TypeError('Invalid plugin network policy')
  }
  const allowAny = allowAnyPublicHost === true
  let pending = 0
  return {
    async fetch(input, domains) {
      if (pending >= 8) throw denial()
      const patterns = allowAny ? [] : allowedPatterns(domains)
      const initial = checkedRuntimeRequest(input, patterns, allowAny, maxBodyBytes)
      pending += 1
      try {
        const signal = AbortSignal.timeout(timeoutMs)
        let current = initial
        for (let hop = 0; hop <= maxRedirects; hop++) {
          const addresses = await untilAbort(lookup(current.url.hostname, { all: true }), signal)
          if (!addresses.length || addresses.some(({ address, family }) => (family !== 4 && family !== 6) || isIP(address) !== family || isRestrictedIp(address))) {
            throw denial()
          }
          const picked = addresses.find(a => a.family === 4) ?? addresses[0]
          signal.throwIfAborted()
          const result = await untilAbort(fetchPublicHttps(current, picked.address, picked.family, signal, request, {
            requireCors: false,
            allowRedirect: true,
            maxBodyBytes,
          }), signal)
          if (!result.redirect) {
            return { status: result.status, headers: result.headers, url: result.url, base64: result.base64 }
          }
          if (hop === maxRedirects || !result.location) throw denial()
          let nextUrl
          try { nextUrl = new URL(result.location, current.url) } catch { throw denial() }
          nextUrl.hash = ''
          if (!targetAllowed(nextUrl, patterns, allowAny)) throw denial()
          const nextHeaders = { ...current.headers }
          if (nextUrl.origin !== current.url.origin) {
            delete nextHeaders.authorization
            delete nextHeaders['proxy-authorization']
          }
          const dropBody = result.status === 303 || ((result.status === 301 || result.status === 302) && current.method === 'POST')
          if (dropBody) delete nextHeaders['content-type']
          current = {
            url: nextUrl,
            method: dropBody ? 'GET' : current.method,
            headers: nextHeaders,
            body: dropBody ? null : current.body,
          }
        }
        throw denial()
      } finally { pending -= 1 }
    },
  }
}
