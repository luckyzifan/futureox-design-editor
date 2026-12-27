import test from 'node:test'
import assert from 'node:assert/strict'
import * as zlib from 'node:zlib'
import { JsonLineReader, isRequestId } from '../src/framing.mjs'
import { fileKeyForDocument, metadataXml } from '../src/figma-ids.mjs'
import { decodeRgbaPng, encodeRgbaPng, validPngHeader } from '../src/figma-png-codec.mjs'
import { OperationBackend } from '../src/operation-backend.mjs'
import { SketchCompatibilityBackend } from '../src/sketch-compat.mjs'

function makeChunk(type, data) {
  const tag = Buffer.from(type, 'latin1')
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  tag.copy(out, 4)
  data.copy(out, 8)
  out.writeUInt32BE(zlib.crc32(data, zlib.crc32(tag)) >>> 0, 8 + data.length)
  return out
}

test('#8077 framing rejects lone surrogates, whitespace-only IDs, and -0; preserves BOM byte accounting', () => {
  for (const bad of ['\uD800', '\uDC00', '   ', '\t', -0, -1, Number.NaN]) {
    assert.equal(isRequestId(bad), false, `expected reject for ${String(bad)}`)
  }
  assert.equal(isRequestId(0), true)
  assert.equal(isRequestId('req-1'), true)
  assert.equal(isRequestId('🎨'), true)

  const bomPayload = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"a":1}\n', 'utf8')])
  const fastFrames = []
  const fastReader = new JsonLineReader({
    onLine: (line, bytes) => fastFrames.push({ line, bytes }),
    onError: error => assert.fail(error.message),
  })
  fastReader.push(bomPayload)
  assert.equal(fastFrames.length, 1)
  assert.equal(Buffer.byteLength(fastFrames[0].line, 'utf8'), fastFrames[0].bytes)
  assert.equal(fastFrames[0].bytes, 10)

  const splitFrames = []
  const splitReader = new JsonLineReader({
    onLine: (line, bytes) => splitFrames.push({ line, bytes }),
    onError: error => assert.fail(error.message),
  })
  for (const byte of bomPayload) splitReader.push(Buffer.from([byte]))
  assert.deepEqual(splitFrames, fastFrames)
})

test('#8077 figma-ids validates sanitized XML IDs for non-empty/uniqueness, omits negative sizes, and avoids hyphen fileKey collisions', () => {
  assert.throws(() => metadataXml([{ id: '\u0000', name: 'EmptyAfterStrip', kind: 'frame' }]), { code: 'invalid_document_snapshot' })
  assert.throws(
    () => metadataXml([
      { id: 'n\u00001', name: 'A', kind: 'frame' },
      { id: 'n1', name: 'B', kind: 'frame' },
    ]),
    { code: 'invalid_document_snapshot' },
  )

  const xml = metadataXml([{ id: '1:2', name: 'Box', kind: 'rectangle', x: 10, y: 20, width: -50, height: -20 }])
  assert.equal(xml.includes('width='), false, xml)
  assert.equal(xml.includes('height='), false, xml)
  assert.ok(xml.includes('x="10" y="20"'), xml)

  const withHyphens = '12345678-1234-1234-1234-123456789012'
  const withoutHyphens = '12345678123412341234123456789012'
  assert.notEqual(fileKeyForDocument(withHyphens), fileKeyForDocument(withoutHyphens))
})

test('#8077 figma-png-codec rejects unknown critical chunks and truncated 33-byte bare headers', () => {
  const valid = encodeRgbaPng(2, 2, new Uint8Array(16).fill(255))
  assert.equal(validPngHeader(valid), true)
  assert.equal(validPngHeader(valid.subarray(0, 33)), false)

  const header = valid.subarray(0, 33)
  const rest = valid.subarray(33)
  const withUnknownCritical = Buffer.concat([header, makeChunk('CRIT', Buffer.from('bad')), rest])
  assert.throws(() => decodeRgbaPng(withUnknownCritical), /critical/i)
  assert.equal(validPngHeader(withUnknownCritical), false)

  const withNonAsciiChunk = Buffer.concat([header, makeChunk('1234', Buffer.from('bad')), rest])
  assert.throws(() => decodeRgbaPng(withNonAsciiChunk), /chunk type/i)
  assert.equal(validPngHeader(withNonAsciiChunk), false)

  const withAncillary = Buffer.concat([header, makeChunk('tEXt', Buffer.from('note\0ok')), rest])
  assert.equal(validPngHeader(withAncillary), true)
  assert.equal(decodeRgbaPng(withAncillary).width, 2)
})

test('#8077 sketch-comments hides reviews anchored on hidden library nodes, validates pagination completeness, and rejects control-char IDs', async () => {
  const DOC_ID = 'doc-8077'
  const SESSION = 3
  const REVISION = 7
  const hiddenAnchoredReview = {
    id: 'rev-hidden-node',
    pageId: 'page-visible',
    nodeId: 'lib-node-1',
    kind: 'comment',
    resolved: false,
    position: { x: 10, y: 20 },
    messages: [{ id: 'm1', author: 'Reviewer', text: 'secret library note', createdAt: 1 }],
  }
  const visibleReview = {
    id: 'rev-visible',
    pageId: 'page-visible',
    nodeId: 'vis-node-1',
    kind: 'comment',
    resolved: false,
    position: { x: 10, y: 20 },
    messages: [{ id: 'm2', author: 'Reviewer', text: 'visible note', createdAt: 2 }],
  }
  const docSummary = {
    id: DOC_ID,
    name: 'Comments Guard',
    libraries: { 'ext-lib-1': { name: 'External Library', pageId: 'page-lib', componentIds: ['lib-node-1'] } },
    pages: [
      { id: 'page-visible', name: 'Main', children: ['vis-node-1'] },
      { id: 'page-lib', name: 'External Library', children: ['lib-node-1'] },
    ],
  }
  const docFull = {
    ...docSummary,
    nodeCount: 2,
    nodes: {
      'vis-node-1': { id: 'vis-node-1', name: 'Card', kind: 'frame', children: [] },
      'lib-node-1': { id: 'lib-node-1', name: 'LibComp', kind: 'frame', children: [] },
    },
  }

  let reviewListResult = { items: [hiddenAnchoredReview, visibleReview], total: 2, nextOffset: null }
  const mutationCalls = []
  const backend = new OperationBackend({
    capabilities: {
      version: 1,
      methods: [
        { name: 'document.get', description: 'doc', mutates: false, inputSchema: { type: 'object' } },
        { name: 'review.list', description: 'list', mutates: false, inputSchema: { type: 'object' } },
        { name: 'review.reply', description: 'reply', mutates: true, inputSchema: { type: 'object' } },
        { name: 'review.edit', description: 'edit', mutates: true, inputSchema: { type: 'object' } },
        { name: 'review.delete', description: 'delete', mutates: true, inputSchema: { type: 'object' } },
      ],
    },
    scope: 'write',
    target: { documentId: DOC_ID, session: SESSION },
    execute: async request => {
      if (request.method === 'document.get') {
        return {
          ok: true,
          method: request.method,
          documentId: DOC_ID,
          session: SESSION,
          revision: REVISION,
          result: request.params?.includeNodes ? docFull : docSummary,
        }
      }
      if (request.method === 'review.list') {
        return {
          ok: true,
          method: request.method,
          documentId: DOC_ID,
          session: SESSION,
          revision: REVISION,
          result: reviewListResult,
        }
      }
      mutationCalls.push(request)
      return { ok: true, method: request.method, documentId: DOC_ID, session: SESSION, revision: REVISION + 1, result: {} }
    },
  })
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })

  // Single-thread read and list must both filter out hidden-library-node review.
  const single = await facade.callTool('get_comments', { annotationID: 'rev-hidden-node' })
  assert.equal(single.ok, false)
  assert.equal(single.error.code, 'not_found')

  const listed = await facade.callTool('get_comments', {})
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.result.threads.map(t => t.id), ['rev-visible'])

  // Write tools via verifyThread must reject reply/edit/delete on hidden-library-node review without mutating.
  const guards = { targetDocumentID: DOC_ID, expectedSession: SESSION, expectedRevision: REVISION }
  const replyRes = await facade.callTool('save_comment', { ...guards, annotationID: 'rev-hidden-node', text: 'hi' })
  assert.equal(replyRes.ok, false)
  assert.equal(replyRes.error.code, 'not_found')

  const editRes = await facade.callTool('edit_comment', { ...guards, annotationID: 'rev-hidden-node', messageID: 'm1', text: 'hi' })
  assert.equal(editRes.ok, false)
  assert.equal(editRes.error.code, 'not_found')

  const delRes = await facade.callTool('delete_comment', { ...guards, annotationID: 'rev-hidden-node' })
  assert.equal(delRes.ok, false)
  assert.equal(delRes.error.code, 'not_found')
  assert.equal(mutationCalls.length, 0)

  // Control chars in IDs fail closed.
  const badId = await facade.callTool('get_comments', { annotationID: 'bad\u0000id' })
  assert.equal(badId.ok, false)
  assert.equal(badId.error.code, 'invalid_params')

  // Silent truncation (nextOffset === null with items.length < total) fails closed.
  reviewListResult = { items: [visibleReview], total: 50, nextOffset: null }
  const truncated = await facade.callTool('get_comments', {})
  assert.equal(truncated.ok, false)
  assert.equal(truncated.error.code, 'invalid_comments_snapshot')

  // Invalid review.nodeId type fails closed.
  reviewListResult = { items: [{ ...visibleReview, nodeId: 12345 }], total: 1, nextOffset: null }
  const badNodeId = await facade.callTool('get_comments', {})
  assert.equal(badNodeId.ok, false)
  assert.equal(badNodeId.error.code, 'invalid_comments_snapshot')
})

test('#8077 sketch-layer-tree preserves UTF-16 surrogate pairs on truncation and ignores non-object layout', async () => {
  const DOC_ID = 'doc-tree-8077'
  const SESSION = 1
  const REVISION = 2
  const boundaryEmoji = 'A'.repeat(119) + '🎨'
  const doc = {
    id: DOC_ID,
    name: 'Surrogate & Layout',
    nodeCount: 2,
    pages: [{ id: 'p1', name: 'Page 1', children: ['t1', 'f1'] }],
    nodes: {
      t1: { id: 't1', name: boundaryEmoji, kind: 'text', text: boundaryEmoji, children: [] },
      f1: { id: 'f1', name: 'BadLayout', kind: 'frame', layout: 'not-an-object', children: [] },
    },
  }
  const backend = new OperationBackend({
    capabilities: {
      version: 1,
      methods: [{ name: 'document.get', description: 'doc', mutates: false, inputSchema: { type: 'object' } }],
    },
    scope: 'read',
    target: { documentId: DOC_ID, session: SESSION },
    execute: async () => ({ ok: true, method: 'document.get', documentId: DOC_ID, session: SESSION, revision: REVISION, result: doc }),
  })
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  const res = await facade.callTool('get_layer_tree_summary', {})
  assert.equal(res.ok, true)
  const text = res.result.text
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text), false, text)
  assert.equal(text.includes('\\ud83c'), false, text)
  assert.equal(text.includes('stack=undefined'), false, text)
  assert.equal(text.includes('gap=undefined'), false, text)
})
