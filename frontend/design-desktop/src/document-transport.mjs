// Private desktop stdio transport. The per-frame boundary remains independent
// from the admitted complete request; no MCP transport uses these envelopes.
export const DOCUMENT_CHUNK_BYTES = 1024 * 1024
const MAX_CHUNK_BASE64_CHARS = Math.ceil(DOCUMENT_CHUNK_BYTES / 3) * 4
const newline = Buffer.from('\n')
// design-prepare's read_until counts LF. The SQLite sidecar counts only the body.
export const PREPARATION_LINE_BYTES = 68 * 1024 * 1024
export function preparationWrites(bytes, transferId) {
  return documentWrites(bytes, transferId, PREPARATION_LINE_BYTES - newline.length)
}
const BASE64_SEXTET = new Uint8Array(256).fill(255)
for (let i = 0; i < 26; i++) {
  BASE64_SEXTET[65 + i] = i
  BASE64_SEXTET[97 + i] = 26 + i
}
for (let i = 0; i < 10; i++) BASE64_SEXTET[48 + i] = 52 + i
BASE64_SEXTET[43] = 62
BASE64_SEXTET[47] = 63

// Symmetric 16-bit pair validity lookup: endian-agnostic 4-byte-per-word validation.
const BASE64_PAIR_INVALID = new Uint8Array(65536).fill(1)
for (let a = 0; a < 128; a++) {
  if (BASE64_SEXTET[a] > 63) continue
  for (let b = 0; b < 128; b++) {
    if (BASE64_SEXTET[b] > 63) continue
    BASE64_PAIR_INVALID[a | (b << 8)] = 0
  }
}
const base64Scratch = Buffer.allocUnsafeSlow(MAX_CHUNK_BASE64_CHARS)
const base64Words = new Uint32Array(base64Scratch.buffer, 0, MAX_CHUNK_BASE64_CHARS / 4)

export function canonicalBase64DecodedLength(data) {
  if (typeof data !== 'string') return -1
  const len = data.length
  if (len < 4 || len % 4 !== 0) return -1
  if (len >= 64 && len <= MAX_CHUNK_BASE64_CHARS) {
    if (base64Scratch.utf8Write(data, 0, len) !== len) return -1
    const pad = base64Scratch[len - 1] === 61 ? (base64Scratch[len - 2] === 61 ? 2 : 1) : 0
    const fullQuads = (len >>> 2) - (pad ? 1 : 0)
    let bad = 0
    let wIdx = 0
    const end4 = fullQuads - (fullQuads & 3)
    for (; wIdx < end4; wIdx += 4) {
      const w0 = base64Words[wIdx], w1 = base64Words[wIdx + 1]
      const w2 = base64Words[wIdx + 2], w3 = base64Words[wIdx + 3]
      bad |= BASE64_PAIR_INVALID[w0 & 0xffff] | BASE64_PAIR_INVALID[w0 >>> 16] |
        BASE64_PAIR_INVALID[w1 & 0xffff] | BASE64_PAIR_INVALID[w1 >>> 16] |
        BASE64_PAIR_INVALID[w2 & 0xffff] | BASE64_PAIR_INVALID[w2 >>> 16] |
        BASE64_PAIR_INVALID[w3 & 0xffff] | BASE64_PAIR_INVALID[w3 >>> 16]
    }
    for (; wIdx < fullQuads; wIdx++) {
      const w = base64Words[wIdx]
      bad |= BASE64_PAIR_INVALID[w & 0xffff] | BASE64_PAIR_INVALID[w >>> 16]
    }
    if (bad) return -1
    if (pad) {
      for (let i = fullQuads * 4; i < len - pad; i++) {
        if (BASE64_SEXTET[base64Scratch[i]] > 63) return -1
      }
      if (pad === 1 && (BASE64_SEXTET[base64Scratch[len - 2]] & 0b11) !== 0) return -1
      if (pad === 2 && (BASE64_SEXTET[base64Scratch[len - 3]] & 0b1111) !== 0) return -1
    }
    return (len / 4) * 3 - pad
  }
  let pad = 0
  if (data.charCodeAt(len - 1) === 61) {
    pad = data.charCodeAt(len - 2) === 61 ? 2 : 1
  }
  const bodyEnd = len - pad
  for (let i = 0; i < bodyEnd; i++) {
    const code = data.charCodeAt(i)
    if (code >= 128 || BASE64_SEXTET[code] > 63) return -1
  }
  if (pad === 1 && (BASE64_SEXTET[data.charCodeAt(len - 2)] & 0b11) !== 0) return -1
  if (pad === 2 && (BASE64_SEXTET[data.charCodeAt(len - 3)] & 0b1111) !== 0) return -1
  return (len / 4) * 3 - pad
}

export function isCanonicalBase64(data, decodedLen) {
  const expected = canonicalBase64DecodedLength(data)
  return expected > 0 && expected === decodedLen
}
/** Writable streams need byte order, not one Buffer per NDJSON line. Borrow the
 * admitted ordinary payload and write its delimiter separately: concatenating
 * here would temporarily allocate a second whole-document Buffer. Multipart
 * envelopes remain complete, independently bounded lines. This does not remove
 * the full input Buffer or the receiver's full-document assembly. */
export function *documentWrites(bytes, transferId, frameLimit) {
  if (bytes.length <= frameLimit) { yield bytes; yield newline; return }
  yield *documentFrames(bytes, transferId, frameLimit)
}
export function *documentFrames(bytes, transferId, frameLimit) {
  if (bytes.length <= frameLimit) { yield Buffer.concat([bytes, Buffer.from('\n')]); return }
  for (let offset = 0; offset < bytes.length; offset += DOCUMENT_CHUNK_BYTES) {
    yield Buffer.from(JSON.stringify({ desktopChunk: { version: 1, id: transferId, total: bytes.length, offset,
      data: bytes.subarray(offset, offset + DOCUMENT_CHUNK_BYTES).toString('base64') } }) + '\n')
  }
}
export class DocumentFrameAssembler {
  constructor(limit) { this.limit = limit; this.active = undefined }
  clear() { this.active = undefined }
  accept(line) {
    const frame = this.acceptParts(line)
    if (!frame) return
    return frame.parts.length === 1 ? frame.parts[0] : Buffer.concat(frame.parts, frame.total)
  }
  // Expose only complete, validated responses. The codec worker can join the
  // owned chunks without a whole-document allocation on the main thread.
  acceptParts(line) {
    // Normal JSON is parsed only by the caller. Small reserved envelopes are
    // detected before attempting to create a document-sized JS object.
    if (!line.subarray(0, 17).toString().startsWith('{"desktopChunk":')) {
      if (this.active) throw Error('Interrupted desktop document transfer')
      return { parts: [line], total: line.length }
    }
    const envelope = JSON.parse(line.toString('utf8'))
    const chunk = envelope.desktopChunk
    if (Object.keys(envelope).length !== 1 || !chunk || Object.keys(chunk).sort().join() !== 'data,id,offset,total,version' ||
      chunk.version !== 1 || typeof chunk.id !== 'string' || !chunk.id || chunk.id.length > 128 ||
      !Number.isSafeInteger(chunk.total) || chunk.total < 1 || chunk.total > this.limit ||
      !Number.isSafeInteger(chunk.offset) || chunk.offset < 0 || typeof chunk.data !== 'string' ||
      chunk.data.length > Math.ceil(DOCUMENT_CHUNK_BYTES / 3) * 4) throw Error('Invalid desktop document chunk')
    const decodedLen = canonicalBase64DecodedLength(chunk.data)
    if (decodedLen < 1 || decodedLen > DOCUMENT_CHUNK_BYTES)
      throw Error('Invalid desktop document chunk encoding')
    const bytes = Buffer.from(chunk.data, 'base64')
    if (bytes.length !== decodedLen)
      throw Error('Invalid desktop document chunk encoding')
    if (!this.active) {
      if (chunk.offset !== 0) throw Error('Desktop document chunk sequence mismatch')
      this.active = { id: chunk.id, total: chunk.total, received: 0, parts: [] }
    }
    const active = this.active
    if (chunk.id !== active.id || chunk.total !== active.total || chunk.offset !== active.received || bytes.length > active.total - active.received)
      throw Error('Desktop document chunk sequence mismatch')
    active.parts.push(bytes); active.received += bytes.length
    if (active.received !== active.total) return undefined
    this.active = undefined
    return { parts: active.parts, total: active.total }
  }
}
