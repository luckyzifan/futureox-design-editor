/** Exact PNG color-tag preservation for lossless crop/downsample re-encodes. */
import { encodePngBytes } from './png-rgba'
import { base64ToBytes, bytesToBase64 } from './shared/encoding'

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const PNG_PREFIX = 'data:image/png;base64,'
const COLOR_CHUNKS = new Set(['iCCP', 'cICP', 'sRGB', 'gAMA', 'cHRM'])

export type PngChunk = { type: string; data: Uint8Array; raw: Uint8Array }

function readU32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
}

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return false
  return true
}

export function parsePngChunks(bytes: Uint8Array): PngChunk[] | null {
  if (!hasPngSignature(bytes)) return null
  const chunks: PngChunk[] = []
  let pos = 8
  while (pos + 12 <= bytes.length) {
    const len = readU32BE(bytes, pos)
    const end = pos + 12 + len
    if (len > 0x7fffffff || end > bytes.length) return null
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7])
    chunks.push({ type, data: bytes.subarray(pos + 8, pos + 8 + len), raw: bytes.subarray(pos, end) })
    pos = end
    if (type === 'IEND') break
  }
  return chunks.length && chunks[0].type === 'IHDR' && chunks[0].data.length === 13 ? chunks : null
}

export type PngColorInfo = {
  bitDepth: number
  colorType: number
  interlace: number
  colorChunks: string[]
  cicp: [number, number, number, number] | null
  /** HD/wide transfer or an unsupported cICP pair that raster re-encoding must not reinterpret. */
  unsupportedRaster: boolean
}

export function inspectPngColor(bytes: Uint8Array): PngColorInfo | null {
  const chunks = parsePngChunks(bytes)
  if (!chunks) return null
  const ihdr = chunks[0].data
  const colorChunks = chunks.filter(chunk => COLOR_CHUNKS.has(chunk.type)).map(chunk => chunk.type)
  const cicpChunk = chunks.find(chunk => chunk.type === 'cICP')
  let cicp: [number, number, number, number] | null = null
  if (cicpChunk && cicpChunk.data.length >= 4) {
    cicp = [cicpChunk.data[0], cicpChunk.data[1], cicpChunk.data[2], cicpChunk.data[3]]
  }
  const unsupportedRaster = !!cicp && !(
    cicp[2] === 0 && cicp[3] === 1 &&
    ((cicp[0] === 1 && cicp[1] === 13) || (cicp[0] === 12 && cicp[1] === 13))
  )
  return {
    bitDepth: ihdr[8],
    colorType: ihdr[9],
    interlace: ihdr[12],
    colorChunks,
    cicp,
    unsupportedRaster,
  }
}

export function decodePngDataUriBytes(uri: string): Uint8Array | null {
  if (!uri.startsWith(PNG_PREFIX)) return null
  try {
    return base64ToBytes(uri.slice(PNG_PREFIX.length))
  } catch {
    return null
  }
}

function jpegHasEmbeddedIcc(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false
  let at = 2
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return false
    while (at < bytes.length && bytes[at] === 0xff) at++
    if (at >= bytes.length) return false
    const marker = bytes[at++]
    if (marker === 0xd9 || marker === 0xda) return false
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (at + 2 > bytes.length) return false
    const len = (bytes[at] << 8) | bytes[at + 1]
    if (len < 2 || at + len > bytes.length) return false
    const payload = bytes.subarray(at + 2, at + len)
    if (marker === 0xe2 && payload.length >= 14 &&
      payload[0] === 0x49 && payload[1] === 0x43 && payload[2] === 0x43 && payload[3] === 0x5f &&
      payload[4] === 0x50 && payload[5] === 0x52 && payload[6] === 0x4f && payload[7] === 0x46 &&
      payload[8] === 0x49 && payload[9] === 0x4c && payload[10] === 0x45 && payload[11] === 0x00) return true
    at += len
  }
  return false
}

function webpHasEmbeddedIcc(bytes: Uint8Array): boolean {
  if (bytes.length < 16 || bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50) return false
  let at = 12
  while (at + 8 <= bytes.length) {
    const tag = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])
    const len = (bytes[at + 4] | (bytes[at + 5] << 8) | (bytes[at + 6] << 16) | (bytes[at + 7] << 24)) >>> 0
    const end = at + 8 + len
    if (end > bytes.length) return false
    if (tag === 'ICCP') return true
    at = end + (len % 2)
  }
  return false
}

function decodeDataUriBytes(uri: string, prefix: string): Uint8Array | null {
  if (!uri.startsWith(prefix)) return null
  try {
    return base64ToBytes(uri.slice(prefix.length))
  } catch {
    return null
  }
}

/** True when the canvas-decoded raster would lose an embedded color profile. */
function canvasRasterHasProfile(uri: string): boolean {
  if (uri.startsWith('data:image/jpeg;base64,')) {
    const bytes = decodeDataUriBytes(uri, 'data:image/jpeg;base64,')
    return !bytes || jpegHasEmbeddedIcc(bytes)
  }
  if (uri.startsWith('data:image/webp;base64,')) {
    const bytes = decodeDataUriBytes(uri, 'data:image/webp;base64,')
    return !bytes || webpHasEmbeddedIcc(bytes)
  }
  if (uri.startsWith('data:image/gif;base64,')) {
    return !decodeDataUriBytes(uri, 'data:image/gif;base64,')
  }
  return true
}

/** Managed color documents may trim pixels whenever exact 8-bit samples and
 * their source color tags can be preserved in the re-encoded PNG. */
export function managedRasterTrimmable(uri: string): boolean {
  if (uri.startsWith(PNG_PREFIX)) {
    const bytes = decodePngDataUriBytes(uri)
    const info = bytes ? inspectPngColor(bytes) : null
    return !!info && info.bitDepth === 8 && info.interlace === 0 &&
      [0, 2, 3, 4, 6].includes(info.colorType)
  }
  if (uri.startsWith('data:image/jpeg;base64,') || uri.startsWith('data:image/webp;base64,') ||
    uri.startsWith('data:image/gif;base64,')) {
    return !canvasRasterHasProfile(uri)
  }
  return false
}

/** Managed color documents may downsample when profile tags survive the
 * re-encode and samples are SDR encoded rather than HDR/16-bit. */
export function managedRasterReducible(uri: string): boolean {
  if (!managedRasterTrimmable(uri)) return false
  if (uri.startsWith(PNG_PREFIX)) {
    const bytes = decodePngDataUriBytes(uri)
    const info = bytes ? inspectPngColor(bytes) : null
    return !!info && !info.unsupportedRaster
  }
  return true
}

/** Insert the source PNG's color-description chunks after the encoded IHDR. */
export function preservePngColorChunks(sourceUri: string, encoded: Uint8Array): Uint8Array {
  if (!sourceUri.startsWith(PNG_PREFIX)) return encoded
  const sourceBytes = decodePngDataUriBytes(sourceUri)
  if (!sourceBytes) return encoded
  const sourceChunks = parsePngChunks(sourceBytes)
  if (!sourceChunks) return encoded
  const colorRaws = sourceChunks.filter(chunk => COLOR_CHUNKS.has(chunk.type)).map(chunk => chunk.raw)
  if (!colorRaws.length) return encoded
  const targetChunks = parsePngChunks(encoded)
  if (!targetChunks) return encoded
  const colorBytes = colorRaws.reduce((sum, raw) => sum + raw.length, 0)
  const out = new Uint8Array(encoded.length + colorBytes)
  let pos = 0
  out.set(PNG_SIG, pos)
  pos += PNG_SIG.length
  out.set(targetChunks[0].raw, pos)
  pos += targetChunks[0].raw.length
  for (const raw of colorRaws) {
    out.set(raw, pos)
    pos += raw.length
  }
  for (let i = 1; i < targetChunks.length; i++) {
    if (COLOR_CHUNKS.has(targetChunks[i].type)) continue
    out.set(targetChunks[i].raw, pos)
    pos += targetChunks[i].raw.length
  }
  return out.subarray(0, pos)
}

export function encodePngBytesWithColorMetadata(
  sourceUri: string,
  width: number,
  height: number,
  rgba: Uint8Array,
): Uint8Array {
  return preservePngColorChunks(sourceUri, encodePngBytes(width, height, rgba))
}

export function encodePngDataUriWithColorMetadata(
  sourceUri: string,
  width: number,
  height: number,
  rgba: Uint8Array,
): string {
  return `data:image/png;base64,${bytesToBase64(encodePngBytesWithColorMetadata(sourceUri, width, height, rgba))}`
}
