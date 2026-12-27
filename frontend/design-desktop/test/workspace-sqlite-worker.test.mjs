import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { performance } from 'node:perf_hooks'
import { Sidecar } from '../src/sidecar.mjs'
import { assertDocumentSerialization } from '../src/document-capacity.mjs'
import { createWorkspaceSqliteCodec, SQLITE_OFFTHREAD_BYTES } from '../src/workspace-sqlite-worker-host.mjs'

function document(extra = 8000) {
  const nodes = {}
  for (let i = 0; i < extra; i++) nodes[`n${i}`] = { id: `n${i}`, name: `layer ${i}`, x: i, y: 2, width: 100, height: 80 }
  return { schemaVersion: 6, id: '10000000-0000-0000-0000-000000000001', name: '本地设计', nodes }
}

async function eventLoopLag(work) {
  let max = 0
  let stop = false
  const pulse = () => {
    const start = performance.now()
    setImmediate(() => {
      max = Math.max(max, performance.now() - start)
      if (!stop) pulse()
    })
  }
  pulse()
  const started = performance.now()
  await work()
  const elapsed = performance.now() - started
  stop = true
  await new Promise((resolve) => setImmediate(resolve))
  return { max, elapsed }
}

test('large workspace commit frames are built off the caller and reject invalid documents', async () => {
  const codec = createWorkspaceSqliteCodec()
  try {
    const source = document()
    const documentJson = JSON.stringify(source)
    assert.ok(Buffer.byteLength(documentJson) >= SQLITE_OFFTHREAD_BYTES)
    const encoded = await codec.encodeRequest('req-1', 'workspace.commit', {
      documentJson, expectedRevision: null, mutationId: 'save_1',
    })
    const frame = JSON.parse(Buffer.from(encoded.frame).toString('utf8'))
    assert.equal(frame.id, 'req-1')
    assert.equal(frame.method, 'workspace.commit')
    assert.equal(frame.scheduling, true)
    assert.equal(frame.params.documentJson, undefined)
    assert.deepEqual(frame.params.document, source)
    assert.equal(frame.params.expectedRevision, null)
    assert.equal(frame.params.mutationId, 'save_1')
    assert.equal(encoded.wireBytes, Buffer.byteLength(JSON.stringify(frame)))
    await assert.rejects(codec.encodeRequest('req-2', 'workspace.commit', { documentJson: '[]', expectedRevision: 1, mutationId: 'm' }), /Invalid document/)
    await assert.rejects(codec.encodeRequest('req-3', 'workspace.commit', { documentJson: 'null', expectedRevision: 1, mutationId: 'm' }), /Invalid document/)
  } finally {
    await codec.close()
  }
})

test('large SQLite responses expose documentJson without a caller-side parse', async () => {
  const codec = createWorkspaceSqliteCodec()
  const source = document(2000)
  const documentJson = JSON.stringify(source).replace('{"schemaVersion":', '{ "schemaVersion": ')
  const payload = JSON.stringify({
    id: 'open-1',
    result: { id: source.id, name: source.name, revision: 2, deleted: false,
      metadata: { document: { name: 'unrelated' } }, document: '__TEST_RAW_DOCUMENT__' },
  }).replace('"__TEST_RAW_DOCUMENT__"', documentJson)
  assert.ok(Buffer.byteLength(payload) >= SQLITE_OFFTHREAD_BYTES)
  const process = new EventEmitter()
  process.stdin = new PassThrough()
  process.stdout = new PassThrough()
  process.stderr = new PassThrough()
  process.kill = () => {
    queueMicrotask(() => { process.emit('exit', 0, null); process.emit('close', 0, null) })
    return true
  }
  process.stdin.on('data', () => queueMicrotask(() => process.stdout.write(payload + '\n')))
  const sidecar = new Sidecar('/trusted/backend', '/trusted/recovery', {
    spawnProcess: () => process,
    sqliteCodec: codec,
    timeoutMs: 5000,
  })
  try {
    const opened = await sidecar.requestFrame('workspace.open', 'open-1', Buffer.from('{"id":"open-1","method":"workspace.open","params":{},"scheduling":true}'), 80)
    assert.equal(opened.document, undefined)
    assert.equal(opened.documentJson, documentJson)
    assert.deepEqual(opened.metadata.document, { name: 'unrelated' })
    assert.equal(opened.revision, 2)
  } finally {
    await sidecar.stop()
    await codec.close()
  }
})

test('a real codec worker frame reaches sidecar admission and the backend unchanged', async () => {
  const codec = createWorkspaceSqliteCodec()
  const child = new EventEmitter()
  Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
  child.kill = () => { queueMicrotask(() => { child.emit('exit', 0, null); child.emit('close', 0, null) }); return true }
  let received, input = ''
  child.stdin.on('data', bytes => {
    input += bytes.toString('utf8')
    if (!input.endsWith('\n')) return
    received = JSON.parse(input)
    input = ''
    queueMicrotask(() => child.stdout.write(JSON.stringify({ id: received.id, result: { revision: 1 } }) + '\n'))
  })
  const sidecar = new Sidecar('/trusted/backend', '/trusted/recovery', { spawnProcess: () => child, timeoutMs: 5000 })
  try {
    const source = document(1000)
    const encoded = await codec.encodeRequest('save-1', 'workspace.commit', {
      documentJson: JSON.stringify(source), expectedRevision: null, mutationId: 'save-once',
    })
    assert.deepEqual(await sidecar.requestFrame('workspace.commit', 'save-1', encoded.frame, encoded.wireBytes), { revision: 1 })
    assert.deepEqual(received.params.document, source)
    assert.equal(received.params.mutationId, 'save-once')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(sidecar.pendingBytes, 0)
  } finally {
    await sidecar.stop()
    await codec.close()
  }
})

test('workspace document framing reduces caller event-loop lag', async () => {
  const codec = createWorkspaceSqliteCodec()
  const documentJson = JSON.stringify(document(12000))
  const iterations = 3
  try {
    const inline = await eventLoopLag(async () => {
      for (let i = 0; i < iterations; i++) {
        const document = JSON.parse(documentJson)
        const envelope = { id: 'x', method: 'workspace.commit', params: { document, expectedRevision: 1, mutationId: 'm' }, scheduling: true }
        assertDocumentSerialization(envelope)
        JSON.stringify(envelope)
      }
    })
    await codec.encodeRequest('warm', 'workspace.commit', { documentJson, expectedRevision: 1, mutationId: 'm' })
    const worker = await eventLoopLag(async () => {
      for (let i = 0; i < iterations; i++) {
        await codec.encodeRequest(`req-${i}`, 'workspace.commit', { documentJson, expectedRevision: 1, mutationId: 'm' })
      }
    })
    console.log(JSON.stringify({
      bytes: Buffer.byteLength(documentJson),
      iterations,
      inlineMaxMs: Number(inline.max.toFixed(3)),
      inlineElapsedMs: Number(inline.elapsed.toFixed(3)),
      workerMaxMs: Number(worker.max.toFixed(3)),
      workerElapsedMs: Number(worker.elapsed.toFixed(3)),
    }))
    assert.ok(worker.max * 2 < inline.max, `main-thread lag ${worker.max.toFixed(1)}ms was not under half of inline ${inline.max.toFixed(1)}ms`)
  } finally {
    await codec.close()
  }
})

test('streaming byte validator frames >4 MiB documents without JSON.parse and rejects malformed inputs', async () => {
  const codec = createWorkspaceSqliteCodec()
  try {
    const bigBlob = 'data:image/png;base64,' + 'QUJD'.repeat(1_100_000)
    const source = {
      schemaVersion: 6,
      id: '10000000-0000-0000-0000-000000000099',
      name: '超大画布 "quoted" \\ slash \n newline 😀 \u001f',
      flags: [true, false, null, 0, -12.5, 1.25e6],
      assets: { hero: bigBlob },
      nodes: { n1: { id: 'n1', x: 0, y: 0, width: 100, height: 100 } },
    }
    const documentJson = JSON.stringify(source)
    assert.ok(Buffer.byteLength(documentJson, 'utf8') > 4 * 1024 * 1024)
    const encoded = await codec.encodeRequest('big-1', 'workspace.commit', {
      documentJson, expectedRevision: null, mutationId: 'big-save',
    })
    const parsedFrame = JSON.parse(Buffer.from(encoded.frame).toString('utf8'))
    assert.equal(parsedFrame.id, 'big-1')
    assert.equal(parsedFrame.params.document.id, source.id)
    assert.equal(parsedFrame.params.document.name, source.name)
    assert.equal(parsedFrame.params.document.assets.hero.length, bigBlob.length)

    const pad = ' '.repeat(4 * 1024 * 1024 + 64)
    await assert.rejects(
      codec.encodeRequest('big-arr', 'workspace.commit', { documentJson: `[${pad}]`, expectedRevision: 1, mutationId: 'm' }),
      /Invalid document/,
    )
    await assert.rejects(
      codec.encodeRequest('big-trunc', 'workspace.commit', { documentJson: `{"a":"${'x'.repeat(4 * 1024 * 1024 + 64)}"`, expectedRevision: 1, mutationId: 'm' }),
      /Invalid document/,
    )
    await assert.rejects(
      codec.encodeRequest('big-trail', 'workspace.commit', { documentJson: `{"a":1}${pad}extra`, expectedRevision: 1, mutationId: 'm' }),
      /Invalid document/,
    )
    await assert.rejects(
      codec.encodeRequest('big-bom', 'workspace.commit', { documentJson: `\ufeff{"a":1}${pad}`, expectedRevision: 1, mutationId: 'm' }),
      /Invalid document/,
    )
  } finally {
    await codec.close()
  }
})

test('multipart codec joins UTF-8 across owned and pooled views without detaching caller buffers', async () => {
  const codec = createWorkspaceSqliteCodec()
  try {
    const body = { name: '设计', text: 'x'.repeat(40000) }
    const payload = Buffer.from(JSON.stringify({ id: 'test', result: { document: body } }))
    const cut = payload.indexOf('设') + 1
    const start = payload.subarray(0, cut)
    const rest = new Uint8Array(payload.subarray(cut))
    const { response } = await codec.decodeResponse([start, rest])
    assert.deepEqual(JSON.parse(response.result.documentJson), body)
    // Caller-owned buffers remain intact so retries after worker failure can re-send them.
    assert.equal(rest.byteLength, payload.length - cut)
    assert.equal(payload.indexOf('设') + 1, cut)
    await assert.rejects(codec.decodeResponse([Buffer.from('{'), Buffer.from('bad')]))
  } finally {
    await codec.close()
  }
})

test('request framing does not collide with sentinel-shaped mutationId or arbitrary param values (#2635)', async () => {
  const { deflateSync } = await import('node:zlib')
  const codec = createWorkspaceSqliteCodec()
  try {
    const source = { schemaVersion: 6, id: 'doc-1', name: '设计', nodes: { a: { id: 'a' } } }
    const documentJson = JSON.stringify(source)
    const sentinelMutationId = '__FUTUREOX_RAW_DOC_SENTINEL__'

    const encodedJson = await codec.encodeRequest('req-sentinel-json', 'workspace.commit', {
      mutationId: sentinelMutationId,
      expectedRevision: 3,
      documentJson,
    })
    const parsedJson = JSON.parse(Buffer.from(encodedJson.frame).toString('utf8'))
    assert.equal(parsedJson.id, 'req-sentinel-json')
    assert.equal(parsedJson.method, 'workspace.commit')
    assert.equal(parsedJson.params.mutationId, sentinelMutationId)
    assert.equal(parsedJson.params.expectedRevision, 3)
    assert.deepEqual(parsedJson.params.document, source)
    assert.equal(parsedJson.scheduling, true)

    const encodedDeflate = await codec.encodeRequest('req-sentinel-deflate', 'workspace.commit', {
      mutationId: sentinelMutationId,
      documentDeflate: deflateSync(Buffer.from(documentJson, 'utf8')),
    })
    const parsedDeflate = JSON.parse(Buffer.from(encodedDeflate.frame).toString('utf8'))
    assert.equal(parsedDeflate.params.mutationId, sentinelMutationId)
    assert.deepEqual(parsedDeflate.params.document, source)

    // Also verify framing when params has no other fields besides documentJson
    const encodedOnlyDoc = await codec.encodeRequest('req-only-doc', 'workspace.commit', { documentJson })
    const parsedOnlyDoc = JSON.parse(Buffer.from(encodedOnlyDoc.frame).toString('utf8'))
    assert.deepEqual(parsedOnlyDoc.params, { document: source })
  } finally {
    await codec.close()
  }
})

test('SWAR JSON string scanner accepts multi-byte UTF-8 runs and rejects control bytes at every 4-byte lane', async () => {
  const codec = createWorkspaceSqliteCodec()
  try {
    // 0x80..0x9f continuation bytes immediately adjacent to 0x20 space must NOT
    // trigger false cross-lane borrows in the 32-bit SWAR control-byte check.
    const utf8Long = '€ '.repeat(64) + '设计😀 '.repeat(32) + 'escaped\\"\\\\\\u0041' + 'A'.repeat(128)
    const valid = { schemaVersion: 6, id: 'doc-swar', name: utf8Long, nodes: {} }
    const encoded = await codec.encodeRequest('swar-ok', 'workspace.commit', {
      documentJson: JSON.stringify(valid),
      expectedRevision: 1,
      mutationId: 'swar-1',
    })
    assert.deepEqual(JSON.parse(Buffer.from(encoded.frame).toString('utf8')).params.document, valid)

    // Unescaped control bytes (< 0x20) inside a long string (> 32 bytes) must be
    // rejected regardless of 4-byte alignment offset (0, 1, 2, 3) and byte value.
    for (const lane of [0, 1, 2, 3]) {
      for (const ctrl of [0x00, 0x09, 0x0a, 0x1f]) {
        const bad = `{"a":"${'A'.repeat(40 + lane)}${String.fromCharCode(ctrl)}${'B'.repeat(40)}"}`
        await assert.rejects(
          codec.encodeRequest(`swar-bad-${lane}-${ctrl}`, 'workspace.commit', { documentJson: bad }),
          /Invalid document/,
        )
      }
    }
    // Truncated escape inside a long string must also be rejected.
    await assert.rejects(
      codec.encodeRequest('swar-bad-esc', 'workspace.commit', {
        documentJson: `{"a":"${'A'.repeat(64)}\\u123"}`,
      }),
      /Invalid document/,
    )
  } finally {
    await codec.close()
  }
})

test('SWAR streaming validator handles UTF-8, escapes, and rejects control/bad-escape bytes at every alignment offset', async () => {
  const codec = createWorkspaceSqliteCodec()
  try {
    // >= 32 KiB valid document containing escapes, Unicode/emoji, and multi-byte UTF-8 across every mod-4 offset.
    const rich = {
      schemaVersion: 6,
      id: 'swar-valid',
      a: 'x'.repeat(1) + '中文😀"\\\n\t\r\u001f' + 'y'.repeat(10_000),
      bb: 'x'.repeat(2) + '日本語🧪"\\' + 'z'.repeat(10_000),
      ccc: 'x'.repeat(3) + '한국어🎨\\/' + 'w'.repeat(10_000),
      dddd: 'x'.repeat(4) + 'plain-ascii-run-'.repeat(1000),
      nums: [0, -0, 123456, -987.654, 1.5e-10, 2.5E+12, true, false, null],
      nodes: {},
    }
    const validJson = JSON.stringify(rich)
    assert.ok(Buffer.byteLength(validJson, 'utf8') >= 32 * 1024)
    const encoded = await codec.encodeRequest('swar-ok', 'workspace.commit', { documentJson: validJson })
    assert.deepEqual(JSON.parse(encoded.frame.toString('utf8')).params.document, JSON.parse(validJson))

    // Unescaped control bytes and malformed \u escapes at mod-4 offsets 0..3 inside a >= 32 KiB string must fail closed.
    const filler = 'a'.repeat(34_000)
    for (let padLen = 0; padLen < 4; padLen++) {
      const pad = 'p'.repeat(padLen)
      await assert.rejects(
        codec.encodeRequest(`swar-ctrl-${padLen}`, 'workspace.commit', {
          documentJson: `{"k":"${pad}${filler}\x1fend"}`,
        }),
        /Invalid document/,
      )
      await assert.rejects(
        codec.encodeRequest(`swar-hex-${padLen}`, 'workspace.commit', {
          documentJson: `{"k":"${pad}${filler}\\u123g"}`,
        }),
        /Invalid document/,
      )
      await assert.rejects(
        codec.encodeRequest(`swar-esc-${padLen}`, 'workspace.commit', {
          documentJson: `{"k":"${pad}${filler}\\x20"}`,
        }),
        /Invalid document/,
      )
    }
  } finally {
    await codec.close()
  }
})

test('#7662 reject invalid envelope keys and malformed short UTF-8 without poisoning subsequent requests', async () => {
  const codec = createWorkspaceSqliteCodec()
  try {
    for (const params of [[], JSON.parse('{"__proto__":1}')]) {
      await assert.rejects(codec.encodeRequest('invalid','workspace.open',params), /Invalid request parameters/)
    }
    await assert.rejects(codec.decodeResponse([Buffer.from('{"result":"'), Buffer.from([0xff]), Buffer.from('"}')]), /encoded data|UTF-8|utf-8/)
    const encoded = Buffer.from('{"result":"层"}')
    const {response} = await codec.decodeResponse([encoded.subarray(0,12),encoded.subarray(12)])
    assert.deepEqual(response,{result:'层'})
  } finally { await codec.close() }
})

test('SQLite encoding preserves compressed request bytes across retries including a failed encode', async t => {
  const { deflateSync } = await import('node:zlib')
  const codec = createWorkspaceSqliteCodec()
  t.after(() => codec.close())
  const source = document(2)
  const bytes = new Uint8Array(deflateSync(JSON.stringify(source))), original = bytes.slice()
  for (const id of ['first', 'second']) {
    const encoded = await codec.encodeRequest(id, 'workspace.commit', { documentDeflate: bytes })
    assert.deepEqual(JSON.parse(encoded.frame.toString()).params.document, source)
    assert.deepEqual(bytes, original)
  }
  const invalid = Uint8Array.of(1, 2, 3)
  await assert.rejects(codec.encodeRequest('bad', 'workspace.commit', { documentDeflate: invalid }))
  assert.deepEqual([...invalid], [1, 2, 3])
})

test('oversize SQLite timeout does not wrap to 1ms and a real timeout reports once per worker', async t => {
  const codec = createWorkspaceSqliteCodec({ timeoutMs: 3_000_000_000 })
  t.after(() => codec.close())
  const result = await codec.encodeRequest('ok', 'workspace.commit', { documentJson: '{}' })
  assert.equal(JSON.parse(result.frame.toString()).id, 'ok')
  const failures = []
  const stalled = createWorkspaceSqliteCodec({
    timeoutMs: 80, workerUrl: new URL('data:text/javascript,setInterval(()=>{},10000)'),
    onWorkerFailure: event => failures.push(event),
  })
  t.after(() => stalled.close())
  await Promise.all(['a','b'].map(id => assert.rejects(
    stalled.encodeRequest(id, 'workspace.commit', { documentJson: '{}' }), { code: 'BACKEND_TIMEOUT' },
  )))
  assert.deepEqual(failures, [{ reason: 'timeout', code: 'BACKEND_TIMEOUT' }])
})
