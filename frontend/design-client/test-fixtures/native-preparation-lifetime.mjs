import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { connectNativePreparation } from '../src/kernel/native-preparation.ts'

// Keep each native reply pending in a fresh Node process with explicit GC.
const payload = 8 * 1024 * 1024
const source = '{"nodes":[]}'
for (const mode of ['direct', 'reference', 'serialize', 'cancellable', 'delayed']) {
  const { port1, port2 } = new MessageChannel()
  const sent = Promise.withResolvers()
  const reply = Promise.withResolvers()
  const cancelled = Promise.withResolvers()
  let retained
  const transport = connectNativePreparation({
    open: async () => 'host',
    request(owner, request) {
      assert.equal(owner, 'host')
      if (mode === 'serialize') assert.deepEqual(request.args, [{ nodes: [] }])
      else if (mode === 'reference') assert.equal(request.args[0].length, payload + 2)
      else assert.deepEqual(request.args, [source])
      // A delayed consumer is allowed to keep its request after dispatch.
      if (mode === 'delayed') retained = request
      sent.resolve(new WeakRef(mode === 'serialize' ? request.args[0] : request.args))
      return reply.promise
    },
    cancel: async (_, id) => cancelled.resolve(id),
    close: async () => {},
  }, port1, error => sent.reject(error), undefined, {
    interactivePorts: false,
    takeDocumentSource(id) {
      assert.equal(id, 3)
      // Allocate a flat string only here so nothing else owns the resolved input.
      return ['"', 'a'.repeat(payload), '"'].join('')
    },
  })
  try {
    global.gc()
    const before = process.memoryUsage().heapUsed
    const answer = mode === 'serialize' ? transport.serialize({ nodes: [] }) : new Promise(resolve => {
      port2.onmessage = event => resolve(event.data)
      port2.postMessage({
        id: 7, lane: 'canvas', method: mode === 'cancellable' ? 'compile_gpu_packet' : 'load_document',
        cancellable: mode === 'cancellable',
        args: [mode === 'reference' ? { documentSource: 3, units: payload + 2 } : source],
      })
    })
    const input = await sent.promise
    // WeakRef keeps the target alive until the end of its creation turn.
    await setImmediate()
    global.gc()
    if (mode === 'reference') {
      // A string can't be a WeakRef target. Detect a suspended local that
      // retains the whole string even after its args array has been freed.
      assert.ok(process.memoryUsage().heapUsed - before < payload / 2, 'retained one-shot source')
    }
    if (mode === 'delayed') {
      assert.deepEqual(retained.args, [source])
      assert.equal(input.deref(), retained.args)
    } else {
      assert.equal(input.deref(), undefined, mode)
    }
    if (mode === 'cancellable') {
      port2.postMessage({ cancel: 7 })
      assert.equal(await cancelled.promise, 7)
    }
    reply.resolve({ value: 'done' })
    assert.deepEqual(await answer, mode === 'serialize' ? 'done' : { id: 7, value: 'done' })
  } finally {
    transport.close()
    port2.close()
  }
}
