// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, validateDocument } from './model'
import {
  CUBIC_BEZIER_PRESETS,
  SPRING_PRESETS,
  createClip,
  movePropertyKeyframeTime,
  recordPropertyKeyframe,
  removePropertyKeyframeAt,
  sampleEasing,
  sampleEasingCurvePoints,
  sampleTrackPose,
  setKeyframeEasing,
  setTrackEasing,
  timelineTickStepMs,
  type AnimationSample,
  type Easing,
} from './animation'
import { exportAnimationCss, exportAnimationLottieJson } from './animation-export'
import { AnimationPanel, EasingControls } from './AnimationPanel'
import { interfacePreference } from './interface-preference'

const editors: Editor[] = []

function makeDocWithRect() {
  const doc = blank('Anim 2166')
  const rect = node('rectangle', 20, 40, 120, 80)
  rect.name = 'Card'
  rect.opacity = 1
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

describe('animation math, easing curves, per-property staggering, and export (#2166)', () => {
  afterEach(() => {
    for (const editor of editors.splice(0)) editor.dispose()
  })

  test('sampleEasing matches cubic-bezier and real underdamped spring overshoot', () => {
    const linear: Easing = { kind: 'linear' }
    expect(sampleEasing(linear, 0)).toBe(0)
    expect(sampleEasing(linear, 0.5)).toBeCloseTo(0.5, 5)
    expect(sampleEasing(linear, 1)).toBe(1)

    const hold: Easing = { kind: 'hold' }
    expect(sampleEasing(hold, 0.5)).toBe(0)
    expect(sampleEasing(hold, 1)).toBe(1)

    const cubic: Easing = { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
    expect(sampleEasing(cubic, 0.5)).toBeCloseTo(0.5, 2)
    expect(sampleEasing(cubic, 0.2)).toBeLessThan(0.2)
    expect(sampleEasing(cubic, 0.8)).toBeGreaterThan(0.8)

    const bouncySpring: Easing = { kind: 'spring', mass: 1, stiffness: 320, damping: 12, velocity: 0 }
    const points = sampleEasingCurvePoints(bouncySpring, 80, 1000)
    expect(points.length).toBe(81)
    expect(points[0]).toEqual({ t: 0, y: 0 })
    expect(points[points.length - 1]).toEqual({ t: 1, y: 1 })
    // Underdamped spring must visibly overshoot 1.0 before settling.
    expect(Math.max(...points.map(p => p.y))).toBeGreaterThan(1.05)

    // Presets are exported and well-formed.
    expect(CUBIC_BEZIER_PRESETS.length).toBeGreaterThanOrEqual(4)
    expect(SPRING_PRESETS.length).toBeGreaterThanOrEqual(3)
  })

  test('per-property keyframe tracks stagger position and opacity independently without clobbering', () => {
    const { doc, rect } = makeDocWithRect()
    const clip = createClip(doc, doc.pages[0].id, [rect.id])
    clip.name = 'Staggered'
    clip.durationMs = 1000
    doc.animations = [clip]

    const spring: Easing = { kind: 'spring', mass: 1, stiffness: 260, damping: 24, velocity: 0 }
    const linear: Easing = { kind: 'linear' }

    // Position moves from x=20 to x=220 over 0..400ms with spring.
    recordPropertyKeyframe(doc, clip, [rect.id], 'position', 0, spring)
    rect.transform[4] = 220
    recordPropertyKeyframe(doc, clip, [rect.id], 'position', 400, spring)

    // Opacity fades from 1.0 to 0.2 over 200..500ms with linear, starting AFTER position already began!
    rect.opacity = 1
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 200, linear)
    rect.opacity = 0.2
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 500, linear)

    const track = clip.tracks[0]
    expect(track.properties?.position?.map(k => k.timeMs)).toEqual([0, 400])
    expect(track.properties?.opacity?.map(k => k.timeMs)).toEqual([200, 500])

    // At t = 100ms: position has already moved past 20, while opacity is still untouched at 1.0!
    const at100 = sampleTrackPose(track, 100)
    expect(at100).toBeTruthy()
    expect(at100!.transform[4]).toBeGreaterThan(25)
    expect(at100!.opacity).toBeCloseTo(1, 5)

    // At t = 350ms: opacity is halfway between 200ms and 500ms (1.0 -> 0.2 = 0.6).
    const at350 = sampleTrackPose(track, 350)
    expect(at350!.opacity).toBeCloseTo(0.6, 3)

    // At t = 400ms: position reached 220, while opacity is at 2/3 of 200..500ms (~0.4667).
    const at400 = sampleTrackPose(track, 400)
    expect(at400!.transform[4]).toBeCloseTo(220, 3)
    expect(at400!.opacity).toBeCloseTo(1 - (200 / 300) * 0.8, 3)

    // At t = 500ms: both settled without clobbering each other.
    const at500 = sampleTrackPose(track, 500)
    expect(at500!.transform[4]).toBeCloseTo(220, 3)
    expect(at500!.opacity).toBeCloseTo(0.2, 3)

    // Composite keyframes synced for the kernel remain valid and bounded (<= 240).
    expect(track.keyframes.length).toBeGreaterThanOrEqual(4)
    expect(track.keyframes.length).toBeLessThanOrEqual(240)
    for (let i = 1; i < track.keyframes.length; i++) {
      expect(track.keyframes[i].timeMs).toBeGreaterThan(track.keyframes[i - 1].timeMs)
    }
    expect(() => validateDocument(doc)).not.toThrow()

    // Moving and removing a property keyframe keeps unrelated channels intact.
    expect(movePropertyKeyframeTime(track, 'opacity', 0, 250, clip.durationMs)).toBe(true)
    expect(track.properties?.opacity?.map(k => k.timeMs)).toEqual([250, 500])
    expect(track.properties?.position?.map(k => k.timeMs)).toEqual([0, 400])
    expect(removePropertyKeyframeAt(track, 'opacity', 1, clip.durationMs)).toBe(true)
    expect(track.properties?.opacity?.map(k => k.timeMs)).toEqual([250])
  })

  test('setKeyframeEasing modifies only the selected segment while setTrackEasing updates all keyframes', () => {
    const { doc, rect } = makeDocWithRect()
    const clip = createClip(doc, doc.pages[0].id, [rect.id])
    clip.name = 'Segments'
    const track = clip.tracks[0]
    const originalFirst = structuredClone(track.keyframes[0].easing)
    const endKf = track.keyframes[track.keyframes.length - 1]
    endKf.easing = { kind: 'linear' }
    track.keyframes.splice(1, 0, {
      timeMs: 500,
      easing: { kind: 'linear' },
      value: structuredClone(track.keyframes[0].value),
    })

    const cubic: Easing = { kind: 'cubic', x1: 0.22, y1: 1, x2: 0.36, y2: 1 }
    expect(setKeyframeEasing(clip, rect.id, 500, cubic)).toBe(true)
    expect(track.keyframes[0].easing).toEqual(originalFirst)
    expect(track.keyframes[1].easing).toEqual(cubic)
    expect(track.keyframes[2].easing).toEqual({ kind: 'linear' })

    const hold: Easing = { kind: 'hold' }
    expect(setTrackEasing(clip, [rect.id], hold)).toBe(3)
    expect(track.keyframes.every(k => k.easing.kind === 'hold')).toBe(true)
  })

  test('timelineTickStepMs scales tick density across zoom levels for long clips', () => {
    const zoomedOut = timelineTickStepMs(10_000, 0.25)
    const normal = timelineTickStepMs(10_000, 1)
    const zoomedIn = timelineTickStepMs(10_000, 4)
    expect(zoomedOut).toBeGreaterThanOrEqual(normal)
    expect(normal).toBeGreaterThan(zoomedIn)
    expect(zoomedIn).toBeLessThanOrEqual(500)
  })

  test('exportAnimationCss and exportAnimationLottieJson generate deterministic output and honest boundary warnings', () => {
    const { doc, rect } = makeDocWithRect()
    rect.effects = [{ id: 'e1', kind: 'shadow', visible: true, radius: 8, x: 0, y: 4, spread: 0, color: '#000000', opacity: 0.25, amount: 0 }]
    const clip = createClip(doc, doc.pages[0].id, [rect.id])
    clip.name = 'Hero Slide'
    clip.durationMs = 800
    doc.animations = [clip]

    const spring: Easing = { kind: 'spring', mass: 1, stiffness: 280, damping: 18, velocity: 0 }
    recordPropertyKeyframe(doc, clip, [rect.id], 'position', 0, spring)
    rect.transform[4] = 180
    recordPropertyKeyframe(doc, clip, [rect.id], 'position', 400, spring)
    rect.opacity = 1
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 200, { kind: 'linear' })
    rect.opacity = 0.4
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 600, { kind: 'linear' })

    const cssResult = exportAnimationCss(doc, clip)
    expect(cssResult.css).toContain('@keyframes ')
    expect(cssResult.css).toContain('animation:')
    expect(cssResult.css).toContain('800ms')
    // Staggered spring + opacity track bakes spring overshoot samples (x > 180px) cleanly.
    expect(cssResult.css).toMatch(/translate\(20\d/)
    expect(cssResult.keyframesCount).toBeGreaterThanOrEqual(4)
    // Non-staggered spring clip uses CSS linear(...) timing function directly.
    const simpleSpringClip = createClip(doc, doc.pages[0].id, [rect.id])
    simpleSpringClip.name = 'Direct Spring'
    simpleSpringClip.tracks[0].keyframes[0].easing = spring
    const simpleCss = exportAnimationCss(doc, simpleSpringClip)
    expect(simpleCss.css).toContain('linear(')
    expect(simpleCss.warnings.length).toBeGreaterThan(0)
    // Deterministic output on repeated calls.
    expect(exportAnimationCss(doc, clip).css).toBe(cssResult.css)

    const lottieResult = exportAnimationLottieJson(doc, clip, { fps: 60 })
    const parsed = JSON.parse(lottieResult.json)
    expect(parsed.v).toMatch(/^5\.7/)
    expect(parsed.fr).toBe(60)
    expect(parsed.ip).toBe(0)
    expect(parsed.op).toBeGreaterThan(0)
    expect(Array.isArray(parsed.layers)).toBe(true)
    expect(parsed.layers).toHaveLength(1)
    expect(parsed.layers[0].nm).toBe('Card')
    // Independent position and opacity channels exported cleanly.
    expect(parsed.layers[0].ks.p.a).toBe(1)
    expect(parsed.layers[0].ks.o.a).toBe(1)
    expect(lottieResult.warnings.some(w => /effect|spring/i.test(w))).toBe(true)
    expect(exportAnimationLottieJson(doc, clip, { fps: 60 }).json).toBe(lottieResult.json)
  })
})

describe('AnimationPanel interactive UI (#2166)', () => {
  let dom: JSDOM
  let root: Root
  let editor: Editor
  let rectId: string

  beforeEach(async () => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
    for (const name of [
      'window',
      'document',
      'navigator',
      'HTMLElement',
      'SVGElement',
      'Node',
      'Element',
      'Event',
      'KeyboardEvent',
      'MouseEvent',
      'PointerEvent',
    ]) {
      const val = name === 'window' ? dom.window : (dom.window as any)[name] ?? dom.window.MouseEvent
      vi.stubGlobal(name, val)
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    interfacePreference.set({ locale: 'en' })
    const { doc, rect } = makeDocWithRect()
    rectId = rect.id
    const clip = createClip(doc, doc.pages[0].id, [rect.id])
    clip.name = 'Panel Clip'
    const basePose = structuredClone(clip.tracks[0].keyframes[0].value)
    clip.tracks[0].keyframes = [
      { timeMs: 0, easing: { kind: 'linear' }, value: basePose },
      {
        timeMs: 500,
        easing: { kind: 'linear' },
        value: { ...structuredClone(basePose), transform: [1, 0, 0, 1, 120, 40], opacity: 0.5 },
      },
      {
        timeMs: 1000,
        easing: { kind: 'linear' },
        value: { ...structuredClone(basePose), transform: [1, 0, 0, 1, 220, 40], opacity: 0.2 },
      },
    ]
    doc.animations = [clip]
    editor = new Editor(doc)
    editor.set({ selection: [rect.id] })
    editors.push(editor)
    const { createRoot } = await import('react-dom/client')
    const mount = document.createElement('div')
    document.body.append(mount)
    root = createRoot(mount)
  })

  afterEach(async () => {
    if (root) await act(async () => root.unmount())
    for (const current of editors.splice(0)) current.dispose()
    interfacePreference.reset()
    vi.unstubAllGlobals()
    dom.window.close()
  })

  test('EasingControls renders interactive SVG curve for cubic-bezier (handles + presets) and spring', async () => {
    const changes: Easing[] = []
    await act(async () => {
      root.render(
        <EasingControls
          value={{ kind: 'cubic', x1: 0.25, y1: 0.1, x2: 0.25, y2: 1 }}
          onChange={next => changes.push(next)}
        />,
      )
    })

    const svg = document.querySelector<SVGSVGElement>('[data-testid="easing-curve-svg"]')
    const p1 = document.querySelector<SVGCircleElement>('[data-testid="easing-handle-p1"]')
    const p2 = document.querySelector<SVGCircleElement>('[data-testid="easing-handle-p2"]')
    expect(svg).toBeTruthy()
    expect(p1).toBeTruthy()
    expect(p2).toBeTruthy()

    // Keyboard arrow nudge on P1 updates x1 cleanly.
    await act(async () => {
      p1!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(changes.length).toBeGreaterThan(0)
    expect(changes[changes.length - 1]).toMatchObject({ kind: 'cubic', x1: 0.3 })

    // Pointer drag on P2 updates x2/y2 via SVG coordinates.
    vi.spyOn(svg!, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 176,
      height: 120,
      right: 176,
      bottom: 120,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    ;(p2 as any).setPointerCapture = () => {}
    const beforeDrag = changes.length
    await act(async () => {
      p2!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { clientX: 80, clientY: 50, bubbles: true }))
    })
    await act(async () => {
      p2!.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 100, clientY: 45, bubbles: true }))
    })
    await act(async () => {
      svg!.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 120, clientY: 30, bubbles: true }))
    })
    // During the drag the curve previews locally without committing an undo step.
    expect(changes.length).toBe(beforeDrag)
    expect(p2!.getAttribute('aria-valuetext')).not.toBe('0.25, 1')
    await act(async () => {
      p2!.dispatchEvent(new dom.window.MouseEvent('pointerup', { clientX: 120, clientY: 30, bubbles: true }))
    })
    expect(changes.length).toBe(beforeDrag + 1)
    const dragged = changes[changes.length - 1]
    expect(dragged.kind).toBe('cubic')
    if (dragged.kind === 'cubic') {
      expect(dragged.x2).not.toBe(0.25)
    }

    // Clicking a cubic preset updates easing.
    const presetButtons = document.querySelectorAll<HTMLButtonElement>('[data-testid="cubic-presets"] button')
    expect(presetButtons.length).toBeGreaterThanOrEqual(4)
    await act(async () => {
      presetButtons[0].click()
    })
    expect(changes[changes.length - 1].kind).toBe('cubic')

    // Spring mode renders simulated curve path and spring presets (without P1/P2 cubic handles).
    await act(async () => {
      root.render(
        <EasingControls
          value={{ kind: 'spring', mass: 1, stiffness: 300, damping: 14, velocity: 0 }}
          onChange={next => changes.push(next)}
        />,
      )
    })
    expect(document.querySelector('[data-testid="easing-curve-path"]')?.getAttribute('d')).toContain('L ')
    expect(document.querySelector('[data-testid="easing-handle-p1"]')).toBeNull()
    const springPresets = document.querySelectorAll<HTMLButtonElement>('[data-testid="spring-presets"] button')
    expect(springPresets.length).toBeGreaterThanOrEqual(3)
    await act(async () => {
      springPresets[1].click()
    })
    expect(changes[changes.length - 1].kind).toBe('spring')
  })

  test('AnimationPanel supports zoom, ruler scrubbing with main-canvas preview, single-segment easing, property sub-tracks, and CSS/Lottie export', async () => {
    const samples: Array<AnimationSample | null> = []
    await act(async () => {
      root.render(<AnimationPanel editor={editor} onPreviewSample={s => samples.push(s)} onClose={() => {}} />)
    })

    // 1. Timeline zoom in / out / reset updates zoom readout & canvas width.
    const zoomLevel = () => document.querySelector('[data-testid="timeline-zoom-level"]')?.textContent
    expect(zoomLevel()).toBe('100%')
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="timeline-zoom-in"]')?.click()
    })
    expect(zoomLevel()).toBe('150%')
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="timeline-zoom-reset"]')?.click()
    })
    expect(zoomLevel()).toBe('100%')

    // 2. Direct pointer scrub on ruler updates playhead & emits interpolated main-canvas sample.
    const ruler = document.querySelector<HTMLElement>('[data-testid="timeline-ruler-lane"]')
    expect(ruler).toBeTruthy()
    vi.spyOn(ruler!, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 24,
      right: 200,
      bottom: 24,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    ;(ruler as any).setPointerCapture = () => {}
    await act(async () => {
      ruler!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { clientX: 100, clientY: 12, bubbles: true }))
    })
    const lastSample = samples.filter(Boolean).at(-1)
    expect(lastSample).toBeTruthy()
    expect(lastSample!.clipId).toBe(editor.state.doc.animations![0].id)
    expect(lastSample!.timeMs).toBe(500)
    expect(sampleTrackPose(editor.state.doc.animations![0].tracks[0], 500)?.opacity).toBeCloseTo(0.5, 2)

    // 3. Single-segment easing only changes selected keyframe (500ms), NOT 0ms or 1000ms.
    const rectName = editor.state.doc.nodes[rectId].name
    const kf500 = document.querySelector<HTMLButtonElement>(`button[aria-label="${rectName} 500ms"]`)
    expect(kf500).toBeTruthy()
    await act(async () => {
      kf500!.click()
    })
    const selects = [...document.querySelectorAll<HTMLSelectElement>('select')]
    const kindSelect = selects.find(sel => [...sel.options].some(o => o.value === 'cubic'))
    expect(kindSelect).toBeTruthy()
    const selectSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!
    await act(async () => {
      selectSetter.call(kindSelect!, 'cubic')
      kindSelect!.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="apply-easing-selected-keyframe"]')?.click()
    })
    const kfsAfterSingle = editor.state.doc.animations![0].tracks[0].keyframes
    expect(kfsAfterSingle.find(k => k.timeMs === 500)?.easing.kind).toBe('cubic')
    expect(kfsAfterSingle.find(k => k.timeMs === 0)?.easing.kind).not.toBe('cubic')
    expect(kfsAfterSingle.find(k => k.timeMs === 1000)?.easing.kind).toBe('linear')

    // Explicit bulk action applies to all keyframes on the track.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="apply-easing-all-track"]')?.click()
    })
    const kfsAfterBulk = editor.state.doc.animations![0].tracks[0].keyframes
    expect(kfsAfterBulk.every(k => k.easing.kind === 'cubic')).toBe(true)

    // 4. Expand per-property sub-tracks and add an independent opacity property keyframe.
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[data-testid="expand-track-${rectId}"]`)?.click()
    })
    const addOpacityBtn = document.querySelector<HTMLButtonElement>(`[data-testid="add-prop-key-${rectId}-opacity"]`)
    expect(addOpacityBtn).toBeTruthy()
    await act(async () => {
      addOpacityBtn!.click()
    })
    expect(editor.state.doc.animations![0].tracks[0].properties?.opacity?.length).toBeGreaterThanOrEqual(1)

    // 5. Export CSS and Lottie JSON via panel buttons.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="export-animation-css"]')?.click()
    })
    expect(document.querySelector('[data-testid="animation-export-output"]')?.textContent).toContain('@keyframes')
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="export-animation-lottie"]')?.click()
    })
    const lottieBox = document.querySelector('[data-testid="animation-export-output"] code')
    expect(lottieBox).toBeTruthy()
    expect(JSON.parse(lottieBox!.textContent || '{}').v).toMatch(/^5\.7/)
  })

  test('dragging the easing curve commits to the selected keyframe without Apply', async () => {
    editor.change('Seed cubic easing', (d) => {
      const kf = d.animations![0].tracks[0].keyframes.find(k => k.timeMs === 500)!
      kf.easing = { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
    })
    await act(async () => {
      root.render(<AnimationPanel editor={editor} onPreviewSample={() => {}} onClose={() => {}} />)
    })
    const rectName = editor.state.doc.nodes[rectId].name
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`button[aria-label="${rectName} 500ms"]`)!.click()
    })
    const svg = document.querySelector<SVGSVGElement>('[data-testid="easing-curve-svg"]')
    const p2 = document.querySelector<SVGCircleElement>('[data-testid="easing-handle-p2"]')
    expect(svg).toBeTruthy()
    expect(p2).toBeTruthy()
    vi.spyOn(svg!, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 176, height: 120, right: 176, bottom: 120, x: 0, y: 0, toJSON: () => ({}),
    })
    ;(p2 as any).setPointerCapture = () => {}
    await act(async () => {
      p2!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { clientX: 110, clientY: 40, bubbles: true }))
    })
    await act(async () => {
      svg!.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 125, clientY: 55, bubbles: true }))
    })
    await act(async () => {
      p2!.dispatchEvent(new dom.window.MouseEvent('pointerup', { clientX: 125, clientY: 55, bubbles: true }))
    })
    const dragged = editor.state.doc.animations![0].tracks[0].keyframes.find(k => k.timeMs === 500)!.easing
    expect(dragged.kind).toBe('cubic')
    if (dragged.kind === 'cubic') expect(dragged.x2).not.toBe(0.58)
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`button[aria-label="${rectName} 0ms"]`)!.click()
    })
    const persisted = editor.state.doc.animations![0].tracks[0].keyframes.find(k => k.timeMs === 500)!.easing
    expect(persisted.kind).toBe('cubic')
    if (persisted.kind === 'cubic') expect(persisted.x2).not.toBe(0.58)
    expect(editor.state.doc.animations![0].tracks[0].keyframes.find(k => k.timeMs === 0)!.easing.kind).toBe('linear')
  })

  test('dragging the easing curve handle previews without history noise and commits one undo step on release', async () => {
    editor.change('Seed cubic easing', (d) => {
      const kf = d.animations![0].tracks[0].keyframes.find(k => k.timeMs === 500)!
      kf.easing = { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
    })
    const edits: string[] = []
    const unsubscribe = editor.subscribeEdits((event) => {
      if (event.kind === 'edit') edits.push(event.summary)
    })
    try {
      await act(async () => {
        root.render(<AnimationPanel editor={editor} onPreviewSample={() => {}} onClose={() => {}} />)
      })
      const rectName = editor.state.doc.nodes[rectId].name
      await act(async () => {
        document.querySelector<HTMLButtonElement>(`button[aria-label="${rectName} 500ms"]`)!.click()
      })
      const svg = document.querySelector<SVGSVGElement>('[data-testid="easing-curve-svg"]')
      const p2 = document.querySelector<SVGCircleElement>('[data-testid="easing-handle-p2"]')
      expect(svg).toBeTruthy()
      expect(p2).toBeTruthy()
      vi.spyOn(svg!, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, width: 176, height: 120, right: 176, bottom: 120, x: 0, y: 0, toJSON: () => ({}),
      })
      ;(p2 as any).setPointerCapture = () => {}
      await act(async () => {
        p2!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { clientX: 110, clientY: 40, bubbles: true }))
      })
      for (let i = 1; i <= 12; i++) {
        await act(async () => {
          p2!.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 110 + i, clientY: 40 + i, bubbles: true }))
        })
      }
      const during = editor.state.doc.animations![0].tracks[0].keyframes.find(k => k.timeMs === 500)!.easing
      expect(during.kind).toBe('cubic')
      if (during.kind === 'cubic') expect(during.x2).toBe(0.58)
      expect(edits).toHaveLength(0)
      expect(p2!.getAttribute('aria-valuetext')).not.toBe('0.58, 1')
      await act(async () => {
        p2!.dispatchEvent(new dom.window.MouseEvent('pointerup', { clientX: 122, clientY: 52, bubbles: true }))
      })
      expect(edits).toHaveLength(1)
      const committed = editor.state.doc.animations![0].tracks[0].keyframes.find(k => k.timeMs === 500)!.easing
      expect(committed.kind).toBe('cubic')
      if (committed.kind === 'cubic') expect(committed.x2).not.toBe(0.58)
      await act(async () => editor.undo())
      const restored = editor.state.doc.animations![0].tracks[0].keyframes.find(k => k.timeMs === 500)!.easing
      expect(restored).toEqual({ kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 })
    } finally {
      unsubscribe()
    }
  })

  test('scrub preview stops on authoring edits, layer deletion, clip deletion/undo and page switches', async () => {
    const samples: Array<AnimationSample | null> = []
    await act(async () => {
      root.render(<AnimationPanel editor={editor} onPreviewSample={sample => samples.push(sample)} onClose={() => {}} />)
    })
    const scrub = async () => {
      const ruler = document.querySelector<HTMLElement>('[data-testid="timeline-ruler-lane"]')
      expect(ruler).toBeTruthy()
      vi.spyOn(ruler!, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        width: 200,
        height: 24,
        right: 200,
        bottom: 24,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
      ;(ruler as any).setPointerCapture = () => {}
      await act(async () => {
        ruler!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { clientX: 100, clientY: 12, bubbles: true }))
      })
      expect(samples.filter(Boolean).at(-1)?.timeMs).toBe(500)
      expect(document.querySelector('[data-testid="timeline-inline-stop"]')).not.toBeNull()
    }

    await scrub()
    await act(async () => {
      editor.change('移动图层', (d) => {
        d.nodes[rectId].transform[4] = 50
        d.nodes[rectId].opacity = 0.9
      })
    })
    expect(samples.at(-1)).toBeNull()
    expect(editor.state.doc.nodes[rectId].transform[4]).toBe(50)
    expect(document.querySelector('[data-testid="timeline-inline-stop"]')).toBeNull()

    await scrub()
    await act(async () => {
      editor.change('删除图层', (d) => {
        delete d.nodes[rectId]
        d.pages[0].children = []
      })
    })
    expect(editor.state.doc.animations?.length ?? 0).toBe(0)
    expect(samples.at(-1)).toBeNull()
    const stopAfterDelete = document.querySelector<HTMLButtonElement>('[data-testid="timeline-inline-stop"]')
    expect(stopAfterDelete).not.toBeNull()
    await act(async () => stopAfterDelete!.click())
    expect(samples.at(-1)).toBeNull()
    expect(document.querySelector('[data-testid="timeline-inline-stop"]')).toBeNull()

    await act(async () => editor.undo())
    await act(async () => root.render(<AnimationPanel editor={editor} onPreviewSample={sample => samples.push(sample)} onClose={() => {}} />))
    expect(editor.state.doc.animations?.length ?? 0).toBeGreaterThan(0)
    await scrub()
    await act(async () => {
      editor.change('删除动画', (d) => {
        d.animations = []
      })
    })
    expect(samples.at(-1)).toBeNull()
    const stopAfterClipDelete = document.querySelector<HTMLButtonElement>('[data-testid="timeline-inline-stop"]')
    expect(stopAfterClipDelete).not.toBeNull()
    await act(async () => editor.undo())
    expect(editor.state.doc.animations?.length ?? 0).toBeGreaterThan(0)
    expect(samples.at(-1)).toBeNull()
    await act(async () => root.render(<AnimationPanel editor={editor} onPreviewSample={sample => samples.push(sample)} onClose={() => {}} />))

    await act(async () => {
      editor.change('添加页面', (d) => {
        d.pages.push({ ...d.pages[0], id: 'page-2', name: 'Page 2', children: [] })
      })
    })
    await scrub()
    await act(async () => {
      editor.set({ page: 'page-2' })
    })
    expect(samples.at(-1)).toBeNull()
    const stopAfterPageSwitch = document.querySelector<HTMLButtonElement>('[data-testid="timeline-inline-stop"]')
    if (stopAfterPageSwitch) {
      await act(async () => stopAfterPageSwitch.click())
      expect(document.querySelector('[data-testid="timeline-inline-stop"]')).toBeNull()
    }
  })
})
