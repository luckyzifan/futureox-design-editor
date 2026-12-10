const HEX_BYTES = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'))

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

/** Compute lowercase SHA-256 hex digest using WebCrypto. */
export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const view = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes as Uint8Array<ArrayBuffer>)
    : new Uint8Array(bytes)
  return digestToHex(await crypto.subtle.digest('SHA-256', view))
}
