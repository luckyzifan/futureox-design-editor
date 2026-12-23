const HEX_BYTES = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'))

/** Truncate on code-point boundaries without splitting surrogate pairs. */
export function truncateCodePoints(text: string, max: number): string {
  if (max <= 0) return ''
  let result = ''
  for (const character of text) {
    if (result.length + character.length > max) break
    result += character
  }
  return result
}

/** Convert an ArrayBuffer or Uint8Array digest into lowercase hex without per-byte allocations. */
export function digestToHex(digest: ArrayBuffer | Uint8Array): string {
  const view = digest instanceof Uint8Array ? digest : new Uint8Array(digest)
  let hex = ''
  for (let i = 0; i < view.length; i += 1) hex += HEX_BYTES[view[i]]
  return hex
}

function utf8ByteLengthScalar(value: string): number {
  let bytes = 0
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i += 1
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

const UTF8_ENCODER = new TextEncoder()
const UTF8_SCRATCH = new Uint8Array(16 * 1024)
const UTF8_CHUNK_CODE_UNITS = 4096

/** UTF-8 byte length using TextEncoder's USVString semantics without allocating a buffer. */
export function utf8ByteLength(value: string): number {
  if (value.length === 0) return 0
  if (value.length <= 64) return utf8ByteLengthScalar(value)
  let bytes = 0
  let start = 0
  while (start < value.length) {
    let end = Math.min(start + UTF8_CHUNK_CODE_UNITS, value.length)
    if (end < value.length && end > start) {
      const code = value.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    const result = UTF8_ENCODER.encodeInto(value.slice(start, end), UTF8_SCRATCH)
    bytes += result.written
    start += result.read
    if (result.read === 0) return utf8ByteLengthScalar(value.slice(start))
  }
  return bytes
}

const CANONICAL_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

/** Canonical padded standard base64 decoded length, or null when malformed/noncanonical. */
export function canonicalBase64DecodedLength(value: string): number | null {
  const len = value.length
  if (len < 4 || len % 4 !== 0 || !CANONICAL_BASE64.test(value)) return null
  let padding = 0
  if (value.charCodeAt(len - 1) === 61) padding = value.charCodeAt(len - 2) === 61 ? 2 : 1
  if (padding !== 0) {
    const code = value.charCodeAt(len - padding - 1)
    const last = code >= 65 && code <= 90 ? code - 65
      : code >= 97 && code <= 122 ? code - 71
      : code >= 48 && code <= 57 ? code + 4
      : code === 43 ? 62 : 63
    if (padding === 1 && (last & 3) !== 0) return null
    if (padding === 2 && (last & 15) !== 0) return null
  }
  return (len / 4) * 3 - padding
}

/** Encode raw bytes to standard base64, preferring native Uint8Array#toBase64 when available. */
export function bytesToBase64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64
  if (typeof native === 'function') return native.call(bytes)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  }
  return btoa(binary)
}

/** Decode standard base64 to raw bytes, preferring native Uint8Array.fromBase64 when available. */
export function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const ctor = Uint8Array as typeof Uint8Array & { fromBase64?: (b64: string) => Uint8Array<ArrayBuffer> }
  if (typeof ctor.fromBase64 === 'function') {
    try { return ctor.fromBase64(encoded) }
    catch (error) {
      // The native decoder reports malformed padding as SyntaxError.
      // Recheck only malformed input with atob to preserve its DOMException.
      if (!(error instanceof SyntaxError)) throw error
    }
  }
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** Read a Blob in older Electron renderers that lack Blob#arrayBuffer. */
export async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer())
  if (typeof FileReader === 'function') {
    return await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'))
      reader.readAsArrayBuffer(blob)
    })
  }
  return new Uint8Array(await new Response(blob).arrayBuffer())
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${bytesToBase64(bytes)}`
}

/** Fast exact byte equality using aligned 32-bit views and a DataView fallback. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true
  const len = a.byteLength
  if (len !== b.byteLength) return false
  if (len < 16) {
    for (let i = 0; i < len; i++) if (a[i] !== b[i]) return false
    return true
  }
  const modA = a.byteOffset & 3
  if (modA === (b.byteOffset & 3)) {
    const head = (4 - modA) & 3
    for (let i = 0; i < head; i++) if (a[i] !== b[i]) return false
    const words = (len - head) >>> 2
    const wa = new Uint32Array(a.buffer, a.byteOffset + head, words)
    const wb = new Uint32Array(b.buffer, b.byteOffset + head, words)
    for (let i = 0; i < words; i++) if (wa[i] !== wb[i]) return false
    for (let i = head + (words << 2); i < len; i++) if (a[i] !== b[i]) return false
    return true
  }
  const va = new DataView(a.buffer, a.byteOffset, len)
  const vb = new DataView(b.buffer, b.byteOffset, len)
  const limit = len - 3
  let i = 0
  for (; i < limit; i += 4) if (va.getUint32(i, true) !== vb.getUint32(i, true)) return false
  for (; i < len; i++) if (a[i] !== b[i]) return false
  return true
}

/** Compute lowercase SHA-256 hex digest using WebCrypto. */
export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const view = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes as Uint8Array<ArrayBuffer>)
    : new Uint8Array(bytes)
  return digestToHex(await crypto.subtle.digest('SHA-256', view))
}
