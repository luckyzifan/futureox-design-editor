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

/** UTF-8 byte length using TextEncoder's USVString semantics without allocating a buffer. */
export function utf8ByteLength(value: string): number {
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

/** Canonical padded standard base64 decoded length, or null when malformed/noncanonical. */
export function canonicalBase64DecodedLength(value: string): number | null {
  const len = value.length
  if (len < 4 || len % 4 !== 0) return null
  let padding = 0
  if (value.charCodeAt(len - 1) === 61) padding = value.charCodeAt(len - 2) === 61 ? 2 : 1
  let last = 0
  for (let i = 0; i < len - padding; i += 1) {
    const code = value.charCodeAt(i)
    let sextet: number
    if (code >= 65 && code <= 90) sextet = code - 65
    else if (code >= 97 && code <= 122) sextet = code - 71
    else if (code >= 48 && code <= 57) sextet = code + 4
    else if (code === 43) sextet = 62
    else if (code === 47) sextet = 63
    else return null
    last = sextet
  }
  if (padding === 1 && (last & 3) !== 0) return null
  if (padding === 2 && (last & 15) !== 0) return null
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

/** Compute lowercase SHA-256 hex digest using WebCrypto. */
export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const view = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes as Uint8Array<ArrayBuffer>)
    : new Uint8Array(bytes)
  return digestToHex(await crypto.subtle.digest('SHA-256', view))
}
