import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { Worker } from 'node:worker_threads'
import { jsonStringBytes, assertDocumentSerialization } from '../src/document-capacity.mjs'
import {
  DOCUMENT_CHUNK_BYTES,
  DocumentFrameAssembler,
  canonicalBase64DecodedLength,
  documentFrames,
  preparationWrites,
  PREPARATION_LINE_BYTES,
  isCanonicalBase64,
} from '../src/document-transport.mjs'
import { createWorkspaceSqliteCodec } from '../src/workspace-sqlite-worker-host.mjs'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

test('preparation counts LF against the native line cap and chunks at equality', () => {
  const max = 68 * 1024 * 1024
  assert.equal(PREPARATION_LINE_BYTES, max)
  const bytes = Buffer.alloc(max + 1, 97)
  const body = bytes.subarray(0, max - 1)
  const parts = [...preparationWrites(body, '1')]
  assert.equal(parts[0], body)
  assert.equal(parts[1].toString(), '\n')
  assert.equal(parts.length, 2)
  for (const size of [max, max + 1]) {
    // The first chunk proves selection of the bounded multipart route.
    const first = preparationWrites(bytes.subarray(0, size), '1').next().value
    assert.ok(first.length < max && first.at(-1) === 10)
    const { desktopChunk } = JSON.parse(first.toString())
    assert.equal(desktopChunk.total, size)
    assert.equal(desktopChunk.offset, 0)
    assert.equal(Buffer.from(desktopChunk.data, 'base64').length, DOCUMENT_CHUNK_BYTES)
  }
})

function referenceCanonicalBase64(data) {
  if (typeof data !== 'string' || !data.length) return { valid: false, length: -1 }
  const decoded = Buffer.from(data, 'base64')
  if (!decoded.length || decoded.toString('base64') !== data) return { valid: false, length: -1 }
  return { valid: true, length: decoded.length }
}

test('jsonStringBytes matches Buffer.byteLength(JSON.stringify(x)) across all 65536 UTF-16 code units', () => {
  for (let code = 0; code <= 0xffff; code++) {
    const ch = String.fromCharCode(code)
    const expected = Buffer.byteLength(JSON.stringify(ch), 'utf8')
    assert.equal(jsonStringBytes(ch), expected, `code unit 0x${code.toString(16)}`)
    assert.equal(jsonStringBytes(ch, expected), expected)
    assert.throws(() => jsonStringBytes(ch, expected - 1), /working-memory/)
  }
})

test('jsonStringBytes matches JSON.stringify across surrogate pairs, lone surrogates, escapes, and 64K block boundaries', () => {
  const tricky = [
    '',
    'plain-ascii',
    '"\\/\b\f\n\r\t\u0000\u0001\u001f\u007f',
    '中文日本語한국어¢€𐍈🧪🎨👨‍👩‍👧‍👦',
    '\ud800',
    '\udbff',
    '\udc00',
    '\udfff',
    '\ud800\udc00',
    '\udbff\udfff',
    '\udc00\ud800',
    '\ud800\ud83d\ude00\udfff',
    '\ud83d\ude00\ud800"',
    // Surrogate pair and lone surrogates straddling both 32768-unit and 65536-unit scan block boundaries.
    'a'.repeat(255) + '\ud83d\ude00' + '"\\\n\u0007',
    'a'.repeat(32767) + '\ud83d\ude00' + '"\\\n\u0007',
    'a'.repeat(32767) + '\ud800' + '\ud83d\ude00',
    'a'.repeat(65535) + '\ud83d\ude00' + '"\\\n\u0007',
    'a'.repeat(65535) + '\ud800' + 'x',
    'a'.repeat(65535) + '\ud800\ud800\udc00',
    '雪"\\\n\t\u0003😀\ud800\udfff'.repeat(9000),
  ]
  for (const sample of tricky) {
    const expected = Buffer.byteLength(JSON.stringify(sample), 'utf8')
    assert.equal(jsonStringBytes(sample), expected)
    const obj = { [sample.slice(0, 128)]: sample, nested: [sample, null, true, false, -0] }
    const expectedObj = Buffer.byteLength(JSON.stringify(obj), 'utf8')
    assert.equal(assertDocumentSerialization(obj, expectedObj), expectedObj)
    assert.throws(() => assertDocumentSerialization(obj, expectedObj - 1), /working-memory/)
  }
})

test('isCanonicalBase64 exhaustively matches Buffer base64 re-encode across all 1-byte and 2-byte trailing-bit combinations', () => {
  let validTwoPad = 0
  for (let i = 0; i < 64; i++) {
    for (let j = 0; j < 64; j++) {
      const candidate = `${ALPHABET[i]}${ALPHABET[j]}==`
      const ref = referenceCanonicalBase64(candidate)
      if (ref.valid) validTwoPad++
      assert.equal(canonicalBase64DecodedLength(candidate), ref.length, candidate)
      assert.equal(isCanonicalBase64(candidate, 1), ref.valid, candidate)
      assert.equal(isCanonicalBase64(candidate, 2), false, candidate)
    }
  }
  assert.equal(validTwoPad, 256)

  let validOnePad = 0
  for (let i = 0; i < 64; i++) {
    for (let j = 0; j < 64; j++) {
      const candidate = `A${ALPHABET[i]}${ALPHABET[j]}=`
      const ref = referenceCanonicalBase64(candidate)
      if (ref.valid) validOnePad++
      assert.equal(canonicalBase64DecodedLength(candidate), ref.length, candidate)
      assert.equal(isCanonicalBase64(candidate, 2), ref.valid, candidate)
      assert.equal(isCanonicalBase64(candidate, 1), false, candidate)
    }
  }
  assert.equal(validOnePad, 1024)

  // Every single-byte character 0..255 plus non-ASCII placed in each slot of a 4-char quantum.
  for (const code of [...Array.from({ length: 256 }, (_, k) => k), 0x100, 0x4e2d, 0xd800]) {
    const ch = String.fromCharCode(code)
    for (const candidate of [`${ch}AAA`, `A${ch}AA`, `AA${ch}A`, `AAA${ch}`, `${ch}A==`, `A${ch}==`, `AA${ch}=`]) {
      const ref = referenceCanonicalBase64(candidate)
      assert.equal(canonicalBase64DecodedLength(candidate), ref.length)
      assert.equal(isCanonicalBase64(candidate, ref.valid ? ref.length : 3), ref.valid)
    }
  }

  for (const invalid of ['', 'A', 'AA', 'AAA', 'AAAAA', '====', 'A===', 'AA=A', '=AAA', 'AA-A', 'AA_A', 'AA A', 'AAAA\n']) {
    assert.equal(canonicalBase64DecodedLength(invalid), -1, invalid)
    assert.equal(isCanonicalBase64(invalid, 1), false, invalid)
  }

  // Exercise the >=64-char word-table fast path across valid, non-canonical, and corrupt positions.
  const prefix64 = 'QUJD'.repeat(20)
  assert.equal(canonicalBase64DecodedLength(prefix64 + 'YQ=='), 61)
  assert.equal(canonicalBase64DecodedLength(prefix64 + 'YR=='), -1)
  assert.equal(canonicalBase64DecodedLength(prefix64 + 'AAE='), 62)
  assert.equal(canonicalBase64DecodedLength(prefix64 + 'AAB='), -1)
  assert.equal(canonicalBase64DecodedLength(prefix64 + 'AA-A'), -1)
  assert.equal(canonicalBase64DecodedLength('AAAA' + '!' + prefix64.slice(5)), -1)
  assert.equal(canonicalBase64DecodedLength('中' + prefix64.slice(1)), -1)
})

test('DocumentFrameAssembler rejects non-canonical trailing bits and over-chunk decoded sizes without re-encoding', () => {
  for (const nonCanonical of ['AB==', 'YR==', 'AAB=', 'AAH=', 'AAAA\n']) {
    const line = Buffer.from(JSON.stringify({
      desktopChunk: { version: 1, id: 'c1', total: 3, offset: 0, data: nonCanonical },
    }))
    assert.throws(() => new DocumentFrameAssembler(16).accept(line), /Invalid desktop document chunk/)
  }

  // CHUNK_BYTES is 1048576 (1 mod 3); 349526 unpadded 4-char blocks decode to CHUNK_BYTES + 2 bytes.
  const tooManyBytesInChunk = 'AAAA'.repeat(Math.ceil(DOCUMENT_CHUNK_BYTES / 3))
  const oversizedChunkLine = Buffer.from(JSON.stringify({
    desktopChunk: { version: 1, id: 'c2', total: DOCUMENT_CHUNK_BYTES + 2, offset: 0, data: tooManyBytesInChunk },
  }))
  assert.throws(
    () => new DocumentFrameAssembler(DOCUMENT_CHUNK_BYTES * 2).accept(oversizedChunkLine),
    /Invalid desktop document chunk encoding/,
  )

  const exactPayload = Buffer.alloc(DOCUMENT_CHUNK_BYTES * 2 + 2, 0xa5)
  const assembler = new DocumentFrameAssembler(exactPayload.length)
  let output
  for (const frame of documentFrames(exactPayload, 'ok-transfer', DOCUMENT_CHUNK_BYTES)) {
    output = assembler.accept(frame)
  }
  assert.deepEqual(output, exactPayload)

  // Fast-path chunk framing matches JSON.stringify byte-for-byte even with escaped transferId.
  const specialId = 'id-"quoted"\\中文'
  const sample = Buffer.alloc(DOCUMENT_CHUNK_BYTES + 17, 0x5a)
  const frames = [...documentFrames(sample, specialId, DOCUMENT_CHUNK_BYTES)]
  assert.equal(frames.length, 2)
  for (let i = 0; i < frames.length; i++) {
    const offset = i * DOCUMENT_CHUNK_BYTES
    const expectedLine = JSON.stringify({
      desktopChunk: {
        version: 1,
        id: specialId,
        total: sample.length,
        offset,
        data: sample.subarray(offset, offset + DOCUMENT_CHUNK_BYTES).toString('base64'),
      },
    }) + '\n'
    assert.equal(frames[i].toString('utf8'), expectedLine)
  }
  const assembler2 = new DocumentFrameAssembler(sample.length)
  let reassembled
  for (const frame of frames) reassembled = assembler2.accept(frame.subarray(0, frame.length - 1))
  assert.deepEqual(reassembled, sample)

  // Fast-path chunk decoder rejects unaligned bad base64 bytes and duplicate/forged "data" keys.
  const goodB64 = Buffer.alloc(192, 0x33).toString('base64')
  const badByteInLongChunk = Buffer.from(JSON.stringify({
    desktopChunk: { version: 1, id: 'bad-long', total: 192, offset: 0, data: goodB64.slice(0, 77) + '!' + goodB64.slice(78) },
  }))
  assert.throws(() => new DocumentFrameAssembler(1024).accept(badByteInLongChunk), /Invalid desktop document chunk/)
  const dupDataLine = Buffer.from(`{"desktopChunk":{"version":1,"id":"dup","total":192,"offset":0,"data":"${goodB64}","data":"${goodB64}"}}`)
  const validAsm = new DocumentFrameAssembler(1024)
  // Duplicate keys fall back to standard JSON.parse; exact length and data still match JSON.parse semantics.
  assert.equal(validAsm.accept(dupDataLine).length, 192)
})

test('workspace sqlite codec transfers only a private documentDeflate copy and preserves pooled Buffer slabs', async t => {
  const post = t.mock.method(Worker.prototype, 'postMessage')
  const codec = createWorkspaceSqliteCodec()
  try {
    const doc = {
      schemaVersion: 6,
      id: '20000000-0000-0000-0000-000000000002',
      name: '零拷贝压缩提交',
      payload: '画板数据'.repeat(16000),
      nodes: {},
    }
    const compressed = deflateSync(JSON.stringify(doc), { level: 1 })

    // 1. The worker receives a transferable copy, leaving the caller free to retry.
    const exact = new Uint8Array(compressed.byteLength)
    exact.set(compressed)
    assert.equal(exact.byteOffset, 0)
    assert.equal(exact.byteLength, exact.buffer.byteLength)
    const res1 = await codec.encodeRequest('deflate-exact', 'workspace.commit', {
      documentDeflate: exact,
      expectedRevision: null,
      mutationId: 'm-exact',
    })
    const [posted, transferred] = post.mock.calls.find(call => call.arguments[0].requestId === 'deflate-exact').arguments
    assert.equal(transferred.length, 1)
    assert.equal(transferred[0], posted.params.documentDeflate.buffer)
    assert.notEqual(transferred[0], exact.buffer)
    assert.equal(transferred[0].byteLength, 0, 'only private storage is detached by transfer')
    assert.deepEqual(exact, new Uint8Array(compressed))
    assert.deepEqual(JSON.parse(res1.frame.toString('utf8')).params.document, doc)

    // 2. Pooled subview copies only the slice and never detaches the shared backing slab.
    const slab = Buffer.alloc(compressed.byteLength + 64, 0x7f)
    compressed.copy(slab, 16)
    const subview = new Uint8Array(slab.buffer, slab.byteOffset + 16, compressed.byteLength)
    const res2 = await codec.encodeRequest('deflate-subview', 'workspace.commit', {
      documentDeflate: subview,
      expectedRevision: 1,
      mutationId: 'm-subview',
    })
    assert.equal(slab.byteLength, compressed.byteLength + 64, 'backing slab must remain attached')
    assert.equal(slab[0], 0x7f)
    assert.deepEqual(JSON.parse(res2.frame.toString('utf8')).params.document, doc)

    // 3. Invalid dual-field and empty payloads still reject cleanly.
    const untouched = new Uint8Array(compressed)
    await assert.rejects(
      codec.encodeRequest('deflate-both', 'workspace.commit', {
        documentDeflate: untouched,
        documentJson: '{}',
        expectedRevision: 1,
        mutationId: 'm-bad',
      }),
      /Invalid compressed document/,
    )
    assert.equal(untouched.byteLength, compressed.byteLength)
    await assert.rejects(
      codec.encodeRequest('deflate-empty', 'workspace.commit', {
        documentDeflate: new Uint8Array(0),
        expectedRevision: 1,
        mutationId: 'm-empty',
      }),
      /Invalid compressed document/,
    )
  } finally {
    await codec.close()
  }
})
