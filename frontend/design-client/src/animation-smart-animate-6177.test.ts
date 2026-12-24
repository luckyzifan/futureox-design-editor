import { expect, test } from 'vitest'
import { blank, node, type Matrix } from './model'
import {
  createClip,
  pose,
  sampleTrackPose,
  syncTrackCompositeKeyframes,
  type Easing,
} from './animation'

const linear: Easing = { kind: 'linear' }

test('#6177 composite sync over a flipped transform keeps every baked matrix invertible', () => {
  const flips: Matrix[] = [
    [1, 0, 0, -1, 0, 0],
    [-1, 0, 0, 1, 0, 0],
  ]
  for (const flipped of flips) {
    const doc = blank('6177 flip sync')
    const rect = node('rectangle', 20, 40, 60, 40)
    rect.name = 'Flip'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
    clip.durationMs = 1000
    const track = clip.tracks[0]
    const start = pose(rect)
    const end = pose(rect)
    start.transform = [1, 0, 0, 1, 0, 0]
    end.transform = flipped
    track.keyframes = [
      { timeMs: 0, value: start, easing: linear },
      { timeMs: 1000, value: end, easing: linear },
    ]
    delete track.authoredKeyframes
    track.properties = {
      opacity: [
        { timeMs: 0, value: 1, easing: linear },
        { timeMs: 500, value: 0.25, easing: linear },
        { timeMs: 1000, value: 1, easing: linear },
      ],
    }

    syncTrackCompositeKeyframes(track, clip.durationMs)
    expect(track.keyframes.some((key) => key.timeMs === 500)).toBe(true)
    for (const key of track.keyframes) {
      const [a, b, c, d] = key.value.transform
      const determinant = a * d - b * c
      expect(Number.isFinite(determinant)).toBe(true)
      expect(Math.abs(determinant)).toBeGreaterThanOrEqual(1e-6)
    }
    const mid = sampleTrackPose(track, 500)
    const [a, b, c, d] = mid.transform
    const midDet = a * d - b * c
    expect(Number.isFinite(midDet)).toBe(true)
    expect(Math.abs(midDet)).toBeGreaterThanOrEqual(1e-6)
  }
})
