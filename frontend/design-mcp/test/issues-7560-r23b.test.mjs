import test from 'node:test'
import assert from 'node:assert/strict'
import { Duplex } from 'node:stream'
import { OperationBackend } from '../src/operation-backend.mjs'
import { isMetadataNodeId, metadataXml, normalizeNodeId } from '../src/figma-ids.mjs'
import { bearerAuthorized, inspectMediaDimensions } from '../src/figma-shared.mjs'
import { SocketDesignBackend } from '../src/socket-backend.mjs'
import { JsonLineReader } from '../src/framing.mjs'

const capabilities = {
  version: 1,
  methods: [
    { name: 'document.read', description: 'Read document', inputSchema: { type: 'object', properties: {} }, mutates: false },
    { name: 'document.edit', description: 'Edit document', inputSchema: { type: 'object', properties: {} }, mutates: true },
  ],
}

// ===========================================================================
// 1. OperationBackend target fence (#7560)
// ===========================================================================
test('#7560 OperationBackend rejects caller documentId/session overrides against pinned host target', async () => {
  const calls = []
  const target = { documentId: 'doc-pinned', session: 1 }
  const backend = new OperationBackend({
    capabilities,
    target,
    execute: async request => {
      calls.push(request)
      return { ok: true, method: request.method, documentId: request.documentId, session: request.session }
    },
  })

  // Mutating the original input target object after construction cannot weaken the fence.
  target.documentId = 'doc-MUTATED'
  target.session = 999

  // Default read inherits host-pinned target.
  const defaultRead = await backend.callTool('design_document_read', {})
  assert.equal(defaultRead.ok, true)
  assert.equal(calls.at(-1).documentId, 'doc-pinned')
  assert.equal(calls.at(-1).session, 1)

  // Read with matching explicit target succeeds.
  const matchingRead = await backend.callTool('design_document_read', { documentId: 'doc-pinned', session: 1 })
  assert.equal(matchingRead.ok, true)
  assert.equal(calls.length, 2)

  // Read with hijacked documentId or session fails closed BEFORE calling execute.
  const hijackReadDoc = await backend.callTool('design_document_read', { documentId: 'doc-HIJACKED', session: 1 })
  assert.equal(hijackReadDoc.ok, false)
  assert.equal(hijackReadDoc.error.code, 'target_mismatch')
  const hijackReadSession = await backend.callTool('design_document_read', { documentId: 'doc-pinned', session: 999 })
  assert.equal(hijackReadSession.ok, false)
  assert.equal(hijackReadSession.error.code, 'target_mismatch')
  assert.equal(calls.length, 2)

  // Write with hijacked documentId or session fails closed BEFORE calling execute.
  const hijackEdit = await backend.callTool('design_document_edit', {
    documentId: 'doc-HIJACKED',
    session: 999,
    expectedRevision: 1,
    params: {},
  })
  assert.equal(hijackEdit.ok, false)
  assert.equal(hijackEdit.error.code, 'target_mismatch')
  assert.equal(calls.length, 2)

  // Write with matching pinned documentId/session succeeds.
  const validEdit = await backend.callTool('design_document_edit', {
    documentId: 'doc-pinned',
    session: 1,
    expectedRevision: 5,
    params: {},
  })
  assert.equal(validEdit.ok, true)
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.at(-1), {
    method: 'document.edit',
    params: {},
    documentId: 'doc-pinned',
    session: 1,
    expectedRevision: 5,
  })
})

test('#7560 OperationBackend validates target shape on construction', () => {
  for (const badTarget of [null, 'doc-1', { documentId: '' }, { session: -1 }, { session: 1.5 }]) {
    assert.throws(
      () => new OperationBackend({ capabilities, target: badTarget, execute: async () => ({ ok: true }) }),
      TypeError,
    )
  }
})

// ===========================================================================
// 2. figma-ids.mjs normalizeNodeId & metadataXml (#7560)
// ===========================================================================
test('#7560 normalizeNodeId handles multi-segment hyphenated IDs completely', () => {
  assert.equal(isMetadataNodeId('T1-2-3'), true)
  assert.equal(normalizeNodeId('T1-2-3'), 'T1:2:3')
  assert.equal(isMetadataNodeId(normalizeNodeId('T1-2-3')), true)
  assert.equal(normalizeNodeId('1-2-3'), '1:2:3')
  assert.equal(normalizeNodeId('I1-2-3'), 'I1:2:3')
  assert.equal(normalizeNodeId('T1-2;3-4;5-6'), 'T1:2;3:4;5:6')
  assert.equal(normalizeNodeId('1-2-3-4-5'), '1:2:3:4:5')
  // Non-digit hyphens remain intact.
  assert.equal(normalizeNodeId('node-1'), 'node-1')
  assert.equal(normalizeNodeId('foo-bar'), 'foo-bar')
  assert.equal(normalizeNodeId(null), null)
})

test('#7560 metadataXml filters non-finite geometry and strips illegal XML 1.0 control characters', () => {
  const xml = metadataXml([
    {
      id: '1:1\u0000',
      name: 'Bad\u0000Name\u000b\u001f\uFFFE\uFFFF\uD800OK😀\t\n',
      kind: 'frame',
      transform: [1, 0, 0, 1, Number.NaN, Number.NEGATIVE_INFINITY],
      width: Number.POSITIVE_INFINITY,
      height: Number.NaN,
    },
    {
      id: '1:2',
      name: 'FallbackBounds',
      kind: 'rectangle',
      transform: [1, 0, 0, 1, Number.NaN, Number.POSITIVE_INFINITY],
      worldBounds: { x: 12, y: 34, width: 56, height: 78 },
    },
  ])

  assert.equal(xml.includes('NaN'), false, xml)
  assert.equal(xml.includes('Infinity'), false, xml)
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(xml), false, xml)
  assert.ok(xml.includes('<frame id="1:1" name="BadNameOK😀\t\n" />'), xml)
  assert.ok(xml.includes('<rectangle id="1:2" name="FallbackBounds" x="12" y="34" width="56" height="78" />'), xml)
})

// ===========================================================================
// 3. figma-shared.mjs SVG dimension sniffing & bearerAuthorized (#7560)
// ===========================================================================
test('#7560 inspectMediaDimensions parses root <svg> only, supports viewBox fallback, and rejects spoof/zero sizes', () => {
  const sniff = svg => inspectMediaDimensions(Buffer.from(svg, 'utf8'), 'image/svg+xml', { allowSvg: true })

  // Pure viewBox fallback
  assert.deepEqual(
    sniff('<svg viewBox="0 0 240 120"><path d="M0 0h10"/></svg>'),
    { width: 240, height: 120 },
  )
  // viewBox with child <rect> must NOT be spoofed by child dimensions
  assert.deepEqual(
    sniff('<svg viewBox="0 0 240 120"><rect width="10" height="10"/></svg>'),
    { width: 240, height: 120 },
  )
  // Comments before <svg> must NOT spoof width/height or fake <svg> tags
  assert.deepEqual(
    sniff('<!-- width="999" height="888" <svg width="999" height="888"> --><svg width="120" height="60"></svg>'),
    { width: 120, height: 60 },
  )
  // Unclosed comment fails closed
  assert.deepEqual(
    sniff('<!-- <svg width="120" height="60">'),
    { width: null, height: null },
  )
  // Zero / negative dimensions are rejected
  assert.deepEqual(sniff('<svg width="0" height="0"></svg>'), { width: null, height: null })
  assert.deepEqual(sniff('<svg width="0" height="0" viewBox="0 0 240 120"></svg>'), { width: null, height: null })
  assert.deepEqual(sniff('<svg width="-10" height="20"></svg>'), { width: null, height: null })
  assert.deepEqual(sniff('<svg viewBox="0 0 0 120"></svg>'), { width: null, height: null })

  // Percentage root width/height falls back to viewBox; stroke-width does not spoof width
  assert.deepEqual(
    sniff('<svg stroke-width="4" width="100%" height="100%" viewBox="-10, -20, 300, 150"></svg>'),
    { width: 300, height: 150 },
  )
  // XML declaration + DOCTYPE prolog + explicit dimensions
  assert.deepEqual(
    sniff('<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "svg11.dtd"><svg data-note="a>b" width="48px" height="32.5px"/>'),
    { width: 48, height: 32.5 },
  )
  // Non-SVG root element fails closed
  assert.deepEqual(
    sniff('<html><svg width="100" height="100"/></html>'),
    { width: null, height: null },
  )
  // Negative control: allowSvg defaults to false
  assert.deepEqual(
    inspectMediaDimensions(Buffer.from('<svg width="120" height="60"/>'), 'image/svg+xml'),
    { width: null, height: null },
  )
})

test('#7560 bearerAuthorized fails closed without throwing on missing or non-string tokens', () => {
  assert.equal(bearerAuthorized('Bearer secret', undefined), false)
  assert.equal(bearerAuthorized('Bearer secret', null), false)
  assert.equal(bearerAuthorized('Bearer secret', ''), false)
  assert.equal(bearerAuthorized('Bearer ', ''), false)
  assert.equal(bearerAuthorized('Bearer secret', 12345), false)
  assert.equal(bearerAuthorized(undefined, 'secret'), false)
  assert.equal(bearerAuthorized('Basic secret', 'secret'), false)
  assert.equal(bearerAuthorized('Bearer wrong', 'secret'), false)
  assert.equal(bearerAuthorized('Bearer secret', 'secret'), true)
})

// ===========================================================================
// 4. socket-backend.mjs constructor validation & async request rejection (#7560)
// ===========================================================================
test('#7560 SocketDesignBackend validates timeoutMs, connectTimeoutMs, and maxBytes', () => {
  const token = 'ephemeral-token-never-echo-12345678'
  const base = { endpoint: '/private/bridge.sock', sessionId: 'sid', token }

  for (const timeoutMs of [-5, 0, Number.NaN, Number.POSITIVE_INFINITY, '100']) {
    assert.throws(() => new SocketDesignBackend({ ...base, timeoutMs }), RangeError)
  }
  for (const connectTimeoutMs of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY, null]) {
    assert.throws(() => new SocketDesignBackend({ ...base, connectTimeoutMs }), RangeError)
  }
  for (const maxBytes of [-1, 0, 100, 1024.5, Number.NaN, Number.POSITIVE_INFINITY, '4096']) {
    assert.throws(() => new SocketDesignBackend({ ...base, maxBytes }), RangeError)
  }
})

test('#7560 SocketDesignBackend.request returns a rejected Promise on non-serializable payloads instead of throwing synchronously', async t => {
  const token = 'ephemeral-token-never-echo-12345678'
  let stream
  const transport = {
    validateEndpoint: async () => {},
    createConnection: () => {
      const reader = new JsonLineReader({
        onError: error => { throw error },
        onLine: line => {
          const req = JSON.parse(line)
          if (req.method === 'capabilities') {
            queueMicrotask(() => stream.push(JSON.stringify({
              id: req.id,
              result: { protocolVersion: 1, sessionId: 'sid', scope: 'read', capabilities, documentId: 'doc-1', session: 1, revision: 1 },
            }) + '\n'))
          } else {
            queueMicrotask(() => stream.push(JSON.stringify({
              id: req.id,
              result: { ok: true, echo: req.method },
            }) + '\n'))
          }
        },
      })
      stream = new Duplex({ read() {}, write(chunk, _enc, cb) { reader.push(chunk); cb() } })
      queueMicrotask(() => stream.emit('connect'))
      return stream
    },
  }
  const backend = new SocketDesignBackend({ endpoint: '/private/bridge.sock', sessionId: 'sid', token, transport })
  t.after(() => backend.close())
  await backend.connect()

  // BigInt payload MUST return a rejected Promise (never throw synchronously).
  let bigIntPromise
  assert.doesNotThrow(() => {
    bigIntPromise = backend.request('document.read', { bad: 1n })
  })
  assert.ok(bigIntPromise instanceof Promise)
  await assert.rejects(bigIntPromise, { code: 'invalid_params' })

  // Circular object payload MUST also return a rejected Promise.
  const circular = {}
  circular.self = circular
  let circularPromise
  assert.doesNotThrow(() => {
    circularPromise = backend.request('document.read', circular)
  })
  assert.ok(circularPromise instanceof Promise)
  await assert.rejects(circularPromise, { code: 'invalid_params' })

  // Connection remains healthy after serialization rejection.
  const okRes = await backend.request('document.read', { ok: true })
  assert.deepEqual(okRes, { ok: true, echo: 'document.read' })
})
