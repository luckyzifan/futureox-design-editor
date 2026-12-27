// Versioned native-render responses. Retain bounded partial input, validate the
// complete frame, then copy pixels into exact-sized, independently owned memory.
// This is safe allocation; Electron invoke still clones the returned bytes.
const METADATA_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
export const MAX_METADATA_BYTES = 64 * 1024
export const MAX_RGBA_BYTES = 48 * 1024 * 1024
export const NATIVE_RENDER_MAX_PENDING = 8
/** Host-owned hard ceiling for document transport (matches DOCUMENT_BYTE_LIMIT = 512 MiB). */
export const NATIVE_RENDER_MAX_DOCUMENT_BYTES = 512 * 1024 * 1024
export const NATIVE_RENDER_ADMISSION_MODES = Object.freeze(['reject', 'coalesce'])

/** Structured bridge failure. Codes stay stable across the IPC boundary:
 * QUEUE_FULL and SUPERSEDED are admission signals, not render failures. */
export class NativeRenderBridgeError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
const MAX_PARTS = 65536
function copy(parts, start, target) {
  let position = 0, written = 0
  const targetLen = target.length, endAbs = start + targetLen
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i], partLen = part.length, nextPos = position + partLen
    if (nextPos > start) {
      const from = start > position ? start - position : 0
      const to = endAbs < nextPos ? endAbs - position : partLen
      if (from < to) {
        if (from === 0 && to === partLen) target.set(part, written)
        else target.set(part.subarray(from, to), written)
        written += to - from
        if (written === targetLen) return
      }
    }
    position = nextPos
  }
  if (written !== targetLen) throw Error('Incomplete native render frame')
}
export function readUInt32LE(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true)
}
export function range(parts, start, size) {
  let position = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (start >= position && start + size <= position + part.length) return part.subarray(start - position, start - position + size)
    position += part.length
  }
  const result = Buffer.allocUnsafe(size)
  copy(parts, start, result)
  return result
}
export class NativeRenderFrame {
  constructor() { this.parts = []; this.received = 0; this.expected = undefined }
  append(chunk) {
    if (!chunk.length) return false
    this.received += chunk.length
    if (this.received > 12 + MAX_METADATA_BYTES + MAX_RGBA_BYTES || this.parts.length >= MAX_PARTS) throw Error('Native render frame exceeds limit')
    this.parts.push(chunk)
    if (!this.expected && this.received >= 12) {
      const header = range(this.parts, 0, 12)
      if (header[0] !== 0x46 || header[1] !== 0x52 || header[2] !== 0x42 || header[3] !== 0x31) throw Error('Invalid native render protocol')
      const metadata = readUInt32LE(header, 4), binary = readUInt32LE(header, 8)
      if (!metadata || metadata > MAX_METADATA_BYTES || binary > MAX_RGBA_BYTES) throw Error('Native render payload exceeds limit')
      this.expected = { metadata, binary, total: 12 + metadata + binary }
    }
    if (!this.expected || this.received < this.expected.total) return false
    if (this.received !== this.expected.total) throw Error('Unexpected native render bytes')
    return true
  }
  decode({ session, id, kind }) {
    if (!this.expected || this.received !== this.expected.total) throw Error('Incomplete native render frame')
    const result = JSON.parse(METADATA_DECODER.decode(range(this.parts, 12, this.expected.metadata)))
    if (!result || result.session !== session || result.id !== id) throw Error('Native render sequence mismatch')
    if (result.type !== kind && result.type !== 'error') throw Error('Unexpected native render response')
    if (result.type === 'frame') {
      if (result.rgba !== undefined || !result.stats || typeof result.stats !== 'object' || Array.isArray(result.stats) || result.encoding !== 'rgba8' || !Number.isSafeInteger(result.width) || !Number.isSafeInteger(result.height) || result.width <= 0 || result.height <= 0 || result.width * result.height * 4 !== this.expected.binary) throw Error('Invalid native render pixels')
      const rgbaLen = this.expected.binary
      // Exact unpooled backing store; copy overwrites all rgbaLen bytes or throws.
      const rgba = rgbaLen === 0 ? new Uint8Array(0) : new Uint8Array(Buffer.allocUnsafeSlow(rgbaLen).buffer, 0, rgbaLen)
      copy(this.parts, 12 + this.expected.metadata, rgba)
      result.rgba = rgba
    } else if (this.expected.binary || result.encoding !== undefined || result.rgba !== undefined) throw Error('Unexpected native render payload')
    return result
  }
}
