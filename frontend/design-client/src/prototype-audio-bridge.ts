/** Timeline audio playback bridge for PrototypePlayer. Schedules authored
 * `clip.motion.audio` tracks synchronized with each active clip's PlaybackClock
 * and safely no-ops in headless / non-WebAudio environments. */
import { useEffect, useRef } from 'react'
import type { AnimationClip, PlaybackClock } from './animation'
import { desktopBridge } from './desktop'
import {
  AUDIO_SAMPLE_RATE,
  hasSupportedAudioHeader,
  MAX_MOTION_AUDIO_BASE64_CHARS,
  type MotionAudioAsset,
  type MotionAudioTrack,
} from './motion-audio'
import { resourceLimits } from './resource-budget'
import { base64ToBytes } from './shared/encoding'

const MAX_DECODED_BYTES = resourceLimits().maxDecodedAudioBytes

export type ActivePrototypeAudioClip = {
  clip: AnimationClip
  playing: boolean
  timeMs: number
  serial: number
  clock?: PlaybackClock
}

function webAudioAvailable(): boolean {
  return typeof AudioContext === 'function' && typeof OfflineAudioContext === 'function'
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = bytes.buffer
  if (buf instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === buf.byteLength) return buf
  return new Uint8Array(bytes).buffer
}

async function decodeAsset(context: BaseAudioContext, asset: MotionAudioAsset): Promise<AudioBuffer> {
  if (asset.data.length > MAX_MOTION_AUDIO_BASE64_CHARS) throw new Error('Motion audio exceeds file size limit')
  const bytes = base64ToBytes(asset.data)
  if (!hasSupportedAudioHeader(asset.format, bytes)) throw new Error('Unsupported motion audio header')
  try {
    return await context.decodeAudioData(toArrayBuffer(bytes))
  } catch (error) {
    const decoder = desktopBridge()?.videoEncode?.decodeAudio
    if (!decoder) throw error
    const source = bytes.byteLength === 0 ? base64ToBytes(asset.data) : bytes
    const result = await decoder({ format: asset.format, bytes: source })
    if (result.status !== 'ok') throw new Error('Host motion audio decoder rejected source')
    return context.decodeAudioData(toArrayBuffer(result.bytes))
  }
}

async function decodeClipAudioTracks(
  context: BaseAudioContext,
  clip: AnimationClip,
  tracks: readonly MotionAudioTrack[],
): Promise<Map<string, AudioBuffer>> {
  const assets = clip.motion?.audioAssets ?? {}
  const buffers = new Map<string, AudioBuffer>()
  let decodedBytes = 0
  for (const id of new Set(tracks.map(track => track.assetId))) {
    const asset = Object.hasOwn(assets, id) ? assets[id] : undefined
    if (!asset) continue
    const buffer = await decodeAsset(context, asset)
    decodedBytes += buffer.length * buffer.numberOfChannels * 4
    if (decodedBytes > MAX_DECODED_BYTES) throw new Error('Motion audio exceeds decoded memory budget')
    buffers.set(id, buffer)
  }
  return buffers
}

function reverseBuffer(context: BaseAudioContext, buffer: AudioBuffer): AudioBuffer {
  const out = context.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate)
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    out.getChannelData(ch).set(buffer.getChannelData(ch).slice().reverse())
  }
  return out
}

function scheduleClipTracks(
  context: AudioContext,
  buffers: ReadonlyMap<string, AudioBuffer>,
  tracks: readonly MotionAudioTrack[],
  clipDurationMs: number,
  phaseMs: number,
  reverse: boolean,
): AudioBufferSourceNode[] {
  const started: AudioBufferSourceNode[] = []
  const startAt = context.currentTime
  const reversedCache = new Map<string, AudioBuffer>()
  for (const track of tracks) {
    const baseBuffer = buffers.get(track.assetId)
    if (!baseBuffer) continue
    const start = reverse ? clipDurationMs - track.startMs - track.durationMs : track.startMs
    const advanced = Math.max(0, phaseMs - start)
    if (advanced >= track.durationMs) continue
    const playAtMs = Math.max(0, start - phaseMs)
    const playDurationMs = track.durationMs - advanced
    if (playDurationMs <= 0) continue
    let buffer = baseBuffer
    let offset = track.offsetMs
    if (reverse) {
      offset = Math.max(0, buffer.duration * 1000 - offset - track.durationMs)
      const cached = reversedCache.get(track.assetId)
      if (cached) buffer = cached
      else {
        const rev = reverseBuffer(context, buffer)
        reversedCache.set(track.assetId, rev)
        buffer = rev
      }
    }
    const source = context.createBufferSource()
    const gain = context.createGain()
    source.buffer = buffer
    gain.gain.value = Math.max(0, Math.min(2, track.volume))
    source.connect(gain).connect(context.destination)
    source.start(startAt + playAtMs / 1000, Math.max(0, (offset + advanced) / 1000), playDurationMs / 1000)
    started.push(source)
  }
  return started
}

/** Play audible timeline audio tracks for all currently playing prototype
 * animation clips. Completely silent no-op when WebAudio is unavailable. */
export function usePrototypeTimelineAudio(clips: readonly ActivePrototypeAudioClip[]): string | undefined {
  const cacheRef = useRef<WeakMap<AnimationClip, Promise<Map<string, AudioBuffer>>>>(new WeakMap())
  const audible = clips.filter(item =>
    item.playing && (item.clip.motion?.audio ?? []).some(track => !track.muted && track.volume > 0),
  )
  const key = audible
    .map(item => {
      const iter = item.clip.repeat === 'once' || item.clip.durationMs <= 0
        ? 0
        : Math.floor(Math.max(0, item.timeMs - item.clip.delayMs) / item.clip.durationMs)
      return `${item.clip.id}:${item.serial}:${iter}`
    })
    .join('|')
  const latestRef = useRef(audible)
  latestRef.current = audible

  useEffect(() => {
    const active = latestRef.current
    if (!active.length || !webAudioAvailable()) return
    let alive = true
    const cleanups: Array<() => void> = []
    for (const item of active) {
      const tracks = (item.clip.motion?.audio ?? []).filter(track => !track.muted && track.volume > 0)
      if (!tracks.length) continue
      let context: AudioContext
      try {
        context = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE })
      } catch (error) {
        void error
        continue
      }
      const sources: AudioBufferSourceNode[] = []
      cleanups.push(() => {
        for (const source of sources) {
          try { source.stop() } catch (error) { void error }
        }
        void context.close?.()?.catch(error => { void error })
      })
      let promise = cacheRef.current.get(item.clip)
      if (!promise) {
        try {
          const decoderContext = new OfflineAudioContext(2, 1, AUDIO_SAMPLE_RATE)
          promise = decodeClipAudioTracks(decoderContext, item.clip, tracks)
          cacheRef.current.set(item.clip, promise)
        } catch (error) {
          void error
          continue
        }
      }
      const resumePromise = typeof context.resume === 'function' ? context.resume() : Promise.resolve()
      void Promise.all([promise, resumePromise]).then(([buffers]) => {
        if (!alive) return
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        const rawTime = item.clock ? item.clock.value(now) : item.timeMs
        const elapsed = rawTime - item.clip.delayMs
        const duration = Math.max(1, item.clip.durationMs)
        const phaseMs = item.clip.repeat === 'once' || elapsed < 0 ? elapsed : elapsed % duration
        const reverse = item.clip.repeat === 'alternate' && Math.floor(Math.max(0, elapsed) / duration) % 2 === 1
        sources.push(...scheduleClipTracks(context, buffers, tracks, duration, phaseMs, reverse))
      }).catch(error => {
        void error
      })
    }
    return () => {
      alive = false
      for (const stop of cleanups) stop()
    }
  }, [key])

  return audible.length ? audible.map(item => item.clip.id).join(',') : undefined
}
