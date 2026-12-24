import { describe, expect, test } from 'vitest'
import { blank, effect, node, paint, stroke, validateDocument } from './model'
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
    const hold: Easing = { kind: 'hold' }
    const keys: Keyframe[] = [
      { timeMs: 0, value: base, easing: hold },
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
      // World centers are shifted by the composition origin offset so negative bounds fit [0..w].
      expect(position.k[0].s[0]).toBeCloseTo(150, 4)
      expect(position.k[0].s[1]).toBeCloseTo(120, 4)
      const last = position.k[position.k.length - 1].s
      expect(last[0]).toBeCloseTo(50, 4)
      expect(last[1]).toBeCloseTo(40, 4)
    }
    expect(withPosition.lottie.w).toBe(200)
    expect(withPosition.lottie.h).toBe(160)
  })

  test('CSS export declares the zero transform origin used by pose matrices', () => {
    const { doc, clip } = fixture()
    const css = exportAnimationCss(doc, clip)
    expect(css.css).toContain('transform-origin: 0 0')
  })

  test('CSS export samples independent property sub-tracks and preserves shadow/border alpha', () => {
    const { doc, rect, clip } = fixture()
    rect.strokes = [stroke('#ff0000', 2)]
    rect.strokes[0].paint.opacity = 0.5
    rect.effects = [{ ...effect('shadow'), color: '#000000', opacity: 0.25, x: 2, y: 4, radius: 8, spread: 0, visible: true }]
    const track = clip.tracks[0]
    // Whole-pose keys stay constant; only the property channels animate.
    track.keyframes = [
      { timeMs: 0, value: pose(rect), easing: linear },
      { timeMs: 1000, value: pose(rect), easing: linear },
    ]
    delete track.authoredKeyframes
    track.properties = {
      position: [
        { timeMs: 0, value: { x: 20, y: 40 }, easing: linear },
        { timeMs: 400, value: { x: 180, y: 40 }, easing: linear },
      ],
      opacity: [
        { timeMs: 200, value: 1, easing: linear },
        { timeMs: 500, value: 0.2, easing: linear },
      ],
    }
    const result = exportAnimationCss(doc, clip)
    const stop = (pct: string) => {
      const match = new RegExp(`(?:^|\\n)  ${pct}% \\{([\\s\\S]*?)\\n  \\}`).exec(result.css)
      return match?.[1] ?? ''
    }
    expect(stop('20')).toContain('translate(100px, 40px)')
    expect(stop('20')).toContain('opacity: 1;')
    expect(stop('40')).toContain('translate(180px, 40px)')
    expect(stop('40')).toContain('opacity: 0.467;')
    expect(stop('50')).toContain('opacity: 0.2;')
    expect(result.css).toContain('border: 2px solid rgba(255, 0, 0, 0.5)')
    expect(result.css).toContain('box-shadow: 2px 4px 8px 0px rgba(0, 0, 0, 0.25)')
    expect(result.warnings.some((w) => w.includes('per-property tracks were merged'))).toBe(true)
  })

  test('Lottie export computes the whole-timeline composition envelope, offsets negative bounds, and reverses layer Z order', () => {
    const doc = blank('Issue 4866 Lottie envelope')
    const mover = node('rectangle', 20, 30, 60, 40)
    mover.name = 'Mover'
    mover.fills = [paint('#2563eb')]
    const bottom = node('rectangle', -100, -40, 60, 40)
    bottom.name = 'Bottom'
    bottom.fills = [paint('#111111')]
    const top = node('rectangle', 0, 0, 50, 50)
    top.name = 'Top'
    top.fills = [paint('#ffffff')]
    doc.nodes[mover.id] = mover
    doc.nodes[bottom.id] = bottom
    doc.nodes[top.id] = top
    doc.pages[0].children = [mover.id, bottom.id, top.id]
    const clip = createClip(doc, doc.pages[0].id, [mover.id], false)
    clip.durationMs = 1000
    const track = clip.tracks[0]
    const start = pose(mover)
    const end = pose(mover)
    end.transform = [1, 0, 0, 1, 420, 30]
    track.keyframes = [
      { timeMs: 0, value: start, easing: linear },
      { timeMs: 1000, value: end, easing: linear },
    ]
    delete track.authoredKeyframes

    const moved = exportAnimationLottieJson(doc, clip, { fps: 60 })
    expect(moved.lottie.w).toBe(480)
    expect(moved.lottie.h).toBe(70)
    const movedP = moved.lottie.layers[0].ks.p
    if (movedP.a === 1) {
      const last = movedP.k[movedP.k.length - 1].s
      expect(last[0]).toBeCloseTo(450, 4)
      expect(last[1]).toBeCloseTo(50, 4)
    } else {
      throw new Error('expected animated Lottie position')
    }

    const negativeClip = createClip(doc, doc.pages[0].id, [bottom.id], false)
    negativeClip.durationMs = 1000
    const negative = exportAnimationLottieJson(doc, negativeClip, { fps: 60 })
    expect(negative.lottie.w).toBe(60)
    expect(negative.lottie.h).toBe(40)
    const negativeP = negative.lottie.layers[0].ks.p
    expect(negativeP.a).toBe(0)
    if (negativeP.a === 0 && Array.isArray(negativeP.k)) expect(negativeP.k).toEqual([30, 20, 0])
    else throw new Error('expected constant Lottie position')

    const zOrderClip = createClip(doc, doc.pages[0].id, [bottom.id], false)
    zOrderClip.tracks.push(createClip(doc, doc.pages[0].id, [top.id], false).tracks[0])
    const ordered = exportAnimationLottieJson(doc, zOrderClip, { fps: 60 })
    expect(ordered.lottie.layers.map((layer) => layer.nm)).toEqual(['Top', 'Bottom'])
  })

  test('Lottie export resolves nested layers to world transforms', () => {
    const doc = blank('Issue 4866 Lottie nested')
    const parent = node('frame', 0, 0, 300, 300)
    parent.name = 'Parent'
    parent.transform = [0, 1, -1, 0, 100, 50]
    const child = node('rectangle', 0, 0, 40, 30)
    child.name = 'Child'
    child.transform = [1, 0, 0, 1, 10, 20]
    child.fills = [paint('#2563eb')]
    parent.children = [child.id]
    doc.nodes[parent.id] = parent
    doc.nodes[child.id] = child
    doc.pages[0].children = [parent.id]
    const clip = createClip(doc, doc.pages[0].id, [child.id], false)
    clip.durationMs = 1000

    const result = exportAnimationLottieJson(doc, clip, { fps: 60 })
    const layer = result.lottie.layers[0]
    const p = layer.ks.p
    expect(p.a).toBe(0)
    if (p.a === 0 && Array.isArray(p.k)) {
      expect(p.k[0]).toBeCloseTo(65, 4)
      expect(p.k[1]).toBeCloseTo(80, 4)
    } else throw new Error('expected constant Lottie position')
    const r = layer.ks.r
    expect(r.a).toBe(0)
    if (r.a === 0 && typeof r.k === 'number') expect(r.k).toBeCloseTo(90, 4)
    else throw new Error('expected constant Lottie rotation')
    const s = layer.ks.s
    expect(s.a).toBe(0)
    if (s.a === 0 && Array.isArray(s.k)) expect(s.k).toEqual([100, 100, 100])
    else throw new Error('expected constant Lottie scale')
    expect(result.lottie.w).toBe(80)
    expect(result.lottie.h).toBe(100)
  })

  test('SMIL alternate mirrors keyframes, preserves property key times, and samples overshoot easing without clamping', () => {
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
    expect(rotateTag).toContain('calcMode="linear"')
    expect(rotateTag).not.toContain('keySplines=')
    const keyTimes = rotateTag.match(/keyTimes="([^"]+)"/)?.[1] ?? ''
    expect(keyTimes.split(';').length).toBeGreaterThan(3)
    expect(keyTimes.startsWith('0;')).toBe(true)
    expect(keyTimes.endsWith(';1')).toBe(true)
    const values = rotateTag.match(/values="([^"]+)"/)?.[1] ?? ''
    const rotateValues = values.split(';')
    expect(rotateValues[0]).toBe(rotateValues[rotateValues.length - 1])
    expect(new Set(rotateValues).size).toBeGreaterThan(2)
    expect(rotateTag).toContain('dur="2s"')
    expect(rotateTag).toMatch(/values="[^"]* 0 0(?:;|")/)
    expect(rotated.warnings.some((w) => /overshoot/i.test(w))).toBe(true)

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
