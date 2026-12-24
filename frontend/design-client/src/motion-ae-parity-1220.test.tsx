import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blank, defaultTextStyle, effect, node, paint, stroke } from './model'
import { Editor } from './engine'
import {
  accumulateRgbaFrames,
  applySampledPoseToNode,
  clampMotionBlur,
  composeTransform2d,
  createClip,
  decomposeTransform2d,
  easeInOut,
  motionBlurSubframeTimes,
  recordKeyframe,
  sampleMotionPath,
  sampleTrackNumericGraph,
  sampleTrackPose,
  spring,
  validateMotionBlur,
  validateMotionPath,
  validateSpatialPose,
} from './animation'
import {
  decodePngRgba,
  encodeAnimatedGif,
  encodeAnimatedPng,
  encodePngFromRgba,
  exportAnimationLottieJson,
  exportAnimationSvgSmil,
  exportPngSequenceZip,
} from './animation-export'
import { AnimationPanel } from './AnimationPanel'

const LINEAR = { kind: 'linear' } as const

function mountDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://design.invalid/',
  })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 900 })
  const globals = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'PointerEvent',
    'KeyboardEvent',
    'SVGElement',
    'localStorage',
    'sessionStorage',
  ] as const
  for (const key of globals) {
    const value = key === 'window' ? dom.window : dom.window[key] ?? dom.window.MouseEvent
    vi.stubGlobal(key, value)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = dom.window.document.getElementById('root')!
  const root = createRoot(host)
  return { dom, host, root }
}

function makeSampleEditor(): { editor: Editor; rectId: string; clipId: string } {
  const doc = blank('Motion Parity 1220')
  const pageId = doc.pages[0].id
  const rect = node('rectangle', 40, 60, 120, 80)
  rect.name = 'Hero Card'
  rect.fills = [paint('#2563eb')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]

  const clip = createClip(doc, pageId, [rect.id], false)
  clip.name = 'Hero Intro'
  clip.durationMs = 1000
  rect.transform = composeTransform2d({ tx: 240, ty: 140, sx: 1, sy: 1, rotationDeg: 45, skewX: 0 })
  rect.opacity = 0.6
  recordKeyframe(doc, clip, [rect.id], 1000, easeInOut, false)
  // Restore initial state
  rect.transform = [1, 0, 0, 1, 40, 60]
  rect.opacity = 1
  doc.animations = [clip]

  const editor = new Editor(doc)
  editor.select([rect.id])
  return { editor, rectId: rect.id, clipId: clip.id }
}

function solidRgba(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8Array {
  const out = new Uint8Array(width * height * 4)
  for (let i = 0; i < out.length; i += 4) {
    out[i] = r
    out[i + 1] = g
    out[i + 2] = b
    out[i + 3] = a
  }
  return out
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Deliverable 1: Timeline dock layout, keyframe hover/context menu & Value/Speed Graph', () => {
  test('renders split dock above-the-fold layout with collapsible curve drawer, hover badge, right-click menu, and Value/Speed Graph tabs', async () => {
    const { dom, host, root } = mountDom()
    const { editor, rectId, clipId } = makeSampleEditor()
    try {
      await act(async () => {
        root.render(<AnimationPanel editor={editor} onClose={() => {}} />)
      })

      // Compact topbar + split horizontal dock body with persistent timeline main & collapsible side drawer
      expect(host.querySelector('[data-testid="animation-dock-topbar"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="animation-dock-body"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="animation-dock-main"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="animation-dock-side"]')).not.toBeNull()

      const toggleSide = host.querySelector<HTMLButtonElement>('[data-testid="toggle-curve-drawer"]')!
      expect(toggleSide).not.toBeNull()
      await act(async () => {
        toggleSide.click()
      })
      expect(host.querySelector('[data-testid="animation-dock-side"]')).toBeNull()
      await act(async () => {
        toggleSide.click()
      })
      expect(host.querySelector('[data-testid="animation-dock-side"]')).not.toBeNull()

      // Keyframes are immediately rendered without scrolling
      const keyframes = [...host.querySelectorAll<HTMLButtonElement>('.animation-keyframe')]
      expect(keyframes.length).toBeGreaterThanOrEqual(2)

      // Hovering a keyframe shows the hover badge (node name + ms + easing)
      await act(async () => {
        keyframes[0].dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }))
      })
      const badge = host.querySelector('[data-testid="timeline-keyframe-badge"]')
      expect(badge).not.toBeNull()
      expect(badge?.textContent).toContain('Hero Card')
      expect(badge?.textContent).toContain('0ms')

      await act(async () => {
        keyframes[0].dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true }))
      })
      expect(host.querySelector('[data-testid="timeline-keyframe-badge"]')).toBeNull()

      // Right-click context menu on a keyframe: Duplicate + Set Easing + Delete
      await act(async () => {
        keyframes[0].dispatchEvent(
          new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 80 }),
        )
      })
      expect(host.querySelector('[data-testid="timeline-context-menu"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="kf-menu-duplicate"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="kf-menu-easing-spring"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="kf-menu-easing-hold"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="kf-menu-delete"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="track-menu-add-keyframe"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="track-menu-delete"]')).not.toBeNull()

      // Duplicate keyframe via menu
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="kf-menu-duplicate"]')!.click()
      })
      const trackAfterDup = editor.snapshot().doc.animations!.find((c) => c.id === clipId)!.tracks[0]
      expect(trackAfterDup.keyframes.length).toBe(3)

      // Set easing to Spring on second keyframe via context menu
      const updatedKeyframes = [...host.querySelectorAll<HTMLButtonElement>('.animation-keyframe')]
      await act(async () => {
        updatedKeyframes[1].dispatchEvent(
          new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 90 }),
        )
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="kf-menu-easing-spring"]')!.click()
      })
      const trackAfterSpring = editor.snapshot().doc.animations!.find((c) => c.id === clipId)!.tracks[0]
      expect(trackAfterSpring.keyframes[1].easing.kind).toBe('spring')

      // Delete the duplicated keyframe via context menu
      const kfBeforeDel = [...host.querySelectorAll<HTMLButtonElement>('.animation-keyframe')]
      await act(async () => {
        kfBeforeDel[1].dispatchEvent(
          new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 90 }),
        )
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="kf-menu-delete"]')!.click()
      })
      expect(editor.snapshot().doc.animations!.find((c) => c.id === clipId)!.tracks[0].keyframes.length).toBe(2)

      // Switch to Value Graph tab and verify SVG curve + channel switching
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="timeline-tab-value-graph"]')!.click()
      })
      const valueView = host.querySelector('[data-testid="animation-graph-view"]')
      expect(valueView?.getAttribute('data-graph-mode')).toBe('value')
      expect(host.querySelector('[data-testid="animation-graph-svg"]')).not.toBeNull()
      const valuePath = host.querySelector('[data-testid="animation-graph-path"]')?.getAttribute('d') ?? ''
      expect(valuePath.startsWith('M ')).toBe(true)

      // Switch to Speed Graph tab
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="timeline-tab-speed-graph"]')!.click()
      })
      const speedView = host.querySelector('[data-testid="animation-graph-view"]')
      expect(speedView?.getAttribute('data-graph-mode')).toBe('speed')
      const speedPath = host.querySelector('[data-testid="animation-graph-path"]')?.getAttribute('d') ?? ''
      expect(speedPath.startsWith('M ')).toBe(true)
      expect(speedPath).not.toBe(valuePath)

      // Verify universal offline export actions are wired in the panel and SMIL opens export box
      expect(host.querySelector('[data-testid="export-animation-smil"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="export-animation-gif"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="export-animation-apng"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="export-animation-zip"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="panel-export-resolution"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="panel-export-fps"]')).not.toBeNull()
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="export-animation-smil"]')!.click()
      })
      const exportOut = host.querySelector('[data-testid="animation-export-output"]')
      expect(exportOut?.textContent).toContain('<svg')
      expect(exportOut?.textContent).toContain('animateTransform')

      // Switch back to dopesheet and verify track right-click Delete Track works
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="timeline-tab-dopesheet"]')!.click()
      })
      const trackEl = host.querySelector<HTMLElement>(`[data-testid="lane-${rectId}"]`)!.parentElement!
      await act(async () => {
        trackEl.dispatchEvent(
          new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 100 }),
        )
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="track-menu-delete"]')!.click()
      })
      const remainingClip = editor.snapshot().doc.animations?.find((c) => c.id === clipId)
      expect(remainingClip?.tracks.length ?? 0).toBe(0)
    } finally {
      await act(async () => root.unmount())
      dom.window.close()
    }
  })

  test('sampleTrackNumericGraph computes continuous value and velocity (dp/dt) across multi-keyframe tracks', () => {
    const { editor, clipId } = makeSampleEditor()
    const clip = editor.snapshot().doc.animations!.find((c) => c.id === clipId)!
    const graph = sampleTrackNumericGraph(clip.tracks[0], 'positionX', clip.durationMs, 40)
    expect(graph.points.length).toBe(41)
    expect(graph.points[0].value).toBeCloseTo(40, 2)
    expect(graph.points[graph.points.length - 1].value).toBeCloseTo(240, 2)
    expect(graph.maxSpeed).toBeGreaterThan(150) // 200px in 1s with ease-in-out peaks > 200 px/s
  })
})

describe('Deliverable 2: AE-like Motion Engine (3D Spatial Pose, Motion Path, Motion Blur)', () => {
  test('interpolates 3D spatial pose cleanly and applies it to target node.spatial.pose', () => {
    const doc = blank('3D Spatial')
    const card = node('rectangle', 10, 20, 100, 100)
    card.spatial = {
      pose: {
        rotateX: 0,
        rotateY: 0,
        rotateZ: 0,
        depth: 0,
        origin: [0.5, 0.5],
        backfaceVisible: true,
        visible: true,
      },
    }
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]

    const clip = createClip(doc, doc.pages[0].id, [card.id], false)
    clip.name = '3D Flip'
    clip.durationMs = 1000
    card.spatial = {
      pose: {
        rotateX: 30,
        rotateY: -60,
        rotateZ: 15,
        depth: 120,
        origin: [0.25, 0.75],
        backfaceVisible: true,
        visible: true,
      },
    }
    recordKeyframe(doc, clip, [card.id], 1000, LINEAR, false)

    // Ensure segment 0->1000 uses linear easing for exact midpoint verification
    clip.tracks[0].keyframes[0].easing = LINEAR
    const mid = sampleTrackPose(clip.tracks[0], 500)
    expect(mid.spatial?.rotateX).toBeCloseTo(15, 3)
    expect(mid.spatial?.rotateY).toBeCloseTo(-30, 3)
    expect(mid.spatial?.rotateZ).toBeCloseTo(7.5, 3)
    expect(mid.spatial?.depth).toBeCloseTo(60, 3)
    expect(mid.spatial?.origin[0]).toBeCloseTo(0.375, 3)
    expect(mid.spatial?.origin[1]).toBeCloseTo(0.625, 3)

    const updated = applySampledPoseToNode(card, mid)
    expect(updated.spatial?.pose?.rotateY).toBeCloseTo(-30, 3)
    expect(updated.spatial?.pose?.depth).toBeCloseTo(60, 3)

    // Hold easing keeps initial spatial pose until end
    clip.tracks[0].keyframes[0].easing = { kind: 'hold' }
    const held = sampleTrackPose(clip.tracks[0], 500)
    expect(held.spatial?.rotateY).toBe(0)

    // Validation fails closed on NaN / out-of-range
    expect(
      validateSpatialPose({
        rotateX: 180,
        rotateY: -180,
        rotateZ: 0,
        depth: 50,
        origin: [0.5, 0.5],
        backfaceVisible: true,
        visible: true,
      }),
    ).toBe(true)
    expect(
      validateSpatialPose({
        rotateX: Number.NaN,
        rotateY: 0,
        rotateZ: 0,
        depth: 0,
        origin: [0.5, 0.5],
        backfaceVisible: true,
        visible: true,
      }),
    ).toBe(false)
    expect(
      validateSpatialPose({
        rotateX: 0,
        rotateY: 0,
        rotateZ: 0,
        depth: 9_999_999,
        origin: [0.5, 0.5],
        backfaceVisible: true,
        visible: true,
      }),
    ).toBe(false)
    expect(
      validateSpatialPose({
        rotateX: 0,
        rotateY: 0,
        rotateZ: 0,
        depth: 0,
        origin: [2, 0.5],
        backfaceVisible: true,
        visible: true,
      }),
    ).toBe(false)
  })

  test('evaluates cubic bezier Spatial Motion Path with arc-length parameterization and orientToPath', () => {
    const path = {
      points: [
        { x: 0, y: 0, outX: 0, outY: 100 },
        { x: 100, y: 100, inX: 0, inY: 100 },
      ],
      orientToPath: true,
    }
    expect(validateMotionPath(path)).toBe(true)
    expect(validateMotionPath({ points: [{ x: 0, y: 0 }] })).toBe(false)
    expect(validateMotionPath({ points: [{ x: Number.NaN, y: 0 }, { x: 10, y: 10 }] })).toBe(false)

    const start = sampleMotionPath(path, 0)
    const mid = sampleMotionPath(path, 0.5)
    const end = sampleMotionPath(path, 1)
    expect(start).not.toBeNull()
    expect(mid).not.toBeNull()
    expect(end).not.toBeNull()
    expect(start!.x).toBeCloseTo(0, 2)
    expect(start!.y).toBeCloseTo(0, 2)
    expect(end!.x).toBeCloseTo(100, 2)
    expect(end!.y).toBeCloseTo(100, 2)
    // Midpoint on bowed curve sits below straight diagonal (y > x in screen Y-down coords)
    expect(mid!.y).toBeGreaterThan(mid!.x)
    // Start tangent points straight down (+90°); end tangent points right (0°)
    expect(start!.tangentDeg).toBeCloseTo(90, 1)
    expect(end!.tangentDeg).toBeCloseTo(0, 1)

    // Wire onto AnimationTrack and confirm sampleTrackPose applies motionPath + orientToPath
    const doc = blank('Path Track')
    const dot = node('rectangle', 0, 0, 20, 20)
    doc.nodes[dot.id] = dot
    doc.pages[0].children = [dot.id]
    const clip = createClip(doc, doc.pages[0].id, [dot.id], false)
    clip.name = 'Orbit'
    clip.durationMs = 1000
    recordKeyframe(doc, clip, [dot.id], 1000, LINEAR, false)
    clip.tracks[0].keyframes[0].easing = LINEAR
    clip.tracks[0].motionPath = path

    const sampled = sampleTrackPose(clip.tracks[0], 500)
    const dec = decomposeTransform2d(sampled.transform)
    expect(dec.tx).toBeCloseTo(mid!.x, 2)
    expect(dec.ty).toBeCloseTo(mid!.y, 2)
    expect(dec.rotationDeg).toBeCloseTo(mid!.tangentDeg, 1)
  })

  test('clamps/validates MotionBlur and accumulates premultiplied RGBA sub-frames deterministically', () => {
    expect(clampMotionBlur({ enabled: true, shutterAngle: 999, samples: 1 })).toEqual({
      enabled: true,
      shutterAngle: 360,
      samples: 2,
    })
    expect(clampMotionBlur({ enabled: true, shutterAngle: -10, samples: 99 })).toEqual({
      enabled: true,
      shutterAngle: 0,
      samples: 8,
    })
    expect(validateMotionBlur({ enabled: true, shutterAngle: 180, samples: 4 })).toBe(true)
    expect(validateMotionBlur({ enabled: true, shutterAngle: 400, samples: 4 })).toBe(false)
    expect(validateMotionBlur({ enabled: true, shutterAngle: 180, samples: 1 })).toBe(false)

    const times = motionBlurSubframeTimes(500, 25, { enabled: true, shutterAngle: 180, samples: 4 }, { minMs: 0, maxMs: 1000 })
    // At 25fps frame=40ms, 180° shutter = 20ms window centered at 500ms => [490, 496.67, 503.33, 510]
    expect(times.length).toBe(4)
    expect(times[0]).toBeCloseTo(490, 2)
    expect(times[times.length - 1]).toBeCloseTo(510, 2)

    // Accumulate an opaque red frame + transparent frame -> half alpha, pure red (not darkened!)
    const f1 = solidRgba(2, 2, 255, 0, 0, 255)
    const f2 = solidRgba(2, 2, 0, 0, 0, 0)
    const blended = accumulateRgbaFrames([f1, f2], 2, 2)
    expect(blended[0]).toBe(255)
    expect(blended[1]).toBe(0)
    expect(blended[2]).toBe(0)
    expect(blended[3]).toBe(128)
  })
})

describe('Deliverable 3: Offline Motion Exporters (GIF89a, APNG, SVG SMIL, PNG ZIP, Upgraded Lottie)', () => {
  test('encodes deterministic GIF89a with NETSCAPE2.0 loop, GCE, transparency, and fail-closed validation', () => {
    const f1 = solidRgba(4, 4, 255, 40, 20, 255)
    const f2 = solidRgba(4, 4, 20, 180, 255, 255)
    // Punch a transparent pixel into frame 2
    f2[0] = 0
    f2[1] = 0
    f2[2] = 0
    f2[3] = 0

    const gif1 = encodeAnimatedGif({
      width: 4,
      height: 4,
      frames: [
        { rgba: f1, delayMs: 100 },
        { rgba: f2, delayMs: 120 },
      ],
    })
    const gif2 = encodeAnimatedGif({
      width: 4,
      height: 4,
      frames: [
        { rgba: f1, delayMs: 100 },
        { rgba: f2, delayMs: 120 },
      ],
    })
    // Deterministic output
    expect(Buffer.from(gif1).equals(Buffer.from(gif2))).toBe(true)
    // GIF89a header + trailer 0x3B + NETSCAPE2.0 application extension
    expect(new TextDecoder().decode(gif1.slice(0, 6))).toBe('GIF89a')
    expect(gif1[gif1.length - 1]).toBe(0x3b)
    expect(Buffer.from(gif1).includes(Buffer.from('NETSCAPE2.0'))).toBe(true)
    // Two Graphic Control Extensions (0x21 0xF9 0x04)
    let gceCount = 0
    for (let i = 0; i + 2 < gif1.length; i++) {
      if (gif1[i] === 0x21 && gif1[i + 1] === 0xf9 && gif1[i + 2] === 0x04) gceCount++
    }
    expect(gceCount).toBe(2)

    // Fail-closed on invalid inputs
    expect(() => encodeAnimatedGif({ width: 4, height: 4, frames: [] })).toThrow()
    expect(() => encodeAnimatedGif({ width: 0, height: 4, frames: [{ rgba: f1, delayMs: 100 }] })).toThrow()
    expect(() => encodeAnimatedGif({ width: 4, height: 4, frames: [{ rgba: new Uint8Array(10), delayMs: 100 }] })).toThrow()
  })

  test('encodes spec-compliant multi-frame APNG preserving full 32-bit RGBA alpha and roundtrips PNG', () => {
    const f1 = solidRgba(4, 3, 200, 100, 50, 255)
    const f2 = solidRgba(4, 3, 20, 220, 180, 128)
    // Semi-transparent pixel test
    f1[0] = 12
    f1[1] = 34
    f1[2] = 56
    f1[3] = 78

    // Single PNG roundtrip via encodePngFromRgba + decodePngRgba
    const png = encodePngFromRgba(f1, 4, 3)
    const decoded = decodePngRgba(png)
    expect(decoded.width).toBe(4)
    expect(decoded.height).toBe(3)
    expect(Array.from(decoded.rgba.slice(0, 8))).toEqual(Array.from(f1.slice(0, 8)))

    // Multi-frame APNG
    const apng = encodeAnimatedPng({
      width: 4,
      height: 3,
      frames: [
        { rgba: f1, delayMs: 80 },
        { rgba: f2, delayMs: 100 },
      ],
    })
    // Verify PNG signature
    expect(Array.from(apng.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    // Parse chunk types in order
    const chunks: string[] = []
    let offset = 8
    const view = new DataView(apng.buffer, apng.byteOffset, apng.byteLength)
    while (offset < apng.length) {
      const len = view.getUint32(offset)
      const type = new TextDecoder().decode(apng.slice(offset + 4, offset + 8))
      chunks.push(type)
      offset += 12 + len
    }
    expect(chunks).toEqual(['IHDR', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'IEND'])

    // First frame decodable as standard PNG preserving 32-bit RGBA alpha
    const firstFrame = decodePngRgba(apng)
    expect(firstFrame.rgba[0]).toBe(12)
    expect(firstFrame.rgba[3]).toBe(78)

    // Fail-closed on invalid inputs
    expect(() => encodeAnimatedPng({ width: 4, height: 3, frames: [] })).toThrow()
    expect(() => encodeAnimatedPng({ width: 4, height: 3, frames: [{ rgba: new Uint8Array(4), delayMs: 100 }] })).toThrow()
  })

  test('exports self-contained SVG SMIL with animate / animateTransform / animateMotion', () => {
    const doc = blank('SMIL Export')
    const pageId = doc.pages[0].id
    const rect = node('rectangle', 20, 30, 80, 60)
    rect.name = 'Badge'
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const clip = createClip(doc, pageId, [rect.id], false)
    clip.name = 'Fly'
    clip.durationMs = 800
    rect.transform = composeTransform2d({ tx: 180, ty: 120, sx: 1, sy: 1, rotationDeg: 90, skewX: 0 })
    rect.opacity = 0.25
    rect.fills = [paint('#00ff00')]
    recordKeyframe(doc, clip, [rect.id], 800, easeInOut, false)
    clip.tracks[0].motionPath = {
      points: [
        { x: 20, y: 30, outX: 100, outY: 30 },
        { x: 180, y: 120, inX: 100, inY: 120 },
      ],
      orientToPath: true,
    }

    const smil = exportAnimationSvgSmil(doc, clip)
    expect(smil.svg).toContain('<svg ')
    expect(smil.svg).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(smil.svg).toContain('<animateMotion')
    expect(smil.svg).toContain('rotate="auto"')
    // orientToPath uses animateMotion rotate="auto" only; no additive rotate transform doubles it.
    expect(smil.svg).not.toContain('type="rotate"')
    expect(smil.svg).toContain('attributeName="opacity"')
    expect(smil.svg).toContain('attributeName="fill"')
  })

  test('bundles PNG image sequence into a valid ZIP archive via fflate', () => {
    const p1 = encodePngFromRgba(solidRgba(2, 2, 255, 0, 0, 255), 2, 2)
    const p2 = encodePngFromRgba(solidRgba(2, 2, 0, 255, 0, 255), 2, 2)
    const zipBytes = exportPngSequenceZip({ name: 'hero', fps: 24, frames: [p1, p2] })
    const files = unzipSync(zipBytes)
    expect(Object.keys(files).sort()).toEqual(['frame_0001.png', 'frame_0002.png', 'manifest.json'])
    expect(Buffer.from(files['frame_0001.png']).equals(Buffer.from(p1))).toBe(true)
    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']))
    expect(manifest).toMatchObject({ name: 'hero', frameCount: 2, fps: 24 })
    expect(() => exportPngSequenceZip({ name: 'empty', fps: 24, frames: [] })).toThrow()
  })

  test('upgraded Lottie v5.7.4 emits real vector bezier shapes (sh), Path Trim (tm), gradient fills (gf), Text layers (ty: 5), and honest effect warnings', () => {
    const doc = blank('Lottie Rich')
    const pageId = doc.pages[0].id

    // 1. Vector path node with linear gradient fill + blur effect + path trim
    const vec = node('vector', 20, 20, 120, 80)
    vec.name = 'Ribbon'
    vec.network = {
      vertices: [
        { id: 'v0', x: 0, y: 40 },
        { id: 'v1', x: 60, y: 0 },
        { id: 'v2', x: 120, y: 40 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1', c1: { x: 20, y: 10 }, c2: { x: 40, y: 0 } },
        { id: 'e1', from: 'v1', to: 'v2', c1: { x: 80, y: 0 }, c2: { x: 100, y: 10 } },
      ],
      fillRule: 'nonzero',
    }
    vec.fills = [
      {
        ...paint('#ff0000'),
        kind: 'linear',
        angle: 90,
        stops: [
          { offset: 0, color: '#ff0000' },
          { offset: 1, color: '#0000ff' },
        ],
      },
    ]
    vec.strokes = [stroke('#111111', 3)]
    vec.effects = [effect('blur')]

    // 2. Text layer
    const label = node('text', 20, 120, 200, 40)
    label.name = 'Headline'
    label.text = 'Hello Motion'
    label.fontSize = 28
    label.textStyle = { ...defaultTextStyle(), fontId: 'Inter', weight: 700, align: 'center' }

    doc.nodes[vec.id] = vec
    doc.nodes[label.id] = label
    doc.pages[0].children = [vec.id, label.id]

    const clip = createClip(doc, pageId, [vec.id, label.id], false)
    clip.name = 'Rich Lottie'
    clip.durationMs = 1000
    recordKeyframe(doc, clip, [vec.id, label.id], 1000, spring, false)
    clip.motion = {
      pathTrims: [
        {
          nodeId: vec.id,
          start: [{ timeMs: 0, value: 0, easing: LINEAR }],
          end: [
            { timeMs: 0, value: 0, easing: LINEAR },
            { timeMs: 1000, value: 1, easing: easeInOut },
          ],
        },
      ],
    }

    const res = exportAnimationLottieJson(doc, clip)
    expect(res.lottie.v).toBe('5.7.4')

    const vecLayer = res.lottie.layers.find((l) => l.nm === 'Ribbon')
    expect(vecLayer?.ty).toBe(4)
    if (vecLayer && vecLayer.ty === 4) {
      const items = (vecLayer.shapes[0] as { it: Array<Record<string, unknown>> }).it
      expect(items.some((it) => it.ty === 'sh')).toBe(true) // Real vector bezier shape
      expect(items.some((it) => it.ty === 'gf')).toBe(true) // Linear gradient fill
      expect(items.some((it) => it.ty === 'tm')).toBe(true) // Path Trim operator
    }

    const textLayer = res.lottie.layers.find((l) => l.nm === 'Headline')
    expect(textLayer?.ty).toBe(5) // Native Lottie text layer
    if (textLayer && textLayer.ty === 5) {
      expect(textLayer.t.d.k[0].s.t).toBe('Hello Motion')
    }
    expect(res.lottie.fonts?.list.some((f) => f.fFamily === 'Inter')).toBe(true)

    // Honest warning preserved for blur effect
    expect(res.warnings.some((w) => w.includes('Ribbon') && w.includes('shadows/blurs/glass'))).toBe(true)
  })
})
