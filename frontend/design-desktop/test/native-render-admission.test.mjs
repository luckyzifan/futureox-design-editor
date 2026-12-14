import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NativeRenderProcess, NATIVE_RENDER_MAX_PENDING, registerNativeRender, selectNativeRenderAdmission } from '../src/native-render.mjs'

function fixture(t, options = {}) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, signalCode: null,
  })
  const writes = []
  child.stdin.on('data', bytes => writes.push(JSON.parse(bytes.toString())))
  child.kill = signal => {
    queueMicrotask(() => { child.signalCode = signal; child.emit('exit', null, signal); child.emit('close') })
    return true
  }
  const bridge = new NativeRenderProcess('/owned/design-render', undefined, 'cpu', { protocol: 'json', spawnProcess: () => child, ...options })
  bridge.spawnProcess()
  t.after(() => bridge.stop())
  const reply = value => child.stdout.write(JSON.stringify(value) + '\n')
  return { bridge, child, writes, reply }
}

const rejection = promise => promise.then(
  () => { throw new Error('expected the request to be rejected') },
  error => error,
)

test('a rejected replacement leaves an admitted preview and its byte accounting intact', async t => {
  const f = fixture(t, { admission: 'coalesce' })
  const active = f.bridge.stats()
  const waiting = f.bridge.frame({ tag: 'waiting' }, 0, 'preview')
  const charged = f.bridge.pendingBytes
  const cyclic = {}
  cyclic.self = cyclic
  await assert.rejects(f.bridge.frame(cyclic, 0, 'preview'), /circular|cyclic/i)
  assert.equal(f.bridge.queueDepth, 2)
  assert.equal(f.bridge.pendingBytes, charged)
  f.reply({ type: 'stats', stats: {} })
  await active
  assert.equal(f.writes[1].options.tag, 'waiting')
  f.reply({ type: 'frame', frame: {} })
  await waiting
  assert.equal(f.bridge.pendingBytes, 0)
})

test('the default policy keeps the FIFO refusal for preview frames', async t => {
  const f = fixture(t)
  const pending = Array.from({ length: NATIVE_RENDER_MAX_PENDING }, () => assert.rejects(f.bridge.stats(), /Bridge stopped/))
  const refused = await rejection(f.bridge.frame({ tag: 'preview' }, 0, 'preview'))
  assert.match(refused.message, /queue full/)
  assert.equal(refused.code, 'QUEUE_FULL')
  assert.equal(f.bridge.queueDepth, NATIVE_RENDER_MAX_PENDING)
  await f.bridge.stop(); await Promise.all(pending)
})

test('coalesce keeps one latest preview slot without touching the active request', async t => {
  const f = fixture(t, { admission: 'coalesce' })
  const active = f.bridge.frame({ tag: 1 }, 0, 'preview')
  const stale = rejection(f.bridge.frame({ tag: 2 }, 0, 'preview'))
  const latest = f.bridge.frame({ tag: 3 }, 0, 'preview')
  const error = await stale
  assert.equal(error.code, 'SUPERSEDED')
  assert.match(error.message, /superseded/)
  // Only the active first frame has been written; the newest preview waits in
  // its single slot and the superseded one released its bytes.
  assert.equal(f.writes.length, 1)
  assert.deepEqual(f.writes[0].options, { tag: 1 })
  assert.equal(f.bridge.queueDepth, 2)
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: { frames: 1 } })
  assert.equal((await active).width, 1)
  assert.equal(f.writes.length, 2)
  assert.deepEqual(f.writes[1].options, { tag: 3 })
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: { frames: 2 } })
  assert.equal((await latest).width, 1)
  assert.equal(f.bridge.pendingBytes, 0)
})

test('coalesce never drops an exact or export request and never refuses it for previews', async t => {
  const f = fixture(t, { admission: 'coalesce' })
  // One active + seven queued exact frames fill the bound in FIFO order.
  const active = f.bridge.frame({ tag: 0 })
  const queued = Array.from({ length: NATIVE_RENDER_MAX_PENDING - 1 }, (_, index) => f.bridge.frame({ tag: index + 1 }))
  assert.equal(f.bridge.queueDepth, NATIVE_RENDER_MAX_PENDING)
  // With no queued preview to yield, a new preview is still refused rather
  // than displacing exact work.
  const refused = await rejection(f.bridge.frame({ tag: 'preview' }, 0, 'preview'))
  assert.equal(refused.code, 'QUEUE_FULL')
  assert.equal(f.bridge.queueDepth, NATIVE_RENDER_MAX_PENDING)
  // A queued preview yields its slot to an exact request while every exact
  // frame keeps its position.
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: {} })
  await active
  const preview = rejection(f.bridge.frame({ tag: 'preview-2' }, 0, 'preview'))
  assert.equal(f.bridge.queueDepth, NATIVE_RENDER_MAX_PENDING)
  const exact = f.bridge.frame({ tag: 'exact-2' })
  assert.equal((await preview).code, 'SUPERSEDED')
  assert.equal(f.bridge.queueDepth, NATIVE_RENDER_MAX_PENDING)
  assert.equal(f.writes.length, 2)
  assert.deepEqual(f.writes[1].options, { tag: 1 })
  // Drain the FIFO: every queued exact frame still runs, in order, then the
  // newest exact frame, and each reply settles only its own request.
  for (let frame = 1; frame < NATIVE_RENDER_MAX_PENDING; frame++) {
    f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: {} })
    await queued[frame - 1]
    assert.deepEqual(f.writes[f.writes.length - 1].options, frame === NATIVE_RENDER_MAX_PENDING - 1 ? { tag: 'exact-2' } : { tag: frame + 1 })
  }
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: {} })
  assert.equal((await exact).width, 1)
  assert.equal(f.bridge.pendingBytes, 0)
  assert.equal(f.bridge.queueDepth, 0)
})

test('only explicitly preview-marked frames are supersedable', async t => {
  const f = fixture(t, { admission: 'coalesce' })
  const active = f.bridge.frame({ tag: 'exact-active' })
  const exact = f.bridge.frame({ tag: 'exact-queued' })
  const firstPreview = rejection(f.bridge.frame({ tag: 'preview-1' }, 0, 'preview'))
  const latestPreview = f.bridge.frame({ tag: 'preview-2' }, 0, 'preview')
  // The newer preview replaced only the older preview; both exact frames kept
  // their FIFO position.
  assert.equal((await firstPreview).code, 'SUPERSEDED')
  assert.equal(f.bridge.queueDepth, 3)
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: {} })
  await active
  assert.deepEqual(f.writes[1].options, { tag: 'exact-queued' })
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: {} })
  await exact
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: {} })
  await latestPreview
  assert.equal(f.bridge.queueDepth, 0)
})

test('superseding a preview releases its admitted bytes', async t => {
  const f = fixture(t, { admission: 'coalesce' })
  const active = f.bridge.stats()
  const first = rejection(f.bridge.frame({ tag: 1 }, 0, 'preview'))
  const second = f.bridge.frame({ tag: 2 }, 0, 'preview')
  assert.equal((await first).code, 'SUPERSEDED')
  const statsBytes = Buffer.byteLength(JSON.stringify({ cmd: 'stats' }) + '\n')
  const frameBytes = Buffer.byteLength(JSON.stringify({ cmd: 'frame', options: { tag: 2 }, pan: 0 }) + '\n')
  assert.equal(f.bridge.pendingBytes, statsBytes + frameBytes)
  assert.equal(f.bridge.queueDepth, 2)
  f.reply({ type: 'stats', stats: {} })
  await active
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: {} })
  await second
  assert.equal(f.bridge.pendingBytes, 0)
})

test('an invalid admission policy or frame intent fails closed', async t => {
  assert.throws(
    () => new NativeRenderProcess('/owned/design-render', undefined, 'cpu', { admission: 'drop-newest' }),
    /admission/,
  )
  const f = fixture(t)
  await assert.rejects(f.bridge.frame({}, 0, 'discard'), /frame intent/)
})

test('the host-owned env policy reaches the IPC bridge and tags superseded replies', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'forma-render-admission-'))
  await mkdir(path.join(root, 'bin'))
  const binary = path.join(root, 'bin', `design-render${process.platform === 'win32' ? '.exe' : ''}`)
  await writeFile(binary, '')
  const worker = path.join(root, 'render-fixture.mjs')
  await writeFile(worker, `import readline from 'node:readline';\nreadline.createInterface({input:process.stdin}).on('line',line=>{const v=JSON.parse(line);if(v.cmd==='load')console.log(JSON.stringify({type:'loaded'}));if(v.cmd==='frame')console.log(JSON.stringify({type:'frame',width:1,height:1,rgba:'AAAAAA==',stats:{}}));});\n`)
  const handlers = new Map()
  const previous = process.env.CORE_NATIVE_RENDER_ADMISSION
  const protocol = process.env.CORE_NATIVE_RENDER_PROTOCOL
  process.env.CORE_NATIVE_RENDER_PROTOCOL = 'json'
  process.env.CORE_NATIVE_RENDER_ADMISSION = 'coalesce'
  const stop = registerNativeRender({ handle: (name, fn) => handlers.set(name, fn) }, {
    resourcesRoot: root,
    spawnProcess: (_binary, _args, options) => spawn(process.execPath, [worker], options),
    assertSender: () => {},
  })
  t.after(async () => {
    await stop()
    if (protocol === undefined) delete process.env.CORE_NATIVE_RENDER_PROTOCOL
    else process.env.CORE_NATIVE_RENDER_PROTOCOL = protocol
    if (previous === undefined) delete process.env.CORE_NATIVE_RENDER_ADMISSION
    else process.env.CORE_NATIVE_RENDER_ADMISSION = previous
    await rm(root, { recursive: true, force: true })
  })
  const call = (method, ...args) => handlers.get(`native-render:${method}`)({ sender: { id: 1, once() {}, on() {} } }, ...args)
  assert.equal((await call('load', '{"id":"admitted"}')).ok, true)
  const active = call('frame', { tag: 1 }, 0, 'preview')
  const stale = call('frame', { tag: 2 }, 0, 'preview')
  const latest = call('frame', { tag: 3 }, 0, 'preview')
  assert.deepEqual(await stale, { ok: false, error: 'Native render request superseded', code: 'SUPERSEDED' })
  assert.equal((await active).ok, true)
  assert.equal((await latest).ok, true)
})

test('a superseded preview never counts as an application failure', async t => {
  const f = fixture(t, { admission: 'coalesce' })
  const first = f.bridge.frame({ tag: 1 }, 0, 'preview')
  const second = rejection(f.bridge.frame({ tag: 2 }, 0, 'preview'))
  const latest = f.bridge.frame({ tag: 3 }, 0, 'preview')
  assert.equal((await second).code, 'SUPERSEDED')
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: {} })
  await first
  assert.equal(f.bridge.closed, false)
  assert.equal(f.bridge.available, true)
  f.reply({ type: 'frame', width: 1, height: 1, rgba: 'AAAAAA==', stats: {} })
  await latest
})

test('desktop IPC bridge defaults to coalesce admission and fails closed on invalid env policy (#2217)', async t => {
  assert.equal(selectNativeRenderAdmission(undefined), 'coalesce')
  assert.equal(selectNativeRenderAdmission('auto'), 'coalesce')
  assert.equal(selectNativeRenderAdmission('coalesce'), 'coalesce')
  assert.equal(selectNativeRenderAdmission('reject'), 'reject')
  for (const invalid of ['', 'fifo', 'COALESCE', '1', null]) {
    assert.throws(() => selectNativeRenderAdmission(invalid), /CORE_NATIVE_RENDER_ADMISSION/)
  }

  const root = await mkdtemp(path.join(tmpdir(), 'forma-render-default-coalesce-'))
  await mkdir(path.join(root, 'bin'))
  const binary = path.join(root, 'bin', `design-render${process.platform === 'win32' ? '.exe' : ''}`)
  await writeFile(binary, '')
  const worker = path.join(root, 'render-fixture.mjs')
  await writeFile(worker, `import readline from 'node:readline';\nreadline.createInterface({input:process.stdin}).on('line',line=>{const v=JSON.parse(line);if(v.cmd==='load')console.log(JSON.stringify({type:'loaded'}));if(v.cmd==='frame')console.log(JSON.stringify({type:'frame',width:1,height:1,rgba:'AAAAAA==',stats:{}}));});\n`)
  const handlers = new Map()
  const previous = process.env.CORE_NATIVE_RENDER_ADMISSION
  const protocol = process.env.CORE_NATIVE_RENDER_PROTOCOL
  delete process.env.CORE_NATIVE_RENDER_ADMISSION
  process.env.CORE_NATIVE_RENDER_PROTOCOL = 'json'
  const stop = registerNativeRender({ handle: (name, fn) => handlers.set(name, fn) }, {
    resourcesRoot: root,
    spawnProcess: (_binary, _args, options) => spawn(process.execPath, [worker], options),
    assertSender: () => {},
  })
  t.after(async () => {
    await stop()
    if (protocol === undefined) delete process.env.CORE_NATIVE_RENDER_PROTOCOL
    else process.env.CORE_NATIVE_RENDER_PROTOCOL = protocol
    if (previous === undefined) delete process.env.CORE_NATIVE_RENDER_ADMISSION
    else process.env.CORE_NATIVE_RENDER_ADMISSION = previous
    await rm(root, { recursive: true, force: true })
  })
  const call = (method, ...args) => handlers.get(`native-render:${method}`)({ sender: { id: 1, once() {}, on() {} } }, ...args)
  assert.equal((await call('load', '{"id":"default-coalesce"}')).ok, true)
  const active = call('frame', { tag: 1 }, 0, 'preview')
  const stale = call('frame', { tag: 2 }, 0, 'preview')
  const latest = call('frame', { tag: 3 }, 0, 'preview')
  assert.deepEqual(await stale, { ok: false, error: 'Native render request superseded', code: 'SUPERSEDED' })
  assert.equal((await active).ok, true)
  assert.equal((await latest).ok, true)
})

test('upload-gated preview bursts coalesce latest-wins and yield to exact frames during chunked load (#2217)', async t => {
  const f = fixture(t, { admission: 'coalesce', loadChunkBytes: 32, maxDocumentBytes: 1024 })
  const loadPromise = f.bridge.load('x'.repeat(90))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.writes[0].cmd, 'loadChunk')
  // Queue a burst of 12 previews while uploadGate is held: older previews are
  // superseded immediately instead of hitting QUEUE_FULL, and an exact frame is
  // never dropped!
  const stalePreviews = Array.from({ length: 10 }, (_, i) => rejection(f.bridge.frame({ preview: i }, 0, 'preview')))
  const latestPreview = f.bridge.frame({ preview: 'latest' }, 0, 'preview')
  const exactFrame = f.bridge.frame({ exact: 1 }, 0, 'exact')
  for (const stale of stalePreviews) {
    assert.equal((await stale).code, 'SUPERSEDED')
  }
  assert.equal(f.bridge.waitingForUpload, 2)
  // Complete the 3-chunk upload (32 + 32 + 26 = 90 bytes).
  f.reply({ type: 'loadChunkAck', uploadId: f.writes[0].uploadId, index: 0, receivedBytes: 32 })
  await new Promise(resolve => setImmediate(resolve))
  f.reply({ type: 'loadChunkAck', uploadId: f.writes[1].uploadId, index: 1, receivedBytes: 64 })
  await new Promise(resolve => setImmediate(resolve))
  f.reply({ type: 'loaded' })
  await loadPromise
  await new Promise(resolve => setImmediate(resolve))
  f.reply({ type: 'frame', width: 2, height: 2, rgba: 'AAAAAA==', stats: {} })
  assert.equal((await latestPreview).width, 2)
  f.reply({ type: 'frame', width: 4, height: 4, rgba: 'AAAAAA==', stats: {} })
  assert.equal((await exactFrame).width, 4)
})