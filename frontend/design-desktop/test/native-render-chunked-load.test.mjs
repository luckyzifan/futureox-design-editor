import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import {
  NATIVE_RENDER_CHUNK_PROTOCOL_VERSION,
  NATIVE_RENDER_LOAD_CHUNK_BYTES,
  NATIVE_RENDER_MAX_DOCUMENT_BYTES,
  NativeRenderProcess,
  streamUtf8Chunks,
} from '../src/native-render.mjs'
import { DOCUMENT_BYTE_LIMIT } from '../src/document-capacity.mjs'
import { MAX_FRAME_BYTES } from '../src/security.mjs'

function chunkFixture(t, options = {}) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
  })
  const writes = []
  let lineCarry = ''
  const assembled = { active: null, loadedDocuments: [] }
  child.stdin.on('data', bytes => {
    lineCarry += bytes.toString('utf8')
    const lines = lineCarry.split('\n')
    lineCarry = lines.pop() ?? ''
    for (const line of lines) {
      if (!line) continue
      const msg = JSON.parse(line)
      writes.push(msg)
      if (options.autoRespond !== false) {
        if (msg.cmd === 'load') {
          assembled.loadedDocuments.push(msg.document)
          child.stdout.write(JSON.stringify({ type: 'loaded' }) + '\n')
        } else if (msg.cmd === 'loadChunk') {
          const chunk = Buffer.from(msg.chunk, 'base64')
          if (!assembled.active) {
            assembled.active = {
              uploadId: msg.uploadId,
              totalChunks: msg.totalChunks,
              totalBytes: msg.totalBytes,
              parts: [],
              received: 0,
            }
          }
          assembled.active.parts.push(chunk)
          assembled.active.received += chunk.length
          if (msg.index + 1 < msg.totalChunks) {
            child.stdout.write(JSON.stringify({
              type: 'loadChunkAck',
              uploadId: msg.uploadId,
              index: msg.index,
              receivedBytes: assembled.active.received,
            }) + '\n')
          } else {
            const full = Buffer.concat(assembled.active.parts).toString('utf8')
            assembled.loadedDocuments.push(full)
            assembled.active = null
            child.stdout.write(JSON.stringify({ type: 'loaded' }) + '\n')
          }
        } else if (msg.cmd === 'stats') {
          child.stdout.write(JSON.stringify({ type: 'stats', stats: { ok: true } }) + '\n')
        }
      }
    }
  })
  child.kill = signal => {
    queueMicrotask(() => {
      child.signalCode = signal
      child.emit('exit', null, signal)
      child.emit('close')
    })
    return true
  }
  const bridge = new NativeRenderProcess('/owned/design-render', undefined, 'cpu', {
    protocol: 'json',
    spawnProcess: () => child,
    ...options,
  })
  bridge.spawnProcess()
  t.after(() => bridge.stop())
  return { bridge, child, writes, assembled }
}

test('native render chunk transport contract covers DOCUMENT_BYTE_LIMIT while keeping every frame <= MAX_FRAME_BYTES', () => {
  assert.equal(NATIVE_RENDER_CHUNK_PROTOCOL_VERSION, 1)
  assert.equal(NATIVE_RENDER_MAX_DOCUMENT_BYTES, 512 * 1024 * 1024)
  assert.ok(DOCUMENT_BYTE_LIMIT <= NATIVE_RENDER_MAX_DOCUMENT_BYTES)
  // Base64 overhead of one chunk plus JSON envelope stays well below 64 MiB MAX_FRAME_BYTES.
  const worstChunkFrameBytes = Math.ceil(NATIVE_RENDER_LOAD_CHUNK_BYTES / 3) * 4 + 512
  assert.ok(worstChunkFrameBytes < MAX_FRAME_BYTES)
})

test('small documents stay on the single-frame fast load path', async t => {
  const f = chunkFixture(t, { loadChunkBytes: 1024, maxDocumentBytes: 8192 })
  const doc = JSON.stringify({ schemaVersion: 1, name: 'small-fast-path' })
  await f.bridge.load(doc)
  assert.equal(f.writes.length, 1)
  assert.equal(f.writes[0].cmd, 'load')
  assert.deepEqual(f.assembled.loadedDocuments, [doc])
})

test('documents above chunk threshold stream via bounded loadChunk frames and reassemble multi-byte UTF-8 bit-identically', async t => {
  const f = chunkFixture(t, { loadChunkBytes: 64, maxDocumentBytes: 4096 })
  const doc = JSON.stringify({
    schemaVersion: 1,
    title: '中文字体分块测试-🚀-'.repeat(16),
    payload: 'x'.repeat(200),
  })
  const expectedBytes = Buffer.byteLength(doc, 'utf8')
  assert.ok(expectedBytes > 64)

  // Queue a stats call immediately after starting the chunked load; it must
  // serialize cleanly after all chunks complete rather than interleaving.
  const loadPromise = f.bridge.load(doc)
  const statsPromise = f.bridge.stats()
  await loadPromise
  assert.deepEqual(await statsPromise, { ok: true })

  const chunkWrites = f.writes.filter(w => w.cmd === 'loadChunk')
  assert.equal(chunkWrites.length, Math.ceil(expectedBytes / 64))
  assert.equal(f.writes.at(-1).cmd, 'stats')
  const uploadId = chunkWrites[0].uploadId
  for (let i = 0; i < chunkWrites.length; i += 1) {
    assert.equal(chunkWrites[i].uploadId, uploadId)
    assert.equal(chunkWrites[i].index, i)
    assert.equal(chunkWrites[i].totalChunks, chunkWrites.length)
    assert.equal(chunkWrites[i].totalBytes, expectedBytes)
  }
  assert.deepEqual(f.assembled.loadedDocuments, [doc])
  assert.equal(f.bridge.pendingBytes, 0)
})

test('documents exceeding maxDocumentBytes (>512 MiB ceiling or session cap) fail closed with NATIVE_RENDER_TOO_LARGE', async t => {
  const f = chunkFixture(t, { loadChunkBytes: 64, maxDocumentBytes: 256 })
  await assert.rejects(
    f.bridge.load('x'.repeat(257)),
    error => error.code === 'NATIVE_RENDER_TOO_LARGE' && /NATIVE_RENDER_TOO_LARGE/.test(error.message),
  )
  assert.equal(f.writes.length, 0, 'Oversized document must fail before sending any frame')
  assert.throws(
    () => new NativeRenderProcess('/owned/design-render', undefined, 'cpu', { maxDocumentBytes: NATIVE_RENDER_MAX_DOCUMENT_BYTES + 1 }),
    /Invalid native render max document byte limit/,
  )
})

test('mismatched or error chunk acknowledgments fail closed and drop the child cleanly', async t => {
  const f = chunkFixture(t, { loadChunkBytes: 32, maxDocumentBytes: 1024, autoRespond: false })
  const pending = assert.rejects(f.bridge.load('a'.repeat(100)), /chunk acknowledgment mismatch/)
  // Wait for first chunk write
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.writes.length, 1)
  assert.equal(f.writes[0].cmd, 'loadChunk')
  // Send a forged/corrupted ack with wrong uploadId
  f.child.stdout.write(JSON.stringify({
    type: 'loadChunkAck',
    uploadId: 'wrong-upload-id',
    index: 0,
    receivedBytes: 32,
  }) + '\n')
  await pending
  assert.equal(f.bridge.closed, true)
})

test('the native upload accounts for the full request while its chunk gate is active', async t => {
  let bytes = 0, blocked = false
  const transferBudget = { reserve(size) {
    if (blocked) throw Object.assign(Error('busy'), { code: 'BUSY' })
    bytes += size
    return () => { bytes -= size }
  } }
  const f = chunkFixture(t, { transferBudget, loadChunkBytes: 64, maxDocumentBytes: 8192 })
  const doc = JSON.stringify({ name: '设计'.repeat(40) })
  const load = f.bridge.load(doc)
  assert.equal(bytes, Buffer.byteLength(doc))
  await load
  assert.equal(bytes, 0)
  const writes = f.writes.length
  blocked = true
  await assert.rejects(f.bridge.load(doc), { code: 'BUSY' })
  assert.equal(f.writes.length, writes)
})

test('streamUtf8Chunks matches Buffer.from slices byte-for-byte across multi-byte and surrogate-pair boundaries', () => {
  const sample = 'Aé中🚀🎨测试-abc-𐐷-日本語-\uD83D-end'.repeat(5)
  const expected = Buffer.from(sample, 'utf8')
  for (const chunkSize of [1, 2, 3, 4, 5, 7, 13, 64, expected.length, expected.length + 17]) {
    const chunks = []
    let prevReceived = 0
    for (const { slice, receivedBytes } of streamUtf8Chunks(sample, expected.length, chunkSize)) {
      const copy = Buffer.from(slice)
      const ref = expected.subarray(prevReceived, prevReceived + chunkSize)
      assert.deepEqual(copy, ref, `chunk mismatch at chunkSize=${chunkSize} offset=${prevReceived}`)
      assert.equal(receivedBytes, prevReceived + copy.length)
      prevReceived = receivedBytes
      chunks.push(copy)
    }
    assert.equal(prevReceived, expected.length)
    assert.deepEqual(Buffer.concat(chunks), expected)
  }
})
