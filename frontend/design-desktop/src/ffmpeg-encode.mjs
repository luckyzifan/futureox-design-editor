// Resolve FFmpeg strictly under trusted host policy (bundled -> trusted host
// env override -> verified OS standard install path -> dev-only PATH).
// The renderer receives bytes, never a filesystem path, and can never specify
// or override the FFmpeg executable path.
import { randomUUID } from 'node:crypto'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { hostResourceLimits } from './resource-budget.mjs'

const hostLimits = hostResourceLimits()
// 600 s stereo 48 kHz 16-bit PCM WAV plus header slack: bounded by the max
// motion clip/audio duration and shared with Rust `ffmpeg_encode.rs`.
export const MAX_MIXED_AUDIO_BYTES = 600 * 48_000 * 4 + 1024
const maxDecodedWaveBytes = Math.min(hostLimits.maxDecodedAudioBytes, MAX_MIXED_AUDIO_BYTES)
export const VIDEO_LIMITS = {
  maxFrames: Math.max(1800, hostLimits.maxFfmpegFrames * 6),
  sidecarMaxFrames: hostLimits.maxFfmpegFrames,
  maxFrameBytes: Math.max(hostLimits.maxFfmpegFrameBytes, Math.floor(hostLimits.maxFfmpegOutputBytes / 8)),
  maxTotalBytes: hostLimits.maxFfmpegOutputBytes,
  maxOutputBytes: hostLimits.maxFfmpegOutputBytes,
  maxAudioBytes: maxDecodedWaveBytes,
  minFps: 1,
  maxFps: 60,
}

const TRUSTED_STANDARD_FFMPEG_PATHS = {
  darwin: ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'],
  linux: ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'],
  win32: ['C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe'],
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_IHDR_SIZE = 33
const run = promisify(execFile)
const audioDemuxers = new Map([['aac', 'aac'], ['mpa', 'mp3'], ['mp3', 'mp3'], ['wav', 'wav']])
const maxAudioSourceBytes = hostLimits.maxMotionAudioBytes

function isAdtsSync(bytes, offset) {
  return offset + 1 < bytes.length && bytes[offset] === 0xff && (bytes[offset + 1] & 0xf6) === 0xf0
}

function skipId3v2(bytes) {
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return undefined
  if (bytes[3] === 0xff || bytes[4] === 0xff) return undefined
  if ((bytes[6] | bytes[7] | bytes[8] | bytes[9]) & 0x80) return undefined
  const tagSize = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f)
  const footer = (bytes[5] & 0x10) ? 10 : 0
  let offset = 10 + tagSize + footer
  while (offset < bytes.length && bytes[offset] === 0) offset++
  return offset
}

function isAacWithOptionalId3(bytes) {
  if (isAdtsSync(bytes, 0)) return true
  const offset = skipId3v2(bytes)
  return offset !== undefined && isAdtsSync(bytes, offset)
}

function isMpegAudioFrame(bytes, offset) {
  if (offset + 2 >= bytes.length) return false
  const first = bytes[offset], second = bytes[offset + 1], third = bytes[offset + 2]
  if (first !== 0xff || (second & 0xe0) !== 0xe0) return false
  if (((second >> 3) & 0x03) === 0x01) return false
  if (((second >> 1) & 0x03) === 0x00) return false
  const bitrateIndex = (third >> 4) & 0x0f
  if (bitrateIndex === 0x00 || bitrateIndex === 0x0f) return false
  if (((third >> 2) & 0x03) === 0x03) return false
  return true
}

function isMpegAudioWithOptionalId3(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const offset = skipId3v2(bytes)
    return offset !== undefined && isMpegAudioFrame(bytes, offset)
  }
  let offset = 0
  while (offset < 4 && offset < bytes.length && bytes[offset] === 0) offset++
  return isMpegAudioFrame(bytes, offset)
}

function isRiffWave(bytes) {
  if (bytes.byteLength < 12) return false
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, 12)
  return head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE'
}

function assertMixedAudio(audio) {
  if (audio === undefined) return
  if (!(audio instanceof Uint8Array) || audio.byteLength <= 44 ||
      audio.byteLength > VIDEO_LIMITS.maxAudioBytes || !isRiffWave(audio)) {
    throw fail('INVALID_REQUEST', 'Mixed audio must be bounded PCM wave bytes')
  }
}

function motionAudioSource(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).some(key => !['format', 'bytes'].includes(key)) ||
      !audioDemuxers.has(value.format) || !(value.bytes instanceof Uint8Array) ||
      value.bytes.byteLength < 12 || value.bytes.byteLength > maxAudioSourceBytes)
    throw fail('INVALID_REQUEST', 'Unsupported motion audio input')
  const bytes = Buffer.from(value.bytes)
  const matches = value.format === 'wav' ? isRiffWave(bytes)
    : value.format === 'aac' ? isAacWithOptionalId3(bytes)
    : isMpegAudioWithOptionalId3(bytes)
  if (!matches) throw fail('INVALID_REQUEST', 'Motion audio format does not match its header')
  return bytes
}

async function decodeMotionAudio(ffmpegPath, request) {
  const bytes = motionAudioSource(request)
  if (!isAbsolutePlatformPath(ffmpegPath, process.platform)) throw fail('FFMPEG_UNAVAILABLE', 'Audio decoder is unavailable')
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-audio-'))
  try {
    const source = path.join(root, 'source.audio')
    const wave = path.join(root, 'decoded.wav')
    await writeFile(source, bytes, { mode: 0o600 })
    try {
      await run(ffmpegPath, [
        '-nostdin', '-hide_banner', '-loglevel', 'error',
        '-protocol_whitelist', 'file', '-f', audioDemuxers.get(request.format), '-i', source,
        '-map', '0:a:0', '-vn', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
        '-t', '600.1', '-fs', String(maxDecodedWaveBytes + 65536), '-f', 'wav', wave,
      ], { timeout: 45_000, maxBuffer: 64 * 1024, windowsHide: true })
    } catch {
      throw fail('AUDIO_DECODE_FAILED', 'Audio decoder could not open the source')
    }
    const { size } = await stat(wave)
    if (size <= 44 || size > maxDecodedWaveBytes) throw fail('TOO_LARGE', 'Decoded motion audio exceeds its budget')
    return { status: 'ok', bytes: await readFile(wave) }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

export function ffmpegExecutableName(platform = process.platform) {
  return platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

function isAbsolutePlatformPath(candidate, platform) {
  if (typeof candidate !== 'string' || !candidate || /[\u0000-\u001f]/.test(candidate)) return false
  return platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(candidate) : path.posix.isAbsolute(candidate)
}

const ffmpegProbeCache = new Map()
const ffmpegProbePending = new Map()
function executableStamp(candidate, platform) {
  let info
  try {
    info = statSync(candidate)
    if (!info.isFile()) return null
    if (platform !== 'win32') accessSync(candidate, fsConstants.X_OK)
  } catch {
    return null
  }
  return `${info.size}:${info.mtimeMs}`
}
function defaultExecutableCheck(candidate, platform) {
  const stamp = executableStamp(candidate, platform)
  if (stamp === null) return false
  const cached = ffmpegProbeCache.get(candidate)
  if (cached && cached.stamp === stamp) return cached.ok
  try {
    // Verify the resolved binary can actually launch (guards against wrong-arch,
    // missing shared libraries, or quarantined executables on macOS/Linux).
    execFileSync(candidate, ['-version'], { timeout: 2500, stdio: 'ignore', windowsHide: true })
    ffmpegProbeCache.set(candidate, { stamp, ok: true })
    return true
  } catch {
    ffmpegProbeCache.set(candidate, { stamp, ok: false })
    return false
  }
}
async function defaultExecutableCheckAsync(candidate, platform) {
  const stamp = executableStamp(candidate, platform)
  if (stamp === null) return false
  const cached = ffmpegProbeCache.get(candidate)
  if (cached && cached.stamp === stamp) return cached.ok
  const key = `${candidate}\0${stamp}`
  const pending = ffmpegProbePending.get(key)
  if (pending) return pending
  let probe
  probe = run(candidate, ['-version'], { timeout: 2500, windowsHide: true }).then(
    () => true,
    () => false,
  ).then(ok => {
    ffmpegProbeCache.set(candidate, { stamp, ok })
    return ok
  }).finally(() => {
    if (ffmpegProbePending.get(key) === probe) ffmpegProbePending.delete(key)
  })
  ffmpegProbePending.set(key, probe)
  return probe
}

export function trustedStandardFfmpegPaths(platform = process.platform) {
  return TRUSTED_STANDARD_FFMPEG_PATHS[platform] ?? []
}

function* ffmpegPathCandidates(name, env, paths) {
  const pathEnv = env?.PATH || env?.Path || ''
  for (const directory of pathEnv.split(paths.delimiter)) {
    if (directory) yield paths.join(directory, name)
  }
}

/**
 * Trusted host-owned FFmpeg resolution order (fail closed):
 * 1. Bundled binary (`resourcesPath/bin/ffmpeg` in packaged apps, `resourcesRoot/bin/ffmpeg` in dev)
 * 2. Trusted host env override (`FUTUREOX_FFMPEG_PATH`, must be an absolute executable path)
 * 3. Verified standard host install locations (e.g. macOS Homebrew `/opt/homebrew/bin/ffmpeg`,
 *    `/usr/local/bin/ffmpeg`, Linux `/usr/bin/ffmpeg`, Windows Program Files)
 * 4. Unpackaged dev-only `PATH` lookup (never used in packaged apps).
 */
export function resolveBundledFfmpegPath({
  packaged,
  resourcesPath,
  resourcesRoot,
  platform = process.platform,
  env = process.env,
  exists,
  isExecutable,
} = {}) {
  const name = ffmpegExecutableName(platform)
  const paths = platform === 'win32' ? path.win32 : path.posix
  const check = isExecutable ?? (exists ? candidate => Boolean(exists(candidate)) : candidate => defaultExecutableCheck(candidate, platform))
  const root = packaged ? resourcesPath : resourcesRoot
  if (typeof root === 'string' && root) {
    const bundled = paths.join(root, 'bin', name)
    if (isAbsolutePlatformPath(bundled, platform) && check(bundled)) return { path: bundled, source: 'bundled' }
  }
  const hostOverride = typeof env?.FUTUREOX_FFMPEG_PATH === 'string' ? env.FUTUREOX_FFMPEG_PATH.trim() : ''
  if (hostOverride) {
    if (isAbsolutePlatformPath(hostOverride, platform) && check(hostOverride)) {
      return { path: hostOverride, source: 'host-env' }
    }
    // Fail closed if the host explicitly configured an invalid/non-executable override.
    return { path: null, source: 'missing' }
  }
  for (const standardPath of trustedStandardFfmpegPaths(platform)) {
    if (check(standardPath)) return { path: standardPath, source: 'host-standard' }
  }
  if (!packaged) {
    for (const candidate of ffmpegPathCandidates(name, env, paths)) {
      if (isAbsolutePlatformPath(candidate, platform) && check(candidate)) return { path: candidate, source: 'path' }
    }
  }
  return { path: null, source: 'missing' }
}

export async function resolveBundledFfmpegPathAsync({
  packaged,
  resourcesPath,
  resourcesRoot,
  platform = process.platform,
  env = process.env,
  exists,
  isExecutable,
} = {}) {
  const name = ffmpegExecutableName(platform)
  const paths = platform === 'win32' ? path.win32 : path.posix
  const check = isExecutable
    ? async candidate => Boolean(await isExecutable(candidate))
    : exists
      ? async candidate => Boolean(await exists(candidate))
      : candidate => defaultExecutableCheckAsync(candidate, platform)
  const root = packaged ? resourcesPath : resourcesRoot
  if (typeof root === 'string' && root) {
    const bundled = paths.join(root, 'bin', name)
    if (isAbsolutePlatformPath(bundled, platform) && await check(bundled)) return { path: bundled, source: 'bundled' }
  }
  const hostOverride = typeof env?.FUTUREOX_FFMPEG_PATH === 'string' ? env.FUTUREOX_FFMPEG_PATH.trim() : ''
  if (hostOverride) {
    if (isAbsolutePlatformPath(hostOverride, platform) && await check(hostOverride)) {
      return { path: hostOverride, source: 'host-env' }
    }
    return { path: null, source: 'missing' }
  }
  for (const standardPath of trustedStandardFfmpegPaths(platform)) {
    if (await check(standardPath)) return { path: standardPath, source: 'host-standard' }
  }
  if (!packaged) {
    for (const candidate of ffmpegPathCandidates(name, env, paths)) {
      if (isAbsolutePlatformPath(candidate, platform) && await check(candidate)) return { path: candidate, source: 'path' }
    }
  }
  return { path: null, source: 'missing' }
}

function fail(code, message) {
  return Object.assign(new Error(message), { code })
}

export function pngFrameBuffers(frames) {
  if (!Array.isArray(frames) || frames.length < 1 || frames.length > VIDEO_LIMITS.maxFrames) {
    throw fail('INVALID_REQUEST', `Frame count must be from 1 to ${VIDEO_LIMITS.maxFrames}`)
  }
  let total = 0
  return Array.from(frames, (frame, index) => {
    if (!(ArrayBuffer.isView(frame) || frame instanceof ArrayBuffer) ||
        frame.byteLength < PNG_IHDR_SIZE || frame.byteLength > VIDEO_LIMITS.maxFrameBytes) {
      throw fail('INVALID_REQUEST', `Frame ${index + 1} is not a bounded PNG`)
    }
    let buffer
    if (Buffer.isBuffer(frame)) {
      buffer = frame
    } else if (ArrayBuffer.isView(frame)) {
      buffer = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength)
    } else {
      buffer = Buffer.from(frame)
    }
    if (!buffer.subarray(0, 8).equals(PNG_MAGIC) || buffer.readUInt32BE(8) !== 13 ||
        buffer.toString('latin1', 12, 16) !== 'IHDR' || buffer.readInt32BE(16) <= 0 || buffer.readInt32BE(20) <= 0) {
      throw fail('INVALID_REQUEST', `Frame ${index + 1} is not a bounded PNG`)
    }
    total += buffer.length
    if (total > VIDEO_LIMITS.maxTotalBytes) throw fail('TOO_LARGE', 'PNG sequence exceeds byte budget')
    return buffer
  })
}

function outputMagicOk(container, bytes) {
  if (container === 'webm') {
    return bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
  }
  if (bytes.length < 16 || bytes.toString('latin1', 4, 8) !== 'ftyp') return false
  const boxSize = bytes.readUInt32BE(0)
  return boxSize >= 16 && boxSize <= bytes.length && boxSize % 4 === 0
}

async function readBoundedVideoOutput(outputPath, format) {
  let info
  try {
    info = await stat(outputPath)
  } catch {
    throw fail('VIDEO_ENCODE_FAILED', 'FFmpeg did not write a bounded MP4 or WebM file')
  }
  // Check the on-disk size before reading the whole file into memory.
  if (!info.isFile() || info.size < 8 || info.size > VIDEO_LIMITS.maxOutputBytes) {
    throw fail('VIDEO_ENCODE_FAILED', 'FFmpeg did not write a bounded MP4 or WebM file')
  }
  const bytes = await readFile(outputPath)
  if (bytes.length < 8 || bytes.length > VIDEO_LIMITS.maxOutputBytes || !outputMagicOk(format, bytes)) {
    throw fail('VIDEO_ENCODE_FAILED', 'FFmpeg did not write a bounded MP4 or WebM file')
  }
  return bytes
}

/**
 * Streams PNG frames into FFmpeg via `image2pipe` stdin with backpressure so
 * long clips (up to 1800 frames / 30s @ 60fps / 75s @ 24fps) encode without
 * staging 1800 separate PNG files on disk or unbounded memory growth.
 */
export async function encodeVideoStreaming({
  ffmpegPath,
  format,
  fps,
  frames,
  audio,
  spawnProcess = spawn,
  timeoutMs = 240_000,
}) {
  if (format !== 'mp4' && format !== 'webm') throw fail('INVALID_REQUEST', 'Video format must be mp4 or webm')
  if (!Number.isInteger(fps) || fps < VIDEO_LIMITS.minFps || fps > VIDEO_LIMITS.maxFps) {
    throw fail('INVALID_REQUEST', 'Frame rate must be an integer from 1 to 60')
  }
  if (!isAbsolutePlatformPath(ffmpegPath, process.platform)) {
    throw fail('FFMPEG_UNAVAILABLE', 'FFmpeg executable is unavailable')
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw fail('INVALID_REQUEST', 'Video encode timeout must be a supported positive duration')
  }
  const buffers = pngFrameBuffers(frames)
  assertMixedAudio(audio)
  const root = await mkdtemp(path.join(tmpdir(), `futureox-ffmpeg-stream-${randomUUID()}-`))
  try {
    const outputPath = path.join(root, `motion.${format}`)
    const audioPath = audio === undefined ? undefined : path.join(root, 'mixed.wav')
    if (audioPath) await writeFile(audioPath, audio, { mode: 0o600 })
    const args = [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-protocol_whitelist', 'pipe', '-f', 'image2pipe', '-vcodec', 'png', '-framerate', String(fps), '-i', 'pipe:0',
      ...(audioPath ? ['-protocol_whitelist', 'file', '-f', 'wav', '-i', audioPath, '-map', '0:v:0', '-map', '1:a:0'] : []),
      '-frames:v', String(buffers.length),
      '-vf', 'scale=ceil(iw/2)*2:ceil(ih/2)*2',
      ...(format === 'mp4'
        ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
        : ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '6', '-b:v', '0', '-crf', '34', '-pix_fmt', 'yuva420p']),
      ...(audioPath
        ? ['-c:a', format === 'mp4' ? 'aac' : 'libopus', '-b:a', '128k', '-shortest']
        : ['-an']),
      '-fs', String(VIDEO_LIMITS.maxOutputBytes), outputPath,
    ]
    await new Promise((resolve, reject) => {
      const child = spawnProcess(ffmpegPath, args, {
        stdio: ['pipe', 'ignore', 'pipe'],
        windowsHide: true,
      })
      let settled = false
      let failure = null
      let fedAllFrames = false
      let wakeDrain = null
      const finish = err => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        wakeDrain?.()
        try { child.stdin?.destroy?.() } catch {}
        if (err) reject(err)
        else resolve()
      }
      const stop = error => {
        if (settled || failure) return
        failure = error
        wakeDrain?.()
        try { child.kill('SIGKILL') } catch {}
      }
      const timer = setTimeout(() => stop(fail('BACKEND_TIMEOUT', 'Video encoding timed out')), timeoutMs)
      const onPipeError = () => stop(fail('VIDEO_ENCODE_FAILED', 'FFmpeg closed the frame input early'))
      child.stdin.on('error', onPipeError)
      child.stderr?.on('data', () => { /* drain bounded stderr without leaking details */ })
      child.once('error', () => finish(failure ?? fail('FFMPEG_UNAVAILABLE', 'FFmpeg process failed to start')))
      child.once('close', (code) => {
        finish(failure ?? (code === 0 && fedAllFrames ? null : fail('VIDEO_ENCODE_FAILED', 'FFmpeg streaming encode failed')))
      })
      const waitForDrain = () => new Promise((resolveDrain) => {
        const stdin = child.stdin
        if (settled || failure || stdin.destroyed || stdin.writableEnded) {
          resolveDrain(false)
          return
        }
        const cleanup = (ok) => {
          stdin.off('drain', onDrain)
          stdin.off('close', wake)
          if (wakeDrain === wake) wakeDrain = null
          resolveDrain(ok)
        }
        const onDrain = () => cleanup(true)
        const wake = () => cleanup(false)
        wakeDrain = wake
        stdin.once('drain', onDrain)
        stdin.once('close', wake)
      })
      void (async () => {
        try {
          for (const buf of buffers) {
            if (settled || failure) return
            if (!child.stdin.write(buf) && !(await waitForDrain())) return
          }
          if (!settled && !failure && !child.stdin.writableEnded) {
            child.stdin.end()
            fedAllFrames = true
          }
        } catch {
          onPipeError()
        }
      })()
    })
    const bytes = await readBoundedVideoOutput(outputPath, format)
    return {
      status: 'ok',
      bytes,
      mime: format === 'mp4' ? 'video/mp4' : 'video/webm',
      container: format,
      byteLength: bytes.length,
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

export async function encodeVideoWithSidecar({ sidecar, ffmpegPath, format, fps, frames, audio, spawnProcess }) {
  if (format !== 'mp4' && format !== 'webm') throw fail('INVALID_REQUEST', 'Video format must be mp4 or webm')
  if (!Number.isInteger(fps) || fps < VIDEO_LIMITS.minFps || fps > VIDEO_LIMITS.maxFps) {
    throw fail('INVALID_REQUEST', 'Frame rate must be an integer from 1 to 60')
  }
  if (!isAbsolutePlatformPath(ffmpegPath, process.platform)) throw fail('FFMPEG_UNAVAILABLE', 'Bundled FFmpeg is not installed')
  const buffers = pngFrameBuffers(frames)
  assertMixedAudio(audio)
  if (buffers.length > VIDEO_LIMITS.sidecarMaxFrames) {
    return encodeVideoStreaming({ ffmpegPath, format, fps, frames: buffers, audio, ...(spawnProcess ? { spawnProcess } : {}) })
  }
  if (!sidecar || typeof sidecar.request !== 'function') throw fail('BACKEND_UNAVAILABLE', 'Desktop backend is not running')
  const root = await mkdtemp(path.join(tmpdir(), `futureox-ffmpeg-${randomUUID()}-`))
  try {
    const framesDir = path.join(root, 'frames')
    await mkdir(framesDir)
    // Write PNG frames with bounded concurrency instead of serializing up to 300 disk writes.
    const WRITE_CONCURRENCY = 16
    let nextFrame = 0
    const writeWorker = async () => {
      while (nextFrame < buffers.length) {
        const index = nextFrame++
        await writeFile(path.join(framesDir, `frame_${String(index + 1).padStart(6, '0')}.png`), buffers[index])
      }
    }
    await Promise.all(Array.from({ length: Math.min(WRITE_CONCURRENCY, buffers.length) }, writeWorker))
    const outputPath = path.join(root, `motion.${format}`)
    const audioPath = audio === undefined ? undefined : path.join(root, 'mixed.wav')
    if (audioPath) await writeFile(audioPath, audio, { mode: 0o600 })
    await sidecar.request('video.encode', {
      ffmpegPath,
      framesDir,
      outputPath,
      container: format,
      fps,
      frameCount: buffers.length,
      ...(audioPath ? { audioPath } : {}),
    })
    const bytes = await readBoundedVideoOutput(outputPath, format)
    return {
      status: 'ok',
      bytes,
      mime: format === 'mp4' ? 'video/mp4' : 'video/webm',
      container: format,
      byteLength: bytes.length,
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const SAFE_VIDEO_ENCODE_ERRORS = {
  FFMPEG_UNAVAILABLE: 'Bundled FFmpeg is not installed',
  BACKEND_UNAVAILABLE: 'Desktop backend is not running',
  BACKEND_TIMEOUT: 'Video encoding timed out',
  INVALID_REQUEST: 'Invalid video encode request',
  TOO_LARGE: 'Video encode input exceeds the size limit',
  BUSY: 'Another video encode is already running',
  VIDEO_ENCODE_FAILED: 'FFmpeg encode failed',
}

export function createVideoEncoder({ getSidecar, resolvePath }) {
  let active = false
  let decoding = false
  return {
    status() {
      const resolved = resolvePath()
      if (resolved && typeof resolved.then === 'function') {
        return resolved.then(value => ({ status: 'ok', available: Boolean(value.path), source: value.source }))
      }
      return { status: 'ok', available: Boolean(resolved.path), source: resolved.source }
    },
    async decodeAudio(value) {
      if (decoding) return { status: 'error', code: 'BUSY', message: 'Another audio source is already being decoded' }
      decoding = true
      try {
        const resolved = await Promise.resolve(resolvePath())
        return await decodeMotionAudio(resolved.path, value)
      } catch (error) {
        return { status: 'error', code: error.code || 'AUDIO_DECODE_FAILED', message: 'Could not decode motion audio' }
      } finally { decoding = false }
    },
    async encode(value) {
      if (active) return { status: 'error', code: 'BUSY', message: 'Another video encode is already running' }
      active = true
      try {
        const resolved = await Promise.resolve(resolvePath())
        if (!resolved.path) throw fail('FFMPEG_UNAVAILABLE', 'Bundled FFmpeg is not installed')
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('INVALID_REQUEST', 'Invalid video encode request')
        const extra = Object.keys(value).filter(key => !['format', 'fps', 'frames', 'audio'].includes(key))
        if (extra.length) throw fail('INVALID_REQUEST', 'Invalid video encode request')
        return await encodeVideoWithSidecar({
          sidecar: getSidecar(),
          ffmpegPath: resolved.path,
          format: value.format,
          fps: value.fps,
          frames: value.frames,
          audio: value.audio,
        })
      } catch (error) {
        const code = typeof error?.code === 'string' && Object.hasOwn(SAFE_VIDEO_ENCODE_ERRORS, error.code)
          ? error.code
          : 'VIDEO_ENCODE_FAILED'
        return { status: 'error', code, message: SAFE_VIDEO_ENCODE_ERRORS[code] }
      } finally {
        active = false
      }
    },
  }
}

export function registerVideoEncode(ipcMain, { packaged, resourcesPath, resourcesRoot, getSidecar, assertSender }) {
  const encoder = createVideoEncoder({
    getSidecar,
    resolvePath: () => resolveBundledFfmpegPathAsync({
      packaged: typeof packaged === 'function' ? packaged() : packaged,
      resourcesPath: typeof resourcesPath === 'function' ? resourcesPath() : resourcesPath,
      resourcesRoot,
    }),
  })
  const handle = (name, action) => {
    ipcMain.handle(`design-desktop:${name}`, async (event, value) => {
      assertSender(event)
      return action(value)
    })
  }
  handle('video-encode-status', () => encoder.status())
  handle('video-encode', value => encoder.encode(value))
  handle('video-decode-audio', value => encoder.decodeAudio(value))
  return encoder
}
