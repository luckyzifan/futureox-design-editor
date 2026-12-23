/** Declared-domain fetch policy. There is no collaboration server and no ambient network grant.
 * https://www.figma.com/plugin-docs/manifest/#networkaccess */

const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  'metadata.internal',
  'instance-data',
])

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

export type NetworkDecision = { ok: true; url: URL } | { ok: false; reason: string }

type ParsedRule = {
  protocol: string
  host: string
  port: string
  wildcard: boolean
  pathPrefix: string | null
}

function bareHost(hostname: string): string {
  const lower = hostname.toLowerCase()
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower
}

export function isPublicSuffixHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/\.$/, '')
  const labels = normalized.split('.').filter(Boolean)
  if (labels.length < 2) return true
  if (SHARED_PUBLIC_SUFFIXES.has(normalized)) return true
  if (labels.length === 2 && labels[1].length === 2 && GENERIC_CC_SLDS.has(labels[0])) return true
  return false
}

function effectivePort(protocol: string, port: string): string {
  return port || (protocol === 'https:' ? '443' : protocol === 'http:' ? '80' : '')
}

function parseIpv4Parts(host: string): [number, number, number, number] | null {
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!ipv4) return null
  const parts = ipv4.slice(1).map(Number)
  if (parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return null
  return parts as [number, number, number, number]
}

function isBlockedIpv4Parts([a, b, c]: [number, number, number, number]): boolean {
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 192 && b === 88 && c === 99) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

function parseIpv6Groups(raw: string): number[] | null {
  if (!raw.includes(':')) return null
  const zone = raw.indexOf('%')
  const addr = zone >= 0 ? raw.slice(0, zone) : raw
  let input = addr
  // Handle dotted-quad IPv4 tail if unnormalized
  const lastColon = input.lastIndexOf(':')
  if (lastColon >= 0 && input.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4Parts(input.slice(lastColon + 1))
    if (!v4) return null
    const hi = ((v4[0] << 8) | v4[1]).toString(16)
    const lo = ((v4[2] << 8) | v4[3]).toString(16)
    input = `${input.slice(0, lastColon + 1)}${hi}:${lo}`
  }
  const halves = input.split('::')
  if (halves.length > 2) return null
  const parsePart = (part: string): number[] | null => {
    if (!part) return []
    const items = part.split(':')
    const out: number[] = []
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/i.test(item)) return null
      out.push(Number.parseInt(item, 16))
    }
    return out
  }
  const left = parsePart(halves[0])
  const right = halves.length === 2 ? parsePart(halves[1]) : []
  if (!left || !right) return null
  if (halves.length === 1) return left.length === 8 ? left : null
  const fill = 8 - left.length - right.length
  if (fill < 1) return null
  return [...left, ...new Array<number>(fill).fill(0), ...right]
}

function isBlockedIpv6(host: string): boolean {
  const groups = parseIpv6Groups(host)
  if (!groups) return false
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
  // :: (unspecified), ::1 (loopback), ::/96 (IPv4-compatible)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true
  // ::ffff:0:0/96 (IPv4-mapped) — block all IPv4-mapped IPv6 literals to prevent bypasses
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return true
  // ::ffff:0:0:0/96 (IPv4-translated)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return true
  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
  if (g0 === 0x0064 && g1 === 0xff9b) return true
  // 100::/64 (discard)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true
  // 2001::/32 (Teredo), 2001:db8::/32 (documentation), 2002::/16 (6to4)
  if (g0 === 0x2001 && (g1 === 0 || g1 === 0x0db8)) return true
  if (g0 === 0x2002) return true
  // fc00::/7 (Unique Local Address: fc00:: - fdff::, including AWS fd00:ec2::254)
  if ((g0 & 0xfe00) === 0xfc00) return true
  // fe80::/10 (Link-Local) and fec0::/10 (Site-Local)
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true
  // ff00::/8 (Multicast)
  if ((g0 & 0xff00) === 0xff00) return true
  void g6; void g7
  return false
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1'
}

function isIpLiteral(host: string): boolean {
  return parseIpv4Parts(host) !== null || parseIpv6Groups(host) !== null
}

function isBlockedAddress(host: string): boolean {
  if (BLOCKED_HOSTS.has(host) || (host.endsWith('.localhost') && host !== 'localhost')) return true
  if (host.includes(':')) {
    // Reject all IPv6 literals that are private, loopback, mapped, link-local, ULA, multicast, or unparseable
    return parseIpv6Groups(host) === null || isBlockedIpv6(host)
  }
  const v4 = parseIpv4Parts(host)
  if (v4) return isBlockedIpv4Parts(v4)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return true
  return false
}

function normalizePathPrefix(pathname: string): string | null | undefined {
  if (!pathname || pathname === '/') return null
  if (pathname.includes('\\') || pathname.includes('\0')) return undefined
  const parts = pathname.split('/')
  if (parts.some(part => part === '..' || part === '.')) return undefined
  const stripped = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
  return stripped || null
}

function hostnameOf(rule: string): ParsedRule | null {
  const trimmed = rule.trim()
  if (!trimmed || trimmed === 'none' || trimmed === '*') return null
  // Support Figma's official `https://*.example.com[/path]` and `*.example.com[/path]` formats.
  let wildcard = false
  let normalized = trimmed
  const schemeWildcard = /^(https?):\/\/\*\.(.+)$/i.exec(trimmed)
  if (schemeWildcard) {
    wildcard = true
    normalized = `${schemeWildcard[1].toLowerCase()}://${schemeWildcard[2]}`
  } else if (trimmed.startsWith('*.')) {
    wildcard = true
    normalized = `https://${trimmed.slice(2)}`
  } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    // Figma manifests commonly list bare domains (api.example.com or
    // api.example.com/v1). Treat them as the default HTTPS origin.
    normalized = `https://${trimmed}`
  }
  if (!/^https?:\/\//i.test(normalized)) return null
  let url: URL
  try { url = new URL(normalized) } catch { return null }
  if (url.username || url.password || url.search || url.hash) return null
  const host = bareHost(url.hostname)
  if (!host || host.includes('*')) return null
  const port = effectivePort(url.protocol, url.port)
  const loopback = isLoopbackHost(host)
  if (!loopback) {
    if (url.protocol !== 'https:') return null
    if (port !== '443') return null
    if (isIpLiteral(host) || isBlockedAddress(host)) return null
  }
  if (wildcard) {
    if (loopback || isIpLiteral(host) || isPublicSuffixHost(host)) return null
  }
  const pathPrefix = normalizePathPrefix(url.pathname)
  if (pathPrefix === undefined) return null
  return { protocol: url.protocol, host, port, wildcard, pathPrefix }
}

function ruleMatches(rule: string, url: URL): boolean {
  const parsed = hostnameOf(rule)
  if (!parsed) return false
  if (parsed.protocol !== url.protocol) return false
  if (parsed.port !== effectivePort(url.protocol, url.port)) return false
  const host = bareHost(url.hostname)
  const hostOk = parsed.wildcard
    ? (host !== parsed.host && host.endsWith(`.${parsed.host}`))
    : host === parsed.host
  if (!hostOk) return false
  if (!parsed.pathPrefix) return true
  return url.pathname === parsed.pathPrefix || url.pathname.startsWith(`${parsed.pathPrefix}/`)
}

export function hasWildcardAllowedDomain(allowed: readonly string[]): boolean {
  return allowed.some(rule => rule.trim() === '*')
}

/** Allow only manifest origins. Loopback http is allowed only when explicitly listed with exact port.
 * All IPv6 private/loopback/mapped/link-local/ULA/metadata addresses, arbitrary non-standard ports
 * on public domains, private IPv4 ranges, and public-suffix wildcards are refused. */
export function matchNetworkAccess(urlString: string, allowed: readonly string[]): NetworkDecision {
  let url: URL
  try { url = new URL(urlString) } catch { return { ok: false, reason: 'Plugin fetch URL is invalid' } }
  if (url.username || url.password) return { ok: false, reason: 'Plugin fetch URLs cannot contain credentials' }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'Plugin fetch only allows http and https' }
  const host = bareHost(url.hostname)
  if (BLOCKED_HOSTS.has(host)) return { ok: false, reason: 'Plugin fetch cannot reach metadata hosts' }
  if (host.includes(':') && isBlockedAddress(host)) {
    return { ok: false, reason: 'Plugin fetch cannot reach private or loopback IPv6 addresses' }
  }
  const loopback = isLoopbackHost(host)
  if (!loopback && isBlockedAddress(host)) return { ok: false, reason: 'Plugin fetch cannot reach private network addresses' }
  if (url.protocol === 'http:' && !loopback) return { ok: false, reason: 'Plugin fetch requires https except for an explicitly allowed localhost origin' }
  const port = effectivePort(url.protocol, url.port)
  if (!loopback && port !== '443') return { ok: false, reason: 'Plugin fetch only allows default HTTPS port 443 on public hosts' }
  let decodedPath: string
  try { decodedPath = decodeURIComponent(url.pathname) } catch { return { ok: false, reason: 'Plugin fetch URL path is invalid' } }
  if (decodedPath.includes('\\') || decodedPath.includes('\0') || decodedPath.split('/').includes('..')) {
    return { ok: false, reason: 'Plugin fetch URL path is invalid' }
  }
  if (!allowed.some(rule => ruleMatches(rule, url))) {
    if (hasWildcardAllowedDomain(allowed)) {
      return { ok: false, reason: 'Plugin fetch wildcard allowedDomains ["*"] is not supported by the local host policy' }
    }
    return { ok: false, reason: 'Plugin fetch domain is not declared in networkAccess' }
  }
  return { ok: true, url }
}

export type PluginFetch = (input: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; url: string; headers: Record<string, string>; body: Uint8Array }>

export const PLUGIN_FETCH_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])

const FETCH_HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const FORBIDDEN_FETCH_HEADERS = new Set([
  'cookie', 'host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'origin', 'referer',
])

export function pluginFetchHeaders(value: unknown): Record<string, string> {
  if (value == null) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('fetch headers must be an object')
  const headers: Record<string, string> = {}
  for (const [name, header] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(headers).length >= 20) throw new Error('fetch allows at most 20 headers')
    const key = name.toLowerCase()
    if (!FETCH_HEADER_NAME.test(name)) throw new Error('fetch header is invalid')
    if (FORBIDDEN_FETCH_HEADERS.has(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) continue
    if (typeof header !== 'string' || header.length > 4000 || /[\u0000-\u001f\u007f]/.test(header)) throw new Error('fetch header is invalid')
    headers[key] = header
  }
  return headers
}
