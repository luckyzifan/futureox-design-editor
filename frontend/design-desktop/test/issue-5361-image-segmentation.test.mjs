import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createImageSegmentationHost } from '../src/image-segmentation.mjs'
import { removeBackgroundWithLocalVision, validateVisionInputImage } from '../src/vision-bg-remove.mjs'

const png = width => {
  const buf = Buffer.alloc(33)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(16, 20)
  buf[24] = 8
  buf[25] = 6
  return `data:image/png;base64,${buf.toString('base64')}`
}

test('#5361 image segmentation host exposes modes and resolves people/object removal with cancellation', async () => {
  const requests = []
  let aborted = false
  const host = createImageSegmentationHost({
    probe: () => ({ available: true, engine: 'macos-vision' }),
    removeBackground: async (image, options) => {
      requests.push({ image, mode: options.mode, signal: options.signal })
      if (options.mode === 'people' && image === 'data:image/png;base64,slow') {
        await new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            aborted = true
            reject(new DOMException('Aborted', 'AbortError'))
          }, { once: true })
        })
      }
      return { width: 16, height: 16, uri: png(16), engine: 'macos-vision' }
    },
  })
  try {
    assert.deepEqual(host.status(), {
      status: 'ok',
      available: true,
      provider: 'macos-vision',
      modes: ['people', 'object'],
    })
    const ok = await host.removeBackground({ requestId: 'bg-1', mode: 'people', image: png(16) })
    assert.equal(ok.status, 'ok')
    assert.equal(ok.image, png(16))
    assert.equal(requests.at(-1).mode, 'people')

    const pending = host.removeBackground({ requestId: 'bg-2', mode: 'people', image: 'data:image/png;base64,slow' })
    await Promise.resolve()
    assert.deepEqual(host.cancel({ requestId: 'bg-2' }), { status: 'ok' })
    const cancelled = await pending
    assert.deepEqual(cancelled, { status: 'cancelled' })
    assert.equal(aborted, true)

    // Unknown keys, modes, and malformed ids fail closed; no renderer authority.
    for (const invalid of [
      { requestId: 'bg-3', mode: 'object', image: png(16), provider: 'remote' },
      { requestId: 'bg-3', mode: 'background', image: png(16) },
      { requestId: 'bad id', mode: 'object', image: png(16) },
      { requestId: 'bg-3', mode: 'object', image: 'https://example.com/a.png' },
    ]) {
      const rejected = await host.removeBackground(invalid)
      assert.equal(rejected.status, 'error')
      assert.equal(rejected.code, 'DESIGN_AI_INVALID')
    }
  } finally {
    host.dispose()
  }

  const unavailable = createImageSegmentationHost({
    probe: () => ({ available: false, reason: 'macOS 14 required' }),
    removeBackground: async () => { throw new Error('must not execute') },
  })
  assert.deepEqual(unavailable.status(), { status: 'ok', available: false, reason: 'macOS 14 required' })
  const denied = await unavailable.removeBackground({ requestId: 'bg-4', mode: 'object', image: png(16) })
  assert.equal(denied.status, 'error')
  assert.equal(denied.code, 'LOCAL_VISION_UNAVAILABLE')
})

test('#5361 local vision validates WebP/HEIC and forwards the segmentation mode', async () => {
  const webp = Buffer.alloc(30)
  webp.set(Buffer.from('RIFF'), 0)
  webp.set(Buffer.from('WEBP'), 8)
  webp.set(Buffer.from('VP8X'), 12)
  webp[24] = 15
  webp[27] = 19
  const validWebp = validateVisionInputImage(`data:image/webp;base64,${webp.toString('base64')}`)
  assert.equal(validWebp.format, 'webp')
  assert.equal(validWebp.width, 16)
  assert.equal(validWebp.height, 20)

  const heic = Buffer.alloc(16)
  heic.set([0, 0, 0, 12], 0)
  heic.set(Buffer.from('ftypheic'), 4)
  const validHeic = validateVisionInputImage(`data:image/heic;base64,${heic.toString('base64')}`)
  assert.equal(validHeic.format, 'heic')
  assert.throws(() => validateVisionInputImage('data:image/heic;base64,AAAA'), { code: 'DESIGN_AI_INVALID' })

  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fo-vision-mode-'))
  try {
    let args
    await assert.rejects(
      () => removeBackgroundWithLocalVision(png(32), {
        mode: 'people',
        platform: 'darwin',
        release: '24.0.0',
        existsSyncImpl: () => true,
        tmpRoot: scratch,
        spawnImpl: (command, spawnArgs) => {
          args = spawnArgs
          const child = new EventEmitter()
          child.kill = () => {}
          setImmediate(() => child.emit('close', 5))
          return child
        },
      }),
      { code: 'LOCAL_VISION_NO_FOREGROUND' },
    )
    assert.equal(args.at(-1), 'people')
    await assert.rejects(
      () => removeBackgroundWithLocalVision(png(32), { mode: 'unknown', platform: 'darwin', release: '24.0.0', existsSyncImpl: () => true }),
      { code: 'DESIGN_AI_INVALID' },
    )
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
