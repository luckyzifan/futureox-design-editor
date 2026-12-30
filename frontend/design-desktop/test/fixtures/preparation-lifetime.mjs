// Run only in the isolated Node subprocess started by preparation.test.mjs.
// Hold the reply open so collection cannot be confused with job completion.
import './pinned-document-allowance.mjs'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { setImmediate as tick } from 'node:timers/promises'
import threads from 'node:worker_threads'

async function collect() {
  for (let i = 0; i < 3; i++) {
    await tick()
    global.gc()
  }
}

async function host(codec) {
  let worker, posted, bitmapOwner = 1
  threads.Worker = class extends EventEmitter {
    constructor() { super(); worker = this }
    postMessage(message) {
      if (message.stop) return this.emit('exit', 0)
      if (message.method === 'render_region_png') {
        assert.equal(message.sourceBitmaps.owner, bitmapOwner)
        return
      }
      assert.equal(message.method, codec ? 'serialize_delta' : 'load_document')
      posted = new WeakRef(codec ? message.args[0] : message.args)
    }
  }
  syncBuiltinESMExports()
  const { registerNativePreparation } = await import('../../src/preparation.mjs')
  const handlers = new Map()
  const sender = Object.assign(new EventEmitter(), { id: 7 })
  let reserved = 0
  const close = registerNativePreparation({ handle: (key, fn) => handlers.set(key, fn) }, {
    resourcesRoot: '.', assertSender() {}, sourceBitmaps: () => ({ owner: bitmapOwner }),
    transferBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes } } },
  })
  const session = !codec && handlers.get('native-preparation:open')({ sender })
  const pending = codec
    ? handlers.get('native-document:encode-incremental')({ sender }, { json: '{}'.padEnd(1024 * 1024) })
    : handlers.get('native-preparation:request')({ sender }, session,
        { lane: 'canvas', method: 'load_document', args: ['{}'.padEnd(1024 * 1024)] })
  await collect()
  const released = posted.deref() === undefined
  assert.ok(reserved > 1024 * 1024)
  worker.emit('message', { id: 1, reply: { id: 1, value: null } })
  assert.deepEqual(await pending, codec ? null : { id: 1, value: null })
  assert.equal(reserved, 0)
  if (!codec) {
    // CPU replies still require the original bitmap owner after the await.
    const exportJob = handlers.get('native-preparation:request')({ sender }, session,
      { lane: 'canvas', method: 'render_region_png', args: ['{}'] })
    bitmapOwner++
    worker.emit('message', { id: 2, reply: { id: 2, value: null } })
    await assert.rejects(exportJob, /source changed during export/)
    assert.equal(reserved, 0)
  }
  await close()
  assert.ok(released, 'pending host job retained the posted document arguments')
}

async function utility() {
  // A little over 4 MiB per request, slightly over 12 MiB across the queue.
  process.env.CORE_DOCUMENT_MEMORY_BYTES = String(16 * 1024 ** 2)
  const size = 4 * 1024 ** 2 + 32768
  const replies = [], writes = []
  const stdin = Object.assign(new EventEmitter(), {
    write(bytes, callback) { writes.push({ bytes, callback }); return true },
  })
  const child = Object.assign(new EventEmitter(), { stdin, stdout: new EventEmitter() })
  childProcess.spawn = () => child
  syncBuiltinESMExports()
  process.parentPort = Object.assign(new EventEmitter(), { postMessage: message => replies.push(message) })
  process.env.FUTUREOX_PREP_BINARY = process.env.FUTUREOX_PREP_FONT = 'test'
  await import('../../src/preparation-worker.mjs')
  const send = (id, method, args) => process.parentPort.emit('message', { data: { id, lane: 'canvas', method, args } })
  const reply = id => {
    const data = Buffer.from(JSON.stringify({ id, value: null }))
    const header = Buffer.alloc(12)
    header.write('FPR1')
    header.writeUInt32LE(data.length, 4)
    child.stdout.emit('data', Buffer.concat([header, data]))
  }
  send(1, 'load_document', ['{}'.padEnd(size)])
  send(2, 'stats', [])
  assert.equal(writes.length, 2)
  const body = new WeakRef(writes[0].bytes)
  await collect()
  assert.equal(JSON.parse(body.deref()).args[0].length, size)
  assert.equal(writes[1].bytes.toString(), '\n')
  for (const write of writes) write.callback()
  writes.length = 0
  await collect()
  const released = body.deref() === undefined
  assert.equal(replies.length, 0)
  // The active request must still count against the queue until the reply.
  send(3, 'compile_gpu_packet', ['{}'.padEnd(size)])
  send(4, 'compile_gpu_packet', ['{}'.padEnd(size)])
  assert.deepEqual(replies.map(message => message.id), [4])
  assert.match(replies[0].reply.error, /budget exceeded/)
  process.parentPort.emit('message', { data: { cancel: 3 } })
  assert.equal(replies[1].reply.error, 'PREVIEW_CANCELLED')
  reply(1)
  assert.equal(JSON.parse(writes[0].bytes).id, 2)
  reply(2)
  assert.deepEqual(replies.map(message => message.id), [4, 3, 1, 2])
  assert.ok(released, 'active preparation retained the written request while waiting for Rust')
}

if (process.argv[2] === 'utility') await utility()
else await host(process.argv[2] === 'codec')
