import test from 'node:test'
import { resourceLimits } from './resource-budget.ts'
import assert from 'node:assert/strict'
import {
  defaultMotionFps,
  encodeDesktopFrames,
  motionClipExportDurationMs,
  motionFileName,
  motionPreviewTimes,
  resolveMotionExportDimensions,
  MOTION_EXPORT_DEFAULT_FPS,
  MOTION_PREVIEW_FPS,
  MOTION_PREVIEW_MAX_FRAMES,
  MOTION_PREVIEW_MAX_MS,
} from './motion-preview.ts'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])

test('long clips cover the full duration up to 1800 frames and fail closed beyond the frame cap', () => {
  assert.equal(MOTION_PREVIEW_MAX_FRAMES, Math.max(1800, resourceLimits().maxFfmpegFrames * 6))
  assert.throws(() => motionPreviewTimes(MOTION_PREVIEW_MAX_MS + 1000, 12), /frame limit/)
  const times30s60 = motionPreviewTimes(30_000, 60)
  assert.equal(times30s60.length, 1800)
  assert.equal(times30s60[0], 0)
  assert.equal(times30s60.at(-1), 30_000)

  const times75s24 = motionPreviewTimes(75_000, 24)
  assert.equal(times75s24.length, 1800)

  const timesMax12 = motionPreviewTimes(MOTION_PREVIEW_MAX_MS, 12)
  assert.equal(timesMax12.length, MOTION_PREVIEW_MAX_FRAMES)
  assert.equal(timesMax12[0], 0)
  assert.equal(timesMax12.at(-1), MOTION_PREVIEW_MAX_MS)

  assert.equal(MOTION_PREVIEW_FPS, 12)
  assert.equal(MOTION_EXPORT_DEFAULT_FPS, 24)
  assert.equal(defaultMotionFps(5_000), 24)
  assert.equal(defaultMotionFps(100_000, 1800), 12)

  // Clips exceeding the 1800-frame encoder budget must fail explicitly rather than silently truncating.
  assert.throws(() => motionPreviewTimes(180_000, 12, 1800), /1800/)
  assert.throws(() => motionPreviewTimes(35_000, 60, 1800), /1800/)

  // Resolution presets clamp to even encoder-safe dimensions.
  assert.deepEqual(resolveMotionExportDimensions('720p', { width: 393, height: 852 }), { width: 1280, height: 720 })
  assert.deepEqual(resolveMotionExportDimensions('1080p', { width: 393, height: 852 }), { width: 1920, height: 1080 })
  assert.deepEqual(resolveMotionExportDimensions('frame', { width: 393, height: 851 }), { width: 392, height: 850 })
})

test('alternate clips export both forward and reverse legs', () => {
  assert.equal(motionClipExportDurationMs({ delayMs: 200, durationMs: 1000, repeat: 'once' }), 1200)
  assert.equal(motionClipExportDurationMs({ delayMs: 200, durationMs: 1000, repeat: 'loop' }), 1200)
  assert.equal(motionClipExportDurationMs({ delayMs: 200, durationMs: 1000, repeat: 'alternate' }), 2200)
})

test('a short clip still has two frames', () => {
  assert.deepEqual(motionPreviewTimes(100), [0, 100])
  assert.deepEqual(motionPreviewTimes(0), [0, 1])
  assert.throws(() => motionPreviewTimes(100, 0), /frame rate/)
})

test('file names drop path characters', () => {
  assert.equal(motionFileName('clip/a\nb', 'mp4'), 'clip a b.mp4')
  assert.equal(motionFileName('   ', 'webm'), 'motion.webm')
})

test('encode refuses a non-PNG and surfaces the bridge error', async () => {
  const calls = []
  const bridge = {
    async encode(request) {
      calls.push(request)
      return { status: 'error', code: 'VIDEO_ENCODE_FAILED', message: 'ffmpeg exited 1' }
    },
  }
  await assert.rejects(encodeDesktopFrames(bridge, { format: 'mp4', fps: 12, frames: [new Uint8Array([1, 2, 3, 4])] }), /PNG/)
  assert.equal(calls.length, 0)
  await assert.rejects(encodeDesktopFrames(bridge, { format: 'webm', fps: 12, frames: [png] }), /exited 1/)
  assert.equal(calls.length, 1)
})
