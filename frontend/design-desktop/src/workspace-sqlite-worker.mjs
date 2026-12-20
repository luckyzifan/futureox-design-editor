// SQLite document codec for the Electron main process. Parsing and framing a
// saved document stays off the UI thread. This worker has no filesystem,
// network, or backend process.
import { isUtf8 } from 'node:buffer'
import { parentPort } from 'node:worker_threads'
import { inflateSync } from 'node:zlib'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_TRANSFER_BYTES, assertDocumentSerialization } from './document-capacity.mjs'
import { serializeDocumentJson } from './document-compact-json.mjs'

const RAW_RESPONSE_BYTES = 32 * 1024
const SWAR_MIN_RUN = 32

function isHex(b) {
  return (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66)
}

/** Borrow-free SWAR test (TAOCP Vol. 4A §7.1.3): returns true iff any of the
 * 4 bytes in `w` is an unescaped JSON control byte `< 0x20`. Setting bit 7 in
 * every lane before subtracting `0x20` guarantees zero cross-lane borrow. */
function wordHasControlByte(w) {
  const high = (w | 0x80808080) >>> 0
  return (((high - 0x20202020) | w) & 0x80808080) !== (0x80808080 | 0)
}

function assertNoControlBytes(buf, start, end) {
  let j = start
  const end4 = end - 3
  while (j < end4) {
    if (wordHasControlByte(buf.readUInt32LE(j))) throw Error('Invalid document')
    j += 4
  }
  while (j < end) {
    if (buf[j] < 0x20) throw Error('Invalid document')
    j++
  }
}

function scanJsonString(buf, i) {
  const len = buf.length
  while (i < len) {
    // Fast inline scan for short keys/values (< 32 bytes) to avoid view allocations
    // and guarantee O(N) total time even on documents with 100k+ short strings.
    const fastLimit = i + SWAR_MIN_RUN < len ? i + SWAR_MIN_RUN : len
    while (i < fastLimit) {
      const c = buf[i]
      if (c === 0x22) return i + 1
      if (c < 0x20) throw Error('Invalid document')
      if (c === 0x5c) break
      i++
    }
    if (i >= len) throw Error('Invalid document')
    if (buf[i] !== 0x5c) {
      // Long string run (e.g. embedded base64 media): use native memchr bounded
      // strictly to [i, quote) + borrow-free 32-bit SWAR control-byte check.
      const quote = buf.indexOf(0x22, i)
      if (quote < 0) throw Error('Invalid document')
      const relBs = buf.subarray(i, quote).indexOf(0x5c)
      const stop = relBs >= 0 ? i + relBs : quote
      assertNoControlBytes(buf, i, stop)
      if (stop === quote) return quote + 1
      i = stop
    }
    // Valid JSON escape sequence starting at backslash `i`.
    i++
    if (i >= len) throw Error('Invalid document')
    const e = buf[i]
    if (e === 0x22 || e === 0x5c || e === 0x2f || e === 0x62 || e === 0x66 || e === 0x6e || e === 0x72 || e === 0x74) {
      i++
      continue
    }
    if (e === 0x75) {
      if (i + 4 >= len || !isHex(buf[i + 1]) || !isHex(buf[i + 2]) || !isHex(buf[i + 3]) || !isHex(buf[i + 4]))
        throw Error('Invalid document')
      i += 5
      continue
    }
    throw Error('Invalid document')
  }
  throw Error('Invalid document')
}

function scanJsonNumber(buf, i) {
  const len = buf.length
  if (buf[i] === 0x2d) i++
  if (i >= len) throw Error('Invalid document')
  if (buf[i] === 0x30) {
    i++
  } else if (buf[i] >= 0x31 && buf[i] <= 0x39) {
    i++
    while (i < len && buf[i] >= 0x30 && buf[i] <= 0x39) i++
  } else {
    throw Error('Invalid document')
  }
  if (i < len && buf[i] === 0x2e) {
    i++
    if (i >= len || buf[i] < 0x30 || buf[i] > 0x39) throw Error('Invalid document')
    while (i < len && buf[i] >= 0x30 && buf[i] <= 0x39) i++
  }
  if (i < len && (buf[i] === 0x65 || buf[i] === 0x45)) {
    i++
    if (i < len && (buf[i] === 0x2b || buf[i] === 0x2d)) i++
    if (i >= len || buf[i] < 0x30 || buf[i] > 0x39) throw Error('Invalid document')
    while (i < len && buf[i] >= 0x30 && buf[i] <= 0x39) i++
  }
  return i
}

function assertValidJsonObjectBytes(buf, limit, locateResponseDocument = false) {
  if (buf.length > limit) throw Error('Document exceeds the available working-memory allowance')
  if (!isUtf8(buf) || (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf))
    throw Error('Invalid document')
  const len = buf.length
  const skipWs = idx => {
    while (idx < len) {
      const b = buf[idx]
      if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) break
      idx++
    }
    return idx
  }
  let i = skipWs(0)
  if (i >= len || buf[i] !== 0x7b) throw Error('Invalid document')
  const stack = [1]
  // 0: obj first key or '}', 1: obj key, 2: obj ':', 3: arr first val or ']', 4: val, 5: after val
  let state = 0
  // Only the envelope's result and that object's document can select a span.
  // Duplicate keys retain the ordinary decoder's behavior.
  let nextField, resultObject = false, seenResult = false, seenDocument = false, duplicate = false
  let documentStart = -1, documentEnd = -1
  const closeContainer = () => {
    if (stack.length === 3 && documentStart >= 0 && documentEnd < 0) documentEnd = i + 1
    if (stack.length === 2) resultObject = false
    i++
    stack.pop()
    state = 5
  }
  i++
  while (stack.length > 0) {
    i = skipWs(i)
    if (i >= len) throw Error('Invalid document')
    const c = buf[i]
    if (state === 0) {
      if (c === 0x7d) { closeContainer(); continue }
      state = 1
    }
    if (state === 1) {
      if (c !== 0x22) throw Error('Invalid document')
      const start = i
      i = scanJsonString(buf, i + 1)
      if (locateResponseDocument && (stack.length === 1 || (stack.length === 2 && resultObject))) {
        const key = JSON.parse(buf.toString('utf8', start, i))
        if (stack.length === 1 && key === 'result') {
          duplicate ||= seenResult
          seenResult = true
          nextField = 'result'
        } else if (stack.length === 2 && key === 'document') {
          duplicate ||= seenDocument
          seenDocument = true
          nextField = 'document'
        }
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
      if (c === 0x5d) { closeContainer(); continue }
      state = 4
    }
    if (state === 4) {
      if (nextField === 'result' && c === 0x7b) resultObject = true
      if (nextField === 'document' && c === 0x7b && documentStart < 0) documentStart = i
      nextField = undefined
      if (c === 0x7b) {
        if (stack.length >= 2048) throw Error('Invalid document')
        stack.push(1); i++; state = 0; continue
      }
      if (c === 0x5b) {
        if (stack.length >= 2048) throw Error('Invalid document')
        stack.push(2); i++; state = 3; continue
      }
      if (c === 0x22) { i = scanJsonString(buf, i + 1); state = 5; continue }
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
      i = scanJsonNumber(buf, i)
      state = 5
      continue
    }
    const top = stack[stack.length - 1]
    if (top === 1) {
      if (c === 0x2c) { i++; state = 1; continue }
      if (c === 0x7d) { closeContainer(); continue }
      throw Error('Invalid document')
    } else {
      if (c === 0x2c) { i++; state = 4; continue }
      if (c === 0x5d) { closeContainer(); continue }
      throw Error('Invalid document')
    }
  }
  if (skipWs(i) !== len) throw Error('Invalid document')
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
      const params = { ...message.params }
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
        assertValidJsonObjectBytes(documentBytes, DOCUMENT_BYTE_LIMIT)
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
        const frame = Buffer.allocUnsafe(total)
        prefix.copy(frame, 0)
        if (documentText !== null) {
          // Encode the document string directly into its final frame slot and
          // validate the exact written bytes; avoid a full temporary Buffer +
          // full-document Buffer.concat copy on every large JSON save.
          if (frame.write(documentText, prefix.length, documentLength, 'utf8') !== documentLength) {
            throw Error('Document exceeds the available working-memory allowance')
          }
          assertValidJsonObjectBytes(frame.subarray(prefix.length, prefix.length + documentLength), DOCUMENT_BYTE_LIMIT)
        } else {
          documentBytes.copy(frame, prefix.length)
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
      const response = JSON.parse(bytes.toString('utf8'))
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
