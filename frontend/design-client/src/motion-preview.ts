import { resourceLimits } from './resource-budget'

export const MOTION_PREVIEW_FPS = 12
export const MOTION_EXPORT_DEFAULT_FPS = 24
export const MOTION_VIDEO_FPS_OPTIONS = [12, 24, 30, 60] as const
export const MOTION_PREVIEW_MAX_FRAMES = Math.max(1800, resourceLimits().maxFfmpegFrames * 6)
export const MOTION_PREVIEW_MAX_MS = Math.floor((MOTION_PREVIEW_MAX_FRAMES / MOTION_PREVIEW_FPS) * 1000)
export const MOTION_PREVIEW_WIDTH = 960
export const MOTION_PREVIEW_HEIGHT = 540

export type MotionExportResolutionPreset = 'frame' | '720p' | '1080p'
export const MOTION_EXPORT_RESOLUTION_PRESETS = [
  { id: 'frame', labelZh: '画框尺寸', labelEn: 'Frame size', width: 0, height: 0 },
  { id: '720p', labelZh: '720p HD (1280×720)', labelEn: '720p HD (1280×720)', width: 1280, height: 720 },
  { id: '1080p', labelZh: '1080p Full HD (1920×1080)', labelEn: '1080p Full HD (1920×1080)', width: 1920, height: 1080 },
] as const

export function resolveMotionExportDimensions(
  preset: MotionExportResolutionPreset,
  frameSize: { width: number; height: number },
): { width: number; height: number } {
  const even = (n: number) => Math.max(64, Math.min(3840, Math.floor(Math.max(64, n) / 2) * 2))
  if (preset === '720p') return { width: 1280, height: 720 }
  if (preset === '1080p') return { width: 1920, height: 1080 }
  const w = Number.isFinite(frameSize.width) && frameSize.width > 0 ? frameSize.width : MOTION_PREVIEW_WIDTH
  const h = Number.isFinite(frameSize.height) && frameSize.height > 0 ? frameSize.height : MOTION_PREVIEW_HEIGHT
  return { width: even(w), height: even(h) }
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export type MotionVideoFormat = 'mp4' | 'webm'
export type MotionExportFormat = 'mp4' | 'webm' | 'gif' | 'apng' | 'svg' | 'zip' | 'lottie' | 'css'
export type MotionEncodeBridge = {
  encode(request: { format: MotionVideoFormat; fps: number; frames: Uint8Array[]; audio?: Uint8Array }): Promise<
    | { status: 'ok'; bytes: Uint8Array; mime: string; container: MotionVideoFormat; byteLength?: number }
    | { status: 'error'; code: string; message: string }
  >
}

/** Full single-cycle export span, including the return leg for `alternate`. */
export function motionClipExportDurationMs(clip: {
  delayMs: number
  durationMs: number
  repeat?: 'once' | 'loop' | 'alternate'
}): number {
  const cycle = clip.repeat === 'alternate' ? clip.durationMs * 2 : clip.durationMs
  return clip.delayMs + cycle
}

/**
 * GIF loops rely on the NETSCAPE2.0 repeat extension to replay the encoded
 * sequence, so render a single clip cycle instead of baking two cycles into the
 * file. Other formats keep their existing full export span.
 */
export function motionExportRenderClip<T extends { repeat?: 'once' | 'loop' | 'alternate' }>(
  clip: T,
  format: string,
): T {
  if (format !== 'gif' || clip.repeat !== 'loop') return clip
  return { ...clip, repeat: 'once' as const }
}

/** Highest preset FPS that fits `durationMs` inside the encoder's frame limit. */
export function defaultMotionFps(durationMs: number, maxFrames = MOTION_PREVIEW_MAX_FRAMES): number {
  const span = Math.max(1, Math.round(Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 1))
  if (Math.max(2, Math.round((span / 1000) * MOTION_EXPORT_DEFAULT_FPS)) <= maxFrames) {
    return MOTION_EXPORT_DEFAULT_FPS
  }
  if (Math.max(2, Math.round((span / 1000) * MOTION_PREVIEW_FPS)) <= maxFrames) {
    return MOTION_PREVIEW_FPS
  }
  return Math.max(1, Math.min(60, Math.floor((maxFrames * 1000) / span)))
}

/** Highest preset FPS option that fits `durationMs` inside `maxFrames`. */
export function maxPresetMotionFps(durationMs: number, maxFrames = MOTION_PREVIEW_MAX_FRAMES): number {
  const span = Math.max(1, Math.round(Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 1))
  for (let index = MOTION_VIDEO_FPS_OPTIONS.length - 1; index >= 0; index -= 1) {
    const option = MOTION_VIDEO_FPS_OPTIONS[index]
    if (Math.max(2, Math.round((span / 1000) * option)) <= maxFrames) return option
  }
  return defaultMotionFps(span, maxFrames)
}

/** Keep a user-selected FPS across clip switches unless it exceeds the new clip's frame budget. */
export function resolveMotionFpsForClip(
  currentFps: number,
  durationMs: number,
  userChosen: boolean,
  maxFrames = MOTION_PREVIEW_MAX_FRAMES,
): number {
  if (!userChosen) return defaultMotionFps(durationMs, maxFrames)
  const span = Math.max(1, Math.round(Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 1))
  const fits = Number.isInteger(currentFps) && currentFps >= 1 && currentFps <= 60 &&
    Math.max(2, Math.round((span / 1000) * currentFps)) <= maxFrames
  if (fits) return currentFps
  return maxPresetMotionFps(span, maxFrames)
}

export function motionPreviewTimes(
  durationMs: number,
  fps = MOTION_PREVIEW_FPS,
  maxFrames = MOTION_PREVIEW_MAX_FRAMES,
): number[] {
  if (!Number.isFinite(durationMs) || durationMs < 0) throw new Error('Invalid motion duration')
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) throw new Error('Invalid motion frame rate')
  if (!Number.isInteger(maxFrames) || maxFrames < 2) throw new Error('Invalid motion frame limit')
  const span = Math.max(1, Math.round(durationMs))
  const count = Math.max(2, Math.round((span / 1000) * fps))
  if (count > maxFrames) {
    throw new Error(
      `Motion video requires ${count} frames at ${fps} fps (${(span / 1000).toFixed(1)}s), exceeding the ${maxFrames}-frame limit; lower frame rate or shorten the clip`,
    )
  }
  const times: number[] = []
  for (let index = 0; index < count; index += 1) times.push(Math.round((span * index) / (count - 1)))
  return times
}

/**
 * Exact frame-cadence export plan for animated clips (with optional audio).
 * Each frame `i` is sampled at `i * (1000 / fps)` so video presentation time
 * matches audio playback time with zero cumulative drift, and repeating clips
 * (`loop` / `alternate`) export two cycles within the preview budget.
 */
export function motionClipExportPlan(
  clip: { delayMs: number; durationMs: number; repeat?: 'once' | 'loop' | 'alternate' },
  fps = MOTION_PREVIEW_FPS,
): { fps: number; times: number[]; durationMs: number } {
  if (!Number.isFinite(clip.delayMs) || clip.delayMs < 0 || !Number.isFinite(clip.durationMs) || clip.durationMs <= 0) {
    throw new Error('Invalid motion duration')
  }
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) throw new Error('Invalid motion frame rate')
  const cycles = clip.repeat === 'loop' || clip.repeat === 'alternate' ? 2 : 1
  const totalMs = clip.delayMs + clip.durationMs * cycles
  const maxSpanMs = Math.floor((MOTION_PREVIEW_MAX_FRAMES / fps) * 1000)
  const span = Math.min(maxSpanMs, Math.max(1, totalMs))
  const count = Math.min(MOTION_PREVIEW_MAX_FRAMES, Math.max(2, Math.ceil((span * fps) / 1000)))
  const times: number[] = []
  for (let index = 0; index < count; index += 1) {
    times.push(Math.min(span, (index * 1000) / fps))
  }
  const durationMs = (count * 1000) / fps
  return { fps, times, durationMs }
}

export function motionFileName(name: string, format: MotionExportFormat) {
  const base = name.replace(/[\u0000-\u001f/\\]+/g, ' ').trim().slice(0, 80) || 'motion'
  const ext = format === 'lottie' ? 'lottie.json' : format === 'apng' ? 'apng.png' : format
  return `${base}.${ext}`
}

export async function encodeDesktopFrames(
  bridge: MotionEncodeBridge,
  request: { format: MotionVideoFormat; fps: number; frames: Uint8Array[]; audio?: Uint8Array },
) {
  if (request.format !== 'mp4' && request.format !== 'webm') throw new Error('Video format must be MP4 or WebM')
  if (!request.frames.length) throw new Error('No frames to encode')
  for (const frame of request.frames) {
    if (frame.length < 8 || PNG_MAGIC.some((byte, index) => frame[index] !== byte)) throw new Error('Motion frames must be PNG')
  }
  const result = await bridge.encode(request)
  if (result.status !== 'ok') throw new Error(result.message || 'FFmpeg encode failed')
  const {bytes} = result
  const blobBytes = bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength) : new Uint8Array(bytes)
  return {...result,bytes:blobBytes}
}
