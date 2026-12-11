// SQLite document codec for the Electron main process. Parsing and framing a
// saved document stays off the UI thread. This worker has no filesystem,
// network, or backend process.
import { isUtf8 } from 'node:buffer'
import { parentPort } from 'node:worker_threads'
import { inflateSync } from 'node:zlib'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_TRANSFER_BYTES, assertDocumentSerialization } from './document-capacity.mjs'

const STREAM_VALIDATE_BYTES = 4 * 1024 * 1024

function isHex(b) {
  return (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66)
}

function scanJsonString(buf, i) {
  const len = buf.length
  while (i < len) {
    const c = buf[i]
    if (c === 0x22) return i + 1
    if (c < 0x20) throw Error('Invalid document')
    if (c === 0x5c) {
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
    i++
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

function assertValidJsonObjectBytes(buf, limit) {
  if (buf.length > limit) throw Error('Document exceeds the available working-memory allowance')
  if (buf.length < STREAM_VALIDATE_BYTES) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf)
    let parsed
    try { parsed = JSON.parse(text) } catch { throw Error('Invalid document') }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('Invalid document')
    assertDocumentSerialization(parsed, limit)
    return
  }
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
  i++
  while (stack.length > 0) {
    i = skipWs(i)
    if (i >= len) throw Error('Invalid document')
    const c = buf[i]
    if (state === 0) {
      if (c === 0x7d) { i++; stack.pop(); state = 5; continue }
      state = 1
    }
    if (state === 1) {
      if (c !== 0x22) throw Error('Invalid document')
      i = scanJsonString(buf, i + 1)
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
      if (c === 0x5d) { i++; stack.pop(); state = 5; continue }
      state = 4
    }
    if (state === 4) {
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
      if (c === 0x7d) { i++; stack.pop(); state = 5; continue }
      throw Error('Invalid document')
    } else {
      if (c === 0x2c) { i++; state = 4; continue }
      if (c === 0x5d) { i++; stack.pop(); state = 5; continue }
      throw Error('Invalid document')
    }
  }
  if (skipWs(i) !== len) throw Error('Invalid document')
}

function postOwnedFrame(id, wireBytes, frame) {
  const transferable = frame.byteOffset === 0 && frame.byteLength === frame.buffer.byteLength && !(frame.buffer instanceof SharedArrayBuffer)
    ? frame
    : new Uint8Array(frame)
  parentPort.postMessage({ id, wireBytes, frame: transferable }, [transferable.buffer])
}

function skipJsonWs(buf, i) {
  const len = buf.length
  while (i < len) {
    const b = buf[i]
    if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) break
    i++
  }
  return i
}

// Index just past the JSON value starting at `i`. Strings are skipped with the
// strict scanner; containers balance their own bracket type while skipping
// strings, so a bracket inside a string or a nested container never miscounts.
function scanJsonValueEnd(buf, i) {
  const len = buf.length
  i = skipJsonWs(buf, i)
  if (i >= len) throw Error('Invalid document')
  const c = buf[i]
  if (c === 0x22) return scanJsonString(buf, i + 1)
  if (c === 0x7b || c === 0x5b) {
    const open = c
    const close = open === 0x7b ? 0x7d : 0x5d
    let depth = 0
    while (i < len) {
      const ch = buf[i]
      if (ch === 0x22) { i = scanJsonString(buf, i + 1); continue }
      if (ch === open) depth++
      else if (ch === close) { depth--; if (depth === 0) return i + 1 }
      i++
    }
    throw Error('Invalid document')
  }
  if (c === 0x74) {
    if (i + 3 >= len || buf[i + 1] !== 0x72 || buf[i + 2] !== 0x75 || buf[i + 3] !== 0x65) throw Error('Invalid document')
    return i + 4
  }
  if (c === 0x66) {
    if (i + 4 >= len || buf[i + 1] !== 0x61 || buf[i + 2] !== 0x6c || buf[i + 3] !== 0x73 || buf[i + 4] !== 0x65) throw Error('Invalid document')
    return i + 5
  }
  if (c === 0x6e) {
    if (i + 3 >= len || buf[i + 1] !== 0x75 || buf[i + 2] !== 0x6c || buf[i + 3] !== 0x6c) throw Error('Invalid document')
    return i + 4
  }
  return scanJsonNumber(buf, i)
}

// Locate the raw byte span of `result.document` without parsing the document
// subtree. Only the envelope's direct keys are walked; every other value is
// skipped wholesale, so a nested "document" key can never be mistaken for it.
// Returns null when the shape is not a plain object document.
function extractResultDocumentSpan(buf) {
  const len = buf.length
  const readKey = (i) => {
    if (buf[i] !== 0x22) throw Error('Invalid document')
    const start = i + 1
    const end = scanJsonString(buf, start)
    return { key: buf.toString('utf8', start, end - 1), next: skipJsonWs(buf, end) }
  }
  let i = skipJsonWs(buf, 0)
  if (i >= len || buf[i] !== 0x7b) return null
  i++
  while (i < len) {
    i = skipJsonWs(buf, i)
    if (buf[i] === 0x7d) return null
    const { key, next } = readKey(i)
    if (buf[next] !== 0x3a) return null
    const valueStart = skipJsonWs(buf, next + 1)
    if (key === 'result') {
      if (buf[valueStart] !== 0x7b) return null
      let j = valueStart + 1
      while (j < len) {
        j = skipJsonWs(buf, j)
        if (buf[j] === 0x7d) return null
        const inner = readKey(j)
        if (buf[inner.next] !== 0x3a) return null
        const docStart = skipJsonWs(buf, inner.next + 1)
        if (inner.key === 'document') {
          if (buf[docStart] !== 0x7b) return null
          return { start: docStart, end: scanJsonValueEnd(buf, docStart) }
        }
        j = skipJsonWs(buf, scanJsonValueEnd(buf, docStart))
        if (buf[j] === 0x2c) { j++; continue }
        return null
      }
      return null
    }
    i = skipJsonWs(buf, scanJsonValueEnd(buf, valueStart))
    if (buf[i] === 0x2c) { i++; continue }
    return null
  }
  return null
}

parentPort.on('message', (message) => {
  try {
    if (message.op === 'encode-request') {
      const params = { ...message.params }
      let rawDocumentBytes = null
      if (Object.hasOwn(params, 'documentDeflate')) {
        const bytes = params.documentDeflate
        delete params.documentDeflate
        if (Object.hasOwn(params, 'documentJson') || !(bytes instanceof Uint8Array) ||
            !bytes.byteLength || bytes.byteLength > DOCUMENT_BYTE_LIMIT)
          throw Error('Invalid compressed document')
        const inflated = inflateSync(bytes, { maxOutputLength: DOCUMENT_BYTE_LIMIT, info: true })
        if (inflated.engine.bytesWritten !== bytes.byteLength) throw Error('Invalid compressed document')
        rawDocumentBytes = Buffer.from(inflated.buffer.buffer, inflated.buffer.byteOffset, inflated.buffer.byteLength)
        assertValidJsonObjectBytes(rawDocumentBytes, DOCUMENT_BYTE_LIMIT)
      } else if (Object.hasOwn(params, 'documentJson')) {
        const text = params.documentJson
        delete params.documentJson
        if (typeof text !== 'string') throw Error('Document exceeds the available working-memory allowance')
        rawDocumentBytes = Buffer.from(text, 'utf8')
        assertValidJsonObjectBytes(rawDocumentBytes, DOCUMENT_BYTE_LIMIT)
      }
      if (rawDocumentBytes) {
        const SENTINEL = '__FUTUREOX_RAW_DOC_SENTINEL__'
        params.document = SENTINEL
        const envelopeShell = { id: message.requestId, method: message.method, params, scheduling: true }
        assertDocumentSerialization(envelopeShell, DOCUMENT_TRANSFER_BYTES)
        const shellText = JSON.stringify(envelopeShell)
        const token = JSON.stringify(SENTINEL)
        const idx = shellText.indexOf(token)
        if (idx < 0) throw Error('Invalid document envelope')
        const prefix = Buffer.from(shellText.slice(0, idx), 'utf8')
        const suffix = Buffer.from(shellText.slice(idx + token.length), 'utf8')
        const total = prefix.length + rawDocumentBytes.length + suffix.length
        if (total > DOCUMENT_TRANSFER_BYTES) throw Error('Document exceeds the available working-memory allowance')
        const frame = Buffer.concat([prefix, rawDocumentBytes, suffix], total)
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
      // Zero-copy view over the transferred frame; Buffer.from(uint8) would copy.
      const bytes = Buffer.isBuffer(message.frame)
        ? message.frame
        : Buffer.from(message.frame.buffer, message.frame.byteOffset, message.frame.byteLength)
      if (bytes.length > DOCUMENT_TRANSFER_BYTES) throw Error('Document exceeds the available working-memory allowance')
      let span = null
      try { span = extractResultDocumentSpan(bytes) } catch { span = null }
      if (span && span.end - span.start >= 1024) {
        // Parse only the metadata shell (document replaced by null) and decode the
        // raw canonical document bytes once. This removes the previous
        // JSON.parse(whole frame) -> JSON.stringify(document) round-trip and keeps
        // the backend's exact serialized bytes for hash fidelity.
        const shellText = bytes.toString('utf8', 0, span.start) + 'null' + bytes.toString('utf8', span.end)
        const response = JSON.parse(shellText)
        response.result.documentJson = bytes.toString('utf8', span.start, span.end)
        delete response.result.document
        parentPort.postMessage({ id: message.id, response })
        return
      }
      const text = bytes.toString('utf8')
      const response = JSON.parse(text)
      const document = response?.result?.document
      if (document && typeof document === 'object' && !Array.isArray(document)) {
        response.result.documentJson = JSON.stringify(document)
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
