import { useEffect, useRef } from 'react'
import type { AnimationClip, PlaybackClock } from './animation'
import { desktopBridge } from './desktop'
import { base64ToBytes, bytesToBase64 } from './shared/encoding'
import { resourceLimits } from './resource-budget'

export const AUDIO_SAMPLE_RATE = 48_000
const audioLimits = resourceLimits()
export const MAX_MOTION_AUDIO_BYTES = audioLimits.maxMotionAudioBytes
export const MAX_MOTION_AUDIO_BASE64_CHARS = Math.ceil(MAX_MOTION_AUDIO_BYTES / 3) * 4
const MAX_DECODED_AUDIO_BYTES = audioLimits.maxDecodedAudioBytes
export const motionAudioFormats = ['aac', 'mpa', 'mp3', 'wav'] as const
export type MotionAudioAsset = { format: typeof motionAudioFormats[number]; data: string; durationMs: number }
export type MotionAudioTrack = {
  id: string
  assetId: string
  name: string
  startMs: number
  offsetMs: number
  durationMs: number
  volume: number
  muted: boolean
}
export type MotionAudioErrorCode =
  | 'invalid-selection'
  | 'format-mismatch'
  | 'too-large'
  | 'unsupported-header'
  | 'decode-budget'
  | 'decoded-memory'
  | 'host-rejected'
  | 'missing-source'
  | 'duration-mismatch'
  | 'export-duration'
export class MotionAudioError extends Error {
  readonly code: MotionAudioErrorCode
  constructor(code: MotionAudioErrorCode, message: string) {
    super(message)
    this.name = 'MotionAudioError'
    this.code = code
  }
}
const MOTION_AUDIO_ERROR_TEXT: Record<MotionAudioErrorCode, { zh: string; en: string }> = {
  'invalid-selection': {
    zh: `请选择不超过 ${Math.round(MAX_MOTION_AUDIO_BYTES / 1024 / 1024)} MiB 的 AAC、MPA、MP3 或 WAV 文件。`,
    en: `Select an AAC, MPA, MP3, or WAV file up to ${Math.round(MAX_MOTION_AUDIO_BYTES / 1024 / 1024)} MiB.`,
  },
  'format-mismatch': { zh: '音频格式与文件内容不匹配。', en: 'The audio format does not match the file.' },
  'too-large': { zh: '音频超出单文件大小限制。', en: 'Motion audio exceeds the file size limit.' },
  'unsupported-header': { zh: '不支持的音频文件头。', en: 'Unsupported motion audio header.' },
  'decode-budget': { zh: '音频超出解码时长或内存限制。', en: 'Motion audio exceeds the decoded duration or memory budget.' },
  'decoded-memory': { zh: '音频超出解码内存限制。', en: 'Motion audio exceeds the decoded memory budget.' },
  'host-rejected': { zh: '系统音频解码器拒绝了该文件。', en: 'Host motion audio decoder rejected the source.' },
  'missing-source': { zh: '找不到保存的音频源。', en: 'Motion audio source is missing.' },
  'duration-mismatch': { zh: '音频时长与保存的源不一致。', en: 'Motion audio duration differs from the saved source.' },
  'export-duration': { zh: '音频导出时长超出预览范围。', en: 'Motion audio export duration is outside the preview range.' },
}
export function motionAudioErrorMessage(error: unknown, en: boolean): string {
  const code = error instanceof MotionAudioError ? error.code : undefined
  if (code && Object.hasOwn(MOTION_AUDIO_ERROR_TEXT, code)) {
    return MOTION_AUDIO_ERROR_TEXT[code][en ? 'en' : 'zh']
  }
  return en ? 'The file could not be read or decoded.' : '文件无法读取或解码。'
}

function isAdtsSync(bytes: Uint8Array, offset: number) {
  return offset + 1 < bytes.length && bytes[offset] === 0xff && (bytes[offset + 1] & 0xf6) === 0xf0
}

/** MPEG audio frame header (MP3/MPA): 11-bit sync, non-reserved version and
 * non-zero layer bits (ADTS AAC uses layer 00), plus valid bitrate and sample
 * rate indices. All fields live in the first three frame bytes. */
function isMpegAudioFrame(bytes: Uint8Array, offset: number) {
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

function skipId3v2(bytes: Uint8Array) {
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return undefined
  if (bytes[3] === 0xff || bytes[4] === 0xff) return undefined
  if ((bytes[6] | bytes[7] | bytes[8] | bytes[9]) & 0x80) return undefined
  const tagSize = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f)
  const footer = (bytes[5] & 0x10) ? 10 : 0
  let offset = 10 + tagSize + footer
  while (offset < bytes.length && bytes[offset] === 0) offset++
  return offset
}

function isAacWithOptionalId3(bytes: Uint8Array) {
  if (isAdtsSync(bytes, 0)) return true
  const offset = skipId3v2(bytes)
  return offset !== undefined && isAdtsSync(bytes, offset)
}

function isMpegAudioWithOptionalId3(bytes: Uint8Array) {
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const offset = skipId3v2(bytes)
    return offset !== undefined && isMpegAudioFrame(bytes, offset)
  }
  // Up to 4 bytes of legal zero padding before the first frame sync (seen on
  // some encoders); a tagless standard MP3/MPA starts with 0xFF 0xFB/0xFD/etc.
  let offset = 0
  while (offset < 4 && offset < bytes.length && bytes[offset] === 0) offset++
  return isMpegAudioFrame(bytes, offset)
}

export function hasSupportedAudioHeader(format: MotionAudioAsset['format'], head: Uint8Array) {
  const signature = String.fromCharCode(...head.subarray(0, 12))
  if (format === 'wav') {
    // RF64/BW64 are 64-bit WAV variants with the same WAVE payload.
    const container = signature.slice(0, 4)
    return (container === 'RIFF' || container === 'RF64' || container === 'BW64') && signature.slice(8, 12) === 'WAVE'
  }
  if (format === 'aac') {
    // ADIF is a legal AAC stream header even though browsers mostly emit ADTS.
    if (signature.startsWith('ADIF')) return true
    return isAacWithOptionalId3(head)
  }
  return isMpegAudioWithOptionalId3(head)
}

function decodeArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = bytes.buffer
  if (buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength) {
    return buffer
  }
  return new Uint8Array(bytes).buffer
}

async function decodeSource(
  context: BaseAudioContext,
  bytes: Uint8Array,
  format: MotionAudioAsset['format'],
  fallbackBytes: () => Uint8Array,
) {
  try { return await context.decodeAudioData(decodeArrayBuffer(bytes)) }
  catch (error) {
    const decoder = desktopBridge()?.videoEncode?.decodeAudio
    if (!decoder) throw error
    // decodeAudioData detaches the buffer it receives; recreate the source only
    // when the native decode consumed an exact view and failed.
    const source = bytes.byteLength === 0 ? fallbackBytes() : bytes
    const result = await decoder({ format, bytes: source })
    if (result.status !== 'ok') throw new MotionAudioError('host-rejected', 'Host motion audio decoder rejected the source')
    return context.decodeAudioData(decodeArrayBuffer(result.bytes))
  }
}

function decode(context: BaseAudioContext, asset: MotionAudioAsset) {
  if (asset.data.length > MAX_MOTION_AUDIO_BASE64_CHARS)
    throw new MotionAudioError('too-large', 'Motion audio exceeds the file size limit')
  const bytes = base64ToBytes(asset.data)
  if (!hasSupportedAudioHeader(asset.format, bytes))
    throw new MotionAudioError('unsupported-header', 'Unsupported motion audio header')
  return decodeSource(context, bytes, asset.format, () => base64ToBytes(asset.data))
}

export async function importMotionAudio(file: File): Promise<MotionAudioAsset> {
  const format = motionAudioFormats.find(item => file.name.toLowerCase().endsWith('.' + item))
  if (!format || file.size < 12 || file.size > MAX_MOTION_AUDIO_BYTES)
    throw new MotionAudioError('invalid-selection', `Select an AAC, MPA, MP3, or WAV file up to ${Math.round(MAX_MOTION_AUDIO_BYTES / 1024 / 1024)} MiB`)
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_MOTION_AUDIO_BYTES)
    throw new MotionAudioError('too-large', 'Motion audio exceeds the file size limit')
  if (!hasSupportedAudioHeader(format, bytes))
    throw new MotionAudioError('format-mismatch', 'The audio format does not match the file')
  const data = bytesToBase64(bytes)
  if (data.length > MAX_MOTION_AUDIO_BASE64_CHARS)
    throw new MotionAudioError('too-large', 'Motion audio exceeds the file size limit')
  const context = new OfflineAudioContext(2, 1, AUDIO_SAMPLE_RATE)
  const decoded = await decodeSource(context, bytes, format, () => base64ToBytes(data))
  const durationMs = decoded.duration * 1000
  if (durationMs < 1 || durationMs > 600_000 || decoded.length * decoded.numberOfChannels * 4 > MAX_DECODED_AUDIO_BYTES)
    throw new MotionAudioError('decode-budget', 'Motion audio exceeds the decoded duration or memory budget')
  return { format, data, durationMs }
}

async function decodeTracks(context: BaseAudioContext, clip: AnimationClip, tracks: MotionAudioTrack[]) {
  const assets = clip.motion?.audioAssets ?? {}
  const ids = [...new Set(tracks.map(track => track.assetId))]
  const buffers = new Map<string, AudioBuffer>()
  let decodedBytes = 0
  for (const id of ids) {
    const asset = Object.hasOwn(assets, id) && assets[id]
    if (!asset) throw new MotionAudioError('missing-source', 'Motion audio source is missing')
    const buffer = await decode(context, asset)
    // MP3/AAC decoders apply encoder priming/padding differently across
    // platforms. A 3 ms budget rejected valid files on other OSes; 50 ms stays
    // far below a single animation frame and still detects wrong assets.
    if (Math.abs(buffer.duration * 1000 - asset.durationMs) > 50)
      throw new MotionAudioError('duration-mismatch', 'Motion audio duration differs from the saved source')
    decodedBytes += buffer.length * buffer.numberOfChannels * 4
    if (decodedBytes > MAX_DECODED_AUDIO_BYTES)
      throw new MotionAudioError('decoded-memory', 'Motion audio exceeds the decoded memory budget')
    buffers.set(id, buffer)
  }
  return buffers
}

function reverseAudio(context: BaseAudioContext, buffer: AudioBuffer) {
  const reversed = context.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate)
  for (let channel = 0; channel < buffer.numberOfChannels; channel++)
    reversed.getChannelData(channel).set(buffer.getChannelData(channel).slice().reverse())
  return reversed
}

function schedule(
  context: BaseAudioContext,
  buffers: Map<string, AudioBuffer>,
  tracks: MotionAudioTrack[],
  clipMs: number,
  phaseMs: number,
  speed: number,
  reverse = false,
  maxDurationMs?: number,
) {
  const startAt = context.currentTime
  const reversed = new Map<string, AudioBuffer>()
  for (const track of tracks) {
    const start = reverse ? clipMs - track.startMs - track.durationMs : track.startMs
    const advanced = Math.max(0, phaseMs - start)
    if (advanced >= track.durationMs) continue
    const playAtMs = Math.max(0, start - phaseMs) / speed
    let playDurationMs = track.durationMs - advanced
    if (maxDurationMs !== undefined) {
      if (playAtMs >= maxDurationMs) continue
      playDurationMs = Math.min(playDurationMs, (maxDurationMs - playAtMs) * speed)
      if (playDurationMs <= 0) continue
    }
    let buffer = buffers.get(track.assetId)!
    let offset = track.offsetMs
    if (reverse) {
      offset = Math.max(0, buffer.duration * 1000 - offset - track.durationMs)
      if (!reversed.has(track.assetId)) reversed.set(track.assetId, reverseAudio(context, buffer))
      buffer = reversed.get(track.assetId)!
    }
    const source = context.createBufferSource(), gain = context.createGain()
    source.buffer = buffer
    source.playbackRate.value = speed
    gain.gain.value = track.volume
    source.connect(gain).connect(context.destination)
    source.start(startAt + playAtMs / 1000, (offset + advanced) / 1000, playDurationMs / 1000)
  }
}

/** Preview and export schedule the same tracks against the same clip clock. */
export function useMotionAudio(clip: AnimationClip, clock: PlaybackClock, playing: boolean, time: number,
  epoch: number, speed: number, onError: (message: string) => void) {
  const decoded = useRef<{ clip: AnimationClip; buffers: Promise<Map<string, AudioBuffer>> } | undefined>(undefined)
  const iteration = clip.repeat === 'once' ? 0 : Math.floor(Math.max(0, time - clip.delayMs) / clip.durationMs)
  useEffect(() => {
    if (!playing) return
    const tracks = (clip.motion?.audio ?? []).filter(track => !track.muted && track.volume > 0)
    if (!tracks.length) return
    const context = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE })
    let current = true
    const start = async () => {
      if (decoded.current?.clip !== clip) decoded.current = {
        clip, buffers: decodeTracks(new OfflineAudioContext(2, 1, AUDIO_SAMPLE_RATE), clip, tracks),
      }
      const [buffers] = await Promise.all([decoded.current.buffers, context.resume()])
      if (!current) return
      const elapsed = clock.value(performance.now()) - clip.delayMs
      const phaseMs = clip.repeat === 'once' || elapsed < 0 ? elapsed : elapsed % clip.durationMs
      const reverse = clip.repeat === 'alternate' && Math.floor(elapsed / clip.durationMs) % 2 === 1
      schedule(context, buffers, tracks, clip.durationMs, phaseMs, speed, reverse)
    }
    void start().catch(() => { if (current) onError('Unable to play the saved motion audio') })
    return () => { current = false; void context.close().catch(() => {}) }
  }, [clip, clock, playing, epoch, speed, iteration, onError])
}

function encodeWave(buffer: AudioBuffer) {
  const samples = buffer.length * 4
  const result = new Uint8Array(44 + samples)
  const header = new DataView(result.buffer)
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) header.setUint8(offset + i, text.charCodeAt(i))
  }
  write(0, 'RIFF'); header.setUint32(4, samples + 36, true)
  write(8, 'WAVEfmt '); header.setUint32(16, 16, true)
  header.setUint16(20, 1, true); header.setUint16(22, 2, true)
  header.setUint32(24, AUDIO_SAMPLE_RATE, true); header.setUint32(28, AUDIO_SAMPLE_RATE * 4, true)
  header.setUint16(32, 4, true); header.setUint16(34, 16, true)
  write(36, 'data'); header.setUint32(40, samples, true)
  for (let channel = 0; channel < 2; channel++) {
    const pcm = buffer.getChannelData(channel)
    for (let i = 0; i < pcm.length; i++) {
      const value = Math.max(-1, Math.min(1, pcm[i]))
      header.setInt16(44 + i * 4 + channel * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
    }
  }
  return result
}

export async function mixMotionAudio(clip: AnimationClip, durationMs: number) {
  const tracks = (clip.motion?.audio ?? []).filter(track => !track.muted && track.volume > 0)
  if (!tracks.length) return
  if (!(durationMs > 0 && durationMs <= 600_000))
    throw new MotionAudioError('export-duration', 'Motion audio export duration is outside the preview range')
  const context = new OfflineAudioContext(2, Math.ceil(durationMs * AUDIO_SAMPLE_RATE / 1000), AUDIO_SAMPLE_RATE)
  const buffers = await decodeTracks(context, clip, tracks)
  if (clip.repeat === 'loop' || clip.repeat === 'alternate') {
    for (let iter = 0; ; iter += 1) {
      const iterStartMs = clip.delayMs + iter * clip.durationMs
      if (iterStartMs >= durationMs) break
      const reverse = clip.repeat === 'alternate' && iter % 2 === 1
      schedule(context, buffers, tracks, clip.durationMs, -iterStartMs, 1, reverse, durationMs)
    }
  } else {
    schedule(context, buffers, tracks, clip.durationMs, -clip.delayMs, 1, false, durationMs)
  }
  return encodeWave(await context.startRendering())
}
