import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { NativeRenderProcess, NATIVE_RENDER_MAX_PENDING, NATIVE_RENDER_RESPONSE_BYTES } from '../src/native-render.mjs'
import { MAX_FRAME_BYTES } from '../src/security.mjs'

function fixture(t, options = {}) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, signalCode: null,
  })
  const writes = [], signals = []
  child.stdin.on('data', bytes => writes.push(JSON.parse(bytes.toString())))
  child.kill = signal => {
    signals.push(signal)
    queueMicrotask(() => { child.signalCode = signal; child.emit('exit', null, signal); child.emit('close') })
    return true
  }
  const bridge = new NativeRenderProcess('/owned/design-render', undefined, 'cpu', { protocol: 'json', spawnProcess: (_binary, args) => {
    assert.deepEqual(args, ['--serve', '--backend', 'cpu', '--serve-protocol', 'json'])
    return child
  }, ...options })
  bridge.spawnProcess()
  t.after(() => bridge.stop())
  const reply = value => child.stdout.write(JSON.stringify(value) + '\n')
  return { bridge, child, writes, signals, reply }
}

test('overlapping frame, stats and load requests retain FIFO ownership', async t => {
  const f = fixture(t)
  const frame = f.bridge.frame({ width: 1, height: 1 })
  const stats = f.bridge.stats()
  const load = f.bridge.load('{"id":"next"}')
  assert.deepEqual(f.writes.map(v => v.cmd), ['frame'])
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AQIDBA==', stats: { frames: 1 } })
  assert.equal((await frame).rgba, 'AQIDBA==')
  assert.deepEqual(f.writes.map(v => v.cmd), ['frame', 'stats'])
  f.reply({ type: 'stats', stats: { marker: 'owned' } })
  assert.deepEqual(await stats, { marker: 'owned' })
  f.reply({ type: 'loaded' }); await load
  assert.equal(f.bridge.pendingBytes, 0)
  assert.equal(f.bridge.queue.length, 0)
})

test('application error rejects only its request and advances the queue', async t => {
  const f = fixture(t)
  const bad = assert.rejects(f.bridge.frame({}), /invalid options/)
  const next = f.bridge.stats()
  f.reply({ type: 'error', message: 'invalid options' }); await bad
  f.reply({ type: 'stats', stats: { alive: true } })
  assert.deepEqual(await next, { alive: true })
  assert.equal(f.bridge.closed, false)
})

test('queue count is bounded and stop cancels active and queued requests', async t => {
  const f = fixture(t)
  const pending = Array.from({ length: NATIVE_RENDER_MAX_PENDING }, () => assert.rejects(f.bridge.stats(), /Bridge stopped/))
  await assert.rejects(f.bridge.stats(), /queue full/)
  assert.equal(f.writes.length, 1)
  await f.bridge.stop(); await Promise.all(pending)
  assert.equal(f.bridge.pendingBytes, 0)
  assert.equal(f.bridge.queue.length, 0)
  assert.deepEqual(f.signals, ['SIGTERM'])
})

test('timeout settles every request and retires the stalled child', async t => {
  const f = fixture(t, { timeoutMs: 20 })
  await Promise.all([assert.rejects(f.bridge.stats(), /timed out/), assert.rejects(f.bridge.frame({}), /timed out/)])
  await f.bridge.stop()
  assert.equal(f.bridge.pendingBytes, 0)
  assert.equal(f.bridge.closed, true)
  assert.deepEqual(f.signals, ['SIGTERM'])
})

test('malformed and unexpected completed replies fail closed', async t => {
  for (const response of ['{broken}\n', '{"type":"frame"}\n']) {
    const f = fixture(t)
    const rejected = assert.rejects(f.bridge.stats(), /Malformed native render response/)
    f.child.stdout.write(response); await rejected
    assert.equal(f.bridge.closed, true)
  }
})

test('split UTF-8 replies are decoded only after the full line arrives', async t => {
  const f = fixture(t), pending = f.bridge.stats()
  const bytes = Buffer.from(JSON.stringify({ type: 'stats', stats: { label: '中文' } }) + '\n')
  const split = bytes.indexOf(Buffer.from('中')) + 1
  f.child.stdout.write(bytes.subarray(0, split)); f.child.stdout.write(bytes.subarray(split))
  assert.deepEqual(await pending, { label: '中文' })
  assert.ok(f.child.stderr.listenerCount('data'), 'stderr must be continuously consumed')
})

test('oversized output is rejected before concatenation or JSON parsing', async t => {
  const f = fixture(t), rejected = assert.rejects(f.bridge.stats(), /response exceeded limit/)
  const part = Buffer.alloc(1024 * 1024, 32)
  for (let bytes = 0; bytes <= NATIVE_RENDER_RESPONSE_BYTES; bytes += part.length) f.child.stdout.write(part)
  await rejected
  assert.equal(f.bridge.bufferBytes, 0)
})

test('the JSON response cap leaves room for a maximum base64 RGBA frame', () => {
  const maximumRgba = 48 * 1024 * 1024
  const encoded = 4 * Math.ceil(maximumRgba / 3)
  assert.ok(NATIVE_RENDER_RESPONSE_BYTES >= encoded + 1024 * 1024)
  assert.ok(encoded > MAX_FRAME_BYTES - 1024 * 1024, 'base64 alone nearly fills the old cap')
})

test('a document above its session document budget is refused with a structured code', async t => {
  const f = fixture(t, { maxDocumentBytes: 256 })
  const error = await f.bridge.load('x'.repeat(257)).then(() => null, value => value)
  assert.equal(error?.code, 'NATIVE_RENDER_TOO_LARGE')
  assert.match(error.message, /256 byte limit/)
})

test('stdin failure rejects all outstanding work', async t => {
  const f = fixture(t)
  const pending = [assert.rejects(f.bridge.stats(), /pipe failed/), assert.rejects(f.bridge.frame({}), /pipe failed/)]
  f.child.stdin.emit('error', new Error('pipe failed'))
  await Promise.all(pending)
  assert.equal(f.bridge.pendingBytes, 0)
})

test('backpressure delays the next request even after its predecessor replies', async t => {
  const f = fixture(t)
  const write = f.child.stdin.write.bind(f.child.stdin)
  f.child.stdin.write = (...args) => { write(...args); return false }
  const first = f.bridge.stats(), second = f.bridge.stats()
  f.reply({ type: 'stats', stats: { sequence: 1 } }); await first
  assert.equal(f.writes.length, 1)
  f.child.stdin.emit('drain')
  assert.equal(f.writes.length, 2)
  f.reply({ type: 'stats', stats: { sequence: 2 } })
  assert.deepEqual(await second, { sequence: 2 })
})

test('exit waits for buffered stdout before settling the final response', async t => {
  const f = fixture(t), pending = f.bridge.stats()
  f.child.exitCode = 0; f.child.emit('exit', 0, null)
  await assert.rejects(f.bridge.load('{"id":"replacement"}'), /process is exiting/)
  f.reply({ type: 'stats', stats: { final: true } }); f.child.emit('close')
  assert.deepEqual(await pending, { final: true })
  assert.equal(f.bridge.closed, true)
})

test('the bridge rejects an invalid request bound instead of guessing one', () => {
  for (const timeoutMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '120000', null])
    assert.throws(() => new NativeRenderProcess('/owned/design-render', undefined, 'cpu', { timeoutMs }), /timeout/)
  assert.equal(new NativeRenderProcess('/owned/design-render', undefined, 'cpu').timeoutMs, 120_000)
  assert.equal(new NativeRenderProcess('/owned/design-render', undefined, 'cpu', { timeoutMs: 30_000 }).timeoutMs, 30_000)
})

test('queued requests start their per-request timer on dispatch and survive active compile heartbeats (#2686)', async t => {
  const f = fixture(t, { timeoutMs: 120, maxTimeoutMs: 1000 })
  const r1 = f.bridge.load('{"id":"compiling"}')
  const r2 = f.bridge.stats()
  const heartbeat = setInterval(() => {
    f.child.stderr.write('FUTUREOX_NATIVE_PROGRESS compiling\n')
  }, 40)
  try {
    // Wait past timeoutMs (120ms) while load is actively compiling with heartbeats.
    await new Promise(resolve => setTimeout(resolve, 220))
    assert.equal(f.bridge.closed, false, 'queued request must not time out while active request is emitting heartbeats')
    assert.deepEqual(f.signals, [])
    f.reply({ type: 'loaded' })
    await r1
    f.reply({ type: 'stats', stats: { ok: true } })
    assert.deepEqual(await r2, { ok: true })
  } finally {
    clearInterval(heartbeat)
  }
})

// Differential oracle for the single-frame encoder: stdin must receive exactly
// the bytes of the old `JSON.stringify(command) + '\n'` string, and the byte
// ledgers must charge exactly the old `Buffer.byteLength(...)` of that string.
const singleFrameCorpus = [
  { cmd: 'stats' },
  { cmd: 'frame', options: {}, pan: 0 },
  { cmd: 'frame', options: { label: '中文画板', title: '设计 🚀🎨', lone: '\ud800x\udbff', pair: '\ud83d\ude00', controls: '\u0000\u0001\u001f\u007f\n\t"\\' }, pan: -0 },
  { cmd: 'load', document: '' },
  { cmd: 'load', document: JSON.stringify({ name: '\u2028\u2029\ufeff', nested: { empty: '', list: [], object: {}, nothing: null } }) },
  { cmd: 'frame', options: { fill: 'x'.repeat(64 * 1024) }, pan: 0 },
  { cmd: 'frame', options: { fill: 'é'.repeat(1024 * 1024) }, pan: 0 },
  { cmd: 'load', document: 'x'.repeat(1024 * 1024) },
  { cmd: 'load', document: '中'.repeat(3 * 1024 * 1024) },
  { cmd: 'load', document: 'x'.repeat(8 * 1024 * 1024) },
  { cmd: 'load', document: 'x'.repeat(16 * 1024 * 1024) },
]

test('every single-frame write is the old UTF-8 JSON line and charges the old byte count', async t => {
  const f = fixture(t)
  const raw = []
  f.child.stdin.on('data', chunk => raw.push(chunk))
  for (const command of singleFrameCorpus) {
    const expected = Buffer.from(JSON.stringify(command) + '\n', 'utf8')
    const written = once(f.child.stdin, 'data')
    const pending = f.bridge.request('stats', command)
    await written
    assert.ok(raw.at(-1).equals(expected), `wire bytes differ for ${JSON.stringify(command).slice(0, 40)}`)
    assert.equal(f.bridge.pending.bytes, expected.length)
    assert.equal(f.bridge.pendingBytes, expected.length)
    f.reply({ type: 'stats', stats: {} })
    await pending
    assert.equal(f.bridge.pendingBytes, 0)
  }
  assert.equal(raw.length, singleFrameCorpus.length)
})

test('the 64 MiB bridge limit and the pending byte budget see the identical byte count', async t => {
  const f = fixture(t)
  const raw = []
  f.child.stdin.on('data', chunk => raw.push(chunk))
  // A JSON line of exactly MAX_FRAME_BYTES passes: the limit is `bytes - 1`.
  const atLimit = { cmd: 'load', document: 'x'.repeat(MAX_FRAME_BYTES - JSON.stringify({ cmd: 'load', document: '' }).length) }
  assert.equal(Buffer.byteLength(JSON.stringify(atLimit)), MAX_FRAME_BYTES)
  const written = once(f.child.stdin, 'data')
  const pending = f.bridge.request('stats', atLimit)
  await written
  assert.equal(raw.length, 1)
  assert.equal(raw[0].length, MAX_FRAME_BYTES + 1)
  assert.ok(raw[0].equals(Buffer.from(JSON.stringify(atLimit) + '\n', 'utf8')))
  assert.equal(f.bridge.pendingBytes, MAX_FRAME_BYTES + 1)
  // One more byte is refused before any write or charge.
  await assert.rejects(f.bridge.request('stats', { cmd: 'load', document: atLimit.document + 'x' }),
    { code: 'NATIVE_RENDER_TOO_LARGE', message: /64 MiB bridge limit/ })
  // A second frame at the limit overflows the 96 MiB pending budget the same way.
  await assert.rejects(f.bridge.request('stats', atLimit), { code: 'NATIVE_RENDER_BUSY', message: /byte budget exceeded/ })
  assert.equal(raw.length, 1)
  assert.equal(f.bridge.pendingBytes, MAX_FRAME_BYTES + 1)
  f.reply({ type: 'stats', stats: {} })
  await pending
  assert.equal(f.bridge.pendingBytes, 0)
})

test('a non-serializable command keeps its old `undefined` line and byte charge', async t => {
  const stdin = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdin, stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null })
  child.kill = signal => {
    queueMicrotask(() => { child.signalCode = signal; child.emit('close') })
    return true
  }
  const bridge = new NativeRenderProcess('/owned/design-render', undefined, 'cpu', { protocol: 'json', spawnProcess: () => child })
  bridge.spawnProcess()
  t.after(() => bridge.stop())
  const raw = []
  stdin.on('data', chunk => raw.push(chunk))
  // An already-flowing PassThrough emits this write synchronously, so listen first.
  const written = once(stdin, 'data')
  const pending = assert.rejects(bridge.request('stats', undefined), /Bridge stopped/)
  await written
  assert.deepEqual(raw, [Buffer.from('undefined\n')])
  assert.equal(bridge.pending.bytes, 10)
  assert.equal(bridge.pendingBytes, 10)
  await bridge.stop()
  await pending
})
