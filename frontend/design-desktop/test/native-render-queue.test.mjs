import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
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
