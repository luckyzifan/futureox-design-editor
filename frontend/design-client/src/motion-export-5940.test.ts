import { describe, expect, test } from 'vitest'
import {
  createClip,
  pose,
  type Easing,
  type Keyframe,
  type Pose,
} from './animation'
import {
  encodeAnimatedGif,
  exportAnimationCss,
  exportAnimationLottieJson,
  exportAnimationSvgSmil,
} from './animation-export'
import { blank, defaultTextStyle, node, paint, stroke } from './model'
import { motionClipExportPlan, motionExportRenderClip } from './motion-preview'

const linear: Easing = { kind: 'linear' }
const spring: Easing = { kind: 'spring', mass: 1, stiffness: 280, damping: 14, velocity: 0 }
const overshoot: Easing = { kind: 'cubic', x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 }

function rotatedPose(rect: ReturnType<typeof node>, angleDeg: number): Pose {
  const result = pose(rect)
  const cx = result.transform[4] + result.width / 2
  const cy = result.transform[5] + result.height / 2
  const rad = (angleDeg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  result.transform = [
    cos,
    sin,
    -sin,
    cos,
    cx - (cos * result.width) / 2 + (sin * result.height) / 2,
    cy - (sin * result.width) / 2 - (cos * result.height) / 2,
  ]
  return result
}

function parseGifGces(bytes: Uint8Array): Array<{ packed: number; delayCs: number; transparentIndex: number }> {
  const packed = bytes[10]
  const gctSize = 3 * (1 << ((packed & 0x07) + 1))
  let pos = 13 + gctSize
  const out: Array<{ packed: number; delayCs: number; transparentIndex: number }> = []
  const skipSubBlocks = () => {
    while (pos < bytes.length) {
      const size = bytes[pos++]
      if (size === 0) break
      pos += size
    }
  }
  while (pos < bytes.length) {
    const marker = bytes[pos++]
    if (marker === 0x3b) break
    if (marker === 0x21) {
      const label = bytes[pos++]
      if (label === 0xf9) {
        const size = bytes[pos++]
        const packedGce = bytes[pos]
        const delayCs = bytes[pos + 1] | (bytes[pos + 2] << 8)
        const transparentIndex = bytes[pos + 3]
        out.push({ packed: packedGce, delayCs, transparentIndex })
        pos += size
        if (bytes[pos] === 0) pos++
      } else {
        skipSubBlocks()
      }
    } else if (marker === 0x2c) {
      const imagePacked = bytes[pos + 8]
      pos += 9
      if (imagePacked & 0x80) pos += 3 * (1 << ((imagePacked & 0x07) + 1))
      pos++ // LZW minimum code size
      skipSubBlocks()
    } else {
      break
    }
  }
  return out
}

describe('#5940 Lottie export fidelity', () => {
  test('honors fps and delayMs, writes 3D baked tangents, sets ao for orientToPath, and centers text anchors', () => {
    const doc = blank('5940 Lottie')
    const box = node('rectangle', 20, 40, 80, 80)
    box.name = 'SpringBox'
    box.fills = [paint('#2563eb')]
    const title = node('text', 40, 190, 160, 32)
    title.name = 'Title'
    title.text = 'Hello 5940'
    title.fontSize = 24
    title.fills = [paint('#112233')]
    title.textStyle = defaultTextStyle()
    const centered = node('text', 40, 260, 160, 32)
    centered.name = 'CenteredTitle'
    centered.text = 'Center'
    centered.fontSize = 24
    centered.fills = [paint('#112233')]
    centered.textStyle = { ...defaultTextStyle(), align: 'center' }
    doc.nodes[box.id] = box
    doc.nodes[title.id] = title
    doc.nodes[centered.id] = centered
    doc.pages[0].children = [box.id, title.id, centered.id]

    const clip = createClip(doc, doc.pages[0].id, [box.id, title.id, centered.id], false)
    clip.durationMs = 1000
    clip.delayMs = 200
    const boxTrack = clip.tracks.find((track) => track.nodeId === box.id)!
    const start = pose(box)
    const end = pose(box)
    end.transform = [1, 0, 0, 1, 180, 40]
    boxTrack.keyframes = [
      { timeMs: 0, value: start, easing: spring },
      { timeMs: 1000, value: end, easing: linear },
    ]
    delete boxTrack.authoredKeyframes
    boxTrack.motionPath = {
      points: [{ x: 20, y: 40 }, { x: 180, y: 40 }],
      orientToPath: true,
    }

    const result = exportAnimationLottieJson(doc, clip, { fps: 24 })
    expect(result.lottie.fr).toBe(24)
    expect(result.lottie.ip).toBe(0)
    expect(result.lottie.op).toBe(29) // (200 + 1000)ms * 24fps = 28.8 -> 29 frames
    expect(result.warnings.some((warning) => /delayMs is not directly encoded/.test(warning))).toBe(false)

    const springLayer = result.lottie.layers.find((layer) => layer.nm === 'SpringBox')!
    expect(springLayer.ao).toBe(1)
    expect(springLayer.ks.p.a).toBe(1)
    if (springLayer.ks.p.a !== 1) throw new Error('expected animated SpringBox position')
    const baked = springLayer.ks.p.k.filter((key) => key.o && key.i)
    expect(baked.length).toBeGreaterThan(2)
    for (const key of baked) {
      expect(key.o?.x).toHaveLength(3)
      expect(key.o?.y).toHaveLength(3)
      expect(key.i?.x).toHaveLength(3)
      expect(key.i?.y).toHaveLength(3)
    }
    expect(springLayer.ks.p.k[0].t).toBeCloseTo(4.8, 3)
    expect(springLayer.ks.p.k[springLayer.ks.p.k.length - 1].t).toBeCloseTo(28.8, 3)

    const textLayer = result.lottie.layers.find((layer) => layer.nm === 'Title')!
    expect(textLayer.ty).toBe(5)
    expect(textLayer.ao).toBe(0)
    // #7047: Lottie text local Y=0 is the first-line baseline (ascent 0.75 * 24 = 18 inside 32px box -> anchorY = 16 - 18 = -2).
    expect(textLayer.ks.a).toEqual({ a: 0, k: [80, -2, 0] })
    expect(textLayer.ks.p.a).toBe(0)
    if (textLayer.ks.p.a === 0) expect(textLayer.ks.p.k).toEqual([120, 206, 0])
    const centeredLayer = result.lottie.layers.find((layer) => layer.nm === 'CenteredTitle')!
    expect(centeredLayer.ks.a).toEqual({ a: 0, k: [0, -2, 0] })
  })
})

describe('#5940 SVG SMIL export fidelity', () => {
  test('exports a vector network as a real <path> instead of a <rect>', () => {
    const doc = blank('5940 SMIL path')
    const triangle = node('vector', 10, 20, 80, 80)
    triangle.name = 'PenTriangle'
    triangle.fills = [paint('#112233')]
    triangle.strokes = [stroke('#000000', 1)]
    triangle.network = {
      vertices: [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 80, y: 0 },
        { id: 'c', x: 0, y: 80 },
      ],
      edges: [
        { id: 'e0', from: 'a', to: 'b' },
        { id: 'e1', from: 'b', to: 'c' },
        { id: 'e2', from: 'c', to: 'a' },
      ],
      fillRule: 'nonzero',
    }
    doc.nodes[triangle.id] = triangle
    doc.pages[0].children = [triangle.id]
    const clip = createClip(doc, doc.pages[0].id, [triangle.id], false)

    const result = exportAnimationSvgSmil(doc, clip)
    expect(result.svg).toContain('<path d="M 0 0 L 80 0 L 0 80 Z" />')
    expect(result.svg).not.toContain('<rect ')
  })

  test('uses top-left rotation pivots and avoids double rotation with orientToPath animateMotion', () => {
    const doc = blank('5940 SMIL rotate')
    const rect = node('rectangle', 40, 40, 80, 80)
    rect.name = 'PenTriangle'
    rect.fills = [paint('#2563eb')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
    const track = clip.tracks[0]
    track.keyframes = [
      { timeMs: 0, value: rotatedPose(rect, 0), easing: linear },
      { timeMs: 1000, value: rotatedPose(rect, 90), easing: linear },
    ]
    delete track.authoredKeyframes

    const rotated = exportAnimationSvgSmil(doc, clip)
    const rotateTag = rotated.svg.match(/<animateTransform[^>]*type="rotate"[^>]*\/>/)?.[0] ?? ''
    expect(rotateTag).not.toBe('')
    const rotateValues = rotateTag.match(/values="([^"]+)"/)?.[1]?.split(';') ?? []
    expect(rotateValues.length).toBeGreaterThan(0)
    for (const value of rotateValues) {
      const parts = value.split(' ')
      expect(parts).toHaveLength(3)
      expect(parts[1]).toBe('0')
      expect(parts[2]).toBe('0')
    }

    const movingClip = createClip(doc, doc.pages[0].id, [rect.id], false)
    const movingTrack = movingClip.tracks[0]
    movingTrack.keyframes = [
      { timeMs: 0, value: pose(rect), easing: linear },
      { timeMs: 1000, value: pose(rect), easing: linear },
    ]
    delete movingTrack.authoredKeyframes
    movingTrack.motionPath = {
      points: [{ x: 40, y: 40 }, { x: 200, y: 120 }],
      orientToPath: true,
    }
    const moving = exportAnimationSvgSmil(doc, movingClip)
    expect(moving.svg).toContain('<animateMotion')
    expect(moving.svg).toContain('rotate="auto"')
    expect(moving.svg).not.toContain('type="rotate"')
  })

  test('samples overshoot cubic-bezier easing into dense linear keyframes instead of clamping', () => {
    const doc = blank('5940 SMIL overshoot')
    const rect = node('rectangle', 40, 40, 80, 80)
    rect.name = 'Title'
    rect.fills = [paint('#112233')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
    const track = clip.tracks[0]
    const start = pose(rect)
    const end = pose(rect)
    end.transform = [1, 0, 0, 1, 200, 40]
    track.keyframes = [
      { timeMs: 0, value: start, easing: overshoot },
      { timeMs: 1000, value: end, easing: linear },
    ]
    delete track.authoredKeyframes

    const result = exportAnimationSvgSmil(doc, clip)
    const translateTag = result.svg.match(/<animateTransform[^>]*type="translate"[^>]*\/>/)?.[0] ?? ''
    expect(translateTag).toContain('calcMode="linear"')
    expect(translateTag).not.toContain('keySplines=')
    expect(result.warnings.some((warning) => /overshoot/i.test(warning))).toBe(true)
    const values = translateTag.match(/values="([^"]+)"/)?.[1]?.split(';') ?? []
    const xs = values.map((value) => Number(value.split(' ')[0]))
    expect(Math.max(...xs)).toBeGreaterThan(200)
  })
})

describe('#5940 CSS @keyframes export fidelity', () => {
  test('writes text fill as color instead of background-color', () => {
    const doc = blank('5940 CSS text')
    const title = node('text', 40, 120, 160, 32)
    title.name = 'Title'
    title.text = 'Title'
    title.fontSize = 24
    title.fills = [paint('#112233')]
    doc.nodes[title.id] = title
    doc.pages[0].children = [title.id]
    const clip = createClip(doc, doc.pages[0].id, [title.id], false)

    const result = exportAnimationCss(doc, clip)
    expect(result.css).toContain('color: rgb(17, 34, 51);')
    expect(result.css).not.toContain('background-color: rgb(17, 34, 51)')
  })

  test('adds a 0% initial keyframe and reports motionPath omission explicitly', () => {
    const doc = blank('5940 CSS stops')
    const box = node('rectangle', 20, 40, 80, 80)
    box.name = 'SpringBox'
    box.fills = [paint('#2563eb')]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const clip = createClip(doc, doc.pages[0].id, [box.id], false)
    const track = clip.tracks[0]
    const start = pose(box)
    const end = pose(box)
    end.transform = [1, 0, 0, 1, 180, 40]
    const keys: Keyframe[] = [
      { timeMs: 200, value: start, easing: linear },
      { timeMs: 1000, value: end, easing: linear },
    ]
    track.keyframes = keys
    delete track.authoredKeyframes
    track.motionPath = {
      points: [{ x: 20, y: 40 }, { x: 180, y: 40 }],
      orientToPath: true,
    }

    const result = exportAnimationCss(doc, clip)
    expect(result.keyframesCount).toBe(3)
    expect(result.css).toMatch(/(?:^|\n)  0% \{/)
    expect(result.css).toMatch(/(?:^|\n)  20% \{/)
    expect(result.css).toMatch(/(?:^|\n)  100% \{/)
    const zeroFrame = /(?:^|\n)  0% \{([\s\S]*?)\n  \}/.exec(result.css)?.[1] ?? ''
    expect(zeroFrame).toContain('translate(20px, 40px)')
    expect(result.warnings.some((warning) => /motionPath/i.test(warning))).toBe(true)
  })
})

describe('#5940 GIF export fidelity', () => {
  test('renders a single loop cycle for GIF while leaving APNG plans untouched', () => {
    const clip = { delayMs: 200, durationMs: 1000, repeat: 'loop' as const }
    const gifClip = motionExportRenderClip(clip, 'gif')
    expect(gifClip.repeat).toBe('once')
    expect(motionClipExportPlan(gifClip, 24).times).toHaveLength(29)
    expect(motionClipExportPlan(clip, 24).times).toHaveLength(53)
    const apngClip = motionExportRenderClip(clip, 'apng')
    expect(apngClip.repeat).toBe('loop')
    expect(motionClipExportPlan(apngClip, 24).times).toHaveLength(53)
  })

  test('diffuses centisecond rounding for 24fps and preserves transparency metadata', () => {
    const width = 4
    const height = 4
    const frame = (transparentPixel: boolean) => {
      const rgba = new Uint8Array(width * height * 4).fill(255)
      if (transparentPixel) rgba[3] = 0
      return rgba
    }
    const frames = Array.from({ length: 24 }, () => ({ rgba: frame(false), delayMs: 1000 / 24 }))
    const gif = encodeAnimatedGif({ width, height, frames, repeat: 0 })
    const gces = parseGifGces(gif)
    expect(gces).toHaveLength(24)
    const delays = gces.map((gce) => gce.delayCs)
    expect(delays.every((delay) => delay === 4 || delay === 5)).toBe(true)
    expect(delays).toContain(4)
    expect(delays).toContain(5)
    expect(delays.reduce((sum, delay) => sum + delay, 0)).toBe(100)

    const transparent = encodeAnimatedGif({
      width,
      height,
      frames: [{ rgba: frame(true), delayMs: 100 }],
      repeat: 1,
    })
    const transparentGces = parseGifGces(transparent)
    expect(transparentGces).toHaveLength(1)
    expect(transparentGces[0].packed & 0x01).toBe(1)
    expect(transparentGces[0].transparentIndex).toBe(255)
  })
})
