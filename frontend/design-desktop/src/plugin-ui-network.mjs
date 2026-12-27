import { lookup as systemLookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { record } from './security.mjs'

const MAX_BODY_BYTES = 1024 * 1024
const MAX_RUNTIME_BODY_BYTES = 16 * 1024 * 1024
const MAX_REDIRECTS = 5
const RUNTIME_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
const FORBIDDEN_REQ_HEADERS = new Set(['cookie', 'host', 'content-length', 'connection', 'transfer-encoding', 'upgrade'])

const restrictedV4 = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) restrictedV4.addSubnet(address, prefix, 'ipv4')
// Transparent TUN/egress proxies (e.g. Clash/mihomo/sing-box/cloud-box fake-IP
// DNS) synthesize IPv4 answers in RFC 2544 (198.18.0.0/15) for allowlisted
// public HTTPS hostnames. Keep 198.18.0.0/15 in restrictedV4 so isRestrictedIp
// remains accurate, and admit it ONLY after allowlist + public-hostname checks
// alongside strict TLS 1.2+ certificate verification against the SNI hostname (#4938).
const transparentProxyFakeIpV4 = new BlockList()
transparentProxyFakeIpV4.addSubnet('198.18.0.0', 15, 'ipv4')
// Keep IPv6 rules in a separate BlockList: Node's BlockList maps IPv4 lookups
// into ::ffff:0:0/96 if IPv6 rules live in the same list.
const restrictedV6 = new BlockList()
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['::', 96], ['::ffff:0:0', 96], ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001::', 32], ['2001:2::', 48], ['2001:20::', 28], // benchmarking and ORCHIDv2
  ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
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
  'localhost', 'metadata.google.internal', 'metadata.goog', 'metadata.internal', 'instance-data',
])

function normalizeHostname(rawHostname) {
  return String(rawHostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
}

function checkedUrlHostname(url) {
  const raw = String(url?.hostname || '').toLowerCase()
  if (!raw || raw.includes('*') || raw.endsWith('.')) return null
  const bare = normalizeHostname(raw)
  return bare || null
}

export function isPublicSuffixHost(host) {
  const normalized = normalizeHostname(host)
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

export function isTransparentProxyFakeIp(address) {
  return isIP(address) === 4 && transparentProxyFakeIpV4.check(address, 'ipv4')
}

function isAllowedResolvedAddress(address, family) {
  if (isIP(address) !== family) return false
  return !isRestrictedIp(address) || (family === 4 && isTransparentProxyFakeIp(address))
}

function denial() {
  return Object.assign(new Error('The plugin UI request is outside its network permissions'), { code: 'PLUGIN_NETWORK_DENIED' })
}

function wildcardDenial() {
  return Object.assign(
    new Error('The plugin UI request is outside its network permissions: wildcard allowedDomains ["*"] is not supported by the local host policy'),
    { code: 'PLUGIN_NETWORK_DENIED', reason: 'wildcard-unsupported' },
  )
}

export function hasWildcardAllowedDomain(domains) {
  return Array.isArray(domains) && domains.length <= 40 &&
    domains.some(domain => typeof domain === 'string' && domain.trim() === '*')
}

function safeUrlPath(pathname) {
  let decoded
  try { decoded = decodeURIComponent(pathname) } catch { return false }
  return !/[\\\p{Cc}]/u.test(decoded) && !decoded.split('/').some(part => part === '..' || part === '.')
}

function normalizePathPrefix(pathname) {
  if (!pathname || pathname === '/') return null
  if (!safeUrlPath(pathname)) return undefined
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
  if (host.length > 253 || host.split('.').some(part => !part || part.length > 63 || part.startsWith('-') || part.endsWith('-'))) return null
  let canonicalHost
  try { canonicalHost = new URL('https://' + host).hostname } catch { return null }
  if (canonicalHost !== host || isIP(canonicalHost) || isIP(host) || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost')) return null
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

// Validate declarations before storing them. The compatibility '*' marker is
// not itself a network grant. Fetch and navigation still apply separate rules.
export function validManifestDomain(value) {
  if (typeof value !== 'string' || !value || value.length > 200 || /[\s\p{Cc}\p{Bidi_Control}\\?#]/u.test(value)) return false
  if (value === 'none' || value === '*') return true
  if (/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?(?:\/.*)?$/i.test(value)) {
    const rule = parseNavigationRule(value)
    const path = value.slice(value.indexOf('://') + 3).replace(/^[^/]*/, '')
    return Boolean(rule?.loopback && rule.port !== '0' && normalizePathPrefix(path) !== undefined)
  }
  const rule = parseAllowedPattern(value)
  if (!rule || rule.host.length > 253 || rule.host.split('.').some(part => part.length > 63 || part.startsWith('-') || part.endsWith('-'))) return false
  try { return new URL('https://' + rule.host).hostname === rule.host } catch { return false }
}

function parseNavigationRule(domain) {
  const trimmed = domain.trim()
  if (!trimmed || trimmed === 'none' || trimmed === '*') return null
  let wildcard = false
  let normalized = trimmed
  const schemeWildcard = /^(https?):\/\/\*\.(.+)$/i.exec(trimmed)
  if (schemeWildcard) {
    if (schemeWildcard[1].toLowerCase() !== 'https') return null
    wildcard = true
    normalized = `https://${schemeWildcard[2]}`
  } else if (trimmed.startsWith('*.')) {
    wildcard = true
    normalized = `https://${trimmed.slice(2)}`
  } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    normalized = `https://${trimmed}`
  }
  let url
  try { url = new URL(normalized) } catch { return null }
  if (url.username || url.password || url.search || url.hash || url.port === '0') return null
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = checkedUrlHostname(url)
  if (!host) return null
  const loopback = host === 'localhost' || host === '127.0.0.1'
  if (loopback) {
    const authority = normalized.slice(normalized.indexOf('://') + 3).split('/', 1)[0]
    const rawHost = authority.split(':', 1)[0].toLowerCase()
    if (rawHost !== 'localhost' && rawHost !== '127.0.0.1') return null
  }
  const port = url.port || (url.protocol === 'https:' ? '443' : '80')
  if (!loopback) {
    if (url.protocol !== 'https:' || port !== '443') return null
    if (isIP(host) || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost')) return null
  }
  if (wildcard && (loopback || isIP(host) || isPublicSuffixHost(host))) return null
  const pathPrefix = normalizePathPrefix(url.pathname)
  if (pathPrefix === undefined) return null
  return { protocol: url.protocol, host, port, loopback, wildcard, pathPrefix }
}

/**
 * Host-owned main-frame navigation policy for a plugin UI window. Explicit
 * manifest grants allow public HTTPS origins (optional path prefix) and exact
 * loopback origins. A wildcard grant never authorizes arbitrary public
 * navigation; it only permits an explicit-port localhost/127.0.0.1 hosted UI
 * server such as Figma's official drag-and-drop-hosted sample.
 */
export function createPluginUiNavigationPolicy(domains) {
  let wildcard = false
  const rules = []
  if (domains !== undefined) {
    if (!Array.isArray(domains) || domains.length > 40 ||
        domains.some(domain => typeof domain !== 'string' || domain.length > 200)) throw denial()
    for (const domain of domains) {
      if (domain.trim() === '*') {
        wildcard = true
        continue
      }
      const rule = parseNavigationRule(domain)
      if (rule) rules.push(rule)
    }
  }
  function parseUrl(input) {
    let url
    try { url = input instanceof URL ? new URL(input.href) : new URL(String(input)) } catch { return null }
    if (url.username || url.password || url.port === '0' || !safeUrlPath(url.pathname)) return null
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    const host = checkedUrlHostname(url)
    if (!host) return null
    const loopback = host === 'localhost' || host === '127.0.0.1'
    if (!loopback) {
      if (url.protocol !== 'https:' || url.port) return null
      if (isIP(host) || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost')) return null
    }
    return { url, host, loopback, port: url.port || (url.protocol === 'https:' ? '443' : '80') }
  }
  function matchesPath(prefix, pathname) {
    if (!prefix) return true
    return pathname === prefix || pathname.startsWith(prefix + '/')
  }
  return {
    allows(input) {
      const parsed = parseUrl(input)
      if (!parsed) return false
      if (parsed.loopback) {
        if (rules.some(rule => rule.loopback && rule.protocol === parsed.url.protocol &&
            rule.host === parsed.host && rule.port === parsed.port && matchesPath(rule.pathPrefix, parsed.url.pathname))) return true
        return wildcard && parsed.url.port.length > 0
      }
      const host = parsed.host
      return rules.some(rule => {
        if (rule.loopback || rule.protocol !== parsed.url.protocol || rule.port !== parsed.port) return false
        const hostOk = rule.wildcard
          ? host !== rule.host && host.endsWith('.' + rule.host)
          : host === rule.host
        return hostOk && matchesPath(rule.pathPrefix, parsed.url.pathname)
      })
    },
  }
}

export function isPublicHttpsUrl(value) {
  let url
  if (value instanceof URL) url = value
  else if (typeof value === 'string') {
    try { url = new URL(value) } catch { return false }
  } else return false
  const bare = checkedUrlHostname(url)
  if (!bare || url.protocol !== 'https:' || url.username || url.password || url.port ||
      isIP(bare) || BLOCKED_HOSTNAMES.has(bare) || bare.endsWith('.localhost')) return false
  return safeUrlPath(url.pathname)
}

function matchesPatterns(url, patterns) {
  if (!isPublicHttpsUrl(url)) return false
  const bare = checkedUrlHostname(url)
  if (!bare) return false
  return patterns.some(({ host, subdomains, pathPrefix }) => {
    const hostOk = subdomains ? (bare !== host && bare.endsWith('.' + host)) : bare === host
    if (!hostOk) return false
    if (!pathPrefix) return true
    return url.pathname === pathPrefix || url.pathname.startsWith(pathPrefix + '/')
  })
}

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const FORBIDDEN_UI_HEADERS = new Set([...FORBIDDEN_REQ_HEADERS, 'origin', 'referer'])
const MAX_USER_HEADERS = 20
// Host-controlled defaults added after caller validation: accept, accept-encoding, origin, content-length.
const MAX_OUTGOING_HEADERS = MAX_USER_HEADERS + 4

const INVALID_HEADER_VALUE = /[\u0000-\u001f\u007f]|[^\u0000-\u00ff]/

function checkedRequestHeaders(rawHeaders, accept) {
  const headers = Object.create(null)
  let userHeaderCount = 0
  if (rawHeaders !== undefined && rawHeaders !== null) {
    if (typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) throw denial()
    for (const [rawKey, rawValue] of Object.entries(rawHeaders)) {
      if (userHeaderCount >= MAX_USER_HEADERS) throw denial()
      const key = rawKey.toLowerCase()
      if (!HEADER_NAME.test(rawKey) || FORBIDDEN_UI_HEADERS.has(key) || Object.hasOwn(headers, key) ||
          ['__proto__', 'constructor', 'prototype'].includes(key)) throw denial()
      if (typeof rawValue !== 'string' || rawValue.length > 4000 || INVALID_HEADER_VALUE.test(rawValue)) throw denial()
      headers[key] = rawValue
      userHeaderCount += 1
    }
  }
  const normalizedAccept = headers.accept ?? accept ?? '*/*'
  if (typeof normalizedAccept !== 'string' || normalizedAccept.length > 240 || INVALID_HEADER_VALUE.test(normalizedAccept)) throw denial()
  headers.accept = normalizedAccept
  return headers
}

function resolveRedirectTarget(location, currentUrl, patterns, { hasWildcard = false } = {}) {
  if (typeof location !== 'string' || !location || location.length > 2000 || /\p{Cc}/u.test(location)) {
    throw denial()
  }
  let target
  try { target = new URL(location, currentUrl) } catch { throw denial() }
  target.hash = ''
  if (target.href.length > 2000) throw denial()
  if (!matchesPatterns(target, patterns)) {
    throw hasWildcard && isPublicHttpsUrl(target) ? wildcardDenial() : denial()
  }
  return target
}

function checkedUiRequest(input, patterns, maxBodyBytes = MAX_BODY_BYTES, { hasWildcard = false } = {}) {
  const body = record(input, ['url', 'method', 'accept', 'headers', 'body', 'redirect'])
  const address = body.url
  const method = typeof body.method === 'string' ? body.method.toUpperCase() : 'GET'
  if (typeof address !== 'string' || address.length > 2000 || !RUNTIME_METHODS.has(method)) throw denial()
  const redirect = body.redirect === undefined ? 'follow' : body.redirect
  if (redirect !== 'follow' && redirect !== 'error' && redirect !== 'manual') throw denial()
  let url
  try { url = new URL(address) } catch { throw denial() }
  if (!matchesPatterns(url, patterns)) {
    throw hasWildcard && isPublicHttpsUrl(url) ? wildcardDenial() : denial()
  }
  url.hash = ''
  const headers = checkedRequestHeaders(body.headers, body.accept)
  let requestBody = null
  if (body.body !== undefined && body.body !== null) {
    if (typeof body.body !== 'string' || Buffer.byteLength(body.body, 'utf8') > maxBodyBytes) throw denial()
    if (method !== 'GET' && method !== 'HEAD') requestBody = body.body
  }
  return { url, method, headers, accept: headers.accept, body: requestBody, redirect }
}

function checkedRuntimeRequest(input, patterns, maxBodyBytes = MAX_BODY_BYTES, { hasWildcard = false } = {}) {
  const body = record(input, ['grant', 'url', 'method', 'headers', 'body'])
  const address = body.url
  const method = typeof body.method === 'string' ? body.method.toUpperCase() : 'GET'
  if (typeof address !== 'string' || address.length > 2000 || !RUNTIME_METHODS.has(method)) throw denial()
  let url
  try { url = new URL(address) } catch { throw denial() }
  if (!matchesPatterns(url, patterns)) {
    throw hasWildcard && isPublicHttpsUrl(url) ? wildcardDenial() : denial()
  }
  url.hash = ''
  const headers = checkedRequestHeaders(body.headers, undefined)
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

function validResponseContentLength(raw, maxBodyBytes) {
  if (raw === undefined) return true
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!/^[0-9]+$/.test(trimmed)) return false
  const length = Number(trimmed)
  return Number.isSafeInteger(length) && length <= maxBodyBytes
}

function oversizeResponse(maxBodyBytes) {
  return new Error(maxBodyBytes === MAX_BODY_BYTES
    ? 'The plugin UI response exceeded 1 MiB'
    : `The plugin UI response exceeded ${maxBodyBytes} bytes`)
}

function fetchPublicHttps(request, address, family, signal, open, { requireCors = true, allowRedirect = false, maxBodyBytes = MAX_BODY_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    const outgoingHeaders = requireCors
      ? { ...request.headers, accept: request.accept ?? request.headers?.accept ?? '*/*', 'accept-encoding': 'identity', origin: 'null' }
      : { ...request.headers, 'accept-encoding': 'identity' }
    if (request.body != null) {
      outgoingHeaders['content-length'] = String(Buffer.byteLength(request.body, 'utf8'))
    }
    // Enforce the combined cap on user headers plus host-controlled defaults.
    if (Object.keys(outgoingHeaders).length > MAX_OUTGOING_HEADERS) throw denial()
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
      const redirect = status === 301 || status === 302 || status === 303 || status === 307 || status === 308
      const publicResponse = !requireCors || cors === '*' || cors === 'null'
      if (redirect && allowRedirect) {
        if (requireCors && !publicResponse) {
          response.destroy()
          reject(new Error('The plugin UI response is unavailable under its network policy'))
          return
        }
        const location = typeof response.headers.location === 'string' ? response.headers.location : ''
        response.destroy()
        resolve({ redirect: true, status, location })
        return
      }
      if (status < 200 || status > 599 || redirect || !publicResponse || encoding && encoding !== 'identity' ||
          !validResponseContentLength(response.headers['content-length'], maxBodyBytes)) {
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
        const headers = Object.fromEntries(['content-type', 'cache-control', 'etag', 'location', 'content-language'].flatMap(key =>
          typeof response.headers[key] === 'string' ? [[key, response.headers[key]]] : []))
        resolve({
          redirect: false, status, headers, url: request.url.href,
          base64: request.method === 'HEAD' || status === 204 || status === 205 || status === 304
            ? '' : Buffer.concat(chunks).toString('base64'),
        })
      })
    })
    outgoing.on('error', reject)
    outgoing.on('upgrade', (_response, socket) => { socket.destroy(); reject(denial()) })
    if (request.body != null) outgoing.write(request.body)
    outgoing.end()
  })
}

export function createPluginUiNetwork(domains, { allowWrites = false, lookup = systemLookup, request = httpsRequest, maxRedirects = 3 } = {}) {
  if (!Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > MAX_REDIRECTS)
    throw new TypeError('Invalid plugin network policy')
  const patterns = allowedPatterns(domains)
  const hasWildcard = hasWildcardAllowedDomain(domains)
  const owner = new AbortController()
  let used = 0
  let pending = 0
  return {
    close() { owner.abort() },
    async fetch(input) {
      if (owner.signal.aborted || pending >= 4 || used >= 32) throw denial()
      const initial = checkedUiRequest(input, patterns, MAX_BODY_BYTES, { hasWildcard })
      // A UI manifest can restrict origins. Only the desktop host can enable writes.
      if (allowWrites !== true && initial.method !== 'GET' && initial.method !== 'HEAD') throw denial()
      used += 1
      pending += 1
      try {
        const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(5000)])
        let current = initial
        let redirected = false
        for (let hop = 0; hop <= maxRedirects; hop++) {
          const addresses = await untilAbort(lookup(current.url.hostname, { family: 4, all: true }), signal)
          if (!addresses.length || addresses.some(({ address, family }) => family !== 4 || !isAllowedResolvedAddress(address, 4))) throw denial()
          signal.throwIfAborted()
          const result = await fetchPublicHttps(current, addresses[0].address, 4, signal, request, {
            requireCors: true, allowRedirect: true, maxBodyBytes: MAX_BODY_BYTES,
          })
          if (!result.redirect) {
            return { status: result.status, headers: result.headers, url: result.url, base64: result.base64, ...(redirected ? { redirected: true } : {}) }
          }
          if (current.redirect === 'error') throw denial()
          if (current.redirect === 'manual') {
            const headers = {}
            if (result.location) {
              resolveRedirectTarget(result.location, current.url, patterns, { hasWildcard })
              headers.location = result.location
            }
            return { status: result.status, headers, url: current.url.href, base64: '' }
          }
          if (hop === maxRedirects || !result.location) throw denial()
          redirected = true
          const nextUrl = resolveRedirectTarget(result.location, current.url, patterns, { hasWildcard })
          const nextHeaders = { ...current.headers }
          if (nextUrl.origin !== current.url.origin) {
            delete nextHeaders.authorization
            delete nextHeaders['proxy-authorization']
            delete nextHeaders.cookie
          }
          const dropBody = (result.status === 303 && current.method !== 'HEAD') || ((result.status === 301 || result.status === 302) && current.method === 'POST')
          if (dropBody) delete nextHeaders['content-type']
          current = {
            url: nextUrl,
            method: dropBody ? 'GET' : current.method,
            headers: nextHeaders,
            accept: nextHeaders.accept,
            body: dropBody ? null : current.body,
            redirect: current.redirect,
          }
        }
        throw denial()
      } finally { pending -= 1 }
    },
  }
}

export function createPluginRuntimeNetwork({
  lookup = systemLookup,
  request = httpsRequest,
  maxBodyBytes = MAX_BODY_BYTES,
  timeoutMs = 8000,
  maxRedirects = MAX_REDIRECTS,
} = {}) {
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > MAX_RUNTIME_BODY_BYTES ||
      !Number.isFinite(timeoutMs) || timeoutMs <= 0 ||
      !Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > MAX_REDIRECTS) {
    throw new TypeError('Invalid plugin network policy')
  }
  let pending = 0
  return {
    async fetch(input, domains) {
      if (pending >= 8) throw denial()
      const patterns = allowedPatterns(domains)
      const hasWildcard = hasWildcardAllowedDomain(domains)
      const initial = checkedRuntimeRequest(input, patterns, maxBodyBytes, { hasWildcard })
      pending += 1
      try {
        const signal = AbortSignal.timeout(timeoutMs)
        let current = initial
        for (let hop = 0; hop <= maxRedirects; hop++) {
          const addresses = await untilAbort(lookup(current.url.hostname, { all: true }), signal)
          if (!addresses.length || addresses.some(({ address, family }) => (family !== 4 && family !== 6) || !isAllowedResolvedAddress(address, family))) {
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
          const nextUrl = resolveRedirectTarget(result.location, current.url, patterns, { hasWildcard })
          const nextHeaders = { ...current.headers }
          if (nextUrl.origin !== current.url.origin) {
            delete nextHeaders.authorization
            delete nextHeaders['proxy-authorization']
          }
          const dropBody = (result.status === 303 && current.method !== 'HEAD') || ((result.status === 301 || result.status === 302) && current.method === 'POST')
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
