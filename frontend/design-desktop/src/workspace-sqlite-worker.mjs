// SQLite document codec for the Electron main process. Parsing and framing a
// saved document stays off the UI thread. This worker has no filesystem,
// network, or backend process.
import { isUtf8 } from 'node:buffer'
import { parentPort } from 'node:worker_threads'
import { inflateSync } from 'node:zlib'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_TRANSFER_BYTES, assertDocumentSerialization } from './document-capacity.mjs'
import { serializeDocumentJson } from './document-compact-json.mjs'

const STREAM_VALIDATE_BYTES = 32 * 1024
const RAW_RESPONSE_BYTES = 32 * 1024
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

// Reusable container stack (1 = object, 2 = array). Message handling in this
// worker is strictly synchronous and non-reentrant.
const CONTAINER_STACK = new Uint8Array(2048)
const HEX_TABLE = new Uint8Array(256)
for (let b = 0x30; b <= 0x39; b++) HEX_TABLE[b] = 1
for (let b = 0x41; b <= 0x46; b++) HEX_TABLE[b] = 1
for (let b = 0x61; b <= 0x66; b++) HEX_TABLE[b] = 1

// 0 = ordinary valid JSON string byte (>=0x20, not ", not \), 1 = ", 2 = \, 3 = control (<0x20)
const STR_BYTE_CLASS = new Uint8Array(256)
for (let b = 0; b < 0x20; b++) STR_BYTE_CLASS[b] = 3
STR_BYTE_CLASS[0x22] = 1
STR_BYTE_CLASS[0x5c] = 2

function scanJsonString(buf, i, len, u32, u32Bias, u32Len) {
  for (;;) {
    let alignStop = u32 !== null && i >= u32Bias ? i + ((u32Bias - i) & 3) : len
    if (alignStop > len) alignStop = len
    while (i < alignStop) {
      const cls = STR_BYTE_CLASS[buf[i]]
      if (cls !== 0) {
        if (cls === 1) return i + 1
        if (cls === 3) throw Error('Invalid document')
        i++
        if (i >= len) throw Error('Invalid document')
        const e = buf[i]
        if (e === 0x22 || e === 0x5c || e === 0x2f || e === 0x62 || e === 0x66 || e === 0x6e || e === 0x72 || e === 0x74) {
          i++
          alignStop = u32 !== null && i >= u32Bias ? i + ((u32Bias - i) & 3) : len
          if (alignStop > len) alignStop = len
          continue
        }
        if (e === 0x75) {
          if (i + 4 >= len || !(HEX_TABLE[buf[i + 1]] & HEX_TABLE[buf[i + 2]] & HEX_TABLE[buf[i + 3]] & HEX_TABLE[buf[i + 4]]))
            throw Error('Invalid document')
          i += 5
          alignStop = u32 !== null && i >= u32Bias ? i + ((u32Bias - i) & 3) : len
          if (alignStop > len) alignStop = len
          continue
        }
        throw Error('Invalid document')
      }
      i++
    }
    if (i >= len) throw Error('Invalid document')
    // Aligned 4-byte SWAR scan (unrolled 4x = 16 bytes/iter): detects any byte
    // < 0x20, '"' (0x22), or '\\' (0x5c) with zero false positives/negatives.
    let wi = (i - u32Bias) >>> 2
    const wiEnd4 = u32Len - ((u32Len - wi) & 3)
    while (wi < wiEnd4) {
      const w0 = u32[wi], q0 = w0 ^ 0x22222222, s0 = w0 ^ 0x5c5c5c5c
      if ((((w0 - 0x20202020) & ~w0) | ((q0 - 0x01010101) & ~q0) | ((s0 - 0x01010101) & ~s0)) & 0x80808080) break
      const w1 = u32[wi + 1], q1 = w1 ^ 0x22222222, s1 = w1 ^ 0x5c5c5c5c
      if ((((w1 - 0x20202020) & ~w1) | ((q1 - 0x01010101) & ~q1) | ((s1 - 0x01010101) & ~s1)) & 0x80808080) { wi += 1; break }
      const w2 = u32[wi + 2], q2 = w2 ^ 0x22222222, s2 = w2 ^ 0x5c5c5c5c
      if ((((w2 - 0x20202020) & ~w2) | ((q2 - 0x01010101) & ~q2) | ((s2 - 0x01010101) & ~s2)) & 0x80808080) { wi += 2; break }
      const w3 = u32[wi + 3], q3 = w3 ^ 0x22222222, s3 = w3 ^ 0x5c5c5c5c
      if ((((w3 - 0x20202020) & ~w3) | ((q3 - 0x01010101) & ~q3) | ((s3 - 0x01010101) & ~s3)) & 0x80808080) { wi += 3; break }
      wi += 4
    }
    while (wi < u32Len) {
      const w = u32[wi], q = w ^ 0x22222222, s = w ^ 0x5c5c5c5c
      if ((((w - 0x20202020) & ~w) | ((q - 0x01010101) & ~q) | ((s - 0x01010101) & ~s)) & 0x80808080) break
      wi++
    }
    i = (wi << 2) + u32Bias
    let endWord = i + 4
    if (endWord > len) endWord = len
    while (i < endWord) {
      const cls = STR_BYTE_CLASS[buf[i]]
      if (cls !== 0) {
        if (cls === 1) return i + 1
        if (cls === 3) throw Error('Invalid document')
        i++
        if (i >= len) throw Error('Invalid document')
        const e = buf[i]
        if (e === 0x22 || e === 0x5c || e === 0x2f || e === 0x62 || e === 0x66 || e === 0x6e || e === 0x72 || e === 0x74) {
          i++
          break
        }
        if (e === 0x75) {
          if (i + 4 >= len || !(HEX_TABLE[buf[i + 1]] & HEX_TABLE[buf[i + 2]] & HEX_TABLE[buf[i + 3]] & HEX_TABLE[buf[i + 4]]))
            throw Error('Invalid document')
          i += 5
          break
        }
        throw Error('Invalid document')
      }
      i++
    }
    if (i >= len) throw Error('Invalid document')
  }
}

function scanJsonNumber(buf, i, len) {
  let c = buf[i]
  if (c === 0x2d) {
    i++
    if (i >= len) throw Error('Invalid document')
    c = buf[i]
  }
  if (c === 0x30) {
    i++
  } else if (c >= 0x31 && c <= 0x39) {
    i++
    while (i < len) {
      const d = buf[i]
      if (d < 0x30 || d > 0x39) break
      i++
    }
  } else {
    throw Error('Invalid document')
  }
  if (i < len && buf[i] === 0x2e) {
    i++
    if (i >= len || buf[i] < 0x30 || buf[i] > 0x39) throw Error('Invalid document')
    i++
    while (i < len) {
      const d = buf[i]
      if (d < 0x30 || d > 0x39) break
      i++
    }
  }
  if (i < len && (buf[i] === 0x65 || buf[i] === 0x45)) {
    i++
    if (i < len && (buf[i] === 0x2b || buf[i] === 0x2d)) i++
    if (i >= len || buf[i] < 0x30 || buf[i] > 0x39) throw Error('Invalid document')
    i++
    while (i < len) {
      const d = buf[i]
      if (d < 0x30 || d > 0x39) break
      i++
    }
  }
  return i
}

function assertValidJsonObjectBytes(buf, limit, locateResponseDocument = false, utf8Verified = false) {
  const len = buf.length
  if (len > limit) throw Error('Document exceeds the available working-memory allowance')
  if (!locateResponseDocument && len < STREAM_VALIDATE_BYTES) {
    const text = UTF8_DECODER.decode(buf)
    let parsed
    try { parsed = JSON.parse(text) } catch { throw Error('Invalid document') }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('Invalid document')
    assertDocumentSerialization(parsed, limit)
    return
  }
  if ((!utf8Verified && !isUtf8(buf)) || (len >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf))
    throw Error('Invalid document')
  const base = buf.byteOffset
  const alignedStart = (base + 3) & ~3
  const alignedEnd = (base + len) & ~3
  const u32Len = alignedEnd > alignedStart ? (alignedEnd - alignedStart) >>> 2 : 0
  const u32 = u32Len > 0 ? new Uint32Array(buf.buffer, alignedStart, u32Len) : null
  const u32Bias = alignedStart - base

  let i = 0
  while (i < len) {
    const b = buf[i]
    if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) break
    i++
  }
  if (i >= len || buf[i] !== 0x7b) throw Error('Invalid document')
  let depth = 1
  CONTAINER_STACK[0] = 1
  // 0: obj first key or '}', 1: obj key, 2: obj ':', 3: arr first val or ']', 4: val, 5: after val
  let state = 0
  // Only the envelope's result and that object's document can select a span.
  // Duplicate keys retain the ordinary decoder's behavior.
  let nextField, resultObject = false, seenResult = false, seenDocument = false, duplicate = false
  let documentStart = -1, documentEnd = -1
  i++
  while (depth > 0) {
    if (i >= len) throw Error('Invalid document')
    let c = buf[i]
    if (c <= 0x20) {
      while (i < len) {
        c = buf[i]
        if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break
        i++
      }
      if (i >= len) throw Error('Invalid document')
    }
    if (state === 0) {
      if (c === 0x7d) {
        if (depth === 3 && documentStart >= 0 && documentEnd < 0) documentEnd = i + 1
        if (depth === 2) resultObject = false
        i++
        depth--
        state = 5
        continue
      }
      state = 1
    }
    if (state === 1) {
      if (c !== 0x22) throw Error('Invalid document')
      const start = i
      i = scanJsonString(buf, i + 1, len, u32, u32Bias, u32Len)
      if (locateResponseDocument && (depth === 1 || (depth === 2 && resultObject))) {
        const key = JSON.parse(buf.toString('utf8', start, i))
        if (depth === 1 && key === 'result') {
          duplicate ||= seenResult
          seenResult = true
          nextField = 'result'
        } else if (depth === 2 && key === 'document') {
          duplicate ||= seenDocument
          seenDocument = true
          nextField = 'document'
        }
      }
      if (i < len && buf[i] === 0x3a) {
        i++
        state = 4
        continue
      }
      state = 2
      continue
    }
    if (state === 2) {
      if (c !== 0x3a) throw Error('Invalid document')
      i++
      state = 4
      continue
    }
    if (state === 3) {
      if (c === 0x5d) {
        if (depth === 3 && documentStart >= 0 && documentEnd < 0) documentEnd = i + 1
        if (depth === 2) resultObject = false
        i++
        depth--
        state = 5
        continue
      }
      state = 4
    }
    if (state === 4) {
      if (nextField !== undefined) {
        if (nextField === 'result' && c === 0x7b) resultObject = true
        else if (nextField === 'document' && c === 0x7b && documentStart < 0) documentStart = i
        nextField = undefined
      }
      if (c === 0x22) { i = scanJsonString(buf, i + 1, len, u32, u32Bias, u32Len); state = 5; continue }
      if (c === 0x7b) {
        if (depth >= 2048) throw Error('Invalid document')
        CONTAINER_STACK[depth++] = 1; i++; state = 0; continue
      }
      if (c === 0x5b) {
        if (depth >= 2048) throw Error('Invalid document')
        CONTAINER_STACK[depth++] = 2; i++; state = 3; continue
      }
      if (c === 0x74) {
        if (i + 3 >= len || buf[i + 1] !== 0x72 || buf[i + 2] !== 0x75 || buf[i + 3] !== 0x65) throw Error('Invalid document')
        i += 4; state = 5; continue
      }
      if (c === 0x66) {
        if (i + 4 >= len || buf[i + 1] !== 0x61 || buf[i + 2] !== 0x6c || buf[i + 3] !== 0x73 || buf[i + 4] !== 0x65) throw Error('Invalid document')
        i += 5; state = 5; continue
      }
      if (c === 0x6e) {
        if (i + 3 >= len || buf[i + 1] !== 0x75 || buf[i + 2] !== 0x6c || buf[i + 3] !== 0x6c) throw Error('Invalid document')
        i += 4; state = 5; continue
      }
      i = scanJsonNumber(buf, i, len)
      state = 5
      continue
    }
    const top = CONTAINER_STACK[depth - 1]
    if (top === 1) {
      if (c === 0x2c) { i++; state = 1; continue }
      if (c === 0x7d) {
        if (depth === 3 && documentStart >= 0 && documentEnd < 0) documentEnd = i + 1
        if (depth === 2) resultObject = false
        i++
        depth--
        state = 5
        continue
      }
      throw Error('Invalid document')
    } else {
      if (c === 0x2c) { i++; state = 4; continue }
      if (c === 0x5d) {
        if (depth === 3 && documentStart >= 0 && documentEnd < 0) documentEnd = i + 1
        if (depth === 2) resultObject = false
        i++
        depth--
        state = 5
        continue
      }
      throw Error('Invalid document')
    }
  }
  while (i < len) {
    const b = buf[i]
    if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) break
    i++
  }
  if (i !== len) throw Error('Invalid document')
  if (!duplicate && documentEnd > documentStart) return { start: documentStart, end: documentEnd }
}

function postOwnedFrame(id, wireBytes, frame) {
  const transferable = frame.byteOffset === 0 && frame.byteLength === frame.buffer.byteLength && !(frame.buffer instanceof SharedArrayBuffer)
    ? frame
    : new Uint8Array(frame)
  parentPort.postMessage({ id, wireBytes, frame: transferable }, [transferable.buffer])
}

parentPort.on('message', (message) => {
  try {
    if (message.op === 'encode-request') {
      const input = message.params
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.getPrototypeOf(input) !== Object.prototype || Object.hasOwn(input, '__proto__')) {
        throw Error('Invalid request parameters')
      }
      const params = { ...input }
      let documentBytes = null
      let documentText = null
      let documentLength = 0
      if (Object.hasOwn(params, 'documentDeflate')) {
        const bytes = params.documentDeflate
        delete params.documentDeflate
        if (Object.hasOwn(params, 'documentJson') || !(bytes instanceof Uint8Array) ||
            !bytes.byteLength || bytes.byteLength > DOCUMENT_BYTE_LIMIT)
          throw Error('Invalid compressed document')
        const inflated = inflateSync(bytes, { maxOutputLength: DOCUMENT_BYTE_LIMIT, info: true })
        if (inflated.engine.bytesWritten !== bytes.byteLength) throw Error('Invalid compressed document')
        documentBytes = Buffer.from(inflated.buffer.buffer, inflated.buffer.byteOffset, inflated.buffer.byteLength)
        documentLength = documentBytes.length
      } else if (Object.hasOwn(params, 'documentJson')) {
        const text = params.documentJson
        delete params.documentJson
        if (typeof text !== 'string') throw Error('Document exceeds the available working-memory allowance')
        const textBytes = Buffer.byteLength(text, 'utf8')
        if (textBytes > DOCUMENT_BYTE_LIMIT) throw Error('Document exceeds the available working-memory allowance')
        documentText = text
        documentLength = textBytes
      }
      if (documentBytes !== null || documentText !== null) {
        delete params.document
        const envelopeHead = { id: message.requestId, method: message.method, params, scheduling: true }
        assertDocumentSerialization(envelopeHead, DOCUMENT_TRANSFER_BYTES)
        const paramsJson = JSON.stringify(params)
        if (!paramsJson || paramsJson[0] !== '{' || paramsJson[paramsJson.length - 1] !== '}') {
          throw Error('Invalid document envelope')
        }
        const paramsBody = paramsJson.length === 2 ? '' : `${paramsJson.slice(1, -1)},`
        const headerParts = []
        if (message.requestId !== undefined) headerParts.push(`"id":${JSON.stringify(message.requestId)}`)
        if (message.method !== undefined) headerParts.push(`"method":${JSON.stringify(message.method)}`)
        const prefixText = `{${headerParts.length ? `${headerParts.join(',')},` : ''}"params":{${paramsBody}"document":`
        const suffixText = '},"scheduling":true}'
        const prefix = Buffer.from(prefixText, 'utf8')
        const suffix = Buffer.from(suffixText, 'utf8')
        const total = prefix.length + documentLength + suffix.length
        if (total > DOCUMENT_TRANSFER_BYTES) throw Error('Document exceeds the available working-memory allowance')
        // Exact unpooled backing store so postOwnedFrame always transfers zero-copy.
        const frame = Buffer.allocUnsafeSlow(total)
        prefix.copy(frame, 0)
        if (documentText !== null) {
          // Encode the document string directly into its final frame slot and
          // validate the exact written bytes; avoid a full temporary Buffer +
          // full-document Buffer.concat copy on every large JSON save.
          if (frame.write(documentText, prefix.length, documentLength, 'utf8') !== documentLength) {
            throw Error('Document exceeds the available working-memory allowance')
          }
          // `frame.write(..., 'utf8')` always emits valid UTF-8; skip the
          // redundant full-buffer isUtf8 scan while keeping BOM/JSON checks.
          assertValidJsonObjectBytes(frame.subarray(prefix.length, prefix.length + documentLength), DOCUMENT_BYTE_LIMIT, false, true)
        } else {
          documentBytes.copy(frame, prefix.length)
          assertValidJsonObjectBytes(frame.subarray(prefix.length, prefix.length + documentLength), DOCUMENT_BYTE_LIMIT)
        }
        suffix.copy(frame, prefix.length + documentLength)
        postOwnedFrame(message.id, total, frame)
        return
      }
      const envelope = { id: message.requestId, method: message.method, params, scheduling: true }
      const wireBytes = assertDocumentSerialization(envelope, DOCUMENT_TRANSFER_BYTES)
      const frame = Buffer.from(JSON.stringify(envelope))
      if (frame.length > DOCUMENT_TRANSFER_BYTES) throw Error('Document exceeds the available working-memory allowance')
      postOwnedFrame(message.id, wireBytes, frame)
      return
    }
    if (message.op === 'decode-response') {
      const { parts } = message
      if (!Array.isArray(parts) || !parts.length) throw Error('Invalid response')
      let total = 0
      for (const part of parts) {
        if (!(part instanceof Uint8Array) || !part.byteLength) throw Error('Invalid response')
        total += part.byteLength
        if (total > DOCUMENT_TRANSFER_BYTES) throw Error('Document exceeds the available working-memory allowance')
      }
      const bytes = parts.length === 1
        ? Buffer.from(parts[0].buffer, parts[0].byteOffset, total)
        : Buffer.concat(parts, total)
      const span = bytes.length >= RAW_RESPONSE_BYTES
        ? assertValidJsonObjectBytes(bytes, DOCUMENT_TRANSFER_BYTES, true)
        : null
      if (span) {
        if (span.end - span.start > DOCUMENT_BYTE_LIMIT)
          throw Error('Document exceeds the available working-memory allowance')
        const shell = bytes.toString('utf8', 0, span.start) + 'null' + bytes.toString('utf8', span.end)
        const response = JSON.parse(shell)
        response.result.documentJson = bytes.toString('utf8', span.start, span.end)
        delete response.result.document
        parentPort.postMessage({ id: message.id, response })
        return
      }
      // The large-frame scanner already validates UTF-8. Match its strict
      // behavior for small frames without forcing all responses through it.
      const response = JSON.parse(bytes.length < RAW_RESPONSE_BYTES ? UTF8_DECODER.decode(bytes) : bytes.toString('utf8'))
      const document = response?.result?.document
      if (document && typeof document === 'object' && !Array.isArray(document)) {
        response.result.documentJson = serializeDocumentJson(document)
        delete response.result.document
      }
      parentPort.postMessage({ id: message.id, response })
      return
    }
    throw Error('Unsupported SQLite worker operation')
  } catch (error) {
    parentPort.postMessage({ id: message.id, error: String(error?.message || error).slice(0, 4096) })
  }
})
