const FORBIDDEN_PROTOTYPE_URL_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const FORBIDDEN_PROTOTYPE_URL_WS_RE = /[\u0000-\u0020\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const FORBIDDEN_HOST_CHAR_RE = /[!"#$%&'()*+,/:;<=>?@[\\\]^`{|}~]/
const STRICT_IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/

/** Normalize and validate an external prototype URL. Only `https://`, `http://`,
 * and `mailto:` are allowed; `javascript:`, `data:`, `file:`, `blob:`, `vbscript:`,
 * custom OS protocol handlers, userinfo (`@`), invalid host/port, and Unicode BiDi/
 * control characters are rejected fail-closed (identical to Rust & Electron host). */
export function normalizeSafePrototypeUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || FORBIDDEN_PROTOTYPE_URL_RE.test(trimmed)) return undefined
  const encoded = trimmed.includes(' ') ? trimmed.replaceAll(' ', '%20') : trimmed
  if (encoded.length > 2048 || FORBIDDEN_PROTOTYPE_URL_WS_RE.test(encoded)) return undefined
  const colon = encoded.indexOf(':')
  if (colon <= 0) return undefined
  const scheme = encoded.slice(0, colon).toLowerCase()
  const rest = encoded.slice(colon + 1)
  if (scheme === 'https' || scheme === 'http') {
    if (!rest.startsWith('//')) return undefined
    const afterSlashes = rest.slice(2)
    const end = afterSlashes.search(/[/?#]/)
    const authority = end === -1 ? afterSlashes : afterSlashes.slice(0, end)
    if (!authority || authority.includes('@') || authority.includes('\\') || /^\.+$/.test(authority)) return undefined
    if (authority.startsWith('[')) {
      const close = authority.indexOf(']')
      if (close < 0) return undefined
      const tail = authority.slice(close + 1)
      if (tail && (!/^:\d{1,5}$/.test(tail) || Number(tail.slice(1)) > 65535)) return undefined
    } else {
      const colonIdx = authority.indexOf(':')
      const host = colonIdx === -1 ? authority : authority.slice(0, colonIdx)
      const port = colonIdx === -1 ? undefined : authority.slice(colonIdx + 1)
      if (port !== undefined && (!/^\d{1,5}$/.test(port) || Number(port) > 65535)) return undefined
      if (!host || host.startsWith('.') || host.includes('..') || FORBIDDEN_HOST_CHAR_RE.test(host)) return undefined
      const trimmedHost = host.endsWith('.') ? host.slice(0, -1) : host
      const labels = trimmedHost.split('.')
      if (!trimmedHost || labels.some(l => !l || l.length > 63 || l.startsWith('-') || l.endsWith('-'))) return undefined
      // If the final label is all ASCII digits (IPv4-like host), require strict IPv4.
      if (/^\d+$/.test(labels[labels.length - 1]) && !STRICT_IPV4_RE.test(trimmedHost)) return undefined
    }
    const candidate = `${scheme}://${afterSlashes}`
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== `${scheme}:` || !parsed.hostname || parsed.username || parsed.password) return undefined
      return candidate
    } catch {
      return undefined
    }
  }
  if (scheme === 'mailto') {
    if (!rest || rest.startsWith('//')) return undefined
    const end = rest.search(/[?#]/)
    const recipient = end === -1 ? rest : rest.slice(0, end)
    if (!recipient) return undefined
    return `mailto:${rest}`
  }
  return undefined
}

export function isSafePrototypeUrl(raw: unknown): raw is string {
  return typeof raw === 'string' && !FORBIDDEN_PROTOTYPE_URL_WS_RE.test(raw) && normalizeSafePrototypeUrl(raw) !== undefined
}

/** Stored text-run links require a lowercase scheme, no surrounding whitespace
 * or control/BiDi characters, and the same host/userinfo policy as runtime opens. */
export function validTextLinkUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw || raw.length > 2048) return false
  if (raw !== raw.trim() || FORBIDDEN_PROTOTYPE_URL_RE.test(raw)) return false
  if (!/^(?:https?:\/\/|mailto:)/.test(raw)) return false
  return normalizeSafePrototypeUrl(raw) !== undefined
}
