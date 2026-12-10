import { timingSafeEqual } from 'node:crypto'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function loopbackAddressAllowed(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

export function bearerAuthorized(header, token) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
  const presented = Buffer.from(header.slice('Bearer '.length))
  const expected = Buffer.from(token)
  return presented.length === expected.length && timingSafeEqual(presented, expected)
}

/**
 * Inspect intrinsic pixel dimensions from PNG, GIF, WebP (VP8X/VP8/VP8L), JPEG SOF,
 * or SVG header bytes without decoding pixels. Shared by figma-remote-tools and figma-weave.
 */
export function inspectMediaDimensions(bytes, mimeType, { strictSignatures = false, allowSvg = false } = {}) {
  if (!Buffer.isBuffer(bytes)) return { width: null, height: null }
  if (mimeType === 'image/png' && bytes.length >= 24 && (!strictSignatures || bytes.subarray(0, 8).equals(PNG_MAGIC))) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (
    mimeType === 'image/gif' &&
    bytes.length >= 10 &&
    (!strictSignatures || bytes.toString('ascii', 0, 6) === 'GIF87a' || bytes.toString('ascii', 0, 6) === 'GIF89a')
  ) {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
  }
  if (mimeType === 'image/webp' && bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('ascii', 12, 16)
    if (chunk === 'VP8X') return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) }
    if (chunk === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
    if (chunk === 'VP8L') {
      const bits = bytes.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
  }
  if (mimeType === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) { at += 1; continue }
      const marker = bytes[at + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue }
      const length = bytes.readUInt16BE(at + 2)
      if (length < 2) break
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) }
      }
      at += 2 + length
    }
  }
  if (allowSvg && mimeType === 'image/svg+xml') {
    const text = bytes.toString('utf8', 0, Math.min(bytes.length, 4096))
    const widthMatch = /\bwidth=["'](\d+(?:\.\d+)?)(?:px)?["']/i.exec(text)
    const heightMatch = /\bheight=["'](\d+(?:\.\d+)?)(?:px)?["']/i.exec(text)
    return {
      width: widthMatch ? Number(widthMatch[1]) : null,
      height: heightMatch ? Number(heightMatch[1]) : null,
    }
  }
  return { width: null, height: null }
}
