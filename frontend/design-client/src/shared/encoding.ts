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
