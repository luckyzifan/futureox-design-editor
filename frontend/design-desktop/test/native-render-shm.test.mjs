import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { closeSync, existsSync, ftruncateSync, openSync, readSync, statSync, writeSync } from 'node:fs'
import path from 'node:path'
import { FRAME_SLOT_BYTES, NativeRenderShmFrame } from '../src/native-render-shm.mjs'
import { NativeRenderProcess } from '../src/native-render.mjs'
const identity = { session: 'session-owned', id: 1, kind: 'frame' }
const raw = Uint8Array.from({ length: 96 }, (_, i) => (i * 71) % 256)
const metadata = { ...identity, type: 'frame', width: 6, height: 4, encoding: 'rgba8', stats: { label: '中文', frames: 1 } }
const header = (magic, metadataBytes, pixels) => {
  const bytes = Buffer.alloc(12)
  bytes.write(magic); bytes.writeUInt32LE(metadataBytes, 4); bytes.writeUInt32LE(pixels, 8)
  return bytes
}
const reply = (value, pixels = 0) => {
  const json = Buffer.from(JSON.stringify(value))
  const magic = value.type === 'frame' ? 'FRS1' : 'FRB1'
  return Buffer.concat([header(magic, json.length, value.type === 'frame' ? pixels : 0), json])
}
const slotHead = (slot, length) => {
  const bytes = Buffer.alloc(length)
  const fd = openSync(slot, 'r')
  try { readSync(fd, bytes, 0, length, 0) } finally { closeSync(fd) }
  return bytes
}
function fixture(t, options = {}) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null })
  const writes = [], signals = [], spawns = []
  child.stdin.on('data', bytes => writes.push(JSON.parse(bytes.toString())))
  child.kill = signal => { signals.push(signal); queueMicrotask(() => { child.signalCode = signal; child.emit('close') }); return true }
  const bridge = new NativeRenderProcess('/owned/design-render', undefined, 'cpu', { protocol: 'frb1', frameTransport: 'shm', spawnProcess: (...args) => { spawns.push(args); return child }, ...options })
  bridge.spawnProcess()
  t.after(() => bridge.stop())
  const args = spawns[0][1]
  const index = args.indexOf('--frame-shm')
  const slot = index < 0 ? undefined : args[index + 1]
  // Stand in for the renderer: store pixels where the slot puts them.
  const store = (pixels, length = pixels.length) => {
    const fd = openSync(slot, 'r+')
    try { writeSync(fd, pixels, 0, length, 0) } finally { closeSync(fd) }
  }
  // Feed the wire in small chunks so header and metadata accumulation is real.
  const feed = (bytes, parts = 3) => {
    for (let offset = 0; offset < bytes.length; offset += parts) child.stdout.write(bytes.subarray(offset, offset + parts))
  }
  return { bridge, child, writes, signals, spawns, slot, args, store, feed }
}
test('FRS1 frames read exact pixels from the host slot and stdout carries metadata only', async t => {
  const f = fixture(t)
  assert.equal(f.args.includes('--frame-shm'), true)
  assert.equal(path.basename(f.slot), 'frame.rgba')
  assert.equal(statSync(f.slot).size, FRAME_SLOT_BYTES)
  const loading = f.bridge.load('{}')
  const load = f.writes.at(-1)
  f.feed(reply({ session: load.session, id: load.id, type: 'loaded' }))
  await loading

  const pending = f.bridge.frame({ width: 6, height: 4 })
  const request = f.writes.at(-1)
  assert.equal(request.cmd, 'frame')
  f.store(raw)
  f.feed(reply({ ...metadata, session: request.session, id: request.id }, raw.length))
  const value = await pending
  assert.deepEqual(value.rgba, raw)
  assert.equal(value.encoding, 'rgba8')
  assert.equal(value.rgba.byteOffset, 0)
  assert.equal(value.rgba.buffer.byteLength, raw.length)
  assert.deepEqual(value.stats, metadata.stats)
  assert.equal(value.width, 6)
  assert.equal(value.height, 4)
  assert.deepEqual(slotHead(f.slot, raw.length), Buffer.from(raw))
})
test('control replies keep the FRB1 wire while a slot is active', async t => {
  const f = fixture(t)
  const stats = f.bridge.stats()
  const request = f.writes.at(-1)
  f.feed(reply({ session: request.session, id: request.id, type: 'stats', stats: { frames: 3 } }))
  assert.deepEqual(await stats, { frames: 3 })
  assert.deepEqual(slotHead(f.slot, 4), Buffer.alloc(4))
})
test('the slot is rewritten from offset 0 for every frame', async t => {
  const f = fixture(t)
  const other = Uint8Array.from({ length: 24 }, (_, i) => 255 - i)
  for (const [pixels, width, height] of [[raw, 6, 4], [other, 3, 2]]) {
    const pending = f.bridge.frame({ width, height })
    const request = f.writes.at(-1)
    f.store(pixels)
    f.feed(reply({ ...metadata, session: request.session, id: request.id, width, height }, pixels.length), 7)
    const value = await pending
    assert.deepEqual(value.rgba, pixels)
    assert.deepEqual(slotHead(f.slot, pixels.length), Buffer.from(pixels))
  }
})
test('invalid magic, oversized lengths and wire pixels fail closed', async t => {
  for (const corrupt of ['magic', 'metadata', 'pixels', 'wire']) {
    const f = fixture(t)
    const pending = assert.rejects(f.bridge.stats(), /protocol|limit|payload/)
    const request = f.writes.at(-1)
    const json = Buffer.from(JSON.stringify({ session: request.session, id: request.id, type: 'stats', stats: {} }))
    const wire = Buffer.concat([header('FRB1', json.length, 0), json])
    if (corrupt === 'magic') wire[0] |= 128
    if (corrupt === 'metadata') wire.writeUInt32LE(64 * 1024 + 1, 4)
    if (corrupt === 'pixels') wire.writeUInt32LE(FRAME_SLOT_BYTES + 1, 8)
    if (corrupt === 'wire') wire.writeUInt32LE(4, 8)
    f.child.stdout.write(wire)
    await pending
    assert.equal(f.bridge.closed, true)
    await f.bridge.stop()
    assert.equal(existsSync(path.dirname(f.slot)), false)
  }
})
test('declared pixels must match dimensions and the slot must be long enough', async t => {
  const mismatch = fixture(t)
  const pending = assert.rejects(mismatch.bridge.frame({ width: 6, height: 4 }), /pixels/)
  const request = mismatch.writes.at(-1)
  mismatch.store(raw)
  mismatch.feed(reply({ ...metadata, session: request.session, id: request.id, width: 7 }, raw.length))
  await pending
  assert.equal(mismatch.bridge.closed, true)

  // A truncated slot cannot satisfy the declared length.
  const short = fixture(t)
  const frame = assert.rejects(short.bridge.frame({ width: 6, height: 4 }), /Incomplete/)
  const id = short.writes.at(-1)
  short.store(raw.subarray(0, 8))
  const fd = openSync(short.slot, 'r+')
  try { ftruncateSync(fd, 8) } finally { closeSync(fd) }
  short.feed(reply({ ...metadata, session: id.session, id: id.id }, raw.length))
  await frame
  assert.equal(short.bridge.closed, true)
})
test('stop closes the slot and removes the temporary directory', async t => {
  const f = fixture(t)
  const slot = f.slot
  assert.equal(existsSync(path.dirname(slot)), true)
  await f.bridge.stop()
  assert.equal(existsSync(path.dirname(slot)), false)
  assert.deepEqual(f.signals, ['SIGTERM'])
})
test('stopping rejects the frame before closing a slot with a pending read', async t => {
  const f = fixture(t)
  const reading = Promise.withResolvers()
  f.bridge.readFrameSlot = () => reading.promise
  const frame = assert.rejects(f.bridge.frame({ width: 6, height: 4 }), /Bridge stopped/)
  const request = f.writes.at(-1)
  f.feed(reply({ ...metadata, session: request.session, id: request.id }, raw.length))

  const stopping = f.bridge.stop()
  try {
    await frame
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(existsSync(f.slot), true)
    assert.deepEqual(f.signals, ['SIGTERM'])
  } finally {
    reading.resolve(raw)
    await stopping
  }
  assert.equal(existsSync(path.dirname(f.slot)), false)
})
test('the default transport parses FRB1 and creates no files', async t => {
  const f = fixture(t, { frameTransport: undefined })
  assert.equal(f.slot, undefined)
  assert.equal(f.bridge.frameShm, false)
  const pending = f.bridge.stats()
  const request = f.writes.at(-1)
  f.feed(reply({ session: request.session, id: request.id, type: 'stats', stats: { ok: 1 } }))
  assert.deepEqual(await pending, { ok: 1 })
  // The slot never applies to the json protocol.
  const json = new NativeRenderProcess('x', undefined, 'cpu', { protocol: 'json', frameTransport: 'shm' })
  assert.equal(json.frameShm, false)
})
test('legacy JSON and default FRB1 launches leave the slot implementation unloaded', async t => {
  const nodeModule = await import('node:module')
  if (typeof nodeModule.registerHooks !== 'function') {
    t.skip('node:module registerHooks requires a newer Node release')
    return
  }
  const host = new URL('../src/native-render.mjs', import.meta.url).href
  const env = { ...process.env }
  delete env.CORE_FRAME_TRANSPORT
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import { registerHooks } from 'node:module'
    const host = new URL(process.argv[1])
    const slot = new URL('./native-render-shm.mjs', host).href
    let slotLoads = 0
    registerHooks({
      load(url, context, next) {
        if (url === slot) slotLoads++
        return next(url, context)
      },
    })
    const { NativeRenderProcess } = await import(host.href)
    assert.equal(slotLoads, 0)
    for (const protocol of [undefined, 'json', 'frb1']) {
      assert.strictEqual(new NativeRenderProcess('x', undefined, 'cpu', { protocol }).slotTransport, undefined)
    }
    assert.equal(slotLoads, 0)
    const active = new NativeRenderProcess('x', undefined, 'cpu', { protocol: 'frb1', frameTransport: 'shm' })
    assert.ok(active.slotTransport)
    assert.ok(slotLoads > 0)
  `, host], { encoding: 'utf8', env, timeout: 5000 })
  assert.ifError(run.error)
  assert.equal(run.status, 0, run.stderr)
})
test('the FRS1 reader keeps the declared header order and refuses stray bytes', () => {
  const meta = Buffer.from(JSON.stringify(metadata))
  const bytes = Buffer.concat([header('FRS1', meta.length, raw.length), meta])
  const frame = new NativeRenderShmFrame()
  for (let offset = 0; offset < bytes.length; offset += 5) frame.append(bytes.subarray(offset, offset + 5))
  const value = frame.decode(identity)
  assert.equal(value.pixels, raw.length)
  assert.deepEqual(value.reply, metadata)
  assert.throws(() => frame.append(Buffer.from([0])), /Unexpected/)
  // A control header that still declares pixels is rejected.
  assert.throws(() => new NativeRenderShmFrame().append(Buffer.concat([header('FRB1', meta.length, 8), meta])), /payload/)
  // Sequence identity is checked before any slot read.
  const encoded = new NativeRenderShmFrame()
  encoded.append(bytes)
  assert.throws(() => encoded.decode({ ...identity, id: 2 }), /sequence/)
})
