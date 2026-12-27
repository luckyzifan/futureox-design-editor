import { timingSafeEqual } from 'node:crypto'
import { validPngHeader } from './figma-png-codec.mjs'

const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i

export function loopbackAddressAllowed(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/** Reject arbitrary Host headers (DNS rebinding defense). Accepts only
 * 127.0.0.1, localhost, or [::1], optionally with a valid :port (1..65535). */
export function loopbackHostAllowed(host) {
  if (typeof host !== 'string' || !host) return false
  const match = LOOPBACK_HOST_RE.exec(host)
  if (!match) return false
  if (match[1] !== undefined) {
    const port = Number(match[1])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  return true
}

export function bearerAuthorized(header, token) {
  if (typeof header !== 'string' || typeof token !== 'string' || token.length === 0 || !header.startsWith('Bearer ')) {
    return false
  }
  const presented = Buffer.from(header.slice('Bearer '.length))
  const expected = Buffer.from(token)
  return presented.length === expected.length && timingSafeEqual(presented, expected)
}

function parseSvgLengthAttr(raw) {
  if (raw === undefined) return { kind: 'absent' }
  const trimmed = raw.trim()
  if (!trimmed) return { kind: 'absent' }
  const match = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(px|pt|pc|in|cm|mm|%)?$/i.exec(trimmed)
  if (!match) return { kind: 'invalid' }
  const unit = match[2]?.toLowerCase() ?? 'px'
  const value = Number(match[1]) * ({px:1,pt:96/72,pc:16,in:96,cm:96/2.54,mm:96/25.4,'%':0.01})[unit]
  return Number.isFinite(value) && value > 0 ? { kind: unit === '%' ? 'percent' : 'valid', value } : { kind: 'invalid' }
}

function parseSvgViewBox(raw) {
  if (typeof raw !== 'string') return { width: null, height: null }
  const parts = raw.trim().split(/[\s,]+/).filter(Boolean)
  if (parts.length !== 4) return { width: null, height: null }
  const nums = parts.map(Number)
  if (!nums.every(Number.isFinite)) return { width: null, height: null }
  const [, , width, height] = nums
  return width > 0 && height > 0 ? { width, height } : { width: null, height: null }
}

/** Validate static UTF-8 SVG markup: require an <svg> root element and reject
 * executable markup, event handlers, javascript: URIs, DTD/ENTITY, and external refs. */
export function isValidSvgMarkup(text) {
  if (typeof text !== 'string' || !text.length || text.includes('\0')) return false
  let svg = text.replace(/^\uFEFF/, '').trim().replace(/^<\?xml\s+[^?]*\?>\s*/i, '')
  while (svg.startsWith('<!--')) {
    const end = svg.indexOf('-->', 4)
    if (end < 0) return false
    svg = svg.slice(end + 3).trimStart()
  }
  while (svg.endsWith('-->')) {
    const start = svg.lastIndexOf('<!--')
    if (start < 0) return false
    svg = svg.slice(0, start).trimEnd()
  }
  if (!/^<(?:[A-Za-z_][\w.-]*:)?svg(?=[\s/>])/i.test(svg) || !/(?:<\/(?:[A-Za-z_][\w.-]*:)?svg\s*>|\/>)$/i.test(svg)) return false
  if (/<\?|<!(?:DOCTYPE|ENTITY)|<(?:[\w.-]+:)?(?:script|foreignObject|iframe|object|embed|set|animate\w*)\b|\bon[a-z]+\s*=|javascript\s*:/i.test(svg)) return false
  if (/\b(?:href|src)\s*=(?!\s*["']#)|@import|url\s*\((?!\s*["']?#)/i.test(svg)) return false
  return true
}

function extractRootSvgAttributes(text) {
  let i = 0
  const len = text.length
  while (i < len) {
    const lt = text.indexOf('<', i)
    if (lt === -1) return null
    const between = i === 0 ? text.slice(0, lt).replace(/^\uFEFF/, '') : text.slice(i, lt)
    if (between.trim().length > 0) return null
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4)
      if (end === -1) return null
      i = end + 3
      continue
    }
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2)
      if (end === -1) return null
      i = end + 2
      continue
    }
    if (text.startsWith('<!', lt)) {
      let j = lt + 2
      let quote = ''
      let bracketDepth = 0
      while (j < len) {
        if (!quote && text.startsWith('<!--', j)) {
          const end = text.indexOf('-->', j + 4)
          if (end === -1) return null
          j = end + 3
          continue
        }
        const ch = text[j]
        if (quote) {
          if (ch === quote) quote = ''
        } else if (ch === '"' || ch === "'") {
          quote = ch
        } else if (ch === '[') {
          bracketDepth += 1
        } else if (ch === ']' && bracketDepth > 0) {
          bracketDepth -= 1
        } else if (ch === '>' && bracketDepth === 0) {
          break
        }
        j += 1
      }
      if (j >= len) return null
      i = j + 1
      continue
    }
    const match = /^<(?:[A-Za-z_][\w.-]*:)?svg(?=[\s/>])/i.exec(text.slice(lt))
    if (!match) return null
    let j = lt + match[0].length
    let quote = ''
    while (j < len) {
      const ch = text[j]
      if (quote) {
        if (ch === quote) quote = ''
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        return text.slice(lt + match[0].length, j)
      }
      j += 1
    }
    return null
  }
  return null
}

function inspectSvgDimensions(bytes) {
  const text = bytes.toString('utf8', 0, Math.min(bytes.length, 64 * 1024))
  const attrText = extractRootSvgAttributes(text)
  if (attrText === null) return { width: null, height: null }
  const attrs = new Map()
  const attrRe = /(?:^|[\s/])([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match
  while ((match = attrRe.exec(attrText)) !== null) {
    const name = match[1].toLowerCase()
    if (!attrs.has(name)) attrs.set(name, match[2] ?? match[3] ?? '')
  }
  const wAttr = parseSvgLengthAttr(attrs.get('width'))
  const hAttr = parseSvgLengthAttr(attrs.get('height'))
  if (wAttr.kind === 'invalid' || hAttr.kind === 'invalid') {
    return { width: null, height: null }
  }
  const vb = parseSvgViewBox(attrs.get('viewbox'))
  const resolve = (size, extent) => size.kind === 'valid' ? size.value
    : size.kind === 'percent' && extent !== null ? extent * size.value : extent
  const width = resolve(wAttr, vb.width)
  const height = resolve(hAttr, vb.height)
  return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
    ? { width, height }
    : { width: null, height: null }
}

/**
 * Inspect intrinsic pixel dimensions from PNG, GIF, WebP (VP8X/VP8/VP8L), JPEG SOF,
 * or SVG header bytes without decoding pixels. Shared by figma-remote-tools and figma-weave.
 */
export function inspectMediaDimensions(bytes, mimeType, { strictSignatures = true, allowSvg = false } = {}) {
  if (!Buffer.isBuffer(bytes)) return { width: null, height: null }
  if (mimeType === 'image/png') {
    const validHeader = strictSignatures
      ? validPngHeader(bytes)
      : bytes.length >= 24
    if (validHeader) {
      const width = bytes.readUInt32BE(16)
      const height = bytes.readUInt32BE(20)
      return width > 0 && height > 0 ? { width, height } : { width: null, height: null }
    }
    return { width: null, height: null }
  }
  if (mimeType === 'image/gif') {
    const header = bytes.length >= 10 ? bytes.toString('ascii', 0, 6) : ''
    const validHeader = bytes.length >= 10 && (!strictSignatures || header === 'GIF87a' || header === 'GIF89a')
    if (validHeader) {
      const width = bytes.readUInt16LE(6)
      const height = bytes.readUInt16LE(8)
      return width > 0 && height > 0 ? { width, height } : { width: null, height: null }
    }
    return { width: null, height: null }
  }
  if (mimeType === 'image/webp' && bytes.length >= 25 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('ascii', 12, 16)
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + bytes.readUIntLE(24, 3)
      const height = 1 + bytes.readUIntLE(27, 3)
      return width > 0 && height > 0 ? { width, height } : { width: null, height: null }
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      if (strictSignatures && (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a)) return { width: null, height: null }
      const width = bytes.readUInt16LE(26) & 0x3fff
      const height = bytes.readUInt16LE(28) & 0x3fff
      return width > 0 && height > 0 ? { width, height } : { width: null, height: null }
    }
    if (chunk === 'VP8L') {
      if (strictSignatures && bytes[20] !== 0x2f) return { width: null, height: null }
      const bits = bytes.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      return width > 0 && height > 0 ? { width, height } : { width: null, height: null }
    }
    return { width: null, height: null }
  }
  if (mimeType === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2
    while (at + 1 < bytes.length) {
      if (bytes[at] !== 0xff) {
        if (strictSignatures) break
        at += 1
        continue
      }
      while (at < bytes.length && bytes[at] === 0xff) at += 1
      if (at >= bytes.length) break
      const marker = bytes[at]
      at += 1
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (at + 2 > bytes.length) break
      const length = bytes.readUInt16BE(at)
      if (length < 2 || at + length > bytes.length) break
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (length < 7) break
        const height = bytes.readUInt16BE(at + 3)
        const width = bytes.readUInt16BE(at + 5)
        return width > 0 && height > 0 ? { width, height } : { width: null, height: null }
      }
      at += length
    }
    return { width: null, height: null }
  }
  if (allowSvg && mimeType === 'image/svg+xml') {
    return inspectSvgDimensions(bytes)
  }
  return { width: null, height: null }
}
