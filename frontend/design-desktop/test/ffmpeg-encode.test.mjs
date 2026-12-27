import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat, truncate, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { PNG as png } from './product-export-fixtures.mjs'
import {
  createVideoEncoder,
  encodeVideoStreaming,
  encodeVideoWithSidecar,
  MAX_MIXED_AUDIO_BYTES,
  pngFrameBuffers,
  resolveBundledFfmpegPath,
  resolveBundledFfmpegPathAsync,
  VIDEO_LIMITS,
} from '../src/ffmpeg-encode.mjs'

const ffmpegPath = path.resolve('ffmpeg-test-fixture')
const ftyp = Buffer.from('000000146674797069736f6d0000000069736f6d', 'hex')

test('bundled ffmpeg wins over host env, standard paths, and PATH; packaged apps never search arbitrary PATH', () => {
  const exists = file => file === '/app/bin/ffmpeg' || file === '/opt/homebrew/bin/ffmpeg' || file === '/tmp/untrusted/ffmpeg'
  assert.deepEqual(resolveBundledFfmpegPath({
    packaged: false,
    resourcesRoot: '/app',
    platform: 'darwin',
    env: { FUTUREOX_FFMPEG_PATH: '/opt/custom/ffmpeg', PATH: '/tmp/untrusted' },
    exists,
  }), { path: '/app/bin/ffmpeg', source: 'bundled' })
  // Packaged apps never fall back to arbitrary PATH directories.
  assert.deepEqual(resolveBundledFfmpegPath({
    packaged: true,
    resourcesPath: '/Resources',
    resourcesRoot: '/app',
    platform: 'darwin',
    env: { PATH: '/tmp/untrusted' },
    exists: file => file === '/tmp/untrusted/ffmpeg',
  }), { path: null, source: 'missing' })
  // Trusted host env override works when absolute and executable, and fails closed if relative or missing.
  assert.deepEqual(resolveBundledFfmpegPath({
    packaged: true,
    resourcesPath: '/Resources',
    platform: 'darwin',
    env: { FUTUREOX_FFMPEG_PATH: '/opt/custom/ffmpeg' },
    exists: file => file === '/opt/custom/ffmpeg',
  }), { path: '/opt/custom/ffmpeg', source: 'host-env' })
  assert.deepEqual(resolveBundledFfmpegPath({
    packaged: true,
    resourcesPath: '/Resources',
    platform: 'darwin',
    env: { FUTUREOX_FFMPEG_PATH: 'relative/ffmpeg' },
    exists: file => file === 'relative/ffmpeg',
  }), { path: null, source: 'missing' })
  // Verified macOS Homebrew & Linux standard paths are admitted under trusted host policy.
  assert.deepEqual(resolveBundledFfmpegPath({
    packaged: true,
    resourcesPath: '/Resources',
    platform: 'darwin',
    env: {},
    exists: file => file === '/opt/homebrew/bin/ffmpeg',
  }), { path: '/opt/homebrew/bin/ffmpeg', source: 'host-standard' })
  assert.deepEqual(resolveBundledFfmpegPath({
    packaged: true,
    resourcesPath: '/Resources',
    platform: 'linux',
    env: {},
    exists: file => file === '/usr/bin/ffmpeg',
  }), { path: '/usr/bin/ffmpeg', source: 'host-standard' })
  // Unpackaged dev may fall back to PATH when bundled/env/standard paths are absent.
  assert.deepEqual(resolveBundledFfmpegPath({
    packaged: false,
    resourcesRoot: '/missing',
    platform: 'darwin',
    env: { PATH: '/tmp/devbin' },
    exists: file => file === '/tmp/devbin/ffmpeg',
  }), { path: '/tmp/devbin/ffmpeg', source: 'path' })
  assert.equal(JSON.stringify(resolveBundledFfmpegPath({
    packaged: true,
    resourcesPath: '/Resources',
    platform: 'darwin',
    env: {},
    exists: () => false,
  })).includes('PATH'), false)
})

test('both Windows resolvers prefer a packaged executable and restrict semicolon PATH lookup to development', async () => {
  const bundled = 'C:\\Editor App\\resources\\bin\\ffmpeg.exe'
  const dev = 'D:\\Tools\\ffmpeg.exe'
  for (const resolve of [resolveBundledFfmpegPath, resolveBundledFfmpegPathAsync]) {
    const options = {
      platform: 'win32', env: { Path: 'C:\\Other;D:\\Tools' },
      resourcesPath: 'C:\\Editor App\\resources', exists: file => file === dev,
    }
    assert.deepEqual(await resolve({ ...options, packaged: true, exists: file => file === bundled || file === dev }),
      { path: bundled, source: 'bundled' })
    assert.deepEqual(await resolve({ ...options, packaged: true }), { path: null, source: 'missing' })
    assert.deepEqual(await resolve({ ...options, packaged: false }), { path: dev, source: 'path' })
  }
})

test('both Windows resolvers probe only fully qualified drive paths', async () => {
  for (const resolve of [resolveBundledFfmpegPath, resolveBundledFfmpegPathAsync]) {
    const probed = []
    const options = {
      platform: 'win32', packaged: false, resourcesRoot: '\\\\host\\share',
      isExecutable: candidate => { probed.push(candidate); return true },
    }
    for (const override of ['\\\\host\\share\\ffmpeg.exe', '\\\\?\\C:\\Tools\\ffmpeg.exe', '\\\\.\\C:\\Tools\\ffmpeg.exe', '/Tools/ffmpeg.exe', 'C:ffmpeg.exe']) {
      assert.deepEqual(await resolve({ ...options, env: { FUTUREOX_FFMPEG_PATH: override } }), { path: null, source: 'missing' })
    }
    assert.deepEqual(probed, [])
    const local = 'D:/Video Tools/ffmpeg.exe'
    assert.deepEqual(await resolve({ ...options, env: { FUTUREOX_FFMPEG_PATH: local } }), { path: local, source: 'host-env' })
    assert.deepEqual(probed, [local])
  }
})

function mixedWave(sampleBytes) {
  const wave = Buffer.alloc(sampleBytes + 44)
  wave.write('RIFF', 0)
  wave.writeUInt32LE(sampleBytes + 36, 4)
  Buffer.from('57415645666d7420100000000100020080bb000000ee02000400100064617461', 'hex').copy(wave, 8)
  wave.writeUInt32LE(sampleBytes, 40)
  return wave
}

test('frame limits support up to the memory-derived cap and streaming encode pipes PNGs with bounded memory', async () => {
  const maxFrames = VIDEO_LIMITS.maxFrames
  assert.ok(maxFrames >= 1800)
  const many = Array.from({ length: 305 }, () => png)
  assert.equal(pngFrameBuffers(many).length, 305)
  assert.throws(() => pngFrameBuffers(Array.from({ length: maxFrames + 1 }, () => png)), new RegExp(String(maxFrames)))

  let pipedBytes = 0
  let spawnedArgs = null
  const mockSpawn = (_cmd, args) => {
    spawnedArgs = args
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => {}
    child.stdin.on('data', chunk => { pipedBytes += chunk.length })
    child.stdin.on('end', () => {
      const outputPath = args[args.length - 1]
      void writeFile(outputPath, ftyp).then(() => child.emit('close', 0))
    })
    return child
  }
  const streamed = await encodeVideoStreaming({
    ffmpegPath,
    format: 'mp4',
    fps: 60,
    frames: many,
    audio: mixedWave(48_000 * 4),
    spawnProcess: mockSpawn,
  })
  assert.equal(streamed.status, 'ok')
  assert.equal(streamed.mime, 'video/mp4')
  assert.equal(pipedBytes, png.length * many.length)
  assert.ok(spawnedArgs.includes('image2pipe'))
  assert.ok(spawnedArgs.includes('305'))
  assert.deepEqual(spawnedArgs.filter((_, index) => spawnedArgs[index - 1] === '-protocol_whitelist'), ['pipe', 'file'])
  assert.equal(spawnedArgs[spawnedArgs.indexOf('-fs') + 1], String(VIDEO_LIMITS.maxOutputBytes))
})

test('streaming encode settles and releases a backpressured stdin when ffmpeg closes', async () => {
  let destroyed = false
  const mockSpawn = () => {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdin.write = () => false
    child.stdin.destroy = () => { destroyed = true; return child.stdin }
    child.stderr = new PassThrough()
    child.kill = () => {}
    setImmediate(() => child.emit('close', 0))
    return child
  }
  await assert.rejects(
    encodeVideoStreaming({
      ffmpegPath,
      format: 'mp4',
      fps: 12,
      frames: [png],
      spawnProcess: mockSpawn,
    }),
    error => error.code === 'VIDEO_ENCODE_FAILED',
  )
  assert.equal(destroyed, true)
})

test('streaming handles asynchronous input pipe errors with and without backpressure', async () => {
  for (const writeAccepted of [true, false]) {
    let killed = false
    const spawnProcess = () => {
      const child = new EventEmitter()
      child.stdin = new PassThrough()
      child.stdin.write = () => writeAccepted
      child.kill = () => {
        killed = true
        setImmediate(() => child.emit('close', null))
      }
      setImmediate(() => child.stdin.emit('error', Object.assign(new Error('Broken pipe'), { code: 'EPIPE' })))
      return child
    }
    await assert.rejects(encodeVideoStreaming({ ffmpegPath, format: 'mp4', fps: 12, frames: [png], spawnProcess }),
      { code: 'VIDEO_ENCODE_FAILED' })
    assert.equal(killed, true)
  }
})

test('encoding rejects non-WAVE audio and malformed MP4 output', async () => {
  const options = { ffmpegPath, format: 'mp4', fps: 12, frames: [png] }
  const sidecar = { request: () => assert.fail('The sidecar must not receive invalid audio') }
  const spawnProcess = () => assert.fail('FFmpeg must not start for invalid input')
  const audio = Buffer.alloc(48)
  await assert.rejects(encodeVideoWithSidecar({ ...options, audio, sidecar }), { code: 'INVALID_REQUEST' })
  await assert.rejects(encodeVideoStreaming({ ...options, audio, spawnProcess }), { code: 'INVALID_REQUEST' })
  for (const timeoutMs of [0, -1, NaN, Infinity, 2_147_483_648]) {
    await assert.rejects(encodeVideoStreaming({ ...options, timeoutMs, spawnProcess }), { code: 'INVALID_REQUEST' })
  }
  for (const output of [Buffer.from('arbitrary text mentioning ftyp'), ftyp.subarray(0, 16)]) {
    await assert.rejects(encodeVideoWithSidecar({ ...options, sidecar: {
      request: (_method, { outputPath }) => writeFile(outputPath, output),
    } }), { code: 'VIDEO_ENCODE_FAILED' })
  }
})

test('encode checks the output size before reading it into memory', async () => {
  let sidecarCalled = false
  await assert.rejects(
    encodeVideoWithSidecar({
      ffmpegPath,
      format: 'mp4',
      fps: 12,
      frames: [png],
      sidecar: {
        async request(_method, params) {
          sidecarCalled = true
          await writeFile(params.outputPath, ftyp)
          await truncate(params.outputPath, VIDEO_LIMITS.maxOutputBytes + 1)
          return { bytes: ftyp.length, container: 'mp4' }
        },
      },
    }),
    error => error.code === 'VIDEO_ENCODE_FAILED',
  )
  assert.equal(sidecarCalled, true)
})

test('frame bytes must be bounded PNGs', () => {
  assert.equal(pngFrameBuffers([png]).length, 1)
  assert.throws(() => pngFrameBuffers([Buffer.from('not-png')]), /PNG/)
  assert.throws(() => pngFrameBuffers([png.subarray(0, 8)]), /PNG/)
  const wrongChunk = Buffer.from(png)
  wrongChunk.write('IDAT', 12)
  assert.throws(() => pngFrameBuffers([wrongChunk]), /PNG/)
  const zeroWidth = Buffer.from(png)
  zeroWidth.writeUInt32BE(0, 16)
  assert.throws(() => pngFrameBuffers([zeroWidth]), /PNG/)
  assert.throws(() => pngFrameBuffers([]), /Frame count/)
})

test('encode hands the resolved path to Rust and returns container bytes', async () => {
  const seen = []
  const result = await encodeVideoWithSidecar({
    ffmpegPath,
    format: 'mp4',
    fps: 12,
    frames: [png, png],
    sidecar: {
      async request(method, params) {
        seen.push({ method, params })
        const first = await readFile(path.join(params.framesDir, 'frame_000001.png'))
        const second = await readFile(path.join(params.framesDir, 'frame_000002.png'))
        assert.equal(first.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
        assert.equal(second.length, png.length)
        await writeFile(params.outputPath, ftyp)
        return { bytes: ftyp.length, container: 'mp4' }
      },
    },
  })
  assert.equal(seen[0].method, 'video.encode')
  assert.equal(seen[0].params.ffmpegPath, ffmpegPath)
  assert.equal(seen[0].params.container, 'mp4')
  assert.equal(seen[0].params.frameCount, 2)
  assert.equal(result.mime, 'video/mp4')
  assert.equal(result.bytes.subarray(4, 8).toString(), 'ftyp')
  assert.equal(await readFile(seen[0].params.framesDir).catch(error => error.code), 'ENOENT')
})

test('status hides the filesystem path and a second encode is busy', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const encoder = createVideoEncoder({
    getSidecar: () => ({
      async request(_method, params) {
        await gate
        await writeFile(params.outputPath, ftyp)
        return { bytes: ftyp.length, container: 'mp4' }
      },
    }),
    resolvePath: () => ({ path: ffmpegPath, source: 'bundled' }),
  })
  const status = encoder.status()
  assert.deepEqual(status, { status: 'ok', available: true, source: 'bundled' })
  assert.equal(Object.hasOwn(status, 'path'), false)
  const first = encoder.encode({ format: 'mp4', fps: 12, frames: [png] })
  const second = await encoder.encode({ format: 'mp4', fps: 12, frames: [png] })
  assert.equal(second.status, 'error')
  assert.equal(second.code, 'BUSY')
  release()
  const done = await first
  assert.equal(done.status, 'ok')
  assert.equal(Object.hasOwn(done, 'path'), false)
})

test('#5981: sidecar accepts a >4 MiB mixed WAV within the bounded 600 s stereo PCM budget', async () => {
  // 24 s stereo 48 kHz 16-bit PCM = 4.6 MiB, above the old hardcoded 4 MiB cap.
  const audio = mixedWave(24 * 48_000 * 4)
  assert.ok(audio.byteLength > 4 * 1024 * 1024)
  assert.equal(VIDEO_LIMITS.maxAudioBytes, MAX_MIXED_AUDIO_BYTES)
  assert.equal(MAX_MIXED_AUDIO_BYTES, 600 * 48_000 * 4 + 1024)
  let stagedBytes = 0
  const result = await encodeVideoWithSidecar({
    ffmpegPath,
    format: 'mp4',
    fps: 12,
    frames: [png, png],
    audio,
    sidecar: {
      async request(_method, params) {
        stagedBytes = (await stat(params.audioPath)).size
        await writeFile(params.outputPath, ftyp)
        return { bytes: ftyp.length, container: 'mp4' }
      },
    },
  })
  assert.equal(result.status, 'ok')
  assert.equal(stagedBytes, audio.byteLength)
})

test('#5981: host accepts tagless MP3/MPA frame syncs but rejects reserved header fields', async () => {
  const encoder = createVideoEncoder({
    getSidecar: () => null,
    resolvePath: () => ({ path: null, source: 'missing' }),
  })
  const frameBytes = bytes => {
    const out = new Uint8Array(12)
    out.set(bytes)
    return out
  }
  // ID3v2 header claiming an empty tag followed by no complete MPEG frame.
  const truncatedId3 = new Uint8Array([
    0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb,
  ])
  const tagged = new Uint8Array([
    0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04,
    0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x50, 0xc4,
  ])
  assert.equal((await encoder.decodeAudio({ format: 'mp3', bytes: frameBytes([0xff, 0xfb, 0x50, 0xc4]) })).code, 'FFMPEG_UNAVAILABLE')
  assert.equal((await encoder.decodeAudio({ format: 'mpa', bytes: frameBytes([0xff, 0xfd, 0x50, 0x80]) })).code, 'FFMPEG_UNAVAILABLE')
  assert.equal((await encoder.decodeAudio({ format: 'mp3', bytes: tagged })).code, 'FFMPEG_UNAVAILABLE')
  assert.equal((await encoder.decodeAudio({ format: 'mp3', bytes: truncatedId3 })).code, 'INVALID_REQUEST')
  assert.equal((await encoder.decodeAudio({ format: 'mp3', bytes: frameBytes([0xff, 0xfb, 0x00, 0xc4]) })).code, 'INVALID_REQUEST')
  assert.equal((await encoder.decodeAudio({ format: 'mp3', bytes: frameBytes([0xff, 0xfb, 0xf0, 0xc4]) })).code, 'INVALID_REQUEST')
  assert.equal((await encoder.decodeAudio({ format: 'mp3', bytes: frameBytes([0xff, 0xf1, 0x50, 0x80]) })).code, 'INVALID_REQUEST')
})

test('#2680: decodeAudio accepts ID3v2-tagged ADTS .aac header and rejects non-ADTS after ID3', async () => {
  // Valid ID3v2 header (10 bytes + 4 bytes tag body) followed by ADTS sync word 0xFF 0xF1.
  const validId3Aac = new Uint8Array([
    0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04,
    0x00, 0x00, 0x00, 0x00,
    0xff, 0xf1, 0x50, 0x80, 0x00, 0x1f, 0xfc,
  ])
  const invalidId3NonAdts = new Uint8Array([
    0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04,
    0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x12, 0x34,
  ])
  const encoder = createVideoEncoder({
    getSidecar: () => null,
    resolvePath: () => ({ path: null, source: 'missing' }),
  })
  // Valid ID3v2+ADTS passes header validation and fails only on missing ffmpeg binary.
  const accepted = await encoder.decodeAudio({ format: 'aac', bytes: validId3Aac })
  assert.equal(accepted.code, 'FFMPEG_UNAVAILABLE')

  // Non-ADTS payload after ID3v2 header is rejected as INVALID_REQUEST before spawning ffmpeg.
  const rejected = await encoder.decodeAudio({ format: 'aac', bytes: invalidId3NonAdts })
  assert.equal(rejected.code, 'INVALID_REQUEST')
})

test('#4681 default executable probe rejects a non-runnable ffmpeg binary instead of falsely reporting available', {
  skip: process.platform === 'win32' && 'Requires POSIX shell executables and chmod',
}, async () => {
  const { chmod, mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-ffmpeg-probe-'))
  try {
    const broken = path.join(dir, 'ffmpeg')
    await writeFile(broken, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    await chmod(broken, 0o755)
    assert.deepEqual(resolveBundledFfmpegPath({
      packaged: true,
      resourcesPath: '/nonexistent-resources',
      platform: process.platform,
      env: { FUTUREOX_FFMPEG_PATH: broken },
    }), { path: null, source: 'missing' })

    const working = path.join(dir, 'ffmpeg-ok')
    await writeFile(working, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    await chmod(working, 0o755)
    assert.deepEqual(resolveBundledFfmpegPath({
      packaged: true,
      resourcesPath: '/nonexistent-resources',
      platform: process.platform,
      env: { FUTUREOX_FFMPEG_PATH: working },
    }), { path: working, source: 'host-env' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
