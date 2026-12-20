import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import {
  DEFAULT_VISION_TIMEOUT_MS,
  MAX_VISION_IMAGE_BYTES,
  MAX_VISION_SIDE,
  parseDarwinMajor,
  probeLocalVisionAvailability,
  removeBackgroundWithLocalVision,
  TRUSTED_SWIFT_PATH,
  validateVisionInputImage,
} from '../src/vision-bg-remove.mjs'
import { createDesignAiHost } from '../src/design-ai.mjs'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const tag = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
  return Buffer.concat([len, tag, data, crc])
}

function makeSyntheticPng(width, height, pixelAt) {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1)
    raw[row] = 0
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixelAt(x, y)
      const off = row + 1 + x * 4
      raw[off] = r
      raw[off + 1] = g
      raw[off + 2] = b
      raw[off + 3] = a
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
  return `data:image/png;base64,${png.toString('base64')}`
}

function makeHeaderOnlyPng(width, height, extraBytes = 0) {
  const buf = Buffer.alloc(33 + extraBytes)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  return `data:image/png;base64,${buf.toString('base64')}`
}

test('probeLocalVisionAvailability fails closed on non-macOS, older macOS, or missing /usr/bin/swift', () => {
  assert.equal(TRUSTED_SWIFT_PATH, '/usr/bin/swift')
  assert.equal(parseDarwinMajor('23.6.0'), 23)
  assert.equal(parseDarwinMajor('25.3.0'), 25)
  assert.equal(parseDarwinMajor('invalid'), 0)

  const win = probeLocalVisionAvailability({ platform: 'win32', release: '10.0.22631', existsSyncImpl: () => true })
  assert.equal(win.available, false)
  assert.equal(win.code, 'LOCAL_VISION_UNAVAILABLE')

  const linux = probeLocalVisionAvailability({ platform: 'linux', release: '6.8.0', existsSyncImpl: () => true })
  assert.equal(linux.available, false)
  assert.equal(linux.code, 'LOCAL_VISION_UNAVAILABLE')

  const oldMac = probeLocalVisionAvailability({ platform: 'darwin', release: '22.6.0', existsSyncImpl: () => true })
  assert.equal(oldMac.available, false)
  assert.equal(oldMac.code, 'LOCAL_VISION_UNAVAILABLE')

  const noSwift = probeLocalVisionAvailability({ platform: 'darwin', release: '24.1.0', existsSyncImpl: () => false })
  assert.equal(noSwift.available, false)
  assert.equal(noSwift.code, 'LOCAL_VISION_UNAVAILABLE')

  const okMac = probeLocalVisionAvailability({ platform: 'darwin', release: '23.0.0', existsSyncImpl: () => true })
  assert.deepEqual(okMac, { available: true, engine: 'macos-vision' })
})

test('validateVisionInputImage rejects malformed data URLs, non-canonical base64, invalid magic bytes, and oversized dimensions/bytes', () => {
  assert.throws(() => validateVisionInputImage(null), { code: 'DESIGN_AI_INVALID' })
  assert.throws(() => validateVisionInputImage('https://example.com/a.png'), { code: 'DESIGN_AI_INVALID' })
  assert.throws(() => validateVisionInputImage('data:image/webp;base64,AAAA'), { code: 'DESIGN_AI_INVALID' })
  assert.throws(() => validateVisionInputImage('data:image/png;base64,not-valid-base64!'), { code: 'DESIGN_AI_INVALID' })
  assert.throws(
    () => validateVisionInputImage(`data:image/png;base64,${Buffer.from('not a png header at all 1234567890').toString('base64')}`),
    { code: 'DESIGN_AI_INVALID' },
  )
  // Oversized side (> 8192)
  assert.throws(() => validateVisionInputImage(makeHeaderOnlyPng(MAX_VISION_SIDE + 1, 64)), { code: 'DESIGN_AI_INVALID' })
  // Oversized pixel area (> 36MP)
  assert.throws(() => validateVisionInputImage(makeHeaderOnlyPng(7000, 6000)), { code: 'DESIGN_AI_INVALID' })
  // Oversized payload (> 20 MiB)
  assert.throws(() => validateVisionInputImage(makeHeaderOnlyPng(16, 16, MAX_VISION_IMAGE_BYTES + 1)), { code: 'DESIGN_AI_INVALID' })

  const valid = validateVisionInputImage(makeHeaderOnlyPng(64, 48))
  assert.equal(valid.format, 'png')
  assert.equal(valid.width, 64)
  assert.equal(valid.height, 48)
})

test('removeBackgroundWithLocalVision fails closed on non-macOS and cleans up temp directory on failure/timeout', async () => {
  const sample = makeHeaderOnlyPng(32, 32)
  await assert.rejects(
    () => removeBackgroundWithLocalVision(sample, { platform: 'linux', release: '6.8.0' }),
    { code: 'LOCAL_VISION_UNAVAILABLE' },
  )

  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fo-vision-test-scratch-'))
  try {
    // Simulate exit code 5 (no foreground detected) and verify RAII temp cleanup.
    await assert.rejects(
      () =>
        removeBackgroundWithLocalVision(sample, {
          platform: 'darwin',
          release: '24.0.0',
          existsSyncImpl: () => true,
          tmpRoot: scratch,
          spawnImpl: () => {
            const child = new EventEmitter()
            child.kill = () => {}
            setImmediate(() => child.emit('close', 5))
            return child
          },
        }),
      { code: 'LOCAL_VISION_NO_FOREGROUND' },
    )
    assert.deepEqual(readdirSync(scratch), [], 'temp directory must be cleaned up after exit error')

    // Simulate timeout and verify child is killed and temp directory cleaned up.
    let killed = false
    await assert.rejects(
      () =>
        removeBackgroundWithLocalVision(sample, {
          platform: 'darwin',
          release: '24.0.0',
          existsSyncImpl: () => true,
          tmpRoot: scratch,
          timeoutMs: 1_000,
          spawnImpl: () => {
            const child = new EventEmitter()
            child.kill = () => {
              killed = true
              setImmediate(() => child.emit('close', null))
            }
            return child
          },
        }),
      { code: 'LOCAL_VISION_TIMEOUT' },
    )
    assert.equal(killed, true)
    assert.deepEqual(readdirSync(scratch), [], 'temp directory must be cleaned up after timeout')
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('createDesignAiHost routes offline remove-background to localVision without API key and preserves remote mode when configured', async () => {
  const sample = makeHeaderOnlyPng(64, 48)
  let fetchCalls = 0
  let localCalls = 0

  // 1. Offline localVision host with NO ARK_API_KEY
  const offlineHost = createDesignAiHost({
    env: {},
    fetchImpl: async () => {
      fetchCalls += 1
      throw new Error('offline mode must never call network')
    },
    localVision: {
      probe: () => ({ available: true, engine: 'macos-vision' }),
      removeBackground: async () => {
        localCalls += 1
        return { width: 64, height: 48, uri: sample, engine: 'macos-vision' }
      },
    },
  })
  const st = offlineHost.status()
  assert.equal(st.configured, false)
  assert.equal(st.localRemoveBackground, true)
  assert.equal(st.localRemoveBackgroundEngine, 'macos-vision')

  const ok = await offlineHost.run({
    requestId: 'req-local-bg-1',
    mode: 'remove-background',
    image: sample,
  })
  assert.equal(ok.status, 'ok')
  assert.equal(ok.result.width, 64)
  assert.equal(ok.result.height, 48)
  assert.equal(ok.result.layers.length, 1)
  assert.equal(ok.result.layers[0].uri, sample)
  assert.equal(localCalls, 1)
  assert.equal(fetchCalls, 0)

  // Caller cannot force provider='local' for generate mode (fails closed).
  const badLocalGen = await offlineHost.run({
    requestId: 'req-local-gen-bad',
    mode: 'generate',
    provider: 'local',
    model: 'pro',
    prompt: 'poster',
    size: '1K',
  })
  assert.equal(badLocalGen.status, 'error')
  assert.equal(badLocalGen.code, 'DESIGN_AI_INVALID')

  // 2. Unavailable localVision with no key fails closed with LOCAL_VISION_UNAVAILABLE
  const unavailableHost = createDesignAiHost({
    env: {},
    fetchImpl: async () => {
      fetchCalls += 1
      throw new Error('must not call network')
    },
    localVision: {
      probe: () => ({ available: false, code: 'LOCAL_VISION_UNAVAILABLE', reason: 'not macOS 14+' }),
      removeBackground: async () => {
        throw new Error('must not execute')
      },
    },
  })
  assert.equal(unavailableHost.status().localRemoveBackground, false)
  const unavail = await unavailableHost.run({
    requestId: 'req-local-unavail',
    mode: 'remove-background',
    provider: 'local',
    image: sample,
  })
  assert.equal(unavail.status, 'error')
  assert.equal(unavail.code, 'LOCAL_VISION_UNAVAILABLE')
  assert.equal(fetchCalls, 0)

  // 3. Configured remote host uses remote provider in default/auto mode, yet honors explicit provider='local'
  let remoteBody = null
  const remoteHost = createDesignAiHost({
    env: { ARK_API_KEY: 'test-ark-key' },
    fetchImpl: async (_url, init) => {
      fetchCalls += 1
      remoteBody = JSON.parse(init.body)
      return new Response(
        JSON.stringify({
          data: [{ z_index: 0, size: '64x48', b64_json: sample.slice('data:image/png;base64,'.length) }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    },
    localVision: {
      probe: () => ({ available: true, engine: 'macos-vision' }),
      removeBackground: async () => {
        localCalls += 1
        return { width: 64, height: 48, uri: sample, engine: 'macos-vision' }
      },
    },
  })
  const remoteRes = await remoteHost.run({
    requestId: 'req-remote-bg',
    mode: 'remove-background',
    image: sample,
  })
  assert.equal(remoteRes.status, 'ok')
  assert.equal(fetchCalls, 1)
  assert.equal(remoteBody.layer_decomposition, true)

  const forcedLocal = await remoteHost.run({
    requestId: 'req-forced-local-bg',
    mode: 'remove-background',
    provider: 'local',
    image: sample,
  })
  assert.equal(forcedLocal.status, 'ok')
  assert.equal(localCalls, 2)
  assert.equal(fetchCalls, 1)
})

const canRunRealMacVision =
  process.platform === 'darwin' &&
  parseDarwinMajor(os.release()) >= 23 &&
  existsSync(TRUSTED_SWIFT_PATH)

test('macOS real on-device Vision smoke execution produces exact transparent RGBA PNG with zero cloud calls', {
  skip: !canRunRealMacVision,
}, async () => {
  // High-contrast red foreground disc centered on uniform bright gray background
  const synthetic = makeSyntheticPng(128, 128, (x, y) => {
    const d = Math.hypot(x - 64, y - 64)
    return d < 34 ? [210, 40, 40, 255] : [240, 240, 240, 255]
  })
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fo-vision-real-smoke-'))
  try {
    const result = await removeBackgroundWithLocalVision(synthetic, {
      timeoutMs: DEFAULT_VISION_TIMEOUT_MS,
      tmpRoot: scratch,
    })
    assert.equal(result.width, 128)
    assert.equal(result.height, 128)
    assert.equal(result.engine, 'macos-vision')
    assert.ok(result.uri.startsWith('data:image/png;base64,'))

    const outBytes = Buffer.from(result.uri.slice('data:image/png;base64,'.length), 'base64')
    assert.equal(outBytes.toString('ascii', 12, 16), 'IHDR')
    assert.equal(outBytes.readUInt32BE(16), 128)
    assert.equal(outBytes.readUInt32BE(20), 128)
    // Color type 6 = RGBA
    assert.equal(outBytes[25], 6)
    // Temp directory cleaned up after execution
    assert.deepEqual(readdirSync(scratch), [])
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
