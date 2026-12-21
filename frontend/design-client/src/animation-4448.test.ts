import { describe, expect, test } from 'vitest'
import { blank, node, paint, validateDocument } from './model'
import {
  createClip,
  moveTrackKeyframeTime,
  pose,
  recordKeyframe,
  recordPropertyKeyframe,
  removePropertyKeyframeAt,
  removeTrackKeyframeAt,
  sampleTrackPose,
  semanticTrackKeyframes,
  type Easing,
  type Keyframe,
  type Pose,
} from './animation'
import { exportAnimationCss, exportAnimationLottieJson, exportAnimationSvgSmil } from './animation-export'
import { animationSampleIsValid, liveAnimationSampleForState, type AnimationPreviewOwner } from './animation-preview'

const linear: Easing = { kind: 'linear' }
const overshoot: Easing = { kind: 'cubic', x1: 0.34, y1: 1.56, x2: 0.64, y2: -0.2 }

function fixture() {
  const doc = blank('Issue 4448')
  const rect = node('rectangle', 20, 40, 100, 80)
  rect.name = 'Card'
  rect.fills = [paint('#2563eb')]
  rect.opacity = 1
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
  doc.animations = [clip]
  return { doc, rect, clip }
}

function rotatedPose(rect: ReturnType<typeof node>, angleDeg: number): Pose {
  const result = pose(rect)
  const cx = result.transform[4] + result.width / 2
  const cy = result.transform[5] + result.height / 2
  const rad = (angleDeg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const a = cos
  const b = sin
  const c = -sin
  const d = cos
  result.transform = [
    a,
    b,
    c,
    d,
    cx - (a * result.width) / 2 - c * result.height / 2,
    cy - (b * result.width) / 2 - d * result.height / 2,
  ]
  return result
}

describe('issue #4448 property subtracks', () => {
  test('single property keyframe preserves authored pose and deleting it clears baked composite frames', () => {
    const { doc, rect, clip } = fixture()
    const track = clip.tracks[0]
    const last = track.keyframes[1]
    last.value.transform[4] = 180
    last.value.fills = [paint('#ef4444')]
    const originalBase = structuredClone(semanticTrackKeyframes(track))

    rect.opacity = 0.2
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 500, linear)
    expect(track.properties?.opacity?.map((k) => k.timeMs)).toEqual([500])
    expect(track.keyframes.some((k) => k.baked)).toBe(true)
    expect(track.keyframes.length).toBeGreaterThan(2)
    expect(track.authoredKeyframes?.[0].value.opacity).toBe(1)
    expect(track.authoredKeyframes?.[1].value.opacity).toBe(1)
    expect(track.authoredKeyframes?.[1].value.transform[4]).toBe(180)
    expect(track.authoredKeyframes?.[1].value.fills[0].color).toBe('#ef4444')
    expect(sampleTrackPose(track, 0).transform[4]).toBe(20)
    expect(sampleTrackPose(track, 1000).transform[4]).toBe(180)
    expect(sampleTrackPose(track, 1000).fills[0].color).toBe('#ef4444')

    expect(removePropertyKeyframeAt(track, 'opacity', 0, clip.durationMs)).toBe(true)
    expect(track.properties).toBeUndefined()
    expect(track.authoredKeyframes).toBeUndefined()
    expect(track.keyframes.some((k) => k.baked)).toBe(false)
    expect(track.keyframes).toHaveLength(originalBase.length)
    expect(track.keyframes.map((k) => k.timeMs)).toEqual([0, 1000])
    expect(track.keyframes.map((k) => k.value.opacity)).toEqual([1, 1])
    expect(track.keyframes[1].value.transform[4]).toBe(180)
    expect(track.keyframes[1].value.fills[0].color).toBe('#ef4444')
    expect(sampleTrackPose(track, 1000).opacity).toBe(1)
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('semantic keyframes move and delete independently of hidden baked composite samples', () => {
    const { doc, rect, clip } = fixture()
    const track = clip.tracks[0]
    rect.opacity = 0.25
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 500, linear)
    recordKeyframe(doc, clip, [rect.id], 750, linear, false)
    expect(track.keyframes.some((k) => k.baked)).toBe(true)
    expect(semanticTrackKeyframes(track).map((k) => k.timeMs)).toEqual([0, 750, 1000])

    expect(moveTrackKeyframeTime(track, 1, 300, clip.durationMs)).toBe(true)
    expect(semanticTrackKeyframes(track).map((k) => k.timeMs)).toEqual([0, 300, 1000])
    expect(sampleTrackPose(track, 300).transform[4]).toBe(20)
    expect(track.properties?.opacity?.map((k) => k.timeMs)).toEqual([500])

    expect(removeTrackKeyframeAt(track, 1, clip.durationMs)).toBe(true)
    expect(semanticTrackKeyframes(track).map((k) => k.timeMs)).toEqual([0, 1000])
    expect(track.properties?.opacity?.map((k) => k.timeMs)).toEqual([500])
    expect(track.keyframes.every((k, i, list) => i === 0 || list[i - 1].timeMs < k.timeMs)).toBe(true)
    expect(() => validateDocument(doc)).not.toThrow()
  })
})

describe('issue #4448 export pivots and SMIL roundtrip', () => {
  test('Lottie layer position uses the rotated pose center instead of the rotated top-left', () => {
    const { doc, rect, clip } = fixture()
    const track = clip.tracks[0]
    const base = rotatedPose(rect, 0)
    const rotated = rotatedPose(rect, 180)
    const keys: Keyframe[] = [
      { timeMs: 0, value: base, easing: linear },
      { timeMs: 1000, value: rotated, easing: linear },
    ]
    track.keyframes = keys
    delete track.authoredKeyframes

    const result = exportAnimationLottieJson(doc, clip, { fps: 60 })
    const layer = result.lottie.layers[0]
    const p = layer.ks.p
    if (p.a === 0) {
      expect(p.k).toEqual([70, 80, 0])
    } else {
      expect(p.k.length).toBeGreaterThan(1)
      for (const stop of p.k) expect(stop.s).toEqual([70, 80, 0])
    }

    track.properties = {
      position: [
        { timeMs: 0, value: { x: 20, y: 40 }, easing: linear },
        { timeMs: 1000, value: { x: 20, y: 40 }, easing: linear },
      ],
    }
    const withPosition = exportAnimationLottieJson(doc, clip, { fps: 60 })
    const position = withPosition.lottie.layers[0].ks.p
    expect(position.a).toBe(1)
    if (position.a === 1) {
      expect(position.k[0].s[0]).toBeCloseTo(70, 4)
      expect(position.k[0].s[1]).toBeCloseTo(80, 4)
      const last = position.k[position.k.length - 1].s
      expect(last[0]).toBeCloseTo(-30, 4)
      expect(last[1]).toBeCloseTo(0, 4)
    }
  })

  test('CSS export declares the zero transform origin used by pose matrices', () => {
    const { doc, clip } = fixture()
    const css = exportAnimationCss(doc, clip)
    expect(css.css).toContain('transform-origin: 0 0')
  })

  test('SMIL alternate mirrors keyframes, preserves property key times, and clamps keySplines', () => {
    const { doc, rect, clip } = fixture()
    clip.repeat = 'alternate'
    const track = clip.tracks[0]
    track.keyframes = [
      { timeMs: 0, value: rotatedPose(rect, 0), easing: linear },
      { timeMs: 1000, value: rotatedPose(rect, 180), easing: overshoot },
    ]
    delete track.authoredKeyframes

    const rotated = exportAnimationSvgSmil(doc, clip)
    const rotateTag = rotated.svg.match(/<animateTransform[^>]*type="rotate"[^>]*\/>/)?.[0] ?? ''
    expect(rotateTag).not.toBe('')
    const keyTimes = rotateTag.match(/keyTimes="([^"]+)"/)?.[1] ?? ''
    expect(keyTimes).toBe('0;0.5;1')
    const values = rotateTag.match(/values="([^"]+)"/)?.[1] ?? ''
    const rotateValues = values.split(';')
    expect(rotateValues).toHaveLength(3)
    expect(rotateValues[0]).toBe(rotateValues[2])
    expect(rotateValues[1]).not.toBe(rotateValues[0])
    expect(rotateTag).toContain('dur="2s"')
    const splines = rotateTag.match(/keySplines="([^"]+)"/)?.[1] ?? ''
    expect(splines).not.toBe('')
    for (const spline of splines.split(';')) {
      for (const value of spline.split(' ').map(Number)) {
        expect(value).toBeGreaterThanOrEqual(0)
        expect(value).toBeLessThanOrEqual(1)
      }
    }

    clip.repeat = 'once'
    track.keyframes = [
      { timeMs: 0, value: rotatedPose(rect, 0), easing: linear },
      { timeMs: 1000, value: rotatedPose(rect, 0), easing: linear },
    ]
    delete track.authoredKeyframes
    rect.opacity = 1
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 0, linear)
    rect.opacity = 0.2
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 500, linear)
    rect.opacity = 1
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 1000, linear)
    const propertySmil = exportAnimationSvgSmil(doc, clip)
    const opacityTag = propertySmil.svg.match(/<animate[^>]*attributeName="opacity"[^>]*\/>/)?.[0] ?? ''
    expect(opacityTag).toContain('keyTimes="0;0.5;1"')
    expect(opacityTag).toContain('values="1;0.2;1"')
  })

  test('live animation sample validation rejects deleted clips, other pages and stale revisions', () => {
    const { doc, clip } = fixture()
    const page = doc.pages[0].id
    const sample = { clipId: clip.id, timeMs: 500 }
    const owner: AnimationPreviewOwner = {
      document: doc,
      documentId: doc.id,
      page,
      session: 1,
      revision: 3,
      clipId: clip.id,
    }
    expect(animationSampleIsValid(doc, page, sample)).toBe(true)
    expect(animationSampleIsValid(doc, 'other-page', sample)).toBe(false)
    expect(liveAnimationSampleForState(doc, page, 1, 3, sample, owner)).toEqual(sample)
    expect(liveAnimationSampleForState(doc, page, 1, 4, sample, owner)).toBeNull()
    expect(liveAnimationSampleForState(doc, page, 2, 3, sample, owner)).toBeNull()
    expect(liveAnimationSampleForState(doc, page, 1, 3, sample, { ...owner, document: { ...doc } })).toBeNull()
    const next = { ...doc, animations: [] }
    expect(liveAnimationSampleForState(next, page, 1, 3, sample, owner)).toBeNull()
    expect(animationSampleIsValid(next, page, sample)).toBe(false)
  })
})
