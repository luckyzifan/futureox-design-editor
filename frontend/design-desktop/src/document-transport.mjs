import { randomUUID } from 'node:crypto'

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
const CHUNK_UTF16_UNITS = 65536
const LARGE_ARG0_CHARS = 4 * 1024 * 1024

function writeQuotedJsonStringUtf8(target, offset, str) {
  const limit = target.length
  target[offset++] = 0x22
  let pos = 0
  while (pos < str.length) {
    let end = Math.min(str.length, pos + CHUNK_UTF16_UNITS)
    if (end < str.length) {
      const lead = str.charCodeAt(end - 1)
      if (lead >= 0xd800 && lead <= 0xdbff) {
        const trail = str.charCodeAt(end)
        if (trail >= 0xdc00 && trail <= 0xdfff) end -= 1
      }
    }
    const inner = JSON.stringify(str.slice(pos, end)).slice(1, -1)
    offset += target.write(inner, offset, limit - offset, 'utf8')
    pos = end
  }
  target[offset++] = 0x22
  return offset
}

export function encodePreparationRequest(request, wireBytes) {
  const arg0 = Array.isArray(request.args) ? request.args[0] : undefined
  if (typeof arg0 !== 'string' || arg0.length < LARGE_ARG0_CHARS) {
    return Buffer.from(JSON.stringify(request), 'utf8')
  }
  const SENTINEL = '__FUTUREOX_PREP_ARG0_SENTINEL__'
  const shell = { ...request, args: [SENTINEL, ...request.args.slice(1)] }
  const shellText = JSON.stringify(shell)
  const token = JSON.stringify(SENTINEL)
  const idx = shellText.indexOf(token)
  if (idx < 0 || shellText.indexOf(token, idx + token.length) >= 0) {
    return Buffer.from(JSON.stringify(request), 'utf8')
  }
  const bytes = Buffer.allocUnsafe(wireBytes)
  let offset = 0
  offset += bytes.write(shellText.slice(0, idx), offset, wireBytes - offset, 'utf8')
  offset = writeQuotedJsonStringUtf8(bytes, offset, arg0)
  offset += bytes.write(shellText.slice(idx + token.length), offset, wireBytes - offset, 'utf8')
  if (offset !== wireBytes) throw Error('Invalid native preparation request byte count')
  return bytes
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
// Allocate the chunk-sized validation scratch only when a process actually
// validates multi-kilobyte base64; ordinary sessions never retain it.
let base64Scratch, base64Words
function ensureBase64Scratch() {
  if (!base64Scratch) {
    base64Scratch = Buffer.allocUnsafeSlow(MAX_CHUNK_BASE64_CHARS)
    base64Words = new Uint32Array(base64Scratch.buffer, 0, MAX_CHUNK_BASE64_CHARS / 4)
  }
}

export function canonicalBase64DecodedLength(data) {
  if (typeof data !== 'string') return -1
  const len = data.length
  if (len < 4 || len % 4 !== 0) return -1
  if (len >= 64 && len <= MAX_CHUNK_BASE64_CHARS) {
    ensureBase64Scratch()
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
const CHUNK_PREFIX = Buffer.from('{"desktopChunk":')
const DATA_KEY_COMMA = Buffer.from(',"data":"')

function hasDesktopChunkPrefix(line) {
  return line.length >= 16 &&
    line[0] === 0x7b &&
    line[1] === 0x22 &&
    line[2] === 0x64 &&
    line.compare(CHUNK_PREFIX, 0, 16, 0, 16) === 0
}

function hasExactChunkKeys(chunk) {
  return Object.keys(chunk).length === 5 &&
    Object.hasOwn(chunk, 'version') &&
    Object.hasOwn(chunk, 'id') &&
    Object.hasOwn(chunk, 'total') &&
    Object.hasOwn(chunk, 'offset') &&
    Object.hasOwn(chunk, 'data')
}

function canonicalBase64BytesLength(buf, start, end) {
  const len = end - start
  if (len < 4 || (len & 3) !== 0 || len > MAX_CHUNK_BASE64_CHARS) return -1
  const pad = buf[end - 1] === 61 ? (buf[end - 2] === 61 ? 2 : 1) : 0
  const bodyEnd = end - pad
  const fullEnd = start + (((len >>> 2) - (pad ? 1 : 0)) << 2)
  let bad = 0
  let i = start
  const absStart = buf.byteOffset + start
  const absFullEnd = buf.byteOffset + fullEnd
  const alignedStart = (absStart + 3) & ~3
  const alignedEnd = absFullEnd & ~3
  if (alignedEnd > alignedStart) {
    const preEnd = alignedStart - buf.byteOffset
    for (; i < preEnd; i++) {
      if (BASE64_SEXTET[buf[i]] > 63) return -1
    }
    const u32 = new Uint32Array(buf.buffer, alignedStart, (alignedEnd - alignedStart) >>> 2)
    let wIdx = 0
    const wLen = u32.length
    const end4 = wLen - (wLen & 3)
    for (; wIdx < end4; wIdx += 4) {
      const w0 = u32[wIdx], w1 = u32[wIdx + 1], w2 = u32[wIdx + 2], w3 = u32[wIdx + 3]
      bad |= BASE64_PAIR_INVALID[w0 & 0xffff] | BASE64_PAIR_INVALID[w0 >>> 16] |
        BASE64_PAIR_INVALID[w1 & 0xffff] | BASE64_PAIR_INVALID[w1 >>> 16] |
        BASE64_PAIR_INVALID[w2 & 0xffff] | BASE64_PAIR_INVALID[w2 >>> 16] |
        BASE64_PAIR_INVALID[w3 & 0xffff] | BASE64_PAIR_INVALID[w3 >>> 16]
    }
    for (; wIdx < wLen; wIdx++) {
      const w = u32[wIdx]
      bad |= BASE64_PAIR_INVALID[w & 0xffff] | BASE64_PAIR_INVALID[w >>> 16]
    }
    if (bad) return -1
    i = alignedEnd - buf.byteOffset
  }
  for (; i < fullEnd; i++) {
    if (BASE64_SEXTET[buf[i]] > 63) return -1
  }
  if (pad) {
    for (let k = fullEnd; k < bodyEnd; k++) {
      if (BASE64_SEXTET[buf[k]] > 63) return -1
    }
    if (pad === 1 && (BASE64_SEXTET[buf[end - 2]] & 0b11) !== 0) return -1
    if (pad === 2 && (BASE64_SEXTET[buf[end - 3]] & 0b1111) !== 0) return -1
  }
  return (len >>> 2) * 3 - pad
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
  if (bytes.length <= frameLimit) { yield Buffer.concat([bytes, newline]); return }
  const id = transferId === undefined ? randomUUID() : transferId
  if (typeof id !== 'string' || !id || id.length > 128) {
    throw Error('Invalid desktop document transfer id')
  }
  // Base64 output is strictly ASCII [A-Za-z0-9+/=], requiring no JSON escaping.
  // Write the small JSON header + base64 bytes directly into the frame Buffer
  // instead of scanning 1.4 MiB of base64 through JSON.stringify per chunk.
  const idPart = `,"id":${JSON.stringify(id)}`
  const headPrefix = `{"desktopChunk":{"version":1${idPart},"total":${bytes.length},"offset":`
  for (let offset = 0; offset < bytes.length; offset += DOCUMENT_CHUNK_BYTES) {
    const end = Math.min(bytes.length, offset + DOCUMENT_CHUNK_BYTES)
    const header = `${headPrefix}${offset},"data":"`
    const headerBytes = Buffer.byteLength(header, 'utf8')
    const b64Len = Math.ceil((end - offset) / 3) * 4
    const frame = Buffer.allocUnsafe(headerBytes + b64Len + 4)
    frame.write(header, 0, headerBytes, 'utf8')
    frame.latin1Write(bytes.toString('base64', offset, end), headerBytes, b64Len)
    frame[headerBytes + b64Len] = 0x22
    frame[headerBytes + b64Len + 1] = 0x7d
    frame[headerBytes + b64Len + 2] = 0x7d
    frame[headerBytes + b64Len + 3] = 0x0a
    yield frame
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
    try {
      // Normal JSON is parsed only by the caller. Small reserved envelopes are
      // detected before attempting to create a document-sized JS object.
      if (!hasDesktopChunkPrefix(line)) {
        if (this.active) throw Error('Interrupted desktop document transfer')
        if (!Number.isSafeInteger(this.limit) || this.limit < 1 || line.length > this.limit) {
          throw Error('Desktop document message exceeds transfer limit')
        }
        return { parts: [line], total: line.length }
      }
      let chunk, bytes
      const len = line.length
      // Fast path for canonical producer chunks ending with `,"data":"<base64>"}}`:
      // validate base64 directly in the received Buffer and parse only the ~100-byte shell.
      if (len > 128 && line[len - 1] === 0x7d && line[len - 2] === 0x7d && line[len - 3] === 0x22) {
        const keyPos = line.indexOf(DATA_KEY_COMMA, 16)
        if (keyPos > 0) {
          const dataStart = keyPos + 9
          const dataEnd = len - 3
          const decodedLen = canonicalBase64BytesLength(line, dataStart, dataEnd)
          if (decodedLen >= 1 && decodedLen <= DOCUMENT_CHUNK_BYTES) {
            const shell = line.toString('utf8', 0, dataStart) + line.toString('utf8', dataEnd)
            if (shell.indexOf('"data"') === shell.lastIndexOf('"data"')) {
              const envelope = JSON.parse(shell)
              const candidate = envelope.desktopChunk
              if (Object.keys(envelope).length === 1 && candidate && hasExactChunkKeys(candidate) &&
                candidate.data === '' && candidate.version === 1 &&
                typeof candidate.id === 'string' && candidate.id && candidate.id.length <= 128 &&
                Number.isSafeInteger(candidate.total) && candidate.total >= 1 && candidate.total <= this.limit &&
                Number.isSafeInteger(candidate.offset) && candidate.offset >= 0) {
                chunk = candidate
                bytes = Buffer.from(line.toString('latin1', dataStart, dataEnd), 'base64')
                if (bytes.length !== decodedLen)
                  throw Error('Invalid desktop document chunk encoding')
              }
            }
          }
        }
      }
      if (!chunk) {
        const envelope = JSON.parse(line.toString('utf8'))
        chunk = envelope.desktopChunk
        if (Object.keys(envelope).length !== 1 || !chunk || !hasExactChunkKeys(chunk) ||
          chunk.version !== 1 || typeof chunk.id !== 'string' || !chunk.id || chunk.id.length > 128 ||
          !Number.isSafeInteger(chunk.total) || chunk.total < 1 || chunk.total > this.limit ||
          !Number.isSafeInteger(chunk.offset) || chunk.offset < 0 || typeof chunk.data !== 'string' ||
          chunk.data.length > MAX_CHUNK_BASE64_CHARS) throw Error('Invalid desktop document chunk')
        const decodedLen = canonicalBase64DecodedLength(chunk.data)
        if (decodedLen < 1 || decodedLen > DOCUMENT_CHUNK_BYTES)
          throw Error('Invalid desktop document chunk encoding')
        bytes = Buffer.from(chunk.data, 'base64')
        if (bytes.length !== decodedLen)
          throw Error('Invalid desktop document chunk encoding')
      }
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
    } catch (error) {
      this.active = undefined
      throw error
    }
  }
}
