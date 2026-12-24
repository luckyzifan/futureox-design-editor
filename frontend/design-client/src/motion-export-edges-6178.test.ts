import { describe, expect, test } from 'vitest'
import { blank, defaultTextStyle, node, paint, stroke } from './model'
import { createClip, pose, type Easing } from './animation'
import { exportAnimationLottieJson, exportAnimationSvgSmil } from './animation-export'
import { encodeMotionExportSync, type MotionExportFrame } from './motion-export-codec'

describe('#6178 Lottie export edges', () => {
  test('preserves color(srgb) / color(display-p3) fills, strokes, gradients and text fills', () => {
    const doc = blank('6178 colors')
    const solid = node('rectangle', 0, 0, 60, 40)
    solid.name = 'SolidColor'
    solid.fills = [paint('color(display-p3 1 0 0 / 0.8)')]
    solid.strokes = [stroke('color(srgb 0 1 0 / 1)', 2)]
    const gradient = node('rectangle', 100, 0, 60, 40)
    gradient.name = 'GradientColor'
    gradient.fills = [{
      ...paint('#000000'),
      kind: 'linear',
      angle: 0,
      stops: [
        { offset: 0, color: 'color(srgb 0.2 0.4 0.6 / 0.5)' },
        { offset: 1, color: 'color(display-p3 0 1 0 / 1)' },
      ],
    }]
    const title = node('text', 0, 100, 120, 30)
    title.name = 'TextColor'
    title.text = 'Color'
    title.fontSize = 20
    title.textStyle = defaultTextStyle()
    title.fills = [paint('color(srgb 0 0 1 / 0.5)')]
    doc.nodes[solid.id] = solid
    doc.nodes[gradient.id] = gradient
    doc.nodes[title.id] = title
    doc.pages[0].children = [solid.id, gradient.id, title.id]
    const clip = createClip(doc, doc.pages[0].id, [solid.id, gradient.id, title.id], false)
    clip.durationMs = 1000

    const result = exportAnimationLottieJson(doc, clip, { fps: 30 })
    const solidLayer = result.lottie.layers.find((layer) => layer.nm === 'SolidColor')
    if (!solidLayer || solidLayer.ty !== 4) throw new Error('missing solid layer')
    const solidItems = (solidLayer.shapes[0] as { it: Array<Record<string, any>> }).it
    const fill = solidItems.find((item) => item.ty === 'fl')
    const outline = solidItems.find((item) => item.ty === 'st')
    if (!fill || !outline) throw new Error('missing fill/stroke')
    expect(fill.c.k[0]).toBeCloseTo(1, 4)
    expect(fill.c.k[1]).toBeCloseTo(0, 4)
    expect(fill.c.k[2]).toBeCloseTo(0, 4)
    expect(fill.o.k).toBeCloseTo(80, 1)
    expect(outline.c.k[0]).toBeCloseTo(0, 4)
    expect(outline.c.k[1]).toBeCloseTo(1, 4)
    expect(outline.c.k[2]).toBeCloseTo(0, 4)
    expect(outline.o.k).toBeCloseTo(100, 1)

    const gradientLayer = result.lottie.layers.find((layer) => layer.nm === 'GradientColor')
    if (!gradientLayer || gradientLayer.ty !== 4) throw new Error('missing gradient layer')
    const gradientItems = (gradientLayer.shapes[0] as { it: Array<Record<string, any>> }).it
    const gradientFill = gradientItems.find((item) => item.ty === 'gf')
    if (!gradientFill) throw new Error('missing gradient fill')
    const gradientValues = gradientFill.g.k.k as number[]
    expect(gradientValues).toHaveLength(12)
    expect(gradientValues[0]).toBeCloseTo(0, 4)
    expect(gradientValues[1]).toBeCloseTo(0.2, 4)
    expect(gradientValues[2]).toBeCloseTo(0.4, 4)
    expect(gradientValues[3]).toBeCloseTo(0.6, 4)
    expect(gradientValues[5]).toBeCloseTo(0, 4)
    expect(gradientValues[6]).toBeCloseTo(1, 4)
    expect(gradientValues[7]).toBeCloseTo(0, 4)
    expect(gradientValues[9]).toBeCloseTo(0.5, 4)
    expect(gradientValues[11]).toBeCloseTo(1, 4)

    const textLayer = result.lottie.layers.find((layer) => layer.nm === 'TextColor')
    if (!textLayer || textLayer.ty !== 5) throw new Error('missing text layer')
    expect(textLayer.t.d.k[0].s.fc[0]).toBeCloseTo(0, 4)
    expect(textLayer.t.d.k[0].s.fc[1]).toBeCloseTo(0, 4)
    expect(textLayer.t.d.k[0].s.fc[2]).toBeCloseTo(1, 4)
  })

  test('bakes curved motionPath into intermediate position keyframes and reports it', () => {
    const doc = blank('6178 curved path')
    const box = node('rectangle', 0, 0, 20, 20)
    box.name = 'Curve'
    box.fills = [paint('#2563eb')]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const clip = createClip(doc, doc.pages[0].id, [box.id], false)
    clip.durationMs = 1000
    const track = clip.tracks[0]
    const start = pose(box)
    const end = pose(box)
    track.keyframes = [
      { timeMs: 0, value: start, easing: { kind: 'linear' } },
      { timeMs: 1000, value: end, easing: { kind: 'linear' } },
    ]
    delete track.authoredKeyframes
    track.motionPath = {
      points: [
        { x: 0, y: 0, outX: 0, outY: 100 },
        { x: 100, y: 100, inX: 0, inY: 100 },
      ],
      orientToPath: true,
    }

    const result = exportAnimationLottieJson(doc, clip, { fps: 30 })
    const layer = result.lottie.layers[0]
    expect(layer.ao).toBe(1)
    const position = layer.ks.p
    expect(position.a).toBe(1)
    if (position.a !== 1) throw new Error('expected animated position')
    expect(position.k.length).toBeGreaterThan(2)
    const first = position.k[0].s
    const last = position.k[position.k.length - 1].s
    const dx = last[0] - first[0]
    const dy = last[1] - first[1]
    const length = Math.hypot(dx, dy) || 1
    let maxDeviation = 0
    for (const key of position.k) {
      maxDeviation = Math.max(
        maxDeviation,
        Math.abs(dx * (key.s[1] - first[1]) - dy * (key.s[0] - first[0])) / length,
      )
    }
    expect(maxDeviation).toBeGreaterThan(5)
    expect(result.warnings.some((warning) => /motionPath/i.test(warning))).toBe(true)
  })

  test('replaces non-finite fps instead of serializing null fr/op', () => {
    const doc = blank('6178 fps')
    const box = node('rectangle', 0, 0, 20, 20)
    box.name = 'FpsBox'
    box.fills = [paint('#2563eb')]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const clip = createClip(doc, doc.pages[0].id, [box.id], false)
    clip.durationMs = 1000

    for (const fps of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = exportAnimationLottieJson(doc, clip, { fps })
      expect(Number.isFinite(result.lottie.fr)).toBe(true)
      expect(result.lottie.fr).toBeGreaterThanOrEqual(1)
      expect(result.lottie.fr).toBeLessThanOrEqual(120)
      expect(Number.isFinite(result.lottie.op)).toBe(true)
      expect(result.lottie.op).toBeGreaterThanOrEqual(1)
      const parsed = JSON.parse(result.json) as { fr: unknown; op: unknown }
      expect(parsed.fr).not.toBeNull()
      expect(parsed.op).not.toBeNull()
    }
  })
})

describe('#6178 SVG SMIL export edges', () => {
  test('pads keyTimes to 0..1 and ignores a terminal hold for whole-track calcMode', () => {
    const doc = blank('6178 SMIL')
    const box = node('rectangle', 0, 0, 50, 50)
    box.name = 'Box'
    box.fills = [paint('#ff0000')]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const clip = createClip(doc, doc.pages[0].id, [box.id], false)
    clip.durationMs = 1000
    const track = clip.tracks[0]
    const start = pose(box)
    start.opacity = 1
    const end = pose(box)
    end.opacity = 0
    const cubic: Easing = { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
    track.keyframes = [
      { timeMs: 200, value: start, easing: cubic },
      { timeMs: 800, value: end, easing: { kind: 'hold' } },
    ]
    delete track.authoredKeyframes

    const result = exportAnimationSvgSmil(doc, clip)
    const opacityTag = result.svg.match(/<animate[^>]*attributeName="opacity"[^>]*\/>/)?.[0] ?? ''
    expect(opacityTag).not.toBe('')
    expect(opacityTag).toContain('calcMode="spline"')
    expect(opacityTag).not.toContain('calcMode="discrete"')
    expect(opacityTag).toMatch(/keyTimes="0;0\.2;0\.8;1"/)
    const keyTimes = (opacityTag.match(/keyTimes="([^"]+)"/)?.[1] ?? '').split(';')
    const keySplines = (opacityTag.match(/keySplines="([^"]+)"/)?.[1] ?? '').split(';')
    expect(keyTimes[0]).toBe('0')
    expect(keyTimes[keyTimes.length - 1]).toBe('1')
    expect(keySplines).toHaveLength(keyTimes.length - 1)
    expect(opacityTag).toContain('0.42 0 0.58 1')

    track.keyframes = [
      { timeMs: 0, value: start, easing: { kind: 'linear' } },
      { timeMs: 1000, value: end, easing: { kind: 'hold' } },
    ]
    delete track.authoredKeyframes
    const terminalHold = exportAnimationSvgSmil(doc, clip)
    const linearTag = terminalHold.svg.match(/<animate[^>]*attributeName="opacity"[^>]*\/>/)?.[0] ?? ''
    expect(linearTag).toContain('calcMode="linear"')
    expect(linearTag).not.toContain('calcMode="discrete"')
    expect(linearTag).toMatch(/keyTimes="0;1"/)
  })
})

describe('#6178 raster motion export edges', () => {
  test('rejects zero-frame PNG input with a structured Error for every format', () => {
    const requests = [
      { format: 'gif' as const, name: 'clip', fps: 12, repeatOnce: false, pngFrames: [] as Uint8Array[] },
      {
        format: 'apng' as const,
        name: 'clip',
        fps: 12,
        repeatOnce: false,
        pngFrames: [] as Uint8Array[],
        rgbaFrames: [] as MotionExportFrame[],
      },
      { format: 'zip' as const, name: 'clip', fps: 12, repeatOnce: false, pngFrames: [] as Uint8Array[] },
    ]
    for (const request of requests) {
      let caught: unknown
      try {
        encodeMotionExportSync(request)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(Error)
      expect((caught as Error).message).toBe('Motion export requires at least one PNG frame')
    }
  })
})
