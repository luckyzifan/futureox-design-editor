import test from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultMotionFps,
  encodeDesktopFrames,
  motionClipExportDurationMs,
  motionFileName,
  motionPreviewTimes,
  MOTION_EXPORT_DEFAULT_FPS,
  MOTION_PREVIEW_FPS,
  MOTION_PREVIEW_MAX_FRAMES,
  MOTION_PREVIEW_MAX_MS,
} from './motion-preview.ts'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])

test('long clips cover the full duration up to 300 frames and fail closed beyond the frame cap', () => {
  const times20s = motionPreviewTimes(20_000, 12)
  assert.equal(times20s.length, 240)
  assert.equal(times20s[0], 0)
  assert.equal(times20s.at(-1), 20_000)

  const times25s = motionPreviewTimes(MOTION_PREVIEW_MAX_MS, 12)
  assert.equal(times25s.length, MOTION_PREVIEW_MAX_FRAMES)
  assert.equal(times25s[0], 0)
  assert.equal(times25s.at(-1), MOTION_PREVIEW_MAX_MS)

  assert.equal(MOTION_PREVIEW_FPS, 12)
  assert.equal(MOTION_EXPORT_DEFAULT_FPS, 24)
  assert.equal(defaultMotionFps(5_000), 24)
  assert.equal(defaultMotionFps(20_000), 12)

  // Clips exceeding the 300-frame encoder budget must fail explicitly rather than silently truncating.
  assert.throws(() => motionPreviewTimes(60_000, 12), /300/)
  assert.throws(() => motionPreviewTimes(20_000, 24), /300/)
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
