import test from 'node:test'
import assert from 'node:assert/strict'
import { MessageChannel } from 'node:worker_threads'
import { bindPosePreparationPort, poseReplyPlan, poseReplyTransfers } from '../src/preparation.mjs'

function waitForMessage(queue) {
  return new Promise(resolve => {
    const check = () => (queue.length > 0 ? resolve(queue.shift()) : setImmediate(check))
    check()
  })
}

test('terminal pose port transfers exact ArrayBufferViews, retains pooled backing buffers, and sends non-binary replies without transfer lists', async () => {
  const { port1, port2 } = new MessageChannel()
  const received = []
  const postCalls = []
  const realPostMessage = port1.postMessage.bind(port1)
  port1.postMessage = (...args) => {
    postCalls.push({ argCount: args.length, transferCount: Array.isArray(args[1]) ? args[1].length : 0 })
    return realPostMessage(...args)
  }
  port2.on('message', message => received.push(message))
  port2.start()

  let resolveJob
  let notifyRequested
  const worker = {
    closed: false,
    request() {
      notifyRequested?.()
      return new Promise(resolve => { resolveJob = resolve })
    },
    cancel() {},
  }

  try {
    bindPosePreparationPort(port1, worker, () => true, () => {})
    const ready = await waitForMessage(received)
    assert.equal(ready.terminalReady, true)
    postCalls.length = 0

    const roundtrip = async (request, reply) => {
      const requested = new Promise(resolve => { notifyRequested = resolve })
      port2.postMessage(request)
      await requested
      resolveJob(reply)
      return waitForMessage(received)
    }

    // 1. Exact FGSC Uint8Array buffer detaches on sender (byteLength === 0) and arrives intact on receiver.
    const fgscBytes = new Uint8Array(64 * 1024)
    fgscBytes.set([0x46, 0x47, 0x53, 0x43], 0)
    fgscBytes[fgscBytes.length - 1] = 0x7f
    const senderBuffer = fgscBytes.buffer
    const fgscReply = await roundtrip(
      { id: 1, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}', 2], cancellable: true },
      { value: fgscBytes, unpackedPoseBytes: 64 * 1024, packedPoseSplit: 2 },
    )
    assert.equal(senderBuffer.byteLength, 0)
    assert.equal(fgscBytes.byteLength, 0)
    assert.equal(fgscReply.id, 1)
    assert.equal(fgscReply.value.byteLength, 64 * 1024)
    assert.deepEqual([...fgscReply.value.subarray(0, 4)], [0x46, 0x47, 0x53, 0x43])
    assert.equal(fgscReply.value[fgscReply.value.byteLength - 1], 0x7f)
    assert.equal(fgscReply.unpackedPoseBytes, 64 * 1024)
    assert.equal(fgscReply.packedPoseSplit, 2)
    assert.deepEqual(postCalls.at(-1), { argCount: 2, transferCount: 1 })

    // 2. Exact TypedArray / DataView views also detach their owned ArrayBuffer.
    const exactU32 = new Uint32Array([0x11223344, 0x55667788])
    const u32Buffer = exactU32.buffer
    const u32Reply = await roundtrip(
      { id: 2, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] },
      { value: exactU32 },
    )
    assert.equal(u32Buffer.byteLength, 0)
    assert.deepEqual([...u32Reply.value], [0x11223344, 0x55667788])

    const exactView = new DataView(new Uint8Array([10, 20, 30, 40]).buffer)
    const viewBuffer = exactView.buffer
    const viewReply = await roundtrip(
      { id: 3, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] },
      { value: exactView },
    )
    assert.equal(viewBuffer.byteLength, 0)
    assert.equal(viewReply.value.byteLength, 4)
    assert.equal(viewReply.value.getUint8(2), 30)

    // 3. Pooled subviews (byteOffset !== 0 or shorter byteLength) keep sender's backing ArrayBuffer intact.
    const sharedSlab = new Uint8Array(256)
    sharedSlab[0] = 0xaa
    sharedSlab.set([11, 22, 33, 44], 32)
    sharedSlab[255] = 0xbb
    const subviewOffset = sharedSlab.subarray(32, 36)
    const subviewPrefix = sharedSlab.subarray(0, 4)

    const offsetReply = await roundtrip(
      { id: 4, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] },
      { value: subviewOffset },
    )
    assert.equal(sharedSlab.buffer.byteLength, 256)
    assert.equal(sharedSlab[0], 0xaa)
    assert.equal(sharedSlab[255], 0xbb)
    assert.deepEqual([...offsetReply.value], [11, 22, 33, 44])
    assert.equal(offsetReply.value.byteLength, 4)

    const prefixReply = await roundtrip(
      { id: 5, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] },
      { value: subviewPrefix },
    )
    assert.equal(sharedSlab.buffer.byteLength, 256)
    assert.equal(sharedSlab[32], 11)
    assert.deepEqual([...prefixReply.value], [0xaa, 0, 0, 0])

    // 4. SharedArrayBuffer views are never placed into a transfer list.
    const sab = new SharedArrayBuffer(8)
    const sabView = new Uint8Array(sab)
    sabView.set([1, 3, 5, 7, 9, 11, 13, 15])
    assert.deepEqual(poseReplyTransfers({ value: sabView }), [])
    assert.deepEqual(poseReplyPlan({ value: sabView }).transfers, [])
    const sabReply = await roundtrip(
      { id: 6, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] },
      { value: sabView },
    )
    assert.equal(sab.byteLength, 8)
    assert.deepEqual([...sabReply.value], [1, 3, 5, 7, 9, 11, 13, 15])
    assert.deepEqual(postCalls.at(-1), { argCount: 1, transferCount: 0 })

    // 5. Non-binary replies (string damage payloads, worker errors, invalid requests) pass no transfer list.
    postCalls.length = 0
    const damageReply = await roundtrip(
      { id: 7, lane: 'interaction', method: 'apply_document_patch_with_damage', args: ['{"fields":{},"nodes":{}}'] },
      { value: '{"full":false,"rects":[[0,0,20,20]]}' },
    )
    assert.equal(damageReply.value, '{"full":false,"rects":[[0,0,20,20]]}')
    assert.deepEqual(postCalls.at(-1), { argCount: 1, transferCount: 0 })

    const appErrorReply = await roundtrip(
      { id: 8, lane: 'interaction', method: 'compile_gpu_packet', args: ['{}'] },
      { error: 'PREVIEW_CANCELLED' },
    )
    assert.equal(appErrorReply.error, 'PREVIEW_CANCELLED')
    assert.deepEqual(postCalls.at(-1), { argCount: 1, transferCount: 0 })

    port2.postMessage({ id: 8, lane: 'canvas', method: 'compile_gpu_packet', args: ['{}'] })
    const invalidReply = await waitForMessage(received)
    assert.match(invalidReply.error, /Invalid terminal preparation request/)
    assert.deepEqual(postCalls.at(-1), { argCount: 1, transferCount: 0 })
  } finally {
    port1.close()
    port2.close()
  }
})
